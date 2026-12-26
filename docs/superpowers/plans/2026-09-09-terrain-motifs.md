# Terrain Motifs Implementation Plan (Round 9)

> **For agentic workers:** this round runs through the GitHub agent
> workflow, not through an in-session executor. Follow
> `docs/superpowers/agent-protocol.md`: claim the issue, work the task
> below TDD, open a PR, wait for a reviewer verdict. Steps use checkbox
> (`- [ ]`) syntax for tracking.

**Goal:** In near mode every hex carries a drawn, campaign-map motif for its
terrain — grass ticks, trees, hill arcs, peaks, wave curls — generated in
code from the palette, so the map reads as places rather than as a diagram,
without a single imported asset.

**Architecture:** A pure motif generator draws one motif per (terrain,
variant) into any drawing context, seeded so it is identical everywhere. At
startup the client renders all thirty motifs once into an offscreen canvas
and uploads it as one atlas texture. Near mode splits its single `Graphics`
into fills and strokes and places one pooled sprite per visible hex between
them, tinted by the same ownership darkening the fills use. Rivers,
bridges, borders, seams, markers and far mode are untouched. When the
canvas is unavailable the atlas is null and the map renders exactly as
today.

**Tech Stack:** TypeScript / PixiJS v8 (`Texture`, `Sprite`, `Graphics`),
Vitest + jsdom (recording stub for the canvas interface; no pixel tests),
Playwright screenshot pass.

**Spec:** `docs/superpowers/specs/2026-09-09-terrain-motifs-design.md` —
read all four sections; §1's vocabulary table and §2's helper signatures
are the contract every task below builds on.

## Global Constraints

- TDD: failing test first, watched failing for the stated reason.
- Client gate after every change:
  `cd client && npx vitest run && npx tsc --noEmit && npx vite build`.
  No Gradle gate is implicated (client + docs only).
- **No `Math.random` anywhere in the motif code** — seeded `mulberry32`
  only; a test spies on it.
- **Palette rule:** a motif's ink is its own terrain colour darkened by
  `MOTIF_INK_DARKEN` (default `0.5`) — except water, whose fill is lightened
  by `MOTIF_WATER_LIGHTEN` (default `2.5`) — highlights lightened by
  `MOTIF_HIGHLIGHT_LIGHTEN` (default `1.25`, clamped to 255 per channel).
  Empire colours never appear in a motif. All three constants live in
  `client/src/colors.ts` and **mirror the design-system canvas** (Map board,
  *Terrain motifs*) — if Georg has set different values there by the time a
  task is picked up, the canvas wins.
- **Near mode only:** nothing in far mode (`chunkTexture`,
  `rebuildChunkTexture`, `farRiversContainer`) changes.
- **Graceful null:** `buildMotifAtlas()` returns `null` without a 2D
  context and every consumer must render as today when it does. jsdom has
  no canvas, so this is the path most tests exercise.
