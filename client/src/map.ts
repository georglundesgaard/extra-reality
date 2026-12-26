import type { Application } from "pixi.js";
import { Container, Graphics, Particle, ParticleContainer, Sprite, Text, Texture } from "pixi.js";
import armyIconSvg from "./assets/army.svg?raw";
import cityIconSvg from "./assets/city.svg?raw";
import garrisonIconSvg from "./assets/garrison.svg?raw";
import { battleHexes, myEngagements } from "./battles";
import { glyphImageSource, glyphTint, glyphVisible } from "./markerGlyphs";
import type { Chunk } from "./chunk";
import { CHUNK_SIZE, chunkId, expandDirty } from "./chunk";
import { borderColor, CITY_NEUTRAL, empireRgb, FRONT_FILL, FRONT_STROKE, hexFill, isBorderHex, isFrontHex, RIVER_INK } from "./colors";
import { ghostsFromOrders } from "./ghosts";
import type { RouteMarks } from "./routeMarks";
import { routeMarks } from "./routeMarks";
import { coalesceToFrame } from "./frame";
import { bridgeBar, edgeCorners, farTextureScaleMode, hexCenter, hexCorners, markerAlpha, NEAR_MODE_MIN_SCALE, pixelToHex } from "./hexgeo";
import { Camera } from "./input";
import { farRiverSegments, farRiverWidth, riverLayerVisible } from "./mapLayers";
import type { MotifAtlas } from "./motifAtlas";
import { MOTIF_PARTICLE_SCALE, motifTint, variantFor } from "./motifAtlas";
import {
  MIN_ARMY_SCREEN_PX,
  MIN_ENEMY_SCREEN_PX,
  markerWorldRadius,
  tapTargetHexAt,
  OWN_ARMY_WORLD_RADIUS,
  OWN_GARRISON_WORLD_HALF,
  CITY_WORLD_RADIUS,
  cityLabelVisible,
  capitalRadiusOverStack,
  hexagonPoints,
  hexMarkers
} from "./markerGeom";
import type { Meta } from "./net";
import type { Store } from "./store";

/**
 * Dual-mode chunk rendering:
 *
 * - "far" mode (Camera.scale < NEAR_MODE_MIN_SCALE, i.e. hexes render
 *   smaller than that many screen px): each chunk is one 64x64 RGBA texture
 *   (one texel per hex, nearest-filtered so texels stay crisp squares)
 *   drawn on a single Sprite scaled 1 texel == 1 world unit == 1 hex.
 *   Camera.scale does all the zooming, so there is no need to rebuild
 *   textures on zoom. This mode intentionally SKIPS the odd-r half-row hex
 *   offset: at the square-texel resolution it renders at, that shift is
 *   sub-pixel noise not worth a shader or a second draw pass.
 * - "near" mode (Camera.scale >= NEAR_MODE_MIN_SCALE): the chunk sprites
 *   are hidden and a single viewport-culled Graphics draws each visible
 *   hex as its true odd-r hexagon (see hexgeo.ts), filled with the same
 *   color the "far" texture would use and stroked with a border whose
 *   alpha ramps in as the player zooms past the mode threshold.
 *
 * hexAt()/hexCenter-based marker and overlay placement use true hex
 * geometry (hexgeo.ts) in both modes, so taps and markers stay correct
 * even in far mode where the fill itself is still the square-texel
 * approximation.
 */

/**
 * Overlay styles. Red is DANGER only on the map's routes (issue #973): the planning target used to
 * be red in every plan, the same colour and size as #964's danger mark, so a destination read
 * "red" whether or not it was in battle range. It is a white ring now; `flash` keeps the red for
 * the unreachable-tap flash, which the design spec asks to be red ("target flashes red").
 */
export type OverlayStyle = "path" | "target" | "flash";
const OVERLAY_COLORS: Record<OverlayStyle, number> = {
  path: 0xffee55,
  target: 0xffffff,
  flash: 0xff3333
};

/** Own-capital halo multiple (see refreshMarkers): the ring is drawn at 1.6x the capital radius. */
const CAPITAL_HALO_SCALE = 1.6;

/** A stack's count badge (issue #1033): a fixed on-screen size, like a label rather than a
 *  marker, so it reads the same at a phone's world zoom as on a desktop close-up. */
const STACK_BADGE_SCREEN_RADIUS = 7;
const STACK_BADGE_FONT_PX = 10;

/** Raster size for the marker glyph textures: markers cap at MAX_MARKER_SCREEN_PX (28) radius, so
 *  128 texels keeps the glyph crisp through a 2x-DPR display with room to spare. */
const GLYPH_TEXTURE_PX = 128;
/** Army glyph side as a multiple of the circle radius: the inscribed square is 1.414r and the
 *  icons carry their own whitespace, so 1.4r fills the circle without clipping under the stroke. */
const GLYPH_ARMY_SCALE = 1.4;
/** Garrison glyph side as a multiple of the square's HALF-side (i.e. 0.75 of the full side). */
const GLYPH_GARRISON_SCALE = 1.5;

/**
 * The army/garrison icon textures, rasterized once from the same svgs the drawer rows inline
 * (design-system application: one icon language on both surfaces). Module-level cache: exactly
 * one MapRenderer exists (see the constructor's subscribe note), and textures survive the
 * per-refresh sprite destroys because Sprite.destroy() leaves its texture alone by default.
 * Until the load resolves — or forever, if it fails — markers just keep their bare shapes.
 */
let glyphTextures: { army: Texture; garrison: Texture; city: Texture } | null = null;
let glyphTexturesRequested = false;

function rasterizeGlyph(svgRaw: string): Promise<Texture> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement("canvas");
      canvas.width = GLYPH_TEXTURE_PX;
      canvas.height = GLYPH_TEXTURE_PX;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        reject(new Error("2d context unavailable"));
        return;
      }
      ctx.drawImage(img, 0, 0, GLYPH_TEXTURE_PX, GLYPH_TEXTURE_PX);
      resolve(Texture.from(canvas));
    };
    img.onerror = () => reject(new Error(`glyph failed to rasterize`));
    img.src = glyphImageSource(svgRaw, GLYPH_TEXTURE_PX);
  });
}

function ensureGlyphTextures(onReady: () => void): void {
  if (glyphTexturesRequested) return;
  glyphTexturesRequested = true;
  Promise.all([rasterizeGlyph(armyIconSvg), rasterizeGlyph(garrisonIconSvg), rasterizeGlyph(cityIconSvg)]).then(
    ([army, garrison, city]) => {
      glyphTextures = { army, garrison, city };
      onReady();
    },
    () => {
      // Bare shapes still carry kind and owner; a missing glyph is a cosmetic miss, not an error
      // worth surfacing to the player.
    }
  );
}

/** Battle indicator (issue #179): an 8-point orange starburst under each own force that the
 *  latest report says is engaged. Orange, not the target flash's red — the flash lives for
 *  600 ms and means "this tap failed", while the starburst persists for a whole tick and means
 *  "this force is fighting"; sharing a color would make one read as the other. The jagged
 *  silhouette is what keeps it unmistakable against everything else on the map, which is all
 *  circles, squares, rings, and lines. */
const BATTLE_COLOR = 0xff8a00;
/** The burst gets its own screen-space bounds, NOT markerWorldRadius's shared MAX: mid-battle
 *  the hex carries a stack of markers (own halo + own marker + the enemy's on top), and a burst
 *  clamped to the same cap as those markers disappears under exactly the pile it exists to
 *  explain. The floor keeps it fully visible at far zoom, above every marker floor. */
const MAX_BATTLE_SCREEN_PX = 34;
const MIN_BATTLE_SCREEN_PX = 16;
const BATTLE_POINTS = 8;
/** Spike depth: inner vertices sit at this fraction of the outer radius. */
const BATTLE_INNER_SCALE = 0.5;

/**
 * Strokes `pts` as a dashed polyline, dash/gap measured in WORLD units so the pattern belongs to
 * the route rather than the screen — a ghost keeps the same dash rhythm along its length instead
 * of the dashes bunching up wherever the camera happens to sit.
 *
 * Dash state carries across segment boundaries (`remaining` is not reset per segment), so a
 * corner in the path doesn't restart the pattern and produce a stutter at every hex.
 */
function dashedPolyline(g: Graphics, pts: { x: number; y: number }[], dash: number, gap: number): void {
  let penDown = true;
  let remaining = dash;
  for (let i = 1; i < pts.length; i++) {
    let from = pts[i - 1];
    const to = pts[i];
    let segLen = Math.hypot(to.x - from.x, to.y - from.y);
    while (segLen > 1e-9) {
      const step = Math.min(remaining, segLen);
      const t = step / segLen;
      const next = { x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t };
      if (penDown) {
        g.moveTo(from.x, from.y);
        g.lineTo(next.x, next.y);
      }
      remaining -= step;
      segLen -= step;
      from = next;
      if (remaining <= 1e-9) {
        penDown = !penDown;
        remaining = penDown ? dash : gap;
      }
    }
  }
}

/** Cap on a marker's on-screen stroke width, in CSS px. Strokes are world-anchored like the radii
 *  and would otherwise turn every marker into a blob of border at 256 px/hex. */
const MAX_STROKE_SCREEN_PX = 3;

