import { describe, expect, it } from "vitest";
import { chunkId } from "../src/chunk";
import type { Chunk } from "../src/chunk";
import { Store } from "../src/store";
import type { Selection } from "../src/store";
import type { Meta, OrderDto, TickEvent } from "../src/net";

function baseMeta(tick: number, chunksX = 4, chunksY = 3): Meta {
  return {
    width: 200,
    height: 140,
    chunkSize: 64,
    chunksX,
    chunksY,
    tick,
    nextTickAt: "2026-08-18T21:00:00Z",
    tickMinutes: 180,
    terrainMoveCost: [-1, 1, 2, 2, 4],
    armyMovePointsPerTick: 30,
    supplyFreeRadius: 40,
    decayPerTick: 3,
    armyCostPerStrength: 10,
    garrisonCostPerStrength: 8,
    empires: [
      { id: 1, name: "A", eliminated: false, capitalHex: 4210, area: 812, color: "#e6194b" }
    ],
    me: {
      empireId: 1,
      treasury: 5000,
      armies: [{ id: 1, hex: 4211, strength: 100, path: [4212] }],
      garrisons: [{ id: 2, hex: 4210, strength: 50 }]
    },
    forces: [
      {
        empireId: 1,
        armies: [{ id: 1, hex: 4211, strength: 100 }],
        garrisons: [{ id: 2, hex: 4210, strength: 50 }]
      }
    ]
  };
}

function chunk(cx: number, cy: number, tick: number): Chunk {
  return {
    cx,
    cy,
    tick,
    terrain: new Uint8Array(64 * 64),
    owner: new Uint8Array(64 * 64),
    control: new Uint8Array(64 * 64),
    edges: new Uint8Array(64 * 64)
  };
}

