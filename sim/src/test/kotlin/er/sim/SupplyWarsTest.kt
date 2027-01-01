package er.sim

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

/**
 * The scripted wars of supply (design 2026-12-26, section 11, wars 6 to 9): what cuts an army's line
 * home and what a cut costs it, played through whole ticks at the default tuning on small fixed maps
 * of plains.
 *
 * Where a war counts ticks of stock it reads them from the tuning, so the starting values can move
 * without rewriting it. Ticks are counted from 1, the first tick of the war.
 */
class SupplyWarsTest {
    private val t = Tuning()

    private companion object {
        const val TREASURY = 5_000
        const val LONGEST_WAR = 200
    }

    /** One tick in the life of an army: how the tick left it, and what its realm was told of its supply. */
    private data class Day(
        val tick: Int, val hex: Int, val size: Int, val stock: Int, val connected: Boolean, val events: List<ReportEvent>,
    ) {
        val cut get() = events.any { it is ReportEvent.SupplyCut }
        val restored get() = events.any { it is ReportEvent.SupplyRestored }
        val starving get() = events.any { it is ReportEvent.Starving }
        val starved get() = events.any { it is ReportEvent.ForceLost && it.cause == "starvation" }
    }

    /** One war on a plains map, and everything that happened in it. */
    private inner class War(width: Int, height: Int = 9) {
        val s = WorldState.empty(width, height, 1L).also { it.terrain.fill(Terrain.PLAINS.toByte()) }

        /** Every tick's world and events, for telling whether two runs were the same war. */
        val history = mutableListOf<Any>()

        private val lives = mutableMapOf<Army, MutableList<Day>>()

        fun hex(x: Int, y: Int) = Hexes.id(x, y, s.width)

        fun realm(id: Int, capital: Int, treasury: Int = TREASURY) {
            s.empires += Empire(id, "Realm $id", capital, treasury)
        }

        /** Gives [columns], the whole height of the map, to [realm] at [control]. */
        fun hold(realm: Int, columns: IntRange, control: Int) {
            for (y in 0 until s.height) for (x in columns) {
                s.owner[hex(x, y)] = realm
                s.control[hex(x, y)] = control.toByte()
            }
        }

        /** An army whose every day is kept in [life]. */
        fun army(realm: Int, hex: Int, counts: IntArray): Army =
            Army(s.nextEntityId++, realm, hex, counts).also { s.armies += it; lives[it] = mutableListOf() }

        fun garrison(realm: Int, hex: Int, strength: Int) {
            s.garrisons += Garrison(s.nextEntityId++, realm, hex, strength)
        }

        fun life(army: Army): List<Day> = lives.getValue(army)

        /** One tick, in which every order is carried out and no realm goes bankrupt. */
        fun tick(vararg orders: Order): TickReport {
            val r = TickPipeline.tick(s, orders.toList(), t)
            val events = s.empires.associate { it.id to r.empire(it.id).events.toList() }
            val all = events.values.flatten()
            assertEquals(emptyList(), all.filterIsInstance<ReportEvent.OrderRejected>())
            assertTrue(all.filterIsInstance<ReportEvent.Economy>().none { it.bankrupt }, "tick ${history.size + 1}")
            history.add(Snapshot.encode(s).toList() to events)
            for ((army, days) in lives) {
                // An army that starved is no longer in the world, and its days end with that one.
                if (days.lastOrNull()?.size == 0) continue
                val own = events.getValue(army.empireId).filter { it.isAboutSupplyOf(army.id) }
                days += Day(history.size, army.hex, army.size, army.stock, army.connected, own)
            }
            return r
        }

        /** Along the row [army] stands on, to column [x]. */
        fun march(army: Army, x: Int): MoveArmy = MoveArmy(army.empireId, army.id, row(army.hex, x))

        /** The hexes of [from]'s row from the one after it to column [x]. */
        fun row(from: Int, x: Int): List<Int> {
            val start = Hexes.x(from, s.width)
            val columns = if (x > start) start + 1..x else start - 1 downTo x
            return columns.map { hex(it, Hexes.y(from, s.width)) }
        }
    }

