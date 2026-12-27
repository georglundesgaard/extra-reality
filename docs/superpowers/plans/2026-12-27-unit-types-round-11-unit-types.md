# Unit Types Implementation Plan (Round 11 — Phase 1b, round 2 of 3)

> **For agentic workers:** this round runs through the GitHub agent
> workflow, not through an in-session executor. Follow
> `docs/superpowers/agent-protocol.md`: claim the issue, work the task
> below TDD, open a PR, wait for a reviewer verdict. Steps use checkbox
> (`- [ ]`) syntax for tracking.

**Goal:** An army holds a count per unit type — infantry, cavalry, siege
troops — and can be recruited by type, split and merged, while a world of
pure infantry plays exactly as it does today.

**Architecture:** `Army.strength` is replaced by `Army.counts`, one count
per type, and `Army.size`, their sum. What a type is lives in one table in
`Tuning`. One object, `Composition`, derives everything a pass needs from
an army's counts — pace, power against armies and against garrisons,
reach, radius cap, pressure, upkeep, cost — and spreads a loss over the
types; no pass does that arithmetic itself. Infantry's row is today's
army, value for value, so every derived number for a pure-infantry army
equals today's `strength`. Supply is not in this round.

**Tech Stack:** Kotlin, `sim/` (pure) and `server/` (Ktor, Postgres via
Testcontainers), JUnit 5 through `kotlin.test`.

**Spec:** `docs/superpowers/specs/2026-12-26-unit-types-and-supply-design.md`
— section 5 is this round; section 9 for orders and reports; section 7.2
for snapshot version 7; section 7.3 for what the frozen web client is
owed; scripted wars 1 to 5 and 10 of section 11 are this round's
acceptance tests. Section 6 (supply) is round 12 and nothing of it lands
here.

## Global Constraints

- TDD: failing test first, watched failing for the stated reason. A test
  that this plan says passes already is a guard, and says so.
- Gate after every change: `./gradlew :sim:test :server:test` (Docker
  required). CI runs the same gate, and the client's, on every PR; a PR
  merges only with CI green at its head. The reviewer still runs the
  gate independently.
- **Parity.** In an existing test, an edit may change only the *form* of
  an access (section "Test edits" below). No expected value changes
  anywhere. `ParityWarTest` (Task 1) is recorded from the code as it
  stands before the round, and its digest constant never changes after.
- Integer-only and deterministic, as everywhere in `sim/`. Every derived
  value is summed over the types first, in `Long`, and divided once.
- Unit type ids are `0 infantry`, `1 cavalry`, `2 siege`; ids are never
  reused. The starting values are the table in the design's section 5.2,
  copied exactly.
- Garrisons are untouched: one strength number, no types, today's
  radius cap (`Tuning.emissionRadiusMax`), cost and upkeep.
- No supply rule, no stock, no new report event type: round 12.
- `client/` is frozen: no file under it changes. The existing order
  shapes, army shapes and `/world/meta` fields keep working for it.