describe("Store", () => {
  it("applyTick: sequential tick returns exactly changedChunks and advances meta.tick", () => {
    const store = new Store();
    store.setMeta(baseMeta(5));
    const event: TickEvent = { type: "tick_completed", tick: 6, changedChunks: [1, 2], perEmpire: {} };
    const result = store.applyTick(event);
    expect(result).toEqual([1, 2]);
    expect(store.state.meta?.tick).toBe(6);
    expect(store.state.lastReport).toEqual(event);
  });

  it("applyTick: gapped tick returns ALL loaded chunk ids (full refetch)", () => {
    const store = new Store();
    store.setMeta(baseMeta(5, 4, 3));
    const c1 = chunk(0, 0, 5);
    const c2 = chunk(1, 0, 5);
    store.putChunk(c1);
    store.putChunk(c2);
    const expectedIds = [chunkId(0, 0, 4), chunkId(1, 0, 4)].sort();

    const event: TickEvent = { type: "tick_completed", tick: 8, changedChunks: [9], perEmpire: {} };
    const result = store.applyTick(event);

    expect(result.sort()).toEqual(expectedIds);
    expect(store.state.meta?.tick).toBe(8);
    expect(store.state.lastReport).toEqual(event);
  });

  it("applyTick: stale/duplicate event (tick <= meta.tick) is ignored and returns []", () => {
    const store = new Store();
    store.setMeta(baseMeta(5));
    const duplicate: TickEvent = { type: "tick_completed", tick: 5, changedChunks: [1], perEmpire: {} };
    const stale: TickEvent = { type: "tick_completed", tick: 3, changedChunks: [1], perEmpire: {} };

    expect(store.applyTick(duplicate)).toEqual([]);
    expect(store.state.meta?.tick).toBe(5);
    expect(store.state.lastReport).toBeNull();

    expect(store.applyTick(stale)).toEqual([]);
    expect(store.state.meta?.tick).toBe(5);
    expect(store.state.lastReport).toBeNull();
  });

  it("seedReport: fills an empty lastReport and notifies", () => {
    const store = new Store();
    store.setMeta(baseMeta(6));
    let notified = 0;
    store.subscribe(() => notified++);

    const stored: TickEvent = { type: "tick_completed", tick: 6, changedChunks: [1], perEmpire: {} };
    expect(store.seedReport(stored)).toBe(true);
    expect(store.state.lastReport).toEqual(stored);
    expect(notified).toBe(1);
  });

  it("seedReport: never clobbers a live event that raced ahead of the fetch", () => {
    const store = new Store();
    store.setMeta(baseMeta(6));
    const live: TickEvent = { type: "tick_completed", tick: 7, changedChunks: [2], perEmpire: {} };
    store.applyTick(live);

    // The login fetch was issued before the WS event landed, so its (older) body arrives second.
    const stored: TickEvent = { type: "tick_completed", tick: 6, changedChunks: [1], perEmpire: {} };
    let notified = 0;
    store.subscribe(() => notified++);

    expect(store.seedReport(stored)).toBe(false);
    expect(store.state.lastReport).toEqual(live);
    expect(notified).toBe(0);
  });

  it("seedReport: a same-tick body is not a second report", () => {
    const store = new Store();
    store.setMeta(baseMeta(6));
    const live: TickEvent = { type: "tick_completed", tick: 7, changedChunks: [2], perEmpire: {} };
    store.applyTick(live);

    const sameTick: TickEvent = { type: "tick_completed", tick: 7, changedChunks: [2], perEmpire: {} };
    expect(store.seedReport(sameTick)).toBe(false);
    expect(store.state.lastReport).toBe(live);
  });

  it("seedReport: does not touch meta.tick or submittedOrders", () => {
    const store = new Store();
    store.setMeta(baseMeta(6));
    const order: OrderDto = { type: "recruit", strength: 100 };
    store.queueOrder(order);
    store.markSubmitted([order]);

    // The seed is a display-only backfill of news the player missed: meta was just fetched and is
    // authoritative about the tick, and nothing here says the server consumed anything.
    expect(store.seedReport({ type: "tick_completed", tick: 6, changedChunks: [], perEmpire: {} })).toBe(true);
    expect(store.state.meta?.tick).toBe(6);
    expect(store.state.submittedOrders).toEqual([order]);
  });

  it("putChunk drops a chunk whose tick is older than the newest tick seen anywhere", () => {
    const store = new Store();
    store.setMeta(baseMeta(10, 4, 3)); // maxSeenTick now 10
    const stale = chunk(0, 0, 9);
    store.putChunk(stale);
    expect(store.state.chunks.size).toBe(0);

    const fresh = chunk(0, 0, 10);
    store.putChunk(fresh);
    expect(store.state.chunks.size).toBe(1);
    expect(store.state.chunks.get(chunkId(0, 0, 4))).toEqual(fresh);
  });

  it("queueOrder and clearOrders mutate state and notify subscribers", () => {
    const store = new Store();
    let calls = 0;
    store.subscribe(() => {
      calls++;
    });

    const orderA: OrderDto = { type: "move", armyId: 1, path: [4212] };
    const orderB: OrderDto = { type: "recruit", strength: 10 };

    store.queueOrder(orderA);
    store.queueOrder(orderB);
    expect(store.state.pendingOrders).toEqual([orderA, orderB]);

    store.clearOrders();
    expect(store.state.pendingOrders).toEqual([]);

    expect(calls).toBe(3);
  });

  it("removeOrders removes only the given orders by reference, keeping later-queued ones", () => {
    const store = new Store();
    const orderA: OrderDto = { type: "recruit", strength: 10 };
    const orderB: OrderDto = { type: "recruit", strength: 20 };
    const orderBDuplicateValue: OrderDto = { type: "recruit", strength: 20 };
    store.queueOrder(orderA);
    store.queueOrder(orderB);

    let calls = 0;
    store.subscribe(() => {
      calls++;
    });

    // A same-value-but-different-reference order must NOT be removed.
    store.removeOrders([orderA, orderBDuplicateValue]);

    expect(store.state.pendingOrders).toEqual([orderB]);
    expect(calls).toBe(1);
  });

  it("markSubmitted moves exactly the given orders from pendingOrders into submittedOrders", () => {
    const store = new Store();
    const orderA: OrderDto = { type: "recruit", strength: 10 };
    const orderB: OrderDto = { type: "recruit", strength: 20 };
    const orderBDuplicateValue: OrderDto = { type: "recruit", strength: 20 };
    store.queueOrder(orderA);
    store.queueOrder(orderB);

    let calls = 0;
    store.subscribe(() => {
      calls++;
    });

    // A same-value-but-different-reference order must NOT be moved.
    store.markSubmitted([orderA, orderBDuplicateValue]);

    expect(store.state.pendingOrders).toEqual([orderB]);
    expect(store.state.submittedOrders).toEqual([orderA, orderBDuplicateValue]);
    expect(calls).toBe(1);

    // A second markSubmitted appends rather than replacing.
    store.markSubmitted([orderB]);
    expect(store.state.pendingOrders).toEqual([]);
    expect(store.state.submittedOrders).toEqual([orderA, orderBDuplicateValue, orderB]);
  });

  it("applyTick clears submittedOrders on a sequential (accepted) tick, leaving pendingOrders untouched", () => {
    const store = new Store();
    store.setMeta(baseMeta(5));
    const orderA: OrderDto = { type: "recruit", strength: 10 };
    const orderB: OrderDto = { type: "recruit", strength: 20 };
    store.markSubmitted([orderA]);
    store.queueOrder(orderB);

    const event: TickEvent = { type: "tick_completed", tick: 6, changedChunks: [1], perEmpire: {} };
    store.applyTick(event);

    expect(store.state.submittedOrders).toEqual([]);
    expect(store.state.pendingOrders).toEqual([orderB]);
  });

  it("applyTick clears submittedOrders on a gapped (accepted) tick too", () => {
    const store = new Store();
    store.setMeta(baseMeta(5, 4, 3));
    const orderA: OrderDto = { type: "recruit", strength: 10 };
    store.markSubmitted([orderA]);

    const event: TickEvent = { type: "tick_completed", tick: 8, changedChunks: [9], perEmpire: {} };
    store.applyTick(event);

    expect(store.state.submittedOrders).toEqual([]);
  });

  it("applyTick does NOT clear submittedOrders on a stale/duplicate event", () => {
    const store = new Store();
    store.setMeta(baseMeta(5));
    const orderA: OrderDto = { type: "recruit", strength: 10 };
    store.markSubmitted([orderA]);

    const duplicate: TickEvent = { type: "tick_completed", tick: 5, changedChunks: [1], perEmpire: {} };
    store.applyTick(duplicate);
    expect(store.state.submittedOrders).toEqual([orderA]);

    const stale: TickEvent = { type: "tick_completed", tick: 3, changedChunks: [1], perEmpire: {} };
    store.applyTick(stale);
    expect(store.state.submittedOrders).toEqual([orderA]);
  });

  it("setMeta ignores a stale meta that would roll tick backward, then applyTick stays sequential", () => {
    const store = new Store();
    store.setMeta(baseMeta(5));

    const tick6: TickEvent = { type: "tick_completed", tick: 6, changedChunks: [1], perEmpire: {} };
    expect(store.applyTick(tick6)).toEqual([1]);
    expect(store.state.meta?.tick).toBe(6);

    let calls = 0;
    store.subscribe(() => {
      calls++;
    });
    store.setMeta(baseMeta(4)); // stale (delayed 60s-poll response arriving late)
    expect(store.state.meta?.tick).toBe(6);
    expect(calls).toBe(0);

    const tick7: TickEvent = { type: "tick_completed", tick: 7, changedChunks: [2], perEmpire: {} };
    expect(store.applyTick(tick7)).toEqual([2]); // still treated as sequential, not a gap
    expect(store.state.meta?.tick).toBe(7);
  });

  it("subscribe returns an unsubscribe function", () => {
    const store = new Store();
    let calls = 0;
    const unsubscribe = store.subscribe(() => {
      calls++;
    });
    store.select({ kind: "army", id: 1 });
    expect(calls).toBe(1);
    unsubscribe();
    store.select({ kind: "army", id: 2 });
    expect(calls).toBe(1);
    expect(store.state.selection).toEqual({ kind: "army", id: 2 });
  });

  it("removeOrder removes by reference from whichever list holds it", () => {
    const store = new Store();
    const a: OrderDto = { type: "recruit", strength: 100 };
    const b: OrderDto = { type: "recruit", strength: 100 }; // equal value, different ref
    store.queueOrder(a);
    store.queueOrder(b);
    store.markSubmitted([b]);
    store.removeOrder(b);
    expect(store.state.pendingOrders).toEqual([a]);
    expect(store.state.submittedOrders).toEqual([]);
  });

  it("selects a garrison and notifies", () => {
    const store = new Store();
    const seen: Array<Selection | null> = [];
    store.subscribe((s) => seen.push(s.selection));
    store.select({ kind: "garrison", id: 7 });
    expect(store.state.selection).toEqual({ kind: "garrison", id: 7 });
    store.select(null);
    expect(store.state.selection).toBeNull();
    expect(seen).toEqual([{ kind: "garrison", id: 7 }, null]);
  });
});

