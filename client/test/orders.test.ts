import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHUNK_SIZE, decodeChunk, neighborsOddR } from "../src/chunk";
import type { Chunk } from "../src/chunk";
import * as net from "../src/net";
import type { Meta, OrderDto } from "../src/net";
import { OrderBuilder, edgeStateBetween, ownerAt, terrainAt } from "../src/orders";
import { Store } from "../src/store";

const TERRAIN_PLAINS = 1;
const TERRAIN_WATER = 0;

/** Flushes any pending microtask AND macrotask chains — used after tapHex/recruit/disband calls
 *  that fire an internal, non-awaitable `void this.send()` (tapHex's signature is void per the
 *  brief, so those call sites can't be awaited directly; a macrotask tick reliably drains every
 *  microtask queued by the mocked submitOrders promise plus OrderBuilder's own awaits). */
const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * Makes GET /orders answer with the body of the last POST, or `initial` before any POST — the
 * single-client truth. Every submit reconciles against the server first (#606), and a stub that
 * always answered `[]` would be asserting that the server DROPPED what this client just sent,
 * which is a different scenario from the one these tests are about.
 */
type SubmitSpy = { mock: { calls: [OrderDto[]][] } };
function serverEchoesLastPost(post: SubmitSpy, initial: OrderDto[] = []): void {
  vi.spyOn(net, "getOrders").mockImplementation(async () => {
    const calls = post.mock.calls;
    return fresh(calls.length === 0 ? initial : calls[calls.length - 1][0]);
  });
}

/** A parsed-from-the-wire copy: a real GET /orders never hands back the objects this client is
 *  holding, and a reconcile that only works when it does works only in tests (#606 re-review). */
function fresh(orders: readonly OrderDto[]): OrderDto[] {
  return JSON.parse(JSON.stringify(orders)) as OrderDto[];
}

/** Stubs GET /orders as a server holding `orders`, freshly parsed on every call. */
function serverHolds(orders: OrderDto[]): void {
  vi.spyOn(net, "getOrders").mockImplementation(async () => fresh(orders));
}

// Army 7 sits at (5,3) in chunk (0,0) — an odd row, so NW/NE neighbors are
// (5,2)/(6,2). Layout (all in chunk (0,0), terrain defaults to PLAINS):
//   armyHex  (5,3) = 605   owner 1 (mine)
//   W        (4,3) = 604   owner 1 (mine), PLAINS -> valid waypoint
//   E        (6,3) = 606   owner 0 (neutral), PLAINS -> valid waypoint
//   NW       (5,2) = 505   owner 0, WATER -> must be rejected
//   NE       (6,2) = 506   owner 0, PLAINS
//   SW       (5,4) = 805   owner 0, PLAINS
//   SE       (6,4) = 806   owner 2 (enemy), PLAINS -> garrison-mode reject target
//   far      (10,10) = 2010 owner 1 (mine), PLAINS -> not adjacent to armyHex, but reachable
//   island   (30,30) = 6030 PLAINS, ringed by its 6 neighbors set to WATER -> unreachable
const WIDTH = 200;
const ARMY_HEX = 3 * WIDTH + 5; // 605
const WEST_HEX = 3 * WIDTH + 4; // 604
const EAST_HEX = 3 * WIDTH + 6; // 606
const WATER_HEX = 2 * WIDTH + 5; // 505
const ENEMY_HEX = 4 * WIDTH + 6; // 806
const FAR_HEX = 10 * WIDTH + 10; // 2010, not adjacent to ARMY_HEX, but reachable
const ISLAND_HEX = 30 * WIDTH + 30; // 6030
// (30,30) is an even row: neighborsOddR's EVEN_ROW_DX/NEIGHBOR_DY give these 6 neighbors.
const ISLAND_RING: [number, number][] = [
  [29, 30],
  [31, 30],
  [29, 29],
  [30, 29],
  [29, 31],
  [30, 31]
];
const UNLOADED_HEX = 100 * WIDTH + 100; // outside chunk (0,0)'s 64x64 footprint

function baseMeta(tick = 5): Meta {
  return {
    width: WIDTH,
    height: 140,
    chunkSize: CHUNK_SIZE,
    chunksX: 4,
    chunksY: 3,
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
      { id: 1, name: "A", eliminated: false, capitalHex: 4210, area: 812, color: "#e6194b" },
      { id: 2, name: "B", eliminated: false, capitalHex: 9999, area: 400, color: "#3cb44b" }
    ],
    me: {
      empireId: 1,
      treasury: 5000,
      armies: [{ id: 7, hex: ARMY_HEX, strength: 100, path: [] }],
      garrisons: []
    },
    forces: [
      { empireId: 1, armies: [{ id: 7, hex: ARMY_HEX, strength: 100 }], garrisons: [] },
      { empireId: 2, armies: [], garrisons: [] }
    ]
  };
}

/** Builds chunk (0,0)'s wire buffer: PLAINS everywhere, with the overrides below applied. */
function chunkBuffer(
  tick: number,
  overrides: { local: [number, number]; terrain?: number; owner?: number }[]
): ArrayBuffer {
  const buf = new ArrayBuffer(12 + CHUNK_SIZE * CHUNK_SIZE * 3);
  const dv = new DataView(buf);
  dv.setInt32(0, 0); // cx
  dv.setInt32(4, 0); // cy
  dv.setInt32(8, tick);

  const bytes = new Uint8Array(buf);
  for (let i = 0; i < CHUNK_SIZE * CHUNK_SIZE; i++) {
    bytes[12 + i * 3] = TERRAIN_PLAINS;
    bytes[12 + i * 3 + 1] = 0; // owner: unowned by default
    bytes[12 + i * 3 + 2] = 0; // control
  }
  for (const o of overrides) {
    const [x, y] = o.local;
    const idx = 12 + (y * CHUNK_SIZE + x) * 3;
    if (o.terrain !== undefined) bytes[idx] = o.terrain;
    if (o.owner !== undefined) bytes[idx + 1] = o.owner;
  }
  return buf;
}

function seededStore(tick = 5): Store {
  const store = new Store();
  store.setMeta(baseMeta(tick));
  const buf = chunkBuffer(tick, [
    { local: [5, 3], owner: 1 }, // armyHex
    { local: [4, 3], owner: 1 }, // west
    { local: [6, 3], owner: 0 }, // east
    { local: [5, 2], terrain: TERRAIN_WATER }, // NW: water
    { local: [6, 4], owner: 2 }, // SE: enemy
    { local: [10, 10], owner: 1 }, // far hex, mine, not adjacent
    ...ISLAND_RING.map((local) => ({ local, terrain: TERRAIN_WATER }))
  ]);
  const chunk: Chunk = decodeChunk(buf);
  store.putChunk(chunk);
  return store;
}

// Every submit now reconciles against the server first (#606), so the whole file needs a
// GET /orders answer. "The server holds nothing beyond what this client sent" is the
// single-client case every test below except the #606 ones is written about, and it leaves their
// expected POST bodies exactly as they were.
beforeEach(() => {
  serverHolds([]);
});

describe("terrainAt / ownerAt", () => {
  it("reads terrain and owner from a loaded chunk", () => {
    const store = seededStore();
    expect(terrainAt(store.state, ARMY_HEX)).toBe(TERRAIN_PLAINS);
    expect(terrainAt(store.state, WATER_HEX)).toBe(TERRAIN_WATER);
    expect(ownerAt(store.state, ARMY_HEX)).toBe(1);
    expect(ownerAt(store.state, ENEMY_HEX)).toBe(2);
    expect(ownerAt(store.state, EAST_HEX)).toBe(0);
  });

  it("returns null for a hex in an unloaded chunk", () => {
    const store = new Store();
    store.setMeta(baseMeta());
    expect(terrainAt(store.state, ARMY_HEX)).toBeNull();
    expect(ownerAt(store.state, ARMY_HEX)).toBeNull();
  });

  it("returns null before meta is set", () => {
    const store = new Store();
    expect(terrainAt(store.state, ARMY_HEX)).toBeNull();
    expect(ownerAt(store.state, ARMY_HEX)).toBeNull();
  });
});

