import { describe, expect, it } from "vitest";
import { BRIDGE_BAR_FRACTION, bridgeBar, FAR_SHARP_MIN_SCALE, farTextureScaleMode, HEX_VRADIUS, edgeCorners, hexCenter, hexCorners, insetHexCorners, markerAlpha, pointInPolygon, pixelToHex, stepHex } from "../src/hexgeo";
import { MIN_SCALE } from "../src/input";
import { neighborsOddR } from "../src/chunk";

const W = 10, H = 8;
const id = (x: number, y: number) => y * W + x;

describe("hexgeo", () => {
  it("centers: even rows at x+0.5, odd rows shifted +0.5", () => {
    expect(hexCenter(id(4, 2), W)).toEqual({ x: 4.5, y: 2.5 });
    expect(hexCenter(id(4, 3), W)).toEqual({ x: 5.0, y: 3.5 });
  });

  it("corners form the stretched pointy-top hexagon", () => {
    const c = hexCorners(id(0, 0), W); // center (0.5, 0.5)
    expect(c).toHaveLength(12);
    expect(c[0]).toBeCloseTo(0.5); expect(c[1]).toBeCloseTo(0.5 - HEX_VRADIUS); // top
    expect(c[2]).toBeCloseTo(1.0); expect(c[3]).toBeCloseTo(0.5 - 1 / 3);       // upper right
    expect(c[6]).toBeCloseTo(0.5); expect(c[7]).toBeCloseTo(0.5 + HEX_VRADIUS); // bottom
  });

  it("pixelToHex(hexCenter(h)) === h for every hex on the grid", () => {
    for (let h = 0; h < W * H; h++) {
      const { x, y } = hexCenter(h, W);
      expect(pixelToHex(x, y, W, H)).toBe(h);
    }
  });

  it("points near a shared edge resolve to a hex adjacent per neighborsOddR", () => {
    const h = id(4, 3);
    const { x, y } = hexCenter(h, W);
    const probes = [ [x, y - HEX_VRADIUS - 0.05], [x + 0.55, y], [x - 0.55, y],
                     [x + 0.3, y + 0.6], [x - 0.3, y - 0.6] ];
    const legal = new Set([h, ...neighborsOddR(h, W, H)]);
    for (const [px, py] of probes) {
      const got = pixelToHex(px, py, W, H);
      expect(got).not.toBeNull();
      expect(legal.has(got!)).toBe(true);
    }
  });

  it("off-map returns null", () => {
    expect(pixelToHex(-1, 4, W, H)).toBeNull();
    expect(pixelToHex(4, H + 1, W, H)).toBeNull();
  });

  it("edge-notch points snap to the nearest edge hex instead of returning null", () => {
    // The odd-r tiling leaves half-hex notches at the map's left edge on odd
    // rows (leftmost hex center sits at x=1.0, so its polygon starts at
    // x=0.5) and at the right edge on even rows (rightmost polygon ends at
    // x=W-0.5+0.5=W, but the padded bounding box extends to W+0.5). Points in
    // those notches are inside no hex polygon; the nearest-center fallback
    // snaps them to the closest edge hex rather than returning null.
    expect(pixelToHex(0.2, 1.5, W, H)).toBe(id(0, 1)); // left notch, odd row
    expect(pixelToHex(W + 0.3, 0.5, W, H)).toBe(id(W - 1, 0)); // right notch, even row
  });

  it("hex tip overhang at the map's top/bottom edge resolves to that hex", () => {
    const top = id(4, 0);
    const topCorners = hexCorners(top, W);
    expect(pixelToHex(topCorners[0], topCorners[1] + 0.01, W, H)).toBe(top);

    const bottom = id(4, H - 1);
    const bottomCorners = hexCorners(bottom, W);
    expect(pixelToHex(bottomCorners[6], bottomCorners[7] - 0.01, W, H)).toBe(bottom);
  });
});

