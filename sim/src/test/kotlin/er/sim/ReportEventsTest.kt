package er.sim

import er.sim.pass.ArmySupplyPass
import er.sim.pass.CapturePass
import er.sim.pass.EmissionPass
import er.sim.pass.ForceKind
import er.sim.pass.FrontPass
import er.sim.pass.IncomePass
import er.sim.pass.MovementPass
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * One invariant runs through every test here: **no event without its change, and no typed change
 * without its event.** Each case asserts both halves — that the world moved, and that the report
 * says so — because an event stream that quietly drifts from the world is worse than none.
 */
class ReportEventsTest {
    private fun world(): WorldState {
        val s = WorldState.empty(20, 20, 7L)
        s.terrain.fill(Terrain.PLAINS.toByte())
        s.empires += Empire(1, "A", Hexes.id(2, 2, 20), 10_000)
        s.empires += Empire(2, "B", Hexes.id(17, 17, 20), 10_000)
        return s
    }

    private fun own(s: WorldState, x: Int, y: Int, empireId: Int, control: Int = 100) {
        val id = Hexes.id(x, y, s.width)
        s.owner[id] = empireId
        s.control[id] = control.toByte()
    }

    private inline fun <reified T : ReportEvent> eventsOf(r: TickReport, empireId: Int): List<T> =
        r.empire(empireId).events.filterIsInstance<T>()

    // --- MovementPass ------------------------------------------------------------------------

    @Test fun `an army that advances reports where it went and what is left`() {
        val s = world()
        val from = Hexes.id(5, 5, s.width)
        val to = Hexes.id(6, 5, s.width)
        val onward = Hexes.id(7, 5, s.width)
        val army = Army(1, 1, from, 100)
        army.path.addAll(listOf(to, onward))
        s.armies += army
        val r = TickReport(0)

        // one point of budget buys exactly one plains step, so the army advances once
        MovementPass.run(s, Tuning().withUnitType(UnitTypes.INFANTRY) { it.copy(movePoints = 1) }, r)
        val moved = eventsOf<ReportEvent.ArmyMoved>(r, 1)

        assertEquals(to, army.hex, "the world must actually have moved")
        assertEquals(1, moved.size)
        assertEquals(from, moved[0].fromHex)
        assertEquals(to, moved[0].toHex)
        assertEquals(1, moved[0].hexesMoved, "one step taken")
        assertEquals(1, moved[0].hexesRemaining, "one waypoint still queued")
    }

    @Test fun `an army reports the steps it took, not the ground between its ends`() {
        // A route that bends costs more steps than the distance between where the tick started
        // and where it ended, and the story adds the step count to what is left (issue #768).
        // Out and back is that gap at its plainest: two steps, zero displacement.
        val s = world()
        val from = Hexes.id(5, 5, s.width)
        val out = Hexes.id(6, 5, s.width)
        val army = Army(1, 1, from, 100)
        army.path.addAll(listOf(out, from))
        s.armies += army
        val r = TickReport(0)

        // two points of budget buy exactly the two plains steps
        MovementPass.run(s, Tuning().withUnitType(UnitTypes.INFANTRY) { it.copy(movePoints = 2) }, r)
        val moved = eventsOf<ReportEvent.ArmyMoved>(r, 1)

        assertEquals(from, army.hex, "the army walked out and back")
        assertEquals(1, moved.size)
        assertEquals(2, moved[0].hexesMoved, "two steps taken, though it ended where it began")
        assertEquals(0, moved[0].hexesRemaining)
    }

    @Test fun `an army with nowhere to go reports nothing`() {
        val s = world()
        s.armies += Army(1, 1, Hexes.id(5, 5, s.width), 100)
        val r = TickReport(0)

        MovementPass.run(s, Tuning(), r)

        assertTrue(eventsOf<ReportEvent.ArmyMoved>(r, 1).isEmpty())
    }

    // --- order sites -------------------------------------------------------------------------

    @Test fun `a successful order reports itself with its wire name`() {
        val s = world()
        own(s, 2, 2, 1)
        val r = TickPipeline.tick(s, listOf(RecruitArmy(1, 50)), Tuning())

        val applied = eventsOf<ReportEvent.OrderApplied>(r, 1)
        assertTrue(s.armies.any { it.empireId == 1 && it.size == 50 }, "the army must exist")
        assertEquals(1, applied.count { it.orderType == "recruit" })
        assertEquals(50, applied.first { it.orderType == "recruit" }.strength)
    }

