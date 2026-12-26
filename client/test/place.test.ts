// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import type { Meta } from "../src/net";
import { tickStory } from "../src/ui/story";
import { placeOfHex } from "../src/ui/place";
import { renderPanel } from "../src/ui/panel";
import type { AppState } from "../src/store";

/**
 * One helper for "where did this happen" (issue #958, playtest #956). The story's `place()` said
 * "north of your capital" for a fight 81 rows away and 3 hexes from Opponent 7's capital — the
 * very thing the army was sent to take — while the Empire tab's `placeFromCapital` gave the same
 * kind of fact a distance. Georg's ruling: `placeOfHex` answers for both, with rival capitals and
 * the nearest landmark as anchors.
 */
const W = 200;
const hex = (col: number, row: number) => row * W + col;
const MY_CAPITAL = hex(100, 115);
const RIVAL_CAPITAL = hex(100, 34);
const DEAD_CAPITAL = hex(40, 70);
const KARSK = hex(160, 70);

function meta(overrides: Partial<Meta> = {}): Meta {
  return {
    width: W, height: 140, chunkSize: 64, chunksX: 4, chunksY: 3,
    tick: 9545, nextTickAt: "2026-09-30T21:00:00Z", tickMinutes: 180,
    terrainMoveCost: [-1, 1, 2, 2, 4], armyMovePointsPerTick: 30, supplyFreeRadius: 40, decayPerTick: 3,
    armyCostPerStrength: 10, garrisonCostPerStrength: 8,
    empires: [
      { id: 1, name: "Georg", eliminated: false, capitalHex: MY_CAPITAL, area: 900, color: "#f58231" },
      { id: 7, name: "Opponent", eliminated: false, capitalHex: RIVAL_CAPITAL, area: 700, color: "#ffe119" },
      { id: 4, name: "Wraith", eliminated: true, capitalHex: DEAD_CAPITAL, area: 0, color: "#46f0f0" }
    ],
    cities: [{ id: 1, name: "Karsk", hex: KARSK, ownerEmpireId: 0, discoveredTick: 10 }],
    me: { empireId: 1, treasury: 5000, armies: [], garrisons: [] },
    forces: [],
    ...overrides
  } as Meta;
}
const at = (h: number, m: Meta = meta()) => placeOfHex(m, 1, h);

describe("placeOfHex: one answer to 'where' (issue #958)", () => {
  it("the #956 fight: 3 hexes from a rival's capital, 81 rows from your own", () => {
    expect(at(hex(101, 36))).toBe("near Opponent's capital");
  });

  it("on a rival's capital", () => {
    expect(at(RIVAL_CAPITAL)).toBe("at Opponent's capital");
  });

  it("on and near an eliminated empire's capital: its old capital", () => {
    expect(at(DEAD_CAPITAL)).toBe("at Wraith's old capital");
    expect(at(hex(42, 71))).toBe("near Wraith's old capital");
  });

  it("never anchors on a regenerated orphan's capital — it has none on this map (issue #1002)", () => {
    // A world op keeps an orphan empire as an eliminated record; after a regenerate its capital is
    // NO_CAPITAL (-1), because its old hex indexes arbitrary ground on the new map.
    const orphaned = meta({
      empires: [
        ...meta().empires.filter((e) => e.id !== 4),
        { id: 4, name: "Wraith", eliminated: true, capitalHex: -1, area: 0, color: "#46f0f0" }
      ]
    });
    expect(at(hex(42, 71), orphaned)).not.toContain("Wraith");
    expect(at(hex(0, 0), orphaned)).not.toContain("Wraith");
  });

  it("near a discovered city", () => {
    expect(at(hex(163, 70))).toBe("near Karsk");
  });

  it("on your own capital, and near it", () => {
    expect(at(MY_CAPITAL)).toBe("at your capital");
    expect(at(hex(103, 115))).toBe("near your capital");
  });

  it("on a city, as before", () => {
    expect(at(KARSK)).toBe("at Karsk");
  });

  it("far from every landmark: the distance from your capital", () => {
    const where = at(hex(130, 90));
    expect(where).toMatch(/^at least \d+ hexes .* of your capital$/);
  });

  it("breaks a tie by your capital, then other capitals, then cities", () => {
    // A city exactly as far from the hex as a rival capital: the capital wins.
    const tie = meta({ cities: [{ id: 2, name: "Tie", hex: hex(100, 40), ownerEmpireId: 0, discoveredTick: 1 }] });
    // hex(100, 37) is 3 from the rival capital (row 34) and 3 from Tie (row 40).
    expect(at(hex(100, 37), tie)).toBe("near Opponent's capital");
  });

  it("numbers a rival whose name another empire shares (#662)", () => {
    const twins = meta({
      empires: [
        ...meta().empires,
        { id: 9, name: "Opponent", eliminated: false, capitalHex: hex(10, 10), area: 5, color: "#e6194b" }
      ]
    });
    expect(at(RIVAL_CAPITAL, twins)).toBe("at Opponent 1's capital");
  });

  it("never names an undiscovered city — only discovered ones are on the wire", () => {
    // Nothing to test beyond the wire: `cities` holds discovered cities only (see CityMeta).
    expect(at(hex(163, 70), meta({ cities: [] }))).not.toContain("Karsk");
  });
});

describe("the story and a garrison row say the same thing about the same hex (#537, #958)", () => {
  const FIGHT = hex(101, 36);
  const state = (m: Meta): AppState => ({
    meta: m, chunks: new Map(), selection: null, pendingOrders: [], submittedOrders: [], lastReport: null
  });

  it("the #956 battle line is anchored on the rival capital, never a bare bearing", () => {
    const m = meta();
    const story = tickStory(
      {
        type: "tick_completed", tick: 9545, changedChunks: [],
        perEmpire: {
          "1": {
            income: 0, upkeep: 0, hexesGained: 0, hexesLost: 0, notes: [],
            events: [{
              type: "battle", kind: "army", forceId: 1, lossTaken: 11, strengthAfter: 77, hex: FIGHT,
              opponents: [{ empireId: 7, kind: "army", forceId: 1, lossInflicted: 9, strengthAfter: 60 }]
            }]
          }
        }
      },
      state(m),
      null,
      { historical: true }
    );
    const fought = story.find((l) => l.includes("fought")) ?? "";
    expect(fought).toContain("near Opponent's capital");
    expect(fought).not.toMatch(/north of your capital/);
  });

  it("a garrison row on that hex uses the same words", () => {
    const m = meta({ me: { empireId: 1, treasury: 5000, armies: [], garrisons: [{ id: 20, hex: FIGHT, strength: 50 }] } });
    const el = document.createElement("div");
    const noop = () => {};
    renderPanel(el, state(m), new Proxy({}, { get: () => noop }) as never);
    expect(el.querySelector(".garrison-label")?.textContent).toContain(placeOfHex(m, 1, FIGHT));
    expect(placeOfHex(m, 1, FIGHT)).toBe("near Opponent's capital");
  });
});
