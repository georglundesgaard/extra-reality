# MVP Feedback Round 4 Implementation Plan (Epic: MVP feedback round 4)

> **For agentic workers:** this round runs through the GitHub agent
> workflow, not through an in-session executor. Follow
> `docs/superpowers/agent-protocol.md`: claim the issue, work the task
> below TDD, open a PR, wait for a reviewer verdict. Steps use checkbox
> (`- [ ]`) syntax for tracking.

**Goal:** Make the state the game already tracks *visible*: a real order
queue with per-order cancel, unmistakable selection (garrisons included),
routes with per-tick progress on the map, and ghost previews of queued
orders.

**Architecture:** One tiny server touch (meta gains
`armyMovePointsPerTick`), everything else in `client/`. New pure modules
(`eta.ts`, `ghosts.ts`, `ui/orders.ts`) carry the logic under test; thin
Pixi drawing in `map.ts` and DOM in `ui/panel.ts` consume them. The
near-invisible idle-path overlay fallback is *replaced* by a route layer,
not debugged. Tasks share `store.ts`/`map.ts`/`panel.ts`/`main.ts`, so
the round is a stack: each branch bases on the previous task's branch.

**Tech Stack:** Kotlin sim + Ktor 3.3.3 server (Postgres, Testcontainers),
TypeScript/PixiJS client (Vitest + jsdom, tests in `client/test/`),
Playwright installed ad-hoc in the scratchpad for the screenshot sweep.

**Spec:** `docs/superpowers/specs/2026-08-25-mvp-feedback-round-4-design.md`
— read it before any task.

## Global Constraints

- TDD: the failing test comes first and you must watch it fail for the
  stated reason before implementing.
- Client gate, after every client change:
  `cd client && npx vitest run && npx tsc --noEmit && npx vite build`.
- Server/sim gate, after every server or sim change:
  `./gradlew :server:test :sim:test` (Docker required; Colima's
  `TESTCONTAINERS_RYUK_DISABLED=true` is already set in the build).
- No sim behavior changes anywhere in this round.
- **Screenshot pass is mandatory for every task that changes what the map
  or drawer looks like (Tasks 2, 4, 5, 6, 7)** — before/after at near and
  far zoom in the PR body. This round exists because green tests missed
  invisible UI.
- Branches: `r4-task-<n>-<slug>`, **stacked**: Task 1 bases on `main`,
  Task N+1 bases on Task N's branch. PR bodies carry "Blocked by #<prev>"
  and "Closes #<issue>".
- Commits end with the repo's standard
  `Co-Authored-By: Claude …` + `Claude-Session: …` trailers.

Dev stack recipe (needed by Task 7, useful for any visual check): start
Postgres
`docker run -d --name er-devdb -e POSTGRES_USER=er -e POSTGRES_PASSWORD=er -e POSTGRES_DB=er -p 5432:5432 postgres:16-alpine`;
env `ER_DB_URL=jdbc:postgresql://localhost:5432/er ER_DB_USER=er ER_DB_PASSWORD=er ER_TICK_MINUTES=1 ER_WORLD_WIDTH=200 ER_WORLD_HEIGHT=140 ER_WORLD_SEED=42`;
then `./gradlew :server:run --args=genworld`,
`./gradlew :server:run --args="create-account georg dev-password-1 Georg"`,
`./gradlew :server:run --args=serve` (background),
`cd client && npx vite --port 5173` (background). Playwright:
`npm i playwright && npx playwright install chromium` in the scratchpad.

## File structure

| File | Task | Responsibility |
|---|---|---|
| `server/src/main/kotlin/er/server/WorldRoutes.kt` | 1 | `WorldMetaDto` gains `armyMovePointsPerTick` |
| `server/src/test/kotlin/er/server/WorldRoutesTest.kt` | 1 | Asserts the field matches tuning |
| `client/src/net.ts` | 1 | `Meta` type gains the field |
| `client/src/store.ts` | 2, 6 | `Selection` model; `removeOrder` |
| `client/src/orders.ts` | 2, 3, 6 | Garrison tap-select; `terrainAt`/`ownerAt` take `AppState`; `cancelOrder` |
| `client/src/map.ts` | 2, 4, 5 | Visible selection ring; route layer; ghost drawing |
| `client/src/ui/panel.ts` | 2, 3, 6 | Row selection sync; ETA text; Orders section mount |
| `client/src/ui/toolbar.ts` | 2, 4, 6 | Selection reads; idle overlay fallback removed; count line retired |
| `client/src/main.ts` | 2, 6 | Garrison-tap wiring; orders-list callbacks |
| `client/src/eta.ts` | 3 | **Create** — pure per-tick budget walk (`walkTicks`) |
| `client/src/ghosts.ts` | 5 | **Create** — pure queued-order → ghost derivation |
| `client/src/ui/orders.ts` | 6 | **Create** — "Orders this tick" section + `describeOrder` |
| `client/public/styles.css` | 2, 6 | `.selected` row, orders-section styles |
| `client/test/*.test.ts` | all | Colocated per-module suites |

