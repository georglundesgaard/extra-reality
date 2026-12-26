import { describe, expect, it } from "vitest";
import { foreignForceHexes, hexDistance, routeDanger } from "../src/danger";
import type { Meta } from "../src/net";

// Minimal meta: only the fields foreignForceHexes reads.
function metaWith(forces: Meta["forces"], myEmpireId = 1): Meta {
  return {
    width: 200, height: 140, chunkSize: 64, chunksX: 4, chunksY: 3,
    tick: 12, nextTickAt: "2026-08-18T21:00:00Z", tickMinutes: 180,
    terrainMoveCost: [-1, 1, 2, 2, 4], armyMovePointsPerTick: 30, supplyFreeRadius: 40, decayPerTick: 3,
    armyCostPerStrength: 10, garrisonCostPerStrength: 8,
    empires: [
      { id: 1, name: "You", eliminated: false, capitalHex: 0, area: 500, color: "#e6194b" },
      { id: 2, name: "Redmark", eliminated: false, capitalHex: 9999, area: 700, color: "#3cb44b" }
    ],
    me: { empireId: myEmpireId, treasury: 5000, armies: [], garrisons: [] },
    forces
  };
}

describe("foreignForceHexes", () => {
  it("collects every hex holding another empire's army or garrison, never my own", () => {
    const m = metaWith([
      { empireId: 1, armies: [{ id: 5, hex: 100, strength: 90 }], garrisons: [{ id: 6, hex: 101, strength: 50 }] },
      { empireId: 2, armies: [{ id: 31, hex: 19749, strength: 848 }], garrisons: [{ id: 9, hex: 200, strength: 40 }] }
    ]);
    expect(foreignForceHexes(m)).toEqual(new Set([19749, 200]));
  });
});

describe("routeDanger (issue #307)", () => {
  const enemyAt = new Set([19749]);

  it("a tick-boundary notch landing on an occupied hex is lethal-tier", () => {
    // Two segments; the first ends exactly on the enemy stack's hex — the army stands beside
    // 848 strength at the boundary, which is where the sim actually fights (#306's deaths).
    const segments = [[10, 11, 19749], [12, 13]];
    const d = routeDanger([10, 11, 19749, 12, 13], segments, enemyAt, 200);
    expect(d.boundaryHexes).toEqual(new Set([19749]));
    expect(d.transitHexes).toEqual(new Set());
  });

  it("transiting an occupied hex mid-tick is flagged, but as the lesser transit tier", () => {
    // Movement completes before BattlePass runs, so a pass-through does not itself fight —
    // but one budget hiccup turns it into the boundary case, so it is still shown.
    const segments = [[10, 19749, 11], [12, 13]];
    const d = routeDanger([10, 19749, 11, 12, 13], segments, enemyAt, 200);
    expect(d.boundaryHexes).toEqual(new Set());
    expect(d.transitHexes).toEqual(new Set([19749]));
  });

  it("a route ENDING on an occupied hex is lethal-tier even without walk segments", () => {
    // The destination is where the army will stand every tick after arrival; no budget replay
    // is needed to know that.
    const d = routeDanger([10, 11, 19749], null, enemyAt, 200);
    expect(d.boundaryHexes).toEqual(new Set([19749]));
  });

  it("passing adjacent to an occupied hex flags nothing — only hexes ON the route mark", () => {
    // 19750 is adjacent to 19749; the route never enters the occupied hex itself.
    const d = routeDanger([19750, 19751, 19752], [[19750, 19751, 19752]], enemyAt, 200);
    expect(d.boundaryHexes).toEqual(new Set());
    expect(d.transitHexes).toEqual(new Set());
  });

  it("a clear path flags nothing", () => {
    const d = routeDanger([10, 11, 12], [[10, 11], [12]], enemyAt, 200);
    expect(d.boundaryHexes).toEqual(new Set());
    expect(d.transitHexes).toEqual(new Set());
  });

  it("without walk segments, occupied mid-route hexes still show as transit tier", () => {
    // A null walk (unloaded chunk) must not silently hide the danger the client can still see.
    const d = routeDanger([10, 19749, 11], null, enemyAt, 200);
    expect(d.boundaryHexes).toEqual(new Set());
    expect(d.transitHexes).toEqual(new Set([19749]));
  });
});

describe("hexDistance mirrors the sim's Hexes.distance", () => {
  const W = 200;
  it("adjacency and straight lines, both row parities", () => {
    // (149,98) even row: SW neighbor is (148,99) — the #314 death geometry.
    expect(hexDistance(98 * W + 149, 99 * W + 148, W)).toBe(1);
    // Same row, 3 columns apart.
    expect(hexDistance(98 * W + 149, 98 * W + 146, W)).toBe(3);
    // (99,99) odd row: NE neighbor is (100,98).
    expect(hexDistance(99 * W + 99, 98 * W + 100, W)).toBe(1);
    // Two rows straight down the same column is 2.
    expect(hexDistance(98 * W + 149, 100 * W + 149, W)).toBe(2);
    expect(hexDistance(50, 50, W)).toBe(0);
  });
});

describe("contact-range boundary stands (issue #315)", () => {
  const W = 200;
  const FOE = 98 * W + 149; // the #314 fortress geometry
  const enemyAt = new Set([FOE]);

  it("a boundary stand within contact radius of a foe is the contact tier — the #314 shape", () => {
    // Army 86's fatal leg: the destination 19948 is ADJACENT to the fortress at 19749; the route
    // never touches the foe's hex. #307 flagged nothing; this is the case that killed 400 str.
    const stand = 99 * W + 148; // 19948
    const path = [99 * W + 150, 99 * W + 149, stand];
    const d = routeDanger(path, [path], enemyAt, W);
    expect(d.contactStands).toEqual(new Set([stand]));
    expect(d.boundaryHexes).toEqual(new Set());
    expect(d.transitHexes).toEqual(new Set());
  });

  it("a stand exactly at radius 3 is contact; at 4 it is not", () => {
    const at3 = 98 * W + 146;
    const at4 = 98 * W + 145;
    expect(routeDanger([at3], [[at3]], enemyAt, W).contactStands).toEqual(new Set([at3]));
    expect(routeDanger([at4], [[at4]], enemyAt, W).contactStands).toEqual(new Set());
  });

  it("standing ON the foe stays the boundary tier, never double-counted as contact", () => {
    const d = routeDanger([98 * W + 148, FOE], [[98 * W + 148, FOE]], enemyAt, W);
    expect(d.boundaryHexes).toEqual(new Set([FOE]));
    expect(d.contactStands).toEqual(new Set());
  });

  it("a mid-tick pass within radius does not mark — stands fight, transits do not (#314)", () => {
    // The path passes at distance 1 mid-segment but the tick-boundary stand ends out of range.
    const path = [99 * W + 149, 99 * W + 148, 99 * W + 145, 99 * W + 144];
    const d = routeDanger(path, [path], enemyAt, W);
    expect(d.contactStands).toEqual(new Set());
  });

  it("the destination counts as a stand even without walk segments", () => {
    const stand = 99 * W + 148;
    const d = routeDanger([99 * W + 150, stand], null, enemyAt, W);
    expect(d.contactStands).toEqual(new Set([stand]));
  });
});