describe("farTextureScaleMode", () => {
  it("is nearest at and above FAR_SHARP_MIN_SCALE, linear below", () => {
    expect(farTextureScaleMode(FAR_SHARP_MIN_SCALE)).toBe("nearest");
    expect(farTextureScaleMode(14)).toBe("nearest");
    expect(farTextureScaleMode(FAR_SHARP_MIN_SCALE - 0.01)).toBe("linear");
    expect(farTextureScaleMode(0.25)).toBe("linear");
  });
});

describe("markerAlpha", () => {
  it("is fully opaque at and above FAR_SHARP_MIN_SCALE", () => {
    expect(markerAlpha(FAR_SHARP_MIN_SCALE)).toBe(1);
    expect(markerAlpha(6)).toBe(1);
    expect(markerAlpha(256)).toBe(1);
  });

  it("fades to nothing at the deepest zoom-out", () => {
    expect(markerAlpha(MIN_SCALE)).toBe(0);
  });

  it("fades monotonically across the range between them", () => {
    const samples = [MIN_SCALE, 0.5, 1, 1.5, 2, 2.5, FAR_SHARP_MIN_SCALE].map(markerAlpha);
    for (let i = 1; i < samples.length; i++) {
      expect(samples[i]).toBeGreaterThan(samples[i - 1]);
    }
    // Whole-map zoom on a phone sits near 0.9 px/hex: faint enough to see territory through,
    // but not yet invisible.
    expect(markerAlpha(0.9)).toBeGreaterThan(0);
    expect(markerAlpha(0.9)).toBeLessThan(0.35);
  });

  it("never returns a value outside 0..1, even off the ends of the range", () => {
    for (const scale of [0, 0.01, 1000]) {
      expect(markerAlpha(scale)).toBeGreaterThanOrEqual(0);
      expect(markerAlpha(scale)).toBeLessThanOrEqual(1);
    }
  });
});

describe("stepHex — the keyboard cursor's one move (issue #613)", () => {
  const W = 8;
  const H = 6;
  const at = (row: number, col: number): number => row * W + col;

  // The four arrows have to land on hexes that are genuinely ADJACENT, or the cursor walks
  // through walls the pointer path could never cross. chunk.ts's neighborsOddR is the adjacency
  // the sim and the pathfinder use, so it is the oracle here.
  it("every arrow lands on a real odd-r neighbour, on both row parities", () => {
    for (const row of [2, 3]) {
      const from = at(row, 4);
      const neighbours = neighborsOddR(from, W, H);
      for (const dir of ["left", "right", "up", "down"] as const) {
        const to = stepHex(from, dir, W, H);
        expect(to, `${dir} from row ${row}`).not.toBeNull();
        expect(neighbours, `${dir} from row ${row} should be adjacent`).toContain(to!);
      }
    }
  });

  it("left/right move one column, up/down one row — the cursor tracks straight", () => {
    const from = at(3, 4);
    expect(stepHex(from, "left", W, H)).toBe(at(3, 3));
    expect(stepHex(from, "right", W, H)).toBe(at(3, 5));
    expect(stepHex(from, "up", W, H)).toBe(at(2, 4));
    expect(stepHex(from, "down", W, H)).toBe(at(4, 4));
  });

  it("returns null at each world edge rather than wrapping to the far side", () => {
    expect(stepHex(at(2, 0), "left", W, H)).toBeNull();
    expect(stepHex(at(2, W - 1), "right", W, H)).toBeNull();
    expect(stepHex(at(0, 3), "up", W, H)).toBeNull();
    expect(stepHex(at(H - 1, 3), "down", W, H)).toBeNull();
  });

  // Left/right must not roll onto the next row: hex ids are row-major, so a naive ±1 would.
  it("does not roll from one row's end onto the next row", () => {
    expect(stepHex(at(2, W - 1), "right", W, H)).toBeNull();
    expect(stepHex(at(3, 0), "left", W, H)).toBeNull();
  });
});

