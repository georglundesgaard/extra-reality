// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import {
  ATLAS_HEX_PX,
  ATLAS_PAD,
  atlasCell,
  atlasSize,
  buildMotifAtlas,
  MOTIF_SPRITE_HEIGHT,
  MOTIF_SPRITE_WIDTH,
  motifTint,
  variantFor
} from "../src/motifAtlas";
import { MOTIF_VARIANTS } from "../src/motifs";
import { darken, OWNED_DARKEN_MAX, OWNED_DARKEN_MIN, ownedDarken } from "../src/colors";

const TERRAINS = [0, 1, 2, 3, 4];
const VARIANTS = Array.from({ length: MOTIF_VARIANTS }, (_, i) => i);

describe("motifAtlas (round-9 spec §2)", () => {
  describe("atlasCell", () => {
    it("gives every (terrain, variant) a cell of one padded hex", () => {
      for (const t of TERRAINS) {
        for (const v of VARIANTS) {
          const cell = atlasCell(t, v);
          expect(cell.w, `terrain ${t} variant ${v}`).toBe(ATLAS_HEX_PX + 2 * ATLAS_PAD);
          expect(cell.h, `terrain ${t} variant ${v}`).toBeGreaterThan(cell.w); // a pointy-top hex is taller
        }
      }
    });

    it("keeps all thirty inside the sheet and off each other", () => {
      // A cell that overlapped its neighbour would bleed another terrain's motif into a sprite —
      // and a texture atlas fails that way silently, as a smear, not as an error.
      const { w, h } = atlasSize();
      const cells = TERRAINS.flatMap((t) => VARIANTS.map((v) => ({ t, v, ...atlasCell(t, v) })));
      expect(cells).toHaveLength(TERRAINS.length * MOTIF_VARIANTS);
      for (const c of cells) {
        expect(c.x, `terrain ${c.t} variant ${c.v}`).toBeGreaterThanOrEqual(0);
        expect(c.y, `terrain ${c.t} variant ${c.v}`).toBeGreaterThanOrEqual(0);
        expect(c.x + c.w, `terrain ${c.t} variant ${c.v}`).toBeLessThanOrEqual(w);
        expect(c.y + c.h, `terrain ${c.t} variant ${c.v}`).toBeLessThanOrEqual(h);
      }
      for (let i = 0; i < cells.length; i++) {
        for (let j = i + 1; j < cells.length; j++) {
          const a = cells[i];
          const b = cells[j];
          const apart = a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y;
          expect(apart, `${a.t}/${a.v} overlaps ${b.t}/${b.v}`).toBe(true);
        }
      }
    });

    it("lays variants across and terrains down", () => {
      expect(atlasCell(0, 1).x).toBeGreaterThan(atlasCell(0, 0).x);
      expect(atlasCell(0, 1).y).toBe(atlasCell(0, 0).y);
      expect(atlasCell(1, 0).y).toBeGreaterThan(atlasCell(0, 0).y);
      expect(atlasCell(1, 0).x).toBe(atlasCell(0, 0).x);
    });
  });

  describe("variantFor", () => {
    it("is in range and stable for a given hex", () => {
      for (const hex of [0, 1, 41, 5000, 99999]) {
        const v = variantFor(hex);
        expect(v).toBeGreaterThanOrEqual(0);
        expect(v).toBeLessThan(MOTIF_VARIANTS);
        expect(variantFor(hex)).toBe(v);
      }
    });

    it("spreads roughly evenly over ten thousand hexes", () => {
      // Not a statistics exercise: a hash that clumped would tile the map with one forest and
      // undo the whole point of having six of each.
      const counts = new Array<number>(MOTIF_VARIANTS).fill(0);
      for (let hex = 0; hex < 10000; hex++) counts[variantFor(hex)]++;
      for (let v = 0; v < MOTIF_VARIANTS; v++) {
        expect(counts[v] / 10000, `variant ${v}`).toBeGreaterThanOrEqual(0.1);
        expect(counts[v] / 10000, `variant ${v}`).toBeLessThanOrEqual(0.25);
      }
    });

    it("does not repeat itself along a row of neighbouring hexes", () => {
      const run = Array.from({ length: 12 }, (_, i) => variantFor(1000 + i));
      expect(new Set(run).size).toBeGreaterThan(1);
    });
  });

  describe("motifTint", () => {
    it("leaves a neutral hex's motif alone whatever its control byte says", () => {
      for (const control of [0, 1, 128, 255]) expect(motifTint(false, control)).toBe(0xffffff);
    });

    it("darkens an owned hex's motif by exactly the factor hexFill uses", () => {
      // Same factor, so the motif sinks into owned ground with the fill instead of floating on it
      // — the tint is the whole reason a drawn tile still reads as territory.
      expect(motifTint(true, 255)).toBe(darken(0xffffff, OWNED_DARKEN_MAX));
      expect(motifTint(true, 1)).toBe(darken(0xffffff, OWNED_DARKEN_MIN));
      for (const control of [1, 64, 128, 200, 255]) {
        expect(motifTint(true, control), `control ${control}`).toBe(darken(0xffffff, ownedDarken(control)));
      }
    });
  });

  describe("the sprite's world size", () => {
    it("makes the hex inside the padded cell exactly one hex wide", () => {
      // The sprite is sized to the PADDED cell, so the gutter that stops atlas bleed falls outside
      // the hexagon instead of shrinking it. Sizing to the bare hex would scale the padding in and
      // leave every motif a few percent small — invisible in one frame, wrong on every hex.
      const cell = atlasCell(0, 0);
      expect(MOTIF_SPRITE_WIDTH).toBeCloseTo(cell.w / ATLAS_HEX_PX, 12);
      expect(MOTIF_SPRITE_WIDTH).toBeGreaterThan(1);
      expect(MOTIF_SPRITE_WIDTH).toBeLessThan(1.2);
    });

    it("keeps the cell's aspect, so a motif is not stretched", () => {
      const cell = atlasCell(0, 0);
      expect(MOTIF_SPRITE_HEIGHT / MOTIF_SPRITE_WIDTH).toBeCloseTo(cell.h / cell.w, 12);
    });
  });

  describe("buildMotifAtlas", () => {
    it("returns null without a 2D context, and does not throw", () => {
      // jsdom has no canvas, which is also the browser-preview case the spec calls out: the map
      // then renders exactly as it does today rather than failing to render at all.
      expect(() => buildMotifAtlas()).not.toThrow();
      expect(buildMotifAtlas()).toBe(null);
    });
  });
});