    private fun ReportEvent.isAboutSupplyOf(armyId: Int): Boolean = when (this) {
        is ReportEvent.SupplyCut -> this.armyId == armyId
        is ReportEvent.SupplyRestored -> this.armyId == armyId
        is ReportEvent.Starving -> this.armyId == armyId
        is ReportEvent.ForceLost -> forceId == armyId
        else -> false
    }

    /** Plays the war twice; the two must be the same war, tick for tick. Returns what it showed. */
    private fun <T> twice(play: () -> Pair<War, T>): T {
        val (first, shown) = play()
        val (second, shownAgain) = play()
        assertEquals(shown, shownAgain)
        assertTrue(first.history == second.history, "the same orders must give the same war")
        return shown
    }

    /** The ticks of [days] on which [what] holds. */
    private fun ticks(days: List<Day>, what: (Day) -> Boolean): List<Int> = days.filter(what).map { it.tick }

    // --- War 6: the cut -------------------------------------------------------------------------

    @Test fun `the cut - a raid behind a besieger starves it, and a relief restores it`() {
        val raid = 3
        val recruit = 25
        val relief = 26
        val lastTick = 40
        val (besieger, raider) = twice {
            val war = War(80)
            war.realm(1, war.hex(3, 4), treasury = 8_000)
            war.realm(2, war.hex(76, 4))
            war.garrison(1, war.hex(3, 4), 200)
            war.hold(1, 0..10, control = 255)
            war.hold(1, 11..30, control = 20)   // the thinly held line
            war.hold(2, 60..79, control = 255)
            val besieger = war.army(1, war.hex(40, 4), UnitTypes.counts(infantry = 300))
            val raider = war.army(2, war.hex(62, 0), UnitTypes.counts(cavalry = 200))

            val target = war.hex(22, 4)
            val ride = war.row(raider.hex, 22) + (1..4).map { war.hex(22, it) }
            var relieving = -1
            for (tick in 1..lastTick) when (tick) {
                raid -> {
                    war.tick(MoveArmy(2, raider.id, ride))
                    assertEquals(target, raider.hex, "the raider must reach the line in the tick it is ordered")
                }
                recruit -> {
                    val events = war.tick(RecruitArmy(1, 400)).empire(1).events
                    relieving = assertNotNull(events.filterIsInstance<ReportEvent.OrderApplied>().single().forceId)
                }
                relief -> war.tick(war.march(war.s.armies.first { it.id == relieving }, 19))
                else -> war.tick()
            }
            war to (war.life(besieger) to war.life(raider))
        }

        // The besieger: supplied until the raid lands, and cut off by it.
        assertEquals(listOf(raid), ticks(besieger) { it.cut }, "the ticks the besieger's supply was cut")
        assertEquals(raid, besieger.first { !it.connected }.tick, "the first tick the besieger was not connected")

        // Its stock lasts what the tuning says, and until it is gone the cut costs no units.
        val hungry = raid + t.stockMax
        assertEquals(hungry, besieger.first { it.starving }.tick, "the first tick of starvation")
        for (day in besieger.filter { it.tick in raid until hungry }) {
            assertEquals(t.stockMax - 1 - (day.tick - raid), day.stock, "the stock on tick ${day.tick}")
            assertEquals(300, day.size, "the size on tick ${day.tick}")
        }

        // From then until the relief it is smaller every tick.
        val restored = ticks(besieger) { it.restored }.single()
        assertTrue(restored >= relief, "restored on tick $restored, before the relief marched")
        for ((before, day) in besieger.zipWithNext().filter { (_, day) -> day.tick in hungry until restored }) {
            assertTrue(day.starving && day.size < before.size, "tick ${day.tick}: ${before.size}, then ${day.size}")
        }

        // Restored, it loses no more and fills its stock again.
        val left = besieger.first { it.tick == restored - 1 }.size
        for (day in besieger.filter { it.tick >= restored }) {
            assertTrue(day.connected && !day.starving, "$day")
            assertEquals(left, day.size, "the size on tick ${day.tick}")
            assertEquals(
                minOf(t.stockMax, (day.tick - restored + 1) * t.stockRefillPerTick), day.stock,
                "the stock on tick ${day.tick}",
            )
        }
        assertEquals(t.stockMax, besieger.last().stock, "the war must last until the stock is full")

        // The raider is deep in land that is not its own: what it does to the besieger it does to itself.
        assertEquals(listOf(raid), ticks(raider) { it.cut })
        for (day in raider.filter { it.tick in raid until hungry }) {
            assertEquals(t.stockMax - 1 - (day.tick - raid), day.stock, "the raider's stock on tick ${day.tick}")
        }
        assertTrue(raider.first { it.starving }.tick < relief, "the raider must starve before the relief comes")
    }

