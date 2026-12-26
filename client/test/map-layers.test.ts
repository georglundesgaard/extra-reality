import { describe, expect, it } from "vitest";
import { CHUNK_SIZE, type Chunk } from "../src/chunk";
import { edgeCorners, NEAR_MODE_MIN_SCALE } from "../src/hexgeo";
import {
  farRiverSegments,
  farRiverWidth,
  RIVER_MIN_SCREEN_PX,
  RIVER_WORLD_WIDTH,
  riverLayerVisible
} from "../src/mapLayers";

/**
 * The far-mode river overlay (issue #692). At world zoom the map is one texel per hex and a river
 * runs BETWEEN hexes, so there is no texel to paint it on — rivers simply vanished below
 * NEAR_MODE_MIN_SCALE while mountain ranges, which are hexes, did not. These pin the two decidable
 * halves of the overlay: which segments it draws, and when it is the visible layer. The drawing
 * itself is Pixi and belongs to the screenshot pass.
 */

const WIDTH = 200;

/** An empty chunk at (cx, cy) — every plane zeroed, as a river-less world would decode. */
function chunk(cx = 0, cy = 0): Chunk {
  return {
    cx,
    cy,
    tick: 7,
    terrain: new Uint8Array(CHUNK_SIZE * CHUNK_SIZE),
    owner: new Uint8Array(CHUNK_SIZE * CHUNK_SIZE),
    control: new Uint8Array(CHUNK_SIZE * CHUNK_SIZE),
    edges: new Uint8Array(CHUNK_SIZE * CHUNK_SIZE)
  };
}

/** Writes `state` into the slot for one of the three edges a hex owns: E (shift 0), SW (2), SE (4). */
function setOwnedEdge(c: Chunk, lx: number, ly: number, shift: number, state: number): void {
  const i = ly * CHUNK_SIZE + lx;
  c.edges[i] = (c.edges[i] & ~(0b11 << shift)) | (state << shift);
}

describe("farRiverSegments (issue #692)", () => {
  it("returns nothing for a chunk with no rivers", () => {
    expect(farRiverSegments(chunk(), WIDTH)).toEqual([]);
  });

  it("draws one segment per owned river edge, at the same corners near mode strokes", () => {
    // Hex (3, 2) of chunk (0,0) owns an E river. The overlay must land on the SAME two corners
    // the near-mode layer uses, or the line would jump when the zoom crosses the switch.
    const c = chunk();
    setOwnedEdge(c, 3, 2, 0, 1); // E
    const hex = 2 * WIDTH + 3;
    expect(farRiverSegments(c, WIDTH)).toEqual([edgeCorners(hex, 1, WIDTH)]);
  });

  it("draws a bridged edge as a river too — a bridge is a crossing, not a gap in the water", () => {
    const c = chunk();
    setOwnedEdge(c, 1, 1, 4, 2); // SE, bridged
    const hex = 1 * WIDTH + 1;
    expect(farRiverSegments(c, WIDTH)).toEqual([edgeCorners(hex, 5, WIDTH)]);
  });

  it("reads all three owned slots, and only those", () => {
    // E, SW and SE on one hex: three segments from one byte, in slot order.
    const c = chunk();
    setOwnedEdge(c, 5, 5, 0, 1);
    setOwnedEdge(c, 5, 5, 2, 1);
    setOwnedEdge(c, 5, 5, 4, 2);
    const hex = 5 * WIDTH + 5;
    expect(farRiverSegments(c, WIDTH)).toEqual([
      edgeCorners(hex, 1, WIDTH),
      edgeCorners(hex, 4, WIDTH),
      edgeCorners(hex, 5, WIDTH)
    ]);
  });

  it("counts one segment per non-zero owned edge across a whole chunk", () => {
    const c = chunk();
    let expected = 0;
    for (let ly = 0; ly < 12; ly++) {
      for (const shift of [0, 2, 4]) {
        setOwnedEdge(c, ly, ly, shift, (ly + shift) % 3 === 0 ? 0 : 1);
        if ((ly + shift) % 3 !== 0) expected++;
      }
    }
    expect(farRiverSegments(c, WIDTH)).toHaveLength(expected);
  });

  it("offsets by the chunk's own position, so chunk (1,1) is not drawn over chunk (0,0)", () => {
    const c = chunk(1, 1);
    setOwnedEdge(c, 0, 0, 0, 1);
    const hex = CHUNK_SIZE * WIDTH + CHUNK_SIZE;
    expect(farRiverSegments(c, WIDTH)).toEqual([edgeCorners(hex, 1, WIDTH)]);
  });

  it("skips cells past the world's right edge, which would wrap onto the next row", () => {
    // A chunk is always CHUNK_SIZE wide; a world whose width is not a multiple of it decodes
    // padding cells. `row * width + col` with col >= width names a hex on the NEXT row, so a
    // stray byte there would draw a river in the wrong place entirely.
    const narrow = 40;
    const c = chunk();
    setOwnedEdge(c, 45, 0, 0, 1); // col 45 >= width 40
    setOwnedEdge(c, 10, 0, 0, 1);
    expect(farRiverSegments(c, narrow)).toEqual([edgeCorners(10, 1, narrow)]);
  });
});

describe("riverLayerVisible (issue #692)", () => {
  it("is the far layer's turn exactly below the near-mode switch", () => {
    // Exactly one river layer is visible at any zoom: near mode strokes its own rivers, so an
    // overlay that stayed on at the boundary would double-draw them.
    expect(riverLayerVisible(NEAR_MODE_MIN_SCALE - 0.01)).toBe(true);
    expect(riverLayerVisible(NEAR_MODE_MIN_SCALE)).toBe(false);
    expect(riverLayerVisible(NEAR_MODE_MIN_SCALE + 10)).toBe(false);
    expect(riverLayerVisible(2)).toBe(true);
  });
});

describe("farRiverWidth (issue #692)", () => {
  it("never draws thinner than a screen pixel, which is the whole point of the overlay", () => {
    // World zoom on the dev map is about 2 px/hex; on production's 500x350 it is under 1.
    for (const scale of [0.5, 1, 2, 6, 13]) {
      expect(farRiverWidth(scale) * scale).toBeGreaterThanOrEqual(RIVER_MIN_SCREEN_PX);
    }
  });

  it("stops thinning at near mode's own world floor, so the width matches across the switch", () => {
    // Above 1 / RIVER_WORLD_WIDTH px/hex the screen floor is already met and the world floor wins.
    expect(farRiverWidth(1 / RIVER_WORLD_WIDTH + 1)).toBe(RIVER_WORLD_WIDTH);
    expect(farRiverWidth(2)).toBe(RIVER_MIN_SCREEN_PX / 2);
  });

  it("survives a scale that has not been measured yet", () => {
    // syncCamera can run before the first fitTo; a NaN width would blank the whole layer.
    expect(farRiverWidth(0)).toBe(RIVER_WORLD_WIDTH);
    expect(farRiverWidth(Number.NaN)).toBe(RIVER_WORLD_WIDTH);
  });
});