describe("seedSubmittedOrders (issue #194)", () => {
  const seeded: OrderDto[] = [{ type: "move", armyId: 40, path: [19741, 19742, 19743] }];

  it("populates submittedOrders on a fresh session and notifies", () => {
    const store = new Store();
    let notified = 0;
    store.subscribe(() => notified++);

    expect(store.seedSubmittedOrders(seeded)).toBe(true);

    expect(store.state.submittedOrders).toEqual(seeded);
    expect(notified).toBe(1);
  });

  it("refuses to clobber orders this session already submitted", () => {
    // The race the spec names: the GET is issued at boot, but a fast local submit may resolve
    // first — and that POST already REPLACED the server's set, so the seed's data is stale.
    const store = new Store();
    const local: OrderDto = { type: "recruit", strength: 100 };
    store.queueOrder(local);
    store.markSubmitted([local]);

    expect(store.seedSubmittedOrders(seeded)).toBe(false);

    expect(store.state.submittedOrders).toEqual([local]);
  });

  it("refuses while a local order is still pending", () => {
    const store = new Store();
    const local: OrderDto = { type: "recruit", strength: 100 };
    store.queueOrder(local);

    expect(store.seedSubmittedOrders(seeded)).toBe(false);

    expect(store.state.pendingOrders).toEqual([local]);
    expect(store.state.submittedOrders).toEqual([]);
  });

  it("an empty server set is a no-op, not a notification", () => {
    const store = new Store();
    let notified = 0;
    store.subscribe(() => notified++);

    expect(store.seedSubmittedOrders([])).toBe(false);
    expect(notified).toBe(0);
  });
});