describe("OrderBuilder", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("idle + tap own army hex -> selects the army and enters dest mode (manualPath default false)", () => {
    const store = seededStore();
    const builder = new OrderBuilder(store);

    builder.tapHex(ARMY_HEX);

    expect(builder.mode).toEqual({ kind: "dest", armyId: 7, anchor: ARMY_HEX, goal: null, path: [] });
    expect(store.state.selection).toEqual({ kind: "army", id: 7 });
  });

  it("idle + tap own army hex -> enters path mode when manualPath is true", () => {
    const store = seededStore();
    const builder = new OrderBuilder(store);
    builder.manualPath = true;

    builder.tapHex(ARMY_HEX);

    expect(builder.mode).toEqual({ kind: "path", armyId: 7, hexes: [] });
    expect(store.state.selection).toEqual({ kind: "army", id: 7 });
  });

  it("idle + tap a hex with no own army -> ignored", () => {
    const store = seededStore();
    const builder = new OrderBuilder(store);

    builder.tapHex(EAST_HEX);

    expect(builder.mode).toEqual({ kind: "idle" });
    expect(store.state.selection).toBeNull();
  });

  it("tapIdle with no army but an own garrison selects the garrison", () => {
    const store = seededStore();
    const meta = store.state.meta!;
    store.setMeta({
      ...meta,
      me: { ...meta.me!, garrisons: [{ id: 4, hex: EAST_HEX, strength: 50 }] }
    });
    const builder = new OrderBuilder(store);

    builder.tapHex(EAST_HEX);

    expect(store.state.selection).toEqual({ kind: "garrison", id: 4 });
    expect(builder.mode.kind).toBe("idle"); // selecting a garrison enters no mode
  });

  it("an idle tap on empty ground clears the selection", () => {
    const store = seededStore();
    const builder = new OrderBuilder(store);

    builder.tapHex(ARMY_HEX);
    builder.cancel();
    store.select({ kind: "army", id: 7 });

    builder.tapHex(EAST_HEX); // nothing of mine there

    expect(store.state.selection).toBeNull();
  });

  describe("an idle tap on a city reports it, whoever holds it (issue #700)", () => {
    // A city the player does not hold existed only as an unlabelled mark: tapping it left the
    // toolbar on its idle hint, sent no order, and opened nothing. The unclaimed case is the
    // sharpest — free income for whoever walks onto it, named on no surface in the client.
    const cityStore = (ownerEmpireId: number) => {
      const store = seededStore();
      const meta = store.state.meta!;
      store.setMeta({
        ...meta,
        cities: [{ id: 1, name: "Aldermoor", hex: EAST_HEX, ownerEmpireId, discoveredTick: 3 }]
      });
      return store;
    };

    it("fires onCityInspect for an unclaimed city, and enters no mode", () => {
      const store = cityStore(0);
      const builder = new OrderBuilder(store);
      const onCityInspect = vi.fn();
      builder.onCityInspect = onCityInspect;

      builder.tapHex(EAST_HEX);

      expect(onCityInspect).toHaveBeenCalledWith(EAST_HEX);
      // Read-only, like the foreign-force inspect it sits beside: a city is not a unit to command.
      expect(builder.mode).toEqual({ kind: "idle" });
      expect(store.state.selection).toBeNull();
    });

    it("fires for an enemy-held city and for one of my own", () => {
      for (const owner of [2, 1]) {
        const builder = new OrderBuilder(cityStore(owner));
        const onCityInspect = vi.fn();
        builder.onCityInspect = onCityInspect;
        builder.tapHex(EAST_HEX);
        expect(onCityInspect).toHaveBeenCalledWith(EAST_HEX);
      }
    });

    it("leaves the enemy-force answer in front when both stand on the hex", () => {
      // What is standing there decides a fight; what the city is worth decides a march. The force
      // seam wins the tap, and the toolbar says both (see ui/orders.ts's composition).
      const store = cityStore(2);
      const meta = store.state.meta!;
      store.setMeta({
        ...meta,
        forces: [{ empireId: 2, armies: [{ id: 3, hex: EAST_HEX, strength: 67 }], garrisons: [] }]
      });
      const builder = new OrderBuilder(store);
      const onForceInspect = vi.fn();
      const onCityInspect = vi.fn();
      builder.onForceInspect = onForceInspect;
      builder.onCityInspect = onCityInspect;

      builder.tapHex(EAST_HEX);

      expect(onForceInspect).toHaveBeenCalledWith(EAST_HEX);
      expect(onCityInspect).not.toHaveBeenCalled();
    });

    it("is idle-only: in dest mode the same tap is still a destination", () => {
      const store = cityStore(0);
      const builder = new OrderBuilder(store);
      const onCityInspect = vi.fn();
      builder.onCityInspect = onCityInspect;

      builder.tapHex(ARMY_HEX); // enter dest mode
      builder.tapHex(EAST_HEX);

      expect(onCityInspect).not.toHaveBeenCalled();
      expect(builder.mode.kind).toBe("dest");
    });

    it("still clears the selection on ground with no city", () => {
      const store = cityStore(0);
      const builder = new OrderBuilder(store);
      store.select({ kind: "army", id: 7 });

      builder.tapHex(WEST_HEX);

      expect(store.state.selection).toBeNull();
    });
  });

  describe("dest mode (tap-destination pathfinding)", () => {
    it("tap on reachable land routes via findPath from the army's current hex", () => {
      const store = seededStore();
      const builder = new OrderBuilder(store);
      builder.tapHex(ARMY_HEX);

      builder.tapHex(FAR_HEX);

      const mode = builder.mode;
      if (mode.kind !== "dest") throw new Error("expected dest mode");
      expect(mode.goal).toBe(FAR_HEX);
      expect(mode.path.length).toBeGreaterThan(0);
      expect(mode.path[mode.path.length - 1]).toBe(FAR_HEX);
      // First hex of the route is adjacent to the army's hex.
      expect(neighborsOddR(ARMY_HEX, WIDTH, 140)).toContain(mode.path[0]);
    });

    it("re-tapping a different reachable hex re-routes to the new goal", () => {
      const store = seededStore();
      const builder = new OrderBuilder(store);
      builder.tapHex(ARMY_HEX);
      builder.tapHex(FAR_HEX);

      builder.tapHex(WEST_HEX); // adjacent to the army -> single-hex route

      expect(builder.mode).toEqual({ kind: "dest", armyId: 7, anchor: ARMY_HEX, goal: WEST_HEX, path: [WEST_HEX] });
    });

    it("tap on an enclosed (unreachable) hex fires onPathError with the failed hex and leaves goal unchanged", () => {
      const store = seededStore();
      const builder = new OrderBuilder(store);
      const errors: string[] = [];
      const failedHexes: number[] = [];
      builder.onPathError = (reason, hex) => {
        errors.push(reason);
        failedHexes.push(hex);
      };
      builder.tapHex(ARMY_HEX);

      builder.tapHex(ISLAND_HEX);

      expect(errors).toEqual(["unreachable"]);
      expect(failedHexes).toEqual([ISLAND_HEX]);
      expect(builder.mode).toEqual({ kind: "dest", armyId: 7, anchor: ARMY_HEX, goal: null, path: [] });
    });

    it("tap on a hex in an unloaded chunk fires onPathError('unloaded') with the failed hex and leaves goal unchanged", () => {
      const store = seededStore();
      const builder = new OrderBuilder(store);
      const errors: string[] = [];
      const failedHexes: number[] = [];
      builder.onPathError = (reason, hex) => {
        errors.push(reason);
        failedHexes.push(hex);
      };
      builder.tapHex(ARMY_HEX);
      builder.tapHex(WEST_HEX); // establish a prior successful route first

      builder.tapHex(UNLOADED_HEX);

      expect(errors).toEqual(["unloaded"]);
      expect(failedHexes).toEqual([UNLOADED_HEX]);
      expect(builder.mode).toEqual({ kind: "dest", armyId: 7, anchor: ARMY_HEX, goal: WEST_HEX, path: [WEST_HEX] });
    });

    it("weights routes by meta.terrainMoveCost: detours around a mountain on the straight line", () => {
      const store = new Store();
      store.setMeta(baseMeta());
      const buf = chunkBuffer(5, [
        { local: [5, 3], owner: 1 }, // armyHex
        { local: [7, 3], terrain: 4 } // mountain (cost 4) on the straight east route
      ]);
      store.putChunk(decodeChunk(buf));
      const builder = new OrderBuilder(store);
      builder.tapHex(ARMY_HEX);

      const goal = 3 * WIDTH + 8; // (8,3): 3 hexes due east, unique 3-step geodesic
      builder.tapHex(goal);

      const mode = builder.mode;
      if (mode.kind !== "dest") throw new Error("expected dest mode");
      // Straight line costs 1+4+1 = 6; a 4-step plains detour costs 4.
      expect(mode.path).not.toContain(3 * WIDTH + 7);
      expect(mode.path).toHaveLength(4);
      expect(mode.path[3]).toBe(goal);
    });

    it("undoWaypoint clears the routed goal/path but stays in dest mode", () => {
      const store = seededStore();
      const builder = new OrderBuilder(store);
      builder.tapHex(ARMY_HEX);
      builder.tapHex(WEST_HEX);

      builder.undoWaypoint();

      expect(builder.mode).toEqual({ kind: "dest", armyId: 7, anchor: ARMY_HEX, goal: null, path: [] });
    });
  });

  describe("path mode (manualPath toggle)", () => {
    it("taps on adjacent land hexes are appended in order", () => {
      const store = seededStore();
      const builder = new OrderBuilder(store);
      builder.manualPath = true;
      builder.tapHex(ARMY_HEX);

      builder.tapHex(WEST_HEX);
      expect(builder.mode).toEqual({ kind: "path", armyId: 7, hexes: [WEST_HEX] });

      // next waypoint must neighbor WEST_HEX (604 = (4,3)); its NW is (4,2) = 404.
      const nextHex = 2 * WIDTH + 4;
      builder.tapHex(nextHex);
      expect(builder.mode).toEqual({ kind: "path", armyId: 7, hexes: [WEST_HEX, nextHex] });
    });

    // Issue #498, the same silent-refusal shape as garrison mode: laying waypoints is a tap-driven
    // placement flow too, and its two refusals said nothing at all.
    it("tap on a WATER neighbor is refused out loud, not silently", () => {
      const store = seededStore();
      const builder = new OrderBuilder(store);
      const errors: { reason: string; hex: number }[] = [];
      builder.onPathError = (reason, hex) => errors.push({ reason, hex });
      builder.manualPath = true;
      builder.tapHex(ARMY_HEX);

      builder.tapHex(WATER_HEX);

      expect(errors).toEqual([{ reason: "water", hex: WATER_HEX }]);
      expect(builder.mode).toEqual({ kind: "path", armyId: 7, hexes: [] });
    });

    it("tap on a non-adjacent hex is refused out loud, not silently", () => {
      const store = seededStore();
      const builder = new OrderBuilder(store);
      const errors: { reason: string; hex: number }[] = [];
      builder.onPathError = (reason, hex) => errors.push({ reason, hex });
      builder.manualPath = true;
      builder.tapHex(ARMY_HEX);

      builder.tapHex(FAR_HEX);

      expect(errors).toEqual([{ reason: "not-adjacent", hex: FAR_HEX }]);
      expect(builder.mode).toEqual({ kind: "path", armyId: 7, hexes: [] });
    });

    it("tap on an adjacent hex in an unloaded chunk says the map is still loading", () => {
      // Army 9 sits at the last column of chunk (0,0); its E neighbor falls in
      // chunk (1,0), which is never loaded into this store.
      const store = seededStore();
      const edgeHex = 3 * WIDTH + 63; // (63,3), still chunk (0,0)
      const unloadedNeighbor = 3 * WIDTH + 64; // (64,3), chunk (1,0) - unloaded
      store.state.meta!.me!.armies.push({ id: 9, hex: edgeHex, strength: 50, path: [] });
      const builder = new OrderBuilder(store);
      const errors: { reason: string; hex: number }[] = [];
      builder.onPathError = (reason, hex) => errors.push({ reason, hex });
      builder.manualPath = true;

      builder.tapHex(edgeHex);
      builder.tapHex(unloadedNeighbor);

      // Not "water" and not "that isn't adjacent": the hex may be perfectly walkable, the client
      // just cannot know yet, and telling the player the wrong reason is worse than the silence.
      expect(errors).toEqual([{ reason: "unloaded", hex: unloadedNeighbor }]);
      expect(builder.mode).toEqual({ kind: "path", armyId: 9, hexes: [] });
    });

    it("undoWaypoint pops the last hex", () => {
      const store = seededStore();
      const builder = new OrderBuilder(store);
      builder.manualPath = true;
      builder.tapHex(ARMY_HEX);
      builder.tapHex(WEST_HEX);
      const nextHex = 2 * WIDTH + 4;
      builder.tapHex(nextHex);

      builder.undoWaypoint();

      expect(builder.mode).toEqual({ kind: "path", armyId: 7, hexes: [WEST_HEX] });
    });
  });

  it("undoWaypoint outside dest/path mode is a no-op", () => {
    const store = seededStore();
    const builder = new OrderBuilder(store);

    builder.undoWaypoint();

    expect(builder.mode).toEqual({ kind: "idle" });
  });

  describe("confirm (queues then immediately submits)", () => {
    it("dest mode: queues the routed move, submits the full set, and returns to idle", async () => {
      const store = seededStore();
      const builder = new OrderBuilder(store);
      const spy = vi.spyOn(net, "submitOrders").mockResolvedValue({ queuedForTick: 6 });
      builder.tapHex(ARMY_HEX);
      builder.tapHex(WEST_HEX);
      const moveOrder = { type: "move" as const, armyId: 7, path: [WEST_HEX] };

      const sendStates: string[] = [];
      builder.onSendStateChange = () => sendStates.push(builder.sendState);

      await builder.confirm();

      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy).toHaveBeenCalledWith([moveOrder]);
      expect(store.state.pendingOrders).toEqual([]);
      expect(store.state.submittedOrders).toEqual([moveOrder]);
      expect(sendStates).toEqual(["sending", "idle"]);
      expect(builder.sendState).toBe("idle");
      expect(builder.mode).toEqual({ kind: "idle" });
      expect(store.state.selection).toBeNull();
    });

    it("path mode (manualPath): queues the manual move, submits the full set, and returns to idle", async () => {
      const store = seededStore();
      const builder = new OrderBuilder(store);
      builder.manualPath = true;
      const spy = vi.spyOn(net, "submitOrders").mockResolvedValue({ queuedForTick: 6 });
      builder.tapHex(ARMY_HEX);
      builder.tapHex(WEST_HEX);

      await builder.confirm();

      expect(spy).toHaveBeenCalledWith([{ type: "move", armyId: 7, path: [WEST_HEX] }]);
      expect(store.state.submittedOrders).toEqual([{ type: "move", armyId: 7, path: [WEST_HEX] }]);
      expect(builder.mode).toEqual({ kind: "idle" });
    });

    it("with no route/waypoints: queues nothing, submits nothing, and returns to idle", async () => {
      const store = seededStore();
      const builder = new OrderBuilder(store);
      const spy = vi.spyOn(net, "submitOrders");
      builder.tapHex(ARMY_HEX); // dest mode, no goal tapped yet

      await builder.confirm();

      expect(spy).not.toHaveBeenCalled();
      expect(store.state.pendingOrders).toEqual([]);
      expect(builder.mode).toEqual({ kind: "idle" });
      expect(builder.sendState).toBe("idle");
    });

    it("outside dest/path mode is a no-op", async () => {
      const store = seededStore();
      const builder = new OrderBuilder(store);
      const spy = vi.spyOn(net, "submitOrders");

      await builder.confirm();

      expect(spy).not.toHaveBeenCalled();
      expect(store.state.pendingOrders).toEqual([]);
      expect(builder.mode).toEqual({ kind: "idle" });
    });

    it("a submit that never answers reaches 'failed' rather than hanging in 'sending' (issue #847)", async () => {
      // The playtest's own case (#846 obs 1): an order queued in a tunnel. `fetch` need not
      // reject when the connection drops, so without the request layer's timeout this promise
      // never settles, `doSend`'s catch never runs, and the row sits in "sending…" for good with
      // no Retry to press. The net layer gives up; this is the state that reaches the player.
      const store = seededStore();
      const builder = new OrderBuilder(store);
      vi.spyOn(net, "submitOrders").mockRejectedValueOnce(
        new net.RequestError("Request to /orders timed out", 0)
      );
      builder.tapHex(ARMY_HEX);
      builder.tapHex(WEST_HEX);

      await builder.confirm();

      expect(builder.sendState).toBe("failed");
      // And the order is still there to retry — nothing was thrown away by giving up.
      expect(store.state.pendingOrders).toEqual([{ type: "move", armyId: 7, path: [WEST_HEX] }]);
    });

    it("a failing submit sets sendState 'failed' and keeps the order queued; retry flushes it once healed", async () => {
      const store = seededStore();
      const builder = new OrderBuilder(store);
      vi.spyOn(net, "submitOrders").mockRejectedValueOnce(new Error("network down"));
      builder.tapHex(ARMY_HEX);
      builder.tapHex(WEST_HEX);
      const moveOrder = { type: "move" as const, armyId: 7, path: [WEST_HEX] };

      await builder.confirm();

      expect(builder.sendState).toBe("failed");
      expect(store.state.pendingOrders).toEqual([moveOrder]);
      expect(store.state.submittedOrders).toEqual([]);

      const spy = vi.spyOn(net, "submitOrders").mockResolvedValueOnce({ queuedForTick: 6 });
      await builder.retry();

      expect(spy).toHaveBeenCalledWith([moveOrder]);
      expect(builder.sendState).toBe("idle");
      expect(store.state.pendingOrders).toEqual([]);
      expect(store.state.submittedOrders).toEqual([moveOrder]);
    });

    it("re-anchors a stale dest route if a tick moved the army since it was computed", async () => {
      const store = seededStore();
      const builder = new OrderBuilder(store);
      const spy = vi.spyOn(net, "submitOrders").mockResolvedValue({ queuedForTick: 6 });

      builder.tapHex(ARMY_HEX); // anchor = ARMY_HEX
      builder.tapHex(FAR_HEX); // routes from ARMY_HEX to FAR_HEX
      const routed = builder.mode;
      if (routed.kind !== "dest") throw new Error("expected dest mode");
      expect(routed.path.length).toBeGreaterThan(0);

      // Simulate a tick landing: the army moved from ARMY_HEX to WEST_HEX (adjacent) without the
      // player re-tapping a destination.
      store.state.meta!.me!.armies[0].hex = WEST_HEX;

      await builder.confirm();

      expect(spy).toHaveBeenCalledTimes(1);
      const posted = spy.mock.calls[0][0] as { type: "move"; armyId: number; path: number[] }[];
      expect(posted).toHaveLength(1);
      expect(posted[0].armyId).toBe(7);
      // The re-routed path must start adjacent to the army's NEW hex (WEST_HEX), not the stale
      // ARMY_HEX it was originally computed from.
      expect(neighborsOddR(WEST_HEX, WIDTH, 140)).toContain(posted[0].path[0]);
      expect(posted[0].path[posted[0].path.length - 1]).toBe(FAR_HEX);
      expect(store.state.submittedOrders).toEqual(posted);
      expect(builder.mode).toEqual({ kind: "idle" });
    });

    it("when the re-anchor recompute fails, fires onPathError, stays in dest mode, and queues/sends nothing", async () => {
      const store = seededStore();
      const builder = new OrderBuilder(store);
      const spy = vi.spyOn(net, "submitOrders");
      const errors: string[] = [];
      const failedHexes: number[] = [];
      builder.onPathError = (reason, hex) => {
        errors.push(reason);
        failedHexes.push(hex);
      };

      builder.tapHex(ARMY_HEX); // anchor = ARMY_HEX
      builder.tapHex(WEST_HEX); // goal = WEST_HEX, path = [WEST_HEX]
      const beforeConfirm = builder.mode;

      // Simulate a tick landing that stranded the army on the water-ringed island — no route out
      // exists from its new position, regardless of goal.
      store.state.meta!.me!.armies[0].hex = ISLAND_HEX;

      await builder.confirm();

      expect(errors).toEqual(["unreachable"]);
      expect(failedHexes).toEqual([WEST_HEX]); // the goal it tried (and failed) to re-route to
      expect(spy).not.toHaveBeenCalled();
      expect(store.state.pendingOrders).toEqual([]);
      expect(builder.mode).toEqual(beforeConfirm); // left exactly as it was, still dest mode
    });

    it("rapid double-confirm of the same move only queues/submits it once", async () => {
      const store = seededStore();
      const builder = new OrderBuilder(store);
      const spy = vi.spyOn(net, "submitOrders").mockResolvedValue({ queuedForTick: 6 });
      builder.tapHex(ARMY_HEX);
      builder.tapHex(WEST_HEX);
      const moveOrder = { type: "move" as const, armyId: 7, path: [WEST_HEX] };

      // The first call's mode->idle transition happens synchronously (before any await), so a
      // second call issued right after synchronously sees idle mode and is a no-op — but pin it
      // as a regression test in case that ordering ever shifts.
      const p1 = builder.confirm();
      const p2 = builder.confirm();
      await Promise.all([p1, p2]);

      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy).toHaveBeenCalledWith([moveOrder]);
      expect(store.state.submittedOrders).toEqual([moveOrder]);
    });

    it("two concurrent send-triggering actions never double-count a shared order: exactly one of each in submittedOrders, second POST body contains both", async () => {
      const store = seededStore();
      const builder = new OrderBuilder(store);
      let resolveFirst!: (r: { queuedForTick: number }) => void;
      const spy = vi
        .spyOn(net, "submitOrders")
        .mockImplementationOnce(() => new Promise((resolve) => (resolveFirst = resolve)))
        .mockResolvedValueOnce({ queuedForTick: 7 });
      serverEchoesLastPost(spy);

      builder.recruit(100);
      // Let the first link actually start (call submitOrders) before queuing the second order, so
      // its submit() snapshot captures only the first order — the exact interleaving that used to
      // let two overlapping sends each snapshot the same pendingOrders entry and double-count it.
      await flush();
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy).toHaveBeenNthCalledWith(1, [{ type: "recruit", strength: 100 }]);

      builder.recruit(200); // queued while the first send is still in flight

      resolveFirst({ queuedForTick: 6 });
      await flush();

      expect(spy).toHaveBeenCalledTimes(2);
      expect(spy).toHaveBeenNthCalledWith(2, [
        { type: "recruit", strength: 100 },
        { type: "recruit", strength: 200 }
      ]);
      expect(store.state.submittedOrders).toEqual([
        { type: "recruit", strength: 100 },
        { type: "recruit", strength: 200 }
      ]);
      expect(store.state.pendingOrders).toEqual([]);
    });
  });

  it("cancel discards the in-progress route without queuing anything, and deselects the army", () => {
    const store = seededStore();
    const builder = new OrderBuilder(store);
    builder.tapHex(ARMY_HEX);
    builder.tapHex(WEST_HEX);
    expect(store.state.selection).toEqual({ kind: "army", id: 7 });

    builder.cancel();

    expect(builder.mode).toEqual({ kind: "idle" });
    expect(store.state.pendingOrders).toEqual([]);
    expect(store.state.selection).toBeNull();
  });

  it("beginGarrison + tap an owned hex queues a garrison order, auto-submits, and returns to idle", async () => {
    const store = seededStore();
    const builder = new OrderBuilder(store);
    const spy = vi.spyOn(net, "submitOrders").mockResolvedValue({ queuedForTick: 6 });

    builder.beginGarrison();
    expect(builder.mode).toEqual({ kind: "garrison" });

    builder.tapHex(WEST_HEX); // owner 1, mine
    expect(builder.mode).toEqual({ kind: "idle" });
    await flush();

    expect(spy).toHaveBeenCalledWith([{ type: "garrison", hex: WEST_HEX, strength: 50 }]);
    expect(store.state.submittedOrders).toEqual([{ type: "garrison", hex: WEST_HEX, strength: 50 }]);
    expect(builder.sendState).toBe("idle");
  });

  // Issue #498: "ignored" WAS the defect — the standing instruction ("tap one of your hexes") is
  // right, so a tap that does nothing and says nothing leaves the player unable to tell a refused
  // tap from a missed one. Nothing is queued and the mode still stays, as before; what is new is
  // that the refusal is announced through the same onPathError seam dest-mode already uses.
  it("garrison mode: tap an enemy-owned hex is refused out loud, not silently", () => {
    const store = seededStore();
    const builder = new OrderBuilder(store);
    const errors: { reason: string; hex: number }[] = [];
    builder.onPathError = (reason, hex) => errors.push({ reason, hex });
    builder.beginGarrison();

    builder.tapHex(ENEMY_HEX);

    expect(errors).toEqual([{ reason: "not-yours", hex: ENEMY_HEX }]);
    expect(store.state.pendingOrders).toEqual([]);
    expect(builder.mode).toEqual({ kind: "garrison" });
  });

  it("garrison mode: tap a neutral (unowned) hex is refused out loud, not silently", () => {
    const store = seededStore();
    const builder = new OrderBuilder(store);
    const errors: { reason: string; hex: number }[] = [];
    builder.onPathError = (reason, hex) => errors.push({ reason, hex });
    builder.beginGarrison();

    builder.tapHex(EAST_HEX); // owner 0

    expect(errors).toEqual([{ reason: "not-yours", hex: EAST_HEX }]);
    expect(store.state.pendingOrders).toEqual([]);
    expect(builder.mode).toEqual({ kind: "garrison" });
  });

  it("garrison mode: a VALID tap still says nothing through the error seam", () => {
    const store = seededStore();
    const builder = new OrderBuilder(store);
    vi.spyOn(net, "submitOrders").mockResolvedValue({ queuedForTick: 6 });
    const errors: unknown[] = [];
    const placed: number[] = [];
    builder.onPathError = (reason, hex) => errors.push({ reason, hex });
    builder.onGarrisonPlaced = (hex) => placed.push(hex);
    builder.beginGarrison();

    builder.tapHex(WEST_HEX); // owner 1, mine

    expect(errors).toEqual([]);
    expect(placed).toEqual([WEST_HEX]);
  });

  it("recruit queues a recruit order immediately without changing mode, then auto-submits", async () => {
    const store = seededStore();
    const builder = new OrderBuilder(store);
    const spy = vi.spyOn(net, "submitOrders").mockResolvedValue({ queuedForTick: 6 });

    builder.recruit(100);

    expect(store.state.pendingOrders).toEqual([{ type: "recruit", strength: 100 }]);
    expect(builder.mode).toEqual({ kind: "idle" });
    await flush();

    expect(spy).toHaveBeenCalledWith([{ type: "recruit", strength: 100 }]);
    expect(store.state.submittedOrders).toEqual([{ type: "recruit", strength: 100 }]);
  });

  it("disbandArmy queues a disband_army order immediately without changing mode, then auto-submits", async () => {
    const store = seededStore();
    const builder = new OrderBuilder(store);
    const spy = vi.spyOn(net, "submitOrders").mockResolvedValue({ queuedForTick: 6 });

    builder.disbandArmy(7);

    expect(store.state.pendingOrders).toEqual([{ type: "disband_army", armyId: 7 }]);
    expect(builder.mode).toEqual({ kind: "idle" });
    await flush();

    expect(spy).toHaveBeenCalledWith([{ type: "disband_army", armyId: 7 }]);
    expect(store.state.submittedOrders).toEqual([{ type: "disband_army", armyId: 7 }]);
  });

  it("disbandGarrison queues a disband_garrison order immediately without changing mode, then auto-submits", async () => {
    const store = seededStore();
    const builder = new OrderBuilder(store);
    const spy = vi.spyOn(net, "submitOrders").mockResolvedValue({ queuedForTick: 6 });

    builder.disbandGarrison(42);

    expect(store.state.pendingOrders).toEqual([{ type: "disband_garrison", garrisonId: 42 }]);
    expect(builder.mode).toEqual({ kind: "idle" });
    await flush();

    expect(spy).toHaveBeenCalledWith([{ type: "disband_garrison", garrisonId: 42 }]);
    expect(store.state.submittedOrders).toEqual([{ type: "disband_garrison", garrisonId: 42 }]);
  });

  it("onModeChange fires when mode transitions but not on recruit", () => {
    const store = seededStore();
    const builder = new OrderBuilder(store);
    vi.spyOn(net, "submitOrders").mockResolvedValue({ queuedForTick: 6 });
    let calls = 0;
    builder.onModeChange = () => {
      calls++;
    };

    builder.tapHex(ARMY_HEX); // idle -> dest
    expect(calls).toBe(1);

    builder.recruit(50); // no mode change
    expect(calls).toBe(1);

    builder.cancel(); // dest -> idle
    expect(calls).toBe(2);
  });

  describe("submit", () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it("submits pending orders then clears them on success", async () => {
      const store = seededStore();
      const builder = new OrderBuilder(store);
      // Queued directly via the store, not builder.recruit (which now auto-submits itself): this
      // block tests submit() as a standalone method, decoupled from OrderBuilder's queue-then-send
      // actions — see the "confirm"/recruit/disband tests above for the auto-submit behavior.
      store.queueOrder({ type: "recruit", strength: 100 });
      const spy = vi.spyOn(net, "submitOrders").mockResolvedValue({ queuedForTick: 6 });

      await builder.submit();

      expect(spy).toHaveBeenCalledWith([{ type: "recruit", strength: 100 }]);
      expect(store.state.pendingOrders).toEqual([]);
    });

    it("keeps pending orders queued when submission fails", async () => {
      const store = seededStore();
      const builder = new OrderBuilder(store);
      store.queueOrder({ type: "recruit", strength: 100 });
      vi.spyOn(net, "submitOrders").mockRejectedValue(new Error("network down"));

      await expect(builder.submit()).rejects.toThrow("network down");

      expect(store.state.pendingOrders).toEqual([{ type: "recruit", strength: 100 }]);
    });

    it("orders queued while a submit is in flight are not sent and are not dropped", async () => {
      const store = seededStore();
      const builder = new OrderBuilder(store);
      const orderA = { type: "recruit" as const, strength: 100 };
      const orderB = { type: "recruit" as const, strength: 200 };
      store.queueOrder(orderA);

      let resolveSubmit!: (r: { queuedForTick: number }) => void;
      const spy = vi.spyOn(net, "submitOrders").mockImplementation(
        () =>
          new Promise((resolve) => {
            resolveSubmit = resolve;
          })
      );

      const submitPromise = builder.submit();
      // Queued mid-flight, after the snapshot for this submit was already taken (submit() takes
      // it synchronously, before it awaits anything).
      store.queueOrder(orderB);

      // submit() reconciles against GET /orders first (#606), so let that settle before the POST
      // it guards can be resolved.
      await flush();
      resolveSubmit({ queuedForTick: 7 });
      await submitPromise;

      expect(spy).toHaveBeenCalledWith([orderA]);
      expect(store.state.pendingOrders).toEqual([orderB]);
    });

    it("failure path leaves both the sent snapshot and anything queued mid-flight intact", async () => {
      const store = seededStore();
      const builder = new OrderBuilder(store);
      const orderA = { type: "recruit" as const, strength: 100 };
      const orderB = { type: "recruit" as const, strength: 200 };
      store.queueOrder(orderA);

      let rejectSubmit!: (err: Error) => void;
      vi.spyOn(net, "submitOrders").mockImplementation(
        () =>
          new Promise((_resolve, reject) => {
            rejectSubmit = reject;
          })
      );

      const submitPromise = builder.submit();
      store.queueOrder(orderB);

      await flush(); // the reconcile GET runs before the POST (#606)
      rejectSubmit(new Error("network down"));
      await expect(submitPromise).rejects.toThrow("network down");

      expect(store.state.pendingOrders).toEqual([orderA, orderB]);
    });

    it("a second submit before the tick posts BOTH the earlier-submitted and newly-queued orders (server REPLACE semantics)", async () => {
      // Regression pin for the PR #69 finding: POST /orders replaces the
      // empire's entire pending list server-side. If the client only sent
      // this round's snapshot, an order submitted in an earlier round (not
      // yet consumed by a tick) would be silently replaced away and never
      // execute.
      const store = seededStore();
      const builder = new OrderBuilder(store);
      const spy = vi.spyOn(net, "submitOrders").mockResolvedValue({ queuedForTick: 6 });
      serverEchoesLastPost(spy);

      // Queued directly via the store (not builder.confirm/recruit, which now auto-submit
      // themselves): this test is specifically pinning submit()'s own REPLACE-safe resend
      // behavior across two independent calls, so it drives pendingOrders by hand.
      const moveOrder = { type: "move" as const, armyId: 7, path: [WEST_HEX] };
      store.queueOrder(moveOrder);

      await builder.submit();
      expect(spy).toHaveBeenNthCalledWith(1, [moveOrder]);
      expect(store.state.pendingOrders).toEqual([]);
      expect(store.state.submittedOrders).toEqual([moveOrder]);

      // Before any tick lands, queue and submit a second order.
      const recruitOrder = { type: "recruit" as const, strength: 100 };
      store.queueOrder(recruitOrder);

      await builder.submit();

      expect(spy).toHaveBeenNthCalledWith(2, [moveOrder, recruitOrder]);
      expect(store.state.pendingOrders).toEqual([]);
      expect(store.state.submittedOrders).toEqual([moveOrder, recruitOrder]);
    });

    it("failure on a second submit leaves the earlier submittedOrders and the newly-queued pendingOrders intact", async () => {
      const store = seededStore();
      const builder = new OrderBuilder(store);
      const firstPost = vi.spyOn(net, "submitOrders").mockResolvedValueOnce({ queuedForTick: 6 });
      serverEchoesLastPost(firstPost);

      // Queued directly via the store — see the previous test's comment on why.
      const firstOrder = { type: "recruit" as const, strength: 100 };
      store.queueOrder(firstOrder);
      await builder.submit();
      expect(store.state.submittedOrders).toEqual([firstOrder]);

      vi.spyOn(net, "submitOrders").mockRejectedValueOnce(new Error("network down"));
      const secondOrder = { type: "recruit" as const, strength: 200 };
      store.queueOrder(secondOrder);

      await expect(builder.submit()).rejects.toThrow("network down");

      expect(store.state.submittedOrders).toEqual([firstOrder]);
      expect(store.state.pendingOrders).toEqual([secondOrder]);
    });
  });
});

