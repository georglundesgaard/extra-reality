import { describe, expect, it } from "vitest";
import { canAfford, cityIncomePerTick, orderCost, orderUpkeep, projectedTreasury, projectedUpkeep, queuedCost } from "../src/cost";
import type { Meta, OrderDto } from "../src/net";
import type { AppState } from "../src/store";

/** The tuning the server ships today: army 10/str, garrison 8/str. Read from meta, never assumed. */
function meta(overrides: Partial<Meta> = {}): Meta {
  return {
    width: 200, height: 140, chunkSize: 64, chunksX: 4, chunksY: 3, tick: 12,
    nextTickAt: "2026-08-18T21:00:00Z", tickMinutes: 180,
    terrainMoveCost: [-1, 1, 2, 2, 4], armyMovePointsPerTick: 30, supplyFreeRadius: 40, decayPerTick: 3,
    armyCostPerStrength: 10, garrisonCostPerStrength: 8,
    cityIncome: 1000, incomeDivisor: 100,
    empires: [{ id: 1, name: "You", eliminated: false, capitalHex: 4210, area: 900, color: "#e6194b" }],
    me: {
      empireId: 1, treasury: 5000,
      armies: [{ id: 1, hex: 4211, strength: 100, path: [] }],
      garrisons: [{ id: 2, hex: 4210, strength: 50 }]
    },
    forces: [],
    ...overrides
  };
}

function state(overrides: Partial<AppState> = {}): AppState {
  return {
    meta: meta(), chunks: new Map(), selection: null,
    pendingOrders: [], submittedOrders: [], lastReport: null,
    ...overrides
  };
}

const RECRUIT_100: OrderDto = { type: "recruit", strength: 100 };
const GARRISON_50: OrderDto = { type: "garrison", hex: 4210, strength: 50 };

describe("orderCost", () => {
  it("prices recruit and reinforce at the army rate", () => {
    // The playtester's arithmetic: "Recruit 100" cost 1,000.
    expect(orderCost(RECRUIT_100, meta())).toBe(1000);
    expect(orderCost({ type: "reinforce", armyId: 1, amount: 40 }, meta())).toBe(400);
  });

  it("prices a garrison at the garrison rate", () => {
    // 50 str × 8 = 400, the other number the playtester had to derive from the treasury.
    expect(orderCost(GARRISON_50, meta())).toBe(400);
  });

  it("prices free orders at nothing", () => {
    expect(orderCost({ type: "move", armyId: 1, path: [1, 2, 3] }, meta())).toBe(0);
    expect(orderCost({ type: "disband_army", armyId: 1 }, meta())).toBe(0);
    expect(orderCost({ type: "disband_garrison", garrisonId: 2 }, meta())).toBe(0);
  });

  it("reads the rates from meta rather than assuming the shipped tuning", () => {
    // The whole reason the rates are on the wire: retuning the game must move the client's
    // prices with it, not leave them lying.
    const retuned = meta({ armyCostPerStrength: 25, garrisonCostPerStrength: 3 });
    expect(orderCost(RECRUIT_100, retuned)).toBe(2500);
    expect(orderCost(GARRISON_50, retuned)).toBe(150);
  });
});

describe("queuedCost", () => {
  it("sums pending and submitted alike", () => {
    // Both execute at the next tick and neither has been charged yet, so both are still owed.
    const s = state({ pendingOrders: [RECRUIT_100], submittedOrders: [GARRISON_50] });
    expect(queuedCost(s)).toBe(1400);
  });

  it("is zero with nothing queued", () => {
    expect(queuedCost(state())).toBe(0);
  });
});

describe("projectedTreasury", () => {
  it("is the treasury less everything queued", () => {
    const s = state({ pendingOrders: [RECRUIT_100, RECRUIT_100], submittedOrders: [GARRISON_50] });
    expect(projectedTreasury(s)).toBe(5000 - 2400);
  });

  it("is null when there is no empire to have a treasury", () => {
    expect(projectedTreasury(state({ meta: meta({ me: null }) }))).toBeNull();
  });
});