/**
 * Round-8 Task 6: an edge is one segment, whichever hex is asked about it.
 *
 * The renderer draws rivers from the hex that OWNS the edge, and the pathfinder asks from
 * whichever side it is standing on — so a corner table that was right for one direction and wrong
 * for its opposite would draw the water in a different place from where it blocks.
 */
describe("edgeCorners (round 8)", () => {
  const WIDTH = 12;
  const HEIGHT = 12;
  const OPPOSITE = [1, 0, 5, 4, 3, 2];

  const sameSegment = (a: [number, number, number, number], b: [number, number, number, number]): boolean => {
    const near = (p: number, q: number): boolean => Math.abs(p - q) < 1e-9;
    const forward = near(a[0], b[0]) && near(a[1], b[1]) && near(a[2], b[2]) && near(a[3], b[3]);
    const reversed = near(a[0], b[2]) && near(a[1], b[3]) && near(a[2], b[0]) && near(a[3], b[1]);
    return forward || reversed;
  };

  it("gives the same segment from either side, on both row parities", () => {
    for (const y of [4, 5]) {
      const hex = y * WIDTH + 5;
      for (const dir of [0, 1, 2, 3, 4, 5]) {
        const neighbours = neighborsOddR(hex, WIDTH, HEIGHT);
        // Recompute which neighbour this direction points at, the same way the sim does.
        const dxs = y % 2 === 0 ? [-1, 1, -1, 0, -1, 0] : [-1, 1, 0, 1, 0, 1];
        const dys = [0, 0, -1, -1, 1, 1];
        const nb = (y + dys[dir]) * WIDTH + (5 + dxs[dir]);
        if (!neighbours.includes(nb)) continue;

        expect(
          sameSegment(edgeCorners(hex, dir, WIDTH), edgeCorners(nb, OPPOSITE[dir], WIDTH)),
          `y=${y} dir=${dir}: ${edgeCorners(hex, dir, WIDTH)} vs ${edgeCorners(nb, OPPOSITE[dir], WIDTH)}`
        ).toBe(true);
      }
    }
  });

  it("returns corners of the hex it was asked about", () => {
    const corners = hexCorners(40, WIDTH);
    const [x1, y1, x2, y2] = edgeCorners(40, 1, WIDTH); // E
    const has = (x: number, y: number): boolean => {
      for (let i = 0; i < 6; i++) {
        if (Math.abs(corners[i * 2] - x) < 1e-9 && Math.abs(corners[i * 2 + 1] - y) < 1e-9) return true;
      }
      return false;
    };
    expect(has(x1, y1)).toBe(true);
    expect(has(x2, y2)).toBe(true);
  });
});

/**
 * The bridge bar's length is a number the plan states — "a short bar across the line, one third of
 * its length" — and nothing in the client could check it: map.ts draws under Pixi, which these
 * jsdom tests do not exercise, so the first cut spanned two thirds of the edge and read as a
 * second river rather than a crossing (review on PR #681).
 */
