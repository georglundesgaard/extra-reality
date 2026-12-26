import { CHUNK_SIZE, chunkId, edgeBetween, neighborsOddR } from "./chunk";
import type { Chunk } from "./chunk";
import type { OrderDto } from "./net";
import { getOrders, submitOrders } from "./net";
import { findPath } from "./pathfind";
import type { AppState, Store } from "./store";

// Terrain id matches sim/src/main/kotlin/er/sim/Terrain.kt (also mirrored in map.ts).
const TERRAIN_WATER = 0;

/**
 * A full-value identity for an order — every field that distinguishes it, so two orders share a
 * key exactly when they ask for the same thing. Used to tell the server's set apart from what
 * this client put there (#606); deliberately not Store's supersede key, which is coarser on
 * purpose ("move army 7" regardless of where).
 *
 * The switch is exhaustive over OrderDto: adding an order type is a compile error here rather
 * than a silent "these two are the same order".
 */
function orderKey(o: OrderDto): string {
  switch (o.type) {
    case "move": return `move:${o.armyId}:${o.path.join(",")}`;
    case "recruit": return `recruit:${o.strength}`;
    case "reinforce": return `reinforce:${o.armyId}:${o.amount}`;
    case "garrison": return `garrison:${o.hex}:${o.strength}`;
    case "disband_army": return `disband_army:${o.armyId}`;
    case "disband_garrison": return `disband_garrison:${o.garrisonId}`;
  }
}

/**
 * The entries of `display` that `gone` accounts for — as DISPLAY's own objects, one occurrence
 * per key.
 *
 * The store removes orders by reference identity (two value-equal orders are still two orders and
 * cancelling one must not take the other), but a reconcile's `gone` is computed from
 * store.serverHeld, whose objects come from GET /orders and are therefore NEVER the objects the
 * display holds — a real fetch parses fresh ones every call. Matching by key first and handing
 * the store back its own references is what lets the two schemes meet (#606 re-review; the first
 * cut silently dropped nothing at all once a refresh had replaced serverHeld).
 */
function matchByKey(display: readonly OrderDto[], gone: readonly OrderDto[]): OrderDto[] {
  const survivors = new Set(notMine(display, gone));
  return display.filter((o) => !survivors.has(o));
}

/**
 * Multiset difference: `held` minus one occurrence per entry in `mine`. Counting occurrences
 * rather than testing membership matters because value-equal orders are still two orders — an
 * empire really can hold two identical `recruit 100`s, and only one of them may be ours.
 */
function notMine(held: readonly OrderDto[], mine: readonly OrderDto[]): OrderDto[] {
  const budget = new Map<string, number>();
  for (const o of mine) {
    const key = orderKey(o);
    budget.set(key, (budget.get(key) ?? 0) + 1);
  }
  return held.filter((o) => {
    const key = orderKey(o);
    const left = budget.get(key) ?? 0;
    if (left === 0) return true;
    budget.set(key, left - 1);
    return false;
  });
}

export type Mode =
  | { kind: "idle" }
  /** Tap-destination routing (default when manualPath is false): goal/path are filled in by
   *  findPath once a destination is tapped; null/empty until then. `anchor` is the army's hex at
   *  the moment goal/path were computed — confirm() compares it against the army's then-current
   *  hex to detect a tick having moved the army since, and re-routes before queuing if so. */
  | { kind: "dest"; armyId: number; anchor: number; goal: number | null; path: number[] }
  /** Manual waypoint-by-waypoint routing (manualPath toggle), unchanged from the original flow. */
  | { kind: "path"; armyId: number; hexes: number[] }
  | { kind: "garrison" };

/**
 * Every way a tap can be refused. Exported so the message map that renders these (main.ts's
 * PATH_ERROR_MESSAGES) is keyed off THIS union rather than a hand-copied duplicate of it: a new
 * reason without a message is then a compile error, not a hint that renders as "undefined".
 */
export type PathErrorReason =
  | "unreachable"
  | "cap"
  | "unloaded"
  | "occupied"
  | "move-queued"
  | "disband-queued"
  // Issue #498: refusals that used to be silent returns. A wrong tap in a placement mode has to
  // explain itself, or the player cannot tell a refused tap from a mis-aimed one.
  | "not-yours"
  | "not-adjacent"
  | "water"
  // Issue #509: a destination the army already occupies. findPath answers start === goal with
  // `{ path: [] }` — a SUCCESS carrying no route — which is the only way an empty path arises.
  | "same-hex";

