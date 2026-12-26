# MVP Feedback Round 1 Implementation Plan (Epic: MVP feedback round 1)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the MVP feel like a hex game and play intuitively: true hexagon rendering with deep zoom and zoom buttons, tap-destination orders that send on Confirm, readable map (legend, fronts, contrast, Home), and a guided first-steps tutorial.

**Architecture:** Client-only. A new pure `hexgeo.ts` becomes the single source of odd-r hex geometry (centers, corners, pixel→hex); `map.ts` gains a near-zoom vector hex layer over the existing far-zoom textures; a pure `pathfind.ts` A* powers tap-destination orders; `OrderBuilder` gains a `dest` mode and Confirm auto-submits; a pure `tutorial.ts` state machine drives the guided card. No server or sim changes.

**Tech Stack:** TypeScript 5 (strict), PixiJS 8, Vite, Vitest (+jsdom for UI tests). No new dependencies.

**Spec:** `docs/superpowers/specs/2026-08-19-mvp-feedback-round-1-design.md` — read it before any task. Base-spec constraints (TDD, mobile first-class, CC licensing) still bind.

## Global Constraints

- **Client-only:** no changes outside `client/` and docs. Server wire contracts are fixed.
- **TDD:** failing test first for every pure module and state machine; rendering (`map.ts` internals, CSS) is eyeball-verified, with an explicit on-device pass in Task 7.
- **Every task ends green:** `cd client && npx vitest run && npx tsc --noEmit && npx vite build` — all three, every task.
- **Geometry:** pointy-top odd-r hexes, stretched to unit rows: hex width 1 world unit, row step 1 world unit, corner offsets `(0,−2/3) (±1/2,−1/3) (±1/2,+1/3) (0,+2/3)`, odd rows shifted +0.5 in x. `hexgeo.ts` is the ONLY place this math lives; `map.ts`, overlays, and markers all consume it.
- **Zoom scale range:** `[0.25, 256]` px/hex; near/far render-mode threshold `NEAR_MODE_MIN_SCALE = 14` — named constants, single definition.
- **Colors:** all map/legend colors live in `client/src/colors.ts` after Task 2 — no literals elsewhere.
- **Touch:** every new control ≥44px targets; no hover-only interactions.
- **Commits:** small, per green cycle, `feat(client): ...`/`fix(client): ...`/`test(client): ...`, each ending with:
  `Co-Authored-By: Claude Fable 5 <noreply@anthropic.com>` and the session Claude-Session trailer used throughout this repo.

## Spec amendment recorded here

The spec's original "mode-threshold consistency" test is unachievable as stated (far-mode textures are square-approximate; odd rows sit half a hex left of true geometry). Resolution, reflected in the spec: **hit-testing, markers, and overlays use exact odd-r geometry (`hexgeo.ts`) at ALL zooms**; only the far-mode texture remains square-approximate (≤ half-hex visual offset on odd rows — imperceptible below 14 px/hex). The consistency tests pin: `pixelToHex(hexCenter(h)) === h`, and neighbor adjacency of the geometry matches `neighborsOddR`.

## File structure

```
client/src/
  hexgeo.ts        # NEW pure odd-r geometry: hexCenter, hexCorners, pixelToHex   (Task 1)
  colors.ts        # NEW single color table + mixing, exported for map + legend   (Task 2)
  pathfind.ts      # NEW pure A* over a terrain accessor                          (Task 4)
  tutorial.ts      # NEW pure guided-steps state machine                          (Task 7)
  map.ts           # dual-mode renderer, front baking/contour, capital halo       (Tasks 1,2,6)
  input.ts         # scale range, animateTo tween, double-tap, tap-delay          (Task 3)
  orders.ts        # dest mode, confirm=send, retry state                         (Task 5)
  store.ts         # (unchanged API; consumed throughout)
  ui/toolbar.ts    # NEW extracted toolbar + zoom cluster + status line           (Tasks 3,5)
  ui/legend.ts     # NEW legend overlay render                                    (Task 6)
  ui/tutorialCard.ts # NEW tutorial card render                                   (Task 7)
  main.ts          # wiring only — shrinks as toolbar/legend/tutorial extract
client/test/       # hexgeo, pathfind, input(tween/dbltap), orders(dest/send),
                   # tutorial, legend, toolbar-status tests
```

