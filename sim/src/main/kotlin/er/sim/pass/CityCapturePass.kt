package er.sim.pass

import er.sim.ReportEvent
import er.sim.TickReport
import er.sim.WorldState

/**
 * Tells the board when a discovered city changes hands (issue #693, playtest #691).
 *
 * `city_discovered` was the only city event there was, so the game narrated with a bearing a city
 * its scouts had merely walked past, and said nothing at all when one was taken or lost. The tick
 * a city actually changed hands was indistinguishable from any other good tick, while the
 * scoreboard's `· N cities` suffix moved with no explanation anywhere.
 *
 * A city carries no owner by design (see `City`) — who holds it is `owner[city.hex]` — so this is
 * not a pass that watches an entity. It is a comparison across the tick: [before] records who held
 * each city's hex when the tick began, and [run] reports the ones that differ. That is also why it
 * runs LAST, after `CapturePass`: emission, fronts, decay and a falling capital can each move that
 * ground, and a comparison made earlier would miss whichever of them ran after it.
 *
 * Only cities that were already discovered when the tick began are reported. A city found this
 * tick is DiscoveryPass's news and gets its own sentence there; announcing an undiscovered one
 * would leak a city nobody has reached, which is the founding spec's visibility exception running
 * backwards.
 */
object CityCapturePass {
    /** Who held each discovered city's hex, by city id, as the tick began. */
    fun before(s: WorldState): Map<Int, Int> {
        if (s.cities.isEmpty()) return emptyMap()
        val held = HashMap<Int, Int>(s.cities.size)
        for (city in s.cities) {
            if (!city.discovered) continue
            held[city.id] = s.owner[city.hex].toInt()
        }
        return held
    }

    fun run(s: WorldState, before: Map<Int, Int>, r: TickReport) {
        if (before.isEmpty()) return

        for (city in s.cities) {
            val from = before[city.id] ?: continue // undiscovered when the tick began
            val to = s.owner[city.hex].toInt()
            if (to == from) continue

            // One event object shared by every report, exactly as DiscoveryPass does it: it is
            // immutable, and every reader takes the same five facts from it.
            val event = ReportEvent.CityCaptured(city.id, city.name, city.hex, toEmpireId = to, fromEmpireId = from)
            for (empire in s.empires) {
                if (empire.eliminated) continue
                r.empire(empire.id).events += event
            }
        }
    }
}
