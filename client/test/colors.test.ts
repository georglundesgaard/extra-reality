import { describe, expect, it } from "vitest";
import { neighborsOddR } from "../src/chunk";
import { GLYPH_DARK, glyphTint } from "../src/markerGlyphs";
import {
  BORDER_DARKEN,
  borderColor,
  CITY_NEUTRAL,
  darken,
  empireRgb,
  FRONT_FILL,
  FRONT_STROKE,
  hexFill,
  isBorderHex,
  isFrontHex,
  lighten,
  MOTIF_HIGHLIGHT_LIGHTEN,
  MOTIF_INK_DARKEN,
  MOTIF_WATER_LIGHTEN,
  motifHighlight,
  motifInk,
  RIVER_INK,
  ownedDarken,
  OWNED_DARKEN_MAX,
  OWNED_DARKEN_MIN,
  TERRAIN_COLORS
} from "../src/colors";

// Terrain ids match sim/src/main/kotlin/er/sim/Terrain.kt.
const TERRAIN_WATER = 0;
const TERRAIN_PLAINS = 1;
const TERRAIN_FOREST = 2;
const TERRAIN_HILLS = 3;
const TERRAIN_MOUNTAIN = 4;

describe("TERRAIN_COLORS", () => {
  it("pins the five terrain colors exactly", () => {
    expect(TERRAIN_COLORS[TERRAIN_WATER]).toBe(0x0e1e3e);
    expect(TERRAIN_COLORS[TERRAIN_PLAINS]).toBe(0x7fa85f);
    expect(TERRAIN_COLORS[TERRAIN_FOREST]).toBe(0x3f6e3a);
    expect(TERRAIN_COLORS[TERRAIN_HILLS]).toBe(0xa08f66);
    expect(TERRAIN_COLORS[TERRAIN_MOUNTAIN]).toBe(0x8d8d99);
  });
});

describe("constants", () => {
  it("OWNED_DARKEN_MIN/MAX are 0.85 / 0.55", () => {
    expect(OWNED_DARKEN_MIN).toBe(0.85);
    expect(OWNED_DARKEN_MAX).toBe(0.55);
  });
  it("BORDER_DARKEN is 0.65", () => {
    expect(BORDER_DARKEN).toBe(0.65);
  });
  it("FRONT_FILL is 0x141414", () => {
    expect(FRONT_FILL).toBe(0x141414);
  });
  it("FRONT_STROKE is 0x1b1b1b", () => {
    expect(FRONT_STROKE).toBe(0x1b1b1b);
  });
});

describe("empireRgb", () => {
  it("parses a '#rrggbb' string into a packed number", () => {
    expect(empireRgb("#e6194b")).toBe(0xe6194b);
  });
  it("also accepts a bare hex string without '#'", () => {
    expect(empireRgb("e6194b")).toBe(0xe6194b);
  });
});

describe("ownedDarken", () => {
  it("maps control 1..255 onto OWNED_DARKEN_MIN..MAX", () => {
    expect(ownedDarken(1)).toBeCloseTo(OWNED_DARKEN_MIN, 2);
    expect(ownedDarken(255)).toBeCloseTo(OWNED_DARKEN_MAX, 2);
    expect(ownedDarken(128)).toBeLessThan(ownedDarken(1));
  });
});

describe("hexFill", () => {
  it("neutral is raw terrain; owned is darkened terrain, never empire-tinted", () => {
    expect(hexFill(TERRAIN_PLAINS, false, 0)).toBe(TERRAIN_COLORS[TERRAIN_PLAINS]);
    expect(hexFill(TERRAIN_PLAINS, true, 255)).toBe(darken(TERRAIN_COLORS[TERRAIN_PLAINS], OWNED_DARKEN_MAX));
    expect(hexFill(TERRAIN_PLAINS, true, 1)).toBe(darken(TERRAIN_COLORS[TERRAIN_PLAINS], OWNED_DARKEN_MIN));
  });

  it("a neutral hex ignores control entirely", () => {
    expect(hexFill(TERRAIN_WATER, false, 255)).toBe(TERRAIN_COLORS[TERRAIN_WATER]);
  });

  it("unknown terrain id falls back to a defined color rather than throwing", () => {
    expect(() => hexFill(99, false, 0)).not.toThrow();
    expect(typeof hexFill(99, false, 0)).toBe("number");
  });
});

describe("borderColor", () => {
  it("is the empire color darkened by BORDER_DARKEN", () => {
    expect(borderColor(0xe6194b)).toBe(darken(0xe6194b, BORDER_DARKEN));
  });
});

