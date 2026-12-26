// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";

/**
 * The motif sprite layer (round-9 spec §2), tested through a stubbed PixiJS.
 *
 * map.ts has never had a unit test: it talks to Pixi, and Pixi wants a GPU. But the four rules
 * this task adds are not rendering rules — one sprite per visible hex, the right cell, the same
 * darkening the fill uses, and a pool that is reused rather than rebuilt — and every one of them
 * is a bug a screenshot would show only as "the map looks fine". So the module is loaded against a
 * recording double of the handful of Pixi classes it uses, and the assertions are about what it
 * asked Pixi to do.
 */

class StubContainer {
  children: StubContainer[] = [];
  visible = true;
  alpha = 1;
  destroyed = false;
  x = 0;
  y = 0;
  /** Records where it was put: the motif tests read the position back to say which hex a sprite is on. */
  position = {
    set: (x: number, y: number): void => {
      this.x = x;
      this.y = y;
    }
  };
  scale = { set: (_v: number): void => {} };
  addChild(...kids: StubContainer[]): void {
    this.children.push(...kids);
  }
  removeChild(kid: StubContainer): void {
    const i = this.children.indexOf(kid);
    if (i >= 0) this.children.splice(i, 1);
  }
  removeChildren(): StubContainer[] {
    const gone = this.children;
    this.children = [];
    return gone;
  }
  /** Pixi v8's Container.destroy() removes its children first — the stub must, or a mutation that
   *  destroys the motif container passes while production orphans the whole pool. */
  destroy(): void {
    this.destroyed = true;
    this.removeChildren();
  }
}

class StubGraphics extends StubContainer {
  polys = 0;
  strokes = 0;
  fills = 0;
  poly(): this {
    this.polys++;
    return this;
  }
  fill(): this {
    this.fills++;
    return this;
  }
  stroke(): this {
    this.strokes++;
    return this;
  }
  moveTo(): this {
    return this;
  }
  lineTo(): this {
    return this;
  }
  circle(): this {
    return this;
  }
  rect(): this {
    return this;
  }
  clear(): this {
    return this;
  }
}

class StubTexture {
  source: { scaleMode: string };
  frame: unknown;
  constructor(opts?: { source?: { scaleMode: string }; frame?: unknown }) {
    this.source = opts?.source ?? { scaleMode: "linear" };
    this.frame = opts?.frame;
  }
  static from(): StubTexture {
    return new StubTexture();
  }
}

/**
 * Pixi v8's Particle: not a display object at all — no children, no transform of its own — which
 * is the whole point of the layer this file tests (issue #936). A ParticleContainer keeps them in
 * `particleChildren` and uploads them to one draw call.
 */
class StubParticle {
  texture: StubTexture;
  tint = 0xffffff;
  x = 0;
  y = 0;
  anchorX = 0;
  anchorY = 0;
  scaleX = 1;
  scaleY = 1;
  destroyed = false;
  constructor(opts: { texture: StubTexture; anchorX?: number; anchorY?: number; scaleX?: number; scaleY?: number }) {
    this.texture = opts.texture;
    this.anchorX = opts.anchorX ?? 0;
    this.anchorY = opts.anchorY ?? 0;
    this.scaleX = opts.scaleX ?? 1;
    this.scaleY = opts.scaleY ?? 1;
  }
}

class StubParticleContainer extends StubContainer {
  particleChildren: StubParticle[] = [];
  updates = 0;
  dynamicProperties: Record<string, boolean> | undefined;
  constructor(opts?: { dynamicProperties?: Record<string, boolean> }) {
    super();
    this.dynamicProperties = opts?.dynamicProperties;
  }
  addParticle(...kids: StubParticle[]): void {
    this.particleChildren.push(...kids);
  }
  removeParticle(...kids: StubParticle[]): void {
    for (const k of kids) {
      const i = this.particleChildren.indexOf(k);
      if (i >= 0) this.particleChildren.splice(i, 1);
    }
  }
  /** Pixi requires this after a list or static-property change; the count is what the tests read. */
  update(): void {
    this.updates++;
  }
  /** Pixi's own ParticleContainer THROWS on addChild — a sprite added by mistake must not pass. */
  addChild(): void {
    throw new Error("ParticleContainer.addChild is not supported; use addParticle");
  }
}

