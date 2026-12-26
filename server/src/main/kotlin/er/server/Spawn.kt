package er.server

import er.sim.Army
import er.sim.Empire
import er.sim.EmpireColors
import er.sim.Hexes
import er.sim.Terrain
import er.sim.Traversal
import er.sim.TickReport
import er.sim.Tuning
import er.sim.WorldState

/**
 * Places a new empire into [s]: picks a capital hex, paints its starting territory blanket, and
 * creates the capital's owner-empire record, starter army, and treasury. Called at account
 * creation time by the admin CLI ([Main]'s `create-account`), against the in-RAM world loaded
 * from the latest snapshot — not from inside a running tick, so it has no [er.sim.TickReport] to
 * write into (the CLI wraps the mutation in its own synthetic tick before saving).
 */
object Spawn {
    /**
     * No entity id above this fits [WorldState.owner]/[WorldState.control]: every read site in
     * `:sim` (`CapturePass`, `IncomePass`, `EmissionPass`, `FrontPass`, `TickPipeline`) compares
     * `s.owner[h].toInt()` *unmasked* — a plain signed-byte-to-int conversion, not `and 0xFF` — so
     * any id >= 128 would sign-extend to a negative `Int` the moment it's stored via
     * `id.toByte()` and read back, and would then never equal the empire's actual positive `id`
     * in any of those comparisons (its capital would never register as "owned by itself", so it
     * could never recruit, and `CapturePass` would immediately — and wrongly — treat it as
     * eliminated). 127 is the largest id representable as a positive signed byte, so it's the
     * real cap here, not 255 (`WorldState.owner`'s nominal *unsigned* byte range, which only a
     * couple of read sites — e.g. `WorldRoutes.areaByOwner` — actually respect).
     */
    private const val MAX_EMPIRE_ID = 127

    /** `control` at the capital hex itself; falls linearly to [EDGE_CONTROL] at the blanket edge. */
    private const val CAPITAL_CONTROL = 200

    /** `control` at hex distance == [Tuning.spawnBlanketRadius] from the capital. */
    private const val EDGE_CONTROL = 40

    /**
     * [report], when given, is touched ([TickReport.touch]) for every hex [paintBlanket] paints
     * plus the capital hex itself: a fresh spawn has no [er.sim.TickPipeline] tick of its own to
     * generate a `changedChunks` list (see this class's doc comment), so without this, the
     * synthetic tick `create-account` saves would ship an empty `changedChunks` and the new
     * territory would never appear in a connected client's WS event (or a later reconnect
     * refetch) until something else happened to touch those same chunks.
     */
    fun spawnEmpire(s: WorldState, t: Tuning, name: String, report: TickReport? = null): Empire {
        // Checked before the (much more expensive) capital search: no point scanning the map for
        // a placement we can't actually assign an id to.
        val id = lowestUnusedEmpireId(s)
        val capitalHex = pickCapitalHex(s, t)

        paintBlanket(s, t, id, capitalHex, report)
        report?.touch(capitalHex, s.width)

        // The world has not been told yet (issue #774): the next tick announces it to every
        // empire, the way an elimination is announced. Set here and not in [respawnAt], which is
        // the admin restart/regenerate path — that is the same empires on rolled-back ground, not
        // an empire being born.
        // Its color is chosen now and stored (issue #949): the lowest slot no living empire wears.
        val empire = Empire(id, name, capitalHex, t.starterTreasury, announced = false, colorIndex = EmpireColors.next(s))
        s.empires += empire
        s.armies += Army(s.nextEntityId++, id, capitalHex, t.starterArmyStrength)
        return empire
    }

    /**
     * Re-creates empire [id] ([name]) in starting state at a FIXED capital — the restart path
     * (round-6 Task 4): the id must survive because `accounts.empire_id` points at it, and the
     * capital survives because a restart is the same map with the war rolled back.
     */
    internal fun respawnAt(
        s: WorldState, t: Tuning, id: Int, name: String, capitalHex: Int, report: TickReport?,
        colorIndex: Int = Math.floorMod(id, EmpireColors.PALETTE_SIZE),
    ) {
        paintBlanket(s, t, id, capitalHex, report)
        report?.touch(capitalHex, s.width)
        // The same empire keeps the color it had (issue #949): a world op is not a new empire.
        s.empires += Empire(id, name, capitalHex, t.starterTreasury, colorIndex = colorIndex)
        s.armies += Army(s.nextEntityId++, id, capitalHex, t.starterArmyStrength)
    }