describe("isBorderHex", () => {
  it("neutral-facing edge and map edge are borders; interior is not", () => {
    // 3x3 all owned by 1 except top-right (hex 2) neutral. neighborsOddR(4, 3, 3) is
    // [3, 5, 1, 2, 7, 8] — a full 6-neighbor ring that really does include hex 2.
    const owners = [1, 1, 0, 1, 1, 1, 1, 1, 1];
    const owner = (h: number): number => owners[h] ?? 0;
    expect(isBorderHex(4, owner, 3, 3)).toBe(true); // center: neighbor 2 is neutral
    expect(isBorderHex(0, owner, 3, 3)).toBe(true); // map corner: < 6 neighbors
    expect(isBorderHex(2, owner, 3, 3)).toBe(false); // neutral hex is never a border
  });

  it("an interior hex surrounded by same-owner hexes is not a border", () => {
    // 5x5, all owned by 1. Hex 12 (col 2, row 2) has a full same-owner ring.
    const owner = (): number => 1;
    expect(neighborsOddR(12, 5, 5).length).toBe(6);
    expect(isBorderHex(12, owner, 5, 5)).toBe(false);
  });

  it("facing a different empire is also a border", () => {
    const owners = [1, 1, 2, 1, 1, 1, 1, 1, 1];
    const owner = (h: number): number => owners[h] ?? 0;
    expect(isBorderHex(4, owner, 3, 3)).toBe(true);
  });
});

describe("darken", () => {
  it("multiplies each channel by factor", () => {
    expect(darken(0x808080, 0.5)).toBe(0x404040);
  });
  it("factor 1 is a no-op", () => {
    expect(darken(0x7fa85f, 1)).toBe(0x7fa85f);
  });
});

describe("isFrontHex", () => {
  const W = 3;
  const H = 3;
  const CENTER = 1 * W + 1; // hex (1,1), has all 6 neighbors on a 3x3 grid

  it("true: hex and a neighbor are different non-neutral owners", () => {
    const owners = new Map<number, number>([[CENTER, 1]]);
    const [firstNeighbor] = neighborsOddR(CENTER, W, H);
    owners.set(firstNeighbor, 2);
    const owner = (h: number): number => owners.get(h) ?? 0;

    expect(isFrontHex(CENTER, owner, W, H)).toBe(true);
  });

  it("false: hex is non-neutral but every neighbor is neutral (owner 0)", () => {
    const owners = new Map<number, number>([[CENTER, 1]]);
    const owner = (h: number): number => owners.get(h) ?? 0;

    expect(isFrontHex(CENTER, owner, W, H)).toBe(false);
  });

  it("false: hex and every neighbor share the same owner", () => {
    const owner = (): number => 1;

    expect(isFrontHex(CENTER, owner, W, H)).toBe(false);
  });

  it("false: hex itself is neutral, even with different-owner neighbors nearby", () => {
    const owners = new Map<number, number>();
    const neighbors = neighborsOddR(CENTER, W, H);
    owners.set(neighbors[0], 1);
    owners.set(neighbors[1], 2);
    const owner = (h: number): number => owners.get(h) ?? 0;

    expect(isFrontHex(CENTER, owner, W, H)).toBe(false);
  });
});

describe("CITY_NEUTRAL — the ink an unheld city is drawn in (round 7 Task 7)", () => {
  /** The server's empire palette, verbatim from WorldRoutes.kt (WorldRoutesTest pins that set). */
  const PALETTE = ["#e6194b", "#f58231", "#ffe119", "#f032e6", "#911eb4", "#46f0f0", "#fabebe", "#e6beff"];

  // A neutral city must not read as SOMEBODY's city. Sharing an empire colour would say the
  // opposite of what the marker means.
  it("is not any empire's colour", () => {
    for (const c of PALETTE) expect(CITY_NEUTRAL).not.toBe(empireRgb(c));
  });

  // Pale on purpose: glyphTint switches to outline ink above 0.5 luminance, so the city glyph
  // reads as dark-on-light rather than white-on-white.
  it("is bright enough that the glyph lands as outline ink", () => {
    expect(glyphTint(CITY_NEUTRAL)).toBe(GLYPH_DARK);
  });

  it("is not a terrain colour either — a city is not landscape", () => {
    for (const terrain of Object.values(TERRAIN_COLORS)) expect(CITY_NEUTRAL).not.toBe(terrain);
  });
});

/** Round-8 Task 6: the river ink, mirrored from the design-system canvas. */
describe("RIVER_INK", () => {
  const luminance = (hex: number): number => {
    const r = ((hex >> 16) & 0xff) / 255;
    const g = ((hex >> 8) & 0xff) / 255;
    const b = (hex & 0xff) / 255;
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };

  it("is the canvas value, not a value this file chose", () => {
    expect(RIVER_INK).toBe(0x3d7bd6);
  });

  it("cannot be mistaken for the sea it runs into", () => {
    // A river is a line drawn ON the land; at water's own luminance it would read as a thin arm
    // of it. The canvas picked the gap; this holds the gap.
    expect(Math.abs(luminance(RIVER_INK) - luminance(TERRAIN_COLORS[0]))).toBeGreaterThanOrEqual(0.2);
  });

  it("is not an empire hue, so a river is never read as a border", () => {
    const palette = ["#e6194b", "#f58231", "#ffe119", "#f032e6", "#911eb4", "#46f0f0", "#fabebe", "#e6beff"];
    for (const c of palette) expect(RIVER_INK).not.toBe(empireRgb(c));
  });
});

