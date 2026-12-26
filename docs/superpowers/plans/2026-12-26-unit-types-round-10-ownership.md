# Two-Byte Hex Ownership Implementation Plan (Round 10 — Phase 1b, round 1 of 3)

> **For agentic workers:** this round runs through the GitHub agent
> workflow, not through an in-session executor. Follow
> `docs/superpowers/agent-protocol.md`: claim the issue, work the task
> below TDD, open a PR, wait for a reviewer verdict. Steps use checkbox
> (`- [ ]`) syntax for tracking.

**Goal:** A world can hold realm ids up to 65,535 instead of 127, with no
rule changed and every existing test's expected values untouched.

**Architecture:** The owner plane stops being a bare `ByteArray` and
becomes a small class, `OwnerPlane`, whose accessor returns a plain
`Int`; the raw storage is private, so no call site can read it signed or
masked again. The per-realm scratch arrays that assume 256 slots are
sized from the realms present. The snapshot gains version 6 with a
two-byte owner plane and still reads versions 1 to 5. The chunk wire
format gains version 3 on a URL of its own, and the existing chunk URL
keeps serving version 2 to the frozen web client for worlds whose ids
fit one byte.

**Tech Stack:** Kotlin, `sim/` (pure) and `server/` (Ktor, Postgres via
Testcontainers), JUnit 5 through `kotlin.test`.

**Spec:** `docs/superpowers/specs/2026-12-26-unit-types-and-supply-design.md`
— section 7 is this round; sections 2 and 10 say what "no rule changed"
means; scripted war 11 in section 11 is this round's acceptance test.

## Global Constraints

- TDD: failing test first, watched failing for the stated reason.
- Gate after every change: `./gradlew :sim:test :server:test` (Docker
  required). GitHub Actions is still off on this repository (master plan
  Phase 0, task 0.5), so the implementer and the reviewer each run the
  gate locally and quote its summary line in the PR and in the verdict.
- **No rule changes.** In an existing test, an edit may change only the
  *form* of an owner access (section "Test edits" below). No expected
  value changes anywhere, with one named exception: the Spawn test for
  id exhaustion at 127 (Task 5).
- Realm ids are `0` for nobody and `1..65_535` for realms. Ids are still
  never reused.
- Integer-only and deterministic, as everywhere in `sim/`. No per-hex
  map lookups or boxing in a pass: a per-realm accumulator is an
  `IntArray` indexed by realm id.
- `client/` is frozen: no file under it changes in this round.
- Snapshot versions: the design names one new version for the whole
  phase; the three rounds land separately, so each takes its own —
  **6 here**, 7 for unit types, 8 for supply.

## Review Focus

The five ways this round is most likely to be wrong while its tests
pass. Each has its test in the task named.

1. **A leftover 8-bit mask**, which shows only when two realms differ by
   256: realm 257 is credited to realm 1. The acceptance world holds
   both (Tasks 2 and 5).
2. **A signed 16-bit read**, which shows only from id 32,768 up. The
   acceptance world holds realm 40,000 (Tasks 1, 2, 3, 4).
3. **A world saved before this round** must load with every owner
   intact, including an owner byte above 127 read as unsigned (Task 3).
4. **The frozen client asking for chunks of a world past 255** must get
   a clear refusal and never a wrong map, and the refusal must not be
   cached as `immutable` (Task 4).
5. **The 128th and the 256th realm of a world** — the two ids where a
   signed byte and a truncated byte go wrong on write — must own the
   land they are given (Task 5).

## File structure

| File | Change |
|---|---|
| `sim/src/main/kotlin/er/sim/OwnerPlane.kt` | **New.** The owner plane. |
| `sim/src/main/kotlin/er/sim/WorldState.kt` | `owner` becomes an `OwnerPlane`. |
| `sim/src/main/kotlin/er/sim/pass/*.kt`, `TickPipeline.kt` | Owner reads and writes in accessor form; masks gone; accumulators resized. |
| `sim/src/main/kotlin/er/sim/Snapshot.kt` | Version 6. |
| `sim/src/main/kotlin/er/sim/ChunkCodec.kt` | `encodeV2`, `encodeV3`, `fitsV2`. |
| `server/src/main/kotlin/er/server/Spawn.kt` | Id ceiling. |
| `server/src/main/kotlin/er/server/WorldRoutes.kt` | Per-realm counts; chunk routes. |
| `server/src/main/kotlin/er/server/WorldOps.kt`, `OrderRoutes.kt` | Accessor form only. |
| `sim/src/test/kotlin/er/sim/OwnerPlaneTest.kt`, `CrowdedWorldTest.kt` | **New.** |

