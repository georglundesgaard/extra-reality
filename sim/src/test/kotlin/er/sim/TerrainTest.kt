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