---

### Task 1: Expose `armyMovePointsPerTick` in meta

**Files:**
- Modify: `server/src/main/kotlin/er/server/WorldRoutes.kt` (`WorldMetaDto` + the route that fills it)
- Modify: `client/src/net.ts` (`Meta` interface)
- Test: `server/src/test/kotlin/er/server/WorldRoutesTest.kt`

**Interfaces:**
- Produces: meta JSON field `armyMovePointsPerTick: Int` (value:
  `Tuning.armyMovePointsPerTick`, default 30); client `Meta` gains
  `armyMovePointsPerTick: number`. Tasks 3–6 consume it.

- [ ] **Step 1: Write the failing server test.** In `WorldRoutesTest.kt`,
  find the existing meta test that asserts `terrainMoveCost` (around lines
  102–103) and add, beside it, the same shape for the new field:

```kotlin
assertEquals(
    deps.cfg.tuning.armyMovePointsPerTick,
    json.getValue("armyMovePointsPerTick").jsonPrimitive.int,
)
```

- [ ] **Step 2: Run it, watch it fail.**
  `./gradlew :server:test --tests '*WorldRoutesTest*'` — expected: fails
  with no `armyMovePointsPerTick` key in the JSON.

- [ ] **Step 3: Implement.** In `WorldMetaDto`, after `terrainMoveCost`:

```kotlin
/** [er.sim.Tuning.armyMovePointsPerTick] — lets the client replay MovementPass's
 *  budget walk to place per-tick notches and ETAs on routes. */
val armyMovePointsPerTick: Int,
```

  and fill it where the DTO is constructed:
  `armyMovePointsPerTick = deps.cfg.tuning.armyMovePointsPerTick,`.

- [ ] **Step 4: Server gate.** `./gradlew :server:test :sim:test` — green.

- [ ] **Step 5: Client type + fixtures.** In `net.ts`, after
  `terrainMoveCost: number[];` add `armyMovePointsPerTick: number;`.
  Run `cd client && npx tsc --noEmit` — every test fixture that builds a
  `Meta` object now fails to compile; add `armyMovePointsPerTick: 30` to
  each (the compiler output is the complete list).

- [ ] **Step 6: Client gate, then commit** on branch
  `r4-task-1-move-points-meta`.

---

### Task 2: Unified selection — garrisons selectable, ring actually visible

**Files:**
- Modify: `client/src/store.ts`, `client/src/orders.ts`,
  `client/src/map.ts`, `client/src/ui/panel.ts`,
  `client/src/ui/toolbar.ts`, `client/src/main.ts`,
  `client/public/styles.css`
- Test: `client/test/store.test.ts`, `client/test/orders.test.ts`,
  `client/test/ui.test.ts`, `client/test/toolbar.test.ts`

**Interfaces:**
- Produces (later tasks consume all of these):

```ts
// store.ts
export type Selection = { kind: "army" | "garrison"; id: number };
// AppState: selection: Selection | null   (REPLACES selectedArmyId)
// Store: select(sel: Selection | null): void   (REPLACES selectArmy)
```

- `PanelCallbacks` gains `onGarrisonTap(garrisonId: number, hex: number): void`.

- [ ] **Step 1: Failing store test.** In `store.test.ts`, port the
  existing `selectArmy` tests to the new API and add:

```ts
it("selects a garrison and notifies", () => {
  const store = new Store();
  const seen: Array<Selection | null> = [];
  store.subscribe((s) => seen.push(s.selection));
  store.select({ kind: "garrison", id: 7 });
  expect(store.state.selection).toEqual({ kind: "garrison", id: 7 });
  store.select(null);
  expect(store.state.selection).toBeNull();
});
```

- [ ] **Step 2: Run, watch it fail** (`select` not a function), then
  implement in `store.ts`: replace the `selectedArmyId` field with
  `selection: Selection | null` and `selectArmy()` with:

```ts
select(sel: Selection | null): void {
  this.state.selection = sel;
  this.notify();
}
```

- [ ] **Step 3: Mechanical call-site migration.** `npx tsc --noEmit`
  lists every consumer. Translate each:
  - `orders.ts`: `this.store.selectArmy(army.id)` →
    `this.store.select({ kind: "army", id: army.id })`;
    `selectArmy(null)` → `select(null)` (three sites: confirm, cancel,
    enterMoveMode).
  - `toolbar.ts` `overlayPath` idle fallback: read
    `store.state.selection`, use it only when `kind === "army"`.
  - `map.ts` `refreshSelection`: see Step 5.
  - `main.ts`: the tutorial's `lastSelectedArmyId` tracking becomes
    "selection is an army whose id changed"; `shouldDelayTap` reads
    `store.state.selection === null`.

