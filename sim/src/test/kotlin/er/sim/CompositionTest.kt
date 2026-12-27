package er.sim

import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

class CompositionTest {
    @Test fun `a loss falls across the types in proportion, ties to the lowest id`() {
        assertContentEquals(intArrayOf(9, 5, 1), Composition.spreadLoss(UnitTypes.counts(60, 30, 10), 15))
        assertContentEquals(intArrayOf(1, 1, 0), Composition.spreadLoss(UnitTypes.counts(1, 1, 1), 2))
        assertContentEquals(intArrayOf(7, 0, 0), Composition.spreadLoss(UnitTypes.counts(infantry = 100), 7))
    }

    @Test fun `a loss never takes more than there is`() {
        assertContentEquals(intArrayOf(3, 0, 2), Composition.spreadLoss(UnitTypes.counts(3, 0, 2), 99))
        assertContentEquals(intArrayOf(0, 0, 0), Composition.spreadLoss(UnitTypes.counts(), 0))
        assertContentEquals(intArrayOf(0, 0, 0), Composition.spreadLoss(UnitTypes.counts(), 5))
    }

    @Test fun `the parts sum to the loss for every loss an army can take`() {
        val c = UnitTypes.counts(977, 31, 5)
        for (loss in 0..1013) {
            val parts = Composition.spreadLoss(c, loss)
            assertEquals(loss, parts.sum(), "loss $loss")
            for (i in parts.indices) assertTrue(parts[i] in 0..c[i], "loss $loss type $i")
        }
    }

    @Test fun `a large army loses without overflow`() {
        val parts = Composition.spreadLoss(UnitTypes.counts(2_000_000, 1_000_000, 500_000), 3_000_000)
        assertEquals(3_000_000, parts.sum())
    }

    @Test fun `an army is its counts`() {
        val a = Army(1, 1, 0, UnitTypes.counts(60, 30, 10))
        assertEquals(100, a.size)
        assertContentEquals(intArrayOf(9, 5, 1), a.lose(15)); assertEquals(85, a.size)
        a.add(UnitTypes.counts(cavalry = 5)); assertContentEquals(intArrayOf(51, 30, 9), a.counts)
        assertContentEquals(intArrayOf(100, 0, 0), Army(2, 1, 0, 100).counts)
        assertFailsWith<IllegalArgumentException> { Army(3, 1, 0, intArrayOf(1, 2)) }
    }

    @Test fun `a tick that leaves an army with a negative count is refused`() {
        val s = WorldState.empty(10, 10, 1L)
        s.terrain.fill(Terrain.PLAINS.toByte())
        s.empires += Empire(1, "Aurora", 0, 1000)
        s.armies += Army(1, 1, 0, UnitTypes.counts(infantry = 50, cavalry = -1))
        val refusal = assertFailsWith<IllegalStateException> { TickPipeline.tick(s, emptyList(), Tuning()) }
        assertTrue("army 1" in refusal.message!!, refusal.message)
    }
}
