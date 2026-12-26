import { MIN_SCALE } from "./input";

/**
 * Pure odd-r pointy-top hex geometry. All coordinates are in world units,
 * where one hex row/column step is 1.0 (matching Camera's world unit == 1
 * hex, see input.ts). This module has no rendering or store dependencies —
 * map.ts is the sole consumer, converting hex ids (row-major, `hex = row *
 * width + col`, same encoding as chunk.ts/store.ts) to/from world-space
 * points.
 *
 * Odd rows are shifted +0.5 world units right of even rows (the classic
 * odd-r offset), and hexes are "stretched" pointy-top: horizontal half-width
 * 0.5 (so columns tile edge-to-edge at 1.0 spacing) but vertical half-height
 * 2/3 (so rows overlap into the hex above/below by 1/3, per odd-r's row
 * spacing of 1.0 rather than the "true" regular-hexagon 0.75).
 */

/** Horizontal distance from a hex's center to its left/right corners. */
export const HEX_HALF_WIDTH = 0.5;
/** Vertical distance from a hex's center to its top/bottom corners. */
export const HEX_VRADIUS = 2 / 3;
/** Camera.scale (px/hex) at and above which the renderer switches to the vector near-mode hex layer. */
export const NEAR_MODE_MIN_SCALE = 14;

/**
 * Camera.scale (px/hex) at and above which far-mode chunk texels should sample as "nearest".
 *
 * Far mode covers everything below NEAR_MODE_MIN_SCALE, which is a wide range: at the bottom of
 * it many hexes collapse into a single sub-pixel texel and "linear" is what keeps the map from
 * aliasing into noise. But over most of that range — Home zoom sits at 6 px/hex — a texel is
 * comfortably several pixels wide, and "linear" only smears the territory borders Task 2 bakes
 * into the texture into a blur. Above this threshold, sharp wins.
 */
export const FAR_SHARP_MIN_SCALE = 3;

/** Which texture filter far-mode chunk textures should use at `scale` px/hex. See FAR_SHARP_MIN_SCALE. */
export function farTextureScaleMode(scale: number): "nearest" | "linear" {
  return scale >= FAR_SHARP_MIN_SCALE ? "nearest" : "linear";
}

/**
 * Opacity for the marker layer at `scale` px/hex: fully opaque at and above FAR_SHARP_MIN_SCALE,
 * fading linearly to nothing at MIN_SCALE.
 *
 * Markers are floored at a minimum SCREEN size (see map.ts's MIN_ARMY_SCREEN_PX) so they stay
 * findable as you zoom out — but that floor is what makes them a problem at the very bottom of
 * the range, where the whole world is only a couple of hundred pixels wide and each marker is an
 * opaque blob covering the territory it sits on. The design spec anticipates exactly this:
 * "Below the far-sharp threshold (deep zoom-out), markers may fade out instead of cluttering."
 *
 * Fading rather than shrinking keeps the floor doing its job at every zoom a player actually
 * gives orders at, while letting territory shape read through at the whole-world view where an
 * individual marker isn't actionable anyway.
 */
export function markerAlpha(scale: number): number {
  const t = (scale - MIN_SCALE) / (FAR_SHARP_MIN_SCALE - MIN_SCALE);
  return Math.max(0, Math.min(1, t));
}

/** Offsets (from center) of the 6 corners, in the order the brief/tests expect: top, upper-right, lower-right, bottom, lower-left, upper-left. */
const CORNER_OFFSETS: ReadonlyArray<readonly [number, number]> = [
  [0, -HEX_VRADIUS],
  [HEX_HALF_WIDTH, -1 / 3],
  [HEX_HALF_WIDTH, 1 / 3],
  [0, HEX_VRADIUS],
  [-HEX_HALF_WIDTH, 1 / 3],
  [-HEX_HALF_WIDTH, -1 / 3]
];

/** World-space center of hex `hex` (row-major id) on a grid `width` hexes wide. */
export function hexCenter(hex: number, width: number): { x: number; y: number } {
  const col = hex % width;
  const row = Math.floor(hex / width);
  const x = row % 2 === 0 ? col + 0.5 : col + 1.0;
  const y = row + 0.5;
  return { x, y };
}

/**
 * The two corners of hex `hex` that its edge in direction `dir` runs between, as
 * `[x1, y1, x2, y2]` in world units (round-8 spec §3, for drawing rivers).
 *
 * Directions are the sim's own order — W, E, NW, NE, SW, SE — and the corner order is the one
 * [hexCorners] documents: top, upper-right, lower-right, bottom, lower-left, upper-left. An edge
 * belongs to two hexes and is one segment either way round, which is what the tests assert:
 * whichever side asks, the same two points come back.
 */