// These take AppState rather than Store because they only ever read state, and DOM renderers
// (panel.ts) are handed an AppState snapshot, not the Store itself.
/** Reads a hex's terrain id from the loaded chunk, or null if unset/unloaded. */
export function terrainAt(s: AppState, hex: number): number | null {
  return planeAt(s, hex, (c) => c.terrain);
}

/**
 * The state of the edge between two adjacent hexes, read from the loaded chunks (round 8).
 *
 * The chunk that OWNS the edge is the one asked, which may not be the chunk either endpoint was
 * fetched from — `edgeBetween` works that out; this only supplies the bytes. An unloaded owner
 * answers 0, which reads as "no wall": see the note on chunk.ts's own edgeBetween.
 */
export function edgeStateBetween(s: AppState, a: number, b: number): number {
  const meta = s.meta;
  if (!meta) return 0;
  return edgeBetween(a, b, meta.width, meta.height, (hex) => planeAt(s, hex, (c) => c.edges));
}

/** Reads a hex's owner (empire id, 0 = unowned) from the loaded chunk, or null if unloaded. */
export function ownerAt(s: AppState, hex: number): number | null {
  return planeAt(s, hex, (c) => c.owner);
}

/**
 * Reads a hex's control from the loaded chunk, or null if unloaded.
 *
 * Control is what an occupier has to grind down before the hex changes hands (EmissionPass): a
 * capital starts at `Spawn.CAPITAL_CONTROL` and the defenders top it up while they live. It was
 * already on the wire, decoded, and used by nothing — the siege estimate (#559) is the first
 * reader.
 */
export function controlAt(s: AppState, hex: number): number | null {
  return planeAt(s, hex, (c) => c.control);
}

/**
 * Whether the logged-in empire still holds its own capital, or `null` when that cannot be
 * answered yet — no meta, no empire, or the capital's chunk not loaded.
 *
 * A real precondition, not a curiosity: the sim refuses a recruit outright when the capital is
 * not owned (`TickPipeline.applyRecruitArmy` — "recruit: capital not owned") and charges nothing,
 * while the server's /orders validation checks only the strength range, so such an order is
 * accepted, queued, and silently dies at the tick. The client can answer this without a new meta
 * field: every chunk is loaded at startup (main.ts's loadAllChunks) and the changed ones refetch
 * each tick, so ownership is already here.
 *
 * The `null` is load-bearing — callers must treat "unknown" as "assume held" rather than
 * announcing a lost capital to every player during the first load (#438).
 */
export function ownsCapital(s: AppState): boolean | null {
  const myId = s.meta?.me?.empireId;
  if (myId === undefined) return null;
  const capitalHex = s.meta?.empires.find((e) => e.id === myId)?.capitalHex;
  if (capitalHex === undefined) return null;
  const owner = ownerAt(s, capitalHex);
  return owner === null ? null : owner === myId;
}

function planeAt(
  s: AppState,
  hex: number,
  plane: (c: Chunk) => Uint8Array
): number | null {
  const meta = s.meta;
  if (!meta) return null;

  const col = hex % meta.width;
  const row = Math.floor(hex / meta.width);
  const cx = Math.floor(col / CHUNK_SIZE);
  const cy = Math.floor(row / CHUNK_SIZE);
  const chunk = s.chunks.get(chunkId(cx, cy, meta.chunksX));
  if (!chunk) return null;

  const localX = col % CHUNK_SIZE;
  const localY = row % CHUNK_SIZE;
  return plane(chunk)[localY * CHUNK_SIZE + localX];
}

/** Strength of the garrison a garrison tap builds. Exported so the toolbar can price the action
 *  it starts (#186) — a strength, not a price; the rate it is multiplied by comes from meta. */
export const GARRISON_STRENGTH = 50;
/** Strength of the one-tap Recruit action, shared by the toolbar's button and the panel's
 *  empty-Forces row (#422) so the two cannot describe different actions. A strength, not a
 *  price — the price is always orderCost() against meta. */
export const RECRUIT_STRENGTH = 100;

/**
 * Strength one Reinforce adds to an army already standing at the capital (issue #709). Half a
 * Recruit, and the same shape as every other one-tap action here: a STRENGTH, not a price — the
 * price is always orderCost() against meta (#186).
 *
 * Fixed rather than chosen, because every buying action in this product is one tap at a stated
 * size, and an amount picker would be a new interaction pattern rather than the missing control
 * the issue asks for. The order type takes any amount, so a picker later needs no server change.
 */
export const REINFORCE_STRENGTH = 50;

