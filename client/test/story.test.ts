import { describe, expect, it } from "vitest";
import { CHUNK_SIZE, chunkId, decodeChunk } from "../src/chunk";
import type { Chunk } from "../src/chunk";
import type { Meta, TickEvent } from "../src/net";
import type { AppState } from "../src/store";
import { bearing, NEAR_RADIUS, tickStory } from "../src/ui/story";

const WIDTH = 200;
const hex = (col: number, row: number): number => row * WIDTH + col;

describe("bearing", () => {
  const from = hex(100, 100);

  it("names the four cardinal directions", () => {
    // Row 0 is the top of the map, so a smaller row is north.
    expect(bearing(from, hex(100, 60), WIDTH)).toBe("north");
    expect(bearing(from, hex(100, 140), WIDTH)).toBe("south");
    expect(bearing(from, hex(140, 100), WIDTH)).toBe("east");
    expect(bearing(from, hex(60, 100), WIDTH)).toBe("west");
  });

  it("names the four diagonals", () => {
    expect(bearing(from, hex(140, 60), WIDTH)).toBe("north-east");
    expect(bearing(from, hex(60, 60), WIDTH)).toBe("north-west");
    expect(bearing(from, hex(140, 140), WIDTH)).toBe("south-east");
    expect(bearing(from, hex(60, 140), WIDTH)).toBe("south-west");
  });

  it("calls anything within the near radius 'nearby' rather than picking a direction", () => {
    // A bearing across two hexes is noise, not information.
    expect(bearing(from, hex(101, 100), WIDTH)).toBe("nearby");
    expect(bearing(from, hex(100 + NEAR_RADIUS - 1, 100), WIDTH)).toBe("nearby");
    expect(bearing(from, from, WIDTH)).toBe("nearby");
  });

  it("stops saying 'nearby' once past the radius", () => {
    expect(bearing(from, hex(100 + NEAR_RADIUS + 1, 100), WIDTH)).toBe("east");
  });
});

// --- tickStory ---------------------------------------------------------------------------

/** Capital at (100, 120); the battle at (140, 60) is north-east of it. */
const CAPITAL = hex(100, 120);
/** Redmark's capital, per meta() below — the fixture's foreign capital. */
const REDMARK_CAPITAL = hex(100, 20);

/**
 * An economy event, which renders a second body line.
 *
 * Ordering assertions need it: with a one-line body, `lines[1]` is that line however it was
 * inserted, so "leads the body" passed against `push` and against the two unshifts swapped
 * (review on PR #639 proved both mutations green). A second line is what makes position mean
 * something.
 */
const ECONOMY = { type: "economy", income: 500, upkeep: 320, treasuryAfter: 4308 };
const ECONOMY_LINE = "Income 500 against upkeep 320 left the treasury at 4,308.";
const BATTLE_HEX = hex(140, 60);

/** Army 1's remaining route: 11 hexes due north of (100, 90), matching its `hexesRemaining`. */
const NORTH_ROUTE = Array.from({ length: 11 }, (_, i) => hex(100, 89 - i));

function meta(overrides: Partial<Meta> = {}): Meta {
  return {
    width: WIDTH,
    height: 140,
    chunkSize: 64,
    chunksX: 4,
    chunksY: 3,
    tick: 214,
    nextTickAt: "2026-08-18T21:00:00Z",
    tickMinutes: 180,
    terrainMoveCost: [-1, 1, 2, 2, 4],
    armyMovePointsPerTick: 30,
    supplyFreeRadius: 40,
    decayPerTick: 3,
    armyCostPerStrength: 10,
    garrisonCostPerStrength: 8,
    empires: [
      { id: 1, name: "You", eliminated: false, capitalHex: CAPITAL, area: 900, color: "#e6194b" },
      { id: 2, name: "Redmark", eliminated: false, capitalHex: hex(100, 20), area: 700, color: "#3cb44b" }
    ],
    me: {
      empireId: 1,
      treasury: 1840,
      armies: [
        { id: 5, hex: hex(100, 90), strength: 120, path: NORTH_ROUTE },   // "Army 1" by id-sort
        { id: 9, hex: BATTLE_HEX, strength: 88, path: [] }       // "Army 2"
      ],
      garrisons: []
    },
    forces: [
      { empireId: 1, armies: [], garrisons: [] },
      { empireId: 2, armies: [], garrisons: [{ id: 3, hex: BATTLE_HEX, strength: 36 }] }
    ],
    ...overrides
  };
}

/**
 * Every chunk loaded, terrain 4 (move cost 4) everywhere. Cost 4 against the fixture's 30-point
 * budget is 7 hexes a tick, which is what makes the spec's "about 2 more ticks" fall out of an
 * 11-hex path rather than being asserted into existence.
 */
function terrainChunk(cx: number, cy: number): Chunk {
  const buf = new ArrayBuffer(12 + CHUNK_SIZE * CHUNK_SIZE * 3);
  const dv = new DataView(buf);
  dv.setInt32(0, cx);
  dv.setInt32(4, cy);
  dv.setInt32(8, 0);
  const bytes = new Uint8Array(buf);
  for (let i = 0; i < CHUNK_SIZE * CHUNK_SIZE; i++) {
    bytes[12 + i * 3] = 4;
    bytes[12 + i * 3 + 1] = 1;
  }
  const c = decodeChunk(buf);
  // Redmark's capital belongs to Redmark. Painting owner 1 over the whole world left the fixture
  // describing a world where I had already TAKEN their capital, which #637's held-capital line
  // then correctly narrated in every unrelated test. The tests that want it captured say so.
  setOwner(c, REDMARK_CAPITAL, 2, cx, cy);
  return c;
}

/** Writes `owner` at `hex` in chunk (cx, cy), when the hex falls inside it. */
function setOwner(c: Chunk, hex: number, owner: number, cx: number, cy: number): void {
  const col = hex % WIDTH;
  const row = Math.floor(hex / WIDTH);
  if (Math.floor(col / CHUNK_SIZE) !== cx || Math.floor(row / CHUNK_SIZE) !== cy) return;
  c.owner[(row % CHUNK_SIZE) * CHUNK_SIZE + (col % CHUNK_SIZE)] = owner;
}

/** An AppState around `m`, with `loaded` controlling whether the terrain under a path is known. */
function state(m: Meta = meta(), loaded = true): AppState {
  const chunks = new Map<number, Chunk>();
  if (loaded) {
    for (let cy = 0; cy < m.chunksY; cy++) {
      for (let cx = 0; cx < m.chunksX; cx++) chunks.set(chunkId(cx, cy, m.chunksX), terrainChunk(cx, cy));
    }
  }
  return {
    meta: m,
    chunks,
    selection: null,
    pendingOrders: [],
    submittedOrders: [],
    lastReport: null
  };
}

function tick(events: unknown[], tickNo = 214, empireId = 1, notes: string[] = []): TickEvent {
  return {
    type: "tick_completed",
    tick: tickNo,
    changedChunks: [],
    perEmpire: { [String(empireId)]: { income: 500, upkeep: 320, hexesGained: 340, hexesLost: 120, notes, events } }
  };
}

const BATTLE = {
  type: "battle",
  kind: "army",
  forceId: 9,
  lossTaken: 9,
  strengthAfter: 88,
  opponents: [{ empireId: 2, kind: "garrison", forceId: 3, lossInflicted: 14, strengthAfter: 36 }]
};

