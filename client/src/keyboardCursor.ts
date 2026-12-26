import { stepHex } from "./hexgeo";
import { ownerAt, terrainAt } from "./orders";
import type { AppState } from "./store";
import { armyLabel, empireLabel } from "./ui/orders";
import { hexDistance, ownCapitalHex } from "./ui/place";
import { TERRAIN_NAMES } from "./ui/legend";
import type { HexDirection } from "./hexgeo";
import type { Mode, OrderBuilder } from "./orders";

/**
 * The keyboard hex cursor (issue #613). Everything in the chrome was already keyboard-operable;
 * the one action Move, Manual path and Garrison all reduce to — CHOOSING A HEX — was not, because
 * the map canvas could not take focus and there was no key binding to find (playtest #612).
 *
 * This module is pure state plus a key handler, with no DOM, Pixi or camera dependency, so it can
 * be driven end to end under jsdom — the same split markerGeom.ts uses. main.ts owns the canvas
 * wiring: focus, the overlay highlight, the camera fly-to, and the live region.
 *
 * A chosen hex goes to `builder.tapHex`, exactly what a pointer tap produces (main.ts's onTap is
 * one call wide). That is deliberate rather than convenient: path mode's adjacency rule, garrison
 * mode's ownership and occupancy checks, and every refusal message come for free and cannot drift
 * from the pointer path, because there is only one path.
 */

/** How far a Shift+Arrow travels. Runs out of world gracefully — see move(). */
const LONG_STRIDE = 10;

const ARROWS: Record<string, HexDirection> = {
  ArrowLeft: "left",
  ArrowRight: "right",
  ArrowUp: "up",
  ArrowDown: "down"
};

export interface CursorEnv {
  /** World dimensions, or null before meta has loaded. */
  world(): { width: number; height: number } | null;
  /** Where army `id` stands, or null if it is not (or no longer) one of mine. */
  armyHex(id: number): number | null;
  /** My capital, or null. */
  capitalHex(): number | null;
  /** Fired on every cursor change, including the clear on cancel. */
  onCursor(hex: number | null): void;
}

export class KeyboardCursor {
  private current: number | null = null;
  /** The mode kind the cursor is anchored for, so a NEW plan re-anchors but a step does not. */
  private anchoredFor: Mode["kind"] = "idle";

  constructor(
    private readonly builder: OrderBuilder,
    private readonly env: CursorEnv
  ) {}

  get hex(): number | null {
    return this.current;
  }

  /** Whether no order is under way — the state in which the map's keys are not ours (#1063). */
  get idle(): boolean {
    return this.builder.mode.kind === "idle";
  }

  /**
   * Re-anchors the cursor for the builder's current mode: the selected army's hex when a move or
   * a manual path starts, the capital when a garrison placement starts, nothing in idle.
   *
   * Only on ENTERING a mode — `anchoredFor` is what keeps a mid-plan setMode (path mode appending
   * a waypoint re-emits "path") from yanking the cursor back to the army after every choice.
   */
  syncMode(): void {
    const mode = this.builder.mode;
    if (mode.kind === this.anchoredFor) return;
    this.anchoredFor = mode.kind;
    this.set(this.anchorFor(mode));
  }

  private anchorFor(mode: Mode): number | null {
    switch (mode.kind) {
      case "dest":
      case "path":
        return this.env.armyHex(mode.armyId);
      case "garrison":
        return this.env.capitalHex();
      case "idle":
        return null;
    }
  }

  /**
   * Handles one keydown, returning whether it was consumed (main.ts calls preventDefault only
   * then, so arrows still scroll and Escape still closes the drawer when the cursor is not live).
   *
   * Every binding is gated on an active mode: in idle the map's keys are not ours to take, and
   * swallowing Escape there would break the drawer's own handler.
   */
  handleKey(ev: KeyboardEvent): boolean {
    if (this.builder.mode.kind === "idle") return false;

    const dir = ARROWS[ev.key];
    if (dir !== undefined) return this.move(dir, ev.shiftKey ? LONG_STRIDE : 1);

    if (ev.key === "Enter" || ev.key === " ") {
      if (this.current === null) return false;
      this.builder.tapHex(this.current);
      return true;
    }

    if (ev.key === "Escape") {
      this.builder.cancel();
      return true;
    }

    return false;
  }

  /**
   * Walks up to `steps` hexes, keeping the last one inside the world: a long stride near an edge
   * travels as far as it can rather than refusing the whole jump. A step that goes nowhere at all
   * reports nothing, so the live region does not announce a move that did not happen.
   */
  private move(dir: HexDirection, steps: number): boolean {
    const world = this.env.world();
    if (world === null || this.current === null) return false;

    let hex = this.current;
    for (let i = 0; i < steps; i++) {
      const next = stepHex(hex, dir, world.width, world.height);
      if (next === null) break;
      hex = next;
    }
    if (hex === this.current) return true; // consumed, but nothing moved: we are against the edge
    this.set(hex);
    return true;
  }