/** Dark ring drawn just outside each marker's white stroke, so markers stay findable against pale
 *  terrain (plains, hills) where a white-on-color marker alone washes out. */
const MARKER_OUTLINE = 0x141414;

/** The three edges a hex owns, as `[direction, bit offset]` — mirrors the sim's own table. */
const OWNED_EDGE_SLOTS: ReadonlyArray<readonly [number, number]> = [
  [1, 0], // E
  [4, 2], // SW
  [5, 4]  // SE
];

/** Global-hex-id -> owner-empire-id (0 = neutral) lookup, as isFrontHex expects. */
type OwnerLookup = (hex: number) => number;

/** Result of resolving a global hex id to its (possibly not-yet-loaded) chunk + local index. */
interface ResolvedHex {
  chunk: Chunk;
  local: number;
}

/** Builds the empire-id -> packed fill color lookup used to tint owned hexes. */
function buildEmpireColors(store: Store): Map<number, number> {
  const map = new Map<number, number>();
  const empires = store.state.meta?.empires ?? [];
  for (const e of empires) {
    map.set(e.id, empireRgb(e.color));
  }
  return map;
}

/**
 * Fill color for local hex `i` of `chunk` (row-major local index within the
 * chunk's CHUNK_SIZE x CHUNK_SIZE arrays), via colors.ts's hexFill: raw
 * terrain when neutral, terrain darkened by control when owned. Empire
 * identity is NOT in this color — it is carried by the border ring both
 * render modes lay over it (see the paint precedence in buildChunkPixels
 * and rebuildNearMode), which is why the empire palette no longer feeds
 * fills at all. This stays the single source of truth for fill color so
 * the two modes render identically.
 */
function localHexFill(chunk: Chunk, i: number): number {
  return hexFill(chunk.terrain[i], chunk.owner[i] !== 0, chunk.control[i]);
}

/**
 * Renders one chunk's terrain/owner/control planes into an RGBA pixel
 * buffer, baking the per-hex paint precedence shared with near mode:
 * a contested front (isFrontHex) wins and paints FRONT_FILL; otherwise a
 * territory outline hex (isBorderHex) paints its owner's borderColor;
 * otherwise the plain darkened-terrain fill. `owner` resolves *global* hex
 * ids and may cross into neighboring chunks (see MapRenderer.ownerLookup),
 * so fronts and borders along a chunk boundary still get baked correctly.
 */
function buildChunkPixels(chunk: Chunk, empireColors: Map<number, number>, meta: Meta, owner: OwnerLookup): Uint8Array {
  const pixels = new Uint8Array(CHUNK_SIZE * CHUNK_SIZE * 4);
  for (let ly = 0; ly < CHUNK_SIZE; ly++) {
    for (let lx = 0; lx < CHUNK_SIZE; lx++) {
      const i = ly * CHUNK_SIZE + lx;
      const hex = (chunk.cy * CHUNK_SIZE + ly) * meta.width + (chunk.cx * CHUNK_SIZE + lx);

      let fill: number;
      if (isFrontHex(hex, owner, meta.width, meta.height)) {
        fill = FRONT_FILL;
      } else if (isBorderHex(hex, owner, meta.width, meta.height)) {
        fill = borderColor(empireColors.get(chunk.owner[i]) ?? 0xffffff);
      } else {
        fill = localHexFill(chunk, i);
      }

      const o = i * 4;
      pixels[o] = (fill >> 16) & 0xff;
      pixels[o + 1] = (fill >> 8) & 0xff;
      pixels[o + 2] = fill & 0xff;
      pixels[o + 3] = 255;
    }
  }
  return pixels;
}

function chunkTexture(
  chunk: Chunk,
  empireColors: Map<number, number>,
  meta: Meta,
  owner: OwnerLookup,
  scaleMode: "nearest" | "linear"
): Texture {
  const pixels = buildChunkPixels(chunk, empireColors, meta, owner);
  return Texture.from(
    {
      resource: pixels,
      width: CHUNK_SIZE,
      height: CHUNK_SIZE,
      // Scale-dependent (see hexgeo's farTextureScaleMode): "linear" softens the square-texel
      // grid into a blur when zoomed out far enough that many hexes map to sub-pixel texels;
      // "nearest" keeps borders crisp once a texel covers several pixels.
      scaleMode,
      // BufferImageSource defaults to bgra8unorm; that happens to match on WebGL but swaps
      // R/B on WebGPU. Pixel data is built as RGBA above, so pin the format explicitly.
      format: "rgba8unorm"
    },
    // Skip the global texture cache: chunk textures are rebuilt frequently (every refresh) and
    // aren't looked up by id elsewhere, so caching them would just churn memory for no benefit.
    true
  );
}

export class MapRenderer {
  readonly camera: Camera;
  private readonly app: Application;
  private readonly store: Store;

  private readonly worldContainer: Container;
  private readonly chunksContainer: Container;
  /** Far-mode rivers: vector polylines above the chunk texture and below everything else (#692).
   *  A river runs BETWEEN hexes and the far texture is one texel per hex, so there is no texel to
   *  paint it on — the water is a layer of its own down here, or it is nothing. */
  private readonly farRiversContainer: Container;
  private readonly nearContainer: Container;
  /**
   * The motifs, between near mode's fills and its strokes (round-9 spec §2) — a drawn tile sits ON
   * the terrain colour and UNDER every border, seam and river, which is the whole reason near
   * mode's single Graphics had to become two.
   *
   * A ParticleContainer, not a Container of Sprites (issue #936). #794 cut the PLACEMENT work by
   * 97% and pan at the near threshold still ran ~34 fps against a 51 fps pre-motif baseline: what
   * was left is the ~5,000 Sprites themselves — a display object each, with its own transform,
   * bounds and render step. Particles are none of those things: one texture source (the atlas),
   * position/scale/tint per particle, one draw call.
   */
  private readonly motifsContainer: ParticleContainer;
  /** Between near and markers: routes draw over terrain but under the unit markers. */
  private readonly routesContainer: Container;
  private readonly markersContainer: Container;
  private readonly selectionContainer: Container;
  private readonly overlayContainer: Container;

  private readonly chunkSprites = new Map<number, Sprite>();
  /**
   * All thirty motifs as one texture, or null when the browser gave us no 2D context to draw them
   * in — in which case the motif layer is skipped and the map renders exactly as it did before.
   */
  private readonly atlas: MotifAtlas | null;
  /**
   * Motif sprites that are free to be used — hidden, still attached, waiting for a hex.
   *
   * A rebuild runs on every frame of a pan and there is one sprite per visible hex, which is
   * thousands at the near-mode threshold. Creating and destroying that many display objects at
   * frame rate is the version of this feature that makes the map stutter; reusing them is the
   * version that does not.
   */
  private readonly motifPool: Particle[] = [];
  /**
   * Which sprite is standing on which hex right now (issue #793).
   *
   * The layer as first shipped re-placed every visible sprite on every rebuild — position,
   * texture and tint for ~4,300 hexes — and a pan is a rebuild per frame, for a viewport whose
   * contents changed by one column.
   *
   * With this map a rebuild asks a different question: which hexes ENTERED (place those), which
   * LEFT (hide those, return them to the pool), and of the ones that stayed, whose ground changed
   * (re-tint those, and nothing else). A hex's motif never changes — terrain is fixed for the
   * life of a world and the variant is a hash of the hex id — so a sprite that stays keeps its
   * texture without the atlas being asked for it again.
   */
  private readonly motifByHex = new Map<number, Particle>();
  /**
   * Whether anything in the particle layer moved, changed texture or changed tint since the last
   * upload (issue #936).
   *
   * Every property is declared STATIC on the container, so Pixi uploads the buffers when it is
   * told to rather than once a frame — and a rebuild that changed nothing (a camera hold, a
   * repaint for some other layer) then costs the motif layer nothing at all. On a pan the flag is
   * set by the column that entered and the column that left.
   */
  private motifsDirty = false;
  /** One far-mode river Graphics per loaded chunk, rebuilt with the chunk and torn down with it. */
  private readonly farRiverGraphics = new Map<number, Graphics>();
  /** Stroke width the river polylines were last built at, so a scale change only redraws them
   *  when the width it produces actually differs — syncCamera runs on every pointermove of a pan,
   *  and restroking every chunk each time would be pure waste (the farScaleMode guard's reason). */
  private farRiverWidthBuilt = 0;
  /** One Graphics per overlay style, so setOverlay("path", ...) and setOverlay("target", ...) can
   *  coexist (dest mode shows both the routed path and the goal marker at once) instead of each
   *  call wiping out the other style's drawing. */
  private readonly overlayGraphics = new Map<OverlayStyle, Graphics>();

  /** Chunk ids awaiting a far-mode texture rebuild, coalesced and flushed once per animation frame. */
  private readonly dirtyChunks = new Set<number>();

  /** Filter currently applied to every far-mode chunk texture — see syncCamera's transition check.
   *  Initialized from the camera's starting scale so the very first texture builds already match. */
  private farScaleMode: "nearest" | "linear" = farTextureScaleMode(1);

  /** Queues rebuildDirtyChunks() for the next animation frame, coalescing any calls made before then. */
  private readonly scheduleChunkFlush = coalesceToFrame(() => this.rebuildDirtyChunks());

