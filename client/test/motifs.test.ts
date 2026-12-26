import { describe, expect, it, vi } from "vitest";
import { MOTIF_INSET, MOTIF_VARIANTS, drawMotif, motifSeed, mulberry32 } from "../src/motifs";
import type { MotifCanvas } from "../src/motifs";
import { insetHexCorners, pointInPolygon } from "../src/hexgeo";
import { motifHighlight, motifInk } from "../src/colors";

const W = 128;
const CX = 300;
const CY = 200;
const TERRAINS = [0, 1, 2, 3, 4];
const VARIANTS = Array.from({ length: MOTIF_VARIANTS }, (_, i) => i);

const css = (rgb: number): string => `#${rgb.toString(16).padStart(6, "0")}`;

interface Op {
  op: string;
  args: number[];
  /** The styles in force when the op ran — how the tests tell a silhouette arc from its highlight. */
  stroke: string;
  fill: string;
  /** The width in force when the op ran, so a stroke's ink area can be measured (issue #798). */
  width: number;
  /** Ops before clip() are the clip outline itself, which lies ON the inset boundary by design. */
  afterClip: boolean;
}

/**
 * A recording MotifCanvas: it paints nothing, it remembers. jsdom has no 2D context, and pixel
 * comparison would pin the drawing rather than the rules, so every assertion below is about the
 * call list — where the strokes land, how many there are, and in which ink.
 */
class Rec implements MotifCanvas {
  ops: Op[] = [];
  styleSets: string[] = [];
  lineWidths: number[] = [];
  private clipped = false;
  private _lineWidth = 1;
  private _strokeStyle = "";
  private _fillStyle = "";
  lineCap: CanvasLineCap = "butt";

  private record(op: string, args: number[] = []): void {
    this.ops.push({
      op, args, stroke: this._strokeStyle, fill: this._fillStyle, width: this._lineWidth, afterClip: this.clipped
    });
  }

  get lineWidth(): number {
    return this._lineWidth;
  }
  set lineWidth(v: number) {
    this._lineWidth = v;
    this.lineWidths.push(v);
  }
  get strokeStyle(): string {
    return this._strokeStyle;
  }
  set strokeStyle(v: string | CanvasGradient | CanvasPattern) {
    this._strokeStyle = String(v);
    this.styleSets.push(String(v));
  }
  get fillStyle(): string {
    return this._fillStyle;
  }
  set fillStyle(v: string | CanvasGradient | CanvasPattern) {
    this._fillStyle = String(v);
    this.styleSets.push(String(v));
  }

  beginPath(): void {
    this.record("beginPath");
  }
  moveTo(x: number, y: number): void {
    this.record("moveTo", [x, y]);
  }
  lineTo(x: number, y: number): void {
    this.record("lineTo", [x, y]);
  }
  arc(x: number, y: number, r: number, a0: number, a1: number): void {
    this.record("arc", [x, y, r, a0, a1]);
  }
  closePath(): void {
    this.record("closePath");
  }
  stroke(): void {
    this.record("stroke");
  }
  fill(): void {
    this.record("fill");
  }
  save(): void {
    this.record("save");
  }
  restore(): void {
    this.record("restore");
  }
  clip(): void {
    this.record("clip");
    this.clipped = true;
  }
}

const draw = (terrain: number, variant: number): Rec => {
  const rec = new Rec();
  drawMotif(rec, terrain, variant, CX, CY, W);
  return rec;
};

/** Every point the motif itself touches: line ends, and an arc's bounding box as four points. */
const drawnPoints = (rec: Rec): Array<[number, number]> => {
  const out: Array<[number, number]> = [];
  for (const o of rec.ops) {
    if (!o.afterClip) continue; // the clip outline IS the boundary; see the test that uses this.
    if (o.op === "moveTo" || o.op === "lineTo") out.push([o.args[0], o.args[1]]);
    if (o.op === "arc") {
      const [x, y, r] = o.args;
      out.push([x - r, y], [x + r, y], [x, y - r], [x, y + r]);
    }
  }
  return out;
};

/** The op list split into paths, each running from a beginPath to the next one. */
const paths = (rec: Rec): Op[][] => {
  const out: Op[][] = [];
  for (const o of rec.ops) {
    if (o.op === "beginPath") out.push([]);
    else if (out.length > 0) out[out.length - 1].push(o);
  }
  return out;
};

