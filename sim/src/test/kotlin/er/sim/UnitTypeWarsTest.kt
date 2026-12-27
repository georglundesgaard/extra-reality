package er.sim

import er.sim.pass.ForceKind
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/**
 * The scripted wars of unit types (design 2026-12-26, section 11, wars 2 to 5): what each type is
 * for, played through whole ticks at the default tuning on small fixed maps.
 *
 * They assert who is first, who holds more and who is left standing, never an exact number, so the
 * table can be tuned without rewriting them. Every army is bought: a realm spends exactly the sum
 * the war names and has [RESERVE] beyond it, because a realm with nothing left is bankrupt in the
 * tick of its recruit and loses a tenth of the army it just paid for. War 10, conservation, is in
 * [ArmyOrdersTest].
 */
class UnitTypeWarsTest {
    private val t = Tuning()

    private companion object {
        const val RESERVE = 500
        const val LONGEST_WAR = 60
    }

    /** How many units of [type] a sum buys. */
    private fun bought(type: Int, treasury: Int): Int = treasury / t.unitTypes[type].cost

    /** An army bought for these sums, one per type. */
    private fun army(infantry: Int = 0, cavalry: Int = 0, siege: Int = 0): IntArray = UnitTypes.counts(
        infantry = bought(UnitTypes.INFANTRY, infantry),
        cavalry = bought(UnitTypes.CAVALRY, cavalry),
        siege = bought(UnitTypes.SIEGE, siege),
    )

    /** One war on a plains map, and everything that happened in it. */
    private inner class War(val name: String, width: Int, height: Int) {
        val s = WorldState.empty(width, height, 1L).also { it.terrain.fill(Terrain.PLAINS.toByte()) }

        /** Every tick's world and events, for telling whether two runs were the same war. */
        val history = mutableListOf<Any>()

        fun hex(x: Int, y: Int) = Hexes.id(x, y, s.width)

        /** A realm that owns its capital hex and nothing else. */
        fun realm(id: Int, capital: Int, toSpend: Int) {
            s.empires += Empire(id, "Realm $id", capital, toSpend + RESERVE)
            s.owner[capital] = id
            s.control[capital] = 255.toByte()
        }

        /** One tick, in which every order is carried out and no realm goes bankrupt. */
        fun tick(vararg orders: Order): TickReport {
            val r = TickPipeline.tick(s, orders.toList(), t)
            val events = s.empires.map { r.empire(it.id).events.toList() }
            assertEquals(emptyList(), events.flatten().filterIsInstance<ReportEvent.OrderRejected>())
            assertTrue(events.flatten().filterIsInstance<ReportEvent.Economy>().none { it.bankrupt }, "tick ${r.tick}")
            history.add(Snapshot.encode(s).toList() to events)
            return r
        }

        /** One tick in which each realm recruits what is named for it; the new armies, in that order. */
        fun recruit(vararg armies: Pair<Int, IntArray>): List<Army> {
            val r = tick(*armies.map { (realm, counts) -> RecruitArmy(realm, counts.toList()) }.toTypedArray())
            val ids = armies.map { it.first }.distinct().associateWith { realm ->
                r.empire(realm).events.filterIsInstance<ReportEvent.OrderApplied>().map { it.forceId }.iterator()
            }
            return armies.map { (realm, counts) ->
                val id = ids.getValue(realm).next()
                s.armies.first { it.id == id }.also { assertEquals(counts.toList(), it.counts.toList()) }
            }
        }

        /** Has the realm spent all it was given to spend? Upkeep comes out of the reserve. */
        fun assertSpent(realm: Int) = s.empire(realm)!!.treasury.let {
            assertTrue(it in 0..RESERVE, "$name: realm $realm has $it left, not 0 to $RESERVE")
        }

        /** Along the row [army] stands on, to column [x]. */
        fun march(army: Army, x: Int): MoveArmy {
            val from = Hexes.x(army.hex, s.width)
            val columns = if (x > from) from + 1..x else from - 1 downTo x
            return MoveArmy(army.empireId, army.id, columns.map { hex(it, Hexes.y(army.hex, s.width)) })
        }
    }

    /** Plays the war twice; the two must be the same war, tick for tick. Returns what it showed. */
    private fun <T> twice(play: () -> Pair<War, T>): T {
        val (first, shown) = play()
        val (second, shownAgain) = play()
        assertEquals(shown, shownAgain)
        assertTrue(first.history == second.history, "the same orders must give the same war")
        return shown
    }

    // --- War 2: the race ------------------------------------------------------------------------

    @Test fun `the race - cavalry before infantry before siege, and a mixed army with its slowest`() {
        val arrivals = twice {
            val war = War("the race", 110, 7)
            war.realm(1, war.hex(5, 3), toSpend = 7_500)
            val runners = war.recruit(
                1 to army(infantry = 1_000),
                1 to army(cavalry = 2_000),
                1 to army(siege = 2_000),
                1 to army(infantry = 500, cavalry = 1_000, siege = 1_000),
            )
            war.assertSpent(1)

            val finish = war.hex(95, 3)
            val arrived = mutableMapOf<Int, Int>()
            var orders = runners.map { war.march(it, 95) }
            for (tick in 1..LONGEST_WAR) {
                war.tick(*orders.toTypedArray())
                orders = emptyList()
                for (army in runners) if (army.hex == finish) arrived.putIfAbsent(army.id, tick)
                if (arrived.size == runners.size) break
            }
            war to runners.map { arrived.getValue(it.id) }
        }

        val (infantry, cavalry, siege, mixed) = arrivals
        assertTrue(cavalry < infantry, "cavalry on tick $cavalry, infantry on $infantry")
        assertTrue(infantry < siege, "infantry on tick $infantry, siege troops on $siege")
        assertEquals(siege, mixed, "the mixed army arrives with its siege troops")
    }