    // --- War 7, first half: the front -----------------------------------------------------------

    /** 25 ticks of 100 infantry of realm 1 standing at column [x], in realm 2's land. */
    private fun standing(x: Int): List<Day> = twice {
        val war = War(80)
        war.realm(1, war.hex(3, 4))
        war.realm(2, war.hex(76, 4))
        war.hold(1, 0..30, control = 255)
        war.hold(2, 31..79, control = 255)
        war.garrison(2, war.hex(72, 4), 100)
        val army = war.army(1, war.hex(x, 4), UnitTypes.counts(infantry = 100))
        repeat(25) { war.tick() }
        war to war.life(army)
    }

    @Test fun `the front - an army at the edge of its realm is supplied, one deep in the enemy's is not`() {
        for (day in standing(36)) {
            assertTrue(day.connected, "$day")
            assertEquals(t.stockMax, day.stock, "$day")
            assertEquals(emptyList(), day.events, "$day")
        }

        val deep = standing(55)
        assertEquals(listOf(1), ticks(deep) { it.cut })
        assertEquals(emptyList(), ticks(deep) { it.connected })
        assertEquals((t.stockMax + 1..25).toList(), ticks(deep) { it.starving })
    }

    // --- War 7, second half: the sprint ---------------------------------------------------------

    /** 100 infantry march [pace] hexes east on each of [ticks] ticks, over land nobody holds. */
    private fun marching(pace: Int, ticks: Int): List<Day> = twice {
        val war = War(120)
        war.realm(1, war.hex(3, 4))
        war.hold(1, 0..20, control = 255)
        val army = war.army(1, war.hex(10, 4), UnitTypes.counts(infantry = 100))
        for (tick in 1..ticks) {
            war.tick(war.march(army, 10 + tick * pace))
            assertEquals(war.hex(10 + tick * pace, 4), army.hex, "the army must keep the pace on tick $tick")
        }
        war to war.life(army)
    }

    @Test fun `the sprint - an army that outruns its own land is cut off, one that does not is not`() {
        val sprint = marching(pace = 30, ticks = 3)
        assertEquals(listOf(1), ticks(sprint) { it.cut })
        assertEquals(emptyList(), ticks(sprint) { it.connected })

        // Twice the radius the army claims, so that the land of one tick touches the land of the next.
        val counts = UnitTypes.counts(infantry = 100)
        val radius = minOf(
            Composition.radiusCap(counts, t),
            t.emissionRadiusBase + Composition.reach(counts, t) / t.emissionStrengthDivisor,
        )
        val advance = marching(pace = 2 * radius, ticks = 5)
        assertEquals((1..5).toList(), ticks(advance) { it.connected })
        assertEquals(emptyList(), ticks(advance) { it.cut })
    }

    /**
     * D38 in the field: 100 at a stock of 4 are reinforced by 300 and march 30 hexes in the same tick.
     * The land ends at column 10, so that the 400's own disc of claimed land does not reach back to it.
     */
    @Test fun `the reinforced sprint - reinforcements bring their stock into the field`() {
        fun day(march: Boolean): Day = twice {
            val war = War(120)
            war.realm(1, war.hex(3, 4))
            war.hold(1, 0..10, control = 255)
            val army = war.army(1, war.hex(3, 4), UnitTypes.counts(infantry = 100)).also { it.stock = 4 }
            val reinforce = ReinforceArmy(1, army.id, 300)
            if (march) war.tick(reinforce, war.march(army, 33)) else war.tick(reinforce)
            war to war.life(army).single()
        }
        val marched = day(march = true)
        assertEquals(listOf(400, 12), listOf(marched.size, marched.stock))   // 13 from the order, one taken by the cut
        assertTrue(marched.cut)
        val stayed = day(march = false)
        assertEquals(listOf(400, 16), listOf(stayed.size, stayed.stock))     // 13 and four, up to the most
        assertTrue(stayed.connected)
    }

