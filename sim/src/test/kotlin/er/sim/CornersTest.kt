package er.sim

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * The corner graph a river runs on (issue #699).
 *
 * Round 8's rivers were drawn by walking hex to hex and marking the edge the walk crossed, which
 * made every two consecutive river edges two edges of the SAME hex — opposite ones on a straight
 * run, never meeting at a corner. Each edge was an isolated gate an army stepped around in one
 * extra hex: 4,054 of 4,110 unbridged edges had a two-step bypass, and only 10 of 4,464
 * consecutive pairs shared a corner at all.
 *
 * A river has to run ALONG edges, corner to corner, with a bank on either side. So the walk needs
 * the graph whose vertices are the points where three hexes meet — which is what this is.
 *
 * The identity is the whole trick: every geometric corner is the TOP of exactly one hex or the
 * BOTTOM of exactly one hex, never both and never two of either. That gives two corners per hex
 * with no de-duplication pass and no set of triples to canonicalise — and it is the first thing
 * asserted below, because everything else is wrong if it is.
 */
class CornersTest {
    private val W = 9
    private val H = 9

    private fun neighboursOf(hex: Int): List<Int> {
        val buf = IntArray(6)
        val n = Hexes.neighbors(hex, W, H, buf)
        return (0 until n).map { buf[it] }
    }

    /** Every corner of the map that has all three of its hexes. */
    private fun allCorners(): List<Int> =
        (0 until W * H).flatMap { listOf(Corners.id(it, top = true), Corners.id(it, top = false)) }
            .filter { Corners.hexes(it, W, H) != null }

    @Test fun `a corner is the top of one hex or the bottom of one hex, and never counted twice`() {
        // The claim the id scheme rests on. Collected as SETS of hexes, so two ids naming the same
        // three hexes would collide here however they were derived.
        val seen = HashMap<Set<Int>, Int>()
        for (corner in allCorners()) {
            val hexes = Corners.hexes(corner, W, H)!!.toSet()
            assertEquals(3, hexes.size, "corner $corner does not meet three distinct hexes: $hexes")
            val previous = seen.put(hexes, corner)
            assertNull(previous, "corners $previous and $corner are the same geometric point $hexes")
        }
    }

    @Test fun `the three hexes of a corner all touch each other`() {
        for (corner in allCorners()) {
            val hexes = Corners.hexes(corner, W, H)!!
            for (a in hexes) for (b in hexes) {
                if (a == b) continue
                assertTrue(b in neighboursOf(a), "corner $corner: $a and $b are not neighbours")
            }
        }
    }

    @Test fun `an off-map corner is not a corner at all`() {
        // The top-left hex has no NW or NE, so its top is a point where three hexes do not meet.
        // Rivers must not walk to it, and the honest answer is null rather than a truncated list.
        assertNull(Corners.hexes(Corners.id(Hexes.id(0, 0, W), top = true), W, H))
        val bottomRight = Hexes.id(W - 1, H - 1, W)
        assertNull(Corners.hexes(Corners.id(bottomRight, top = false), W, H))
    }

    @Test fun `each corner has three neighbours, and the relation is symmetric`() {
        // Three, because three edges meet at a corner. Symmetric, because an edge is one edge
        // whichever end you stand at — a walk on an asymmetric graph would find courses it could
        // not retrace, and the confluence rule reads edges from both sides.
        for (corner in allCorners()) {
            val ns = Corners.neighbours(corner, W, H)
            assertTrue(ns.size <= 3, "corner $corner has ${ns.size} neighbours")
            for (n in ns) {
                assertTrue(
                    corner in Corners.neighbours(n, W, H),
                    "corner $corner lists $n, but $n does not list $corner"
                )
            }
        }
    }

    @Test fun `an interior corner has all three neighbours`() {
        val interior = Corners.id(Hexes.id(4, 4, W), top = true)
        assertEquals(3, Corners.neighbours(interior, W, H).size)
    }

    @Test fun `the edge between two corners is a real hex edge, and the same one from either end`() {
        for (corner in allCorners()) {
            for (n in Corners.neighbours(corner, W, H)) {
                val forward = Corners.edgeBetween(corner, n, W, H)!!
                val back = Corners.edgeBetween(n, corner, W, H)!!
                assertEquals(
                    setOf(forward.first, forward.second), setOf(back.first, back.second),
                    "corner $corner<->$n names two different edges"
                )
                assertTrue(
                    forward.second in neighboursOf(forward.first),
                    "corner $corner<->$n names $forward, which is not a hex edge"
                )
            }
        }
    }

    @Test fun `the banks of an edge are the two hexes its endpoints do NOT share`() {
        // What makes a corner-to-corner course a wall: consecutive edges share a corner, and each
        // edge separates its own two banks. If `edgeBetween` returned anything but the two hexes
        // common to both corners, the marked edges would not form a connected line.
        for (corner in allCorners()) {
            for (n in Corners.neighbours(corner, W, H)) {
                val shared = Corners.hexes(corner, W, H)!!.toSet() intersect Corners.hexes(n, W, H)!!.toSet()
                val (a, b) = Corners.edgeBetween(corner, n, W, H)!!
                assertEquals(shared, setOf(a, b), "corner $corner<->$n banks disagree with the shared hexes")
            }
        }
    }

    @Test fun `corners one edge apart are not corners of the same single hex only`() {
        // A sanity check on the direction of the whole fix: stepping corner to corner must move
        // ALONG the boundary between two hexes, never hop across a hex's interior.
        val corner = Corners.id(Hexes.id(4, 4, W), top = true)
        for (n in Corners.neighbours(corner, W, H)) {
            val shared = Corners.hexes(corner, W, H)!!.toSet() intersect Corners.hexes(n, W, H)!!.toSet()
            assertEquals(2, shared.size, "corner $corner and $n share ${shared.size} hexes, not 2")
        }
    }
}
