// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { CHUNK_SIZE, decodeChunk } from "../src/chunk";
import type { Chunk } from "../src/chunk";
import type { Meta } from "../src/net";
import { OrderBuilder } from "../src/orders";
import { Store } from "../src/store";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { attachIdleFocusHint, describeCursorHex, IDLE_FOCUS_HINT, KeyboardCursor } from "../src/keyboardCursor";

const W = 64;
const H = 64;
const at = (row: number, col: number): number => row * W + col;

const ARMY_HEX = at(10, 10);
const CAPITAL_HEX = at(12, 12);

/** Chunk (0,0), plains everywhere and owned by empire 1 — so routing works and Garrison is legal. */
function ownedPlains(): Chunk {
  const buf = new ArrayBuffer(12 + CHUNK_SIZE * CHUNK_SIZE * 3);
  const dv = new DataView(buf);
  dv.setInt32(0, 0);
  dv.setInt32(4, 0);
  dv.setInt32(8, 12); // same tick as meta, or the store drops the chunk as stale
  const bytes = new Uint8Array(buf);
  for (let i = 0; i < CHUNK_SIZE * CHUNK_SIZE; i++) {
    bytes[12 + i * 3] = 1; // plains
    bytes[12 + i * 3 + 1] = 1; // owner: empire 1
  }
  return decodeChunk(buf);
}

function meta(): Meta {
  return {
    width: W, height: H, chunkSize: CHUNK_SIZE, chunksX: 1, chunksY: 1,
    tick: 12, nextTickAt: "2026-08-18T21:00:00Z", tickMinutes: 180,
    terrainMoveCost: [-1, 1, 2, 2, 4], armyMovePointsPerTick: 30, supplyFreeRadius: 40, decayPerTick: 3,
    armyCostPerStrength: 10, garrisonCostPerStrength: 8,
    empires: [{ id: 1, name: "Aurelia", eliminated: false, capitalHex: CAPITAL_HEX, area: 500, color: "#e6194b" }],
    me: { empireId: 1, treasury: 50000, armies: [{ id: 7, hex: ARMY_HEX, strength: 100, path: [] }], garrisons: [] },
    forces: []
  };
}

function harness(): { store: Store; builder: OrderBuilder; cursor: KeyboardCursor; seen: (number | null)[] } {
  const store = new Store();
  store.setMeta(meta());
  store.putChunk(ownedPlains());
  const builder = new OrderBuilder(store);
  const seen: (number | null)[] = [];
  const cursor = new KeyboardCursor(builder, {
    world: () => ({ width: W, height: H }),
    armyHex: (id) => store.state.meta?.me?.armies.find((a) => a.id === id)?.hex ?? null,
    capitalHex: () => store.state.meta?.empires.find((e) => e.id === store.state.meta?.me?.empireId)?.capitalHex ?? null,
    onCursor: (hex) => seen.push(hex)
  });
  builder.onModeChange = () => cursor.syncMode();
  return { store, builder, cursor, seen };
}

const key = (k: string, opts: KeyboardEventInit = {}): KeyboardEvent =>
  new KeyboardEvent("keydown", { key: k, cancelable: true, ...opts });