describe("canAfford", () => {
  it("compares against what is left after the queue, not the raw treasury", () => {
    // Five recruits exhaust 5,000 exactly. A sixth does not fit — though answering from the raw
    // treasury would say it does, since 1,000 < 5,000, and the server would then reject it.
    const queued = (n: number): OrderDto[] => Array.from({ length: n }, () => RECRUIT_100);
    expect(canAfford(state({ pendingOrders: queued(3) }), RECRUIT_100)).toBe(true);
    expect(canAfford(state({ pendingOrders: queued(5) }), RECRUIT_100)).toBe(false);
  });

  it("allows spending the treasury down to exactly zero", () => {
    // The server's check is `cost > treasury`, so the boundary belongs to the player.
    const s = state({ meta: meta({ me: { empireId: 1, treasury: 1000, armies: [], garrisons: [] } }) });
    expect(canAfford(s, RECRUIT_100)).toBe(true);
    expect(canAfford(state({ meta: meta({ me: { empireId: 1, treasury: 999, armies: [], garrisons: [] } }) }), RECRUIT_100)).toBe(false);
  });

  it("says yes to a free order regardless of treasury", () => {
    const broke = meta({ me: { empireId: 1, treasury: 0, armies: [], garrisons: [] } });
    expect(canAfford(state({ meta: broke }), { type: "move", armyId: 1, path: [1] })).toBe(true);
  });
});

describe("cityIncomePerTick (issue #689)", () => {
  it("is what IncomePass adds for a held city, through the same divisor", () => {
    // 1000 into the empire's income sum, divided by 100 with the rest of it: 10 a tick.
    expect(cityIncomePerTick(meta())).toBe(10);
    expect(cityIncomePerTick(meta({ cityIncome: 2500, incomeDivisor: 100 }))).toBe(25);
  });

  it("floors, because the sum it belongs to is floored", () => {
    // A city worth 1050 does not pay 10.5 a tick; the sim divides integers.
    expect(cityIncomePerTick(meta({ cityIncome: 1050, incomeDivisor: 100 }))).toBe(10);
  });

  it("is null when the server did not send the numbers, or they make no sense", () => {
    // A pre-#689 server, and a divisor that would divide by zero. The callers say less rather
    // than printing a number they cannot stand behind.
    expect(cityIncomePerTick(meta({ cityIncome: undefined, incomeDivisor: undefined }))).toBeNull();
    expect(cityIncomePerTick(meta({ cityIncome: 1000, incomeDivisor: 0 }))).toBeNull();
    expect(cityIncomePerTick(meta({ cityIncome: undefined, incomeDivisor: 100 }))).toBeNull();
  });
});

/**
 * What a purchase costs EVERY tick after the one that pays for it (issue #822, playtest #821).
 *
 * #186 exists because a playtester recovered a purchase's price by subtracting treasuries across
 * a tick. This is the same shape one level down: the recurring half was recoverable only by
 * subtracting UPKEEP across ticks, and no buying surface named it. At production's 180-minute
 * tick an army quietly costs its own purchase price again about every 500 ticks.
 */
