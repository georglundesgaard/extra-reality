package er.sim.pass

import er.sim.*

object MovementPass {
    fun run(s: WorldState, t: Tuning, r: TickReport) {
        val neighborBuffer = IntArray(6)

        // army id -> the hex it stood on before this tick's movement, for armies that moved.
        val firstHexThisTick = mutableMapOf<Int, Int>()

        // army id -> steps actually walked this tick. Counted rather than measured from the
        // endpoints: a route that bends costs more steps than the distance between its ends, and
        // the client adds this to the waypoints left (issue #768).
        val stepsThisTick = mutableMapOf<Int, Int>()

        for (army in s.armies) {
            val empire = s.empire(army.empireId)
            if (empire?.eliminated == true) continue

            var budget = Composition.movePoints(army.counts, t)

            while (budget > 0 && army.path.isNotEmpty()) {
                val nextHex = army.path.first()

                // Check if nextHex is adjacent to current hex
                val neighborCount = Hexes.neighbors(army.hex, s.width, s.height, neighborBuffer)
                val isAdjacent = (0 until neighborCount).any { neighborBuffer[it] == nextHex }

                if (!isAdjacent) {
                    // Invalid path - clear it and note (once)
                    army.path.clear()
                    r.empire(army.empireId).notes.add("invalid path dropped")
                    break
                }

                // Round 8: an unbridged river is a wall for armies (spec §3). Checked before the
                // terrain cost because the bank is passable ground — nothing else about this step
                // is wrong, and the army stops at the near side keeping its path, the same shape
                // water has always had. The note is what stops it reading as a bug: a march that
                // halts on open ground with no word for it is the map feeling broken.
                if (Hexes.edgeBetween(s, army.hex, nextHex) == Hexes.EDGE_RIVER) {
                    r.empire(army.empireId).notes.add("river blocks — no bridge")
                    break
                }

                // Check terrain cost
                val terrainId = s.terrain[nextHex].toInt()
                val moveCost = t.terrainMoveCost[terrainId]

                when {
                    moveCost == -1 -> {
                        // Water blocks - stop but keep path
                        break
                    }
                    moveCost > budget -> {
                        // Can't afford this step - stop but keep path
                        break
                    }
                    else -> {
                        // Move to this hex
                        val fromHex = army.hex
                        army.path.removeFirst()
                        army.hex = nextHex
                        budget -= moveCost
                        // One event per STEP would bury the story in noise for a 30-hex march, so
                        // the from/to below is collapsed after the loop into a single event per
                        // army: where it started this tick, where it ended, what is left.
                        firstHexThisTick.putIfAbsent(army.id, fromHex)
                        stepsThisTick[army.id] = (stepsThisTick[army.id] ?: 0) + 1
                    }
                }
            }
        }

        for (army in s.armies) {
            val from = firstHexThisTick[army.id] ?: continue
            r.empire(army.empireId).events += er.sim.ReportEvent.ArmyMoved(
                armyId = army.id,
                fromHex = from,
                toHex = army.hex,
                hexesRemaining = army.path.size,
                hexesMoved = stepsThisTick[army.id] ?: 0
            )
        }
    }
}
