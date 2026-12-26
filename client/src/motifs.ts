import { insetHexCorners, pointInPolygon } from "./hexgeo";
import { motifHighlight, motifInk } from "./colors";

/**
 * The motif generator (round-9 spec §1): one drawn, campaign-map symbol per (terrain, variant),
 * painted into any 2D-ish drawing context.
 *
 * Pure and rendering-free on purpose. Its two callers paint on very different surfaces — the atlas
 * builds all thirty motifs into one offscreen canvas, the Legend draws variant 0 into a 48-px
 * swatch — and its tests paint on neither: they hand it a recorder and assert about the call list.
 * Nothing here knows about Pixi, the map, or ownership; the tint that darkens a motif over owned
 * ground is applied to the sprite, not baked into these strokes.
 */

/** How many motifs each terrain has. A hex picks one by a hash of its id, so the map never tiles. */
export const MOTIF_VARIANTS = 6;

/**
 * How far inside the hex a motif is allowed to draw, as a fraction of hexWidth.
 *
 * The outer 8% belongs to the stroke layer: borders, front seams, rivers and bridge bars are all
 * drawn ON the boundary. A motif that reached the edge would be cut by whichever of those is
 * painted over it — a forest with half a tree against a border is the visible symptom — so the
 * generator both clips to this hexagon and places its strokes clear of it.
 */
export const MOTIF_INSET = 0.08;

/** Stroke widths as fractions of hexWidth (spec §1 "Geometry"), so a motif reads at 14 px and at 256. */
/**
 * Grass was 0.02 and its hex carried a quarter of the ink the others do (issue #798, playtest
 * #797 obs 3). Widened to the trunk's own 0.03 rather than to a new number, and paired with more
 * ticks below — a tick as thick as a mountain's peak stroke would stop being a grass tick.
 */
const GRASS_WIDTH = 0.03;
/**
 * The hairlines inside a hill and a mountain: the highlight arc on a hill's crown, the ridge and
 * cap on a peak. 0.02 — what the grass tick used to be, and the reason this constant exists
 * (review of PR #799): they shared GRASS_WIDTH, so widening grass silently widened them too, and
 * on a mountain that made the ridge and cap as thick as the lit face they are drawn against.
 * They are fine lines for their own reason, not grass, so they no longer move with it.
 */
const FINE_LINE_WIDTH = 0.02;
const TRUNK_WIDTH = 0.03;
const ARC_WIDTH = 0.035;
const PEAK_WIDTH = 0.04;

/**
 * The subset of CanvasRenderingContext2D the generator uses.
 *
 * Narrow deliberately: a real 2D context cannot exist under jsdom, so the tests implement this
 * interface with a recorder. Anything added here has to be worth implementing twice.
 */
export interface MotifCanvas {
  beginPath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  arc(x: number, y: number, r: number, a0: number, a1: number): void;
  closePath(): void;
  stroke(): void;
  fill(): void;
  lineWidth: number;
  /**
   * Wider than the "#rrggbb" strings the generator ever assigns, because that is what
   * CanvasRenderingContext2D declares — narrowing it here would make a real 2D context fail to
   * satisfy the interface, which is the one implementation that has to.
   */
  strokeStyle: string | CanvasGradient | CanvasPattern;
  fillStyle: string | CanvasGradient | CanvasPattern;
  lineCap: CanvasLineCap;
  save(): void;
  restore(): void;
  clip(): void;
}

/**
 * Mulberry32: a 32-bit PRNG in eight lines, returning [0, 1).
 *
 * Seeded rather than `Math.random` because the atlas is built independently on every device and
 * every reload, and all of them must build the SAME one — the same hex has to grow the same forest
 * in a phone frame and in a laptop frame, or a screenshot stops being evidence.
 */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The seed for one motif. Two large primes, so neighbouring (terrain, variant) pairs never collide. */
export function motifSeed(terrain: number, variant: number): number {
  return (terrain * 7919 + variant * 104729) >>> 0;
}

/** A packed 0xRRGGBB colour as the "#rrggbb" string a canvas style takes. */
function cssHex(rgb: number): string {
  return `#${rgb.toString(16).padStart(6, "0")}`;
}

/**
 * A jittered point inside the hex with `clearance` (a fraction of hexWidth) of room around it in
 * every direction, so a shape of that extent drawn at the point cannot reach the inset boundary.
 *
 * The clearance is bought by sampling inside a SMALLER hexagon: shrinking the hexagon by `d`
 * moves its nearest edge inward by `d/2 × hexWidth` (the unit hexagon's apothem is 1/2), hence the
 * factor two, plus a margin so a point can never land exactly on the line the tests check against.
 */