  /** Queues restrokeFarRivers() for the next animation frame — a pinch changes the scale far more
   *  often than the frame rate, and each restroke walks every loaded chunk's edge plane. */
  private readonly scheduleFarRiverRestroke = coalesceToFrame(() => this.restrokeFarRivers());

  /** Queues rebuildNearMode() for the next animation frame, coalescing any calls made before then.
   *  The mode (or loaded chunk set) may have changed again before the frame fires; the callback
   *  re-checks rather than trusting the state captured when the rebuild was originally requested. */
  private readonly scheduleNearRebuild = coalesceToFrame(() => {
    if (this.renderMode() === "near") {
      this.rebuildNearMode();
    }
  });

  /** Queues refreshMarkers() for the next animation frame, coalescing any calls made before then —
   *  syncCamera() requests one on every camera change (each pointermove during a pan/pinch, which
   *  can outpace the frame rate), and refreshMarkers destroys and rebuilds every marker Graphics,
   *  so at larger force counts running it more than once per frame is pure waste. */
  private readonly scheduleMarkersRefresh = coalesceToFrame(() => {
    this.refreshMarkers();
    this.refreshSelection(); // camera-sized like the markers, so it must rescale with them
    this.refreshRoutes(); // ditto — stroke widths and notches are screen-px capped
  });

  constructor(app: Application, store: Store, atlas: MotifAtlas | null = null) {
    this.app = app;
    this.store = store;
    this.atlas = atlas;
    this.camera = new Camera(0, 0, 1);

    this.worldContainer = new Container();
    this.chunksContainer = new Container();
    this.farRiversContainer = new Container();
    this.nearContainer = new Container();
    this.motifsContainer = new ParticleContainer({
      // Nothing here animates: a motif is placed once and moves only when its particle is reused
      // for another hex, and the CAMERA moves the container rather than its contents. Dynamic
      // properties would re-upload every buffer every frame for ~5,000 particles to no purpose;
      // static ones upload on `update()`, which [markMotifsDirty] calls when something changed.
      dynamicProperties: { position: false, vertex: false, rotation: false, uvs: false, color: false }
    });
    this.routesContainer = new Container();
    this.markersContainer = new Container();
    this.selectionContainer = new Container();
    this.overlayContainer = new Container();
    this.worldContainer.addChild(
      this.chunksContainer,
      this.farRiversContainer,
      this.nearContainer,
      this.routesContainer,
      this.markersContainer,
      this.selectionContainer,
      this.overlayContainer
    );
    this.app.stage.addChild(this.worldContainer);

    // Marker glyph textures rasterize async (an <img> decode); the refresh once they land is
    // what puts icons on markers drawn before that. Already-loaded is a no-op re-request.
    ensureGlyphTextures(() => this.scheduleMarkersRefresh());

    this.syncCamera();
    // Slow pulse so the selection reads even on a busy front. Ticker-driven alpha only; no
    // geometry rebuild per frame.
    this.app.ticker.add(() => {
      this.selectionContainer.alpha = this.store.state.selection
        ? 0.75 + 0.25 * Math.sin(performance.now() / 250)
        : 1;
    });
    // The selection (and the position it points at, via meta/forces) can change independently of
    // any chunk load/refresh, so the ring redraws itself off the store directly rather than
    // needing every selection-changing call site to also remember to poke the renderer.
    // Deliberately never unsubscribed: exactly one MapRenderer exists for the app's lifetime
    // (created once in startGame, never torn down), so the subscription can't leak. If a second
    // renderer or a teardown path is ever added, keep subscribe()'s returned unsubscribe fn and
    // call it from a destroy() alongside destroying the Pixi containers.
    this.store.subscribe(() => {
      this.refreshSelection();
      this.refreshRoutes();
      // Markers depend on the latest report too now (battle indicators, issue #179), and
      // seedReport() at login changes it with no chunk churn — without this, a battle seeded
      // from the server stays invisible until the first camera move. Frame-coalesced, so a
      // burst of store notifications still costs one rebuild.
      this.scheduleMarkersRefresh();
    });
  }

  /**
   * Marks chunk `id` (by store chunk id) dirty for a far-mode texture rebuild and refreshes its
   * markers/near-mode layer immediately.
   *
   * A chunk's own far-mode front/border baking (buildChunkPixels) can depend on
   * a *neighboring* chunk's owner plane — a front hex right at a chunk seam checks the adjacent
   * chunk's data. So when `id`'s contents change, its already-baked neighbor textures can go
   * stale too (e.g. a front moving across the seam), even though the neighbor's own data didn't
   * change. To fix that without redundant rebuilds, this marks `id` and its loaded
   * expandDirty() neighborhood dirty in a shared set, coalesced by the same once-per-frame
   * throttle pattern scheduleNearRebuild() uses, and flushed by rebuildDirtyChunks() — so N
   * chunks changing in the same tick still rebuild each affected texture at most once per frame.
   */
  refreshChunk(id: number): void {
    const chunk = this.store.state.chunks.get(id);
    if (!chunk) {
      const existing = this.chunkSprites.get(id);
      if (existing) {
        this.chunksContainer.removeChild(existing);
        existing.destroy({ texture: true, textureSource: true });
        this.chunkSprites.delete(id);
      }
      this.dropFarRivers(id);
      return;
    }

    const meta = this.store.state.meta;
    const chunksX = meta?.chunksX ?? 0;
    const chunksY = meta?.chunksY ?? 0;
    const dirtyIds = chunksX > 0 && chunksY > 0 ? expandDirty(id, chunksX, chunksY) : [id];
    for (const dirtyId of dirtyIds) {
      if (this.store.state.chunks.has(dirtyId)) {
        this.dirtyChunks.add(dirtyId);
      }
    }
    this.scheduleChunkFlush();

    this.scheduleMarkersRefresh();
    // Chunk contents (terrain/owner/control) feed the near-mode fill color too, so a chunk
    // refresh (e.g. a tick update) must repaint it just like it repaints the far-mode texture.
    this.scheduleNearRebuild();
  }

  /** Rebuilds every currently-loaded chunk (e.g. after the initial bulk load). */
  refreshAll(): void {
    for (const id of this.store.state.chunks.keys()) {
      this.dirtyChunks.add(id);
    }
    this.scheduleChunkFlush();
    this.scheduleMarkersRefresh();
    this.scheduleNearRebuild();
  }

  /** Rebuilds the far-mode texture for every currently-dirty chunk id exactly once, then clears the set. */
  private rebuildDirtyChunks(): void {
    const ids = [...this.dirtyChunks];
    this.dirtyChunks.clear();
    for (const id of ids) {
      this.rebuildChunkTexture(id);
    }
  }

  /**
   * Rebuilds the texture+sprite for a single loaded chunk. Never call directly — go through
   * refreshChunk()/refreshAll(), which mark the right set of chunk ids dirty (including
   * neighbors whose baked front-darkening can depend on this chunk's data) and coalesce the
   * actual rebuild via rebuildDirtyChunks().
   */
  private rebuildChunkTexture(id: number): void {
    const chunk = this.store.state.chunks.get(id);
    if (!chunk) return; // unloaded since being marked dirty; refreshChunk's own !chunk branch already tore down its sprite

    const meta = this.store.state.meta;
    // Front/border baking needs the full grid's width/height to resolve neighbors and
    // cross-chunk owner lookups; in practice meta is always set before any chunk is loaded (see
    // main.ts's startGame), so this bails only in the theoretical case of a chunk arriving before
    // meta — it'll be repainted by the refreshAll() that follows meta finally loading.
    if (!meta) return;

    const empireColors = buildEmpireColors(this.store);
    const texture = chunkTexture(chunk, empireColors, meta, this.ownerLookup(meta), this.farScaleMode);

    let sprite = this.chunkSprites.get(id);
    if (!sprite) {
      sprite = new Sprite(texture);
      sprite.position.set(chunk.cx * CHUNK_SIZE, chunk.cy * CHUNK_SIZE);
      sprite.width = CHUNK_SIZE;
      sprite.height = CHUNK_SIZE;
      this.chunksContainer.addChild(sprite);
      this.chunkSprites.set(id, sprite);
    } else {
      const old = sprite.texture;
      sprite.texture = texture;
      old.destroy(true);
    }

    this.rebuildFarRivers(id, chunk, meta);
  }

  /** Removes and destroys one chunk's far-mode river polylines. */
  private dropFarRivers(id: number): void {
    const existing = this.farRiverGraphics.get(id);
    if (!existing) return;
    this.farRiversContainer.removeChild(existing);
    existing.destroy();
    this.farRiverGraphics.delete(id);
  }

  /**
   * (Re)strokes one chunk's far-mode river polylines (#692), at the width the current scale calls
   * for. Rebuilt with the chunk's texture — the edge plane arrives in the same payload the
   * terrain does — and again when the camera makes the stroke a different width.
   *
   * Bridges are deliberately not marked out here: at under 2 px/hex the near-mode bar across the
   * line is noise, and near mode draws it the moment the player zooms in far enough to care.
   */
  private rebuildFarRivers(id: number, chunk: Chunk, meta: Meta): void {
    const segments = farRiverSegments(chunk, meta.width);
    this.dropFarRivers(id);
    if (segments.length === 0) return;

    const g = new Graphics();
    for (const [x1, y1, x2, y2] of segments) {
      g.moveTo(x1, y1).lineTo(x2, y2);
    }
    g.stroke({ width: farRiverWidth(this.camera.scale), color: RIVER_INK });
    this.farRiversContainer.addChild(g);
    this.farRiverGraphics.set(id, g);
  }

