package er.sim

import java.util.SplittableRandom

/**
 * Rivers on hex edges, and the bridges that keep the map one country (round-8 spec §3).
 *
 * A river is a wall for armies and nothing else: emission, supply, fronts and battles never ask
 * about edges, and neither does anything here beyond the terrain it flows over. What a river has
 * to be, therefore, is a shape a player can plan around — it runs downhill to somewhere, it never
 * runs through a range, it is long enough to matter, and it can always be crossed *somewhere*.
 *
 * Its own object rather than more of MapGen because it is the second pass with a real algorithm
 * in it (after the ridges) and because the invariant at the end reads the map back through
 * [Traversal] — a dependency MapGen's noise layer has no business acquiring.
 */
object Rivers {
    /**
     * A river as the edges it runs along, in order, each named by the two hexes it separates —
     * its banks. Consecutive edges share a CORNER (issue #699), which is what makes the course a
     * wall rather than a row of separate gates.
     *
     * The ending is recorded at draw time because it cannot be recovered afterwards: by the time
     * [carve] returns, this river's own edges are set, so "the last edge is a river edge" is true
     * of every river ever drawn — which is exactly how 63% of rivers came to end inland under a
     * green test (PR #672 review). [joinsRiver] is the state of that edge BEFORE this river was
     * drawn.
     */
    class River(val edges: List<Pair<Int, Int>>, val endsAtWater: Boolean, val joinsRiver: Boolean)

    /** Where a course stopped. Anything but [End.DEAD_END] is a river; a dead end is discarded. */
    private enum class End { WATER, CONFLUENCE, DEAD_END }

    /** One walk's result: the edges it ran along, in order, and why it stopped. */
    private class Course(val edges: List<Pair<Int, Int>>, val end: End)

    /** Sources and downhill tie-breaks; distinct from every other channel's salt. */
    private const val RIVER_SALT = 2654435769L

    /**
     * How many times one river re-draws its source before the map is accepted as having no room.
     *
     * 40, not 20: rejecting dead ends means more courses are thrown away, and on the three
     * full-size seeds 20 attempts left 2, 0 and 1 rivers undrawn. A redraw is one walk, so the cost
     * of the headroom is nothing beside the cost of a map short of the density it tuned for.
     *
     * It stays 40 after the corner rewrite (#699) even though that walk fails far more often per
     * attempt: the backtracking in [flow] recovers those courses rather than more attempts doing
     * it. Measured — 120 attempts and 40 produce the identical batch, every world on target.
     */
    private const val SOURCE_ATTEMPTS = 40

    /** Longest course, as a multiple of `riverMinLength` — see the ceiling at the end of [flow]. */
    private const val MAX_COURSE_MULTIPLE = 8

    /** Node expansions a single course may spend backtracking, as a multiple of its edge ceiling. */
    private const val BACKTRACK_BUDGET = 40