    /**
     * Re-creates empire [id] ([name]) in starting state at a freshly picked capital — the
     * regenerate path: new terrain, so the normal placement rule runs, but the id is still
     * pinned to keep account links valid ([spawnEmpire]'s lowest-unused rule cannot promise
     * that when several empires are re-placed in sequence).
     */
    internal fun respawnFresh(
        s: WorldState, t: Tuning, id: Int, name: String, report: TickReport?,
        colorIndex: Int = Math.floorMod(id, EmpireColors.PALETTE_SIZE),
    ) {
        val capitalHex = pickCapitalHex(s, t)
        respawnAt(s, t, id, name, capitalHex, report, colorIndex)
    }

    /**
     * Lowest positive id not already held by a live-or-eliminated empire, capped at
     * [MAX_EMPIRE_ID] — deliberately *not* [WorldState.nextEntityId] (that counter is shared with
     * armies/garrisons and grows unbounded over a game's lifetime; empire ids are the
     * [WorldState.owner]/[WorldState.control] byte-array namespace and must stay small).
     *
     * Ids are **never reused**, even after an empire is eliminated: `WorldState.empire(id)` looks
     * up by id against the full `empires` list (eliminated ones included, never removed — see
     * `CapturePass`), so reassigning a dead empire's old id to a new one would make that lookup
     * silently resolve to the stale eliminated `Empire` object wherever old references to it
     * linger. This caps this world's *cumulative* empire count over its whole lifetime at 127 —
     * ample headroom for this MVP's invite-only player base.
     */
    private fun lowestUnusedEmpireId(s: WorldState): Int {
        val used = s.empires.mapTo(HashSet()) { it.id }
        for (candidate in 1..MAX_EMPIRE_ID) if (candidate !in used) return candidate
        throw IllegalStateException(
            "empire id capacity exhausted: all ids 1..$MAX_EMPIRE_ID have been used (ids are never reused)"
        )
    }

