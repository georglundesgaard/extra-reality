package er.sim

import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/**
 * Traversability is what "walls for armies, not for control" means in code (round-7 spec §1): an
 * impassable terrain splits the map for MOVEMENT while control still spreads across it. These
 * tests pin the split itself, which both MapGen's invariant and Spawn's landmass labelling rest on.
 */
class TraversalTest {
    /** All-plains 10x10 with `wall` painted MOUNTAIN. */
    private fun world(wall: List<Int> = emptyList(), hills: List<Int> = emptyList()): WorldState {
        val s = WorldState.empty(10, 10, 1L)
        for (i in 0 until s.size) s.terrain[i] = Terrain.PLAINS.toByte()
        for (i in wall) s.terrain[i] = Terrain.MOUNTAIN.toByte()
        for (i in hills) s.terrain[i] = Terrain.HILLS.toByte()
        return s
    }

    /** A full-height mountain column at x = 5. */
    private fun wallColumn(): List<Int> = (0 until 10).map { y -> Hexes.id(5, y, 10) }

    /** Mountains impassable — the round-7 default (Task 2), stated here so the split is explicit. */
    private val walls = Tuning(terrainMoveCost = intArrayOf(-1, 1, 2, 2, -1))

    @Test fun `a mountain wall splits the world into two traversable regions`() {
        val labels = Traversal.regions(world(wallColumn()), walls)

        val distinct = labels.filter { it >= 0 }.toSet()
        assertEquals(2, distinct.size, "labels=$distinct")
        assertTrue(labels[Hexes.id(0, 0, 10)] != labels[Hexes.id(9, 0, 10)], "the two sides must differ")
    }

    @Test fun `one hills hex in the wall is a pass, and makes it one region again`() {
        val wall = wallColumn()
        val pass = Hexes.id(5, 4, 10)

        val labels = Traversal.regions(world(wall - pass, listOf(pass)), walls)

        assertEquals(1, labels.filter { it >= 0 }.toSet().size)
        assertEquals(labels[Hexes.id(0, 0, 10)], labels[Hexes.id(9, 0, 10)])
    }

    @Test fun `water is never traversable`() {
        val s = world()
        s.terrain[Hexes.id(3, 3, 10)] = Terrain.WATER.toByte()

        val labels = Traversal.regions(s, walls)

        assertEquals(-1, labels[Hexes.id(3, 3, 10)])
        assertTrue(!Traversal.isTraversable(s, walls, Hexes.id(3, 3, 10)))
    }

    // The whole point of the tuning parameter: the same mountains that wall armies off under the
    // round-7 default are ordinary ground under the old one, and this must follow the tuning
    // rather than hard-coding MOUNTAIN.
    @Test fun `a mountain is traversable when the tuning says it costs something`() {
        val passable = Tuning(terrainMoveCost = intArrayOf(-1, 1, 2, 2, 4))

        val labels = Traversal.regions(world(wallColumn()), passable)

        assertEquals(1, labels.filter { it >= 0 }.toSet().size)
        assertTrue(Traversal.isTraversable(world(wallColumn()), passable, Hexes.id(5, 4, 10)))
    }

    @Test fun `labels are deterministic for the same input`() {
        val a = Traversal.regions(world(wallColumn()), walls)
        val b = Traversal.regions(world(wallColumn()), walls)

        assertContentEquals(a, b)
    }

    @Test fun `sizes counts the hexes in each label`() {
        val labels = Traversal.regions(world(wallColumn()), walls)

        val sizes = Traversal.sizes(labels)

        assertEquals(2, sizes.size)
        // 100 hexes minus the 10-hex wall, split into columns 0..4 and 6..9.
        assertEquals(90, sizes.sum())
        assertEquals(listOf(40, 50), sizes.sorted())
    }
    // --- Round 8 Task 2: rivers are walls for armies ----------------------------------------

    /** A plains 10x10 with a river down the edges between column 4 and column 5. */
    private fun riverWorld(): WorldState {
        val s = WorldState.empty(10, 10, seed = 1L)
        s.terrain.fill(Terrain.PLAINS.toByte())
        for (y in 0 until 10) {
            val left = Hexes.id(4, y, 10)
            val right = Hexes.id(5, y, 10)
            Hexes.setEdge(s, left, right, Hexes.EDGE_RIVER)
        }
        return s
    }

    @Test fun `a river splits a landmass only when the walk is edge-aware`() {
        val s = riverWorld()
        val t = Tuning()

        // Control spreads across a river, so the ordinary labelling must not see it at all.
        assertEquals(1, Traversal.sizes(Traversal.regions(s, t)).size)
        // Armies do not. Odd-r rows stagger, so a single column of edges is not a complete wall on
        // its own — what matters is that the edge-aware walk answers a DIFFERENT question, which a
        // fully walled world shows unambiguously.
        val walled = riverWorld()
        for (y in 0 until 10) {
            val left = Hexes.id(4, y, 10)
            val n = IntArray(6)
            val count = Hexes.neighbors(left, walled.width, walled.height, n)
            for (i in 0 until count) if (Hexes.x(n[i], walled.width) > 4) {
                Hexes.setEdge(walled, left, n[i], Hexes.EDGE_RIVER)
            }
        }
        assertEquals(2, Traversal.sizes(Traversal.regions(walled, t, edgeAware = true)).size)
    }

    @Test fun `one bridge is enough to make it one region again`() {
        val walled = riverWorld()
        val t = Tuning()
        val n = IntArray(6)
        for (y in 0 until 10) {
            val left = Hexes.id(4, y, 10)
            val count = Hexes.neighbors(left, walled.width, walled.height, n)
            for (i in 0 until count) if (Hexes.x(n[i], walled.width) > 4) {
                Hexes.setEdge(walled, left, n[i], Hexes.EDGE_RIVER)
            }
        }
        assertEquals(2, Traversal.sizes(Traversal.regions(walled, t, edgeAware = true)).size)

        Hexes.setEdge(walled, Hexes.id(4, 5, 10), Hexes.id(5, 5, 10), Hexes.EDGE_BRIDGE)

        assertEquals(1, Traversal.sizes(Traversal.regions(walled, t, edgeAware = true)).size)
    }

    /**
     * The same claim against a river the GENERATOR actually draws (issue #699).
     *
     * The two tests above wall a full column of edges by hand — a shape `Rivers.carve` never
     * produced, which is precisely why they stayed green while every generated river was a row of
     * separate gates an army stepped around. A fixture that cannot fail for the real reason is not
     * a regression test, so this one takes a real world at a fixed seed, strips its bridges, and
     * asks whether the rivers alone divide anything.
     */
    @Test fun `a generated river is a wall once its bridges are taken away`() {
        val ridged = Tuning(terrainMoveCost = intArrayOf(-1, 1, 2, 2, -1))
        val (s, rivers) = MapGen.generateWithRivers(1L, 200, 140, ridged)

        // With bridges, the round-7 invariant: armies reach everything control does.
        assertEquals(
            Traversal.sizes(Traversal.regions(s, ridged)).size,
            Traversal.sizes(Traversal.regions(s, ridged, edgeAware = true)).size
        )

        // Without them, the rivers have to actually divide the map — the property the old
        // generator did not have and no test could see.
        for (river in rivers) {
            for ((a, b) in river.edges) Hexes.setEdge(s, a, b, Hexes.EDGE_RIVER)
        }
        assertTrue(
            Traversal.sizes(Traversal.regions(s, ridged, edgeAware = true)).size >
                Traversal.sizes(Traversal.regions(s, ridged)).size,
            "the generated rivers divide nothing once their bridges are removed"
        )
    }

}