- [ ] **Step 4: Failing orders test — tapping a garrison hex selects it.**
  In `orders.test.ts` (build the store/meta the way that file's existing
  tapIdle tests do; own empire with a garrison at a known hex):

```ts
it("tapIdle with no army but an own garrison selects the garrison", () => {
  // meta.me.garrisons = [{ id: 4, hex: 55, strength: 50 }], no army at 55
  builder.tapHex(55);
  expect(store.state.selection).toEqual({ kind: "garrison", id: 4 });
  expect(builder.mode.kind).toBe("idle"); // selecting a garrison enters no mode
});
```

  Implement in `orders.ts` `tapIdle`, after the army lookup misses:

```ts
const garrison = this.store.state.meta?.me?.garrisons.find((g) => g.hex === hex);
if (garrison) {
  this.store.select({ kind: "garrison", id: garrison.id });
  return;
}
this.store.select(null); // tapping empty ground clears the selection
```

  (That last line is new deliberate behavior: an idle tap on nothing
  deselects — test it too.)

- [ ] **Step 5: The visible ring.** In `map.ts` `refreshSelection`,
  replace the fixed-size circle with marker-machinery sizing (mirror
  `refreshMarkers`, which computes `const perPx = 1 / this.camera.scale`):

```ts
private refreshSelection(): void {
  this.selectionContainer.removeChildren().forEach((c) => c.destroy());
  const meta = this.store.state.meta;
  const sel = this.store.state.selection;
  if (!meta || !sel) return;

  const perPx = 1 / this.camera.scale;
  const ring = new Graphics();
  const stroke = Math.min(0.12, MAX_STROKE_SCREEN_PX * perPx);
  const outline = Math.min(0.05, 1.5 * perPx);

  if (sel.kind === "army") {
    const army =
      meta.me?.armies.find((a) => a.id === sel.id) ??
      meta.forces.flatMap((f) => f.armies).find((a) => a.id === sel.id);
    if (!army) return;
    const c = hexCenter(army.hex, meta.width);
    const r = Math.max(0.8, 10 * perPx); // never below 10 screen px
    ring.circle(c.x, c.y, r + stroke).stroke({ width: outline, color: 0x000000, alpha: 0.9 });
    ring.circle(c.x, c.y, r).stroke({ width: stroke, color: 0xffffff, alpha: 0.95 });
  } else {
    const garrison = meta.me?.garrisons.find((g) => g.id === sel.id);
    if (!garrison) return;
    const c = hexCenter(garrison.hex, meta.width);
    const half = Math.max(0.7, 9 * perPx);
    ring
      .rect(c.x - half - stroke, c.y - half - stroke, 2 * (half + stroke), 2 * (half + stroke))
      .stroke({ width: outline, color: 0x000000, alpha: 0.9 });
    ring
      .rect(c.x - half, c.y - half, 2 * half, 2 * half)
      .stroke({ width: stroke, color: 0xffffff, alpha: 0.95 });
  }
  this.selectionContainer.addChild(ring);
}
```

  Two wiring changes alongside: (a) the ring must track the camera, so
  extend `scheduleMarkersRefresh`'s callback to
  `{ this.refreshMarkers(); this.refreshSelection(); }`; (b) the pulse —
  in the constructor:

```ts
// Slow pulse so the selection reads even on a busy front. Ticker-driven
// alpha only; no geometry rebuild per frame.
this.app.ticker.add(() => {
  this.selectionContainer.alpha = this.store.state.selection ? 0.75 + 0.25 * Math.sin(performance.now() / 250) : 1;
});
```

- [ ] **Step 6: Panel sync, both directions.** In `panel.ts`: army and
  garrison rows get `row.classList.toggle("selected", …matches s.selection…)`;
  garrison rows become tappable like army rows
  (`row.addEventListener("click", () => cb.onGarrisonTap(garrison.id, garrison.hex))`)
  and `PanelCallbacks` gains
  `onGarrisonTap(garrisonId: number, hex: number): void`. In `main.ts`'s
  `panelCallbacks`, mirror `onArmyTap`:

```ts
onGarrisonTap(garrisonId, hex) {
  store.select({ kind: "garrison", id: garrisonId });
  centerCameraOnHex(hex);
},
```

  (`onArmyTap` likewise migrates to `store.select({ kind: "army", id: armyId })`.)
  jsdom test in `ui.test.ts`: rendering with
  `selection = { kind: "garrison", id }` marks that row `.selected`;
  clicking a garrison row fires `onGarrisonTap` with id and hex.

- [ ] **Step 7: CSS.** In `client/public/styles.css` add a visible
  selected-row treatment consistent with the existing panel look, e.g.
  `.army-row.selected, .garrison-row.selected { outline: 2px solid var(--accent, #fff); outline-offset: -2px; }`.