class StubSprite extends StubContainer {
  texture: StubTexture | null;
  tint = 0xffffff;
  width = 0;
  height = 0;
  anchor = { set: (_v: number): void => {} };
  constructor(texture?: StubTexture) {
    super();
    this.texture = texture ?? null;
  }
}

vi.mock("pixi.js", () => ({
  Container: StubContainer,
  ParticleContainer: StubParticleContainer,
  Particle: StubParticle,
  Graphics: StubGraphics,
  Sprite: StubSprite,
  Text: class extends StubContainer {},
  Texture: StubTexture,
  Rectangle: class {
    constructor(
      public x: number,
      public y: number,
      public w: number,
      public h: number
    ) {}
  }
}));

const { MapRenderer } = await import("../src/map");
const { Store } = await import("../src/store");
const { CHUNK_SIZE } = await import("../src/chunk");
const { motifTint, variantFor } = await import("../src/motifAtlas");
const { NEAR_MODE_MIN_SCALE, hexCenter, pixelToHex } = await import("../src/hexgeo");
const { MOTIF_VARIANTS } = await import("../src/motifs");
type Chunk = import("../src/chunk").Chunk;
type Meta = import("../src/net").Meta;

const META: Meta = {
  width: CHUNK_SIZE,
  height: CHUNK_SIZE,
  chunkSize: CHUNK_SIZE,
  chunksX: 1,
  chunksY: 1,
  tick: 3,
  nextTickAt: new Date().toISOString(),
  tickMinutes: 5,
  terrainMoveCost: [-1, 1, 2, 2, 3],
  armyMovePointsPerTick: 4,
  supplyFreeRadius: 4,
  decayPerTick: 1,
  // Empty rather than absent: the frame-scheduled marker refresh walks these, and an undefined
  // list there would fail for a reason that has nothing to do with what this file tests.
  empires: [],
  forces: [],
  cities: []
} as unknown as Meta;

/** A chunk whose terrain varies hex by hex and whose columns alternate owned/neutral, so any
 *  viewport — however small the culling makes it — still contains both tint branches. */
function chunk(): Chunk {
  const n = CHUNK_SIZE * CHUNK_SIZE;
  const c: Chunk = {
    cx: 0,
    cy: 0,
    tick: 3,
    terrain: new Uint8Array(n),
    owner: new Uint8Array(n),
    control: new Uint8Array(n),
    edges: new Uint8Array(n)
  };
  for (let i = 0; i < n; i++) {
    c.terrain[i] = i % 5;
    if (i % 3 !== 0) {
      c.owner[i] = 1;
      c.control[i] = 40 + (i % 200);
    }
  }
  return c;
}

/** A stub Application: a stage to hang the world on, a screen to cull against, a ticker that never fires. */
function app(width: number, height: number): { stage: StubContainer; screen: { width: number; height: number }; ticker: { add: () => void } } {
  return { stage: new StubContainer(), screen: { width, height }, ticker: { add: () => {} } };
}

interface FakeAtlas {
  texture: StubTexture;
  cell(terrain: number, variant: number): StubTexture;
  asked: Array<[number, number]>;
}

/** An atlas whose cells are distinguishable objects, so a sprite's texture names its (terrain, variant). */
function fakeAtlas(): FakeAtlas {
  const cells = new Map<number, StubTexture>();
  const asked: Array<[number, number]> = [];
  return {
    texture: new StubTexture(),
    asked,
    cell(terrain: number, variant: number): StubTexture {
      asked.push([terrain, variant]);
      const key = terrain * MOTIF_VARIANTS + variant;
      const existing = cells.get(key);
      if (existing) return existing;
      const made = new StubTexture();
      cells.set(key, made);
      return made;
    }
  };
}