    /**
     * Picks the capital hex, deterministically (no RNG):
     *  - First spawn (no existing capitals): the land hex closest to the map's center hex
     *    (tie-break: lowest hex id).
     *  - Otherwise: among land hexes that are both >= `2 * spawnBlanketRadius` hex-distance from
     *    *every* existing capital and >= `spawnBlanketRadius` from any currently-owned hex, the one
     *    that maximizes distance to the nearest existing capital (tie-break: lowest hex id) — with
     *    one refinement (see [coastalDepth] below): candidates are ranked first by how deep inland
     *    they sit, and *within* that, by distance to the nearest capital. A pure "maximize distance
     *    to nearest capital" rule, run against [er.sim.MapGen]'s single-elliptical-continent shape,
     *    provably drives every non-first spawn toward the map's outer coastline — the single
     *    farthest-from-everyone point is, by construction, near the edge of the landmass, which is
     *    exactly where it thins out. Ranking by inland depth first (capped at [spawnBlanketRadius],
     *    since going deeper than that buys nothing — the blanket only reaches that far) keeps
     *    empires off razor-thin coastal slivers while still spreading them as far apart as a good
     *    landing spot allows; it degrades to the literal "maximize distance" rule whenever every
     *    remaining candidate is equally shallow (including the degenerate case where [coastalDepth]
     *    is 0 everywhere), so a placement is still always found on a mostly-water world where
     *    nothing is deep inland.
     *
     * Every non-first candidate must additionally sit on a landmass that already holds a capital
     * (issue #488). Water is impassable (`terrainMoveCost[WATER] == -1`) and there is no naval
     * mechanic, so two empires on two land components can never fight and the game has no end
     * state for that — World 2 (#444) ended exactly there. [minSpawnLandmassHexes] (the #394 fix)
     * only rules out land too small to PLAY on; it says nothing about whether the incumbents can
     * be REACHED, and the depth/distance tie-break actively prefers the far body, since it is the
     * farthest land from every existing capital.
     *
     * Throws [IllegalStateException] if no hex satisfies the constraints.
     */
    private fun pickCapitalHex(s: WorldState, t: Tuning): Int {
        val r = t.spawnBlanketRadius
        // NO_CAPITAL (a regenerated orphan, #1002) is no place to measure from or reach.
        val capitals = s.empires.map { it.capitalHex }.filter { it != Empire.NO_CAPITAL }
        val tooCloseToOwned = ownedProximityMask(s, r)
        // How much land is REACHABLE from each candidate (issue #394): coastalDepth measures
        // distance from water, not the size of the body you stand on, so the middle of a 73-hex
        // island scored as respectably inland — and a mature world's proximity filters exclude
        // the continent, leaving exactly such islands as the surviving candidates. World 2's
        // empire 3 spent its whole existence owning 73 of 73 reachable hexes: unable to play,
        // to lose, or to leave. One labelling pass; both branches filter on it, since a first
        // player on a doomed island is exactly as stranded as a respawned one.
        val landmass = landmasses(s, t)

        if (capitals.isEmpty()) {
            val centerHex = Hexes.id((s.width - 1) / 2, (s.height - 1) / 2, s.width)
            var best = -1
            var bestDist = Int.MAX_VALUE
            for (h in 0 until s.size) {
                // Traversable, not merely "not water" (round 7): a capital on an impassable hex
                // would be one no army could ever enter — including the besieger that is meant to
                // be able to take it. Already true by construction (sizeAt returns 0 for a hex
                // Traversal labels -1, so the minimum-landmass check below rejects it), but said
                // out loud so the intent survives a change to either rule (review on PR #658).
                if (!Traversal.isTraversable(s, t, h)) continue
                if (tooCloseToOwned[h]) continue
                if (landmass.sizeAt(h) < t.minSpawnLandmassHexes) continue
                val d = Hexes.distance(h, centerHex, s.width)
                if (d < bestDist) {
                    bestDist = d
                    best = h
                }
            }
            if (best < 0) throw IllegalStateException("no land hex available for spawn")
            return best
        }

        val depth = coastalDepth(s, r)
        val minCapitalDistance = 2 * r
        // The land components the incumbents stand on: a candidate anywhere else is a candidate
        // no existing empire can ever march to.
        val reachable = capitals.mapNotNullTo(HashSet()) { landmass.labelAt(it).takeIf { l -> l >= 0 } }
        var best = -1
        var bestDepth = -1
        var bestMinDist = -1
        // Remembers whether connectivity — rather than crowding — is what emptied the candidate
        // set, so the refusal below names the actual problem: "this seed's landmasses are wrong"
        // and "this world is full" call for different operator actions.
        var sawUnreachableCandidate = false
        // Two passes over the same candidates, differing only in whether minCapitalDistance is a
        // FILTER or merely the tie-break it already is (issue #549).
        //
        // The strict pass is unchanged: where the world can honour 60 hexes of clearance from
        // every capital, placement is exactly what it always was. The second pass runs only when
        // the first found nothing, and drops that one requirement — because on a single connected
        // continent it is frequently unsatisfiable no matter how empty the map is. World 3's
        // first elimination hit it with three capitals and a nearly unowned map, and the refusal
        // said "world too crowded", which was the opposite of true. Of seeds 1..12 at 200x140,
        // seven have no hex 60 from three well-spread capitals; the best layout on seed 42 clears
        // the bar by ONE hex. The rule was always one map shape away from stranding a player.
        //
        // Everything else still binds in both passes — land, the owned-proximity mask, the
        // minimum landmass, and #488's reachability — so a relaxed placement is still real
        // ground, still off every living empire's doorstep, and still somewhere the war can reach
        // it. And since minDist remains the ranking tie-break, the fallback picks the farthest
        // spot the map actually has rather than the first one it trips over.
        for (requireSeparation in listOf(true, false)) {
            for (h in 0 until s.size) {
                // Traversable, not merely "not water" — see the first-capital loop above.
                if (!Traversal.isTraversable(s, t, h)) continue
                if (tooCloseToOwned[h]) continue
                if (landmass.sizeAt(h) < t.minSpawnLandmassHexes) continue

                var minDist = Int.MAX_VALUE
                for (cap in capitals) {
                    val d = Hexes.distance(h, cap, s.width)
                    if (d < minDist) minDist = d
                    if (requireSeparation && minDist < minCapitalDistance) break
                }
                if (requireSeparation && minDist < minCapitalDistance) continue

                if (landmass.labelAt(h) !in reachable) {
                    sawUnreachableCandidate = true
                    continue
                }

                val hDepth = depth[h]
                if (hDepth > bestDepth || (hDepth == bestDepth && minDist > bestMinDist)) {
                    bestDepth = hDepth
                    bestMinDist = minDist
                    best = h
                }
            }
            if (best >= 0) return best
        }
        throw IllegalStateException(
            if (sawUnreachableCandidate) {
                "no candidate hex reachable from an existing capital (the only land left is across water)"
            } else {
                // Reached only when even the relaxed pass found nothing, so every land hex within
                // reach is either inside somebody's blanket or on ground too small to play on.
                // Now the message is true: there really is no room left.
                "no candidate hex found for spawn (every reachable hex is inside an existing empire's " +
                    "reach or on land too small to play on)"
            }
        )
    }

