# MVP Battle Resolution & Tick Story Implementation Plan (Round 5)

> **For agentic workers:** this round runs through the GitHub agent
> workflow, not through an in-session executor. Follow
> `docs/superpowers/agent-protocol.md`: claim the issue, work the task
> below TDD, open a PR, wait for a reviewer verdict. Steps use checkbox
> (`- [ ]`) syntax for tracking.

**Goal:** Battles resolve — engaged opposing forces grind each other down
until one side dies and the existing passes hand the winner the ground —
and every tick tells its story in a narrative log a player can trace.

**Architecture:** A new `BattlePass` (after `MovementPass`, before
`EmissionPass`) with a disc-majority trespass gate and Lanchester-style
simultaneous attrition, all knobs in `Tuning`. `TickReport` grows a typed,
language-free event list that all passes feed; the server serializes it
as flat event DTOs inside the existing report JSON; a pure client module
(`ui/story.ts`) composes the viewing empire's events into second-person
prose that leads the Log tab. The sim stays dependency-free: sealed
events in `sim/`, serialization only in `server/`.

**Tech Stack:** Kotlin sim + Ktor 3.3.3 server (Postgres, Testcontainers),
TypeScript/PixiJS client (Vitest + jsdom, tests in `client/test/`).

**Spec:** `docs/superpowers/specs/2026-08-25-mvp-battle-resolution-design.md`
— read it before any task.

## Global Constraints

- TDD: the failing test comes first and you must watch it fail for the
  stated reason before implementing.
- Tuning lives **only** in `sim/src/main/kotlin/er/sim/Tuning.kt`; tests
  assert **behaviour under non-default tuning**, never a default's value.
- The sim stays deterministic and presentation-free: no prose, no
  formatting, no serialization annotations in `sim/`. Events are data.
- All battle math is integer math computed from a pre-battle snapshot and
  applied simultaneously; iteration in ascending force-id order.
- Server/sim gate after every server or sim change:
  `./gradlew :server:test :sim:test` (Docker required; Colima's
  `TESTCONTAINERS_RYUK_DISABLED=true` is already set in the build).
- Client gate after every client change:
  `cd client && npx vitest run && npx tsc --noEmit && npx vite build`.
- Screenshot pass for Task 6 (the only visually-changed surface).
- Branches: `r5-task-<n>-<slug>`, **stacked**: Task 1 bases on `main`,
  Task N+1 on Task N's branch. Task 5 additionally depends on round 4's
  #148 (`forceLabel` in `ui/orders.ts`) — see its header.
- Commits end with the repo's standard
  `Co-Authored-By: Claude …` + `Claude-Session: …` trailers.

## File structure

| File | Task | Responsibility |
|---|---|---|
| `sim/src/main/kotlin/er/sim/Tuning.kt` | 1 | Five battle knobs |
| `sim/src/main/kotlin/er/sim/pass/BattlePass.kt` | 1, 2 | **Create** — trespass/engagement (1), attrition + events + cull (2) |
| `sim/src/main/kotlin/er/sim/ReportEvent.kt` | 2, 3 | **Create** — sealed event types |
| `sim/src/main/kotlin/er/sim/TickReport.kt` | 2, 3 | `EmpireReport.events` + exchange counters |
| `sim/src/main/kotlin/er/sim/TickPipeline.kt` | 2, 3 | BattlePass insertion (2); order + territory events (3) |
| `sim/src/main/kotlin/er/sim/pass/{Movement,Income,Front,Emission,Capture}Pass.kt` | 3 | Event emission at existing mutation sites |
| `sim/src/test/kotlin/er/sim/pass/BattlePassTest.kt` | 1, 2 | **Create** |
| `sim/src/test/kotlin/er/sim/ReportEventsTest.kt` | 3 | **Create** — per-pass emission tests |
| `server/src/main/kotlin/er/server/TickScheduler.kt` | 4 | `EmpireReportDto.events` + sim→DTO mapping |
| `server/src/test/kotlin/er/server/TickSchedulerTest.kt` (or the file holding `tickCompletedJson` tests) | 4 | JSON shape test |
| `client/src/net.ts` | 5 | (no change — `perEmpire` stays `Record<string, unknown>`) |
| `client/src/ui/story.ts` | 5 | **Create** — event validation, bearings, narrative composition |
| `client/src/ui/report.ts` | 6 | Log tab: story leads, detail below |
| `client/src/ui/legend.ts` | 6 | "How it works" gains a battles entry |
| `client/test/story.test.ts` | 5 | **Create** |

