# MVP Feedback Round 2 Implementation Plan (Epic: MVP feedback round 2)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the sidebar/sheet chrome with a hamburger + right drawer on both layouts, make territory read as darkened terrain with empire-colored borders (curated palette), sharpen mid-zoom rendering, make forces visible and understandable on the map and in the panel, and explain the game in-app.

**Architecture:** Client work plus one server touch (empire palette). A new `ui/drawer.ts` owns the ☰ button, scrim, and a 3-tab drawer (Empire/Log/Legend) that hosts the existing panel/report/legend renderers; `colors.ts` switches from empire-tinting to control-darkening with border/front classification; `map.ts` bakes borders/fronts into the far-mode texture and strokes them in near mode, with scale-aware texture filtering and marker min-size/outline treatment. `main.ts` shrinks: sheets, corner buttons, and the legend overlay all disappear.

**Tech Stack:** TypeScript 5 (strict), PixiJS 8, Vite, Vitest (+jsdom for UI tests), Kotlin/Ktor server tests via Gradle. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-08-21-mvp-feedback-round-2-design.md` — read it before any task. Round-1 spec constraints still bind except where round 2 supersedes them (territory look, chrome).

## Global Constraints

- **Scope:** `client/` + docs, EXCEPT Task 2 which also touches `server/src/main/kotlin/er/server/WorldRoutes.kt` and its test. No sim changes.
- **TDD:** failing test first for every pure module, state machine, and DOM renderer (jsdom); Pixi rendering internals and CSS are eyeball-verified with an explicit screenshot pass in Task 7.
- **Every task ends green:** `cd client && npx vitest run && npx tsc --noEmit && npx vite build`. Task 2 additionally: `./gradlew :server:test :sim:test`.
- **Colors:** all map/legend colors and thresholds stay in `client/src/colors.ts` / `client/src/hexgeo.ts` as named exported constants — no literals in `map.ts` or UI files.
- **Touch:** every new control ≥44px target; no hover-only interactions.
- **A11y:** the drawer follows the focus pattern shipped in round 1's legend dialog (focus in on open, restore on every close path, `role="dialog"`, Escape closes).
- **Commits:** small, per green cycle, `feat(client): ...` / `fix(client): ...` / `test(client): ...`, each ending with the repo's standard `Co-Authored-By: Claude ...` + `Claude-Session: ...` trailers (copy from `git log`).
- **Process:** one GitHub task issue per task below; branch `r2-task-<n>-<slug>` stacked on the previous task's branch; PR titled "Task N: <title>" with body "Closes #<issue>". Follow `docs/superpowers/agent-protocol.md` for claiming issues and review flow.

## File structure

```
client/src/
  ui/drawer.ts       # NEW ☰ button + scrim + 3-tab drawer (open/close/tabs/badge)  (Task 1)
  ui/legend.ts       # content-only render (overlay chrome removed) + How it works  (Tasks 1,2,6)
  ui/panel.ts        # humanized rows, Move buttons                                  (Task 5)
  ui/report.ts       # empty state for the log                                       (Task 1)
  ui/toolbar.ts      # Legend button opens drawer; moveHintVisible helper            (Tasks 1,6)
  colors.ts          # ownedDarken/borderColor/isBorderHex/front fill                (Task 2)
  hexgeo.ts          # FAR_SHARP_MIN_SCALE + farTextureScaleMode                     (Task 3)
  map.ts             # border/front bake + strokes, filter switching, marker sizes   (Tasks 2,3,4)
  orders.ts          # selectArmyForMove                                             (Task 5)
  main.ts            # drawer wiring; sheets/corner buttons/legend overlay removed   (Tasks 1,5,6)