    /**
     * Draws the map's rivers into `s.edges` and returns them.
     *
     * `elevations` is MapGen's own field, passed in rather than recomputed: two noise walks over
     * one seed that disagreed by a rounding step would put a river somewhere the terrain bands
     * never suggested.
     */
    fun carve(s: WorldState, seed: Long, t: Tuning, elevations: DoubleArray): List<River> {
        val land = (0 until s.size).count { s.terrain[it].toInt() != Terrain.WATER }
        val wanted = land * t.riversPer10kLand / 10_000
        if (wanted <= 0) return emptyList()

        // Sources are CORNERS now (issue #699), not hexes: the walk runs along edges corner to
        // corner, so it has to start where three hexes meet. Same rule as before otherwise — high
        // ground beside higher ground, top quintile by height, which is where water starts on a map
        // whose bands put the height there.
        val neighbors = IntArray(6)
        val candidates = ArrayList<Int>()
        for (hex in 0 until s.size) {
            for (top in booleanArrayOf(true, false)) {
                val corner = Corners.id(hex, top)
                val at = Corners.hexes(corner, s.width, s.height) ?: continue
                if (at.any { s.terrain[it].toInt() == Terrain.WATER || s.terrain[it].toInt() == Terrain.MOUNTAIN }) continue
                val beside = at.any { h ->
                    val n = Hexes.neighbors(h, s.width, s.height, neighbors)
                    (0 until n).any {
                        val nt = s.terrain[neighbors[it]].toInt()
                        nt == Terrain.HILLS || nt == Terrain.MOUNTAIN
                    }
                }
                if (beside) candidates += corner
            }
        }
        if (candidates.isEmpty()) return emptyList()
        candidates.sortByDescending { cornerHeight(s, elevations, it) }
        val sources = candidates.take(maxOf(1, candidates.size / 5))
        val toWater = waterDistance(s)

        val rivers = ArrayList<River>(wanted)
        for (i in 0 until wanted) {
            val rng = SplittableRandom(seed xor RIVER_SALT xor i.toLong())
            var drawn: River? = null
            for (attempt in 0 until SOURCE_ATTEMPTS) {
                val course = flow(s, t, elevations, toWater, sources[rng.nextInt(sources.size)], rng)
                // Two ways to be no river at all, and both redraw rather than keep what they got.
                // Short of riverMinLength it is a stream, not a border: nobody plans around it and
                // it would still cost an army a detour. And a course that ran out of map without
                // reaching water or an older river is a wall with nothing at the end of it — spec
                // §3 requires every river to end somewhere, and a "mouth bridge" on an inland edge
                // means nothing (PR #672 review).
                if (course.end == End.DEAD_END) continue
                if (course.edges.size >= t.riverMinLength) {
                    drawn = River(course.edges, course.end == End.WATER, course.end == End.CONFLUENCE)
                    break
                }
            }
            val river = drawn ?: continue
            for ((a, b) in river.edges) Hexes.setEdge(s, a, b, Hexes.EDGE_RIVER)
            bridge(s, t, river)
            rivers += river
        }

        connectivity(s, t)
        return rivers
    }