/**
 * Pure state machine driving tap-based order construction. Holds no DOM
 * references; UI (main.ts) wires button clicks to these methods and taps
 * (via MapRenderer.hexAt) to tapHex, then reflects `mode`/`store`/`sendState`
 * state back into the toolbar and map overlay via
 * onModeChange/onSendStateChange/store.subscribe.
 *
 * Every action that used to just queue an order (confirming a move, a
 * garrison tap, recruit, disband) now queues AND immediately submits: there
 * is no separate manual "Submit" step. See send()/submit() below for the
 * queue-then-POST-the-full-set mechanics and sendState's idle/sending/failed
 * lifecycle.
 */
/** Where a submit stands: nothing in flight, one in flight, or one that gave up (issue #851 gave
 *  this a name so the panel can render it, rather than inferring it from which array an order is
 *  in — a failed send leaves the order pending on purpose). */
export type SendState = "idle" | "sending" | "failed";

export class OrderBuilder {
  mode: Mode = { kind: "idle" };
  /** Called after every mode transition (not on recruit, which doesn't change mode). */
  onModeChange?: () => void;

  private manualPathOn = false;

  /**
   * Toolbar toggle: false (default) -> idle+tap-own-army enters "dest" mode; true -> "path" mode.
   *
   * Setting it re-reads the move ALREADY in progress (issue #497), rather than only deciding what
   * the next selection starts. It used to be a plain field consulted once, in [enterMoveMode], so
   * toggling after picking an army lit the button (`aria-pressed`, `.active`) over a mode that was
   * still auto-routing: the same lit button meant two different things depending on the order of
   * operations, and nothing on screen distinguished them (playtest #496 obs 1). The taps consult
   * `mode`, so the toggle has to move `mode`.
   *
   * The planned route survives the switch in both directions. `findPath`'s route is a chain of
   * adjacent steps from the army — precisely what path mode's `hexes` holds — so the two forms
   * carry the same march, and a player who toggles to check what the other gesture does should
   * not be punished by losing their work. Idle and garrison modes have no move to re-read.
   */
  get manualPath(): boolean {
    return this.manualPathOn;
  }

  set manualPath(on: boolean) {
    if (on === this.manualPathOn) return;
    this.manualPathOn = on;
    if (on && this.mode.kind === "dest") {
      this.setMode({ kind: "path", armyId: this.mode.armyId, hexes: this.mode.path });
      return;
    }
    if (!on && this.mode.kind === "path") {
      const { armyId, hexes } = this.mode;
      const army = this.store.state.meta?.me?.armies.find((a) => a.id === armyId);
      // No army to anchor against (it died mid-plan) leaves the mode as it is: cancel/confirm
      // already handle a vanished army, and inventing an anchor here would only invent a route.
      if (!army) return;
      this.setMode({
        kind: "dest",
        armyId,
        anchor: army.hex,
        goal: hexes.length > 0 ? hexes[hexes.length - 1] : null,
        path: hexes
      });
    }
  }

  /** Drives the toolbar's status line / Retry banner. See send(). */
  sendState: SendState = "idle";
  onSendStateChange?: () => void;
  /** Serializes every send() call — see send()'s docstring for why. */
  private sendChain: Promise<void> = Promise.resolve();

  /** Fired when a tap cannot become an order and the player should hear why: a dest-mode tap
   *  that failed to route (findPath came back with no path), a garrison-mode tap on a hex
   *  that already carries one ("occupied" — the order would only die at the next tick, issue
   *  #184), or a disband/move pair for one army ("move-queued"/"disband-queued" — two
   *  incompatible intents, refused rather than silently resolved, issue #285). Mode is left
   *  unchanged either way. `hex` is the tapped hex. main.ts uses this to
   *  flash a transient hint near the status line and a brief red flash on `hex` itself. */
  /**
   * Fired with the hex when a garrison tap actually queues one — never for a tap that is refused
   * (unowned hex, or one already carrying a garrison), because nothing was bought or spent then.
   *
   * A seam rather than a return value because the commit lives here while the acknowledgment
   * surface lives in the toolbar (issue #458): Garrison has Recruit's commit-without-Confirm
   * contract and spends 400 the same way, and the silence costs MORE here, since choosing where
   * is the whole action. Modelled on onPathError, which already exists for exactly this shape of
   * "tell the UI what just happened at a hex".
   */
  onGarrisonPlaced?: (hex: number) => void;