describe("same-army move supersede (issue #273)", () => {
  const move = (armyId: number, dest: number): OrderDto => ({ type: "move", armyId, path: [dest] });

  it("queueing a second move for the same army replaces the first — the later wins, visibly", () => {
    const store = new Store();
    store.queueOrder(move(65, 19752));
    store.queueOrder(move(65, 20158));

    expect(store.state.pendingOrders).toEqual([move(65, 20158)]);
  });

  it("moves for different armies both survive", () => {
    const store = new Store();
    store.queueOrder(move(65, 19752));
    store.queueOrder(move(66, 20158));

    expect(store.state.pendingOrders).toEqual([move(65, 19752), move(66, 20158)]);
  });

  it("non-move order types stack exactly as before, including a disband beside a move", () => {
    const store = new Store();
    const recruitA: OrderDto = { type: "recruit", strength: 100 };
    const recruitB: OrderDto = { type: "recruit", strength: 200 };
    const disband: OrderDto = { type: "disband_army", armyId: 65 };
    store.queueOrder(recruitA);
    store.queueOrder(recruitB);
    store.queueOrder(disband);
    store.queueOrder(move(65, 20158));

    // Only move-vs-move supersedes here: recruits stack, and a disband plus a move for the same
    // army coexist AT THE STORE — the cross-type conflict is refused at queue time by
    // OrderBuilder (#285), so this state is only reachable through a seed.
    expect(store.state.pendingOrders).toEqual([recruitA, recruitB, disband, move(65, 20158)]);
  });

  it("a new local move supersedes a server-seeded move for the same army — the #271 shape", () => {
    const store = new Store();
    expect(store.seedSubmittedOrders([move(65, 19752), { type: "recruit", strength: 50 }])).toBe(true);

    store.queueOrder(move(65, 20158));

    // The next POST body is submittedOrders + pendingOrders: exactly one move for army 65 — the later.
    expect(store.state.submittedOrders).toEqual([{ type: "recruit", strength: 50 }]);
    expect(store.state.pendingOrders).toEqual([move(65, 20158)]);
  });

  it("a seeded set already carrying two moves for one army keeps only the later row", () => {
    // GET /orders can return the defect itself — playtest #271's world held both rows.
    const store = new Store();
    expect(store.seedSubmittedOrders([move(65, 19752), move(65, 20158)])).toBe(true);

    expect(store.state.submittedOrders).toEqual([move(65, 20158)]);
  });

  it("markSubmitted cannot resurrect a superseded move that was in flight", () => {
    // The race the send chain leaves open: a move is POSTed (snapshot captured), the player
    // queues a replacement while the request is in flight, then markSubmitted appends the
    // snapshot. The superseded move must not ride back into submittedOrders.
    const store = new Store();
    const oldMove = move(65, 19752);
    store.queueOrder(oldMove);
    const snapshot = [...store.state.pendingOrders];
    store.queueOrder(move(65, 20158)); // supersedes while "in flight"
    store.markSubmitted(snapshot);

    expect(store.state.submittedOrders).toEqual([]);
    expect(store.state.pendingOrders).toEqual([move(65, 20158)]);
  });
});

