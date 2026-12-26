package er.sim.pass

import er.sim.*
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class FrontPassTest {
    /** Left half owned by 1, right half by 2; control asymmetric. */
    private fun frontWorld(leftControl: Int, rightControl: Int): WorldState {
        val s = WorldState.empty(20, 20, 7L)
        s.terrain.fill(Terrain.PLAINS.toByte())
        s.empires += Empire(1, "A", 0, 100); s.empires += Empire(2, "B", 399, 100)
        for (y in 0 until 20) for (x in 0 until 20) {
            val id = Hexes.id(x, y, 20)
            if (x < 10) { s.owner[id] = 1; s.control[id] = leftControl.toByte() }
            else { s.owner[id] = 2; s.control[id] = rightControl.toByte() }
        }
        return s
    }

    @Test fun `stronger side pushes the front`() {
        val s = frontWorld(leftControl = 200, rightControl = 20)
        val t = Tuning(frontNoiseAmplitude = 0)
        var flipped = 0
        repeat(10) { s.tick++; val r = TickReport(s.tick); FrontPass.run(s, t, r)
                     flipped += r.empire(1).hexesGained }
        assertTrue(flipped > 0, "front should advance for the stronger side")
        // column 10 (B's old edge) now substantially owned by A
        val col10 = (0 until 20).count { y -> s.owner[Hexes.id(10, y, 20)].toInt() == 1 }
        assertTrue(col10 >= 10)
        // deep interior untouched
        assertEquals(2, s.owner[Hexes.id(18, 10, 20)].toInt())
    }

    @Test fun `a smaller collapse divisor eats control faster`() {
        // A attacks B's edge column with the same deficit both times and noise off, so the RNG
        // cannot move the result and the only variable is the divisor. Control 250 vs 200 is
        // chosen so the hex SURVIVES at every divisor tried — if it flipped, the surviving
        // control would be the new owner's reset value and the comparison would measure
        // ownership rather than the collapse rate. Asserts control, never the divisor.
        fun edgeAfterOneTick(divisor: Int): Pair<Int, Int> {
            val s = frontWorld(leftControl = 250, rightControl = 200)
            s.tick++
            FrontPass.run(s, Tuning(frontNoiseAmplitude = 0, frontCollapseDeficitDivisor = divisor), TickReport(s.tick))
            val id = Hexes.id(10, 10, 20)
            return (s.control[id].toInt() and 0xFF) to s.owner[id].toInt()
        }

        val (defaultControl, defaultOwner) = edgeAfterOneTick(16)
        val (aggressiveControl, aggressiveOwner) = edgeAfterOneTick(4)

        assertEquals(2, defaultOwner, "hex should still be B's at the default divisor")
        assertEquals(2, aggressiveOwner, "hex should still be B's at the smaller divisor")
        assertTrue(
            aggressiveControl < defaultControl,
            "divisor 4 should collapse control faster than 16 (got $aggressiveControl vs $defaultControl)",
        )
    }

    @Test fun `balanced front holds`() {
        val s = frontWorld(120, 120)
        val t = Tuning(frontNoiseAmplitude = 0)
        repeat(10) { s.tick++; FrontPass.run(s, t, TickReport(s.tick)) }
        for (y in 0 until 20) {
            assertEquals(1, s.owner[Hexes.id(9, y, 20)].toInt())
            assertEquals(2, s.owner[Hexes.id(10, y, 20)].toInt())
        }
    }

    @Test fun `hardening still dirties the chunk`() {
        val s = frontWorld(120, 120)
        val t = Tuning(frontNoiseAmplitude = 0)
        val r = TickReport(s.tick)
        FrontPass.run(s, t, r)
        assertTrue(r.changedChunks.isNotEmpty(), "hardening should still touch the chunk")
    }

    @Test fun `neutral borders are not fronts`() {
        val s = WorldState.empty(10, 10, 1L)
        s.terrain.fill(Terrain.PLAINS.toByte())
        s.empires += Empire(1, "A", 0, 100)
        s.owner[Hexes.id(5, 5, 10)] = 1; s.control[Hexes.id(5, 5, 10)] = 100.toByte()
        FrontPass.run(s, Tuning(), TickReport(1))
        assertEquals(100, s.control[Hexes.id(5, 5, 10)].toInt() and 0xFF)
    }

    @Test fun `same seed and tick give identical results`() {
        val t = Tuning() // noise on
        val a = frontWorld(150, 60); val b = frontWorld(150, 60)
        a.tick = 5; b.tick = 5
        FrontPass.run(a, t, TickReport(5)); FrontPass.run(b, t, TickReport(5))
        assertTrue(a.owner.contentEquals(b.owner) && a.control.contentEquals(b.control))
    }
}
