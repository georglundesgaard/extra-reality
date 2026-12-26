import { describe, expect, it } from "vitest";
import { ghostsFromOrders } from "../src/ghosts";
import type { Meta } from "../src/net";

/** Own empire id 1, capital hex 500, one army id 9 at hex 100. */
function baseMeta(overrides: Partial<Meta> = {}): Meta {
  return {
    width: 200,
    height: 140,
    chunkSize: 64,
    chunksX: 4,
    chunksY: 3,
    tick: 12,
    nextTickAt: "2026-08-18T21:00:00Z",
    tickMinutes: 180,
    terrainMoveCost: [-1, 1, 2, 2, 4],
    armyMovePointsPerTick: 30,
    supplyFreeRadius: 40,
    decayPerTick: 3,
    armyCostPerStrength: 10,
    garrisonCostPerStrength: 8,
    empires: [{ id: 1, name: "A", eliminated: false, capitalHex: 500, area: 100, color: "#e6194b" }],
    me: {
      empireId: 1,
      treasury: 5000,
      armies: [{ id: 9, hex: 100, strength: 100, path: [] }],
      garrisons: []
    },
    forces: [{ empireId: 1, armies: [{ id: 9, hex: 100, strength: 100 }], garrisons: [] }],
    ...overrides
  };
}

describe("ghostsFromOrders", () => {
  const meta = baseMeta();

  it("derives a route ghost from a queued move", () => {
    expect(ghostsFromOrders([{ type: "move", armyId: 9, path: [101, 102] }], meta)).toEqual([
      { kind: "route", armyId: 9, startHex: 100, path: [101, 102] }
    ]);
  });

  it("derives garrison and recruit ghosts, skips disbands and unknown armies", () => {
    expect(
      ghostsFromOrders(
        [
          { type: "garrison", hex: 200, strength: 50 },
          { type: "recruit", strength: 100 },
          { type: "disband_army", armyId: 9 },
          { type: "move", armyId: 999, path: [1] }
        ],
        meta
      )
    ).toEqual([
      { kind: "garrison", hex: 200, strength: 50 },
      { kind: "recruit", hex: 500, strength: 100 }
    ]);
  });

  it("returns nothing when there is no `me` — a spectator has no orders to preview", () => {
    expect(ghostsFromOrders([{ type: "recruit", strength: 100 }], baseMeta({ me: null }))).toEqual([]);
  });

  it("skips a recruit when the own empire has no capital entry to land it on", () => {
    // Rather than dropping the recruit at hex 0, which is a real hex in the top-left corner.
    const orphaned = baseMeta({ empires: [] });
    expect(ghostsFromOrders([{ type: "recruit", strength: 100 }], orphaned)).toEqual([]);
  });
});
