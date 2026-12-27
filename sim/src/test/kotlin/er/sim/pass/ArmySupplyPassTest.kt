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
}