describe("cancelOrder", () => {
  it("cancelOrder during an in-flight send still removes the order from the final POST", async () => {
    const store = seededStore();
    const builder = new OrderBuilder(store);

    // A POST whose resolution we control, so the cancel provably lands mid-flight.
    let releaseFirstPost!: (v: { queuedForTick: number }) => void;
    const firstPost = new Promise<{ queuedForTick: number }>((resolve) => {
      releaseFirstPost = resolve;
    });
    const spy = vi
      .spyOn(net, "submitOrders")
      .mockImplementationOnce(() => firstPost)
      .mockResolvedValue({ queuedForTick: 7 });

    // 1. recruit() queues an order and fires a send, which now hangs on firstPost.
    builder.recruit(100);
    await flush();
    expect(spy).toHaveBeenCalledTimes(1);
    const a = store.state.pendingOrders[0];
    expect(a).toBeDefined();

    // 2. Cancel it while that POST is still in flight.
    const cancel = builder.cancelOrder(a);

    // 3. Release the first POST. Its markSubmitted now appends the whole snapshot — including a —
    //    into submittedOrders. A cancel that removed BEFORE this point is silently undone here;
    //    that resurrection is the race this test exists for.
    releaseFirstPost({ queuedForTick: 6 });
    await cancel;
    await flush();

    // 4. `a` is gone from both lists, and the re-POST does not carry it.
    expect(store.state.pendingOrders).not.toContain(a);
    expect(store.state.submittedOrders).not.toContain(a);
    const lastPayload = spy.mock.calls[spy.mock.calls.length - 1][0];
    expect(lastPayload).not.toContain(a);
  });
});