function motifPoint(
  rng: () => number,
  cx: number,
  cy: number,
  hexWidth: number,
  clearance: number
): { x: number; y: number } {
  const inset = Math.min(0.9, MOTIF_INSET + 2.3 * clearance);
  const poly = insetHexCorners(cx, cy, hexWidth, inset);
  const scale = hexWidth * (1 - inset);
  // Rejection sampling over the bounding box: the hexagon fills ~3/4 of it, so this almost always
  // takes one or two draws, and the cap keeps a pathological clearance from spinning.
  for (let i = 0; i < 32; i++) {
    const x = cx + (rng() - 0.5) * scale;
    const y = cy + (rng() - 0.5) * (4 / 3) * scale;
    if (pointInPolygon(x, y, poly)) return { x, y };
  }
  return { x: cx, y: cy };
}

/** A value in [lo, hi) from the generator's own stream. */
const between = (rng: () => number, lo: number, hi: number): number => lo + rng() * (hi - lo);

/** An integer in [lo, hi] — the density bounds in the spec's vocabulary table are all this shape. */
const count = (rng: () => number, lo: number, hi: number): number => lo + Math.floor(rng() * (hi - lo + 1));

const TERRAIN_PLAINS = 1;
const TERRAIN_FOREST = 2;
const TERRAIN_HILLS = 3;
const TERRAIN_MOUNTAIN = 4;

/**
 * Draws one motif for `terrain` and `variant` into a pointy-top hex of `hexWidth` PIXELS centred
 * on (cx, cy). Deterministic: seeded by (terrain, variant) alone, never by position or time.
 */
export function drawMotif(
  ctx: MotifCanvas,
  terrain: number,
  variant: number,
  cx: number,
  cy: number,
  hexWidth: number
): void {
  const rng = mulberry32(motifSeed(terrain, variant));
  const ink = cssHex(motifInk(terrain));
  const highlight = cssHex(motifHighlight(terrain));

  ctx.save();
  ctx.beginPath();
  const hex = insetHexCorners(cx, cy, hexWidth, MOTIF_INSET);
  ctx.moveTo(hex[0], hex[1]);
  for (let i = 1; i < 6; i++) ctx.lineTo(hex[i * 2], hex[i * 2 + 1]);
  ctx.closePath();
  ctx.clip();
  ctx.lineCap = "round";

  switch (terrain) {
    case TERRAIN_PLAINS:
      drawPlains(ctx, rng, cx, cy, hexWidth, ink);
      break;
    case TERRAIN_FOREST:
      drawForest(ctx, rng, cx, cy, hexWidth, ink);
      break;
    case TERRAIN_HILLS:
      drawHills(ctx, rng, cx, cy, hexWidth, ink, highlight);
      break;
    case TERRAIN_MOUNTAIN:
      drawMountain(ctx, rng, cx, cy, hexWidth, ink, highlight);
      break;
    default:
      // Water, and any terrain id the sim grows later: quiet curls are the safe default, the same
      // way hexFill falls back to the water colour rather than to nothing.
      drawWater(ctx, rng, cx, cy, hexWidth, ink);
  }

  ctx.restore();
}

/** Plains: a few short grass ticks and a dot or two. The calm base the other four sit against. */
function drawPlains(ctx: MotifCanvas, rng: () => number, cx: number, cy: number, w: number, ink: string): void {
  ctx.strokeStyle = ink;
  ctx.lineWidth = GRASS_WIDTH * w;
  // 5-7 ticks, where §1's table says 2-3 (issue #798). Two or three fine ticks put ~0.8% of the
  // hex in ink against forest's 8%, hills' 6% and mountain's 4.5%, and a plains hex read as a bare
  // green chip beside its neighbours — the one thing round 9 set out to stop, on the terrain a
  // player crosses most. Density is the only lever that reaches: plains' fill luminance is 154, so
  // even pure black ink at the old coverage lands near a fifth of hills' rendered contrast.
  for (let i = 0, n = count(rng, 5, 7); i < n; i++) {
    const p = motifPoint(rng, cx, cy, w, 0.11);
    const half = between(rng, 0.05, 0.07) * w;
    const lean = between(rng, -0.25, 0.25) * half;
    ctx.beginPath();
    ctx.moveTo(p.x - lean, p.y + half);
    ctx.lineTo(p.x + lean, p.y - half);
    ctx.stroke();
  }

  ctx.fillStyle = ink;
  for (let i = 0, n = count(rng, 1, 2); i < n; i++) {
    const p = motifPoint(rng, cx, cy, w, 0.04);
    ctx.beginPath();
    ctx.arc(p.x, p.y, 0.015 * w, 0, Math.PI * 2);
    ctx.fill();
  }
}

/**
 * Forest: a loose cluster of trees, each either a round canopy on a short trunk or a conifer.
 *
 * The conifer coin is flipped per tree rather than per variant, which puts at least one in nearly
 * every variant (a variant of three all-round trees is a 1-in-8 draw) while keeping the mix
 * uneven enough that six forests never look like six copies.
 */