server/src/main/kotlin/er/server/WorldRoutes.kt   # curated PALETTE                  (Task 2)
```

Task order: 1 → 2 → 3 → 4 → 5 → 6 → 7 (stacked PRs in this order; 2/3/4 only touch different files than 1 but stacking keeps the review flow linear and merge-trivial).

---

### Task 1: App chrome — hamburger + right drawer

**Files:**
- Create: `client/src/ui/drawer.ts`, `client/test/drawer.test.ts`
- Modify: `client/src/ui/legend.ts` (strip overlay chrome), `client/src/ui/report.ts` (log empty state), `client/src/ui/toolbar.ts` (Legend button semantics unchanged in this task — only main.ts wiring changes), `client/src/main.ts`, `client/styles.css`
- Modify tests: `client/test/legend.test.ts` (drop overlay/open-close tests), `client/test/report.test.ts` → does not exist; add empty-state cases to `client/test/ui.test.ts` where `renderReport` is already tested

**Interfaces:**
- Consumes: `renderPanel(container, state, callbacks)` (panel.ts), `renderReport(el, log, state)` (report.ts), `formatCountdown(nextTickAt, now)` (report.ts), legend content renderer below.
- Produces:
```ts
// ui/drawer.ts
export type DrawerTab = "empire" | "log" | "legend";
export interface DrawerCallbacks {
  /** Called to (re)render `tab`'s content into `body` on open, tab switch, and refresh(). */
  renderTab(tab: DrawerTab, body: HTMLElement): void;
  /** Fired after a tab becomes visible (used by main.ts to clear the log badge). */
  onTabShown?(tab: DrawerTab): void;
}
export class Drawer {
  /** Builds ☰ button (fixed top-right, aria-label "Menu", 44px) + scrim + drawer DOM into `host`. */
  constructor(host: HTMLElement, cb: DrawerCallbacks);
  open(tab?: DrawerTab): void;  // default: last-used tab, initially "empire"
  close(): void;                // restores focus to whatever had it before open()
  isOpen(): boolean;
  currentTab(): DrawerTab | null; // null when closed
  refresh(): void;              // re-renders the visible tab's body; no-op when closed
  setBadge(visible: boolean): void; // unseen-report dot on the ☰ button
}

// ui/legend.ts — REPLACES renderLegend/openLegend/closeLegend/toggleLegend/isLegendOpen
export function renderLegendContent(el: HTMLElement, meta: Meta | null): void;
```
- CSS classes produced (styles.css): `.menu-btn`, `.menu-badge`, `.drawer-scrim`, `.drawer`, `.drawer.open`, `.drawer-header`, `.drawer-tab`, `.drawer-tab[aria-selected="true"]`, `.drawer-close`, `.drawer-body`. Drawer width `min(360px, 85vw)`, right-anchored, `transform: translateX(100%)` ↔ `0` transition on `.open` (class toggle, NOT display toggling — round 1 learned display-toggles kill transitions), scrim `rgba(0,0,0,0.4)`, z-index 50/49 (above countdown 20, toolbar 40).

- [ ] **Step 1: Write the failing drawer tests** — `client/test/drawer.test.ts` (`// @vitest-environment jsdom`):

