# Supply Implementation Plan (Round 12 — Phase 1b, round 3 of 3)

> **For agentic workers:** this round runs through the GitHub agent
> workflow, not through an in-session executor. Follow
> `docs/superpowers/agent-protocol.md`: claim the issue, work the task
> below TDD, open a PR, wait for a reviewer verdict. Steps use checkbox
> (`- [ ]`) syntax for tracking.

**Goal:** An army carries a stock of supplies that stays full while
connected land of its realm lies within reach, drains when it does not,
and starves the army once it is empty — so that a line home is something
an enemy, or the army's own haste, can cut.

**Architecture:** `Army` gains `stock` and `connected`. One new pass,
`ArmySupplyPass`, runs after every pass that moves land and before
`CapturePass`: it flood-fills each realm's connected land from its
capital, decides for every army whether such land lies within
`Tuning.supplyReach`, and moves the stock, shrinks the starving and
reports the changes. Nothing else reads or writes the stock except the
split and merge orders, which carry it, and the snapshot, which stores
it. The land rule that already carries the word supply
(`SupplyDecayPass`) is not touched.

**Tech Stack:** Kotlin, `sim/` (pure) and `server/` (Ktor, Postgres via
Testcontainers), JUnit 5 through `kotlin.test`.

**Spec:** `docs/superpowers/specs/2026-12-26-unit-types-and-supply-design.md`
— section 6 is this round; section 5.6 for what split and merge do to
the stock; section 9 for the events and for what is public; section 10
for what this round may do to existing tests; scripted wars 6 to 9 of
section 11 are this round's acceptance tests. Rulings D27 to D30 and
calls 5 to 8 of section 3 are the rules.

