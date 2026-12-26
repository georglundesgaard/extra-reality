package er.server

import er.sim.Empire
import er.sim.Hexes
import er.sim.MapGen
import er.sim.OwnerPlane
import er.sim.Terrain
import er.sim.TickReport
import er.sim.Traversal
import er.sim.Tuning
import er.sim.WorldState
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNotEquals
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

class SpawnTest {
    private val tuning = Tuning()

    // --- issue #949: a stored color, chosen to avoid living empires ---------------------------

    @Test fun `a new empire takes a color no living empire wears, even with ids past 8`() {
        val s = MapGen.generate(42L, 200, 140)
        // Ids 1..9 already used, only 2 and 9 alive — two placed for real, the rest added by hand
        // (a 200x140 map has no room to PLACE nine, and placement is not what this tests). Empire 2
        // wears 2 and empire 9 wears 1, the colors the old `id % 8` gave them; the old rule would
        // then give id 10 the color 10 % 8 = 2 — living empire 2's.
        val one = Spawn.spawnEmpire(s, tuning, "E1")
        val two = Spawn.spawnEmpire(s, tuning, "E2")
        two.colorIndex = 2
        for (id in 3..8) s.empires += Empire(id, "E$id", one.capitalHex, 0, eliminated = true)
        s.empires += Empire(9, "E9", two.capitalHex, 0)
        one.eliminated = true
        val living = s.empires.filter { !it.eliminated }.map { it.colorIndex }.toSet()
        assertEquals(setOf(2, 1), living)

        val newcomer = Spawn.spawnEmpire(s, tuning, "Late")

        assertEquals(10, newcomer.id)
        assertTrue(newcomer.colorIndex !in living, "color ${newcomer.colorIndex} is already worn by $living")
    }

    @Test fun `spawned empires take different colors`() {
        val s = MapGen.generate(42L, 200, 140)
        val made = (1..4).map { Spawn.spawnEmpire(s, tuning, "E$it") }
        assertEquals(4, made.map { it.colorIndex }.toSet().size)
    }

    // --- issue #987: a world op revives only empires an account plays ------------------------

    /**
     * Four empires, only 1 and 3 linked to accounts. Dev's World 6 came back with 10 living empires
     * for 2 test users: every past life and every seeded opponent's past lives revived as idle,
     * unpiloted empires crowding the map (#987).
     */
    private fun fourEmpiresTwoLinked(): WorldState {
        val s = MapGen.generate(42L, 200, 140)
        repeat(4) { Spawn.spawnEmpire(s, tuning, "E${it + 1}") }
        s.empire(3)!!.eliminated = true // a linked empire eliminated in the old world
        s.empire(4)!!.eliminated = true
        return s
    }

    @Test fun `a regenerate revives only the account-linked empires, orphans stay eliminated but kept`() {
        val old = fourEmpiresTwoLinked()
        val colors = old.empires.associate { it.id to it.colorIndex }

        val fresh = WorldOps.regenerate(old, tuning, 777L, TickReport(old.tick), revive = setOf(1, 3))

        assertEquals(listOf(1, 2, 3, 4), fresh.empires.map { it.id }, "every id kept, in order")
        assertEquals(setOf(1, 3), fresh.empires.filter { !it.eliminated }.map { it.id }.toSet())
        for (id in listOf(2, 4)) {
            val orphan = fresh.empire(id)!!
            assertTrue(orphan.eliminated, "orphan $id stays eliminated")
            assertEquals("E$id", orphan.name)
            assertEquals(colors[id], orphan.colorIndex)
            assertTrue(fresh.armies.none { it.empireId == id }, "orphan $id has no forces")
            assertTrue((0 until fresh.size).none { fresh.owner[it] == id }, "orphan $id holds no ground")
        }
        // A linked empire eliminated in the old world comes back: a world op is a fresh war.
        assertEquals(1, fresh.armies.count { it.empireId == 3 })
    }