/** Builds a renderer parked in near mode over one loaded chunk, and rebuilds it synchronously. */
function renderer(atlas: FakeAtlas | null, viewW = 400, viewH = 400): {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  r: any;
  near: StubContainer;
  rebuild: () => void;
  setView: (w: number, h: number) => void;
} {
  const store = new Store();
  store.setMeta(META);
  store.putChunk(chunk());
  const a = app(viewW, viewH);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const r = new (MapRenderer as any)(a, store, atlas);
  r.camera.scale = NEAR_MODE_MIN_SCALE;
  r.camera.x = 0;
  r.camera.y = 0;
  const rebuild = (): void => {
    r.camera.scale = NEAR_MODE_MIN_SCALE;
    r.camera.x = 0;
    r.camera.y = 0;
    r.rebuildNearMode();
  };
  return {
    r,
    near: r.nearContainer,
    rebuild,
    setView: (w: number, h: number) => {
      a.screen.width = w;
      a.screen.height = h;
    }
  };
}

/**
 * Every motif the layer is currently showing (issue #936).
 *
 * Membership IS placement now: a particle has no `visible` flag, so a hex leaving the viewport is
 * removed from the container and parked in the renderer's pool. Before #936 the same set was the
 * layer's `children`, filtered by `visible`.
 */
const sprites = (near: StubContainer): StubParticle[] => {
  const layer = near.children.find((c): c is StubParticleContainer => c instanceof StubParticleContainer);
  return layer ? [...layer.particleChildren] : [];
};