```ts
import { describe, expect, it, vi } from "vitest";
import { Drawer, type DrawerTab } from "../src/ui/drawer";

function build(renderTab = vi.fn(), onTabShown = vi.fn()) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const drawer = new Drawer(host, { renderTab, onTabShown });
  return { host, drawer, renderTab, onTabShown };
}

describe("Drawer", () => {
  it("builds a ☰ button and starts closed", () => {
    const { host, drawer } = build();
    expect(host.querySelector('[aria-label="Menu"]')).not.toBeNull();
    expect(drawer.isOpen()).toBe(false);
    expect(drawer.currentTab()).toBeNull();
  });

  it("☰ click opens on the empire tab initially and renders it", () => {
    const { host, drawer, renderTab, onTabShown } = build();
    host.querySelector<HTMLElement>('[aria-label="Menu"]')!.click();
    expect(drawer.isOpen()).toBe(true);
    expect(drawer.currentTab()).toBe("empire");
    expect(renderTab).toHaveBeenCalledWith("empire", expect.any(HTMLElement));
    expect(onTabShown).toHaveBeenCalledWith("empire");
  });

  it("tab clicks switch content and aria-selected", () => {
    const { host, drawer, renderTab } = build();
    drawer.open();
    const logTab = [...host.querySelectorAll<HTMLElement>(".drawer-tab")].find((t) => t.textContent === "Log")!;
    logTab.click();
    expect(drawer.currentTab()).toBe("log");
    expect(logTab.getAttribute("aria-selected")).toBe("true");
    expect(renderTab).toHaveBeenLastCalledWith("log", expect.any(HTMLElement));
  });

  it("reopens on the last-used tab", () => {
    const { drawer } = build();
    drawer.open("legend");
    drawer.close();
    drawer.open();
    expect(drawer.currentTab()).toBe("legend");
  });

  it("closes via ✕, Escape, and scrim click — each restores focus", () => {
    const { host, drawer } = build();
    const trigger = document.createElement("button");
    document.body.appendChild(trigger);
    for (const closeIt of [
      () => host.querySelector<HTMLElement>(".drawer-close")!.click(),
      () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })),
      () => host.querySelector<HTMLElement>(".drawer-scrim")!.click()
    ]) {
      trigger.focus();
      drawer.open();
      expect(document.activeElement).toBe(host.querySelector(".drawer-close"));
      closeIt();
      expect(drawer.isOpen()).toBe(false);
      expect(document.activeElement).toBe(trigger);
    }
    trigger.remove();
  });

  it("refresh re-renders only while open; setBadge toggles the dot", () => {
    const { host, drawer, renderTab } = build();
    drawer.refresh();
    expect(renderTab).not.toHaveBeenCalled();
    drawer.open("log");
    renderTab.mockClear();
    drawer.refresh();
    expect(renderTab).toHaveBeenCalledWith("log", expect.any(HTMLElement));
    drawer.setBadge(true);
    expect(host.querySelector(".menu-badge:not([hidden])")).not.toBeNull();
    drawer.setBadge(false);
    expect(host.querySelector(".menu-badge:not([hidden])")).toBeNull();
  });
});
```

- [ ] **Step 2: Run and watch every test fail** — `cd client && npx vitest run test/drawer.test.ts`. Expected: module not found.

- [ ] **Step 3: Implement `ui/drawer.ts`** — plain DOM, no framework. Structure: `☰ button` (span.menu-badge inside, `hidden` by default) + `div.drawer-scrim` (hidden unless open) + `aside.drawer[role="dialog"][aria-label="Menu"]` containing `.drawer-header` (three `button.drawer-tab` + `button.drawer-close` ✕ with `aria-label="Close menu"`) and `.drawer-body`. Instance state: `lastTab: DrawerTab = "empire"`, `openState: { restoreFocus: HTMLElement | null; onKeydown: (ev: KeyboardEvent) => void } | null`. `open()` adds `.open` to drawer + shows scrim, records `document.activeElement`, installs the document-level Escape listener, focuses ✕, renders the tab. `close()` reverses all of it. Tab switching updates `aria-selected` on all three tabs and re-renders the body. Copy the Escape/focus mechanics from what `ui/legend.ts` ships today (it is being removed from there in step 5 — same pattern, now instance-scoped).

- [ ] **Step 4: Run drawer tests until green.**