/**
 * Round-9 Task 1: the motif ink factors.
 *
 * A motif is drawn in its OWN terrain's hue family — that is the rule that keeps "the map stays a
 * map, identity lives in the border ink" true once tiles carry drawn symbols. These tests hold the
 * two halves of it: the ink is darker terrain, and it is nowhere near an empire hue.
 */
describe("motif ink (round-9 spec §1)", () => {
  const channels = (rgb: number): [number, number, number] => [(rgb >> 16) & 0xff, (rgb >> 8) & 0xff, rgb & 0xff];
  const terrains = Object.keys(TERRAIN_COLORS).map(Number);
  const WATER = 0;

  it("lighten multiplies each channel and clamps at 255", () => {
    expect(lighten(0x7fa85f, 1.25)).toBe(0x9fd277);
    // Plains' green would overflow at 2x; the clamp is per channel, not on the packed number, so
    // an overflowing green must not carry into red.
    const [r, g, b] = channels(lighten(0x7fa85f, 2));
    expect([r, g, b]).toEqual([254, 255, 190]);
  });

  it("lighten(rgb, 1) is the colour itself", () => {
    for (const t of terrains) expect(lighten(TERRAIN_COLORS[t], 1)).toBe(TERRAIN_COLORS[t]);
  });

  it("motifInk is its own terrain, darker on every channel — on land", () => {
    for (const t of terrains) {
      if (t === WATER) continue; // the one exception, asserted in its own right below
      const [ir, ig, ib] = channels(motifInk(t));
      const [tr, tg, tb] = channels(TERRAIN_COLORS[t]);
      expect(ir, `terrain ${t} red`).toBeLessThanOrEqual(tr);
      expect(ig, `terrain ${t} green`).toBeLessThanOrEqual(tg);
      expect(ib, `terrain ${t} blue`).toBeLessThanOrEqual(tb);
      expect(motifInk(t), `terrain ${t}`).not.toBe(TERRAIN_COLORS[t]);
    }
  });

  it("water's motif is LIGHTER than water, because its fill is too dark to darken", () => {
    // Darkening #0e1e3e gives #070f1f — curls you cannot see against the sea they are drawn on.
    // The canvas's answer is to go the other way, staying inside water's own hue family.
    const [ir, ig, ib] = channels(motifInk(WATER));
    const [tr, tg, tb] = channels(TERRAIN_COLORS[WATER]);
    expect(ir).toBeGreaterThan(tr);
    expect(ig).toBeGreaterThan(tg);
    expect(ib).toBeGreaterThan(tb);
    expect(motifInk(WATER)).toBe(0x234b9b);
  });

  it("no motif ink is river ink — a wave curl must never read as a river", () => {
    // Both live on water and both are blue; the two are told apart by being different colours,
    // which is a fact worth a test rather than a coincidence of two constants.
    for (const t of terrains) {
      expect(motifInk(t), `terrain ${t} ink`).not.toBe(RIVER_INK);
      expect(motifHighlight(t), `terrain ${t} highlight`).not.toBe(RIVER_INK);
    }
  });

  it("motifInk is never an empire hue — a motif can never be read as someone's colour", () => {
    // Mirrors WorldRoutes.PALETTE (pinned server-side by WorldRoutesTest); the client has no copy
    // of the palette to import, and this is the assertion that needs one.
    const palette = ["#e6194b", "#f58231", "#ffe119", "#f032e6", "#911eb4", "#46f0f0", "#fabebe", "#e6beff"];
    for (const t of terrains) {
      for (const c of palette) {
        expect(motifInk(t), `terrain ${t} vs ${c}`).not.toBe(empireRgb(c));
        expect(motifHighlight(t), `terrain ${t} highlight vs ${c}`).not.toBe(empireRgb(c));
      }
    }
  });

  it("motifHighlight is lighter than the terrain, or equal where a channel is already full", () => {
    for (const t of terrains) {
      const [hr, hg, hb] = channels(motifHighlight(t));
      const [tr, tg, tb] = channels(TERRAIN_COLORS[t]);
      expect(hr, `terrain ${t} red`).toBeGreaterThanOrEqual(tr);
      expect(hg, `terrain ${t} green`).toBeGreaterThanOrEqual(tg);
      expect(hb, `terrain ${t} blue`).toBeGreaterThanOrEqual(tb);
    }
  });

  it("carries the design-system canvas's three factors, not values this file chose", () => {
    expect(MOTIF_INK_DARKEN).toBe(0.5);
    expect(MOTIF_HIGHLIGHT_LIGHTEN).toBe(1.25);
    expect(MOTIF_WATER_LIGHTEN).toBe(2.5);
    expect(motifInk(1)).toBe(darken(TERRAIN_COLORS[1], MOTIF_INK_DARKEN));
    expect(motifInk(WATER)).toBe(lighten(TERRAIN_COLORS[WATER], MOTIF_WATER_LIGHTEN));
    expect(motifHighlight(1)).toBe(lighten(TERRAIN_COLORS[1], MOTIF_HIGHLIGHT_LIGHTEN));
  });
});