  /** Restrokes every loaded chunk's rivers — the width is scale-dependent (see farRiverWidth). */
  private restrokeFarRivers(): void {
    const meta = this.store.state.meta;
    if (!meta) return;
    for (const [id, chunk] of this.store.state.chunks) {
      this.rebuildFarRivers(id, chunk, meta);
    }
  }

  /** Inverse of the render transform: screen point -> hex id, or null when outside the world. */
  hexAt(screenX: number, screenY: number): number | null {
    const meta = this.store.state.meta;
    if (!meta) return null;

    const worldX = this.camera.x + screenX / this.camera.scale;
    const worldY = this.camera.y + screenY / this.camera.scale;
    return pixelToHex(worldX, worldY, meta.width, meta.height);
  }

  /**
   * Screen point -> the hex a tap means: the viewer's OWN force marker drawn under it, else the
   * hex under the point. Own markers have a screen-px size floor so they stay findable when
   * zoomed out, and without a matching floor here the visible dot was far bigger than the thing
   * you could hit (#420).
   *
   * `widen` opts into #445's 44 px pick target, and belongs to the IDLE tap only — see
   * [tapTargetHexAt]. It replaced a `forceAt() ?? hexAt()` pair at main.ts's one call site so
   * that the rule lives in one testable place rather than in the caller's punctuation.
   */
  tapHexAt(screenX: number, screenY: number, widen: boolean): number | null {
    const meta = this.store.state.meta;
    if (!meta) return null;

    const worldX = this.camera.x + screenX / this.camera.scale;
    const worldY = this.camera.y + screenY / this.camera.scale;
    if (!meta.me) return pixelToHex(worldX, worldY, meta.width, meta.height);
    return tapTargetHexAt(worldX, worldY, 1 / this.camera.scale, meta.me, meta.width, meta.height, widen);
  }

  /**
   * Draws small waypoint markers over `hexes` in the given overlay style, replacing only that
   * style's previous drawing — the other style's overlay (e.g. dest mode's routed "path" plus its
   * "target" goal marker) is left in place, so the two can be shown simultaneously.
   */
  setOverlay(hexes: number[], style: OverlayStyle): void {
    const existing = this.overlayGraphics.get(style);
    if (existing) {
      this.overlayContainer.removeChild(existing);
      existing.destroy();
      this.overlayGraphics.delete(style);
    }
    if (hexes.length === 0) return;

    const meta = this.store.state.meta;
    if (!meta) return;

    const color = OVERLAY_COLORS[style];
    const centers = hexes.map((h) => hexCenter(h, meta.width));

    const g = new Graphics();
    if (centers.length > 1) {
      g.moveTo(centers[0].x, centers[0].y);
      for (const c of centers.slice(1)) {
        g.lineTo(c.x, c.y);
      }
      g.stroke({ width: 0.15, color, alpha: 0.9 });
    }
    if (style === "target") {
      // A ring, open in the middle (#973): whatever the route drew on this hex — the yellow
      // waypoint dot, or #964's red danger mark — shows through it, so the destination reads
      // safe or in danger at a glance instead of red either way. Sized past the danger mark
      // (drawRouteMarks' 4.5px contact ring) so it frames it rather than covering it.
      const perPx = 1 / this.camera.scale;
      const r = Math.max(0.45, 8 * perPx);
      for (const c of centers) {
        g.circle(c.x, c.y, r).stroke({ width: Math.max(0.08, 2 * perPx), color, alpha: 0.95 });
      }
    } else {
      for (const c of centers) {
        g.circle(c.x, c.y, 0.25).fill({ color });
      }
    }
    // The route being planned gets the danger tiers live (#964): its first tick-stand is the leg
    // the player can still change, and until now nothing marked it. Danger only — the waypoint
    // dots above already mark every hex, so a plain notch would add nothing.
    if (style === "path") {
      const perPx = 1 / this.camera.scale;
      this.drawRouteMarks(g, routeMarks(this.store.state, hexes), Math.min(0.1, 2 * perPx), null);
    }
    this.overlayContainer.addChild(g);
    this.overlayGraphics.set(style, g);
  }

  /**
   * Redraws own armies' executing routes: faint always-on, emphasized when selected, with
   * per-tick notches and a destination marker.
   *
   * Own armies only, and that is a protocol fact rather than a choice here: PublicArmyDto
   * deliberately carries no `path`, so another empire's route is not merely hidden — it never
   * reaches the client at all.
   *
   * Widths and radii are screen-px capped like the markers, so a route stays a hairline when
   * zoomed out instead of swelling into a smear across the map.
   */
  private refreshRoutes(): void {
    this.routesContainer.removeChildren().forEach((c) => c.destroy());
    const meta = this.store.state.meta;
    if (!meta?.me) return;
    const perPx = 1 / this.camera.scale;
    const sel = this.store.state.selection;

    for (const army of meta.me.armies) {
      if (army.path.length === 0) continue;
      const selected = sel?.kind === "army" && sel.id === army.id;
      const centers = [army.hex, ...army.path].map((h) => hexCenter(h, meta.width));
      const width = Math.min(selected ? 0.18 : 0.1, (selected ? 3 : 2) * perPx);
      const alpha = selected ? 0.95 : 0.4;

      const g = new Graphics();
      g.moveTo(centers[0].x, centers[0].y);
      for (const c of centers.slice(1)) g.lineTo(c.x, c.y);
      g.stroke({ width, color: 0xffffff, alpha });

      // Per-tick notches and the danger tiers (#307, #315), through the one path every route the
      // map draws now shares (#964) — see drawRouteMarks.
      const { walk, danger } = routeMarks(this.store.state, army.path);
      this.drawRouteMarks(g, { walk, danger }, width, alpha);

      // Destination marker + ETA text, selected army only: every army drawing its own ETA would
      // paper the map with labels.
      const dest = centers[centers.length - 1];
      if (selected) {
        const r = Math.max(0.5, 7 * perPx);
        // The marker inherits the danger color when the destination is a flagged stand (#315):
        // it draws over the notch it marks, so leaving it white would paint the warning out at
        // exactly the moment the player is looking at this route.
        const destHex = army.path[army.path.length - 1];
        const destDanger = danger.boundaryHexes.has(destHex) || danger.contactStands.has(destHex);
        const dc = destDanger ? 0xff4040 : 0xffffff;
        g.circle(dest.x, dest.y, r).stroke({ width, color: dc, alpha: 0.95 });
        g.circle(dest.x, dest.y, r * 0.35).fill({ color: dc, alpha: 0.95 });
        if (walk) {
          const label = new Text({
            text: `~${walk.ticks} ${walk.ticks === 1 ? "tick" : "ticks"}`,
            style: { fill: 0xffffff, fontSize: 13, stroke: { color: 0x000000, width: 3 } }
          });
          label.scale.set(perPx); // world-space container, so counter-scale to hold 13 screen px
          // ABOVE the destination, not beside it. Beside means "along the route", which is
          // exactly where the route's continuation and any queued ghost of the next move run —
          // the label and the thing it describes were colliding.
          label.anchor.set(0.5, 1);
          label.position.set(dest.x, dest.y - r - 3 * perPx);
          this.routesContainer.addChild(label);
        }
      }
      this.routesContainer.addChild(g);
    }

    // Queued-but-not-yet-ticked orders, drawn dashed so "ordered" never reads as "under way".
    // pending ++ submitted: both are unreal from the map's point of view until a tick lands.
    const ghosts = ghostsFromOrders(
      [...this.store.state.pendingOrders, ...this.store.state.submittedOrders],
      meta
    );
    const gg = new Graphics();
    const ghostWidth = Math.min(0.1, 2 * perPx);
    for (const ghost of ghosts) {
      if (ghost.kind === "route") {
        const pts = [ghost.startHex, ...ghost.path].map((h) => hexCenter(h, meta.width));
        dashedPolyline(gg, pts, 0.35, 0.25);
        // The confirmed order's first tick-stand is the one it can still be cancelled before
        // (#964): same notches and danger tiers as a march under way, on a Graphics of its own so
        // its fills and rings do not join the dashed line's single stroke below.
        const marks = new Graphics();
        this.drawRouteMarks(marks, routeMarks(this.store.state, ghost.path), ghostWidth, 0.55);
        this.routesContainer.addChild(marks);
      } else {
        const c = hexCenter(ghost.hex, meta.width);
        if (ghost.kind === "garrison") {
          const half = Math.max(0.28, 4.5 * perPx);
          gg.rect(c.x - half, c.y - half, 2 * half, 2 * half);
        } else {
          const label = new Text({
            text: `+${ghost.strength}`,
            style: { fill: 0xffffff, fontSize: 12, stroke: { color: 0x000000, width: 3 } }
          });
          label.scale.set(perPx);
          // Offset by the capital's OWN radius (halo included), not a hand-picked constant. A
          // fixed 0.35-world / 9-screen-px offset cleared the marker only while zoom kept the
          // capital small; past ~13 px/hex the capital's 0.45 world radius overtook it and the
          // label's baseline sat back inside the circle. A recruit ghost always lands on the own
          // capital, so the halo is always drawn and always has to be cleared.
          const capR = markerWorldRadius(0.45, MIN_ARMY_SCREEN_PX, perPx);
          label.anchor.set(0.5, 1);
          label.position.set(c.x, c.y - capR * CAPITAL_HALO_SCALE - 3 * perPx);
          label.alpha = 0.75;
          this.routesContainer.addChild(label);
        }
      }
    }
    gg.stroke({ width: ghostWidth, color: 0xffffff, alpha: 0.55 });
    this.routesContainer.addChild(gg);
  }