  private set(hex: number | null): void {
    this.current = hex;
    this.env.onCursor(hex);
  }
}

/**
 * What the map says when it takes focus with no order under way (issue #1063, playtest #1061).
 *
 * The cursor exists only once a Move, Manual path or Garrison is in progress — handleKey ignores
 * every key in idle, by design — so a keyboard player who Tabbed to the map as the Legend said and
 * pressed the arrows got silence, with nothing saying the first step was missing. Points at the
 * Forces rows, where a Move button hands focus straight to the map with the cursor live.
 */
export const IDLE_FOCUS_HINT = "Choose an army to move first: ☰ → Forces.";

/**
 * Wires the idle hint to the map's focus: in idle, each focus writes IDLE_FOCUS_HINT to `live`,
 * once; mid-order it writes nothing, so the cursor's own announcements are left as they are. No
 * cursor is created — idle keeps its no-cursor rule. Lives here rather than in main.ts so the
 * wiring itself is under test.
 */
export function attachIdleFocusHint(canvas: HTMLElement, cursor: KeyboardCursor, live: HTMLElement): void {
  canvas.addEventListener("focus", () => {
    if (!cursor.idle) return;
    live.textContent = IDLE_FOCUS_HINT;
  });
}

/**
 * What the live region says about the hex under the cursor (issue #613) — the only description a
 * player who cannot see the highlight gets, so it carries the two facts that decide whether a hex
 * is worth choosing: what it is, and whose it is.
 *
 * Terrain words come from the Legend's own list, so the announcement and the Legend agree. An
 * unloaded chunk says so rather than guessing: "Unloaded" is honest, and #501 already settled
 * that telling the player the wrong reason is worse than admitting the client cannot know yet.
 */
export function describeCursorHex(
  s: AppState,
  hex: number,
  /** The army the cursor is commanding, so the sentence can say how far it has walked (#843). */
  from: { hex: number; armyId: number } | null = null
): string {
  const terrain = terrainAt(s, hex);
  const terrainName = terrain === null ? "Unloaded" : (TERRAIN_NAMES[terrain] ?? "Unknown");
  const owner = ownerAt(s, hex);
  if (owner === null || owner === 0) return `${terrainName}, unclaimed${walked(s, hex, from)}`;
  if (owner === s.meta?.me?.empireId) {
    // Your own capital by name (issue #980, playtest #979): it read "Plains, yours" like any other
    // hex, though it is the one the elimination rule turns on and where Recruit and Garrison land —
    // and in Garrison mode this sentence is the only text confirmation before the tap. "Your
    // capital" rather than "yours, your capital": the one already says the other.
    const isCapital = s.meta !== null && ownCapitalHex(s.meta, owner) === hex;
    return `${terrainName}, ${isCapital ? "your capital" : "yours"}${walked(s, hex, from)}`;
  }
  // `empireLabel`, not a raw name (issue #741): it adds a disambiguating number only where a name
  // actually collides, and three rivals all called "Opponent" announced identically here while
  // every other surface had told them apart since #662. This is the surface where it matters most
  // — a sighted player has colour, position and the scoreboard, and the reader of this sentence
  // has the sentence.
  //
  // An owner this client's meta does not know is named as an empire, never as its id: a chunk can
  // carry an owner byte the meta has not caught up with, and `empireLabel` answers "Empire 4" for
  // one — an internal id in player copy, the shape #365 and #736 both fixed. Handled here rather
  // than inside `empireLabel`, because that fallback is load-bearing elsewhere: several callers
  // avoid calling it for exactly the ids it would render that way, and widening it would change
  // every surface at once to fix one.
  const known = s.meta?.empires.some((e) => e.id === owner) === true;
  return `${terrainName}, held by ${known ? empireLabel(s.meta, owner) : "another empire"}${walked(s, hex, from)}`;
}

/**
 * " — 3 hexes from Army 1", or "" when there is no army to measure from (issue #843).
 *
 * A sighted player reads this off the screen: the army's marker is right there and the route
 * draws itself between the two. The one surface built for a player who cannot do that carried no
 * position at all, and the hex count arrived only after Enter committed the route — a tick after
 * the decision it informs. `hexDistance` is the same helper the plan toolbar's own line uses, so
 * the two cannot disagree about how far a march is (#537).
 *
 * At distance zero it says the army is here rather than counting nothing, which is `place()`'s
 * rule for the same situation: "0 hexes from Army 1" is arithmetic, not a sentence. The army is
 * named positionally, because a raw id is not something a player can act on (panel.ts's rule).
 */
function walked(s: AppState, hex: number, from: { hex: number; armyId: number } | null): string {
  const width = s.meta?.width;
  if (from === null || width === undefined) return "";
  const who = armyLabel(s, from.armyId);
  const steps = hexDistance(from.hex, hex, width);
  if (steps === 0) return ` — ${who} is here`;
  return ` — ${steps} ${steps === 1 ? "hex" : "hexes"} from ${who}`;
}
