package er.server

import er.sim.Army
import er.sim.Empire
import er.sim.Hexes
import er.sim.Terrain
import er.sim.WorldState
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull

/**
 * The server copies the world through the snapshot codec on every tick, so whatever the snapshot
 * does not store is lost every tick, in the server and nowhere else. An army's stock and its
 * connection must survive a real one.
 */
class SupplyStateTest {
    /** The shared container keeps other classes' rows, as in [TickSchedulerTest]. */
    private fun cleanTables(deps: ServerDeps) {
        deps.ds.connection.use { c ->
            c.createStatement().use { st ->
                st.execute("DELETE FROM orders")
                st.execute("DELETE FROM ticks")
            }
        }
    }

    private fun isLand(s: WorldState, hex: Int) = s.terrain[hex].toInt() != Terrain.WATER

    /** Realm 1, holding its capital and nothing else; returns the capital. */
    private fun seedRealm(s: WorldState): Int {
        val capital = (0 until s.size).first { isLand(s, it) }
        s.owner[capital] = 1
        s.control[capital] = 100
        s.empires += Empire(id = 1, name = "Testland", capitalHex = capital, treasury = 5000)
        return capital
    }

    /** A land hex at least 30 hexes from every hex realm 1 owns. */
    private fun farFromHome(s: WorldState): Int {
        val owned = (0 until s.size).filter { s.owner[it] == 1 }
        return (s.size - 1 downTo 0).first { hex ->
            isLand(s, hex) && owned.all { Hexes.distance(it, hex, s.width) >= 30 }
        }
    }

    @Test fun `an army's stock and connection survive a tick of the server`() {
        val deps = testDeps()
        cleanTables(deps)
        val s = deps.world.state
        val capital = seedRealm(s)
        val army = Army(s.nextEntityId++, 1, capital, 100).also { s.armies += it }
        army.hex = farFromHome(s)
        army.stock = 5
        army.connected = false

        assertNotNull(TickScheduler(deps.cfg, deps.world, deps.repo, deps.events).runOneTick())

        val stored = assertNotNull(deps.repo.latestSnapshot())
        assertEquals(1L, stored.tick)
        val after = stored.armies.single { it.id == army.id }
        assertEquals(4, after.stock)       // stored with 5; cut off, the tick took one
        assertEquals(false, after.connected)
    }
}
