/**
 * Force-marker glyphs (design-system application): the army/garrison icons the
 * drawer rows already use, drawn INSIDE the map's circle/square markers so the
 * two surfaces speak the same icon language. Pure helpers only — the Pixi
 * texture/sprite wiring lives in map.ts, which is not under jsdom test; these
 * are, so everything decidable stays here.
 */

/** Dark glyph ink for bright fills: the same near-black the marker outlines and
 *  front seams use (map.ts MARKER_OUTLINE / colors.ts FRONT_FILL). */
export const GLYPH_DARK = 0x141414;

/** Below this on-screen marker radius (CSS px) the glyph is mush, not meaning:
 *  at the 6px own-army floor a 512-grid silhouette reads as dirt on the fill.
 *  The bare shape+color still carries kind and owner there, as it always did. */
export const GLYPH_MIN_SCREEN_PX = 8;

/**
 * Glyph tint for a marker filled with `fill` (0xRRGGBB): white on the dark half
 * of the empire palette (red, magenta, purple), outline-ink on the bright half
 * (yellow, cyan, pink, lavender, orange) where white would wash out. Plain
 * weighted luminance at 0.5 — the palette is curated and nowhere near the
 * threshold, so gamma correctness buys nothing here.
 */
export function glyphTint(fill: number): number {
  const r = (fill >> 16) & 0xff;
  const g = (fill >> 8) & 0xff;
  const b = fill & 0xff;
  const luminance = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  return luminance < 0.5 ? 0xffffff : GLYPH_DARK;
}

/** True when a marker's on-screen radius (CSS px) is big enough for its glyph to read. */
export function glyphVisible(markerScreenPx: number): boolean {
  return markerScreenPx >= GLYPH_MIN_SCREEN_PX;
}

/** The `d` of an icon's single path — the shipped icons are all one-path svgs
 *  (see client/src/assets, CREDITS.md); used by the legend to inline the glyph. */
export function glyphPathData(svgRaw: string): string {
  const match = svgRaw.match(/<path[^>]*\bd="([^"]+)"/);
  return match ? match[1] : "";
}

/**
 * Data URI for rasterizing an icon svg at `sizePx`, for Texture.from:
 * currentColor is swapped for white (a Pixi tint multiplies, so black could
 * never be recolored) and explicit width/height are injected because a
 * viewBox-only svg has no intrinsic raster size in every engine.
 */
export function glyphImageSource(svgRaw: string, sizePx: number): string {
  const sized = svgRaw
    .replace(/fill="currentColor"/g, 'fill="#ffffff"')
    .replace("<svg ", `<svg width="${sizePx}" height="${sizePx}" `);
  return `data:image/svg+xml;utf8,${encodeURIComponent(sized)}`;
}
