// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";

/**
 * The red tick-stand marks, on every route the map draws (issue #964, playtest #963).
 *
 * routeDanger had one caller — the routes of marches already under way — so the route being
 * planned and the confirmed order before its first tick were drawn with no danger tier at all: the
 * first tick-stand, the one leg the player can still change, was never marked. Tested through a
 * stubbed PixiJS the way map-motifs.test.ts does: the assertion is what map.ts asked Pixi to draw.
 */

interface Mark { x: number; y: number; color: number | undefined }

class StubContainer {
  children: StubContainer[] = [];
  visible = true;
  alpha = 1;
  destroyed = false;
  x = 0;
  y = 0;
  position = { set: (x: number, y: number): void => { this.x = x; this.y = y; } };
  scale = { set: (_v: number): void => {} };
  anchor = { set: (_x: number, _y?: number): void => {} };
  addChild(...kids: StubContainer[]): void { this.children.push(...kids); }
  removeChild(kid: StubContainer): void {
    const i = this.children.indexOf(kid);
    if (i >= 0) this.children.splice(i, 1);
  }
  removeChildren(): StubContainer[] { const gone = this.children; this.children = []; return gone; }
  destroy(): void { this.destroyed = true; this.removeChildren(); }
}

/** Records each filled or stroked circle with the colour it was drawn in. */
class StubGraphics extends StubContainer {
  filledCircles: Mark[] = [];
  strokedCircles: Mark[] = [];
  private pending: { x: number; y: number } | null = null;
  circle(x: number, y: number): this { this.pending = { x, y }; return this; }
  fill(style?: { color?: number }): this {
    if (this.pending) this.filledCircles.push({ ...this.pending, color: style?.color });
    this.pending = null;
    return this;
  }
  stroke(style?: { color?: number }): this {
    if (this.pending) this.strokedCircles.push({ ...this.pending, color: style?.color });
    this.pending = null;
    return this;
  }
  poly(): this { return this; }
  moveTo(): this { return this; }
  lineTo(): this { return this; }
  rect(): this { return this; }
  clear(): this { return this; }
}

vi.mock("pixi.js", () => ({
  Container: StubContainer,
  ParticleContainer: class extends StubContainer {
    addParticle(): void {}
    removeParticle(): void {}
    update(): void {}
  },
  Particle: class {},
  Graphics: StubGraphics,
  Sprite: class extends StubContainer {},
  Text: class extends StubContainer {},
  Texture: class {},
  Rectangle: class {}
}));

const { MapRenderer } = await import("../src/map");
const { Store } = await import("../src/store");
const { CHUNK_SIZE } = await import("../src/chunk");
const { hexCenter } = await import("../src/hexgeo");
type Chunk = import("../src/chunk").Chunk;
type Meta = import("../src/net").Meta;

const W = CHUNK_SIZE;
const hex = (col: number, row: number) => row * W + col;
const RED = 0xff4040;
/** Six hexes east at 3 points a tick on plains: stands on (13,10) after tick 1, (16,10) at the end. */
const ROUTE = [11, 12, 13, 14, 15, 16].map((c) => hex(c, 10));
const TICK_1_STAND = hex(13, 10);
/** In contact range (≤3) of the tick-1 stand, out of it (5) from the destination. */
const FOE = hex(12, 12);

function renderer(foes: number[]) {
  const n = CHUNK_SIZE * CHUNK_SIZE;
  const chunk: Chunk = {
    cx: 0, cy: 0, tick: 3,
    terrain: new Uint8Array(n).fill(1),
    owner: new Uint8Array(n), control: new Uint8Array(n), edges: new Uint8Array(n)
  };
  const meta = {
    width: W, height: W, chunkSize: CHUNK_SIZE, chunksX: 1, chunksY: 1, tick: 3,
    nextTickAt: new Date().toISOString(), tickMinutes: 5,
    terrainMoveCost: [-1, 1, 2, 2, 3], armyMovePointsPerTick: 3, supplyFreeRadius: 4, decayPerTick: 1,
    empires: [
      { id: 1, name: "Georg", eliminated: false, capitalHex: hex(10, 10), area: 5, color: "#f58231" },
      { id: 2, name: "Opponent", eliminated: false, capitalHex: hex(40, 40), area: 5, color: "#ffe119" }
    ],
    me: { empireId: 1, treasury: 5000, armies: [{ id: 2, hex: hex(10, 10), strength: 100, path: [] }], garrisons: [] },
    forces: [{ empireId: 2, armies: foes.map((h, i) => ({ id: 30 + i, hex: h, strength: 120 })), garrisons: [] }],
    cities: []
  } as unknown as Meta;
  const store = new Store();
  store.setMeta(meta);
  store.putChunk(chunk);
  const app = { stage: new StubContainer(), screen: { width: 400, height: 400 }, ticker: { add: () => {} } };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const r = new (MapRenderer as any)(app, store, null);
  r.camera.scale = 20;
  return { r, store };
}

