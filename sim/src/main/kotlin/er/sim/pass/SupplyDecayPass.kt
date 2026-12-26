package er.sim.pass

import er.sim.*
import java.util.ArrayDeque

/**
 * Supply field and elastic decay pass: an empire's control "blanket" is held
 * taut by supply lines from its capital and garrisons. Hexes that fall
 * outside the supply-free radius (measured by BFS distance over the
 * empire's own contiguous territory, not as-the-crow-flies) lose control
 * each tick and eventually revert to neutral once their control bottoms out.
 */
object SupplyDecayPass {
    /** Multi-source BFS over land from all anchors of each empire.
        Returns distance-to-nearest-own-anchor per hex (Int.MAX_VALUE if unreachable
        or hex not owned by that empire). Exposed for testing. */
    fun supplyDistances(s: WorldState, empireId: Int): IntArray {
        val dist = IntArray(s.size) { Int.MAX_VALUE }
        bfs(s, empireId, dist)
        return dist
    }

    /** Fills [dist] in place (must be pre-sized to s.size); caller resets it to
        Int.MAX_VALUE per empire so the same buffer can be reused across empires. */
    private fun bfs(s: WorldState, empireId: Int, dist: IntArray) {
        val empire = s.empire(empireId) ?: return

        val queue = ArrayDeque<Int>()
        if (s.owner[empire.capitalHex].toInt() == empireId) {
            dist[empire.capitalHex] = 0
            queue.add(empire.capitalHex)
        }
        for (g in s.garrisons) {
            if (g.empireId != empireId) continue
            if (dist[g.hex] != 0) {
                dist[g.hex] = 0
                queue.add(g.hex)
            }
        }

        val neighborBuffer = IntArray(6)
        while (queue.isNotEmpty()) {
            val h = queue.poll()
            val d = dist[h]
            val n = Hexes.neighbors(h, s.width, s.height, neighborBuffer)
            for (k in 0 until n) {
                val nh = neighborBuffer[k]
                if (s.owner[nh].toInt() != empireId) continue
                if (dist[nh] != Int.MAX_VALUE) continue
                dist[nh] = d + 1
                queue.add(nh)
            }
        }
    }

    fun run(s: WorldState, t: Tuning, r: TickReport) {
        val dist = IntArray(s.size)
        for (empire in s.empires) {
            if (empire.eliminated) continue
            dist.fill(Int.MAX_VALUE)
            bfs(s, empire.id, dist)
            for (h in 0 until s.size) {
                if (s.owner[h].toInt() != empire.id) continue
                val d = dist[h]
                if (d <= t.supplyFreeRadius) continue

                val control = s.control[h].toInt() and 0xFF
                val newControl = control - t.decayPerTick
                if (newControl <= 0) {
                    s.owner[h] = 0
                    s.control[h] = 0
                    r.empire(empire.id).hexesLost++
                } else {
                    s.control[h] = newControl.toByte()
                }
                r.touch(h, s.width)
            }
        }
    }
}