function drawForest(ctx: MotifCanvas, rng: () => number, cx: number, cy: number, w: number, ink: string): void {
  ctx.strokeStyle = ink;
  ctx.fillStyle = ink;
  for (let i = 0, n = count(rng, 3, 5); i < n; i++) {
    const p = motifPoint(rng, cx, cy, w, 0.21);
    const conifer = rng() < 0.5;
    if (conifer) {
      const h = between(rng, 0.16, 0.2) * w;
      const half = between(rng, 0.05, 0.07) * w;
      ctx.beginPath();
      ctx.moveTo(p.x, p.y - h / 2);
      ctx.lineTo(p.x + half, p.y + h / 2);
      ctx.lineTo(p.x - half, p.y + h / 2);
      ctx.closePath();
      ctx.fill();
      ctx.lineWidth = TRUNK_WIDTH * w;
      ctx.beginPath();
      ctx.moveTo(p.x, p.y + h / 2);
      ctx.lineTo(p.x, p.y + h / 2 + 0.03 * w);
      ctx.stroke();
    } else {
      const r = between(rng, 0.065, 0.085) * w;
      ctx.beginPath();
      ctx.arc(p.x, p.y - r * 0.3, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.lineWidth = TRUNK_WIDTH * w;
      ctx.beginPath();
      ctx.moveTo(p.x, p.y + r * 0.5);
      ctx.lineTo(p.x, p.y + r * 1.2);
      ctx.stroke();
    }
  }
}

/** Hills: nested, offset arcs — the classic campaign-map silhouette — lit along the upper one. */
function drawHills(
  ctx: MotifCanvas,
  rng: () => number,
  cx: number,
  cy: number,
  w: number,
  ink: string,
  highlight: string
): void {
  const p = motifPoint(rng, cx, cy, w, 0.27);
  const n = count(rng, 2, 3);
  const base = between(rng, 0.17, 0.21) * w;
  ctx.lineWidth = ARC_WIDTH * w;
  ctx.strokeStyle = ink;
  for (let i = 0; i < n; i++) {
    const r = base * (1 - 0.2 * i);
    const dx = (i - (n - 1) / 2) * 0.055 * w;
    ctx.beginPath();
    ctx.arc(p.x + dx, p.y + 0.03 * w, r, Math.PI, Math.PI * 2);
    ctx.stroke();
  }
  // The highlight rides just inside the crown of the biggest arc, so the hill has a lit side
  // rather than a second outline. Its radius stays under the silhouette bound on purpose.
  ctx.strokeStyle = highlight;
  ctx.lineWidth = FINE_LINE_WIDTH * w;
  ctx.beginPath();
  ctx.arc(p.x - (n - 1) * 0.0275 * w, p.y + 0.03 * w, base * 0.72, Math.PI * 1.15, Math.PI * 1.6);
  ctx.stroke();
}

/** Mountain: one or two peaks, each with a ridge down a face, a cap line, and a lit face. */
function drawMountain(
  ctx: MotifCanvas,
  rng: () => number,
  cx: number,
  cy: number,
  w: number,
  ink: string,
  highlight: string
): void {
  for (let i = 0, n = count(rng, 1, 2); i < n; i++) {
    const p = motifPoint(rng, cx, cy, w, 0.19);
    const h = between(rng, 0.24, 0.3) * w;
    const half = between(rng, 0.12, 0.15) * w;
    const apexY = p.y - h / 2;
    const baseY = p.y + h / 2;

    ctx.strokeStyle = ink;
    ctx.lineWidth = PEAK_WIDTH * w;
    ctx.beginPath();
    ctx.moveTo(p.x, apexY);
    ctx.lineTo(p.x + half, baseY);
    ctx.lineTo(p.x - half, baseY);
    ctx.closePath();
    ctx.stroke();

    // Ridge down the shaded face, then the cap line across the summit.
    ctx.lineWidth = FINE_LINE_WIDTH * w;
    ctx.beginPath();
    ctx.moveTo(p.x, apexY);
    ctx.lineTo(p.x - half * 0.35, baseY);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(p.x - half * 0.3, apexY + h * 0.22);
    ctx.lineTo(p.x + half * 0.3, apexY + h * 0.22);
    ctx.stroke();

    ctx.strokeStyle = highlight;
    ctx.lineWidth = TRUNK_WIDTH * w;
    ctx.beginPath();
    ctx.moveTo(p.x, apexY);
    ctx.lineTo(p.x + half * 0.7, baseY);
    ctx.stroke();
  }
}

/** Water: two or three small horizontal wave curls. Water stays quiet: it is the ground the coast is read against, not a subject. */
function drawWater(ctx: MotifCanvas, rng: () => number, cx: number, cy: number, w: number, ink: string): void {
  ctx.strokeStyle = ink;
  ctx.lineWidth = ARC_WIDTH * w;
  for (let i = 0, n = count(rng, 2, 3); i < n; i++) {
    const p = motifPoint(rng, cx, cy, w, 0.14);
    const r = between(rng, 0.06, 0.1) * w;
    ctx.beginPath();
    ctx.arc(p.x, p.y, r, Math.PI * 1.1, Math.PI * 1.9);
    ctx.stroke();
  }
}