  /**
   * The per-tick notches and danger marks for one route, into `g` (issue #964: one drawing path
   * for the march under way, the confirmed order and the route being planned, so they cannot
   * drift again). `width` is the route line's own width; `notchAlpha` null draws danger only.
   *
   * Danger marks (#307): a boundary notch on a foreign-force hex is a certain engagement —
   * MovementPass finishes before BattlePass, so where the army STANDS each tick is where it
   * fights. Red, and sized past the ordinary notch so it reads at far zoom too. A mid-tick transit
   * through an occupied hex cannot itself fight but is one hiccup away, so it gets a dimmer open
   * ring. See danger.ts for the tiers.
   */
  private drawRouteMarks(g: Graphics, { walk, danger }: RouteMarks, width: number, notchAlpha: number | null): void {
    const meta = this.store.state.meta;
    if (!meta) return;
    const perPx = 1 / this.camera.scale;
    // Per-tick notches: a dot on the hex the army ends each tick on. Null walk (unloaded chunk, or
    // a route the sim would stall on) means no notches rather than wrong ones.
    if (walk) {
      // Sized against the route's OWN width rather than capped at a world constant: the old
      // min(0.14, ...) was ~0.7 screen px at far zoom (sub-pixel) and merely a bulge in a line of
      // comparable width near in. A notch has to out-measure the line it marks (#153).
      const notchR = Math.max(width * 1.8, 3 * perPx);
      for (const segment of walk.segments) {
        const endHex = segment[segment.length - 1];
        const end = hexCenter(endHex, meta.width);
        if (danger.boundaryHexes.has(endHex) || danger.contactStands.has(endHex)) {
          // On the foe, or within battle contact range of one (#315 — the shape of every combat
          // death #314 measured): the army ENDS a tick where fights happen. Same red either way;
          // the ring below distinguishes the on-foe case.
          g.circle(end.x, end.y, notchR * 1.4).fill({ color: 0xff4040, alpha: 0.95 });
        } else if (notchAlpha !== null) {
          g.circle(end.x, end.y, notchR).fill({ color: 0xffffff, alpha: notchAlpha });
        }
      }
    }
    // The mark itself is a ring AROUND the occupied hex, sized past the force marker standing
    // there — markers render above routes, so anything smaller vanishes underneath the very foe it
    // warns about. Boundary tier: solid, bright; transit tier: thinner, dimmer.
    for (const hex of danger.contactStands) {
      // Without walk segments only the destination is a known stand — mark it; with them this
      // duplicates the red notch above at worst (same spot, same color).
      const c = hexCenter(hex, meta.width);
      g.circle(c.x, c.y, Math.max(width * 2.5, 4.5 * perPx)).fill({ color: 0xff4040, alpha: 0.95 });
    }
    const ringR = Math.max(0.55, 10 * perPx);
    for (const hex of danger.boundaryHexes) {
      const c = hexCenter(hex, meta.width);
      g.circle(c.x, c.y, ringR).stroke({ width: Math.max(0.12, 3 * perPx), color: 0xff4040, alpha: 0.95 });
    }
    for (const hex of danger.transitHexes) {
      const c = hexCenter(hex, meta.width);
      g.circle(c.x, c.y, ringR).stroke({ width: Math.max(0.06, 1.5 * perPx), color: 0xff4040, alpha: 0.65 });
    }
  }

  /**
   * Redraws the ring around whatever is selected (store.state.selection), or clears it when
   * nothing is. Armies get a circle, garrisons a square — shape carries the kind, so the ring is
   * readable without reference to the panel.
   *
   * Sized off the camera the way refreshMarkers is, NOT at a fixed world size: the old fixed
   * 0.8-world-unit / 0.06-stroke ring shrank to sub-pixel at far zoom, which is the "ring actually
   * visible" half of this task. Floors keep it at least ~10 screen px; a dark outline under the
   * white stroke keeps it legible over pale terrain.
   */
  private refreshSelection(): void {
    this.selectionContainer.removeChildren().forEach((c) => c.destroy());

    const meta = this.store.state.meta;
    const sel = this.store.state.selection;
    if (!meta || !sel) return;

    const perPx = 1 / this.camera.scale;
    const ring = new Graphics();
    const stroke = Math.min(0.12, MAX_STROKE_SCREEN_PX * perPx);
    const outline = Math.min(0.05, 1.5 * perPx);

    if (sel.kind === "army") {
      // meta.me first so it still resolves mid-route, before a tick has moved it; the public
      // per-empire forces list covers armies that are not mine.
      const army =
        meta.me?.armies.find((a) => a.id === sel.id) ??
        meta.forces.flatMap((f) => f.armies).find((a) => a.id === sel.id);
      if (!army) return;
      const c = hexCenter(army.hex, meta.width);
      // 16, not 10: at far zoom the army marker is itself ~10 screen px, so a 10 px ring landed
      // on the marker's own edge instead of reading as a ring around it (Georg's ruling, #151).
      const r = Math.max(0.8, 16 * perPx);
      ring.circle(c.x, c.y, r + stroke).stroke({ width: outline, color: 0x000000, alpha: 0.9 });
      ring.circle(c.x, c.y, r).stroke({ width: stroke, color: 0xffffff, alpha: 0.95 });
    } else {
      const garrison = meta.me?.garrisons.find((g) => g.id === sel.id);
      if (!garrison) return;
      const c = hexCenter(garrison.hex, meta.width);
      const half = Math.max(0.7, 9 * perPx);
      ring
        .rect(c.x - half - stroke, c.y - half - stroke, 2 * (half + stroke), 2 * (half + stroke))
        .stroke({ width: outline, color: 0x000000, alpha: 0.9 });
      ring
        .rect(c.x - half, c.y - half, 2 * half, 2 * half)
        .stroke({ width: stroke, color: 0xffffff, alpha: 0.95 });
    }
    this.selectionContainer.addChild(ring);
  }

  /**
   * Applies the camera transform to the world container, first clamping the
   * camera to the world bounds known from meta (or centering it if the
   * world is smaller than the viewport). Call after any camera change
   * (pan/zoom) and after the viewport resizes.
   *
   * Also switches far/near render mode by Camera.scale and, in near mode,
   * schedules a (throttled) rebuild of the vector hex layer — this is the
   * "camera-change path" the near-mode Graphics rebuilds through.
   */
  syncCamera(): void {
    const meta = this.store.state.meta;
    if (meta) {
      // fitTo before clamp, in that order: the zoom floor is derived from world + viewport
      // (issue #421), so it has to be current before the pan clamp reads the scale it produces.
      this.camera.fitTo(meta.width, meta.height, this.app.screen.width, this.app.screen.height);
      this.camera.clamp(meta.width, meta.height, this.app.screen.width, this.app.screen.height);
    }
    this.worldContainer.position.set(-this.camera.x * this.camera.scale, -this.camera.y * this.camera.scale);
    this.worldContainer.scale.set(this.camera.scale);

    // Far-mode texel filtering is scale-dependent, and PixiJS 8 lets an existing TextureSource's
    // scaleMode be reassigned in place — so crossing the threshold only has to re-tag the sources,
    // never rebuild the pixel data. Guarded on an actual transition: syncCamera runs on every
    // pointermove of a pan, and walking every chunk sprite each time would be pure waste.
    const farScaleMode = farTextureScaleMode(this.camera.scale);
    if (farScaleMode !== this.farScaleMode) {
      this.farScaleMode = farScaleMode;
      for (const sprite of this.chunkSprites.values()) {
        sprite.texture.source.scaleMode = farScaleMode;
      }
    }

    // Marker opacity is scale-driven (see markerAlpha): the screen-size floor that keeps markers
    // findable while zooming out turns them into territory-covering blobs at the very bottom of
    // the range, so the layer fades there instead. Set on the container rather than per marker,
    // so it costs nothing and can't drift between marker types.
    this.markersContainer.alpha = markerAlpha(this.camera.scale);

    const mode = this.renderMode();
    this.chunksContainer.visible = mode === "far";
    this.nearContainer.visible = mode === "near";

    // Exactly one river layer at any zoom (#692): near mode strokes its own rivers, so an overlay
    // still showing at the boundary would draw every river twice. The stroke is scale-dependent,
    // so crossing into a different width restrokes it — guarded on the width actually changing,
    // not on the scale, for the reason the farScaleMode transition above is.
    const riversVisible = riverLayerVisible(this.camera.scale);
    this.farRiversContainer.visible = riversVisible;
    if (riversVisible) {
      const width = farRiverWidth(this.camera.scale);
      if (width !== this.farRiverWidthBuilt) {
        this.farRiverWidthBuilt = width;
        this.scheduleFarRiverRestroke();
      }
    }

    if (mode === "near") {
      this.scheduleNearRebuild();
    }

    // Markers are drawn in world units and scaled by worldContainer above, so their screen-size
    // cap (see refreshMarkers) must be re-applied on every scale change, not just data refreshes
    // — coalesced to once per animation frame, since camera input can fire faster than that.
    this.scheduleMarkersRefresh();
  }

