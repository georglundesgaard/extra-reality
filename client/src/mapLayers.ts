import type { Chunk } from "./chunk";
import { CHUNK_SIZE } from "./chunk";
import { edgeCorners, NEAR_MODE_MIN_SCALE } from "./hexgeo";

/**
 * The decidable half of the far-mode river overlay (issue #692) — which segments to draw, and
 * when the overlay is the visible river layer. The Pixi `Graphics` wiring lives in map.ts, which
 * no jsdom test can reach; everything with an answer lives here, where tests can.
 *
 * Why an overlay at all: below [NEAR_MODE_MIN_SCALE] the map is drawn from the far texture, one
 * texel per hex, and a river runs BETWEEN hexes — there is no texel to paint it on. Round 8
 * shipped rivers in near mode only, so at world zoom (~2 px/hex on the dev map) the water simply
 * was not there while mountain ranges, which ARE hexes, were. A natural border you cannot see
 * from the overview is half a border.
 */

/** The three edges a hex owns, as `[direction, bit offset]` — the sim's own table (Hexes.kt). */
const OWNED_EDGE_SLOTS: ReadonlyArray<readonly [number, number]> = [
  [1, 0], // E
  [4, 2], // SW
  [5, 4]  // SE
];

/** One river segment in world units: the two corners its edge runs between. */
export type RiverSegment = [number, number, number, number];

/**
 * Every river segment `chunk` owns, in world units, ready to stroke as polylines.
 *
 * Only the three edges each hex OWNS are read, which is exactly why the plane stores them that
 * way: every edge is reached once, from one side, so no segment is drawn twice and neighbouring
 * chunks cannot disagree about where the line is. Bridged edges (state 2) are river segments too
 * — a bridge is a crossing, not a gap in the water — but the bar that marks one is deliberately
 * NOT drawn out here: at under 2 px/hex a one-third bar is noise, and near mode draws it the
 * moment the player zooms in far enough to care.
 *
 * Corners come from the same [edgeCorners] near mode strokes, so the two layers agree
 * pixel-for-pixel across the switch instead of the line jumping as the zoom crosses it.
 */
export function farRiverSegments(chunk: Chunk, width: number): RiverSegment[] {
  const segments: RiverSegment[] = [];
  for (let ly = 0; ly < CHUNK_SIZE; ly++) {
    const row = chunk.cy * CHUNK_SIZE + ly;
    for (let lx = 0; lx < CHUNK_SIZE; lx++) {
      const byte = chunk.edges[ly * CHUNK_SIZE + lx];
      if (byte === 0) continue;
      const col = chunk.cx * CHUNK_SIZE + lx;
      // A chunk is always CHUNK_SIZE wide, so a world whose width is not a multiple of it decodes
      // padding columns. `row * width + col` past the right edge names a hex on the NEXT row, and
      // a stray byte there would draw water somewhere it does not run.
      if (col >= width) continue;
      const hex = row * width + col;
      for (const [dir, shift] of OWNED_EDGE_SLOTS) {
        if (((byte >> shift) & 0b11) === 0) continue;
        segments.push(edgeCorners(hex, dir, width));
      }
    }
  }
  return segments;
}

/**
 * Whether the far-mode overlay is the river layer at this camera scale.
 *
 * Exactly one river layer is visible at any zoom: at and above [NEAR_MODE_MIN_SCALE] the near-mode
 * hex layer strokes its own rivers (with bridges), so an overlay that stayed on at the boundary
 * would draw every river twice.
 */
export function riverLayerVisible(scale: number): boolean {
  return scale < NEAR_MODE_MIN_SCALE;
}

/**
 * The narrowest a river may be drawn in WORLD units — the same floor near mode strokes with, so
 * the line does not change thickness as the zoom crosses the switch in the range where both
 * rules produce it.
 */
export const RIVER_WORLD_WIDTH = 0.12;

/**
 * The narrowest a far-mode river may be drawn in SCREEN pixels.
 *
 * One, not near mode's 2.5: at the bottom of far mode a hex is about 2 px wide, so a 2.5 px
 * stroke is wider than the hex it runs beside and the network reads as a solid blue net instead
 * of a set of borders. A hairline is what the spec asked for ("floored at a screen-pixel
 * minimum … so rivers stay visible at world zoom") and it is what a border looks like on a map
 * you are reading from arm's length.
 */
export const RIVER_MIN_SCREEN_PX = 1;

/**
 * Far-mode river stroke width in world units at camera `scale` (px/hex).
 *
 * Two floors, and the wider wins: a screen-pixel one so the line never thins into nothing as the
 * map zooms out, and the world one above so it stops growing once it is comfortably visible and
 * meets near mode's own width where the layers hand over.
 */
export function farRiverWidth(scale: number): number {
  if (!Number.isFinite(scale) || scale <= 0) return RIVER_WORLD_WIDTH;
  return Math.max(RIVER_MIN_SCREEN_PX / scale, RIVER_WORLD_WIDTH);
}