describe("selectArmyForMove", () => {
  it("enters dest mode for an owned army and ignores unknown ids", () => {
    const store = seededStore();
    const builder = new OrderBuilder(store);
    builder.selectArmyForMove(7);
    expect(store.state.selection).toEqual({ kind: "army", id: 7 });
    expect(builder.mode).toEqual({ kind: "dest", armyId: 7, anchor: ARMY_HEX, goal: null, path: [] });
    builder.cancel();
    builder.selectArmyForMove(999);
    expect(builder.mode).toEqual({ kind: "idle" });
  });

  it("honours the manualPath toggle, same as tapping the army's marker", () => {
    const store = seededStore();
    const builder = new OrderBuilder(store);
    builder.manualPath = true;
    builder.selectArmyForMove(7);
    expect(builder.mode).toEqual({ kind: "path", armyId: 7, hexes: [] });
  });
});

describe("dest-mode taps are never silent (issue #218)", () => {
  /** Every own army id in the seeded meta, plus every land hex reachable in the fixture. */
  it("a dest-mode tap on routable land either routes or explains — never nothing", () => {
    const store = seededStore();
    const builder = new OrderBuilder(store);
    const errors: { reason: string; hex: number }[] = [];
    builder.onPathError = (reason, hex) => errors.push({ reason, hex });

    builder.selectArmyForMove(7);
    expect(builder.mode.kind).toBe("dest");

    for (const target of [WEST_HEX, EAST_HEX, FAR_HEX, ISLAND_HEX, WATER_HEX]) {
      errors.length = 0;
      builder.selectArmyForMove(7); // back to a clean dest mode with no goal
      const before = JSON.stringify(builder.mode);

      builder.tapHex(target);

      const routed = builder.mode.kind === "dest" && builder.mode.goal === target;
      const explained = errors.length > 0;
      const changed = JSON.stringify(builder.mode) !== before;
      expect(
        routed || explained,
        `tap on ${target} produced neither a route nor an error (mode changed: ${changed})`
      ).toBe(true);
    }
  });

  it("a dest-mode tap is silent ONLY when the mode is not dest — the state, not the target", () => {
    // The discriminator #218 asks for. tapDest's own two early returns are the only silent paths,
    // and both are about STATE (wrong mode, unresolvable army), never about which hex was tapped.
    const store = seededStore();
    const builder = new OrderBuilder(store);
    const errors: unknown[] = [];
    builder.onPathError = (reason, hex) => errors.push({ reason, hex });

    // Idle: a land tap on empty ground is silent by design — it clears the selection.
    expect(builder.mode).toEqual({ kind: "idle" });
    builder.tapHex(EAST_HEX);
    expect(errors).toEqual([]);
    expect(builder.mode).toEqual({ kind: "idle" });

    // Dest: the same tap on the same hex is loud.
    builder.selectArmyForMove(7);
    builder.tapHex(EAST_HEX);
    expect(builder.mode.kind === "dest" && builder.mode.goal === EAST_HEX).toBe(true);
  });
});