### Test edits

126 lines in existing tests touch `owner`, and all of them were
classified for this table. `s.owner[h] = 1` (about 80 lines) keeps compiling
as it is. The forms that change, and what each becomes:

| Today | Becomes |
|---|---|
| `s.owner[h].toInt()` | `s.owner[h]` |
| `s.owner[h] = id.toByte()` | `s.owner[h] = id` |
| `owner = ByteArray(n)` in a `WorldState(...)` call | `owner = OwnerPlane(n)` |
| `a.owner.contentEquals(b.owner)`, `assertContentEquals(a.owner, b.owner)` | `a.owner == b.owner`, `assertEquals(a.owner, b.owner)` |
| `s.owner.all { … }`, `s.owner.joinToString(…)` | the same on `s.owner.toIntArray()` |
| `dos.write(s.owner)` in `SnapshotTest`'s hand-written old encoders | `dos.write(legacyOwnerBytes(s))`, a private test helper that narrows each owner to one byte |

---

### Task 1: The owner plane

**Files:**
- Create: `sim/src/main/kotlin/er/sim/OwnerPlane.kt`
- Create: `sim/src/test/kotlin/er/sim/OwnerPlaneTest.kt`
- Modify: `WorldState.kt`, every file listed by
  `grep -rnE "owner\[|\.owner\b" sim/src server/src`

**Interfaces:**
- Produces (rounds 2 and 3 build on these names):

```kotlin
class OwnerPlane(val size: Int) {
    operator fun get(hex: Int): Int             // 0 = nobody, else a realm id
    operator fun set(hex: Int, realmId: Int)    // require(realmId in 0..MAX_ID)
    fun copyOf(): OwnerPlane
    fun toIntArray(): IntArray
    override fun equals(other: Any?): Boolean   // by content
    override fun hashCode(): Int
    companion object { const val MAX_ID = 65_535 }
}
// WorldState.owner: OwnerPlane
```

The storage is private and is the implementer's choice.

- [ ] **Step 1: Write the failing test** — `OwnerPlaneTest`:

```kotlin
@Test fun `a hex holds any realm id from nobody to the ceiling`() {
    val p = OwnerPlane(6)
    val ids = intArrayOf(0, 1, 200, 257, 40_000, 65_535)
    for (h in ids.indices) p[h] = ids[h]
    assertContentEquals(ids, p.toIntArray())
}
@Test fun `an id outside the range is refused`() {
    val p = OwnerPlane(1)
    assertFailsWith<IllegalArgumentException> { p[0] = -1 }
    assertFailsWith<IllegalArgumentException> { p[0] = 65_536 }
}
@Test fun `a copy is equal and independent`() {
    val a = OwnerPlane(2).also { it[1] = 40_000 }
    val b = a.copyOf()
    assertEquals(a, b); assertEquals(a.hashCode(), b.hashCode())
    b[1] = 7
    assertEquals(40_000, a[1]); assertNotEquals(a, b)
}
```

- [ ] **Step 2: Run it** — `./gradlew :sim:test --tests '*OwnerPlaneTest*'`.
  Expected: does not compile, `OwnerPlane` unresolved.
- [ ] **Step 3: Implement `OwnerPlane`; change `WorldState.owner` to it**
  (constructor and `WorldState.empty`). Bring every main and test call
  site into accessor form. Writes lose `.toByte()`; reads lose
  `.toInt()`. **Leave every `and 0xFF` and every `IntArray(256)` where it
  is** — Task 2 removes them against a failing test. `Snapshot` and
  `ChunkCodec` narrow each owner to one byte on write, and `Snapshot`
  widens each byte as unsigned on read, so neither format changes in
  this task.
- [ ] **Step 4: Run the gate.** Expected: all green, the new tests
  included. Then
  `grep -rnE "owner\[[^]]*\]\.to(Int|Byte)\(\)" sim/src server/src` —
  expected: no output.
- [ ] **Step 5: Commit** — `refactor(sim): hex ownership behind OwnerPlane`.

The PR description states the parity claim: which existing test files
changed, and that each change is one of the forms in "Test edits".

### Task 2: A crowded world through every pass