    @Test fun `a rejected order reports the same reason the note carries`() {
        val s = world()
        own(s, 2, 2, 1)
        s.empire(1)!!.treasury = 0
        val r = TickPipeline.tick(s, listOf(RecruitArmy(1, 500)), Tuning())

        val rejected = eventsOf<ReportEvent.OrderRejected>(r, 1)
        assertEquals(1, rejected.size)
        assertEquals("recruit", rejected[0].orderType)
        assertTrue(
            r.empire(1).notes.any { it.contains(rejected[0].reason) },
            "the event's reason should be the note's reason, got '${rejected[0].reason}'"
        )
        assertTrue(s.armies.none { it.empireId == 1 }, "and nothing should have been built")
    }

    @Test fun `a disband reports the force it removed`() {
        val s = world()
        own(s, 2, 2, 1)
        s.armies += Army(7, 1, Hexes.id(2, 2, s.width), 100)
        val r = TickPipeline.tick(s, listOf(DisbandArmy(1, 7)), Tuning())

        assertTrue(s.armies.none { it.id == 7 }, "the army must be gone")
        val lost = eventsOf<ReportEvent.ForceLost>(r, 1)
        assertEquals(1, lost.size)
        assertEquals("disband", lost[0].cause)
        assertEquals(7, lost[0].forceId)
        assertEquals(ForceKind.ARMY, lost[0].kind)
    }

    // --- IncomePass --------------------------------------------------------------------------

    @Test fun `every living empire gets one economy line`() {
        val s = world()
        own(s, 2, 2, 1)
        own(s, 17, 17, 2)
        val r = TickReport(0)

        IncomePass.run(s, Tuning(), r)

        for (id in listOf(1, 2)) {
            val econ = eventsOf<ReportEvent.Economy>(r, id)
            assertEquals(1, econ.size, "empire $id should have exactly one Economy event")
            assertEquals(r.empire(id).income, econ[0].income)
            assertEquals(r.empire(id).upkeep, econ[0].upkeep)
            assertEquals(s.empire(id)!!.treasury, econ[0].treasuryAfter)
        }
    }

    @Test fun `bankrupt is true exactly when the shrink branch runs`() {
        val s = world()
        own(s, 2, 2, 1)
        s.empire(1)!!.treasury = 0
        s.armies += Army(1, 1, Hexes.id(2, 2, s.width), 1000)   // upkeep it cannot pay
        val r = TickReport(0)

        IncomePass.run(s, Tuning(), r)

        val econ = eventsOf<ReportEvent.Economy>(r, 1).single()
        assertTrue(econ.bankrupt, "an empire that cannot pay is bankrupt")
        assertEquals(0, econ.treasuryAfter)
        assertTrue(s.armies.first().size < 1000, "and its forces should have shrunk")
    }

    @Test fun `a solvent empire is not marked bankrupt`() {
        val s = world()
        own(s, 2, 2, 1)
        val r = TickReport(0)

        IncomePass.run(s, Tuning(), r)

        assertTrue(!eventsOf<ReportEvent.Economy>(r, 1).single().bankrupt)
    }

    // --- ownership flips ---------------------------------------------------------------------

    @Test fun `an emission flip credits the taker and debits the loser`() {
        val s = world()
        // B holds a lone hex next to A's strong army; A's emission should take it.
        own(s, 5, 5, 2, control = 1)
        s.armies += Army(1, 1, Hexes.id(5, 5, s.width), 1000)
        val r = TickReport(0)

        EmissionPass.run(s, Tuning(), r)

        val hex = Hexes.id(5, 5, s.width)
        assertEquals(1, s.owner[hex], "A should have taken the hex")
        assertEquals(1, r.empire(1).takenFrom[2], "A took one hex from B")
        assertEquals(1, r.empire(2).lostTo[1], "B lost one hex to A")
    }

    @Test fun `claiming neutral ground touches nobody's exchange counters`() {
        val s = world()
        s.armies += Army(1, 1, Hexes.id(5, 5, s.width), 1000)
        val r = TickReport(0)

        EmissionPass.run(s, Tuning(), r)

        assertTrue(r.empire(1).hexesGained > 0, "A should have claimed neutral ground")
        assertTrue(r.empire(1).takenFrom.isEmpty(), "but taken it from nobody")
    }

    // --- TickPipeline territory summary ------------------------------------------------------