/** How many points a path names — 2 is a segment (grass tick, trunk, ridge), 3 is a triangle. */
const pointCount = (path: Op[]): number => path.filter((o) => o.op === "moveTo" || o.op === "lineTo").length;

const arcs = (rec: Rec): Op[] => rec.ops.filter((o) => o.op === "arc" && o.afterClip);
const triangles = (rec: Rec): Op[][] => paths(rec).filter((p) => pointCount(p) === 3);

describe("motifs (round-9 spec §1)", () => {
  describe("mulberry32", () => {
    it("returns [0,1) and is a pure function of its seed", () => {
      const a = mulberry32(12345);
      const b = mulberry32(12345);
      for (let i = 0; i < 50; i++) {
        const v = a();
        expect(v).toBeGreaterThanOrEqual(0);
        expect(v).toBeLessThan(1);
        expect(b()).toBe(v);
      }
    });

    it("different seeds diverge", () => {
      const a = mulberry32(1);
      const b = mulberry32(2);
      expect(a()).not.toBe(b());
    });
  });

  it("gives every (terrain, variant) pair its own seed", () => {
    const seeds = new Set<number>();
    for (const t of TERRAINS) for (const v of VARIANTS) seeds.add(motifSeed(t, v));
    expect(seeds.size).toBe(TERRAINS.length * MOTIF_VARIANTS);
  });

  it("clips to the inset hex before drawing anything", () => {
    const rec = draw(2, 0);
    const opNames = rec.ops.map((o) => o.op);
    expect(opNames[0]).toBe("save");
    expect(opNames.indexOf("clip")).toBeGreaterThan(0);
    expect(opNames[opNames.length - 1]).toBe("restore");
    // The clip outline is the inset hexagon itself, corner for corner.
    const outline = rec.ops.filter((o) => !o.afterClip && (o.op === "moveTo" || o.op === "lineTo"));
    const hex = insetHexCorners(CX, CY, W, MOTIF_INSET);
    expect(outline).toHaveLength(6);
    outline.forEach((o, i) => {
      expect(o.args[0], `corner ${i} x`).toBeCloseTo(hex[i * 2], 9);
      expect(o.args[1], `corner ${i} y`).toBeCloseTo(hex[i * 2 + 1], 9);
    });
  });

  it("keeps every stroke inside the inset hex, for all thirty motifs", () => {
    // Not "the clip will catch it": a motif drawn over the boundary would be silently cut off,
    // which is how a forest ends up with half a tree against a border. The generator must place
    // its own strokes clear of the edge, so the assertion is on the points, not on the clip.
    const hex = insetHexCorners(CX, CY, W, MOTIF_INSET);
    for (const t of TERRAINS) {
      for (const v of VARIANTS) {
        const points = drawnPoints(draw(t, v));
        expect(points.length, `terrain ${t} variant ${v} drew nothing`).toBeGreaterThan(0);
        for (const [x, y] of points) {
          expect(pointInPolygon(x, y, hex), `terrain ${t} variant ${v}: (${x}, ${y})`).toBe(true);
        }
      }
    }
  });

  describe("density per terrain", () => {
    it("plains: 5-7 grass ticks (two-point paths) and 1-2 dots (arcs of r <= 0.02w)", () => {
      // 5-7 where §1's table said 2-3 (issue #798): at 2-3 the hex carried a quarter of the ink
      // its neighbours do and read as a bare green chip. The range moved; the vocabulary did not.
      for (const v of VARIANTS) {
        const rec = draw(1, v);
        const ticks = paths(rec).filter((p) => pointCount(p) === 2).length;
        const dots = arcs(rec).filter((o) => o.args[2] <= 0.02 * W).length;
        expect(ticks, `variant ${v} ticks`).toBeGreaterThanOrEqual(5);
        expect(ticks, `variant ${v} ticks`).toBeLessThanOrEqual(7);
        expect(dots, `variant ${v} dots`).toBeGreaterThanOrEqual(1);
        expect(dots, `variant ${v} dots`).toBeLessThanOrEqual(2);
      }
    });

    it("forest: 3-5 trees, each a canopy arc (r >= 0.06w) or a conifer triangle", () => {
      for (const v of VARIANTS) {
        const rec = draw(2, v);
        const canopies = arcs(rec).filter((o) => o.args[2] >= 0.06 * W).length;
        const trees = canopies + triangles(rec).length;
        expect(trees, `variant ${v}`).toBeGreaterThanOrEqual(3);
        expect(trees, `variant ${v}`).toBeLessThanOrEqual(5);
      }
    });

    it("forest: at least half the variants carry a conifer", () => {
      const withConifer = VARIANTS.filter((v) => triangles(draw(2, v)).length > 0).length;
      expect(withConifer).toBeGreaterThanOrEqual(MOTIF_VARIANTS / 2);
    });

    it("hills: 2-3 silhouette arcs (r >= 0.15w in the ink), each with room for its highlight", () => {
      const ink = css(motifInk(3));
      const highlight = css(motifHighlight(3));
      for (const v of VARIANTS) {
        const rec = draw(3, v);
        const ridges = arcs(rec).filter((o) => o.args[2] >= 0.15 * W && o.stroke === ink).length;
        expect(ridges, `variant ${v}`).toBeGreaterThanOrEqual(2);
        expect(ridges, `variant ${v}`).toBeLessThanOrEqual(3);
        expect(arcs(rec).some((o) => o.stroke === highlight), `variant ${v} highlight`).toBe(true);
      }
    });

    it("mountain: 1-2 peaks (three-point paths), each with a lit face in the highlight", () => {
      const highlight = css(motifHighlight(4));
      for (const v of VARIANTS) {
        const rec = draw(4, v);
        const peaks = triangles(rec).length;
        expect(peaks, `variant ${v}`).toBeGreaterThanOrEqual(1);
        expect(peaks, `variant ${v}`).toBeLessThanOrEqual(2);
        expect(rec.ops.some((o) => o.op === "stroke" && o.stroke === highlight), `variant ${v} lit face`).toBe(true);
      }
    });

    it("water: 2-3 curls (arcs of r in 0.05w..0.12w) and nothing louder", () => {
      for (const v of VARIANTS) {
        const rec = draw(0, v);
        const all = arcs(rec);
        const curls = all.filter((o) => o.args[2] >= 0.05 * W && o.args[2] <= 0.12 * W).length;
        expect(curls, `variant ${v}`).toBeGreaterThanOrEqual(2);
        expect(curls, `variant ${v}`).toBeLessThanOrEqual(3);
        expect(all.length, `variant ${v} has only curls`).toBe(curls);
      }
    });
  });

  it("draws six different motifs per terrain", () => {
    for (const t of TERRAINS) {
      const seen = VARIANTS.map((v) => JSON.stringify(draw(t, v).ops));
      expect(new Set(seen).size, `terrain ${t}`).toBe(MOTIF_VARIANTS);
    }
  });

  it("is deterministic: the same call records the identical list, and Math.random is never touched", () => {
    // The atlas is built once per client, and every device must build the SAME one — a frame from
    // a phone and a frame from a laptop have to show the same forest on the same hex.
    const random = vi.spyOn(Math, "random");
    try {
      for (const t of TERRAINS) {
        for (const v of VARIANTS) {
          expect(JSON.stringify(draw(t, v).ops), `terrain ${t} variant ${v}`).toBe(JSON.stringify(draw(t, v).ops));
        }
      }
      expect(random).not.toHaveBeenCalled();
    } finally {
      random.mockRestore();
    }
  });

  it("draws in its own terrain's ink and nothing else", () => {
    for (const t of TERRAINS) {
      const allowed = new Set([css(motifInk(t)), css(motifHighlight(t))]);
      for (const v of VARIANTS) {
        const rec = draw(t, v);
        expect(rec.styleSets.length, `terrain ${t} variant ${v} set no style`).toBeGreaterThan(0);
        for (const style of rec.styleSets) {
          expect(allowed.has(style), `terrain ${t} variant ${v}: ${style}`).toBe(true);
        }
      }
    }
  });

  it("scales its stroke widths with the hex, so a motif reads at 14 px and at 256", () => {
    for (const t of TERRAINS) {
      const small = draw(t, 0);
      const rec = new Rec();
      drawMotif(rec, t, 0, CX, CY, W * 2);
      expect(rec.lineWidths.length, `terrain ${t}`).toBe(small.lineWidths.length);
      rec.lineWidths.forEach((lw, i) => expect(lw, `terrain ${t} width ${i}`).toBeCloseTo(small.lineWidths[i] * 2, 9));
    }
  });
});

