package er.sim.pass

import er.sim.*
import java.util.SplittableRandom

/**
 * Front pressure pass: owned hexes bordering a different non-neutral empire
 * grind against each other. The stronger side (higher summed control in the
 * local neighborhood) pushes; a losing hex's control drains and, once it
 * bottoms out, flips ownership. Neutral (unowned) borders are not fronts.
 */
object FrontPass {
    // Max empire ids we support for the strongest-enemy accumulator, mirrors IncomePass.
    private const val MAX_EMPIRES = 256

    fun run(s: WorldState, t: Tuning, r: TickReport) {
        val neighborBuffer = IntArray(6)

        // Step 1: collect boundary hexes in ascending hex-id order.
        val boundary = ArrayList<Int>()
        for (h in 0 until s.size) {
            val owner = s.owner[h].toInt()
            if (owner == 0) continue
            val n = Hexes.neighbors(h, s.width, s.height, neighborBuffer)
            var isBoundary = false
            for (k in 0 until n) {
                val nh = neighborBuffer[k]
                if (s.terrain[nh].toInt() == Terrain.WATER) continue
                val nOwner = s.owner[nh].toInt()
                if (nOwner != 0 && nOwner != owner) { isBoundary = true; break }
            }
            if (isBoundary) boundary += h
        }
        if (boundary.isEmpty()) return

        // Step 2: snapshot pre-pass owner/control for the boundary set only, so
        // decisions this run never see this run's own mutations.
        val preOwner = HashMap<Int, Int>(boundary.size * 2)
        val preControl = HashMap<Int, Int>(boundary.size * 2)
        for (h in boundary) {
            preOwner[h] = s.owner[h].toInt()
            preControl[h] = s.control[h].toInt() and 0xFF
        }
        fun ownerAt(h: Int): Int = preOwner[h] ?: s.owner[h].toInt()
        fun controlAt(h: Int): Int = preControl[h] ?: (s.control[h].toInt() and 0xFF)

        val rng = SplittableRandom(s.seed + s.tick)
        val radius = t.frontNeighborhoodRadius
        val amp = t.frontNoiseAmplitude

        val enemySums = IntArray(MAX_EMPIRES)
        val touchedIds = ArrayList<Int>()

        class Delta(val hex: Int, val newOwner: Int, val newControl: Int, val flip: Boolean, val oldOwner: Int)
        val deltas = ArrayList<Delta>(boundary.size)

        // Step 3: compute all deltas against the pre-pass snapshot, one rng draw per
        // boundary hex (consumed in ascending order) regardless of noise amplitude.
        for (h in boundary) {
            val a = ownerAt(h)
            val px = Hexes.x(h, s.width); val py = Hexes.y(h, s.width)
            val minX = maxOf(0, px - radius); val maxX = minOf(s.width - 1, px + radius)
            val minY = maxOf(0, py - radius); val maxY = minOf(s.height - 1, py + radius)

            var friendly = 0
            touchedIds.clear()

            for (y in minY..maxY) {
                for (x in minX..maxX) {
                    val nh = Hexes.id(x, y, s.width)
                    if (Hexes.distance(h, nh, s.width) > radius) continue
                    val nOwner = ownerAt(nh)
                    if (nOwner == 0) continue
                    val nControl = controlAt(nh)
                    if (nOwner == a) {
                        friendly += nControl
                    } else {
                        if (enemySums[nOwner] == 0) touchedIds.add(nOwner)
                        enemySums[nOwner] += nControl
                    }
                }
            }

            // Tie-break: scan candidate empire ids in ascending order and only replace
            // on a strictly-greater sum, so on an exact tie the lowest empire id wins.
            touchedIds.sort()
            var strongestEnemy = 0
            var enemySum = 0
            for (eid in touchedIds) {
                if (enemySums[eid] > enemySum) { enemySum = enemySums[eid]; strongestEnemy = eid }
            }
            for (eid in touchedIds) enemySums[eid] = 0 // reset for next hex

            val noise = rng.nextInt(-amp, amp + 1)
            val enemy = enemySum + noise

            if (enemy > friendly) {
                val deficit = maxOf(1, (enemy - friendly) / t.frontCollapseDeficitDivisor)
                val newControlRaw = controlAt(h) - deficit
                if (newControlRaw <= 0) {
                    deltas += Delta(h, strongestEnemy, 1, true, a)
                } else {
                    deltas += Delta(h, a, newControlRaw, false, a)
                }
            } else {
                val newControl = minOf(255, controlAt(h) + 1)
                deltas += Delta(h, a, newControl, false, a)
            }
        }

        // Step 3b: apply deltas. Dirty-mark the chunk whenever the stored owner or
        // control value actually changes (decrement, flip, or sub-cap hardening);
        // no touch when nothing changes (e.g. hardening already at the 255 cap).
        for (d in deltas) {
            val oldOwner = s.owner[d.hex].toInt()
            val oldControl = s.control[d.hex].toInt() and 0xFF
            s.owner[d.hex] = d.newOwner.toByte()
            s.control[d.hex] = d.newControl.toByte()
            if (d.flip) {
                r.empire(d.newOwner).hexesGained++
                r.empire(d.oldOwner).hexesLost++
                r.empire(d.newOwner).takenFrom.merge(d.oldOwner, 1, Int::plus)
                r.empire(d.oldOwner).lostTo.merge(d.newOwner, 1, Int::plus)
            }
            if (d.newOwner != oldOwner || d.newControl != oldControl) {
                r.touch(d.hex, s.width)
            }
        }
    }
}