    /**
     * One flood-fill labelling pass over land: which component each hex belongs to and how big
     * that component is. `label` answers "can these two hexes reach each other on foot" (#488),
     * `size` answers "is there enough land here to play on" (#394) — one pass, since both
     * questions are about the same components.
     */
    private class Landmasses(private val componentOf: IntArray, private val componentSizes: IntArray) {
        /** Component label of [h], or -1 for water. */
        fun labelAt(h: Int): Int = componentOf[h]

        /** Size of [h]'s component, or 0 for water. */
        fun sizeAt(h: Int): Int = if (componentOf[h] < 0) 0 else componentSizes[componentOf[h]]
    }

    /**
     * Labels every land component and measures it: O(map) total — the model [coastalDepth] set,
     * applied to the two properties that decide whether an empire can play at all: how much land
     * its armies can reach (issue #394), and whether that land holds anyone to fight (#488).
     */
    /**
     * Labels every landmass and measures it — where "landmass" now means what an ARMY can reach,
     * not merely what is not water (round 7 Task 2).
     *
     * An unbroken mountain range is as final as a strait: land on the far side of one is land this
     * capital's armies can never walk to, so offering it would be #394 again wearing a different
     * hat — an empire penned into a world it cannot play. Delegating to [Traversal] is also what
     * keeps this answer identical to MapGen's own invariant; two flood fills with slightly
     * different rules is how they drift.
     */
    private fun landmasses(s: WorldState, t: Tuning): Landmasses {
        val componentOf = Traversal.regions(s, t)
        return Landmasses(componentOf, Traversal.sizes(componentOf))
    }

    /**
     * Multi-source BFS distance from every water hex, capped at `r`: `depth[h]` is how many grid
     * steps `h` sits from the nearest water (or `r` if that's >= `r` — going deeper than the
     * blanket radius doesn't make a candidate any better, since the blanket never reaches past
     * `r` anyway). Used by [pickCapitalHex] as a cheap, exact proxy for "how much of this
     * candidate's blanket disc will actually be land": going by [Hexes.neighbors] adjacency (the
     * same one [Hexes.distance] models) rather than computing each candidate's disc land count
     * directly keeps this O(map size) total instead of O(candidates x disc size).
     */
    private fun coastalDepth(s: WorldState, r: Int): IntArray {
        val depth = IntArray(s.size) { -1 }
        val queue = ArrayDeque<Int>()
        for (h in 0 until s.size) {
            if (s.terrain[h].toInt() == Terrain.WATER) {
                depth[h] = 0
                queue.addLast(h)
            }
        }
        val neighborBuf = IntArray(6)
        while (queue.isNotEmpty()) {
            val h = queue.removeFirst()
            val d = depth[h]
            if (d >= r) continue
            val n = Hexes.neighbors(h, s.width, s.height, neighborBuf)
            for (i in 0 until n) {
                val nh = neighborBuf[i]
                if (depth[nh] == -1) {
                    depth[nh] = d + 1
                    queue.addLast(nh)
                }
            }
        }
        // Land hexes further than r steps from any water never got visited (BFS stopped at
        // depth r); they're at least as deep as any visited hex, so clamp them to r.
        for (h in depth.indices) if (depth[h] == -1) depth[h] = r
        return depth
    }

