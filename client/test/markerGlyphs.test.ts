import { describe, expect, it } from "vitest";
import {
  GLYPH_DARK,
  GLYPH_MIN_SCREEN_PX,
  glyphImageSource,
  glyphPathData,
  glyphTint,
  glyphVisible
} from "../src/markerGlyphs";

// The shipped icon shape: viewBox-only svg, single currentColor path (army.svg et al).
const SAMPLE_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><path fill="currentColor" d="M19.75 14.438c1 2 3 4 5 6z"/></svg>';

describe("glyphTint", () => {
  it("uses a white glyph on dark empire fills", () => {
    // red, magenta, purple — the dark half of the server's 8-color palette
    expect(glyphTint(0xe6194b)).toBe(0xffffff);
    expect(glyphTint(0xf032e6)).toBe(0xffffff);
    expect(glyphTint(0x911eb4)).toBe(0xffffff);
  });

  it("uses the dark outline ink on bright empire fills", () => {
    // yellow, cyan, pink, lavender, orange — white-on-bright would wash out
    expect(glyphTint(0xffe119)).toBe(GLYPH_DARK);
    expect(glyphTint(0x46f0f0)).toBe(GLYPH_DARK);
    expect(glyphTint(0xfabebe)).toBe(GLYPH_DARK);
    expect(glyphTint(0xe6beff)).toBe(GLYPH_DARK);
    expect(glyphTint(0xf58231)).toBe(GLYPH_DARK);
  });

  it("goes dark on the white fallback fill", () => {
    expect(glyphTint(0xffffff)).toBe(GLYPH_DARK);
  });
});

describe("glyphVisible", () => {
  it("hides the glyph below the readability floor and shows it at/above", () => {
    expect(glyphVisible(GLYPH_MIN_SCREEN_PX - 0.1)).toBe(false);
    expect(glyphVisible(GLYPH_MIN_SCREEN_PX)).toBe(true);
    expect(glyphVisible(GLYPH_MIN_SCREEN_PX * 2)).toBe(true);
  });
});

describe("glyphPathData", () => {
  it("extracts the path data from a shipped icon svg", () => {
    expect(glyphPathData(SAMPLE_SVG)).toBe("M19.75 14.438c1 2 3 4 5 6z");
  });
});

describe("glyphImageSource", () => {
  it("builds an svg data URI with a white fill and explicit raster size", () => {
    const uri = glyphImageSource(SAMPLE_SVG, 128);
    expect(uri.startsWith("data:image/svg+xml;utf8,")).toBe(true);
    const svg = decodeURIComponent(uri.slice("data:image/svg+xml;utf8,".length));
    // currentColor would rasterize black, which a Pixi tint cannot recolor — it must be white.
    expect(svg).not.toContain("currentColor");
    expect(svg).toContain('fill="#ffffff"');
    // viewBox-only svg has no intrinsic size in some engines; the raster size must be explicit.
    expect(svg).toContain('width="128"');
    expect(svg).toContain('height="128"');
    expect(svg).toContain('viewBox="0 0 512 512"');
  });
});
