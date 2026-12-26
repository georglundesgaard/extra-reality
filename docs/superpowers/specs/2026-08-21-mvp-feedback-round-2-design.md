# Extra Reality — MVP Feedback Round 2 Design Spec

*2026-08-21 — from Georg's second-play feedback; approved section-by-section in
brainstorming.*

## Feedback being addressed

1. The map is too blurry when zoomed out.
2. On mobile, the Empire sheet cannot be closed once opened.
3. The Log button appears to do nothing (its sheet opens as an invisible,
   empty 32px strip before the first tick).
4. Moving armies is not discoverable ("how do I move armies?").
5. Viewing armies and garrisons is very hard and not obvious — on the map
   (hard to spot, hard to interpret) AND in the Empire panel (rows like
   "Army 100 @ hex 13899" are meaningless).
6. What armies and garrisons are *for* is never explained.
7. Player color blends into the terrain palette. Occupied area should read
   as a darker shade of the terrain with a solid, dark border; empire
   identity colors should not be colors the terrain already uses.
8. (Follow-on decision) The side/sheet UI should be replaced by a hamburger
   menu with views that slide in from the right — on BOTH layouts.

**Scope: client + one server touch.** All work in `client/` except one
change to the server's empire color palette (`WorldRoutes.kt`). No sim
changes. Base spec `2026-08-18-extra-reality-design.md` still binds (TDD,
mobile first-class, CC licensing), as do round 1's decisions except where
this spec explicitly supersedes them.

## Decisions

| Question | Decision |
|---|---|
| App chrome | Hamburger (☰) + right slide-in drawer on both layouts; desktop sidebar, mobile bottom sheets, corner buttons, and the legend overlay are all removed |
| Drawer content | One drawer, three tabs: Empire, Log, Legend |
| Territory look | Darkened terrain (darkness ∝ control) + solid dark empire-colored border; fronts become near-black seams |
| Empire palette | Curated server-side to hues terrain never uses |
| Zoom blur | Nearest-neighbor chunk-texture filtering at ≥ 3 px/hex; linear kept below (true minification only) |
| Markers | Minimum on-screen size, dark outline ring, capped stroke widths, stronger own-force halo |
| Panel rows | Humanized ("Army 1 — 100 str — moving, 3 hexes left"), per-row Move/Disband, no raw hex ids |
| Guidance | "How it works" section in the Legend tab + contextual "tap a destination" hint |

## 1. App chrome: hamburger + drawer (both layouts)

**Removed:** the desktop 320px sidebar grid, the mobile Empire/Log corner
buttons and bottom sheets, and the standalone `#legend-overlay` with its
open/close machinery. The map is full-bleed on every layout.

**☰ button:** fixed top-right (≥44px target, `aria-label="Menu"`), above
the countdown pill's layer. On mobile the tutorial card docks at the top
too: the card's max width leaves the ☰ column clear (exact offsets
resolved in the screenshot pass) so both stay tappable. Shows a small
badge dot when a tick report has arrived that the player hasn't viewed in
the Log tab this session (in-memory "last viewed tick" is enough; no
persistence).

**Drawer:** slides in from the right — width `min(360px, 85vw)` — full
height, over a map-dimming scrim. Open paths: ☰ (opens on the last-used
tab, initially Empire), and the toolbar's existing Legend button (kept,
with its icon, as a 1-tap shortcut that opens the drawer on the Legend
tab). Close paths: header ✕, Escape, scrim tap. Focus management reuses
the round-1 legend-dialog pattern: focus moves into the drawer on open and
is restored on any close path; the drawer announces as `role="dialog"`
with a label. Only one drawer exists, so the round-1 three-way
mutual-exclusion logic disappears rather than being reimplemented.

**Header tabs:** Empire | Log | Legend, keyboard-focusable, with
`aria-selected` state. Tab content renders into the drawer body via the
existing `renderPanel` / `renderReport` / legend-content renderers.
`renderLegend` is refactored to render *content only* (no overlay chrome,
no own open/close state — the drawer owns that now).

**Log tab:** before any report exists it shows a real empty state — "No
reports yet — first tick in ~N min" with the live countdown (reusing
`formatCountdown`). Report entries render as plain sentences, not raw
payloads.

**Mobile interactions with existing UI:** countdown pill, tutorial card,
and toolbar are unchanged. Choosing "Move" from the drawer (section 5)
closes the drawer so the map is visible for destination taps.

## 2. Territory rendering and palette

Supersedes round 1's "control field as color blanket" and front-darkening
decisions.

- **Neutral hexes:** pure terrain color, unchanged.
- **Owned hexes:** terrain color darkened as a function of control:
  `fill = darken(terrainColor, ownedDarken(control))`, where
  `ownedDarken` maps control 1→255 onto a factor range (spec intent:
  barely-held ≈ 15% darker, firmly-held ≈ 45% darker; exact constants
  tuned during implementation with the screenshot pass). A floor
  guarantees even control=1 visibly reads as "owned". The empire's hue no
  longer tints the area at all.
- **Territory border:** an owned hex with at least one odd-r neighbor
  whose owner differs (other empire, neutral, or off-map) is a border hex.
  Border hexes carry the empire's identity color at a dark tone
  (`darken(empireRgb, BORDER_DARKEN)`). Far mode: the border hex's texel
  is painted the border color during the existing per-texel bake
  (cross-chunk neighbor lookups already exist for fronts). Near mode:
  border hexes get a solid outline stroke in the border color, heavier
  than the standard hex stroke.