describe("KeyboardCursor (issue #613)", () => {
  // The acceptance test from the issue: playtest #612 reached "Choose a destination — then
  // Confirm." and no key did anything, because the map could not take focus and there was no
  // binding to find. Move must now complete without a pointer.
  it("Move: three arrows and Enter route the army to the hex three east", () => {
    const { builder, cursor } = harness();

    builder.selectArmyForMove(7);
    expect(builder.mode.kind).toBe("dest");
    expect(cursor.hex).toBe(ARMY_HEX);

    expect(cursor.handleKey(key("ArrowRight"))).toBe(true);
    cursor.handleKey(key("ArrowRight"));
    cursor.handleKey(key("ArrowRight"));
    expect(cursor.hex).toBe(ARMY_HEX + 3);

    cursor.handleKey(key("Enter"));

    expect(builder.mode).toMatchObject({ kind: "dest", armyId: 7, goal: ARMY_HEX + 3 });
    expect(builder.mode.kind === "dest" && builder.mode.path.length).toBeGreaterThan(0);
  });

  it("Garrison: the cursor starts on the capital and Enter queues the order there", () => {
    const { store, builder, cursor } = harness();

    builder.beginGarrison();
    expect(builder.mode.kind).toBe("garrison");
    expect(cursor.hex).toBe(CAPITAL_HEX);

    cursor.handleKey(key("Enter"));

    expect(store.state.pendingOrders).toEqual([
      expect.objectContaining({ type: "garrison", hex: CAPITAL_HEX })
    ]);
  });

  it("Manual path: Enter on two adjacent hexes appends two waypoints", () => {
    const { builder, cursor } = harness();
    builder.manualPath = true;

    builder.selectArmyForMove(7);
    expect(builder.mode.kind).toBe("path");

    cursor.handleKey(key("ArrowRight"));
    cursor.handleKey(key("Enter"));
    cursor.handleKey(key("ArrowRight"));
    cursor.handleKey(key("Enter"));

    expect(builder.mode).toEqual({ kind: "path", armyId: 7, hexes: [ARMY_HEX + 1, ARMY_HEX + 2] });
  });

  it("Space chooses too — the other key a button-shaped control answers to", () => {
    const { builder, cursor } = harness();
    builder.selectArmyForMove(7);
    cursor.handleKey(key("ArrowDown"));

    cursor.handleKey(key(" "));

    expect(builder.mode).toMatchObject({ kind: "dest", goal: ARMY_HEX + W });
  });

  it("Escape cancels the mode and clears the cursor, like the toolbar's Cancel", () => {
    const { builder, cursor, seen } = harness();
    builder.selectArmyForMove(7);
    cursor.handleKey(key("ArrowRight"));

    expect(cursor.handleKey(key("Escape"))).toBe(true);

    expect(builder.mode.kind).toBe("idle");
    expect(cursor.hex).toBeNull();
    expect(seen[seen.length - 1]).toBeNull();
  });

  // Shift is the long stride the issue asks for; near an edge it should travel as far as it can
  // rather than refusing the whole jump.
  it("Shift+Arrow moves ten hexes, stopping at the world edge", () => {
    const { builder, cursor } = harness();
    builder.selectArmyForMove(7);

    cursor.handleKey(key("ArrowRight", { shiftKey: true }));
    expect(cursor.hex).toBe(ARMY_HEX + 10);

    cursor.handleKey(key("ArrowLeft", { shiftKey: true }));
    cursor.handleKey(key("ArrowLeft", { shiftKey: true }));
    // Row 10 starts at column 0; the second long stride runs out of world after 10 columns.
    expect(cursor.hex).toBe(at(10, 0));
  });

  it("ignores arrows that would leave the world, and reports every real move", () => {
    const { builder, cursor, seen } = harness();
    builder.selectArmyForMove(7);
    seen.length = 0;

    cursor.handleKey(key("ArrowUp"));
    expect(seen).toEqual([ARMY_HEX - W]);

    for (let i = 0; i < 20; i++) cursor.handleKey(key("ArrowUp"));
    expect(cursor.hex).toBe(ARMY_HEX % W); // row 0, same column
    const beforeEdge = seen.length;
    cursor.handleKey(key("ArrowUp"));
    expect(seen.length, "an ignored step should not report a move").toBe(beforeEdge);
  });

  it("stays out of the way in idle mode — the map's own keys are not ours to take", () => {
    const { cursor } = harness();

    expect(cursor.hex).toBeNull();
    expect(cursor.handleKey(key("ArrowRight"))).toBe(false);
    expect(cursor.handleKey(key("Enter"))).toBe(false);
    expect(cursor.handleKey(key("Escape"))).toBe(false);
  });

  it("leaves keys it does not own alone, so typing never gets swallowed", () => {
    const { builder, cursor } = harness();
    builder.selectArmyForMove(7);

    expect(cursor.handleKey(key("a"))).toBe(false);
    expect(cursor.handleKey(key("Tab"))).toBe(false);
  });

  it("re-anchors on the army when a new Move starts", () => {
    const { builder, cursor } = harness();
    builder.selectArmyForMove(7);
    cursor.handleKey(key("ArrowRight"));
    cursor.handleKey(key("Escape"));

    builder.selectArmyForMove(7);

    expect(cursor.hex).toBe(ARMY_HEX);
  });
});

