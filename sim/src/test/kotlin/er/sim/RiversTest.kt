package er.sim

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/**
 * Round-8 spec §3 *Generation*. A river is a wall for armies, not for control — so what has to be
 * true of one is: it runs downhill to somewhere (water, or another river), it never crosses a
 * range, it is long enough to matter, and it can always be crossed somewhere.
 *
 * Asserted over the round-7 seed batch rather than one map, because a generator that happens to
 * please seed 42 is not a generator.
 */
class RiversTest {
    /** Round-7/8 tuning: mountains impassable, so "never crosses a range" is a real constraint. */
    private val ridged = Tuning(terrainMoveCost = intArrayOf(-1, 1, 2, 2, -1))

    private fun worlds(): List<Triple<Long, Int, Int>> =
        (1L..20L).map { Triple(it, 200, 140) } + listOf(1337L, 20260907L, 42L).map { Triple(it, 500, 350) }

    private fun touchesWater(s: WorldState, hex: Int, out: IntArray): Boolean {
        if (s.terrain[hex].toInt() == Terrain.WATER) return true
        val n = Hexes.neighbors(hex, s.width, s.height, out)
        for (i in 0 until n) if (s.terrain[out[i]].toInt() == Terrain.WATER) return true
        return false
    }

    @Test fun `rivers are drawn at the tuned density, or as many as the map has sources for`() {
        for ((seed, w, h) in worlds()) {
            val (s, rivers) = MapGen.generateWithRivers(seed, w, h, ridged)
            val land = (0 until s.size).count { s.terrain[it].toInt() != Terrain.WATER }
            val want = land * ridged.riversPer10kLand / 10_000
            // Tightened after the dead-end fix (review on PR #672). It used to allow a shortfall of
            // one at 500x350 and any shortfall below it — but the counts that met it were counting
            // rivers that ended inland. With those rejected and SOURCE_ATTEMPTS raised to cover the
            // extra redraws, all 23 worlds in this batch hit `want` exactly, so that is what is
            // asserted at full size; smaller maps keep a one-river tolerance, the shape Georg
            // accepted for cities on #660.
            assertTrue(rivers.size <= want, "seed $seed ${w}x$h: ${rivers.size} rivers exceeds the target $want")
            if (w >= 500) {
                assertEquals(want, rivers.size, "seed $seed ${w}x$h: ${rivers.size} rivers of $want on a full-size map")
            } else {
                assertTrue(
                    rivers.size >= want - 1,
                    "seed $seed ${w}x$h: only ${rivers.size} rivers of $want"
                )
            }
        }
    }

    /** One river's edges as unordered hex pairs, for asking whether ANOTHER river owns one. */
    private fun edgesOf(river: Rivers.River): Set<Pair<Int, Int>> =
        river.edges.map { (a, b) -> minOf(a, b) to maxOf(a, b) }.toSet()

    @Test fun `every river reaches water or joins another, and none is a stub`() {
        // This assertion used to be vacuous, and 63% of rivers ended inland underneath it (PR #672
        // review): `joined` read `edgeBetween(second-to-last, last)` — the river's OWN final edge,
        // which carve had just set — so it was `true` for every river ever drawn and the whole
        // condition read `touchesWater || true`. The mutation that proves the difference is
        // forbidding `flow` from ever stepping onto water: no river can then have a mouth, and the
        // old assertion stayed green.
        //
        // So the ending is computed here from the MAP and from the OTHER rivers, never from the
        // edge this river drew and never from anything the generator reports about itself.
        val out = IntArray(6)
        for ((seed, w, h) in worlds()) {
            val (s, rivers) = MapGen.generateWithRivers(seed, w, h, ridged)
            val edgesByRiver = rivers.map { edgesOf(it) }
            for ((i, river) in rivers.withIndex()) {
                assertTrue(
                    river.edges.size >= ridged.riverMinLength,
                    "seed $seed: a river of ${river.edges.size} edges is shorter than ${ridged.riverMinLength}"
                )
                // The mouth is the bank the course arrived AT: the last edge's water side, if it
                // has one. A corner walk ends alongside the sea rather than standing in it.
                val lastEdge = river.edges.last()
                val last = if (s.terrain[lastEdge.second].toInt() == Terrain.WATER) lastEdge.second else lastEdge.first
                val mouth = s.terrain[lastEdge.first].toInt() == Terrain.WATER ||
                    s.terrain[lastEdge.second].toInt() == Terrain.WATER
                val finalEdge = minOf(lastEdge.first, lastEdge.second) to maxOf(lastEdge.first, lastEdge.second)
                val joined = edgesByRiver.withIndex().any { (j, edges) -> j != i && finalEdge in edges }
                assertTrue(
                    mouth || joined,
                    "seed $seed: a river ends inland at $last without meeting water or another river"
                )
                // And the generator's own account of the ending has to be true of the map, or the
                // counts it reports are decoration. Stated as implications rather than equalities:
                // a course can arrive at an older river's LAST edge, which runs into the sea, so
                // both facts hold at once and which label it takes is the generator's to choose —
                // but neither label may be claimed where the map does not bear it out.
                if (river.endsAtWater) assertTrue(mouth, "seed $seed: river at $last claims a mouth on dry land")
                if (river.joinsRiver) assertTrue(joined, "seed $seed: river at $last claims a confluence with nothing")
                assertTrue(
                    river.endsAtWater || river.joinsRiver,
                    "seed $seed: river at $last reports neither a mouth nor a confluence"
                )
                assertTrue(touchesWater(s, last, out) || joined, "seed $seed: river at $last ends nowhere")
            }
        }
    }