describe("garrison-mode tap refusal (issue #184)", () => {
  it("tap on a hex that already has a garrison refuses at tap time instead of queueing", () => {
    const store = seededStore();
    const meta = store.state.meta!;
    store.setMeta({
      ...meta,
      me: { ...meta.me!, garrisons: [{ id: 4, hex: WEST_HEX, strength: 50 }] }
    });
    const builder = new OrderBuilder(store);
    const errors: { reason: string; hex: number }[] = [];
    builder.onPathError = (reason, hex) => errors.push({ reason, hex });
    builder.beginGarrison();

    builder.tapHex(WEST_HEX);

    // Nothing queued, nothing submitted — the order was certain to die at the tick.
    expect(store.state.pendingOrders).toEqual([]);
    expect(store.state.submittedOrders).toEqual([]);
    // Same treatment as a failed dest-mode tap: the mode stays, the hint explains.
    expect(builder.mode).toEqual({ kind: "garrison" });
    expect(errors).toEqual([{ reason: "occupied", hex: WEST_HEX }]);
  });

  it("tap on an own garrison-free hex still queues exactly as before", async () => {
    const store = seededStore();
    const builder = new OrderBuilder(store);
    const spy = vi.spyOn(net, "submitOrders").mockResolvedValue({ queuedForTick: 6 });
    const errors: unknown[] = [];
    builder.onPathError = (reason, hex) => errors.push({ reason, hex });
    builder.beginGarrison();

    builder.tapHex(WEST_HEX);
    await flush();

    expect(errors).toEqual([]);
    expect(spy).toHaveBeenCalledWith([{ type: "garrison", hex: WEST_HEX, strength: 50 }]);
  });
  it("tap on an own hex carrying an ENEMY garrison refuses too — the sim rejects any garrison", () => {
    // The sim's predicate is `s.garrisons.any { it.hex == order.hex }`, whoever owns it — and an
    // enemy garrison on a hex you own is reachable (EmissionPass flips ownership on pressure
    // without removing the garrison standing there). Own-only checking recreates the defect.
    const store = seededStore();
    const meta = store.state.meta!;
    store.setMeta({
      ...meta,
      forces: meta.forces.map((f) =>
        f.empireId === 2 ? { ...f, garrisons: [{ id: 9, hex: WEST_HEX, strength: 12 }] } : f
      )
    });
    const builder = new OrderBuilder(store);
    const errors: { reason: string; hex: number }[] = [];
    builder.onPathError = (reason, hex) => errors.push({ reason, hex });
    builder.beginGarrison();

    builder.tapHex(WEST_HEX);

    expect(store.state.pendingOrders).toEqual([]);
    expect(errors).toEqual([{ reason: "occupied", hex: WEST_HEX }]);
  });
});