describe("describeCursorHex — what a player who cannot see the highlight hears (issue #613)", () => {
  const state = (): ReturnType<typeof buildState> => buildState();
  function buildState() {
    const store = new Store();
    store.setMeta(meta());
    store.putChunk(ownedPlains());
    return store;
  }

  it("names the terrain in the Legend's own words, and says the land is yours", () => {
    expect(describeCursorHex(state().state, ARMY_HEX)).toBe("Plains, yours");
  });

  /**
   * Your own capital was just "Plains, yours" (issue #980, playtest #979) — the hex the
   * elimination rule turns on, where Recruit and Garrison land, named by its marker alone. In
   * Garrison mode this sentence is the only text confirmation before the tap.
   */
  describe("names your own capital (issue #980)", () => {
    it("says it is your capital", () => {
      expect(describeCursorHex(state().state, CAPITAL_HEX)).toBe("Plains, your capital");
    });

    it("keeps the distance from the commanding army after it", () => {
      const said = describeCursorHex(state().state, CAPITAL_HEX, { hex: ARMY_HEX, armyId: 7 });
      expect(said.startsWith("Plains, your capital — ")).toBe(true);
      expect(said).toMatch(/from Army 1$/);
    });

    it("an ordinary own hex does not say it", () => {
      expect(describeCursorHex(state().state, ARMY_HEX)).not.toContain("capital");
    });

    it("an own city hex does not say it either", () => {
      const store = buildState();
      store.setMeta({ ...meta(), cities: [{ id: 3, name: "Karsk", hex: ARMY_HEX, ownerEmpireId: 1, discoveredTick: 4 }] });
      expect(describeCursorHex(store.state, ARMY_HEX)).not.toContain("capital");
    });
  });

  /**
   * How far the cursor has walked (issue #843, playtest #842).
   *
   * The announcement carried what a hex IS and whose it is, and never where it is. A sighted
   * player reads distance off the screen — the army's marker is right there, and the route draws
   * itself between them — so the one surface built for a player who cannot do that was the one
   * surface with no position in it at all. The number arrived only after Enter committed the
   * route, which is a tick too late to be a decision.
   */
  it("says how far the cursor has walked from the army it is commanding", () => {
    const store = buildState();
    const three = at(13, 10); // three columns east of ARMY_HEX

    expect(describeCursorHex(store.state, three, { hex: ARMY_HEX, armyId: 7 })).toBe(
      "Plains, yours — 3 hexes from Army 1"
    );
  });

  it("counts one hex in the singular", () => {
    const store = buildState();

    expect(describeCursorHex(store.state, at(11, 10), { hex: ARMY_HEX, armyId: 7 })).toBe(
      "Plains, yours — 1 hex from Army 1"
    );
  });

  it("says the army is right there rather than counting zero", () => {
    // place()'s own rule at distance 0: "0 hexes from Army 1" is arithmetic, not a sentence.
    const store = buildState();

    expect(describeCursorHex(store.state, ARMY_HEX, { hex: ARMY_HEX, armyId: 7 })).toBe(
      "Plains, yours — Army 1 is here"
    );
  });

  it("names the army positionally, as every other surface does", () => {
    // panel.ts's rule: a raw id is not something a player can act on. Army 7 is the empire's
    // first army, so it is "Army 1" here exactly as it is in the drawer and the plan toolbar.
    const store = buildState();
    const said = describeCursorHex(store.state, at(12, 10), { hex: ARMY_HEX, armyId: 7 });

    expect(said).toContain("Army 1");
    expect(said).not.toContain("Army 7");
  });

  it("keeps the distance on a foreign hex, after the empire that holds it", () => {
    const store = buildState();
    store.setMeta({
      ...meta(),
      empires: [
        ...meta().empires,
        { id: 2, name: "Redmark", eliminated: false, capitalHex: 0, area: 10, color: "#3cb44b" }
      ]
    });
    const chunk = ownedPlains();
    chunk.owner[0] = 2;
    store.putChunk(chunk);

    expect(describeCursorHex(store.state, 0, { hex: ARMY_HEX, armyId: 7 })).toMatch(
      /^Plains, held by Redmark — \d+ hexes from Army 1$/
    );
  });

  it("says exactly what it said before when there is no army to measure from", () => {
    // Idle and garrison modes anchor on nothing this sentence can name, and #843 asked only for
    // the moving army. Byte-identical there, which is what keeps every test above this one true.
    expect(describeCursorHex(state().state, ARMY_HEX, null)).toBe("Plains, yours");
    expect(describeCursorHex(state().state, ARMY_HEX)).toBe("Plains, yours");
  });

  it("names the empire holding a foreign hex", () => {
    const store = buildState();
    store.setMeta({
      ...meta(),
      empires: [
        ...meta().empires,
        { id: 2, name: "Redmark", eliminated: false, capitalHex: 0, area: 10, color: "#3cb44b" }
      ]
    });
    const chunk = ownedPlains();
    chunk.owner[0] = 2;
    store.putChunk(chunk);

    expect(describeCursorHex(store.state, 0)).toBe("Plains, held by Redmark");
  });

  /**
   * Two empires sharing a display name (issue #741, playtest #740).
   *
   * #662 gave every other surface `empireLabel`, which numbers a name only when it actually
   * collides — and this one kept an inline lookup that reads the raw name, so three rivals all
   * called "Opponent" announced identically. It matters more here than anywhere #662 fixed: a
   * sighted player has colour, position and the scoreboard to tell them apart, and the reader of
   * this sentence has the sentence.
   */
  const withRivals = (names: string[]): ReturnType<typeof buildState> => {
    const store = buildState();
    store.setMeta({
      ...meta(),
      empires: [
        ...meta().empires,
        ...names.map((name, i) => ({
          id: i + 2, name, eliminated: false, capitalHex: 0, area: 10, color: "#3cb44b"
        }))
      ]
    });
    return store;
  };

  const hearAt = (store: ReturnType<typeof buildState>, owner: number): string => {
    const chunk = ownedPlains();
    chunk.owner[0] = owner;
    store.putChunk(chunk);
    return describeCursorHex(store.state, 0);
  };

  it("tells two empires sharing a name apart, exactly as every other surface does", () => {
    const store = withRivals(["Opponent", "Opponent"]);
    expect(hearAt(store, 2)).toBe("Plains, held by Opponent 1");
    expect(hearAt(store, 3)).toBe("Plains, held by Opponent 2");
  });

  it("adds no number when the name is already unique", () => {
    // empireLabel's own rule: the disambiguating number appears only where it disambiguates.
    expect(hearAt(withRivals(["Redmark", "Vermillion"]), 2)).toBe("Plains, held by Redmark");
  });

  it("never reads an internal id aloud when the client does not know the empire", () => {
    // A chunk can name an owner this client's meta has not caught up with — the stale-read shape
    // #736 hit from the other direction. "Empire 4" is an id leaking into player copy (#365), and
    // this is the one surface where the sentence is all the player gets.
    const heard = hearAt(withRivals(["Redmark"]), 4);
    expect(heard).toBe("Plains, held by another empire");
    expect(heard).not.toMatch(/Empire \d/);
  });

  it("says unclaimed for neutral ground", () => {
    const store = buildState();
    const chunk = ownedPlains();
    chunk.owner[0] = 0;
    store.putChunk(chunk);

    expect(describeCursorHex(store.state, 0)).toBe("Plains, unclaimed");
  });

  // Admitting the client cannot know yet beats guessing — the #501 rule for the unloaded case.
  it("admits an unloaded chunk instead of guessing", () => {
    const store = new Store();
    store.setMeta(meta());

    expect(describeCursorHex(store.state, ARMY_HEX)).toBe("Unloaded, unclaimed");
  });
});