---

### Task 1: Tuning knobs + the engagement model

**Files:**
- Modify: `sim/src/main/kotlin/er/sim/Tuning.kt`
- Create: `sim/src/main/kotlin/er/sim/pass/BattlePass.kt` (model only, no `run` yet)
- Test: `sim/src/test/kotlin/er/sim/pass/BattlePassTest.kt`

**Interfaces:**
- Produces (Task 2 consumes):

```kotlin
// Tuning.kt — after the existing movement/front fields, same style:
val battleContactRadius: Int = 3,       // forces this close to a trespassing enemy fight
val attritionDivisor: Int = 10,         // per-tick loss = enemy effective strength / divisor
val garrisonDefenseFactor: Int = 150,   // % — dug-in garrisons punch above their weight
val homeGroundFactor: Int = 125,        // % — majority-own disc, same test as trespass
val terrainBattleFactor: IntArray = IntArray(Terrain.COUNT) { 100 },  // % per terrain id

// BattlePass.kt
enum class ForceKind { ARMY, GARRISON }
data class Combatant(
    val kind: ForceKind, val id: Int, val empireId: Int, val hex: Int, val strength: Int
)
object BattlePass {
    /** Living forces of non-eliminated empires: armies (id asc) then garrisons (id asc). */
    fun combatants(s: WorldState): List<Combatant>
    /** Disc-majority: empire `x` owns strictly more of the 7-hex disc around `hex`
     *  than `own` does. Neutral hexes count for nobody; water hexes count for nobody. */
    fun trespassing(s: WorldState, hex: Int, own: Int, x: Int): Boolean
    /** Within battleContactRadius AND at least one side trespasses against the other. */
    fun engaged(s: WorldState, t: Tuning, a: Combatant, b: Combatant): Boolean
}
```

Note `IntArray` in a data-class default: `Tuning` is a data class, and
`terrainMoveCost` already set the precedent — follow how that field is
declared and copied.

- [ ] **Step 1: Failing trespass tests.** Read the existing
  `FrontPassTest.kt` world-builder helpers and construct worlds the same
  way. Cases (each its own test):
  - Border patrol: force's disc is 5 own / 2 enemy → `trespassing` false.
  - Dragged pocket: disc is 1 own (under its feet) / 6 enemy → true.
  - Exact tie 3/3 → false (strictly-more).
  - Neutral hexes counted for nobody: 1 own / 2 enemy / 4 neutral → true.
  - Map edge: a corner hex's disc is just its real neighbors.

- [ ] **Step 2: Run, watch them fail** (unresolved reference), implement
  `trespassing` with `Hexes.neighbors` and a straight count.

- [ ] **Step 3: Failing engagement tests.**
  - Two armies 2 hexes apart, both on own majority ground → not engaged
    (peaceful border).
  - Same distance, one in a dragged pocket inside the other's land →
    engaged (and symmetric: `engaged(a,b) == engaged(b,a)`).
  - Trespassing but `battleContactRadius + 1` apart → not engaged.
  - Same empire → never engaged.
  - Behaviour under non-default tuning: radius 1 vs radius 5 change the
    verdict for the same world.

- [ ] **Step 4: Implement `combatants` + `engaged`**, run
  `./gradlew :sim:test`, green.

- [ ] **Step 5: Commit** on `r5-task-1-engagement-model`.

---

### Task 2: Attrition resolution, battle events, pipeline insertion

**Files:**
- Modify: `sim/src/main/kotlin/er/sim/pass/BattlePass.kt` (add `run`),
  `sim/src/main/kotlin/er/sim/TickReport.kt`,
  `sim/src/main/kotlin/er/sim/TickPipeline.kt`
- Create: `sim/src/main/kotlin/er/sim/ReportEvent.kt`
- Test: `sim/src/test/kotlin/er/sim/pass/BattlePassTest.kt`