describe("bridgeBar (round 8)", () => {
  const WIDTH = 40;

  it("spans a third of the edge, centred on it and square to it", () => {
    for (const y of [2, 3]) {
      for (let dir = 0; dir < 6; dir++) {
        const hex = y * WIDTH + 10;
        const [x1, y1, x2, y2] = edgeCorners(hex, dir, WIDTH);
        const [bx1, by1, bx2, by2] = bridgeBar(x1, y1, x2, y2);

        const edgeLen = Math.hypot(x2 - x1, y2 - y1);
        const barLen = Math.hypot(bx2 - bx1, by2 - by1);
        expect(barLen / edgeLen, `y=${y} dir=${dir} length`).toBeCloseTo(BRIDGE_BAR_FRACTION, 6);

        // Centred: the bar's midpoint is the edge's midpoint.
        expect((bx1 + bx2) / 2, `y=${y} dir=${dir} mid x`).toBeCloseTo((x1 + x2) / 2, 6);
        expect((by1 + by2) / 2, `y=${y} dir=${dir} mid y`).toBeCloseTo((y1 + y2) / 2, 6);

        // Square to it: a bar lying ALONG the river is exactly the failure the frames showed, and
        // a dot product is what tells the two apart without a picture.
        const dot = (x2 - x1) * (bx2 - bx1) + (y2 - y1) * (by2 - by1);
        expect(Math.abs(dot) / (edgeLen * barLen), `y=${y} dir=${dir} perpendicular`).toBeLessThan(1e-9);
      }
    }
  });

  it("states the fraction the plan states, rather than burying it in the arithmetic", () => {
    expect(BRIDGE_BAR_FRACTION).toBeCloseTo(1 / 3, 12);
  });

  it("returns a degenerate edge's midpoint instead of dividing by zero", () => {
    expect(bridgeBar(5, 5, 5, 5)).toEqual([5, 5, 5, 5]);
  });
});

/**
 * Round-9 Task 1: the inset hex the motif generator clips to.
 *
 * Motifs must never touch the hex boundary — that strip belongs to borders, front seams, rivers
 * and bridge bars, which are all drawn ON the edge. The inset is what keeps the two layers from
 * arguing, so its geometry is worth pinning rather than eyeballing in a frame.
 */
describe("insetHexCorners (round-9 spec §1)", () => {
  const W_PX = 128;

  it("with inset 0 is the pointy-top hexagon of that pixel width, top corner first", () => {
    const c = insetHexCorners(200, 100, W_PX, 0);
    expect(c).toHaveLength(12);
    // Top corner straight up: HEX_VRADIUS of a hex one world unit wide, scaled to pixels.
    expect(c[0]).toBeCloseTo(200, 9);
    expect(c[1]).toBeCloseTo(100 - HEX_VRADIUS * W_PX, 9);
    // Upper-right corner: half a hex width across.
    expect(c[2]).toBeCloseTo(200 + W_PX / 2, 9);
    expect(c[3]).toBeCloseTo(100 - (W_PX * 1) / 3, 9);
    // The world-space hexagon of the same hex, scaled and translated, is the same shape.
    const world = hexCorners(id(4, 2), W);
    const { x: wx, y: wy } = hexCenter(id(4, 2), W);
    const scaled = insetHexCorners(wx * W_PX, wy * W_PX, W_PX, 0);
    for (let i = 0; i < 12; i++) expect(scaled[i], `corner ${i}`).toBeCloseTo(world[i] * W_PX, 9);
  });

  it("moves every corner toward the centre by exactly the inset fraction", () => {
    const full = insetHexCorners(0, 0, W_PX, 0);
    const inset = insetHexCorners(0, 0, W_PX, 0.08);
    for (let i = 0; i < 12; i++) expect(inset[i], `corner ${i}`).toBeCloseTo(full[i] * 0.92, 9);
  });

  it("keeps the inset polygon strictly inside the full one", () => {
    const full = insetHexCorners(50, 60, W_PX, 0);
    const inset = insetHexCorners(50, 60, W_PX, 0.08);
    for (let i = 0; i < 6; i++) {
      expect(pointInPolygon(inset[i * 2], inset[i * 2 + 1], full), `corner ${i}`).toBe(true);
      // …and not the other way round: a full-size corner sits outside the inset hex.
      expect(pointInPolygon(full[i * 2], full[i * 2 + 1], inset), `corner ${i} reversed`).toBe(false);
    }
  });

  it("exports pointInPolygon so the motif tests can use the map's own containment rule", () => {
    const poly = insetHexCorners(0, 0, W_PX, 0.08);
    expect(pointInPolygon(0, 0, poly)).toBe(true);
    expect(pointInPolygon(W_PX, 0, poly)).toBe(false);
  });
});