    @Test fun `territory events summarise the tick per empire and per rival`() {
        val s = world()
        for (y in 0 until 6) for (x in 0 until 6) own(s, x, y, 1)
        for (y in 0 until 6) for (x in 14 until 20) own(s, x, y, 2)
        own(s, 7, 3, 2, control = 1)                       // a lone B hex A can take
        s.armies += Army(1, 1, Hexes.id(7, 3, s.width), 2000)
        val r = TickPipeline.tick(s, emptyList(), Tuning(frontNoiseAmplitude = 0))

        val delta = eventsOf<ReportEvent.TerritoryDelta>(r, 1).single()
        assertEquals(r.empire(1).hexesGained, delta.gained)
        assertEquals(r.empire(1).hexesLost, delta.lost)

        val exchange = eventsOf<ReportEvent.TerritoryExchange>(r, 1)
        val vsB = exchange.firstOrNull { it.empireId == 2 }
        assertTrue(vsB != null && vsB.takenFromThem > 0, "A took ground from B: $exchange")
    }

    @Test fun `exchange lines are ordered by rival id, ascending`() {
        // Needs at least TWO rivals to mean anything — with one, any order is sorted, and the
        // assertion would pass no matter what the code did.
        val s = world()
        s.empires += Empire(3, "C", Hexes.id(19, 0, 20), 10_000)
        own(s, 2, 2, 1)
        own(s, 17, 17, 2)
        own(s, 19, 0, 3)
        // One lone, barely-held hex each for C and B, both inside A's army's reach.
        own(s, 6, 5, 3, control = 1)
        own(s, 4, 5, 2, control = 1)
        s.armies += Army(1, 1, Hexes.id(5, 5, s.width), 3000)

        val r = TickPipeline.tick(s, emptyList(), Tuning(frontNoiseAmplitude = 0))

        val ids = eventsOf<ReportEvent.TerritoryExchange>(r, 1).map { it.empireId }
        assertTrue(ids.size >= 2, "fixture must produce at least two rivals; got $ids")
        assertEquals(ids.sorted(), ids, "exchange lines must be ascending by rival id")
    }

    // --- CapturePass -------------------------------------------------------------------------

    @Test fun `a force starved to nothing is reported as a bankruptcy loss`() {
        val s = world()
        own(s, 2, 2, 1)
        s.garrisons += Garrison(3, 1, Hexes.id(2, 2, s.width), 0)   // shrunk to 0 by IncomePass
        val r = TickReport(0)

        CapturePass.run(s, Tuning(), r)

        assertTrue(s.garrisons.none { it.id == 3 }, "the culled force must be gone")
        val lost = eventsOf<ReportEvent.ForceLost>(r, 1).single()
        assertEquals("bankruptcy", lost.cause)
        assertEquals(ForceKind.GARRISON, lost.kind)
        assertEquals(3, lost.forceId)
    }

    @Test fun `an elimination is reported to everyone still standing`() {
        val s = world()
        own(s, 2, 2, 2)          // A's capital is B's now, and A has no armies
        own(s, 17, 17, 2)
        val r = TickReport(0)

        CapturePass.run(s, Tuning(), r)

        assertTrue(s.empire(1)!!.eliminated, "A should be out")
        assertEquals(1, eventsOf<ReportEvent.EmpireEliminated>(r, 1).size, "A hears it")
        assertEquals(1, eventsOf<ReportEvent.EmpireEliminated>(r, 2).size, "so does B")
        assertEquals(1, eventsOf<ReportEvent.EmpireEliminated>(r, 2).single().empireId)
    }

    // --- ArmySupplyPass ----------------------------------------------------------------------

    @Test fun `supply events reach the army's own realm and no other`() {
        val s = world()
        own(s, 2, 2, 1)
        own(s, 17, 17, 2)
        val back = Army(1, 1, Hexes.id(3, 2, s.width), 100).also { it.stock = 0; it.connected = false }
        // Beside realm 2's capital: whoever cut the line, the event is not theirs.
        val lost = Army(2, 1, Hexes.id(16, 17, s.width), 100).also { it.stock = 0 }
        s.armies += listOf(back, lost)
        val r = TickReport(0)

        ArmySupplyPass.run(s, Tuning(), r)

        assertEquals(listOf(4 to true, 0 to false), listOf(back, lost).map { it.stock to it.connected })
        assertEquals(90, lost.size, "the army must actually have starved")
        assertEquals(1, eventsOf<ReportEvent.SupplyRestored>(r, 1).single().armyId)
        assertEquals(2, eventsOf<ReportEvent.SupplyCut>(r, 1).single().armyId)
        assertEquals(2, eventsOf<ReportEvent.Starving>(r, 1).single().armyId)
        assertEquals(setOf(1), r.perEmpire.keys, "realm 2 hears nothing of it")
    }
}