    /**
     * A regenerated orphan's capital never stood on the new map (issue #1002): its old hex indexes
     * arbitrary ground there, and the client's landmark search (#958) would name it. Regenerate
     * gives orphans [Empire.NO_CAPITAL]; restart, the same map, keeps the real hex.
     */
    @Test fun `a regenerated orphan has no capital, a restarted one keeps its own (issue 1002)`() {
        val old = fourEmpiresTwoLinked()
        val oldCapital = old.empire(2)!!.capitalHex

        val regenerated = WorldOps.regenerate(old, tuning, 777L, TickReport(old.tick), revive = setOf(1, 3))
        assertEquals(Empire.NO_CAPITAL, regenerated.empire(2)!!.capitalHex)
        assertEquals(Empire.NO_CAPITAL, regenerated.empire(4)!!.capitalHex)
        assertTrue(regenerated.empire(1)!!.capitalHex >= 0, "revived empires are placed as before")

        val restarted = WorldOps.restart(old, tuning, TickReport(old.tick), revive = setOf(1, 3))
        assertEquals(oldCapital, restarted.empire(2)!!.capitalHex)
    }

    @Test fun `a world holding a capital-less orphan still places a newcomer and still ticks (issue 1002)`() {
        val old = fourEmpiresTwoLinked()
        val fresh = WorldOps.regenerate(old, tuning, 777L, TickReport(old.tick), revive = setOf(1, 3))

        val newcomer = Spawn.spawnEmpire(fresh, tuning, "Late")
        assertTrue(newcomer.capitalHex >= 0)
        // The whole pipeline, invariants included, over an empire whose capital is NO_CAPITAL.
        er.sim.TickPipeline.tick(fresh, emptyList(), tuning)
    }

    @Test fun `a restart revives only the account-linked empires too`() {
        val old = fourEmpiresTwoLinked()

        val fresh = WorldOps.restart(old, tuning, TickReport(old.tick), revive = setOf(1, 3))

        assertEquals(setOf(1, 3), fresh.empires.filter { !it.eliminated }.map { it.id }.toSet())
        assertEquals(old.empire(1)!!.capitalHex, fresh.empire(1)!!.capitalHex, "restart stays capital-anchored")
        assertTrue(fresh.armies.none { it.empireId == 2 || it.empireId == 4 })
    }

    @Test fun `a restart and a regenerate keep every empire's stored color`() {
        val s = MapGen.generate(42L, 200, 140)
        val a = Spawn.spawnEmpire(s, tuning, "Alpha")
        val b = Spawn.spawnEmpire(s, tuning, "Beta")
        a.colorIndex = 6
        b.colorIndex = 3

        val restarted = WorldOps.restart(s, tuning, TickReport(s.tick), revive = s.empires.map { it.id }.toSet())
        assertEquals(6, restarted.empire(a.id)!!.colorIndex)
        assertEquals(3, restarted.empire(b.id)!!.colorIndex)

        val regenerated = WorldOps.regenerate(s, tuning, 777L, TickReport(s.tick), revive = s.empires.map { it.id }.toSet())
        assertEquals(6, regenerated.empire(a.id)!!.colorIndex)
        assertEquals(3, regenerated.empire(b.id)!!.colorIndex)
    }

    @Test fun `spawns 3 empires with valid capitals, blankets, armies, and treasury`() {
        val s = MapGen.generate(42L, 200, 140)

        val a = Spawn.spawnEmpire(s, tuning, "Alpha")
        val b = Spawn.spawnEmpire(s, tuning, "Beta")
        val c = Spawn.spawnEmpire(s, tuning, "Gamma")

        assertEquals(1, a.id)
        assertEquals(2, b.id)
        assertEquals(3, c.id)

        for (empire in listOf(a, b, c)) {
            assertNotEquals(
                Terrain.WATER, s.terrain[empire.capitalHex].toInt(),
                "capital of empire ${empire.id} is on water",
            )
            assertEquals(tuning.starterTreasury, empire.treasury)

            val army = s.armies.singleOrNull { it.empireId == empire.id }
            assertNotNull(army, "no starter army for empire ${empire.id}")
            assertEquals(empire.capitalHex, army.hex)
            assertEquals(tuning.starterArmyStrength, army.strength)

            val area = (0 until s.size).count { s.owner[it] == empire.id }
            assertTrue(area > 1000, "empire ${empire.id} blanket area was only $area")
        }

        val capitals = listOf(a, b, c).map { it.capitalHex }
        for (i in capitals.indices) {
            for (j in i + 1 until capitals.size) {
                val d = Hexes.distance(capitals[i], capitals[j], s.width)
                assertTrue(d >= 60, "capitals of empires ${i + 1} and ${j + 1} too close: distance $d")
            }
        }
    }

