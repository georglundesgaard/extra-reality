import { describe, expect, it } from "vitest";
import type { Meta, TickEvent } from "../src/net";
import { battleHexes, engagementKey, myEngagements, stillEngagedAt } from "../src/battles";
import { BATTLE_CONTACT_RADIUS } from "../src/danger";

function tick(events: unknown[], empireId = 1): TickEvent {
  return {
    type: "tick_completed",
    tick: 40,
    changedChunks: [],
    perEmpire: { [String(empireId)]: { income: 0, upkeep: 0, hexesGained: 0, hexesLost: 0, notes: [], events } }
  };
}

const battle = (kind: string, forceId: number, lossTaken: number): unknown => ({
  type: "battle",
  kind,
  forceId,
  lossTaken,
  strengthAfter: 50,
  opponents: [{ empireId: 2, kind: "army", forceId: 3, lossInflicted: 8, strengthAfter: 40 }]
});

function meta(overrides: Partial<Meta> = {}): Meta {
  return {
    width: 200,
    height: 140,
    chunkSize: 64,
    chunksX: 4,
    chunksY: 3,
    tick: 40,
    nextTickAt: "2026-08-27T21:00:00Z",
    tickMinutes: 180,
    terrainMoveCost: [-1, 1, 2, 2, 4],
    armyMovePointsPerTick: 30,
    supplyFreeRadius: 40,
    decayPerTick: 3,
    armyCostPerStrength: 10,
    garrisonCostPerStrength: 8,
    empires: [],
    me: {
      empireId: 1,
      treasury: 100,
      armies: [{ id: 7, hex: 605, strength: 100, path: [] }],
      garrisons: [{ id: 7, hex: 4210, strength: 50 }]
    },
    forces: [],
    ...overrides
  };
}

describe("myEngagements", () => {
  it("maps each engaged force to its losses last tick", () => {
    const m = myEngagements(tick([battle("army", 7, 12)]), 1);
    expect(m.get(engagementKey("army", 7))).toBe(12);
    expect(m.size).toBe(1);
  });

  it("keeps armies and garrisons with the same id apart", () => {
    const m = myEngagements(tick([battle("garrison", 7, 4)]), 1);
    expect(m.get(engagementKey("garrison", 7))).toBe(4);
    expect(m.has(engagementKey("army", 7))).toBe(false);
  });

  it("sums losses across several battles of the same force", () => {
    const m = myEngagements(tick([battle("army", 7, 12), battle("army", 7, 5)]), 1);
    expect(m.get(engagementKey("army", 7))).toBe(17);
  });

  it("reads only my empire's entry", () => {
    expect(myEngagements(tick([battle("army", 7, 12)], 2), 1).size).toBe(0);
  });

  it("is empty for a null report, an unknown empire, or malformed events", () => {
    expect(myEngagements(null, 1).size).toBe(0);
    expect(myEngagements(tick([battle("army", 7, 12)]), undefined).size).toBe(0);
    const junk = [null, 42, { type: "battle" }, { type: "battle", kind: "army", forceId: "x" }];
    expect(myEngagements(tick(junk), 1).size).toBe(0);
  });

  it("a battle without a numeric lossTaken still marks the force as engaged", () => {
    // Engagement is the load-bearing fact; the loss figure is decoration. A malformed number
    // must not hide a battle that is happening.
    const m = myEngagements(tick([{ type: "battle", kind: "army", forceId: 7 }]), 1);
    expect(m.get(engagementKey("army", 7))).toBe(0);
  });
});

describe("battleHexes", () => {
  it("returns the hex each engaged own force stands on", () => {
    const engaged = myEngagements(tick([battle("army", 7, 12)]), 1);
    expect(battleHexes(meta(), engaged)).toEqual([605]);
  });

  it("resolves garrisons against the garrison list, not the army list", () => {
    const engaged = myEngagements(tick([battle("garrison", 7, 4)]), 1);
    expect(battleHexes(meta(), engaged)).toEqual([4210]);
  });

  it("dedupes a hex where several engaged forces stand", () => {
    const m = meta({
      me: {
        empireId: 1,
        treasury: 100,
        armies: [{ id: 7, hex: 605, strength: 100, path: [] }],
        garrisons: [{ id: 9, hex: 605, strength: 50 }]
      }
    });
    const engaged = myEngagements(tick([battle("army", 7, 12), battle("garrison", 9, 4)]), 1);
    expect(battleHexes(m, engaged)).toEqual([605]);
  });

  it("a force the report names but meta no longer has produces no hex", () => {
    // Destroyed between report and now: there is nothing standing there to mark.
    const engaged = myEngagements(tick([battle("army", 99, 12)]), 1);
    expect(battleHexes(meta(), engaged)).toEqual([]);
  });

  it("is empty without meta", () => {
    const engaged = myEngagements(tick([battle("army", 7, 12)]), 1);
    expect(battleHexes(null, engaged)).toEqual([]);
  });
});

describe("stillEngagedAt — is that fight still on, or over? (issue #520)", () => {
  // The engagement map is read off LAST tick's report, so it cannot say whether the fight is
  // still running. meta.forces can: fights happen within BATTLE_CONTACT_RADIUS, so an enemy still
  // that close means it is not over. Playtest #517 obs 2: the row said "in battle" on the very
  // tick the Log announced the kill.
  const MINE = 605; // (5,3)
  const near = (d: number): number => MINE + d; // same row, d columns east
  const enemyAt = (...hexes: number[]): Meta["forces"] => [
    { empireId: 2, armies: hexes.map((hex, i) => ({ id: 30 + i, hex, strength: 40 })), garrisons: [] }
  ];

  it("is on while an enemy stands on the very hex", () => {
    expect(stillEngagedAt(meta({ forces: enemyAt(MINE) }), MINE)).toBe(true);
  });

  it("is on out to the contact radius, where the sim still makes fights", () => {
    expect(stillEngagedAt(meta({ forces: enemyAt(near(BATTLE_CONTACT_RADIUS)) }), MINE)).toBe(true);
  });

  it("is over one hex beyond it — the withdrawal case", () => {
    expect(stillEngagedAt(meta({ forces: enemyAt(near(BATTLE_CONTACT_RADIUS + 1)) }), MINE)).toBe(false);
  });

  it("is over when the enemy is gone from the map entirely — the kill case", () => {
    expect(stillEngagedAt(meta({ forces: [] }), MINE)).toBe(false);
  });

  it("counts an enemy garrison, which fights exactly as an army does", () => {
    const forces: Meta["forces"] = [{ empireId: 2, armies: [], garrisons: [{ id: 9, hex: near(1), strength: 50 }] }];
    expect(stillEngagedAt(meta({ forces }), MINE)).toBe(true);
  });

  it("never counts my own forces as the enemy still in contact", () => {
    const forces: Meta["forces"] = [
      { empireId: 1, armies: [{ id: 8, hex: MINE, strength: 100 }], garrisons: [] }
    ];
    expect(stillEngagedAt(meta({ forces }), MINE)).toBe(false);
  });

  it("says nothing is in contact when meta has not arrived", () => {
    expect(stillEngagedAt(null, MINE)).toBe(false);
  });
});