const EDGE_CORNERS: ReadonlyArray<readonly [number, number]> = [
  [4, 5], // W  — lower-left to upper-left
  [1, 2], // E  — upper-right to lower-right
  [5, 0], // NW — upper-left to top
  [0, 1], // NE — top to upper-right
  [3, 4], // SW — bottom to lower-left
  [2, 3]  // SE — lower-right to bottom
];

export function edgeCorners(hex: number, dir: number, width: number): [number, number, number, number] {
  const corners = hexCorners(hex, width);
  const [a, b] = EDGE_CORNERS[dir];
  return [corners[a * 2], corners[a * 2 + 1], corners[b * 2], corners[b * 2 + 1]];
}

/** What fraction of the edge a bridge's bar spans — plan Task 6, and "a short bar" on the canvas. */
export const BRIDGE_BAR_FRACTION = 1 / 3;

/**
 * The bridge bar: a segment across the middle of an edge, perpendicular to it, as
 * `[x1, y1, x2, y2]` in world units.
 *
 * Its own function rather than four lines inside the render loop because the length is a NUMBER
 * the plan states and nothing could check: map.ts's drawing runs under Pixi, which the client's
 * jsdom tests do not exercise, so the first cut spanned two thirds of the edge — the half-vector
 * was built at `length / 3` and then laid off in BOTH directions from the midpoint — and read as
 * a second river rather than a crossing (review on PR #681). Here the fraction is one constant
 * and one test.
 */
export function bridgeBar(
  x1: number,
  y1: number,
  x2: number,
  y2: number
): [number, number, number, number] {
  const mx = (x1 + x2) / 2;
  const my = (y1 + y2) / 2;
  const dx = x2 - x1;
  const dy = y2 - y1;
  const length = Math.hypot(dx, dy) || 1;
  // Half the bar, laid off either side of the midpoint — hence the half in the scale factor.
  const half = (length * BRIDGE_BAR_FRACTION) / 2;
  const nx = (-dy / length) * half;
  const ny = (dx / length) * half;
  return [mx - nx, my - ny, mx + nx, my + ny];
}

/** The 6 corners of hex `hex`'s polygon, flattened as [x1,y1,...,x6,y6] in world units. */
export function hexCorners(hex: number, width: number): number[] {
  const { x, y } = hexCenter(hex, width);
  const out: number[] = [];
  for (const [dx, dy] of CORNER_OFFSETS) {
    out.push(x + dx, y + dy);
  }
  return out;
}