    @Test fun `spawning the first empire is deterministic for a fresh world`() {
        val s1 = MapGen.generate(42L, 200, 140)
        val s2 = MapGen.generate(42L, 200, 140)

        val e1 = Spawn.spawnEmpire(s1, tuning, "Alpha")
        val e2 = Spawn.spawnEmpire(s2, tuning, "Alpha")

        assertEquals(e1.capitalHex, e2.capitalHex)
    }

    @Test fun `throws when no candidate hex exists on an all-water world`() {
        val s = WorldState.empty(10, 10, 1)
        assertFailsWith<IllegalStateException> { Spawn.spawnEmpire(s, tuning, "Nobody") }
    }

    @Test fun `throws when every empire id is used`() {
        val s = WorldState.empty(5, 5, 1)
        for (id in 1..OwnerPlane.MAX_ID) {
            s.empires += Empire(id, "Stub$id", capitalHex = 0, treasury = 0)
        }

        val e = assertFailsWith<IllegalStateException> { Spawn.spawnEmpire(s, tuning, "OneTooMany") }
        assertTrue(
            e.message.orEmpty().contains("exhaust", ignoreCase = true),
            "expected an id-exhaustion message, got: ${e.message}",
        )
    }

    /** A generated world whose ids 1..[lastUsed] all belong to dead realms with no capital. */
    private fun worldWithIdsUsedUpTo(lastUsed: Int): WorldState {
        val s = MapGen.generate(42L, 200, 140)
        for (id in 1..lastUsed) {
            s.empires += Empire(id, "Stub$id", capitalHex = Empire.NO_CAPITAL, treasury = 0, eliminated = true)
        }
        return s
    }

    /** Round 10: 128 is the first id a signed byte reads back negative. */
    @Test fun `the 128th realm of a world owns the land it is given`() {
        val s = worldWithIdsUsedUpTo(127)
        val realm = Spawn.spawnEmpire(s, tuning, "Realm128")
        assertEquals(128, realm.id)
        assertEquals(128, s.owner[realm.capitalHex])
    }

    /** Round 10: 256 is the first id a truncated byte writes as nobody. */
    @Test fun `the 256th realm of a world owns the land it is given`() {
        val s = worldWithIdsUsedUpTo(255)
        val realm = Spawn.spawnEmpire(s, tuning, "Realm256")
        assertEquals(256, realm.id)
        assertEquals(256, s.owner[realm.capitalHex])
    }

    /** A handcrafted world: a solid continent on the left, open water, and a small island —
     *  the World 2 geometry that stranded empire 3 (issue #394), at test scale. */
    private fun continentAndIsland(islandSide: Int): WorldState {
        val width = 60; val height = 40
        val terrain = ByteArray(width * height) { Terrain.WATER.toByte() }
        for (row in 0 until height) for (col in 0 until 30) terrain[row * width + col] = 1
        for (row in 18 until 18 + islandSide) for (col in 50 until 50 + islandSide) {
            terrain[row * width + col] = 1
        }
        return WorldState(
            width, height, terrain,
            owner = OwnerPlane(width * height), control = ByteArray(width * height),
            empires = mutableListOf(), armies = mutableListOf(), garrisons = mutableListOf(),
            tick = 0, seed = 1L, nextEntityId = 1,
        )
    }

    @Test fun `a mature world never spawns onto an island too small to play on`() {
        // The live defect (issue #394): the incumbent owns the continent, so the proximity
        // filters exclude it and the farthest surviving land is an offshore island — where
        // empire 3 spent its whole existence owning 73 of 73 reachable hexes. Refusing to spawn
        // is the ruling: a clear failure tells the operator the world is full, where the old
        // behavior silently produced an empire that cannot play, cannot lose, and cannot leave.
        val t = Tuning(spawnBlanketRadius = 4)
        val s = continentAndIsland(islandSide = 3) // 9-hex island < the 61-hex blanket floor
        s.empires += Empire(id = 1, name = "Incumbent", capitalHex = Hexes.id(15, 20, s.width), treasury = 1000)
        for (h in 0 until s.size) if (s.terrain[h].toInt() != Terrain.WATER && h % s.width < 30) s.owner[h] = 1

        val e = assertFailsWith<IllegalStateException> { Spawn.spawnEmpire(s, t, "Stranded") }
        assertTrue("no candidate" in e.message!!, e.message)
    }

