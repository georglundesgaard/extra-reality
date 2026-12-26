package er.sim

import kotlin.test.Test
import kotlin.test.assertEquals

/**
 * Ten living empires shared eight colors, and a rival wore the player's own (issue #949, playtest
 * #947): the color was `PALETTE[id % 8]`, so any ninth empire — and, since every respawn mints a new
 * id, a respawned player among five — could land on a living rival's color. Georg's ruling: store a
 * color at creation, the lowest palette index no LIVING empire uses; with all eight in use, the
 * least-used, ties to the lowest.
 */
class EmpireColorsTest {
    private fun world(vararg empires: Empire): WorldState {
        val s = WorldState.empty(10, 10, 1L)
        s.empires += empires
        return s
    }

    @Test fun `the lowest index no living empire uses`() {
        val s = world(
            Empire(1, "A", 0, 0, colorIndex = 0),
            Empire(2, "B", 0, 0, colorIndex = 1),
            Empire(3, "C", 0, 0, colorIndex = 3),
        )
        assertEquals(2, EmpireColors.next(s))
    }

    @Test fun `an eliminated empire's color is free again`() {
        val s = world(
            Empire(1, "A", 0, 0, eliminated = true, colorIndex = 0),
            Empire(2, "B", 0, 0, colorIndex = 1),
        )
        assertEquals(0, EmpireColors.next(s))
    }

    @Test fun `a respawn past id 8 does not land on a living rival's color`() {
        // Ids 1..9 used, only 2 and 9 alive. The old rule gave id 10 color 10 % 8 = 2 — living
        // empire 2's. The stored rule gives the lowest free index instead.
        val empires = (1..9).map { id -> Empire(id, "E$id", 0, 0, eliminated = id != 2 && id != 9) }
        val s = world(*empires.toTypedArray())
        assertEquals(setOf(2, 1), s.empires.filter { !it.eliminated }.map { it.colorIndex }.toSet())
        val next = EmpireColors.next(s)
        assertEquals(0, next)
        assert(next != 10 % EmpireColors.PALETTE_SIZE)
    }

    @Test fun `with every color in use, the least-used one, ties to the lowest`() {
        // Nine living empires: index 0 twice, 1..7 once — then index 1 twice too.
        val nine = (0 until 9).map { i -> Empire(i + 1, "E$i", 0, 0, colorIndex = i % 8) }
        assertEquals(1, EmpireColors.next(world(*nine.toTypedArray())))
        val ten = nine + Empire(10, "E10", 0, 0, colorIndex = 1)
        assertEquals(2, EmpireColors.next(world(*ten.toTypedArray())))
    }

    @Test fun `a stored color does not move across ticks or a rival's elimination`() {
        val s = WorldState.empty(30, 30, 5L)
        s.terrain.fill(Terrain.PLAINS.toByte())
        val a = Empire(1, "A", Hexes.id(5, 5, 30), 10_000, colorIndex = 6)
        val b = Empire(2, "B", Hexes.id(25, 25, 30), 10_000, colorIndex = 3)
        s.empires += a; s.empires += b
        s.owner[a.capitalHex] = 1; s.control[a.capitalHex] = 255.toByte()
        // B holds no capital and no armies: the next tick eliminates it.
        repeat(3) { TickPipeline.tick(s, emptyList(), Tuning()) }

        assertEquals(true, b.eliminated)
        assertEquals(6, a.colorIndex)
        assertEquals(3, b.colorIndex)
    }

    @Test fun `an empire built without one keeps today's id-derived color`() {
        assertEquals(1, Empire(9, "N", 0, 0).colorIndex)
        assertEquals(4, Empire(12, "N", 0, 0).colorIndex)
    }
}