**Files:**
- Create: `sim/src/test/kotlin/er/sim/CrowdedWorldTest.kt`
- Modify: `pass/IncomePass.kt` (the 256-slot array),
  `pass/FrontPass.kt` (`MAX_EMPIRES`), `pass/BattlePass.kt` (two masks)

**Interfaces:**
- Consumes: `OwnerPlane` from Task 1.
- Produces: the fixture below, reused by Task 3. On today's code with
  ids 1 to 4 in place of these, the fixture gives income 3 to each realm
  and keeps all four at 120 hexes through twenty ticks, so a different
  result here is the ids' doing.

```kotlin
/** 40×12 plains. Four realms side by side, each a band ten hexes wide. */
val CROWDED_IDS = intArrayOf(1, 200, 257, 40_000)
fun crowdedWorld(): WorldState
// band k is x in 10k until 10k+10, every hex owned by CROWDED_IDS[k] at control 100;
// its capital is hex (10k + 5, 6); one army of strength 100 stands on each capital;
// each realm has treasury 1000.
fun capitalOf(s: WorldState, realmId: Int): Int
```

Why these ids: 200 is misread by a signed byte, 257 collides with 1
under an 8-bit mask, 40,000 is misread by a signed 16-bit value.

- [ ] **Step 1: Write the failing tests.**