  /**
   * Fired with the hex when an IDLE tap lands on forces that are not mine — the answer to "what
   * am I up against", which no surface gave at all (issue #503). A seam like onGarrisonPlaced:
   * the tap is decided here, the wording and the pill belong to the toolbar (which is also why
   * this carries a hex rather than a string — the formatter lives in ui/orders.ts, which imports
   * THIS module, so reaching for it here would close an import cycle).
   *
   * Read-only by design: an enemy force is not mine to command, so nothing is selected and no
   * mode is entered. Idle only — in dest mode that same tap is a destination and in garrison mode
   * a placement, and talking over the action the player is taking would be worse than silence.
   */
  onForceInspect?: (hex: number) => void;

  /**
   * Fired with the hex when an IDLE tap lands on a city and no foreign force is standing there —
   * the answer to "which city do I take next", which had nowhere to live (issue #700).
   *
   * Every other surface answers only for cities you already hold: the Empire tab's list filters
   * to your own and the scoreboard counts without naming. A city you do not hold — a NEUTRAL one
   * above all, free income for whoever walks onto it — was an unlabelled mark, and this tap did
   * nothing at all.
   *
   * A seam like onForceInspect, and for the same reasons: read-only (a city is not a unit to
   * command, so nothing is selected and no mode is entered), idle-only (in dest mode the tap is a
   * destination and talking over the action would be worse than silence), and carrying a hex
   * rather than a string, because the formatter lives in ui/orders.ts, which imports THIS module.
   *
   * The force seam wins a hex carrying both: what stands there decides a fight, and the toolbar
   * says both facts in one pill.
   */
  onCityInspect?: (hex: number) => void;

  onPathError?: (reason: PathErrorReason, hex: number) => void;

  constructor(private readonly store: Store) {}

  /** Whether the desired next-tick set (submitted + pending) holds an order matching `pred`. */
  private queuedOrder(pred: (o: OrderDto) => boolean): boolean {
    return this.store.state.pendingOrders.some(pred) || this.store.state.submittedOrders.some(pred);
  }

  private setMode(mode: Mode): void {
    this.mode = mode;
    this.onModeChange?.();
  }

  tapHex(hex: number): void {
    switch (this.mode.kind) {
      case "idle":
        this.tapIdle(hex);
        return;
      case "dest":
        this.tapDest(hex);
        return;
      case "path":
        this.tapPath(hex);
        return;
      case "garrison":
        this.tapGarrison(hex);
        return;
    }
  }

  private tapIdle(hex: number): void {
    const army = this.store.state.meta?.me?.armies.find((a) => a.hex === hex);
    if (army) {
      this.enterMoveMode(army);
      return;
    }
    // Garrisons are selectable but immobile: selecting one enters no mode, it just makes the
    // thing you tapped the thing the ring and the panel are talking about.
    const garrison = this.store.state.meta?.me?.garrisons.find((g) => g.hex === hex);
    if (garrison) {
      this.store.select({ kind: "garrison", id: garrison.id });
      return;
    }
    // Not mine, but not nothing either: report what stands there before treating the tap as a
    // miss (issue #503). The hex under the marker rather than a marker-space hit test — the
    // foreign floor is MIN_ENEMY_SCREEN_PX (4.5px), so the #420 mismatch this would guard against
    // only opens up at a zoom where the player is reading a continent, not a battle.
    if (this.foreignForceStandsAt(hex)) {
      this.onForceInspect?.(hex);
      return;
    }
    // A city is worth reporting whoever holds it (issue #700) — including one of mine, since the
    // Empire tab's row is a list entry and this is the map answering where the player is looking.
    if (this.store.state.meta?.cities?.some((c) => c.hex === hex)) {
      this.onCityInspect?.(hex);
      return;
    }
    this.store.select(null); // tapping empty ground clears the selection
  }

  /**
   * Selects `armyId` and enters move mode exactly as tapping that army's marker in idle mode
   * would — the panel's Move button routes through here so the two entry points can't drift
   * apart. No-op when the id is not one of my armies.
   */
  selectArmyForMove(armyId: number): void {
    const army = this.store.state.meta?.me?.armies.find((a) => a.id === armyId);
    if (!army) return;
    this.enterMoveMode(army);
  }

  /** Shared by tapIdle and selectArmyForMove: select the army, then enter the mode the
   *  manualPath toggle calls for (waypoint-by-waypoint, or tap-destination routing). */
  private enterMoveMode(army: { id: number; hex: number }): void {
    this.store.select({ kind: "army", id: army.id });
    this.setMode(
      this.manualPath
        ? { kind: "path", armyId: army.id, hexes: [] }
        : { kind: "dest", armyId: army.id, anchor: army.hex, goal: null, path: [] }
    );
  }