**Interfaces:**
- Consumes: Task 1's model.
- Produces (Tasks 3–5 consume):

```kotlin
// ReportEvent.kt — pure data, no annotations. Task 3 adds more subtypes.
sealed class ReportEvent {
    data class BattleTick(
        val kind: ForceKind, val forceId: Int, val lossTaken: Int, val strengthAfter: Int,
        val opponents: List<Opponent>
    ) : ReportEvent() {
        data class Opponent(
            val empireId: Int, val kind: ForceKind, val forceId: Int,
            /** That opponent's total battle loss this tick, and its strength after. */
            val lossInflicted: Int, val strengthAfter: Int
        )
    }
    data class ForceDestroyed(
        val empireId: Int,          // owner of the destroyed force
        val kind: ForceKind, val forceId: Int, val hex: Int,
        val byEmpireIds: List<Int>
    ) : ReportEvent()
}

// TickReport.kt — EmpireReport gains:
val events = mutableListOf<ReportEvent>()

// BattlePass gains:
fun run(s: WorldState, t: Tuning, r: TickReport)
```

- [ ] **Step 1: Failing formula tests** (all through `run` on small
  worlds; effective strength is not public API):
  - **Pacing:** 100 vs 100 engaged, defaults → both at 90 after one run.
  - **Asymmetry:** 200 vs 100 → 190 vs 80.
  - **Floor:** 5 vs 5, `attritionDivisor = 10` → both lose `max(1, 0)` = 1.
  - **Cap:** loss caps at current strength (no negative strengths).
  - **Simultaneity:** the 100 vs 100 case must not depend on order — the
    second force's loss is computed from the first's *pre-battle* 100.
  - **Garrison factor** (non-default: 200): a 50-garrison deals like 100.
  - **Home-ground factor** (non-default) and **terrain factor**
    (non-default array): each moves the number as specified; combined
    they multiply (integer division order: `strength × f1 / 100 × f2 / 100 × f3 / 100`,
    applied in that fixed order so tests are exact).
  - **Multi-force:** two armies engaging one → its incoming is the sum.

- [ ] **Step 2: Run, watch fail, implement `run`:**
  snapshot `combatants(s)`; for every unordered pair test `engaged`;
  accumulate `incoming[force] += effective(other)`; then per engaged
  force `loss = min(strength, max(1, incoming / t.attritionDivisor))`;
  apply to the real `Army`/`Garrison` objects; emit one `BattleTick` per
  engaged force into its empire's `events` (opponents = the forces it was
  engaged with, with their losses/after-strengths).

- [ ] **Step 3: Failing death tests.**
  - A force ground to 0 is **removed by BattlePass itself** (both lists).
    This is load-bearing, not tidiness: `EmissionPass` coerces emission
    strength to a minimum of 1, so a dead force left in place would still
    emit this tick — the spec's "a force destroyed this tick does not
    emit this tick" requires the cull here. `CapturePass`'s existing cull
    stays as the safety net for non-battle zeros.
  - `ForceDestroyed` lands in the dead force's own empire's events AND in
    each engaged opponent's empire's events (same instance data,
    `byEmpireIds` = the engaged enemy empires, ascending).

- [ ] **Step 4: Pipeline insertion + integration test.** In
  `TickPipeline.tick`, insert `BattlePass.run(s, t, r)` between
  `MovementPass.run` and `EmissionPass.run`. Integration test: 200-army
  invades a 100-army's land; tick repeatedly; assert the 100 dies within
  6 ticks, the 200 survives above 140, and afterwards (further ticks) the
  invader's owner-flips continue via the existing passes — "destroy the
  defenders and the passes hand you the ground".

- [ ] **Step 5: Determinism test:** same world, same seed, two runs →
  byte-identical snapshots and equal event lists.

- [ ] **Step 6: `./gradlew :sim:test :server:test` green, commit** on
  `r5-task-2-battle-pass`.

---

### Task 3: Typed events from the existing passes