    /**
     * Multi-source BFS (over [Hexes.neighbors], the same adjacency [Hexes.distance] models —
     * unobstructed by terrain) from every currently-owned hex, out to `r - 1` grid steps. A hex
     * left unmarked after this is guaranteed to be >= `r` hex-distance from every owned hex; this
     * is far cheaper than an O(hexes x ownedHexCount) direct scan once territory covers a
     * meaningful fraction of the map (late-game), and stays O(map size) worst case either way.
     */
    private fun ownedProximityMask(s: WorldState, r: Int): BooleanArray {
        val mask = BooleanArray(s.size)
        if (r <= 0) return mask
        val depth = IntArray(s.size) { -1 }
        val queue = ArrayDeque<Int>()
        for (h in 0 until s.size) {
            if (s.owner[h].toInt() != 0) {
                depth[h] = 0
                mask[h] = true
                queue.addLast(h)
            }
        }
        val maxDepth = r - 1
        val neighborBuf = IntArray(6)
        while (queue.isNotEmpty()) {
            val h = queue.removeFirst()
            val d = depth[h]
            if (d >= maxDepth) continue
            val n = Hexes.neighbors(h, s.width, s.height, neighborBuf)
            for (i in 0 until n) {
                val nh = neighborBuf[i]
                if (depth[nh] == -1) {
                    depth[nh] = d + 1
                    mask[nh] = true
                    queue.addLast(nh)
                }
            }
        }
        return mask
    }

    /**
     * Paints every land hex strictly within [Tuning.spawnBlanketRadius] of [capitalHex] as owned
     * by [id], with `control` linearly interpolated from [CAPITAL_CONTROL] at the capital down to
     * [EDGE_CONTROL] at the blanket's edge — never zero, so the tick pipeline's
     * `(control > 0) == (owner != 0)` invariant holds for every hex this touches.
     *
     * Deliberately `d < r`, not `d <= r`: [pickCapitalHex]'s candidate constraints only guarantee
     * every pre-existing owned hex is `>= r` from [capitalHex] — i.e. a foreign hex could sit
     * *exactly* at distance `r`, which `d <= r` would paint over. `d < r` keeps this blanket
     * strictly inside the exclusion zone that was actually checked, so it can never reach that
     * boundary hex. Belt-and-suspenders on top of that: any hex already owned by a *different*
     * empire is skipped outright, regardless of distance — painting must never silently steal
     * territory, even if some future caller's placement math has its own off-by-one.
     */
    private fun paintBlanket(s: WorldState, t: Tuning, id: Int, capitalHex: Int, report: TickReport?) {
        val r = t.spawnBlanketRadius
        for (h in 0 until s.size) {
            if (s.terrain[h].toInt() == Terrain.WATER) continue
            val existingOwner = s.owner[h].toInt()
            if (existingOwner != 0 && existingOwner != id) continue
            val d = Hexes.distance(h, capitalHex, s.width)
            if (d >= r) continue
            s.owner[h] = id.toByte()
            s.control[h] = lerpControl(d, r).toByte()
            report?.touch(h, s.width)
        }
    }

    private fun lerpControl(dist: Int, r: Int): Int {
        if (r <= 0) return CAPITAL_CONTROL
        return CAPITAL_CONTROL - ((CAPITAL_CONTROL - EDGE_CONTROL) * dist) / r
    }
}