  /**
   * dest mode: routes from the army's CURRENT hex (not the previous goal, so re-tapping after a
   * successful route still starts from where the army actually stands) to the tapped hex via
   * findPath. A successful route replaces goal/path; a failed one (unreachable/cap/unloaded)
   * fires onPathError and leaves the mode untouched, per findPath's PathResult contract.
   */
  private tapDest(hex: number): void {
    if (this.mode.kind !== "dest") return;
    const { armyId } = this.mode;
    const meta = this.store.state.meta;
    const army = meta?.me?.armies.find((a) => a.id === armyId);
    if (!meta || !army) return;

    const result = findPath(
      (h) => terrainAt(this.store.state, h),
      meta.width,
      meta.height,
      army.hex,
      hex,
      undefined,
      meta.terrainMoveCost,
      (a, b) => edgeStateBetween(this.store.state, a, b)
    );
    if (result.path === null) {
      this.onPathError?.(result.reason ?? "unreachable", hex);
      return;
    }
    // A SUCCESS with no route: findPath returns `{ path: [] }` when start === goal, i.e. the
    // player tapped the hex the army already stands on. Storing that as a goal is what lit
    // Confirm over nothing (issue #509) — #219's symptom through a different door. Refuse it
    // here, like any other tap that cannot become an order, and leave the mode alone.
    if (result.path.length === 0) {
      this.onPathError?.("same-hex", hex);
      return;
    }
    this.setMode({ kind: "dest", armyId, anchor: army.hex, goal: hex, path: result.path });
  }

  private tapPath(hex: number): void {
    if (this.mode.kind !== "path") return;
    const { armyId, hexes } = this.mode;
    const meta = this.store.state.meta;
    const army = meta?.me?.armies.find((a) => a.id === armyId);
    if (!meta || !army) return;

    const fromHex = hexes.length > 0 ? hexes[hexes.length - 1] : army.hex;
    const neighbors = neighborsOddR(fromHex, meta.width, meta.height);
    if (!neighbors.includes(hex)) {
      this.onPathError?.("not-adjacent", hex);
      return;
    }

    const terrain = terrainAt(this.store.state, hex);
    if (terrain === null) {
      this.onPathError?.("unloaded", hex);
      return;
    }
    if (terrain === TERRAIN_WATER) {
      this.onPathError?.("water", hex);
      return;
    }

    this.setMode({ kind: "path", armyId, hexes: [...hexes, hex] });
  }

  /** Whether any empire but mine has an army or a garrison on `hex` — the existence question,
   *  which is this module's to answer; ui/orders.ts's foreignForceAt words the same facts. */
  private foreignForceStandsAt(hex: number): boolean {
    const meta = this.store.state.meta;
    if (!meta) return false;
    return meta.forces.some(
      (f) =>
        f.empireId !== meta.me?.empireId &&
        (f.armies.some((a) => a.hex === hex) || f.garrisons.some((g) => g.hex === hex))
    );
  }

  private tapGarrison(hex: number): void {
    const myEmpireId = this.store.state.meta?.me?.empireId;
    if (myEmpireId === undefined) return;
    const owner = ownerAt(this.store.state, hex);
    if (owner === null || owner !== myEmpireId) {
      // Open sea and foreign land are one refusal from the player's side ("that isn't yours"),
      // so they read as one message rather than two — the toolbar already told them to tap one
      // of THEIR hexes, and this says which half of that they missed (issue #498).
      this.onPathError?.("not-yours", hex);
      return;
    }

    // The sim will reject a second garrison on the same hex a whole tick later, invisibly at
    // queue time (issue #184) — the client already knows, so refuse at the tap and say why.
    // ANY garrison counts, whoever owns it: the sim's predicate is `s.garrisons.any { it.hex ==
    // order.hex }`, and an enemy garrison on a hex you own is reachable (an ownership flip does
    // not remove the garrison standing there). meta.forces carries every empire's garrisons.
    // Mode stays, like a failed dest-mode tap: the player will want to pick another hex.
    const meta = this.store.state.meta;
    const occupied =
      meta?.me?.garrisons.some((g) => g.hex === hex) === true ||
      meta?.forces.some((f) => f.garrisons.some((g) => g.hex === hex)) === true;
    if (occupied) {
      this.onPathError?.("occupied", hex);
      return;
    }

    this.store.queueOrder({ type: "garrison", hex, strength: GARRISON_STRENGTH });
    this.setMode({ kind: "idle" });
    this.onGarrisonPlaced?.(hex);
    void this.send();
  }

