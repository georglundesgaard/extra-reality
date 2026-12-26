# Extra Reality — Terrain Motifs Design Spec (Epic 13, Round 9)

*Brainstormed with Georg on 2026-09-09. Georg's ask: "create textured
graphics for the different tile types: plains, hills, mountains, with or
without rivers, with or without bridged rivers, etc." Amends the founding
spec's graphics section where stated; where the two differ, this spec
wins.*

## Motivation

The map is flat colour: five terrain fills, darkened where owned, with
vector borders, seams, rivers and markers on top. It reads correctly and it
reads as a diagram. Mighty Empires' tiles read as *places* — a forest has
trees, a hill has a silhouette — and the Living Map epic just gave the
continent ranges, cities and rivers worth looking at. This epic gives the
tiles themselves a drawn, campaign-map character without abandoning the
founding decision that the map is rendered from data, not from imported
art.

## Decisions (Georg, 2026-09-09)

| Question | Ruling |
|---|---|
| Where does the art come from? | **Procedural, generated in code** from the palette — no imported or generated assets, no licensing. |
| What does a textured tile look like? | **Symbolic motifs, campaign-map style**: trees on forest, ridge arcs on hills, peaks on mountains, grass ticks on plains, wave curls on water. Palette unchanged. |
| Far mode? | **Near mode only** (≥ 14 px/hex, `NEAR_MODE_MIN_SCALE`). World zoom stays the flat texel map. |
| How do motifs get onto the map? | **A pre-rendered motif atlas + one sprite per visible hex** (approach A). Not per-hex vector strokes (too slow at the threshold), not a shader mesh (motifs would ignore hex boundaries). |
| Rivers, bridges, cities, passes? | **Not tiles.** Rivers and bridges stay the edge-stroke layer; cities stay markers; a pass is hills and gets the hills motif. "Tile with river" variants would be hundreds of edge-state combinations for nothing the stroke layer does not already do. |

**The design-system rule this must never break:** *the map stays a map —
territory darkens terrain, identity lives in the border ink.* A motif is
drawn in its own terrain's hue family and darkens with ownership like the
fill under it, so it can never be read as an empire's colour.

**Scope:** client + design system only. No sim, server, wire, tuning or
world change; no regenerate needed; production gets it on the next
promotion.

---

## 1. The motif generator

**Module:** `client/src/motifs.ts`, pure and jsdom-testable.

```ts
export const MOTIF_VARIANTS = 6;                 // per terrain
export interface MotifCanvas {                   // the subset of CanvasRenderingContext2D we use,
  beginPath(): void; moveTo(x: number, y: number): void;         // so tests can record instead of paint
  lineTo(x: number, y: number): void; arc(x: number, y: number, r: number, a0: number, a1: number): void;
  closePath(): void; stroke(): void; fill(): void;
  lineWidth: number; strokeStyle: string; fillStyle: string; lineCap: CanvasLineCap;
  save(): void; restore(): void; clip(): void;
}
/** Draws one motif for `terrain` (Terrain id 0..4), `variant` (0..MOTIF_VARIANTS-1), into a
 *  pointy-top hex of `hexWidth` px whose centre is (cx, cy). Deterministic: seeded by
 *  (terrain, variant) only. Clips to the hex inset by MOTIF_INSET. */
export function drawMotif(ctx: MotifCanvas, terrain: number, variant: number, cx: number, cy: number, hexWidth: number): void;
```

**Seeding.** `mulberry32(hash(terrain, variant))` — a small integer PRNG in
the module; no `Math.random` anywhere in it. Same inputs, same strokes, on
every device and reload.

**Vocabulary** (counts are the density bounds the tests assert):

