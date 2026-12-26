package er.sim

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

/**
 * The edge plane (round-8 spec §3): rivers run along the BOUNDARY between two hexes, not inside
 * one, so the state has to hang off the shared edge. Each hex stores three of its six edges and
 * borrows the other three from the neighbour that owns them — which is the whole reason these
 * tests check both directions of every pair.
 */
class EdgePlaneTest {
    private val W = 9
    private val H = 9
    private fun world(): WorldState = WorldState.empty(W, H, 1L)

    /** A centre hex on an even row and one on an odd row: the offset layout differs between them. */
    private val evenCentre = Hexes.id(4, 4, 9)
    private val oddCentre = Hexes.id(4, 5, 9)

    private fun neighboursOf(hex: Int): List<Int> {
        val buf = IntArray(6)
        val n = Hexes.neighbors(hex, W, H, buf)
        return (0 until n).map { buf[it] }
    }

    @Test fun `direction names each of the six neighbours, on both row parities`() {
        for (centre in listOf(evenCentre, oddCentre)) {
            val seen = neighboursOf(centre).map { Hexes.direction(centre, it, W, H) }
            assertEquals(6, seen.size, "centre $centre")
            assertEquals((0..5).toSet(), seen.toSet(), "centre $centre saw $seen")
        }
    }

    @Test fun `direction is -1 for hexes that do not touch`() {
        assertEquals(-1, Hexes.direction(evenCentre, Hexes.id(0, 0, W), W, H))
        assertEquals(-1, Hexes.direction(evenCentre, evenCentre, W, H))
    }

    // The property the whole scheme rests on: one edge, one value, whichever side you ask from.
    @Test fun `an edge set from one side reads the same from the other`() {
        for (centre in listOf(evenCentre, oddCentre)) {
            for (nb in neighboursOf(centre)) {
                val s = world()
                Hexes.setEdge(s, centre, nb, Hexes.EDGE_RIVER)

                assertEquals(Hexes.EDGE_RIVER, Hexes.edgeBetween(s, centre, nb), "centre->nb $centre/$nb")
                assertEquals(Hexes.EDGE_RIVER, Hexes.edgeBetween(s, nb, centre), "nb->centre $nb/$centre")
            }
        }
    }

    @Test fun `setting one edge leaves the other five of both hexes alone`() {
        for (centre in listOf(evenCentre, oddCentre)) {
            for (nb in neighboursOf(centre)) {
                val s = world()
                Hexes.setEdge(s, centre, nb, Hexes.EDGE_RIVER)

                for (other in neighboursOf(centre)) {
                    if (other == nb) continue
                    assertEquals(Hexes.EDGE_NONE, Hexes.edgeBetween(s, centre, other), "centre $centre spilled onto $other")
                }
                for (other in neighboursOf(nb)) {
                    if (other == centre) continue
                    assertEquals(Hexes.EDGE_NONE, Hexes.edgeBetween(s, nb, other), "nb $nb spilled onto $other")
                }
            }
        }
    }

    @Test fun `a bridge overwrites a river on the same edge`() {
        val s = world()
        val nb = neighboursOf(evenCentre).first()

        Hexes.setEdge(s, evenCentre, nb, Hexes.EDGE_RIVER)
        Hexes.setEdge(s, evenCentre, nb, Hexes.EDGE_BRIDGE)

        assertEquals(Hexes.EDGE_BRIDGE, Hexes.edgeBetween(s, evenCentre, nb))
        assertEquals(Hexes.EDGE_BRIDGE, Hexes.edgeBetween(s, nb, evenCentre))
    }

    @Test fun `edgeBetween is none for hexes that do not touch`() {
        assertEquals(Hexes.EDGE_NONE, Hexes.edgeBetween(world(), evenCentre, Hexes.id(0, 0, W)))
    }

    // Silently doing nothing would let a river pass write itself into the void and look fine.
    @Test fun `setEdge refuses a pair that are not neighbours`() {
        assertFailsWith<IllegalArgumentException> {
            Hexes.setEdge(world(), evenCentre, Hexes.id(0, 0, W), Hexes.EDGE_RIVER)
        }
    }

    @Test fun `an empty world has an edge plane of zeros, one byte per hex`() {
        val s = world()

        assertEquals(s.size, s.edges.size)
        assertTrue(s.edges.all { it.toInt() == 0 })
    }
}
