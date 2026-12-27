package er.sim.pass

import er.sim.*
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class EmissionPassTest {
    private fun world(): WorldState {
        val s = WorldState.empty(20, 20, 1L)
        s.terrain.fill(Terrain.PLAINS.toByte())
        s.empires += Empire(1, "A", 0, 100)
        s.empires += Empire(2, "B", 399, 100)
        return s
    }
    private val t = Tuning(emissionRadiusBase = 3, emissionRadiusMax = 5, emissionStrengthDivisor = 100)
        .withUnitType(UnitTypes.INFANTRY) { it.copy(maxRadius = 5) }

    @Test fun `army claims neutral land around it`() {
        val s = world(); val c = Hexes.id(10, 10, 20)
        s.armies += Army(1, 1, c, 100)   // radius = 3+1 = 4
        EmissionPass.run(s, t, TickReport(1))
        assertEquals(1, s.owner[c])
        assertTrue(s.control[c].toInt() and 0xFF > 0)
        val far = Hexes.id(10, 3, 20)    // distance 7 > radius
        assertEquals(0, s.owner[far])
    }

    @Test fun `pressure falls off with distance`() {
        val s = world(); val c = Hexes.id(10, 10, 20)
        s.armies += Army(1, 1, c, 200)
        EmissionPass.run(s, t, TickReport(1))
        val near = s.control[Hexes.id(11, 10, 20)].toInt() and 0xFF
        val edge = s.control[Hexes.id(14, 10, 20)].toInt() and 0xFF
        assertTrue(near > edge && edge > 0)
    }

    @Test fun `strong emission flips weakly-held enemy hexes, erodes strong ones`() {
        val s = world(); val c = Hexes.id(10, 10, 20)
        val weak = Hexes.id(11, 10, 20); val strong = Hexes.id(9, 10, 20)
        s.owner[weak] = 2; s.control[weak] = 10
        s.owner[strong] = 2; s.control[strong] = 250.toByte()
        s.armies += Army(1, 1, c, 200)
        val r = TickReport(1)
        EmissionPass.run(s, t, r)
        assertEquals(1, s.owner[weak])
        assertEquals(2, s.owner[strong])
        assertTrue((s.control[strong].toInt() and 0xFF) < 250)
        assertTrue(r.empire(1).hexesGained >= 1)
        assertTrue(r.empire(2).hexesLost >= 1)
    }

    @Test fun `own-hex control top-up touches its chunk so the client redraws it`() {
        val s = world(); val c = Hexes.id(10, 10, 20)
        // Own territory over the whole emission radius, already at the 255 cap, except the hex the
        // army stands on -- isolates the own-hex top-up as the only thing that actually changes.
        for (i in 0 until s.size) { s.owner[i] = 1; s.control[i] = 255.toByte() }
        s.control[c] = 50
        s.armies += Army(1, 1, c, 100)
        val r = TickReport(1)
        EmissionPass.run(s, t, r)
        assertTrue((s.control[c].toInt() and 0xFF) > 50, "sanity: control actually increased")
        assertEquals(1, r.changedChunks.size, "only the army's own hex changed, so exactly one chunk should be marked")
    }

    @Test fun `own-hex control top-up does not touch when already at the 255 cap (no-op)`() {
        val s = world(); val c = Hexes.id(10, 10, 20)
        // Whole emission radius already owned and at the cap: nothing should change anywhere.
        for (i in 0 until s.size) { s.owner[i] = 1; s.control[i] = 255.toByte() }
        s.armies += Army(1, 1, c, 100)
        val r = TickReport(1)
        EmissionPass.run(s, t, r)
        assertEquals(255, s.control[c].toInt() and 0xFF)
        assertTrue(r.changedChunks.isEmpty(), "no-op top-up at the cap must not mark any chunk changed")
    }

    @Test fun `water is never claimed`() {
        val s = world(); val c = Hexes.id(10, 10, 20)
        val sea = Hexes.id(11, 10, 20)
        s.terrain[sea] = Terrain.WATER.toByte()
        s.armies += Army(1, 1, c, 200)
        EmissionPass.run(s, t, TickReport(1))
        assertEquals(0, s.owner[sea])
    }

    @Test fun `moving army leaves a corridor behind it`() {
        val s = world()
        val a = Army(1, 1, Hexes.id(3, 10, 20), 100)
        s.armies += a
        // simulate three ticks of eastward movement with emission after each
        for (step in 0 until 3) {
            EmissionPass.run(s, t, TickReport(1))
            a.hex += 4
        }
        // origin area still owned even though army moved on
        assertEquals(1, s.owner[Hexes.id(3, 10, 20)])
        assertEquals(1, s.owner[Hexes.id(7, 10, 20)])
    }

    // --- Round 11 Task 2: reach, cap and pressure, default tuning on open plains -------------

    private val mid = Hexes.id(30, 30, 60)

    /** The world after one pass over [fill]'s forces: how much empire 1 owns, and its control at [mid]. */
    private fun claimed(t: Tuning = Tuning(), fill: (WorldState) -> Unit): Pair<Int, Int> {
        val s = WorldState.empty(60, 60, 1L)
        s.terrain.fill(Terrain.PLAINS.toByte())
        s.empires += Empire(1, "A", 0, 100)
        fill(s)
        EmissionPass.run(s, t, TickReport(1))
        return (0 until s.size).count { s.owner[it] == 1 } to (s.control[mid].toInt() and 0xFF)
    }

    @Test fun `a hundred infantry claim radius 10 at full pressure`() {
        assertEquals(331 to 100, claimed { it.armies += Army(1, 1, mid, 100) })
    }

    @Test fun `infantry and garrisons stop at radius 15`() {
        assertEquals(721, claimed { it.armies += Army(1, 1, mid, 400) }.first)
        assertEquals(721, claimed { it.garrisons += Garrison(1, 1, mid, 400) }.first)
    }

    @Test fun `a garrison's cap is not infantry's`() {
        val lowerGarrisonCap = Tuning(emissionRadiusMax = 12)
        assertEquals(469, claimed(lowerGarrisonCap) { it.garrisons += Garrison(1, 1, mid, 400) }.first)
        assertEquals(721, claimed(lowerGarrisonCap) { it.armies += Army(1, 1, mid, 400) }.first)
    }

    private fun claimedBy(counts: IntArray) = claimed { it.armies += Army(1, 1, mid, counts) }

    @Test fun `cavalry claims wider than infantry, at half the pressure`() {
        assertEquals(631 to 50, claimedBy(UnitTypes.counts(cavalry = 100)))
        assertEquals(1261, claimedBy(UnitTypes.counts(cavalry = 200)).first)
        assertEquals(817, claimedBy(UnitTypes.counts(infantry = 100, cavalry = 100)).first)
    }

    @Test fun `the radius cap is the types' caps weighted by count`() {
        assertEquals(1261, claimedBy(UnitTypes.counts(cavalry = 300)).first)                 // 26 without the cap
        assertEquals(817, claimedBy(UnitTypes.counts(infantry = 300, cavalry = 100)).first)  // cap 16; 20 without
    }

    @Test fun `siege troops reach no further than the base radius, at a fifth of the pressure`() {
        assertEquals(217 to 20, claimedBy(UnitTypes.counts(siege = 100)))
    }
}
