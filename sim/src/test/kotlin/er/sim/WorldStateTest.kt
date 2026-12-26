package er.sim

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class WorldStateTest {
    @Test fun `empty world is neutral water`() {
        val s = WorldState.empty(10, 8, seed = 42L)
        assertEquals(80, s.size)
        assertTrue(s.terrain.all { it.toInt() == Terrain.WATER })
        assertTrue(s.owner.toIntArray().all { it.toInt() == 0 })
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
