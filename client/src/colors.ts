import { neighborsOddR } from "./chunk";

/**
 * The single color table for hex rendering, shared by the far-mode texture
 * builder and the near-mode vector layer in map.ts, and (Task 6) the map
 * legend. Terrain ids match sim/src/main/kotlin/er/sim/Terrain.kt.
 */
const TERRAIN_WATER = 0;
const TERRAIN_PLAINS = 1;
const TERRAIN_FOREST = 2;
const TERRAIN_HILLS = 3;
const TERRAIN_MOUNTAIN = 4;

export const TERRAIN_COLORS: Record<number, number> = {
  [TERRAIN_WATER]: 0x0e1e3e,
  [TERRAIN_PLAINS]: 0x7fa85f,
  [TERRAIN_FOREST]: 0x3f6e3a,
  [TERRAIN_HILLS]: 0xa08f66,
  [TERRAIN_MOUNTAIN]: 0x8d8d99
};

/**
 * Owned territory reads as *darkened terrain*, not as tinted terrain: the map stays a map, and
 * empire identity is carried by the border color instead (see borderColor/isBorderHex). These
 * are the multiply factors at the two ends of the control range — a barely-held hex is 15%
 * darker than raw terrain, a firmly-held one 45% darker.
 */
export const OWNED_DARKEN_MIN = 0.85;
export const OWNED_DARKEN_MAX = 0.55;

/** Multiply factor turning an empire's (bright) color into its border tone. */
export const BORDER_DARKEN = 0.65;

/** Far-mode texel for a hex on a contested front: a near-black seam, whoever owns it. */
export const FRONT_FILL = 0x141414;

/** Near-mode front contour stroke color. */
export const FRONT_STROKE = 0x1b1b1b;

/** Splits a packed 0xRRGGBB number into its [r, g, b] channels (0-255 each). */
function channels(rgb: number): [number, number, number] {
  return [(rgb >> 16) & 0xff, (rgb >> 8) & 0xff, rgb & 0xff];
}

/** Packs [r, g, b] channels (0-255 each) into a 0xRRGGBB number. */
function pack(r: number, g: number, b: number): number {
  return (r << 16) | (g << 8) | b;
}

/** Parses an empire's "#rrggbb" (or bare "rrggbb") color string into a packed 0xRRGGBB number. */
export function empireRgb(colorHex: string): number {
  const parsed = Number.parseInt(colorHex.replace("#", ""), 16);
  return Number.isNaN(parsed) ? 0xffffff : parsed;
}

/** Multiply factor for an owned hex, lerped OWNED_DARKEN_MIN -> OWNED_DARKEN_MAX over control 1..255. */
export function ownedDarken(control: number): number {
  const t = (control - 1) / 254;
  return OWNED_DARKEN_MIN + (OWNED_DARKEN_MAX - OWNED_DARKEN_MIN) * t;
}

/**
 * Fill color for a hex given its terrain id, whether it is owned at all, and its control level
 * (0-255, only meaningful when owned). Neutral hexes render as pure terrain color; owned hexes
 * render as that same terrain darkened by ownedDarken(control) — the harder an empire holds a
 * hex, the darker it goes. Which empire owns it is NOT in this color: that is what the border
 * ring carries (see borderColor).
 */
export function hexFill(terrain: number, owned: boolean, control: number): number {
  const terrainColor = TERRAIN_COLORS[terrain] ?? TERRAIN_COLORS[TERRAIN_WATER];
  return owned ? darken(terrainColor, ownedDarken(control)) : terrainColor;
}

/**
 * Fill for a city nobody holds (round-7 spec §2).
 *
 * Off-white, and deliberately outside both palettes: an unheld city drawn in an empire colour
 * would say the opposite of what it is, and drawn in a terrain colour it would read as landscape
 * rather than as a place. Pale enough that glyphTint puts the city glyph on it as outline ink
 * (its luminance clears the 0.5 threshold), the same way the bright half of the empire palette
 * already works.
 *
 * A held city is drawn in its owner's BORDER ink instead — the same tone the territory edge uses,
 * because that is already the map's way of saying "this is theirs".
 */
export const CITY_NEUTRAL = 0xe8e8f0;

/** The border tone for an empire: its own color, darkened so it reads as ink over the terrain. */
export function borderColor(empireColor: number): number {
  return darken(empireColor, BORDER_DARKEN);
}

/** Multiplies each RGB channel of `rgb` by `factor` (e.g. FRONT_DARKEN) and rounds. */
export function darken(rgb: number, factor: number): number {
  const [r, g, b] = channels(rgb);
  return pack(Math.round(r * factor), Math.round(g * factor), Math.round(b * factor));
}

