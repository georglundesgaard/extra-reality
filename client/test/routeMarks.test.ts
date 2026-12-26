import { describe, expect, it } from "vitest";
import type { Chunk } from "../src/chunk";
import { CHUNK_SIZE, chunkId } from "../src/chunk";
import { hexDistance } from "../src/danger";
import { ghostsFromOrders } from "../src/ghosts";
import type { Meta, OrderDto } from "../src/net";
import { routeMarks } from "../src/routeMarks";
import type { AppState } from "../src/store";

/**
 * The first tick-stand of a march was never marked red (issue #964, playtest #963): routeDanger's
 * one caller drew marches already under way, so the one leg the player could still change — the
 * route being planned, and the confirmed order before its first tick — carried no warning at all.
 * routeMarks is the one function all three routes now go through.
 */
const W = 200;
const hex = (col: number, row: number) => row * W + col;

/** All plains (cost 1), 3 move points a tick: a route east along row 10 stands every 3 hexes. */
function state(opts: { foes?: number[]; orders?: OrderDto[] } = {}): AppState {
  const chunk: Chunk = {
    cx: 0,
    cy: 0,
    tick: 5,
    terrain: new Uint8Array(CHUNK_SIZE * CHUNK_SIZE).fill(1),
    owner: new Uint8Array(CHUNK_SIZE * CHUNK_SIZE),
    control: new Uint8Array(CHUNK_SIZE * CHUNK_SIZE),
    edges: new Uint8Array(CHUNK_SIZE * CHUNK_SIZE)
  };
  const meta = {
    width: W, height: 140, chunkSize: CHUNK_SIZE, chunksX: 4, chunksY: 3,
    tick: 5, nextTickAt: "2026-09-30T21:00:00Z", tickMinutes: 180,
    terrainMoveCost: [-1, 1, 2, 2, 4], armyMovePointsPerTick: 3, supplyFreeRadius: 40, decayPerTick: 3,
    armyCostPerStrength: 10, garrisonCostPerStrength: 8,
    empires: [
      { id: 1, name: "Georg", eliminated: false, capitalHex: hex(10, 10), area: 500, color: "#f58231" },
      { id: 2, name: "Opponent", eliminated: false, capitalHex: hex(40, 40), area: 700, color: "#ffe119" }
    ],
    me: { empireId: 1, treasury: 5000, armies: [{ id: 2, hex: hex(10, 10), strength: 100, path: [] }], garrisons: [] },
    forces: [{ empireId: 2, armies: (opts.foes ?? []).map((h, i) => ({ id: 30 + i, hex: h, strength: 120 })), garrisons: [] }]
  } as unknown as Meta;
  return {
    meta,
    chunks: new Map([[chunkId(0, 0, meta.chunksX), chunk]]),
    selection: null,
    pendingOrders: opts.orders ?? [],
    submittedOrders: [],
    lastReport: null
  };
}

/** Six hexes east: stands at the end of tick 1 on (13,10), tick 2 on the destination (16,10). */
const ROUTE = [11, 12, 13, 14, 15, 16].map((c) => hex(c, 10));
const TICK_1_STAND = hex(13, 10);
const DEST = hex(16, 10);
/** Two rows below the tick-1 stand, and five hexes from the destination: only tick 1 is in range. */
const FOE = hex(12, 12);

describe("routeMarks: every route gets the danger tiers (issue #964)", () => {
  it("the geometry is the playtest's: tick-1 stand in contact range, destination out of it", () => {
    expect(hexDistance(TICK_1_STAND, FOE, W)).toBeLessThanOrEqual(3);
    expect(hexDistance(DEST, FOE, W)).toBeGreaterThan(3);
  });

  it("marks a planned route's tick-1 stand when it ends a tick within contact range", () => {
    const marks = routeMarks(state({ foes: [FOE] }), ROUTE);

    expect(marks.walk?.segments.map((s) => s[s.length - 1])).toEqual([TICK_1_STAND, DEST]);
    expect(marks.danger.contactStands).toEqual(new Set([TICK_1_STAND]));
  });

  it("marks a confirmed order's route the same way before its first tick", () => {
    const order: OrderDto = { type: "move", armyId: 2, path: ROUTE };
    const s = state({ foes: [FOE], orders: [order] });
    const [ghost] = ghostsFromOrders(s.pendingOrders, s.meta!);

    expect(ghost.kind).toBe("route");
    const marks = routeMarks(s, ghost.kind === "route" ? ghost.path : []);
    expect(marks.danger.contactStands).toEqual(new Set([TICK_1_STAND]));
  });

  it("marks nothing on a route whose stands are all clear", () => {
    const marks = routeMarks(state({ foes: [hex(40, 40)] }), ROUTE);

    expect(marks.danger.contactStands.size).toBe(0);
    expect(marks.danger.boundaryHexes.size).toBe(0);
    expect(marks.danger.transitHexes.size).toBe(0);
  });

  it("an empty route has no walk and no marks", () => {
    const marks = routeMarks(state({ foes: [FOE] }), []);
    expect(marks.walk).toBeNull();
    expect(marks.danger.contactStands.size).toBe(0);
  });
});