describe("tickStory", () => {
  it("tells the spec's tick 214 exactly", () => {
    const events = [
      BATTLE,
      { type: "army_moved", forceId: 5, fromHex: hex(100, 96), toHex: hex(100, 90), hexesRemaining: 11 },
      { type: "territory_delta", gained: 340, lost: 120 },
      { type: "territory_exchange", empireId: 2, takenFromThem: 340, lostToThem: 120 },
      { type: "economy", income: 500, upkeep: 320, treasuryAfter: 1840, bankrupt: false }
    ];

    expect(tickStory(tick(events), state())).toEqual([
      "Tick 214.",
      "Your Army 2 fought Redmark's Garrison 1 at least 70 hexes north-east of your capital, taking 9 losses (now 88) and inflicting 14 (their garrison stands at 36).",
      "The battle continues — 1 enemy force remains.",
      "Your Army 1 marched 6 hexes north — 11 to go, about 2 more ticks.",
      "You took 340 hexes from Redmark and lost 120. Net: +220 territory.",
      "Income 500 against upkeep 320 left the treasury at 1,840."
    ]);
  });

  it("says a battle fought ON the capital is at it, not near it (issue #726)", () => {
    // A defender fighting off a siege read "near your capital" for the one fight that was ON it.
    // "Nearby" is the right word for the rest of the radius and the wrong one for distance zero,
    // which is the hex the whole game turns on.
    const m = meta({
      me: {
        ...meta().me!,
        armies: [
          { id: 5, hex: hex(100, 90), strength: 120, path: NORTH_ROUTE },
          { id: 9, hex: CAPITAL, strength: 88, path: [] }
        ]
      },
      forces: [
        { empireId: 1, armies: [], garrisons: [] },
        { empireId: 2, armies: [], garrisons: [{ id: 3, hex: CAPITAL, strength: 36 }] }
      ]
    });

    const story = tickStory(tick([BATTLE, ECONOMY]), state(m));
    const battleLine = story.find((l) => l.includes("fought")) ?? "";

    expect(battleLine).toContain("at your capital");
    expect(battleLine).not.toContain("near your capital");
  });

  it("still says 'near your capital' one hex off it (issue #726)", () => {
    // The rest of the near bucket is unchanged: only distance zero moves.
    const m = meta({
      me: {
        ...meta().me!,
        armies: [
          { id: 5, hex: hex(100, 90), strength: 120, path: NORTH_ROUTE },
          { id: 9, hex: CAPITAL + 1, strength: 88, path: [] }
        ]
      },
      forces: [
        { empireId: 1, armies: [], garrisons: [] },
        { empireId: 2, armies: [], garrisons: [{ id: 3, hex: CAPITAL + 1, strength: 36 }] }
      ]
    });

    const story = tickStory(tick([BATTLE, ECONOMY]), state(m));
    const battleLine = story.find((l) => l.includes("fought")) ?? "";

    expect(battleLine).toContain("near your capital");
    expect(battleLine).not.toContain("at your capital");
  });

  describe("a battle on a city is placed by its name (issues #763, #858)", () => {
    // #726 one level down: distance zero from a named place is its own answer. A defender
    // fighting off a siege on Kvaudrom read only "south-west of your capital" — the same drawer
    // named the city a few sections below, but the story would not say which city was under
    // attack, or that a city was under attack at all (playtest #761, observation 2).
    const KVAUDROM = { id: 7, name: "Kvaudrom", hex: BATTLE_HEX, ownerEmpireId: 1, discoveredTick: 100 };

    it("names the city instead of a bearing from the capital", () => {
      const story = tickStory(tick([BATTLE, ECONOMY]), state(meta({ cities: [KVAUDROM] })));
      const battleLine = story.find((l) => l.includes("fought")) ?? "";

      expect(battleLine).toContain("at Kvaudrom");
      expect(battleLine).not.toContain("of your capital");
    });

    it("names a city someone else holds too (issue #858)", () => {
      // #763 restricted this to cities the reader held, on the premise that "a name places a
      // fight only for somewhere the reader already navigates by, and a rival's city is not
      // that". #705 and #804 have since put every discovered city — name, holder and distance —
      // in the reader's own Cities list, so the premise no longer holds: an attacker who marched
      // 55 hexes to take Daupov, chosen off that list, got a compass bearing for the one report
      // about that campaign (playtest #856 observation 4).
      const m = meta({ cities: [{ ...KVAUDROM, ownerEmpireId: 2 }] });
      const story = tickStory(tick([BATTLE, ECONOMY]), state(m));
      const battleLine = story.find((l) => l.includes("fought")) ?? "";

      expect(battleLine).toContain("at Kvaudrom");
      expect(battleLine).not.toContain("of your capital");
    });

    it("names an unclaimed city, which is nobody's and everybody's objective", () => {
      const m = meta({ cities: [{ ...KVAUDROM, ownerEmpireId: 0 }] });
      const story = tickStory(tick([BATTLE, ECONOMY]), state(m));

      expect(story.find((l) => l.includes("fought")) ?? "").toContain("at Kvaudrom");
    });

    it("leaves a battle fought anywhere but the city alone", () => {
      const m = meta({ cities: [{ ...KVAUDROM, hex: hex(60, 140) }] });
      const story = tickStory(tick([BATTLE, ECONOMY]), state(m));
      const battleLine = story.find((l) => l.includes("fought")) ?? "";

      expect(battleLine).toContain("north-east of your capital");
      expect(battleLine).not.toContain("Kvaudrom");
    });

    it("still calls the capital the capital when a city stands on it", () => {
      // "At your capital" is the stronger of the two answers for the one hex the game turns on,
      // so #726's phrase keeps precedence over this one.
      const m = meta({
        cities: [{ ...KVAUDROM, hex: CAPITAL }],
        me: {
          ...meta().me!,
          armies: [
            { id: 5, hex: hex(100, 90), strength: 120, path: NORTH_ROUTE },
            { id: 9, hex: CAPITAL, strength: 88, path: [] }
          ]
        },
        forces: [
          { empireId: 1, armies: [], garrisons: [] },
          { empireId: 2, armies: [], garrisons: [{ id: 3, hex: CAPITAL, strength: 36 }] }
        ]
      });
      const story = tickStory(tick([BATTLE, ECONOMY]), state(m));
      const battleLine = story.find((l) => l.includes("fought")) ?? "";

      expect(battleLine).toContain("at your capital");
      expect(battleLine).not.toContain("Kvaudrom");
    });
  });

  describe("an empire appearing is the whole map's news (issue #774)", () => {
    // The mirror of #737's elimination pass, by its own reasoning: a rival leaving the board is
    // told to everyone because it changes the board the reader plays on, and a rival ARRIVING
    // changes it just as much. A respawn used to be told to nobody but the player who respawned
    // — not even to the neighbour 30 hexes away (playtest #771, observation 2).
    const CREATED = { type: "empire_created", empireId: 2 };

    it("names the new empire in every other empire's story", () => {
      const story = tickStory(tick([CREATED, ECONOMY]), state());

      expect(story).toContain("Redmark has taken the field.");
    });

    it("tells the new empire's own player the same tick in the first person", () => {
      const story = tickStory(tick([{ type: "empire_created", empireId: 1 }, ECONOMY]), state());

      expect(story).toContain("Your empire has taken the field.");
      expect(story.join("\n")).not.toContain("You has taken");
    });

    it("leaves the arrival above the economy, the way an elimination sits", () => {
      const story = tickStory(tick([ECONOMY, CREATED]), state());
      const arrival = story.indexOf("Redmark has taken the field.");

      expect(arrival).toBeGreaterThan(-1);
      expect(arrival).toBeLessThan(story.indexOf(ECONOMY_LINE));
    });

    it("says it once when the spawn note tells the same thing", () => {
      // A first spawn's own tick carries the note as well, and the note's prose already says the
      // player started again. Two dialects of one fact is not more information (the rule the
      // rejection sentences already follow).
      const story = tickStory(tick([{ type: "empire_created", empireId: 1 }, ECONOMY], 214, 1, ["respawn"]), state());

      expect(story).toContain("Your empire fell — you have started again, somewhere else on the map.");
      expect(story).not.toContain("Your empire has taken the field.");
    });
  });

  describe("identical battle and march lines collapse into one (issue #730)", () => {
    // #675 gave purchases this treatment and stopped there. On the tick that decided a siege,
    // 18 of 24 story lines were two facts repeated nine times each, and the destruction lines
    // that actually mattered were buried in the middle (playtest #729).
    const HEX_A = hex(140, 60);
    const HEX_B = hex(60, 140);

    /** Three of my armies, all standing at `at`, plus a rival army for them to fight. */
    const threeArmies = (at: number): Meta =>
      meta({
        me: {
          ...meta().me!,
          armies: [
            { id: 5, hex: at, strength: 87, path: [] },
            { id: 9, hex: at, strength: 87, path: [] },
            { id: 11, hex: at, strength: 87, path: [] }
          ]
        },
        forces: [
          { empireId: 1, armies: [], garrisons: [] },
          { empireId: 2, armies: [{ id: 1, hex: at, strength: 74 }], garrisons: [] }
        ]
      });

    const fights = (forceIds: number[], strengthAfter: number): unknown[] =>
      forceIds.map((forceId) => ({
        type: "battle", kind: "army", forceId, lossTaken: 13, strengthAfter,
        opponents: [{ empireId: 2, kind: "army", forceId: 1, lossInflicted: 4, strengthAfter: 74 }]
      }));

    it("says how many of my armies fought the identical fight, once", () => {
      const story = tickStory(tick([...fights([5, 9, 11], 87), ECONOMY]), state(threeArmies(HEX_A)));
      const fought = story.filter((l) => l.includes("fought"));

      expect(fought).toHaveLength(1);
      expect(fought[0]).toMatch(/^3 of your armies fought /);
      // "each", because the numbers are true of every one of them — not summed.
      expect(fought[0]).toContain("each taking 13 losses (now 87)");
    });

    it("keeps armies whose numbers differ on their own lines", () => {
      // Aggregating is not deduping: an army that came out of the same fight at a different
      // strength had a different tick, and collapsing it would delete that.
      const story = tickStory(
        tick([...fights([5, 9], 87), ...fights([11], 45), ECONOMY]),
        state(threeArmies(HEX_A))
      );
      const fought = story.filter((l) => l.includes("fought"));

      expect(fought).toHaveLength(2);
      expect(fought.some((l) => l.startsWith("2 of your armies fought") && l.includes("(now 87)"))).toBe(true);
      expect(fought.some((l) => /^Your Army \d+ fought/.test(l) && l.includes("(now 45)"))).toBe(true);
    });

    it("names the one army when only one fought, exactly as before", () => {
      const story = tickStory(tick([...fights([5], 87), ECONOMY]), state(threeArmies(HEX_A)));
      const fought = story.filter((l) => l.includes("fought"));

      expect(fought).toHaveLength(1);
      expect(fought[0]).toMatch(/^Your Army \d+ fought /);
      expect(fought[0]).toContain("taking 13 losses (now 87)");
      expect(fought[0]).not.toContain("each");
    });

    /**
     * The pro-rata remainder is not a difference (issue #1062, playtest #1060): ten identical
     * armies fighting one stack came out as three "N of your armies … each taking 4|5 losses (now
     * 89|90)" sentences, split only by #981's integer rounding, and a reader looked for a difference
     * that was not there. One sentence with a range now, exact wording when every value agrees.
     */
    describe("a split's rounding remainder does not split the sentence (issue #1062)", () => {
      const IDS = [5, 9, 11, 13, 15, 17, 19, 21, 23, 25];
      const tenArmies = (): Meta =>
        meta({
          me: { ...meta().me!, armies: IDS.map((id) => ({ id, hex: HEX_A, strength: 90, path: [] })) },
          forces: [
            { empireId: 1, armies: IDS.map((id) => ({ id, hex: HEX_A, strength: 90 })), garrisons: [] },
            { empireId: 2, armies: [{ id: 1, hex: HEX_A, strength: 74 }], garrisons: [] }
          ]
        });
      const fightsWith = (rows: Array<{ id: number; loss: number; after: number; kind?: string }>): unknown[] =>
        rows.map((r) => ({
          type: "battle", kind: r.kind ?? "army", forceId: r.id, lossTaken: r.loss, strengthAfter: r.after,
          opponents: [{ empireId: 2, kind: "army", forceId: 1, lossInflicted: 4, strengthAfter: 74 }]
        }));

      it("ten armies with losses 4 and 5 are ONE sentence with the range", () => {
        // The playtest's split: seven took 4, three took 5; they stand at 89 or 90.
        const rows = IDS.map((id, i) => ({ id, loss: i < 7 ? 4 : 5, after: i < 5 ? 89 : i < 7 ? 90 : 89 }));
        const story = tickStory(tick([...fightsWith(rows), ECONOMY]), state(tenArmies()));
        const fought = story.filter((l) => l.includes("fought"));

        expect(fought).toHaveLength(1);
        expect(fought[0]).toMatch(/^10 of your armies fought /);
        expect(fought[0]).toContain("each taking 4–5 losses (now 89–90)");
        // #205: the endpoints are the per-force numbers' min and max, nothing invented.
        expect(Math.min(...rows.map((r) => r.loss))).toBe(4);
        expect(Math.max(...rows.map((r) => r.loss))).toBe(5);
        expect(Math.min(...rows.map((r) => r.after))).toBe(89);
        expect(Math.max(...rows.map((r) => r.after))).toBe(90);
      });

      it("ten armies with identical numbers keep today's exact sentence", () => {
        const rows = IDS.map((id) => ({ id, loss: 4, after: 89 }));
        const fought = tickStory(tick([...fightsWith(rows), ECONOMY]), state(tenArmies())).filter((l) => l.includes("fought"));
        expect(fought).toHaveLength(1);
        expect(fought[0]).toContain("each taking 4 losses (now 89)");
        expect(fought[0]).not.toContain("–");
      });

      it("armies that genuinely differ stay in separate sentences", () => {
        const rows = [{ id: 5, loss: 4, after: 89 }, { id: 9, loss: 4, after: 45 }];
        const fought = tickStory(tick([...fightsWith(rows), ECONOMY]), state(tenArmies())).filter((l) => l.includes("fought"));
        expect(fought).toHaveLength(2);
        expect(fought.every((l) => !l.includes("–"))).toBe(true);
      });

      it("a garrison fighting beside them keeps its own sentence", () => {
        const rows = [
          { id: 5, loss: 4, after: 89 },
          { id: 9, loss: 5, after: 90 },
          { id: 3, loss: 4, after: 89, kind: "garrison" }
        ];
        const fought = tickStory(tick([...fightsWith(rows), ECONOMY]), state(tenArmies())).filter((l) => l.includes("fought"));
        expect(fought).toHaveLength(2);
        expect(fought.some((l) => l.startsWith("2 of your armies fought") && l.includes("each taking 4–5 losses (now 89–90)"))).toBe(true);
        // Not in the roster, so it is named by id (#269/#684) — still its own sentence.
        expect(fought.some((l) => /^Your Garrison #?\d+ fought/.test(l) && l.includes("taking 4 losses (now 89)"))).toBe(true);
      });
    });

    it("says how many of my armies made the identical march, once", () => {
      const events = [5, 9, 11].map((forceId) => ({
        type: "army_moved", forceId, fromHex: HEX_B, toHex: HEX_A, hexesRemaining: 0
      }));

      const story = tickStory(tick([...events, ECONOMY]), state(threeArmies(HEX_A)));
      const marched = story.filter((l) => l.includes("marched"));

      expect(marched).toHaveLength(1);
      expect(marched[0]).toMatch(/^3 of your armies marched /);
    });

    it("keeps marches that differ, and names a lone marcher", () => {
      const story = tickStory(
        tick(
          [
            { type: "army_moved", forceId: 5, fromHex: HEX_B, toHex: HEX_A, hexesRemaining: 0 },
            { type: "army_moved", forceId: 9, fromHex: HEX_B, toHex: HEX_A, hexesRemaining: 0 },
            { type: "army_moved", forceId: 11, fromHex: hex(139, 60), toHex: HEX_A, hexesRemaining: 0 },
            ECONOMY
          ],
          214
        ),
        state(threeArmies(HEX_A))
      );
      const marched = story.filter((l) => l.includes("marched"));

      expect(marched).toHaveLength(2);
      expect(marched.some((l) => l.startsWith("2 of your armies marched"))).toBe(true);
      expect(marched.some((l) => /^Your Army \d+ marched 1 hex /.test(l))).toBe(true);
    });
  });

  it("tells the spec's tick 215, where the garrison dies", () => {
    const events = [
      { ...BATTLE, lossTaken: 4, strengthAfter: 84,
        opponents: [{ empireId: 2, kind: "garrison", forceId: 3, lossInflicted: 36, strengthAfter: 0 }] },
      { type: "force_destroyed", empireId: 2, kind: "garrison", forceId: 3, hex: BATTLE_HEX, byEmpireIds: [1] }
    ];
    // The destroyed garrison is gone from meta by the time the story renders.
    const m = meta({ forces: [{ empireId: 1, armies: [], garrisons: [] }, { empireId: 2, armies: [], garrisons: [] }] });

    const story = tickStory(tick(events, 215), state(m));

    expect(story[0]).toBe("Tick 215.");
    // This line used to read "their garrison", on the reasoning that "Garrison 1" is a POSITION
    // in Redmark's id-sorted list and that list is empty once the garrison dies. Playtest #200
    // found the cost of that: the units that died lost their identity in exactly the lines
    // reporting their death (#206). The position is indeed underivable — but `forceLabel` has
    // always had a second form for a force it cannot place, `Garrison #<id>`, which names the
    // unit without inventing an index and cannot be confused with a positional label.
    // Split since #207: the engagement status closes the whole fight as its own line.
    expect(story).toContain(
      "Your Army 2 destroyed Redmark's Garrison 1 (#3) at least 70 hexes north-east of your capital, taking 4 losses (now 84)."
    );
    expect(story).toContain("The area lies open.");
  });

  it("numbers a force meta can place, and identifies one it cannot by id", () => {
    // Same event both ways; the only difference is whether meta can still see the force. The
    // second case is every force that died this tick, which is why it must still name it (#206).
    const events = [
      { ...BATTLE,
        opponents: [{ empireId: 2, kind: "garrison", forceId: 3, lossInflicted: 14, strengthAfter: 36 }] }
    ];

    expect(tickStory(tick(events), state())[1]).toContain("Redmark's Garrison 1");

    const gone = meta({ forces: [{ empireId: 1, armies: [], garrisons: [] }, { empireId: 2, armies: [], garrisons: [] }] });
    const sentence = tickStory(tick(events), state(gone))[1];
    expect(sentence).toContain("Redmark's Garrison #3");
    // Never the positional form, which now belongs to whichever garrison actually holds slot 1.
    expect(sentence).not.toContain("Garrison 1");
  });

  it("attributes the mixed exchange to the named rival, with no direction anywhere (issue #188)", () => {
    // Three empires so the attribution assertion means something; the direction assertions pin
    // #188's ruling: the old "push in the <dir>" was the capitals' bearing, a fiction that could
    // point a defender exactly the wrong way, so no compass word may appear in this paragraph.
    const m = meta({
      empires: [
        { id: 1, name: "You", eliminated: false, capitalHex: CAPITAL, area: 900, color: "#e6194b" },
        { id: 3, name: "Vermillion", eliminated: false, capitalHex: hex(100, 20), area: 500, color: "#4363d8" },
        { id: 2, name: "Redmark", eliminated: false, capitalHex: hex(180, 120), area: 700, color: "#3cb44b" }
      ]
    });
    const events = [
      { type: "territory_delta", gained: 4, lost: 2 },
      { type: "territory_exchange", empireId: 2, takenFromThem: 4, lostToThem: 2 }
    ];

    // Selected by the sentence under test rather than by the rival's name: this meta puts
    // Redmark's capital somewhere the fixture paints as mine, so "Redmark" now also appears in
    // #637's held-capital line, and matching on the name alone would pick whichever came first.
    const line = tickStory(tick(events), state(m)).find((p) => p.includes("You took"))!;

    expect(line).toContain("You took 4 hexes from Redmark and lost 2.");
    expect(line).not.toContain("Vermillion");
    expect(line).not.toContain("push");
    expect(line).not.toMatch(/north|south|east|west/);
  });

  it("accounts for every rival, not just the first, so Net still adds up", () => {
    const m = meta({
      empires: [
        { id: 1, name: "You", eliminated: false, capitalHex: CAPITAL, area: 900, color: "#e6194b" },
        { id: 2, name: "Redmark", eliminated: false, capitalHex: hex(180, 120), area: 700, color: "#3cb44b" },
        { id: 3, name: "Vermillion", eliminated: false, capitalHex: hex(100, 20), area: 500, color: "#4363d8" }
      ]
    });
    const events = [
      { type: "territory_delta", gained: 9, lost: 4 },
      { type: "territory_exchange", empireId: 2, takenFromThem: 6, lostToThem: 1 },
      { type: "territory_exchange", empireId: 3, takenFromThem: 3, lostToThem: 3 }
    ];

    const line = tickStory(tick(events), state(m)).find((p) => p.includes("Net:"))!;

    // 6 + 3 = 9 gained, 1 + 3 = 4 lost, net +5 — and every one of those numbers is on screen.
    expect(line).toContain("Redmark");
    expect(line).toContain("Vermillion");
    expect(line).toContain("Net: +5 territory");
  });

  it("estimates the march from the terrain ahead, not from this tick's pace", () => {
    // The two disagree on purpose. Pace says ceil(11 / 6) = 2 more ticks; the actual route is 11
    // hexes of cost-4 terrain against a 10-point budget, which the sim walks 2 hexes at a time —
    // 6 ticks. Projecting the pace is the cheap answer and it is wrong by a factor of three; the
    // player plans around this number, so it has to come from the ground the army will cross.
    const m = meta({ armyMovePointsPerTick: 10 });
    const events = [
      { type: "army_moved", forceId: 5, fromHex: hex(100, 96), toHex: hex(100, 90), hexesRemaining: 11 }
    ];

    const line = tickStory(tick(events), state(m)).find((p) => p.includes("marched"))!;

    expect(line).toContain("11 to go, about 6 more ticks");
    expect(line).not.toContain("about 2 more ticks");
  });

  it("drops the estimate entirely when the terrain ahead is not loaded", () => {
    // No ETA beats a wrong one — the same rule the army rows and the order list already follow.
    // A pace projection would happily print a number here, which is exactly why it had to go.
    const events = [
      { type: "army_moved", forceId: 5, fromHex: hex(100, 96), toHex: hex(100, 90), hexesRemaining: 11 }
    ];

    const line = tickStory(tick(events), state(meta(), false)).find((p) => p.includes("marched"))!;

    expect(line).toBe("Your Army 1 marched 6 hexes north — 11 to go.");
    expect(line).not.toContain("ticks");
  });

  it("counts a march in hex distance, not in rows-and-columns", () => {
    // Offset coordinates are not a hex metric: max(|dx|,|dy|) understates a diagonal march, and
    // the same number then divides into the ETA, so one wrong distance corrupts two clauses.
    const events = [
      { type: "army_moved", forceId: 5, fromHex: hex(100, 100), toHex: hex(95, 93), hexesRemaining: 4 }
    ];
    // The army's queued route matches the event's `hexesRemaining`, so the ETA clause is
    // consistent with the sentence it sits in rather than left over from another fixture.
    const m = meta();
    m.me!.armies[0].path = Array.from({ length: 4 }, (_, i) => hex(95, 92 - i));

    const line = tickStory(tick(events), state(m)).find((p) => p.includes("marched"))!;

    expect(line).toContain("marched 8 hexes");
    expect(line).not.toContain("marched 7 hexes");
  });

  describe("a march counts the steps it took, not the ground it crossed (issue #768)", () => {
    // The sentence puts two numbers side by side — "marched 10 hexes west — 29 to go" — and a
    // reader adds them. They only added up on a straight route: the first was straight-line
    // displacement, the second the sim's own count of waypoints left along the route. A queued
    // 44-step march reported 10 + 29 one tick and 27 + 1 the next (playtest #766, observation 2).
    // Both numbers were honest; presented as parts of one whole they were not.
    it("uses the sim's step count when the tick carries one", () => {
      // Nine steps between hexes six apart: the route bent around something.
      const events = [
        { type: "army_moved", forceId: 5, fromHex: hex(100, 96), toHex: hex(100, 90), hexesMoved: 9, hexesRemaining: 11 }
      ];

      const line = tickStory(tick(events), state(meta(), false)).find((p) => p.includes("marched"))!;

      expect(line).toBe("Your Army 1 marched 9 hexes north — 11 to go.");
    });

    it("adds up across the ticks of one winding route", () => {
      // The playtest's own march, told twice: 44 waypoints queued, a leg west and then a leg
      // south, each leg's displacement short of the steps it cost. Every tick's pair must
      // account for the whole of what was left when it began, or the two ticks contradict.
      const legs = [
        { from: hex(100, 100), to: hex(90, 100), moved: 10, remaining: 34 },
        { from: hex(90, 100), to: hex(88, 73), moved: 34, remaining: 0 }
      ];
      let route = 44;
      for (const leg of legs) {
        const events = [
          { type: "army_moved", forceId: 5, fromHex: leg.from, toHex: leg.to, hexesMoved: leg.moved, hexesRemaining: leg.remaining }
        ];
        const line = tickStory(tick(events), state(meta(), false)).find((p) => p.includes("marched"))!;
        const stepsTold = Number(/marched (\d+) hex/.exec(line)?.[1]);

        expect(stepsTold + leg.remaining).toBe(route);
        route = leg.remaining;
      }
    });

    it("falls back to the distance covered on a tick written before the sim counted steps", () => {
      // Every report already in the history table predates the field. Ticks like that keep the
      // number they were rendered with rather than losing their march sentence.
      const events = [
        { type: "army_moved", forceId: 5, fromHex: hex(100, 96), toHex: hex(100, 90), hexesRemaining: 11 }
      ];

      const line = tickStory(tick(events), state(meta(), false)).find((p) => p.includes("marched"))!;

      expect(line).toBe("Your Army 1 marched 6 hexes north — 11 to go.");
    });
  });

  it("does not read as a contradiction when the rival numbers differ from the totals", () => {
    // Straight from a live tick: 3 hexes gained (all from Rival) and 3 lost (none TO Rival —
    // they went to neutral decay). Rendering only the per-rival pair beside a total-derived net
    // said "took 3 ... lost 0 ... Net: +0", which reads like an arithmetic error.
    const events = [
      { type: "territory_delta", gained: 3, lost: 3 },
      { type: "territory_exchange", empireId: 2, takenFromThem: 3, lostToThem: 0 }
    ];

    const line = tickStory(tick(events), state()).find((p) => p.includes("territory"))!;

    // Every number the player can check must be accounted for: 3 taken from Rival, 3 lost in
    // total, and a net of zero that now follows visibly from both.
    expect(line).toContain("took 3 hexes from Redmark");
    expect(line).toMatch(/lost 3 to the wilds/);
    expect(line).toContain("Net: +0 territory");
  });

  it("keeps the spec's phrasing when the rival accounts for the whole tick", () => {
    const events = [
      { type: "territory_delta", gained: 340, lost: 120 },
      { type: "territory_exchange", empireId: 2, takenFromThem: 340, lostToThem: 120 }
    ];
    expect(tickStory(tick(events), state())).toContain(
      "You took 340 hexes from Redmark and lost 120. Net: +220 territory."
    );
  });

  it("an empty tick says so rather than rendering nothing", () => {
    expect(tickStory(tick([]), state())).toEqual(["Tick 214.", "A quiet tick."]);
    expect(tickStory(tick([], 7), state())).toEqual(["Tick 7.", "A quiet tick."]);
  });

  it("a tick with no events array at all is quiet, not broken", () => {
    const e: TickEvent = {
      type: "tick_completed", tick: 3, changedChunks: [],
      perEmpire: { "1": { income: 0, upkeep: 0, hexesGained: 0, hexesLost: 0, notes: [] } }
    };
    expect(tickStory(e, state())).toEqual(["Tick 3.", "A quiet tick."]);
  });

  it("an unknown event type falls through to the notes list verbatim", () => {
    const e = tick([{ type: "something_we_have_never_seen", weird: true }]);
    (e.perEmpire["1"] as { notes: string[] }).notes = ["recruit: cannot afford"];

    const story = tickStory(e, state());

    expect(story).toContain("recruit: cannot afford");
    expect(story.some((p) => p.includes("something_we_have_never_seen"))).toBe(false);
  });

  it("never throws on malformed events", () => {
    const junk = [null, 42, "nope", {}, { type: 5 }, { type: "battle" }, { type: "economy", income: "lots" }];
    expect(() => tickStory(tick(junk), state())).not.toThrow();
  });

  it("every number in the battle sentence comes from the event, not from arithmetic", () => {
    // Deliberately inconsistent numbers: if the renderer recomputed anything, it would
    // "correct" them and the assertion would fail.
    const odd = {
      ...BATTLE, lossTaken: 3, strengthAfter: 500,
      opponents: [{ empireId: 2, kind: "garrison", forceId: 3, lossInflicted: 7, strengthAfter: 999 }]
    };
    const sentence = tickStory(tick([odd]), state())[1];

    expect(sentence).toContain("taking 3 losses (now 500)");
    expect(sentence).toContain("inflicting 7 (their garrison stands at 999)");
  });

  it("reports a destruction you dealt from the enemy force's own event", () => {
    const events = [
      { type: "force_destroyed", empireId: 2, kind: "army", forceId: 4, hex: BATTLE_HEX, byEmpireIds: [1] }
    ];
    const story = tickStory(tick(events), state());
    expect(story.some((p) => p.includes("Redmark") && p.includes("destroyed"))).toBe(true);
  });

  it("reports your own loss when the destroyed force is yours", () => {
    const events = [
      { type: "force_destroyed", empireId: 1, kind: "army", forceId: 9, hex: BATTLE_HEX, byEmpireIds: [2] }
    ];
    const story = tickStory(tick(events), state());
    expect(story.some((p) => p.includes("lost") || p.includes("destroyed"))).toBe(true);
    expect(story.some((p) => p.includes("Redmark"))).toBe(true);
  });

  it("bankruptcy is called out rather than reported as an ordinary ledger line", () => {
    const events = [{ type: "economy", income: 10, upkeep: 900, treasuryAfter: 0, bankrupt: true }];
    const story = tickStory(tick(events), state());
    expect(story.some((p) => /bankrupt|could not pay|underpaid/i.test(p))).toBe(true);
  });

  it("an elimination is world news", () => {
    const events = [{ type: "empire_eliminated", empireId: 2 }];
    expect(tickStory(tick(events), state()).some((p) => p.includes("Redmark"))).toBe(true);
  });
});

// --- Tick-2315 shape: over-claimed kills and a false all-clear (issue #178) ---------------
//
// From playtest #176 observation 2: five own armies engaged, three enemy armies died, three
// survived on the hex — and the Log printed five "destroyed … The area lies open." lines. The
// count came from the wrong side of the fight (own engaged forces, not destroyed enemies), and
// "lies open" was asserted while three enemy armies were standing there.

const ENGAGED = [21, 22, 23, 24, 25];
const DEAD_ENEMY = [31, 32, 33];
const LIVE_ENEMY = [
  { id: 34, strength: 17 },
  { id: 35, strength: 41 },
  { id: 36, strength: 41 }
];

/** All five own armies fought the whole enemy stack, so every battle event lists every foe. */
function siege(): { events: unknown[]; m: Meta } {
  const opponents = [
    ...DEAD_ENEMY.map((id) => ({ empireId: 2, kind: "army", forceId: id, lossInflicted: 30, strengthAfter: 0 })),
    ...LIVE_ENEMY.map((e) => ({
      empireId: 2, kind: "army", forceId: e.id, lossInflicted: 12, strengthAfter: e.strength
    }))
  ];
  const events: unknown[] = ENGAGED.map((id) => ({
    type: "battle", kind: "army", forceId: id, lossTaken: 37, strengthAfter: 43, opponents
  }));
  for (const id of DEAD_ENEMY) {
    events.push({ type: "force_destroyed", empireId: 2, kind: "army", forceId: id, hex: BATTLE_HEX, byEmpireIds: [1] });
  }

  const m = meta({
    me: {
      empireId: 1,
      treasury: 1840,
      armies: ENGAGED.map((id) => ({ id, hex: BATTLE_HEX, strength: 43, path: [] })),
      garrisons: []
    },
    forces: [
      { empireId: 1, armies: ENGAGED.map((id) => ({ id, hex: BATTLE_HEX, strength: 43 })), garrisons: [] },
      { empireId: 2, armies: LIVE_ENEMY.map((e) => ({ id: e.id, hex: BATTLE_HEX, strength: e.strength })), garrisons: [] }
    ]
  });
  return { events, m };
}

it("claims one destruction per destroyed enemy force, not one per own engaged force", () => {
  const { events, m } = siege();
  const story = tickStory(tick(events, 2315), state(m));
  // Three enemy armies died; five of ours were swinging. The report answers "how many did we
  // kill", so the count has to come from the dead, not from the swingers.
  expect(story.filter((l) => l.includes("destroyed"))).toHaveLength(DEAD_ENEMY.length);
});

it("attributes a kill collectively when several own forces were engaged", () => {
  const { events, m } = siege();
  const story = tickStory(tick(events, 2315), state(m));
  // Split since #207: the kill sentence stands alone, and the engagement status — the count the
  // SURVIVING units act on — closes the whole engagement once, not a dead unit's line.
  // Named since #206: the dead force keeps its identity in the line reporting its death.
  expect(story).toContain("Your armies destroyed Redmark's Army 1 (#31) at least 70 hexes north-east of your capital.");
  expect(story).toContain("The battle continues — 3 enemy forces remain.");
});

it("never says the area lies open while enemy forces still stand on the hex", () => {
  const { events, m } = siege();
  const story = tickStory(tick(events, 2315), state(m));
  expect(story.join(" ")).not.toContain("The area lies open.");
});

it("still says the area lies open once the hex is genuinely clear", () => {
  // Same shape minus the survivors: nothing hostile left at the hex, so the all-clear is true.
  const { events } = siege();
  const m = meta({
    me: {
      empireId: 1,
      treasury: 1840,
      armies: ENGAGED.map((id) => ({ id, hex: BATTLE_HEX, strength: 43, path: [] })),
      garrisons: []
    },
    forces: [
      { empireId: 1, armies: ENGAGED.map((id) => ({ id, hex: BATTLE_HEX, strength: 43 })), garrisons: [] },
      { empireId: 2, armies: [], garrisons: [] }
    ]
  });
  const cleared = (events as Record<string, unknown>[]).map((ev) =>
    ev.type === "battle"
      ? { ...ev, opponents: (ev.opponents as unknown[]).slice(0, DEAD_ENEMY.length) }
      : ev
  );
  const story = tickStory(tick(cleared, 2315), state(m));
  expect(story).toContain("Your armies destroyed Redmark's Army 1 (#31) at least 70 hexes north-east of your capital.");
  expect(story).toContain("The area lies open.");
});

it("does not call the area open when our own force is the one that died", () => {
  // The mirror of the playtest complaint, seen from the losing side: our army is wiped while the
  // enemy still holds the hex. Our collapse says nothing about who is left standing there.
  const events = [
    {
      type: "battle", kind: "army", forceId: 9, lossTaken: 88, strengthAfter: 0,
      opponents: [{ empireId: 2, kind: "army", forceId: 34, lossInflicted: 5, strengthAfter: 41 }]
    },
    { type: "force_destroyed", empireId: 1, kind: "army", forceId: 9, hex: BATTLE_HEX, byEmpireIds: [2] }
  ];
  // The roster is what the fixture's own sentence describes: the army died, so it is gone from
  // meta.me as well as from the public forces list. It used to be left standing here, which is
  // why the closing line below could be asserted as "the battle continues" (issue #839).
  const m = meta({
    me: { empireId: 1, treasury: 1840, armies: [], garrisons: [] },
    forces: [
      { empireId: 1, armies: [], garrisons: [] },
      { empireId: 2, armies: [{ id: 34, hex: BATTLE_HEX, strength: 41 }], garrisons: [] }
    ]
  });

  const story = tickStory(tick(events, 2316), state(m));
  expect(story.join(" ")).not.toContain("The area lies open.");
  // Not "the battle continues" either — see the block below (#839). #519's own property, that our
  // collapse never reads as an all-clear, is what the first assertion holds.
  expect(story.some((l) => l.includes("holds the ground"))).toBe(true);
});

/**
 * The mirror of #519, one sentence over (issue #839, playtest #838 obs 1).
 *
 * #519 stopped "the area lies open" printing over the reader's own dead, because an all-clear
 * there reads as a victory. The other branch of the same function kept printing "The battle
 * continues — 1 enemy force remains" directly under three lines listing the reader's own losses,
 * to a player whose roster is now empty: a call to arms over their own corpse, about a fight
 * nobody of theirs is left to be part of.
 */
describe("a fight the reader has no one left in (issue #839)", () => {
  /** My army dies at BATTLE_HEX; `survivor` decides whether anything of mine is left there. */
  const wipedOut = (survivor: boolean): string[] => {
    const events = [
      {
        type: "battle", kind: "army", forceId: 9, lossTaken: 88, strengthAfter: 0,
        opponents: [{ empireId: 2, kind: "army", forceId: 34, lossInflicted: 5, strengthAfter: 41 }]
      },
      { type: "force_destroyed", empireId: 1, kind: "army", forceId: 9, hex: BATTLE_HEX, byEmpireIds: [2] }
    ];
    const mine = survivor ? [{ id: 5, hex: BATTLE_HEX, strength: 12, path: [] }] : [];
    const m = meta({
      me: { empireId: 1, treasury: 1840, armies: mine, garrisons: [] },
      forces: [
        { empireId: 1, armies: mine.map((a) => ({ id: a.id, hex: a.hex, strength: a.strength })), garrisons: [] },
        { empireId: 2, armies: [{ id: 34, hex: BATTLE_HEX, strength: 41 }], garrisons: [] }
      ]
    });
    return tickStory(tick(events, 2316), state(m));
  };

  it("says who holds the ground rather than calling the reader back to a fight", () => {
    const story = wipedOut(false);

    expect(story).toContain("1 enemy force holds the ground.");
    expect(story.join(" ")).not.toContain("The battle continues");
  });

  it("keeps the old wording while the reader still has a force in it", () => {
    // The sentence is right whenever there is somebody left to act on it — which is every fight
    // the reader is still in, and is what makes this a wording fix rather than a removal.
    const story = wipedOut(true);

    expect(story).toContain("The battle continues — 1 enemy force remains.");
  });

  it("still says the area lies open when the enemy is the one that is gone", () => {
    // The third branch is untouched: no enemy left is an all-clear however our own side fared.
    const events = [
      {
        type: "battle", kind: "army", forceId: 9, lossTaken: 4, strengthAfter: 84,
        opponents: [{ empireId: 2, kind: "army", forceId: 34, lossInflicted: 41, strengthAfter: 0 }]
      },
      { type: "force_destroyed", empireId: 2, kind: "army", forceId: 34, hex: BATTLE_HEX, byEmpireIds: [1] }
    ];
    const m = meta({
      forces: [
        { empireId: 1, armies: [{ id: 9, hex: BATTLE_HEX, strength: 84 }], garrisons: [] },
        { empireId: 2, armies: [], garrisons: [] }
      ]
    });
    const story = tickStory(tick(events, 2316), state(m));

    expect(story).toContain("The area lies open.");
  });
});

// --- Every engaged force's cost is reported exactly once (review of #178) -----------------
//
// Moving the kill out of the battle pass left a hole: a force whose ENTIRE opponent set died
// fell through `first === undefined` and said nothing at all, so what it paid that tick went
// unreported. The single-killer path hides it, because there the destruction sentence carries
// the cost — it only bites once two of ours share a kill.

it("reports what every engaged force paid, even when everything it met died", () => {
  const events = [
    { type: "battle", kind: "army", forceId: 21, lossTaken: 37, strengthAfter: 43,
      opponents: [{ empireId: 2, kind: "army", forceId: 31, lossInflicted: 30, strengthAfter: 0 }] },
    { type: "battle", kind: "army", forceId: 22, lossTaken: 12, strengthAfter: 68,
      opponents: [{ empireId: 2, kind: "army", forceId: 31, lossInflicted: 20, strengthAfter: 0 }] },
    { type: "force_destroyed", empireId: 2, kind: "army", forceId: 31, hex: BATTLE_HEX, byEmpireIds: [1] }
  ];
  const m = meta({
    me: {
      empireId: 1, treasury: 1840,
      armies: [
        { id: 21, hex: BATTLE_HEX, strength: 43, path: [] },
        { id: 22, hex: BATTLE_HEX, strength: 68, path: [] }
      ],
      garrisons: []
    },
    forces: [
      { empireId: 1, armies: [{ id: 21, hex: BATTLE_HEX, strength: 43 }, { id: 22, hex: BATTLE_HEX, strength: 68 }], garrisons: [] },
      { empireId: 2, armies: [], garrisons: [] }
    ]
  });

  const story = tickStory(tick(events, 214), state(m));
  expect(story.join(" ")).toContain("taking 37 losses (now 43)");
  expect(story.join(" ")).toContain("taking 12 losses (now 68)");
});

it("does not report the same force's cost twice when it is the sole killer", () => {
  // The destruction sentence already carries the cost here; a second line would say it again.
  const events = [
    { ...BATTLE, lossTaken: 4, strengthAfter: 84,
      opponents: [{ empireId: 2, kind: "garrison", forceId: 3, lossInflicted: 36, strengthAfter: 0 }] },
    { type: "force_destroyed", empireId: 2, kind: "garrison", forceId: 3, hex: BATTLE_HEX, byEmpireIds: [1] }
  ];
  const m = meta({ forces: [{ empireId: 1, armies: [], garrisons: [] }, { empireId: 2, armies: [], garrisons: [] }] });

  const story = tickStory(tick(events, 215), state(m));
  expect(story.filter((l) => l.includes("taking 4 losses"))).toHaveLength(1);
});

// `lossTaken` is a force's total for the TICK, across every opponent it met — never a per-kill
// figure. So exactly one line may state it. Two ways a second line appeared: a force credited
// with two sole kills got the cost stapled to both destruction sentences, and a force that met a
// survivor got it on its battle line AND again on the kill it owned.

it("states a force's cost once when it alone killed two enemies in one tick", () => {
  const events = [
    { type: "battle", kind: "army", forceId: 21, lossTaken: 37, strengthAfter: 43,
      opponents: [
        { empireId: 2, kind: "army", forceId: 31, lossInflicted: 30, strengthAfter: 0 },
        { empireId: 2, kind: "army", forceId: 32, lossInflicted: 25, strengthAfter: 0 }
      ] },
    { type: "force_destroyed", empireId: 2, kind: "army", forceId: 31, hex: BATTLE_HEX, byEmpireIds: [1] },
    { type: "force_destroyed", empireId: 2, kind: "army", forceId: 32, hex: BATTLE_HEX, byEmpireIds: [1] }
  ];
  const m = meta({
    me: { empireId: 1, treasury: 1840, armies: [{ id: 21, hex: BATTLE_HEX, strength: 43, path: [] }], garrisons: [] },
    forces: [
      { empireId: 1, armies: [{ id: 21, hex: BATTLE_HEX, strength: 43 }], garrisons: [] },
      { empireId: 2, armies: [], garrisons: [] }
    ]
  });

  const story = tickStory(tick(events, 214), state(m));
  // Both kills are still told — the count comes from the dead, as ever.
  expect(story.filter((l) => l.includes("destroyed"))).toHaveLength(2);
  // 37 is the tick total. Stated against each kill it reads as 74.
  expect(story.filter((l) => l.includes("taking 37 losses"))).toHaveLength(1);
  // One claim about the hex, not one per corpse.
  expect(story.filter((l) => l.includes("The area lies open"))).toHaveLength(1);
});

it("does not restate a cost the force's own battle line already carried", () => {
  // Met one survivor and killed one enemy alone: the battle line states the cost, so the
  // destruction sentence it owns must stay bare.
  const events = [
    { type: "battle", kind: "army", forceId: 21, lossTaken: 37, strengthAfter: 43,
      opponents: [
        { empireId: 2, kind: "army", forceId: 31, lossInflicted: 30, strengthAfter: 0 },
        { empireId: 2, kind: "army", forceId: 34, lossInflicted: 12, strengthAfter: 41 }
      ] },
    { type: "force_destroyed", empireId: 2, kind: "army", forceId: 31, hex: BATTLE_HEX, byEmpireIds: [1] }
  ];
  const m = meta({
    me: { empireId: 1, treasury: 1840, armies: [{ id: 21, hex: BATTLE_HEX, strength: 43, path: [] }], garrisons: [] },
    forces: [
      { empireId: 1, armies: [{ id: 21, hex: BATTLE_HEX, strength: 43 }], garrisons: [] },
      { empireId: 2, armies: [{ id: 34, hex: BATTLE_HEX, strength: 41 }], garrisons: [] }
    ]
  });

  const story = tickStory(tick(events, 214), state(m));
  expect(story.filter((l) => l.includes("taking 37 losses"))).toHaveLength(1);
  expect(story.some((l) => l.includes("destroyed"))).toBe(true);
});

it("names a surviving opponent in the battle line, never one that just died", () => {
  // Guards the `opponents.find(o => o.strengthAfter > 0)` pick: reverting it to opponents[0]
  // leaves every other test green while printing "their army stands at 0" as live opposition.
  const { events, m } = siege();
  const story = tickStory(tick(events, 2315), state(m));
  expect(story.join(" ")).not.toContain("stands at 0");
  // The three survivors pool into one line since #1057; the dead are still not in it — the
  // pooled strength is the LIVE ones' sum (17 + 41 + 41), and the dead add nothing to the count.
  const live = LIVE_ENEMY.reduce((n, e) => n + e.strength, 0);
  expect(story.some((l) => l.startsWith(`${LIVE_ENEMY.length} of Redmark's armies`) && l.includes(`stand at ${live} in all`))).toBe(true);
});

// --- order rejections (issue #184) -------------------------------------------------------

/** Every (orderType, reason) pair TickPipeline emits for the three player-facing order types,
 *  with the exact prose the Log must show. Read off applyRecruit/applyReinforce/applyBuildGarrison. */
const REJECTION_CASES: [string, string, string][] = [
  ["garrison", "empire not found or eliminated", "Your garrison order failed: your empire is gone."],
  ["garrison", "hex not owned", "Your garrison order failed: you do not own that hex."],
  ["garrison", "hex is water", "Your garrison order failed: you cannot build a garrison on water."],
  ["garrison", "garrison already exists", "Your garrison order failed: that hex already has a garrison."],
  ["garrison", "strength must be positive", "Your garrison order failed: the strength must be positive."],
  ["garrison", "cannot afford", "Your garrison order failed: your treasury cannot afford it."],
  ["recruit", "empire not found or eliminated", "Your recruit order failed: your empire is gone."],
  ["recruit", "strength must be positive", "Your recruit order failed: the strength must be positive."],
  ["recruit", "cannot afford", "Your recruit order failed: your treasury cannot afford it."],
  ["recruit", "capital not owned", "Your recruit order failed: you no longer hold your capital."],
  ["reinforce", "empire not found or eliminated", "Your reinforce order failed: your empire is gone."],
  ["reinforce", "army not found or not owned", "Your reinforce order failed: that army is gone or not yours."],
  ["reinforce", "army not at capital", "Your reinforce order failed: the army must be at your capital."],
  ["reinforce", "amount must be positive", "Your reinforce order failed: the amount must be positive."],
  ["reinforce", "cannot afford", "Your reinforce order failed: your treasury cannot afford it."]
];

/**
 * #617 (playtest #616, fresh-eyes lens): the game narrates a purchase at length when it FAILS —
 * fifteen bespoke rejection sentences, right above — and said nothing at all when it succeeded.
 * The closing treasury was right, but the only causes named were income and upkeep, so the
 * arithmetic the sentence invites came out over by exactly the purchase's cost.
 */
describe("successful orders (issue #617)", () => {
  const APPLIED_RECRUIT = { type: "order_applied", orderType: "recruit", strength: 100, hex: CAPITAL, forceId: 12 };

  it("narrates a recruit, naming what it cost", () => {
    const story = tickStory(tick([APPLIED_RECRUIT]), state());
    // 100 strength at the fixture's armyCostPerStrength of 10 — the price is derived from meta,
    // never spelled into the sentence (#186).
    expect(story).toContain("You recruited an army of 100 strength for 1,000 — it musters at your capital.");
  });

  it("narrates a garrison, naming what it cost and where it stands", () => {
    const story = tickStory(
      tick([{ type: "order_applied", orderType: "garrison", strength: 50, hex: BATTLE_HEX, forceId: 13 }]),
      state()
    );
    expect(story).toContain("You built a garrison of 50 strength for 400 at least 70 hexes north-east of your capital.");
  });

  it("narrates a reinforce against the army it went into", () => {
    const story = tickStory(
      tick([{ type: "order_applied", orderType: "reinforce", strength: 40, hex: CAPITAL, forceId: 5 }]),
      state()
    );
    expect(story).toContain("You reinforced Army 1 by 40 strength for 400.");
  });

  it("narrates a disband — an order that did what it said, told nowhere before", () => {
    // The disbanded force is already off the roster by the time the story renders, which is the
    // case #269's death form exists for: the positional name the player was tracking, bridged to
    // the id, reconstructed from the survivors plus the force this report says is gone.
    const gone = meta({ me: { ...meta().me!, armies: [meta().me!.armies[1]], garrisons: [] } });
    const army = tickStory(
      tick([{ type: "order_applied", orderType: "disband_army", strength: 120, hex: hex(100, 90), forceId: 5 }]),
      state(gone)
    );
    expect(army).toContain("You disbanded Army 1 (#5).");

    const garrison = tickStory(
      tick([{ type: "order_applied", orderType: "disband_garrison", strength: 50, hex: BATTLE_HEX, forceId: 3 }]),
      state(gone)
    );
    expect(garrison).toContain("You disbanded Garrison 1 (#3).");
  });

  it("says nothing extra for an applied move — army_moved already tells that story", () => {
    // The one applied order that is narrated elsewhere on the same tick. Telling it twice in two
    // dialects is what this module refuses to do everywhere else.
    const story = tickStory(
      tick([
        { type: "order_applied", orderType: "move", strength: null, hex: hex(100, 60), forceId: 5 },
        { type: "army_moved", forceId: 5, fromHex: hex(100, 90), toHex: hex(100, 80), hexesRemaining: 0 }
      ]),
      state()
    );
    expect(story.filter((l) => /marched/.test(l))).toHaveLength(1);
    expect(story.some((l) => /move order/i.test(l))).toBe(false);
  });

  it("the tick's numbers reconcile: opening + income − upkeep − spends = closing", () => {
    // The issue's own arithmetic, with its own figures. Before the fix the story named income and
    // upkeep as the only causes and the sum missed the closing balance by the recruit's cost.
    const opening = 24424;
    const story = tickStory(
      tick([APPLIED_RECRUIT, { type: "economy", income: 115, upkeep: 19, treasuryAfter: 23520 }]),
      state()
    );

    const economy = story.find((l) => l.startsWith("Income"));
    expect(economy).toBeDefined();
    const [, income, upkeep, after] = /Income (\d+) against upkeep (\d+) left the treasury at ([\d,]+)\./.exec(
      economy!
    )!;
    const spent = story
      .map((l) => /\bfor ([\d,]+)\b/.exec(l))
      .filter((m): m is RegExpExecArray => m !== null)
      .reduce((sum, m) => sum + Number(m[1].replace(/,/g, "")), 0);

    expect(spent).toBe(1000);
    expect(opening + Number(income) - Number(upkeep) - spent).toBe(Number(after.replace(/,/g, "")));
  });

  it("tells the purchase before the balance it explains", () => {
    const story = tickStory(
      tick([{ type: "economy", income: 115, upkeep: 19, treasuryAfter: 23520 }, APPLIED_RECRUIT]),
      state()
    );
    const purchase = story.findIndex((l) => l.startsWith("You recruited"));
    const economy = story.findIndex((l) => l.startsWith("Income"));
    expect(purchase).toBeGreaterThan(-1);
    expect(purchase).toBeLessThan(economy);
  });

  it("an applied order with no usable fields renders nothing rather than a broken sentence", () => {
    const story = tickStory(tick([{ type: "order_applied" }]), state());
    expect(story).toEqual(["Tick 214.", "A quiet tick."]);
  });

  it("an unknown applied order type stays silent rather than inventing prose for it", () => {
    // Unlike a rejection, which must always say SOMETHING: a rejection the player cannot see is a
    // player stuck repeating it, while an unnamed success is at worst an unremarked one.
    const story = tickStory(
      tick([{ type: "order_applied", orderType: "annex", strength: 5, hex: CAPITAL, forceId: 1 }]),
      state()
    );
    expect(story).toEqual(["Tick 214.", "A quiet tick."]);
  });
});

describe("order rejections", () => {
  it.each(REJECTION_CASES)("renders %s / '%s' as player prose", (orderType, reason, prose) => {
    const story = tickStory(tick([{ type: "order_rejected", orderType, reason }]), state());
    expect(story).toContain(prose);
  });

  it("an unknown reason still renders a sentence, never nothing", () => {
    const story = tickStory(
      tick([{ type: "order_rejected", orderType: "garrison", reason: "some brand-new rule" }]),
      state()
    );
    expect(story).toContain("Your garrison order failed (some brand-new rule).");
  });

  it("an unknown order type still renders a sentence, underscores spelled out", () => {
    const story = tickStory(
      tick([{ type: "order_rejected", orderType: "disband_army", reason: "not found or not owned" }]),
      state()
    );
    expect(story).toContain("Your disband army order failed (not found or not owned).");
  });

  it("a rejection with no usable fields still renders a sentence", () => {
    const story = tickStory(tick([{ type: "order_rejected" }]), state());
    expect(story).toContain("Your order failed.");
  });

  it("the rejection sentence appears before the raw-notes tail", () => {
    const e = tick([{ type: "order_rejected", orderType: "garrison", reason: "garrison already exists" }]);
    (e.perEmpire["1"] as { notes: string[] }).notes = ["some other pass reported this"];

    const story = tickStory(e, state());

    const sentence = story.indexOf("Your garrison order failed: that hex already has a garrison.");
    const note = story.indexOf("some other pass reported this");
    expect(sentence).toBeGreaterThan(-1);
    expect(note).toBeGreaterThan(-1);
    expect(sentence).toBeLessThan(note);
  });

  it("the sim's paired note is not repeated beside the sentence that told it", () => {
    // TickPipeline records every rejection twice — a note and a typed event. Once the event has
    // a sentence, echoing the developer string beside it would tell the same failure twice.
    const e = tick([{ type: "order_rejected", orderType: "garrison", reason: "garrison already exists" }]);
    (e.perEmpire["1"] as { notes: string[] }).notes = [
      "build garrison: garrison already exists",
      "unrelated note nothing covers"
    ];

    const story = tickStory(e, state());

    expect(story).toContain("Your garrison order failed: that hex already has a garrison.");
    expect(story).toContain("unrelated note nothing covers");
    expect(story).not.toContain("build garrison: garrison already exists");
  });
});
// --- pluralization (issue #187) ----------------------------------------------------------

describe("count pluralization", () => {
  const exchange = (takenFromThem: number, lostToThem: number): unknown[] => [
    { type: "territory_delta", gained: takenFromThem, lost: lostToThem },
    { type: "territory_exchange", empireId: 2, takenFromThem, lostToThem }
  ];
  const line = (events: unknown[]): string => tickStory(tick(events), state()).join("\n");

  it("took-and-lost clause: '1 hex' at one, '2 hexes' at two", () => {
    expect(line(exchange(1, 1))).toContain("You took 1 hex from Redmark and lost 1.");
    expect(line(exchange(2, 2))).toContain("You took 2 hexes from Redmark and lost 2.");
  });

  it("lost-only clause: '1 hex' at one, '2 hexes' at two", () => {
    expect(line(exchange(0, 1))).toContain("You lost 1 hex to Redmark.");
    expect(line(exchange(0, 2))).toContain("You lost 2 hexes to Redmark.");
  });

  it("took-only clause: '1 hex' at one, '2 hexes' at two", () => {
    expect(line(exchange(1, 0))).toContain("You took 1 hex from Redmark and gave none back");
    expect(line(exchange(2, 0))).toContain("You took 2 hexes from Redmark and gave none back");
  });

  it("plain gained/lost sentence pluralizes too", () => {
    const one = tickStory(tick([{ type: "territory_delta", gained: 1, lost: 0 }]), state()).join("\n");
    expect(one).toContain("You gained 1 hex and lost 0");
    const two = tickStory(tick([{ type: "territory_delta", gained: 2, lost: 1 }]), state()).join("\n");
    expect(two).toContain("You gained 2 hexes and lost 1");
  });

  it("a one-hex march is '1 hex', not '1 hexes'", () => {
    const e = tick([{ type: "army_moved", forceId: 5, fromHex: hex(100, 90), toHex: hex(100, 89), hexesRemaining: 0 }]);
    expect(tickStory(e, state()).join("\n")).toContain("marched 1 hex north");
  });

  it("zero keeps the plural — 'You gained 0 hexes', the English of nothing", () => {
    // The spec's zero case lives here: the exchange branches route t === 0 elsewhere, so the
    // plain gained/lost sentence is the one place a zero count actually renders.
    const story = tickStory(tick([{ type: "territory_delta", gained: 0, lost: 3 }]), state()).join("\n");
    expect(story).toContain("You gained 0 hexes and lost 3");
  });

  it("the destruction pass's cost suffix pluralizes too — the site the rebase picked up", () => {
    // A sole killer that met only dead foes: the battle line stays silent (#178's costStated) and
    // the kill sentence carries the cost. The existing '1 loss' test exercises the BATTLE pass;
    // this one holds the other emitter of the same phrase.
    const events = [
      { type: "battle", kind: "army", forceId: 9, lossTaken: 1, strengthAfter: 99,
        opponents: [{ empireId: 2, kind: "army", forceId: 3, lossInflicted: 30, strengthAfter: 0 }] },
      { type: "force_destroyed", empireId: 2, kind: "army", forceId: 3, hex: BATTLE_HEX, byEmpireIds: [1] }
    ];
    const story = tickStory(tick(events), state()).join("\n");
    expect(story).toContain("taking 1 loss (now 99)");
    expect(story).not.toContain("1 losses");
  });

  it("a single casualty is '1 loss', not '1 losses'", () => {
    const e = tick([{ ...BATTLE, lossTaken: 1 }]);
    const story = tickStory(e, state()).join("\n");
    expect(story).toContain("taking 1 loss ");
    expect(story).not.toContain("1 losses");
  });
});

// --- Tick-2333 shape: shared stacks must add up (issue #205) ------------------------------
//
// lossInflicted is the FOE's total loss this tick (BattlePass loss[j]), identical in every own
// event that engaged it. Naming one survivor per line and stapling that shared number to it
// printed "inflicting 79" seven times against a force that entered the tick with 10 strength.

describe("shared-stack battle lines (issue #205)", () => {
  const OWN = [21, 22, 23];
  const FOES = [
    { id: 34, loss: 10, after: 21 },
    { id: 35, loss: 20, after: 41 },
    { id: 36, loss: 30, after: 5 }
  ];

  /** Every own army fought the whole surviving enemy stack. */
  function sharedStack(): { events: unknown[]; m: Meta } {
    const opponents = FOES.map((f) => ({
      empireId: 2, kind: "army", forceId: f.id, lossInflicted: f.loss, strengthAfter: f.after
    }));
    const events: unknown[] = OWN.map((id) => ({
      type: "battle", kind: "army", forceId: id, lossTaken: 7, strengthAfter: 43, opponents
    }));
    const m = meta({
      me: {
        empireId: 1,
        treasury: 1840,
        armies: OWN.map((id) => ({ id, hex: BATTLE_HEX, strength: 43, path: [] })),
        garrisons: []
      },
      forces: [
        { empireId: 1, armies: OWN.map((id) => ({ id, hex: BATTLE_HEX, strength: 43 })), garrisons: [] },
        { empireId: 2, armies: FOES.map((f) => ({ id: f.id, hex: BATTLE_HEX, strength: f.after })), garrisons: [] }
      ]
    });
    return { events, m };
  }

  it("own lines carry own cost only — no foe's numbers repeat per line", () => {
    // Since #730 the three identical lines are one counted line; what #205 pins is unchanged —
    // the sentence carries THIS side's cost and no foe's numbers, and "each" says the cost is
    // true of every one of the three rather than summed across them.
    const { events, m } = sharedStack();
    const story = tickStory(tick(events, 2333), state(m));
    const ownLines = story.filter((l) => l.includes("fought"));
    expect(ownLines).toHaveLength(1);
    expect(ownLines[0]).toMatch(/^3 of your armies fought 3 of Redmark's armies/);
    expect(ownLines[0]).toContain("each taking 7 losses (now 43)");
    expect(ownLines[0]).not.toContain("inflicting");
  });

  it("the surviving foes' numbers are told exactly once, so the log adds up", () => {
    // Three survivors of one owner pool into one line since #1057; what #205 pins is unchanged —
    // the foes' totals appear once, never once per own engaged force, and they add up.
    const { events, m } = sharedStack();
    const story = tickStory(tick(events, 2333), state(m));
    const sumLoss = FOES.reduce((n, f) => n + f.loss, 0);
    const sumAfter = FOES.reduce((n, f) => n + f.after, 0);
    const inflictedMentions = story.join(" ").match(/lost \d+ this tick/g) ?? [];
    expect(inflictedMentions).toEqual([`lost ${sumLoss} this tick`]);
    expect(story.filter((l) => l.includes(`stand at ${sumAfter} in all`))).toHaveLength(1);
  });

  it("a single shared foe is named on each line but its numbers are still told once", () => {
    // The 2332 mirror: several own forces vs one survivor. The name is unambiguous, the shared
    // number is not — it moves to the one summary line.
    const opponents = [{ empireId: 2, kind: "army", forceId: 34, lossInflicted: 10, strengthAfter: 21 }];
    const events: unknown[] = [21, 22].map((id) => ({
      type: "battle", kind: "army", forceId: id, lossTaken: 4, strengthAfter: 39, opponents
    }));
    const m = meta({
      me: {
        empireId: 1,
        treasury: 1840,
        armies: [21, 22].map((id) => ({ id, hex: BATTLE_HEX, strength: 39, path: [] })),
        garrisons: []
      },
      forces: [
        { empireId: 1, armies: [21, 22].map((id) => ({ id, hex: BATTLE_HEX, strength: 39 })), garrisons: [] },
        { empireId: 2, armies: [{ id: 34, hex: BATTLE_HEX, strength: 21 }], garrisons: [] }
      ]
    });
    const story = tickStory(tick(events, 2332), state(m));
    // One counted line since #730; the foe is still NAMED on it (the name was never the ambiguous
    // part) and its shared number still appears exactly once, on the summary line below.
    const ownLines = story.filter((l) => l.includes("fought"));
    expect(ownLines).toHaveLength(1);
    expect(ownLines[0]).toContain("2 of your armies fought Redmark's Army 1");
    expect(ownLines[0]).not.toContain("inflicting");
    expect(story.filter((l) => l.includes("lost 10 this tick"))).toHaveLength(1);
  });

  it("the sole-engager single-opponent case renders exactly as it always has", () => {
    // All of the foe's incoming came from this one force, so the inline attribution is honest —
    // and the spec's tick-214 exact-string pin above is the stronger version of this assertion.
    const story = tickStory(tick([BATTLE]), state());
    expect(story[1]).toContain(
      "fought Redmark's Garrison 1 at least 70 hexes north-east of your capital, taking 9 losses (now 88) and " +
        "inflicting 14 (their garrison stands at 36)."
    );
    expect(story.join(" ")).not.toContain("this tick and stands at");
  });
});

// --- enemy survivors pooled like our own forces (issue #1057) ----------------------------
//
// Playtest #1056: ten of Georg's armies on a capital printed ten "Georg's Army N lost 4 this tick
// and stands at 89" lines, pushing the outcome, territory and treasury off a phone, while the
// defender's own forces were already counted into one line (#730).

describe("enemy survivors of one fight pool into one line (issue #1057)", () => {
  /** My army 21 fought `foes` (all Georg's — empire 2, all standing at BATTLE_HEX). */
  function fight(foes: Array<{ id: number; kind?: string; loss: number; after: number }>): { events: unknown[]; m: Meta } {
    const opponents = foes.map((f) => ({
      empireId: 2, kind: f.kind ?? "army", forceId: f.id, lossInflicted: f.loss, strengthAfter: f.after
    }));
    const events: unknown[] = [
      { type: "battle", kind: "army", forceId: 21, lossTaken: 21, strengthAfter: 60, opponents }
    ];
    const m = meta({
      me: { empireId: 1, treasury: 1840, armies: [{ id: 21, hex: BATTLE_HEX, strength: 60, path: [] }], garrisons: [] },
      forces: [
        { empireId: 1, armies: [{ id: 21, hex: BATTLE_HEX, strength: 60 }], garrisons: [] },
        {
          empireId: 2,
          armies: foes.filter((f) => (f.kind ?? "army") === "army").map((f) => ({ id: f.id, hex: BATTLE_HEX, strength: f.after })),
          garrisons: foes.filter((f) => f.kind === "garrison").map((f) => ({ id: f.id, hex: BATTLE_HEX, strength: f.after }))
        }
      ]
    });
    return { events, m };
  }
  const enemyLines = (story: string[]): string[] => story.filter((l) => /this tick and stands? at/.test(l));

  it("ten enemy armies in one fight give ONE pooled line with the summed loss and strength", () => {
    // The playtest's shape: 10 armies, losses summing to 43, standing at 893 in all.
    const losses = [4, 4, 4, 4, 4, 4, 4, 5, 5, 5];
    const afters = [89, 89, 89, 89, 89, 89, 89, 90, 90, 90];
    const foes = losses.map((loss, i) => ({ id: 20 + i, loss, after: afters[i] }));
    const { events, m } = fight(foes);
    const story = tickStory(tick(events, 10104), state(m));

    expect(enemyLines(story)).toEqual(["10 of Redmark's armies lost 43 this tick and stand at 893 in all."]);
    // #537: the pooled numbers ARE the sums of the per-force numbers the report carries.
    expect(losses.reduce((a, b) => a + b, 0)).toBe(43);
    expect(afters.reduce((a, b) => a + b, 0)).toBe(893);
  });

  it("two enemy armies keep their own named lines, as small fights always read", () => {
    const { events, m } = fight([{ id: 20, loss: 4, after: 89 }, { id: 21, loss: 5, after: 90 }]);
    const lines = enemyLines(tickStory(tick(events), state(m)));
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/^Redmark's Army \d+ lost 4 this tick and stands at 89\.$/);
    expect(lines[1]).toMatch(/^Redmark's Army \d+ lost 5 this tick and stands at 90\.$/);
  });

  it("groups only like with like: three armies pool, a lone garrison keeps its own line", () => {
    const { events, m } = fight([
      { id: 20, loss: 4, after: 89 },
      { id: 21, loss: 4, after: 89 },
      { id: 22, loss: 5, after: 90 },
      { id: 7, kind: "garrison", loss: 11, after: 30 }
    ]);
    const lines = enemyLines(tickStory(tick(events), state(m)));
    expect(lines).toEqual([
      "3 of Redmark's armies lost 13 this tick and stand at 268 in all.",
      expect.stringMatching(/^Redmark's Garrison \d+ lost 11 this tick and stands at 30\.$/)
    ]);
  });

  it("the pooled subject is the same words the battle line used for the same foes", () => {
    // One helper names the stack on both lines, so "fought 3 of Redmark's armies" and "3 of
    // Redmark's armies lost …" cannot drift apart (#537).
    const { events, m } = fight([{ id: 20, loss: 4, after: 89 }, { id: 21, loss: 4, after: 89 }, { id: 22, loss: 5, after: 90 }]);
    const story = tickStory(tick(events), state(m));
    expect(story.some((l) => l.includes("fought 3 of Redmark's armies"))).toBe(true);
    expect(enemyLines(story)[0].startsWith("3 of Redmark's armies lost")).toBe(true);
  });
});

// --- engagement status once per hex (issue #207) ------------------------------------------

describe("engagement status reaches the survivors (issue #207)", () => {
  const OWN = [21, 22, 23];
  const FOES = [
    { id: 34, loss: 10, after: 21 },
    { id: 35, loss: 20, after: 41 }
  ];

  /** Three own armies fought two survivors; one of ours died in the exchange. */
  function survivorsAndADeath(): { events: unknown[]; m: Meta } {
    const opponents = FOES.map((f) => ({
      empireId: 2, kind: "army", forceId: f.id, lossInflicted: f.loss, strengthAfter: f.after
    }));
    const events: unknown[] = [
      ...OWN.map((id) => ({
        type: "battle", kind: "army", forceId: id,
        lossTaken: id === 23 ? 43 : 7, strengthAfter: id === 23 ? 0 : 36, opponents
      })),
      { type: "force_destroyed", empireId: 1, kind: "army", forceId: 23, hex: BATTLE_HEX, byEmpireIds: [2] }
    ];
    const m = meta({
      me: {
        empireId: 1,
        treasury: 1840,
        armies: [21, 22].map((id) => ({ id, hex: BATTLE_HEX, strength: 36, path: [] })),
        garrisons: []
      },
      forces: [
        { empireId: 1, armies: [21, 22].map((id) => ({ id, hex: BATTLE_HEX, strength: 36 })), garrisons: [] },
        { empireId: 2, armies: FOES.map((f) => ({ id: f.id, hex: BATTLE_HEX, strength: f.after })), garrisons: [] }
      ]
    });
    return { events, m };
  }

  it("the count is told once for the engagement, not attached to the dead unit's line", () => {
    const { events, m } = survivorsAndADeath();
    const story = tickStory(tick(events, 2333), state(m));

    const countLines = story.filter((l) => l.includes("enemy forces remain"));
    expect(countLines).toEqual(["The battle continues — 2 enemy forces remain."]);
    // Not stapled to any unit's own sentence — dead or alive: the surviving units' narration is
    // the whole story, and the engagement status closes it for all of them.
    expect(story.filter((l) => l.includes("fought") && l.includes("remain"))).toEqual([]);
    expect(story.filter((l) => l.includes("You lost") && l.includes("remain"))).toEqual([]);
  });

  it("two hexes each report their own count, and say which hex", () => {
    const otherHex = hex(60, 120); // west of the capital at (100, 120)
    const events: unknown[] = [
      {
        type: "battle", kind: "army", forceId: 21, lossTaken: 3, strengthAfter: 40,
        opponents: [{ empireId: 2, kind: "army", forceId: 34, lossInflicted: 5, strengthAfter: 21 }]
      },
      {
        type: "battle", kind: "army", forceId: 22, lossTaken: 4, strengthAfter: 39,
        opponents: [{ empireId: 2, kind: "garrison", forceId: 90, lossInflicted: 6, strengthAfter: 12 }]
      }
    ];
    const m = meta({
      me: {
        empireId: 1,
        treasury: 1840,
        armies: [
          { id: 21, hex: BATTLE_HEX, strength: 40, path: [] },
          { id: 22, hex: otherHex, strength: 39, path: [] }
        ],
        garrisons: []
      },
      forces: [
        {
          empireId: 1,
          armies: [
            { id: 21, hex: BATTLE_HEX, strength: 40 },
            { id: 22, hex: otherHex, strength: 39 }
          ],
          garrisons: []
        },
        {
          empireId: 2,
          armies: [{ id: 34, hex: BATTLE_HEX, strength: 21 }],
          garrisons: [{ id: 90, hex: otherHex, strength: 12 }]
        }
      ]
    });
    const story = tickStory(tick(events, 2334), state(m));

    const statusLines = story.filter((l) => l.includes("The battle continues"));
    expect(statusLines).toHaveLength(2);
    expect(statusLines.some((l) => l.includes("north-east of your capital") && l.includes("1 enemy force remains"))).toBe(true);
    expect(statusLines.some((l) => l.includes("west of your capital") && l.includes("1 enemy force remains"))).toBe(true);
  });

  it("a single-hex tick names no location — there is only one fight to mean", () => {
    const { events, m } = survivorsAndADeath();
    const story = tickStory(tick(events, 2333), state(m));
    const status = story.find((l) => l.includes("enemy forces remain"))!;
    expect(status).toBe("The battle continues — 2 enemy forces remain.");
  });
});

// A force that died this tick is already gone from `meta` by the time the story renders, and
// forceName bailed to a bare `your army` before reaching forceLabel — so the units that died lost
// their identity in exactly the lines reporting their death, in lower case, sandwiched between
// correctly-labelled live ones (#206, playtest #200 observation 2).

it("names our own force in the lines that report its death", () => {
  const events = [
    { type: "battle", kind: "army", forceId: 9, lossTaken: 42, strengthAfter: 0,
      opponents: [{ empireId: 2, kind: "army", forceId: 31, lossInflicted: 12, strengthAfter: 55 }] },
    { type: "force_destroyed", empireId: 1, kind: "army", forceId: 9, hex: BATTLE_HEX, byEmpireIds: [2] }
  ];
  // Army 9 fought and died, so meta no longer carries it; army 5 is the survivor meta does carry.
  const m = meta({
    me: { empireId: 1, treasury: 1840, armies: [{ id: 5, hex: hex(100, 90), strength: 120, path: [] }], garrisons: [] },
    forces: [
      { empireId: 1, armies: [{ id: 5, hex: hex(100, 90), strength: 120 }], garrisons: [] },
      { empireId: 2, armies: [{ id: 31, hex: BATTLE_HEX, strength: 55 }], garrisons: [] }
    ]
  });

  const story = tickStory(tick(events, 2333), state(m));
  const dead = story.filter((l) => l.includes("#9"));
  expect(dead.length, story.join("\n")).toBe(2);
  // Sentence-initial and capitalised: the old fallback read "your army fought …". The label
  // itself moved from "Army #9" to the death form in #528 — a unit keeps ONE name across every
  // sentence of the tick it dies in, and the death line below already used that form.
  expect(story.some((l) => l.startsWith("Your Army 2 (#9) fought"))).toBe(true);
  expect(story.some((l) => l.includes("You lost your Army 2 (#9)"))).toBe(true);
  expect(story.join(" ")).not.toContain("your army");
});

it("names the enemy force that died, rather than calling every one of them 'their army'", () => {
  const events = [
    { type: "battle", kind: "army", forceId: 5, lossTaken: 4, strengthAfter: 84,
      opponents: [
        { empireId: 2, kind: "army", forceId: 31, lossInflicted: 30, strengthAfter: 0 },
        { empireId: 2, kind: "army", forceId: 32, lossInflicted: 25, strengthAfter: 0 }
      ] },
    { type: "force_destroyed", empireId: 2, kind: "army", forceId: 31, hex: BATTLE_HEX, byEmpireIds: [1] },
    { type: "force_destroyed", empireId: 2, kind: "army", forceId: 32, hex: BATTLE_HEX, byEmpireIds: [1] }
  ];
  const m = meta({
    me: { empireId: 1, treasury: 1840, armies: [{ id: 5, hex: BATTLE_HEX, strength: 84, path: [] }], garrisons: [] },
    forces: [
      { empireId: 1, armies: [{ id: 5, hex: BATTLE_HEX, strength: 84 }], garrisons: [] },
      { empireId: 2, armies: [], garrisons: [] }
    ]
  });

  const story = tickStory(tick(events, 2333), state(m));
  const kills = story.filter((l) => l.includes("destroyed"));
  expect(kills.length).toBe(2);
  // Two dead enemies, two distinguishable sentences — they used to be identical prose.
  expect(new Set(kills).size).toBe(2);
  // Bridged since #269: the destruction line carries the pre-tick positional name AND the id.
  expect(story.some((l) => l.includes("Redmark's Army 1 (#31)"))).toBe(true);
  expect(story.some((l) => l.includes("Redmark's Army 2 (#32)"))).toBe(true);
});

it("still numbers a living force by its position, exactly as the panel does", () => {
  // The fix must not renumber anything that is still on the board: forceLabel's positional form
  // is what the panel's rows use, and a unit has to be called the same thing in both places.
  const events = [{ ...BATTLE, forceId: 9, lossTaken: 4, strengthAfter: 84, opponents: [] }];
  const story = tickStory(tick(events, 215), state(meta()));
  expect(story.some((l) => l.startsWith("Your Army 2 fought"))).toBe(true);
  expect(story.join(" ")).not.toContain("#");
});

// --- the victor's narration when every opponent dies (issue #263) -------------------------

describe("the victor's log identifies who was fought when the enemy dies that tick", () => {
  /** The tick-2387 shape from playtest #262: one own army, every opponent dead by tick's end. */
  function victoryFixture(): { events: unknown[]; m: Meta } {
    const events: unknown[] = [
      {
        type: "battle", kind: "army", forceId: 9, lossTaken: 2, strengthAfter: 93,
        opponents: [
          { empireId: 2, kind: "army", forceId: 65, lossInflicted: 30, strengthAfter: 0 },
          { empireId: 2, kind: "army", forceId: 66, lossInflicted: 28, strengthAfter: 0 }
        ]
      },
      { type: "force_destroyed", empireId: 2, kind: "army", forceId: 65, hex: BATTLE_HEX, byEmpireIds: [1] },
      { type: "force_destroyed", empireId: 2, kind: "army", forceId: 66, hex: BATTLE_HEX, byEmpireIds: [1] }
    ];
    const m = meta({
      me: {
        empireId: 1,
        treasury: 1840,
        armies: [
          { id: 5, hex: hex(100, 90), strength: 120, path: [] },
          { id: 9, hex: BATTLE_HEX, strength: 93, path: [] }
        ],
        garrisons: []
      },
      // The dead are gone from meta by render time — the exact condition #206 fixed.
      forces: [
        { empireId: 1, armies: [{ id: 5, hex: hex(100, 90), strength: 120 }, { id: 9, hex: BATTLE_HEX, strength: 93 }], garrisons: [] },
        { empireId: 2, armies: [], garrisons: [] }
      ]
    });
    return { events, m };
  }

  it("the destruction lines the battle line defers to name every dead foe (#206's premise, restored)", () => {
    const { events, m } = victoryFixture();
    const story = tickStory(tick(events, 2387), state(m));

    // The victor's own line still carries only its own facts …
    expect(story.some((l) => l.startsWith("Your Army 2 fought") && l.includes("taking 2 losses (now 93)"))).toBe(true);
    // … and the identity of the fought lives in the kill lines, one per dead foe, NAMED — the
    // premise the all-dead branch's comment states, which #206 made true again. If either name
    // regresses to a bare "their army", the victor's whole narration names no one (#263).
    // Prefix assertions, not exact lines: the engagement tail's placement moved in #207 and may
    // sit on the first kill line or stand alone depending on merge order — the NAME is the pin.
    expect(story.some((l) => l.startsWith("Your Army 2 destroyed Redmark's Army 1 (#65) at least 70 hexes north-east of your capital."))).toBe(true);
    expect(story.some((l) => l.startsWith("Your Army 2 destroyed Redmark's Army 2 (#66) at least 70 hexes north-east of your capital."))).toBe(true);
    const joined = story.join(" ");
    expect(joined).not.toContain("their army");
  });

  it("the fought line answers its own question — several dead foes by the #205 count form (#270)", () => {
    // Playtest #268 observation 2: "fought whom?" should not wait two lines for the kill
    // sentences. The count form, not names — duplicating the destruction sentences is exactly
    // what this line must not do.
    const { events, m } = victoryFixture();
    const story = tickStory(tick(events, 2387), state(m));
    expect(story).toContain(
      "Your Army 2 fought 2 of Redmark's armies at least 70 hexes north-east of your capital, taking 2 losses (now 93)."
    );
  });

  it("a single dead foe is named in the fought line when the kill was shared (#270)", () => {
    // Two own armies share the kill, so neither owns the destruction sentence (that one is
    // collective) and both fought lines render — each must say WHO was fought, in the same form
    // the destruction pass uses. #528 is what that clause anticipated: the form is now #269's
    // "Army 1 (#31)", identical in both sentences, rather than the bare id this once asserted.
    const events: unknown[] = [
      {
        type: "battle", kind: "army", forceId: 5, lossTaken: 3, strengthAfter: 117,
        opponents: [{ empireId: 2, kind: "army", forceId: 31, lossInflicted: 40, strengthAfter: 0 }]
      },
      {
        type: "battle", kind: "army", forceId: 9, lossTaken: 2, strengthAfter: 86,
        opponents: [{ empireId: 2, kind: "army", forceId: 31, lossInflicted: 40, strengthAfter: 0 }]
      },
      { type: "force_destroyed", empireId: 2, kind: "army", forceId: 31, hex: BATTLE_HEX, byEmpireIds: [1] }
    ];
    const m = meta({
      me: {
        empireId: 1,
        treasury: 1840,
        armies: [
          { id: 5, hex: BATTLE_HEX, strength: 117, path: [] },
          { id: 9, hex: BATTLE_HEX, strength: 86, path: [] }
        ],
        garrisons: []
      },
      forces: [
        { empireId: 1, armies: [{ id: 5, hex: BATTLE_HEX, strength: 117 }, { id: 9, hex: BATTLE_HEX, strength: 86 }], garrisons: [] },
        { empireId: 2, armies: [], garrisons: [] }
      ]
    });

    const story = tickStory(tick(events, 2390), state(m));
    expect(story.some((l) => l.startsWith("Your Army 1 fought Redmark's Army 1 (#31)") && l.includes("taking 3 losses (now 117)"))).toBe(true);
    expect(story.some((l) => l.startsWith("Your Army 2 fought Redmark's Army 1 (#31)") && l.includes("taking 2 losses (now 86)"))).toBe(true);
    // The kill is still told once, collectively — the fought lines must not duplicate it.
    expect(story.filter((l) => l.includes("destroyed"))).toHaveLength(1);
  });
});


// --- the death line bridges both names (issue #269, Georg's option-2 ruling) ---------------

describe("the death line carries the positional name AND the id", () => {
  it("the renumbering case: the dead force's old name and a survivor's new name collide only in text the id disambiguates", () => {
    // Armies 5 ("Army 1") and 9 ("Army 2") pre-tick; army 5 dies. Post-tick, survivor 9 IS
    // "Army 1" — the collision #206 refused to create silently. The death line's parenthesized
    // id is what makes the reuse harmless: "Army 1 (#5)" can never be misread as the survivor.
    const events = [
      { type: "battle", kind: "army", forceId: 5, lossTaken: 42, strengthAfter: 0,
        opponents: [{ empireId: 2, kind: "army", forceId: 31, lossInflicted: 12, strengthAfter: 55 }] },
      { type: "force_destroyed", empireId: 1, kind: "army", forceId: 5, hex: BATTLE_HEX, byEmpireIds: [2] }
    ];
    const m = meta({
      me: { empireId: 1, treasury: 1840, armies: [{ id: 9, hex: BATTLE_HEX, strength: 88, path: [] }], garrisons: [] },
      forces: [
        { empireId: 1, armies: [{ id: 9, hex: BATTLE_HEX, strength: 88 }], garrisons: [] },
        { empireId: 2, armies: [{ id: 31, hex: BATTLE_HEX, strength: 55 }], garrisons: [] }
      ]
    });

    const story = tickStory(tick(events, 2412), state(m));
    expect(story.some((l) => l.includes("You lost your Army 1 (#5)"))).toBe(true);
  });

  it("an army and a garrison dying the same tick each keep their own-kind position", () => {
    // The kind filter in deathLabelOf's roster union is load-bearing: TickPipeline allocates
    // armies and garrisons from ONE shared counter, so ids interleave across kinds. Folding the
    // dead garrison's id 3 into the army roster would misnumber the army's death line as
    // "Army 2 (#5)" — on exactly the tick this happens most (a hex falling takes the garrison
    // and its contesting armies together).
    const events = [
      { type: "force_destroyed", empireId: 1, kind: "garrison", forceId: 3, hex: BATTLE_HEX, byEmpireIds: [2] },
      { type: "force_destroyed", empireId: 1, kind: "army", forceId: 5, hex: BATTLE_HEX, byEmpireIds: [2] }
    ];
    const m = meta({
      me: { empireId: 1, treasury: 1840, armies: [{ id: 9, hex: BATTLE_HEX, strength: 88, path: [] }], garrisons: [] },
      forces: [
        { empireId: 1, armies: [{ id: 9, hex: BATTLE_HEX, strength: 88 }], garrisons: [] },
        { empireId: 2, armies: [{ id: 31, hex: BATTLE_HEX, strength: 55 }], garrisons: [] }
      ]
    });

    const story = tickStory(tick(events, 2413), state(m));
    // Pre-tick ARMY roster is {5, 9}: army 5 is "Army 1", whatever garrison ids fell beside it.
    expect(story.some((l) => l.includes("You lost your Army 1 (#5)"))).toBe(true);
    expect(story.some((l) => l.includes("You lost your Garrison 1 (#3)"))).toBe(true);
  });

  it("living references keep the bare positional label — the bridge is destruction-lines-only", () => {
    // The ruling's scope pin: a battle line about a LIVING force must not grow the id.
    const events = [{ ...BATTLE, forceId: 9, lossTaken: 4, strengthAfter: 84, opponents: [] }];
    const story = tickStory(tick(events, 215), state(meta()));
    expect(story.some((l) => l.startsWith("Your Army 2 fought"))).toBe(true);
    expect(story.join(" ")).not.toContain("(#");
  });
});

// --- engagement tails are per battle CLUSTER, not per hex (issue #346) ---------------------

describe("the World 2 tick-24 report — one fight, one tail (issue #346)", () => {
  /** The real stored report from #345's verification, verbatim: army 1 died at 16550 fighting
   *  enemies standing at 16548 and 16554 — three hexes, ONE battle, joined by the sim's own
   *  contact radius. The per-hex tails printed two identical 'battle continues' lines and an
   *  'area lies open' that contradicted them in the very next breath. */
  function tick24(): { events: unknown[]; m: Meta } {
    const events: unknown[] = [
      { type: "economy", income: 61, upkeep: 9, bankrupt: false, treasuryAfter: 1797 },
      { kind: "army", type: "battle", forceId: 1, lossTaken: 3, strengthAfter: 0,
        opponents: [
          { kind: "army", forceId: 2, empireId: 2, lossInflicted: 1, strengthAfter: 12 },
          { kind: "army", forceId: 5, empireId: 2, lossInflicted: 4, strengthAfter: 70 }
        ] },
      { kind: "army", type: "battle", forceId: 4, lossTaken: 9, strengthAfter: 33,
        opponents: [{ kind: "army", forceId: 5, empireId: 2, lossInflicted: 4, strengthAfter: 70 }] },
      { hex: 16550, kind: "army", type: "force_destroyed", forceId: 1, empireId: 1, byEmpireIds: [2] },
      { lost: 0, type: "territory_delta", gained: 0 }
    ];
    const m = meta({
      empires: [
        { id: 1, name: "You", eliminated: false, capitalHex: 13899, area: 900, color: "#e6194b" },
        { id: 2, name: "Redmark", eliminated: false, capitalHex: 17949, area: 700, color: "#3cb44b" }
      ],
      me: {
        empireId: 1, treasury: 1797,
        armies: [{ id: 3, hex: 11296, strength: 100, path: [] }, { id: 4, hex: 16747, strength: 33, path: [] }],
        garrisons: [{ id: 7, hex: 13899, strength: 50 }]
      },
      forces: [
        { empireId: 1, armies: [{ id: 3, hex: 11296, strength: 100 }, { id: 4, hex: 16747, strength: 33 }], garrisons: [{ id: 7, hex: 13899, strength: 50 }] },
        // Army 2 at 16552, not its later tick-35 hex 16554: at the battle tick it must have
        // stood within the sim's contact radius of 16550 (engaged() requires distance <= 3 for
        // the fight that actually happened), and only the current meta survives to read.
        { empireId: 2, armies: [{ id: 2, hex: 16552, strength: 12 }, { id: 5, hex: 16548, strength: 70 }], garrisons: [{ id: 8, hex: 17949, strength: 50 }] }
      ]
    });
    return { events, m };
  }

  it("renders exactly one engagement tail, counting every enemy still standing in the cluster", () => {
    const { events, m } = tick24();
    const story = tickStory(tick(events, 24), state(m));

    const tails = story.filter((l) => l.includes("battle continues") || l.includes("lies open"));
    expect(tails).toEqual(["The battle continues — 2 enemy forces remain."]);
  });

  it("never prints an all-clear for a hex inside a contested cluster", () => {
    // 16550 is empty — the dead army's hex — but enemies stand 2 and 4 hexes away, inside the
    // sim's own battleContactRadius: the fight that killed army 1 was fought from exactly that
    // range, so 'the area lies open' there is false in the way that gets armies killed.
    const { events, m } = tick24();
    const story = tickStory(tick(events, 24), state(m));
    expect(story.join(" ")).not.toContain("lies open");
  });

  it("prints no two identical status lines, ever", () => {
    const { events, m } = tick24();
    const story = tickStory(tick(events, 24), state(m));
    const tails = story.filter((l) => l.includes("battle continues") || l.includes("lies open"));
    expect(new Set(tails).size).toBe(tails.length);
  });
});

describe("distinct clusters stay visible and split at the exact radius (#347 review)", () => {
  /** Two separate one-enemy fights at controlled distance: own armies 5 and 9 each engage one
   *  surviving enemy standing `gap` hexes apart on the same row east of the capital. */
  function twoFights(gap: number): { events: unknown[]; m: Meta } {
    const a = hex(140, 120); // same row as the capital (100,120): due east, same bearing
    const b = a + gap;
    const events: unknown[] = [
      { type: "battle", kind: "army", forceId: 5, lossTaken: 2, strengthAfter: 90,
        opponents: [{ empireId: 2, kind: "army", forceId: 31, lossInflicted: 3, strengthAfter: 40 }] },
      { type: "battle", kind: "army", forceId: 9, lossTaken: 2, strengthAfter: 80,
        opponents: [{ empireId: 2, kind: "army", forceId: 32, lossInflicted: 3, strengthAfter: 50 }] }
    ];
    const m = meta({
      me: {
        empireId: 1, treasury: 1840,
        armies: [{ id: 5, hex: a, strength: 90, path: [] }, { id: 9, hex: b, strength: 80, path: [] }],
        garrisons: []
      },
      forces: [
        { empireId: 1, armies: [{ id: 5, hex: a, strength: 90 }, { id: 9, hex: b, strength: 80 }], garrisons: [] },
        { empireId: 2, armies: [{ id: 31, hex: a, strength: 40 }, { id: 32, hex: b, strength: 50 }], garrisons: [] }
      ]
    });
    return { events, m };
  }

  it("two distinct fights on the same bearing render TWO DISTINGUISHABLE lines (#352)", () => {
    // #347 kept both lines visible (deduping hid a real fight); #352 makes them tellable apart:
    // bearing() has nine buckets for the whole map, so colliding place phrases gain a distance
    // qualifier — the player can now route reinforcements to the right one of the two.
    const { events, m } = twoFights(10);
    const story = tickStory(tick(events, 30), state(m));
    const tails = story.filter((l) => l.includes("battle continues"));
    expect(tails).toEqual([
      "The battle continues at least 40 hexes east of your capital — 1 enemy force remains.",
      "The battle continues at least 50 hexes east of your capital — 1 enemy force remains."
    ]);
    expect(new Set(tails).size).toBe(2);
  });

  it("clusters on DIFFERENT bearings keep the clean unqualified phrase", () => {
    // The qualifier is collision-only: ordinary multi-front ticks read exactly as before.
    const a = hex(140, 120); // east
    const b = hex(60, 120); // west
    const events: unknown[] = [
      { type: "battle", kind: "army", forceId: 5, lossTaken: 2, strengthAfter: 90,
        opponents: [{ empireId: 2, kind: "army", forceId: 31, lossInflicted: 3, strengthAfter: 40 }] },
      { type: "battle", kind: "army", forceId: 9, lossTaken: 2, strengthAfter: 80,
        opponents: [{ empireId: 2, kind: "army", forceId: 32, lossInflicted: 3, strengthAfter: 50 }] }
    ];
    const m = meta({
      me: { empireId: 1, treasury: 1840, armies: [{ id: 5, hex: a, strength: 90, path: [] }, { id: 9, hex: b, strength: 80, path: [] }], garrisons: [] },
      forces: [
        { empireId: 1, armies: [{ id: 5, hex: a, strength: 90 }, { id: 9, hex: b, strength: 80 }], garrisons: [] },
        { empireId: 2, armies: [{ id: 31, hex: a, strength: 40 }, { id: 32, hex: b, strength: 50 }], garrisons: [] }
      ]
    });
    const story = tickStory(tick(events, 30), state(m));
    const tails = story.filter((l) => l.includes("battle continues"));
    expect(tails).toEqual([
      "The battle continues at least 40 hexes east of your capital — 1 enemy force remains.",
      "The battle continues at least 40 hexes west of your capital — 1 enemy force remains."
    ]);
  });

  it("hexes exactly at the contact radius are one fight; one past it, two", () => {
    // The sim's engaged() is distance <= 3 — the same boundary #326 pinned for the danger
    // marks. An off-by-one here silently splits one fight into two tails again.
    const at3 = tickStory(tick(twoFights(3).events, 30), state(twoFights(3).m));
    expect(at3.filter((l) => l.includes("battle continues"))).toEqual([
      "The battle continues — 2 enemy forces remain."
    ]);

    const at4 = tickStory(tick(twoFights(4).events, 30), state(twoFights(4).m));
    expect(at4.filter((l) => l.includes("battle continues"))).toHaveLength(2);
  });
});

// --- the eliminating tick renders cleanly (issue #365) -------------------------------------

describe("the eliminating tick (issue #365)", () => {
  /** The loser's report as stored: economy computed before CapturePass reverted the hexes, the
   *  legacy 'eliminated' note (pre-fix reports carry it forever), and the typed event. */
  function fallenTick(): TickEvent {
    return {
      type: "tick_completed", tick: 60, changedChunks: [],
      perEmpire: {
        "1": {
          income: 9, upkeep: 0, hexesGained: 0, hexesLost: 30, notes: ["eliminated"],
          events: [
            { type: "economy", income: 9, upkeep: 0, bankrupt: false, treasuryAfter: 1200 },
            { type: "empire_eliminated", empireId: 1 }
          ]
        }
      }
    };
  }

  it("'Your empire has fallen.' stands alone — the bare note is suppressed even in old reports", () => {
    // The sim no longer writes the note, but every stored report from before the fix carries it
    // forever (the history endpoint serves them verbatim) — so the client suppresses a note the
    // typed event already covers, exactly the #184 toldNotes pattern.
    const story = tickStory(fallenTick(), state(meta()));
    expect(story).toContain("Your empire has fallen.");
    expect(story).not.toContain("eliminated");
  });

  it("names who took the capital, on both sides of the fall (issue #767)", () => {
    // The game's one win condition was four words with no captor: "Redmark has been eliminated."
    // #693 already names the taker when an ordinary CITY changes hands, and a capital is the
    // bigger event (playtest #766).
    //
    // Derived from the map, not the payload: EmpireEliminated carries only the fallen empire's
    // id, and the captor is whoever holds their capital hex once CapturePass has reverted the
    // rest of their ground to neutral.
    const m = meta();
    const st = state(m);
    const chunk = st.chunks.get(chunkId(1, 0, m.chunksX))!;
    const local = (20 % CHUNK_SIZE) * CHUNK_SIZE + (100 % CHUNK_SIZE);
    chunk.owner[local] = 1; // I hold Redmark's capital

    const story = tickStory(tick([{ type: "empire_eliminated", empireId: 2 }]), st);
    expect(story).toContain("Redmark has been eliminated — you took their capital.");
  });

  it("tells the loser who took theirs", () => {
    const m = meta();
    const st = state(m);
    const chunk = st.chunks.get(chunkId(1, 1, m.chunksX))!;
    const local = (120 % CHUNK_SIZE) * CHUNK_SIZE + (100 % CHUNK_SIZE);
    chunk.owner[local] = 2; // Redmark holds MY capital

    const story = tickStory(tick([{ type: "empire_eliminated", empireId: 1 }]), st);
    expect(story).toContain("Your empire has fallen — Redmark took your capital.");
  });

  it("the winner's capture is told once, by the elimination line itself (issue #767)", () => {
    // The issue asked for a separate "X captured Y's capital" sentence. The elimination line now
    // carries both halves, and this module refuses to tell one thing twice in two dialects — so
    // the tick that both captures and eliminates must produce exactly ONE capital sentence, not
    // silence (the old behaviour) and not two.
    const m = meta({
      me: { ...meta().me!, armies: [{ id: 9, hex: REDMARK_CAPITAL, strength: 88, path: [] }] },
      forces: [
        { empireId: 1, armies: [{ id: 9, hex: REDMARK_CAPITAL, strength: 88 }], garrisons: [] },
        { empireId: 2, armies: [], garrisons: [] }
      ],
      empires: meta().empires.map((e) => (e.id === 2 ? { ...e, eliminated: true } : e))
    });
    const st = state(m);
    const chunk = st.chunks.get(chunkId(1, 0, m.chunksX))!;
    chunk.owner[(20 % CHUNK_SIZE) * CHUNK_SIZE + (100 % CHUNK_SIZE)] = 1;
    const events = [
      { type: "army_moved", forceId: 9, fromHex: hex(100, 24), toHex: REDMARK_CAPITAL, hexesRemaining: 0 },
      { type: "empire_eliminated", empireId: 2 }
    ];

    const story = tickStory(tick(events), st);
    const capitalLines = story.filter((l) => l.includes("capital"));
    expect(capitalLines).toHaveLength(1);
    expect(capitalLines[0]).toBe("Redmark has been eliminated — you took their capital.");
  });

  it("a capture that does NOT eliminate keeps its own sentence", () => {
    // The defender still has armies, so the hex changing hands is not the end of them — and
    // #633's "holding" sentence is the one that covers it. This pins that the elimination line is
    // an addition, not a replacement.
    const m = meta({
      me: { ...meta().me!, armies: [{ id: 9, hex: REDMARK_CAPITAL, strength: 88, path: [] }] },
      forces: [
        { empireId: 1, armies: [{ id: 9, hex: REDMARK_CAPITAL, strength: 88 }], garrisons: [] },
        { empireId: 2, armies: [{ id: 30, hex: hex(80, 40), strength: 40 }], garrisons: [] }
      ]
    });
    const st = state(m);
    const chunk = st.chunks.get(chunkId(1, 0, m.chunksX))!;
    chunk.owner[(20 % CHUNK_SIZE) * CHUNK_SIZE + (100 % CHUNK_SIZE)] = 1;
    const events = [{ type: "army_moved", forceId: 9, fromHex: hex(100, 24), toHex: REDMARK_CAPITAL, hexesRemaining: 0 }];

    const story = tickStory(tick(events), st);
    expect(story.some((l) => l.includes("holding Redmark's capital"))).toBe(true);
  });

  it("says the plain sentence when the captor cannot be read, rather than guessing", () => {
    // An unloaded chunk, and a capital still reading as the fallen empire's own: neither is a
    // captor, and inventing one would name an empire that took nothing.
    const unloaded = tickStory(tick([{ type: "empire_eliminated", empireId: 2 }]), state(meta(), false));
    expect(unloaded).toContain("Redmark has been eliminated.");

    const untaken = tickStory(tick([{ type: "empire_eliminated", empireId: 2 }]), state(meta()));
    expect(untaken).toContain("Redmark has been eliminated.");
  });

  it("no income line for the empire that ended the tick with nothing", () => {
    // Pass ordering makes 'income 9' arguably true for the tick — computed while the ground was
    // still held — and still nonsense beside the fall. The story suppresses the economy sentence
    // on the empire's own eliminating tick: the tick's story is elimination, not bookkeeping.
    const story = tickStory(fallenTick(), state(meta()));
    expect(story.join(" ")).not.toContain("Income");
  });

  it("keeps the captor out of a PAST tick's sentence (#684)", () => {
    // The captor is read off the live map, like every other sentence #684 had to strip: four
    // hours later the hex says who holds it now, not who took it then.
    const m = meta();
    const st = state(m);
    const chunk = st.chunks.get(chunkId(1, 0, m.chunksX))!;
    const local = (20 % CHUNK_SIZE) * CHUNK_SIZE + (100 % CHUNK_SIZE);
    chunk.owner[local] = 1;

    const story = tickStory(tick([{ type: "empire_eliminated", empireId: 2 }]), st, null, { historical: true });
    expect(story).toContain("Redmark has been eliminated.");
    expect(story.some((l) => l.includes("took their capital"))).toBe(false);
  });

  it("the victor keeps both the news and their own bookkeeping", () => {
    const events = [
      { type: "economy", income: 61, upkeep: 9, bankrupt: false, treasuryAfter: 1797 },
      { type: "empire_eliminated", empireId: 2 }
    ];
    const story = tickStory(tick(events, 60), state(meta()));
    expect(story).toContain("Redmark has been eliminated.");
    expect(story).toContain("Income 61 against upkeep 9 left the treasury at 1,797.");
  });
});

// Issue #504 (playtest #499, veteran lens): the engagement-status block only ever ran over hexes
// where THIS tick produced a battle event. When the enemy marched out of contact there is no such
// event, so neither "continues" nor the all-clear fired — the fight simply stopped being mentioned
// and the drawer's force row flipped from "in battle" to "idle" with nothing said anywhere. On a
// slow-tick game where armies disengage by walking away, leaving is the common ending, not dying.
describe("a battle that ends because the enemy withdrew (issue #504)", () => {
  /** meta with the enemy garrison gone from BATTLE_HEX — they marched out of contact. */
  function metaAfterWithdrawal(): Meta {
    return meta({
      forces: [
        { empireId: 1, armies: [], garrisons: [] },
        { empireId: 2, armies: [], garrisons: [] }
      ]
    });
  }

  /**
   * The all-clear says where it is, even alone (issue #876, playtest #869's note).
   *
   * A single cluster used to go unlocated — with one fight, "the area" needed no qualifier. But
   * the story is a list, and the sentence below it may be located and about something else
   * entirely: the playtest read
   *
   *   The area lies open.
   *   Opponent 9 took the city of Thopistold from you, at least 20 hexes north-east of your capital.
   *
   * and had to work out that the all-clear was about a different fight. Both sentences were
   * accurate; the pair was not.
   *
   * Fixed by removing the condition rather than adding one: a sentence carries its own place
   * regardless of what happens to sit next to it, which is the same rule #763 applied to sieges
   * and #352 to colliding clusters. The alternative — locate only when other located news is in
   * the same tick — would make one fight read two ways depending on unrelated events.
   */
  it("locates a lone all-clear, so it cannot be read as being about the line below it", () => {
    const previous = tick([BATTLE], 213);
    const story = tickStory(tick([], 214), state(metaAfterWithdrawal()), previous);
    const line = story.find((l) => l.includes("lies open"));

    expect(line).toBeDefined();
    expect(line).not.toBe("The area lies open.");
    expect(line!).toMatch(/^The area lies open .+\.$/);
  });

  it("announces the all-clear for a hex we fought at last tick and no longer fight at", () => {
    const previous = tick([BATTLE], 213);
    const story = tickStory(tick([], 214), state(metaAfterWithdrawal()), previous);

    // Located, because this tick tells no other sentence about that fight (#876): the withdrawal
    // produces no battle line for the place to ride on.
    expect(story.some((l) => l.startsWith("The area lies open "))).toBe(true);
  });

  it("says nothing extra when there was no battle last tick either", () => {
    const previous = tick([], 213);
    const story = tickStory(tick([], 214), state(metaAfterWithdrawal()), previous);

    expect(story.join(" ")).not.toContain("The area lies open.");
  });

  it("does not double-report a hex that is still fighting this tick", () => {
    // Enemy still standing, battle event still arriving: exactly one status line, the honest one.
    const previous = tick([BATTLE], 213);
    const story = tickStory(tick([BATTLE], 214), state(), previous);

    expect(story.filter((l) => l.includes("The battle continues"))).toHaveLength(1);
    expect(story.join(" ")).not.toContain("The area lies open.");
  });

  it("stays silent when the force that fought is gone — its death is told by the destruction pass", () => {
    // Army 9 no longer in meta: it died. Announcing "the area lies open" over our own corpse
    // would read as a victory.
    const dead = meta({
      me: { ...meta().me!, armies: [{ id: 5, hex: hex(100, 90), strength: 120, path: NORTH_ROUTE }] },
      forces: [
        { empireId: 1, armies: [], garrisons: [] },
        { empireId: 2, armies: [], garrisons: [] }
      ]
    });
    const story = tickStory(tick([], 214), state(dead), tick([BATTLE], 213));

    expect(story.join(" ")).not.toContain("The area lies open.");
  });

  it("stays silent when WE marched away — the movement line already tells that story", () => {
    const moved = {
      type: "army_moved",
      forceId: 9,
      fromHex: BATTLE_HEX,
      toHex: hex(139, 60),
      hexesRemaining: 0
    };
    const story = tickStory(tick([moved], 214), state(metaAfterWithdrawal()), tick([BATTLE], 213));

    expect(story.join(" ")).not.toContain("The area lies open.");
  });

  it("without a previous tick to compare against, behaves exactly as before", () => {
    const story = tickStory(tick([], 214), state(metaAfterWithdrawal()));

    expect(story.join(" ")).not.toContain("The area lies open.");
  });
  /**
   * A pause is not an all-clear (issue #1077, playtest #1076). The battle went quiet for one tick
   * with five enemy armies (455 str) ONE hex off the hex we had fought on, and the Log said "the
   * area lies open" — the stand-down signal — five minutes before the fight resumed. #346 counted
   * enemies standing ON the cluster; these stood beside it, in contact range, and were missed.
   */
  describe("enemies still within contact range are not an all-clear (issue #1077)", () => {
    const nearBy = (at: number): Meta =>
      meta({
        forces: [
          { empireId: 1, armies: [], garrisons: [] },
          { empireId: 2, armies: [63, 64, 65, 66, 67].map((id) => ({ id, hex: at, strength: 91 })), garrisons: [] }
        ]
      });

    it("five enemy armies one hex away: no 'lies open', the near enemy named with the pooled strength", () => {
      const at = hex(141, 60); // one hex east of BATTLE_HEX (140, 60)
      const story = tickStory(tick([], 214), state(nearBy(at)), tick([BATTLE], 213));

      expect(story.join(" ")).not.toContain("lies open");
      const line = story.find((l) => l.startsWith("No fighting this tick"));
      expect(line).toBeDefined();
      // The battle lines' own name for the stack (describeOpposition), and the pooled strength.
      expect(line!).toContain("5 of Redmark's armies (455 str) stand 1 hex away");
    });

    it("a lone enemy army near reads as one army, not '1 of'", () => {
      const lone = meta({
        forces: [
          { empireId: 1, armies: [], garrisons: [] },
          { empireId: 2, armies: [{ id: 63, hex: hex(142, 60), strength: 91 }], garrisons: [] }
        ]
      });
      const line = tickStory(tick([], 214), state(lone), tick([BATTLE], 213)).find((l) => l.startsWith("No fighting"));
      expect(line).toBeDefined();
      expect(line!).toContain("Redmark's army (91 str) stands 2 hexes away");
    });

    it("the same enemy beyond contact range still lets the area lie open", () => {
      const at = hex(145, 60); // five hexes east: out of the 3-hex contact radius
      const story = tickStory(tick([], 214), state(nearBy(at)), tick([BATTLE], 213));

      expect(story.some((l) => l.startsWith("The area lies open"))).toBe(true);
      expect(story.join(" ")).not.toContain("No fighting this tick");
    });
  });
});

// Issue #519 — a regression in my own #504/#505 fix, same repeating-all-clear shape as #346.
// That fix folds every force engaged LAST tick into foughtHexes so a fight the enemy walked out
// of still gets its closing line. It guarded two ways an engagement can end (we marched away, we
// died) and missed the third: the enemy DIED last tick, which that tick's own kill narration
// already closed with "The area lies open." A won battle therefore announced the all-clear twice
// — correctly on the kill tick, then again a tick later with no battle, no march and no context
// around it, forcing the reader back a tick to work out which area and that they had been told.
describe("a battle that ended in a kill is not announced twice (issue #519)", () => {
  const KILL = {
    ...BATTLE,
    lossTaken: 4,
    strengthAfter: 84,
    opponents: [{ empireId: 2, kind: "garrison", forceId: 3, lossInflicted: 36, strengthAfter: 0 }]
  };
  const DESTROYED = {
    type: "force_destroyed", empireId: 2, kind: "garrison", forceId: 3, hex: BATTLE_HEX, byEmpireIds: [1]
  };
  /** The dead garrison is gone from meta from the kill tick onward. */
  const afterKill = (): Meta =>
    meta({ forces: [{ empireId: 1, armies: [], garrisons: [] }, { empireId: 2, armies: [], garrisons: [] }] });

  it("the kill tick still closes the engagement, exactly once", () => {
    const story = tickStory(tick([KILL, DESTROYED], 215), state(afterKill()), tick([BATTLE], 214));

    expect(story.filter((l) => l === "The area lies open.")).toHaveLength(1);
  });

  it("the tick after a kill says nothing more about it", () => {
    // Tick 2880 in the report: an all-clear alone, with no battle and no march around it.
    const story = tickStory(tick([], 216), state(afterKill()), tick([KILL, DESTROYED], 215));

    expect(story.join(" ")).not.toContain("The area lies open.");
  });

  it("but a withdrawal after a PARTIAL kill still gets its all-clear", () => {
    // Two opponents last tick, one died and one lived — so that tick said "the battle continues",
    // not the all-clear. This tick the survivor is gone from contact, and the closing line is
    // owed exactly as #505 intended. Guarding on "any opponent died" instead of "all of them"
    // would swallow it.
    const partial = {
      ...BATTLE,
      opponents: [
        { empireId: 2, kind: "garrison", forceId: 3, lossInflicted: 36, strengthAfter: 0 },
        { empireId: 2, kind: "army", forceId: 4, lossInflicted: 5, strengthAfter: 40 }
      ]
    };
    const story = tickStory(tick([], 216), state(afterKill()), tick([partial], 215));

    expect(story.some((l) => l.startsWith("The area lies open "))).toBe(true);
  });
});

describe("a force keeps one name across the tick it dies in (issue #528)", () => {
  // Playtest #526 obs 1: for every tick the foe survived, the fight line called it
  // "Opponent's Army 3". On the tick it died the SAME tick's story called it two things —
  //   Your Army 3 fought Opponent's Army #13 …
  //   Your armies destroyed Opponent's Army 3 (#13) …
  // — because the fight line resolves the name against the post-tick roster, where a dead force
  // is already gone, while the destruction line reconstructs the pre-tick one (#269). The Log is
  // where a fresh player learns the war; the tick a unit dies is the worst one to rename it on.
  //
  // The death form, not a bare "Army 3": #206's rule is that a bare positional label must not be
  // ambiguous within one report, and removing a casualty renumbers the survivors behind it. The
  // parenthesised id is what makes the two sentences safely identical.

  /** Redmark holds armies 4 and 13; 13 is "Army 2" by id-sort, and dies this tick. */
  const withEnemyArmies = (): Meta => {
    const m = meta();
    return {
      ...m,
      forces: [
        { empireId: 1, armies: [], garrisons: [] },
        // Post-tick roster: army 13 is already gone, army 4 survives.
        { empireId: 2, armies: [{ id: 4, hex: BATTLE_HEX, strength: 50 }], garrisons: [] }
      ]
    };
  };

  /**
   * TWO of my forces swinging at army 13, which is the shape the playtest saw ("Your armies
   * destroyed …", plural). A one-on-one kill deliberately suppresses the fight line and lets the
   * destruction sentence carry the cost (#178/#270's soleKills rule), so the renaming defect can
   * only appear where both sentences exist.
   */
  const killedArmy13 = [
    {
      type: "battle", kind: "army", forceId: 9, lossTaken: 9, strengthAfter: 88,
      opponents: [{ empireId: 2, kind: "army", forceId: 13, lossInflicted: 40, strengthAfter: 0 }]
    },
    {
      type: "battle", kind: "army", forceId: 5, lossTaken: 4, strengthAfter: 116,
      opponents: [{ empireId: 2, kind: "army", forceId: 13, lossInflicted: 20, strengthAfter: 0 }]
    },
    { type: "force_destroyed", empireId: 2, kind: "army", forceId: 13, hex: BATTLE_HEX, byEmpireIds: [1] }
  ];

  it("names the dying foe the same way in the fight line and the destruction line", () => {
    const story = tickStory(tick(killedArmy13), state(withEnemyArmies()));
    const fight = story.find((p) => p.includes("fought"));
    const death = story.find((p) => p.includes("destroyed"));

    expect(fight, "no fight line in the story").toBeDefined();
    expect(death, "no destruction line in the story").toBeDefined();
    expect(fight).toContain("Redmark's Army 2 (#13)");
    expect(death).toContain("Redmark's Army 2 (#13)");
    expect(fight).not.toContain("Army #13"); // the raw-id fallback the playtest saw
  });

  it("applies the same to my own force dying in the fight it is describing", () => {
    const m = meta();
    const events = [
      {
        type: "battle", kind: "army", forceId: 9, lossTaken: 88, strengthAfter: 0,
        opponents: [{ empireId: 2, kind: "garrison", forceId: 3, lossInflicted: 14, strengthAfter: 36 }]
      },
      { type: "force_destroyed", empireId: 1, kind: "army", forceId: 9, hex: BATTLE_HEX, byEmpireIds: [2] }
    ];
    // Post-tick roster: my army 9 is gone, army 5 survives as "Army 1".
    const survived: Meta = { ...m, me: { ...m.me!, armies: [m.me!.armies[0]] } };
    const story = tickStory(tick(events), state(survived));

    const fight = story.find((p) => p.includes("fought"));
    expect(fight).toContain("Your Army 2 (#9)");
    expect(fight).not.toContain("Army #9");
  });

  it("leaves a survivor's name exactly as it was — bare and positional", () => {
    // The enemy's other army keeps "Army 1" through the same tick, as the playtest observed.
    const events = [
      {
        type: "battle", kind: "army", forceId: 9, lossTaken: 9, strengthAfter: 88,
        opponents: [{ empireId: 2, kind: "army", forceId: 4, lossInflicted: 10, strengthAfter: 40 }]
      }
    ];
    const story = tickStory(tick(events), state(withEnemyArmies()));
    const fight = story.find((p) => p.includes("fought"));

    expect(fight).toContain("Redmark's Army 1");
    expect(fight).not.toContain("(#4)");
  });

  it("still falls back to the raw id for a force no event accounts for", () => {
    // Absent from the roster AND absent from this report's deaths — a third empire's kill this
    // viewer never sees. #206's fallback is what keeps that honest rather than misnumbered.
    const events = [
      {
        type: "battle", kind: "army", forceId: 9, lossTaken: 9, strengthAfter: 88,
        opponents: [{ empireId: 2, kind: "army", forceId: 77, lossInflicted: 10, strengthAfter: 0 }]
      },
      {
        type: "battle", kind: "army", forceId: 5, lossTaken: 4, strengthAfter: 116,
        opponents: [{ empireId: 2, kind: "army", forceId: 77, lossInflicted: 5, strengthAfter: 0 }]
      }
    ];
    const story = tickStory(tick(events), state(withEnemyArmies()));
    const fight = story.find((p) => p.includes("fought"));

    expect(fight).toContain("Army #77");
  });
});

describe("besieging an enemy capital is announced (issues #533, #559)", () => {
  // Playtest #532: a seven-tick assault costing 84 strength ended with two armies standing on the
  // opponent's capital, and across ticks 2895–2903 the Log used the word "capital" only as a
  // compass bearing to the reporter's OWN. Recruiting gets a full sentence; taking the supply
  // anchor the whole elimination rule turns on got none.
  const ENEMY_CAPITAL = hex(100, 20); // Redmark's capital in the fixture

  const withRedmarkArmies = (armies: { id: number; hex: number; strength: number }[]): Meta => {
    const m = meta();
    return {
      ...m,
      me: { ...m.me!, armies: [{ id: 9, hex: ENEMY_CAPITAL, strength: 88, path: [] }] },
      forces: [
        { empireId: 1, armies: [{ id: 9, hex: ENEMY_CAPITAL, strength: 88 }], garrisons: [] },
        { empireId: 2, armies, garrisons: [] }
      ]
    };
  };
  const arrival = [
    { type: "army_moved", forceId: 9, fromHex: hex(100, 24), toHex: ENEMY_CAPITAL, hexesRemaining: 0 }
  ];

  /**
   * The fixture's chunks are owned by empire 1 everywhere, which would read as "the capital has
   * already fallen". This puts Redmark back on its own capital with `control` still on it — the
   * mid-siege state the sentence is about (#559).
   *
   * Army 9's strength is 88 and 88 > 84, so the very next emission takes the hex: one tick.
   */
  const besieging = (m: Meta, control = 84): AppState => {
    const st = state(m);
    const chunk = st.chunks.get(chunkId(1, 0, m.chunksX))!;
    const local = (20 % CHUNK_SIZE) * CHUNK_SIZE + (100 % CHUNK_SIZE);
    chunk.owner[local] = 2;
    chunk.control[local] = control;
    return st;
  };

  it("says so on the tick the force arrives, naming the owner and what is left of it", () => {
    const m = withRedmarkArmies([{ id: 30, hex: hex(80, 40), strength: 40 }, { id: 31, hex: hex(81, 40), strength: 30 }]);
    const story = tickStory(tick(arrival), besieging(m));
    // Word for word the force row's clause (#559): two surfaces describing one fact describe it
    // the same way, which is the rule #537 set for this pair.
    expect(story, story.join("\n")).toContain(
      "Your Army 1 is besieging Redmark's capital — falls to your 88 str in ~1 tick (Redmark has 2 armies left)."
    );
  });

  it("counts the last army in the singular", () => {
    const m = withRedmarkArmies([{ id: 30, hex: hex(80, 40), strength: 40 }]);
    const story = tickStory(tick(arrival), besieging(m));
    expect(story.some((l) => l.includes("Redmark has 1 army left)."))).toBe(true);
  });

  it("reports an empty roster without claiming the elimination the sim owns", () => {
    const story = tickStory(tick(arrival), besieging(withRedmarkArmies([])));
    expect(story.some((l) => l.includes("Redmark has no armies left)."))).toBe(true);
    expect(story.join(" ")).not.toMatch(/you have eliminated/i);
  });

  it("keeps the march sentence — the announcement is extra, not a replacement", () => {
    const m = withRedmarkArmies([{ id: 30, hex: hex(80, 40), strength: 40 }]);
    const story = tickStory(tick(arrival), besieging(m));
    expect(story.some((l) => l.includes("marched") && l.includes("Your Army 1"))).toBe(true);
  });

  it("drops the estimate, not the sentence, when the capital's control is unknown", () => {
    // The occupier stands on the hex, so its chunk is loaded in the running client. If that ever
    // stops being true the sentence must lose the number, never invent one.
    const m = withRedmarkArmies([{ id: 30, hex: hex(80, 40), strength: 40 }]);
    const story = tickStory(tick(arrival), state(m, false));
    expect(story, story.join("\n")).toContain(
      "Your Army 1 is besieging Redmark's capital (Redmark has 1 army left)."
    );
  });

  it("says nothing when the march ends anywhere else, or on my own capital", () => {
    const m = withRedmarkArmies([{ id: 30, hex: hex(80, 40), strength: 40 }]);
    const elsewhere = [{ type: "army_moved", forceId: 9, fromHex: hex(100, 24), toHex: hex(90, 30), hexesRemaining: 0 }];
    expect(tickStory(tick(elsewhere), besieging(m)).some((l) => l.includes("besieging"))).toBe(false);

    const home = [{ type: "army_moved", forceId: 9, fromHex: hex(100, 118), toHex: CAPITAL, hexesRemaining: 0 }];
    expect(tickStory(tick(home), besieging(m)).some((l) => l.includes("besieging"))).toBe(false);
  });
});

describe("the story warns a besieged defender (issue #629)", () => {
  // Playtest #624: the tick story carried only territory and income lines while an enemy army
  // stood on the player's capital. The story is what a returning player reads first, so silence
  // there means they can come back to a lost game having been told nothing.
  function besieged(strength = 100): AppState {
    const m = meta({
      forces: [
        { empireId: 1, armies: [{ id: 5, hex: hex(100, 90), strength: 120 }], garrisons: [] },
        { empireId: 2, armies: [{ id: 40, hex: CAPITAL, strength }], garrisons: [] }
      ]
    });
    return state(m);
  }

  it("says the capital is under siege, with the same estimate the panel shows", () => {
    const lines = tickStory(tick([ECONOMY]), besieged());

    const siege = lines.find((l) => l.includes("under siege"));
    expect(siege, `no siege line in: ${JSON.stringify(lines)}`).toBeDefined();
    expect(siege!).toContain("Your capital is under siege by a 100-str army");
  });

  // First after the tick heading: it outranks territory and income, which is what the story led
  // with while the capital was falling.
  it("leads the story, ahead of the routine territory and income lines", () => {
    const lines = tickStory(tick([ECONOMY]), besieged());

    expect(lines[0]).toMatch(/^Tick /);
    expect(lines[1]).toContain("under siege");
    // Without this the body is one line long and the assertion above holds whatever the order is
    // (review on PR #639).
    expect(lines[2]).toBe(ECONOMY_LINE);
  });

  it("stays quiet when nothing is standing on the capital", () => {
    const lines = tickStory(tick([ECONOMY]), state());

    expect(lines.some((l) => l.includes("under siege"))).toBe(false);
  });
});

/**
 * Round-7 spec §2: a discovery is the whole board's news, and the sentence has to place the city
 * for a reader who has never seen that part of the map — hence the bearing from their own capital,
 * the same helper every other located line in this module uses.
 */
describe("a city is found (round 7)", () => {
  const FOUND = hex(140, 60); // BATTLE_HEX: north-east of the fixture capital, 40+ hexes out
  const discovery = (byEmpireId: number) => [
    { type: "city_discovered", cityId: 1, name: "Karsk", hex: FOUND, byEmpireId }
  ];

  it("names the finder, the city and where it is", () => {
    const story = tickStory(tick(discovery(2)), state());
    expect(story.join("\n")).toContain("Redmark's scouts found the city of Karsk,");
    expect(story.some((l) => /Karsk, at least \d+ hexes north-east of your capital\.$/.test(l))).toBe(true);
  });

  it("says 'your scouts' when it was mine", () => {
    const story = tickStory(tick(discovery(1)), state());
    expect(story.some((l) => l.startsWith("Your scouts found the city of Karsk,"))).toBe(true);
    expect(story.join(" ")).not.toContain("You's");
  });

  it("drops the bearing rather than the news when the city is close to home", () => {
    // The bearing helper calls anything inside its near radius "nearby", which cannot be glued to
    // a hex count — "5 hexes nearby of your capital" is not a sentence.
    const near = [{ type: "city_discovered", cityId: 2, name: "Threnn", hex: CAPITAL + 2, byEmpireId: 1 }];
    const line = tickStory(tick(near), state()).find((l) => l.includes("Threnn"));
    expect(line).toBeDefined();
    expect(line!).toMatch(/^Your scouts found the city of Threnn, at least \d+ hexes from your capital\.$/);
  });

  it("renders nothing for a malformed event rather than a broken sentence", () => {
    expect(tickStory(tick([{ type: "city_discovered" }]), state())).toEqual(["Tick 214.", "A quiet tick."]);
  });
});

describe("the story keeps saying you hold their capital (issue #637)", () => {
  // #534 gave the attacker one Log line on the capture tick and nothing after. Playtest #635 read
  // several ticks of "You took 2 hexes... Net: +0 territory." over a capital that was still held —
  // while the DEFENDER's story warned them every single tick (#633/#634). One event, two accounts,
  // and only one of them persisted.
  const THEIR_CAPITAL = hex(100, 20); // Redmark's capital in the fixture

  /** Their capital's hex owned by me, with `theirArmies` armies left to them. */
  function holding(theirArmies = 1): AppState {
    const m = meta({
      forces: [
        { empireId: 1, armies: [{ id: 5, hex: THEIR_CAPITAL, strength: 120 }], garrisons: [] },
        {
          empireId: 2,
          armies: Array.from({ length: theirArmies }, (_, i) => ({ id: 70 + i, hex: hex(10, 10) + i, strength: 30 })),
          garrisons: []
        }
      ]
    });
    const s = state(m);
    // terrainChunk paints owner 1 everywhere, so their capital already reads as mine — which is
    // the state under test. Spelled out rather than relied on, because the fixture could change.
    const cx = Math.floor((THEIR_CAPITAL % WIDTH) / CHUNK_SIZE);
    const cy = Math.floor(Math.floor(THEIR_CAPITAL / WIDTH) / CHUNK_SIZE);
    const chunk = s.chunks.get(chunkId(cx, cy, m.chunksX))!;
    chunk.owner[(Math.floor(THEIR_CAPITAL / WIDTH) % CHUNK_SIZE) * CHUNK_SIZE + ((THEIR_CAPITAL % WIDTH) % CHUNK_SIZE)] = 1;
    return s;
  }

  it("says you hold it on a tick that is not the capture tick", () => {
    const lines = tickStory(tick([ECONOMY]), holding());

    const held = lines.find((l) => l.includes("hold Redmark's capital"));
    expect(held, `no held-capital line in: ${JSON.stringify(lines)}`).toBeDefined();
    expect(held!).toContain("out the moment their last army is gone");
    expect(held!).toContain("Redmark has 1 army left");
  });

  it("leads the body, ahead of the economy line", () => {
    const lines = tickStory(tick([ECONOMY]), holding());

    expect(lines[0]).toMatch(/^Tick /);
    expect(lines[1]).toContain("hold Redmark's capital");
    // The second body line is what gives the first one a position to be wrong about.
    expect(lines[2]).toBe(ECONOMY_LINE);
  });

  it("stays quiet when their capital is still theirs", () => {
    // terrainChunk paints every hex owner 1, so this has to be said explicitly: the shared
    // fixture would otherwise read Redmark's capital as already taken.
    const s = state();
    const cx = Math.floor((THEIR_CAPITAL % WIDTH) / CHUNK_SIZE);
    const cy = Math.floor(Math.floor(THEIR_CAPITAL / WIDTH) / CHUNK_SIZE);
    const chunk = s.chunks.get(chunkId(cx, cy, s.meta!.chunksX))!;
    chunk.owner[(Math.floor(THEIR_CAPITAL / WIDTH) % CHUNK_SIZE) * CHUNK_SIZE + ((THEIR_CAPITAL % WIDTH) % CHUNK_SIZE)] = 2;

    const lines = tickStory(tick([ECONOMY]), s);

    expect(lines.some((l) => l.includes("hold Redmark's capital"))).toBe(false);
  });

  // The order that actually matters, and the one the first cut of #639 got backwards: when both
  // are true, losing your own capital outranks holding theirs.
  it("puts the loss of my own capital above holding theirs", () => {
    const s = holding();
    const m = s.meta!;
    const myCapital = m.empires.find((e) => e.id === 1)!.capitalHex;
    for (const c of s.chunks.values()) setOwner(c, myCapital, 2, c.cx, c.cy);

    const lines = tickStory(tick([ECONOMY]), s);

    expect(lines[1]).toContain("Your capital has fallen");
    expect(lines[2]).toContain("hold Redmark's capital");
    expect(lines[3]).toBe(ECONOMY_LINE);
  });
});

describe("a bulk purchase reads as one sentence (issue #675)", () => {
  const RECRUIT = { type: "order_applied", orderType: "recruit", strength: 100, hex: CAPITAL, forceId: 12 };

  // Playtest #668: four Recruits in one tick printed the identical sentence four times and pushed
  // the territory and battle news — the part a player actually has to read — off the top.
  it("aggregates four identical recruits into one counted line", () => {
    const story = tickStory(tick([RECRUIT, RECRUIT, RECRUIT, RECRUIT]), state());

    expect(story).toContain(
      "You recruited 4 armies of 100 strength for 4,000 total — they muster at your capital."
    );
    expect(story.filter((l) => l.includes("You recruited"))).toHaveLength(1);
  });

  /**
   * A single recruit names what it bought (issue #881, playtest #879 obs 3).
   *
   * The garrison sentence has always named its own noun and the plural recruit form has too —
   * "3 armies of 100 strength". Only the singular dropped it, so beside a garrison line it read
   * as though strength itself were the purchase:
   *
   *   You built a garrison of 50 strength for 400 near your capital.
   *   You recruited 100 strength for 1,000 — it musters at your capital.
   */
  it("names the army a single recruit buys, the way a single garrison names itself", () => {
    const story = tickStory(tick([RECRUIT]), state());

    expect(story).toContain("You recruited an army of 100 strength for 1,000 — it musters at your capital.");
  });

  it("still says 'armies' in the plural, counted", () => {
    const story = tickStory(tick([RECRUIT, RECRUIT]), state());

    expect(story).toContain(
      "You recruited 2 armies of 100 strength for 2,000 total — they muster at your capital."
    );
  });

  // Different strengths are different purchases and each keeps its own line: collapsing them
  // would hide what was actually bought.
  it("does not merge recruits of different strengths", () => {
    const story = tickStory(tick([RECRUIT, { ...RECRUIT, strength: 50 }]), state());

    expect(story).toContain("You recruited an army of 100 strength for 1,000 — it musters at your capital.");
    expect(story).toContain("You recruited an army of 50 strength for 500 — it musters at your capital.");
  });

  it("aggregates garrisons bought on the same spot the same way", () => {
    const g = { type: "order_applied", orderType: "garrison", strength: 50, hex: BATTLE_HEX, forceId: 13 };
    const story = tickStory(tick([g, g, g]), state());

    expect(story).toContain(
      "You built 3 garrisons of 50 strength for 1,200 total at least 70 hexes north-east of your capital."
    );
  });

  // Two garrisons in different places are two different facts — the bearing is the information.
  it("keeps garrisons in different places apart", () => {
    const story = tickStory(
      tick([
        { type: "order_applied", orderType: "garrison", strength: 50, hex: BATTLE_HEX, forceId: 13 },
        { type: "order_applied", orderType: "garrison", strength: 50, hex: CAPITAL, forceId: 14 }
      ]),
      state()
    );

    expect(story.filter((l) => l.includes("You built"))).toHaveLength(2);
  });

  /**
   * Reinforce, the one purchase #675 left behind (issue #836, playtest #835).
   *
   * It hits hardest on good play: concentrating strength into ONE army rather than several small
   * ones is what the Legend's own battle arithmetic tells a veteran to do, so the better the
   * player, the more their story degenerated into copies of one line.
   *
   * Aggregated by the army, not by the amount — unlike a recruit, where the strength names what
   * was bought, two reinforces of 50 and 100 into the same army are one act of concentration and
   * the fact is the 150 that arrived.
   */
  it("aggregates four reinforcements of one army into a single total", () => {
    const R = { type: "order_applied", orderType: "reinforce", strength: 50, hex: CAPITAL, forceId: 5 };
    const story = tickStory(tick([R, R, R, R]), state());

    expect(story).toContain("You reinforced Army 1 by 200 strength for 2,000 total.");
    expect(story.filter((l) => l.includes("You reinforced"))).toHaveLength(1);
  });

  it("sums reinforcements of DIFFERENT amounts into the same army", () => {
    const story = tickStory(
      tick([
        { type: "order_applied", orderType: "reinforce", strength: 50, hex: CAPITAL, forceId: 5 },
        { type: "order_applied", orderType: "reinforce", strength: 100, hex: CAPITAL, forceId: 5 }
      ]),
      state()
    );

    expect(story).toContain("You reinforced Army 1 by 150 strength for 1,500 total.");
    expect(story.filter((l) => l.includes("You reinforced"))).toHaveLength(1);
  });

  it("keeps reinforcements of different armies apart — two armies is two facts", () => {
    const story = tickStory(
      tick([
        { type: "order_applied", orderType: "reinforce", strength: 50, hex: CAPITAL, forceId: 5 },
        { type: "order_applied", orderType: "reinforce", strength: 50, hex: CAPITAL, forceId: 6 }
      ]),
      state()
    );

    expect(story.filter((l) => l.includes("You reinforced"))).toHaveLength(2);
  });

  it("leaves a single reinforce exactly as it read before", () => {
    const story = tickStory(
      tick([{ type: "order_applied", orderType: "reinforce", strength: 40, hex: CAPITAL, forceId: 5 }]),
      state()
    );

    expect(story).toContain("You reinforced Army 1 by 40 strength for 400.");
  });

  // The aggregated line keeps the position of the FIRST of its purchases, so a tick that also
  // disbanded something still reads in the order things happened.
  it("keeps its place in the tick's order", () => {
    const story = tickStory(
      tick([
        RECRUIT,
        { type: "order_applied", orderType: "disband_army", strength: 120, hex: hex(100, 90), forceId: 5 },
        RECRUIT
      ]),
      state()
    );

    const recruited = story.findIndex((l) => l.includes("You recruited"));
    const disbanded = story.findIndex((l) => l.includes("You disbanded"));
    expect(recruited).toBeGreaterThanOrEqual(0);
    expect(disbanded).toBeGreaterThan(recruited);
    expect(story[recruited]).toContain("2 armies of 100 strength for 2,000 total");
  });
});

describe("the story tells same-named empires apart (issue #662)", () => {
  // Verbatim from playtest #659 at tick 3257: three sentences naming "Opponent", about two
  // different empires and one unattributable total. A fresh player reads that paragraph as being
  // about one opponent — which is how the reporter misjudged their own position.
  function twoOpponents(): AppState {
    const m = meta({
      empires: [
        { id: 1, name: "You", eliminated: false, capitalHex: CAPITAL, area: 900, color: "#e6194b" },
        { id: 2, name: "Opponent", eliminated: false, capitalHex: hex(100, 20), area: 700, color: "#3cb44b" },
        { id: 4, name: "Opponent", eliminated: false, capitalHex: hex(180, 60), area: 500, color: "#4363d8" }
      ]
    });
    return state(m);
  }

  it("numbers the rival in a territory line, so the paragraph names which one", () => {
    const events = [
      { type: "territory_delta", gained: 4, lost: 2 },
      { type: "territory_exchange", empireId: 4, takenFromThem: 4, lostToThem: 2 }
    ];

    const line = tickStory(tick(events), twoOpponents()).find((p) => p.includes("You took"))!;

    expect(line).toContain("Opponent 2");
    expect(line).not.toMatch(/Opponent(?! \d)/);
  });

  it("still says the plain name when nobody shares it", () => {
    const events = [
      { type: "territory_delta", gained: 4, lost: 2 },
      { type: "territory_exchange", empireId: 2, takenFromThem: 4, lostToThem: 2 }
    ];

    const line = tickStory(tick(events), state()).find((p) => p.includes("You took"))!;

    expect(line).toContain("Redmark");
    expect(line).not.toContain("Redmark 1");
  });
});

/**
 * A tick a player OPENS out of the Log is not the tick the client is living in (issue #684).
 *
 * `tickStory` was written for one caller — renderReport narrating the newest tick — and several
 * of its passes lean on that: they read LIVE state and let "now" stand in for "this tick". Point
 * the same function at a tick from four hours ago and every one of those passes lies, quietly and
 * fluently: it names forces by their position in TODAY's roster ("Army 2" is a different unit once
 * a casualty renumbers the survivors behind it), it places a battle where its force stands NOW,
 * it says how much fight is left NOW, and it estimates a march from the route the army has queued
 * NOW.
 *
 * The rule this pins is one sentence: a historical story tells what the tick's own payload says
 * happened, and never what is true at render time. So every force is named by its stable id —
 * the `#<id>` form the module already trusts for a force it cannot find — and the four
 * standing-state passes emit nothing at all.
 */
describe("a past tick is narrated era-safely (issue #684)", () => {
  const historical = { historical: true };

  it("tells the spec's tick 214 without a single claim about now", () => {
    // Deliberately the same fixture as the first test in this file, so the two outputs can be
    // read side by side: same events, same world, and every difference below is a live-state
    // read that a past tick is not entitled to make.
    const events = [
      BATTLE,
      { type: "army_moved", forceId: 5, fromHex: hex(100, 96), toHex: hex(100, 90), hexesRemaining: 11 },
      { type: "territory_delta", gained: 340, lost: 120 },
      { type: "territory_exchange", empireId: 2, takenFromThem: 340, lostToThem: 120 },
      { type: "economy", income: 500, upkeep: 320, treasuryAfter: 1840, bankrupt: false }
    ];

    expect(tickStory(tick(events), state(), null, historical)).toEqual([
      "Tick 214.",
      // Ids, not positions; and no bearing — the fighters have had four hours to walk away from
      // wherever this fight was.
      "Your Army #9 fought Redmark's Garrison #3, taking 9 losses (now 88) and inflicting 14 (their garrison stands at 36).",
      // No "The battle continues — 1 enemy force remains.": that counts who stands there NOW.
      // No ", about 2 more ticks": that replays the route the army has queued NOW.
      "Your Army #5 marched 6 hexes north — 11 to go.",
      "You took 340 hexes from Redmark and lost 120. Net: +220 territory.",
      "Income 500 against upkeep 320 left the treasury at 1,840."
    ]);
  });

  it("names the force the player watched, not whoever holds its number today", () => {
    // The hazard in its smallest form. Army 5 has died since, so the roster the live story counts
    // positions in is [9, 20] and force 9 comes out "Army 1" — the name the player has been
    // reading for a DIFFERENT unit ever since. At the time of this tick it was "Army 2".
    const m = meta();
    const renumbered = {
      ...m,
      me: { ...m.me!, armies: [{ id: 9, hex: BATTLE_HEX, strength: 88, path: [] }, { id: 20, hex: CAPITAL, strength: 50, path: [] }] }
    };

    const live = tickStory(tick([BATTLE]), state(renumbered));
    const past = tickStory(tick([BATTLE]), state(renumbered), null, historical);

    expect(live.join("\n")).toContain("Your Army 1 fought");
    expect(past.join("\n")).toContain("Your Army #9 fought");
    expect(past.join("\n")).not.toContain("Your Army 1 ");
  });

  it("gives the dead the same stable id, not a reconstructed position", () => {
    // deathLabelOf's "Army 1 (#5)" is a PRE-TICK position rebuilt from today's survivors plus this
    // report's casualties — an era claim by construction, and wrong by exactly the forces that
    // have died in between.
    const death = { type: "force_destroyed", empireId: 1, kind: "army", forceId: 5, hex: BATTLE_HEX, byEmpireIds: [2] };

    expect(tickStory(tick([death]), state()).join("\n")).toContain("You lost your Army 1 (#5)");
    expect(tickStory(tick([death]), state(), null, historical).join("\n")).toContain("You lost your Army #5");
  });

  it("drops the enemy-capital siege sentence, which reads the map as it stands now", () => {
    // The live version is asserted word for word above (#533/#559): it reads whose capital that
    // hex is, its control value and the army's strength — all three at render time — to say
    // "falls in ~1 tick". Four hours later that estimate is about nothing.
    const m = meta();
    const attacking = {
      ...m,
      me: { ...m.me!, armies: [{ id: 9, hex: REDMARK_CAPITAL, strength: 88, path: [] }] },
      forces: [
        { empireId: 1, armies: [{ id: 9, hex: REDMARK_CAPITAL, strength: 88 }], garrisons: [] },
        { empireId: 2, armies: [{ id: 30, hex: hex(80, 40), strength: 40 }], garrisons: [] }
      ]
    };
    const st = state(attacking);
    const chunk = st.chunks.get(chunkId(1, 0, attacking.chunksX))!;
    const local = (20 % CHUNK_SIZE) * CHUNK_SIZE + (100 % CHUNK_SIZE);
    chunk.owner[local] = 2;
    chunk.control[local] = 84;
    const arrival = [{ type: "army_moved", forceId: 9, fromHex: hex(100, 24), toHex: REDMARK_CAPITAL, hexesRemaining: 0 }];

    expect(tickStory(tick(arrival), st).some((l) => l.includes("besieging"))).toBe(true);
    expect(tickStory(tick(arrival), st, null, historical).some((l) => l.includes("besieging"))).toBe(false);
    // The march itself is payload, so it survives — the announcement was the extra, not the line.
    expect(tickStory(tick(arrival), st, null, historical).some((l) => l.includes("marched"))).toBe(true);
  });

  it("drops the standing-state sieges — both the one on my capital and the ones I hold", () => {
    // #629 and #637 both narrate a STATE ("this is true now"), unshifted ahead of the tick's own
    // events precisely because they are not events. Nothing in the payload says either was true
    // at tick 214, so a past tick must not borrow today's.
    const m = meta({
      forces: [
        { empireId: 1, armies: [{ id: 5, hex: hex(100, 90), strength: 120 }], garrisons: [] },
        { empireId: 2, armies: [{ id: 40, hex: CAPITAL, strength: 100 }], garrisons: [] }
      ]
    });

    expect(tickStory(tick([ECONOMY]), state(m)).some((l) => l.includes("under siege"))).toBe(true);
    expect(tickStory(tick([ECONOMY]), state(m), null, historical)).toEqual(["Tick 214.", ECONOMY_LINE]);
  });

  it("keeps everything the payload itself carries", () => {
    // The suppressions are surgical, not a retreat to the arithmetic summary the Log already had.
    // A discovery places itself from a hex in the payload against a capital the sim never moves,
    // and a purchase, a rejection and an elimination are pure payload — all of them era-safe, and
    // all of them the reason a player opens an old tick in the first place.
    const events = [
      { type: "city_discovered", cityId: 1, name: "Karsk", hex: BATTLE_HEX, byEmpireId: 2 },
      { type: "order_applied", orderType: "recruit", strength: 100, forceId: null, hex: null },
      { type: "order_rejected", orderType: "garrison", reason: "cannot afford" },
      { type: "empire_eliminated", empireId: 2 },
      ECONOMY
    ];
    const story = tickStory(tick(events), state(), null, historical);

    expect(story.some((l) => l.includes("found the city of Karsk") && l.includes("north-east of your capital"))).toBe(true);
    expect(story.some((l) => l.startsWith("You recruited an army of 100 strength"))).toBe(true);
    expect(story.some((l) => l.includes("Your build garrison order failed") || l.includes("garrison order failed"))).toBe(true);
    expect(story).toContain("Redmark has been eliminated.");
    expect(story).toContain(ECONOMY_LINE);
  });

  it("still tells a player the tick they fell, which is the one they most need to reach", () => {
    // #680 landed on main while this branch was open, and the two features meet exactly here: the
    // fall is carried by a NOTE, so it is payload and a past tick keeps it — and #684's whole
    // complaint is that the tick a player was not watching is the one they cannot read. An
    // elimination is the extreme case of that.
    const fell: TickEvent = {
      type: "tick_completed",
      tick: 214,
      changedChunks: [],
      perEmpire: { "1": { income: 500, upkeep: 320, hexesGained: 0, hexesLost: 900, notes: ["respawn"], events: [ECONOMY] } }
    };

    const story = tickStory(fell, state(), null, historical);

    expect(story[1]).toContain("Your empire fell");
    expect(story).not.toContain("respawn");
  });

  /**
   * The blanking was too wide (issue #870, playtest #868 obs 1).
   *
   * Reopening a past tick left every "fought" sentence with no place at all, while the
   * destruction sentence for the SAME fight, in the same paragraph, still said "at Daupov" —
   * because that pass places the hex the payload gave it, and the battle pass places a hex
   * derived from where the force stands today.
   *
   * The fix is not to un-blank the derived hex: for a past tick that hex really is a claim about
   * now, which is what #684 caught. It is to place the fight by the hex the TICK's own payload
   * carries whenever it carries one — the dead foe's, or the end of our own march — which is
   * exactly what the destruction pass has always done, so the two sentences agree (#537).
   */
  describe("a past fight is placed by what the payload says, not where its force stands now (issue #870)", () => {
    const KVAUDROM = { id: 7, name: "Kvaudrom", hex: BATTLE_HEX, ownerEmpireId: 1, discoveredTick: 100 };
    /** Where armies 28 and 31 have walked to in the hours since the fight. */
    const SINCE = hex(60, 130);

    /** The issue's repro: two of ours fought one of theirs, and it died. */
    const fight = (forceId: number, strengthAfter: number) => ({
      type: "battle",
      kind: "army",
      forceId,
      lossTaken: 3,
      strengthAfter,
      opponents: [{ empireId: 2, kind: "army", forceId: 32, lossInflicted: 5, strengthAfter: 0 }]
    });
    const KILL = { type: "force_destroyed", empireId: 2, kind: "army", forceId: 32, hex: BATTLE_HEX, byEmpireIds: [1] };
    const REPRO = [fight(28, 290), fight(31, 72), KILL];

    /** Meta with the fighters standing somewhere else entirely, as they would hours later. */
    const afterwards = (overrides: Partial<Meta> = {}): Meta => {
      const m = meta();
      return {
        ...m,
        me: {
          ...m.me!,
          armies: [
            { id: 28, hex: SINCE, strength: 290, path: [] },
            { id: 31, hex: SINCE, strength: 72, path: [] }
          ]
        },
        forces: [{ empireId: 1, armies: [], garrisons: [] }],
        ...overrides
      };
    };

    it("names the city the fight was at, the way the kill in the same paragraph already does", () => {
      const story = tickStory(tick(REPRO), state(afterwards({ cities: [KVAUDROM] })), null, historical);
      const fought = story.filter((l) => l.includes("fought"));
      const destroyed = story.find((l) => l.includes("destroyed")) ?? "";

      expect(fought).toHaveLength(2);
      for (const line of fought) expect(line).toContain("at Kvaudrom");
      expect(destroyed).toContain("at Kvaudrom");
    });

    it("places it by bearing when no city stands there, rather than saying nothing", () => {
      // Same rule, other branch: the payload hex is era-safe whatever `place` makes of it, and
      // the destruction sentence has always been allowed to say this much.
      const story = tickStory(tick(REPRO), state(afterwards()), null, historical);

      expect(story.find((l) => l.includes("fought")) ?? "").toContain("north-east of your capital");
    });

    it("reads the payload's hex, not the roster's", () => {
      // The whole point. A city sitting where the armies stand TODAY must not be named for a
      // fight that happened somewhere else — that is #684's failure in a nicer costume.
      const today = { ...KVAUDROM, hex: SINCE };
      const story = tickStory(tick(REPRO), state(afterwards({ cities: [today] })), null, historical);

      expect(story.find((l) => l.includes("fought")) ?? "").not.toContain("Kvaudrom");
    });

    it("uses the end of our own march when the foe survived to carry no hex", () => {
      // A force that marched and then fought was fighting where the march ended: the sim resolves
      // combat after movement, and `toHex` is on the wire.
      const marched = { type: "army_moved", forceId: 9, fromHex: hex(100, 96), toHex: BATTLE_HEX, hexesRemaining: 0 };
      const m = meta({ cities: [KVAUDROM], me: { ...meta().me!, armies: [{ id: 9, hex: SINCE, strength: 88, path: [] }] } });
      const story = tickStory(tick([BATTLE, marched]), state(m), null, historical);

      expect(story.find((l) => l.includes("fought")) ?? "").toContain("at Kvaudrom");
    });

    it("still says nothing when the payload says nothing", () => {
      // #684 unchanged where it still applies: a standing defender whose foe survived leaves the
      // tick with no hex of its own, and where that force stands now is not an answer.
      const story = tickStory(tick([BATTLE]), state(meta({ cities: [KVAUDROM] })), null, historical);
      const fought = story.find((l) => l.includes("fought")) ?? "";

      expect(fought).not.toContain("Kvaudrom");
      expect(fought).not.toContain("capital");
    });

    /**
     * A static siege's middle ticks (issue #882, playtest #879 obs 2): two forces standing and
     * hitting each other, with no march and no death in the tick — nothing above had a hex to
     * give. The battle event now carries its own force's hex, straight from the sim.
     */
    describe("the battle event's own hex places a static siege's middle ticks (issue #882)", () => {
      const standing = { ...BATTLE, hex: BATTLE_HEX };

      it("places a tick with neither march nor kill, reopened from the Log", () => {
        const story = tickStory(tick([standing]), state(afterwards({ cities: [KVAUDROM] })), null, historical);

        expect(story.find((l) => l.includes("fought")) ?? "").toContain("at Kvaudrom");
      });

      it("reads the event's hex, not the roster's", () => {
        const today = { ...KVAUDROM, hex: SINCE };
        const story = tickStory(tick([standing]), state(afterwards({ cities: [today] })), null, historical);

        expect(story.find((l) => l.includes("fought")) ?? "").not.toContain("Kvaudrom");
      });

      it("leaves the dead foe's hex first, so the fight and the kill still name one place (#537)", () => {
        // The event's hex is where OUR force stood; contact reaches three hexes, so a kill can be
        // told somewhere else. The kill line names the foe's hex, and the fight line must agree.
        // Two of ours, as in the repro: a sole killer's cost rides on the kill line instead.
        const story = tickStory(
          tick([{ ...fight(28, 290), hex: CAPITAL }, { ...fight(31, 72), hex: CAPITAL }, KILL]),
          state(afterwards({ cities: [KVAUDROM] })),
          null,
          historical
        );
        const fought = story.filter((l) => l.includes("fought"));

        expect(fought).toHaveLength(2);
        for (const line of fought) expect(line).toContain("at Kvaudrom");
      });

      it("still places a report stored before the change by #870's derivation", () => {
        // Old history must still render: no `hex` on the battle, but the march is there.
        const marched = { type: "army_moved", forceId: 9, fromHex: hex(100, 96), toHex: BATTLE_HEX, hexesRemaining: 0 };
        const m = meta({ cities: [KVAUDROM], me: { ...meta().me!, armies: [{ id: 9, hex: SINCE, strength: 88, path: [] }] } });
        const story = tickStory(tick([BATTLE, marched]), state(m), null, historical);

        expect("hex" in BATTLE).toBe(false);
        expect(story.find((l) => l.includes("fought")) ?? "").toContain("at Kvaudrom");
      });
    });

    /**
     * The same defect on the mirrored side (issue #880, playtest #879 obs 1).
     *
     * #870 read the payload for the OPPONENTS' dead only, so the destroyer's copy of a tick came
     * out placed and the loser's copy did not — even though the death sentence one line later
     * places it, from the very same event. A force that died carries the hex it died on whoever
     * owned it.
     */
    describe("the reader's own dead place the fight too (issue #880)", () => {
      /** Two of theirs, both standing, against one of mine that does not survive the tick. */
      const LAST_STAND = {
        type: "battle",
        kind: "army",
        forceId: 32,
        lossTaken: 30,
        strengthAfter: 0,
        opponents: [
          { empireId: 2, kind: "army", forceId: 40, lossInflicted: 8, strengthAfter: 120 },
          { empireId: 2, kind: "army", forceId: 41, lossInflicted: 6, strengthAfter: 95 }
        ]
      };
      const MY_DEATH = { type: "force_destroyed", empireId: 1, kind: "army", forceId: 32, hex: BATTLE_HEX, byEmpireIds: [2] };

      it("places the fight where the death sentence for the same force places it", () => {
        const story = tickStory(tick([LAST_STAND, MY_DEATH]), state(afterwards({ cities: [KVAUDROM] })), null, historical);
        const fought = story.find((l) => l.includes("fought")) ?? "";
        const lost = story.find((l) => l.includes("You lost")) ?? "";

        expect(fought).toContain("at Kvaudrom");
        expect(lost).toContain("at Kvaudrom");
      });

      it("places a garrison of mine the same way, which never marches and so has no other hex", () => {
        const stand = { ...LAST_STAND, kind: "garrison", forceId: 4 };
        const death = { ...MY_DEATH, kind: "garrison", forceId: 4 };
        const story = tickStory(tick([stand, death]), state(afterwards({ cities: [KVAUDROM] })), null, historical);

        expect(story.find((l) => l.includes("fought")) ?? "").toContain("at Kvaudrom");
      });

      it("still prefers the dead foe, which is the hex the kill line will name", () => {
        // A tick that kills forces on two hexes at once must not have the battle line and the
        // kill line pointing at different places (#537). The foe's death keeps precedence, so the
        // fight is placed where the kill is told — not where our own force fell.
        const theirDeath = { type: "force_destroyed", empireId: 2, kind: "army", forceId: 40, hex: BATTLE_HEX, byEmpireIds: [1] };
        const mutual = {
          ...LAST_STAND,
          opponents: [
            { empireId: 2, kind: "army", forceId: 40, lossInflicted: 8, strengthAfter: 0 },
            { empireId: 2, kind: "army", forceId: 41, lossInflicted: 6, strengthAfter: 95 }
          ]
        };
        const myDeathAtHome = { ...MY_DEATH, hex: CAPITAL };
        const story = tickStory(tick([mutual, theirDeath, myDeathAtHome]), state(meta()), null, historical);
        const fought = story.find((l) => l.includes("fought")) ?? "";

        expect(fought).toContain("north-east of your capital");
        expect(fought).not.toContain("at your capital");
      });

      it("does not move the fight's cluster, which counts who is standing there now", () => {
        // The subtle half of this change, and the one the #346 fixture caught: the sentence's hex
        // and the CLUSTER's hex answer different questions. The status line counts enemies
        // standing on the cluster's hexes at render time, so the cluster must stay where the
        // fighters are, not follow the payload to where our own force fell. Reading the payload
        // for both would have printed an all-clear over the reader's own corpse (#519, #839).
        const away = hex(60, 130);
        const m = meta({
          me: { empireId: 1, treasury: 1840, armies: [{ id: 9, hex: BATTLE_HEX, strength: 88, path: [] }], garrisons: [] },
          forces: [
            { empireId: 1, armies: [{ id: 9, hex: BATTLE_HEX, strength: 88 }], garrisons: [] },
            { empireId: 2, armies: [{ id: 40, hex: away, strength: 120 }], garrisons: [] }
          ]
        });
        const stand = { ...LAST_STAND, opponents: [{ empireId: 2, kind: "army", forceId: 40, lossInflicted: 8, strengthAfter: 120 }] };
        const death = { ...MY_DEATH, hex: CAPITAL };
        const story = tickStory(tick([stand, death]), state(m));

        // The count is the assertion: with the cluster following the payload to the capital there
        // is nobody standing there, and this line would be an all-clear instead.
        expect(story.join("\n")).toContain("1 enemy force");
      });
    });
  });

  it("defaults to the live reading, so the newest tick keeps every word it had", () => {
    // Tail-position and defaulted (#231's lesson): every existing call site must keep compiling
    // AND keep its exact behaviour, or this change rewrites the story of the tick that just landed.
    const events = [BATTLE, { type: "army_moved", forceId: 5, fromHex: hex(100, 96), toHex: hex(100, 90), hexesRemaining: 11 }];
    expect(tickStory(tick(events), state())).toEqual(tickStory(tick(events), state(), null, {}));
    expect(tickStory(tick(events), state())).toEqual(tickStory(tick(events), state(), null, { historical: false }));
  });
});

/**
 * #680 (playtest #677, the first end-to-end elimination→respawn in the field): the attacker's Log
 * marks the tick an empire died; the player it happened to saw a bare `— respawn` tag on a tick
 * with no story behind it, and had to infer from the scoreboard that they had lost.
 *
 * The same asymmetry #629 fixed for the siege, at the moment it actually ends. The server already
 * records what happened — it writes a `respawn` note against the new empire — so this is the #365
 * lesson again: a developer string leaked into the one line in the game that most wants to read
 * well.
 */
describe("the fall, told to the player it happened to (issue #680)", () => {
  const withNotes = (notes: string[]): TickEvent => {
    const e = tick([]);
    (e.perEmpire["1"] as { notes: string[] }).notes = notes;
    return e;
  };

  it("says the empire fell and that this is a fresh start", () => {
    const story = tickStory(withNotes(["respawn"]), state());
    const line = story.find((l) => /fell/i.test(l));
    expect(line, story.join("\n")).toBeDefined();
    expect(line!).toContain("started again");
  });

  it("never leaves the bare developer string beside the sentence that tells it", () => {
    // #365's rule: the notes tail is the catch-all for what no sentence covers, and echoing
    // "respawn" beside "Your empire fell" would say one thing twice, once badly.
    const story = tickStory(withNotes(["respawn"]), state());
    expect(story).not.toContain("respawn");
  });

  it("does not tell a brand-new player they lost something", () => {
    // A first spawn writes the same shape of note. Reading it as a fall would greet someone's
    // first ever tick with news of a defeat that never happened.
    const story = tickStory(withNotes(["spawn"]), state());
    expect(story.some((l) => /fell|started again/i.test(l))).toBe(false);
    expect(story.some((l) => /begins/i.test(l))).toBe(true);
    expect(story).not.toContain("spawn");
  });

  it("leads with it — the tick's income is not the headline on the tick you lost", () => {
    // The same placement #629 gave the siege warning, for the moment the siege ends. Read live on
    // a staged respawn tick, the sentence came out UNDER the economy line before this.
    const e = withNotes(["respawn"]);
    (e.perEmpire["1"] as { events: unknown[] }).events = [
      { type: "economy", income: 94, upkeep: 41, treasuryAfter: 800671 }
    ];
    const story = tickStory(e, state());

    expect(story[1]).toContain("Your empire fell");
    expect(story.findIndex((l) => l.startsWith("Income"))).toBeGreaterThan(1);
  });

  it("leaves any other note exactly as it was", () => {
    const story = tickStory(withNotes(["something no typed event covers"]), state());
    expect(story).toContain("something no typed event covers");
  });
});

/**
 * A city changing hands (issue #693, playtest #691).
 *
 * `city_discovered` was the only city event that existed, so the game narrated with a bearing a
 * city its scouts had merely walked past, and said nothing whatever when one was taken or lost.
 * The losing side is the case that matters most: cities are what the scoreboard counts and what
 * the Legend tells you to march for, and a player could watch their `· N cities` suffix drop with
 * no sentence anywhere saying when, to whom, or where.
 */
describe("a city changes hands (issue #693)", () => {
  const CITY_HEX = hex(140, 60); // BATTLE_HEX: north-east of the fixture capital, 40+ hexes out
  const captured = (toEmpireId: number, fromEmpireId: number) => [
    { type: "city_captured", cityId: 1, name: "Karsk", hex: CITY_HEX, toEmpireId, fromEmpireId }
  ];
  const line = (events: unknown[]): string | undefined =>
    tickStory(tick(events), state()).find((l) => l.includes("Karsk"));

  it("says you took it, and from whom", () => {
    expect(line(captured(1, 2))).toBe(
      "You took the city of Karsk from Redmark, at least 70 hexes north-east of your capital."
    );
  });

  it("says you lost it, and to whom — the sentence the issue is actually about", () => {
    expect(line(captured(2, 1))).toBe(
      "Redmark took the city of Karsk from you, at least 70 hexes north-east of your capital."
    );
  });

  it("names both sides when the city was neither yours nor taken by you", () => {
    const m = meta({
      empires: [
        { id: 1, name: "You", eliminated: false, capitalHex: CAPITAL, area: 900, color: "#e6194b" },
        { id: 2, name: "Redmark", eliminated: false, capitalHex: hex(100, 20), area: 700, color: "#3cb44b" },
        { id: 3, name: "Vermillion", eliminated: false, capitalHex: hex(180, 120), area: 500, color: "#4363d8" }
      ]
    });
    const story = tickStory(tick(captured(3, 2)), state(m));
    expect(story.find((l) => l.includes("Karsk"))).toBe(
      "Vermillion took the city of Karsk from Redmark, at least 70 hexes north-east of your capital."
    );
  });

  it("does not invent a loser for ground that belonged to nobody", () => {
    // 0 is the wire's "nobody" at either end, and an empire lookup on it would print "Empire 0".
    expect(line(captured(1, 0))).toBe("You took the city of Karsk, at least 70 hexes north-east of your capital.");
    expect(line(captured(2, 0))).toBe("Redmark took the city of Karsk, at least 70 hexes north-east of your capital.");
  });

  it("does not invent a taker for a city that decayed back to nobody", () => {
    expect(line(captured(0, 1))).toBe("You lost the city of Karsk, at least 70 hexes north-east of your capital.");
    expect(line(captured(0, 2))).toBe("Redmark lost the city of Karsk, at least 70 hexes north-east of your capital.");
  });

  it("outranks the tick's territory arithmetic, which is the line it was buried under", () => {
    // The repro: the tick a city was taken read "+133 / −16 hexes, income 52, upkeep 8" and
    // nothing else. A city sentence below that would be the same failure one line down.
    const story = tickStory(
      tick([{ type: "territory_delta", gained: 133, lost: 16 }, ...captured(2, 1), ECONOMY]),
      state()
    );
    const city = story.findIndex((l) => l.includes("Karsk"));
    const territory = story.findIndex((l) => l.includes("Net:"));
    expect(city).toBeGreaterThan(0);
    expect(territory).toBeGreaterThan(city);
  });

  it("renders nothing for a malformed event rather than a broken sentence", () => {
    expect(tickStory(tick([{ type: "city_captured", name: "Karsk" }]), state())).toEqual(["Tick 214.", "A quiet tick."]);
  });

  it("drops the bearing rather than the news when the city is close to home", () => {
    const near = [{ type: "city_captured", cityId: 2, name: "Threnn", hex: CAPITAL + 2, toEmpireId: 1, fromEmpireId: 2 }];
    const l = tickStory(tick(near), state()).find((x) => x.includes("Threnn"))!;
    expect(l).toMatch(/^You took the city of Threnn from Redmark, at least \d+ hexes from your capital\.$/);
  });

  it("keeps its bearing in a past tick, because the hex came off the wire (#684)", () => {
    // The era rule: a payload-carried hex places itself against a capital the sim never moves, so
    // unlike a battle's location this one survives being read out of the Log.
    const story = tickStory(tick(captured(2, 1)), state(), null, { historical: true });
    expect(story.find((l) => l.includes("Karsk"))).toBe(
      "Redmark took the city of Karsk from you, at least 70 hexes north-east of your capital."
    );
  });
});

/**
 * An empire ending leads the tick (issue #737, playtest #735).
 *
 * The elimination — the game's one win condition — was the LAST line of the story, filed under a
 * "world news" block that ran after the economy:
 *
 *   Tick 3392.
 *   6 of your armies marched 16 hexes south-east.
 *   You took 12 hexes from Opponent 4 and lost 7. Net: +5 territory.
 *   Income 107 against upkeep 18 left the treasury at 3,718.
 *   Opponent 4 has been eliminated.
 *
 * That reads against this module's own precedent. The siege warning is unshifted to the very top
 * (#629), and #693 put the city-capture line above territory on the reasoning that "a city is what
 * the scoreboard counts". An empire ending counts for more than a city.
 */
describe("an empire ending leads the tick (issue #737)", () => {
  const eliminated = (empireId: number) => ({ type: "empire_eliminated", empireId });
  const territory = [
    { type: "territory_delta", gained: 12, lost: 7 },
    { type: "territory_exchange", empireId: 2, takenFromThem: 12, lostToThem: 7 }
  ];
  const indexOf = (story: string[], needle: string): number => story.findIndex((l) => l.includes(needle));

  it("puts an empire you destroyed above the territory and economy lines", () => {
    const story = tickStory(tick([...territory, ECONOMY, eliminated(2)]), state());

    expect(indexOf(story, "Redmark has been eliminated.")).toBeGreaterThan(0);
    expect(indexOf(story, "Redmark has been eliminated.")).toBeLessThan(indexOf(story, "Net:"));
    expect(indexOf(story, "Redmark has been eliminated.")).toBeLessThan(indexOf(story, "Income 500"));
  });

  it("puts your OWN fall above them too — the line that ends the game for the reader", () => {
    // The economy sentence is suppressed on the tick you fall (#365), so this pins the fall against
    // the territory line, which is not.
    const story = tickStory(tick([...territory, ECONOMY, eliminated(1)]), state());

    expect(indexOf(story, "Your empire has fallen.")).toBeGreaterThan(0);
    expect(indexOf(story, "Your empire has fallen.")).toBeLessThan(indexOf(story, "Net:"));
  });

  it("outranks a city changing hands, which #693 put above territory for the same reason", () => {
    // Both are "what the scoreboard counts"; an empire ending is the larger of the two, so the
    // order between them has to be stated rather than left to which pass happens to run first.
    const captured = { type: "city_captured", cityId: 1, name: "Karsk", hex: hex(140, 60), toEmpireId: 1, fromEmpireId: 2 };
    const story = tickStory(tick([captured, ...territory, ECONOMY, eliminated(2)]), state());

    expect(indexOf(story, "eliminated")).toBeLessThan(indexOf(story, "Karsk"));
  });

  it("still yields to the siege on your own capital, which #629 unshifted to the very top", () => {
    // #629's line is about a threat the reader can still act on this tick; an elimination is over.
    const m = meta({
      forces: [
        { empireId: 1, armies: [{ id: 5, hex: hex(100, 90), strength: 120 }], garrisons: [] },
        { empireId: 2, armies: [{ id: 40, hex: CAPITAL, strength: 100 }], garrisons: [] }
      ]
    });
    const story = tickStory(tick([...territory, ECONOMY, eliminated(3)]), state(m));

    expect(indexOf(story, "under siege")).toBeLessThan(indexOf(story, "eliminated"));
  });

  it("keeps the tick heading first, whatever else the tick held", () => {
    const story = tickStory(tick([...territory, ECONOMY, eliminated(2)]), state());
    expect(story[0]).toBe("Tick 214.");
  });
});

/**
 * A city's distance and a march's route length are two different numbers (issue #862, playtest
 * #856 obs 9).
 *
 * Both were written "N hexes" and both are true, and they disagree whenever the ground between is
 * not a straight line: the playtester read "Daupov — 25 hexes south-east", routed an army there,
 * and the plan said "33 hexes · ~2 ticks". One tick's budget became two, and nothing in either row
 * said which kind of number was being read — in the same session a different city's two numbers
 * agreed exactly, so there was no pattern to learn from either.
 *
 * `hexDistance` is cube distance: the fewest steps the grid allows, ignoring terrain and enemies.
 * That makes it a FLOOR on any route, never an estimate of one, and saying so is both true and the
 * thing a player budgeting ticks needs to hear.
 */
describe("a city's distance says it is a floor (issue #862)", () => {
  it("names the straight-line distance as a minimum", () => {
    const story = tickStory(
      tick([{ type: "city_discovered", hex: hex(140, 40), name: "Karsk", byEmpireId: 1 }]),
      state()
    );
    const line = story.find((l) => l.includes("Karsk"));

    expect(line).toBeDefined();
    expect(line!).toMatch(/at least \d+ hexes/);
    // Never the bare form the route length also uses.
    expect(line!).not.toMatch(/(?<!at least )\b\d+ hexes\b/);
  });

  it("keeps saying it for a city inside the near radius, where there is no bearing", () => {
    const story = tickStory(
      tick([{ type: "city_discovered", hex: CAPITAL + 2, name: "Threnn", byEmpireId: 1 }]),
      state()
    );
    const line = story.find((l) => l.includes("Threnn"));

    expect(line).toBeDefined();
    expect(line!).toMatch(/at least \d+ hexes from your capital/);
  });

  it("still counts one hex in the singular", () => {
    const story = tickStory(
      tick([{ type: "city_discovered", hex: CAPITAL + 1, name: "Nearby", byEmpireId: 1 }]),
      state()
    );
    const line = story.find((l) => l.includes("Nearby"));

    expect(line!).toMatch(/at least 1 hex from your capital/);
    expect(line!).not.toContain("1 hexes");
  });
});
