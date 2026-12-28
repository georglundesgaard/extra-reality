package er.sim

import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNull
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

    @Test fun `an army takes units only as one count per type, none negative, or not at all`() {
        val a = Army(1, 1, 0, UnitTypes.counts(60, 30, 10))
        val refused = listOf(
            intArrayOf(5, 5), intArrayOf(5, 5, 5, 0), intArrayOf(5, 5, -1), intArrayOf(-1, 5, 5),
        )
        for (more in refused) {
            assertFailsWith<IllegalArgumentException>("${more.toList()}") { a.add(more) }
            assertContentEquals(intArrayOf(60, 30, 10), a.counts, "${more.toList()} must change nothing")
        }
    }

    @Test fun `two armies built from one array do not share their losses`() {
        val counts = UnitTypes.counts(60, 30, 10)
        val a = Army(1, 1, 0, counts)
        val b = Army(2, 1, 0, counts)
        a.lose(15)
        assertContentEquals(intArrayOf(60, 30, 10), b.counts)
        assertContentEquals(intArrayOf(60, 30, 10), counts)
    }

    @Test fun `an order's counts become one per type, or nothing`() {
        assertContentEquals(intArrayOf(100, 50, 10), UnitTypes.normalize(listOf(100, 50, 10)))
        assertContentEquals(intArrayOf(0, 20, 0), UnitTypes.normalize(listOf(0, 20)))
        assertContentEquals(intArrayOf(Int.MAX_VALUE - 1, 1, 0), UnitTypes.normalize(listOf(Int.MAX_VALUE - 1, 1)))
        val refused = listOf(
            emptyList(), listOf(0, 0, 0), listOf(-5, 10), listOf(1, 1, 1, 1), listOf(1, 1, 1, 0),
            listOf(Int.MAX_VALUE, 1), listOf(Int.MAX_VALUE, Int.MAX_VALUE, 3),   // the last wraps to 1 in Int
        )
        for (counts in refused) assertNull(UnitTypes.normalize(counts), "$counts")
    }

    @Test fun `a tick that leaves an army with a negative count is refused`() {
        val s = WorldState.empty(10, 10, 1L)
        s.terrain.fill(Terrain.PLAINS.toByte())
        s.empires += Empire(1, "Aurora", 0, 1000)
        s.armies += Army(1, 1, 0, UnitTypes.counts(infantry = 50, cavalry = -1))
        val refusal = assertFailsWith<IllegalStateException> { TickPipeline.tick(s, emptyList(), Tuning()) }
        assertTrue("army 1" in refusal.message!!, refusal.message)
    }

    // --- Round 11 Task 2: the type table, and what an army derives from it -------------------

    private val t = Tuning()

    @Test fun `the default table is the design's`() {
        assertEquals(listOf(
            UnitType(0, "infantry", 30, 100, 100, 100, 15, 100, 10, 2),
            UnitType(1, "cavalry", 45, 60, 50, 300, 20, 50, 20, 4),
            UnitType(2, "siege", 15, 20, 500, 0, 15, 20, 20, 4)), t.unitTypes)
        assertEquals(10, t.splitMinUnits)
    }

    @Test fun `infantry derives what strength was`() {
        val c = UnitTypes.counts(infantry = 137)
        assertEquals(30, Composition.movePoints(c, t))
        assertEquals(137, Composition.powerVsArmies(c, t)); assertEquals(137, Composition.powerVsGarrisons(c, t))
        assertEquals(137, Composition.reach(c, t)); assertEquals(15, Composition.radiusCap(c, t))
        assertEquals(137, Composition.pressure(c, t))
        assertEquals(3, Composition.upkeep(c, t)); assertEquals(1370L, Composition.cost(c, t))
    }

    @Test fun `a mixed army moves with its slowest and sums the rest`() {
        val c = UnitTypes.counts(infantry = 100, cavalry = 50, siege = 10)
        assertEquals(15, Composition.movePoints(c, t))
        assertEquals(30, Composition.movePoints(UnitTypes.counts(100, 50, 0), t))
        assertEquals(45, Composition.movePoints(UnitTypes.counts(cavalry = 1), t))
        assertEquals(132, Composition.powerVsArmies(c, t)); assertEquals(175, Composition.powerVsGarrisons(c, t))
        assertEquals(250, Composition.reach(c, t)); assertEquals(16, Composition.radiusCap(c, t))
        assertEquals(127, Composition.pressure(c, t))
        assertEquals(5, Composition.upkeep(c, t)); assertEquals(2200L, Composition.cost(c, t))
    }

    @Test fun `the sum is divided once, not once per type`() =
        assertEquals(2, Composition.powerVsArmies(UnitTypes.counts(cavalry = 3, siege = 2), t))

    @Test fun `an army with no units left has infantry's pace and cap and nothing else`() {
        val c = UnitTypes.counts()
        assertEquals(30, Composition.movePoints(c, t)); assertEquals(15, Composition.radiusCap(c, t))
        assertEquals(0, Composition.powerVsArmies(c, t)); assertEquals(0, Composition.powerVsGarrisons(c, t))
        assertEquals(0, Composition.reach(c, t)); assertEquals(0, Composition.pressure(c, t))
        assertEquals(0, Composition.upkeep(c, t)); assertEquals(0L, Composition.cost(c, t))
    }

    @Test fun `five million siege troops do not overflow`() {
        val c = UnitTypes.counts(siege = 5_000_000)
        assertEquals(25_000_000, Composition.powerVsGarrisons(c, t))
        assertEquals(100_000_000L, Composition.cost(c, t))
    }

    @Test fun `a table whose rows are out of order is refused`() {
        assertFailsWith<IllegalArgumentException> { Tuning(unitTypes = UnitTypes.DEFAULTS.reversed()) }
    }

    @Test fun `a table with a row missing or misnamed is refused`() {
        assertFailsWith<IllegalArgumentException> { Tuning(unitTypes = UnitTypes.DEFAULTS.dropLast(1)) }
        assertFailsWith<IllegalArgumentException> { t.withUnitType(UnitTypes.CAVALRY) { it.copy(name = "horse") } }
        // Right name, wrong id: only the id check can refuse this one.
        assertFailsWith<IllegalArgumentException> { t.withUnitType(UnitTypes.CAVALRY) { it.copy(id = 2) } }
    }

    @Test fun `a supply value below its floor is refused by name`() {
        val refused = mapOf<String, () -> Tuning>(
            "supplyReach" to { Tuning(supplyReach = -1) },
            "stockMax" to { Tuning(stockMax = -1) },
            "stockRefillPerTick" to { Tuning(stockRefillPerTick = -1) },
            "starvationShrinkDivisor" to { Tuning(starvationShrinkDivisor = 0) },
        )
        for ((field, build) in refused) {
            val e = assertFailsWith<IllegalArgumentException>(field) { build() }
            assertTrue(field in e.message.orEmpty(), "$field: ${e.message}")
        }
        Tuning(supplyReach = 0, stockMax = 0, stockRefillPerTick = 0, starvationShrinkDivisor = 1)   // the floors
    }

    @Test fun `an army's stock is read within what the tuning allows`() {
        val a = Army(1, 1, 0, 100)
        assertEquals(16, a.stockLevel(t)); assertEquals(1_000_000, a.stockLevel(Tuning(stockMax = 1_000_000)))
        for ((stock, level) in listOf(-3 to 0, 0 to 0, 5 to 5, 16 to 16, 17 to 16)) {
            a.stock = stock
            assertEquals(level, a.stockLevel(t), "stock $stock")
        }
    }

    /** Stored in every snapshot of a world that has not ticked: another value would load as a number. */
    @Test fun `the full stock marker is the largest Int`() = assertEquals(Int.MAX_VALUE, Army.FULL_STOCK)

    @Test fun `changing one type leaves the others and the rest of the tuning alone`() {
        val changed = Tuning(cityIncome = 7).withUnitType(UnitTypes.CAVALRY) { it.copy(cost = 99) }
        assertEquals(99, changed.unitTypes[UnitTypes.CAVALRY].cost)
        assertEquals(UnitTypes.DEFAULTS[UnitTypes.INFANTRY], changed.unitTypes[UnitTypes.INFANTRY])
        assertEquals(UnitTypes.DEFAULTS[UnitTypes.SIEGE], changed.unitTypes[UnitTypes.SIEGE])
        assertEquals(7, changed.cityIncome)
    }
}