- [ ] **Step 8: Client gate, screenshot pass** (army selected + garrison
  selected, near and far zoom), **commit** on
  `r4-task-2-unified-selection` (based on Task 1's branch).

---

### Task 3: `eta.ts` — the per-tick budget walk

**Files:**
- Create: `client/src/eta.ts`
- Modify: `client/src/orders.ts` (`terrainAt`/`ownerAt` take `AppState`),
  `client/src/ui/panel.ts` (ETA in army rows)
- Test: `client/test/eta.test.ts`, `client/test/ui.test.ts`

**Interfaces:**
- Consumes: `Meta.armyMovePointsPerTick` (Task 1).
- Produces:

```ts
// eta.ts
export interface TickWalk {
  /** Hexes entered during each tick, in order; segments.length === ticks. */
  segments: number[][];
  ticks: number;
}
/** Replays sim MovementPass's budget walk. Returns null when the walk can't
 *  be computed: empty path, unknown terrain (unloaded chunk), impassable
 *  (-1) terrain, or a step cost exceeding a full tick's budget (permanently
 *  stalled in the sim too). */
export function walkTicks(
  path: number[],
  terrain: (hex: number) => number | null,
  moveCost: number[],
  pointsPerTick: number
): TickWalk | null;
```

- `orders.ts`: `terrainAt(s: AppState, hex: number)` /
  `ownerAt(s: AppState, hex: number)` — signature change from `Store` to
  `AppState` so DOM renderers (which receive `AppState`) can use them.

- [ ] **Step 1: Failing eta tests.** `client/test/eta.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { walkTicks } from "../src/eta";

// Terrain ids are indexes into moveCost: cost[0] = 10, cost[1] = 25, cost[2] = -1.
const cost = [10, 25, -1];

describe("walkTicks", () => {
  it("packs steps into ticks exactly like MovementPass's budget", () => {
    // budget 30: tick 1 fits 10+10+10; tick 2 fits 25 (10 would not fit after);
    // mirrors the sim: a step is taken only when its full cost fits the remaining budget.
    const terrain = (h: number) => (h === 4 ? 1 : 0);
    const walk = walkTicks([1, 2, 3, 4], terrain, cost, 30);
    expect(walk).toEqual({ segments: [[1, 2, 3], [4]], ticks: 2 });
  });

  it("a step that doesn't fit the remaining budget waits for the next tick", () => {
    const terrain = (_h: number) => 1; // every step costs 25 against budget 30
    const walk = walkTicks([1, 2, 3], terrain, cost, 30);
    expect(walk).toEqual({ segments: [[1], [2], [3]], ticks: 3 });
  });

  it("returns null on unknown terrain, impassable terrain, over-budget steps, and empty paths", () => {
    expect(walkTicks([], (_h) => 0, cost, 30)).toBeNull();
    expect(walkTicks([1], (_h) => null, cost, 30)).toBeNull();
    expect(walkTicks([1], (_h) => 2, cost, 30)).toBeNull(); // -1 = water
    expect(walkTicks([1], (_h) => 1, cost, 20)).toBeNull(); // 25 > 20: sim would stall forever
  });
});
```

- [ ] **Step 2: Run, watch them fail** (module not found), then implement:

```ts
export function walkTicks(
  path: number[],
  terrain: (hex: number) => number | null,
  moveCost: number[],
  pointsPerTick: number
): TickWalk | null {
  if (path.length === 0) return null;
  const segments: number[][] = [];
  let current: number[] = [];
  let budget = pointsPerTick;
  for (const hex of path) {
    const t = terrain(hex);
    if (t === null) return null;
    const cost = moveCost[t];
    if (cost === undefined || cost === -1 || cost > pointsPerTick) return null;
    if (cost > budget) {
      segments.push(current);
      current = [];
      budget = pointsPerTick;
    }
    current.push(hex);
    budget -= cost;
  }
  segments.push(current);
  return { segments, ticks: segments.length };
}
```

- [ ] **Step 3: The `AppState` refactor.** In `orders.ts`, change
  `terrainAt`/`ownerAt`/`planeAt` to take `s: AppState` (they only ever
  read `store.state`); update the internal call sites to pass
  `this.store.state`. `npx tsc --noEmit` finds any others.

- [ ] **Step 4: Failing panel test — ETA in the row.** In `ui.test.ts`,
  render a panel whose army has a 2-tick path (use the fixture pattern of
  the existing "moving (N hexes left)" test, with chunk terrain loaded)
  and assert the row text contains `moving (4 hexes · ~2 ticks)`; and
  that with the chunk *not* loaded it falls back to
  `moving (4 hexes left)` unchanged.

- [ ] **Step 5: Implement in `panel.ts`.** `armyActivity` gains the walk:

```ts
function armyActivity(s: AppState, army: ArmyDto): string {
  if (army.path.length === 0) return "idle";
  const meta = s.meta!;
  const walk = walkTicks(army.path, (h) => terrainAt(s, h), meta.terrainMoveCost, meta.armyMovePointsPerTick);
  const hexes = `${army.path.length} ${army.path.length === 1 ? "hex" : "hexes"}`;
  return walk === null
    ? `moving (${hexes} left)`
    : `moving (${hexes} · ~${walk.ticks} ${walk.ticks === 1 ? "tick" : "ticks"})`;
}
```

- [ ] **Step 6: Client gate, commit** on `r4-task-3-eta-walk` (based on
  Task 2's branch).

---

### Task 4: Route layer — solid executing routes, notches, destination marker

**Files:**
- Modify: `client/src/map.ts` (new `routesContainer` + `refreshRoutes`),
  `client/src/ui/toolbar.ts` (remove the idle overlay fallback)
- Test: `client/test/toolbar.test.ts` (fallback removal), screenshot pass
  (drawing itself is Pixi, covered visually)

**Interfaces:**
- Consumes: `walkTicks` (Task 3), `selection` (Task 2),
  `MeDto.armies[].path` (existing).
- Produces: nothing later tasks call — but Task 5 extends
  `refreshRoutes()` in place, so keep it one method.

- [ ] **Step 1: Failing toolbar test.** The idle fallback in
  `overlayPath` dies (the route layer owns at-rest display; the overlay
  is only for in-progress `dest`/`path` routing). Port/adjust the
  existing `toolbar.test.ts` case that asserts the idle fallback: it now
  expects `overlayPath({ kind: "idle" }, store)` to be `[]` even with a
  selected moving army.

- [ ] **Step 2: Implement the fallback removal** in `toolbar.ts`:
  `overlayPath` returns `mode.path` / `mode.hexes` for `dest`/`path`
  modes and `[]` otherwise. Run the client gate — everything green.

- [ ] **Step 3: The route layer.** In `map.ts`:
  - Add `private readonly routesContainer: Container;` created in the
    constructor and inserted **between** `nearContainer` and
    `markersContainer` (routes under markers, over terrain).
  - Add `refreshRoutes()`, called wherever `refreshSelection()` is
    (store subscription + the markers-refresh callback):

```ts
/** Redraws own armies' executing routes: faint always-on, emphasized when
 *  selected, with per-tick notches and a destination marker. Own armies
 *  only — the protocol deliberately never carries others' paths. */
private refreshRoutes(): void {
  this.routesContainer.removeChildren().forEach((c) => c.destroy());
  const meta = this.store.state.meta;
  if (!meta?.me) return;
  const perPx = 1 / this.camera.scale;
  const sel = this.store.state.selection;

  for (const army of meta.me.armies) {
    if (army.path.length === 0) continue;
    const selected = sel?.kind === "army" && sel.id === army.id;
    const centers = [army.hex, ...army.path].map((h) => hexCenter(h, meta.width));
    const width = Math.min(selected ? 0.18 : 0.1, (selected ? 3 : 2) * perPx);
    const alpha = selected ? 0.95 : 0.4;

    const g = new Graphics();
    g.moveTo(centers[0].x, centers[0].y);
    for (const c of centers.slice(1)) g.lineTo(c.x, c.y);
    g.stroke({ width, color: 0xffffff, alpha });

    // Per-tick notches: a dot on the hex the army ends each tick on.
    const walk = walkTicks(
      army.path,
      (h) => terrainAt(this.store.state, h),
      meta.terrainMoveCost,
      meta.armyMovePointsPerTick
    );
    if (walk) {
      const notchR = Math.min(0.14, 2.5 * perPx);
      for (const segment of walk.segments) {
        const end = hexCenter(segment[segment.length - 1], meta.width);
        g.circle(end.x, end.y, notchR).fill({ color: 0xffffff, alpha });
      }
    }

    // Destination marker + ETA text, selected army only.
    const dest = centers[centers.length - 1];
    if (selected) {
      const r = Math.max(0.5, 7 * perPx);
      g.circle(dest.x, dest.y, r).stroke({ width, color: 0xffffff, alpha: 0.95 });
      g.circle(dest.x, dest.y, r * 0.35).fill({ color: 0xffffff, alpha: 0.95 });
      if (walk) {
        const label = new Text({
          text: `~${walk.ticks} ${walk.ticks === 1 ? "tick" : "ticks"}`,
          style: { fill: 0xffffff, fontSize: 13, stroke: { color: 0x000000, width: 3 } }
        });
        label.scale.set(perPx);
        label.position.set(dest.x + r + 4 * perPx, dest.y - r);
        this.routesContainer.addChild(label);
      }
    }
    this.routesContainer.addChild(g);
  }
}
```

  (`Text` joins the existing `pixi.js` import; `walkTicks`/`terrainAt`
  imports added.)

- [ ] **Step 4: Client gate, screenshot pass** — one moving army
  unselected (faint route visible at far zoom), same army selected
  (emphasis + notches + destination + ETA), near and far zoom.

- [ ] **Step 5: Commit** on `r4-task-4-route-layer` (based on Task 3's
  branch).

---

### Task 5: Queued-order ghosts

**Files:**
- Create: `client/src/ghosts.ts`
- Modify: `client/src/map.ts` (`refreshRoutes` draws ghosts too)
- Test: `client/test/ghosts.test.ts`, screenshot pass

**Interfaces:**
- Consumes: `pendingOrders`/`submittedOrders` (existing),
  `EmpireSummary.capitalHex` (existing — see `homeTarget` in toolbar.ts).
- Produces:

```ts
// ghosts.ts
export type Ghost =
  | { kind: "route"; armyId: number; startHex: number; path: number[] }
  | { kind: "garrison"; hex: number; strength: number }
  | { kind: "recruit"; hex: number; strength: number };
/** Derives map previews from not-yet-ticked orders (pass pending ++ submitted).
 *  Move orders need the army's current hex (route start); recruit lands at the
 *  own capital; disbands produce no ghost. Orders whose army no longer exists
 *  are skipped. */
export function ghostsFromOrders(orders: OrderDto[], meta: Meta): Ghost[];
```

- [ ] **Step 1: Failing ghosts tests.** `client/test/ghosts.test.ts` —
  build a minimal `Meta` fixture (own empire id 1, capital hex 500, one
  army id 9 at hex 100):

```ts
it("derives a route ghost from a queued move", () => {
  expect(ghostsFromOrders([{ type: "move", armyId: 9, path: [101, 102] }], meta)).toEqual([
    { kind: "route", armyId: 9, startHex: 100, path: [101, 102] }
  ]);
});
it("derives garrison and recruit ghosts, skips disbands and unknown armies", () => {
  expect(
    ghostsFromOrders(
      [
        { type: "garrison", hex: 200, strength: 50 },
        { type: "recruit", strength: 100 },
        { type: "disband_army", armyId: 9 },
        { type: "move", armyId: 999, path: [1] }
      ],
      meta
    )
  ).toEqual([
    { kind: "garrison", hex: 200, strength: 50 },
    { kind: "recruit", hex: 500, strength: 100 }
  ]);
});
```

- [ ] **Step 2: Run, watch fail, implement** `ghostsFromOrders` as a
  straight `flatMap` over the order union (capital hex from
  `meta.empires.find((e) => e.id === meta.me?.empireId)?.capitalHex`;
  return `[]` when there's no `me` or no capital).

- [ ] **Step 3: Draw them.** In `map.ts`, add a module-level dash helper
  and extend `refreshRoutes()` (same method, after the executing routes):

```ts
/** Strokes pts as a dashed polyline: alternating dash/gap, measured in world units. */
function dashedPolyline(g: Graphics, pts: { x: number; y: number }[], dash: number, gap: number): void {
  let penDown = true;
  let remaining = dash;
  for (let i = 1; i < pts.length; i++) {
    let from = pts[i - 1];
    const to = pts[i];
    let segLen = Math.hypot(to.x - from.x, to.y - from.y);
    while (segLen > 1e-9) {
      const step = Math.min(remaining, segLen);
      const t = step / segLen;
      const next = { x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t };
      if (penDown) {
        g.moveTo(from.x, from.y);
        g.lineTo(next.x, next.y);
      }
      remaining -= step;
      segLen -= step;
      from = next;
      if (remaining <= 1e-9) {
        penDown = !penDown;
        remaining = penDown ? dash : gap;
      }
    }
  }
}
```

  Ghost pass in `refreshRoutes` (after the army loop):

```ts
const ghosts = ghostsFromOrders(
  [...this.store.state.pendingOrders, ...this.store.state.submittedOrders],
  meta
);
const gg = new Graphics();
const ghostWidth = Math.min(0.1, 2 * perPx);
for (const ghost of ghosts) {
  if (ghost.kind === "route") {
    const pts = [ghost.startHex, ...ghost.path].map((h) => hexCenter(h, meta.width));
    dashedPolyline(gg, pts, 0.35, 0.25);
  } else {
    const c = hexCenter(ghost.hex, meta.width);
    if (ghost.kind === "garrison") {
      const half = Math.max(0.28, 4.5 * perPx);
      gg.rect(c.x - half, c.y - half, 2 * half, 2 * half);
    } else {
      const label = new Text({
        text: `+${ghost.strength}`,
        style: { fill: 0xffffff, fontSize: 12, stroke: { color: 0x000000, width: 3 } }
      });
      label.scale.set(perPx);
      label.anchor.set(0.5, 1.1);
      label.position.set(c.x, c.y);
      label.alpha = 0.75;
      this.routesContainer.addChild(label);
    }
  }
}
gg.stroke({ width: ghostWidth, color: 0xffffff, alpha: 0.55 });
this.routesContainer.addChild(gg);
```

  Note the semantics this buys: a **queued** move renders dashed from the
  army's current hex ("ordered, starts next tick"), visually distinct
  from the solid executing route; both can show at once and that is
  correct (an army finishing one path with another queued).

- [ ] **Step 4: Client gate, screenshot pass** — queue (don't wait out
  the tick) one move + one garrison + one recruit; capture dashed route,
  ghost square, `+N` at capital; then let the tick land and capture them
  gone.

- [ ] **Step 5: Commit** on `r4-task-5-order-ghosts` (based on Task 4's
  branch).

---

### Task 6: "Orders this tick" — visible queue with per-order cancel

**Files:**
- Create: `client/src/ui/orders.ts`
- Modify: `client/src/store.ts` (`removeOrder`), `client/src/orders.ts`
  (`cancelOrder`), `client/src/ui/panel.ts` (mount the section),
  `client/src/ui/toolbar.ts` (retire the count line),
  `client/src/main.ts` (callbacks), `client/public/styles.css`
- Test: `client/test/store.test.ts`, `client/test/orders.test.ts`,
  `client/test/ui.test.ts`, `client/test/toolbar.test.ts`

**Interfaces:**
- Consumes: `Selection`/`select` (Task 2), `walkTicks` + `AppState`-taking
  `terrainAt` (Task 3).
- Produces:

```ts
// store.ts
/** Removes o from pendingOrders AND submittedOrders by reference identity. */
removeOrder(o: OrderDto): void;

// orders.ts (OrderBuilder)
/** Cancels a queued order: chains the removal onto sendChain so an
 *  in-flight POST's markSubmitted can't resurrect it, then re-POSTs the
 *  remaining set (server /orders REPLACES wholesale). */
cancelOrder(o: OrderDto): Promise<void>;

// ui/orders.ts
export interface OrdersCallbacks {
  onCancelOrder(o: OrderDto): void;
  onOrderTap(o: OrderDto): void;
}
/** "Move Army 2 — 5 hexes · ~2 ticks" / "Build garrison — 50 str" /
 *  "Recruit — 100 str" / "Disband Army 3" / "Disband Garrison 1".
 *  Army/garrison numbering matches the panel's id-sorted labels. */
export function describeOrder(o: OrderDto, s: AppState): string;
export function renderOrdersSection(container: HTMLElement, s: AppState, cb: OrdersCallbacks): void;
```

- [ ] **Step 1: Failing store test.**

```ts
it("removeOrder removes by reference from whichever list holds it", () => {
  const store = new Store();
  const a: OrderDto = { type: "recruit", strength: 100 };
  const b: OrderDto = { type: "recruit", strength: 100 }; // equal value, different ref
  store.queueOrder(a);
  store.queueOrder(b);
  store.markSubmitted([b]);
  store.removeOrder(b);
  expect(store.state.pendingOrders).toEqual([a]);
  expect(store.state.submittedOrders).toEqual([]);
});
```

  Implement via the existing `withoutOrders` on both lists, one notify.

- [ ] **Step 2: Failing cancel-race test.** In `orders.test.ts` (that
  file already mocks `submitOrders`; use a manually-resolved promise):

```ts
it("cancelOrder during an in-flight send still removes the order from the final POST", async () => {
  // 1. queue order A; builder sends; hold the POST unresolved.
  // 2. cancelOrder(A) — chains behind the in-flight send.
  // 3. resolve the first POST: markSubmitted moves A into submittedOrders.
  // 4. await the cancel: A must be gone from both lists, and the second
  //    submitOrders call's payload must NOT contain A.
});
```

  Write it out fully with the file's existing mock pattern; the assertion
  on the second POST payload is the point of the test. Watch it fail
  against a naive remove-then-send implementation (the naive version
  re-adds A in step 3 — that is the race). Implement:

```ts
cancelOrder(o: OrderDto): Promise<void> {
  // Removal must happen INSIDE the chain: an in-flight doSend's
  // markSubmitted appends its whole snapshot to submittedOrders, so
  // removing before that resolves would be undone.
  const link = this.sendChain.then(() => {
    this.store.removeOrder(o);
    return this.doSend();
  });
  this.sendChain = link;
  return link;
}
```

- [ ] **Step 3: Failing describeOrder tests.** In `ui.test.ts` (or a new
  `orders-ui.test.ts` if `ui.test.ts` is crowded): fixture with two
  armies (ids 3 and 9 → "Army 1"/"Army 2" by id-sort) and loaded terrain;
  assert each of the five order shapes' text, including the move row
  falling back to "Move Army 2 — 5 hexes" when `walkTicks` returns null.

- [ ] **Step 4: Implement `ui/orders.ts`.** `describeOrder` switches on
  `o.type`; army/garrison labels come from a shared exported helper —
  add `export function forceLabel(kind: "army" | "garrison", sorted: {id:number}[], id: number): string`
  in `ui/orders.ts` returning e.g. `"Army 2"`, and refactor `panel.ts` to
  use it for its row labels so the two can never drift.
  `renderOrdersSection` appends: an `h3.panel-section-title` "Orders this
  tick", a `ul.orders-list` with one `li.order-row` per
  `[...pendingOrders, ...submittedOrders]` — text span, a
  `span.order-state` chip ("sending…" for pending / "locked in" for
  submitted), and a `button.order-cancel` ("✕",
  `aria-label` = "Cancel: <description>", **no confirm dialog** — spec:
  cancelling is harmless) — or the empty-state
  `p.orders-empty` "No orders queued — they execute at the next tick."
  Row click → `cb.onOrderTap(o)`; cancel click → `stopPropagation()` +
  `cb.onCancelOrder(o)`. jsdom tests: rows render, cancel fires with the
  exact order reference, empty state shows.

- [ ] **Step 5: Mount + wire.** `panel.ts`: call
  `renderOrdersSection(container, s, cb.orders)` between the net-income
  line and the Forces title (`PanelCallbacks` gains
  `orders: OrdersCallbacks`). `main.ts`:

```ts
orders: {
  onCancelOrder(o) {
    void builder.cancelOrder(o);
  },
  onOrderTap(o) {
    const meta = store.state.meta;
    if (!meta?.me) return;
    if (o.type === "move" || o.type === "disband_army") {
      const army = meta.me.armies.find((a) => a.id === o.armyId);
      if (army) { store.select({ kind: "army", id: army.id }); centerCameraOnHex(army.hex); }
    } else if (o.type === "garrison") {
      centerCameraOnHex(o.hex);
    } else if (o.type === "disband_garrison") {
      const g = meta.me.garrisons.find((g) => g.id === o.garrisonId);
      if (g) { store.select({ kind: "garrison", id: g.id }); centerCameraOnHex(g.hex); }
    } else {
      const capital = meta.empires.find((e) => e.id === meta.me!.empireId)?.capitalHex;
      if (capital !== undefined) centerCameraOnHex(capital);
    }
  }
},
```

- [ ] **Step 6: Retire the count line.** In `toolbar.ts`'s `render()`,
  the idle-state status text becomes `""` (keep "Sending…" and the
  failed/Retry banner — those are transport state, not queue display).
  Adjust the `toolbar.test.ts` case that asserts the "N orders locked in"
  text.

- [ ] **Step 7: CSS** for `.orders-list`, `.order-row`, `.order-state`,
  `.order-cancel`, `.orders-empty` in the existing panel style idiom.

- [ ] **Step 8: Client gate, screenshot pass** (drawer with 3 queued
  orders + one cancelled, and the empty state), **commit** on
  `r4-task-6-order-queue` (based on Task 5's branch).

---

### Task 7: Visual polish pass (screenshot sweep)

**Files:**
- Modify: whatever the sweep turns up (client only)

**Interfaces:** none — this task's deliverable is evidence plus fixes.

- [ ] **Step 1: Stand up the dev stack** (recipe in Global Constraints)
  with two accounts so both own and enemy forces exist.

- [ ] **Step 2: Sweep.** Playwright captures, desktop (1280×800) and
  mobile (390×844) viewports, near and far zoom where map-relevant:
  1. army selected / garrison selected (ring visibility over busy terrain);
  2. faint always-on routes with several armies moving;
  3. selected route: notches, destination marker, ETA label legibility;
  4. dashed queued-move ghost next to a solid executing route;
  5. garrison ghost square + recruit `+N` at the capital;
  6. Orders this tick: populated, after one cancel, and empty state;
  7. tick landing: ghosts vanish, queue empties, routes advance.

- [ ] **Step 3: Fix what looks wrong** (sizes, alphas, contrast, overlap
  with the ☰ column on mobile), TDD where logic changes, screenshot-only
  where it's pure styling numbers.

- [ ] **Step 4: Post before/after screenshots in the PR body, client
  gate, commit** on `r4-task-7-visual-polish` (based on Task 6's branch).

---

## Self-review notes (already applied)

- The cancel race (markSubmitted appending its snapshot regardless of a
  concurrent removal) is real and is why `cancelOrder` chains the removal
  onto `sendChain`; Task 6 Step 2's test pins it.
- `walkTicks` returning `null` (unloaded terrain) degrades every consumer
  gracefully: panel falls back to hex-count text, route layer draws the
  line without notches/ETA, order rows drop the tick estimate.
- `overlayPath`'s idle fallback removal (Task 4) is what retires the
  invisible-path bug for good; until Task 4 merges, the old behavior
  stands — no gap, since the route layer lands in the same task.
- Spec coverage: §1 selection → Task 2; §2 route layer → Tasks 1, 3, 4;
  §3 ghosts → Task 5; §4 orders list → Task 6; §5 server touch → Task 1;
  §6 screenshot mandate → per-task passes + Task 7.