  /** dest mode: clears goal/path (stays in dest mode). path mode: drops the most recently added
   *  waypoint. No-op elsewhere. */
  undoWaypoint(): void {
    if (this.mode.kind === "dest") {
      this.setMode({ kind: "dest", armyId: this.mode.armyId, anchor: this.mode.anchor, goal: null, path: [] });
      return;
    }
    if (this.mode.kind === "path") {
      this.setMode({ kind: "path", armyId: this.mode.armyId, hexes: this.mode.hexes.slice(0, -1) });
    }
  }

  /**
   * dest mode: mode.path was computed against `mode.anchor` (the army's hex at tap time), which
   * can go stale if a tick lands — moving the army — before Confirm is pressed. If the army's
   * current hex still matches `anchor`, returns `mode` unchanged; otherwise re-routes from the
   * army's current hex to the same goal so confirm() never queues a path that starts somewhere
   * the army no longer is. Returns null if a required re-route fails (onPathError already fired;
   * caller should abort and leave `this.mode` untouched — the stale mode is left in place rather
   * than cleared, so the player can see what was tried and pick a new destination).
   */
  private reanchorDest(mode: Extract<Mode, { kind: "dest" }>): Extract<Mode, { kind: "dest" }> | null {
    if (mode.goal === null) return mode;
    const meta = this.store.state.meta;
    const army = meta?.me?.armies.find((a) => a.id === mode.armyId);
    if (!meta || !army || army.hex === mode.anchor) return mode;

    const result = findPath(
      (h) => terrainAt(this.store.state, h),
      meta.width,
      meta.height,
      army.hex,
      mode.goal,
      undefined,
      meta.terrainMoveCost,
      (a, b) => edgeStateBetween(this.store.state, a, b)
    );
    if (result.path === null) {
      this.onPathError?.(result.reason ?? "unreachable", mode.goal);
      return null;
    }
    return { kind: "dest", armyId: mode.armyId, anchor: army.hex, goal: mode.goal, path: result.path };
  }

  /**
   * dest/path mode: queues the move (dest's routed path — re-anchored first if the army moved
   * since it was computed, see reanchorDest — or path mode's manual waypoints; skipped if empty)
   * and immediately submits the full order set (see send()), then returns to idle. No-op in
   * idle/garrison mode (nothing queued, nothing sent, mode untouched). If a required re-anchor
   * fails, also nothing queued/sent, but the mode is left as dest (not idle) so the failed route
   * stays visible instead of silently vanishing.
   */
  async confirm(): Promise<void> {
    if (this.mode.kind !== "dest" && this.mode.kind !== "path") return;

    // A move for an army already set to disband is the other half of #285's cross-type
    // conflict: refuse before queueing, and leave the mode standing (like a failed re-anchor)
    // so the refused attempt stays visible instead of silently vanishing.
    const movingArmyId = this.mode.armyId;
    if (this.queuedOrder((o) => o.type === "disband_army" && o.armyId === movingArmyId)) {
      const hex = this.store.state.meta?.me?.armies.find((a) => a.id === movingArmyId)?.hex;
      if (hex !== undefined) this.onPathError?.("disband-queued", hex);
      return;
    }

    let order: OrderDto | null = null;
    if (this.mode.kind === "dest") {
      const fresh = this.reanchorDest(this.mode);
      if (!fresh) return; // stale route couldn't be recomputed; stay put, nothing queued/sent
      if (fresh.goal !== null && fresh.path.length === 0) {
        // Belt to tapDest's braces (issue #509). The gate above should mean we never get here,
        // but the re-anchor can also land on an empty route — an army that reached its goal on
        // the tick before Confirm. Falling through would clear the plan, queue nothing, send
        // nothing and say nothing, which is precisely the failure being fixed. Mode stays, like
        // a failed re-anchor: a plan that vanishes is what made this read as a sent order.
        this.onPathError?.("same-hex", fresh.goal);
        return;
      }
      if (fresh.path.length > 0) {
        order = { type: "move", armyId: fresh.armyId, path: fresh.path };
      }
    } else if (this.mode.hexes.length > 0) {
      order = { type: "move", armyId: this.mode.armyId, path: this.mode.hexes };
    }

    this.store.select(null);
    this.setMode({ kind: "idle" });
    if (!order) return;

    this.store.queueOrder(order);
    await this.send();
  }

  /** Any mode -> idle, discarding whatever was in progress. Never touches pendingOrders. */
  cancel(): void {
    this.store.select(null);
    this.setMode({ kind: "idle" });
  }

  beginGarrison(): void {
    this.setMode({ kind: "garrison" });
  }