/**
 * Motif ink (round-9 spec §1), mirrored from the design-system canvas (Map board, *Terrain
 * motifs*) — if Georg changes the canvas these follow it, they are not this file's to pick.
 *
 * A motif is drawn in its OWN terrain's hue family: the terrain colour darkened for the strokes,
 * lightened for the highlight a hill's upper arc or a mountain's lit face carries. That is the
 * whole reason a drawn tile cannot start saying what a border says — an empire hue never enters
 * a motif, so territory still darkens terrain and identity still lives in the border ink.
 */
export const MOTIF_INK_DARKEN = 0.5;
export const MOTIF_HIGHLIGHT_LIGHTEN = 1.25;
/**
 * Water is the exception the canvas carved out (spec §1 *Ink*, amended 2026-09-09): its fill is
 * already near-black, so darkening it produces curls indistinguishable from the sea they are drawn
 * on. Water's motif is its own fill LIGHTENED instead — the same hue family, still not river ink.
 */
export const MOTIF_WATER_LIGHTEN = 2.5;

/**
 * Multiplies each RGB channel of `rgb` by `factor`, clamped at 255 per channel.
 *
 * Per channel, not on the packed number: plains' green saturates well before its red does, and
 * clamping the packed value would carry the overflow into the next channel and change the hue
 * into something outside the terrain family entirely.
 */
export function lighten(rgb: number, factor: number): number {
  const [r, g, b] = channels(rgb);
  const cap = (v: number): number => Math.min(255, Math.round(v * factor));
  return pack(cap(r), cap(g), cap(b));
}

/** The stroke colour for `terrain`'s motif: its own colour, darkened — lightened for water. */
export function motifInk(terrain: number): number {
  const fill = TERRAIN_COLORS[terrain] ?? TERRAIN_COLORS[TERRAIN_WATER];
  return terrain === TERRAIN_WATER ? lighten(fill, MOTIF_WATER_LIGHTEN) : darken(fill, MOTIF_INK_DARKEN);
}

/** The highlight colour for `terrain`'s motif (hills' upper arc, a mountain's lit face). */
export function motifHighlight(terrain: number): number {
  return lighten(TERRAIN_COLORS[terrain] ?? TERRAIN_COLORS[TERRAIN_WATER], MOTIF_HIGHLIGHT_LIGHTEN);
}

/**
 * True iff `hex` sits on a contested front: it is itself owned by a
 * non-neutral empire (owner id != 0) AND at least one of its neighbors
 * (per neighborsOddR) is owned by a *different* non-neutral empire.
 *
 * `owner` is a caller-supplied lookup from (global) hex id to owner id;
 * for a neighbor whose chunk isn't loaded yet, callers should have it
 * return 0 (neutral) so an unknown neighbor never registers as a front —
 * per the brief, "unknown neighbor chunk = not a front".
 */
export function isFrontHex(
  hex: number,
  owner: (h: number) => number,
  width: number,
  height: number
): boolean {
  const mine = owner(hex);
  if (mine === 0) return false;

  for (const neighbor of neighborsOddR(hex, width, height)) {
    const theirs = owner(neighbor);
    if (theirs !== 0 && theirs !== mine) return true;
  }
  return false;
}

/**
 * True iff `hex` sits on the outline of its owner's territory: it is owned (owner id != 0) AND
 * either some in-bounds neighbor has a *different* owner — enemy or neutral alike, unlike
 * isFrontHex which only counts rival empires — or it has fewer than 6 in-bounds neighbors, i.e.
 * it runs along the map edge (where there is no neighbor to differ from, but the territory
 * visibly ends all the same).
 *
 * `owner` follows isFrontHex's contract: a hex in a chunk that isn't loaded yet reads as 0. That
 * makes an unloaded neighbor look neutral and so briefly paints a border along the loading seam,
 * which resolves itself as soon as the chunk arrives and the chunk is repainted.
 */
export function isBorderHex(
  hex: number,
  owner: (h: number) => number,
  width: number,
  height: number
): boolean {
  const mine = owner(hex);
  if (mine === 0) return false;

  const neighbors = neighborsOddR(hex, width, height);
  if (neighbors.length < 6) return true;

  return neighbors.some((neighbor) => owner(neighbor) !== mine);
}

/**
 * River ink (round-8 spec §3), taken from the design-system canvas as Georg set it — not a
 * proposal this file gets to reconsider.
 *
 * Chosen to be unmistakable against water: luminance 0.46 against water's 0.11, so a river reads
 * as a line drawn ON the land rather than as a thin arm of the sea. It is not an empire hue, so a
 * river can never be mistaken for a border.
 */
export const RIVER_INK = 0x3d7bd6;