/**
 * How much ink a motif actually puts on its hex (issue #798, playtest #797 obs 3).
 *
 * The playtester measured the Legend swatches and found plains at a quarter of the others'
 * ink-to-fill contrast. That measurement is of RENDERED pixels, which is coverage × the ink's own
 * contrast — and the issue's proposed fix, a stronger darken factor for plains, cannot reach the
 * others' range: plains' fill luminance is 154, so even pure black ink at today's coverage lands
 * near 20 against hills' 45. Coverage is the only lever that can, which is what this measures:
 * the area the generator's own strokes and fills cover, as a fraction of the hex.
 */
describe("ink coverage per terrain (issue #798)", () => {
  const HEX_AREA = (Math.sqrt(3) / 2) * W * W;

  /** Area covered by everything drawn after the clip, in units of the hex's own area. */
  function coverage(rec: Rec): number {
    let area = 0;
    let path: number[][] = [];
    let circle: number[] | null = null;
    for (const op of rec.ops) {
      if (!op.afterClip) continue;
      switch (op.op) {
        case "beginPath":
          path = [];
          circle = null;
          break;
        case "moveTo":
        case "lineTo":
          path.push(op.args);
          break;
        case "arc":
          circle = op.args;
          break;
        case "stroke": {
          const width = op.width;
          for (let i = 1; i < path.length; i++) {
            area += Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]) * width;
          }
          // An arc's stroked length is its own sweep, not a chord.
          if (circle) area += Math.abs(circle[4] - circle[3]) * circle[2] * width;
          break;
        }
        case "fill": {
          if (circle) {
            area += Math.PI * circle[2] * circle[2];
            break;
          }
          // Shoelace over the path the fill closes.
          let sum = 0;
          for (let i = 0; i < path.length; i++) {
            const [x1, y1] = path[i];
            const [x2, y2] = path[(i + 1) % path.length];
            sum += x1 * y2 - x2 * y1;
          }
          area += Math.abs(sum) / 2;
          break;
        }
      }
    }
    return area / HEX_AREA;
  }

  /** Mean coverage across a terrain's six variants — one variant proves nothing about the map. */
  const meanCoverage = (terrain: number): number =>
    VARIANTS.reduce((sum, v) => sum + coverage(draw(terrain, v)), 0) / MOTIF_VARIANTS;

  it("gives plains ink in the same range as the terrains beside it", () => {
    // Not equal — grass is meant to be quieter than a forest — but within reach of the quietest
    // of the three, or a plains hex reads as a bare green chip beside its neighbours, which is
    // exactly what round 9 set out to stop.
    const plains = meanCoverage(1);
    const others = [2, 3, 4].map(meanCoverage);
    const floor = Math.min(...others) / 2;

    expect(plains, `plains ${plains.toFixed(4)} vs others ${others.map((c) => c.toFixed(4)).join(", ")}`)
      .toBeGreaterThanOrEqual(floor);
  });

  it("leaves every other terrain's ink exactly where it was", () => {
    // The defect the review of this change caught: the grass tick shared its constant with the
    // hill's highlight arc and the mountain's ridge and cap, so widening grass widened those too
    // — and on a mountain it made the ridge as thick as the lit face it is drawn against. These
    // are the widths at `main` before #798, per terrain and in draw order, at a 128px hex.
    const widths = (terrain: number): number[] => draw(terrain, 0).lineWidths;

    expect(new Set(widths(2)), "forest: canopy trunks, all one width").toEqual(new Set([0.03 * W]));
    expect(widths(3), "hills: silhouette arcs then the fine highlight").toEqual([0.035 * W, 0.02 * W]);
    expect(widths(4), "mountain: peak, ridge, cap, lit face").toEqual([0.04 * W, 0.02 * W, 0.03 * W]);
  });

  it("keeps grass quieter than a forest, which is the vocabulary's own ranking", () => {
    // The fix must not overshoot into a hex that reads as scrub: §1's table calls these "short
    // grass ticks", the quietest mark on the map after water's curls.
    expect(meanCoverage(1)).toBeLessThan(meanCoverage(2));
  });
});
