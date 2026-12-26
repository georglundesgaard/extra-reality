package er.sim.pass

import er.sim.*
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class CapturePassTest {
    private fun world(): WorldState {
        val s = WorldState.empty(10, 10, 1L)
        s.terrain.fill(Terrain.PLAINS.toByte())
        val cap = Hexes.id(2, 2, 10)
        s.empires += Empire(1, "A", cap, 100)
        for (i in 0 until 30) { s.owner[i] = 1; s.control[i] = 50 }
        return s
    }

    @Test fun `capital lost with no armies eliminates the empire`() {
        val s = world()
        s.owner[s.empire(1)!!.capitalHex] = 0   // capital fell
        CapturePass.run(s, Tuning(), TickReport(1))
        assertTrue(s.empire(1)!!.eliminated)
        assertTrue((0 until s.size).none { s.owner[it].toInt() == 1 })
    }

    @Test fun `the eliminating tick carries the typed event, never a bare note`() {
        // Issue #365: notes.add("eliminated") leaked a developer string into the loser's story
        // right beside 'Your empire has fallen.' — the typed EmpireEliminated event the same
        // pass emits already says it, and the notes tail is the catch-all for what NO typed
        // event covers.
        val s = world()
        s.owner[s.empire(1)!!.capitalHex] = 0
        val r = TickReport(1)
        CapturePass.run(s, Tuning(), r)
        assertTrue(s.empire(1)!!.eliminated)
        assertTrue(r.empire(1).events.any { it is ReportEvent.EmpireEliminated })
        assertTrue("eliminated" !in r.empire(1).notes)
    }

    @Test fun `capital lost but armies survive - empire lives`() {
        val s = world()
        s.owner[s.empire(1)!!.capitalHex] = 0
        s.armies += Army(1, 1, Hexes.id(5, 5, 10), 100)
        CapturePass.run(s, Tuning(), TickReport(1))
        assertTrue(!s.empire(1)!!.eliminated)
    }

    @Test fun `zero-strength armies are culled before the check`() {
        val s = world()
        s.owner[s.empire(1)!!.capitalHex] = 0
        s.armies += Army(1, 1, Hexes.id(5, 5, 10), 0)
        CapturePass.run(s, Tuning(), TickReport(1))
        assertEquals(0, s.armies.size)
        assertTrue(s.empire(1)!!.eliminated)
    }

    @Test fun `zero-strength garrisons are culled before the check`() {
        val s = world()
        val garrison = Garrison(9, 1, Hexes.id(5, 5, 10), 0)
        s.garrisons += garrison
        CapturePass.run(s, Tuning(), TickReport(1))
        assertEquals(0, s.garrisons.size)
    }

    @Test fun `culling a zero-strength garrison removes it as a supply anchor next tick`() {
        val s = world()
        // Isolated hex, not contiguous with the capital's owned territory: only reachable in the
        // supply BFS via its own garrison acting as an anchor.
        val isolatedHex = Hexes.id(8, 8, 10)
        s.owner[isolatedHex] = 1
        s.control[isolatedHex] = 50
        s.garrisons += Garrison(9, 1, isolatedHex, 0)

        // While the (bankrupt-shrunk) zero-strength garrison still exists, it still anchors supply.
        val beforeDist = SupplyDecayPass.supplyDistances(s, 1)
        assertEquals(0, beforeDist[isolatedHex], "a garrison anchors supply at its own hex even at 0 strength")

        CapturePass.run(s, Tuning(), TickReport(1))
        assertEquals(0, s.garrisons.size)

        // Next tick: the anchor is gone, so the now-isolated hex has no supply source.
        val afterDist = SupplyDecayPass.supplyDistances(s, 1)
        assertEquals(
            Int.MAX_VALUE, afterDist[isolatedHex],
            "supply anchor must disappear once its zero-strength garrison is culled",
        )
    }

    @Test fun `holding the capital keeps the empire alive with no armies`() {
        val s = world()
        CapturePass.run(s, Tuning(), TickReport(1))
        assertTrue(!s.empire(1)!!.eliminated)
    }

    @Test fun `hexesLost accumulates instead of overwriting`() {
        val s = world()
        s.owner[s.empire(1)!!.capitalHex] = 0   // capital fell
        val r = TickReport(1)
        r.empire(1).hexesLost = 7   // Pre-populate report
        CapturePass.run(s, Tuning(), r)
        assertEquals(7 + 29, r.empire(1).hexesLost)  // 7 pre-existing + 29 reverted (30 - capital)
    }
}