- **Fronts:** `isFrontHex` semantics unchanged, but the *look* changes:
  fronts render as near-black seams (far mode: near-black texel; near
  mode: extra-heavy near-black outline) so "darker area" now always means
  "owned", never "front".
- **Server palette curation:** `PALETTE` in `WorldRoutes.kt` shrinks to a
  curated list of hues the terrain never uses — no greens, olives, browns,
  navy/teal blues, or grays. Working list (final composition may drop
  entries that fail the screenshot contrast check, but may not add
  terrain-adjacent hues): red `#e6194b`, orange `#f58231`, yellow
  `#ffe119`, magenta `#f032e6`, purple `#911eb4`, cyan `#46f0f0`, pink
  `#fabebe`, lavender `#e6beff`. `color = PALETTE[id % len]` as today;
  contract test updated.
- **Legend updates:** the control gradient sample becomes a darkness ramp
  over plains, plus a border swatch and the new front swatch — all built
  from the same exported constants, as today.

## 3. Far-mode sharpness

Chunk-texture filtering becomes scale-aware: **nearest** when
`camera.scale ≥ FAR_SHARP_MIN_SCALE` (3 px/hex), **linear** below it
(where many hexes share a pixel and linear acts as cheap anti-aliasing).
The threshold is a named constant beside `NEAR_MODE_MIN_SCALE`. The
mode decision is a pure, unit-tested function; `MapRenderer` applies it on
camera changes by updating the existing textures' scale mode (no texture
rebuilds on zoom). Home zoom (6 px/hex) therefore renders crisp texels.

## 4. Map markers

All markers (armies, garrisons, capitals):

- **Minimum on-screen size** to complement the existing 28px maximum:
  markers never shrink below legibility when zoomed out (intent: ~6 CSS px
  radius for armies, proportionally less for garrisons; tuned in the
  screenshot pass). Below the far-sharp threshold (deep zoom-out), markers
  may fade out instead of cluttering — decided visually during
  implementation.
- **Dark outline ring** outside the current white stroke, so markers pop
  on light terrain as well as dark.
- **Capped stroke widths** in screen px (the round-1 review noted radii
  are capped but strokes are not, so strokes go fat at max zoom).
- **Own forces:** stronger halo treatment than enemies (extending the
  existing own-capital halo pattern), in addition to the existing larger
  size.

## 5. Empire panel readability

`renderPanel` force rows drop raw hex ids entirely:

- Army row: "Army *N* — *S* str — moving (*k* hexes left)" or "… — idle",
  where *N* is the 1-based position in the empire's id-sorted army list
  (not the internal id; numbers may shift down when an army is lost —
  acceptable for MVP). Tapping the row still centers the camera on the
  army.
- Per-row actions: **Move** (selects the army, enters dest mode — same as
  tapping its marker — and closes the drawer so the map is tappable) and
  the existing **Disband**.
- Garrison row: "Garrison *N* — *S* str" with Disband.
- Scoreboard/treasury sections unchanged.

## 6. Guidance

- **"How it works" section** at the bottom of the Legend tab: five short
  entries (1–2 sentences each) covering armies (mobile, capture territory,
  fight), garrisons (static defense of owned hexes), the control blanket
  (spreads around your forces, decays beyond supply), treasury & upkeep
  (income per tick, recruits cost, forces drain), and ticks (the world
  moves every N minutes — N from meta).
- **Contextual move hint:** whenever an army is selected in dest mode with
  no destination yet, a non-blocking hint near the toolbar reads "Tap a
  destination — then Confirm." It disappears once a destination is set or
  the mode exits. Reuses the path-error hint's styling/positioning; the
  two never show simultaneously (path errors take precedence).

## Error handling

No new failure modes. Existing guarantees must survive the chrome swap:
order-flow banners and hints render above/around the drawer correctly, and
the drawer never blocks map input while closed. A resize while the drawer
is open keeps it usable (width recomputes).

## Testing

TDD throughout. jsdom coverage: drawer (tabs, all open/close paths,
Escape/focus restore, scrim, badge logic, last-used tab), legend content
render, panel rows + Move/Disband wiring, log empty state, move hint
show/hide. Unit coverage: `ownedDarken`/border/front color helpers, border
hex classification (incl. cross-chunk neighbors), the filter-threshold
decision function. Server: palette contract test update. The render output
itself is verified by an explicit **screenshot pass (desktop + mobile
viewports) as its own final task**, per the round-1 lesson that green
tests miss visible bugs; a real-device pass remains with Georg.

## Process

New GitHub epic issue "Epic: MVP feedback round 2" with task issues (label
`task`) and the same stacked-PR flow, implemented by a separate agent.
Seven tasks:

1. App chrome: hamburger + drawer with Empire/Log/Legend tabs; removes
   sidebar/sheets/corner buttons/legend overlay; log empty state + badge.
2. Territory rendering: darkened-terrain fill, empire border, near-black
   fronts, server palette curation, legend swatch updates.
3. Far-mode sharpness: scale-aware texture filtering.
4. Marker visibility: min size, dark outline, stroke caps, own-halo.
5. Empire panel rows: humanized text, Move/Disband actions.
6. Guidance: "How it works" legend section + contextual move hint.
7. Visual polish pass: full screenshot sweep of every changed surface at
   desktop + mobile sizes, fixing what it finds.

Dependencies: task 1 first (5 and 6 render inside the drawer); 2, 3, 4 are
independent of 1 and each other; 7 last.

## Out of scope

Sim/gameplay changes; minimap; sound; fog of war; notifications;
drawer content beyond the three tabs; any Future-directions epic content.