- [ ] **Step 5: Refactor `ui/legend.ts` to content-only.** Delete the `#legend-overlay` wrapper, close button, `openState` WeakMap, and the `openLegend`/`closeLegend`/`toggleLegend`/`isLegendOpen` exports. Rename the remaining function `renderLegendContent(el, meta)`: it renders the terrain/control/front/markers sections straight into `el` (keep every section's DOM as-is). Update `client/test/legend.test.ts`: delete the overlay/dialog/Escape/focus/toggle tests (that behavior now lives in — and is tested on — the drawer); retarget the content assertions at `renderLegendContent`. Run legend tests green.

- [ ] **Step 6: Log empty state.** Failing test first (in `client/test/ui.test.ts` beside the existing `renderReport` tests):

```ts
it("renderReport shows an empty state with the next-tick countdown when there are no entries", () => {
  const el = document.createElement("div");
  const s = baseState(); // existing helper with meta.nextTickAt set
  renderReport(el, new ReportLog(), s);
  const empty = el.querySelector(".report-empty");
  expect(empty).not.toBeNull();
  expect(empty!.textContent).toMatch(/^No reports yet — first tick in /);
});
```

Implement in `renderReport`: after building the list, if it has no children, append `<p class="report-empty">No reports yet — first tick in ${formatCountdown(s.meta.nextTickAt, new Date())}</p>` (guard `s.meta`; if meta is null render nothing, as today). Green, then commit.

- [ ] **Step 7: Rewire `main.ts` and styles.** In `buildLayout()`: delete the sidebar `<aside>`, corner buttons, sheet handlers, `closeSheets`, and `legendEl`; keep `mapHost` and `countdownEl`. Create the drawer:

```ts
const drawer = new Drawer(appElement, {
  renderTab(tab, body) {
    if (tab === "empire") renderPanel(body, store.state, panelCallbacks);
    else if (tab === "log") renderReport(body, reportLog, store.state);
    else renderLegendContent(body, store.state.meta);
  },
  onTabShown(tab) {
    if (tab === "log") { lastViewedReportTick = store.state.meta?.tick ?? 0; drawer.setBadge(false); }
  }
});
```

`renderSidebar()` becomes `renderUi()`: calls `drawer.refresh()` + `updateCountdown()`. Badge wiring in `connectEvents.onTick`: after `store.applyTick`, `if (drawer.currentTab() !== "log") drawer.setBadge(true)`. Toolbar wiring: `onToggleLegend: () => (drawer.isOpen() && drawer.currentTab() === "legend" ? drawer.close() : drawer.open("legend"))`. In `styles.css`: delete `.sidebar` grid rules, `.corner-buttons`/`.corner-btn`, `.panel`/`.report` sheet positioning + `.sheet-open`, and all `#legend-overlay` rules; add the drawer rules from the Interfaces block; `.panel`/`.report`/`.legend` content styles are kept and now apply inside `.drawer-body`. The desktop `@media (min-width: 900px)` block keeps only what still exists (toolbar no longer needs `left: 320px` — map is full-bleed).

- [ ] **Step 8: Full gate + commit.** `npx vitest run && npx tsc --noEmit && npx vite build` all green. Manually confirm in the dev stack (see Task 7 preamble for the recipe) that ☰ opens each tab and every close path works on a phone-sized viewport, then commit.

### Task 2: Territory rendering — darkened terrain, empire borders, black fronts, curated palette

**Files:**
- Modify: `client/src/colors.ts`, `client/src/map.ts`, `client/src/ui/legend.ts`, `server/src/main/kotlin/er/server/WorldRoutes.kt`
- Tests: `client/test/colors.test.ts`, `client/test/legend.test.ts`, `server/src/test/kotlin/er/server/WorldRoutesTest.kt`

**Interfaces:**
- Consumes: `neighborsOddR(hex, width, height)` (chunk.ts), `isFrontHex(hex, owner, width, height)` (colors.ts, unchanged), `MapRenderer.ownerLookup` (map.ts, unchanged).
- Produces:
```ts
// colors.ts — REPLACES the empire-tint model. hexFill's signature CHANGES:
export const OWNED_DARKEN_MIN = 0.85; // control=1 → 15% darker than raw terrain
export const OWNED_DARKEN_MAX = 0.55; // control=255 → 45% darker
export const BORDER_DARKEN = 0.65;    // empire color → dark border tone
export const FRONT_FILL = 0x141414;   // far-mode front texel (near-black seam)
export function ownedDarken(control: number): number; // lerp MIN→MAX over control 1..255
export function hexFill(terrain: number, owned: boolean, control: number): number;
export function borderColor(empireColor: number): number; // darken(empireColor, BORDER_DARKEN)
export function isBorderHex(hex: number, owner: (h: number) => number, width: number, height: number): boolean;
// owned (owner != 0) AND (any in-bounds neighbor has a different owner — enemy or neutral —
// OR the hex has fewer than 6 in-bounds neighbors, i.e. it touches the map edge)
```
- Per-hex paint precedence (both render modes, single source of truth in map.ts): **front → FRONT_FILL/heavy FRONT_STROKE; else border → borderColor(empire); else fill = hexFill(...)**. Near mode strokes: border hexes outlined at `2 × strokeWidth` in `borderColor`, front hexes at `3 × strokeWidth` in `FRONT_STROKE`, both after the fill pass.
- Server palette (`WorldRoutes.kt` PALETTE, same `id % size` indexing):
```kotlin
private val PALETTE = arrayOf(
    "#e6194b", // red
    "#f58231", // orange
    "#ffe119", // yellow
    "#f032e6", // magenta
    "#911eb4", // purple
    "#46f0f0", // cyan
    "#fabebe", // pink
    "#e6beff", // lavender
)
```

- [ ] **Step 1: Failing colors tests** (extend `client/test/colors.test.ts`):

```ts
it("ownedDarken maps control 1..255 onto OWNED_DARKEN_MIN..MAX", () => {
  expect(ownedDarken(1)).toBeCloseTo(OWNED_DARKEN_MIN, 2);
  expect(ownedDarken(255)).toBeCloseTo(OWNED_DARKEN_MAX, 2);
  expect(ownedDarken(128)).toBeLessThan(ownedDarken(1));
});

it("hexFill: neutral is raw terrain; owned is darkened terrain, never empire-tinted", () => {
  expect(hexFill(1, false, 0)).toBe(TERRAIN_COLORS[1]);
  expect(hexFill(1, true, 255)).toBe(darken(TERRAIN_COLORS[1], OWNED_DARKEN_MAX));
  expect(hexFill(1, true, 1)).toBe(darken(TERRAIN_COLORS[1], OWNED_DARKEN_MIN));
});

it("isBorderHex: neutral-facing edge and map edge are borders; interior is not", () => {
  // 3x3 all owned by 1 except top-right neutral; width=height=3
  const owners = [1, 1, 0, 1, 1, 1, 1, 1, 1];
  const owner = (h: number) => owners[h] ?? 0;
  expect(isBorderHex(4, owner, 3, 3)).toBe(true);  // center: neighbor 2 is neutral
  expect(isBorderHex(0, owner, 3, 3)).toBe(true);  // map corner: < 6 neighbors
  expect(isBorderHex(2, owner, 3, 3)).toBe(false); // neutral hex is never a border
});
```

(If hex 4's odd-r neighborhood in a 3×3 grid does not actually include hex 2, adjust the neutral hex's position using `neighborsOddR(4, 3, 3)` — the test must assert through the real adjacency, not an assumed one.)

- [ ] **Step 2: Run, watch fail; implement in colors.ts; run green.** `hexFill(terrain, owned, control)` = `owned ? darken(terrainColor, ownedDarken(control)) : terrainColor`. Delete `CONTROL_MIX_FLOOR` and `FRONT_DARKEN` (front darkening is replaced by FRONT_FILL); keep `FRONT_STROKE`, `empireRgb`, `darken`, `isFrontHex`.

- [ ] **Step 3: Rewire map.ts.** `localHexFill` takes `(chunk, i)` → `hexFill(terrain, owner !== 0, control)` (empireColors map no longer feeds fills). In `buildChunkPixels`: per texel, apply the paint precedence from the Interfaces block — `isFrontHex → FRONT_FILL`, `else isBorderHex → borderColor(empireColors.get(owner) ?? 0xffffff)`, else the fill. In `rebuildNearMode`: same fill; after the fill pass, outline border hexes (`2×strokeWidth`, borderColor) then front hexes (`3×strokeWidth`, FRONT_STROKE). Fix all call sites/tests that used the old `hexFill(terrain, ownerColor, control)` signature (`ui/legend.ts` is handled next step). `npx tsc --noEmit` is the safety net for missed call sites.

- [ ] **Step 4: Legend swatches.** Failing tests first in `client/test/legend.test.ts`: the control section renders 5 cells whose colors equal `hexFill(1, true, c)` for `c in [1, 64, 128, 192, 255]` with caption "faint = weakly held, dark = firmly held"; a new border row whose swatch equals `rgbToHex(borderColor(empireRgb(myColor)))` captioned "solid border = territory edge"; the front swatch equals `FRONT_FILL` captioned "black seams = contested fronts". Implement in `renderLegendContent`. Green.

- [ ] **Step 5: Server palette.** In `WorldRoutesTest`, change the meta test to assert the returned `color` is a member of the curated 8-color set above (and add a one-line comment that terrain-adjacent hues are banned — the reviewer checks additions against this). Watch it pass trivially? No — first change the assertion to the new set, run, watch it FAIL against the current 20-color palette (empire id 1 maps to `#3cb44b` green today), then replace PALETTE with the curated list and watch it pass. `./gradlew :server:test :sim:test` green.

- [ ] **Step 6: Full client gate green; commit.** Note in the commit body that far-mode texture output is verified by eye in Task 7.

### Task 3: Far-mode sharpness — scale-aware texture filtering

**Files:**
- Modify: `client/src/hexgeo.ts`, `client/src/map.ts`
- Test: `client/test/hexgeo.test.ts`

**Interfaces:**
- Produces:
```ts
// hexgeo.ts
export const FAR_SHARP_MIN_SCALE = 3; // px/hex at which far-mode texels switch to nearest
export function farTextureScaleMode(scale: number): "nearest" | "linear";
```
- `map.ts` consumes it: `chunkTexture(...)` sets `scaleMode: farTextureScaleMode(currentScale)` at build time, and `syncCamera()` — on crossing the threshold — updates every existing chunk sprite via `sprite.texture.source.scaleMode = mode` (PixiJS 8: assigning `TextureSource.scaleMode` takes effect without rebuilding the texture). Track the last-applied mode in a private field so the loop only runs on actual transitions.

- [ ] **Step 1: Failing test:**

```ts
it("farTextureScaleMode: nearest at and above FAR_SHARP_MIN_SCALE, linear below", () => {
  expect(farTextureScaleMode(FAR_SHARP_MIN_SCALE)).toBe("nearest");
  expect(farTextureScaleMode(14)).toBe("nearest");
  expect(farTextureScaleMode(FAR_SHARP_MIN_SCALE - 0.01)).toBe("linear");
  expect(farTextureScaleMode(0.25)).toBe("linear");
});
```

- [ ] **Step 2: Run/fail; implement; run green.**
- [ ] **Step 3: Wire map.ts** as described in Interfaces (build-time scaleMode + transition loop in `syncCamera`). Full gate green; verify by eye in the dev stack that Home zoom (6 px/hex) is crisp and deep zoom-out is still smooth; commit.

### Task 4: Marker visibility — min size, dark outline, stroke caps, own-halo

**Files:**
- Modify: `client/src/map.ts` (refreshMarkers and its constants)

**Interfaces (constants defined at map.ts top, one block):**
```ts
const MAX_MARKER_SCREEN_PX = 28;   // exists
const MIN_ARMY_SCREEN_PX = 6;      // NEW: own-army radius never renders below this
const MIN_ENEMY_SCREEN_PX = 4.5;   // NEW: enemy/garrison proportional floor
const MAX_STROKE_SCREEN_PX = 3;    // NEW: marker stroke width cap
const MARKER_OUTLINE = 0x141414;   // NEW: dark outer ring color
```
`capMarkerRadius(worldRadius)` becomes `markerRadius(worldRadius, minPx)`: `Math.max(Math.min(worldRadius, MAX/scale), minPx/scale)`. New `strokeWidth(world: number)` = `Math.min(world, MAX_STROKE_SCREEN_PX/scale)`. Every marker draw gains a dark outline ring: stroke `MARKER_OUTLINE` at `strokeWidth(0.05)` just outside the existing white stroke (circle: second `.circle(r + border)` stroke; rect: second slightly-larger `.rect`). Own forces keep the larger radii AND gain a white halo ring at `1.5×` radius (same construction the own capital already uses).

- [ ] **Step 1: Implement.** This is render-only geometry with no seam for cheap unit tests (round-1 precedent: marker code is eyeball-verified). Apply the constants above throughout `refreshMarkers` — every radius through `markerRadius` with the marker-appropriate floor, every stroke through `strokeWidth`, outline ring on all markers, halo on own armies/garrisons.
- [ ] **Step 2: Eyeball in the dev stack** at min zoom, Home zoom, and max zoom: markers visible at all three, strokes never blobby at 256 px/hex. Full gate green; commit.

### Task 5: Empire panel rows — humanized text + Move action

**Files:**
- Modify: `client/src/ui/panel.ts`, `client/src/orders.ts`, `client/src/main.ts`
- Tests: `client/test/ui.test.ts` (panel cases live there), `client/test/orders.test.ts`

**Interfaces:**
- Produces:
```ts
// orders.ts
/** Selects `armyId` and enters move mode (dest, or path when manualPath) exactly like tapping
 *  the army's marker in idle mode. No-op if the id is not one of my armies. */
selectArmyForMove(armyId: number): void; // method on OrderBuilder

// panel.ts
export interface PanelCallbacks {
  onArmyTap(armyId: number, hex: number): void;   // exists
  onMoveArmy(armyId: number, hex: number): void;  // NEW
  onDisbandArmy(armyId: number): void;            // exists
  onDisbandGarrison(garrisonId: number): void;    // exists
}
```
- Row copy (exact): army `Army ${i + 1} — ${strength} str — ${path.length > 0 ? `moving (${path.length} ${path.length === 1 ? "hex" : "hexes"} left)` : "idle"}`; garrison `Garrison ${i + 1} — ${strength} str`. `i` is the index in the id-sorted list. No hex ids anywhere in panel copy (including the disband `aria-label`s/confirm messages — reword to "Disband Army N (strength S)?" form).
- main.ts wiring: `onMoveArmy(armyId, hex)` → `builder.selectArmyForMove(armyId); centerCameraOnHex(hex); drawer.close();`

- [ ] **Step 1: Failing orders test:**

```ts
it("selectArmyForMove enters dest mode for an owned army and ignores unknown ids", () => {
  const store = seededStore();
  const builder = new OrderBuilder(store);
  builder.selectArmyForMove(7);
  expect(store.state.selectedArmyId).toBe(7);
  expect(builder.mode).toEqual({ kind: "dest", armyId: 7, anchor: ARMY_HEX, goal: null, path: [] });
  builder.cancel();
  builder.selectArmyForMove(999);
  expect(builder.mode).toEqual({ kind: "idle" });
});
```

- [ ] **Step 2: Run/fail; implement** by extracting the body of `tapIdle`'s army branch into a private `enterMoveMode(army)` used by both. Green.
- [ ] **Step 3: Failing panel tests** (ui.test.ts): a moving army (`path: [1, 2, 3]`) renders label `Army 1 — 100 str — moving (3 hexes left)`; an idle one `Army 1 — 100 str — idle`; a garrison `Garrison 1 — 50 str`; no rendered text matches `/@ hex/`; each army row has a button `aria-label` `Move Army 1` whose click calls `onMoveArmy(id, hex)` and does NOT trigger the row's `onArmyTap` (stopPropagation, same pattern as the disband button).
- [ ] **Step 4: Run/fail; implement in panel.ts; green.** Move button: `button.move-btn` with the `move.svg` icon (`fill="currentColor"`, already imported pattern in panel.ts for other icons).
- [ ] **Step 5: Wire main.ts** (`onMoveArmy` as in Interfaces). Full gate green; commit.

### Task 6: Guidance — "How it works" + contextual move hint

**Files:**
- Modify: `client/src/ui/legend.ts`, `client/src/ui/toolbar.ts`, `client/src/main.ts`
- Tests: `client/test/legend.test.ts`, `client/test/toolbar.test.ts`

**Interfaces:**
- `renderLegendContent(el, meta)` gains a final section `.legend-help` titled "How it works" with five `<p>` entries (exact copy):
  1. **Armies** move along routes you confirm; they capture ground and fight enemy forces they meet.
  2. **Garrisons** stand still and defend the hex they're placed on.
  3. **Your territory** is the darkened area — control spreads around your forces and fades beyond their reach.
  4. **Treasury** grows from your land each tick; recruiting costs money and every force drains upkeep.
  5. **The world moves every N minutes** — orders you confirm are locked in for the next tick. (N interpolated from `meta.tickMinutes`; when `meta` is null render "every tick" instead.)
- `toolbar.ts` produces: `export function moveHintVisible(mode: Mode, pathErrorShowing: boolean): boolean` — true iff `mode.kind === "dest" && mode.goal === null && !pathErrorShowing`.
- main.ts renders a `.move-hint` element ("Tap a destination — then Confirm.") positioned like `.path-error-hint`, visibility driven by `moveHintVisible` on every `builder.onModeChange` and around the path-error timers.

- [ ] **Step 1: Failing legend test:** `.legend-help` exists, has 5 entries, contains "moves every 180 minutes" with `baseMeta()` and "every tick" with `meta: null`.
- [ ] **Step 2: Implement; green.**
- [ ] **Step 3: Failing toolbar test:**

```ts
it("moveHintVisible: only in dest mode with no goal and no path error showing", () => {
  expect(moveHintVisible({ kind: "dest", armyId: 1, anchor: 5, goal: null, path: [] }, false)).toBe(true);
  expect(moveHintVisible({ kind: "dest", armyId: 1, anchor: 5, goal: 9, path: [9] }, false)).toBe(false);
  expect(moveHintVisible({ kind: "dest", armyId: 1, anchor: 5, goal: null, path: [] }, true)).toBe(false);
  expect(moveHintVisible({ kind: "idle" }, false)).toBe(false);
  expect(moveHintVisible({ kind: "path", armyId: 1, hexes: [] }, false)).toBe(false);
});
```

- [ ] **Step 4: Implement; green. Wire main.ts** (hint div + `.move-hint` styles cloned from `.path-error-hint` with a calmer background). Full gate green; commit.

### Task 7: Visual polish pass (screenshot sweep)

**Files:** whatever the findings require; screenshots to the session scratchpad.

Dev stack recipe (fresh clone): start Postgres `docker run -d --name er-devdb -e POSTGRES_USER=er -e POSTGRES_PASSWORD=er -e POSTGRES_DB=er -p 5432:5432 postgres:16-alpine`; env `ER_DB_URL=jdbc:postgresql://localhost:5432/er ER_DB_USER=er ER_DB_PASSWORD=er ER_TICK_MINUTES=1 ER_WORLD_WIDTH=200 ER_WORLD_HEIGHT=140 ER_WORLD_SEED=42`; then `./gradlew :server:run --args=genworld`, `./gradlew :server:run --args="create-account georg dev-password-1 Georg"`, `./gradlew :server:run --args=serve` (background), `cd client && npx vite --port 5173` (background). Playwright: `npm i playwright && npx playwright install chromium` in the scratchpad.

- [ ] **Step 1: Screenshot every changed surface** at 1280×800 and 390×844: login → map at Home zoom (sharpness, territory look, borders/fronts, markers), zoomed out to whole map, zoomed to near mode; drawer open on each tab (both sizes); a selected army with the move hint; a routed path; the log empty state; ☰ badge after a tick fires (ER_TICK_MINUTES=1 makes this a ≤60s wait).
- [ ] **Step 2: READ every PNG** (the round-1 lesson: green tests missed four visible bugs). Judge against the spec: does owned area read as darker terrain, do borders read as empire identity, do fronts read as black seams, are markers findable at every zoom, does nothing overlap (☰ vs tutorial card vs countdown)?
- [ ] **Step 3: Fix what the pass finds** (TDD where the fix is logic; CSS/eyeball otherwise), re-screenshot until clean, full gate green, commit. Findings that are out of round-2 scope go to the polish-backlog issue instead of growing this PR.

---

## Self-review notes (already applied)

- Spec §1 drawer/☰/badge/empty-state → Task 1; §2 territory/palette/legend → Task 2; §3 filtering → Task 3; §4 markers → Task 4; §5 panel → Task 5; §6 guidance → Task 6; testing/screenshot requirement → Task 7. No uncovered spec sections.
- `hexFill` signature change (Task 2) is consumed by legend swatch tests in the same task; Task 1's `renderLegendContent` still uses the OLD signature (Task 1 lands first) — only Task 2 migrates it.
- `Drawer.refresh()` replaces the old per-surface `store.subscribe` re-renders; the panel/report renderers themselves are unchanged in Task 1.