describe("redundant-order dedupe (issue #285)", () => {
  const move = (armyId: number, dest: number): OrderDto => ({ type: "move", armyId, path: [dest] });

  it("a double-queued disband_army collapses to one row — the #284 double-click", () => {
    const store = new Store();
    store.queueOrder({ type: "disband_army", armyId: 75 });
    store.queueOrder({ type: "disband_army", armyId: 75 });

    expect(store.state.pendingOrders).toEqual([{ type: "disband_army", armyId: 75 }]);
  });

  it("a double-queued disband_garrison collapses to one row", () => {
    const store = new Store();
    store.queueOrder({ type: "disband_garrison", garrisonId: 4 });
    store.queueOrder({ type: "disband_garrison", garrisonId: 4 });

    expect(store.state.pendingOrders).toEqual([{ type: "disband_garrison", garrisonId: 4 }]);
  });

  it("two garrison orders for the same hex collapse to one; different hexes both stand", () => {
    const store = new Store();
    store.queueOrder({ type: "garrison", hex: 4210, strength: 50 });
    store.queueOrder({ type: "garrison", hex: 4210, strength: 50 });
    store.queueOrder({ type: "garrison", hex: 999, strength: 50 });

    expect(store.state.pendingOrders).toEqual([
      { type: "garrison", hex: 4210, strength: 50 },
      { type: "garrison", hex: 999, strength: 50 }
    ]);
  });

  it("recruit and reinforce always stack — each repeat is a real intent", () => {
    const store = new Store();
    store.queueOrder({ type: "recruit", strength: 100 });
    store.queueOrder({ type: "recruit", strength: 100 });
    store.queueOrder({ type: "reinforce", armyId: 7, amount: 10 });
    store.queueOrder({ type: "reinforce", armyId: 7, amount: 10 });

    expect(store.state.pendingOrders).toHaveLength(4);
  });

  it("disbands for different armies both stand, beside an unrelated move", () => {
    const store = new Store();
    store.queueOrder({ type: "disband_army", armyId: 75 });
    store.queueOrder({ type: "disband_army", armyId: 76 });
    store.queueOrder(move(77, 20158));

    expect(store.state.pendingOrders).toHaveLength(3);
  });
});