/**
 * The wiring, not just the sentence (issue #843).
 *
 * main.ts mounts the whole app on import and cannot be imported by a test, so this reads its
 * source — the same thing copy.test.ts and showOnMap.test.ts already do, for the same reason. A
 * distance clause that is perfect and never passed an anchor would leave the defect exactly where
 * it was: the announcement is produced in `onCursor`, and that is the call that has to carry it.
 */
describe("the cursor's announcement is given the army to measure from (issue #843)", () => {
  const SRC = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../src/main.ts"), "utf8");

  it("passes an anchor to describeCursorHex", () => {
    const call = /describeCursorHex\(([\s\S]*?)\);/.exec(SRC);
    expect(call, "describeCursorHex is not called in main.ts — has onCursor been renamed?").not.toBeNull();
    // Three arguments, not two: state, hex, and the anchor.
    expect(call![1]).toMatch(/armyId/);
  });

  it("takes it from the mode's own army, so it follows the selection", () => {
    expect(SRC).toMatch(/mode\.kind === "dest" \|\| mode\.kind === "path"/);
    expect(SRC).toMatch(/armies\.find\(\(a\) => a\.id === mode\.armyId\)/);
  });
});

/**
 * Tabbing to the map in idle said nothing (issue #1063, playtest #1061): the cursor exists only
 * once an order is under way, so a keyboard player following the Legend pressed arrows into
 * silence. Focus in idle now says what to do first, once per focus; idle still has no cursor.
 */