describe("two-session order preservation (issue #194)", () => {
  it("a submit after seeding carries the seeded orders plus the new one", async () => {
    // The regression that matters: session A's confirmed move is on the server; session B boots,
    // seeds it, then recruits. POST /orders REPLACES the whole set server-side, so B's body must
    // contain BOTH — before this fix it sent only the recruit and silently wiped A's move.
    const store = seededStore();
    const sessionAMove: OrderDto = { type: "move", armyId: 7, path: [ARMY_HEX + 1] };
    store.seedSubmittedOrders([sessionAMove]);
    const builder = new OrderBuilder(store);
    const spy = vi.spyOn(net, "submitOrders").mockResolvedValue({ queuedForTick: 6 });
    serverEchoesLastPost(spy, [sessionAMove]); // the server is holding A's move, hence the seed

    builder.recruit(100);
    await flush();

    expect(spy).toHaveBeenCalledWith([sessionAMove, { type: "recruit", strength: 100 }]);
  });
});

describe("disband/move conflict is refused at queue time (issue #285)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("disband on an army with a queued move is refused with a hint, queueing nothing", async () => {
    const store = seededStore();
    const builder = new OrderBuilder(store);
    vi.spyOn(net, "submitOrders").mockResolvedValue({ queuedForTick: 6 });
    const errors: { reason: string; hex: number }[] = [];
    builder.onPathError = (reason, hex) => errors.push({ reason, hex });
    builder.selectArmyForMove(7);
    builder.tapHex(WEST_HEX);
    await builder.confirm();
    await flush();
    const before = [...store.state.submittedOrders];

    builder.disbandArmy(7);
    await flush();

    // Two incompatible intents must not resolve silently (issue #285): the second is refused
    // through the same hint channel the #184 garrison refusal uses, at the army's hex.
    expect(errors).toEqual([{ reason: "move-queued", hex: ARMY_HEX }]);
    expect(store.state.pendingOrders).toEqual([]);
    expect(store.state.submittedOrders).toEqual(before);
  });

  it("confirming a move for an army set to disband is refused with a hint, mode kept visible", async () => {
    const store = seededStore();
    const builder = new OrderBuilder(store);
    vi.spyOn(net, "submitOrders").mockResolvedValue({ queuedForTick: 6 });
    const errors: { reason: string; hex: number }[] = [];
    builder.onPathError = (reason, hex) => errors.push({ reason, hex });
    builder.disbandArmy(7);
    await flush();

    builder.selectArmyForMove(7);
    builder.tapHex(WEST_HEX);
    await builder.confirm();
    await flush();

    expect(errors.some((e) => e.reason === "disband-queued")).toBe(true);
    const moves = [...store.state.pendingOrders, ...store.state.submittedOrders].filter((o) => o.type === "move");
    expect(moves).toEqual([]);
    expect(builder.mode.kind).toBe("dest"); // the refused attempt stays visible, like a failed re-anchor
  });

  it("a double-clicked disband still collapses to one row end to end", async () => {
    const store = seededStore();
    const builder = new OrderBuilder(store);
    const spy = vi.spyOn(net, "submitOrders").mockResolvedValue({ queuedForTick: 6 });
    serverEchoesLastPost(spy); // the second disband's send reconciles against the first's POST

    builder.disbandArmy(7);
    builder.disbandArmy(7);
    await flush();

    const all = [...store.state.pendingOrders, ...store.state.submittedOrders];
    expect(all.filter((o) => o.type === "disband_army")).toHaveLength(1);
  });
});

describe("the Manual path toggle governs the CURRENT move, not just the next one (issue #497)", () => {
  // Playtest #496 obs 1: toggling after an army is selected lit the button (aria-pressed=true,
  // .active) while the move being built stayed an auto-route — the same lit button meant two
  // different things depending on the order of operations, with nothing on screen to tell them
  // apart. The mode is what the taps actually consult, so the toggle has to move it.

  it("switches an in-progress dest move to path mode, so the next tap is a waypoint", () => {
    const store = seededStore();
    const builder = new OrderBuilder(store);
    builder.selectArmyForMove(7);
    expect(builder.mode.kind).toBe("dest");

    builder.manualPath = true;

    expect(builder.mode).toEqual({ kind: "path", armyId: 7, hexes: [] });
    // The tap that used to auto-route across the map now only takes an adjacent step.
    builder.tapHex(FAR_HEX);
    expect(builder.mode).toEqual({ kind: "path", armyId: 7, hexes: [] });
    builder.tapHex(WEST_HEX);
    expect(builder.mode).toEqual({ kind: "path", armyId: 7, hexes: [WEST_HEX] });
  });

  it("switches an in-progress manual path back to dest mode, so the next tap routes", () => {
    const store = seededStore();
    const builder = new OrderBuilder(store);
    builder.manualPath = true;
    builder.selectArmyForMove(7);
    expect(builder.mode.kind).toBe("path");

    builder.manualPath = false;

    expect(builder.mode.kind).toBe("dest");
    builder.tapHex(FAR_HEX);
    expect(builder.mode.kind).toBe("dest");
    expect((builder.mode as { goal: number }).goal).toBe(FAR_HEX);
  });

  it("keeps the route already planned — a toggle re-reads the gesture, it does not discard work", () => {
    const store = seededStore();
    const builder = new OrderBuilder(store);
    builder.selectArmyForMove(7);
    builder.tapHex(FAR_HEX);
    const routed = (builder.mode as { path: number[] }).path;
    expect(routed.length).toBeGreaterThan(1);

    builder.manualPath = true;

    // A findPath route is a chain of adjacent steps from the army — exactly what path mode holds.
    expect(builder.mode).toEqual({ kind: "path", armyId: 7, hexes: routed });
    builder.manualPath = false;
    expect(builder.mode).toEqual({
      kind: "dest",
      armyId: 7,
      anchor: ARMY_HEX,
      goal: routed[routed.length - 1],
      path: routed
    });
  });

  it("tells the UI, so the hint and the overlay cannot lag the button", () => {
    const store = seededStore();
    const builder = new OrderBuilder(store);
    let changes = 0;
    builder.selectArmyForMove(7);
    builder.onModeChange = () => changes++;

    builder.manualPath = true;
    expect(changes).toBe(1);
    builder.manualPath = false;
    expect(changes).toBe(2);
    // Setting it to the value it already has changes nothing and says nothing.
    builder.manualPath = false;
    expect(changes).toBe(2);
  });

  it("leaves idle and garrison modes alone — there is no move to re-read", () => {
    const store = seededStore();
    const builder = new OrderBuilder(store);
    builder.manualPath = true;
    expect(builder.mode).toEqual({ kind: "idle" });

    builder.beginGarrison();
    builder.manualPath = false;
    expect(builder.mode).toEqual({ kind: "garrison" });
  });
});

describe("tapping a foreign force reports it instead of falling silent (issue #503)", () => {
  // The tap path used to end at `store.select(null)` for anything that was not mine: an enemy
  // marker produced no selection, no panel, no tooltip — nothing at all (playtest #499 obs 1).
  const ENEMY_ARMY_HEX = ENEMY_HEX;

  const storeWithEnemyAt = (hex: number): Store => {
    const store = seededStore();
    const meta = store.state.meta!;
    store.setMeta({
      ...meta,
      forces: [
        { empireId: 1, armies: [{ id: 7, hex: ARMY_HEX, strength: 100 }], garrisons: [] },
        { empireId: 2, armies: [{ id: 3, hex, strength: 67 }], garrisons: [] }
      ]
    });
    return store;
  };

  it("hands the UI the hex, so the bar can word what stands there", () => {
    const store = storeWithEnemyAt(ENEMY_ARMY_HEX);
    const builder = new OrderBuilder(store);
    const seen: number[] = [];
    builder.onForceInspect = (hex) => seen.push(hex);

    builder.tapHex(ENEMY_ARMY_HEX);

    expect(seen).toEqual([ENEMY_ARMY_HEX]);
    // Read-only: it is not mine to command, so nothing is selected and no mode is entered.
    expect(builder.mode).toEqual({ kind: "idle" });
    expect(store.state.selection).toBeNull();
  });

  it("says nothing for empty ground, and still clears the selection there", () => {
    const store = storeWithEnemyAt(ENEMY_ARMY_HEX);
    const builder = new OrderBuilder(store);
    const seen: number[] = [];
    builder.onForceInspect = (hex) => seen.push(hex);
    // A selection made without entering move mode (a garrison row, the panel), so the tap below
    // is still an IDLE tap on empty ground rather than a destination.
    store.select({ kind: "army", id: 7 });

    builder.tapHex(FAR_HEX);

    expect(seen).toEqual([]);
    expect(store.state.selection).toBeNull();
  });

  it("leaves my own forces to the drawer, which reports them in full", () => {
    const store = storeWithEnemyAt(ENEMY_ARMY_HEX);
    const builder = new OrderBuilder(store);
    const seen: number[] = [];
    builder.onForceInspect = (hex) => seen.push(hex);

    builder.tapHex(ARMY_HEX);

    expect(seen).toEqual([]);
    expect(builder.mode.kind).toBe("dest"); // own-marker behaviour unchanged
  });

  it("stays out of the way while an order is being placed", () => {
    // Only idle mode inspects: in dest mode that same tap is a destination, and in garrison mode
    // it is a placement. Reporting there would talk over the action the player is taking.
    const store = storeWithEnemyAt(ENEMY_ARMY_HEX);
    const builder = new OrderBuilder(store);
    const seen: number[] = [];
    builder.onForceInspect = (hex) => seen.push(hex);

    builder.selectArmyForMove(7);
    builder.tapHex(ENEMY_ARMY_HEX);

    expect(seen).toEqual([]);
    expect(builder.mode.kind).toBe("dest");
  });
});