  /** Queues a recruit order immediately (doesn't enter a mode) and submits it. */
  recruit(strength: number): void {
    this.store.queueOrder({ type: "recruit", strength });
    void this.send();
  }

  /** Queues a disband order for an owned army immediately (doesn't enter a mode) and submits it.
   *  Refused with a hint when the army has a queued move (issue #285): a disband beside a move is
   *  two incompatible intents, and resolving it silently at the tick is the wrong answer
   *  whichever order wins — the player cancels the move first if they mean it. */
  disbandArmy(armyId: number): void {
    if (this.queuedOrder((o) => o.type === "move" && o.armyId === armyId)) {
      const hex = this.store.state.meta?.me?.armies.find((a) => a.id === armyId)?.hex;
      if (hex !== undefined) this.onPathError?.("move-queued", hex);
      return;
    }
    this.store.queueOrder({ type: "disband_army", armyId });
    void this.send();
  }

  /**
   * Queues a reinforce for an army already at the capital and submits it (issue #709).
   *
   * No mode: it is a purchase like recruit, not a gesture like a move. The at-the-capital
   * precondition is the SERVER's and is enforced there; the panel simply does not offer the
   * control anywhere else, so the refusal it already writes ("the army must be at your capital")
   * stays a safety net rather than the way a player finds out.
   */
  reinforceArmy(armyId: number, amount: number): void {
    this.store.queueOrder({ type: "reinforce", armyId, amount });
    void this.send();
  }

  /** Queues a disband order for an owned garrison immediately (doesn't enter a mode) and submits it. */
  disbandGarrison(garrisonId: number): void {
    this.store.queueOrder({ type: "disband_garrison", garrisonId });
    void this.send();
  }

  /**
   * Re-submits the full desired next-tick set (see send()/submit()) — the toolbar's Retry button
   * calls this after a failed send left pendingOrders/submittedOrders untouched.
   */
  async retry(): Promise<void> {
    await this.send();
  }

  /**
   * Every queue-then-send action (confirm, retry, garrison tap, recruit, disband) calls send(),
   * and two of those can easily overlap in flight — e.g. recruit(100) then recruit(200) before the
   * first POST resolves. submit()'s snapshot line (`[...pendingOrders]`) runs synchronously at
   * call time, so if two submit() calls were in flight concurrently, the second's snapshot would
   * already include everything the first was about to send, and once BOTH resolved,
   * markSubmitted() would run twice for the shared orders — double-appending them into
   * submittedOrders and re-POSTing duplicates. send() prevents that by chaining onto sendChain:
   * each call's doSend() only actually runs once every earlier one has fully finished (including
   * its markSubmitted), so a later snapshot can never overlap an earlier one.
   */
  private send(): Promise<void> {
    const link = this.sendChain.then(() => this.doSend());
    this.sendChain = link;
    return link;
  }

  /**
   * Cancels a queued order and re-POSTs what's left — POST /orders REPLACES the empire's pending
   * set wholesale, so "cancel" is really "send the remaining set".
   *
   * The removal happens INSIDE the send chain, not before it, and that ordering is the whole
   * point. An in-flight doSend ends in markSubmitted, which appends its entire snapshot into
   * submittedOrders — so removing the order first and then sending lets the resolving POST put it
   * straight back, and the re-POST carries the order the player just cancelled. Chaining means the
   * removal happens after every earlier send has fully finished, markSubmitted included.
   */
  cancelOrder(o: OrderDto): Promise<void> {
    const link = this.sendChain.then(() => {
      this.store.removeOrder(o);
      return this.doSend();
    });
    this.sendChain = link;
    return link;
  }

  /**
   * sendState "sending" for the duration of submit(); "idle" on success, "failed" on any thrown
   * error. Never rethrows — submit()'s own guarantee that a failure leaves pendingOrders and
   * submittedOrders untouched (see its docstring) is exactly what makes the failed state safe to
   * retry from. Not rethrowing also keeps sendChain itself from ever getting poisoned by a
   * rejection: every later-queued send() still gets its turn regardless of an earlier failure, and
   * sendState always reflects whichever link most recently finished.
   */
  private async doSend(): Promise<void> {
    this.sendState = "sending";
    this.onSendStateChange?.();
    try {
      await this.submit();
      this.sendState = "idle";
    } catch (err) {
      console.error("Failed to submit orders", err);
      this.sendState = "failed";
    }
    this.onSendStateChange?.();
  }