**Files:**
- Modify: `sim/src/main/kotlin/er/sim/ReportEvent.kt`,
  `sim/src/main/kotlin/er/sim/TickReport.kt`,
  `sim/src/main/kotlin/er/sim/TickPipeline.kt`,
  `sim/src/main/kotlin/er/sim/pass/MovementPass.kt`,
  `sim/src/main/kotlin/er/sim/pass/IncomePass.kt`,
  `sim/src/main/kotlin/er/sim/pass/FrontPass.kt`,
  `sim/src/main/kotlin/er/sim/pass/EmissionPass.kt`,
  `sim/src/main/kotlin/er/sim/pass/CapturePass.kt`
- Test: `sim/src/test/kotlin/er/sim/ReportEventsTest.kt`

**Interfaces:**
- Produces (Tasks 4–5 consume) — new `ReportEvent` subtypes:

```kotlin
data class ArmyMoved(val armyId: Int, val fromHex: Int, val toHex: Int, val hexesRemaining: Int) : ReportEvent()
data class ForceLost(val kind: ForceKind, val forceId: Int, val hex: Int, val cause: String) : ReportEvent()  // cause: "bankruptcy" | "disband"
data class OrderApplied(val orderType: String, val strength: Int?, val hex: Int?, val forceId: Int?) : ReportEvent()
data class OrderRejected(val orderType: String, val reason: String) : ReportEvent()
data class TerritoryDelta(val gained: Int, val lost: Int) : ReportEvent()
data class TerritoryExchange(val empireId: Int, val takenFromThem: Int, val lostToThem: Int) : ReportEvent()
data class Economy(val income: Int, val upkeep: Int, val treasuryAfter: Int, val bankrupt: Boolean) : ReportEvent()
data class EmpireEliminated(val empireId: Int) : ReportEvent()
```

- `EmpireReport` gains two counters feeding the territory events:
  `val takenFrom = mutableMapOf<Int, Int>()`,
  `val lostTo = mutableMapOf<Int, Int>()`.

- [ ] **Step 1: Failing per-pass tests**, one per emitter, in
  `ReportEventsTest.kt` (small worlds per the existing pass-test style).
  The invariant every test pins: **no event without its change, no typed
  change without its event.**
  - `MovementPass`: army advances → one `ArmyMoved` with the true
    from/to/remaining; army with empty path → no event.
  - Order sites in `TickPipeline`: each successful apply emits
    `OrderApplied` (`orderType` = the wire name: `"move"`, `"recruit"`,
    `"reinforce"`, `"garrison"`, `"disband_army"`, `"disband_garrison"`);
    each rejection emits `OrderRejected` with the same reason string the
    existing note carries (notes stay — story renders leftovers).
  - `IncomePass`: one `Economy` per living empire; `bankrupt = true`
    exactly when the shrink branch ran.
  - `FrontPass` + `EmissionPass` flips: winner's `takenFrom[loser]++`,
    loser's `lostTo[winner]++` at every ownership flip (both passes'
    flip sites; EmissionPass's neutral-claim branch touches nobody's
    counters).
  - `TickPipeline` (after `CapturePass`): per empire, `TerritoryDelta`
    from the existing `hexesGained`/`hexesLost`, then one
    `TerritoryExchange` per opponent id (ascending) from the counters.
  - `CapturePass`: culled non-battle zeros emit `ForceLost(cause = "bankruptcy")`
    (battle dead were already removed by BattlePass); disband orders emit
    their `ForceLost(cause = "disband")` from the order site instead.
    An elimination emits `EmpireEliminated` into **every** living
    empire's events (and the eliminated one's).

- [ ] **Step 2: Implement site by site**, running the relevant test
  class after each pass. The pattern everywhere: compute the fact the
  pass already has in hand, `r.empire(id).events += …` — no pass grows
  new logic to *produce* facts for events.

- [ ] **Step 3: Full gate** `./gradlew :sim:test :server:test`, **commit**
  on `r5-task-3-report-events`.

---

### Task 4: Server — events on the wire

**Files:**
- Modify: `server/src/main/kotlin/er/server/TickScheduler.kt`
- Test: the existing test file covering `tickCompletedJson`

**Interfaces:**
- Consumes: the sealed `ReportEvent` family (Tasks 2–3).
- Produces — the wire contract Task 5 decodes (flat DTO, defensively
  parseable, no polymorphic serializer config):

