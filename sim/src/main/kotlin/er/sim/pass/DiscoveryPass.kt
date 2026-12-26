package er.sim.pass

import er.sim.City
import er.sim.Hexes
import er.sim.ReportEvent
import er.sim.TickReport
import er.sim.Tuning
import er.sim.WorldState

/**
 * Finds the cities an empire's reach has arrived at this tick (round-7 spec §2 *Discovery*).
 *
 * Cities generate hidden and render as ordinary land until somebody gets there; from that tick
 * they are public forever. That is the founding spec's single visibility exception, and it exists
 * so a map has something to explore on a board where everything else is already visible.
 *
 * Two ways to arrive, because those are the two ways a player's reach actually extends: an army
 * on or beside the hex, or ownership of the hex itself. When both land in one tick the ARMY's
 * owner is credited — Georg's ruling, and the reason is that an empire whose control had already
 * crept across the hex would otherwise take the credit for someone else's scout walking in.
 *
 * Placed after FrontPass and before SupplyDecayPass: every ownership change this tick, from
 * emission and from fronts, is in — so rule (b) reads the board as the tick leaves it, and a city
 * taken this tick is found this tick rather than next.
 *
 * Discovery is permanent. Nothing here ever clears the flag: a city that vanished from the board
 * when its finder was pushed off it would take the memory of the discovery with it, and the
 * discovery is the story beat.
 */
object DiscoveryPass {
    fun run(s: WorldState, t: Tuning, r: TickReport) {
        if (s.cities.isEmpty()) return

        val neighbors = IntArray(6)
        for (city in s.cities) {
            if (city.discovered) continue

            val finder = finderOf(s, city, neighbors) ?: continue
            city.discovered = true
            city.discoveredBy = finder
            city.discoveredTick = s.tick

            // Global news: the map is public, so a city found by anyone is on everyone's board
            // from this tick. One event object shared by every report — it is immutable, and the
            // client reads the same four facts from each.
            val event = ReportEvent.CityDiscovered(city.id, city.name, city.hex, finder)
            for (empire in s.empires) {
                if (empire.eliminated) continue
                r.empire(empire.id).events += event
            }
        }
    }

    /** The empire that found `city` this tick, or null when nobody has reached it. */
    private fun finderOf(s: WorldState, city: City, neighbors: IntArray): Int? {
        // (a) An army on the hex or beside it — checked first, so the scout wins a tie.
        for (army in s.armies) {
            if (army.hex == city.hex) return army.empireId
        }
        val n = Hexes.neighbors(city.hex, s.width, s.height, neighbors)
        for (i in 0 until n) {
            val hex = neighbors[i]
            for (army in s.armies) {
                if (army.hex == hex) return army.empireId
            }
        }

        // (b) The hex is owned. 0 is nobody.
        val owner = s.owner[city.hex].toInt()
        return if (owner > 0) owner else null
    }
}