describe("a checkpoint is news told between ticks, not a tick that ran (#935, #939 review)", () => {
  // The spawn path's synthetic row: the birth alone, no ledger, no battles. Applied as a tick it
  // replaced every surface that reads the newest report with those zeros — and emptied the order
  // queue of orders the server still holds.
  const BATTLE = {
    type: "battle", kind: "army", forceId: 1, lossTaken: 9, strengthAfter: 91,
    opponents: [{ empireId: 2, kind: "garrison", forceId: 20, lossInflicted: 14, strengthAfter: 36 }]
  };
  const CREATED = { type: "empire_created", empireId: 3 };
  const real: TickEvent = {
    type: "tick_completed",
    tick: 6,
    changedChunks: [1],
    perEmpire: { "1": { income: 15, upkeep: 5, hexesGained: 2, hexesLost: 0, notes: [], events: [BATTLE] } }
  };
  const checkpoint: TickEvent = {
    type: "tick_completed",
    tick: 7,
    changedChunks: [],
    checkpoint: true,
    perEmpire: {
      "1": { income: 0, upkeep: 0, hexesGained: 0, hexesLost: 0, notes: [], events: [CREATED] },
      "3": { income: 0, upkeep: 0, hexesGained: 0, hexesLost: 0, notes: ["respawn"], events: [CREATED] }
    }
  };

  function afterRealTick(): Store {
    const store = new Store();
    store.setMeta(baseMeta(5));
    store.applyTick(real);
    return store;
  }

  it("keeps the last real tick's ledger and battles, and adds the birth to them", () => {
    const store = afterRealTick();

    store.applyTick(checkpoint);

    const mine = store.state.lastReport!.perEmpire["1"] as Record<string, unknown>;
    expect(mine.income).toBe(15);
    expect(mine.upkeep).toBe(5);
    expect(mine.hexesGained).toBe(2);
    expect(mine.events).toEqual([BATTLE, CREATED]);
    // Still the real tick's report: the story, the Log row and its age all speak of tick 6.
    expect(store.state.lastReport!.tick).toBe(6);
  });

  it("gives an empire the real tick never saw the checkpoint's own entry", () => {
    const store = afterRealTick();

    store.applyTick(checkpoint);

    expect(store.state.lastReport!.perEmpire["3"]).toEqual(checkpoint.perEmpire["3"]);
  });

  it("leaves the order queue alone: nothing ran, so nothing was consumed", () => {
    const store = afterRealTick();
    const order: OrderDto = { type: "recruit", strength: 10 };
    store.markSubmitted([order]);

    store.applyTick(checkpoint);

    expect(store.state.submittedOrders).toEqual([order]);
  });

  it("still advances meta.tick, so the next real tick is sequential rather than gapped", () => {
    const store = afterRealTick();

    store.applyTick(checkpoint);

    expect(store.state.meta!.tick).toBe(7);
    const next: TickEvent = { type: "tick_completed", tick: 8, changedChunks: [4], perEmpire: {} };
    expect(store.applyTick(next)).toEqual([4]);
  });

  it("stands on its own when there is no real report to fold into (a fresh world's first spawn)", () => {
    const store = new Store();
    store.setMeta(baseMeta(6));

    store.applyTick(checkpoint);

    expect(store.state.lastReport).toEqual(checkpoint);
  });
});