    @Test fun `the landmass threshold binds exactly — at it spawns, below it refuses`() {
        // First-spawn branch on purpose: a first player on a doomed island is exactly as
        // unplayable as a respawned one, so the viability filter applies to every branch.
        val ok = continentAndIsland(islandSide = 3)
        // Drown the continent: only the 9-hex island remains.
        for (h in 0 until ok.size) if (h % ok.width < 30) ok.terrain[h] = Terrain.WATER.toByte()
        val atThreshold = Tuning(spawnBlanketRadius = 1, minSpawnLandmassHexes = 9)
        val a = Spawn.spawnEmpire(ok, atThreshold, "Islander")
        assertEquals(9, floodSize(ok, a.capitalHex))

        val tooSmall = continentAndIsland(islandSide = 3)
        for (h in 0 until tooSmall.size) if (h % tooSmall.width < 30) tooSmall.terrain[h] = Terrain.WATER.toByte()
        val above = Tuning(spawnBlanketRadius = 1, minSpawnLandmassHexes = 10)
        assertFailsWith<IllegalStateException> { Spawn.spawnEmpire(tooSmall, above, "NoRoom") }
    }

    @Test fun `respawnFresh inherits the viability rule`() {
        val t = Tuning(spawnBlanketRadius = 4)
        val s = continentAndIsland(islandSide = 3)
        s.empires += Empire(id = 1, name = "Incumbent", capitalHex = Hexes.id(15, 20, s.width), treasury = 1000)
        s.empires += Empire(id = 2, name = "Dead", capitalHex = Hexes.id(5, 5, s.width), treasury = 0).apply { eliminated = true }
        for (h in 0 until s.size) if (s.terrain[h].toInt() != Terrain.WATER && h % s.width < 30) s.owner[h] = 1

        assertFailsWith<IllegalStateException> {
            Spawn.respawnFresh(s, t, id = 2, name = "Dead", report = null)
        }
    }

    /** Flood-fill size of the land component containing [start] — the property the fix rules on. */
    private fun floodSize(s: WorldState, start: Int): Int {
        val seen = BooleanArray(s.size)
        val queue = ArrayDeque<Int>()
        seen[start] = true; queue.addLast(start)
        var count = 0
        val buf = IntArray(6)
        while (queue.isNotEmpty()) {
            val h = queue.removeFirst(); count++
            val n = Hexes.neighbors(h, s.width, s.height, buf)
            for (i in 0 until n) {
                val nh = buf[i]
                if (!seen[nh] && s.terrain[nh].toInt() != Terrain.WATER) { seen[nh] = true; queue.addLast(nh) }
            }
        }
        return count
    }

    /** Two land bodies BOTH above the blanket floor — the case #394 does not close (issue #488).
     *  Body A is the left continent (30 x 40 = 1,200 hexes); body B is an 8 x 8 island (64 hexes)
     *  far to the east. At `r = 4` the floor is 61, so both are "viable" and only reachability
     *  separates them. */
    private fun twoViableContinents(): WorldState {
        val width = 60; val height = 40
        val terrain = ByteArray(width * height) { Terrain.WATER.toByte() }
        for (row in 0 until height) for (col in 0 until 30) terrain[row * width + col] = 1
        for (row in 16 until 24) for (col in 50 until 58) terrain[row * width + col] = 1
        return WorldState(
            width, height, terrain,
            owner = OwnerPlane(width * height), control = ByteArray(width * height),
            empires = mutableListOf(), armies = mutableListOf(), garrisons = mutableListOf(),
            tick = 0, seed = 1L, nextEntityId = 1,
        )
    }