/** The particles parked off-screen — the pool the tests below say must be reused, not regrown. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const pool = (r: any): StubParticle[] => r.motifPool as StubParticle[];

const graphics = (near: StubContainer): StubGraphics[] => near.children.filter((c): c is StubGraphics => c instanceof StubGraphics);

describe("near-mode motif sprites (round-9 spec §2)", () => {
  const polygons = (near: StubContainer): number => graphics(near).reduce((sum, g) => sum + g.polys, 0);
  const strokes = (near: StubContainer): number => graphics(near).reduce((sum, g) => sum + g.strokes, 0);

  it("draws no sprite at all when there is no atlas", () => {
    // The spec's own failure mode: no 2D context means no atlas, and the map must then render
    // exactly as it did before this epic rather than not render.
    const { near, rebuild } = renderer(null);
    rebuild();
    expect(sprites(near)).toHaveLength(0);
    expect(polygons(near)).toBeGreaterThan(0);
  });

  it("adds the motifs without changing a single polygon or stroke of the map under them", () => {
    // The fills/strokes split is a refactor, and this is the assertion that it stayed one: the
    // same hexagons and the same outlines, with a sprite layer inserted between them.
    const bare = renderer(null);
    bare.rebuild();
    const withMotifs = renderer(fakeAtlas());
    withMotifs.rebuild();
    expect(polygons(withMotifs.near)).toBe(polygons(bare.near));
    expect(strokes(withMotifs.near)).toBe(strokes(bare.near));
  });

  it("places one sprite per visible hex, on the cell that hex's terrain and variant name", () => {
    const atlas = fakeAtlas();
    const { near, rebuild } = renderer(atlas);
    rebuild();
    const placed = sprites(near);
    expect(placed.length).toBeGreaterThan(0);
    // Every placed sprite carries a texture the atlas handed out, never a bare or shared one.
    const known = new Set(atlas.asked.map(([t, v]) => atlas.cell(t, v)));
    for (const s of placed) expect(known.has(s.texture as StubTexture)).toBe(true);
  });

  it("gives each sprite the cell its OWN hex names, not merely a plausible one", () => {
    // Read back through the position rather than trusting placement order: the sprite says where
    // it is, and hexgeo says which hex that is, so the assertion is per hex and cannot be
    // satisfied by handing every hex the same cell.
    const atlas = fakeAtlas();
    const { near, rebuild } = renderer(atlas);
    rebuild();
    const c = chunk();
    const placed = sprites(near);
    expect(placed.length).toBeGreaterThan(0);
    const variantsSeen = new Set<number>();
    for (const s of placed) {
      const hex = pixelToHex(s.x, s.y, META.width, META.height);
      expect(hex, `no hex at (${s.x}, ${s.y})`).not.toBe(null);
      const local = hex as number; // one chunk at (0,0) as wide as the world: local id == global id
      const variant = variantFor(local);
      variantsSeen.add(variant);
      expect(s.texture, `hex ${local}`).toBe(atlas.cell(c.terrain[local], variant));
      expect(s.tint, `hex ${local}`).toBe(motifTint(c.owner[local] !== 0, c.control[local]));
    }
    // …and the six variants are actually in play, rather than one repeated over the whole map.
    expect(variantsSeen.size).toBeGreaterThan(1);
  });

  it("tints an owned hex's motif exactly as the fill under it is darkened, and leaves neutral alone", () => {
    const atlas = fakeAtlas();
    const { near, rebuild } = renderer(atlas);
    rebuild();
    const c = chunk();
    const placed = sprites(near);
    const tints = new Set(placed.map((s) => s.tint));
    expect(tints.has(motifTint(false, 0)), "a neutral hex keeps the texture's own ink").toBe(true);
    const anOwned = [...c.owner].findIndex((o) => o !== 0);
    expect(tints.has(motifTint(true, c.control[anOwned])), "an owned hex's motif darkens with its fill").toBe(true);
    for (const t of tints) expect(t).toBeLessThanOrEqual(0xffffff);
  });

  it("is one display object, not five thousand (issue #936)", () => {
    // The point of the change: ~5,000 Sprites in the scene graph cost ~17 fps of pan at the near
    // threshold, and their PLACEMENT was already cached down to a column's worth (#794). Particles
    // are not display objects — one container, one draw call, no per-child transform.
    const { near, rebuild } = renderer(fakeAtlas());
    rebuild();

    const layer = near.children[1] as StubParticleContainer;
    expect(layer, "the motif layer is a ParticleContainer").toBeInstanceOf(StubParticleContainer);
    expect(layer.children, "and it holds no display children at all").toHaveLength(0);
    expect(layer.particleChildren.length).toBeGreaterThan(0);
    // Everything static: nothing here moves on its own, so the buffers are uploaded when the
    // renderer says something changed and not once a frame. `update()` is that signal.
    expect(layer.dynamicProperties).toEqual({
      position: false,
      vertex: false,
      rotation: false,
      uvs: false,
      color: false
    });
    expect(layer.updates).toBeGreaterThan(0);
  });

  it("uploads once per rebuild that changed something, and not at all when nothing did", () => {
    const { near, rebuild } = renderer(fakeAtlas());
    rebuild();
    const layer = near.children[1] as StubParticleContainer;
    const after = layer.updates;

    rebuild();

    expect(layer.updates, "the same viewport rebuilt changes no particle, so nothing is uploaded")
      .toBe(after);
  });

  it("puts the motifs between the fills and the strokes, in that order", () => {
    // Spec §2: "polygon fills, motif sprites, then every vector stroke". Nothing else in this file
    // would notice motifs drawn on TOP of the borders, seams and rivers — the counts would all
    // still match — so the order of the layer itself is the assertion.
    const { near, rebuild } = renderer(fakeAtlas());
    rebuild();
    expect(near.children).toHaveLength(3);
    const [first, middle, last] = near.children;
    expect(first).toBeInstanceOf(StubGraphics);
    expect(last).toBeInstanceOf(StubGraphics);
    expect(middle).toBeInstanceOf(StubParticleContainer);
    // The motifs live in that middle child, not loose in the container.
    expect((middle as StubParticleContainer).particleChildren.length).toBeGreaterThan(0);
  });

  it("keeps the pool's container alive across rebuilds, sprites still attached", () => {
    // The one-line regression a later refactor makes: tear the whole nearContainer down instead of
    // sparing the motif layer. Pixi's destroy() removes children, so the pool would be orphaned —
    // placeMotif finds the sprites in its array and never re-adds them, and the map shows motifs
    // for exactly one frame. Reachability from nearContainer is what catches it.
    const { near, rebuild } = renderer(fakeAtlas());
    rebuild();
    const first = sprites(near);
    expect(first.length).toBeGreaterThan(0);
    rebuild();
    rebuild();
    const still = sprites(near);
    expect(still).toHaveLength(first.length);
    expect(near.children[1].destroyed).toBe(false);
    const layer = near.children[1] as StubParticleContainer;
    for (const s of first) expect(layer.particleChildren).toContain(s);
  });

  it("reuses the pooled sprites on a second rebuild instead of rebuilding them", () => {
    // Per rebuild there is one sprite per visible hex, and a rebuild happens on every pan frame.
    // Destroying and re-creating thousands of sprites at 60 Hz is the version of this feature that
    // makes the map stutter, so the pool identity is the test.
    const { near, rebuild } = renderer(fakeAtlas());
    rebuild();
    const first = sprites(near);
    rebuild();
    const second = sprites(near);
    expect(second).toHaveLength(first.length);
    second.forEach((s, i) => expect(s, `sprite ${i}`).toBe(first[i]));
    expect(first.some((s) => s.destroyed)).toBe(false);
  });

  it("parks the surplus when the viewport shrinks rather than destroying it", () => {
    const { r, near, rebuild, setView } = renderer(fakeAtlas(), 400, 400);
    rebuild();
    const wide = sprites(near).length;
    setView(120, 120);
    rebuild();

    const narrow = sprites(near).length;
    expect(narrow).toBeLessThan(wide);
    // Shown + parked is everything it ever grew: the pool is the point, and nothing was thrown
    // away to be re-made on the next pan.
    expect(narrow + pool(r).length).toBe(wide);
    expect([...sprites(near), ...pool(r)].some((s) => s.destroyed)).toBe(false);
  });
});

/**
 * The sprite cache (issue #793, Georg's ruling on PR #790).
 *
 * The layer as shipped re-placed one sprite per visible hex on EVERY near-mode rebuild — ~5,000 of
 * them, on every frame of a pan — which cost ~10 ms/frame at the near threshold on 1280x800
 * (30.5 → 23.2 fps). A pan changes one column of hexes; the work should be one column's worth.
 *
 * Everything here is about what the renderer does NOT do: no re-placing a hex that stayed, no
 * re-tinting one whose ground did not change, no new sprite for a hex whose neighbour just left.
 */