    /**
     * One river's course: downhill along the CORNER graph from `source`, edge by edge, until it
     * meets the sea or an older river (issue #699).
     *
     * The old walk stepped hex to hex and marked the edge it crossed, which made consecutive river
     * edges two edges of one hex — never touching, each an isolated gate an army walked around.
     * Stepping corner to corner instead marks the edge BETWEEN the two corners, so every pair of
     * consecutive edges shares the corner they met at and the course is a connected line with a
     * bank either side.
     *
     * **It backtracks**, which the hex walk did not need to. A corner has three edges, one of which
     * is the way in, so a course has two candidates at each step against a hex walk's five — and it
     * boxes itself in constantly: on the three full-size seeds a greedy corner walk dead-ended 518,
     * 345 and 626 times a map and left 9, 10 and 16 rivers undrawn. Backing up one corner and
     * trying the next-best neighbour turns almost all of those into courses, and costs nothing a
     * map generator notices.
     *
     * Preference order at each corner is the old rule exactly: downhill first, lowest first; then
     * the spill — the rim nearest the sea, height breaking ties — for the basins that have no
     * downhill at all. Never along a mountain, since the ranges are the other wall and a river
     * beside one would double it. Ties break on the seeded rng, so two runs draw the same course.
     */
    private fun flow(
        s: WorldState,
        t: Tuning,
        elevations: DoubleArray,
        toWater: IntArray,
        source: Int,
        rng: SplittableRandom,
    ): Course {
        val maxEdges = t.riverMinLength * MAX_COURSE_MULTIPLE
        val edges = ArrayList<Pair<Int, Int>>()
        val path = ArrayList<Int>()          // corners, the current course
        val onPath = HashSet<Int>()
        val choices = ArrayList<List<Int>>() // candidates left at each corner, in preference order
        val taken = ArrayList<Int>()         // how many of them each corner has already tried

        path += source
        onPath += source
        choices += candidatesAt(s, t, elevations, toWater, source, onPath, rng)
        taken += 0

        var expansions = 0
        while (path.isNotEmpty()) {
            if (expansions++ > maxEdges * BACKTRACK_BUDGET) break
            val depth = path.size - 1
            val current = path[depth]
            val options = choices[depth]

            if (taken[depth] >= options.size || edges.size >= maxEdges) {
                // Out of options here (or out of rope): drop this corner and let the one behind it
                // try its next choice.
                path.removeAt(depth)
                onPath -= current
                choices.removeAt(depth)
                taken.removeAt(depth)
                if (edges.isNotEmpty()) edges.removeAt(edges.size - 1)
                continue
            }

            val next = options[taken[depth]]
            taken[depth] = taken[depth] + 1
            if (next in onPath) continue
            val bank = Corners.edgeBetween(current, next, s.width, s.height) ?: continue

            // An edge already carrying water is an older river: the walk joins it and stops rather
            // than running along it, which is what a confluence is.
            if (Hexes.edgeBetween(s, bank.first, bank.second) != Hexes.EDGE_NONE) {
                if (edges.size >= t.riverMinLength) {
                    // Always a confluence, even where the corner also touches the sea: the ending
                    // recorded has to be one the MAP bears out, and what is certain here is that
                    // this last edge belongs to an older river. Calling it a mouth on the strength
                    // of the corner claimed water for an edge that had no water bank at all.
                    return Course(edges + bank, End.CONFLUENCE)
                }
                continue
            }

            edges += bank
            // The sea is the mouth: the course has arrived. One more edge to put the river ON the
            // coastline — a corner touches three hexes but an edge only uses two, so stopping at the
            // corner could leave the last edge with no water bank at all and the river ending a hex
            // short of the sea it reached, which is a mouth the map cannot bear out.
            //
            // No completable coastal edge means this is not an ending after all: the step is undone
            // and the search goes on, rather than a course being called a mouth on dry land.
            if (isMouth(s, next)) {
                val coast = coastEdgeAt(s, next)
                if (coast != null) {
                    // An occupied coastal edge is another river's own mouth, so the two meet at the
                    // sea: a confluence, and the honest label for a last edge that is theirs.
                    val joined = Hexes.edgeBetween(s, coast.first, coast.second) != Hexes.EDGE_NONE
                    return Course(edges + coast, if (joined) End.CONFLUENCE else End.WATER)
                }
                edges.removeAt(edges.size - 1)
                continue
            }

            path += next
            onPath += next
            choices += candidatesAt(s, t, elevations, toWater, next, onPath, rng)
            taken += 0
        }
        // Nowhere left to go, or out of rope. Discarded rather than trimmed to length: a trimmed
        // course ends nowhere by construction, and a river has to end at the sea or another river.
        return Course(emptyList(), End.DEAD_END)
    }

    /**
     * Where a course may step from `corner`, best first: downhill by height, then the spill.
     *
     * The spill is ordered by distance to the sea rather than by height — a rim picked on height
     * alone sends the course into whichever basin is next door, which blew the course ceiling
     * hundreds of times a seed on the full-size maps (PR #672 review). Height breaks the tie among
     * rims equally far from water.
     */
    private fun candidatesAt(
        s: WorldState,
        t: Tuning,
        elevations: DoubleArray,
        toWater: IntArray,
        corner: Int,
        onPath: Set<Int>,
        rng: SplittableRandom,
    ): List<Int> {
        val here = cornerHeight(s, elevations, corner)
        val downhill = ArrayList<Int>()
        val spill = ArrayList<Int>()
        for (nb in Corners.neighbours(corner, s.width, s.height)) {
            if (nb in onPath) continue
            val bank = Corners.edgeBetween(corner, nb, s.width, s.height) ?: continue
            if (s.terrain[bank.first].toInt() == Terrain.MOUNTAIN) continue
            if (s.terrain[bank.second].toInt() == Terrain.MOUNTAIN) continue
            if (cornerHeight(s, elevations, nb) <= here) downhill += nb else spill += nb
        }
        val jitter = rng.nextBoolean()
        downhill.sortWith(compareBy({ cornerHeight(s, elevations, it) }, { if (jitter) it else -it }))
        spill.sortWith(
            compareBy({ cornerWaterDistance(toWater, s, it) }, { cornerHeight(s, elevations, it) }, { if (jitter) it else -it })
        )
        return downhill + spill
    }

