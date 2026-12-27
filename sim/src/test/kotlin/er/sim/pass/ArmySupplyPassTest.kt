package er.sim.pass

import er.sim.*
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class ArmySupplyPassTest {
    private val w = 20
    private val h = 9

    private fun at(x: Int, y: Int) = Hexes.id(x, y, w)

    private fun WorldState.own(realm: Int, columns: IntRange) {
        for (y in 0 until h) for (x in columns) owner[at(x, y)] = realm
    }

    /** Water as the map has it: no land, and so nobody's. */
    private fun WorldState.flood(column: Int) {
        for (y in 0 until h) terrain[at(column, y)] = Terrain.WATER.toByte()
        own(0, column..column)
    }

    /**
     * Plains. Realm 1 holds columns 0 to 5 around its capital at (1, 4), and a patch at columns 8
     * to 9 that nothing joins to them; realm 2 holds columns 16 to 19 around its own at (18, 4).
     */
    private fun world(): WorldState {
        val s = WorldState.empty(w, h, 1L)
        s.terrain.fill(Terrain.PLAINS.toByte())
        s.empires += Empire(1, "A", at(1, 4), 100)
        s.empires += Empire(2, "B", at(18, 4), 100)
        s.own(1, 0..5)
        s.own(1, 8..9)
        s.own(2, 16..19)
        return s
    }

    /** Asserts that the connected land is the hexes of exactly these columns, over the whole map. */
    private fun assertConnected(s: WorldState, vararg columns: IntRange) {
        val land = ArmySupplyPass.connectedLand(s)
        assertEquals(s.size, land.size)
        for (y in 0 until h) for (x in 0 until w) {
            assertEquals(columns.any { x in it }, land[at(x, y)], "hex ($x, $y)")
        }
    }

    private fun reaches(s: WorldState, x: Int, y: Int, reach: Int, realm: Int = 1) =
        ArmySupplyPass.withinReach(s, ArmySupplyPass.connectedLand(s), realm, at(x, y), reach)

    // --- Connected land ---------------------------------------------------------------------

    @Test fun `land joined to the capital is connected, a patch apart and unowned land are not`() {
        assertConnected(world(), 0..5, 16..19)
    }

    @Test fun `a garrison on the patch does not connect it`() {
        val s = world()
        s.garrisons += Garrison(3, 1, at(8, 4), 500)
        assertConnected(s, 0..5, 16..19)
    }

    @Test fun `only a hex of the realm's own closes the gap to the patch`() {
        for (closing in listOf(0, 1, 2)) {
            val s = world()
            s.owner[at(6, 4)] = 1
            s.owner[at(7, 4)] = closing
            val land = ArmySupplyPass.connectedLand(s)
            assertTrue(land[at(6, 4)])
            for (y in 0 until h) for (x in 8..9) {
                assertEquals(closing == 1, land[at(x, y)], "hex ($x, $y), the gap closed by $closing")
            }
        }
    }

    @Test fun `a column of water breaks the chain`() {
        val s = world()
        s.flood(3)
        assertConnected(s, 0..2, 16..19)
    }

    @Test fun `mountains the realm owns do not break the chain`() {
        val s = world()
        for (y in 0 until h) s.terrain[at(3, y)] = Terrain.MOUNTAIN.toByte()
        assertConnected(s, 0..5, 16..19)
    }

    @Test fun `a river does not break the chain`() {
        val s = world()
        val out = IntArray(6)
        var edges = 0
        for (y in 0 until h) {
            for (k in 0 until Hexes.neighbors(at(2, y), w, h, out)) {
                if (Hexes.x(out[k], w) != 3) continue
                Hexes.setEdge(s, at(2, y), out[k], Hexes.EDGE_RIVER)
                edges++
            }
        }
        assertEquals(17, edges, "the river must run the whole height of the map")
        assertConnected(s, 0..5, 16..19)
    }

    @Test fun `a realm that does not hold its capital hex has no connected land`() {
        for (holder in listOf(0, 2)) {
            val s = world()
            s.owner[at(1, 4)] = holder
            assertConnected(s, 16..19)
        }
    }

    @Test fun `land is connected through its own realm's capital only`() {
        val s = world()
        s.own(2, 13..15)
        s.owner[at(12, 4)] = 1
        assertConnected(s, 0..5, 13..19)
    }

    @Test fun `an eliminated realm has no connected land`() {
        val s = world()
        s.empire(1)!!.eliminated = true
        assertConnected(s, 16..19)
    }

    @Test fun `a realm with no capital on this map has no connected land`() {
        // Eliminated is how such a realm comes, but the hex alone must not index the map either.
        for (eliminated in listOf(true, false)) {
            val s = world()
            s.empire(1)!!.capitalHex = Empire.NO_CAPITAL
            s.empire(1)!!.eliminated = eliminated
            assertConnected(s, 16..19)
        }
        val s = world()
        s.empire(1)!!.capitalHex = s.size
        assertConnected(s, 16..19)
    }

    // --- The reach --------------------------------------------------------------------------

    @Test fun `the reach is counted in hexes from the nearest connected land`() {
        assertTrue(reaches(world(), 13, 4, 8))
        assertFalse(reaches(world(), 14, 4, 8))
    }

    @Test fun `the reach is a hex distance on the diagonal too, not a box`() {
        val s = world()
        s.own(0, 0..9)
        s.owner[at(1, 4)] = 1
        // Eight columns and four rows from the only connected hex, which is ten steps.
        assertFalse(reaches(s, 9, 0, 9))
        assertTrue(reaches(s, 9, 0, 10))
    }

    @Test fun `a reach of zero is connected land itself`() {
        val s = world()
        for (y in 0 until h) for (x in 0 until w) {
            assertEquals(x in 0..5, reaches(s, x, y, 0), "hex ($x, $y)")
        }
    }

    @Test fun `another realm's connected land does not count`() {
        val s = world()
        assertTrue(reaches(s, 15, 4, 1, realm = 2))
        assertFalse(reaches(s, 15, 4, 1))
        assertFalse(reaches(s, 17, 4, 0), "nor when the hex stands on it")
    }

    @Test fun `own land that is not connected does not count`() {
        val s = world()
        assertFalse(reaches(s, 8, 4, 0))
        assertFalse(reaches(s, 14, 4, 8), "the patch lies five hexes away and gives nothing")
    }

    @Test fun `what lies between does not matter`() {
        val water = world().apply { flood(7) }
        val rival = world().apply { own(2, 7..7) }
        for (s in listOf(water, rival)) {
            assertTrue(reaches(s, 13, 4, 8))
            assertFalse(reaches(s, 14, 4, 8))
        }
    }

    @Test fun `a reach larger than the map finds connected land from anywhere`() {
        for (reach in listOf(100, Int.MAX_VALUE)) {
            val s = world()
            for (y in 0 until h) for (x in 0 until w) {
                assertTrue(reaches(s, x, y, reach), "hex ($x, $y), reach $reach")
            }
            s.owner[at(1, 4)] = 0
            for (corner in listOf(0 to 0, w - 1 to 0, 0 to h - 1, w - 1 to h - 1)) {
                assertFalse(reaches(s, corner.first, corner.second, reach), "no connected land to reach")
            }
        }
    }

    @Test fun `a reach of zero is connected land itself in the last columns too`() {
        val s = world()
        for (y in 0 until h) for (x in 0 until w) {
            assertEquals(x in 16..19, reaches(s, x, y, 0, realm = 2), "hex ($x, $y)")
        }
    }

    @Test fun `a realm whose capital is the first hex of the map has connected land`() {
        val s = world()
        s.empire(1)!!.capitalHex = 0
        assertConnected(s, 0..5, 16..19)
    }

    // --- The pass ---------------------------------------------------------------------------

    /**
     * 40×9 plains. Realm 1 holds columns 0 to 5 at control 255 around its capital at (1, 4): an
     * army at x = 3 is at home, one at x = 30 is far.
     */
    private fun front(): WorldState {
        val s = WorldState.empty(FRONT_WIDTH, h, 1L)
        s.terrain.fill(Terrain.PLAINS.toByte())
        s.empires += Empire(1, "A", Hexes.id(1, 4, FRONT_WIDTH), 100)
        for (y in 0 until h) for (x in 0..5) s.hold(x, y)
        return s
    }

    private fun WorldState.hold(x: Int, y: Int) {
        owner[Hexes.id(x, y, width)] = 1
        control[Hexes.id(x, y, width)] = 255.toByte()
    }

    /** An army of realm 1 on row 4; left alone, its stock and connection are a new army's. */
    private fun WorldState.army(
        x: Int, stock: Int = Army.FULL_STOCK, connected: Boolean = true,
        counts: IntArray = UnitTypes.counts(infantry = 100),
    ): Army = Army(nextEntityId++, 1, Hexes.id(x, 4, width), counts).also {
        it.stock = stock
        it.connected = connected
        armies += it
    }

    /** Runs the pass once; returns realm 1's events, having checked that nobody else got any. */
    private fun WorldState.supply(t: Tuning = Tuning()): List<ReportEvent> {
        val r = TickReport(tick)
        ArmySupplyPass.run(this, t, r)
        assertTrue(r.perEmpire.keys.all { it == 1 }, "reports for ${r.perEmpire.keys}")
        assertTrue(r.perEmpire.values.all { it.notes.isEmpty() }, "the pass writes events, never notes")
        return r.perEmpire[1]?.events.orEmpty()
    }

    private fun assertSupply(stock: Int, connected: Boolean, army: Army) =
        assertEquals(stock to connected, army.stock to army.connected)

    @Test fun `an army at home that has never ticked holds a full stock as a number`() {
        val s = front()
        val a = s.army(HOME)
        assertEquals(emptyList(), s.supply())
        assertSupply(16, true, a)
    }

    @Test fun `an army at home regains four ticks of stock`() {
        val s = front()
        val a = s.army(HOME, stock = 5)
        assertEquals(emptyList(), s.supply())
        assertSupply(9, true, a)
    }

    @Test fun `a refill stops at the maximum`() {
        val s = front()
        val a = s.army(HOME, stock = 14)
        assertEquals(emptyList(), s.supply())
        assertSupply(16, true, a)
    }

    @Test fun `an army that comes home is restored, and refills in the same tick`() {
        val s = front()
        val a = s.army(HOME, stock = 0, connected = false)
        assertEquals(listOf(ReportEvent.SupplyRestored(a.id, a.hex, stock = 4)), s.supply())
        assertSupply(4, true, a)
        assertEquals(100, a.size)
    }

    @Test fun `a far army that has never ticked is cut off from a full stock`() {
        val s = front()
        val a = s.army(FAR)
        assertEquals(listOf(ReportEvent.SupplyCut(a.id, a.hex, stock = 15)), s.supply())
        assertSupply(15, false, a)
    }

    @Test fun `an army already cut off drains without a word`() {
        val s = front()
        val a = s.army(FAR, stock = 15, connected = false)
        assertEquals(emptyList(), s.supply())
        assertSupply(14, false, a)
    }

    @Test fun `the tick that takes the last of the stock costs no units`() {
        val s = front()
        val a = s.army(FAR, stock = 1, connected = false)
        assertEquals(emptyList(), s.supply())
        assertSupply(0, false, a)
        assertEquals(100, a.size)
    }

    @Test fun `an army with nothing left loses a tenth`() {
        val s = front()
        val a = s.army(FAR, stock = 0, connected = false)
        assertEquals(
            listOf(ReportEvent.Starving(a.id, a.hex, 10, listOf(10, 0, 0), sizeAfter = 90, countsAfter = listOf(90, 0, 0))),
            s.supply(),
        )
        assertSupply(0, false, a)
        assertEquals(90, a.size)
    }

    @Test fun `starvation falls across the types in proportion`() {
        val s = front()
        val a = s.army(FAR, stock = 0, connected = false, counts = UnitTypes.counts(60, 30, 10))
        assertEquals(
            listOf(ReportEvent.Starving(a.id, a.hex, 10, listOf(6, 3, 1), sizeAfter = 90, countsAfter = listOf(54, 27, 9))),
            s.supply(),
        )
        assertEquals(listOf(54, 27, 9), a.counts.toList())
    }

    @Test fun `a small army starves by one unit at a time`() {
        val s = front()
        val a = s.army(FAR, stock = 0, connected = false, counts = UnitTypes.counts(infantry = 9))
        assertEquals(
            listOf(ReportEvent.Starving(a.id, a.hex, 1, listOf(1, 0, 0), sizeAfter = 8, countsAfter = listOf(8, 0, 0))),
            s.supply(),
        )
        assertEquals(8, a.size)
    }

    @Test fun `an army starved to nothing is lost to starvation and gone`() {
        val s = front()
        val a = s.army(FAR, stock = 0, connected = false, counts = UnitTypes.counts(infantry = 1))
        assertEquals(
            listOf(
                ReportEvent.Starving(a.id, a.hex, 1, listOf(1, 0, 0), sizeAfter = 0, countsAfter = listOf(0, 0, 0)),
                ReportEvent.ForceLost(ForceKind.ARMY, a.id, a.hex, "starvation"),
            ),
            s.supply(),
        )
        assertEquals(emptyList(), s.armies.toList())
    }

    @Test fun `an army cut off with an empty stock hears of the cut before the hunger`() {
        val s = front()
        val a = s.army(FAR, stock = 0)
        assertEquals(
            listOf(
                ReportEvent.SupplyCut(a.id, a.hex, stock = 0),
                ReportEvent.Starving(a.id, a.hex, 10, listOf(10, 0, 0), sizeAfter = 90, countsAfter = listOf(90, 0, 0)),
            ),
            s.supply(),
        )
        assertSupply(0, false, a)
    }

    @Test fun `a stock above the maximum drains from the maximum`() {
        val s = front()
        val a = s.army(FAR, stock = 40, connected = false)
        assertEquals(emptyList(), s.supply())
        assertSupply(15, false, a)
    }

    @Test fun `a stock below zero is an empty one`() {
        val s = front()
        val a = s.army(FAR, stock = -3, connected = false)
        assertEquals(listOf(90), s.supply().map { (it as ReportEvent.Starving).sizeAfter })
        assertSupply(0, false, a)
        assertEquals(90, a.size)
    }

    @Test fun `a stock below zero is an empty one at home too`() {
        val s = front()
        val a = s.army(HOME, stock = -3)
        assertEquals(emptyList(), s.supply())
        assertSupply(4, true, a)
    }

    @Test fun `starvation has a divisor of its own`() {
        val s = front()
        val a = s.army(FAR, stock = 0, connected = false)
        assertEquals(listOf(25), s.supply(Tuning(starvationShrinkDivisor = 4)).map { (it as ReportEvent.Starving).loss })
        assertEquals(75, a.size)
    }

    @Test fun `what starvation takes is rounded down`() {
        for ((size, loss) in listOf(95 to 9, 19 to 1)) {
            val s = front()
            val a = s.army(FAR, stock = 0, connected = false, counts = UnitTypes.counts(infantry = size))
            assertEquals(listOf(loss), s.supply().map { (it as ReportEvent.Starving).loss })
            assertEquals(size - loss, a.size)
        }
    }

    /** A guard: it passes with a pass that does nothing. */
    @Test fun `an army bankruptcy emptied is not the supply pass's to touch`() {
        val s = front()
        val a = s.army(FAR, stock = 16, counts = UnitTypes.counts())
        assertEquals(emptyList(), s.supply())
        assertSupply(16, true, a)
        assertEquals(listOf(a), s.armies.toList())
    }

    // --- The edges of the tuning ------------------------------------------------------------

    /** A guard: it passes with a pass that does nothing. */
    @Test fun `the largest stock there is stays full at home`() {
        val s = front()
        val a = s.army(HOME)
        repeat(3) {
            assertEquals(emptyList(), s.supply(Tuning(stockMax = Int.MAX_VALUE)))
            assertSupply(Int.MAX_VALUE, true, a)
        }
    }

    @Test fun `the largest stock there is drains by one`() {
        val s = front()
        val a = s.army(FAR)
        s.supply(Tuning(stockMax = Int.MAX_VALUE))
        assertSupply(Int.MAX_VALUE - 1, false, a)
    }

    @Test fun `the largest refill there is fills the stock and no more`() {
        val s = front()
        val empty = s.army(HOME, stock = 0)
        val some = s.army(HOME, stock = 5)       // 5 and the refill together pass Int
        s.supply(Tuning(stockRefillPerTick = Int.MAX_VALUE))
        assertEquals(listOf(16, 16), listOf(empty.stock, some.stock))
    }

    @Test fun `the largest reach there is connects the far army`() {
        val s = front()
        val a = s.army(FAR, stock = 5, connected = false)
        assertEquals(listOf(ReportEvent.SupplyRestored(a.id, a.hex, stock = 9)), s.supply(Tuning(supplyReach = Int.MAX_VALUE)))
        assertSupply(9, true, a)
    }

    @Test fun `eight hexes from connected land is supplied, nine is not`() {
        val s = front()
        val eight = s.army(13, stock = 5, connected = false)
        val nine = s.army(14)
        s.supply()
        assertSupply(9, true, eight)
        assertSupply(15, false, nine)
    }

    @Test fun `with a reach of zero an army must stand on connected land`() {
        val s = front()
        val on = s.army(5, stock = 5, connected = false)
        val beside = s.army(6)
        s.supply(Tuning(supplyReach = 0))
        assertSupply(9, true, on)
        assertSupply(15, false, beside)
    }

    @Test fun `with no stock to hold an army starves on its first tick cut off`() {
        val s = front()
        val a = s.army(FAR)
        s.supply(Tuning(stockMax = 0))
        assertSupply(0, false, a)
        assertEquals(90, a.size)
    }

    /** A guard: it passes with a pass that does nothing. */
    @Test fun `with no refill a stock at home stays as it is`() {
        val s = front()
        val a = s.army(HOME, stock = 5)
        assertEquals(emptyList(), s.supply(Tuning(stockRefillPerTick = 0)))
        assertSupply(5, true, a)
    }

    // --- Who is cut off ---------------------------------------------------------------------

    /** A guard: it passes with a pass that does nothing. */
    @Test fun `a garrison far from home needs no supply`() {
        val s = front()
        val g = Garrison(s.nextEntityId++, 1, Hexes.id(FAR, 4, s.width), 50)
        s.garrisons += g
        assertEquals(emptyList(), s.supply())
        assertEquals(50, g.strength)
        assertEquals(listOf(g), s.garrisons.toList())
    }

    @Test fun `an army on its realm's own land is cut off when nothing joins that land to the capital`() {
        val s = front()
        for (y in 0 until h) for (x in 28..32) s.hold(x, y)
        val a = s.army(FAR)
        s.supply()
        assertSupply(15, false, a)
    }

    @Test fun `a garrison under it does not supply an army`() {
        val s = front()
        for (y in 0 until h) for (x in 28..32) s.hold(x, y)
        s.garrisons += Garrison(s.nextEntityId++, 1, Hexes.id(FAR, 4, s.width), 500)
        val a = s.army(FAR)
        s.supply()
        assertSupply(15, false, a)
    }

    @Test fun `an eliminated realm's army is cut off, at home as well`() {
        val s = front()
        s.empire(1)!!.eliminated = true
        val far = s.army(FAR)
        val home = s.army(HOME)
        s.supply()
        assertSupply(15, false, far)
        assertSupply(15, false, home)
    }

    @Test fun `an army of a realm nobody knows is cut off like any other`() {
        val s = front()
        val a = Army(s.nextEntityId++, 9, Hexes.id(HOME, 4, s.width), 100).also { s.armies += it }
        val r = TickReport(0)
        ArmySupplyPass.run(s, Tuning(), r)
        assertSupply(15, false, a)
        assertEquals(listOf<ReportEvent>(ReportEvent.SupplyCut(a.id, a.hex, 15)), r.empire(9).events)
    }

    @Test fun `armies report in the order the world holds them`() {
        val s = front()
        val second = s.army(FAR, stock = 0, connected = false, counts = UnitTypes.counts(infantry = 1))
        val first = s.army(HOME, stock = 0, connected = false)
        val third = s.army(FAR)
        s.armies.clear()
        s.armies += listOf(first, second, third)
        assertEquals(
            listOf(
                ReportEvent.SupplyRestored(first.id, first.hex, 4),
                ReportEvent.Starving(second.id, second.hex, 1, listOf(1, 0, 0), 0, listOf(0, 0, 0)),
                ReportEvent.ForceLost(ForceKind.ARMY, second.id, second.hex, "starvation"),
                ReportEvent.SupplyCut(third.id, third.hex, 15),
            ),
            s.supply(),
        )
        assertEquals(listOf(first, third), s.armies.toList())
    }

    // --- The cost of it ---------------------------------------------------------------------

    /** Realms that count how often they are walked through. */
    private class CountedRealms(realms: List<Empire>) : java.util.ArrayList<Empire>(realms) {
        var walks = 0
        override fun iterator(): MutableIterator<Empire> { walks++; return super.iterator() }
    }

    /**
     * The land is walked once a tick, not once an army, which would give the same world and be slow
     * only on a large map. Every walk over the land starts by going through the realms, and nothing
     * else in the pass does.
     */
    @Test fun `the connected land is found once, however many armies there are`() {
        val s = front()
        val realms = CountedRealms(s.empires)
        val counted = WorldState(
            s.width, s.height, s.terrain, s.owner, s.control, realms, s.armies, s.garrisons, s.tick, s.seed, s.nextEntityId,
        )
        repeat(5) { counted.army(HOME); counted.army(FAR) }
        counted.supply()
        assertEquals(1, realms.walks)
    }

    private companion object {
        const val FRONT_WIDTH = 40
        const val HOME = 3
        const val FAR = 30
    }
}
