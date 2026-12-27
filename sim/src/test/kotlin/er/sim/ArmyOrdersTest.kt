package er.sim

import kotlin.test.Test
import kotlin.test.assertEquals

/**
 * Recruit, reinforce, split and merge, each played through a whole tick.
 *
 * The world is 20×20 plains, all of it realm 1's at control 100, so the land pays 12 a tick.
 * IncomePass runs in the tick of the orders: without that income a realm that spends its last coin
 * on an army is bankrupt before the tick ends, and loses a tenth of what it just bought.
 */
class ArmyOrdersTest {
    private val t = Tuning()
    private val capital = Hexes.id(10, 10, 20)

    private fun world(treasury: Int = 5_000): WorldState {
        val s = WorldState.empty(20, 20, 1L)
        s.terrain.fill(Terrain.PLAINS.toByte())
        s.empires += Empire(1, "Aurora", capital, treasury)
        for (h in 0 until s.size) { s.owner[h] = 1; s.control[h] = 100 }
        return s
    }

    private fun WorldState.addArmy(counts: IntArray, hex: Int = capital, realm: Int = 1): Army =
        Army(nextEntityId++, realm, hex, counts).also { armies += it }

    private fun TickReport.applied(realm: Int = 1) =
        empire(realm).events.filterIsInstance<ReportEvent.OrderApplied>()

    private fun TickReport.rejections(realm: Int = 1) =
        empire(realm).events.filterIsInstance<ReportEvent.OrderRejected>().map { it.orderType to it.reason }

    // --- Reinforce ----------------------------------------------------------------------------

    @Test fun `a reinforce one coin short is refused, and the exact price buys it`() {
        for ((treasury, size) in listOf(499 to 100, 500 to 150)) {
            val s = world(treasury)
            val army = s.addArmy(UnitTypes.counts(infantry = 100))

            val r = TickPipeline.tick(s, listOf(ReinforceArmy(1, army.id, 50)), t)

            assertEquals(size, army.size, "treasury $treasury")
            assertEquals(if (size == 100) listOf("reinforce" to "cannot afford") else emptyList(), r.rejections())
            assertEquals(if (size == 100) emptyList() else listOf("reinforce"), r.applied().map { it.orderType })
        }
    }
}
