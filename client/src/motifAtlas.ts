import { Rectangle, Texture } from "pixi.js";
import { darken, ownedDarken } from "./colors";
import { MOTIF_VARIANTS, drawMotif } from "./motifs";

/**
 * The motif atlas (round-9 spec §2): all thirty motifs drawn once into one offscreen canvas and
 * uploaded as a single texture, so the near-mode layer can place one pooled sprite per visible hex
 * and still cost one draw call.
 *
 * Drawing the motifs per hex as vector strokes was the alternative the spec rejected: at the
 * near-mode threshold a viewport holds thousands of hexes, and thousands of little stroked paths
 * per rebuild is not a budget a phone has. Here the strokes are paid for once, at startup.
 */

/** The hex width every atlas cell is drawn at — big enough that a 256 px/hex zoom is a downscale. */
export const ATLAS_HEX_PX = 128;
/**
 * Transparent margin around each cell.
 *
 * Linear filtering samples just outside a sub-texture's frame, so without a gutter a mountain's
 * peak would pick up the neighbouring cell's ink along its edge at some zooms — the classic atlas
 * bleed. The sprite is sized to the PADDED cell, so the padding is part of the hex, not extra.
 */
export const ATLAS_PAD = 4;

/** Terrain ids 0..4 (water, plains, forest, hills, mountain) — one atlas row each. */
const TERRAIN_COUNT = 5;

/** A pointy-top hex is 4/3 as tall as it is wide (HEX_VRADIUS is 2/3 of a hex width). */
const HEX_ASPECT = 4 / 3;

const CELL_W = ATLAS_HEX_PX + 2 * ATLAS_PAD;
const CELL_H = Math.round(ATLAS_HEX_PX * HEX_ASPECT) + 2 * ATLAS_PAD;

/**
 * The sprite's size in WORLD units (1 = one hex width). The cell is padded, so it is a little
 * wider than a hex — sizing the sprite to the padded cell is what makes the hex INSIDE it land
 * exactly one hex wide, with the gutter falling harmlessly outside the hexagon.
 */
export const MOTIF_SPRITE_WIDTH = CELL_W / ATLAS_HEX_PX;
export const MOTIF_SPRITE_HEIGHT = CELL_H / ATLAS_HEX_PX;

/**
 * The same sizing as a SCALE factor, for the particle layer (issue #936).
 *
 * A Particle has no width/height setters — it carries scaleX/scaleY — so the cell's pixel size has
 * to be turned into world units here: one atlas hex is drawn at ATLAS_HEX_PX, and one world unit
 * is one hex wide, so every cell (padding included) lands at exactly the size the Sprite layer
 * used. One constant rather than a division per particle, and every cell is the same size, so a
 * texture swap on a reused particle leaves it correct.
 */
export const MOTIF_PARTICLE_SCALE = 1 / ATLAS_HEX_PX;

export interface AtlasCell {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Where (terrain, variant) lives on the sheet: variants across, terrains down. */
export function atlasCell(terrain: number, variant: number): AtlasCell {
  return { x: variant * CELL_W, y: terrain * CELL_H, w: CELL_W, h: CELL_H };
}

/** The whole sheet's pixel size. */
export function atlasSize(): { w: number; h: number } {
  return { w: MOTIF_VARIANTS * CELL_W, h: TERRAIN_COUNT * CELL_H };
}

/**
 * Which of the six motifs hex `hex` wears — Knuth's multiplicative hash, taken mod the variant
 * count.
 *
 * A hash of the id rather than anything stored: the choice must be the same on every client and
 * survive a reload with nothing to persist, and it must not correlate with position, or the map
 * would grow visible stripes of one forest. `Math.imul` keeps the multiply exact in 32 bits.
 */
export function variantFor(hex: number): number {
  return (Math.imul(hex, 2654435761) >>> 0) % MOTIF_VARIANTS;
}

/**
 * The sprite tint for a motif on a hex: white (the texture's own ink) when neutral, white darkened
 * by exactly the factor `hexFill` applies to the terrain colour when owned.
 *
 * The same factor on purpose. Territory reads as darkened terrain, and a motif that kept its
 * brightness over owned ground would float above the fill instead of belonging to it.
 */
export function motifTint(owned: boolean, control: number): number {
  return owned ? darken(0xffffff, ownedDarken(control)) : 0xffffff;
}

export interface MotifAtlas {
  texture: Texture;
  cell(terrain: number, variant: number): Texture;
}

/**
 * Draws every motif into one canvas and returns the atlas, or **null** when there is no 2D context
 * to draw into (jsdom, and some browser previews).
 *
 * Null is a supported outcome, not a failure: the map skips the motif layer entirely and renders
 * exactly as it did before this epic. A map that refused to draw because it could not draw trees
 * would be far worse than a map without trees.
 */
export function buildMotifAtlas(): MotifAtlas | null {
  const canvas = document.createElement("canvas");
  const { w, h } = atlasSize();
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  for (let terrain = 0; terrain < TERRAIN_COUNT; terrain++) {
    for (let variant = 0; variant < MOTIF_VARIANTS; variant++) {
      const cell = atlasCell(terrain, variant);
      drawMotif(ctx, terrain, variant, cell.x + cell.w / 2, cell.y + cell.h / 2, ATLAS_HEX_PX);
    }
  }

  const texture = Texture.from(canvas);
  // Linear: a cell is drawn at 128 px and shown at anything from 14 to 256, so it is nearly always
  // being resampled, and nearest would turn a hill's arc into a staircase at the threshold.
  texture.source.scaleMode = "linear";

  const cells = new Map<number, Texture>();
  return {
    texture,
    cell(terrain: number, variant: number): Texture {
      const key = terrain * MOTIF_VARIANTS + variant;
      const existing = cells.get(key);
      if (existing) return existing;
      const { x, y, w: cw, h: ch } = atlasCell(terrain, variant);
      const sub = new Texture({ source: texture.source, frame: new Rectangle(x, y, cw, ch) });
      cells.set(key, sub);
      return sub;
    }
  };
}
