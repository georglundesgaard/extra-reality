package er.sim.pass

import er.sim.*
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * Round-7 spec §2 *Discovery*: a city is hidden until an empire reaches it, and from that tick
 * everyone sees it forever.
 *
 * Two ways to find one — an army on or beside the hex, or owning the hex — because those are the
 * two ways a player's reach actually arrives somewhere, and Georg's ruling makes the scout the
 * finder when both happen at once.
 */
class DiscoveryPassTest {
    private val t = Tuning()

    /** A 20x10 plains world with two empires and one undiscovered city at hex 45. */
    private fun world(): WorldState {
        val s = WorldState.empty(20, 10, seed = 5L)
        s.tick = 7L
        s.terrain.fill(Terrain.PLAINS.toByte())
        s.empires += Empire(1, "One", capitalHex = 0, treasury = 0)
        s.empires += Empire(2, "Two", capitalHex = 19, treasury = 0)
        s.cities += City(1, "Karsk", hex = 45)
        return s
    }

    private fun run(s: WorldState): TickReport {
        val r = TickReport(s.tick)
        DiscoveryPass.run(s, t, r)
        return r
    }

    @Test fun `an army beside the city finds it, and is credited`() {
        val s = world()
        val out = IntArray(6)
        val neighbour = out[0].let { Hexes.neighbors(45, s.width, s.height, out); out[0] }
        s.armies += Army(10, empireId = 1, hex = neighbour, strength = 100)

        run(s)

        val city = s.city(1)!!
        assertTrue(city.discovered)
        assertEquals(1, city.discoveredBy)
        assertEquals(7L, city.discoveredTick)
    }

    @Test fun `owning the hex finds it, with no army anywhere near`() {
        val s = world()
        s.owner[45] = 2

        run(s)

        assertTrue(s.city(1)!!.discovered)
        assertEquals(2, s.city(1)!!.discoveredBy)
    }

    @Test fun `when both happen in one tick the scout gets the credit`() {
        // Georg's ruling, and the reason it matters: an empire whose control had already crept
        // over the hex would otherwise take the credit for someone else's army walking in.
        val s = world()
        s.owner[45] = 2
        s.armies += Army(10, empireId = 1, hex = 45, strength = 100)

        run(s)

        assertEquals(1, s.city(1)!!.discoveredBy)
    }

    @Test fun `discovery is permanent — nothing undiscovers a city`() {
        val s = world()
        s.armies += Army(10, empireId = 1, hex = 45, strength = 100)
        run(s)

        // The army marches off and the ground goes neutral again.
        s.armies.clear()
        s.owner[45] = 0
        val r = run(s)

        val city = s.city(1)!!
        assertTrue(city.discovered)
        assertEquals(1, city.discoveredBy, "the finder does not change")
        assertEquals(7L, city.discoveredTick)
        // And it is not re-announced: the news happened once.
        assertTrue(r.perEmpire.values.none { rep -> rep.events.any { it is ReportEvent.CityDiscovered } })
    }

    @Test fun `a later arrival does not re-find a city, or steal the credit for it`() {
        // The case a real game hits, and the one the already-discovered guard actually exists for:
        // the first test above never reaches it, because with no army and neutral ground there is
        // no finder to skip (#663 review). Somebody else walking in years later must not rewrite
        // who found it, when, or announce it a second time.
        val s = world()
        s.armies += Army(10, empireId = 1, hex = 45, strength = 100)
        run(s)

        s.armies.clear()
        s.tick = 9L
        s.armies += Army(20, empireId = 2, hex = 45, strength = 100)
        val r = run(s)

        val city = s.city(1)!!
        assertEquals(1, city.discoveredBy, "the first finder keeps the credit")
        assertEquals(7L, city.discoveredTick, "and the tick it was found on")
        assertTrue(
            r.perEmpire.values.none { rep -> rep.events.any { it is ReportEvent.CityDiscovered } },
            "a city is news once"
        )
    }

    @Test fun `the news reaches every living empire, once`() {
        // Discovery is global by ruling: the map is public, so a city found by anyone is on
        // everyone's board from that tick.
        val s = world()
        s.empires += Empire(3, "Three", capitalHex = 100, treasury = 0)
        s.empires += Empire(4, "Gone", capitalHex = 150, treasury = 0, eliminated = true)
        s.armies += Army(10, empireId = 1, hex = 45, strength = 100)

        val r = run(s)

        for (id in listOf(1, 2, 3)) {
            val events = r.empire(id).events.filterIsInstance<ReportEvent.CityDiscovered>()
            assertEquals(1, events.size, "empire $id should hear it exactly once")
            assertEquals(ReportEvent.CityDiscovered(1, "Karsk", 45, 1), events.single())
        }
        assertTrue(
            r.perEmpire[4]?.events?.filterIsInstance<ReportEvent.CityDiscovered>().isNullOrEmpty(),
            "an eliminated empire is not in the war to hear it"
        )
    }

    @Test fun `an army two hexes away is not close enough`() {
        val s = world()
        s.armies += Army(10, empireId = 1, hex = 45 + 2, strength = 100)

        run(s)

        val city = s.city(1)!!
        assertTrue(!city.discovered)
        assertNull(city.discoveredBy)
        assertNull(city.discoveredTick)
    }
}