/** Standard even-odd ray-casting point-in-polygon test over a flattened [x1,y1,...] corner list. */
export function pointInPolygon(px: number, py: number, poly: number[]): boolean {
  let inside = false;
  const n = poly.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = poly[i * 2];
    const yi = poly[i * 2 + 1];
    const xj = poly[j * 2];
    const yj = poly[j * 2 + 1];
    const intersects = yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

/**
 * The hex polygon of pixel width `hexWidth` centred on (cx, cy), scaled toward its centre by
 * (1 - `inset`) — flattened [x1,y1,...,x6,y6], same corner order as [hexCorners].
 *
 * PIXELS, not world units: its one caller is the motif generator, which draws into a canvas cell
 * (and, in the atlas, into a cell that is not on the map at all). Motifs are clipped to this
 * shrunken hexagon so no stroke reaches the boundary, where borders, front seams, rivers and
 * bridge bars are all drawn — the inset is the gap that keeps the two layers from arguing.
 */
export function insetHexCorners(cx: number, cy: number, hexWidth: number, inset: number): number[] {
  const scale = hexWidth * (1 - inset);
  const out: number[] = [];
  for (const [dx, dy] of CORNER_OFFSETS) {
    out.push(cx + dx * scale, cy + dy * scale);
  }
  return out;
}

/** Ratio used to weight vertical distance so nearest-center fallback respects the hex's stretch. */
const FALLBACK_Y_WEIGHT = HEX_HALF_WIDTH / HEX_VRADIUS;

/**
 * Inverse of hexCenter/hexCorners: the hex id containing world point
 * (wx, wy) on a `width`x`height` grid, or null when the point is off the
 * map. Exact: scans the row/column neighborhood around the point for the
 * candidate whose corner polygon actually contains it, falling back to the
 * nearest candidate center (by stretch-weighted squared distance) for
 * points that fall in the tiny gaps a naive square lookup would miss (e.g.
 * exactly on a shared vertex).
 *
 * Edge notches: the odd-r tiling leaves half-hex notches inside the padded
 * bounding box at the map's left edge on odd rows and right edge on even
 * rows; points there are inside no hex polygon, and the same nearest-center
 * fallback deliberately snaps them to the closest edge hex rather than
 * returning null (friendlier for taps near the edge, and map edges are all
 * ocean by MapGen's construction anyway).
 */
export function pixelToHex(wx: number, wy: number, width: number, height: number): number | null {
  // Quick off-map rejection. The hex grid's occupied world-space region is
  // approximately x in [0, width + HEX_HALF_WIDTH] (odd rows shift right,
  // so the rightmost hex's center can sit at x == width) and y in
  // [-Y_OVERHANG, height + Y_OVERHANG]: row centers run 0.5..height-0.5, but
  // unlike x (where HEX_HALF_WIDTH == half the column spacing, so corners
  // land exactly on x=0/x=width with no slack), HEX_VRADIUS (2/3) is bigger
  // than half the row spacing (0.5), so the top/bottom row's tip corners
  // overhang past y=0/y=height by that difference. Without this slack,
  // points inside the top/bottom row's own hex polygon (e.g. right at its
  // tip) would be wrongly rejected as off-map, leaving a dead strip along
  // the north/south map edges in near mode. Points clearly outside this
  // padded box are off-map regardless of what the candidate search below
  // would otherwise nearest-match to.
  const Y_OVERHANG = HEX_VRADIUS - 0.5;
  if (wx < 0 || wy < -Y_OVERHANG || wy > height + Y_OVERHANG || wx > width + HEX_HALF_WIDTH) return null;

  const x0 = Math.floor(wx);
  const y0 = Math.floor(wy);

  const rowLo = Math.max(0, y0 - 1);
  const rowHi = Math.min(height - 1, y0 + 1);
  const colLo = Math.max(0, x0 - 1);
  const colHi = Math.min(width - 1, x0 + 1);
  if (rowLo > rowHi || colLo > colHi) return null;

  const candidates: number[] = [];
  for (let row = rowLo; row <= rowHi; row++) {
    for (let col = colLo; col <= colHi; col++) {
      candidates.push(row * width + col);
    }
  }

  for (const cand of candidates) {
    if (pointInPolygon(wx, wy, hexCorners(cand, width))) return cand;
  }

  let best = candidates[0];
  let bestDist = Infinity;
  for (const cand of candidates) {
    const c = hexCenter(cand, width);
    const dx = c.x - wx;
    const dy = (c.y - wy) * FALLBACK_Y_WEIGHT;
    const dist = dx * dx + dy * dy;
    if (dist < bestDist) {
      bestDist = dist;
      best = cand;
    }
  }
  return best;
}

/** The four directions the keyboard cursor moves in (issue #613). */
export type HexDirection = "left" | "right" | "up" | "down";

/**
 * One cursor step from `hex` (issue #613): the hex an arrow key should land on, or null at the
 * world edge.
 *
 * Row-major id arithmetic rather than the displace-the-centre-and-resolve approach the issue
 * sketched, because on odd-r a point one row above a hex's centre lands EXACTLY on the vertical
 * edge shared by the two hexes above it — pixelToHex resolves that tie by its polygon scan
 * order, which is deterministic but arbitrary, and "up" would be neither of the two consistently.
 * Column ±1 and row ±1 are both genuine odd-r neighbours for either row parity (see chunk.ts's
 * EVEN_ROW_DX/ODD_ROW_DX: dy=-1,dx=0 is NE on even rows and NW on odd ones), so this walks real
 * adjacency with no tie to break and no new grid math — pinned against neighborsOddR in the test.
 *
 * Column bounds are checked explicitly: ids are row-major, so a bare +1 off the last column would
 * roll onto the next row instead of stopping at the edge.
 */
export function stepHex(hex: number, dir: HexDirection, width: number, height: number): number | null {
  const col = hex % width;
  const row = Math.floor(hex / width);
  switch (dir) {
    case "left":
      return col > 0 ? hex - 1 : null;
    case "right":
      return col < width - 1 ? hex + 1 : null;
    case "up":
      return row > 0 ? hex - width : null;
    case "down":
      return row < height - 1 ? hex + width : null;
  }
}