    /** Whether [a] and [b] sit in the same land component — the property water impassability makes
     *  decisive: with no naval mechanic, two empires on two components can never fight. */
    private fun sameLandmass(s: WorldState, a: Int, b: Int): Boolean {
        val seen = BooleanArray(s.size)
        val queue = ArrayDeque<Int>()
        seen[a] = true; queue.addLast(a)
        val buf = IntArray(6)
        while (queue.isNotEmpty()) {
            val h = queue.removeFirst()
            if (h == b) return true
            val n = Hexes.neighbors(h, s.width, s.height, buf)
            for (i in 0 until n) {
                val nh = buf[i]
                if (!seen[nh] && s.terrain[nh].toInt() != Terrain.WATER) { seen[nh] = true; queue.addLast(nh) }
            }
        }
        return false
    }

    @Test fun `a second capital lands on a landmass its armies can reach, not the far continent`() {
        // Issue #488, the half #394 left open: the island is above the blanket floor here, so the
        // viability filter passes it — and the depth/distance tie-break actively PREFERS it, since
        // it is the farthest land from the incumbent. Two empires placed that way can never fight,
        // and the game has no end state for that (World 2, #444).
        val t = Tuning(spawnBlanketRadius = 4)
        val s = twoViableContinents()
        val incumbent = Hexes.id(5, 20, s.width)
        s.empires += Empire(id = 1, name = "Incumbent", capitalHex = incumbent, treasury = 1000)
        // A modest holding around the capital, so the continent still offers legal candidates.
        for (h in 0 until s.size) {
            if (s.terrain[h].toInt() != Terrain.WATER && Hexes.distance(h, incumbent, s.width) < 4) s.owner[h] = 1
        }

        val second = Spawn.spawnEmpire(s, t, "Neighbour")

        assertTrue(
            sameLandmass(s, incumbent, second.capitalHex),
            "capital ${second.capitalHex} is on a landmass the incumbent's armies can never reach",
        )
        assertTrue(second.capitalHex % s.width < 30, "expected the continent, got the island")
    }

    @Test fun `refuses when only unreachable land survives, leaving the world untouched`() {
        // Same geometry, but the incumbent owns the whole continent: every reachable candidate is
        // inside the proximity mask, and the only land left is across water. The #394 ruling
        // applies unchanged — refuse loudly rather than seed the next #444.
        val t = Tuning(spawnBlanketRadius = 4)
        val s = twoViableContinents()
        s.empires += Empire(id = 1, name = "Incumbent", capitalHex = Hexes.id(15, 20, s.width), treasury = 1000)
        for (h in 0 until s.size) if (s.terrain[h].toInt() != Terrain.WATER && h % s.width < 30) s.owner[h] = 1
        val ownerBefore = s.owner.copyOf()
        val empiresBefore = s.empires.map { it.id }

        val e = assertFailsWith<IllegalStateException> { Spawn.spawnEmpire(s, t, "Stranded") }

        assertTrue("reachable" in e.message!!, "expected a reachability message, got: ${e.message}")
        assertEquals(empiresBefore, s.empires.map { it.id }, "a refused spawn must add no empire")
        assertTrue(ownerBefore == s.owner, "a refused spawn must paint nothing")
        assertTrue(s.armies.isEmpty(), "a refused spawn must create no army")
    }

    @Test fun `regenerate places every empire on one landmass — the call the reseed will make`() {
        // The exact path `POST /admin/world/regenerate` runs for #444. Seed 66 at r = 8 is a real
        // MapGen world with two bodies above the floor (8,487 and 304 hexes against a floor of
        // 217), and the old rule put empire 2 on the small one — farther away, which the
        // tie-break prefers.
        val t = Tuning(spawnBlanketRadius = 8)
        val old = MapGen.generate(42L, 200, 140)
        old.empires += Empire(id = 1, name = "Alpha", capitalHex = 0, treasury = 0)
        old.empires += Empire(id = 2, name = "Beta", capitalHex = 0, treasury = 0)

        val fresh = WorldOps.regenerate(old, t, newSeed = 66L, report = TickReport(0), revive = setOf(1, 2))

        val capitals = fresh.empires.sortedBy { it.id }.map { it.capitalHex }
        assertEquals(2, capitals.size)
        assertTrue(
            sameLandmass(fresh, capitals[0], capitals[1]),
            "regenerated capitals ${capitals[0]} and ${capitals[1]} are on disconnected landmasses",
        )
        // Guard against the assertion going vacuous if this seed's map ever becomes one body:
        // the far island must still exist and still be viable under this tuning.
        val islandHex = (0 until fresh.size).firstOrNull {
            fresh.terrain[it].toInt() != Terrain.WATER && !sameLandmass(fresh, capitals[0], it) &&
                floodSize(fresh, it) >= t.minSpawnLandmassHexes
        }
        assertNotNull(islandHex, "seed 66 no longer offers a second viable landmass — pick a new seed")
    }