describe("the map says what to do first when focused with no order under way (issue #1063)", () => {
  function wired(): { builder: OrderBuilder; cursor: KeyboardCursor; canvas: HTMLElement; live: HTMLElement; writes: string[] } {
    const { builder, cursor } = harness();
    const canvas = document.createElement("canvas");
    canvas.tabIndex = 0;
    const live = document.createElement("p");
    const writes: string[] = [];
    new MutationObserver(() => writes.push(live.textContent ?? "")).observe(live, { childList: true, characterData: true, subtree: true });
    attachIdleFocusHint(canvas, cursor, live);
    document.body.append(canvas, live);
    return { builder, cursor, canvas, live, writes };
  }
  const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

  it("focusing the map in idle announces the first step, exactly once per focus", async () => {
    const { canvas, live, writes } = wired();
    canvas.dispatchEvent(new FocusEvent("focus"));
    await flush();
    expect(live.textContent).toBe(IDLE_FOCUS_HINT);
    expect(writes.filter((w) => w === IDLE_FOCUS_HINT)).toHaveLength(1);
    expect(IDLE_FOCUS_HINT).toMatch(/army/i);
    expect(IDLE_FOCUS_HINT).toContain("☰");

    // Keys in idle stay unconsumed and write nothing (handleKey's idle rule is unchanged).
    const before = writes.length;
    canvas.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight" }));
    await flush();
    expect(writes.length).toBe(before);

    // A second focus is a second announcement.
    canvas.dispatchEvent(new FocusEvent("blur"));
    canvas.dispatchEvent(new FocusEvent("focus"));
    await flush();
    expect(live.textContent).toBe(IDLE_FOCUS_HINT);
  });

  it("focusing the map mid-order does not write the hint", async () => {
    const { builder, cursor, canvas, live } = wired();
    builder.selectArmyForMove(7);
    expect(builder.mode.kind).not.toBe("idle");
    expect(cursor.hex).not.toBeNull();
    live.textContent = "Plains, yours — Army 7 is here";
    canvas.dispatchEvent(new FocusEvent("focus"));
    await flush();
    expect(live.textContent).toBe("Plains, yours — Army 7 is here");
  });
});
