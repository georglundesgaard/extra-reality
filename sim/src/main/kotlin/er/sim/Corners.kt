package er.sim

/**
 * The graph a river runs on: its vertices are the points where three hexes meet (issue #699).
 *
 * Round 8's first cut walked hex to hex and marked the edge each step crossed, so two consecutive
 * river edges were two edges of the SAME hex — opposite ones on a straight run — and never met at
 * a corner. Every edge was an isolated gate: 4,054 of 4,110 unbridged edges had a two-step
 * walk-around, and the rivers stopped nobody. A river that is a wall has to run ALONG edges, corner
 * to corner, with a bank on either side, and this is the graph that makes that walk expressible.
 *
 * **Identity.** Every geometric corner is the TOP of exactly one hex or the BOTTOM of exactly one
 * hex — never both, never two of either — so a corner is `hex * 2 + t`. Two per hex, no
 * de-duplication pass, no canonical form to get wrong. (The top vertex of a hex is shared with its
 * NW and NE neighbours, neither of which sits above it, so no hex has it as a bottom; the mirror
 * argument covers the bottom.) `CornersTest` asserts it by collecting every corner as its set of
 * three hexes and failing on any collision.
 *
 * **Derived, not tabulated.** The neighbours and the banks are computed from [Hexes.neighbors]
 * rather than from hand-written corner tables. The odd-r stagger makes those tables easy to get
 * subtly wrong in two of six directions — the class of bug #676's review caught in the client's
 * edge mirror — and there is nothing here that needs the speed.
 */
object Corners {
    /** The corner id for a hex's top (`top = true`) or bottom vertex. */
    fun id(hex: Int, top: Boolean): Int = hex * 2 + if (top) 0 else 1

    /** The hex whose top or bottom this corner is. */
    fun hexOf(corner: Int): Int = corner / 2

    /** Whether this is the top vertex of [hexOf] rather than its bottom. */
    fun isTop(corner: Int): Boolean = corner % 2 == 0

    /**
     * The three hexes meeting at `corner`, or null when the corner runs off the map.
     *
     * A point where fewer than three hexes meet is on the map's rim and is not a corner a river may
     * stand on: a course through it would have a bank that does not exist.
     */
    fun hexes(corner: Int, width: Int, height: Int): IntArray? {
        val hex = hexOf(corner)
        if (hex < 0 || hex >= width * height) return null
        val buf = IntArray(6)
        val n = Hexes.neighbors(hex, width, height, buf)
        // Top: shared with NW and NE. Bottom: shared with SE and SW. Directions are Hexes' own
        // order — W, E, NW, NE, SW, SE — and `neighbors` drops the ones off the map, so the pair is
        // looked up by direction rather than by index.
        val (dirA, dirB) = if (isTop(corner)) 2 to 3 else 5 to 4
        var a = -1
        var b = -1
        for (i in 0 until n) {
            when (Hexes.direction(hex, buf[i], width, height)) {
                dirA -> a = buf[i]
                dirB -> b = buf[i]
            }
        }
        if (a < 0 || b < 0) return null
        return intArrayOf(hex, a, b)
    }

    /**
     * The corners one edge away — up to three, since three edges meet at a corner.
     *
     * Each incident edge is a pair of this corner's own hexes that are neighbours; its far endpoint
     * is the corner those two share with a THIRD hex, which is the other corner both of them own.
     * Corners whose third hex is off the map are dropped, so a walk never steps onto the rim.
     */
    fun neighbours(corner: Int, width: Int, height: Int): List<Int> {
        val mine = hexes(corner, width, height) ?: return emptyList()
        val out = ArrayList<Int>(3)
        for (i in mine.indices) {
            for (j in i + 1 until mine.size) {
                val far = otherCornerOf(mine[i], mine[j], corner, width, height) ?: continue
                out += far
            }
        }
        return out
    }

    /**
     * The two hexes an edge of the corner graph separates — the ones both corners own.
     *
     * These are the river's banks, and the pair [Hexes.setEdge] takes. Null when the two corners
     * are not one edge apart, which is the honest answer for a caller that asked about a hop.
     */
    fun edgeBetween(c1: Int, c2: Int, width: Int, height: Int): Pair<Int, Int>? {
        val a = hexes(c1, width, height) ?: return null
        val b = hexes(c2, width, height) ?: return null
        val shared = a.filter { it in b }
        if (shared.size != 2) return null
        return shared[0] to shared[1]
    }

    /**
     * The far endpoint of edge `a`–`b`, given the near one.
     *
     * Two neighbouring hexes share exactly two corners, one at each end of the edge between them,
     * and each of those corners is completed by a THIRD hex — one on either side of the edge. So
     * the far endpoint is found through the common neighbours of `a` and `b`, not among `a`'s and
     * `b`'s own corner ids: the far corner of the edge between two side-by-side hexes belongs to
     * the hex beyond them, and looking only at the two banks finds two neighbours where there are
     * three.
     *
     * Null when `a` and `b` do not touch, or when the far end runs off the map.
     */
    private fun otherCornerOf(a: Int, b: Int, near: Int, width: Int, height: Int): Int? {
        val bufA = IntArray(6)
        val bufB = IntArray(6)
        val na = Hexes.neighbors(a, width, height, bufA)
        val nb = Hexes.neighbors(b, width, height, bufB)
        if (b !in bufA.take(na)) return null
        for (i in 0 until na) {
            val third = bufA[i]
            if (third == b || third !in bufB.take(nb)) continue
            val corner = cornerOf(a, b, third, width, height) ?: continue
            if (corner != near) return corner
        }
        return null
    }

    /** The canonical id of the corner where `a`, `b` and `c` meet, or null when they do not. */
    private fun cornerOf(a: Int, b: Int, c: Int, width: Int, height: Int): Int? {
        for (hex in intArrayOf(a, b, c)) {
            for (top in booleanArrayOf(true, false)) {
                val candidate = id(hex, top)
                val hs = hexes(candidate, width, height) ?: continue
                if (a in hs && b in hs && c in hs) return candidate
            }
        }
        return null
    }
}