    /**
     * The edge at `corner` with a water bank — the coastline the river ends on, or null when the
     * corner is not on the coast after all. Deterministic: the lowest bank pair wins, so two runs
     * finish the same river the same way.
     *
     * An edge that already carries a river is a candidate too: that is another river's own mouth,
     * and two rivers meeting at the sea is a confluence rather than a reason to refuse the ending.
     */
    private fun coastEdgeAt(s: WorldState, corner: Int): Pair<Int, Int>? {
        var best: Pair<Int, Int>? = null
        for (nb in Corners.neighbours(corner, s.width, s.height)) {
            val bank = Corners.edgeBetween(corner, nb, s.width, s.height) ?: continue
            val wet = s.terrain[bank.first].toInt() == Terrain.WATER || s.terrain[bank.second].toInt() == Terrain.WATER
            if (!wet) continue
            val key = minOf(bank.first, bank.second) * s.size + maxOf(bank.first, bank.second)
            val bestKey = best?.let { minOf(it.first, it.second) * s.size + maxOf(it.first, it.second) }
            if (bestKey == null || key < bestKey) best = bank
        }
        return best
    }

    /** A corner the sea reaches — where a river ends. */
    private fun isMouth(s: WorldState, corner: Int): Boolean {
        val at = Corners.hexes(corner, s.width, s.height) ?: return false
        return at.any { s.terrain[it].toInt() == Terrain.WATER }
    }

    /**
     * How high a corner stands: the mean elevation of the land that meets there.
     *
     * Water is left out of the mean rather than dragging it down — a coastal corner is not lower
     * ground, it is the end of the course, and [isMouth] is what says so.
     */
    private fun cornerHeight(s: WorldState, elevations: DoubleArray, corner: Int): Double {
        val at = Corners.hexes(corner, s.width, s.height) ?: return Double.MAX_VALUE
        var sum = 0.0
        var n = 0
        for (hex in at) {
            if (s.terrain[hex].toInt() == Terrain.WATER) continue
            sum += elevations[hex]
            n++
        }
        return if (n == 0) Double.MAX_VALUE else sum / n
    }

    /** A corner's distance to the sea: the nearest of its hexes'. */
    private fun cornerWaterDistance(toWater: IntArray, s: WorldState, corner: Int): Int {
        val at = Corners.hexes(corner, s.width, s.height) ?: return Int.MAX_VALUE
        var best = Int.MAX_VALUE
        for (hex in at) best = minOf(best, toWater[hex])
        return best
    }

    /** A bridge every `bridgeSpacing` edges, and always at the last edge an army could walk. */
    private fun bridge(s: WorldState, t: Tuning, river: River) {
        val edges = river.edges.size
        var i = t.bridgeSpacing - 1
        while (i < edges) {
            Hexes.setEdge(s, river.edges[i].first, river.edges[i].second, Hexes.EDGE_BRIDGE)
            i += t.bridgeSpacing
        }
        // The last LAND-land edge, not the mouth (issue #744, from #701's review). The mouth edge
        // is land-water, and water is impassable on both sides of the movement rule, so a bridge
        // there is a door into the sea: it satisfied the spacing window while leaving up to
        // `bridgeSpacing - 1` real edges before the coast with no crossing, and a march along the
        // shore had to go all the way back up the river to get across.
        //
        // The mouth edge keeps its mark as well. It costs nothing — nobody can walk it either way
        // — and dropping it would change what `every stretch of river has a bridge` measures at
        // the one end of the course where the spacing window is already satisfied by this line.
        val lastLand = river.edges.indexOfLast { (a, b) ->
            s.terrain[a].toInt() != Terrain.WATER && s.terrain[b].toInt() != Terrain.WATER
        }
        if (lastLand >= 0) {
            Hexes.setEdge(s, river.edges[lastLand].first, river.edges[lastLand].second, Hexes.EDGE_BRIDGE)
        }
        Hexes.setEdge(s, river.edges[edges - 1].first, river.edges[edges - 1].second, Hexes.EDGE_BRIDGE)
    }