- Nothing under `deploy/` or `.github/` changes.
- Snapshot version **7** here; 8 is round 12's.
- Not in this round, by decision: the unit type table in an API response
  (`/api/v1` is Phase 2's, design section 9).

## Review Focus

The ways this round is most likely to be wrong while its tests pass. Each
has its test in the task named.

1. **An army with no units left.** Bankruptcy can shrink an army to zero
   in `IncomePass`; it still walks and emits until `CapturePass` removes
   it at the end of the same tick. The count-weighted radius cap divides
   by the size. Such an army must behave as it does today: infantry's
   pace, infantry's cap, no crash (Tasks 1 and 2).
2. **Sums that pass `Int`.** Five million siege troops times 500 % does
   not fit an `Int`, and neither does their blow times a factor. Derived
   values are summed in `Long` (Task 2); a blow, its shares and what
   lands on a force are `Long` through the battle (Task 3); an order's
   total and its cost are summed in `Long` at intake, so that three
   counts cannot wrap into range (Task 7).
3. **A loss that does not add up.** The parts of a loss must sum to the
   loss exactly, never exceed what a type has, and break ties to the
   lowest type id — for one unit lost from three types of one unit each
   as for thousands (Task 1).
4. **The top-up applied where blows differ.** An army whose power against
   garrisons differs from its power against armies, fighting both at
   once, must keep the floored shares; infantry facing the same mix must
   keep today's exact shares (Task 3).
5. **A world saved before this round** must load with every army as that
   many infantry and its path intact; a version 7 record naming more
   types than this build knows must fail loudly unless the extra counts
   are zero (Task 4).
6. **Orders that name what is no longer there.** A split of more than
   the army has, a split that leaves either half under ten, a merge of
   an army with itself, and an order naming an army that was merged away
   earlier in the same tick: each is rejected with a reason and changes
   nothing (Tasks 5 and 7).
7. **Both order shapes at once, or neither.** A recruit carrying
   `strength` and `counts`, or neither, an unknown type name, and a
   negative count are refused at intake, and a stored payload never
   throws when the tick reads it (Task 7).

## File structure

| File | Change |
|---|---|
| `sim/src/main/kotlin/er/sim/UnitTypes.kt` | **New.** `UnitType`, the ids, the default table. |
| `sim/src/main/kotlin/er/sim/Composition.kt` | **New.** Every derived value, and the loss distribution. |
| `sim/src/main/kotlin/er/sim/Entities.kt` | `Army` holds `counts`. |
| `sim/src/main/kotlin/er/sim/Tuning.kt` | The type table and `splitMinUnits`; three army fields go. |
| `sim/src/main/kotlin/er/sim/pass/*.kt` | Each asks `Composition`. |
| `sim/src/main/kotlin/er/sim/Orders.kt`, `TickPipeline.kt` | Counts on recruit and reinforce; split and merge. |
| `sim/src/main/kotlin/er/sim/ReportEvent.kt` | Composition on battle and order events. |
| `sim/src/main/kotlin/er/sim/Snapshot.kt` | Version 7. |
| `server/src/main/kotlin/er/server/OrderDto.kt`, `OrderRoutes.kt` | The eight orders; the compatibility default. |
| `server/src/main/kotlin/er/server/WorldRoutes.kt`, `TickScheduler.kt` | `counts` on army shapes and report events. |
| `server/src/main/kotlin/er/server/Config.kt`, `resources/application.conf` | Overrides for the type table. |
| `sim/src/test/kotlin/er/sim/ParityWarTest.kt`, `CompositionTest.kt`, `ArmyOrdersTest.kt`, `UnitTypeWarsTest.kt` | **New.** |

### Test edits

The forms that change in existing tests, and what each becomes. Anything
else in an existing test stays as it is.

| Today | Becomes | Task |
|---|---|---|
| `army.strength` | `army.size` | 1 |
| `dos.writeInt(a.strength)` for an army, in `SnapshotTest`'s hand-written old encoders | `dos.writeInt(a.size)` | 1 |
| `Tuning(armyMovePointsPerTick = n)` | `Tuning().withUnitType(UnitTypes.INFANTRY) { it.copy(movePoints = n) }` | 2 |
| `Tuning(…, armyUpkeepPerStrength = n, …)` | the other arguments as they are, then `.withUnitType(UnitTypes.INFANTRY) { it.copy(upkeep = n) }` | 2 |
| `Tuning(…, emissionRadiusMax = n, …)` in a test that emits from an army | the field stays (it is the garrison's cap), and `.withUnitType(UnitTypes.INFANTRY) { it.copy(maxRadius = n) }` is added | 2 |
| `tuning.armyMovePointsPerTick`, `.armyCostPerStrength`, `.armyUpkeepPerStrength` read in a server test | `tuning.unitTypes[UnitTypes.INFANTRY].movePoints`, `.cost`, `.upkeep` | 2 |
| `BattlePass.combatants(s)` | `BattlePass.combatants(s, Tuning())` | 3 |

`Army(id, empireId, hex, 100)`, `Army(…, strength = 100)`,
`RecruitArmy(empireId, 100)` and `ReinforceArmy(empireId, armyId, 50)`
keep compiling and mean infantry. Every `Army(` and `RecruitArmy(`
call site in the tests, about seventy, was classified for this table
(no test builds a `ReinforceArmy` today); twenty of them name the
argument `strength =`, which is why the short constructors keep that
parameter name. None is edited.

---

### Task 1: Composition on the army

No behaviour changes. An army built by hand with cavalry in it still acts
as that many infantry until Tasks 2 and 3.

**Files:**
- Create: `sim/src/test/kotlin/er/sim/ParityWarTest.kt`,
  `sim/src/main/kotlin/er/sim/UnitTypes.kt`,
  `sim/src/main/kotlin/er/sim/Composition.kt`,
  `sim/src/test/kotlin/er/sim/CompositionTest.kt`
- Modify: `Entities.kt`, `TickPipeline.kt`, `Snapshot.kt`, every pass and
  every file listed by `grep -rnE "\.strength\b" sim/src server/src`

**Interfaces:**
- Produces:

```kotlin
object UnitTypes {
    const val INFANTRY = 0; const val CAVALRY = 1; const val SIEGE = 2
    const val COUNT = 3
    val NAMES: List<String>            // "infantry", "cavalry", "siege" — the wire names, by id
    fun counts(infantry: Int = 0, cavalry: Int = 0, siege: Int = 0): IntArray
}
object Composition {
    fun size(counts: IntArray): Int
    /** How a loss of [loss] units falls on the types: floor(loss × count / size) each, the units
     *  still owed one each to the largest remainders, ties to the lowest type id. The parts sum
     *  to min(loss, size) and no part exceeds its count. */
    fun spreadLoss(counts: IntArray, loss: Int): IntArray
}
class Army(val id: Int, val empireId: Int, var hex: Int, val counts: IntArray,
           val path: ArrayDeque<Int> = ArrayDeque()) {
    /** That many infantry — what every army was before unit types. */
    constructor(id: Int, empireId: Int, hex: Int, strength: Int, path: ArrayDeque<Int> = ArrayDeque())
    val size: Int                       // the sum of counts
    fun lose(units: Int): IntArray      // spreadLoss, subtracted; returns the parts
    fun add(more: IntArray)
}
```

  `counts` always has `UnitTypes.COUNT` entries (`require` in `init`).
  `Army.strength` no longer exists. `Garrison` is unchanged.

- [ ] **Step 1: Record today's war.** On the untouched code, write
  `ParityWarTest`: one war, run tick by tick, whose state after every
  tick is folded into one digest, compared with a constant.
  - The map is built in the test by integer arithmetic — plains with
    bands of forest, hills, a mountain wall with a gap, and a lake — and
    **not** by `MapGen`, whose elevation noise is floating point.
    About 60×40, four realms.
  - The orders come from a `SplittableRandom` with a fixed seed and use
    all six order types.
  - The digest takes, per tick: `owner.toIntArray()`, `control`,
    `nextEntityId`, for each realm, army and garrison every stored
    field (an army's strength, hex and path included), and every
    realm's report events in realm-id order — each event folded field
    by field, by the fields it has today. Integer folding only (for
    example `h = h * 31 + value` in a `Long`): never an event's
    `toString` or `hashCode`, because later tasks add fields to the
    events and the digest must not move when they do.
  - The test also asserts that the war was a war. Over its run it must
    have seen: a `BattleTick` naming an army and one naming a garrison;
    a force that fought an army and a garrison of one realm in the same
    tick; a `ForceDestroyed`; an `Economy` with `bankrupt = true`; an
    army removed with the cause `bankruptcy`; an army of 400 or more
    standing through a tick; an applied `recruit`; a recruit rejected
    `cannot afford`; an `ArmyMoved` that ends on forest or hills; an
    applied `reinforce` (no sim test builds one today, so this war is
    its only pin); an applied `disband_army`; and an
    `EmpireEliminated`. Script the war until they all occur; 150 to 300
    ticks is the scale.
  - Besides the final digest, the running digest is recorded every 25
    ticks, so that a failure names the first stretch that diverged.

```kotlin
@Test fun `today's war, tick for tick`() {
    val (digest, checkpoints, seen) = war()
    assertEquals(setOf("battle:army", "battle:garrison", "battle:army+garrison", "destroyed",
        "bankrupt", "army lost to bankruptcy", "army of 400", "recruit", "cannot afford",
        "march over rough ground", "reinforce", "disband_army", "eliminated"), seen)
    assertEquals(PARITY_CHECKPOINTS, checkpoints)   // every 25 ticks; recorded on main before round 11
    assertEquals(PARITY_DIGEST, digest)
}
@Test fun `the war is the same war twice`() = assertEquals(war(), war())
```

- [ ] **Step 2: Run it** — `./gradlew :sim:test --tests '*ParityWarTest*'`.
  Expected: green on the untouched code, with the digest the run itself
  printed pasted in as the constant. Commit this alone —
  `test(sim): record the war as it is fought today` — push it, and open
  the PR on it before going on, so that CI runs the recording on a
  second machine. The PR description names this commit's sha. What the
  reviewer checks: that commit's diff against the merge base is the new
  test file and nothing else; the constants' lines are byte for byte
  the same at the PR's head; and the test's diff from that commit to the
  head is `.strength` to `.size` only.
- [ ] **Step 3: Write the failing tests** — `CompositionTest`:

```kotlin
@Test fun `a loss falls across the types in proportion, ties to the lowest id`() {
    assertContentEquals(intArrayOf(9, 5, 1), Composition.spreadLoss(UnitTypes.counts(60, 30, 10), 15))
    assertContentEquals(intArrayOf(1, 1, 0), Composition.spreadLoss(UnitTypes.counts(1, 1, 1), 2))
    assertContentEquals(intArrayOf(7, 0, 0), Composition.spreadLoss(UnitTypes.counts(infantry = 100), 7))
}
@Test fun `a loss never takes more than there is`() {
    assertContentEquals(intArrayOf(3, 0, 2), Composition.spreadLoss(UnitTypes.counts(3, 0, 2), 99))
    assertContentEquals(intArrayOf(0, 0, 0), Composition.spreadLoss(UnitTypes.counts(), 0))
    assertContentEquals(intArrayOf(0, 0, 0), Composition.spreadLoss(UnitTypes.counts(), 5))
}
@Test fun `the parts sum to the loss for every loss an army can take`() {
    val c = UnitTypes.counts(977, 31, 5)
    for (loss in 0..1013) {
        val parts = Composition.spreadLoss(c, loss)
        assertEquals(loss, parts.sum(), "loss $loss")
        for (i in parts.indices) assertTrue(parts[i] in 0..c[i], "loss $loss type $i")
    }
}
@Test fun `a large army loses without overflow`() {
    val parts = Composition.spreadLoss(UnitTypes.counts(2_000_000, 1_000_000, 500_000), 3_000_000)
    assertEquals(3_000_000, parts.sum())
}
@Test fun `an army is its counts`() {
    val a = Army(1, 1, 0, UnitTypes.counts(60, 30, 10))
    assertEquals(100, a.size)
    assertContentEquals(intArrayOf(9, 5, 1), a.lose(15)); assertEquals(85, a.size)
    a.add(UnitTypes.counts(cavalry = 5)); assertContentEquals(intArrayOf(51, 30, 9), a.counts)
    assertContentEquals(intArrayOf(100, 0, 0), Army(2, 1, 0, 100).counts)
    assertFailsWith<IllegalArgumentException> { Army(3, 1, 0, intArrayOf(1, 2)) }
}
```

- [ ] **Step 4: Run them.** Expected: do not compile, `UnitTypes` and
  `Composition` unresolved.
- [ ] **Step 5: Implement.** `UnitTypes`, `Composition.size` and
  `spreadLoss`, the `Army` above. Every read of an army's `strength`
  becomes `size`; every subtraction goes through `lose`; reinforce goes
  through `add`. `Snapshot` still writes version 6, with `size` where
  the strength was, and reads it back as infantry. `ParityWarTest`
  changes by the "Test edits" forms only.
  `TickPipeline.checkInvariants` gains: every army has no negative
  count and a size of one or more.
- [ ] **Step 6: Run the gate.** Expected: all green, `ParityWarTest`
  with its constant untouched. Then
  `grep -rnE "(army|it|a)\.strength" sim/src/main` — expected: only
  garrison lines.
- [ ] **Step 7: Commit** — `refactor(sim): an army holds a count per unit type`.

The PR description states the parity claim: which existing test files
changed, and that each change is one of the forms in "Test edits".

### Task 2: The type table, and what an army derives from it

**Files:**
- Modify: `UnitTypes.kt`, `Composition.kt`, `Tuning.kt`,
  `pass/MovementPass.kt`, `pass/EmissionPass.kt`, `pass/IncomePass.kt`,
  `TickPipeline.kt` (recruit and reinforce cost),
  `server/.../Config.kt`, `WorldRoutes.kt`, `OrderRoutes.kt`
  (the three removed fields' readers), `resources/application.conf`
  (the comment above `tuning {}`)
- Test: `CompositionTest.kt`, `pass/MovementPassTest.kt`,
  `pass/EmissionPassTest.kt`, `pass/IncomePassTest.kt`,
  `server/.../ConfigTest.kt`; by the "Test edits" forms only:
  `ReportEventsTest.kt`, `server/.../OrderRoutesTest.kt`,
  `WorldRoutesTest.kt`

**Interfaces:**
- Consumes: `UnitTypes`, `Composition`, `Army.counts` from Task 1.
- Produces:

```kotlin
data class UnitType(
    val id: Int, val name: String,
    val movePoints: Int,          // per tick
    val battleVsArmies: Int,      // %
    val battleVsGarrisons: Int,   // %
    val reach: Int,               // %
    val maxRadius: Int,           // largest control radius
    val pressure: Int,            // %
    val cost: Int,                // per unit
    val upkeep: Int,              // per 100 units per tick
)
// UnitTypes.DEFAULTS: List<UnitType> — the design's section 5.2, in id order
// Tuning.unitTypes: List<UnitType> = UnitTypes.DEFAULTS
//   (require: size COUNT, and row i has id i and the name UnitTypes.NAMES[i])
// Tuning.splitMinUnits: Int = 10
// fun Tuning.withUnitType(id: Int, change: (UnitType) -> UnitType): Tuning
object Composition {
    fun movePoints(counts: IntArray, t: Tuning): Int        // lowest among the types present
    fun powerVsArmies(counts: IntArray, t: Tuning): Int     // sum(count × battleVsArmies) / 100
    fun powerVsGarrisons(counts: IntArray, t: Tuning): Int
    fun reach(counts: IntArray, t: Tuning): Int             // sum(count × reach) / 100
    fun radiusCap(counts: IntArray, t: Tuning): Int         // sum(count × maxRadius) / size
    fun pressure(counts: IntArray, t: Tuning): Int          // sum(count × pressure) / 100
    fun upkeep(counts: IntArray, t: Tuning): Int            // (sum(count × upkeep) + 99) / 100
    fun cost(counts: IntArray, t: Tuning): Long             // sum(count × cost)
}
```

  `Tuning.armyMovePointsPerTick`, `armyUpkeepPerStrength` and
  `armyCostPerStrength` are removed: infantry's row holds them.
  `emissionRadiusMax` stays, as the garrison's cap. For counts that are
  all zero, `movePoints` and `radiusCap` answer with infantry's row and
  every other function with zero.

  In the passes: an army's move budget is `movePoints`; its emission
  radius is `min(radiusCap, emissionRadiusBase + reach / emissionStrengthDivisor)`
  and `pressure` stands where `strength` stood in the pressure formula;
  its upkeep is `upkeep`; recruiting and reinforcing cost `cost`.
  Garrisons emit and pay exactly as today.

  Server: `/world/meta` keeps `armyMovePointsPerTick`,
  `armyCostPerStrength` and `armyUpkeepPerStrength`, now read from
  infantry's row. `Config.loadTuning` reads, for each type name and each
  of the eight numeric `UnitType` fields,
  `er.tuning.unitTypes.<name>.<field>`; and the legacy
  keys `armyMovePointsPerTick`, `armyCostPerStrength`,
  `armyUpkeepPerStrength` and `emissionRadiusMax` still set infantry's
  `movePoints`, `cost`, `upkeep` and `maxRadius`, so a deployment that
  overrides one keeps the world it has. Where both are given, the new
  key wins. `er.tuning.splitMinUnits` is read like every other integer.

- [ ] **Step 1: Write the failing tests.** `CompositionTest`:

```kotlin
private val t = Tuning()
@Test fun `the default table is the design's`() {
    assertEquals(listOf(
        UnitType(0, "infantry", 30, 100, 100, 100, 15, 100, 10, 2),
        UnitType(1, "cavalry", 45, 60, 50, 300, 20, 50, 20, 4),
        UnitType(2, "siege", 15, 20, 500, 0, 15, 20, 20, 4)), t.unitTypes)
    assertEquals(10, t.splitMinUnits)
}
@Test fun `infantry derives what strength was`() {
    val c = UnitTypes.counts(infantry = 137)
    assertEquals(30, Composition.movePoints(c, t))
    assertEquals(137, Composition.powerVsArmies(c, t)); assertEquals(137, Composition.powerVsGarrisons(c, t))
    assertEquals(137, Composition.reach(c, t)); assertEquals(15, Composition.radiusCap(c, t))
    assertEquals(137, Composition.pressure(c, t))
    assertEquals(3, Composition.upkeep(c, t)); assertEquals(1370L, Composition.cost(c, t))
}
@Test fun `a mixed army moves with its slowest and sums the rest`() {
    val c = UnitTypes.counts(infantry = 100, cavalry = 50, siege = 10)
    assertEquals(15, Composition.movePoints(c, t))
    assertEquals(30, Composition.movePoints(UnitTypes.counts(100, 50, 0), t))
    assertEquals(45, Composition.movePoints(UnitTypes.counts(cavalry = 1), t))
    assertEquals(132, Composition.powerVsArmies(c, t)); assertEquals(175, Composition.powerVsGarrisons(c, t))
    assertEquals(250, Composition.reach(c, t)); assertEquals(16, Composition.radiusCap(c, t))
    assertEquals(127, Composition.pressure(c, t))
    assertEquals(5, Composition.upkeep(c, t)); assertEquals(2200L, Composition.cost(c, t))
}
@Test fun `the sum is divided once, not once per type`() =
    assertEquals(2, Composition.powerVsArmies(UnitTypes.counts(cavalry = 3, siege = 2), t))
@Test fun `an army with no units left has infantry's pace and cap and nothing else`() {
    val c = UnitTypes.counts()
    assertEquals(30, Composition.movePoints(c, t)); assertEquals(15, Composition.radiusCap(c, t))
    assertEquals(0, Composition.reach(c, t)); assertEquals(0, Composition.pressure(c, t))
    assertEquals(0, Composition.upkeep(c, t)); assertEquals(0L, Composition.cost(c, t))
}
@Test fun `five million siege troops do not overflow`() {
    val c = UnitTypes.counts(siege = 5_000_000)
    assertEquals(25_000_000, Composition.powerVsGarrisons(c, t))
    assertEquals(100_000_000L, Composition.cost(c, t))
}
@Test fun `a table whose rows are out of order is refused`() {
    assertFailsWith<IllegalArgumentException> { Tuning(unitTypes = UnitTypes.DEFAULTS.reversed()) }
}
```

  In the pass tests, on plains with nothing else on the map:
  - `MovementPassTest`: given a 50-step path, cavalry ends 45 hexes on,
    siege 15, and an army of infantry and siege 15.
  - `EmissionPassTest`, default tuning, a 60×60 map, the army at
    (30, 30), hexes owned after one pass: 100 cavalry 631, with control
    50 under them; 100 infantry 331, with control 100 (a guard: it
    passes already); 200 cavalry 1,261; 100 infantry with 100 cavalry 817 (radius 16, under a cap of
    17). The cap itself: 300 cavalry 1,261 (uncapped it would be radius
    26); 300 infantry with 100 cavalry 817 (the weighted cap is 16,
    uncapped 20); 400 infantry 721 and a garrison of 400 721 — these
    last two pass already and are guards.
  - `IncomePassTest`: 100 cavalry cost 4 a tick; 30 infantry with 30
    cavalry cost 2; a bankrupt army of 60, 30 and 10 is left with 54, 27
    and 9; an army bankrupted to zero in this pass is moved by
    `MovementPass` and emitted by `EmissionPass` without an exception.
  - `ConfigTest`: with all 24 keys `er.tuning.unitTypes.<name>.<field>`
    set to 24 different values, the whole table is those values, each
    in its own place; `er.tuning.unitTypes.cavalry.movePoints = 60`
    alone reaches cavalry's row and no other; the legacy `er.tuning.armyCostPerStrength = 7`
    reaches infantry's `cost`; with `er.tuning.unitTypes.infantry.cost = 9`
    beside it, 9 wins; the legacy `er.tuning.emissionRadiusMax = 12` sets
    both `emissionRadiusMax` and infantry's `maxRadius`.
- [ ] **Step 2: Run them.** Expected: do not compile, `UnitType` and the
  `Composition` functions unresolved.
- [ ] **Step 3: Implement**, and bring the existing tests into the forms
  of "Test edits".
- [ ] **Step 4: Run the gate.** Expected: all green, `ParityWarTest`
  untouched. Then
  `grep -rnE "armyMovePointsPerTick|armyCostPerStrength|armyUpkeepPerStrength" sim/src/main`
  — expected: no output.
- [ ] **Step 5: Commit** — `feat(sim): the unit type table, and pace, reach, pressure and upkeep from composition`.

### Task 3: Battle by the kind of target, losses by type

**Files:**
- Modify: `pass/BattlePass.kt`, `ReportEvent.kt`
- Test: `pass/BattlePassTest.kt`

**Interfaces:**
- Consumes: `Composition.powerVsArmies`, `powerVsGarrisons`, `Army.lose`.
- Produces:

```kotlin
data class Combatant(
    val kind: ForceKind, val id: Int, val empireId: Int, val hex: Int,
    val size: Int,                      // an army's size; a garrison's strength
    val powerVsArmies: Int = size,      // a garrison's strength, for both
    val powerVsGarrisons: Int = size,
)
// BattlePass.combatants(s: WorldState, t: Tuning): List<Combatant>
// ReportEvent.BattleTick gains, last and defaulted to null:
//   lossByType: List<Int>?, countsAfter: List<Int>?      — an army's; null for a garrison
// ReportEvent.BattleTick.Opponent gains the same two, for the opponent.
```

  The rules, from the design's section 5.4:
  - A force's blow against target `k` starts from its power against the
    kind of force `k` is. The garrison, home-ground and terrain factors
    then apply in today's order.
  - The share landing on `k` is
    `floor(blow against k × size of k / total size of all targets)`.
  - The top-up by largest remainder applies when every target belongs to
    one realm **and** the blow is numerically the same against every
    target — compared after the factors, as the values the shares are
    computed from. Otherwise the floors stand.
  - A force's loss is `min(size, max(1, incoming / attritionDivisor))`,
    taken from an army through `Army.lose`.
  - A blow, its shares and what lands on a force are computed in `Long`
    from the first factor on (Review Focus 2).

- [ ] **Step 1: Write the failing tests** in `BattlePassTest`, on its
  20×20 plains world with no hex owned, so no home-ground factor
  applies, and with default `Tuning()` — not the file's `flatTuning()`
  — so a garrison hits at 150 %. Realm 1's force stands at (5, 5),
  realm 2's within contact.

  | Realm 1 | Realm 2 | After one pass |
  |---|---|---|
  | 100 siege | garrison 200 | garrison 150; army 70 siege |
  | 100 infantry | garrison 200 | garrison 190; army 70 infantry |
  | 100 cavalry | garrison 200 | garrison 195; army 70 cavalry |
  | 100 cavalry | 100 infantry | infantry 94; cavalry 90 |
  | 1,000 cavalry | army of 150 infantry and garrison 70 | army 110, garrison 55; cavalry 975 |
  | army of 60 infantry, 30 cavalry, 10 siege | 150 infantry | realm 1 left with 51, 25, 9; realm 2 with 142 |

  The fifth row is Review Focus 4: the blows are 600 and 500, the
  shares 409 and 159, and a top-up would have made them 410 and 160
  and the losses 41 and 16. The last row's `BattleTick` for realm 1
  carries `lossByType == listOf(9, 5, 1)` and
  `countsAfter == listOf(51, 25, 9)`, and realm 2's copy carries the
  same two lists on its `Opponent`.
  A garrison's `BattleTick` carries `null` for both.

  Four more cases:
  - **Infantry keeps today's shares against a mix** (a guard, passes
    already): with `flatTuning(attritionDivisor = 1)`, 100 infantry of
    realm 1 against realm 2's two armies of 100 and its garrison of
    100, nothing owned. The shares are 34, 33 and 33: the lower-id
    army is left with 66 and the other army and the garrison with 67.
  - **The top-up is not infantry's alone.** With
    `flatTuning(attritionDivisor = 1)`, 100 cavalry against realm 2's
    armies of 100 and 70 infantry, nothing owned. The blow is 60
    against both, the shares 35 and 25: the armies are left with 65
    and 45. Without the top-up the second would have 46.
  - **A typed blow passes through the factors.** Default `Tuning()`.
    100 cavalry at (5, 5), whose whole seven-hex disc realm 1 owns;
    100 infantry of realm 2 at (7, 5), owning nothing. The cavalry's
    blow is 60 at 125 %, 75: the infantry is left with 93 and the
    cavalry with 90.
  - **Five million siege troops** against a garrison of 2,000,000
    destroy it in one pass. Today the garrison is left with 1,500,000,
    hit as by five million infantry; with the power right and the
    arithmetic in `Int`, the blow overflows at the terrain factor and
    the garrison loses one.
- [ ] **Step 2: Run them**, in two stages. First with the report
  assertions left out: the infantry row and the infantry-against-a-mix
  case pass already and stay as guards; the others fail on their
  numbers (a siege army hits a garrison as 100 today, cavalry hits as
  infantry). Then add the
  report assertions: they do not compile.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the gate.** Expected: all green — every existing
  `BattlePassTest` case, the #981 share tests included, with its
  expected values untouched, and `ParityWarTest`.
- [ ] **Step 5: Commit** — `feat(sim): battle by the kind of target, losses across the types`.

### Task 4: Snapshot version 7

This task comes before any order can create cavalry, so that no world can
hold a composition its snapshot would lose.

**Files:**
- Modify: `Snapshot.kt`, `SnapshotTest.kt`, `CrowdedWorldTest.kt`

**Interfaces:**
- Produces: `Snapshot.VERSION == 7`. A version 7 army record is `id`,
  `empireId`, `hex`, a type count `n`, then `n` counts, then the path as
  before — all `Int`. Nothing else in the layout changes. Versions 1 to
  6 read one strength and make it that many infantry. A version 7
  record with `n` below `UnitTypes.COUNT` is padded with zeros; with `n`
  above it, the extra counts must be zero, or decoding fails with an
  `IllegalStateException` that names the army.

- [ ] **Step 1: Write the failing tests.** Before touching the encoder,
  copy its current body into `SnapshotTest` as `encodeV6`, beside
  `encodeV1`…`encodeV5`.

```kotlin
@Test fun `a v7 snapshot round-trips an army's composition and path`() {
    val s = sample().also { it.armies += Army(90, 1, 3, UnitTypes.counts(60, 30, 10), ArrayDeque(listOf(4, 5))) }
    val a = Snapshot.decode(Snapshot.encode(s)).armies.first { it.id == 90 }
    assertContentEquals(intArrayOf(60, 30, 10), a.counts); assertEquals(listOf(4, 5), a.path.toList())
}
@Test fun `a v6 snapshot decodes with every army as infantry`() {
    val s = sample().also { it.armies += Army(90, 1, 3, 150, ArrayDeque(listOf(4, 5))) }
    val a = Snapshot.decode(encodeV6(s)).armies.first { it.id == 90 }
    assertContentEquals(intArrayOf(150, 0, 0), a.counts); assertEquals(listOf(4, 5), a.path.toList())
}
@Test fun `the snapshot version is 7`() = assertEquals(7, Snapshot.VERSION)
```

  `encodeV6` writes the literal `6`, not `Snapshot.VERSION`, and needs
  a test-side helper for the two-byte owner plane, the encoder's own
  being private.

  Also, with a hand-written `encodeV7With(counts: IntArray)` in the
  test: a record of two counts decodes padded to three; a record of
  four counts whose fourth is zero decodes; one whose fourth is 5, on
  army 90, fails with an `IllegalStateException` whose message contains
  `army 90`. The existing `the snapshot version is 6` test is replaced
  by the one above — the round's one renamed test.

  And in `CrowdedWorldTest`: the war saved and loaded mid-way, with one
  army of each realm replaced by 40 infantry, 40 cavalry and 20 siege
  before the first tick, ends as the unbroken war does (owners,
  control, and every army's counts).
- [ ] **Step 2: Run them.** Expected: the round trip fails (the army
  comes back as 100 infantry); the version test fails `expected 7`; the
  mid-way war fails on the armies' counts; the three hand-written
  version 7 records fail with `Unsupported snapshot version: 7`, the
  third for that wrong reason until Step 3. The v6 test passes already
  and must keep passing.
- [ ] **Step 3: Implement version 7** in `encode` and `decode`.
- [ ] **Step 4: Run the gate.** Expected: all green, the existing
  version 1 to 6 tests included.
- [ ] **Step 5: Commit** — `feat(sim): snapshot v7 — a count per unit type on every army`.

Once this task is on `main`, the first tick a deployed world runs is
saved as version 7, and a build from before this task refuses to load
it — as round 10's version 6 did to the builds before it. There is no
rolling back past this task without restoring a database backup. The PR
description says so.

### Task 5: Recruit and reinforce by type, split and merge

**Files:**
- Modify: `Orders.kt`, `TickPipeline.kt`, `ReportEvent.kt`, `UnitTypes.kt`
- Create: `sim/src/test/kotlin/er/sim/ArmyOrdersTest.kt`

**Interfaces:**
- Consumes: `Composition.cost`, `Army.add`, `Tuning.splitMinUnits`.
- Produces:

```kotlin
// counts: by type id; a short list means zero for the types it leaves out
data class RecruitArmy(override val empireId: Int, val counts: List<Int>) : Order() {
    constructor(empireId: Int, strength: Int)            // that many infantry
}
data class ReinforceArmy(override val empireId: Int, val armyId: Int, val counts: List<Int>) : Order() {
    constructor(empireId: Int, armyId: Int, amount: Int) // that many infantry
}
data class SplitArmy(override val empireId: Int, val armyId: Int, val counts: List<Int>,
                     val path: List<Int> = emptyList()) : Order()
data class MergeArmies(override val empireId: Int, val armyId: Int, val intoArmyId: Int) : Order()

object UnitTypes {
    /** The counts as an army holds them, or null when the list names more types than exist,
     *  holds a negative count, or sums to zero or past Int.MAX_VALUE. */
    fun normalize(counts: List<Int>): IntArray?
}

// ReportEvent.OrderApplied gains, last and defaulted to null:
//   counts: List<Int>?        — `strength` by type: recruited, added, detached, joined in, disbanded
//   countsAfter: List<Int>?   — army `forceId` after the order; null when it no longer exists
//   otherForceId: Int?        — split: the new army; merge: the army that ceased to exist
```

  `normalize` refuses a list longer than `UnitTypes.COUNT` even when
  the extra counts are zero: an order is fresh input, where a snapshot
  is stored data.

  Every rejection below adds the note `"<order>: <reason>"` beside its
  `OrderRejected` event, as every existing order does.

  **Recruit, reinforce.** Today's conditions and reasons, with the cost
  from `Composition.cost` compared in `Long`. Counts that do not
  normalize are rejected with today's reason (`strength must be
  positive`, `amount must be positive`).

  **Split** (`orderType` `"split"`). Rejected, in this order, with
  these reasons: `army not found or not owned`; `counts invalid`;
  `not enough units` (any type's count exceeds the army's);
  `half too small` (either half under `splitMinUnits`). Applied: a new
  army with the next entity id stands on the parent's hex with the
  detached counts and is appended to `s.armies`; if `path` is not
  empty it is the new army's path, exactly as a move order would have
  set it, so `MovementPass` walks it this tick. The parent keeps its id
  and its path. Event: `OrderApplied("split", strength = detached size,
  hex = the hex both stand on, forceId = parent, counts = detached,
  countsAfter = parent's, otherForceId = new army)`.

  **Merge** (`"merge"`). Rejected with: `army not found or not owned`
  (either army); `cannot merge an army with itself`;
  `armies not on the same hex`. Applied: `intoArmyId` gains the counts
  and keeps its id and path; `armyId` is removed, with **no**
  `ForceLost`. Event: `OrderApplied("merge", strength = the size that
  joined, hex = the hex both stand on, forceId = intoArmyId, counts = what joined,
  countsAfter = the joined army's, otherForceId = armyId)`.

  **Disband army** also reports `counts`.

- [ ] **Step 1: Write the failing tests** — `ArmyOrdersTest`, on a
  20×20 plains world every hex of which realm 1 owns at control 100,
  its capital in the middle, treasury 5,000 unless a case says
  otherwise. The land pays 12 a tick. That matters: `IncomePass` runs
  in the same tick as the orders, and a realm that spends its last coin
  on a recruit with no income is bankrupt before the tick ends and
  loses a tenth of the army it just bought.
  Each case asserts on the world and on the report's events.
  - A recruit of `listOf(100, 50, 10)` with treasury 2,199 is rejected
    `cannot afford`; with 2,200 it is applied, the army's counts are
    100, 50, 10 at the end of the tick, and the event carries
    `strength == 160` and both lists.
  - A reinforce of `listOf(0, 20)` on an army at the capital adds 20
    cavalry; the same order for an army elsewhere is rejected as today.
  - A recruit of `listOf(-5, 10)`, of `listOf(0, 0, 0)`, of
    `listOf(1, 1, 1, 1)`, of `listOf(1, 1, 1, 0)` and of `emptyList()`
    is rejected and costs nothing.
  - A disbanded army of 60, 30 and 10 is reported with
    `strength == 100` and `counts == listOf(60, 30, 10)`.
  - Where a case needs another realm's army, that realm has a treasury
    of its own and its army stands more than `battleContactRadius`
    from every army of realm 1 — or the tick's battle and bankruptcy
    change the world for reasons that are not the order's.
  - A split of `listOf(0, 40)` from an army of 100 infantry and 40
    cavalry that itself has a path three steps west, with a five-step
    path east for the detachment: the new army has the next entity id
    and 40 cavalry, and ends the tick on its own path's last hex; the
    parent has 100 infantry and its id, and ends the tick on the last
    hex of the path it had; the event is as above; the realm's total
    per type is what it was.
  - The same split without a path leaves the new army on the parent's
    hex with an empty path.
  - Split refusals, each leaving the world unchanged: 41 cavalry from
    that army (`not enough units`); 6 infantry from 15 (`half too
    small`); 10 infantry from 15 (`half too small`, the parent's
    half); `listOf(-1, 1)` (`counts invalid`); another realm's army.
    Each leaves the note `split: <reason>`. And 10 infantry from 20 is
    applied.
  - A merge of two armies on one hex: the joined army holds the sum per
    type, keeps its id and its path; the other is gone; the report
    holds no `ForceLost`; the event is as above.
  - Merge refusals: different hexes; an army with itself; another
    realm's army; and, in one tick's order list, a merge of A into B
    followed by a move of A — the move is rejected
    `army not found or not owned`.
  - **Conservation** (scripted war 10): 200 ticks on a world with one
    realm, ample treasury and no enemy, starting from one army of 300
    infantry, 200 cavalry and 100 siege at the capital; each tick a
    `SplittableRandom` with a fixed seed issues splits (some with
    paths), merges and moves, valid and invalid alike. After every
    tick the realm's total per type is 300, 200 and 100, and no army
    is smaller than `splitMinUnits`. Run twice: the same armies.
- [ ] **Step 2: Run them.** Expected: do not compile, `SplitArmy` and
  `MergeArmies` unresolved.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the gate.** Expected: all green, `ParityWarTest`
  untouched.
- [ ] **Step 5: Commit** — `feat(sim): recruit and reinforce by type; split and merge`.

### Task 6: The scripted wars

The rules of this round, pinned as the design's section 11 asks: small
fixed maps, fixed orders, assertions about orderings and outcomes and
not about exact numbers, each war run twice and required to be the same
war. Armies come from recruit orders, so the cost column is part of
every war "for the same treasury". In every war a realm spends exactly
the sum named on its recruit and holds a reserve of 500 beyond it:
`IncomePass` runs in the tick of the recruit, and a realm left with
nothing and no income is bankrupt that same tick and loses a tenth of
its new army — which would decide the wall, where 300 infantry take the
garrison and 270 do not.

**Files:**
- Create: `sim/src/test/kotlin/er/sim/UnitTypeWarsTest.kt`
- Modify: `sim/src/test/kotlin/er/sim/SoakTest.kt`

**Interfaces:**
- Consumes: the orders of Task 5, default `Tuning()`.

- [ ] **Step 1: Write the wars.** One test each.
  - **The race** (war 2). A 110×7 plains strip. One realm recruits four
    armies — 100 infantry, 100 cavalry, 100 siege, and one of 50
    infantry, 50 cavalry and 50 siege — and gives each the same 90-step
    path east. The tick on which each arrives: cavalry before infantry,
    infantry before siege, and the mixed army on the siege army's tick.
  - **The land grab** (war 3). An empty plains map; one realm that owns
    its capital hex and nothing else; 1,000 to spend, and again 4,000.
    It recruits everything as one type and the army stands. After five
    ticks the cavalry realm owns more hexes than the infantry realm, at
    both sums.
  - **The field** (war 4). Two realms with 3,000 each on a plains map,
    their capitals 40 hexes apart with unowned land between. One
    recruits infantry, the other cavalry, and both march on the midpoint.
    The war runs until one army is destroyed: the cavalry is, and the
    infantry stands.
  - **The wall** (war 5). A defender whose only force is a garrison of
    200 on land it holds at full control, and no army; an attacker with
    3,000 that recruits and marches to stand beside the garrison.
    Three wars: 300 infantry; 200 infantry with 50 siege; 150 cavalry.
    Counted from the first tick with a battle exchange, to the tick
    whose report holds the garrison's `ForceDestroyed`: the army with
    siege troops gets there in fewer ticks than the infantry alone, and
    has lost fewer units when it does; the cavalry is destroyed and the
    garrison stands. Whether the hex then falls, or the defender is
    eliminated, is not this war's question.
  - `SoakTest` gains a second test, leaving the first as it is: 300
    ticks with bots that also recruit cavalry and siege troops, split
    and merge, with the invariants on. It asserts the tick budget and
    that the war was mixed: at some tick an army of more than one type
    fought.
- [ ] **Step 2: Run them** —
  `./gradlew :sim:test --tests '*UnitTypeWarsTest*' --tests '*SoakTest*'`.
  Expected: green. These pin rules Tasks 2 to 5 built; a war that
  cannot be made to pass with the default table is not fixed by moving
  a number. Stop, and say so on the issue with the numbers the war
  produced — the table is the design's, and changing it is Georg's.
- [ ] **Step 3: Prove each war can fail.** For each war, change the one
  tuning value it is about in a local, uncommitted edit (cavalry's
  `movePoints` to 30; cavalry's `reach` to 100 and `maxRadius` to 15;
  cavalry's `battleVsArmies` to 500; siege's `battleVsGarrisons` to
  100), watch that war fail, and revert. The PR description lists the
  four failures seen.
- [ ] **Step 4: Run the gate.** Expected: all green.
- [ ] **Step 5: Commit** — `test(sim): the scripted wars of unit types`.

### Task 7: The server takes orders by type

This task comes last on purpose: it is the first point at which a running
world can hold anything but infantry.

**Files:**
- Modify: `server/.../OrderDto.kt`, `OrderRoutes.kt`, `WorldRoutes.kt`,
  `TickScheduler.kt`
- Test: `OrderRoutesTest.kt`, `WorldRoutesTest.kt`,
  `TickSchedulerTest.kt`, `EndToEndWarTest.kt`

**Interfaces:**
- Consumes: the orders and events of Task 5; `lossByType` and
  `countsAfter` on `BattleTick` from Task 3.
- Produces — the wire shapes. On the wire a composition is an object
  keyed by the type's wire name, with every type present:
  `{"infantry":100,"cavalry":50,"siege":0}`. The order of the keys
  means nothing (a stored report is JSONB, which reorders them). In an
  order, a type left out is zero.

```kotlin
@SerialName("recruit")   data class Recruit(val strength: Int? = null, val counts: Map<String, Int>? = null)
@SerialName("reinforce") data class Reinforce(val armyId: Int, val amount: Int? = null, val counts: Map<String, Int>? = null)
@SerialName("split")     data class Split(val armyId: Int, val counts: Map<String, Int>, val path: List<Int> = emptyList())
@SerialName("merge")     data class Merge(val armyId: Int, val intoArmyId: Int)
// ArmyDto, PublicArmyDto: `strength` is the army's size; `counts: Map<String, Int> = emptyMap()` is added
// ReportEventDto gains counts, countsAfter, lossByType: Map<String, Int>? and otherForceId: Int?
// OpponentDto gains lossByType, countsAfter: Map<String, Int>? = null
```

  Intake, per order:
  - **Recruit, reinforce.** Exactly one of the number and `counts`:
    both, or neither, is `recruit needs strength or counts`
    (`reinforce needs amount or counts`). A key that is not a type's
    wire name is `unknown unit type`. A negative count, or a total —
    summed in `Long` — outside `1..MAX_ORDER_STRENGTH`, is today's
    `recruit strength out of range` (`reinforce amount out of range`).
    A single number means that many infantry.
  - **Split.** The army's checks as for a move; `unknown unit type`;
    `split counts out of range`; `split takes more than the army has`;
    `split leaves a half under <splitMinUnits> units`; then the path,
    by the move order's own checks and with its sentences. The two
    checks against the army's counts are made against the world as it
    stands, and are skipped when an earlier order of the same
    submission reinforces that army or merges another into it: the sim
    then decides, as it does for everything at the tick. Intake must
    not refuse what the sim would apply.
  - **Merge.** Both armies' checks as for a move;
    `cannot merge an army with itself`; `armies not on the same hex`.
  - Cost is `Composition.cost`, in `Long`, in the running total.
  - `toSim` never throws: a shape that intake would refuse maps to an
    order the sim rejects.

- [ ] **Step 1: Write the failing tests.** The same-tick bankruptcy of
  Tasks 5 and 6 applies here too: `TickSchedulerTest.seedEmpire` owns
  one hex, so a typed recruit in these tests must leave the realm able
  to pay that tick's upkeep, or the world will hold nine tenths of what
  was ordered.
  - `OrderRoutesTest`: with treasury 1,000, a recruit of
    `{"cavalry":50}` alone is queued; the same recruit followed by a
    recruit of one infantry is refused as a whole, the second order
    flagged for treasury with a cumulative cost of 1,010; each refusal
    above, by its sentence; a recruit of `{"siege":300000000}` is
    refused for range and does not overflow into a free order, and so
    is `{"infantry":2147483647,"cavalry":2147483647,"siege":3}`, whose
    total wraps to 1 in `Int`; a split with a path across water is
    refused with the move order's sentence; a split of more than the
    army has is refused alone, and accepted when a reinforce of that
    army comes before it in the submission; `{"type":"recruit","strength":50}` and
    `{"type":"reinforce","armyId":…,"amount":50}` are accepted as today.
  - `TickSchedulerTest`: a stored payload of a typed recruit, a split
    with a path and a merge runs through a tick; the armies in the
    world have the counts; the `order_applied` events on the wire carry
    `counts`, `countsAfter` and `otherForceId`. A stored payload
    holding `{"type":"recruit","strength":5,"counts":{"cavalry":5}}`
    and `{"type":"recruit","counts":{"dragons":1}}` runs through a tick
    without an exception, and the report holds two rejections. A
    battle event for an army of two types carries `lossByType` and
    `countsAfter` as objects keyed by name, and the existing test of a
    battle event's exact keys passes unchanged.
  - `WorldRoutesTest`: `/world/meta` gives an army of 60 infantry and
    40 cavalry `strength == 100` and
    `counts == {"infantry":60,"cavalry":40,"siege":0}`, in `me.armies`
    and in `forces`.
  - `EndToEndWarTest`, new: over HTTP a player recruits cavalry and
    splits it with a path; the tick after, moves the parent to the
    hex the detachment reached; the tick after that, merges them —
    intake checks that the two stand on one hex; after each tick
    `/world/meta` shows the counts; and the world read back from the
    repository after the last tick holds the same counts.
- [ ] **Step 2: Run them** —
  `./gradlew :server:test --tests '*OrderRoutesTest*' --tests '*TickSchedulerTest*' --tests '*WorldRoutesTest*' --tests '*EndToEndWarTest*'`.
  Expected: the typed payloads are refused as malformed; `counts` is
  missing from the shapes.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the gate.** Expected: all green; every existing
  server test with its expected values untouched.
- [ ] **Step 5: Commit** — `feat(server): orders by unit type, split and merge; composition on army shapes and reports`.

### Task 8: Round close (Georg and Georg's session)

- [ ] Start the local stack from `deploy/README.md` and open the frozen
  web client on a fresh world: the map draws, a recruit and a move go
  through, a tick runs, and the army's number is its size. Then close
  the client — it keeps its own order list and re-posts the whole of
  it, and knows nothing of `counts`, `split` or `merge` — and, with
  the session's cookie, post a typed recruit, a split and a merge, and
  read the counts back from `/world/meta`. The first is the check the
  gates cannot make, and it needs a person.
- [ ] Master plan: mark round 2 of Phase 1b done. Epic table: note the
  round on Epic 5's row.
- [ ] Open round 12 (supply) with its own plan, written against the
  code this round leaves.