    @Test fun `no river runs along a mountain — ranges are not river valleys`() {
        for ((seed, w, h) in worlds()) {
            val (s, rivers) = MapGen.generateWithRivers(seed, w, h, ridged)
            for (river in rivers) {
                for (hex in river.edges.flatMap { listOf(it.first, it.second) }) {
                    assertTrue(
                        s.terrain[hex].toInt() != Terrain.MOUNTAIN,
                        "seed $seed: river passes through the mountain at $hex"
                    )
                }
            }
        }
    }

    @Test fun `every stretch of river has a bridge, and the mouth always does`() {
        for ((seed, w, h) in worlds()) {
            val (s, rivers) = MapGen.generateWithRivers(seed, w, h, ridged)
            for (river in rivers) {
                val states = river.edges.map { (a, b) -> Hexes.edgeBetween(s, a, b) }
                assertTrue(states.isNotEmpty())
                assertEquals(
                    Hexes.EDGE_BRIDGE, states.last(),
                    "seed $seed: the mouth edge must be crossable"
                )
                // Every window of bridgeSpacing consecutive edges contains one: a wall with no
                // door anywhere along it would split the map for good.
                for (start in 0..(states.size - ridged.bridgeSpacing).coerceAtLeast(0)) {
                    val window = states.drop(start).take(ridged.bridgeSpacing)
                    assertTrue(
                        window.any { it == Hexes.EDGE_BRIDGE },
                        "seed $seed: ${ridged.bridgeSpacing} river edges from $start with no bridge"
                    )
                }
            }
        }
    }

    @Test fun `an army can still walk every landmass, rivers and all`() {
        // The round-7 invariant, re-run edge-aware: a river that cut a landmass in two would take
        // a game away from whoever spawned on the wrong side, exactly as an unbroken range would.
        for ((seed, w, h) in worlds()) {
            val (s, _) = MapGen.generateWithRivers(seed, w, h, ridged)
            val dry = Traversal.regions(s, ridged)
            val wet = Traversal.regions(s, ridged, edgeAware = true)
            assertEquals(
                Traversal.sizes(dry).size, Traversal.sizes(wet).size,
                "seed $seed ${w}x$h: rivers split a landmass that armies could cross before"
            )
        }
    }

    @Test fun `the same seed draws the same rivers`() {
        for ((seed, w, h) in worlds().take(6)) {
            val a = MapGen.generate(seed, w, h, ridged)
            val b = MapGen.generate(seed, w, h, ridged)
            assertTrue(a.edges.contentEquals(b.edges), "seed $seed ${w}x$h: the edge plane moved between runs")
        }
    }
    /**
     * The defect issue #699 was filed for: a river was a row of separate gates, not a wall.
     *
     * The old walk went hex to hex and marked the edge each step crossed, so two consecutive river
     * edges were two edges of the SAME hex — opposite ones on a straight run — and never met at a
     * corner. Measured over this batch at the time: 10 of 4,464 consecutive pairs shared a corner,
     * and 4,054 of 4,110 unbridged edges had a two-step walk-around. Three earlier observations
     * were symptoms and read as something else: the connectivity pass needing 0-2 bridges a world,
     * PR #679's fan of 24 destinations finding a detour of exactly zero hexes, and TraversalTest
     * walling a full column — a shape carve never produced, which is why the suite stayed green.
     */
    @Test fun `consecutive river edges share a corner, so the course is a line`() {
        for ((seed, w, h) in worlds()) {
            val (s, rivers) = MapGen.generateWithRivers(seed, w, h, ridged)
            for (river in rivers) {
                for (i in 0 until river.edges.size - 1) {
                    val a = river.edges[i]
                    val b = river.edges[i + 1]
                    val shared = setOf(a.first, a.second) intersect setOf(b.first, b.second)
                    // Two edges meet at a corner exactly when they have a bank in common AND are
                    // not the same edge: consecutive edges of one hex on OPPOSITE sides share that
                    // hex too, so the count alone is not enough — they must also differ.
                    assertTrue(
                        shared.isNotEmpty() && setOf(a.first, a.second) != setOf(b.first, b.second),
                        "seed $seed: edges $a and $b do not meet"
                    )
                    assertTrue(cornerJoining(a, b, s) != null, "seed $seed: edges $a and $b share no corner")
                }
            }
        }
    }

