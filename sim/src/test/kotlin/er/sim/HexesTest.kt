package er.sim

import kotlin.test.Test
import kotlin.test.assertEquals

class HexesTest {
    private val w = 10; private val h = 8

    @Test fun `id packing roundtrips`() {
        val id = Hexes.id(7, 3, w)
        assertEquals(37, id)
        assertEquals(7, Hexes.x(id, w))
        assertEquals(3, Hexes.y(id, w))
    }

    @Test fun `interior hex has 6 neighbors, even and odd rows differ`() {
        val out = IntArray(6)
        // even row y=2: NW/NE use x-1,x
        val nEven = Hexes.neighbors(Hexes.id(4, 2, w), w, h, out)
        assertEquals(6, nEven)
        val even = out.take(6).toSet()
        assertEquals(setOf(
            Hexes.id(3, 2, w), Hexes.id(5, 2, w),   // W, E
            Hexes.id(3, 1, w), Hexes.id(4, 1, w),   // NW, NE
            Hexes.id(3, 3, w), Hexes.id(4, 3, w),   // SW, SE
        ), even)
        // odd row y=3: NW/NE use x,x+1
        Hexes.neighbors(Hexes.id(4, 3, w), w, h, out)
        val odd = out.take(6).toSet()
        assertEquals(setOf(
            Hexes.id(3, 3, w), Hexes.id(5, 3, w),
            Hexes.id(4, 2, w), Hexes.id(5, 2, w),
            Hexes.id(4, 4, w), Hexes.id(5, 4, w),
        ), odd)
    }

    @Test fun `corner hex clips out-of-bounds neighbors`() {
        val out = IntArray(6)
        val n = Hexes.neighbors(Hexes.id(0, 0, w), w, h, out)
        assertEquals(2, n) // E and SE only (even row 0: SW=x-1 is off-grid)
    }

    @Test fun `distance is symmetric and matches known values`() {
        val a = Hexes.id(2, 2, w); val b = Hexes.id(5, 5, w)
        assertEquals(Hexes.distance(b, a, w), Hexes.distance(a, b, w))
        assertEquals(0, Hexes.distance(a, a, w))
        assertEquals(1, Hexes.distance(Hexes.id(4, 2, w), Hexes.id(5, 2, w), w))
        assertEquals(5, Hexes.distance(a, b, w))
    }

    @Test fun `distance matches BFS neighbor-step count`() {
        // BFS to compute shortest path lengths; verify they match cube distance
        fun bfsDistance(start: Int, target: Int, width: Int, height: Int): Int {
            if (start == target) return 0
            val visited = mutableSetOf(start)
            val queue = mutableListOf(start to 0)
            var idx = 0
            while (idx < queue.size) {
                val (current, dist) = queue[idx++]
                val neighbors = IntArray(6)
                val count = Hexes.neighbors(current, width, height, neighbors)
                for (i in 0 until count) {
                    val neighbor = neighbors[i]
                    if (neighbor == target) return dist + 1
                    if (neighbor !in visited) {
                        visited.add(neighbor)
                        queue.add(neighbor to dist + 1)
                    }
                }
            }
            return -1 // unreachable
        }

        // Test several pairs to ensure distance formula is consistent with neighbors
        data class Pair(val from: Int, val to: Int)
        listOf(
            Pair(Hexes.id(2, 2, w), Hexes.id(5, 5, w)),      // 5 steps
            Pair(Hexes.id(0, 0, w), Hexes.id(9, 7, w)),      // corner to corner
            Pair(Hexes.id(4, 2, w), Hexes.id(5, 2, w))       // adjacent: 1 step
        ).forEach { (from, to) ->
            val bfsLen = bfsDistance(from, to, w, h)
            val cubeDist = Hexes.distance(from, to, w)
            assertEquals(bfsLen, cubeDist, "BFS ($from→$to) = $bfsLen but distance() = $cubeDist")
        }
    }
}