| terrain | motif | count | notes |
|---|---|---|---|
| Plains | short grass ticks + dots | 5–7 ticks, 1–2 dots | still the calm base; *[amended 2026-09-10 by ruling on PR #799: was 2–3 — plains had a quarter of the ink coverage of the other land terrains]* |
| Forest | tree symbols: round canopy on a short trunk, some conifer triangles | 3–5 trees | loose cluster, ≥ 1 conifer in half the variants |
| Hills | nested arcs, offset | 2–3 arcs | the classic hill silhouette; highlight stroke on the upper arc |
| Mountain | peak triangles with a ridge stroke down one face and a cap line | 1–2 peaks | highlight on the lit face |
| Water | wave curls, horizontal | 2–3 curls | small; water stays quiet |

**Ink.** Motif strokes use the terrain's own colour darkened by
`MOTIF_INK_DARKEN` (default `0.5`); hills and mountains add a highlight
stroke at `MOTIF_HIGHLIGHT_LIGHTEN` (default `1.25`, clamped). **Water is
the exception:** its fill (`#0e1e3e`) is too dark to darken, so wave curls
use the fill lightened by `MOTIF_WATER_LIGHTEN` (default `2.5`, clamped →
`#234b9b`) — still water's own hue family, and distinct from river ink.
All three live in `client/src/colors.ts` beside `OWNED_DARKEN_*` and are
**mirrored from the design-system canvas** (§4). Empire ink never appears
in a motif. *[amended 2026-09-09 while drafting the canvas section: the
water exception.]*

**Geometry.** All strokes are clipped to the hex polygon inset by
`MOTIF_INSET = 0.08 × hexWidth`, so nothing touches the boundary where
borders, seams and rivers are drawn. Stroke widths are fractions of
`hexWidth` (grass `0.03`, trunks `0.03`, arcs `0.035`, peaks `0.04`; hills'
highlight and mountain's ridge/cap on a separate `FINE_LINE_WIDTH = 0.02`),
so a motif reads at 14 px/hex and at 256. *[grass `0.02 → 0.03` by the
same #799 ruling.]*

**Tests** (`client/test/motifs.test.ts`, recording stub for `MotifCanvas`):
every recorded point of every variant lies inside the inset hex polygon
(`hexgeo`'s point-in-polygon); counts per terrain fall within the table's
bounds (trees counted by `arc` calls for canopies, etc. — the test names the
counting rule per terrain); the six variants of a terrain record different
stroke lists; the same call twice records the identical list; `Math.random`
is never called (spy).

## 2. The atlas and the sprite layer

**Atlas** (`client/src/motifAtlas.ts`): after `app.init` in `main.ts`,
`buildMotifAtlas(): MotifAtlas | null` draws every (terrain, variant) cell
into one offscreen canvas — 5 × 6 cells, each a hex `ATLAS_HEX_PX = 128`
wide with `ATLAS_PAD = 4` px, transparent background, motif only — and
uploads it once as a Pixi v8 `Texture` with `scaleMode: "linear"`; each
cell is a sub-`Texture` (frame rectangle). Returns `null` when
`document.createElement("canvas").getContext("2d")` is unavailable (jsdom,
some previews) — **the map then renders exactly as today**.

Pure helpers, tested: `atlasCell(terrain, variant): {x, y, w, h}` (cells
tile the sheet, never overlap, `MOTIF_VARIANTS × 5` of them);
`variantFor(hex): number` (a small integer hash of the hex id mod
`MOTIF_VARIANTS`, roughly uniform over 10,000 ids — assert each variant gets
10–25 %); `motifTint(owned, control): number` (white darkened by
`ownedDarken(control)` when owned, else `0xffffff` — the same factor
`hexFill` applies to the base colour).

**Sprite layer** (`map.ts`): today `rebuildNearMode` draws fills, borders,
seams and rivers into **one** `Graphics`. It becomes two — `fillsGraphics`
then `strokesGraphics` — with a new `motifsContainer` between them, so the
draw order per rebuild is: polygon fills, motif sprites, then every vector
stroke. *[as shipped (PR #790, ruling 2026-09-09): the per-hex black hairline
stays in the fill pass — invisible by construction, since the motif is inset
8 % and the hairline sits on the boundary — saving one polygon per hex.]* Same loop, same visible-hex set; only the target object changes. Per visible hex: one `Sprite` from a **pool**
(`Sprite[]` grown on demand, hidden when unused, never destroyed per
rebuild), `texture = atlas.cell(terrain, variantFor(hex))`, anchored at the
hex centre, `width = hexWidth` in world units (height by the cell's
aspect), `tint = motifTint(owned, control)`. All sprites share the atlas
texture → one batch. When `atlas === null` the layer is skipped entirely.

**Far mode:** untouched. The threshold and the crossfade are exactly today's.

**Nothing else moves:** borders, front seams, river strokes, bridge bars,
route overlays, markers, labels keep their order above the motifs.

## 3. Performance, determinism, failure modes

- **Budget:** worst case ≈ 5,000 visible hexes at 14 px/hex on 1280×800;
  *[measured at ship (PR #790): phone at the threshold unchanged; desktop
  1280×800 pan 30.5 → 23.2 fps, accepted for round 9; the visible-set cache
  that recovers it is #793.]*
  one sprite each, one draw call. Placement is the same loop the fills use.
  Acceptance is empirical — pan and pinch stay smooth on a phone at the
  threshold — checked in the screenshot pass on the PR preview, not asserted
  in a unit test.
- **Determinism:** atlas identical everywhere (seeded by terrain, variant);
  variant per hex identical everywhere (hash of hex id). Frames from any
  device show the same forest on the same hex.
- **No canvas:** atlas `null`, layer skipped, map as today. No throw.
- **Late chunk:** the rebuild after the chunk loads places its sprites, as
  fills do today.
- **Legend:** each terrain swatch in the Legend draws its terrain's
  **variant 0** over its colour via `drawMotif` on a real `<canvas>` (when
  available), so the Legend teaches the symbols the map uses. Falls back to
  the plain swatch when it is not.

## 4. Design system, spec amendment, round

**Design-system canvas (Georg's).** The Map board gains a **Terrain
motifs** section: the five vocabularies in one sentence each; `MOTIF_INK_DARKEN` and `MOTIF_HIGHLIGHT_LIGHTEN` as numbers beside the terrain
swatches; density per terrain; and a rendered row of the six forest
variants so the variation level is visible. Canvas values are
authoritative; `colors.ts` mirrors them. Drafted from this spec after
approval, as for cities and rivers.

**Founding-spec amendment** (graphics section): "The map itself needs no
sprite art" gains *[amended 2026-09-09, Terrain Motifs epic: the map needs
no **imported** sprite art — terrain motifs are procedural, drawn in code
from the palette, so the ruling stands in spirit.]*

**Round 9 — one plan, four tasks** (all client; stacked on `motifs.ts`):

1. `motifs.ts` + `colors.ts` factors + tests.
2. `motifAtlas.ts` + the sprite layer with pooling and tint + tests;
   screenshot pass at 14, 40 and 256 px/hex, 390×844 and 1280×800.
3. Legend swatches + tests; canvas mirror check.
4. Round close: founding-spec amendment, epics row, canvas section
   published; calibration of density and ink factor from the frames.

**Testing & gates.** TDD; client gate after every task
(`cd client && npx vitest run && npx tsc --noEmit && npx vite build`);
screenshot passes for tasks 2 and 3 at both sizes across the zoom range,
frames to `xr-screenshots/pr-<n>/`. No Gradle gate is implicated.

## Out of scope (named)

- Far-mode texturing of any kind (grain, motifs, higher-resolution far
  texture).
- Motifs for cities, passes, bridges or capitals — markers and strokes.
- Imported, commissioned or AI-generated art assets.
- Animation, seasons, weather, day/night.
- A dark-mode map palette (none exists; nothing to theme).