```kotlin
@Serializable
data class ReportEventDto(
    val type: String,                 // "battle" | "force_destroyed" | "army_moved" | "force_lost" |
                                      // "order_applied" | "order_rejected" | "territory_delta" |
                                      // "territory_exchange" | "economy" | "empire_eliminated"
    val kind: String? = null,         // "army" | "garrison"
    val forceId: Int? = null,
    val empireId: Int? = null,
    val hex: Int? = null,
    val fromHex: Int? = null,
    val toHex: Int? = null,
    val hexesRemaining: Int? = null,
    val lossTaken: Int? = null,
    val strengthAfter: Int? = null,
    val opponents: List<OpponentDto>? = null,
    val byEmpireIds: List<Int>? = null,
    val cause: String? = null,
    val orderType: String? = null,
    val strength: Int? = null,
    val reason: String? = null,
    val gained: Int? = null,
    val lost: Int? = null,
    val takenFromThem: Int? = null,
    val lostToThem: Int? = null,
    val income: Int? = null,
    val upkeep: Int? = null,
    val treasuryAfter: Int? = null,
    val bankrupt: Boolean? = null,
)

@Serializable
data class OpponentDto(
    val empireId: Int, val kind: String, val forceId: Int,
    val lossInflicted: Int, val strengthAfter: Int,
)
```

  `EmpireReportDto` gains `val events: List<ReportEventDto>`, filled by an
  exhaustive `when (event)` mapper (compiler enforces coverage of the
  sealed family). Field names above are the client contract — the same
  "must not drift" rule `TickCompletedDto`'s docstring already states.

- [ ] **Step 1: Failing JSON test.** Build a `TickReport` whose empire 1
  has one `BattleTick` (with one opponent) and one `TerritoryDelta`;
  assert `tickCompletedJson` output contains
  `"events":[{"type":"battle",…,"opponents":[{"empireId":2,…}]},{"type":"territory_delta","gained":340,"lost":120}]`
  with exact field names, and that `null` fields are absent (the existing
  `Json` config's default-omission — verify and, if needed, set
  `encodeDefaults = false` for this encoder only).

- [ ] **Step 2: Implement the mapper**, run
  `./gradlew :server:test :sim:test`, green.

- [ ] **Step 3: Commit** on `r5-task-4-events-wire`.

---

### Task 5: `ui/story.ts` — the narrative renderer

> **Blocked by #148 (round 4 Task 6)** in addition to Task 4: reuses
> `forceLabel` from `client/src/ui/orders.ts`.

**Files:**
- Create: `client/src/ui/story.ts`
- Test: `client/test/story.test.ts`