describe("orderUpkeep (issue #822)", () => {
  const rates = (o: Partial<Meta> = {}): Meta =>
    meta({ armyUpkeepPerStrength: 2, garrisonUpkeepPerStrength: 1, ...o });

  it("prices a new army at the rate IncomePass charges, rounded up as IncomePass rounds", () => {
    // IncomePass computes (strength * rate + 99) / 100 per force — a ceiling, so no force with
    // any strength escapes upkeep entirely. 100 str at 2 per 100 is 2 a tick.
    const s = state({ meta: rates() });
    expect(orderUpkeep({ type: "recruit", strength: 100 }, s)).toBe(2);
    expect(orderUpkeep({ type: "recruit", strength: 50 }, s)).toBe(1);
    expect(orderUpkeep({ type: "recruit", strength: 1 }, s)).toBe(1); // the ceiling, not zero
  });

  it("prices a garrison at the garrison rate, not the army one", () => {
    const s = state({ meta: rates() });
    expect(orderUpkeep({ type: "garrison", hex: 4210, strength: 100 }, s)).toBe(1);
  });

  it("prices a reinforce as the DIFFERENCE it makes to the army it joins", () => {
    // The subtle one. Upkeep is a ceiling per force, so what 50 strength adds depends on what the
    // army already carries: it joins an existing force rather than creating a new one. Army 1 is
    // at 100 (2 a tick); at 150 it pays 3, so the reinforce costs 1 — not the 1 a lone 50-str
    // army would pay, and not always the same number twice in a row.
    const s = state({ meta: rates() });
    expect(orderUpkeep({ type: "reinforce", armyId: 1, amount: 50 }, s)).toBe(1);
    const bigger = state({
      meta: rates({
        me: {
          empireId: 1, treasury: 5000,
          armies: [{ id: 1, hex: 4211, strength: 150, path: [] }],
          garrisons: []
        }
      })
    });
    // 150 -> 200: ceil(300/100)=3 becomes ceil(400/100)=4.
    expect(orderUpkeep({ type: "reinforce", armyId: 1, amount: 50 }, bigger)).toBe(1);
    // 150 -> 250: 3 becomes 5.
    expect(orderUpkeep({ type: "reinforce", armyId: 1, amount: 100 }, bigger)).toBe(2);
  });

  it("charges nothing extra when the reinforcement fits inside the ceiling already paid for", () => {
    // The case that proves it is a delta and not a rate. An army at 30 pays ceil(60/100) = 1;
    // taking it to 50 still pays ceil(100/100) = 1, so those 20 strength are free every tick —
    // while 20 strength standing alone would cost 1. Every strength in the other tests is a
    // multiple of 50, where the two arithmetics agree by coincidence and this distinction hides.
    const s = state({
      meta: rates({
        me: {
          empireId: 1, treasury: 5000,
          armies: [{ id: 1, hex: 4211, strength: 30, path: [] }],
          garrisons: []
        }
      })
    });
    expect(orderUpkeep({ type: "reinforce", armyId: 1, amount: 20 }, s)).toBe(0);
    // …and a reinforcement that carries the army PAST the next ceiling costs the one extra it
    // crosses: 60 pays ceil(120/100) = 2, and 110 pays ceil(220/100) = 3.
    const past = state({
      meta: rates({
        me: {
          empireId: 1, treasury: 5000,
          armies: [{ id: 1, hex: 4211, strength: 60, path: [] }],
          garrisons: []
        }
      })
    });
    expect(orderUpkeep({ type: "reinforce", armyId: 1, amount: 50 }, past)).toBe(1);
  });

  it("prices a reinforce for an army it cannot see as a force of its own", () => {
    // The army died in the tick between queueing and rendering, or the meta is stale. Assuming
    // zero would understate the cost; the new strength standing alone is the honest floor.
    const s = state({ meta: rates() });
    expect(orderUpkeep({ type: "reinforce", armyId: 999, amount: 100 }, s)).toBe(2);
  });

  it("is zero for orders that buy nothing", () => {
    const s = state({ meta: rates() });
    expect(orderUpkeep({ type: "move", armyId: 1, path: [1, 2] }, s)).toBe(0);
    expect(orderUpkeep({ type: "disband_army", armyId: 1 }, s)).toBe(0);
  });

  it("is null when the server never sent the rates", () => {
    // A pre-#822 server. Every caller then says nothing about upkeep rather than guessing — the
    // #689 rule: a number the client cannot stand behind does not get printed.
    const s = state({ meta: meta() });
    expect(orderUpkeep({ type: "recruit", strength: 100 }, s)).toBeNull();
  });
});

describe("projectedUpkeep (issue #822)", () => {
  const rates = (o: Partial<Meta> = {}): Meta =>
    meta({ armyUpkeepPerStrength: 2, garrisonUpkeepPerStrength: 1, ...o });

  it("adds what the whole queue will cost every tick, pending and submitted alike", () => {
    const s = state({
      meta: rates(),
      pendingOrders: [{ type: "recruit", strength: 100 }],
      submittedOrders: [{ type: "garrison", hex: 4210, strength: 100 }]
    });
    expect(projectedUpkeep(s)).toBe(3); // 2 for the army, 1 for the garrison
  });

  it("is zero for a queue that buys nothing", () => {
    const s = state({ meta: rates(), pendingOrders: [{ type: "move", armyId: 1, path: [1] }] });
    expect(projectedUpkeep(s)).toBe(0);
  });

  it("is null when the rates never arrived, so the surfaces stay silent", () => {
    const s = state({ meta: meta(), pendingOrders: [{ type: "recruit", strength: 100 }] });
    expect(projectedUpkeep(s)).toBeNull();
  });
});