  /** Far mode: square-texel chunk sprites (cheap, approximate). Near mode: true vector hexagons. */
  private renderMode(): "far" | "near" {
    return this.camera.scale >= NEAR_MODE_MIN_SCALE ? "near" : "far";
  }

  /**
   * Redraws the near-mode vector hex layer for the hexes currently in view
   * (viewport + 1 ring of margin), filled with the same color the far-mode
   * texture would use for that hex and stroked with a border that fades in
   * just past the mode threshold. A second pass then outlines every
   * territory-outline hex (isBorderHex) at 2x the border width in its
   * owner's borderColor, and then every front hex (isFrontHex) at 3x in
   * FRONT_STROKE — both drawn after every fill so the contours sit on top
   * rather than being paved over by a later hex's fill.
   *
   * Front-contour choice: the brief offers tracing just the shared edge
   * segment(s) with the enemy neighbor(s) as the "precise" option, with
   * "stroke the full hex outline of front hexes" explicitly allowed as a
   * simpler, still-correct alternative. This uses the simpler outline
   * approach — it reuses the same hexCorners() polygon the fill pass
   * already computed, needs no shared-corner-pair geometry, and reads just
   * as clearly as a contour where two differently-owned front hexes sit
   * side by side (their outlines' shared edge is drawn twice, which only
   * thickens that seam).
   */
  private rebuildNearMode(): void {
    // The motif layer is pooled and survives the rebuild; everything else here is redrawn from
    // scratch, so only the Graphics are torn down.
    for (const child of this.nearContainer.removeChildren()) {
      if (child !== this.motifsContainer) child.destroy();
    }

    const meta = this.store.state.meta;
    if (!meta) return;

    const scale = this.camera.scale;
    const strokeWidth = 1 / scale;
    // A river must stay visible as the map zooms out: a hairline at world zoom is not a wall a
    // player can plan around. Floor in WORLD units, matching the marker floors' reasoning.
    const riverWidth = Math.max(0.12, 2.5 / scale);
    const strokeAlpha = Math.min(1, (scale - NEAR_MODE_MIN_SCALE) / 10 + 0.3);

    const viewWorldW = this.app.screen.width / scale;
    const viewWorldH = this.app.screen.height / scale;
    const colLo = Math.max(0, Math.floor(this.camera.x) - 1);
    const colHi = Math.min(meta.width - 1, Math.ceil(this.camera.x + viewWorldW) + 1);
    const rowLo = Math.max(0, Math.floor(this.camera.y) - 1);
    const rowHi = Math.min(meta.height - 1, Math.ceil(this.camera.y + viewWorldH) + 1);

    const empireColors = buildEmpireColors(this.store);
    const owner = this.ownerLookup(meta);
    // Two Graphics, not one (round-9 spec §2): the motif sprites go BETWEEN them, so a drawn tile
    // sits on the terrain colour and under every border, seam and river. The per-hex hairline
    // stays with the fill — it is the tiling grid rather than a border, and a motif is inset well
    // clear of it, so splitting it out would only cost a second polygon per hex.
    const fills = new Graphics();
    const g = new Graphics();

    // Released BEFORE anything is placed (issue #793): a pan's entering column should re-use the
    // sprites its leaving column just gave up, and a pool emptied after the placing loop would
    // have allocated a fresh sprite for every one of them and kept the old ones for nobody.
    if (this.atlas) this.releaseMotifsOutside(colLo, colHi, rowLo, rowHi, meta.width);

    const visibleHexes: number[] = [];
    for (let row = rowLo; row <= rowHi; row++) {
      for (let col = colLo; col <= colHi; col++) {
        const hex = row * meta.width + col;
        const resolved = this.resolveHex(hex, meta);
        if (!resolved) continue; // chunk not loaded yet
        visibleHexes.push(hex);

        const fill = localHexFill(resolved.chunk, resolved.local);
        // `close: true` is required here — Graphics.poly()'s default leaves the polygon open,
        // which would fill fine (fill always treats the shape as closed) but skip the 6th
        // stroke edge back to the first corner, leaving each hexagon's border with a gap.
        fills
          .poly(hexCorners(hex, meta.width), true)
          .fill({ color: fill })
          .stroke({ width: strokeWidth, color: 0x000000, alpha: strokeAlpha });

        if (this.atlas) this.placeMotif(hex, resolved, meta);
      }
    }

    // Outline passes run after every fill so a contour sits on top rather than being paved over
    // by a later hex's fill, and in precedence order (borders first, fronts last) so a hex that
    // is both — every front hex is also a border hex — ends up wearing the heavier front stroke.
    for (const hex of visibleHexes) {
      if (!isBorderHex(hex, owner, meta.width, meta.height)) continue;
      const resolved = this.resolveHex(hex, meta);
      if (!resolved) continue;
      const color = borderColor(empireColors.get(resolved.chunk.owner[resolved.local]) ?? 0xffffff);
      g.poly(hexCorners(hex, meta.width), true).stroke({ width: strokeWidth * 2, color });
    }

    for (const hex of visibleHexes) {
      if (!isFrontHex(hex, owner, meta.width, meta.height)) continue;
      g.poly(hexCorners(hex, meta.width), true).stroke({ width: strokeWidth * 3, color: FRONT_STROKE });
    }

    // Rivers last of the ground passes and under the markers (round-8 spec §3): the water runs
    // BETWEEN hexes, so a later hex's fill would pave over a stroke drawn earlier, and a force
    // standing on a bank must still be the thing you see first.
    //
    // Only the three edges each hex OWNS are drawn, which is exactly why the plane stores them
    // that way: every edge is reached once, from one side, with no double-stroking and no way for
    // two neighbours to disagree about where the line is.
    for (const hex of visibleHexes) {
      const resolved = this.resolveHex(hex, meta);
      if (!resolved) continue;
      const byte = resolved.chunk.edges[resolved.local];
      if (byte === 0) continue;
      for (const [dir, shift] of OWNED_EDGE_SLOTS) {
        const state = (byte >> shift) & 0b11;
        if (state === 0) continue;
        const [x1, y1, x2, y2] = edgeCorners(hex, dir, meta.width);
        g.moveTo(x1, y1).lineTo(x2, y2).stroke({ width: riverWidth, color: RIVER_INK });
        if (state !== 2) continue;
        // A bridge is a short bar across the line at its midpoint — the design system's own
        // shape, and the one the Legend describes in those words. The geometry lives in
        // [bridgeBar] so the "short" is a tested fraction rather than a number in a draw call.
        const [bx1, by1, bx2, by2] = bridgeBar(x1, y1, x2, y2);
        g.moveTo(bx1, by1).lineTo(bx2, by2).stroke({ width: riverWidth, color: MARKER_OUTLINE });
      }
    }

    // Last, once the placing and releasing above have settled the layer's membership: one upload
    // per rebuild that changed something, and none at all for a rebuild that did not (#936).
    this.flushMotifs();

    this.nearContainer.addChild(fills, this.motifsContainer, g);
  }

  /**
   * Makes sure `hex` is wearing its motif, doing as little as the hex's own state allows.
   *
   * A hex that was already showing one keeps its sprite, its position and its texture, and is
   * written to only when its ground changed hands — the tint is the factor `hexFill` applies to
   * the terrain colour, so the motif darkens with the ground rather than floating over it. A hex
   * that has just entered the viewport takes a sprite off the pool, or a new one when the pool is
   * empty, and is placed in full: the variant comes from a hash of the hex id, so it is the same
   * on every client with nothing stored.
   */
  private placeMotif(hex: number, resolved: ResolvedHex, meta: Meta): void {
    if (!this.atlas) return;
    const { chunk, local } = resolved;
    const tint = motifTint(chunk.owner[local] !== 0, chunk.control[local]);

    const standing = this.motifByHex.get(hex);
    if (standing) {
      // Assigned only on a real change: this runs for every visible hex on every frame of a pan
      // (issue #793), and since #936 a write is also an upload the next `update()` has to carry.
      if (standing.tint !== tint) {
        standing.tint = tint;
        this.motifsDirty = true;
      }
      return;
    }

    const cell = this.atlas.cell(chunk.terrain[local], variantFor(hex));
    const { x, y } = hexCenter(hex, meta.width);
    let particle = this.motifPool.pop();
    if (!particle) {
      // Anchor and scale set ONCE, at construction: every cell is the same size, so a later
      // texture swap on a reused particle leaves both correct (see MOTIF_PARTICLE_SCALE).
      particle = new Particle({
        texture: cell,
        anchorX: 0.5,
        anchorY: 0.5,
        scaleX: MOTIF_PARTICLE_SCALE,
        scaleY: MOTIF_PARTICLE_SCALE
      });
    }
    particle.texture = cell;
    particle.x = x;
    particle.y = y;
    particle.tint = tint;
    this.motifsContainer.addParticle(particle);
    this.motifByHex.set(hex, particle);
    this.motifsDirty = true;
  }