    @Test fun `spawnEmpire with a report touches every painted hex plus the capital`() {
        val s = MapGen.generate(42L, 200, 140)
        val r = TickReport(1)

        val empire = Spawn.spawnEmpire(s, tuning, "Alpha", r)

        assertTrue(r.changedChunks.isNotEmpty(), "spawning an empire must mark its painted hexes changed")
        val capitalChunk = (empire.capitalHex % s.width) / 64 + ((empire.capitalHex / s.width) / 64) * ((s.width + 63) / 64)
        assertTrue(
            r.changedChunks.contains(capitalChunk),
            "the capital's own chunk must be touched (chunk $capitalChunk not in ${r.changedChunks})",
        )
    }

    @Test fun `spawning a second empire never touches hexes already owned by the first`() {
        val s = MapGen.generate(42L, 200, 140)
        val a = Spawn.spawnEmpire(s, tuning, "Alpha")

        val ownedByABefore = (0 until s.size).filter { s.owner[it] == a.id }
        assertTrue(ownedByABefore.isNotEmpty())

        Spawn.spawnEmpire(s, tuning, "Beta")

        for (h in ownedByABefore) {
            assertEquals(a.id, s.owner[h], "hex $h changed owner away from empire ${a.id} during a later spawn")
        }
    }

    /**
     * Issue #549, from World 3's first real elimination: the respawn #544 shipped refused every
     * time with "world too crowded" on a map that was almost entirely unowned.
     *
     * The binding constraint was never crowding. A candidate must sit at least
     * `2 * spawnBlanketRadius` = 60 hexes from EVERY capital at once, and on one connected
     * continent there is often no such point no matter how empty the map is. (#549's arithmetic
     * said 80, reading `supplyFreeRadius`; the code uses `spawnBlanketRadius`, so the real
     * threshold is 60 — same mechanism, different number.)
     *
     * This fixture owns THREE HEXES on an 8,738-hex continent and still failed before the fix.
     * Seed 2 is not cherry-picked to be pathological: of seeds 1..12 at 200x140, seven refuse
     * this way and five do not, and the best three-capital layout on seed 42 clears the bar by a
     * single hex. The rule was one map-shape away from unsatisfiable, always.
     */
    private fun threeSpreadCapitals(seed: Long): Pair<WorldState, List<Int>> {
        val s = MapGen.generate(seed, 200, 140)
        val land = (0 until s.size).filter { s.terrain[it].toInt() != Terrain.WATER }
        // Capitals chosen to MINIMISE the largest distance any land hex has to its nearest
        // capital — the worst case for a rule that needs a hex far from all of them, and a fair
        // model of three players who spread out across one continent.
        val sample = land.filterIndexed { i, _ -> i % 7 == 0 }
        var caps = listOf(sample[sample.size / 2])
        repeat(2) {
            var bestH = -1
            var bestScore = Int.MAX_VALUE
            for (c in sample) {
                val trial = caps + c
                val worst = sample.maxOf { h -> trial.minOf { Hexes.distance(h, it, s.width) } }
                if (worst < bestScore) {
                    bestScore = worst
                    bestH = c
                }
            }
            caps = caps + bestH
        }
        caps.forEachIndexed { i, h ->
            s.empires += Empire(i + 1, "E${i + 1}", h, tuning.starterTreasury)
            s.owner[h] = i + 1
        }
        return s to caps
    }

