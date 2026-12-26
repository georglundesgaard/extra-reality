package er.server

import er.sim.Empire
import er.sim.MapGen
import er.sim.OwnerPlane
import er.sim.TickReport
import er.sim.Tuning
import er.sim.WorldState

/**
 * The destructive world operations behind the /admin/world endpoints (round-6 Task 4), pure over
 * [WorldState]: each builds a FRESH state from the old one, so the caller can hold the old world
 * untouched until the new one is durably saved — the crash-safety half of the contract.
 *
 * Both preserve every empire's id, name and color: `accounts.empire_id` points at those ids, and a
 * reset that renumbered empires would silently unlink every account. Only the empires in `revive`
 * — those a live account plays — come back alive, eliminated ones included: a reset is a fresh war
 * among the same PLAYERS (issue #987). Every other empire, an orphan no account plays (a respawned
 * player's previous life, a seeded opponent's past lives), is kept eliminated with no ground and no
 * forces. Reviving them had given dev 10 living empires for 2 users: crowded starts, palette
 * clashes, and idle unpiloted armies stalling sieges (#946). [TickReport.touch] is driven over
 * EVERY chunk, not only painted ones: hexes that were owned and are now neutral changed too, and
 * a client must refetch them.
 */
object WorldOps {
    /** Same terrain and seed, the war rolled back: every empire in starting state at its own
     *  capital, no garrisons, no routes. `tick` carries over — the caller advances it. */
    fun restart(old: WorldState, t: Tuning, report: TickReport, revive: Set<Int>): WorldState {
        val fresh = WorldState(
            old.width, old.height,
            old.terrain.copyOf(), OwnerPlane(old.size), ByteArray(old.size),
            mutableListOf(), mutableListOf(), mutableListOf(),
            tick = old.tick, seed = old.seed, nextEntityId = 1,
        )
        for (e in old.empires.sortedBy { it.id }) {
            if (e.id in revive) Spawn.respawnAt(fresh, t, e.id, e.name, e.capitalHex, report, e.colorIndex)
        }
        keepOrphans(old, fresh, revive, keepCapital = true)
        touchAllChunks(fresh, report)
        return fresh
    }

    /** New terrain from [newSeed]; the same empires re-placed by the normal spawn rule. */
    fun regenerate(old: WorldState, t: Tuning, newSeed: Long, report: TickReport, revive: Set<Int>): WorldState {
        val fresh = MapGen.generate(newSeed, old.width, old.height)
        fresh.tick = old.tick
        for (e in old.empires.sortedBy { it.id }) {
            if (e.id in revive) Spawn.respawnFresh(fresh, t, e.id, e.name, report, e.colorIndex)
        }
        keepOrphans(old, fresh, revive, keepCapital = false)
        touchAllChunks(fresh, report)
        return fresh
    }

    /**
     * Every empire not revived, kept as an eliminated record (issue #987): its id stays taken (ids
     * are never reused), its name and color stay what the Log and scoreboard knew them by, and it
     * holds nothing. Added AFTER the revived ones are placed, so the orphans never influence where
     * a real player starts, then the list is put back in id order.
     *
     * Its capital survives a restart (same map, the hex still means what it meant) and not a
     * regenerate (issue #1002): on a new map the old hex indexes arbitrary ground, and the client
     * names eliminated empires' capitals as landmarks (#958) — so it becomes [Empire.NO_CAPITAL].
     */
    private fun keepOrphans(old: WorldState, fresh: WorldState, revive: Set<Int>, keepCapital: Boolean) {
        for (e in old.empires) {
            if (e.id in revive) continue
            fresh.empires += Empire(
                e.id, e.name, if (keepCapital) e.capitalHex else Empire.NO_CAPITAL,
                treasury = 0, eliminated = true, colorIndex = e.colorIndex,
            )
        }
        fresh.empires.sortBy { it.id }
    }

    private fun touchAllChunks(s: WorldState, report: TickReport) {
        var y = 0
        while (y < s.height) {
            var x = 0
            while (x < s.width) {
                report.touch(y * s.width + x, s.width)
                x += 64
            }
            y += 64
        }
    }
}
