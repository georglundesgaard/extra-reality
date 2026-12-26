# Extra Reality MVP Implementation Plan (Epic 1)

> **Status: ✅ Shipped (2026-08-21).** All 29 tasks implemented and merged (PRs #45–#73), plus the
> MVP-feedback Round 1 follow-ups ([2026-08-19-mvp-feedback-round-1.md](2026-08-19-mvp-feedback-round-1.md),
> PRs #83–#89, #91). Non-blocking review findings live in the
> Post-MVP polish backlog epic.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A persistent invite-only browser strategy world where 5–20 friends fight a multi-week war over a ~1M-hex continent with blanket-style territorial control.

**Architecture:** A pure, deterministic Kotlin simulation core (`sim`) runs a fixed pipeline of rule passes over flat byte arrays each tick. A Ktor server (`server`) owns auth, order intake, the tick scheduler, and PostgreSQL persistence (entities as tables, world grid as compressed snapshots). A TypeScript + PixiJS SPA (`client`) renders the control field from binary chunks and submits orders; it works first-class on both desktop and mobile browsers.

**Tech Stack:** Kotlin 2.x (JVM 21), Gradle (Kotlin DSL), JUnit 5, Ktor 3, HikariCP + Flyway + PostgreSQL 16, Testcontainers, kotlinx.serialization (server only), Vite + TypeScript 5 + PixiJS 8, Vitest.

**Spec:** `docs/superpowers/specs/2026-08-18-extra-reality-design.md` — read it before starting any task.

## Global Constraints

- **TDD everywhere:** every task writes the failing test first, sees it fail, implements, sees it pass, commits. Only visual rendering steps are exempt (verified by eye).
- **`sim` has zero dependencies** beyond the Kotlin stdlib (test deps allowed). It never imports from `server`. Enforced by Gradle module boundaries.
- **Determinism:** all simulation math is integer math; the only RNG is `java.util.SplittableRandom(seed + tick)` used where a task explicitly says so. Same snapshot + same orders ⇒ byte-identical state.
- **Tuning constants** live only in `sim/src/main/kotlin/er/sim/Tuning.kt` (data class with defaults). No magic numbers inside passes; tests assert behaviors, not tuning values.
- **World size (MVP):** 1200 × 840 hexes (= 1,008,000). Dev world: 200 × 140.
- **Chunks:** 64 × 64 hexes; 3 bytes per hex (terrain, owner, control).
- **Terrain ids:** WATER=0 (impassable, income 0), PLAINS=1, FOREST=2, HILLS=3, MOUNTAIN=4.
- **Empire ids:** byte; 0 = neutral. Hex rule: `control > 0 ⇔ owner != 0`.
- **Mobile + desktop are both first-class:** no hover-only interactions; touch parity for every mouse interaction; target 60 fps pan/zoom on a mid-range phone.
- **Art licensing:** CC0 preferred, CC BY allowed with per-file attribution in `client/CREDITS.md`; never NC/ND.
- **Commits:** small, per green test cycle, message style `feat(sim): ...`, `feat(server): ...`, `feat(client): ...`, `test: ...`, `chore: ...`.
- **Hex grid geometry:** pointy-top hexes in **odd-r offset coordinates** (row-based offset, odd rows shifted right). All neighbor math goes through `Hexes` — nothing else computes neighbors.

## Epic structure

This file is **Epic 1: MVP** — the only epic with concrete tasks. Future epics are listed in `docs/superpowers/plans/2026-08-18-epics.md` as stubs; their tasks will be brainstormed later. Do not implement anything from future epics.

## File structure

```
extra-reality/
  settings.gradle.kts, build.gradle.kts, gradle.properties
  sim/                                  # pure Kotlin, zero deps
    src/main/kotlin/er/sim/
      Hexes.kt          # hex id packing + odd-r neighbors + distance
      Terrain.kt        # terrain id constants
      Tuning.kt         # all tuning constants, data class with defaults
      WorldState.kt     # flat arrays + entity lists + empires
      Entities.kt       # Empire, Army, Garrison
      Orders.kt         # sealed Order types
      TickReport.kt     # per-tick outcome record
      Snapshot.kt       # binary snapshot encode/decode (gzip)
      ChunkCodec.kt     # 64×64 binary chunk encoding
      MapGen.kt         # seeded continent generator → tick-0 state
      pass/IncomePass.kt
      pass/MovementPass.kt
      pass/EmissionPass.kt
      pass/FrontPass.kt
      pass/SupplyDecayPass.kt
      pass/CapturePass.kt
      TickPipeline.kt   # fixed pass order + invariants + determinism
    src/test/kotlin/er/sim/...          # mirrors main
  server/                               # Ktor, depends on sim
    src/main/kotlin/er/server/
      Main.kt           # entrypoint: `serve` | `create-account` | `genworld`
      Config.kt         # HOCON config → AppConfig (incl. Tuning overrides)
      Db.kt             # HikariCP + Flyway bootstrap
      WorldRepo.kt      # snapshots, empires, armies, garrisons, orders, ticks
      Accounts.kt       # bcrypt account create/verify
      AuthRoutes.kt     # POST /auth/login, session cookie
      WorldRoutes.kt    # GET /world/meta, GET /world/chunks/{x}/{y}
      OrderRoutes.kt    # POST/GET /orders + validation + DTO↔sim mapping
      Events.kt         # WebSocket /events doorbell
      TickScheduler.kt  # timed tick loop, transactional commit
      Spawn.kt          # new-empire placement (capital, blanket, army)
    src/main/resources/db/migration/V1__init.sql
    src/main/resources/application.conf
    src/test/kotlin/er/server/...       # Ktor testApplication + Testcontainers
  client/                               # Vite + TS + PixiJS SPA
    src/chunk.ts        # binary chunk decoder (mirrors ChunkCodec)
    src/net.ts          # REST + WebSocket client, stale-tick handling
    src/store.ts        # client state: meta, chunks, selection, pending orders
    src/orders.ts       # order construction state machine
    src/map.ts          # PixiJS chunk-texture renderer
    src/input.ts        # pan/zoom/tap for mouse + touch (pinch)
    src/ui/panel.ts     # empire panel (slide-up sheet on mobile)
    src/ui/report.ts    # tick report feed + countdown
    src/main.ts, index.html, styles.css
    src/assets/         # CC icons; CREDITS.md at client/CREDITS.md
    test/ (vitest): chunk.test.ts, orders.test.ts, net.test.ts, store.test.ts
  deploy/
    Dockerfile, docker-compose.yml, Caddyfile
```

Task order: Phase A (sim foundations, Tasks 1–5) → Phase B (tick pipeline, Tasks 6–14) → Phase C (server, Tasks 15–21) → Phase D (client, Tasks 22–27) → Phase E (ship, Tasks 28–29). Later tasks consume interfaces from earlier ones; each task's **Interfaces** block states exactly what.

---

### Task 1: Gradle skeleton with `sim` module and first test

**Files:**
- Create: `settings.gradle.kts`, `build.gradle.kts`, `gradle.properties`, `sim/build.gradle.kts`
- Create: `sim/src/main/kotlin/er/sim/Terrain.kt`
- Test: `sim/src/test/kotlin/er/sim/TerrainTest.kt`

**Interfaces:**
- Consumes: nothing.
- Produces: Gradle build with `:sim` module (Kotlin 2.x, JVM 21, JUnit 5); `object Terrain { const val WATER=0; PLAINS=1; FOREST=2; HILLS=3; MOUNTAIN=4; const val COUNT=5 }` (all `Int` consts, stored as bytes in arrays).

- [x] **Step 1: Scaffold Gradle files**

`settings.gradle.kts`:
```kotlin
rootProject.name = "extra-reality"
include("sim", "server")
```

`build.gradle.kts` (root):
```kotlin
plugins { kotlin("jvm") version "2.0.21" apply false }
subprojects { group = "er"; version = "0.1.0" }
```

`gradle.properties`:
```properties
org.gradle.jvmargs=-Xmx2g
kotlin.code.style=official
```

`sim/build.gradle.kts`:
```kotlin
plugins { kotlin("jvm") }
kotlin { jvmToolchain(21) }
dependencies {
    testImplementation(kotlin("test"))
    testImplementation("org.junit.jupiter:junit-jupiter:5.11.3")
    testRuntimeOnly("org.junit.platform:junit-platform-launcher")
}
tasks.test { useJUnitPlatform() }
```

Create an empty `server/build.gradle.kts` containing only `plugins { kotlin("jvm") }` so `include("server")` resolves; Task 14 fills it in. Run `gradle wrapper --gradle-version 8.10` (or copy a wrapper) so `./gradlew` exists.

- [x] **Step 2: Write the failing test**

`sim/src/test/kotlin/er/sim/TerrainTest.kt`:
```kotlin
package er.sim

import kotlin.test.Test
import kotlin.test.assertEquals

class TerrainTest {
    @Test fun `terrain ids are stable and byte-sized`() {
        assertEquals(0, Terrain.WATER)
        assertEquals(1, Terrain.PLAINS)
        assertEquals(2, Terrain.FOREST)
        assertEquals(3, Terrain.HILLS)
        assertEquals(4, Terrain.MOUNTAIN)
        assertEquals(5, Terrain.COUNT)
    }
}
```

- [x] **Step 3: Run test to verify it fails**

Run: `./gradlew :sim:test --tests 'er.sim.TerrainTest'`
Expected: compilation FAILS with "Unresolved reference: Terrain".

- [x] **Step 4: Write minimal implementation**

`sim/src/main/kotlin/er/sim/Terrain.kt`:
```kotlin
package er.sim

object Terrain {
    const val WATER = 0
    const val PLAINS = 1
    const val FOREST = 2
    const val HILLS = 3
    const val MOUNTAIN = 4
    const val COUNT = 5
}
```

- [x] **Step 5: Run test to verify it passes**

Run: `./gradlew :sim:test --tests 'er.sim.TerrainTest'`
Expected: PASS.

- [x] **Step 6: Commit**

```bash
git add settings.gradle.kts build.gradle.kts gradle.properties gradlew gradlew.bat gradle/ sim/ server/build.gradle.kts
git commit -m "chore: gradle skeleton with sim module and terrain constants"
```

---

### Task 2: Hex ids, odd-r neighbors, distance

**Files:**
- Create: `sim/src/main/kotlin/er/sim/Hexes.kt`
- Test: `sim/src/test/kotlin/er/sim/HexesTest.kt`

**Interfaces:**
- Consumes: nothing.
- Produces:
```kotlin
object Hexes {
    fun id(x: Int, y: Int, width: Int): Int            // y * width + x
    fun x(id: Int, width: Int): Int
    fun y(id: Int, width: Int): Int
    /** Writes up to 6 in-bounds neighbor ids into out; returns count. */
    fun neighbors(id: Int, width: Int, height: Int, out: IntArray): Int
    fun distance(a: Int, b: Int, width: Int): Int      // hex (cube) distance
}
```

- [x] **Step 1: Write the failing test**

`sim/src/test/kotlin/er/sim/HexesTest.kt`:
```kotlin
package er.sim

import kotlin.test.Test
import kotlin.test.assertEquals

class HexesTest {
    private val w = 10; private val h = 8

    @Test fun `id packing roundtrips`() {
        val id = Hexes.id(7, 3, w)
        assertEquals(37, id)
        assertEquals(7, Hexes.x(id, w))
        assertEquals(3, Hexes.y(id, w))
    }

    @Test fun `interior hex has 6 neighbors, even and odd rows differ`() {
        val out = IntArray(6)
        // even row y=2: NW/NE use x-1,x
        val nEven = Hexes.neighbors(Hexes.id(4, 2, w), w, h, out)
        assertEquals(6, nEven)
        val even = out.take(6).toSet()
        assertEquals(setOf(
            Hexes.id(3, 2, w), Hexes.id(5, 2, w),   // W, E
            Hexes.id(3, 1, w), Hexes.id(4, 1, w),   // NW, NE
            Hexes.id(3, 3, w), Hexes.id(4, 3, w),   // SW, SE
        ), even)
        // odd row y=3: NW/NE use x,x+1
        Hexes.neighbors(Hexes.id(4, 3, w), w, h, out)
        val odd = out.take(6).toSet()
        assertEquals(setOf(
            Hexes.id(3, 3, w), Hexes.id(5, 3, w),
            Hexes.id(4, 2, w), Hexes.id(5, 2, w),
            Hexes.id(4, 4, w), Hexes.id(5, 4, w),
        ), odd)
    }

    @Test fun `corner hex clips out-of-bounds neighbors`() {
        val out = IntArray(6)
        val n = Hexes.neighbors(Hexes.id(0, 0, w), w, h, out)
        assertEquals(2, n) // E and SE only (even row 0: SW=x-1 is off-grid)
    }

    @Test fun `distance is symmetric and matches known values`() {
        val a = Hexes.id(2, 2, w); val b = Hexes.id(5, 5, w)
        assertEquals(Hexes.distance(b, a, w), Hexes.distance(a, b, w))
        assertEquals(0, Hexes.distance(a, a, w))
        assertEquals(1, Hexes.distance(Hexes.id(4, 2, w), Hexes.id(5, 2, w), w))
        assertEquals(5, Hexes.distance(a, b, w))  // verified by BFS over neighbors
    }
}
```

- [x] **Step 2: Run test to verify it fails**

Run: `./gradlew :sim:test --tests 'er.sim.HexesTest'`
Expected: compilation FAILS with "Unresolved reference: Hexes".

- [x] **Step 3: Write minimal implementation**

`sim/src/main/kotlin/er/sim/Hexes.kt`:
```kotlin
package er.sim

/** Pointy-top hexes, odd-r offset coordinates. All neighbor math lives here. */
object Hexes {
    fun id(x: Int, y: Int, width: Int): Int = y * width + x
    fun x(id: Int, width: Int): Int = id % width
    fun y(id: Int, width: Int): Int = id / width

    // dx per direction, for even rows and odd rows: W, E, NW, NE, SW, SE
    private val EVEN_DX = intArrayOf(-1, 1, -1, 0, -1, 0)
    private val ODD_DX = intArrayOf(-1, 1, 0, 1, 0, 1)
    private val DY = intArrayOf(0, 0, -1, -1, 1, 1)

    fun neighbors(id: Int, width: Int, height: Int, out: IntArray): Int {
        val x = x(id, width); val y = y(id, width)
        val dxs = if (y % 2 == 0) EVEN_DX else ODD_DX
        var n = 0
        for (d in 0 until 6) {
            val nx = x + dxs[d]; val ny = y + DY[d]
            if (nx in 0 until width && ny in 0 until height) out[n++] = id(nx, ny, width)
        }
        return n
    }

    private fun cubeQ(x: Int, y: Int): Int = x - (y - (y and 1)) / 2

    fun distance(a: Int, b: Int, width: Int): Int {
        val aq = cubeQ(x(a, width), y(a, width)); val ar = y(a, width)
        val bq = cubeQ(x(b, width), y(b, width)); val br = y(b, width)
        val dq = aq - bq; val dr = ar - br
        return (kotlin.math.abs(dq) + kotlin.math.abs(dr) + kotlin.math.abs(dq + dr)) / 2
    }
}
```

- [x] **Step 4: Run test to verify it passes**

Run: `./gradlew :sim:test --tests 'er.sim.HexesTest'`
Expected: PASS (4 tests).

- [x] **Step 5: Commit**

```bash
git add sim/src
git commit -m "feat(sim): hex id packing, odd-r neighbors, cube distance"
```

---

### Task 3: Tuning, entities, WorldState

**Files:**
- Create: `sim/src/main/kotlin/er/sim/Tuning.kt`, `sim/src/main/kotlin/er/sim/Entities.kt`, `sim/src/main/kotlin/er/sim/WorldState.kt`
- Test: `sim/src/test/kotlin/er/sim/WorldStateTest.kt`

**Interfaces:**
- Consumes: `Terrain`, `Hexes`.
- Produces:
```kotlin
data class Tuning(
    val terrainIncome: IntArray = intArrayOf(0, 3, 2, 2, 1),      // per terrain id
    val terrainMoveCost: IntArray = intArrayOf(-1, 1, 2, 2, 4),   // -1 = impassable
    val armyMovePointsPerTick: Int = 30,
    val emissionRadiusBase: Int = 8,
    val emissionRadiusMax: Int = 15,
    val emissionStrengthDivisor: Int = 50,   // radius = base + strength/divisor, capped
    val frontNeighborhoodRadius: Int = 3,
    val frontNoiseAmplitude: Int = 2,
    val supplyFreeRadius: Int = 40,          // hexes from anchor with zero decay
    val decayPerTick: Int = 3,               // control lost per tick beyond supply
    val armyUpkeepPerStrength: Int = 2,      // per 100 strength, per tick
    val garrisonUpkeepPerStrength: Int = 1,
    val armyCostPerStrength: Int = 10,
    val garrisonCostPerStrength: Int = 8,
    val incomeDivisor: Int = 100,            // treasury gain = hexIncomeSum / divisor
    val starterTreasury: Int = 5000,
    val starterArmyStrength: Int = 100,
    val spawnBlanketRadius: Int = 30,
)

class Empire(val id: Int, var name: String, var capitalHex: Int,
             var treasury: Int, var eliminated: Boolean = false)
class Army(val id: Int, val empireId: Int, var hex: Int, var strength: Int,
           val path: ArrayDeque<Int> = ArrayDeque())
class Garrison(val id: Int, val empireId: Int, val hex: Int, var strength: Int)

class WorldState(
    val width: Int, val height: Int,
    val terrain: ByteArray,      // size width*height
    val owner: ByteArray,
    val control: ByteArray,      // unsigned: read via control[i].toInt() and 0xFF
    val empires: MutableList<Empire>,
    val armies: MutableList<Army>,
    val garrisons: MutableList<Garrison>,
    var tick: Long, val seed: Long, var nextEntityId: Int,
) {
    val size get() = width * height
    fun empire(id: Int): Empire? = empires.firstOrNull { it.id == id }
    companion object { fun empty(width: Int, height: Int, seed: Long): WorldState }
}
```
`empty()` returns an all-WATER, all-neutral world with no entities, `tick=0`, `nextEntityId=1`.

- [x] **Step 1: Write the failing test**

`sim/src/test/kotlin/er/sim/WorldStateTest.kt`:
```kotlin
package er.sim

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class WorldStateTest {
    @Test fun `empty world is neutral water`() {
        val s = WorldState.empty(10, 8, seed = 42L)
        assertEquals(80, s.size)
        assertTrue(s.terrain.all { it.toInt() == Terrain.WATER })
        assertTrue(s.owner.all { it.toInt() == 0 })
        assertTrue(s.control.all { it.toInt() == 0 })
        assertEquals(0L, s.tick)
        assertEquals(1, s.nextEntityId)
    }

    @Test fun `tuning defaults are self-consistent`() {
        val t = Tuning()
        assertEquals(Terrain.COUNT, t.terrainIncome.size)
        assertEquals(Terrain.COUNT, t.terrainMoveCost.size)
        assertEquals(-1, t.terrainMoveCost[Terrain.WATER])
    }

    @Test fun `empire lookup by id`() {
        val s = WorldState.empty(4, 4, 1L)
        s.empires += Empire(id = 3, name = "Red", capitalHex = 5, treasury = 100)
        assertEquals("Red", s.empire(3)?.name)
        assertEquals(null, s.empire(9))
    }
}
```

- [x] **Step 2: Run test to verify it fails**

Run: `./gradlew :sim:test --tests 'er.sim.WorldStateTest'`
Expected: compilation FAILS (unresolved `WorldState`, `Tuning`, `Empire`).

- [x] **Step 3: Write minimal implementation**

Create the three files exactly as specified in **Produces** above; `WorldState.empty`:
```kotlin
companion object {
    fun empty(width: Int, height: Int, seed: Long): WorldState = WorldState(
        width, height,
        ByteArray(width * height), ByteArray(width * height), ByteArray(width * height),
        mutableListOf(), mutableListOf(), mutableListOf(),
        tick = 0L, seed = seed, nextEntityId = 1,
    )
}
```

- [x] **Step 4: Run test to verify it passes**

Run: `./gradlew :sim:test --tests 'er.sim.WorldStateTest'`
Expected: PASS (3 tests).

- [x] **Step 5: Commit**

```bash
git add sim/src
git commit -m "feat(sim): tuning constants, entities, world state arrays"
```

---

### Task 4: Orders and TickReport types

**Files:**
- Create: `sim/src/main/kotlin/er/sim/Orders.kt`, `sim/src/main/kotlin/er/sim/TickReport.kt`
- Test: `sim/src/test/kotlin/er/sim/OrdersTest.kt`

**Interfaces:**
- Consumes: nothing.
- Produces:
```kotlin
sealed class Order { abstract val empireId: Int }
data class MoveArmy(override val empireId: Int, val armyId: Int, val path: List<Int>) : Order()
data class RecruitArmy(override val empireId: Int, val strength: Int) : Order()
data class ReinforceArmy(override val empireId: Int, val armyId: Int, val amount: Int) : Order()
data class BuildGarrison(override val empireId: Int, val hex: Int, val strength: Int) : Order()
data class DisbandArmy(override val empireId: Int, val armyId: Int) : Order()
data class DisbandGarrison(override val empireId: Int, val garrisonId: Int) : Order()

class EmpireReport { var income = 0; var upkeep = 0; var hexesGained = 0; var hexesLost = 0
                     val notes = mutableListOf<String>() }
class TickReport(val tick: Long) {
    val perEmpire = mutableMapOf<Int, EmpireReport>()
    val changedChunks = sortedSetOf<Int>()
    fun empire(id: Int): EmpireReport = perEmpire.getOrPut(id) { EmpireReport() }
    /** Call whenever owner/control changes at hex. chunksX = ceil(width/64). */
    fun touch(hex: Int, width: Int) {
        val cx = (hex % width) / 64; val cy = (hex / width) / 64
        changedChunks.add(cy * ((width + 63) / 64) + cx)
    }
}
```

- [x] **Step 1: Write the failing test**

`sim/src/test/kotlin/er/sim/OrdersTest.kt`:
```kotlin
package er.sim

import kotlin.test.Test
import kotlin.test.assertEquals

class OrdersTest {
    @Test fun `report accumulates per empire`() {
        val r = TickReport(7L)
        r.empire(2).income += 10
        r.empire(2).income += 5
        assertEquals(15, r.perEmpire[2]!!.income)
        assertEquals(7L, r.tick)
    }

    @Test fun `touch maps hex to chunk id`() {
        val width = 130 // chunksX = ceil(130/64) = 3
        val r = TickReport(0L)
        r.touch(Hexes.id(0, 0, width), width)      // chunk 0
        r.touch(Hexes.id(64, 0, width), width)     // chunk 1
        r.touch(Hexes.id(5, 64, width), width)     // chunk 3 (row 1, col 0)
        assertEquals(setOf(0, 1, 3), r.changedChunks.toSet())
    }
}
```

- [x] **Step 2: Run test to verify it fails**

Run: `./gradlew :sim:test --tests 'er.sim.OrdersTest'`
Expected: compilation FAILS (unresolved `TickReport`).

- [x] **Step 3: Write minimal implementation** — create the two files exactly as in **Produces**.

- [x] **Step 4: Run test to verify it passes**

Run: `./gradlew :sim:test --tests 'er.sim.OrdersTest'`
Expected: PASS (2 tests).

- [x] **Step 5: Commit**

```bash
git add sim/src
git commit -m "feat(sim): order types and tick report with chunk touch-tracking"
```

---

### Task 5: Snapshot encode/decode

**Files:**
- Create: `sim/src/main/kotlin/er/sim/Snapshot.kt`
- Test: `sim/src/test/kotlin/er/sim/SnapshotTest.kt`

**Interfaces:**
- Consumes: `WorldState`, entities.
- Produces:
```kotlin
object Snapshot {
    const val VERSION = 1
    fun encode(s: WorldState): ByteArray   // gzip(DataOutputStream binary)
    fun decode(bytes: ByteArray): WorldState
}
```
Format (inside gzip, big-endian via DataOutputStream): `VERSION, width, height, tick(Long), seed(Long), nextEntityId, terrain[], owner[], control[]` then counts + fields for empires (`id, nameUTF, capitalHex, treasury, eliminated`), armies (`id, empireId, hex, strength, pathSize, path...`), garrisons (`id, empireId, hex, strength`).

- [x] **Step 1: Write the failing test**

`sim/src/test/kotlin/er/sim/SnapshotTest.kt`:
```kotlin
package er.sim

import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class SnapshotTest {
    private fun sample(): WorldState {
        val s = WorldState.empty(20, 10, seed = 99L)
        s.tick = 12L; s.nextEntityId = 4
        s.terrain.fill(Terrain.PLAINS.toByte())
        s.owner[35] = 2; s.control[35] = 200.toByte()
        s.empires += Empire(2, "Blå", capitalHex = 35, treasury = 1234)
        s.armies += Army(1, 2, hex = 36, strength = 150).also { it.path.addAll(listOf(37, 38)) }
        s.garrisons += Garrison(3, 2, hex = 35, strength = 80)
        return s
    }

    @Test fun `encode-decode roundtrips byte-identically`() {
        val a = sample()
        val b = Snapshot.decode(Snapshot.encode(a))
        assertEquals(a.tick, b.tick); assertEquals(a.seed, b.seed)
        assertEquals(a.nextEntityId, b.nextEntityId)
        assertContentEquals(a.terrain, b.terrain)
        assertContentEquals(a.owner, b.owner)
        assertContentEquals(a.control, b.control)
        assertEquals("Blå", b.empire(2)?.name)
        assertEquals(listOf(37, 38), b.armies.single().path.toList())
        assertEquals(80, b.garrisons.single().strength)
        // stable encoding: encoding the decoded state is byte-identical
        assertContentEquals(Snapshot.encode(a), Snapshot.encode(b))
    }

    @Test fun `snapshot compresses uniform worlds well`() {
        val s = WorldState.empty(1200, 840, 1L)
        assertTrue(Snapshot.encode(s).size < 50_000)
    }
}
```

- [x] **Step 2: Run test to verify it fails**

Run: `./gradlew :sim:test --tests 'er.sim.SnapshotTest'`
Expected: compilation FAILS (unresolved `Snapshot`).

- [x] **Step 3: Write minimal implementation**

`Snapshot.kt` using `java.util.zip.GZIPOutputStream`/`GZIPInputStream` around `DataOutputStream`/`DataInputStream`, writing fields in exactly the order listed in **Interfaces**. Use `writeUTF` for names, `writeBoolean` for `eliminated`.

- [x] **Step 4: Run test to verify it passes**

Run: `./gradlew :sim:test --tests 'er.sim.SnapshotTest'`
Expected: PASS (2 tests).

- [x] **Step 5: Commit**

```bash
git add sim/src
git commit -m "feat(sim): gzip binary snapshot encode/decode"
```

---

### Task 6: Income & upkeep pass

**Files:**
- Create: `sim/src/main/kotlin/er/sim/pass/IncomePass.kt`
- Test: `sim/src/test/kotlin/er/sim/pass/IncomePassTest.kt`

**Interfaces:**
- Consumes: `WorldState`, `Tuning`, `TickReport`.
- Produces: `object IncomePass { fun run(s: WorldState, t: Tuning, r: TickReport) }`
  Behavior: per empire, `income = Σ terrainIncome[terrain[hex]] over owned hexes / t.incomeDivisor`; `upkeep = Σ armies (strength * armyUpkeepPerStrength / 100) + Σ garrisons (strength * garrisonUpkeepPerStrength / 100)`. `treasury += income - upkeep`. If treasury would go negative: clamp to 0 and shrink every army and garrison of that empire by 10% of strength (integer division, minimum 1 lost), note `"forces underpaid"` in the empire report.

**Test-writing guidance (applies to every pass task):** build tiny worlds (≤20×20) by hand: fill `terrain`, set `owner`/`control` directly, add entities, then call the pass once and assert on the arrays/entities. One behavior per test method.

- [x] **Step 1: Write the failing test**

`sim/src/test/kotlin/er/sim/pass/IncomePassTest.kt`:
```kotlin
package er.sim.pass

import er.sim.*
import kotlin.test.Test
import kotlin.test.assertEquals

class IncomePassTest {
    private fun world(): WorldState {
        val s = WorldState.empty(10, 10, 1L)
        s.terrain.fill(Terrain.PLAINS.toByte())          // income 3 each
        for (i in 0 until 50) { s.owner[i] = 1; s.control[i] = 100.toByte() }
        s.empires += Empire(1, "A", capitalHex = 0, treasury = 100)
        return s
    }

    @Test fun `income is terrain sum over owned hexes divided by divisor`() {
        val s = world(); val r = TickReport(1)
        IncomePass.run(s, Tuning(incomeDivisor = 10), r)
        // 50 hexes * 3 / 10 = 15 income, no forces -> no upkeep
        assertEquals(115, s.empire(1)!!.treasury)
        assertEquals(15, r.empire(1).income)
    }

    @Test fun `upkeep is charged for armies and garrisons`() {
        val s = world(); val r = TickReport(1)
        s.armies += Army(1, 1, hex = 0, strength = 200)      // 200*2/100 = 4
        s.garrisons += Garrison(2, 1, hex = 1, strength = 100) // 100*1/100 = 1
        IncomePass.run(s, Tuning(incomeDivisor = 10), r)
        assertEquals(100 + 15 - 5, s.empire(1)!!.treasury)
        assertEquals(5, r.empire(1).upkeep)
    }

    @Test fun `bankruptcy clamps treasury and shrinks forces`() {
        val s = world(); val r = TickReport(1)
        s.empire(1)!!.treasury = 0
        s.armies += Army(1, 1, hex = 0, strength = 200)
        IncomePass.run(s, Tuning(incomeDivisor = 1000, armyUpkeepPerStrength = 100), r)
        // income 0 (50*3/1000=0), upkeep 200 -> bankrupt
        assertEquals(0, s.empire(1)!!.treasury)
        assertEquals(180, s.armies.single().strength) // -10%
        assertEquals(listOf("forces underpaid"), r.empire(1).notes)
    }
}
```

- [x] **Step 2: Run test to verify it fails**

Run: `./gradlew :sim:test --tests 'er.sim.pass.IncomePassTest'`
Expected: compilation FAILS (unresolved `IncomePass`).

- [x] **Step 3: Write minimal implementation**

Single pass over `owner` array accumulating per-empire terrain income into an `IntArray(256)`, then per-empire arithmetic exactly as the **Produces** behavior describes. No allocation inside the hex loop.

- [x] **Step 4: Run test to verify it passes**

Run: `./gradlew :sim:test --tests 'er.sim.pass.IncomePassTest'`
Expected: PASS (3 tests).

- [x] **Step 5: Commit**

```bash
git add sim/src
git commit -m "feat(sim): income and upkeep pass with bankruptcy shrink"
```

---

### Task 7: Movement pass

**Files:**
- Create: `sim/src/main/kotlin/er/sim/pass/MovementPass.kt`
- Test: `sim/src/test/kotlin/er/sim/pass/MovementPassTest.kt`

**Interfaces:**
- Consumes: `Hexes.neighbors`, `Tuning.terrainMoveCost`, `Tuning.armyMovePointsPerTick`, `Army.path`.
- Produces: `object MovementPass { fun run(s: WorldState, t: Tuning, r: TickReport) }`
  Behavior: each army spends its move budget walking `path` front-to-back. Each path step must be a neighbor of the army's current hex (skip+note otherwise: `"invalid path dropped"`, clear path). Stepping onto hex `n` costs `terrainMoveCost[terrain[n]]`; `-1` (WATER) is impassable → stop there, keep remaining path for next tick. Steps already paid continue until budget exhausted; partial steps don't move.

- [x] **Step 1: Write the failing test**

```kotlin
package er.sim.pass

import er.sim.*
import kotlin.test.Test
import kotlin.test.assertEquals

class MovementPassTest {
    private fun world(): WorldState {
        val s = WorldState.empty(10, 10, 1L)
        s.terrain.fill(Terrain.PLAINS.toByte())
        s.empires += Empire(1, "A", 0, 100)
        return s
    }
    private fun east(from: Int, n: Int, w: Int) = (1..n).map { from + it } // same row eastward

    @Test fun `army walks its path within budget`() {
        val s = world(); val start = Hexes.id(1, 2, 10)
        val a = Army(1, 1, start, 100); a.path.addAll(east(start, 5, 10))
        s.armies += a
        MovementPass.run(s, Tuning(armyMovePointsPerTick = 3), TickReport(1))
        assertEquals(start + 3, a.hex)          // plains cost 1 each
        assertEquals(2, a.path.size)            // rest kept for next tick
    }

    @Test fun `terrain cost slows movement`() {
        val s = world(); val start = Hexes.id(1, 2, 10)
        s.terrain[start + 2] = Terrain.MOUNTAIN.toByte()   // cost 4
        val a = Army(1, 1, start, 100); a.path.addAll(east(start, 3, 10))
        s.armies += a
        MovementPass.run(s, Tuning(armyMovePointsPerTick = 3), TickReport(1))
        assertEquals(start + 1, a.hex)          // 1 spent, next costs 4 > 2 left
    }

    @Test fun `water blocks and clears nothing silently`() {
        val s = world(); val start = Hexes.id(1, 2, 10)
        s.terrain[start + 1] = Terrain.WATER.toByte()
        val a = Army(1, 1, start, 100); a.path.addAll(east(start, 2, 10))
        s.armies += a
        MovementPass.run(s, Tuning(), TickReport(1))
        assertEquals(start, a.hex)
        assertEquals(2, a.path.size)            // path kept; player may reroute
    }

    @Test fun `non-adjacent path step is dropped with a note`() {
        val s = world(); val r = TickReport(1)
        val a = Army(1, 1, Hexes.id(1, 2, 10), 100)
        a.path.add(Hexes.id(8, 8, 10))
        s.armies += a
        MovementPass.run(s, Tuning(), r)
        assertEquals(0, a.path.size)
        assertEquals(listOf("invalid path dropped"), r.empire(1).notes)
    }
}
```

- [x] **Step 2: Run test to verify it fails**

Run: `./gradlew :sim:test --tests 'er.sim.pass.MovementPassTest'`
Expected: compilation FAILS (unresolved `MovementPass`).

- [x] **Step 3: Write minimal implementation** — loop armies; reusable `IntArray(6)` neighbor buffer; adjacency check via `Hexes.neighbors` contains next path hex.

- [x] **Step 4: Run test to verify it passes**

Run: `./gradlew :sim:test --tests 'er.sim.pass.MovementPassTest'`
Expected: PASS (4 tests).

- [x] **Step 5: Commit**

```bash
git add sim/src
git commit -m "feat(sim): terrain-weighted army movement along waypoint paths"
```

---

### Task 8: Emission pass (the drag)

**Files:**
- Create: `sim/src/main/kotlin/er/sim/pass/EmissionPass.kt`
- Test: `sim/src/test/kotlin/er/sim/pass/EmissionPassTest.kt`

**Interfaces:**
- Consumes: `Hexes.distance`, `Tuning.emission*`, armies + garrisons.
- Produces: `object EmissionPass { fun run(s: WorldState, t: Tuning, r: TickReport) }`
  Behavior: for each army and garrison of strength `st` at hex `p`:
  `radius = min(t.emissionRadiusMax, t.emissionRadiusBase + st / t.emissionStrengthDivisor)`.
  For every land hex `h` within `radius` (bounding-box scan + `Hexes.distance` filter):
  `pressure = st * (radius - dist + 1) / (radius + 1)` clamped to 1..255.
  - Own hex (`owner==empireId`): `control = min(255, control + pressure)`.
  - Neutral hex: if `pressure > control` (always true at 0): set `owner=empireId, control=pressure`, count `hexesGained`, `r.touch(h, s.width)`.
  - Enemy hex: if `pressure > control`: flip to `owner=empireId, control=pressure-control`, count gained/lost both sides, `r.touch(h, s.width)`; else `control -= pressure/2` (erosion, min 1 remains — removal to 0 is FrontPass/decay work), `r.touch(h, s.width)`.
  Iterate entities sorted by entity id so overlapping emissions resolve deterministically. WATER hexes are never touched.

- [x] **Step 1: Write the failing test**

```kotlin
package er.sim.pass

import er.sim.*
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class EmissionPassTest {
    private fun world(): WorldState {
        val s = WorldState.empty(20, 20, 1L)
        s.terrain.fill(Terrain.PLAINS.toByte())
        s.empires += Empire(1, "A", 0, 100)
        s.empires += Empire(2, "B", 399, 100)
        return s
    }
    private val t = Tuning(emissionRadiusBase = 3, emissionRadiusMax = 5, emissionStrengthDivisor = 100)

    @Test fun `army claims neutral land around it`() {
        val s = world(); val c = Hexes.id(10, 10, 20)
        s.armies += Army(1, 1, c, 100)   // radius = 3+1 = 4
        EmissionPass.run(s, t, TickReport(1))
        assertEquals(1, s.owner[c].toInt())
        assertTrue(s.control[c].toInt() and 0xFF > 0)
        val far = Hexes.id(10, 3, 20)    // distance 7 > radius
        assertEquals(0, s.owner[far].toInt())
    }

    @Test fun `pressure falls off with distance`() {
        val s = world(); val c = Hexes.id(10, 10, 20)
        s.armies += Army(1, 1, c, 200)
        EmissionPass.run(s, t, TickReport(1))
        val near = s.control[Hexes.id(11, 10, 20)].toInt() and 0xFF
        val edge = s.control[Hexes.id(14, 10, 20)].toInt() and 0xFF
        assertTrue(near > edge && edge > 0)
    }

    @Test fun `strong emission flips weakly-held enemy hexes, erodes strong ones`() {
        val s = world(); val c = Hexes.id(10, 10, 20)
        val weak = Hexes.id(11, 10, 20); val strong = Hexes.id(9, 10, 20)
        s.owner[weak] = 2; s.control[weak] = 10
        s.owner[strong] = 2; s.control[strong] = 250.toByte()
        s.armies += Army(1, 1, c, 200)
        val r = TickReport(1)
        EmissionPass.run(s, t, r)
        assertEquals(1, s.owner[weak].toInt())
        assertEquals(2, s.owner[strong].toInt())
        assertTrue((s.control[strong].toInt() and 0xFF) < 250)
        assertTrue(r.empire(1).hexesGained >= 1)
        assertTrue(r.empire(2).hexesLost >= 1)
    }

    @Test fun `water is never claimed`() {
        val s = world(); val c = Hexes.id(10, 10, 20)
        val sea = Hexes.id(11, 10, 20)
        s.terrain[sea] = Terrain.WATER.toByte()
        s.armies += Army(1, 1, c, 200)
        EmissionPass.run(s, t, TickReport(1))
        assertEquals(0, s.owner[sea].toInt())
    }

    @Test fun `moving army leaves a corridor behind it`() {
        val s = world()
        val a = Army(1, 1, Hexes.id(3, 10, 20), 100)
        s.armies += a
        // simulate three ticks of eastward movement with emission after each
        for (step in 0 until 3) {
            EmissionPass.run(s, t, TickReport(1))
            a.hex += 4
        }
        // origin area still owned even though army moved on
        assertEquals(1, s.owner[Hexes.id(3, 10, 20)].toInt())
        assertEquals(1, s.owner[Hexes.id(7, 10, 20)].toInt())
    }
}
```

- [x] **Step 2: Run test to verify it fails**

Run: `./gradlew :sim:test --tests 'er.sim.pass.EmissionPassTest'`
Expected: compilation FAILS (unresolved `EmissionPass`).

- [x] **Step 3: Write minimal implementation** — bounding box `x±radius, y±radius` (row-clamped), `Hexes.distance` filter, behavior table from **Produces**. Emit for `armies.sortedBy { it.id }` then `garrisons.sortedBy { it.id }`.

- [x] **Step 4: Run test to verify it passes**

Run: `./gradlew :sim:test --tests 'er.sim.pass.EmissionPassTest'`
Expected: PASS (5 tests).

- [x] **Step 5: Commit**

```bash
git add sim/src
git commit -m "feat(sim): control emission pass - armies drag the blanket"
```

---

### Task 9: Front pressure pass

**Files:**
- Create: `sim/src/main/kotlin/er/sim/pass/FrontPass.kt`
- Test: `sim/src/test/kotlin/er/sim/pass/FrontPassTest.kt`

**Interfaces:**
- Consumes: `Hexes.neighbors`, `Tuning.frontNeighborhoodRadius`, `Tuning.frontNoiseAmplitude`, `SplittableRandom(s.seed + s.tick)`.
- Produces: `object FrontPass { fun run(s: WorldState, t: Tuning, r: TickReport) }`
  Behavior:
  1. Collect boundary hexes: owned hexes with ≥1 land neighbor owned by a *different non-neutral* empire. (Neutral borders are not fronts.)
  2. For each boundary hex `h` (owner `A`): `friendly = Σ control of A-owned hexes` and `enemy = Σ control of the strongest single other empire B` within `frontNeighborhoodRadius` (bounding box + distance filter). Add noise: `enemy += rng.nextInt(-amp, amp+1)` where `rng` is one `SplittableRandom(s.seed + s.tick)` created per run, consumed in ascending hex order (determinism).
  3. Compute all deltas first against a copy of pre-pass `owner`/`control` values for the boundary set (double-buffer the boundary hexes only), then apply: if `enemy > friendly`: `control[h] -= max(1, (enemy - friendly) / 16)`; if that reaches ≤0: flip `owner[h] = B`, `control[h] = 1`, count gained/lost. If `friendly >= enemy`: `control[h] = min(255, control[h] + 1)` (fronts harden when held). Tie-break for "strongest single other empire": ascending empire-id scan with strictly-greater sums (lowest id wins ties). Call `r.touch(h, s.width)` whenever the stored owner or control value actually changes (decrement, flip, or hardening below 255) — changedChunks drives client refetch, so every visible mutation dirties its chunk.

- [x] **Step 1: Write the failing test**

```kotlin
package er.sim.pass

import er.sim.*
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class FrontPassTest {
    /** Left half owned by 1, right half by 2; control asymmetric. */
    private fun frontWorld(leftControl: Int, rightControl: Int): WorldState {
        val s = WorldState.empty(20, 20, 7L)
        s.terrain.fill(Terrain.PLAINS.toByte())
        s.empires += Empire(1, "A", 0, 100); s.empires += Empire(2, "B", 399, 100)
        for (y in 0 until 20) for (x in 0 until 20) {
            val id = Hexes.id(x, y, 20)
            if (x < 10) { s.owner[id] = 1; s.control[id] = leftControl.toByte() }
            else { s.owner[id] = 2; s.control[id] = rightControl.toByte() }
        }
        return s
    }

    @Test fun `stronger side pushes the front`() {
        val s = frontWorld(leftControl = 200, rightControl = 20)
        val t = Tuning(frontNoiseAmplitude = 0)
        var flipped = 0
        repeat(10) { s.tick++; val r = TickReport(s.tick); FrontPass.run(s, t, r)
                     flipped += r.empire(1).hexesGained }
        assertTrue(flipped > 0, "front should advance for the stronger side")
        // column 10 (B's old edge) now substantially owned by A
        val col10 = (0 until 20).count { y -> s.owner[Hexes.id(10, y, 20)].toInt() == 1 }
        assertTrue(col10 >= 10)
        // deep interior untouched
        assertEquals(2, s.owner[Hexes.id(18, 10, 20)].toInt())
    }

    @Test fun `balanced front holds`() {
        val s = frontWorld(120, 120)
        val t = Tuning(frontNoiseAmplitude = 0)
        repeat(10) { s.tick++; FrontPass.run(s, t, TickReport(s.tick)) }
        for (y in 0 until 20) {
            assertEquals(1, s.owner[Hexes.id(9, y, 20)].toInt())
            assertEquals(2, s.owner[Hexes.id(10, y, 20)].toInt())
        }
    }

    @Test fun `neutral borders are not fronts`() {
        val s = WorldState.empty(10, 10, 1L)
        s.terrain.fill(Terrain.PLAINS.toByte())
        s.empires += Empire(1, "A", 0, 100)
        s.owner[Hexes.id(5, 5, 10)] = 1; s.control[Hexes.id(5, 5, 10)] = 100.toByte()
        FrontPass.run(s, Tuning(), TickReport(1))
        assertEquals(100, s.control[Hexes.id(5, 5, 10)].toInt() and 0xFF)
    }

    @Test fun `same seed and tick give identical results`() {
        val t = Tuning() // noise on
        val a = frontWorld(150, 60); val b = frontWorld(150, 60)
        a.tick = 5; b.tick = 5
        FrontPass.run(a, t, TickReport(5)); FrontPass.run(b, t, TickReport(5))
        assertTrue(a.owner.contentEquals(b.owner) && a.control.contentEquals(b.control))
    }
}
```

- [x] **Step 2: Run test to verify it fails**

Run: `./gradlew :sim:test --tests 'er.sim.pass.FrontPassTest'`
Expected: compilation FAILS (unresolved `FrontPass`).

- [x] **Step 3: Write minimal implementation** — as specified; note the balanced-front `control+1` hardening caps at 255 so the "holds" test stays stable.

- [x] **Step 4: Run test to verify it passes**

Run: `./gradlew :sim:test --tests 'er.sim.pass.FrontPassTest'`
Expected: PASS (4 tests).

- [x] **Step 5: Commit**

```bash
git add sim/src
git commit -m "feat(sim): front pressure pass - stronger side grinds the line"
```

---

### Task 10: Supply field and elastic decay pass

**Files:**
- Create: `sim/src/main/kotlin/er/sim/pass/SupplyDecayPass.kt`
- Test: `sim/src/test/kotlin/er/sim/pass/SupplyDecayPassTest.kt`

**Interfaces:**
- Consumes: `Hexes.neighbors`, `Tuning.supplyFreeRadius`, `Tuning.decayPerTick`; anchors = each empire's capital (unless capital hex is not owned by it) + its garrisons.
- Produces:
```kotlin
object SupplyDecayPass {
    /** Multi-source BFS over land from all anchors of each empire.
        Returns distance-to-nearest-own-anchor per hex (Int.MAX_VALUE if unreachable
        or hex not owned by that empire). Exposed for testing. */
    fun supplyDistances(s: WorldState, empireId: Int): IntArray
    fun run(s: WorldState, t: Tuning, r: TickReport)
}
```
  Behavior of `run`: for every owned hex `h` of empire `e` with supply distance `d`:
  if `d > t.supplyFreeRadius` (or unreachable): `control[h] -= t.decayPerTick`; if `≤ 0`: revert to neutral (`owner=0, control=0`), count `hexesLost`. BFS travels only through hexes owned by `e` (a cut-off pocket loses supply even near home). Call `r.touch(h, s.width)` on every decrement or revert (visible mutations dirty their chunk for client refetch).

- [x] **Step 1: Write the failing test**

```kotlin
package er.sim.pass

import er.sim.*
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class SupplyDecayPassTest {
    /** One empire owning a 1-wide corridor eastward from its capital. */
    private fun corridorWorld(length: Int): WorldState {
        val s = WorldState.empty(60, 5, 1L)
        s.terrain.fill(Terrain.PLAINS.toByte())
        val cap = Hexes.id(0, 2, 60)
        s.empires += Empire(1, "A", cap, 100)
        for (x in 0 until length) {
            val id = Hexes.id(x, 2, 60); s.owner[id] = 1; s.control[id] = 100.toByte()
        }
        return s
    }

    @Test fun `supply distance grows along the corridor`() {
        val s = corridorWorld(30)
        val d = SupplyDecayPass.supplyDistances(s, 1)
        assertEquals(0, d[Hexes.id(0, 2, 60)])
        assertEquals(10, d[Hexes.id(10, 2, 60)])
        assertEquals(Int.MAX_VALUE, d[Hexes.id(40, 2, 60)]) // not owned
    }

    @Test fun `hexes beyond supplyFreeRadius decay and eventually revert`() {
        val s = corridorWorld(30)
        val t = Tuning(supplyFreeRadius = 10, decayPerTick = 40)
        val far = Hexes.id(25, 2, 60); val near = Hexes.id(5, 2, 60)
        repeat(3) { SupplyDecayPass.run(s, t, TickReport(1)) }
        assertEquals(0, s.owner[far].toInt())      // 100 - 3*40 < 0 -> neutral
        assertEquals(1, s.owner[near].toInt())     // inside free radius: untouched
        assertEquals(100, s.control[near].toInt() and 0xFF)
    }

    @Test fun `garrison acts as anchor and stops decay locally`() {
        val s = corridorWorld(30)
        s.garrisons += Garrison(2, 1, Hexes.id(20, 2, 60), 50)
        val t = Tuning(supplyFreeRadius = 10, decayPerTick = 40)
        repeat(3) { SupplyDecayPass.run(s, t, TickReport(1)) }
        assertEquals(1, s.owner[Hexes.id(25, 2, 60)].toInt()) // within 10 of garrison
    }

    @Test fun `cut-off pocket decays even near the capital as the crow flies`() {
        val s = corridorWorld(30)
        // sever the corridor at x=15
        val cut = Hexes.id(15, 2, 60); s.owner[cut] = 0; s.control[cut] = 0
        val d = SupplyDecayPass.supplyDistances(s, 1)
        assertEquals(Int.MAX_VALUE, d[Hexes.id(16, 2, 60)])
        val t = Tuning(supplyFreeRadius = 100, decayPerTick = 200)
        SupplyDecayPass.run(s, t, TickReport(1))
        assertEquals(0, s.owner[Hexes.id(16, 2, 60)].toInt()) // unreachable -> decays
        assertEquals(1, s.owner[Hexes.id(14, 2, 60)].toInt()) // still supplied side survives
    }
}
```

- [x] **Step 2: Run test to verify it fails**

Run: `./gradlew :sim:test --tests 'er.sim.pass.SupplyDecayPassTest'`
Expected: compilation FAILS (unresolved `SupplyDecayPass`).

- [x] **Step 3: Write minimal implementation** — one `IntArray(s.size)` distance buffer reused per empire, `java.util.ArrayDeque<Int>` BFS queue, anchors seeded at distance 0. Skip empires with `eliminated`.

- [x] **Step 4: Run test to verify it passes**

Run: `./gradlew :sim:test --tests 'er.sim.pass.SupplyDecayPassTest'`
Expected: PASS (4 tests).

- [x] **Step 5: Commit**

```bash
git add sim/src
git commit -m "feat(sim): supply BFS and elastic decay - the blanket contracts"
```

---

### Task 11: Capture & elimination pass

**Files:**
- Create: `sim/src/main/kotlin/er/sim/pass/CapturePass.kt`
- Test: `sim/src/test/kotlin/er/sim/pass/CapturePassTest.kt`

**Interfaces:**
- Consumes: empires, armies, `owner` array.
- Produces: `object CapturePass { fun run(s: WorldState, t: Tuning, r: TickReport) }`
  Behavior (spec rules, exact): an empire is **eliminated** when its capital hex is not owned by it AND it has no armies left. On elimination: `eliminated = true`, all its garrisons removed, all its hexes revert to neutral (`owner=0, control=0`, touch chunks), note `"eliminated"` in its report. An empire whose capital is lost but has armies lives on (garrisons still anchor — nothing to do here; SupplyDecayPass already ignores an unowned capital as anchor). Dead armies (strength ≤ 0 after bankruptcy shrink) are removed first, before the elimination check.

- [x] **Step 1: Write the failing test**

```kotlin
package er.sim.pass

import er.sim.*
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class CapturePassTest {
    private fun world(): WorldState {
        val s = WorldState.empty(10, 10, 1L)
        s.terrain.fill(Terrain.PLAINS.toByte())
        val cap = Hexes.id(2, 2, 10)
        s.empires += Empire(1, "A", cap, 100)
        for (i in 0 until 30) { s.owner[i] = 1; s.control[i] = 50 }
        return s
    }

    @Test fun `capital lost with no armies eliminates the empire`() {
        val s = world()
        s.owner[s.empire(1)!!.capitalHex] = 0   // capital fell
        CapturePass.run(s, Tuning(), TickReport(1))
        assertTrue(s.empire(1)!!.eliminated)
        assertTrue((0 until s.size).none { s.owner[it].toInt() == 1 })
    }

    @Test fun `capital lost but armies survive - empire lives`() {
        val s = world()
        s.owner[s.empire(1)!!.capitalHex] = 0
        s.armies += Army(1, 1, Hexes.id(5, 5, 10), 100)
        CapturePass.run(s, Tuning(), TickReport(1))
        assertTrue(!s.empire(1)!!.eliminated)
    }

    @Test fun `zero-strength armies are culled before the check`() {
        val s = world()
        s.owner[s.empire(1)!!.capitalHex] = 0
        s.armies += Army(1, 1, Hexes.id(5, 5, 10), 0)
        CapturePass.run(s, Tuning(), TickReport(1))
        assertEquals(0, s.armies.size)
        assertTrue(s.empire(1)!!.eliminated)
    }

    @Test fun `holding the capital keeps the empire alive with no armies`() {
        val s = world()
        CapturePass.run(s, Tuning(), TickReport(1))
        assertTrue(!s.empire(1)!!.eliminated)
    }
}
```

- [x] **Step 2: Run test to verify it fails**

Run: `./gradlew :sim:test --tests 'er.sim.pass.CapturePassTest'`
Expected: compilation FAILS (unresolved `CapturePass`).

- [x] **Step 3: Write minimal implementation** — as specified. Skip already-eliminated empires.

- [x] **Step 4: Run test to verify it passes**

Run: `./gradlew :sim:test --tests 'er.sim.pass.CapturePassTest'`
Expected: PASS (4 tests).

- [x] **Step 5: Commit**

```bash
git add sim/src
git commit -m "feat(sim): capture and elimination rules"
```

---

### Task 12: Tick pipeline — orders, pass order, invariants, determinism

**Files:**
- Create: `sim/src/main/kotlin/er/sim/TickPipeline.kt`
- Test: `sim/src/test/kotlin/er/sim/TickPipelineTest.kt`

**Interfaces:**
- Consumes: all passes, `Orders`, `Snapshot`.
- Produces:
```kotlin
object TickPipeline {
    /** Advances state by one tick in place. Orders are applied first, then passes
        in fixed order. Throws IllegalStateException on invariant violation when
        checkInvariants=true (callers: tests+dev true, prod true too — the server
        catches it and refuses to commit the tick). */
    fun tick(s: WorldState, orders: List<Order>, t: Tuning,
             checkInvariants: Boolean = true): TickReport
}
```
  Order application (before passes, in list order; invalid orders are skipped with a note in the empire's report, never an exception):
  - `RecruitArmy`: requires `strength > 0`, treasury ≥ `strength * armyCostPerStrength`, empire alive, capital owned. Creates army at capital with `id = s.nextEntityId++`.
  - `ReinforceArmy`: army exists+owned, stationed at capital hex, treasury covers `amount * armyCostPerStrength`.
  - `BuildGarrison`: hex owned by empire, land, no existing garrison there, treasury covers cost.
  - `MoveArmy`: army exists+owned → replace its path.
  - `DisbandArmy`/`DisbandGarrison`: exists+owned → remove.
  Pass order (spec): `IncomePass, MovementPass, EmissionPass, FrontPass, SupplyDecayPass, CapturePass`. Then `s.tick++`.
  Invariants checked after all passes: (a) `control[i]>0 ⇔ owner[i]!=0`, (b) every `owner[i]` is 0 or a live-or-just-eliminated empire id, (c) no entity on WATER, (d) all treasuries ≥ 0.

- [x] **Step 1: Write the failing test**

```kotlin
package er.sim

import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class TickPipelineTest {
    private fun world(): WorldState {
        val s = WorldState.empty(30, 30, 5L)
        s.terrain.fill(Terrain.PLAINS.toByte())
        val cap = Hexes.id(5, 5, 30)
        s.empires += Empire(1, "A", cap, 10_000)
        s.owner[cap] = 1; s.control[cap] = 255.toByte()
        return s
    }

    @Test fun `recruit order creates an army at the capital`() {
        val s = world()
        val r = TickPipeline.tick(s, listOf(RecruitArmy(1, strength = 100)), Tuning())
        assertEquals(1, s.armies.size)
        assertEquals(s.empire(1)!!.capitalHex, s.armies[0].hex)
        assertTrue(s.empire(1)!!.treasury < 10_000)
        assertEquals(1L, s.tick)
        assertTrue(r.changedChunks.isNotEmpty())
    }

    @Test fun `unaffordable order is skipped with a note`() {
        val s = world(); s.empire(1)!!.treasury = 5
        TickPipeline.tick(s, listOf(RecruitArmy(1, 100)), Tuning())
        assertEquals(0, s.armies.size)
    }

    @Test fun `full determinism - same snapshot and orders give identical bytes`() {
        val s1 = world(); val s2 = Snapshot.decode(Snapshot.encode(s1))
        val orders = listOf(RecruitArmy(1, 100))
        repeat(5) {
            TickPipeline.tick(s1, if (s1.tick == 0L) orders else emptyList(), Tuning())
            TickPipeline.tick(s2, if (s2.tick == 0L) orders else emptyList(), Tuning())
        }
        assertContentEquals(Snapshot.encode(s1), Snapshot.encode(s2))
    }

    @Test fun `unanchored conquest reverts within k ticks`() {
        val s = world()
        // paint a far blob owned by 1, way beyond supplyFreeRadius, no garrison
        val far = Hexes.id(28, 28, 30)
        s.owner[far] = 1; s.control[far] = 60.toByte()
        val t = Tuning(supplyFreeRadius = 5, decayPerTick = 30)
        repeat(3) { TickPipeline.tick(s, emptyList(), t) }
        assertEquals(0, s.owner[far].toInt())
    }

    @Test fun `invariant violation throws`() {
        val s = world()
        s.control[Hexes.id(9, 9, 30)] = 50   // control>0 but owner==0
        kotlin.test.assertFailsWith<IllegalStateException> {
            TickPipeline.tick(s, emptyList(), Tuning())
        }
    }
}
```

- [x] **Step 2: Run test to verify it fails**

Run: `./gradlew :sim:test --tests 'er.sim.TickPipelineTest'`
Expected: compilation FAILS (unresolved `TickPipeline`).

*(Note: the invariant test seeds a violation before the tick; EmissionPass/FrontPass must not silently "fix" it — if it passes for the wrong reason, place the orphan control on a hex no pass touches, as here far from all entities.)*

- [x] **Step 3: Write minimal implementation** — apply orders per the table, run passes in order, bump tick, check invariants.

- [x] **Step 4: Run test to verify it passes**

Run: `./gradlew :sim:test` (whole module)
Expected: ALL sim tests PASS.

- [x] **Step 5: Commit**

```bash
git add sim/src
git commit -m "feat(sim): tick pipeline with order application, invariants, determinism"
```

---

### Task 13: Chunk codec

**Files:**
- Create: `sim/src/main/kotlin/er/sim/ChunkCodec.kt`
- Test: `sim/src/test/kotlin/er/sim/ChunkCodecTest.kt`

**Interfaces:**
- Consumes: `WorldState`.
- Produces:
```kotlin
object ChunkCodec {
    const val SIZE = 64
    fun chunksX(width: Int): Int = (width + SIZE - 1) / SIZE
    fun chunksY(height: Int): Int = (height + SIZE - 1) / SIZE
    /** 12 header bytes (cx, cy, tickLow as 3 × Int32 BE) + SIZE*SIZE*3 payload:
        terrain, owner, control per hex, row-major within the chunk.
        Out-of-world hexes (edge chunks) encode as terrain=WATER, owner=0, control=0. */
    fun encode(s: WorldState, cx: Int, cy: Int): ByteArray
}
```
The client's `chunk.ts` (Task 23) mirrors this format exactly — 12-byte header then 3 bytes/hex. `tickLow = (s.tick and 0x7FFFFFFF).toInt()`.

- [x] **Step 1: Write the failing test**

```kotlin
package er.sim

import kotlin.test.Test
import kotlin.test.assertEquals

class ChunkCodecTest {
    @Test fun `encodes header and per-hex triples`() {
        val s = WorldState.empty(130, 70, 1L); s.tick = 9
        val id = Hexes.id(65, 3, 130)   // chunk (1,0), local (1,3)
        s.terrain[id] = Terrain.HILLS.toByte(); s.owner[id] = 4; s.control[id] = 200.toByte()
        val b = ChunkCodec.encode(s, 1, 0)
        assertEquals(12 + 64 * 64 * 3, b.size)
        fun int(off: Int) = ((b[off].toInt() and 0xFF) shl 24) or ((b[off+1].toInt() and 0xFF) shl 16) or
                            ((b[off+2].toInt() and 0xFF) shl 8) or (b[off+3].toInt() and 0xFF)
        assertEquals(1, int(0)); assertEquals(0, int(4)); assertEquals(9, int(8))
        val local = (3 * 64 + 1) * 3 + 12
        assertEquals(Terrain.HILLS, b[local].toInt())
        assertEquals(4, b[local + 1].toInt())
        assertEquals(200, b[local + 2].toInt() and 0xFF)
    }

    @Test fun `edge chunks pad out-of-world hexes with water`() {
        val s = WorldState.empty(130, 70, 1L)
        s.terrain.fill(Terrain.PLAINS.toByte())
        val b = ChunkCodec.encode(s, ChunkCodec.chunksX(130) - 1, 0) // covers x 128..191
        val inside = (0 * 64 + 0) * 3 + 12    // x=128 < 130: real
        val outside = (0 * 64 + 5) * 3 + 12   // x=133 >= 130: padded
        assertEquals(Terrain.PLAINS, b[inside].toInt())
        assertEquals(Terrain.WATER, b[outside].toInt())
    }

    @Test fun `chunk counts round up`() {
        assertEquals(19, ChunkCodec.chunksX(1200))
        assertEquals(14, ChunkCodec.chunksY(840))
    }
}
```

- [x] **Step 2: Run test to verify it fails**

Run: `./gradlew :sim:test --tests 'er.sim.ChunkCodecTest'`
Expected: compilation FAILS (unresolved `ChunkCodec`).

- [x] **Step 3: Write minimal implementation**, **Step 4: verify PASS** (same command), **Step 5: Commit**

```bash
git add sim/src
git commit -m "feat(sim): binary 64x64 chunk codec for client transfer"
```

---

### Task 14: Map generator and long-run soak test

**Files:**
- Create: `sim/src/main/kotlin/er/sim/MapGen.kt`
- Test: `sim/src/test/kotlin/er/sim/MapGenTest.kt`, `sim/src/test/kotlin/er/sim/SoakTest.kt`

**Interfaces:**
- Consumes: `WorldState`, `Terrain`, `TickPipeline`.
- Produces: `object MapGen { fun generate(seed: Long, width: Int, height: Int): WorldState }`
  Deterministic value-noise continent: (1) radial falloff from map center so edges are ocean; (2) 3-octave value noise (hand-rolled: integer lattice hashed with `SplittableRandom(seed xor cell)`, bilinear interpolation — no libraries) added to the falloff → land where above threshold; (3) elevation bands on land: highest→MOUNTAIN, high→HILLS, mid→FOREST patches via second noise channel, rest PLAINS. No entities, `tick=0`.

- [x] **Step 1: Write the failing MapGen test**

```kotlin
package er.sim

import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertTrue

class MapGenTest {
    @Test fun `same seed reproduces the same continent`() {
        val a = MapGen.generate(42L, 200, 140)
        val b = MapGen.generate(42L, 200, 140)
        assertContentEquals(a.terrain, b.terrain)
    }

    @Test fun `land fraction is plausible and edges are ocean`() {
        val s = MapGen.generate(42L, 200, 140)
        val land = s.terrain.count { it.toInt() != Terrain.WATER }
        assertTrue(land in (s.size * 25 / 100)..(s.size * 65 / 100),
                   "land fraction ${land * 100 / s.size}%")
        for (x in 0 until 200) {
            assertTrue(s.terrain[Hexes.id(x, 0, 200)].toInt() == Terrain.WATER)
            assertTrue(s.terrain[Hexes.id(x, 139, 200)].toInt() == Terrain.WATER)
        }
    }

    @Test fun `all terrain types occur on a large map`() {
        val s = MapGen.generate(7L, 400, 280)
        val present = s.terrain.map { it.toInt() }.toSet()
        assertTrue(present.containsAll(setOf(0, 1, 2, 3, 4)))
    }
}
```

- [x] **Step 2: Run to verify FAIL** (`./gradlew :sim:test --tests 'er.sim.MapGenTest'`), **Step 3: implement MapGen**, **Step 4: verify PASS.**

- [x] **Step 5: Write the soak test**

`SoakTest.kt` — tagged slow; random-bot empires on a dev-sized map:
```kotlin
package er.sim

import java.util.SplittableRandom
import kotlin.test.Test
import kotlin.test.assertTrue

class SoakTest {
    @Test fun `500 ticks with random bots hold invariants and tick budget`() {
        val s = MapGen.generate(11L, 200, 140)
        val rng = SplittableRandom(1L)
        // spawn 6 bot empires on random land hexes, min distance 30 apart
        val spawns = mutableListOf<Int>()
        while (spawns.size < 6) {
            val h = rng.nextInt(s.size)
            if (s.terrain[h].toInt() != Terrain.WATER &&
                spawns.none { Hexes.distance(it, h, s.width) < 30 }) spawns += h
        }
        spawns.forEachIndexed { i, cap ->
            val e = Empire(i + 1, "Bot${i + 1}", cap, 20_000)
            s.empires += e; s.owner[cap] = e.id.toByte(); s.control[cap] = 255.toByte()
            s.armies += Army(s.nextEntityId++, e.id, cap, 100)
        }
        val t = Tuning()
        var slowest = 0L
        for (tick in 1..500) {
            val orders = s.empires.filter { !it.eliminated }.flatMap { e ->
                val my = s.armies.filter { it.empireId == e.id }
                buildList {
                    my.forEach { a ->  // random walk: pick a random nearby land target
                        val out = IntArray(6); val n = Hexes.neighbors(a.hex, s.width, s.height, out)
                        val steps = (0 until n).map { out[it] }
                            .filter { s.terrain[it].toInt() != Terrain.WATER }
                        if (steps.isNotEmpty()) add(MoveArmy(e.id, a.id, listOf(steps[rng.nextInt(steps.size)])))
                    }
                    if (e.treasury > 5_000 && rng.nextInt(4) == 0) add(RecruitArmy(e.id, 100))
                    if (rng.nextInt(6) == 0 && my.isNotEmpty())
                        add(BuildGarrison(e.id, my[0].hex, 50))
                }
            }
            val t0 = System.nanoTime()
            TickPipeline.tick(s, orders, t, checkInvariants = true)
            slowest = maxOf(slowest, System.nanoTime() - t0)
        }
        assertTrue(slowest < 2_000_000_000L, "slowest tick ${slowest / 1_000_000} ms")
        // world hasn't degenerated: nobody owns > 60% of land
        val land = s.terrain.count { it.toInt() != Terrain.WATER }
        for (e in s.empires.filter { !it.eliminated }) {
            val owned = (0 until s.size).count { s.owner[it].toInt() == e.id }
            assertTrue(owned < land * 60 / 100, "empire ${e.id} owns $owned of $land")
        }
    }
}
```
*(Invalid `BuildGarrison` orders — unowned hex, duplicate — are fine: the pipeline skips them by design. That's part of what's being soaked.)*

- [x] **Step 6: Run soak, tune until green**

Run: `./gradlew :sim:test --tests 'er.sim.SoakTest'`
Expected: PASS. If it fails on degeneration or runaway decay, adjust `Tuning` defaults (this is the sanctioned tuning moment — commit tuning changes separately with rationale in the message).

- [x] **Step 7: Commit**

```bash
git add sim/src
git commit -m "feat(sim): seeded continent generator + 500-tick soak test"
```

---

### Task 15: Server module — config, database, migrations

**Files:**
- Modify: `server/build.gradle.kts` (replace the Task 1 placeholder)
- Create: `server/src/main/kotlin/er/server/Config.kt`, `server/src/main/kotlin/er/server/Db.kt`
- Create: `server/src/main/resources/application.conf`, `server/src/main/resources/db/migration/V1__init.sql`
- Test: `server/src/test/kotlin/er/server/DbTest.kt`, `server/src/test/kotlin/er/server/ConfigTest.kt`

**Interfaces:**
- Consumes: `:sim` module.
- Produces:
  - `server/build.gradle.kts` deps: `implementation(project(":sim"))`, Ktor 3 (`ktor-server-netty`, `-content-negotiation`, `-serialization-kotlinx-json`, `-websockets`, `-sessions`, `-auth`), `com.zaxxer:HikariCP`, `org.flywaydb:flyway-database-postgresql`, `org.postgresql:postgresql`, `at.favre.lib:bcrypt:0.10.2`, `ch.qos.logback:logback-classic`; test: `ktor-server-test-host`, `org.testcontainers:postgresql` + `junit-jupiter`.
  - `data class AppConfig(val dbUrl: String, val dbUser: String, val dbPassword: String, val tickMinutes: Int, val worldSeed: Long, val worldWidth: Int, val worldHeight: Int, val sessionSecret: String, val port: Int, val tuning: Tuning)`; `fun loadConfig(): AppConfig` reads HOCON `application.conf` with env-var overrides (`ER_DB_URL` etc. via `${?ER_DB_URL}` substitution); `er.tuning.*` keys override `Tuning()` defaults field-by-field.
  - `object Db { fun connect(cfg: AppConfig): javax.sql.DataSource }` — Hikari pool + `Flyway.configure().dataSource(ds).load().migrate()`.
  - `V1__init.sql`:
```sql
CREATE TABLE accounts (
  id SERIAL PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  empire_id INT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE ticks (
  tick BIGINT PRIMARY KEY,
  completed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  report JSONB NOT NULL,
  snapshot BYTEA NOT NULL
);
CREATE TABLE orders (
  id SERIAL PRIMARY KEY,
  empire_id INT NOT NULL,
  payload JSONB NOT NULL,          -- the empire's full order list, replaced on resubmit
  submitted_tick BIGINT NOT NULL,
  executed_tick BIGINT             -- null until consumed
);
CREATE UNIQUE INDEX orders_pending ON orders (empire_id) WHERE executed_tick IS NULL;
```
  (Empires/armies/garrisons live inside the snapshot blob — the snapshot is the single source of truth for world state; tables exist only for accounts, order intake, and tick history. This avoids dual-write drift.)

**Testcontainers note (applies to all server tasks):** tests get Postgres via a shared singleton container:
```kotlin
object TestDb {
    val container = org.testcontainers.containers.PostgreSQLContainer("postgres:16-alpine").also { it.start() }
    fun config() = AppConfig(container.jdbcUrl, container.username, container.password,
        tickMinutes = 1, worldSeed = 42L, worldWidth = 200, worldHeight = 140,
        sessionSecret = "test-secret-test-secret-test-1234", port = 0, tuning = Tuning())
}
```
Docker must be running locally for server tests.

- [x] **Step 1: Write the failing tests**

`ConfigTest.kt`:
```kotlin
package er.server

import kotlin.test.Test
import kotlin.test.assertEquals

class ConfigTest {
    @Test fun `defaults load from application conf`() {
        val cfg = loadConfig()
        assertEquals(1200, cfg.worldWidth)
        assertEquals(840, cfg.worldHeight)
        assertEquals(180, cfg.tickMinutes)   // 3 hours
    }
}
```

`DbTest.kt`:
```kotlin
package er.server

import kotlin.test.Test
import kotlin.test.assertEquals

class DbTest {
    @Test fun `migrations create the schema`() {
        val ds = Db.connect(TestDb.config())
        ds.connection.use { c ->
            val rs = c.createStatement().executeQuery(
                "SELECT count(*) FROM information_schema.tables " +
                "WHERE table_name IN ('accounts','ticks','orders')")
            rs.next(); assertEquals(3, rs.getInt(1))
        }
    }
}
```

- [x] **Step 2: Run to verify FAIL** — `./gradlew :server:test` — compilation fails.
- [x] **Step 3: Implement** build file, `application.conf` (`er { db { url=..., user=..., password=... }, tick.minutes=180, world { seed=1, width=1200, height=840 }, session.secret=..., port=8080 }` with `${?ER_*}` overrides), `Config.kt`, `Db.kt`.
- [x] **Step 4: Verify PASS** — `./gradlew :server:test`.
- [x] **Step 5: Commit** — `git add server/ && git commit -m "feat(server): module skeleton, HOCON config, Hikari+Flyway schema"`

---

### Task 16: Accounts and session auth

**Files:**
- Create: `server/src/main/kotlin/er/server/Accounts.kt`, `server/src/main/kotlin/er/server/AuthRoutes.kt`, `server/src/main/kotlin/er/server/App.kt`
- Test: `server/src/test/kotlin/er/server/AuthTest.kt`

**Interfaces:**
- Consumes: `Db`, `AppConfig`.
- Produces:
  - `class Accounts(private val ds: DataSource)` with `fun create(username: String, password: String): Int` (bcrypt cost 12, returns account id; IllegalArgumentException on duplicate), `fun verify(username: String, password: String): Account?`, `fun linkEmpire(accountId: Int, empireId: Int)`, `data class Account(val id: Int, val username: String, val empireId: Int?)`.
  - `data class UserSession(val accountId: Int, val empireId: Int?)` stored in an encrypted+signed session cookie (`SESSION`, key derived from `cfg.sessionSecret`, `cookie.extensions["SameSite"] = "Lax"`, http-only).
  - `fun Application.module(deps: ServerDeps)` in `App.kt` installing ContentNegotiation(json), Sessions, WebSockets, and all route groups; `class ServerDeps(val cfg: AppConfig, val ds: DataSource, val accounts: Accounts, val world: WorldHolder, val repo: WorldRepo, val events: Events)` — later tasks add fields; construct with the pieces existing so far and stub the rest as `lateinit`/nullable until their tasks land.
  - Routes: `POST /auth/login {username, password}` → 200 sets session + returns `{accountId, empireId}`; 401 on bad credentials. `POST /auth/logout` clears it. Any `/world/*` or `/orders*` route without a session → 401 (install a route-scoped auth check, not per-handler ifs).
- [x] **Step 1: failing test** — `AuthTest.kt` with Ktor `testApplication`:
```kotlin
package er.server

import io.ktor.client.plugins.cookies.*
import io.ktor.client.request.*
import io.ktor.client.statement.*
import io.ktor.http.*
import io.ktor.server.testing.*
import kotlinx.coroutines.runBlocking
import kotlin.test.Test
import kotlin.test.assertEquals

class AuthTest {
    @Test fun `login sets session, bad password rejected, world routes gated`() = testApplication {
        val deps = testDeps()                       // helper building ServerDeps on TestDb
        deps.accounts.create("georg", "hunter22")
        application { module(deps) }
        val client = createClient { install(HttpCookies) }

        assertEquals(HttpStatusCode.Unauthorized,
            client.get("/world/meta").status)
        assertEquals(HttpStatusCode.Unauthorized,
            client.post("/auth/login") { contentType(ContentType.Application.Json)
                setBody("""{"username":"georg","password":"wrong"}""") }.status)
        assertEquals(HttpStatusCode.OK,
            client.post("/auth/login") { contentType(ContentType.Application.Json)
                setBody("""{"username":"georg","password":"hunter22"}""") }.status)
        assertEquals(HttpStatusCode.OK, client.get("/world/meta").status)
    }
}
```
  Add a temporary `GET /world/meta` returning `{}` inside the auth-gated group so the gate is testable; Task 18 replaces it. Put `testDeps()` in `server/src/test/kotlin/er/server/TestSupport.kt` next to `TestDb`.
- [x] **Step 2: verify FAIL** → **Step 3: implement** → **Step 4: verify PASS** (`./gradlew :server:test --tests 'er.server.AuthTest'`).
- [x] **Step 5: Commit** — `git commit -m "feat(server): bcrypt accounts and session-cookie auth"`

---

### Task 17: WorldHolder, WorldRepo, world bootstrap

**Files:**
- Create: `server/src/main/kotlin/er/server/WorldHolder.kt`, `server/src/main/kotlin/er/server/WorldRepo.kt`
- Test: `server/src/test/kotlin/er/server/WorldRepoTest.kt`

**Interfaces:**
- Consumes: `Snapshot`, `MapGen`, `TickReport`, `orders`/`ticks` tables.
- Produces:
  - `class WorldHolder { @Volatile var state: WorldState }` — the single in-RAM world; replaced atomically after each tick (readers grab the reference once per request).
  - `class WorldRepo(private val ds: DataSource)`:
    - `fun latestSnapshot(): WorldState?` — decode newest `ticks.snapshot`.
    - `fun saveTick(state: WorldState, report: TickReport, reportJson: String, consumedOrderIds: List<Int>)` — ONE transaction: insert into `ticks`, set `executed_tick` on consumed orders, delete `ticks` rows older than 200 ticks.
    - `fun pendingOrders(): List<Pair<Int, String>>` — (order row id, payload json) of all rows with `executed_tick IS NULL`.
    - `fun replaceOrders(empireId: Int, payloadJson: String, currentTick: Long)` — upsert the empire's single pending row.
  - `fun bootstrapWorld(cfg: AppConfig, repo: WorldRepo): WorldState` — `repo.latestSnapshot() ?: MapGen.generate(cfg.worldSeed, cfg.worldWidth, cfg.worldHeight)`.
- [x] **Step 1: failing test** — `WorldRepoTest.kt`: save a generated world as tick 1 with two consumed orders → `latestSnapshot()` roundtrips terrain byte-identically; `pendingOrders()` empty after consumption; `replaceOrders` twice for one empire leaves exactly one pending row (assert via `pendingOrders().size == 1` and payload equals the second submission); bootstrap on empty db generates deterministically (same seed twice ⇒ identical terrain).
```kotlin
package er.server

import er.sim.*
import kotlin.test.*

class WorldRepoTest {
    private val ds = Db.connect(TestDb.config())
    private val repo = WorldRepo(ds)

    @Test fun `saveTick + latestSnapshot roundtrips and consumes orders`() {
        val s = MapGen.generate(42L, 200, 140); s.tick = 1
        repo.replaceOrders(1, """[{"type":"recruit","strength":100}]""", 0)
        val pending = repo.pendingOrders()
        assertEquals(1, pending.size)
        repo.saveTick(s, TickReport(1), """{"tick":1}""", pending.map { it.first })
        assertContentEquals(s.terrain, repo.latestSnapshot()!!.terrain)
        assertEquals(0, repo.pendingOrders().size)
    }

    @Test fun `replaceOrders keeps a single pending row per empire`() {
        repo.replaceOrders(2, """[]""", 0)
        repo.replaceOrders(2, """[{"type":"recruit","strength":50}]""", 0)
        val mine = repo.pendingOrders().filter { it.second.contains("50") }
        assertEquals(1, mine.size)
    }
}
```
- [x] **Step 2: verify FAIL** → **Step 3: implement** (plain JDBC, try-with-resources, explicit transaction in `saveTick`) → **Step 4: verify PASS**.
- [x] **Step 5: Commit** — `git commit -m "feat(server): world holder, snapshot persistence, order storage"`

---

### Task 18: World meta and chunk endpoints

**Files:**
- Create: `server/src/main/kotlin/er/server/WorldRoutes.kt` (replace Task 16's stub route)
- Test: `server/src/test/kotlin/er/server/WorldRoutesTest.kt`

**Interfaces:**
- Consumes: `WorldHolder`, `ChunkCodec`, `UserSession`.
- Produces (auth-gated):
  - `GET /world/meta` →
```json
{ "width": 200, "height": 140, "chunkSize": 64, "chunksX": 4, "chunksY": 3,
  "tick": 12, "nextTickAt": "2026-08-18T21:00:00Z", "tickMinutes": 180,
  "empires": [{ "id": 1, "name": "A", "eliminated": false, "capitalHex": 4210,
                 "area": 812, "color": "#e6194b" }],
  "me": { "empireId": 1, "treasury": 5000,
          "armies": [{ "id": 1, "hex": 4211, "strength": 100, "path": [4212] }],
          "garrisons": [{ "id": 2, "hex": 4210, "strength": 50 }] } }
```
    `me` is null if the session's account has no empire yet. `area` computed by one owner-array scan. Colors: fixed 20-entry palette array in `WorldRoutes.kt`, `color = PALETTE[empireId % 20]`.
    [Amended: meta also carries `forces: [{empireId, armies: [{id, hex, strength}], garrisons: [{id, hex, strength}]}]` for ALL living empires — the spec mandates every army position be visible to everyone (no fog of war). Waypoint `path`s appear only in `me` (orders are private); the client renders all forces in their empire colors.]
  - `GET /world/chunks/{cx}/{cy}` → `application/octet-stream` body from `ChunkCodec.encode`, headers `ETag: "<tick>-<cx>-<cy>"` and `Cache-Control: private, max-age=31536000` + `If-None-Match` → 304. 404 outside chunk range.
- [x] **Step 1: failing test** — `WorldRoutesTest.kt`: login (helper `loginAs(client, deps, "u")` in TestSupport creates account+logs in), seed `WorldHolder` with a small generated world + one empire/army; assert meta fields incl. `me.armies[0].path`, chunk returns `12 + 64*64*3` bytes with correct header ints, repeat request with `If-None-Match` returns 304, `GET /world/chunks/99/0` → 404.
- [x] **Step 2: verify FAIL** → **Step 3: implement** (kotlinx.serialization DTOs; serialize `me` from the session's `empireId`) → **Step 4: verify PASS**.
- [x] **Step 5: Commit** — `git commit -m "feat(server): world meta and cacheable binary chunk endpoints"`

---

### Task 19: Orders API with validation

**Files:**
- Create: `server/src/main/kotlin/er/server/OrderRoutes.kt`, `server/src/main/kotlin/er/server/OrderDto.kt`
- Test: `server/src/test/kotlin/er/server/OrderRoutesTest.kt`

**Interfaces:**
- Consumes: `WorldHolder`, `WorldRepo.replaceOrders`, sim `Order` types.
- Produces:
  - `OrderDto.kt`: kotlinx-serializable sealed DTO mirroring sim orders, discriminator `type` ∈ `move|recruit|reinforce|garrison|disband_army|disband_garrison`; `fun OrderDto.toSim(empireId: Int): Order`; `fun ordersFromJson(json: String, empireId: Int): List<Order>` (used here for validation and by the scheduler in Task 20 for execution — one mapping, two callers).
  - `POST /orders` body `[OrderDto...]` — session must have an empire. Intake validation against the CURRENT world (best-effort; final authority is the pipeline): army/garrison ids exist and belong to the empire; `MoveArmy` path hexes in-bounds and non-WATER; `RecruitArmy`/`BuildGarrison`/`ReinforceArmy` total cost ≤ treasury; `BuildGarrison` hex owned by the empire. On any invalid order → 422 `{"errors":[{"index":0,"reason":"army 7 not yours"}]}`, nothing stored. Valid → `replaceOrders(empireId, json, tick)` → 200 `{"queuedForTick": tick+1}`.
  - `GET /orders` → the pending payload (or `[]`).
- [x] **Step 1: failing test** — `OrderRoutesTest.kt`: seed world with empire 1 (treasury 1000, one army) linked to logged-in account; assert: valid move+recruit → 200 and `GET /orders` echoes it; move of foreign army id → 422 with reason containing "not yours"; recruit costing > treasury → 422; path through WATER hex → 422; resubmission replaces (GET shows only latest).
- [x] **Step 2: verify FAIL** → **Step 3: implement** → **Step 4: verify PASS**.
- [x] **Step 5: Commit** — `git commit -m "feat(server): order intake with validation and replace semantics"`

---

### Task 20: Tick scheduler and WebSocket doorbell

**Files:**
- Create: `server/src/main/kotlin/er/server/TickScheduler.kt`, `server/src/main/kotlin/er/server/Events.kt`
- Test: `server/src/test/kotlin/er/server/TickSchedulerTest.kt`

**Interfaces:**
- Consumes: `TickPipeline`, `WorldHolder`, `WorldRepo`, `ordersFromJson`, `Events`.
- Produces:
  - `class Events` — set of open WS sessions; `suspend fun broadcast(json: String)`; route `webSocket("/events")` (auth-gated) registers/deregisters.
  - `class TickScheduler(deps...)`:
    - `fun runOneTick(): TickReport?` — synchronous, testable core: read `repo.pendingOrders()`, parse each payload (`ordersFromJson`; a payload that fails to parse is skipped and logged, its row still consumed), deep-copy state via `Snapshot.decode(Snapshot.encode(holder.state))`, run `TickPipeline.tick` on the copy, `repo.saveTick(...)`, THEN publish `holder.state = copy`. On `IllegalStateException` (invariant): log ERROR, return null — holder untouched, orders left pending, world stays at last good tick.
    - `fun start(scope: CoroutineScope)` — loop: sleep until next boundary (`nextTickAt = epochStart + n*tickMinutes`, wall clock), `runOneTick()`, on success `events.broadcast(json of {type:"tick_completed", tick, changedChunks, report})`.
    - `fun nextTickAt(now: Instant): Instant` — pure, used by `/world/meta`.
  - Report JSON shape (used by client Task 26): `{"type":"tick_completed","tick":13,"changedChunks":[0,3],"perEmpire":{"1":{"income":15,"upkeep":5,"hexesGained":120,"hexesLost":30,"notes":[]}}}`.
- [x] **Step 1: failing test** — `TickSchedulerTest.kt` (no timing, call `runOneTick` directly): seed world with empire+capital, queue a recruit order via repo → `runOneTick()` → holder.state.tick incremented, army exists, `repo.pendingOrders()` empty, `ticks` row present; corrupt state (`control` orphan) → returns null, holder tick unchanged, orders still pending; `nextTickAt` returns the next multiple of tickMinutes after `now`.
- [x] **Step 2: verify FAIL** → **Step 3: implement** → **Step 4: verify PASS**.
- [x] **Step 5: Commit** — `git commit -m "feat(server): tick scheduler with transactional commit and WS doorbell"`

---

### Task 21: Spawn, admin CLI, Main

**Files:**
- Create: `server/src/main/kotlin/er/server/Spawn.kt`, `server/src/main/kotlin/er/server/Main.kt`
- Test: `server/src/test/kotlin/er/server/SpawnTest.kt`

**Interfaces:**
- Consumes: everything above.
- Produces:
  - `object Spawn { fun spawnEmpire(s: WorldState, t: Tuning, name: String): Empire }` — mutates state directly (called between ticks, guarded by scheduler's single thread via a queued lambda; MVP: server restart-free joins go through `POST /admin` is NOT built — spawning happens at account creation time by CLI, world updated in RAM + next tick persists it). Placement: scan land hexes ≥ `2 * spawnBlanketRadius` hex distance from every existing capital and ≥ `spawnBlanketRadius` from any owned hex; rank candidates by coastal depth (BFS distance to nearest water — deep-inland spawns get a full land blanket) first, then by distance to nearest existing capital (deterministic tie-break: lowest hex id; no RNG). [Amended during implementation: the original farthest-from-capitals-only rule provably lands on thin coastlines on MapGen's single-continent worlds, failing the area acceptance test.] Paint blanket: all land within `spawnBlanketRadius`, `control = 200` at capital falling linearly to 40 at edge; create capital, starter army (`starterArmyStrength`), treasury `starterTreasury`. Throws IllegalStateException if no candidate hex exists.
  - `Main.kt` subcommands:
    - `serve` — config, db, bootstrap world, start Ktor (App.module) + scheduler. Also serves `client/dist` as static files at `/` when the directory exists (single-origin deploy).
    - `create-account <username> <password> <empire-name>` — also the respawn path for an eliminated player (spawns a fresh empire and re-links the existing account when the username already exists with an eliminated empire); creates account, spawns empire into the current world (load latest snapshot → spawn → save as a synthetic tick with note `"spawn"`), links account. Refuses while `serve` is running elsewhere (MVP rule, documented in output: run spawns before starting the server or restart after).
    - `genworld` — generate from config seed, print land fraction + per-terrain histogram, save as tick 0. Refuses if a tick 0 already exists (idempotence guard; drop the db to regenerate).
- [x] **Step 1: failing test** — `SpawnTest.kt`: on a generated 200×140 world, spawn 3 empires → all capitals on land, pairwise capital distance ≥ 60, each has ~blanket (assert `area > 1000` via owner scan), starter army at capital, treasury correct; spawning is deterministic (same world state twice ⇒ same capital hex); a tiny all-water world → IllegalStateException.
- [x] **Step 2: verify FAIL** → **Step 3: implement** → **Step 4: verify PASS** → run the full suite `./gradlew test`.
- [x] **Step 5: Commit** — `git commit -m "feat(server): empire spawning, admin CLI, serve entrypoint"`

---

### Task 22: Client skeleton and chunk decoder

**Files:**
- Create: `client/package.json`, `client/tsconfig.json`, `client/vite.config.ts`, `client/index.html`, `client/src/main.ts`, `client/styles.css`
- Create: `client/src/chunk.ts`
- Test: `client/test/chunk.test.ts`

**Interfaces:**
- Consumes: the binary format from sim `ChunkCodec` (Task 13): 12-byte header (cx, cy, tick as Int32 BE), then 64×64×3 bytes (terrain, owner, control), row-major.
- Produces:
  - npm project: `vite`, `typescript`, `pixi.js@^8`, dev: `vitest`. Scripts: `dev` (vite, proxy `/auth|/world|/orders|/events` → `http://localhost:8080`, ws:true for `/events`), `build`, `test` (vitest run).
  - `chunk.ts`:
```typescript
export const CHUNK_SIZE = 64;
export interface Chunk { cx: number; cy: number; tick: number;
                         terrain: Uint8Array; owner: Uint8Array; control: Uint8Array; }
export function decodeChunk(buf: ArrayBuffer): Chunk;      // throws on bad length
export function chunkId(cx: number, cy: number, chunksX: number): number;
```
- [x] **Step 1: Scaffold** — `npm create vite@latest client -- --template vanilla-ts` layout (hand-write the four config files; no framework), `npm i pixi.js`, `npm i -D vitest`.
- [x] **Step 2: Write the failing test**

`client/test/chunk.test.ts`:
```typescript
import { describe, expect, it } from "vitest";
import { CHUNK_SIZE, chunkId, decodeChunk } from "../src/chunk";

function sample(): ArrayBuffer {
  const buf = new ArrayBuffer(12 + CHUNK_SIZE * CHUNK_SIZE * 3);
  const dv = new DataView(buf);
  dv.setInt32(0, 2); dv.setInt32(4, 1); dv.setInt32(8, 99);
  const local = (3 * CHUNK_SIZE + 5) * 3 + 12;   // hex (5,3) in-chunk
  new Uint8Array(buf).set([3, 4, 200], local);   // hills, empire 4, control 200
  return buf;
}

describe("decodeChunk", () => {
  it("decodes header and planes", () => {
    const c = decodeChunk(sample());
    expect([c.cx, c.cy, c.tick]).toEqual([2, 1, 99]);
    const i = 3 * CHUNK_SIZE + 5;
    expect(c.terrain[i]).toBe(3);
    expect(c.owner[i]).toBe(4);
    expect(c.control[i]).toBe(200);
    expect(c.terrain.length).toBe(CHUNK_SIZE * CHUNK_SIZE);
  });
  it("throws on truncated buffer", () => {
    expect(() => decodeChunk(new ArrayBuffer(100))).toThrow();
  });
  it("chunkId matches server layout", () => {
    expect(chunkId(1, 2, 19)).toBe(2 * 19 + 1);
  });
});
```

- [x] **Step 3: verify FAIL** — `cd client && npx vitest run` — module not found / assertion fail.
- [x] **Step 4: implement `chunk.ts`** (de-interleave the 3 planes in one loop) → **Step 5: verify PASS**.
- [x] **Step 6: Commit** — `git add client && git commit -m "feat(client): vite skeleton and binary chunk decoder"`

---

### Task 23: Net layer and client store

**Files:**
- Create: `client/src/net.ts`, `client/src/store.ts`
- Test: `client/test/net.test.ts`, `client/test/store.test.ts`

**Interfaces:**
- Consumes: server API (Tasks 16, 18, 19, 20), `decodeChunk`.
- Produces:
  - `net.ts` (fetch-based, cookies included):
```typescript
export interface Meta { /* mirror of GET /world/meta json, camelCase as-is */ }
export type OrderDto =
  | { type: "move"; armyId: number; path: number[] }
  | { type: "recruit"; strength: number }
  | { type: "reinforce"; armyId: number; amount: number }
  | { type: "garrison"; hex: number; strength: number }
  | { type: "disband_army"; armyId: number }
  | { type: "disband_garrison"; garrisonId: number };
export async function login(username: string, password: string): Promise<Meta>; // login then getMeta
export async function getMeta(): Promise<Meta>;
export async function getChunk(cx: number, cy: number): Promise<Chunk>;
export async function submitOrders(orders: OrderDto[]): Promise<{ queuedForTick: number }>;
export interface TickEvent { type: "tick_completed"; tick: number;
                             changedChunks: number[]; perEmpire: Record<string, unknown>; }
/** Opens WS /events; reconnects with 5s backoff; onDrop starts 60s meta-polling
    fallback until reconnected. */
export function connectEvents(handlers: { onTick(e: TickEvent): void }): () => void;
```
  - `store.ts` — plain TS observable store (no framework):
```typescript
export interface AppState { meta: Meta | null; chunks: Map<number, Chunk>;
  selectedArmyId: number | null; pendingOrders: OrderDto[]; lastReport: TickEvent | null; }
export class Store {
  readonly state: AppState;
  subscribe(fn: (s: AppState) => void): () => void;   // called after every mutation
  setMeta(m: Meta): void; putChunk(c: Chunk): void;
  selectArmy(id: number | null): void;
  queueOrder(o: OrderDto): void; clearOrders(): void;
  /** Stale-tick rule: if an incoming chunk's tick < the newest tick seen anywhere,
      drop it; if meta.tick jumps past lastReport, mark all chunks stale (returns
      list of chunk ids needing refetch via onStale callback). */
  applyTick(e: TickEvent): number[];                   // returns chunk ids to refetch
}
```
    `applyTick` returns exactly the event's `changedChunks` when `e.tick === meta.tick + 1`, and ALL loaded chunk ids when a gap is detected (missed ticks while disconnected).
- [x] **Step 1: failing tests** — `store.test.ts` (pure, no mocks): sequential tick → returns changedChunks; gapped tick (meta at 5, event tick 8) → returns all loaded chunk ids; `putChunk` with old tick after newer seen → ignored; `queueOrder`+`clearOrders` mutate and notify subscribers (count calls). `net.test.ts`: `submitOrders` posts JSON to `/orders` and `getChunk` decodes an ArrayBuffer — use vitest `vi.stubGlobal("fetch", ...)` fakes; `connectEvents` reconnect logic tested with a fake `WebSocket` global (fire close → expect new socket after backoff with `vi.useFakeTimers()`).
- [x] **Step 2: verify FAIL** → **Step 3: implement** → **Step 4: verify PASS** (`npx vitest run`).
- [x] **Step 5: Commit** — `git commit -m "feat(client): net layer with reconnect + store with stale-tick rules"`

---

### Task 24: Map renderer with pan/zoom (mouse + touch)

**Files:**
- Create: `client/src/map.ts`, `client/src/input.ts`
- Modify: `client/src/main.ts` (dev harness: login form, then render)
- Test: `client/test/input.test.ts` (math only; rendering verified by eye)

**Interfaces:**
- Consumes: `Store` chunks, `Meta` (empire colors), PixiJS 8.
- Produces:
  - `map.ts`: `class MapRenderer { constructor(app: pixi.Application, store: Store); refreshChunk(id: number): void; hexAt(screenX: number, screenY: number): number | null; setOverlay(hexes: number[], style: "path" | "target"): void }`
    Rendering: one 64×64 RGBA texture per chunk (small: control field is per-hex flat color), each drawn on a `Sprite` scaled to chunk world-size; hex look comes from a half-hex row offset: chunk sprites render per-hex pixels, and odd rows are shifted half a hex by rendering into the texture with the offset baked into a second row-pass — MVP renders square pixels with row offset only at zoom ≥ 8px/hex via a shader-free trick: below that zoom the offset is visually irrelevant, at high zoom switch to per-hex `Graphics` hexagons for the visible viewport only (≤ ~2k hexes on screen at that zoom). Color: WATER dark blue; neutral land = terrain palette; owned land = empire color mixed toward white by `control/255` (strong=saturated). Army/garrison markers: `Sprite`s from Task 27 icons (colored circles until then), capital = star marker.
  - `input.ts`: pure math + event wiring:
```typescript
export class Camera { x: number; y: number; scale: number;  // world px per hex
  panBy(dx: number, dy: number): void;
  zoomAt(screenX: number, screenY: number, factor: number): void;  // anchor-preserving
  clamp(worldW: number, worldH: number, viewW: number, viewH: number): void; }
export function attachInput(el: HTMLElement, cam: Camera, cb: {
  onTap(x: number, y: number): void; onChange(): void }): void;
```
    `attachInput` uses Pointer Events only (works for mouse + touch): drag→pan, wheel→zoomAt, two-pointer pinch→zoomAt(midpoint), short press+release without movement (<8px, <300ms)→onTap. No hover anywhere.
- [x] **Step 1: failing test** — `input.test.ts` for Camera math: `zoomAt` keeps the anchor's world position fixed on screen (compute world point under (100,50), zoom ×2, recompute → equal); `clamp` prevents panning past world edges; pinch math: two pointers moving apart produce factor >1 (test the exported `pinchFactor(prevDist, currDist)` helper).
- [x] **Step 2: verify FAIL** → **Step 3: implement Camera/input** → **Step 4: vitest PASS.**
- [x] **Step 5: implement MapRenderer + main.ts harness** (no unit tests — visual). Manual check (against a running `serve` with genworld+account): map renders, 60fps pan/zoom on desktop; open devtools device emulation → pinch works; then real phone via LAN.
- [x] **Step 6: Commit** — `git commit -m "feat(client): chunked map renderer, camera with touch pinch and tap"`

---

### Task 25: Order construction UI

**Files:**
- Create: `client/src/orders.ts`
- Modify: `client/src/map.ts` (overlay hookup), `client/src/main.ts`
- Test: `client/test/orders.test.ts`

**Interfaces:**
- Consumes: `Store`, `MapRenderer.hexAt/setOverlay`, `submitOrders`, meta (`me.armies`, hex terrain via chunks).
- Produces — `orders.ts`, a pure state machine (UI buttons call these; DOM wiring in main.ts):
```typescript
export type Mode = { kind: "idle" } | { kind: "path"; armyId: number; hexes: number[] }
                 | { kind: "garrison" };
export class OrderBuilder {
  constructor(store: Store);
  mode: Mode;
  tapHex(hex: number): void;
  // idle: tap own army hex -> select + enter path mode; tap elsewhere -> ignore
  // path: append hex if it neighbors the last one and is not WATER; else ignore
  // garrison: tap owned hex -> queue {type:"garrison", hex, strength: 50}, back to idle
  undoWaypoint(): void;          // path mode: drop last hex
  confirm(): void;               // path mode: queue {type:"move", armyId, path}, idle
  cancel(): void;                // any mode -> idle, no queue change
  beginGarrison(): void; recruit(strength: number): void;  // queues recruit order
  submit(): Promise<void>;       // submitOrders(store.pendingOrders) then clearOrders
}
```
    Neighbor/water checks reuse a client-side `neighborsOddR(hex, width, height)` helper added to `chunk.ts` — port of sim `Hexes` (same odd-r tables) with its own tests.
- [x] **Step 1: failing tests** — `orders.test.ts`: seed store with meta (one own army at hex H) + a chunk making H's row PLAINS with one WATER hex W adjacent; assert: tap army → path mode; tap adjacent land → appended; tap W → ignored; tap non-adjacent → ignored; `undoWaypoint` pops; `confirm` queues exactly `{type:"move",armyId,path:[...]}` and returns to idle; `beginGarrison`+tap owned hex → garrison order queued; `neighborsOddR` matches known values from the sim HexesTest cases (copy the even/odd row expectations).
- [x] **Step 2: verify FAIL** → **Step 3: implement** → **Step 4: vitest PASS** → **Step 5: wire buttons** (Move/Garrison/Recruit/Undo/Confirm/Submit in a floating toolbar; visual check on desktop + phone emulation).
- [x] **Step 6: Commit** — `git commit -m "feat(client): tap-based order builder with waypoint paths"`

---

### Task 26: Empire panel, tick report, countdown, responsive layout

**Files:**
- Create: `client/src/ui/panel.ts`, `client/src/ui/report.ts`
- Modify: `client/styles.css`, `client/src/main.ts`
- Test: `client/test/ui.test.ts`

**Interfaces:**
- Consumes: `Store` (meta, lastReport, pendingOrders), `TickEvent`.
- Produces:
  - `panel.ts`: renders into a container div: empire name/color, treasury, per-tick income−upkeep (from lastReport), forces list (tap army row → `store.selectArmy` + camera jump), scoreboard (all empires by area). Exposes `renderPanel(el: HTMLElement, s: AppState): void` — pure DOM-from-state, re-run on store subscribe.
  - `report.ts`: `renderReport(el, s)` — feed of last N tick summaries ("Tick 13: +120 hexes, −30 hexes, income 15") built from `lastReport.perEmpire[myId]`, plus `formatCountdown(nextTickAt: string, now: Date): string` ("2h 14m to next tick").
  - `styles.css` layout: desktop (≥ 900px): left sidebar 320px (panel + report), map fills rest. Mobile: map fullscreen; bottom toolbar (order buttons, 44px min touch targets); panel and report as slide-up sheets toggled by two persistent bottom-corner buttons; `viewport-fit=cover`, safe-area insets respected. One CSS file, no framework.
- [x] **Step 1: failing tests** — `ui.test.ts` (vitest + jsdom environment): `renderPanel` shows treasury and one row per army; clicking an army row calls `selectArmy`; `formatCountdown` cases (2h14m, <1m → "under a minute", past → "any moment"); `renderReport` renders gained/lost numbers from a fake TickEvent.
- [x] **Step 2: verify FAIL** → **Step 3: implement** → **Step 4: vitest PASS** → **Step 5: visual pass** — desktop layout, then phone: sheets slide, toolbar reachable one-handed, nothing depends on hover.
- [x] **Step 6: Commit** — `git commit -m "feat(client): empire panel, tick report feed, responsive mobile layout"`

---

### Task 27: Icons, markers, credits

**Files:**
- Create: `client/src/assets/*.svg`, `client/CREDITS.md`
- Modify: `client/src/map.ts` (marker sprites), `client/src/ui/panel.ts` (icons)

**Interfaces:**
- Consumes: map marker slots from Task 24.
- Produces: army marker (crossed swords), garrison (tower), capital (crowned banner), order-tool icons (move, garrison, recruit, disband) — downloaded as SVG from game-icons.net (CC BY 3.0) and/or Kenney packs (CC0). Each SVG recolored at load to the empire color (fill via `fill="currentColor"` + CSS). `client/CREDITS.md` lists every file: source URL, author, license — CC BY entries verbatim: "Icon by <author> from game-icons.net, CC BY 3.0". Credits also linked from the login screen footer.
- [x] **Step 1: pick + download assets** (≤ 10 files), normalize: strip width/height, set `fill="currentColor"`.
- [x] **Step 2: write CREDITS.md** with one row per file BEFORE wiring them in (licensing is part of done).
- [x] **Step 3: wire markers into MapRenderer + toolbar icons; visual check** at multiple zooms on desktop + phone.
- [x] **Step 4: Commit** — `git add client && git commit -m "feat(client): CC-licensed markers and toolbar icons with credits"`

---

### Task 28: Dev world and deployment

**Files:**
- Create: `deploy/Dockerfile`, `deploy/docker-compose.yml`, `deploy/Caddyfile`, `deploy/README.md`
- Modify: `server/build.gradle.kts` (fat jar via `application` plugin + `installDist`)

**Interfaces:**
- Consumes: `Main.kt` subcommands, client build.
- Produces:
  - `Dockerfile` (multi-stage): stage 1 `gradle:8.10-jdk21` builds `:server:installDist`; stage 2 `node:22-alpine` builds `client` (`npm ci && npm run build`); stage 3 `eclipse-temurin:21-jre` copies both, `ENTRYPOINT ["/app/bin/server"]` (default arg `serve`), client dist at `/app/client/dist` (the path `serve` checks).
  - `docker-compose.yml`: `db` (postgres:16-alpine, volume, healthcheck `pg_isready`), `game` (build: .., env `ER_DB_URL/USER/PASSWORD`, `depends_on: db: condition: service_healthy`, port 8080), `caddy` (ports 80/443, volume for certs, mounts `Caddyfile` — `reverse_proxy game:8080`).
  - `deploy/README.md` — runbook: first boot (`docker compose run game genworld`, `docker compose run game create-account georg <pw> "Georg"` per player, `docker compose up -d`), backup (pg_dump), tuning change procedure (edit config, restart — world state unaffected), and the dev loop: `ER_TICK_MINUTES=1 ER_WORLD_WIDTH=200 ER_WORLD_HEIGHT=140 ./gradlew :server:run --args=serve` + `cd client && npm run dev`.
- [x] **Step 1: implement all files.**
- [x] **Step 2: verify (this task's test is the smoke run):**
```bash
docker compose -f deploy/docker-compose.yml up -d db
docker compose -f deploy/docker-compose.yml run game genworld
docker compose -f deploy/docker-compose.yml run game create-account smoke pw1234 "Smoke"
docker compose -f deploy/docker-compose.yml up -d game
curl -sf -c /tmp/cj -X POST localhost:8080/auth/login \
  -H 'content-type: application/json' -d '{"username":"smoke","password":"pw1234"}'
curl -sf -b /tmp/cj localhost:8080/world/meta | grep '"tick"'
curl -sf -b /tmp/cj localhost:8080/world/chunks/0/0 -o /dev/null
```
Expected: all three curls succeed.
- [x] **Step 3: Commit** — `git add deploy server/build.gradle.kts && git commit -m "chore: docker deployment with compose, caddy, and runbook"`

---

### Task 29: End-to-end war smoke test

**Files:**
- Create: `server/src/test/kotlin/er/server/EndToEndWarTest.kt`

**Interfaces:**
- Consumes: the whole stack minus the browser (client logic is covered by vitest; rendering by eye).
- Produces: one Ktor `testApplication` test that plays a miniature two-player war through the real HTTP surface:
  1. Bootstrap dev-size world; `Spawn.spawnEmpire` twice ("A", "B"); create+link two accounts; two cookie-jarred clients log in.
  2. A submits recruit + a move order toward B via `POST /orders`; B submits a garrison order.
  3. Drive 30 ticks by calling `scheduler.runOneTick()` in a loop (no wall-clock), re-submitting simple "advance toward enemy capital" move orders for A every 5 ticks (compute a straight-line path client-side in the test using the sim `Hexes` helpers).
  4. Assert: both empires' areas changed from spawn; at least one front chunk appears in changedChunks repeatedly; A's army moved; `/world/meta` for A shows updated treasury; `/world/chunks` ETag changes across ticks; no tick returned null (no invariant breaks).
- [x] **Step 1: write the test (it is the deliverable), run it, expect FAIL** until glue bugs are fixed.
- [x] **Step 2: fix whatever it exposes; re-run until PASS.** Then full suite: `./gradlew test && (cd client && npx vitest run)`.
- [x] **Step 3: Commit** — `git commit -m "test: end-to-end two-empire war through the HTTP surface"`

---

## MVP done means

- `./gradlew test` and `cd client && npx vitest run` fully green.
- `docker compose up` on a fresh VM + runbook steps → friends can log in from phone and desktop browsers, see the continent, move armies, place garrisons, and watch fronts creep every tick.
- Soak test holds: 500 ticks, no invariant failures, no degenerate world.
- `client/CREDITS.md` complete for every shipped asset.
