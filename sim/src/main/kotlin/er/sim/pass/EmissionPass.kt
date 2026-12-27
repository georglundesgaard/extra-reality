package er.sim.pass

import er.sim.*

object EmissionPass {
    fun run(s: WorldState, t: Tuning, r: TickReport) {
        for (army in s.armies.sortedBy { it.id }) {
            val radius = minOf(
                Composition.radiusCap(army.counts, t),
                t.emissionRadiusBase + Composition.reach(army.counts, t) / t.emissionStrengthDivisor,
            )
            emit(s, r, army.empireId, army.hex, radius, Composition.pressure(army.counts, t))
        }
        for (garrison in s.garrisons.sortedBy { it.id }) {
            val radius = minOf(t.emissionRadiusMax, t.emissionRadiusBase + garrison.strength / t.emissionStrengthDivisor)
            emit(s, r, garrison.empireId, garrison.hex, radius, garrison.strength)
        }
    }

    /** Projects control from [p] out to [radius]: [force] at the centre, falling off with distance. */
    private fun emit(s: WorldState, r: TickReport, empireId: Int, p: Int, radius: Int, force: Int) {
        val empire = s.empire(empireId)
        if (empire == null || empire.eliminated) return

        val px = Hexes.x(p, s.width); val py = Hexes.y(p, s.width)

        val minX = maxOf(0, px - radius); val maxX = minOf(s.width - 1, px + radius)
        val minY = maxOf(0, py - radius); val maxY = minOf(s.height - 1, py + radius)

        for (y in minY..maxY) {
            for (x in minX..maxX) {
                val h = Hexes.id(x, y, s.width)
                val terrainId = s.terrain[h].toInt()
                if (terrainId == Terrain.WATER) continue

                val dist = Hexes.distance(p, h, s.width)
                if (dist > radius) continue

                val pressure = (force * (radius - dist + 1) / (radius + 1)).coerceIn(1, 255)

                val ownerId = s.owner[h]
                val control = s.control[h].toInt() and 0xFF

                when {
                    ownerId == empireId -> {
                        val newControl = minOf(255, control + pressure)
                        if (newControl != control) {
                            s.control[h] = newControl.toByte()
                            r.touch(h, s.width)
                        }
                    }
                    ownerId == 0 -> {
                        if (pressure > control) {
                            s.owner[h] = empireId
                            s.control[h] = pressure.toByte()
                            r.empire(empireId).hexesGained++
                            r.touch(h, s.width)
                        }
                    }
                    else -> {
                        if (pressure > control) {
                            s.owner[h] = empireId
                            s.control[h] = (pressure - control).coerceIn(1, 255).toByte()
                            r.empire(empireId).hexesGained++
                            r.empire(ownerId).hexesLost++
                            // Only a CONTESTED flip moves these: the neutral-claim branch above
                            // takes ground from nobody, and counting it here would let "you took
                            // 9 hexes from Borealis" include empty land nobody held.
                            r.empire(empireId).takenFrom.merge(ownerId, 1, Int::plus)
                            r.empire(ownerId).lostTo.merge(empireId, 1, Int::plus)
                            r.touch(h, s.width)
                        } else {
                            s.control[h] = maxOf(1, control - pressure / 2).toByte()
                            r.touch(h, s.width)
                        }
                    }
                }
            }
        }
    }
}