  /** Uploads the particle buffers, but only when a rebuild actually changed one of them — the
   *  other half of declaring every property static (issue #936). */
  private flushMotifs(): void {
    if (!this.motifsDirty) return;
    this.motifsContainer.update();
    this.motifsDirty = false;
  }

  /**
   * Takes every motif outside the viewport's hex bounds off the layer and returns it to the pool — a
   * pan's trailing column, or the whole surplus when the window shrinks. Never destroyed: the
   * pool is the point.
   *
   * Bounds rather than the set of hexes actually drawn, because this has to run BEFORE the
   * placing loop for the pool to be worth having, and the bounds are known then while the drawn
   * set is not. The two differ only for a hex whose chunk has not loaded: it keeps the motif it
   * already had rather than flickering, and the chunk's arrival schedules the near rebuild that
   * replaces it (rebuildDirtyChunks). Chunks are replaced in the store, never removed.
   */
  private releaseMotifsOutside(colLo: number, colHi: number, rowLo: number, rowHi: number, width: number): void {
    for (const [hex, particle] of this.motifByHex) {
      const col = hex % width;
      const row = (hex - col) / width;
      if (col >= colLo && col <= colHi && row >= rowLo && row <= rowHi) continue;
      // Removed rather than hidden: a particle has no `visible` of its own, and leaving it in the
      // container would keep it in the upload and on screen. The pool is still the point — the
      // object is kept, only its membership ends.
      this.motifsContainer.removeParticle(particle);
      this.motifPool.push(particle);
      this.motifByHex.delete(hex);
      this.motifsDirty = true;
    }
  }

  /** Resolves global hex id `hex` to its chunk + local index within it, or null if that chunk isn't loaded yet. */
  private resolveHex(hex: number, meta: Meta): ResolvedHex | null {
    const col = hex % meta.width;
    const row = Math.floor(hex / meta.width);
    const cx = Math.floor(col / CHUNK_SIZE);
    const cy = Math.floor(row / CHUNK_SIZE);
    const chunk = this.store.state.chunks.get(chunkId(cx, cy, meta.chunksX));
    if (!chunk) return null;

    const lx = col % CHUNK_SIZE;
    const ly = row % CHUNK_SIZE;
    return { chunk, local: ly * CHUNK_SIZE + lx };
  }

  /**
   * Owner-lookup for isFrontHex that crosses chunk boundaries via
   * resolveHex, returning 0 (neutral) for a hex whose chunk isn't loaded
   * yet — per isFrontHex's contract, an unknown neighbor never registers as
   * a front.
   */
  private ownerLookup(meta: Meta): (hex: number) => number {
    return (hex: number) => {
      const resolved = this.resolveHex(hex, meta);
      return resolved ? resolved.chunk.owner[resolved.local] : 0;
    };
  }

