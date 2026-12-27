package er.sim.pass

import er.sim.*
import java.util.ArrayDeque

/**
 * The supply of armies: which land joins a realm to its capital, whether an army stands near enough
 * to that land to be fed by it, and what becomes of the army's stock when it does not. Not the land rule of [SupplyDecayPass], which shares only
 * the word.
 */
object ArmySupplyPass {
    /**
     * One entry per hex: whether a chain of neighbouring hexes, all of the hex's own realm, joins
     * it to that realm's capital, which the realm must still hold. The capital is the only source
     * (D27): a garrison keeps land but connects none. One walk serves every realm, since a hex has
     * one owner and the walks cannot meet; nor can one cross water, which nobody owns.
     */
    fun connectedLand(s: WorldState): BooleanArray {
        val land = BooleanArray(s.size)
        val queue = ArrayDeque<Int>()
        for (e in s.empires) {
            // NO_CAPITAL is off the map, and an eliminated realm's old capital may be anyone's.
            if (e.eliminated || e.capitalHex !in 0 until s.size) continue
            if (s.owner[e.capitalHex] != e.id) continue
            land[e.capitalHex] = true
            queue.add(e.capitalHex)
        }

        val neighbors = IntArray(6)
        while (queue.isNotEmpty()) {
            val hex = queue.poll()
            for (k in 0 until Hexes.neighbors(hex, s.width, s.height, neighbors)) {
                val next = neighbors[k]
                if (land[next] || s.owner[next] != s.owner[hex]) continue
                land[next] = true
                queue.add(next)
            }
        }
        return land
    }

    /**
     * Whether connected land of realm [empireId], as [connectedLand] found it, lies within [reach]
     * hexes of [hex]. Plain hex distance: what lies between does not matter.
     */
    fun withinReach(s: WorldState, land: BooleanArray, empireId: Int, hex: Int, reach: Int): Boolean {
        val x = Hexes.x(hex, s.width)
        val y = Hexes.y(hex, s.width)
        // Never more columns or rows than the map has, so that the sums below cannot wrap.
        val dx = minOf(reach, s.width)
        val dy = minOf(reach, s.height)
        for (ny in maxOf(0, y - dy)..minOf(s.height - 1, y + dy)) {
            for (nx in maxOf(0, x - dx)..minOf(s.width - 1, x + dx)) {
                val h = Hexes.id(nx, ny, s.width)
                if (land[h] && s.owner[h] == empireId && Hexes.distance(hex, h, s.width) <= reach) return true
            }
        }
        return false
    }

    /**
     * Fills the stock of every army within reach of its realm's connected land, takes one from every
     * other, and shrinks those that had none left to take. Reports to the army's own realm.
     */
    fun run(s: WorldState, t: Tuning, r: TickReport) {
        val land = connectedLand(s)
        val starved = mutableListOf<Army>()
        for (army in s.armies) {
            // Emptied by bankruptcy earlier in the tick: CapturePass reports it, under that cause.
            if (army.size <= 0) continue

            val level = army.stockLevel(t)
            val wasConnected = army.connected
            army.connected = withinReach(s, land, army.empireId, army.hex, t.supplyReach)

            if (army.connected) {
                // Not a sum capped afterwards: either value may be Int.MAX_VALUE, and the sum would wrap.
                army.stock = level + minOf(t.stockRefillPerTick, t.stockMax - level)
                if (!wasConnected) {
                    r.empire(army.empireId).events += ReportEvent.SupplyRestored(army.id, army.hex, army.stock)
                }
                continue
            }

            army.stock = maxOf(0, level - 1)
            if (wasConnected) {
                r.empire(army.empireId).events += ReportEvent.SupplyCut(army.id, army.hex, army.stock)
            }
            if (level > 0) continue

            val loss = maxOf(1, army.size / t.starvationShrinkDivisor)
            val lossByType = army.lose(loss)
            r.empire(army.empireId).events += ReportEvent.Starving(
                army.id, army.hex, loss, lossByType.toList(), army.size, army.counts.toList()
            )
            if (army.size == 0) {
                r.empire(army.empireId).events +=
                    ReportEvent.ForceLost(ForceKind.ARMY, army.id, army.hex, cause = "starvation")
                starved += army
            }
        }
        // Here and not in CapturePass, which would report them a second time, lost to bankruptcy.
        s.armies.removeAll(starved)
    }
}