Task order: 1 → 2 → 3 → 4 → 5 → 6 → 7, stacked PRs (each task's branch based on the previous), same epic/issue flow as Epic 1. Task N's **Interfaces** block states exactly what later tasks consume.

---

### Task 1: hexgeo + dual-mode renderer

**Files:**
- Create: `client/src/hexgeo.ts`
- Modify: `client/src/map.ts` (near-mode vector layer, mode switch, hexAt→pixelToHex, markers/overlay via hexCenter)
- Test: `client/test/hexgeo.test.ts`

**Interfaces:**
- Consumes: `chunk.ts` (`CHUNK_SIZE`, `chunkId`, `neighborsOddR`), existing `MapRenderer` structure, `Camera` (world unit = 1 hex, `scale` = px/hex).
- Produces:
```ts
// hexgeo.ts — all coordinates in world units (1 hex row/column step = 1.0)
export const HEX_HALF_WIDTH = 0.5;
export const HEX_VRADIUS = 2 / 3;
export const NEAR_MODE_MIN_SCALE = 14;
export function hexCenter(hex: number, width: number): { x: number; y: number };
// even row y: center (x + 0.5, y + 0.5); odd row: (x + 1.0, y + 0.5)
export function hexCorners(hex: number, width: number): number[];
// 12 numbers [x1,y1,...x6,y6]: center + (0,−2/3),(+1/2,−1/3),(+1/2,+1/3),(0,+2/3),(−1/2,+1/3),(−1/2,−1/3)
export function pixelToHex(wx: number, wy: number, width: number, height: number): number | null;
// exact: nearest candidate whose polygon contains the point; null off-map
```
  `MapRenderer` additions: private `renderMode(): "far" | "near"` from `camera.scale`; near mode hides the chunk sprite container and draws a viewport-culled `Graphics` of hexes (fill = same color the texture would use, border stroke width `1/scale` world units, `strokeAlpha = min(1, (scale - NEAR_MODE_MIN_SCALE) / 10 + 0.3)`); rebuilt via the existing camera-change path, throttled to one rebuild per animation frame. `hexAt(screenX, screenY)` now always converts screen→world via the camera and calls `pixelToHex`. Markers and `setOverlay` position via `hexCenter`.

- [ ] **Step 1: Write the failing tests**

`client/test/hexgeo.test.ts`:
```ts
import { describe, expect, it } from "vitest";
import { HEX_VRADIUS, hexCenter, hexCorners, pixelToHex } from "../src/hexgeo";
import { neighborsOddR } from "../src/chunk";

const W = 10, H = 8;
const id = (x: number, y: number) => y * W + x;

describe("hexgeo", () => {
  it("centers: even rows at x+0.5, odd rows shifted +0.5", () => {
    expect(hexCenter(id(4, 2), W)).toEqual({ x: 4.5, y: 2.5 });
    expect(hexCenter(id(4, 3), W)).toEqual({ x: 5.0, y: 3.5 });
  });

  it("corners form the stretched pointy-top hexagon", () => {
    const c = hexCorners(id(0, 0), W); // center (0.5, 0.5)
    expect(c).toHaveLength(12);
    expect(c[0]).toBeCloseTo(0.5); expect(c[1]).toBeCloseTo(0.5 - HEX_VRADIUS); // top
    expect(c[2]).toBeCloseTo(1.0); expect(c[3]).toBeCloseTo(0.5 - 1 / 3);       // upper right
    expect(c[6]).toBeCloseTo(0.5); expect(c[7]).toBeCloseTo(0.5 + HEX_VRADIUS); // bottom
  });

  it("pixelToHex(hexCenter(h)) === h for every hex on the grid", () => {
    for (let h = 0; h < W * H; h++) {
      const { x, y } = hexCenter(h, W);
      expect(pixelToHex(x, y, W, H)).toBe(h);
    }
  });

  it("points near a shared edge resolve to a hex adjacent per neighborsOddR", () => {
    const h = id(4, 3);
    const { x, y } = hexCenter(h, W);
    const probes = [ [x, y - HEX_VRADIUS - 0.05], [x + 0.55, y], [x - 0.55, y],
                     [x + 0.3, y + 0.6], [x - 0.3, y - 0.6] ];
    const legal = new Set([h, ...neighborsOddR(h, W, H)]);
    for (const [px, py] of probes) {
      const got = pixelToHex(px, py, W, H);
      expect(got).not.toBeNull();
      expect(legal.has(got!)).toBe(true);
    }
  });

  it("off-map returns null", () => {
    expect(pixelToHex(-1, 4, W, H)).toBeNull();
    expect(pixelToHex(4, H + 1, W, H)).toBeNull();
  });
});
```

- [ ] **Step 2: Run to verify FAIL** — `cd client && npx vitest run test/hexgeo.test.ts` — module not found.

- [ ] **Step 3: Implement `hexgeo.ts`** — centers/corners per the constants; `pixelToHex`: `y0 = floor(wy)`, candidates = hexes in rows `y0−1..y0+1`, columns `floor(wx)−1..floor(wx)+1` (clipped to grid); return the candidate whose corner polygon contains the point (standard even-odd point-in-polygon over the 6 corners); fallback: nearest center by squared distance with y weighted ×(HEX_HALF_WIDTH/HEX_VRADIUS) to respect the stretch; null when no candidate row/col is on-grid.

- [ ] **Step 4: Run to verify PASS** — same command, 5 tests green.

- [ ] **Step 5: Wire the renderer (visual step, no unit tests)** — in `map.ts`: add the near-mode `Graphics` layer + mode switch as described in **Interfaces**; replace `hexAt`'s square math with camera-inverse + `pixelToHex`; move marker/overlay positioning to `hexCenter`. Manual check with the dev world (`ER_TICK_MINUTES=1` dev loop from deploy/README.md): zoom past 14 px/hex → hexagons with borders appear; taps land on the visible hex; markers sit centered on their hexes in both modes.

- [ ] **Step 6: Full gate + commit**

Run: `npx vitest run && npx tsc --noEmit && npx vite build` — all green/clean.
```bash
git add client
git commit -m "feat(client): true odd-r hex geometry and near-zoom vector hex rendering"
```

---

### Task 2: Front emphasis, contrast retune, colors module

**Files:**
- Create: `client/src/colors.ts`
- Modify: `client/src/map.ts` (consume colors.ts; linear filtering; front baking; front contour in near mode)
- Test: `client/test/colors.test.ts`

**Interfaces:**
- Consumes: chunk data (terrain/owner/control planes), `neighborsOddR`, Task 1's near-mode layer.
- Produces:
```ts
// colors.ts — the single color table; legend (Task 6) renders from these exports
export const TERRAIN_COLORS: Record<number, number>; // WATER 0x0e1e3e, PLAINS 0x7fa85f, FOREST 0x3f6e3a, HILLS 0xa08f66, MOUNTAIN 0x8d8d99
export const CONTROL_MIX_FLOOR = 0.35;   // control 1 still shows 35% empire color
export const FRONT_DARKEN = 0.6;         // multiply factor for front-adjacent hexes (far mode)
export const FRONT_STROKE = 0x1b1b1b;    // near-mode contour color
export function empireRgb(colorHex: string): number;             // "#e6194b" -> 0xe6194b
export function hexFill(terrain: number, ownerColor: number | null, control: number): number;
// neutral: TERRAIN_COLORS[terrain]; owned: mix terrain->ownerColor by
// t = CONTROL_MIX_FLOOR + (1 - CONTROL_MIX_FLOOR) * control / 255
export function darken(rgb: number, factor: number): number;
export function isFrontHex(hex: number, owner: (h: number) => number, width: number, height: number): boolean;
// owner(hex) differs from some neighbor's owner and both are non-neutral
```
- [ ] **Step 1: failing tests** — `colors.test.ts`: `hexFill` at control 255 ≈ pure empire color, at control 1 ≥ 35% toward empire color (assert channel-wise between terrain and empire values); neutral returns terrain color; water distinct from every land terrain by ≥ 0x30 in the blue-vs-green sense (assert literal expected values instead of clever math: pin the five TERRAIN_COLORS constants exactly); `darken(0x808080, 0.5) === 0x404040`; `isFrontHex` true only when two different non-neutral owners touch (three cases: enemy-adjacent true, neutral-adjacent false, same-owner false).
- [ ] **Step 2: FAIL** → **Step 3: implement colors.ts; refactor map.ts** to import it (delete the old in-file table), set texture `scaleMode: "linear"`, apply `darken(fill, FRONT_DARKEN)` to front hexes while building chunk pixels (cross-chunk neighbor checks via loaded chunks; unknown neighbor → not a front), and stroke shared different-owner edges in the near-mode layer with `FRONT_STROKE` at 2× border width. → **Step 4: PASS.**
- [ ] **Step 5: visual check** — dev world: fronts read as dark seams zoomed out and contoured edges zoomed in; water/land/weak-control unmistakable; blur acceptable zoomed out.
- [ ] **Step 6: gate + commit** — `git commit -m "feat(client): front emphasis, contrast retune, single colors module"`

---

### Task 3: Zoom controls and camera animation

**Files:**
- Modify: `client/src/input.ts` (scale range, `animateTo`, double-tap)
- Create: `client/src/ui/toolbar.ts` (extract existing toolbar from main.ts + add zoom cluster)
- Modify: `client/src/main.ts` (use toolbar module; login camera at Home)
- Test: `client/test/input.test.ts` (extend), `client/test/toolbar.test.ts`

**Interfaces:**
- Consumes: `Camera`, `attachInput`, Task 1's `hexCenter` (Home target), meta (`me`, capital hex).
- Produces:
```ts
// input.ts additions
export const MIN_SCALE = 0.25;
export const MAX_SCALE = 256;           // zoomAt clamps to [MIN_SCALE, MAX_SCALE]
export const ZOOM_STEP = 1.6;
export function animateTo(cam: Camera, target: { x: number; y: number; scale: number },
                          ms: number, now: () => number): (t: number) => boolean;
// returns a step function: call with timestamps; eases (cubic out), returns false when done.
// Any external cam mutation between steps (user input) cancels: step detects cam
// drift from its own last-written values and returns false.
export interface TapCallbacks { onTap(x: number, y: number): void;
                                onDoubleTap(x: number, y: number): void; onChange(): void; }
// attachInput gains onDoubleTap + a delayTap flag callback: attachInput(el, cam, cb,
//   { singleTapDelayMs: 300, shouldDelayTap: () => boolean })
// second pointerdown within 300ms & 24px of a pending tap => onDoubleTap, pending tap cancelled.
// When shouldDelayTap() is false the single tap fires immediately and double-tap is disabled.

// ui/toolbar.ts
export function renderToolbar(el: HTMLElement, deps: {
  onZoomIn(): void; onZoomOut(): void; onHome(): void;
  // ...existing order buttons carried over from main.ts unchanged this task
}): void;  // zoom cluster: +, −, ⌂ buttons, 44px, aria-labels
export function homeTarget(meta: Meta): { x: number; y: number; scale: number } | null;
// own capital's hexCenter at scale 6; null when me is null
```
  main.ts: on login, set camera from `homeTarget` (no animation on initial load); Home button and double-tap use `animateTo` (150ms; double-tap target = tap point at scale×2); `shouldDelayTap = () => builder.mode.kind === "idle" && store.state.selectedArmyId === null`.
- [ ] **Step 1: failing tests** — input: `zoomAt` clamps at 256 and 0.25; `animateTo` step function reaches the target exactly at ms elapsed (fake `now`), eases monotonically, and cancels (returns false, stops writing) when the camera is externally moved between steps; double-tap: two synthetic taps 200ms/10px apart → `onDoubleTap` once, `onTap` never; taps 400ms apart → two `onTap`; `shouldDelayTap()===false` → first tap fires immediately. toolbar: renders 3 zoom buttons with aria-labels; clicks call the right callbacks; `homeTarget` returns capital center at scale 6, null without empire.
- [ ] **Step 2: FAIL** → **Step 3: implement** (tap-delay: pending timeout only when `shouldDelayTap()`; store pending tap coords for the proximity check) → **Step 4: PASS.**
- [ ] **Step 5: visual check** — buttons zoom smoothly about screen center; double-tap zooms at point on phone emulation; Home flies to the capital; login starts at the capital; max zoom shows a handful of hexes.
- [ ] **Step 6: gate + commit** — `git commit -m "feat(client): zoom buttons, deep zoom, double-tap, animated Home camera"`

---

### Task 4: Pathfinding

**Files:**
- Create: `client/src/pathfind.ts`
- Test: `client/test/pathfind.test.ts`

**Interfaces:**
- Consumes: `neighborsOddR` (chunk.ts); a terrain accessor supplied by the caller (Task 5 passes `(h) => terrainAt(store, h)`).
- Produces:
```ts
// pathfind.ts
export const DEFAULT_NODE_CAP = 50_000;
export interface PathResult { path: number[] | null;         // hexes AFTER start, ending at goal
                              reason?: "unreachable" | "cap" | "unloaded"; }
export function findPath(
  terrainAt: (hex: number) => number | null,  // null = chunk not loaded
  width: number, height: number,
  start: number, goal: number,
  nodeCap?: number,
): PathResult;
// A* with uniform step cost 1 (terrain speed is the server's business; the army
// walks the path regardless), heuristic = hex distance (cube distance over odd-r,
// same math as sim Hexes.distance — implement locally as cubeDistance(a, b, width)).
// WATER (terrain 0) and null-terrain hexes are impassable; goal water/null →
// immediate unreachable/unloaded. reason: "unloaded" when the goal's terrain is
// null; "cap" when nodeCap explored without reaching; else "unreachable" when
// the frontier empties. Hand-rolled binary heap keyed by f = g + h (no deps).
// Deterministic tie-break: lower hex id pops first among equal f.
```
- [ ] **Step 1: failing tests** — fixtures built as plain arrays (width 12, height 10, helper `terrainOf(map: number[])` → accessor):
  1. Straight open plain: path length equals `cubeDistance(start, goal)`, ends at goal, starts adjacent to start.
  2. Water wall with one gap: path routes through the gap (assert the gap hex is on the path) and every path hex is land + adjacent to its predecessor (validate with `neighborsOddR`).
  3. Goal enclosed by water → `{ path: null, reason: "unreachable" }`.
  4. Goal in unloaded chunk (accessor returns null) → reason "unloaded".
  5. nodeCap 10 on a long route → reason "cap".
  6. start === goal → `{ path: [] }`.
- [ ] **Step 2: FAIL** → **Step 3: implement** → **Step 4: PASS** (6 tests).
- [ ] **Step 5: gate + commit** — `git commit -m "feat(client): A* pathfinding over loaded terrain"`

---

### Task 5: Order flow rework — tap destination, Confirm sends

**Files:**
- Modify: `client/src/orders.ts` (dest mode, confirm=send, retry state), `client/src/ui/toolbar.ts` (Submit removed; Manual path toggle; status line; Retry banner), `client/src/main.ts` (wiring), `client/src/map.ts` (selection ring; queued-path render on selection — visual only)
- Test: `client/test/orders.test.ts` (extend), `client/test/toolbar.test.ts` (extend)

**Interfaces:**
- Consumes: `findPath` (Task 4), `terrainAt`/`ownerAt`, store (`queueOrder`, `submit` machinery with `submittedOrders`), toolbar (Task 3), `setOverlay`.
- Produces:
```ts
// orders.ts — Mode union gains dest; path mode stays (manual toggle)
export type Mode = { kind: "idle" } | { kind: "dest"; armyId: number; goal: number | null; path: number[] }
                 | { kind: "path"; armyId: number; hexes: number[] } | { kind: "garrison" };
export class OrderBuilder {
  manualPath: boolean;                      // toolbar toggle; default false
  sendState: "idle" | "sending" | "failed"; // drives status line + Retry banner
  onSendStateChange?: () => void;
  tapHex(hex: number): void;
  // idle + own army hex -> dest mode (or path mode when manualPath)
  // dest + land hex -> findPath(army.hex -> hex): success => goal/path set (overlay shows
  //   full path + target marker), re-tap different hex re-routes; unreachable/cap/unloaded
  //   => onPathError?.(reason) hook fires (main.ts flashes hint), state unchanged
  undoWaypoint(): void;   // dest: clears goal/path; path: pops last hex
  confirm(): Promise<void>;
  // queues the order (move with dest path or manual hexes; skip when empty)
  // AND immediately submits the full set. Same for garrison taps, recruit(),
  // disbandArmy/Garrison: each queues then submits.
  retry(): Promise<void>; // re-submits the full set (sendState failed -> sending -> idle)
  onPathError?: (reason: "unreachable" | "cap" | "unloaded") => void;
}
// internal: private async send(): sendState="sending"; await submit(); "idle" on
// success, "failed" on throw (queue intact — store snapshot semantics already
// guarantee it). All existing submit()/markSubmitted internals reused unchanged.

// ui/toolbar.ts additions
// - Submit button REMOVED. New: "Manual path" toggle (aria-pressed), status line
//   ("N orders locked in for the next tick" from submittedOrders.length, or
//   "Not sent — Retry" button when sendState==="failed"), Confirm/Undo/Cancel as before.
```
- [ ] **Step 1: failing tests** — orders (store + fake submitOrders):
  1. idle + tap own army → dest mode (manualPath false) / path mode (true).
  2. dest + tap reachable land → mode.path non-empty, ends at goal, first hex adjacent to army; re-tap different goal re-routes.
  3. dest + tap enclosed hex → onPathError("unreachable"), goal unchanged.
  4. confirm in dest → queues {type:"move", armyId, path} AND submit called once (full set incl. prior submittedOrders); sendState idle→sending→idle; mode idle; selection cleared.
  5. confirm with failing submit → sendState "failed", pendingOrders intact; retry() with healing mock → "idle", queue flushed to submitted.
  6. garrison tap → queues + auto-submits; recruit(100) → queues + auto-submits.
  7. manual path mode still: adjacent-only appends, water rejected (existing tests keep passing with mode-name adjustments only where necessary).
  toolbar: no Submit button rendered; Manual-path toggle flips builder.manualPath and aria-pressed; status line shows count from submittedOrders; failed state renders Retry which calls builder.retry.
- [ ] **Step 2: FAIL** → **Step 3: implement** → **Step 4: PASS.**
- [ ] **Step 5: visual wiring** — map.ts: selection ring (circle at 0.8 hex radius, empire-white pulse not required — static ring fine) on selectedArmyId; when an army with a queued/live path is selected, render its path via setOverlay. main.ts: onPathError → transient hint text near the status line ("No land route" / "Map still loading"); target marker via setOverlay style "target". Manual check: full order round-trip on the dev world from both desktop and phone emulation.
- [ ] **Step 6: gate + commit** — `git commit -m "feat(client): tap-destination orders, Confirm sends immediately, retry banner"`

---

### Task 6: Legend and capital prominence

**Files:**
- Create: `client/src/ui/legend.ts`
- Modify: `client/src/ui/toolbar.ts` (Legend toggle button), `client/src/main.ts` (mount), `client/src/map.ts` (own-capital halo), `client/styles.css`
- Test: `client/test/legend.test.ts`

**Interfaces:**
- Consumes: `colors.ts` exports (TERRAIN_COLORS, CONTROL_MIX_FLOOR, FRONT_DARKEN, hexFill, empireRgb), meta (own empire color/name).
- Produces:
```ts
// ui/legend.ts
export function renderLegend(el: HTMLElement, meta: Meta | null): void;
// Sections, all colors computed from colors.ts (never re-declared):
// 1. Terrain: 5 swatches with names (Water/Plains/Forest/Hills/Mountain).
// 2. Control: a 5-step gradient strip of hexFill(PLAINS, ownColor, c) for
//    c in [1, 64, 128, 192, 255], captioned "faint = weakly held, strong = firmly held".
// 3. Front: one swatch of darken(plains-own-mix, FRONT_DARKEN) captioned
//    "dark seams = contested fronts".
// 4. Markers: army (circle), garrison (square), capital (ringed circle) drawn as
//    inline SVG in the player's color + "enemy forces show in their empire's color".
export function toggleLegend(container: HTMLElement): void; // show/hide, ✕ closes
```
  Own-capital halo in map.ts markers: own capital marker at 1.6× size with a white ring (2px equiv) behind it.
- [ ] **Step 1: failing tests (jsdom)** — legend renders 5 terrain swatches whose inline background colors equal TERRAIN_COLORS values; control strip has 5 cells with strictly increasing similarity to the empire color (compare parsed rgb distance); renders marker section text incl. "enemy forces"; null meta renders terrain-only (no control strip); toggle shows/hides.
- [ ] **Step 2: FAIL** → **Step 3: implement** → **Step 4: PASS.**
- [ ] **Step 5: visual check** — legend legible on phone-width; capital halo obvious at far zoom.
- [ ] **Step 6: gate + commit** — `git commit -m "feat(client): map legend and own-capital prominence"`

---

### Task 7: Guided first steps + on-device pass

**Files:**
- Create: `client/src/tutorial.ts`, `client/src/ui/tutorialCard.ts`
- Modify: `client/src/main.ts` (event feed, ? button, localStorage flag), `client/styles.css`
- Test: `client/test/tutorial.test.ts`

**Interfaces:**
- Consumes: store subscription, `OrderBuilder` (mode + sendState changes), toolbar Home button, meta.tickMinutes.
- Produces:
```ts
// tutorial.ts — pure state machine
export type TutorialEvent = "home-pressed" | "camera-settled" | "army-selected"
                          | "path-shown" | "orders-sent" | "dismissed" | "reopened";
export interface TutorialState { step: number;      // 0..4, 5 = done/closed
                                 visible: boolean; }
export class Tutorial {
  constructor(alreadySeen: boolean);                  // seen => visible false, step 5
  readonly state: TutorialState;
  onChange?: () => void;
  handle(e: TutorialEvent): void;
  // step 0 advances on home-pressed OR camera-settled; 1 on army-selected;
  // 2 on path-shown; 3 on orders-sent; 4 stays until dismissed.
  // Out-of-order: any event matching a FUTURE step jumps to just past that step
  // (e.g. orders-sent at step 1 -> step 4). Past-step events ignored.
  // dismissed: visible=false, step=5 (caller persists the flag).
  // reopened: visible=true, step=0.
}
// ui/tutorialCard.ts
export function renderTutorialCard(el: HTMLElement, t: TutorialState,
                                   texts: { tickMinutes: number }): void;
// slim top-docked card: current step text, 5 progress dots, ✕ button.
// Step texts exactly per the spec section 5 (N = tickMinutes interpolated).
```
  main.ts wiring: `seen = localStorage.getItem("er-tutorial-seen") === "1"`; feed events (Home click, 2s-after-login timer for camera-settled, store.selectedArmyId change, dest-path render, sendState success transition); ✕ sets the flag; **?** button (toolbar) fires "reopened". Card container never intercepts map input (pointer-events only on its own box).
- [ ] **Step 1: failing tests** — tutorial: fresh → visible step 0; seen → hidden step 5; happy sequence advances 0→4; out-of-order jump (orders-sent at step 1 → step 4); past events ignored; dismissed hides + step 5; reopened resets to 0 visible. tutorialCard (jsdom): renders step text with tickMinutes interpolated at step 4; 5 dots with the current one marked; ✕ calls the dismiss callback.
- [ ] **Step 2: FAIL** → **Step 3: implement** → **Step 4: PASS.**
- [ ] **Step 5: ON-DEVICE VISUAL PASS (explicit, not deferred)** — run the dev world; verify on desktop browser AND a real phone (or at minimum strict mobile emulation + one real device before release):
  - hexagons with borders at close zoom; soft blanket far out; fronts visible at both.
  - zoom buttons, pinch, double-tap, Home; max zoom ≈ a handful of hexes; no horizontal page scroll; safe-areas respected.
  - full new-player flow WITH the tutorial from a cleared localStorage: login → centered on capital → guided steps → order sent → status line correct.
  - legend opens/closes on both layouts; capital halo visible.
  Record findings (screenshots if possible) in the PR description; fix small breakages inline in this task.
- [ ] **Step 6: gate + commit** — `git commit -m "feat(client): guided first-steps tutorial"`

---

## Done means

- All client suites green: `npx vitest run && npx tsc --noEmit && npx vite build`.
- Server suites untouched and still green (`./gradlew test` as a no-regression check in the final task's PR).
- The Task 7 on-device checklist completed and recorded in its PR.
- A fresh player (cleared localStorage) can go from login to a sent order guided only by the tutorial.
