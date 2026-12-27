package er.sim.pass

import er.sim.*
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class MovementPassTest {
    private fun world(): WorldState {
        val s = WorldState.empty(10, 10, 1L)
        s.terrain.fill(Terrain.PLAINS.toByte())
        s.empires += Empire(1, "A", 0, 100)
        return s
    }
    private fun east(from: Int, n: Int, w: Int) = (1..n).map { from + it } // same row eastward

    @Test fun `army walks its path within budget`() {
        val s = world(); val start = Hexes.id(1, 2, 10)
        val a = Army(1, 1, start, 100); a.path.addAll(east(start, 5, 10))
        s.armies += a
        MovementPass.run(s, Tuning().withUnitType(UnitTypes.INFANTRY) { it.copy(movePoints = 3) }, TickReport(1))
        assertEquals(start + 3, a.hex)          // plains cost 1 each
        assertEquals(2, a.path.size)            // rest kept for next tick
    }

    @Test fun `terrain cost slows movement`() {
        val s = world(); val start = Hexes.id(1, 2, 10)
        // Hills, not mountain: mountains are impassable from round 7 on, and an impassable hex
        // would stop the army here for the OTHER reason, leaving this test green while testing
        // nothing about cost.
        s.terrain[start + 2] = Terrain.FOREST.toByte()   // cost 2
        val a = Army(1, 1, start, 100); a.path.addAll(east(start, 3, 10))
        s.armies += a
        MovementPass.run(s, Tuning().withUnitType(UnitTypes.INFANTRY) { it.copy(movePoints = 2) }, TickReport(1))
        assertEquals(start + 1, a.hex)          // 1 spent, next costs 2 > 1 left
    }

    // --- Round 7 Task 2: mountains are walls ------------------------------------------------

    @Test fun `an army stops at a mountain and keeps the rest of its path`() {
        val s = world(); val start = Hexes.id(1, 2, 10)
        s.terrain[start + 2] = Terrain.MOUNTAIN.toByte()
        val a = Army(1, 1, start, 100); a.path.addAll(east(start, 4, 10))
        s.armies += a

        MovementPass.run(s, Tuning().withUnitType(UnitTypes.INFANTRY) { it.copy(movePoints = 30) }, TickReport(1))

        // Stopped at the last hex before the wall, with the far side still queued: the same
        // treatment water already gets, because it is the same rule (moveCost == -1).
        assertEquals(start + 1, a.hex)
        assertEquals(3, a.path.size)
    }

    @Test fun `an army walks through a hills pass in the same wall`() {
        val s = world(); val start = Hexes.id(1, 2, 10)
        s.terrain[start + 2] = Terrain.HILLS.toByte()      // the pass
        s.terrain[start + 2 + 10] = Terrain.MOUNTAIN.toByte()
        val a = Army(1, 1, start, 100); a.path.addAll(east(start, 4, 10))
        s.armies += a

        MovementPass.run(s, Tuning().withUnitType(UnitTypes.INFANTRY) { it.copy(movePoints = 30) }, TickReport(1))

        assertEquals(start + 4, a.hex)
        assertTrue(a.path.isEmpty())
    }

    @Test fun `water blocks and clears nothing silently`() {
        val s = world(); val start = Hexes.id(1, 2, 10)
        s.terrain[start + 1] = Terrain.WATER.toByte()
        val a = Army(1, 1, start, 100); a.path.addAll(east(start, 2, 10))
        s.armies += a
        MovementPass.run(s, Tuning(), TickReport(1))
        assertEquals(start, a.hex)
        assertEquals(2, a.path.size)            // path kept; player may reroute
    }

    @Test fun `non-adjacent path step is dropped with a note`() {
        val s = world(); val r = TickReport(1)
        val a = Army(1, 1, Hexes.id(1, 2, 10), 100)
        a.path.add(Hexes.id(8, 8, 10))
        s.armies += a
        MovementPass.run(s, Tuning(), r)
        assertEquals(0, a.path.size)
        assertEquals(listOf("invalid path dropped"), r.empire(1).notes)
    }
    // --- Round 8 Task 3: an unbridged river stops a march ------------------------------------
    //
    // Spec §3 *Movement*: the army stops at the near bank and KEEPS its path, the same shape water
    // has always had — the plan is still the player's, and a river that silently ate it would make
    // the map's own geography feel like a bug.

    /** A plains world with an army at `from`, marching `path`. */
    private fun marchWorld(from: Int, path: List<Int>): WorldState {
        val s = WorldState.empty(10, 10, seed = 2L)
        s.terrain.fill(Terrain.PLAINS.toByte())
        s.empires += Empire(1, "A", capitalHex = 0, treasury = 0)
        val army = Army(1, empireId = 1, hex = from, strength = 100)
        army.path.addAll(path)
        s.armies += army
        return s
    }

    @Test fun `a river with no bridge stops the march at the near bank, path intact`() {
        val a = Hexes.id(4, 4, 10)
        val b = Hexes.id(5, 4, 10)
        val c = Hexes.id(6, 4, 10)
        val s = marchWorld(a, listOf(b, c))
        Hexes.setEdge(s, a, b, Hexes.EDGE_RIVER)

        val r = TickReport(0)
        MovementPass.run(s, Tuning(), r)

        val army = s.armies.single()
        assertEquals(a, army.hex, "the army must not cross")
        assertEquals(listOf(b, c), army.path.toList(), "and its plan is still its own")
        assertTrue(
            r.empire(1).notes.any { it.contains("river") },
            "a march that stops has to say why: ${r.empire(1).notes}"
        )
    }

    @Test fun `a bridge is a road — the same march walks straight over it`() {
        val a = Hexes.id(4, 4, 10)
        val b = Hexes.id(5, 4, 10)
        val s = marchWorld(a, listOf(b))
        Hexes.setEdge(s, a, b, Hexes.EDGE_BRIDGE)

        MovementPass.run(s, Tuning(), TickReport(0))

        assertEquals(b, s.armies.single().hex)
    }

    @Test fun `it stops at the bank it reaches, not at the one it started on`() {
        val a = Hexes.id(4, 4, 10)
        val b = Hexes.id(5, 4, 10)
        val c = Hexes.id(6, 4, 10)
        val s = marchWorld(a, listOf(b, c))
        Hexes.setEdge(s, b, c, Hexes.EDGE_RIVER)

        val r = TickReport(0)
        MovementPass.run(s, Tuning(), r)

        val army = s.armies.single()
        assertEquals(b, army.hex, "the first step was never blocked")
        assertEquals(listOf(c), army.path.toList())
        assertTrue(r.empire(1).notes.any { it.contains("river") })
    }

    // --- Round 11 Task 2: an army moves at the pace of its slowest type ----------------------

    @Test fun `cavalry outruns infantry, and siege troops hold an army back`() {
        fun stepsTaken(counts: IntArray): Int {
            val s = WorldState.empty(60, 10, 1L)
            s.terrain.fill(Terrain.PLAINS.toByte())
            s.empires += Empire(1, "A", 0, 100)
            val start = Hexes.id(5, 5, 60)
            val army = Army(1, 1, start, counts)
            army.path.addAll(east(start, 50, 60))
            s.armies += army
            MovementPass.run(s, Tuning(), TickReport(1))
            return army.hex - start
        }
        assertEquals(30, stepsTaken(UnitTypes.counts(infantry = 100)))
        assertEquals(45, stepsTaken(UnitTypes.counts(cavalry = 100)))
        assertEquals(15, stepsTaken(UnitTypes.counts(siege = 100)))
        assertEquals(15, stepsTaken(UnitTypes.counts(infantry = 100, siege = 10)))
    }
}
