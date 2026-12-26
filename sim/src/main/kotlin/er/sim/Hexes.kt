package er.sim

/** Pointy-top hexes, odd-r offset coordinates. All neighbor math lives here. */
object Hexes {
    fun id(x: Int, y: Int, width: Int): Int = y * width + x
    fun x(id: Int, width: Int): Int = id % width
    fun y(id: Int, width: Int): Int = id / width

    // dx per direction, for even rows and odd rows: W, E, NW, NE, SW, SE
    private val EVEN_DX = intArrayOf(-1, 1, -1, 0, -1, 0)
    private val ODD_DX = intArrayOf(-1, 1, 0, 1, 0, 1)
    private val DY = intArrayOf(0, 0, -1, -1, 1, 1)

    fun neighbors(id: Int, width: Int, height: Int, out: IntArray): Int {
        val x = x(id, width); val y = y(id, width)
        val dxs = if (y % 2 == 0) EVEN_DX else ODD_DX
        var n = 0
        for (d in 0 until 6) {
            val nx = x + dxs[d]; val ny = y + DY[d]
            if (nx in 0 until width && ny in 0 until height) out[n++] = id(nx, ny, width)
        }
        return n
    }

    // --- The edge plane (round-8 spec §3) -------------------------------------------------
    //
    // A river runs along the BOUNDARY between two hexes, not inside one, so its state hangs off
    // the shared edge. Storing it on both hexes would mean two copies of one fact and a way for
    // them to disagree, so each hex OWNS three of its six edges — E, SW, SE — and borrows the
    // other three from the neighbour that owns them. Two bits per owned edge fit one byte per hex.

    const val EDGE_NONE = 0
    const val EDGE_RIVER = 1
    const val EDGE_BRIDGE = 2

    /** Bit offset within `edges[hex]` for each direction this hex owns; -1 for the borrowed three. */
    private val OWNED_SHIFT = intArrayOf(-1, 0, -1, -1, 2, 4)

    /** The direction that points back: W<->E, NW<->SE, NE<->SW. */
    private val OPPOSITE = intArrayOf(1, 0, 5, 4, 3, 2)

    /** Direction index (W=0, E=1, NW=2, NE=3, SW=4, SE=5) from `a` to `b`, or -1 if not neighbours. */
    fun direction(a: Int, b: Int, width: Int, height: Int): Int {
        val x = x(a, width); val y = y(a, width)
        val dxs = if (y % 2 == 0) EVEN_DX else ODD_DX
        for (d in 0 until 6) {
            val nx = x + dxs[d]; val ny = y + DY[d]
            if (nx in 0 until width && ny in 0 until height && id(nx, ny, width) == b) return d
        }
        return -1
    }

    /** The state of the edge `a` and `b` share, or [EDGE_NONE] when they are not neighbours. */
    fun edgeBetween(s: WorldState, a: Int, b: Int): Int {
        val (hex, shift) = ownerSlot(s, a, b) ?: return EDGE_NONE
        return (s.edges[hex].toInt() shr shift) and 0b11
    }

    /** Sets the state of the edge `a` and `b` share. Throws when they are not neighbours. */
    fun setEdge(s: WorldState, a: Int, b: Int, state: Int) {
        val slot = ownerSlot(s, a, b)
        require(slot != null) { "hexes $a and $b are not neighbours" }
        val (hex, shift) = slot
        val cleared = s.edges[hex].toInt() and (0b11 shl shift).inv()
        s.edges[hex] = (cleared or ((state and 0b11) shl shift)).toByte()
    }

    /** Which hex stores the a/b edge and at which bit offset, or null when they do not touch. */
    private fun ownerSlot(s: WorldState, a: Int, b: Int): Pair<Int, Int>? {
        val d = direction(a, b, s.width, s.height)
        if (d < 0) return null
        // `a` owns E, SW and SE outright; for the other three the edge is the NEIGHBOUR's, filed
        // under the direction pointing back the other way.
        return if (OWNED_SHIFT[d] >= 0) a to OWNED_SHIFT[d] else b to OWNED_SHIFT[OPPOSITE[d]]
    }

    private fun cubeQ(x: Int, y: Int): Int = x - (y - (y and 1)) / 2

    fun distance(a: Int, b: Int, width: Int): Int {
        val aq = cubeQ(x(a, width), y(a, width)); val ar = y(a, width)
        val bq = cubeQ(x(b, width), y(b, width)); val br = y(b, width)
        val dq = aq - bq; val dr = ar - br
        return (kotlin.math.abs(dq) + kotlin.math.abs(dr) + kotlin.math.abs(dq + dr)) / 2
    }
}
