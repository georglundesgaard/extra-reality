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