  /**
   * Redraws every non-eliminated empire's capital plus every empire's
   * army/garrison positions from meta.forces. There is no fog of war (see
   * spec): all forces are visible to everyone, each tinted in its owning
   * empire's color. The viewer's own forces (meta.me.empireId) are drawn
   * slightly larger with a thicker white border so they stand out among
   * the rest.
   *
   * Every world-space radius below is passed through markerRadius(), which clamps the ON-SCREEN
   * size into [minPx, MAX_MARKER_SCREEN_PX] — the cap stops markers exploding into
   * screen-filling circles at high zoom, and the floor stops them vanishing into specks at low
   * zoom, since they're drawn in world units under a container that's uniformly scaled by
   * Camera.scale. Stroke widths go through strokeWidth() for the same reason. Every marker also
   * gets a MARKER_OUTLINE ring just outside its white stroke, and the viewer's own forces get the
   * halo ring the own capital already had. Requested again from syncCamera() (not just chunk
   * refreshes) so the cap stays correct live as the player zooms, not just as of the last data
   * change. Always reached via scheduleMarkersRefresh (once per animation frame): this destroys
   * and rebuilds every marker Graphics, which at larger force counts is too expensive to run
   * per input event.
   */
  private refreshMarkers(): void {
    this.markersContainer.removeChildren().forEach((c) => c.destroy());

    const meta = this.store.state.meta;
    if (!meta) return;

    const empireColors = buildEmpireColors(this.store);
    const myEmpireId = meta.me?.empireId ?? null;
    // World units per CSS px at the current zoom — every screen-space bound below converts
    // through it, since the markers themselves are drawn in world units.
    const perPx = 1 / this.camera.scale;
    const markerRadius = (worldRadius: number, minPx: number): number =>
      markerWorldRadius(worldRadius, minPx, perPx);
    const strokeWidth = (world: number): number => Math.min(world, MAX_STROKE_SCREEN_PX * perPx);
    /** Dark ring hugging the outside of a circular marker's white stroke. */
    const outlineCircle = (g: Graphics, x: number, y: number, r: number, border: number): void => {
      g.circle(x, y, r + border).stroke({ width: strokeWidth(0.05), color: MARKER_OUTLINE });
    };
    /** The icon glyph centered in a marker (design-system application): skipped while the
     *  texture is still rasterizing and below the readability floor, where the bare shape
     *  still carries kind and owner as it always did. Tint follows the fill's luminance so
     *  the glyph reads on the bright half of the empire palette too. */
    const addGlyph = (
      texture: Texture | undefined,
      c: { x: number; y: number },
      side: number,
      screenPx: number,
      fill: number
    ): void => {
      if (!texture || !glyphVisible(screenPx)) return;
      const sprite = new Sprite(texture);
      sprite.anchor.set(0.5);
      sprite.position.set(c.x, c.y);
      sprite.width = side;
      sprite.height = side;
      sprite.tint = glyphTint(fill);
      this.markersContainer.addChild(sprite);
    };

    /** The force markers' sizes for one owner — one definition for the force loop, the capital
     *  that must stay larger than them, and the badge that sits on their corner. */
    const forceSizes = (isMine: boolean) => ({
      armyRadius: markerRadius(isMine ? OWN_ARMY_WORLD_RADIUS : 0.26, isMine ? MIN_ARMY_SCREEN_PX : MIN_ENEMY_SCREEN_PX),
      armyBorder: strokeWidth(isMine ? 0.1 : 0.05),
      // Garrisons floor at MIN_ENEMY_SCREEN_PX whoever owns them — see its docstring.
      garrisonHalf: markerRadius(isMine ? OWN_GARRISON_WORLD_HALF : 0.22, MIN_ENEMY_SCREEN_PX),
      garrisonBorder: strokeWidth(isMine ? 0.1 : 0.05)
    });
    // What each hex holding forces carries (issue #1033): read by the capital, which must stay
    // visible under a stack, and by the count badges drawn over the forces.
    const stacks = hexMarkers(meta);
    /** How far the forces on `hex` reach from its centre along an axis — the circle's radius, the
     *  square's half-side — which is what a capital circle must exceed to show around them. */
    const stackExtent = (hex: number): number => {
      let extent = 0;
      for (const s of stacks.get(hex)?.stacks ?? []) {
        const z = forceSizes(s.empireId === myEmpireId);
        if (s.armies > 0) extent = Math.max(extent, z.armyRadius + z.armyBorder);
        if (s.garrisons > 0) extent = Math.max(extent, z.garrisonHalf + z.garrisonBorder);
      }
      return extent;
    };

    /** Each drawn capital's radius, so a badge on its hex sits off the circle, not across it. */
    const capitalRadii = new Map<number, number>();
    for (const empire of meta.empires) {
      if (empire.eliminated) continue;
      const c = hexCenter(empire.capitalHex, meta.width);
      const color = empireColors.get(empire.id) ?? 0xffffff;
      const isOwnCapital = empire.id === myEmpireId;
      // A RIVAL's capital is never smaller than what stands on it (issue #1033): the circle shows
      // as a ring around the stack, so "capital + forces" never draws as a lone force. Enemy
      // capitals and enemy forces share one floor, which is exactly where the square covered the
      // circle. The own capital is left alone: it wears its halo whatever stands on it, and an army
      // at home is the most-seen marker in the game.
      const baseRadius = markerRadius(0.45, isOwnCapital ? MIN_ARMY_SCREEN_PX : MIN_ENEMY_SCREEN_PX);
      const capitalRadius = isOwnCapital ? baseRadius : capitalRadiusOverStack(baseRadius, stackExtent(empire.capitalHex));
      capitalRadii.set(empire.capitalHex, capitalRadius);
      const capitalBorder = strokeWidth(0.08);

      const g = new Graphics();

      // Own capital: add a white ring (halo) at 1.6x the (already-clamped) capital radius, so the
      // halo:capital proportion holds even once zoom has clamped the capital's own size.
      if (isOwnCapital) {
        g.circle(c.x, c.y, capitalRadius * CAPITAL_HALO_SCALE).stroke({ width: capitalBorder, color: 0xffffff });
      }

      // Capital marker: filled circle with crosshairs (crossExtent keeps its original 2/3-of-
      // radius proportion to capitalRadius once clamped).
      const crossExtent = capitalRadius * (0.3 / 0.45);
      g.circle(c.x, c.y, capitalRadius)
        .fill({ color })
        .stroke({ width: capitalBorder, color: 0xffffff });
      g.moveTo(c.x - crossExtent, c.y).lineTo(c.x + crossExtent, c.y).stroke({ width: capitalBorder, color: 0xffffff });
      g.moveTo(c.x, c.y - crossExtent).lineTo(c.x, c.y + crossExtent).stroke({ width: capitalBorder, color: 0xffffff });
      outlineCircle(g, c.x, c.y, capitalRadius, capitalBorder);
      this.markersContainer.addChild(g);
    }

    // Cities, between the capitals and the forces (round-7 spec §2). Under the forces because a
    // city is a PLACE: an army standing on one must not be hidden by it, and the marker is the
    // ground the army is standing on.
    //
    // Only discovered cities are ever on the wire (the server keeps the secret), so everything in
    // this list is safe to draw. `?? []` because a pre-epic server sends no `cities` at all.
    for (const city of meta.cities ?? []) {
      const c = hexCenter(city.hex, meta.width);
      // Neutral ink until somebody holds it; a held city wears its owner's BORDER tone, which is
      // already the map's way of saying "this is theirs" (the territory edge uses it).
      const held = city.ownerEmpireId !== 0;
      const fill = held ? borderColor(empireColors.get(city.ownerEmpireId) ?? 0xffffff) : CITY_NEUTRAL;
      // The OWN-ARMY floor (8 px), not the enemy one (4.5): spec §2 asks for a city to be
      // findable at world zoom, and at 4.5 px the two cities were specks beside the capital —
      // smaller than the garrison squares around them, with the neutral one nearly lost in the
      // pale terrain (review on PR #669 read it off the frames). A city is a place on the map,
      // not a force whose importance depends on whose it is.
      const radius = markerRadius(CITY_WORLD_RADIUS, MIN_ARMY_SCREEN_PX);
      const border = strokeWidth(0.07);

      const g = new Graphics();
      g.poly(hexagonPoints(c.x, c.y, radius))
        .fill({ color: fill })
        .stroke({ width: border, color: 0xffffff });
      // The dark ring the circular markers get from outlineCircle, drawn as a hexagon so the
      // shape reads at the sizes where the outline is most of what is visible.
      g.poly(hexagonPoints(c.x, c.y, radius + border)).stroke({ width: strokeWidth(0.05), color: MARKER_OUTLINE });
      this.markersContainer.addChild(g);

      const screenPx = radius / perPx;
      addGlyph(glyphTextures?.city, c, radius * 1.2, screenPx, fill);

      // The name, past a zoom threshold (spec §2). Gated on the marker's NATURAL size, not the
      // clamped `screenPx`: the floor that keeps a distant city findable must not also prop up a
      // label nobody can use, and once the floor became MIN_ARMY_SCREEN_PX — the same number as
      // GLYPH_MIN_SCREEN_PX, compared with >= — gating on `screenPx` made the label unconditional
      // and every discovered city wrote its name across the world view (review on PR #669).
      //
      // The plan asked for "the same zoom threshold as the capital label", but no capital label
      // exists to share one with, so the threshold is the glyph's own readability floor: if a
      // marker is naturally big enough to carry its icon, it is big enough to carry a short name.
      if (cityLabelVisible(perPx)) {
        const label = new Text({
          text: city.name,
          style: { fill: 0xffffff, fontSize: 12, stroke: { color: 0x000000, width: 3 } }
        });
        label.scale.set(perPx);
        label.anchor.set(0.5, 1);
        label.position.set(c.x, c.y - radius - 3 * perPx);
        this.markersContainer.addChild(label);
      }
    }

    // Battle indicators under the force markers (issue #179): a starburst at every hex where an
    // own force is engaged per the latest report. Drawn before the force loop so each marker
    // sits inside its burst — the spikes radiating out from under the marker are the signal.
    const engagedHexes = battleHexes(meta, myEngagements(this.store.state.lastReport, myEmpireId ?? undefined));
    for (const hex of engagedHexes) {
      const c = hexCenter(hex, meta.width);
      const outer = Math.max(Math.min(0.95, MAX_BATTLE_SCREEN_PX * perPx), MIN_BATTLE_SCREEN_PX * perPx);
      const inner = outer * BATTLE_INNER_SCALE;
      const pts: number[] = [];
      for (let i = 0; i < BATTLE_POINTS * 2; i++) {
        const r = i % 2 === 0 ? outer : inner;
        const a = (Math.PI * i) / BATTLE_POINTS - Math.PI / 2;
        pts.push(c.x + r * Math.cos(a), c.y + r * Math.sin(a));
      }
      const g = new Graphics();
      g.poly(pts).fill({ color: BATTLE_COLOR, alpha: 0.9 }).stroke({ width: strokeWidth(0.05), color: MARKER_OUTLINE });
      this.markersContainer.addChild(g);
    }

    // Own forces draw LAST: mid-battle two empires' forces share a hex (that coexistence is the
    // whole subject of issue #179), and whoever draws second buries the other. The viewer's own
    // marker is the one the panel's rows and the burst are talking about, so it must be the one
    // on top.
    const forcesEnemiesFirst = [...meta.forces].sort(
      (a, b) => Number(a.empireId === myEmpireId) - Number(b.empireId === myEmpireId)
    );
    for (const force of forcesEnemiesFirst) {
      const color = empireColors.get(force.empireId) ?? 0xffffff;
      const isMine = force.empireId === myEmpireId;
      const { armyRadius, armyBorder, garrisonHalf, garrisonBorder } = forceSizes(isMine);

      for (const army of force.armies) {
        const c = hexCenter(army.hex, meta.width);
        const g = new Graphics();
        // Own forces get the same halo construction the own capital uses, so "mine" reads the
        // same way everywhere on the map rather than only on the capital.
        if (isMine) {
          g.circle(c.x, c.y, armyRadius * 1.5).stroke({ width: armyBorder, color: 0xffffff });
        }
        g.circle(c.x, c.y, armyRadius).fill({ color }).stroke({ width: armyBorder, color: 0xffffff });
        outlineCircle(g, c.x, c.y, armyRadius, armyBorder);
        this.markersContainer.addChild(g);
        addGlyph(glyphTextures?.army, c, armyRadius * GLYPH_ARMY_SCALE, armyRadius / perPx, color);
      }
      for (const garrison of force.garrisons) {
        const c = hexCenter(garrison.hex, meta.width);
        const g = new Graphics();
        if (isMine) {
          const halo = garrisonHalf * 1.5;
          g.rect(c.x - halo, c.y - halo, halo * 2, halo * 2).stroke({ width: garrisonBorder, color: 0xffffff });
        }
        g.rect(c.x - garrisonHalf, c.y - garrisonHalf, garrisonHalf * 2, garrisonHalf * 2)
          .fill({ color })
          .stroke({ width: garrisonBorder, color: 0xffffff });
        const outer = garrisonHalf + garrisonBorder;
        g.rect(c.x - outer, c.y - outer, outer * 2, outer * 2)
          .stroke({ width: strokeWidth(0.05), color: MARKER_OUTLINE });
        this.markersContainer.addChild(g);
        addGlyph(glyphTextures?.garrison, c, garrisonHalf * GLYPH_GARRISON_SCALE, garrisonHalf / perPx, color);
      }
    }

    // Count badges, over every marker (issue #1033): the stacked markers draw on one centre, so
    // without a number four armies and a garrison read as whichever glyph came last. One badge per
    // empire on the hex, never pooled across empires — the first on the marker's upper right, a
    // second (two empires mid-battle) mirrored to its upper left. In the owner's colour, so whose
    // count it is reads the way the marker under it does.
    const badgeR = STACK_BADGE_SCREEN_RADIUS * perPx;
    for (const markers of stacks.values()) {
      const c = hexCenter(markers.hex, meta.width);
      // On the upper diagonal, overlapping only the outer rim of whatever is drawn there (the stack,
      // or the capital ringing it), so the marker under the badge still reads as what it is.
      const reach = Math.max(stackExtent(markers.hex), capitalRadii.get(markers.hex) ?? 0);
      const corner = (reach * 0.7 + badgeR) / Math.SQRT2;
      markers.stacks.forEach((s, i) => {
        if (s.badge === null) return;
        const fill = empireColors.get(s.empireId) ?? 0xffffff;
        const x = c.x + (i % 2 === 0 ? 1 : -1) * corner;
        const y = c.y - corner;
        const g = new Graphics();
        g.circle(x, y, badgeR).fill({ color: fill }).stroke({ width: 1.5 * perPx, color: 0xffffff });
        g.circle(x, y, badgeR + 1.5 * perPx).stroke({ width: perPx, color: MARKER_OUTLINE });
        this.markersContainer.addChild(g);
        const label = new Text({
          text: String(s.badge),
          style: { fill: glyphTint(fill), fontSize: STACK_BADGE_FONT_PX, fontWeight: "700" }
        });
        label.scale.set(perPx);
        label.anchor.set(0.5);
        label.position.set(x, y);
        this.markersContainer.addChild(label);
      });
    }
  }
}