- **Constants** (verbatim from the spec): `MOTIF_VARIANTS = 6`,
  `MOTIF_INSET = 0.08` (× hexWidth), `ATLAS_HEX_PX = 128`, `ATLAS_PAD = 4`,
  stroke widths as fractions of hexWidth: grass `0.03` (was `0.02`; #799), trunk `0.03`, arc
  `0.035`, peak `0.04`, fine lines `0.02`.
- Screenshot passes (frames to `xr-screenshots/pr-<n>/`, linked from the
  PR) for tasks 2 and 3 at **390×844** and **1280×800**, at **14, 40 and 256
  px/hex** for task 2.
- Branches `r9-task-<n>-<slug>`, **stacked** (tasks 2 and 3 build on
  task 1's module). PR bodies carry "Blocked by #<prev>" + "Closes #<issue>".
  Commits end with the repo's standard trailers.

## File structure

| File | Task | Responsibility |
|---|---|---|
| `client/src/motifs.ts` | 1 | **Create** — `MotifCanvas` interface, `mulberry32`, `drawMotif`, per-terrain motif functions |
| `client/src/colors.ts` | 1 | `MOTIF_INK_DARKEN`, `MOTIF_HIGHLIGHT_LIGHTEN`, `lighten()`, `motifInk()`, `motifHighlight()` |
| `client/src/hexgeo.ts` | 1 | export `pointInPolygon` (exists, private) and add `insetHexCorners` |
| `client/src/motifAtlas.ts` | 2 | **Create** — `atlasCell`, `variantFor`, `motifTint`, `buildMotifAtlas`, `MotifAtlas` |
| `client/src/map.ts` | 2 | fills/strokes split, `motifsContainer`, sprite pool, atlas wiring |
| `client/src/main.ts` | 2 | build the atlas after `app.init`, hand it to `MapRenderer` |
| `client/src/ui/legend.ts` | 3 | motif over each terrain swatch via a `<canvas>` |
| `client/styles.css` | 3 | `.terrain-swatch canvas` sizing |
| `docs/superpowers/specs/2026-08-18-extra-reality-design.md`, `plans/2026-08-18-epics.md` | 4 | founding-spec amendment; Epic 13 row |

---

### Task 1: The motif generator

**Files:** create `client/src/motifs.ts`; modify `client/src/colors.ts`
(after `darken()`), `client/src/hexgeo.ts` (export `pointInPolygon`, add
`insetHexCorners`); tests create `client/test/motifs.test.ts`, extend
`client/test/colors.test.ts`, `client/test/hexgeo.test.ts`.

**Interfaces produced:**
```ts
// colors.ts
export const MOTIF_INK_DARKEN = 0.5;
export const MOTIF_HIGHLIGHT_LIGHTEN = 1.25;
export const MOTIF_WATER_LIGHTEN = 2.5;                             // water's fill is too dark to darken (spec §1 Ink)
export function lighten(rgb: number, factor: number): number;      // per-channel × factor, clamped 255
export function motifInk(terrain: number): number;                 // terrain === WATER ? lighten(fill, MOTIF_WATER_LIGHTEN) : darken(fill, MOTIF_INK_DARKEN)
export function motifHighlight(terrain: number): number;           // lighten(TERRAIN_COLORS[terrain], MOTIF_HIGHLIGHT_LIGHTEN)
// hexgeo.ts
export function pointInPolygon(px: number, py: number, poly: number[]): boolean;   // was private
/** hexCorners scaled toward the centre by (1 − inset), for a hex of `hexWidth` at (cx, cy) in PIXELS. */
export function insetHexCorners(cx: number, cy: number, hexWidth: number, inset: number): number[];
// motifs.ts
export const MOTIF_VARIANTS = 6;
export const MOTIF_INSET = 0.08;
export interface MotifCanvas { /* exactly the spec §1 subset */ }
export function mulberry32(seed: number): () => number;            // [0,1)
export function motifSeed(terrain: number, variant: number): number;
export function drawMotif(ctx: MotifCanvas, terrain: number, variant: number, cx: number, cy: number, hexWidth: number): void;
```

- [ ] Failing tests, `colors.test.ts`: `lighten(0x7fa85f, 1.25)` clamps each
  channel at 255 and never exceeds it; `motifInk(t)` is darker than
  `TERRAIN_COLORS[t]` on every channel for plains/forest/hills/mountain and
  **lighter** for water (`0x234b9b`), and is not within the empire palette
  nor equal to `RIVER_INK`; `motifHighlight(t)` is lighter or equal.
- [ ] Failing tests, `hexgeo.test.ts`: `insetHexCorners(cx, cy, w, 0)` equals
  the pixel-space hexagon of width `w` (six points, pointy-top, first point
  straight up); with `inset 0.08` every corner is nearer the centre by that
  fraction; `pointInPolygon` is exported and true for the centre, false
  for a point outside.
- [ ] Failing tests, `motifs.test.ts`, with a recording stub
  `class Rec implements MotifCanvas` that appends `{op, args}` for every
  call and tracks the current path's points (moveTo/lineTo/arc centre ±
  radius as bounding points):
  1. **inside**: for every terrain 0..4 and variant 0..5, every recorded
     point lies inside `insetHexCorners(cx, cy, hexWidth, MOTIF_INSET)`
     (`pointInPolygon`); `hexWidth = 128`.
  2. **counts** (name the counting rule per terrain in the test): plains
     2–3 ticks (`lineTo` after `moveTo`, short) and 1–2 dots (`arc` with
     r ≤ 0.02·w); forest 3–5 trees (canopy `arc` r ≥ 0.06·w or conifer
     three-point path); hills 2–3 arcs (`arc` with r ≥ 0.15·w); mountain
     1–2 peaks (three-point paths); water 2–3 curls (`arc` r in
     0.05..0.12·w).
  3. **variants differ**: the six recordings of one terrain are pairwise
     unequal.
  4. **deterministic**: two calls with the same inputs record identical
     lists; `vi.spyOn(Math, "random")` is never called.
  5. **ink**: every `strokeStyle`/`fillStyle` set is `rgbToHex(motifInk(t))`
     or `rgbToHex(motifHighlight(t))` — never anything else.
- [ ] Implement: `mulberry32`; `motifSeed = (terrain * 7919 + variant * 104729) >>> 0`;
  `drawMotif` does `save(); beginPath(); polygon(insetHexCorners…); clip();`
  then dispatches to `drawPlains/Forest/Hills/Mountain/Water(ctx, rng, cx,
  cy, w)` and `restore()`. Each motif function draws the vocabulary in the
  spec table with the stroke widths from *Global Constraints*, positions
  jittered by `rng()` within the inset hex, ink via `motifInk`, highlight
  via `motifHighlight` (hills upper arc, mountain lit face). Gate. Commit
  `r9-task-1-motif-generator`.

### Task 2: Atlas, sprite layer, pooling, tint

**Files:** create `client/src/motifAtlas.ts`; modify `client/src/map.ts`
(`rebuildNearMode`, constructor containers, a `setMotifAtlas(atlas)` or
constructor parameter), `client/src/main.ts` (after `app.init`); tests
create `client/test/motifAtlas.test.ts`, extend `client/test/map-layers.test.ts`.
**Stacked on task 1.**

**Interfaces consumed:** `drawMotif`, `MOTIF_VARIANTS`, `ownedDarken`,
`darken`. **Produced:**
```ts
export const ATLAS_HEX_PX = 128; export const ATLAS_PAD = 4;
export interface AtlasCell { x: number; y: number; w: number; h: number }
export function atlasCell(terrain: number, variant: number): AtlasCell;   // column = variant, row = terrain
export function atlasSize(): { w: number; h: number };
export function variantFor(hex: number): number;                         // ((hex * 2654435761) >>> 0) % MOTIF_VARIANTS
export function motifTint(owned: boolean, control: number): number;      // owned ? darken(0xffffff, ownedDarken(control)) : 0xffffff
export interface MotifAtlas { texture: Texture; cell(terrain: number, variant: number): Texture }
export function buildMotifAtlas(): MotifAtlas | null;                    // null without a 2D context
```

- [ ] Failing tests, `motifAtlas.test.ts`: `atlasCell` rectangles for all 30
  (terrain, variant) pairs are inside `atlasSize()` and pairwise
  non-overlapping; `cell.w === ATLAS_HEX_PX + 2*ATLAS_PAD`; `variantFor` is
  in `0..5` and over hex ids `0..9999` each variant gets between 10 % and
  25 %; `motifTint(false, any) === 0xffffff`; `motifTint(true, 255) ===
  darken(0xffffff, OWNED_DARKEN_MAX)` and `motifTint(true, 1) ===
  darken(0xffffff, OWNED_DARKEN_MIN)` — the exact factors `hexFill` uses;
  `buildMotifAtlas()` returns `null` under jsdom (no 2D context) and does
  not throw.
- [ ] Failing tests, `map-layers.test.ts` (the existing stub-renderer
  pattern): with `atlas === null` a near-mode rebuild creates **no**
  sprites and the fill/stroke output is unchanged from before this task
  (pin the polygon count); with a fake atlas (an object whose `cell()`
  returns a stub texture) a rebuild creates one sprite per visible hex,
  each `tint === motifTint(owned, control)` for that hex and `texture ===
  atlas.cell(terrain, variantFor(hex))`; a second rebuild of the same
  viewport **reuses the same sprite objects** (identity), and a smaller
  viewport hides the surplus (`visible === false`) rather than destroying
  them.
- [ ] Implement: `buildMotifAtlas` creates a canvas of `atlasSize()`, calls
  `drawMotif` per cell at the cell's centre with `ATLAS_HEX_PX`, then
  `Texture.from(canvas)` (`scaleMode: "linear"`) and per-cell sub-textures
  via `new Texture({ source: base.source, frame: new Rectangle(x, y, w, h) })`.
  In `map.ts`: split `rebuildNearMode`'s `g` into `fills` and `strokes`
  `Graphics`, add `motifsContainer` between them under `nearContainer`,
  keep a `spritePool: Sprite[]`, and in the visible-hex loop place/tint a
  sprite when `this.atlas` is set (anchor 0.5, `width = 1 + 2*ATLAS_PAD/ATLAS_HEX_PX`
  world units so the padded cell maps to one hex width, height by aspect).
  `main.ts`: `const atlas = buildMotifAtlas(); const renderer = new MapRenderer(app, store, atlas);`.
  Gate. **Screenshot pass**: dev world at 14, 40 and 256 px/hex, both sizes,
  with owned and neutral hexes of every terrain in frame; one frame at the
  far/near switch showing no motifs below 14 px/hex; note observed pan
  smoothness on the phone frame in the PR body. Commit
  `r9-task-2-motif-atlas-and-sprites` (stacked).

### Task 3: Legend swatches carry the motif

**Files:** `client/src/ui/legend.ts` (terrain rows), `client/styles.css`
(`.terrain-swatch canvas { width: 100%; height: 100%; display: block; }`),
tests `client/test/legend.test.ts`. **Stacked on task 2** (shares nothing
in code with it beyond `motifs.ts`, but the round's frames should show
Legend and map together).

**Interfaces consumed:** `drawMotif`, `MOTIF_VARIANTS` (variant 0 used),
`TERRAIN_COLORS`.

- [ ] Failing tests, `legend.test.ts`: each terrain swatch contains a
  `<canvas>` child whose `data-terrain` is the terrain id and
  `data-variant` is `"0"` when a 2D context is available; under jsdom (no
  context) the swatch has **no** canvas and keeps its background colour
  (pin: the existing swatch assertions still pass). Mock
  `HTMLCanvasElement.prototype.getContext` to return a recording stub in
  one test and assert `drawMotif` painted (the stub recorded ≥ 1 stroke)
  with the swatch's terrain.
- [ ] Implement: in the terrain-row loop, `const c = document.createElement("canvas")`,
  size `48 × 44` (hex aspect), `getContext("2d")`; if non-null,
  `drawMotif(ctx, terrainIds[i], 0, 24, 22, 48)` and append to the swatch
  (background colour stays as the fill). Gate. **Screenshot pass**: the
  Legend terrain section at both sizes. Commit `r9-task-3-legend-motifs`
  (stacked).

### Task 4: Round close — canvas mirror check, founding-spec amendment, epic row (Georg + Georg's session)

**Files:** `docs/superpowers/specs/2026-08-18-extra-reality-design.md`
(graphics section: "The map itself needs no sprite art" → *[amended
2026-09-09, Terrain Motifs epic: no **imported** sprite art — motifs are
procedural, drawn in code from the palette; the ruling stands in spirit]*),
`docs/superpowers/plans/2026-08-18-epics.md` (Epic 13 row → shipped).
Assigned to Georg; agents never pick it.

- [ ] After task 3 merges: compare `MOTIF_INK_DARKEN` /
  `MOTIF_HIGHLIGHT_LIGHTEN` in `colors.ts` with the design-system canvas;
  if they differ, a one-line follow-up mirrors the canvas. Docs commit on
  `main` from Georg's session. Calibration on the epic issue after the
  first playtest frames: is density right per terrain; do motifs compete
  with markers at 14 px/hex; is the ink too dark on owned hexes. No
  regenerate is needed — rendering only.

## Self-review notes (already applied)

- **Spec coverage:** §1 generator, ink, geometry, tests → task 1; §2 atlas,
  helpers, sprite layer, fills/strokes split, null path → task 2; §3
  Legend → task 3, determinism/perf/failure modes → tasks 1–2 tests and
  task 2's pass; §4 canvas mirror, amendment, epic row → task 4.
- **Type consistency:** `drawMotif(ctx, terrain, variant, cx, cy, hexWidth)`
  is the one signature tasks 2 and 3 call; `MotifAtlas.cell(terrain,
  variant)` (task 2) matches the map's use; `motifTint` uses `ownedDarken`
  exactly as `hexFill` does, pinned by test.
- **The one refactor:** splitting near mode's single `Graphics` into fills
  and strokes is named in task 2 and pinned by "polygon count unchanged".