describe("the motif sprite cache (issue #793)", () => {
  const START = 5;

  /** A renderer parked in near mode that can be panned, unlike the fixed-camera one above. */
  function panner(viewW = 400, viewH = 400) {
    const store = new Store();
    store.setMeta(META);
    const c = chunk();
    store.putChunk(c);
    const a = app(viewW, viewH);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const r = new (MapRenderer as any)(a, store, fakeAtlas());
    r.camera.scale = NEAR_MODE_MIN_SCALE;
    r.camera.x = START;
    r.camera.y = START;
    return {
      r,
      chunk: c,
      near: r.nearContainer as StubContainer,
      rebuildAt: (x: number, y: number = START): void => {
        r.camera.x = x;
        r.camera.y = y;
        r.rebuildNearMode();
      }
    };
  }

  /** Where each visible sprite sits, keyed by its world position — the stub's record of "which hex". */
  const placedAt = (near: StubContainer): Map<string, StubParticle> =>
    new Map(sprites(near).map((s) => [`${s.x},${s.y}`, s]));

  /**
   * Makes every sprite report when it is re-placed or re-tinted. Applied AFTER a rebuild, so the
   * counts below describe the second rebuild only.
   */
  function watch(all: StubParticle[]): { placed: StubParticle[]; tinted: StubParticle[] } {
    const placed: StubParticle[] = [];
    const tinted: StubParticle[] = [];
    for (const s of all) {
      // A particle carries x/y itself — there is no position object to hook since #936, so the
      // write to `x` is what "re-placed" means now.
      let x = s.x;
      Object.defineProperty(s, "x", {
        configurable: true,
        get: () => x,
        set: (v: number) => {
          placed.push(s);
          x = v;
        }
      });
      let tint = s.tint;
      Object.defineProperty(s, "tint", {
        configurable: true,
        get: () => tint,
        set: (v: number) => {
          tinted.push(s);
          tint = v;
        }
      });
    }
    return { placed, tinted };
  }

  it("does no work at all when the same viewport is rebuilt", () => {
    const { near, rebuildAt } = panner();
    rebuildAt(START);
    const before = placedAt(near);
    const seen = watch(sprites(near));

    rebuildAt(START);

    expect(seen.placed, "a hex that did not move must not be re-placed").toHaveLength(0);
    expect(seen.tinted, "nor re-tinted when its ground did not change").toHaveLength(0);
    expect(placedAt(near).size).toBe(before.size);
  });

  it("pans by one column: places what entered, releases what left, keeps the rest", () => {
    const { r, near, rebuildAt } = panner();
    rebuildAt(START);
    const before = placedAt(near);
    const grownBefore = sprites(near).length + pool(r).length;
    const seen = watch(sprites(near));

    rebuildAt(START + 1);

    const after = placedAt(near);
    const entered = [...after.keys()].filter((k) => !before.has(k));
    const left = [...before.keys()].filter((k) => !after.has(k));
    expect(entered.length, "the pan must actually change the visible set").toBeGreaterThan(0);
    expect(seen.placed).toHaveLength(entered.length);

    // Everything that stayed is the same sprite object, still wearing the same texture.
    for (const [key, sprite] of before) {
      if (!after.has(key)) continue;
      expect(after.get(key), `hex at ${key}`).toBe(sprite);
      expect(after.get(key)!.texture).toBe(sprite.texture);
    }
    // What left is hidden and reused rather than allocated over: one column out, one column in.
    expect(left.length).toBeGreaterThan(0);
    // One column out, one column in, and not one particle allocated over: what left is parked.
    expect(sprites(near).length + pool(r).length).toBe(grownBefore);
    expect(pool(r).length).toBe(grownBefore - after.size);
  });

  it("re-tints only the hex whose ground changed", () => {
    const { chunk: c, near, rebuildAt } = panner();
    rebuildAt(START);
    const before = placedAt(near);
    const seen = watch(sprites(near));

    // One hex changes hands. Its neighbours' tints are untouched, so nothing else may be written.
    const hex = (START + 2) * META.width + (START + 2);
    const at = hexCenter(hex, META.width);
    const sprite = before.get(`${at.x},${at.y}`);
    expect(sprite, "the fixture's hex must be on screen").toBeDefined();
    c.owner[hex] = c.owner[hex] === 0 ? 1 : 0;
    c.control[hex] = c.owner[hex] === 0 ? 0 : 200;

    rebuildAt(START);

    expect(seen.tinted).toEqual([sprite]);
    expect(sprite!.tint).toBe(motifTint(c.owner[hex] !== 0, c.control[hex]));
    expect(seen.placed, "a tint change is not a re-placement").toHaveLength(0);
  });

  it("never grows the pool beyond the most hexes it has had to show at once", () => {
    const { r, near, rebuildAt } = panner();
    rebuildAt(START);
    const peak = placedAt(near).size;

    for (let i = 1; i <= 4; i++) rebuildAt(START + i);

    expect(placedAt(near).size).toBe(peak);
    // Shown plus parked: four pans reuse what the first placed rather than allocating a column
    // each time.
    expect(sprites(near).length + pool(r).length).toBe(peak);
  });
});