    /**
     * The round-7 invariant, re-run with round 8's rule: every landmass an army could walk before
     * the rivers must still be walkable after them.
     *
     * A river that cut a landmass in two would take a game away from whoever spawned on the wrong
     * side, exactly as an unbroken range would (#394). Each pass bridges ONE river edge on the
     * boundary of a stranded region — the first one found in hex order, so the result is a pure
     * function of the map — and re-labels; bounded, because every bridge strictly reduces the
     * number of regions.
     *
     * The plan asks for "the crossing with the fewest hexes to the largest region", and this takes
     * the first boundary edge in hex order instead (review on PR #672). The two differ only in
     * WHICH of a stranded region's crossings gets the door, never in whether it gets one, and the
     * batch needs 0–2 of these per world — so the plan's heuristic would buy a marginally
     * better-placed bridge for a search over every boundary edge. Deliberate, and stated here
     * rather than left for a reader to spot as a deviation.
     */
    private fun connectivity(s: WorldState, t: Tuning) {
        val neighbors = IntArray(6)
        for (pass in 0 until s.size) {
            val dry = Traversal.regions(s, t)
            val wet = Traversal.regions(s, t, edgeAware = true)
            if (Traversal.sizes(dry).size == Traversal.sizes(wet).size) return

            // The stranded regions are the ones the dry walk merges: for each dry landmass, every
            // wet label but its largest is cut off by water it should be able to cross.
            val largestWetOf = HashMap<Int, Int>()
            val wetSizes = Traversal.sizes(wet)
            for (hex in 0 until s.size) {
                if (dry[hex] < 0) continue
                val best = largestWetOf[dry[hex]]
                if (best == null || wetSizes[wet[hex]] > wetSizes[best]) largestWetOf[dry[hex]] = wet[hex]
            }

            var bridged = false
            for (hex in 0 until s.size) {
                if (wet[hex] < 0 || wet[hex] == largestWetOf[dry[hex]]) continue
                val n = Hexes.neighbors(hex, s.width, s.height, neighbors)
                for (i in 0 until n) {
                    val nb = neighbors[i]
                    if (wet[nb] != largestWetOf[dry[hex]]) continue
                    if (Hexes.edgeBetween(s, hex, nb) != Hexes.EDGE_RIVER) continue
                    Hexes.setEdge(s, hex, nb, Hexes.EDGE_BRIDGE)
                    bridged = true
                    break
                }
                if (bridged) break
            }
            // Nothing left to bridge means the split is not a river's doing — the dry walk would
            // have to disagree for another reason, which it cannot. Stop rather than spin.
            if (!bridged) return
        }
    }
    /**
     * Hop distance from every hex to the nearest water, over land a river could actually follow.
     *
     * Multi-source BFS from the sea, skipping mountains — a course may not cross a range, so a
     * distance measured through one would point rivers into the ridges. Hexes with no mountain-free
     * route to water keep [Int.MAX_VALUE], which makes them the last rim any spill picks.
     *
     * Used only to aim the lake spill in [flow]; the downhill walk itself is elevation's business.
     */
    private fun waterDistance(s: WorldState): IntArray {
        val dist = IntArray(s.size) { Int.MAX_VALUE }
        val queue = IntArray(s.size)
        var head = 0
        var tail = 0
        for (hex in 0 until s.size) {
            if (s.terrain[hex].toInt() != Terrain.WATER) continue
            dist[hex] = 0
            queue[tail++] = hex
        }
        val neighbors = IntArray(6)
        while (head < tail) {
            val hex = queue[head++]
            val n = Hexes.neighbors(hex, s.width, s.height, neighbors)
            for (i in 0 until n) {
                val nb = neighbors[i]
                if (dist[nb] != Int.MAX_VALUE) continue
                if (s.terrain[nb].toInt() == Terrain.MOUNTAIN) continue
                dist[nb] = dist[hex] + 1
                queue[tail++] = nb
            }
        }
        return dist
    }
}
