package er.sim

/**
 * Connected regions of land an ARMY can actually walk (round-7 spec §1, Task 1).
 *
 * "Walls for armies, not for control" is the round's governing principle: an impassable range
 * splits the map for movement while control still spreads across it. Every pass that shapes
 * territory — emission, fronts, supply decay, income — therefore keeps filtering on WATER alone,
 * and this object is the ONLY place that asks the harder question. Two callers share it: MapGen's
 * generation invariant (every landmass stays one walkable region) and Spawn's landmass labelling,
 * which must not drop a capital somewhere its armies cannot leave (#394).
 *
 * Traversability follows the TUNING, never a hard-coded terrain id: the same mountains that wall
 * armies off under the round-7 default are ordinary ground under the old one, and a rule that
 * hard-coded MOUNTAIN would silently disagree with `terrainMoveCost` the first time either moved.
 */
object Traversal {

    /** Whether an army could ever stand on `hex`: land, and not impassable in this tuning. */
    fun isTraversable(s: WorldState, t: Tuning, hex: Int): Boolean {
        val terrain = s.terrain[hex].toInt()
        return terrain != Terrain.WATER && t.terrainMoveCost[terrain] != -1
    }

    /**
     * One label per hex — `0..n-1` for traversable hexes, `-1` for the rest — where two hexes
     * share a label exactly when an army could walk between them.
     *
     * `edgeAware` adds round 8's rule: a step across an unbridged river is not a step. It is a
     * parameter rather than the default because the callers that ask about CONTROL — and the
     * round-7 invariant, which asks whether the ground itself is one piece — must keep getting the
     * old answer. "A river is a wall for armies, not for control."
     *
     * Labels are assigned in hex-id order, so the array is a pure function of the terrain and the
     * tuning: MapGen's invariant loop compares successive labellings, and a labelling that moved
     * with iteration order would make that comparison meaningless.
     */
    fun regions(s: WorldState, t: Tuning, edgeAware: Boolean = false): IntArray {
        val labels = IntArray(s.size) { -1 }
        val queue = IntArray(s.size)
        val neighbors = IntArray(6)
        var next = 0

        for (start in 0 until s.size) {
            if (labels[start] != -1 || !isTraversable(s, t, start)) continue
            val label = next++
            labels[start] = label
            var head = 0
            var tail = 0
            queue[tail++] = start
            while (head < tail) {
                val hex = queue[head++]
                val n = Hexes.neighbors(hex, s.width, s.height, neighbors)
                for (i in 0 until n) {
                    val nb = neighbors[i]
                    if (labels[nb] != -1 || !isTraversable(s, t, nb)) continue
                    // An unbridged river is a wall for armies and nothing else (round-8 spec §3),
                    // so only the edge-aware walk asks. A bridge is not a river for this purpose:
                    // EDGE_BRIDGE is exactly the state that says "crossable here".
                    if (edgeAware && Hexes.edgeBetween(s, hex, nb) == Hexes.EDGE_RIVER) continue
                    labels[nb] = label
                    queue[tail++] = nb
                }
            }
        }
        return labels
    }

    /** How many hexes carry each label, indexed by label. Empty when nothing is traversable. */
    fun sizes(labels: IntArray): IntArray {
        var count = 0
        for (l in labels) if (l + 1 > count) count = l + 1
        val out = IntArray(count)
        for (l in labels) if (l >= 0) out[l]++
        return out
    }
}