**Interfaces:**
- Consumes: `ReportEventDto` wire shape (Task 4), `forceLabel` (#148),
  `TickEvent`/`Meta` (existing).
- Produces (Task 6 consumes):

```ts
// story.ts
/** Validated wire event — mirrors the server's flat ReportEventDto. */
export interface ReportEventEntry { type: string; [k: string]: unknown }
/** Octant bearing from `fromHex` to `toHex` ("north", "south-west", …),
 *  or "nearby" within `NEAR_RADIUS` (8) hexes. */
export function bearing(fromHex: number, toHex: number, width: number): string;
/** The viewing empire's tick, as ordered story paragraphs. Never throws on
 *  malformed events — unknown/invalid entries render via the notes fallback. */
export function tickStory(e: TickEvent, meta: Meta): string[];
```

- [ ] **Step 1: Failing bearing tests.** Straight north, straight east,
  the diagonals, and the `nearby` radius — computed from hex col/row
  (`hex % width`, `Math.floor(hex / width)`).

- [ ] **Step 2: Failing story tests — the spec's exact paragraphs.**
  Fixture: meta with own empire "you" (capital south of the battle),
  enemy "Redmark"; events exactly the spec's §4b data. Pin:

```ts
expect(tickStory(battleTickEvent, meta)).toEqual([
  "Tick 214.",
  "Your Army 2 fought Redmark's Garrison 1 north-east of your capital, taking 9 losses (now 88) and inflicting 14 (their garrison stands at 36). The battle continues.",
  "Your Army 1 marched 6 hexes north — 11 to go, about 2 more ticks.",
  "You took 340 hexes from Redmark and lost 120 to Redmark's push in the south. Net: +220 territory.",
  "Income 500 against upkeep 320 left the treasury at 1,840."
]);
```

  and the follow-up tick:

```ts
"Your Army 2 destroyed Redmark's Garrison 1 north-east of your capital, taking 4 losses (now 84). The area lies open."
```

  Plus the rules as their own tests: a `force_destroyed` for an enemy
  force renders in *your* story as a destruction you dealt (fixture from
  the opponent's perspective); every number in every paragraph equals the
  corresponding event field (no derived arithmetic except the labelled
  `Net:` sum); an event list that is empty or absent →
  `["Tick N.", "A quiet tick."]`; an unknown `type` falls through to the
  trailing notes list verbatim.

- [ ] **Step 3: Implement.** Validation helpers in the defensive style
  `report.ts` uses (`isEmpireReportEntry`); composition order: battles →
  destructions → movements → territory → economy → eliminations → notes.
  Labels: `forceLabel` against the empire's current id-sorted force list
  when the force still exists; bare noun ("their garrison", "your army")
  when it does not (destroyed forces are gone from `meta.forces`).
  Movement ETA ("about 2 more ticks") via the round-4 `walkTicks` when it
  returns non-null, omitted otherwise. `hexesRemaining` and the marched
  count come from the `army_moved` event, not from recomputation.

- [ ] **Step 4: Client gate, commit** on `r5-task-5-tick-story`.

---

### Task 6: Log tab leads with the story

**Files:**
- Modify: `client/src/ui/report.ts` (render story above the existing
  summary log), `client/src/ui/legend.ts` ("How it works" battles entry),
  `client/src/main.ts` (wiring, if the render call signature grows)
- Test: `client/test/ui.test.ts` (or the file covering `renderReport`),
  `client/test/legend.test.ts`

**Interfaces:**
- Consumes: `tickStory` (Task 5). Produces nothing further.

- [ ] **Step 1: Failing render test.** With a `lastReport` carrying
  battle events, the Log tab's DOM starts with a `div.tick-story`
  containing one `<p>` per `tickStory` paragraph, followed by the
  existing summary-log list unchanged. With `lastReport === null`, no
  `.tick-story` node.

- [ ] **Step 2: Implement** in `report.ts`'s render path; style
  `.tick-story` in `client/styles.css` (note: `client/styles.css`, not
  `public/` — round 4 PR #151 confirmed the real path) in the drawer's
  existing text idiom, story visually distinct from the detail list
  below.

- [ ] **Step 3: Failing legend test + entry.** "How it works" (see the
  `[["Garrisons", …]]` entries table in `legend.ts`) gains:
  `["Battles", "forces that cross into enemy land grind against defenders each tick — weaker sides die first, and losing your forces loses the area."]`.

- [ ] **Step 4: Client gate, screenshot pass** (Log tab with a battle
  story, desktop + mobile), **commit** on `r5-task-6-log-story`.

---

## Self-review notes (already applied)

- **BattlePass culls its own dead** — deviation-with-reason from the
  spec's "CapturePass already culls" line: EmissionPass's minimum-1
  emission would otherwise let a destroyed force emit on its death tick,
  violating the spec's own §3 requirement. CapturePass stays as the
  safety net; the spec's "no new cleanup machinery" intent holds (one
  `removeAll` line).
- Factor application order is fixed (`× f1 / 100 × f2 / 100 × f3 / 100`)
  so integer-division tests are exact rather than approximate.
- The wire DTO is flat (nullable fields + `type` tag) rather than
  polymorphic — defensively parseable client-side in the style
  `report.ts` already uses, no serializer configuration to drift.
- Story numbers come from events, never recomputed client-side (except
  the labelled `Net:` sum) — pinned by test, per the spec's "the story is
  a view of the report" rule.
- Spec coverage: §1 → Task 1; §2 → Tasks 1–2; §3 → Task 2; §4a → Tasks
  2–3; §4b → Task 5; §4c → Task 6; §5 → Task 4; §6 → the per-task tests
  and Task 6's screenshot pass.