    /** The corner both edges touch, or null when they only share a bank. */
    private fun cornerJoining(a: Pair<Int, Int>, b: Pair<Int, Int>, s: WorldState): Int? {
        val hexes = setOf(a.first, a.second, b.first, b.second)
        for (hex in hexes) {
            for (top in listOf(true, false)) {
                val corner = Corners.id(hex, top)
                val at = Corners.hexes(corner, s.width, s.height) ?: continue
                val touches = { e: Pair<Int, Int> -> e.first in at && e.second in at }
                if (touches(a) && touches(b)) return corner
            }
        }
        return null
    }

    /**
     * The property that makes a river worth detouring for: an unbridged edge cannot be stepped
     * around. For every unbridged river edge (a, b), a march from bank to bank must either be
     * impossible without crossing a river edge, or go the long way — never the two-step hop
     * `a -> c -> b` that made 98% of edges free.
     *
     * Two steps rather than a full search on purpose: a bypass exists at all only if a hex touches
     * both banks without a river edge in the way, and checking that is O(6) per edge instead of a
     * flood fill over 23 worlds.
     */
    @Test fun `an unbridged river edge cannot be walked around in one hex`() {
        val out = IntArray(6)
        for ((seed, w, h) in worlds()) {
            val (s, rivers) = MapGen.generateWithRivers(seed, w, h, ridged)
            var bypassed = 0
            var unbridged = 0
            for (river in rivers) {
                // The FIRST edge is exempt, and only the first: a river has a head, and walking
                // around the point where it rises is what anyone would do on a real map. Every edge
                // after it has the course continuing at both of its corners, which is exactly what
                // leaves no hex touching both banks.
                for ((a, b) in river.edges.drop(1)) {
                    if (Hexes.edgeBetween(s, a, b) != Hexes.EDGE_RIVER) continue // bridged
                    unbridged++
                    val n = Hexes.neighbors(a, w, h, out)
                    for (i in 0 until n) {
                        val c = out[i]
                        if (c == b) continue
                        if (s.terrain[c].toInt() == Terrain.WATER || s.terrain[c].toInt() == Terrain.MOUNTAIN) continue
                        if (Hexes.edgeBetween(s, c, b) == Hexes.EDGE_NONE &&
                            Hexes.edgeBetween(s, a, c) == Hexes.EDGE_NONE &&
                            Hexes.direction(c, b, w, h) >= 0
                        ) {
                            bypassed++
                            break
                        }
                    }
                }
            }
            assertEquals(0, bypassed, "seed $seed ${w}x$h: $bypassed of $unbridged unbridged edges can be stepped around")
        }
    }
    /**
     * The crossing nearest the sea has to be one an army can use (issue #744, from #701's review).
     *
     * `bridge` marked the MOUTH edge, and a mouth edge is land-water — water is impassable on both
     * sides of the movement rule, so that bridge is a door into the sea. The spacing window then
     * allowed up to `bridgeSpacing - 1` unbridged LAND edges before the coast, and a march along
     * the shore had to detour all the way back to the previous bridge.
     */
    @Test fun `the last land edge before the sea is crossable`() {
        for ((seed, w, h) in worlds()) {
            val (s, rivers) = MapGen.generateWithRivers(seed, w, h, ridged)
            for (river in rivers) {
                if (!river.endsAtWater) continue
                val lastLand = river.edges.lastOrNull { (a, b) ->
                    s.terrain[a].toInt() != Terrain.WATER && s.terrain[b].toInt() != Terrain.WATER
                } ?: continue
                assertEquals(
                    Hexes.EDGE_BRIDGE, Hexes.edgeBetween(s, lastLand.first, lastLand.second),
                    "seed $seed ${w}x$h: the last land edge before the coast at $lastLand is not a crossing"
                )
            }
        }
    }

    @Test fun `no river ends with a run of unbridged land edges at the coast`() {
        // The consequence the issue is actually about, stated as the property rather than as the
        // one edge that fixes it: a march along the shore must never be sent back up the river.
        for ((seed, w, h) in worlds()) {
            val (s, rivers) = MapGen.generateWithRivers(seed, w, h, ridged)
            for (river in rivers) {
                if (!river.endsAtWater) continue
                val trailing = river.edges
                    .reversed()
                    .dropWhile { (a, b) -> s.terrain[a].toInt() == Terrain.WATER || s.terrain[b].toInt() == Terrain.WATER }
                    .takeWhile { (a, b) -> Hexes.edgeBetween(s, a, b) == Hexes.EDGE_RIVER }
                assertEquals(
                    0, trailing.size,
                    "seed $seed ${w}x$h: ${trailing.size} unbridged land edges between the last crossing and the sea"
                )
            }
        }
    }
}