```kotlin
@Test fun `each realm is paid for its own land and nobody else's`() {
    val s = crowdedWorld(); val r = TickReport(s.tick)
    IncomePass.run(s, Tuning(), r)
    // 120 plains hexes × 3, divided by 100
    for (id in CROWDED_IDS) assertEquals(3, r.empire(id).income, "realm $id")
}
@Test fun `a realm stands at home on its own land against the realm 256 below it`() {
    val s = crowdedWorld()
    assertTrue(BattlePass.atHome(s, capitalOf(s, 257), own = 257, x = 1))
    assertFalse(BattlePass.trespassing(s, capitalOf(s, 257), own = 257, x = 1))
}
@Test fun `twenty ticks run with the invariants on, twice the same`() {
    fun war() = crowdedWorld().also { s -> repeat(20) { TickPipeline.tick(s, emptyList(), Tuning()) } }
    val a = war(); val b = war()
    assertEquals(a.owner, b.owner)
    assertContentEquals(a.control, b.control)
    assertTrue(a.owner.toIntArray().toSet().containsAll(CROWDED_IDS.toList()))
}
```

- [ ] **Step 2: Run them** —
  `./gradlew :sim:test --tests '*CrowdedWorldTest*'`. Expected: the
  income test fails with `ArrayIndexOutOfBoundsException` at index 257;
  the at-home test fails its first assertion; the twenty-tick test fails
  with the same exception.
- [ ] **Step 3: Make them pass.** Size `IncomePass`'s income array and
  `FrontPass`'s enemy sums as `IntArray(largest realm id in s.empires + 1)`;
  delete `MAX_EMPIRES`. Remove `and 0xFF` from the two owner reads in
  `BattlePass`.
- [ ] **Step 4: Run the gate.** Expected: all green. Then
  `grep -rnE "IntArray\(256\)|MAX_EMPIRES" sim/src/main` — expected: no
  output.
- [ ] **Step 5: Commit** — `fix(sim): per-realm sums no longer assume 256 realms`.

### Task 3: Snapshot version 6

**Files:**
- Modify: `sim/src/main/kotlin/er/sim/Snapshot.kt`,
  `sim/src/test/kotlin/er/sim/SnapshotTest.kt`, `CrowdedWorldTest.kt`

**Interfaces:**
- Produces: `Snapshot.VERSION == 6`. In version 6 the owner plane is two
  bytes per hex, big-endian, unsigned, in the place the one-byte plane
  had. Nothing else in the layout changes. Versions 1 to 5 read one
  unsigned byte per hex.

- [ ] **Step 1: Write the failing tests.** Before touching the encoder,
  copy its current body into `SnapshotTest` as `encodeV5`, beside the
  existing `encodeV1`…`encodeV4`.

```kotlin
@Test fun `a v6 snapshot round-trips owners beyond one byte`() {
    val s = sample()
    val ids = intArrayOf(0, 1, 200, 257, 40_000, 65_535)
    for (id in ids) if (id != 0) s.empires += Empire(id, "R$id", capitalHex = 0, treasury = 0)
    for (h in ids.indices) { s.owner[h] = ids[h]; s.control[h] = if (ids[h] == 0) 0 else 50 }
    assertEquals(s.owner, Snapshot.decode(Snapshot.encode(s)).owner)
}
@Test fun `a v5 snapshot decodes with its owners widened and unsigned`() {
    val s = sample().also { it.empires += Empire(200, "R200", 0, 0); it.owner[0] = 200; it.control[0] = 50 }
    assertEquals(200, Snapshot.decode(encodeV5(s)).owner[0])
}
@Test fun `the snapshot version is 6`() = assertEquals(6, Snapshot.VERSION)
```

  And in `CrowdedWorldTest`:

```kotlin
@Test fun `a war saved and loaded mid-way ends as the unbroken war does`() {
    val whole = crowdedWorld().also { s -> repeat(20) { TickPipeline.tick(s, emptyList(), Tuning()) } }
    val half = crowdedWorld().also { s -> repeat(10) { TickPipeline.tick(s, emptyList(), Tuning()) } }
    val resumed = Snapshot.decode(Snapshot.encode(half)).also { s -> repeat(10) { TickPipeline.tick(s, emptyList(), Tuning()) } }
    assertEquals(whole.owner, resumed.owner)
    assertContentEquals(whole.control, resumed.control)
}
```

- [ ] **Step 2: Run them.** Expected: the round trip fails on the owner
  planes (257 comes back as 1); the version test fails `expected 6`; the
  mid-way war fails because owners 257 and 40,000 do not survive the
  save. The v5 test passes already and must keep passing.
- [ ] **Step 3: Implement version 6** in `encode` and `decode`.
- [ ] **Step 4: Run the gate.** Expected: all green, the existing
  version 1 to 5 tests included.
- [ ] **Step 5: Commit** — `feat(sim): snapshot v6 — two-byte owner plane`.

### Task 4: Chunk version 3, and the old route's refusal

**Files:**
- Modify: `sim/src/main/kotlin/er/sim/ChunkCodec.kt`,
  `server/src/main/kotlin/er/server/WorldRoutes.kt`
- Test: `sim/src/test/kotlin/er/sim/ChunkCodecTest.kt`,
  `server/src/test/kotlin/er/server/WorldRoutesTest.kt`

**Interfaces:**
- Produces:

```kotlin
object ChunkCodec {
    fun encodeV2(s: WorldState, cx: Int, cy: Int): ByteArray  // today's `encode`, renamed; requires fitsV2(s)
    fun encodeV3(s: WorldState, cx: Int, cy: Int): ByteArray
    fun fitsV2(s: WorldState): Boolean                        // every realm id in s.empires <= 255
}
```

  Version 3 keeps the 16-byte header with the version word 3, and has
  five bytes a hex: terrain, owner high byte, owner low byte, control,
  edges. Phase 2 may reshape it when it fixes `/api/v1`.

  Routes: `GET /world/chunks/{cx}/{cy}` serves version 2 as today while
  `fitsV2`; otherwise it answers `409 Conflict` with the JSON body
  `{"error":"chunk_v3_required"}` and without the `immutable`
  `Cache-Control` header. `GET /world/chunks/v3/{cx}/{cy}` serves
  version 3 for any world, with the caching rules of the old route and
  an ETag that differs from the old route's for the same chunk.

- [ ] **Step 1: Write the failing tests.**

```kotlin
// ChunkCodecTest
@Test fun `a v3 chunk is five bytes a hex with a two-byte owner`() {
    val s = WorldState.empty(64, 64, 1).also {
        it.empires += Empire(40_000, "R", capitalHex = 0, treasury = 0)
        it.terrain[0] = Terrain.PLAINS.toByte(); it.owner[0] = 40_000; it.control[0] = 77
    }
    val b = ChunkCodec.encodeV3(s, 0, 0)
    assertEquals(16 + 64 * 64 * 5, b.size)
    assertEquals(3, readInt32BE(b, 12))
    assertContentEquals(
        byteArrayOf(Terrain.PLAINS.toByte(), 0x9C.toByte(), 0x40, 77, 0), b.copyOfRange(16, 21))
}
@Test fun `a world fits v2 until a realm id passes 255`() {
    val s = WorldState.empty(4, 4, 1)
    s.empires += Empire(255, "A", 0, 0); assertTrue(ChunkCodec.fitsV2(s))
    s.empires += Empire(256, "B", 0, 0); assertFalse(ChunkCodec.fitsV2(s))
    assertFailsWith<IllegalArgumentException> { ChunkCodec.encodeV2(s, 0, 0) }
}
```

  `WorldRoutesTest`, new, on a world holding realms 1 and 257, placed
  directly in the test's world state: the old chunk URL
  answers 409 with `chunk_v3_required` in the body and no `immutable` in
  `Cache-Control`; the v3 URL answers 200 with `16 + 64 * 64 * 5` bytes.
  On a world of ids up to 255, the two URLs give different ETags for
  chunk 0,0.
- [ ] **Step 2: Run them.** Expected: do not compile, `encodeV3` and
  `fitsV2` unresolved.
- [ ] **Step 3: Implement.** Rename `encode` to `encodeV2` and update its
  callers; the existing chunk tests change that name and nothing else.
- [ ] **Step 4: Run the gate.** Expected: all green.
- [ ] **Step 5: Commit** — `feat: chunk v3 with two-byte owners; v2 stays for one-byte worlds`.

### Task 5: The server counts and allocates beyond one byte

This task comes last on purpose. Until Task 4 has merged, the old chunk
route would draw a wrong map for a world past 255, so nothing before it
may let a world get there.


**Files:**
- Modify: `server/src/main/kotlin/er/server/Spawn.kt` (`MAX_EMPIRE_ID`),
  `WorldRoutes.kt` (`areaByOwner`, `citiesHeld`, the two `e.id and 0xFF`
  indexes, the city's `ownerEmpireId`)
- Test: `server/src/test/kotlin/er/server/SpawnTest.kt`,
  `WorldRoutesTest.kt`, `OrderRoutesTest.kt`

**Interfaces:**
- Consumes: `OwnerPlane.MAX_ID`.
- Produces: `Spawn`'s ceiling is `OwnerPlane.MAX_ID`. `/world/meta`
  reports `area` and `cities` per realm for any id.

- [ ] **Step 1: Write the failing tests.**
  - `SpawnTest`: rename `throws when all 127 empire ids are exhausted`
    to `throws when every empire id is used` and fill ids
    `1..OwnerPlane.MAX_ID` — the round's one changed expectation.
  - `SpawnTest`, new, on `MapGen.generate(42L, 200, 140)` with
    eliminated stub empires (`capitalHex = Empire.NO_CAPITAL`) holding
    the ids: with 1..127 taken, `spawnEmpire` returns an empire with id
    128 and `s.owner[it.capitalHex] == 128`; with 1..255 taken, id 256
    and `s.owner[it.capitalHex] == 256`.
  - `WorldRoutesTest`, new: a world holding realms 1 and 257, with a
    different number of hexes each and one discovered city on realm
    257's land. `GET /world/meta` gives each realm its own `area`,
    realm 257 `cities == 1` and realm 1 `cities == 0`, and the city's
    `ownerEmpireId == 257`.
  - `OrderRoutesTest`, new: realm 257 may queue a garrison on a hex it
    owns; realm 1 is refused the same hex with `hex … not yours`.
- [ ] **Step 2: Run them** —
  `./gradlew :server:test --tests '*SpawnTest*' --tests '*WorldRoutesTest*' --tests '*OrderRoutesTest*'`.
  Expected: the two new Spawn tests fail on capacity exhausted; the
  meta test fails with realm 1 credited with realm 257's land and city.
  The renamed exhaustion test and the order test pass already and stay
  as guards.
- [ ] **Step 3: Implement.** Raise the ceiling; correct the comment
  above `lowestUnusedEmpireId`, which still explains the 127 limit.
  Index the two per-realm counts by realm id, sized as in Task 2.
- [ ] **Step 4: Run the gate.** Expected: all green. Then
  `grep -rn "0xFF" server/src/main` — expected: no line that reads an
  owner or indexes by a realm id.
- [ ] **Step 5: Commit** — `fix(server): realm ids beyond one byte in spawn and meta`.

### Task 6: Round close (Georg and Georg's session)

- [ ] Start the local stack from `deploy/README.md` and open the frozen
  web client on a fresh world: the map draws, a recruit and a move go
  through, a tick runs. This is the one check the gates cannot make,
  and it needs a person.
- [ ] Master plan: mark round 1 of Phase 1b done. Epic table: note the
  round on Epic 5's row.
- [ ] Open round 11 (unit types) with its own plan, written against the
  code this round leaves.
