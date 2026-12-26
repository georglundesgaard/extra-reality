package er.sim

import kotlin.test.Test
import kotlin.test.assertEquals

class OrdersTest {
    @Test fun `report accumulates per empire`() {
        val r = TickReport(7L)
        r.empire(2).income += 10
        r.empire(2).income += 5
        assertEquals(15, r.perEmpire[2]!!.income)
        assertEquals(7L, r.tick)
    }

    @Test fun `touch maps hex to chunk id`() {
        val width = 130 // chunksX = ceil(130/64) = 3
        val r = TickReport(0L)
        r.touch(Hexes.id(0, 0, width), width)      // chunk 0
        r.touch(Hexes.id(64, 0, width), width)     // chunk 1
        r.touch(Hexes.id(5, 64, width), width)     // chunk 3 (row 1, col 0)
        assertEquals(setOf(0, 1, 3), r.changedChunks.toSet())
    }
}