    @Test fun `a respawn succeeds on an all-but-empty world no hex of which is far from every capital`() {
        val (s, caps) = threeSpreadCapitals(2L)
        val land = (0 until s.size).count { s.terrain[it].toInt() != Terrain.WATER }
        val owned = (0 until s.size).count { s.owner[it] != 0 }
        assertEquals(3, owned, "the fixture owns three hexes of $land — 'too crowded' cannot be the reason")
        val worst = (0 until s.size)
            .filter { s.terrain[it].toInt() != Terrain.WATER }
            .maxOf { h -> caps.minOf { Hexes.distance(h, it, s.width) } }
        assertTrue(worst < 2 * tuning.spawnBlanketRadius,
            "fixture must be one where the strict rule is unsatisfiable: worst $worst")

        val fresh = Spawn.spawnEmpire(s, tuning, "Returned")

        assertNotEquals(Terrain.WATER, s.terrain[fresh.capitalHex].toInt(), "respawned onto water")
        assertTrue(sameLandmass(s, fresh.capitalHex, caps[0]), "must land where the war is (#488)")
        assertTrue(s.armies.any { it.empireId == fresh.id }, "a starter army comes with it")
    }

    @Test fun `the relaxed placement still keeps its distance from owned ground`() {
        // What was relaxed is the capital-separation PREFERENCE, not the owned-proximity mask:
        // a respawn must never be planted next to a living empire's territory.
        val (s, _) = threeSpreadCapitals(2L)
        // Give empire 1 a real blanket so "owned ground" means something.
        Spawn.respawnAt(s, tuning, 1, "E1", s.empires.first().capitalHex, null)

        val fresh = Spawn.spawnEmpire(s, tuning, "Returned")

        val nearestOwned = (0 until s.size)
            .filter { s.owner[it] != 0 && s.owner[it] != fresh.id }
            .minOf { Hexes.distance(fresh.capitalHex, it, s.width) }
        assertTrue(nearestOwned > 1, "planted on someone's doorstep: $nearestOwned")
    }

    @Test fun `the strict separation is still preferred when the world can honour it`() {
        // One empire on a map with room to spare: the relaxation must not fire, and the placement
        // must be exactly what it was before #549.
        val strict = MapGen.generate(42L, 200, 140)
        Spawn.spawnEmpire(strict, tuning, "Alpha")
        val second = Spawn.spawnEmpire(strict, tuning, "Beta")

        val minDist = strict.empires.filter { it.id != second.id }
            .minOf { Hexes.distance(second.capitalHex, it.capitalHex, strict.width) }
        assertTrue(minDist >= 2 * tuning.spawnBlanketRadius,
            "with room to spare the strict rule must still hold: $minDist")
    }


    // --- Round 7 Task 2: a ridge divides a landmass -----------------------------------------

    /** An all-plains world with a full-height MOUNTAIN column at `x`, minus any `passes`. */
    private fun ridgedWorld(w: Int = 120, h: Int = 120, x: Int = 60, passes: List<Int> = emptyList()): WorldState {
        val s = WorldState.empty(w, h, 1L)
        s.terrain.fill(Terrain.PLAINS.toByte())
        for (y in 0 until h) {
            val hex = Hexes.id(x, y, w)
            s.terrain[hex] = if (y in passes) Terrain.HILLS.toByte() else Terrain.MOUNTAIN.toByte()
        }
        return s
    }

    // The #394 rule now asks the round-7 question: not "is there land here" but "is there land my
    // ARMIES can reach". An unbroken range is as final as a strait, so the far side must not be
    // offered to a capital that could never walk back.
    @Test
    fun `an unbroken ridge splits the world the way a strait would`() {
        val s = ridgedWorld()
        val t = Tuning()
        val first = Spawn.spawnEmpire(s, t, "A")

        val second = Spawn.spawnEmpire(s, t, "B")

        val regions = Traversal.regions(s, t)
        assertEquals(
            regions[first.capitalHex], regions[second.capitalHex],
            "capitals must share a traversable region, not sit either side of the wall",
        )
    }

    @Test
    fun `one pass makes the two sides one landmass again`() {
        val s = ridgedWorld(passes = listOf(60))
        val t = Tuning()

        val regions = Traversal.regions(s, t)

        assertEquals(1, regions.filter { it >= 0 }.toSet().size, "one pass should join the sides")
    }
}