  /**
   * POST /orders REPLACES the empire's entire pending list server-side, so
   * a naive incremental submit (just this round's snapshot) would silently
   * drop anything sent in an earlier round that the server hasn't consumed
   * yet (i.e. hasn't ticked over). To stay correct under that REPLACE
   * semantics, submit resends the full desired next-tick set: whatever was
   * already submittedOrders plus a fresh snapshot of pendingOrders. Only on
   * success does the snapshot move from pendingOrders into submittedOrders
   * (store.markSubmitted); submittedOrders itself is cleared later, by
   * Store.applyTick, once a tick event confirms the server consumed it.
   *
   * Anything queued while the request was in flight is left behind (not
   * sent this round, not dropped). On failure, both pendingOrders and
   * submittedOrders are left untouched and the error propagates to the
   * caller.
   *
   * The set is reconciled against the server first (#606): REPLACE semantics
   * mean a body assembled from local knowledge alone deletes whatever a
   * SECOND client of the same account queued in the meantime — which is how
   * a confirmed move vanished with no error shown to either client. Orders
   * we did not send are folded in ahead of our own, keeping the order the
   * server already had.
   */
  async submit(): Promise<void> {
    const snapshot = [...this.store.state.pendingOrders];
    const foreign = await this.reconcileWithServer();
    // submittedOrders is read AFTER the reconcile on purpose: it may have shrunk, and a body
    // assembled from the pre-reconcile list would re-post what the server has already dropped.
    // It can also be shorter than what we POST — if both clients queued a move for the same army,
    // dropSupersededMoves keeps one for the display while the body carries both. That is
    // transient (the next write converges on the display) and the server's own set is the one
    // that decides the tick.
    const nextTickOrders = [...this.store.state.submittedOrders, ...foreign, ...snapshot];
    await submitOrders(nextTickOrders);
    this.store.noteServerHeld(nextTickOrders);
    this.store.markSubmitted([...foreign, ...snapshot]);
  }

  /**
   * Reads GET /orders and squares this client's queue with it, both ways. Returns the orders the
   * server holds that this client did not put there — i.e. what another client of the same
   * account has queued since our last write — for the caller to fold into its POST.
   *
   * The other direction is done here: anything this client believed the server held and the
   * server no longer does is dropped from submittedOrders. Adding without dropping was the first
   * cut's asymmetry (#606 review) and it opened the mirror of the very bug being fixed — having
   * adopted another client's order, we would keep re-posting it after that client cancelled it,
   * silently resurrecting an order a player explicitly took back. It also matters across a tick
   * this client has not been told about yet: `held` is then empty, everything submitted is gone,
   * and the POST carries only the new snapshot instead of re-queuing what the tick just consumed.
   *
   * Both directions are measured against store.serverHeld (what we last read or POSTed), never
   * against what we currently display: a cancel removes the order from the display first and only
   * then POSTs the remainder, so diffing against the display would adopt the cancelled order
   * straight back and undo the cancel. For the same reason this client's own in-flight cancel is
   * never "gone": at reconcile time the server still holds it, so it sits in both sets.
   *
   * A failure here propagates: submit() runs inside doSend, which turns it into sendState
   * "failed" and the toolbar's Retry. That is deliberate — a write that cannot first learn what
   * the server holds is the exact write that silently destroyed another client's order (#606),
   * and refusing it loudly beats performing it quietly.
   */
  private async reconcileWithServer(): Promise<OrderDto[]> {
    const held = await getOrders();
    const foreign = notMine(held, this.store.serverHeld);
    const gone = notMine(this.store.serverHeld, held);
    this.store.dropSubmitted(matchByKey(this.store.state.submittedOrders, gone));
    this.store.noteServerHeld(held);
    return foreign;
  }

  /**
   * Squares the queue with the server without writing: pulls in anything another client has
   * queued since this one last looked, and drops anything the server has stopped holding.
   * main.ts calls it when the Empire tab is shown, so opening the drawer stops being a source of
   * stale claims — the first client used to go on displaying a move the server had already
   * dropped, and the second used to read "No orders queued" over a server that held one (#606).
   *
   * Chained onto sendChain like every other queue mutation, so it can never interleave with an
   * in-flight submit's markSubmitted. Never rejects and never touches sendState: this is a read,
   * and a failed read must not present itself to the player as an unsent order.
   */
  refreshQueue(): Promise<void> {
    const link = this.sendChain.then(async () => {
      try {
        const foreign = await this.reconcileWithServer();
        if (foreign.length > 0) this.store.markSubmitted(foreign);
      } catch (err) {
        console.error("Failed to refresh the order queue", err);
      }
    });
    this.sendChain = link;
    return link;
  }
}
