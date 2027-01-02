package er.sim

import er.sim.pass.ForceKind
import java.util.SplittableRandom
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class SoakTest {
    /**
     * Every army as it stood before a tick, and then as the tick's reports say it became: what the
     * reports tell of an army must add up to the army the tick left.
     */
    private class Ledger(before: WorldState, private val t: Tuning) {
        private val realmOf = before.armies.associateTo(mutableMapOf()) { it.id to it.empireId }
        private val counts = before.armies.associateTo(mutableMapOf()) { it.id to it.counts.toList() }

        /** Why an army is gone, for every army the reports say is gone. */
        private val ends = mutableMapOf<Int, MutableList<String>>()

        private fun end(armyId: Int, cause: String) { ends.getOrPut(armyId) { mutableListOf() } += cause }

        /** Asserts what holds after every tick; returns how many armies starved in it. */
        fun assertBalances(s: WorldState, r: TickReport): Int {
            val at = "tick ${r.tick}"
            val living = s.armies.associateBy { it.id }
            var starving = 0

            for ((realm, report) in r.perEmpire) for (event in report.events) {
                when (event) {
                    is ReportEvent.OrderApplied -> read(realm, event)
                    // The only step the reports leave out: they say that a realm is bankrupt, not what it lost.
                    is ReportEvent.Economy -> if (event.bankrupt) {
                        for (id in counts.keys.filter { realmOf[it] == realm }) {
                            val had = counts.getValue(id).toIntArray()
                            val lost = Composition.spreadLoss(had, maxOf(1, had.sum() / t.bankruptcyShrinkDivisor))
                            counts[id] = had.zip(lost, Int::minus)
                        }
                    }
                    is ReportEvent.BattleTick ->
                        if (event.kind == ForceKind.ARMY) counts[event.forceId] = event.countsAfter!!
                    is ReportEvent.ForceDestroyed ->
                        if (event.kind == ForceKind.ARMY && event.empireId == realm) end(event.forceId, "battle")
                    is ReportEvent.ForceLost -> if (event.kind == ForceKind.ARMY) end(event.forceId, event.cause)
                    is ReportEvent.SupplyCut -> assertEquals(realm, realmOf[event.armyId], "$at: $event")
                    is ReportEvent.SupplyRestored -> assertEquals(realm, realmOf[event.armyId], "$at: $event")
                    is ReportEvent.Starving -> {
                        starving++
                        assertEquals(realm, realmOf[event.armyId], "$at: $event")
                        assertEquals(event.loss, event.lossByType.sum(), "$at: $event")
                        assertEquals(event.sizeAfter, event.countsAfter.sum(), "$at: $event")
                        val had = counts.getValue(event.armyId)
                        assertEquals(event.countsAfter, had.zip(event.lossByType, Int::minus), "$at: $event from $had")
                        counts[event.armyId] = event.countsAfter
                        val army = living[event.armyId]
                        if (army == null) assertEquals(0, event.sizeAfter, "$at: $event, and the army is gone")
                        else assertEquals(false to 0, army.connected to army.stock, "$at: $event")
                    }
                    else -> {}
                }
            }

            for (army in s.armies) {
                assertTrue(army.stock in 0..t.stockMax, "$at: army ${army.id} has a stock of ${army.stock}")
                assertEquals(counts[army.id], army.counts.toList(), "$at: army ${army.id}")
            }
            for (id in realmOf.keys) {
                val causes = ends[id].orEmpty()
                assertEquals(if (id in living) 0 else 1, causes.size, "$at: army $id, in the world: ${id in living}, ended by $causes")
            }
            for (e in s.empires.filter { !it.eliminated }) {
                val stands = s.owner[e.capitalHex] == e.id || s.armies.any { it.empireId == e.id }
                assertTrue(stands, "$at: realm ${e.id} lives with neither its capital nor an army")
            }
            return starving
        }

        private fun read(realm: Int, order: ReportEvent.OrderApplied) {
            val after = order.countsAfter ?: return
            val army = order.forceId!!
            realmOf[army] = realm
            counts[army] = after
            when (order.orderType) {
                "split" -> { realmOf[order.otherForceId!!] = realm; counts[order.otherForceId!!] = order.counts!! }
                "merge" -> end(order.otherForceId!!, "merge")
            }
        }
    }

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
            s.empires += e; s.owner[cap] = e.id; s.control[cap] = 255.toByte()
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
            val ledger = Ledger(s, t)
            val t0 = System.nanoTime()
            val r = TickPipeline.tick(s, orders, t, checkInvariants = true)
            slowest = maxOf(slowest, System.nanoTime() - t0)
            ledger.assertBalances(s, r)
        }
        assertTrue(slowest < 2_000_000_000L, "slowest tick ${slowest / 1_000_000} ms")
        // world hasn't degenerated: nobody owns > 60% of land
        val land = s.terrain.count { it.toInt() != Terrain.WATER }
        for (e in s.empires.filter { !it.eliminated }) {
            val owned = (0 until s.size).count { s.owner[it] == e.id }
            assertTrue(owned < land * 60 / 100, "empire ${e.id} owns $owned of $land")
        }
    }

    @Test fun `300 ticks with bots of every unit type that split and merge hold invariants and tick budget`() {
        val s = MapGen.generate(11L, 200, 140)
        val rng = SplittableRandom(2L)
        val spawns = mutableListOf<Int>()
        while (spawns.size < 6) {
            val h = rng.nextInt(s.size)
            if (s.terrain[h].toInt() != Terrain.WATER &&
                spawns.none { Hexes.distance(it, h, s.width) < 30 }) spawns += h
        }
        spawns.forEachIndexed { i, cap ->
            val e = Empire(i + 1, "Bot${i + 1}", cap, 20_000)
            s.empires += e; s.owner[cap] = e.id; s.control[cap] = 255.toByte()
            s.armies += Army(s.nextEntityId++, e.id, cap, UnitTypes.counts(infantry = 60, cavalry = 30, siege = 10))
        }
        val t = Tuning()
        val recruits = listOf(listOf(100, 0, 0), listOf(0, 60, 0), listOf(40, 0, 30), listOf(40, 30, 10))
        val applied = mutableMapOf<String, Int>()
        var mixedFights = 0
        var slowest = 0L
        var starved = 0
        var cuts = 0
        var restored = 0
        for (tick in 1..300) {
            val orders = s.empires.filter { !it.eliminated }.flatMap { e ->
                val my = s.armies.filter { it.empireId == e.id }
                val rivals = s.empires.filter { !it.eliminated && it.id != e.id }.map { it.capitalHex }
                buildList {
                    my.forEach { a ->
                        val out = IntArray(6); val n = Hexes.neighbors(a.hex, s.width, s.height, out)
                        val steps = out.take(n).filter { s.terrain[it].toInt() != Terrain.WATER }
                        if (steps.isEmpty()) return@forEach
                        // Half of the steps are towards the nearest rival, so that armies meet.
                        val target = rivals.minByOrNull { Hexes.distance(a.hex, it, s.width) }
                        val step = if (target != null && rng.nextBoolean()) steps.minBy { Hexes.distance(it, target, s.width) }
                            else steps[rng.nextInt(steps.size)]
                        val together = my.firstOrNull { it.id < a.id && it.hex == a.hex }
                        when {
                            together != null && rng.nextInt(3) == 0 -> add(MergeArmies(e.id, a.id, together.id))
                            rng.nextInt(20) == 0 -> add(SplitArmy(e.id, a.id, a.counts.map { it / 2 }, listOf(step)))
                            else -> add(MoveArmy(e.id, a.id, listOf(step)))
                        }
                    }
                    if (e.treasury > 5_000 && rng.nextInt(4) == 0)
                        add(RecruitArmy(e.id, recruits[rng.nextInt(recruits.size)]))
                    if (rng.nextInt(6) == 0 && my.isNotEmpty())
                        add(BuildGarrison(e.id, my[0].hex, 50))
                }
            }
            val ledger = Ledger(s, t)
            val t0 = System.nanoTime()
            val r = TickPipeline.tick(s, orders, t, checkInvariants = true)
            slowest = maxOf(slowest, System.nanoTime() - t0)
            starved += ledger.assertBalances(s, r)
            for (event in r.perEmpire.values.flatMap { it.events }) when (event) {
                is ReportEvent.OrderApplied -> applied.merge(event.orderType, 1, Int::plus)
                // What the army was when it fought: what it lost and what it has left.
                is ReportEvent.BattleTick -> {
                    val lost = event.lossByType; val left = event.countsAfter
                    if (lost != null && left != null && lost.indices.count { lost[it] + left[it] > 0 } > 1) mixedFights++
                }
                is ReportEvent.SupplyCut -> cuts++
                is ReportEvent.SupplyRestored -> restored++
                else -> {}
            }
        }
        assertTrue(slowest < 2_000_000_000L, "slowest tick ${slowest / 1_000_000} ms")
        assertTrue(mixedFights > 0, "no army of more than one type ever fought: $applied")
        assertTrue(starved > 0, "no army ever starved, and the soak says nothing of starvation")
        assertTrue(cuts > 0 && restored > 0, "the soak saw $cuts cuts and $restored restorations, and says too little of supply")
        assertTrue((applied["recruit"] ?: 0) > 0, "no recruit was applied: $applied")
        for (order in listOf("split", "merge")) assertTrue((applied[order] ?: 0) > 0, "no $order was applied: $applied")
    }
}