**Builds on:** `main` with round 11's Tasks 1 to 6, and round 11's
Task 7 (#28, PR #40), which was approved and waiting for Georg when this
plan was written. Tasks 1 and 2 here touch nothing that PR touches
and do not wait for it. Task 3 edits the files it edits and uses its
`countsByName`, and Tasks 4 and 5 stand on Task 3. Task 3 is **not
started until #28 is closed** — merged, not merely in review, whatever
the protocol's rule for an open blocker's PR says — and its branch
holds both Task 2 and the merge of #28: cut from `main` when both are
there. Task 3's issue says the same.

## Global Constraints

- TDD: failing test first, watched failing for the stated reason. A test
  that this plan says passes already is a guard, and says so.
- Gate after every change: `./gradlew :sim:test :server:test` (Docker
  required). CI runs the same gate, and the client's, on every PR; a PR
  merges only with CI green at its head. The reviewer still runs the
  gate independently.
- The starting values are the design's, copied exactly: a stock of
  **16** ticks, **4** back for each connected tick, a supply reach of
  **8** hexes, and a starving army loses `max(1, size / 10)` units a
  tick.
- **There is no switch that turns supply off** (design, call 10). A test
  that is not about supply may raise `Tuning.stockMax` far enough not to
  matter; that is the only way around the rule, and only in a test.
- **No expected value changes in an existing test**, with the
  exceptions this plan names in "Test edits". This plan was checked against a prototype
  of the pass: with the default values, no other sim or server test
  changes its result — round 11's scripted wars included. The wall's
  besieger stands one to three hexes beyond the reach for the whole of
  its twelve-tick siege and ends it with stock to spare: a war that
  drains and does not starve, left as it is. If a test does change its
  result, stop and say which on the issue — either the pass is wrong
  or this plan is.
- Integer-only and deterministic, as everywhere in `sim/`.
- **The supply pass writes events, never `notes`.** The frozen web
  client prints every note it does not recognise into the player's
  story and tags it as a refused order; an event of a type it does not
  know it leaves out.
- Garrisons have no stock and are not touched. Supplies cannot be
  captured. One stock per army, the same for every unit type.
- The land rule is unchanged: `SupplyDecayPass`, `supplyFreeRadius`,
  `decayPerTick` and every test of them stay as they are.
- `client/` is frozen: no file under it changes. Nothing under
  `deploy/` or `.github/` changes.
- Snapshot version **8**.
- Not in this round, by decision: the supply numbers in an API response
  and the supplied zone as map data (`/api/v1` is Phase 2's, design
  section 9); which events deserve a notification (Phase 2c); the
  steward's supply duty (Phase 1c).

## Review Focus

The ways this round is most likely to be wrong while its tests pass. Each
has its test in the task named.

1. **A field the snapshot does not store is lost every tick.** The
   server copies the world through `Snapshot.decode(Snapshot.encode(…))`
   on every tick (`TickScheduler`), and on its admin and provisioning
   paths. A stock that lived only in memory would be full again after
   each tick, in the server and nowhere else. The fields and version 8
   land in one task, with a server test that a tick keeps them (Task 1).
2. **A world saved before this round.** Every army loads with a full
   stock and as connected. On the first tick an army that is in fact cut
   off reports its cut once, and nothing else in the world reports
   anything (Tasks 1 and 3).
3. **One death, one cause.** An army starved to nothing is removed by
   the supply pass and reported lost to `starvation`; `CapturePass` must
   not report it a second time as lost to bankruptcy. An army bankrupted
   to nothing earlier in the same tick is not the supply pass's to touch
   and stays lost to `bankruptcy`. A realm whose last army starves with
   its capital gone is eliminated in that same tick (Task 3).
4. **A split or a merge must not invent a cut.** A detachment of a
   cut-off army is cut off too, at the parent's level, and reports no
   new cut; a merge weighs the two levels by size in `Long` and never
   reads the "full" marker as a number (Task 1).
5. **A realm with no capital on this map.** `Empire.NO_CAPITAL` is `-1`
   and an eliminated realm's capital hex may be anyone's. Neither may
   index the map or seed a flood fill (Task 2).
6. **Values at the edges of the tuning.** A stock of zero (an army
   starves on its first cut-off tick), a refill of zero, a reach of
   zero (the army must stand on connected land), any of the three at
   `Int.MAX_VALUE` (no sum may wrap), and a stock held above
   the maximum or below zero by an old or damaged snapshot (Tasks 1
   and 3).
7. **The frozen client meets what it does not know:** three new event
   types in a report and two new fields on an army. It must draw the map
   and tell the story as before (Task 5 checks the wire; the look is
   Georg's, Task 6).

## Choices this plan makes where the design is silent

The design leaves names and shapes to the builder (its section 12).
These go a step further: each is something a player could meet, and
the design does not rule on it. Georg can overturn any of them; the
round's closing issue lists them for him.

1. **A reinforce leaves the army's stock as it is.** Design 5.5 says
   only that reinforcing adds the counts. The other reading — the new
   units arrive full and the stock becomes the size-weighted average,
   as in a merge — differs for at most three ticks on a held capital,
   where the army refills four a tick anyway (100 at stock 0
   reinforced by 100 end the tick at 4 or at 12). It lasts on a
   capital the realm no longer holds, where a reinforce is still
   allowed: there the new units starve with the old.
2. **The stock an event reports is the stock after the tick**: 15 on
   the tick of a cut from full, 4 on the tick of a restoration from
   empty.
3. **A joined army keeps its own `connected`.** Both armies stand on one
   hex, so the next pass finds them the same either way; what the
   choice decides is whether that pass reports a cut, and it reports
   one exactly when the army that keeps its id had none reported.
4. **A stock outside `0..stockMax`** — from an old or damaged snapshot,
   or after a host lowers the maximum — is read as the nearest end.
5. **The four tuning values have floors** (`require`), so that a config
   cannot ask for a division by zero or a negative reach.
6. **An army from a snapshot older than version 8 loads as connected**
   (the design says only that its stock is full), so an army that is
   in fact cut off reports its cut on the first tick.
7. **An army that bankruptcy emptied earlier in the tick** is not the
   supply pass's: it stays lost to `bankruptcy`.
8. **The three events go to the army's own realm only.** The realm
   that cut the line sees it work through the public `connected`, not
   through an event of its own.
9. **`stock` and `connected` go onto today's `/world/meta` army shapes
   now**, as `counts` did in round 11; design section 9 lists them for
   `/api/v1`, which does not exist yet.

## File structure

| File | Change |
|---|---|
| `sim/src/main/kotlin/er/sim/Entities.kt` | `Army.stock`, `Army.connected`. |
| `sim/src/main/kotlin/er/sim/Tuning.kt` | The four supply values. |
| `sim/src/main/kotlin/er/sim/Snapshot.kt` | Version 8. |
| `sim/src/main/kotlin/er/sim/TickPipeline.kt` | Split and merge carry the stock; the pass in the tick. |
| `sim/src/main/kotlin/er/sim/pass/ArmySupplyPass.kt` | **New.** Connected land, the reach, the stock, starvation. |
| `sim/src/main/kotlin/er/sim/ReportEvent.kt` | Supply cut, supply restored, starving. |
| `server/src/main/kotlin/er/server/Config.kt`, `resources/application.conf` | Overrides for the four values. |
| `server/src/main/kotlin/er/server/TickScheduler.kt` | The three events on the wire. |
| `server/src/main/kotlin/er/server/WorldRoutes.kt` | `stock` and `connected` on the army shapes. |
| `sim/src/test/kotlin/er/sim/pass/ArmySupplyPassTest.kt`, `sim/src/test/kotlin/er/sim/SupplyWarsTest.kt`, `server/src/test/kotlin/er/server/SupplyStateTest.kt` | **New.** |

### Test edits

Every place an existing test's own lines change. No other expected
value changes anywhere.

| Where | Today | Becomes | Task |
|---|---|---|---|
| `SnapshotTest` | `the snapshot version is 7` | `the snapshot version is 8` | 1 |
| `ParityWarTest.war()` | `val t = Tuning()` | `val t = Tuning(stockMax = 1_000_000)` | 3 |
| `ParityWarTest`'s `Digest.reports` | folds `events.size` and every event | first drops the events of the three new types, then folds the size and the events as before | 3 |
| `ParityWarTest`'s `Digest.event` | a `when` over every event type | gains one branch for the three new types, which folds nothing | 3 |
| `TickSchedulerTest`, `every event type reaches the wire with a distinct type tag` | builds one event of each of 13 types and asserts their 13 tags | gains one event each of `SupplyCut`, `SupplyRestored` and `Starving`, and the tags `supply_cut`, `supply_restored`, `starving` | 3 |
| `SupplyStateTest` (new in Task 1) | the far army comes back with 5 and `false` | 4 and `false`: the tick took one | 3 |
| `UnitTypeWarsTest` | the wars hold unit counts as literals; `assertSpent`'s message is `realm 1` | counts from the cost column; the message names the war and the realm | 4 |
| `SoakTest`, both soaks | the loop asserts the tick budget | also asserts the two supply invariants of Task 4 after every tick | 4 |
| `SoakTest`, second soak | — | one more assertion: a recruit was applied | 4 |

Additions to existing test files — new cases beside the old — are not
listed; each task names its own.

`PARITY_DIGEST` and `PARITY_CHECKPOINTS` do not change: with a stock
that cannot run out in 200 ticks, and the events of this round left out
of the fold, the war is the war it was. That is the design's promise
that a world of infantry differs from before only by the supply rule,
kept under test.

---

### Task 1: The stock on the army, and snapshot version 8

Nothing reads the stock yet, so no world behaves differently after this
task. It comes first, and with the snapshot in it, because of Review
Focus 1.

**Files:**
- Modify: `Entities.kt`, `Tuning.kt`, `TickPipeline.kt`, `Snapshot.kt`,
  `server/…/Config.kt`, `server/…/resources/application.conf`
- Test: `ArmyOrdersTest.kt`, `SnapshotTest.kt`, `CrowdedWorldTest.kt`,
  `server/…/ConfigTest.kt`, and a new
  `server/src/test/kotlin/er/server/SupplyStateTest.kt`

**Interfaces:**
- Produces, on `Army`: `var stock: Int`, default `Army.FULL_STOCK`;
  `var connected: Boolean`, default `true`; `const val FULL_STOCK =
  Int.MAX_VALUE` in `Army`'s companion; and
  `fun stockLevel(t: Tuning): Int = stock.coerceIn(0, t.stockMax)`.
  Every constructor call that exists keeps compiling and builds a full,
  connected army. `FULL_STOCK` means full under whatever the tuning
  says: nothing does arithmetic on `stock` itself, only on
  `stockLevel(t)`.
- Produces, on `Tuning`: `supplyReach: Int = 8`, `stockMax: Int = 16`,
  `stockRefillPerTick: Int = 4`, `starvationShrinkDivisor: Int = 10`,
  placed before `supplyFreeRadius`, each with a comment that says it is
  the army's rule and not the land's. `init` requires `supplyReach >=
  0`, `stockMax >= 0`, `stockRefillPerTick >= 0` and
  `starvationShrinkDivisor >= 1`, each with a message naming the field.
- Produces, in config: `er.tuning.supplyReach`, `.stockMax`,
  `.stockRefillPerTick`, `.starvationShrinkDivisor`, read as the other
  `int(...)` keys are.
- Produces: `Snapshot.VERSION == 8`. A version 8 army record is `id`,
  `empireId`, `hex`, the type count and the counts as in version 7, then
  `stock` (`Int`) and `connected` (`Boolean`), then the path. Nothing
  else in the layout changes. Versions 1 to 7 give every army
  `FULL_STOCK` and `connected = true`. `stock` is stored as it is,
  `FULL_STOCK` included.
- Changes: a **split** gives the new army the parent's `stock` and
  `connected`, copied as they are. A **merge** sets the joined army's
  `stock` to `(a × sizeA + b × sizeB) / (sizeA + sizeB)`, where `a` and
  `b` are the two armies' `stockLevel(t)` and the sizes are those before
  the counts are added, computed in `Long` and rounded down; the joined
  army keeps its own `connected`. (The result is a number in
  `0..stockMax` even when both armies were at `FULL_STOCK`.) A
  **reinforce** leaves the army's stock as it is — this plan's choice,
  see "Choices". A **recruit** is a new army and therefore full.
  `applyMergeArmies` takes the tuning for this.

- [x] **Step 1: Write the failing tests.** Before touching the encoder,
  copy its current body into `SnapshotTest` as `encodeV7`, beside
  `encodeV1`…`encodeV6`; it writes the literal `7`.

```kotlin
// ArmyOrdersTest
/** A tick under this leaves the stock of an army at home as the order left it (see below). */
private val still = t.copy(stockRefillPerTick = 0)

@Test fun `a recruit starts with a full stock, connected`() {
    val s = world()
    TickPipeline.tick(s, listOf(RecruitArmy(1, 100)), t)
    val a = s.armies.single()
    assertEquals(t.stockMax, a.stockLevel(t)); assertTrue(a.connected)
}
@Test fun `both halves of a split have the parent's stock and its connection`() {
    val s = world(); val parent = s.addArmy(UnitTypes.counts(infantry = 100)).also { it.stock = 5; it.connected = false }
    val r = TickPipeline.tick(s, listOf(SplitArmy(1, parent.id, UnitTypes.counts(infantry = 40).toList())), still)
    val detached = s.armies.first { it.id == r.applied().single().otherForceId }
    assertEquals(listOf(5, 5), listOf(parent.stock, detached.stock))
    assertEquals(parent.connected, detached.connected)
}
@Test fun `a merge weighs the two stocks by size and rounds down`() {
    val s = world()
    val into = s.addArmy(UnitTypes.counts(infantry = 100)).also { it.stock = 4 }
    val joining = s.addArmy(UnitTypes.counts(cavalry = 50)).also { it.stock = 9; it.connected = false }
    TickPipeline.tick(s, listOf(MergeArmies(1, joining.id, into.id)), still)
    assertEquals(5, into.stock)          // (4 × 100 + 9 × 50) / 150 = 5.67
    assertTrue(into.connected)           // the joined army keeps its own
}
```

  Also in `ArmyOrdersTest`:
  - a merge of a full army of 100 (never ticked: `stock ==
    Army.FULL_STOCK`) into an army of 100 at stock 0 gives 8, not a
    number near `Int.MAX_VALUE` and not an overflow;
  - a merge of two armies of 1,500,000,000 and 600,000,000 at stocks 16
    and 1 under the upkeep-free tuning gives 11 (`Long` arithmetic:
    `(16 × 1,500,000,000 + 1 × 600,000,000) / 2,100,000,000`);
  - a reinforce of an army at stock 3 leaves it at 3 (a guard: it
    passes as soon as it compiles, as the recruit case does).

  These armies stand on the capital of the fully owned 20×20 world,
  where from Task 3 on the pass refills a stock and restores a
  connection in the same tick. So that the cases need no edit then,
  every one of them but the recruit runs its tick with
  `t.copy(stockRefillPerTick = 0)` (the upkeep-free tuning likewise),
  under which a tick leaves the stock of an army at home as the order
  left it; and the split asserts the connection as
  `assertEquals(parent.connected, detached.connected)`, which pins the
  copy now and holds once the pass has set both. A comment says so.

  In `SnapshotTest`:

```kotlin
@Test fun `a v8 snapshot round-trips an army's stock and connection`() {
    val s = sample().also {
        it.armies += Army(90, 1, 3, UnitTypes.counts(60, 30, 10), ArrayDeque(listOf(4, 5))).also { a -> a.stock = 5; a.connected = false }
        it.armies += Army(91, 1, 3, 100)
    }
    val back = Snapshot.decode(Snapshot.encode(s))
    val a = back.armies.first { it.id == 90 }; val b = back.armies.first { it.id == 91 }
    assertEquals(5, a.stock); assertEquals(false, a.connected); assertEquals(listOf(4, 5), a.path.toList())
    assertEquals(Army.FULL_STOCK, b.stock); assertEquals(true, b.connected)
}
@Test fun `a v7 snapshot decodes with every army full and connected`() {
    val s = sample().also { it.armies += Army(90, 1, 3, UnitTypes.counts(60, 30, 10), ArrayDeque(listOf(4, 5))) }
    val a = Snapshot.decode(encodeV7(s)).armies.first { it.id == 90 }
    assertEquals(Army.FULL_STOCK, a.stock); assertEquals(true, a.connected)
    assertContentEquals(intArrayOf(60, 30, 10), a.counts); assertEquals(listOf(4, 5), a.path.toList())
}
@Test fun `the snapshot version is 8`() = assertEquals(8, Snapshot.VERSION)
```

  Also: a garrison and a second army that follow an army with a stock
  of 5 decode intact (a misread record length cannot pass); and
  `encode → decode → encode` of a world with stocks 0, 5, 16 and
  `FULL_STOCK` is byte-identical.

  In `CrowdedWorldTest`, a new case beside round 11's mid-way war:
  the same war under `Tuning(stockRefillPerTick = 0)`, with one army
  of each realm set to stock 3 before the first tick, saved and loaded
  mid-way, ends as the unbroken war does, every army's `stock` and
  `connected` included. (Every army there stands on its own capital;
  without the zero refill, Task 3's pass would fill every stock before
  the save and the case would prove nothing.)

  In `ConfigTest`: each of the four keys moves its field and no other.
  In `CompositionTest`, beside the type table's `require` cases: a
  `Tuning` with `starvationShrinkDivisor = 0`, or with any of the
  other three negative, is refused with a message naming the field.

  In the new `SupplyStateTest`, set up as `TickSchedulerTest` sets up
  a stored world and a scheduler (a file of its own, so that it meets
  no other open change to that class): an army moved by hand to a land
  hex at least 30 hexes from every hex its realm owns, and given
  `stock = 5` and `connected = false`, comes back with 5 and `false`
  from the repository's latest stored snapshot, decoded, after one
  real tick. (Review Focus 1. From
  Task 3 the pass moves the stock in that tick; Task 3 changes this
  one expectation to what the pass leaves, 4 and `false`, and says
  so.)

- [x] **Step 2: Run them.** Expected: none compiles (`stock`,
  `connected`, `stockLevel`, the tuning fields); with the fields in and
  nothing else, the split and merge cases fail on their numbers, the v8
  round trip fails with the stock back at `FULL_STOCK`, the version
  test fails `expected 8`, and the server test fails with the stock
  reset. The v7 test passes as soon as it compiles and must keep
  passing.
- [x] **Step 3: Implement** the fields, the tuning values and their
  `require`s, the config keys (with a comment line each in
  `application.conf`'s `tuning` block, as the unit type keys have),
  split and merge, and version 8 in `encode` and `decode`.
- [x] **Step 4: Run the gate.** Expected: all green, `ParityWarTest`
  untouched and the version 1 to 7 tests included.
- [x] **Step 5: Commit** — `feat(sim): a supply stock on every army, snapshot v8`.

Once this task is on `main`, the first tick a world runs is saved as
version 8, and a build from before this task refuses to load it. There
is no rolling back past this task without restoring a database backup.
The PR description says so.

### Task 2: Connected land, and the reach

Two pure functions and their tests. Nothing calls them from the tick
yet.

**Files:**
- Create: `sim/src/main/kotlin/er/sim/pass/ArmySupplyPass.kt`,
  `sim/src/test/kotlin/er/sim/pass/ArmySupplyPassTest.kt`

**Interfaces:**
- Produces, in `object ArmySupplyPass`:
  - `fun connectedLand(s: WorldState): BooleanArray` — one entry per
    hex, true when the hex is **connected land of the realm that owns
    it**: a chain of neighbouring hexes, all that realm's, joins it to
    that realm's capital, and the realm holds its capital hex. One walk
    for the whole world: seed every capital whose realm is not
    eliminated, whose `capitalHex` is on the map and is owned by that
    realm; from a hex, step to each neighbour with the same owner. A
    hex has one owner, so the realms' walks never meet. **Capitals are
    the only seeds** (D27): unlike the land rule's walk in
    `SupplyDecayPass`, a garrison seeds nothing. Water is never owned,
    so the walk needs no terrain check.
  - `fun withinReach(s: WorldState, land: BooleanArray, empireId: Int,
    hex: Int, reach: Int): Boolean` — true when some hex `h` with
    `land[h]` and `s.owner[h] == empireId` lies at
    `Hexes.distance(hex, h, s.width) <= reach`. Plain hex distance:
    what lies between does not matter. Scan the bounding box of the
    reach, clamped to the map without `Int` overflow: a reach of
    `Int.MAX_VALUE` is legal.

- [x] **Step 1: Write the failing tests** in `ArmySupplyPassTest`, on a
  hand-built 20×9 plains world with realm 1's capital at `(1, 4)` and
  realm 2's at `(18, 4)`:
  - realm 1 owns columns 0 to 5 and a patch at columns 8 to 9: columns
    0 to 5 are connected, the patch is not, and no unowned hex is;
  - the patch with a garrison of realm 1's standing on it is still not
    connected: the capital is the only source;
  - the patch joined to the rest through a hex of realm 2, or through
    an unowned hex, is still not connected; joined through one hex of
    realm 1's, it is;
  - a column of water, unowned as water always is, between two parts
    of realm 1's land leaves the far part unconnected; a column of mountains that realm 1 owns, and
    a river along a column's edges (`Hexes.setEdge(…, Hexes.EDGE_RIVER)`),
    do not;
  - realm 1's capital hex owned by realm 2, or by nobody: none of realm
    1's land is connected, and realm 2's is unaffected;
  - each realm's land is connected to its own capital only: realm 2's
    hexes are true through realm 2's capital, and a hex of realm 1's
    that touches only realm 2's connected land is false;
  - an eliminated realm that still owns hexes (set by hand), and a
    realm whose `capitalHex` is `Empire.NO_CAPITAL`, have no connected
    land, and the call does not throw;
  - `withinReach`: with realm 1's connected land ending at column 5 on
    row 4, a hex at column 13 is within a reach of 8 and one at column
    14 is not; a reach of 0 is true only on connected land itself;
    realm 2's connected land within reach does not count for realm 1;
    own land that is not connected does not count; with a column of
    water, or of realm 2's land, between the hex and realm 1's
    connected land the answer is the same as without; a hex in a
    corner of the map with a reach larger than the map, and with a
    reach of `Int.MAX_VALUE`, does not throw and is true wherever
    realm 1 has connected land at all.
- [x] **Step 2: Run them** —
  `./gradlew :sim:test --tests '*ArmySupplyPassTest*'`. Expected: none
  compiles.
- [x] **Step 3: Implement the two functions.**
- [x] **Step 4: Run the gate.** Expected: all green.
- [x] **Step 5: Commit** — `feat(sim): a realm's connected land, and an army's reach to it`.

### Task 3: The supply pass

**Files:**
- Modify: `ArmySupplyPass.kt`, `ReportEvent.kt`, `TickPipeline.kt`,
  `server/…/TickScheduler.kt`
- Test: `ArmySupplyPassTest.kt`, `TickPipelineTest.kt`,
  `ReportEventsTest.kt`, `ParityWarTest.kt`,
  `server/…/TickSchedulerTest.kt`, `server/…/SupplyStateTest.kt`

**Interfaces:**
- Consumes: Task 1's fields and tuning, Task 2's two functions,
  `Army.lose(units): IntArray`.
- Produces, in `ReportEvent`:

```kotlin
/** An army went from connected to cut off this tick; [stock] is what it has left after the tick. */
data class SupplyCut(val armyId: Int, val hex: Int, val stock: Int) : ReportEvent()
/** An army went from cut off to connected this tick; [stock] is what it has after the tick's refill. */
data class SupplyRestored(val armyId: Int, val hex: Int, val stock: Int) : ReportEvent()
/** An army cut off with nothing left lost [loss] units this tick. */
data class Starving(
    val armyId: Int, val hex: Int, val loss: Int, val lossByType: List<Int>,
    val sizeAfter: Int, val countsAfter: List<Int>,
) : ReportEvent()
```

  and `ForceLost(ForceKind.ARMY, …, cause = "starvation")`. All four go
  to the report of the army's own realm.
- Produces: `ArmySupplyPass.run(s: WorldState, t: Tuning, r: TickReport)`,
  called in `TickPipeline.tick` after `SupplyDecayPass.run` and before
  `CapturePass.run`. For each army in the order of `s.armies`, skipping
  any whose size is 0 (bankruptcy's, and `CapturePass`'s to report):
  1. `level = army.stockLevel(t)`;
     `now = withinReach(s, land, army.empireId, army.hex, t.supplyReach)`.
  2. Connected: `stock = level + min(t.stockRefillPerTick, t.stockMax −
     level)` — written so, not as a sum capped afterwards, which
     overflows when a test sets either value to `Int.MAX_VALUE`; if the
     army was not connected, `SupplyRestored` with the new stock.
  3. Cut off with `level > 0`: `stock = level − 1`.
  4. Cut off with `level == 0`: `stock = 0`, and the army loses
     `max(1, size / t.starvationShrinkDivisor)` units through
     `Army.lose` — `Starving` with what `lose` returned. If its size is
     now 0: `ForceLost` with cause `starvation`, and the army is
     removed from `s.armies` by this pass, after the loop.
  5. In either cut-off case, if the army was connected: `SupplyCut`
     with the new stock, before any `Starving`.
  6. `army.connected = now`.

  `land` is `connectedLand(s)`, computed once per tick. An army whose
  realm is eliminated or unknown has no connected land and is cut off
  like any other, and reports as any other does; the pass does not
  throw.
- Produces, on the wire: `ReportEventDto` gains `stock: Int? = null`,
  and three types. `supply_cut` and `supply_restored` carry `forceId`
  (the army), `hex` and `stock`. `starving` carries `forceId`, `hex`,
  `lossTaken` (the loss), `strengthAfter` (the size left), and
  `lossByType` and `countsAfter` by unit type name through
  `countsByName`, as a battle event does. A `force_lost` with cause
  `starvation` needs no change: `cause` is a string on the wire.

- [x] **Step 1: Write the failing tests.** In `ArmySupplyPassTest`,
  calling `ArmySupplyPass.run` on a 40×9 plains world where realm 1
  holds its capital at `(1, 4)` and columns 0 to 5 at control 255, an
  army "at home"
  stands at `(3, 4)` and an army "far" at `(30, 4)`:

  | The army | Before | After `run` |
  |---|---|---|
  | at home, never ticked | `FULL_STOCK`, connected | 16, connected, no event |
  | at home | 5, connected | 9, no event |
  | at home | 14, connected | 16, no event |
  | at home | 0, not connected | 4, connected, `SupplyRestored(stock = 4)`, size unchanged |
  | far, never ticked | `FULL_STOCK`, connected | 15, not connected, `SupplyCut(stock = 15)` |
  | far | 15, not connected | 14, no event |
  | far | 1, not connected | 0, size unchanged, no event |
  | far, 100 infantry | 0, not connected | 0, 90 left, `Starving(loss = 10, lossByType = [10, 0, 0], sizeAfter = 90, countsAfter = [90, 0, 0])` |
  | far, 60 infantry, 30 cavalry, 10 siege | 0, not connected | `Starving(loss = 10, lossByType = [6, 3, 1], sizeAfter = 90, countsAfter = [54, 27, 9])` |
  | far, 9 infantry | 0, not connected | 8 left, `loss = 1` |
  | far, 1 infantry | 0, not connected | `Starving(loss = 1, sizeAfter = 0, …)` then `ForceLost(ARMY, id, hex, "starvation")`, and the army is gone from `s.armies` |
  | far, 100 infantry | 0, **connected** | `SupplyCut(stock = 0)` then `Starving(loss = 10, …)` |
  | far | 40, not connected (a stock above the maximum) | 15 |
  | far, 100 infantry | −3, not connected (a damaged snapshot) | 0, 90 left |
  | far, size 0 (`UnitTypes.counts()`) | 16, connected | untouched: 16, connected, no event, still in `s.armies` |

  Also there, for the edges of the tuning: with
  `Tuning(stockMax = Int.MAX_VALUE)` an army at home, run three times,
  holds `Int.MAX_VALUE` each time, and a far one, run once from
  `FULL_STOCK`, holds `Int.MAX_VALUE − 1`; with
  `Tuning(stockRefillPerTick = Int.MAX_VALUE)` an army at home at stock
  0 holds 16; with `Tuning(supplyReach = Int.MAX_VALUE)` the far army
  is connected. And for D27: a far army of realm 1 standing on a
  garrison of its own, on land of its own that no chain joins to the
  capital, is cut off. And: a far army whose realm is marked
  eliminated is cut off, and the run does not throw.

  Guards among these, which pass with an empty `run` and say so: the
  table's last row; the army at home at `Int.MAX_VALUE`; and, below,
  the army at home that stays at 5, the garrison, and the connected
  half of each pair when its army is built never ticked — build those
  two at stock 5 and not connected, so that they fail first.

  Also there: at eight hexes from column 5 (`(13, 4)`) an army is
  connected, at nine it is cut off; with `Tuning(supplyReach = 0)` an
  army at `(6, 4)` is cut off and one at `(5, 4)` is not; with
  `Tuning(stockMax = 0)` a far army of 100 loses 10 on its first
  cut-off tick; with `Tuning(stockRefillPerTick = 0)` an army at home
  at stock 5 stays at 5; a garrison far from home is untouched and
  reports nothing; a far army of realm 1 that stands on land of its own
  that is not connected is cut off; and the two armies of one run
  report in the order of `s.armies`.

  In `TickPipelineTest`, through whole ticks:
  - **the pass reads land as this tick leaves it:** an 80×5 plains
    world, realm 1 alone with its capital at `(1, 2)`, columns 0 to 60
    its own at control 255 except column 45 at control 1, and 100
    infantry at `(58, 2)`. Column 45 is 44 steps from the capital,
    beyond `supplyFreeRadius`, so the land rule takes it on the first
    tick; that tick's report holds the army's `SupplyCut`, not the
    next tick's;
  - **one death, one cause:** the 40×9 world of `ArmySupplyPassTest`
    with a treasury of 100; a far army of 1 at stock 0 leaves exactly
    one `ForceLost` in the tick's report, with cause `starvation`;
  - **bankruptcy and starvation both apply:** a 40×9 plains world;
    realm 1 owns its capital hex `(1, 4)` and nothing else, so its
    income is 0, and its treasury is 0; its army of 100 at `(30, 4)`,
    at stock 0 and not connected, ends the tick at 81 (`IncomePass`
    takes 10, the supply pass 9 of the 90);
  - **an army bankrupted to nothing is bankruptcy's** (a guard: it
    passes before the pass exists): the same world with an army of 1
    in place of the 100 — reported lost once, with cause `bankruptcy`,
    and no `Starving`;
  - **the last army:** a 40×9 plains world; realm 1 has a treasury of
    100 and its capital hex `(1, 4)` is unowned; its only army, of 1
    at stock 0 and not connected, stands at `(38, 4)`, out of reach of
    that hex for its own claim (within eight it would retake the
    capital and be restored): the tick's report holds the `Starving`,
    the `ForceLost` and the realm's `EmpireEliminated`;
  - **a world from before the round:** the 40×9 world of
    `ArmySupplyPassTest`, treasury 100, with one army of 100 at home
    and one of 100 far, both as a version 7 snapshot leaves them
    (`FULL_STOCK`, connected), reports one `SupplyCut` for the far
    army on its first tick and no supply event for the other;
  - **a detachment of a cut-off army reports no new cut:** there too, a
    far army of 100 at stock 7, not connected, split 60 and 40: after the tick
    both are at 6, not connected, and the report holds no `SupplyCut`.

  In `ReportEventsTest`, beside its existing cases for the other
  events: the three new events appear in the realm's own report and in
  no other realm's.

  In `ParityWarTest`: the edits of "Test edits", and nothing else.

  In the server: `SupplyStateTest`'s army now comes back with 4 and
  `false`, and its comment says the tick took one; the report-event
  tests gain one case per new wire type, each asserting the exact set
  of keys on the wire; and the test that no two events share a `type`
  tag covers them. No other server test changes: no existing event
  gains a key, so the exact-key tests of round 11's Task 7 stand as
  they are, and a report stored before this round, which has no
  `stock`, is served as it was.

- [x] **Step 2: Run them.** Expected: none compiles (`run`, the three
  events). Declaring the events forces two things before anything
  compiles again, because both are a `when` over every event type:
  the new branch in `ParityWarTest`'s `Digest.event`, and the three
  mappings in `TickScheduler`. With those in and an empty `run`, the
  rows of the table fail on their stock or their events — the guards
  named above excepted — and the `TickPipelineTest` cases likewise.
  `ParityWarTest` passes until the pass is in the tick, and fails from
  then until its other two edits are made (the `stockMax`, and the
  filter in `Digest.reports`); each of the two is needed on its own:
  watch it fail with only one.
- [x] **Step 3: Implement `run`,** put it in the tick with a comment
  that says why there — after every pass that moves land, before the
  pass that removes the dead and eliminates realms (design 6.2) — and
  map the three events in `TickScheduler`.
- [x] **Step 4: Run the gate.** Expected: all green, with
  `PARITY_DIGEST` and `PARITY_CHECKPOINTS` as they were. If any test
  outside this task's list changes its result, stop and name it on the
  issue (Global Constraints).
- [x] **Step 5: Commit** — `feat(sim): armies live on a supply stock — cut off, they drain and starve`.

What this does to a world that is already running, in the words the PR
description uses: on the first tick, every army more than eight hexes
from land that connects to its capital reports a cut; from the
seventeenth tick on — two days at eight ticks a day — each of them
still out there loses a tenth a tick; and a realm that has lost its
capital and lives on in its armies loses them by size — an army of 10
on the 26th tick from the cut, of 100 on the 52nd, of 1,000 on the
75th, of 10,000 on the 97th. That is the design's section 6.3, not a side effect. The
frozen web client tells its player none of it: it reads no event of
this round and no `force_lost`, so an army starved away just leaves the
roster, and on a tick with both a battle and a starvation its story's
"now 95" is the size after the battle, not after the tick.

### Task 4: The scripted wars of supply

The rules of this round, pinned as the design's section 11 asks: small
fixed maps, fixed orders, assertions about orderings and outcomes, each
war run twice and required to be the same war. Every map is plains,
and every realm not given a treasury has 5,000.
Where a war names a number of ticks it reads it from the tuning
(`t.stockMax`), so the starting values can move without rewriting it.
The setups below were played against a prototype of Task 3's pass
before this plan was written; the ticks in brackets are what it gave
and are there to recognise a war gone wrong, not to assert.

**Files:**
- Create: `sim/src/test/kotlin/er/sim/SupplyWarsTest.kt`
- Modify: `sim/src/test/kotlin/er/sim/SoakTest.kt`,
  `UnitTypeWarsTest.kt`, `ArmyOrdersTest.kt`

**Interfaces:**
- Consumes: default `Tuning()`, the orders, the events of Task 3.

- [x] **Step 1: Write the wars.** One test each.
  - **The cut** (war 6). An 80×9 map. Realm 1: capital `(3, 4)` with a
    garrison of 200 on it, columns 0 to 10 at control 255, columns 11
    to 30 at control 20 — the thinly held line — a treasury of 8,000,
    and the besieger, 300 infantry, at `(40, 4)`. Realm 2: capital
    `(76, 4)`, columns 60 to 79 at control 255, and the raider, 200
    cavalry, at `(62, 0)`. On tick 3 the raider is ordered along row 0
    to column 22 and down to `(22, 4)`, which it reaches that tick. On
    tick 25 realm 1 recruits 400 infantry, and on tick 26 orders them
    along row 4 to `(19, 4)`. Asserted:
    - the besieger is connected until the raid lands, and reports
      `SupplyCut` on the tick it does [3];
    - it reports no `Starving` and keeps its 300 for the next
      `t.stockMax − 1` ticks, its stock falling by one a tick to 0;
      its first `Starving` is exactly `t.stockMax` ticks after the cut
      [19], and it is smaller every tick from then until the relief;
    - the raider, deep in land that is not its own, is cut off too:
      its stock falls from the tick it arrives, and it is starving
      before the relief comes;
    - after the relief marches, the besieger reports `SupplyRestored`
      [27]; from that tick it loses no more units, and its stock rises
      by `t.stockRefillPerTick` a tick to `t.stockMax` [30].
  - **The front** (war 7, first half; D29). An 80×9 map: realm 1 holds
    columns 0 to 30 and realm 2 columns 31 to 79, both at control 255;
    capitals at `(3, 4)` and `(76, 4)`; a garrison of 100 of realm 2 at
    `(72, 4)`. Played twice for 25 ticks with one army of 100 infantry
    of realm 1 standing still: at `(36, 4)`, six hexes inside the
    enemy's land, it is connected on every tick, reports no supply
    event and keeps a full stock; at `(55, 4)` it reports `SupplyCut`
    on tick 1, is never connected, and is starving from tick
    `t.stockMax + 1`.
  - **The sprint** (war 7, second half; D30). A 120×9 map, realm 1
    alone: capital `(3, 4)`, columns 0 to 20 at control 255, and 100
    infantry at `(10, 4)`, ordered east along row 4 each tick. At 30
    hexes a tick, for three ticks, it reports `SupplyCut` on tick 1
    and is cut off on each of the three. At 20 hexes a tick — twice
    the control radius of 100 infantry, the design's own example in
    6.4, computed in the test as `EmissionPass.run` computes it
    (`min(Composition.radiusCap(…), t.emissionRadiusBase +
    Composition.reach(…) / t.emissionStrengthDivisor)`) and not
    written as 20 —
    it is connected at the end of each of its five ticks of marching
    and reports no cut in them. Nobody else is on the map in either
    run. (The pace is the design's example and nothing more is
    asserted around it: at 21 a tick the discs still touch and the
    chain holds for three ticks; at 22 the army is cut on tick 1.)
  - **The long line** (war 8). A 120×9 map, realm 1 alone: capital
    `(3, 4)`, columns 0 to 43 at control 255, columns 44 to 110 at
    control 30, and 100 infantry standing at `(100, 4)`. Without a
    garrison the army reports `SupplyCut` within 15 ticks [10], with
    no other realm on the map: decay alone broke the line. With a
    garrison of 50 at `(70, 4)` and everything else the same, 40 ticks
    pass with the army connected on every one.
  - **The fallen capital** (war 9). An 80×9 map. Realm 1: capital
    `(22, 4)`, columns 20 to 60 at control 20, a treasury of 5,000, no
    garrison, and one army standing at `(58, 4)`. Realm 2: capital
    `(3, 4)`, columns 0 to 10 at control 255, and 300 infantry on it,
    ordered on tick 3 along row 4 to `(21, 4)`, beside realm 1's
    capital. Asserted, with the field army at 100 infantry and again at
    1,000: it is connected on every tick until realm 1's capital hex
    changes owner [3]; it reports `SupplyCut` on that tick; it is lost
    with cause `starvation`, and realm 1 is eliminated in the same
    tick's report [54 and 77]; each run goes on until the field army
    is lost, and fails if it is not within 200 ticks; and counting the
    tick of the cut as the first, that is the tick the tuning gives — `t.stockMax` plus the
    number of steps `size −= max(1, size / t.starvationShrinkDivisor)`
    takes to reach zero, computed in the test: the 52nd for 100 and
    the 75th for 1,000 at the starting values, the design's own
    figures (6.3), noted in a comment.
  - `SoakTest`: each soak's loop also asserts, after every tick, that
    every army's `stock` is within `0..t.stockMax`, and that every
    `Starving` event in the tick's reports names an army that is now
    gone or is not connected with a stock of 0. The tick budgets stay
    as they are.
  - Three small things round 11's review of the wars left, all
    test-only and all guards (each passes already): in
    `UnitTypeWarsTest`, the wars take their unit counts from the cost
    column (`treasury / t.unitTypes[…].cost`) where they hold literals
    today, and `assertSpent` says in its message which war and which
    realm; in `ArmyOrdersTest`, two cases pin the order of a
    reinforce's refusals — `army not found or not owned` before
    `army not at capital`, and `army not at capital` before
    `amount must be positive` — each with an order that has both
    faults; in `SoakTest`'s second soak, one assertion that at least
    one recruit was applied.
- [x] **Step 2: Run them** —
  `./gradlew :sim:test --tests '*SupplyWarsTest*' --tests '*SoakTest*'`.
  Expected: green. These pin rules Tasks 1 to 3 built; a war that
  cannot be made to pass with the default values is not fixed by
  moving a number or a hex until it does. Stop, and say so on the
  issue with the ticks the war produced.
- [x] **Step 3: Prove each war can fail.** In a local, uncommitted
  edit, change one value and watch the named war fail, then revert:
  `supplyReach` to 40 (the cut: the besieger is never cut off); the
  pass draining two a cut-off tick instead of one (the cut: the first
  `Starving` comes early); `supplyReach` to 0 (the front: the army at
  the edge is cut off); `supplyReach` to 30 (the sprint: the sprinter
  is not cut off on tick 1); `decayPerTick` to 0 (the long line: no
  cut without the garrison); the pass shrinking a starving army by
  `max(1, size / 100)` whatever the tuning says (the fallen capital:
  the army outlives the tick the tuning gives). The last, like the
  second, is a change in the pass and not in the tuning: the war
  reads its ticks from the tuning and would agree with a changed
  value. The PR description lists the six failures seen.
- [x] **Step 4: Run the gate.** Expected: all green.
- [x] **Step 5: Commit** — `test(sim): the scripted wars of supply`.

### Task 5: The server shows supply

Composition and supply state are public, like the rest of the map
(design, call 8): a raider has to see that the cut worked.

**Files:**
- Modify: `server/…/WorldRoutes.kt`
- Test: `server/…/WorldRoutesTest.kt`, `server/…/EndToEndWarTest.kt`

**Interfaces:**
- Consumes: `Army.stockLevel(t)`, `Army.connected`, Task 3's events on
  the wire.
- Produces: `ArmyDto` and `PublicArmyDto` each gain `stock: Int` — the
  army's `stockLevel` under the server's tuning, never `FULL_STOCK` —
  and `connected: Boolean`. Both keys are on the wire for every army,
  a full and connected one included: check how the server's `Json`
  treats a property that equals its default before giving either a
  default value. Every field these shapes have today keeps its name
  and value.

- [x] **Step 1: Write the failing tests.**
  - `WorldRoutesTest`: `/world/meta` for a world with one army at home
    that has never ticked and one set to `stock = 5`, `connected =
    false`: the owner's own armies read `"stock":16,"connected":true`
    and `"stock":5,"connected":false`; another player reads the same
    two pairs under that realm's public forces; and the raw JSON holds
    both keys for both armies. A guard beside it: every key the two
    shapes had before this task is still there with its value
    (`id`, `hex`, `strength`, `counts`, and `path` on the owner's).
  - `EndToEndWarTest`, over HTTP with two players: a player's army is
    ordered beyond its realm's land, ticks run, and then — as that
    player — `/world/meta` shows the army with `connected: false` and
    a stock below 16, and the report route's events for that tick
    range hold one `supply_cut` naming the army with its `stock`; as
    the other player, `/world/meta` shows the same army's `connected:
    false` and `stock`, and that player's own report holds no supply
    event of the first player's. A realm's report is its own; the
    state of the map is everyone's.
- [x] **Step 2: Run them.** Expected: the new cases fail on the
  missing keys; the guard passes already.
- [x] **Step 3: Implement** the two fields where the shapes are built.
- [x] **Step 4: Run the gate,** and the client's own, untouched:
  `cd client && npx vitest run && npx tsc --noEmit && npx vite build`.
  Expected: all green. In the PR description, say what `client/src`
  does with a report event of a type it does not know and with an
  unknown key on an army (it filters events by the types it names, and
  reads only the keys it names — confirm both in the source, with file
  and line).
- [x] **Step 5: Commit** — `feat(server): an army's stock and connection on the map`.

### Task 6: Round close (Georg and Georg's session)

- [ ] Start the local stack from `deploy/README.md` and open the frozen
  web client on a fresh world: the map draws, a recruit and a move go
  through, ticks run. March an army well beyond the realm's land and
  let ticks pass: the client still draws and its report still reads,
  with supply events in the report it does not know. Then read
  `/world/meta` with the session's cookie: the marched army shows
  `connected: false` and a falling `stock`.
- [ ] Before the code reaches a world that is already running: count
  the armies that will be cut off on its first tick (those more than
  eight hexes from land that connects to their capital), and the
  realms living without a capital. Task 3's PR description says what
  happens to them, and when.
- [ ] Read "Choices this plan makes where the design is silent" and
  overturn what should not stand — the reinforce rule first.
- [ ] Master plan: mark round 3 of Phase 1b, and Phase 1b, done. Epic
  table: note the round on Epic 5's row.
- [ ] The balance questions this round leaves, for the playtest round:
  whether cavalry at half pressure cuts a thin line and not a held one
  (design 6.4), whether a reach of eight is right beside a garrison whose land is a
  disc of ten — round 11's wall has its besieger nine to eleven hexes
  from connected land, living on its stock from the first tick of an
  ordinary siege (D29 meant the reach to cover that) — and whether
  sixteen ticks is the right length of an
  offensive.