/** Every red filled circle drawn under `container`, anywhere in its tree. */
function redMarks(container: StubContainer): Mark[] {
  const out: Mark[] = [];
  const walk = (c: StubContainer): void => {
    if (c instanceof StubGraphics) out.push(...c.filledCircles.filter((m) => m.color === RED));
    c.children.forEach(walk);
  };
  walk(container);
  return out;
}

const at = (h: number) => hexCenter(h, W);
const marksAt = (marks: Mark[], h: number) => marks.filter((m) => m.x === at(h).x && m.y === at(h).y);

describe("the tick-1 stand is marked red on every route the map draws (issue #964)", () => {
  it("while the route is being planned", () => {
    const { r } = renderer([FOE]);
    r.setOverlay(ROUTE, "path");

    expect(marksAt(redMarks(r.overlayContainer), TICK_1_STAND).length).toBeGreaterThan(0);
  });

  it("after Confirm, before the order's first tick", () => {
    const { r, store } = renderer([FOE]);
    store.queueOrder({ type: "move", armyId: 2, path: ROUTE });
    r.refreshRoutes();

    expect(marksAt(redMarks(r.routesContainer), TICK_1_STAND).length).toBeGreaterThan(0);
  });

  it("once the march is under way, as before", () => {
    const { r, store } = renderer([FOE]);
    const m = store.state.meta!;
    store.setMeta({ ...m, tick: 4, me: { ...m.me!, armies: [{ id: 2, hex: hex(10, 10), strength: 100, path: ROUTE }] } });
    r.refreshRoutes();

    expect(marksAt(redMarks(r.routesContainer), TICK_1_STAND).length).toBeGreaterThan(0);
  });

  it("and nowhere, on any of the three, when every stand is clear", () => {
    const { r, store } = renderer([hex(40, 40)]);
    r.setOverlay(ROUTE, "path");
    store.queueOrder({ type: "move", armyId: 2, path: ROUTE });
    r.refreshRoutes();

    expect(redMarks(r.overlayContainer)).toEqual([]);
    expect(redMarks(r.routesContainer)).toEqual([]);
  });
});

/**
 * The planned destination was red whether or not it was in danger (issue #973, playtest #971 obs
 * 2): the planning target was drawn red in every plan, the same colour and size as #964's danger
 * mark, so the one hex where most attacks end said "red" either way. Red is now danger only: the
 * target is a white ring, open in the middle so the dot under it — yellow waypoint, or red danger
 * — shows through.
 */
describe("red means danger at the destination too (issue #973)", () => {
  /** Anything red, whichever shade: the old target's 0xff3333 and the danger marks' 0xff4040. */
  const isRed = (c: number | undefined): boolean =>
    c !== undefined && c >> 16 > 0xc0 && ((c >> 8) & 0xff) < 0x70 && (c & 0xff) < 0x70;
  function drawnAt(container: StubContainer, h: number): Mark[] {
    const out: Mark[] = [];
    const walk = (c: StubContainer): void => {
      if (c instanceof StubGraphics) out.push(...c.filledCircles, ...c.strokedCircles);
      c.children.forEach(walk);
    };
    walk(container);
    return marksAt(out, h);
  }
  const DEST = ROUTE[ROUTE.length - 1];

  it("a safe destination shows no red at all", () => {
    const { r } = renderer([hex(40, 40)]);
    r.setOverlay(ROUTE, "path");
    r.setOverlay([DEST], "target");

    const here = drawnAt(r.overlayContainer, DEST);
    expect(here.length).toBeGreaterThan(0);
    expect(here.filter((m) => isRed(m.color))).toEqual([]);
  });

  it("a destination in battle range shows red, and the target over it still is not", () => {
    const { r } = renderer([hex(15, 12)]); // 2 from the destination
    r.setOverlay(ROUTE, "path");
    r.setOverlay([DEST], "target");

    expect(drawnAt(r.overlayContainer, DEST).some((m) => isRed(m.color))).toBe(true);
    const target = r.overlayGraphics.get("target") as StubGraphics;
    expect([...target.filledCircles, ...target.strokedCircles].filter((m) => isRed(m.color))).toEqual([]);
  });

  it("the unreachable-tap flash is still red — it has a style of its own", () => {
    const { r } = renderer([]);
    r.setOverlay([DEST], "flash");

    const flash = r.overlayGraphics.get("flash") as StubGraphics;
    expect(flash.filledCircles.some((m) => isRed(m.color))).toBe(true);
  });
});