// Issue #509: Confirm lit up over a goal with no route, and pressing it cleared the plan while
// queueing and sending nothing. The toolbar gate is one half; these are the other two — stop the
// state arising at all, and refuse out loud if it ever does.
describe("a destination with no route (issue #509)", () => {
  it("tapping the army's own hex in dest mode is refused, and never becomes a routeless goal", () => {
    // findPath answers start === goal with `{ path: [] }` — a success, so the old code set a goal
    // and lit Confirm. It is the ONLY way an empty path can come back (pinned in pathfind.test).
    const store = seededStore();
    const builder = new OrderBuilder(store);
    const errors: { reason: string; hex: number }[] = [];
    builder.onPathError = (reason, hex) => errors.push({ reason, hex });

    builder.tapHex(ARMY_HEX); // select -> dest mode
    builder.tapHex(ARMY_HEX); // and now tap where it already stands

    expect(errors).toEqual([{ reason: "same-hex", hex: ARMY_HEX }]);
    expect(builder.mode).toEqual({ kind: "dest", armyId: 7, anchor: ARMY_HEX, goal: null, path: [] });
  });

  it("confirm() on a routeless goal says so and keeps the plan, instead of clearing it in silence", async () => {
    const store = seededStore();
    const builder = new OrderBuilder(store);
    const spy = vi.spyOn(net, "submitOrders").mockResolvedValue({ queuedForTick: 6 });
    const errors: { reason: string; hex: number }[] = [];
    builder.onPathError = (reason, hex) => errors.push({ reason, hex });
    builder.tapHex(ARMY_HEX);
    // The state the toolbar gate now prevents — reached directly, because an edge case that slips
    // past the gate must still tell the player something rather than nothing.
    builder.mode = { kind: "dest", armyId: 7, anchor: ARMY_HEX, goal: ARMY_HEX, path: [] };

    await builder.confirm();
    await flush();

    expect(errors).toEqual([{ reason: "same-hex", hex: ARMY_HEX }]);
    expect(store.state.pendingOrders).toEqual([]);
    expect(spy).not.toHaveBeenCalled();
    // The plan stays up, like a failed re-anchor: a vanishing plan is what made this look like a
    // successful confirm in the first place.
    expect(builder.mode.kind).toBe("dest");
  });

  it("a real routed confirm still queues and sends", async () => {
    const store = seededStore();
    const builder = new OrderBuilder(store);
    const spy = vi.spyOn(net, "submitOrders").mockResolvedValue({ queuedForTick: 6 });
    builder.tapHex(ARMY_HEX);
    builder.tapHex(FAR_HEX);

    await builder.confirm();
    await flush();

    expect(spy).toHaveBeenCalled();
    expect(builder.mode).toEqual({ kind: "idle" });
  });
});

/**
 * #606 (playtest #605, veteran lens): a five-minute-tick game gets played on a desktop and a
 * phone at once, and `POST /orders` REPLACES the empire's whole set. The second client posted
 * only what IT knew about and silently destroyed the first client's confirmed move — no error to
 * either side, the move simply never resolved.
 *
 * #194 fixed the boot case (seed from GET /orders before the first write). This is the case #194
 * cannot reach: the other client wrote AFTER we booted, so our seed predates it.
 */
describe("two clients, one account (issue #606)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const clientAMove: OrderDto = { type: "move", armyId: 7, path: [ARMY_HEX + 1] };

  it("a write carries the orders another client queued after this one booted", async () => {
    const store = seededStore(); // client B: booted before A wrote, so it seeded nothing
    const builder = new OrderBuilder(store);
    serverHolds([clientAMove]);
    const spy = vi.spyOn(net, "submitOrders").mockResolvedValue({ queuedForTick: 6 });

    builder.recruit(100);
    await flush();

    const recruit = { type: "recruit", strength: 100 };
    expect(spy).toHaveBeenCalledWith([clientAMove, recruit]);
    // And B's own panel stops lying about it: the adopted order renders in ORDERS THIS TICK
    // exactly like a locally-queued one, which is what "no orders queued" was denying.
    expect(store.state.submittedOrders).toEqual([clientAMove, recruit]);
  });

  it("cancelling the last local order still preserves the other client's", async () => {
    // The nastiest shape: a cancel POSTs the REMAINING set, which for a single local order is the
    // empty list — i.e. "delete everything the empire has queued", including a hex the other
    // client is counting on.
    const store = seededStore();
    const builder = new OrderBuilder(store);
    const spy = vi.spyOn(net, "submitOrders").mockResolvedValue({ queuedForTick: 6 });

    builder.recruit(100);
    await flush();
    const recruit = store.state.submittedOrders[0];
    // The other client writes now, adopting our recruit alongside its own move.
    serverHolds([recruit, clientAMove]);

    await builder.cancelOrder(recruit);

    expect(spy).toHaveBeenLastCalledWith([clientAMove]);
    expect(store.state.submittedOrders).toEqual([clientAMove]);
  });

  it("does not resurrect an order this client just cancelled", async () => {
    // The reconcile GET runs BEFORE the POST that removes the order, so the server still reports
    // it. Diffing against "what we last posted" — not against what we currently display — is what
    // keeps a cancel from undoing itself.
    const store = seededStore();
    const builder = new OrderBuilder(store);
    const spy = vi.spyOn(net, "submitOrders").mockResolvedValue({ queuedForTick: 6 });

    builder.recruit(100);
    await flush();
    const recruit = store.state.submittedOrders[0];
    serverHolds([recruit]);

    await builder.cancelOrder(recruit);

    expect(spy).toHaveBeenLastCalledWith([]);
    expect(store.state.submittedOrders).toEqual([]);
  });

  it("does not re-post this client's own orders twice", async () => {
    const store = seededStore();
    const builder = new OrderBuilder(store);
    const spy = vi.spyOn(net, "submitOrders").mockResolvedValue({ queuedForTick: 6 });

    builder.recruit(100);
    await flush();
    // The server now holds exactly what we sent; a value-equal order must not read as foreign.
    serverHolds([{ type: "recruit", strength: 100 }]);

    builder.recruit(250);
    await flush();

    expect(spy).toHaveBeenLastCalledWith([
      { type: "recruit", strength: 100 },
      { type: "recruit", strength: 250 }
    ]);
  });

  it("adopts a genuine duplicate the other client queued", async () => {
    // Two value-equal orders are two orders. The diff counts occurrences rather than testing
    // membership, so the second `recruit 100` — which the server really is holding — survives.
    const store = seededStore();
    const builder = new OrderBuilder(store);
    const spy = vi.spyOn(net, "submitOrders").mockResolvedValue({ queuedForTick: 6 });

    builder.recruit(100);
    await flush();
    serverHolds([
      { type: "recruit", strength: 100 },
      { type: "recruit", strength: 100 }
    ]);

    builder.recruit(250);
    await flush();

    expect(spy).toHaveBeenLastCalledWith([
      { type: "recruit", strength: 100 },
      { type: "recruit", strength: 100 },
      { type: "recruit", strength: 250 }
    ]);
  });

  it("refreshQueue shows what the server holds without writing anything", async () => {
    // The other half of the defect: the client that wrote FIRST kept displaying its move as
    // queued while the server had long since dropped it. main.ts calls this when the Empire tab
    // is shown, so opening the drawer stops being a source of stale claims.
    const store = seededStore();
    const builder = new OrderBuilder(store);
    const spy = vi.spyOn(net, "submitOrders");
    serverHolds([clientAMove]);

    await builder.refreshQueue();

    expect(store.state.submittedOrders).toEqual([clientAMove]);
    expect(spy).not.toHaveBeenCalled();
  });

  it("refreshQueue leaves a locally queued order alone", async () => {
    const store = seededStore();
    const builder = new OrderBuilder(store);
    vi.spyOn(net, "submitOrders").mockResolvedValue({ queuedForTick: 6 });

    builder.recruit(100);
    await flush();
    serverHolds([{ type: "recruit", strength: 100 }, clientAMove]);

    await builder.refreshQueue();

    expect(store.state.submittedOrders).toEqual([{ type: "recruit", strength: 100 }, clientAMove]);
  });

  it("refreshQueue swallows a failed fetch — a read must not fail the send state", async () => {
    const store = seededStore();
    const builder = new OrderBuilder(store);
    vi.spyOn(net, "getOrders").mockRejectedValue(new Error("network down"));
    vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(builder.refreshQueue()).resolves.toBeUndefined();
    expect(builder.sendState).toBe("idle");
  });

  it("a tick forgets the server set — the server consumed it, nothing is foreign any more", async () => {
    const store = seededStore();
    const builder = new OrderBuilder(store);
    vi.spyOn(net, "submitOrders").mockResolvedValue({ queuedForTick: 6 });

    builder.recruit(100);
    await flush();
    store.applyTick({ type: "tick_completed", tick: 6, changedChunks: [], perEmpire: {} });
    // Value-equal to what we sent LAST tick on purpose: a stale "we already hold that" belief
    // would read this genuinely new order as ours and drop it from the display. An order that
    // merely differed could not tell the two apart (#606 review).
    serverHolds([{ type: "recruit", strength: 100 }]);

    await builder.refreshQueue();

    expect(store.state.submittedOrders).toEqual([{ type: "recruit", strength: 100 }]);
  });

  it("does not re-post an order another client cancelled", async () => {
    // The mirror of the bug this task fixes, introduced by adopting in the first place (#606
    // review): once B holds A's move, B must stop re-posting it the moment A takes it back —
    // otherwise the cancel silently undoes itself and the army marches anyway.
    const store = seededStore();
    const builder = new OrderBuilder(store);
    const spy = vi.spyOn(net, "submitOrders").mockResolvedValue({ queuedForTick: 6 });

    serverHolds([clientAMove]);
    await builder.refreshQueue();
    expect(store.state.submittedOrders).toEqual([clientAMove]);

    serverHolds([]); // the other client cancelled it
    builder.recruit(100);
    await flush();

    expect(spy).toHaveBeenCalledWith([{ type: "recruit", strength: 100 }]);
    expect(store.state.submittedOrders).toEqual([{ type: "recruit", strength: 100 }]);
  });

  it("does not re-post an order cancelled elsewhere after this client refreshed (own order)", async () => {
    // #606 re-review S4. The refresh replaces serverHeld with the objects GET /orders parsed, so
    // from then on nothing in serverHeld is the object the display holds. A drop that matched by
    // reference silently removed nothing, and this client re-posted an order the other one had
    // cancelled — the resurrection the previous round was supposed to have closed.
    const store = seededStore();
    const builder = new OrderBuilder(store);
    const spy = vi.spyOn(net, "submitOrders").mockResolvedValue({ queuedForTick: 6 });

    builder.recruit(100);
    await flush();
    serverHolds([{ type: "recruit", strength: 100 }]);
    await builder.refreshQueue(); // opening the Empire tab: the common path, not an edge

    serverHolds([]); // the other client cancelled it
    builder.recruit(250);
    await flush();

    expect(spy).toHaveBeenLastCalledWith([{ type: "recruit", strength: 250 }]);
    expect(store.state.submittedOrders).toEqual([{ type: "recruit", strength: 250 }]);
  });

  it("does not re-post an adopted order cancelled elsewhere, however many times it refreshed", async () => {
    // #606 re-review S5: the adopted variant, with two refreshes — the second one is what makes
    // the display's objects and serverHeld's objects certainly distinct.
    const store = seededStore();
    const builder = new OrderBuilder(store);
    const spy = vi.spyOn(net, "submitOrders").mockResolvedValue({ queuedForTick: 6 });

    serverHolds([clientAMove]);
    await builder.refreshQueue();
    await builder.refreshQueue();
    expect(store.state.submittedOrders).toEqual([clientAMove]);

    serverHolds([]);
    builder.recruit(100);
    await flush();

    expect(spy).toHaveBeenLastCalledWith([{ type: "recruit", strength: 100 }]);
    expect(store.state.submittedOrders).toEqual([{ type: "recruit", strength: 100 }]);
  });

  it("refreshQueue drops an order the server no longer holds", async () => {
    // The display half of the same asymmetry: showing a destroyed order as queued is the exact
    // false claim issue #606 asks the panel to stop making, in either direction.
    const store = seededStore();
    const builder = new OrderBuilder(store);
    serverHolds([clientAMove]);

    await builder.refreshQueue();
    expect(store.state.submittedOrders).toEqual([clientAMove]);

    serverHolds([]);
    await builder.refreshQueue();

    expect(store.state.submittedOrders).toEqual([]);
  });

  it("an unseen tick leaves only the new order on the wire, not what the tick consumed", async () => {
    // GET /orders can land after a tick the WS has not delivered yet: the server's list is empty
    // because it consumed ours. Re-posting them would queue last tick's orders all over again.
    const store = seededStore();
    const builder = new OrderBuilder(store);
    const spy = vi.spyOn(net, "submitOrders").mockResolvedValue({ queuedForTick: 6 });

    builder.recruit(100);
    await flush();
    serverHolds([]);

    builder.recruit(250);
    await flush();

    expect(spy).toHaveBeenLastCalledWith([{ type: "recruit", strength: 250 }]);
  });
});

