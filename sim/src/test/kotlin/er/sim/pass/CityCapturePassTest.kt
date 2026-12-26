package er.sim.pass

import er.sim.*
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/**
 * A city changing hands is news (issue #693, playtest #691).
 *
 * `city_discovered` was the only city event that existed, so the game narrated, with a bearing, a
 * city its scouts merely walked past — and said nothing whatever when one was taken or lost. The
 * tick a city actually changed hands read `+133 / −16 hexes, income 52, upkeep 8`, unmarked and
 * indistinguishable from any other good tick, while the scoreboard's `· N cities` suffix silently
 * moved.
 *
 * A city has no owner of its own by design (see [City]) — who holds it is `owner[city.hex]` — so
 * "changed hands" is a question about the tick, not about the entity: who held that hex when the
 * tick began, against who holds it now.
 */
class CityCapturePassTest {
    private val t = Tuning()
    private val CITY_HEX = 45

    /** A 20x10 plains world, three empires, one city at [CITY_HEX] that empire 1 already holds. */
    private fun world(discovered: Boolean = true): WorldState {
        val s = WorldState.empty(20, 10, seed = 5L)
        s.tick = 7L
        s.terrain.fill(Terrain.PLAINS.toByte())
        s.empires += Empire(1, "One", capitalHex = 0, treasury = 0)
        s.empires += Empire(2, "Two", capitalHex = 19, treasury = 0)
        s.empires += Empire(3, "Three", capitalHex = 190, treasury = 0)
        s.cities += City(1, "Karsk", hex = CITY_HEX, discovered = discovered, discoveredBy = if (discovered) 1 else null)
        s.owner[CITY_HEX] = 1
        s.control[CITY_HEX] = 100
        return s
    }

    /** Takes the pass's own before-snapshot, applies `change`, then runs the pass over the result. */
    private fun tickWith(s: WorldState, change: (WorldState) -> Unit): TickReport {
        val before = CityCapturePass.before(s)
        change(s)
        val r = TickReport(s.tick)
        CityCapturePass.run(s, before, r)
        return r
    }

    private fun captures(r: TickReport, empireId: Int): List<ReportEvent.CityCaptured> =
        r.empire(empireId).events.filterIsInstance<ReportEvent.CityCaptured>()

    @Test fun `a city taken from another empire is reported, naming both sides`() {
        val s = world()

        val r = tickWith(s) { it.owner[CITY_HEX] = 2 }

        val event = captures(r, 2).single()
        assertEquals(1, event.cityId)
        assertEquals("Karsk", event.name)
        assertEquals(CITY_HEX, event.hex)
        assertEquals(2, event.toEmpireId)
        assertEquals(1, event.fromEmpireId)
    }

    @Test fun `both sides hear it, and so does everyone else`() {
        // The map is public and a discovered city is on every board, so this is news the way a
        // discovery is news — not a private note to the two empires that fought over it. The loser
        // hearing it is the whole point of the issue: they had no way to learn they had lost one.
        val s = world()

        val r = tickWith(s) { it.owner[CITY_HEX] = 2 }

        for (empireId in listOf(1, 2, 3)) {
            assertEquals(1, captures(r, empireId).size, "empire $empireId was not told")
        }
    }

    @Test fun `a quiet tick over a city that did not move says nothing`() {
        val s = world()

        val r = tickWith(s) { }

        assertTrue(r.perEmpire.values.none { rep -> rep.events.any { it is ReportEvent.CityCaptured } })
    }

    @Test fun `ground taken from nobody is still a capture, with no previous holder`() {
        // A city on unowned ground is the ordinary first claim: there is a taker and no loser, and
        // `fromEmpireId` is 0 rather than the sentence inventing an empire to have lost it.
        val s = world()
        s.owner[CITY_HEX] = 0
        s.control[CITY_HEX] = 0

        val r = tickWith(s) { it.owner[CITY_HEX] = 2 }

        val event = captures(r, 2).single()
        assertEquals(2, event.toEmpireId)
        assertEquals(0, event.fromEmpireId)
    }

    @Test fun `ground that reverts to nobody is a loss, with no taker`() {
        // Decay can drop a hex's control to zero without anyone marching in. The holder still lost
        // the city, and `toEmpireId` is 0 rather than crediting a conqueror who does not exist.
        val s = world()

        val r = tickWith(s) {
            it.owner[CITY_HEX] = 0
            it.control[CITY_HEX] = 0
        }

        val event = captures(r, 1).single()
        assertEquals(0, event.toEmpireId)
        assertEquals(1, event.fromEmpireId)
    }

    @Test fun `an undiscovered city changing hands says nothing at all`() {
        // Announcing it would leak a city nobody has found — the one visibility exception the
        // founding spec grants runs the other way. The discovery is the story beat for that tick,
        // and DiscoveryPass owns it.
        val s = world(discovered = false)

        val r = tickWith(s) { it.owner[CITY_HEX] = 2 }

        assertTrue(r.perEmpire.values.none { rep -> rep.events.any { it is ReportEvent.CityCaptured } })
    }

    @Test fun `a city found this tick is told once, as a discovery and not as a capture`() {
        // The snapshot is taken before the passes run, so a city that was undiscovered THEN is not
        // a capture now however its ground moved — otherwise the first claim of every city would
        // arrive as two sentences about one event.
        val s = world(discovered = false)
        val before = CityCapturePass.before(s)
        s.owner[CITY_HEX] = 2
        val r = TickReport(s.tick)
        DiscoveryPass.run(s, t, r)
        CityCapturePass.run(s, before, r)

        assertTrue(s.city(1)!!.discovered)
        assertEquals(1, r.empire(2).events.filterIsInstance<ReportEvent.CityDiscovered>().size)
        assertEquals(0, captures(r, 2).size)
    }

    @Test fun `an eliminated empire is not sent a report of its own`() {
        val s = world()
        s.empire(3)!!.eliminated = true

        val r = tickWith(s) { it.owner[CITY_HEX] = 2 }

        assertEquals(0, captures(r, 3).size)
    }

    @Test fun `every city is checked, not just the first that moved`() {
        val s = world()
        s.cities += City(2, "Threnn", hex = 60, discovered = true, discoveredBy = 1)
        s.owner[60] = 1
        s.control[60] = 100

        val r = tickWith(s) {
            it.owner[CITY_HEX] = 2
            it.owner[60] = 3
        }

        assertEquals(setOf("Karsk", "Threnn"), captures(r, 1).map { it.name }.toSet())
    }
}