    // --- War 3: the land grab -------------------------------------------------------------------

    /** Hexes owned after five ticks by a realm that spends [treasury] on [counts] and stands still. */
    private fun landGrabbed(treasury: Int, counts: IntArray): Int = twice {
        val war = War("the land grab, $treasury on ${counts.toList()}", 60, 60)
        war.realm(1, war.hex(30, 30), toSpend = treasury)
        war.recruit(1 to counts)
        war.assertSpent(1)
        repeat(4) { war.tick() }
        war to (0 until war.s.size).count { war.s.owner[it] == 1 }
    }

    @Test fun `the land grab - cavalry claims more empty land for the same treasury`() {
        for (treasury in listOf(1_000, 4_000)) {
            val infantry = landGrabbed(treasury, army(infantry = treasury))
            val cavalry = landGrabbed(treasury, army(cavalry = treasury))
            assertTrue(cavalry > infantry, "for $treasury: cavalry $cavalry hexes, infantry $infantry")
        }
    }

    // --- War 4: the field -----------------------------------------------------------------------

    private enum class Arm { INFANTRY, CAVALRY }

    /** Two realms with 3,000 each meet halfway between their capitals; whose army is left, and how much of it. */
    private fun fieldBattle(west: Arm, east: Arm): Pair<Arm, Int> = twice {
        val war = War("the field, $west against $east", 60, 21)
        war.realm(1, war.hex(10, 10), toSpend = 3_000)
        war.realm(2, war.hex(50, 10), toSpend = 3_000)
        fun raised(arm: Arm) = when (arm) {
            Arm.INFANTRY -> army(infantry = 3_000)
            Arm.CAVALRY -> army(cavalry = 3_000)
        }
        val (a, b) = war.recruit(1 to raised(west), 2 to raised(east))
        war.assertSpent(1)
        war.assertSpent(2)

        war.tick(war.march(a, 30), war.march(b, 30))
        for (tick in 2..LONGEST_WAR) if (war.s.armies.size == 2) war.tick()

        val standing = war.s.armies.single()
        war to ((if (standing.id == a.id) west else east) to standing.size)
    }

    @Test fun `the field - infantry destroys cavalry of the same price`() {
        // From both sides: neither the lower realm id nor the lower army id may decide it.
        val (fromWest, _) = fieldBattle(west = Arm.INFANTRY, east = Arm.CAVALRY)
        assertEquals(Arm.INFANTRY, fromWest)
        val (fromEast, _) = fieldBattle(west = Arm.CAVALRY, east = Arm.INFANTRY)
        assertEquals(Arm.INFANTRY, fromEast)
    }

    // --- War 5: the wall ------------------------------------------------------------------------

    /** From the first tick with a battle exchange to the one that ended the siege, counting both. */
    private data class Siege(val garrisonFell: Boolean, val ticks: Int, val unitsLost: Int, val garrisonLeft: Int)

    /** Realm 1 spends 3,000 on [counts] and marches it up to a garrison of 200 on realm 2's own ground. */
    private fun siege(counts: IntArray): Siege = twice {
        val war = War("the wall, ${counts.toList()}", 60, 31)
        val s = war.s
        val wall = war.hex(35, 15)
        war.realm(1, war.hex(7, 15), toSpend = 3_000)
        war.realm(2, war.hex(42, 15), toSpend = 0)
        for (h in 0 until s.size) {
            if (Hexes.distance(h, wall, s.width) > 10) continue
            s.owner[h] = 2
            s.control[h] = 255.toByte()
        }
        val garrison = Garrison(s.nextEntityId++, 2, wall, 200).also { s.garrisons += it }

        val (army) = war.recruit(1 to counts)
        war.assertSpent(1)

        var fighting = 0
        var orders = listOf(war.march(army, 34))
        var end: Siege? = null
        for (tick in 1..LONGEST_WAR) {
            val events = war.tick(*orders.toTypedArray()).empire(1).events
            orders = emptyList()
            if (fighting > 0 || events.any { it is ReportEvent.BattleTick }) fighting++
            val dead = events.filterIsInstance<ReportEvent.ForceDestroyed>()
            if (dead.isEmpty()) continue
            val fell = dead.any { it.kind == ForceKind.GARRISON && it.forceId == garrison.id }
            val left = if (dead.any { it.kind == ForceKind.ARMY }) 0 else army.size
            end = Siege(fell, fighting, Composition.size(counts) - left, garrison.strength)
            break
        }
        war to checkNotNull(end) { "nobody won in $LONGEST_WAR ticks: ${counts.toList()} against ${garrison.strength}" }
    }

    @Test fun `the wall - siege troops take a garrison faster and cheaper, and cavalry fails`() {
        val infantry = siege(army(infantry = 3_000))
        val withSiege = siege(army(infantry = 2_000, siege = 1_000))
        val cavalry = siege(army(cavalry = 3_000))

        assertTrue(infantry.garrisonFell, "$infantry")
        assertTrue(withSiege.garrisonFell, "$withSiege")
        assertTrue(withSiege.ticks < infantry.ticks, "with siege troops $withSiege, infantry alone $infantry")
        assertTrue(withSiege.unitsLost < infantry.unitsLost, "with siege troops $withSiege, infantry alone $infantry")
        assertEquals(bought(UnitTypes.CAVALRY, 3_000), cavalry.unitsLost, "the cavalry is destroyed: $cavalry")
        assertTrue(!cavalry.garrisonFell && cavalry.garrisonLeft > 0, "and the garrison stands: $cavalry")
    }
}