/**
 * Round-8 Task 5: the client's own route obeys the river rule, so a plan it draws is one the
 * server will accept. Without this the map would offer a march that is refused at submission —
 * the #184 shape, with the water never drawn.
 */
describe("planning a march across a river (round 8)", () => {
  /** ARMY_HEX's chunk, plains everywhere, with a river wall east of column 5 except one bridge. */
  const riverChunk = (bridgeRow: number | null): Chunk => {
    const buf = new ArrayBuffer(16 + CHUNK_SIZE * CHUNK_SIZE * 4);
    const dv = new DataView(buf);
    dv.setInt32(0, 0);
    dv.setInt32(4, 0);
    dv.setInt32(8, 5); // the fixture world's tick: putChunk drops anything staler
    dv.setInt32(12, 2);
    const bytes = new Uint8Array(buf);
    for (let i = 0; i < CHUNK_SIZE * CHUNK_SIZE; i++) {
      bytes[16 + i * 4] = TERRAIN_PLAINS;
      bytes[16 + i * 4 + 1] = 1;
    }

    // Wall column 5 off from column 6 properly. A hex owns only its E, SW and SE edges, and the
    // odd-r rows stagger — so "set the E bit on every column-5 hex" leaves diagonal gaps a march
    // walks straight through, which is what a first cut of this fixture did. Mirrors the
    // ownership rule the client's own edgeBetween uses.
    const OWNED_SHIFT = [-1, 0, -1, -1, 2, 4];
    const OPPOSITE = [1, 0, 5, 4, 3, 2];
    const setEdge = (a: number, b: number, state: number): void => {
      const ax = a % WIDTH;
      const ay = Math.floor(a / WIDTH);
      const dxs = ay % 2 === 0 ? [-1, 1, -1, 0, -1, 0] : [-1, 1, 0, 1, 0, 1];
      const dys = [0, 0, -1, -1, 1, 1];
      for (let d = 0; d < 6; d++) {
        if ((ay + dys[d]) * WIDTH + (ax + dxs[d]) !== b) continue;
        const owns = OWNED_SHIFT[d] >= 0;
        const owner = owns ? a : b;
        const shift = owns ? OWNED_SHIFT[d] : OWNED_SHIFT[OPPOSITE[d]];
        const local = (Math.floor(owner / WIDTH) % CHUNK_SIZE) * CHUNK_SIZE + (owner % WIDTH);
        const at = 16 + local * 4 + 3;
        bytes[at] = (bytes[at] & ~(0b11 << shift)) | (state << shift);
        return;
      }
    };

    for (let y = 0; y < CHUNK_SIZE; y++) {
      const hex = y * WIDTH + 5;
      for (const nb of neighborsOddR(hex, WIDTH, 140)) {
        if (nb % WIDTH < 6) continue;
        setEdge(hex, nb, bridgeRow !== null && y === bridgeRow ? 0b10 : 0b01);
      }
    }
    return decodeChunk(buf);
  };

  const withRiver = (bridgeRow: number | null): Store => {
    const store = new Store();
    store.setMeta(baseMeta());
    store.putChunk(riverChunk(bridgeRow));
    return store;
  };

  const WEST = 3 * WIDTH + 3; // (3,3): west bank
  const EAST = 3 * WIDTH + 8; // (8,3): east bank, straight across

  it("routes through the bridge instead of the straight line", () => {
    const store = withRiver(7);
    const meta = store.state.meta!;
    store.setMeta({
      ...meta,
      me: { ...meta.me!, armies: [{ id: 7, hex: WEST, strength: 100, path: [] }] }
    });
    const builder = new OrderBuilder(store);

    builder.tapHex(WEST);
    builder.tapHex(EAST);

    const mode = builder.mode;
    expect(mode.kind).toBe("dest");
    const path = mode.kind === "dest" ? mode.path : [];
    expect(path.length).toBeGreaterThan(0);
    // The detour is longer than the five steps a straight march would take.
    expect(path.length).toBeGreaterThan(5);
    // And no step of it crosses unbridged water.
    const steps = [WEST, ...path];
    for (let i = 0; i < steps.length - 1; i++) {
      expect(edgeStateBetween(store.state, steps[i], steps[i + 1])).not.toBe(1);
    }
  });

  it("refuses the march when the river has no bridge at all", () => {
    const store = withRiver(null);
    const meta = store.state.meta!;
    store.setMeta({
      ...meta,
      me: { ...meta.me!, armies: [{ id: 7, hex: WEST, strength: 100, path: [] }] }
    });
    const builder = new OrderBuilder(store);
    const errors: string[] = [];
    builder.onPathError = (reason) => errors.push(reason);

    builder.tapHex(WEST);
    builder.tapHex(EAST);

    expect(errors).toContain("unreachable");
  });
});

/**
 * The builder half of issue #709: a reinforce order the server has always accepted, from a client
 * that until now had no way to send one.
 */
describe("reinforcing an army (issue #709)", () => {
  it("queues the order the server validates, and submits it at once", async () => {
    const store = seededStore();
    const builder = new OrderBuilder(store);
    const spy = vi.spyOn(net, "submitOrders").mockResolvedValue({ queuedForTick: 6 });
    serverEchoesLastPost(spy);

    builder.reinforceArmy(7, 50);
    await flush();

    expect(spy).toHaveBeenCalledWith([{ type: "reinforce", armyId: 7, amount: 50 }]);
  });

  it("enters no mode — it is a purchase, not a gesture", () => {
    const store = seededStore();
    const builder = new OrderBuilder(store);
    const spy = vi.spyOn(net, "submitOrders").mockResolvedValue({ queuedForTick: 6 });
    serverEchoesLastPost(spy);

    builder.reinforceArmy(7, 50);

    expect(builder.mode.kind).toBe("idle");
  });
});