    // --- War 8: the long line -------------------------------------------------------------------

    /** [ticks] ticks of 100 infantry standing at the end of a line that runs far beyond the capital's anchor. */
    private fun longLine(garrisoned: Boolean, ticks: Int): List<Day> = twice {
        val war = War(120)
        war.realm(1, war.hex(3, 4))
        war.hold(1, 0..43, control = 255)
        war.hold(1, 44..110, control = 30)
        if (garrisoned) war.garrison(1, war.hex(70, 4), 50)
        val army = war.army(1, war.hex(100, 4), UnitTypes.counts(infantry = 100))
        repeat(ticks) { war.tick() }
        war to war.life(army)
    }

    @Test fun `the long line - decay alone breaks it, and a garrison holds it`() {
        val cuts = ticks(longLine(garrisoned = false, ticks = 15)) { it.cut }
        assertEquals(1, cuts.size, "with no garrison the line must break within 15 ticks: $cuts")

        val held = longLine(garrisoned = true, ticks = 40)
        assertEquals((1..40).toList(), ticks(held) { it.connected })
    }

    // --- War 9: the fallen capital --------------------------------------------------------------

    /** The field army's days, the tick its capital hex changed owner, and the tick its realm was eliminated. */
    private data class Fall(val army: List<Day>, val capitalFell: Int?, val eliminated: Int?)

    private fun fallenCapital(infantry: Int): Fall = twice {
        val war = War(80)
        val capital = war.hex(22, 4)
        war.realm(1, capital)
        war.realm(2, war.hex(3, 4))
        war.hold(1, 20..60, control = 20)
        war.hold(2, 0..10, control = 255)
        val field = war.army(1, war.hex(58, 4), UnitTypes.counts(infantry = infantry))
        val invader = war.army(2, war.hex(3, 4), UnitTypes.counts(infantry = 300))

        var fell: Int? = null
        var eliminated: Int? = null
        for (tick in 1..LONGEST_WAR) {
            val r = if (tick == 3) war.tick(war.march(invader, 21)) else war.tick()
            if (fell == null && war.s.owner[capital] != 1) fell = tick
            if (ReportEvent.EmpireEliminated(1) in r.empire(1).events) eliminated = tick
            if (field !in war.s.armies) break
        }
        assertTrue(field !in war.s.armies, "$infantry infantry still stand after $LONGEST_WAR ticks")
        war to Fall(war.life(field), fell, eliminated)
    }

    /** How many ticks of starvation end an army of [size]. */
    private fun ticksToStarve(size: Int): Int =
        generateSequence(size) { it - maxOf(1, it / t.starvationShrinkDivisor) }.takeWhile { it > 0 }.count()

    @Test fun `the fallen capital - its field army starves, and the realm ends with it`() {
        // At the starting values the 52nd and the 75th tick from the cut: the design's own figures (6.3).
        for (infantry in listOf(100, 1_000)) {
            val (army, fell, eliminated) = fallenCapital(infantry)
            assertNotNull(fell, "the capital must fall")
            assertEquals(listOf(fell), ticks(army) { it.cut }, "$infantry: the ticks its supply was cut")
            assertEquals(fell, army.first { !it.connected }.tick, "$infantry: connected until the capital falls")

            val lost = army.last()
            assertTrue(lost.starved, "$infantry: the army is lost to starvation: $lost")
            assertEquals(lost.tick, eliminated, "$infantry: the realm ends in the tick of its last army")
            assertEquals(
                t.stockMax + ticksToStarve(infantry), lost.tick - fell + 1,
                "$infantry: the tick the army is lost, the tick of the cut counted as the first",
            )
        }
    }
}
