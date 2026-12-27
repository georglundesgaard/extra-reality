package er.sim.pass

import er.sim.*
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class IncomePassTest {
    private fun world(): WorldState {
        val s = WorldState.empty(10, 10, 1L)
        s.terrain.fill(Terrain.PLAINS.toByte())          // income 3 each
        for (i in 0 until 50) { s.owner[i] = 1; s.control[i] = 100.toByte() }
        s.empires += Empire(1, "A", capitalHex = 0, treasury = 100)
        return s
    }

    @Test fun `income is terrain sum over owned hexes divided by divisor`() {
        val s = world(); val r = TickReport(1)
        IncomePass.run(s, Tuning(incomeDivisor = 10), r)
        // 50 hexes * 3 / 10 = 15 income, no forces -> no upkeep
        assertEquals(115, s.empire(1)!!.treasury)
        assertEquals(15, r.empire(1).income)
    }

    @Test fun `upkeep is charged for armies and garrisons`() {
        val s = world(); val r = TickReport(1)
        s.armies += Army(1, 1, hex = 0, strength = 200)      // 200*2/100 = 4
        s.garrisons += Garrison(2, 1, hex = 1, strength = 100) // 100*1/100 = 1
        IncomePass.run(s, Tuning(incomeDivisor = 10), r)
        assertEquals(100 + 15 - 5, s.empire(1)!!.treasury)
        assertEquals(5, r.empire(1).upkeep)
    }

    @Test fun `bankruptcy clamps treasury and shrinks forces`() {
        val s = world(); val r = TickReport(1)
        s.empire(1)!!.treasury = 0
        s.armies += Army(1, 1, hex = 0, strength = 200)
        IncomePass.run(s, Tuning(incomeDivisor = 1000).withUnitType(UnitTypes.INFANTRY) { it.copy(upkeep = 100) }, r)
        // income 0 (50*3/1000=0), upkeep 200 -> bankrupt
        assertEquals(0, s.empire(1)!!.treasury)
        assertEquals(180, s.armies.single().size) // -10%
        assertEquals(listOf("forces underpaid"), r.empire(1).notes)
    }

    @Test fun `bankruptcy shrink rate follows the tuning divisor`() {
        val s = world(); val r = TickReport(1)
        s.empire(1)!!.treasury = 0
        s.armies += Army(1, 1, hex = 0, strength = 200)
        s.garrisons += Garrison(2, 1, hex = 1, strength = 100)
        IncomePass.run(
            s,
            Tuning(incomeDivisor = 1000, bankruptcyShrinkDivisor = 2)
                .withUnitType(UnitTypes.INFANTRY) { it.copy(upkeep = 100) },
            r,
        )
        // bankrupt at divisor 2 -> each force loses half, not a tenth
        assertEquals(100, s.armies.single().size)
        assertEquals(50, s.garrisons.single().strength)
    }

    @Test fun `small garrisons still pay upkeep via ceiling division`() {
        val s = world(); val r = TickReport(1)
        // 50 is the UI's only garrison size (OrderBuilder.GARRISON_STRENGTH); with the old floor
        // division (50 * 1) / 100 == 0, so a 50-strength garrison was upkeep-free forever.
        s.garrisons += Garrison(2, 1, hex = 1, strength = 50)
        IncomePass.run(s, Tuning(incomeDivisor = 10), r)
        assertEquals(1, r.empire(1).upkeep)
    }

    @Test fun `bankruptcy shrink clamps strength to never go negative`() {
        val s = world(); val r = TickReport(1)
        s.empire(1)!!.treasury = 0
        val army = Army(1, 1, hex = 0, strength = 0)
        val garrison = Garrison(2, 1, hex = 1, strength = 3)
        s.armies += army
        s.garrisons += garrison

        // First bankruptcy tick: income 0, upkeep 0*100/100 + 3*1/100=0, so no bankruptcy
        // Need to trigger bankruptcy: use a tuning with high upkeep per strength
        val tuning = Tuning(incomeDivisor = 1000, garrisonUpkeepPerStrength = 100)
        IncomePass.run(s, tuning, r)
        // income 0, upkeep 0 + 3*100/100 = 3, treasury becomes -3, so bankrupt
        assertEquals(0, s.empire(1)!!.treasury, "Treasury clamped to 0")
        assertEquals(0, army.size, "Army at 0 loses nothing: minOf(0, max(1,0))=0")
        assertEquals(2, garrison.strength, "Garrison at 3 loses minOf(3, max(1, 0))=1: 3-1=2")

        // Second bankruptcy tick: treasury at 0, income 0, upkeep 2*100/100=2
        IncomePass.run(s, tuning, r)
        assertEquals(0, s.empire(1)!!.treasury, "Treasury clamped to 0")
        assertEquals(0, army.size, "Army at 0 loses nothing")
        assertEquals(1, garrison.strength, "Garrison at 2 loses minOf(2, max(1, 0))=1: 2-1=1")

        // Third bankruptcy tick: garrison at 1 loses minOf(1, max(1, 0))=1
        IncomePass.run(s, tuning, r)
        assertEquals(0, s.empire(1)!!.treasury, "Treasury clamped to 0")
        assertEquals(0, army.size, "Army at 0 loses nothing")
        assertEquals(0, garrison.strength, "Garrison at 1 loses minOf(1, max(1, 0))=1: 1-1=0")
    }
    // --- Round 7 Task 4: city income --------------------------------------------------------
    //
    // Spec §2 Economy: a discovered city whose hex is owned adds Tuning.cityIncome to its owner's
    // income sum — about the yield of 330 plains hexes at the default, so one city roughly doubles
    // a fresh empire's economy. The hex's own terrain income still counts: the city is a bonus on
    // the ground, not a replacement for it.

    @Test fun `an owned discovered city pays its income on top of the hex it stands on`() {
        val t = Tuning()
        val s = WorldState.empty(20, 10, seed = 1L)
        s.terrain.fill(Terrain.PLAINS.toByte())
        s.empires += Empire(1, "A", capitalHex = 0, treasury = 0)
        s.owner[45] = 1
        s.cities += City(1, "Karsk", hex = 45, discovered = true, discoveredBy = 1, discoveredTick = 3L)

        val r = TickReport(0)
        IncomePass.run(s, t, r)

        val plainsOnly = t.terrainIncome[Terrain.PLAINS]
        assertEquals((plainsOnly + t.cityIncome) / t.incomeDivisor, r.empire(1).income)
    }

    @Test fun `a city on ground nobody owns pays nobody`() {
        val t = Tuning()
        val s = WorldState.empty(20, 10, seed = 1L)
        s.terrain.fill(Terrain.PLAINS.toByte())
        s.empires += Empire(1, "A", capitalHex = 0, treasury = 0)
        s.owner[3] = 1 // one hex of ordinary ground, so the empire has SOME income to compare
        s.cities += City(1, "Karsk", hex = 45, discovered = true, discoveredBy = 1, discoveredTick = 3L)

        val r = TickReport(0)
        IncomePass.run(s, t, r)

        assertEquals(t.terrainIncome[Terrain.PLAINS] / t.incomeDivisor, r.empire(1).income)
    }

    @Test fun `an undiscovered city pays nothing, even on owned ground`() {
        // Automatic by rule (b) — an owned city is discovered — but pinned anyway: the pass must
        // read `discovered`, not merely the owner, or the order of the two passes would decide
        // whether a city pays on the tick it is found.
        val t = Tuning()
        val s = WorldState.empty(20, 10, seed = 1L)
        s.terrain.fill(Terrain.PLAINS.toByte())
        s.empires += Empire(1, "A", capitalHex = 0, treasury = 0)
        s.owner[45] = 1
        s.cities += City(1, "Karsk", hex = 45)

        val r = TickReport(0)
        IncomePass.run(s, t, r)

        assertEquals(t.terrainIncome[Terrain.PLAINS] / t.incomeDivisor, r.empire(1).income)
    }

    // --- Round 11 Task 2: what an army's units cost, and what a bankrupt army has left -------

    /** Empire 1 without land or money: whatever its armies cost, it cannot pay. */
    private fun penniless(): WorldState {
        val s = WorldState.empty(60, 60, 1L)
        s.terrain.fill(Terrain.PLAINS.toByte())
        s.empires += Empire(1, "A", capitalHex = 0, treasury = 0)
        return s
    }

    @Test fun `a bankrupt army loses a tenth, spread over its types`() {
        val s = penniless()
        val army = Army(1, 1, hex = 0, counts = UnitTypes.counts(60, 30, 10))
        s.armies += army
        IncomePass.run(s, Tuning(), TickReport(1))
        assertContentEquals(intArrayOf(54, 27, 9), army.counts)
    }

    @Test fun `a bankrupt army of one to nine units loses one`() {
        for (size in 1..9) {
            val s = penniless()
            val army = Army(1, 1, hex = 0, strength = size)
            s.armies += army
            IncomePass.run(s, Tuning(), TickReport(1))
            assertEquals(size - 1, army.size, "an army of $size")
        }
    }

    /**
     * An army bankrupted to nothing stays on the map until CapturePass removes it at the end of
     * the tick. Until then it walks infantry's 30 steps and claims the base radius of 8 at the
     * lowest pressure, 1.
     */
    @Test fun `an army bankrupted to nothing still walks and claims land that tick`() {
        val s = penniless(); val r = TickReport(1)
        val start = Hexes.id(10, 30, 60)
        val army = Army(1, 1, start, 1)
        army.path.addAll((1..35).map { start + it })
        s.armies += army

        IncomePass.run(s, Tuning(), r)
        assertEquals(0, army.size)

        MovementPass.run(s, Tuning(), r)
        assertEquals(start + 30, army.hex)
        assertEquals(
            listOf(ReportEvent.ArmyMoved(1, fromHex = start, toHex = start + 30, hexesRemaining = 5, hexesMoved = 30)),
            r.empire(1).events.filterIsInstance<ReportEvent.ArmyMoved>(),
        )

        EmissionPass.run(s, Tuning(), r)
        val claimed = (0 until s.size).filter { s.owner[it] == 1 }
        assertEquals(217, claimed.size)
        assertEquals(217, r.empire(1).hexesGained)
        assertTrue(claimed.all { Hexes.distance(army.hex, it, s.width) <= 8 && s.control[it].toInt() == 1 })
    }

    @Test fun `upkeep follows the types, rounded up once per army`() {
        fun upkeep(counts: IntArray): Int {
            val s = world(); val r = TickReport(1)
            s.armies += Army(1, 1, hex = 0, counts = counts)
            IncomePass.run(s, Tuning(), r)
            return r.empire(1).upkeep
        }
        assertEquals(4, upkeep(UnitTypes.counts(cavalry = 100)))
        assertEquals(2, upkeep(UnitTypes.counts(infantry = 30, cavalry = 30)))
    }
}
