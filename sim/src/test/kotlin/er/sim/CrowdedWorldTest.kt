package er.sim

import er.sim.pass.BattlePass
import er.sim.pass.IncomePass
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/**
 * Realm ids that go wrong in a narrow read: 200 as a signed byte, 257 as realm 1 under an 8-bit
 * mask, 40,000 as a signed 16-bit value.
 */
val CROWDED_IDS = intArrayOf(1, 200, 257, 40_000)

private const val CROWDED_WIDTH = 40
private const val CROWDED_HEIGHT = 12
private const val BAND_WIDTH = 10

/** 40×12 plains. Four realms side by side, each a band ten hexes wide. */
fun crowdedWorld(): WorldState {
    val s = WorldState.empty(CROWDED_WIDTH, CROWDED_HEIGHT, 7L)
    s.terrain.fill(Terrain.PLAINS.toByte())
    s.control.fill(100)
    for (h in 0 until s.size) s.owner[h] = CROWDED_IDS[Hexes.x(h, s.width) / BAND_WIDTH]
    for ((band, id) in CROWDED_IDS.withIndex()) {
        val capital = Hexes.id(BAND_WIDTH * band + 5, 6, s.width)
        s.empires += Empire(id, "Realm $id", capital, 1000)
        s.armies += Army(s.nextEntityId++, id, capital, 100)
    }
    return s
}

fun capitalOf(s: WorldState, realmId: Int): Int = s.empire(realmId)!!.capitalHex

class CrowdedWorldTest {
    @Test fun `each realm is paid for its own land and nobody else's`() {
        val s = crowdedWorld(); val r = TickReport(s.tick)
        IncomePass.run(s, Tuning(), r)
        // 120 plains hexes × 3, divided by 100
        for (id in CROWDED_IDS) assertEquals(3, r.empire(id).income, "realm $id")
    }

    @Test fun `a realm stands at home on its own land against the realm 256 below it`() {
        val s = crowdedWorld()
        assertTrue(BattlePass.atHome(s, capitalOf(s, 257), own = 257, x = 1))
        assertFalse(BattlePass.trespassing(s, capitalOf(s, 257), own = 257, x = 1))
    }

    @Test fun `twenty ticks run with the invariants on, twice the same`() {
        fun war() = crowdedWorld().also { s -> repeat(20) { TickPipeline.tick(s, emptyList(), Tuning()) } }
        val a = war(); val b = war()
        assertEquals(a.owner, b.owner)
        assertContentEquals(a.control, b.control)
        assertTrue(a.owner.toIntArray().toSet().containsAll(CROWDED_IDS.toList()))
    }

    @Test fun `a war saved and loaded mid-way ends as the unbroken war does`() {
        val whole = crowdedWorld().also { s -> repeat(20) { TickPipeline.tick(s, emptyList(), Tuning()) } }
        val half = crowdedWorld().also { s -> repeat(10) { TickPipeline.tick(s, emptyList(), Tuning()) } }
        val resumed = Snapshot.decode(Snapshot.encode(half)).also { s -> repeat(10) { TickPipeline.tick(s, emptyList(), Tuning()) } }
        assertEquals(whole.owner, resumed.owner)
        assertContentEquals(whole.control, resumed.control)
    }

    @Test fun `a war of mixed armies saved and loaded mid-way ends as the unbroken war does`() {
        fun start() = crowdedWorld().also { s ->
            s.armies.replaceAll { Army(it.id, it.empireId, it.hex, UnitTypes.counts(40, 40, 20), it.path) }
        }
        fun counts(s: WorldState) = s.armies.map { it.id to it.counts.toList() }
        val whole = start().also { s -> repeat(20) { TickPipeline.tick(s, emptyList(), Tuning()) } }
        val half = start().also { s -> repeat(10) { TickPipeline.tick(s, emptyList(), Tuning()) } }
        val resumed = Snapshot.decode(Snapshot.encode(half)).also { s -> repeat(10) { TickPipeline.tick(s, emptyList(), Tuning()) } }
        assertEquals(CROWDED_IDS.size, whole.armies.size)
        assertEquals(counts(whole), counts(resumed))
        assertEquals(whole.owner, resumed.owner)
        assertContentEquals(whole.control, resumed.control)
    }

    @Test fun `a war of armies low on supplies saved and loaded mid-way ends as the unbroken war does`() {
        // No refill: every army here stands on its own capital, where a connected tick would fill its
        // stock before the save and leave nothing for the snapshot to lose.
        val noRefill = Tuning(stockRefillPerTick = 0)
        fun start() = crowdedWorld().also { s -> s.armies.forEach { it.stock = 3 } }
        fun supplies(s: WorldState) = s.armies.map { Triple(it.id, it.stock, it.connected) }
        val whole = start().also { s -> repeat(20) { TickPipeline.tick(s, emptyList(), noRefill) } }
        val half = start().also { s -> repeat(10) { TickPipeline.tick(s, emptyList(), noRefill) } }
        val resumed = Snapshot.decode(Snapshot.encode(half)).also { s -> repeat(10) { TickPipeline.tick(s, emptyList(), noRefill) } }
        assertEquals(CROWDED_IDS.size, whole.armies.size)
        assertEquals(List(CROWDED_IDS.size) { 3 }, whole.armies.map { it.stock })
        assertEquals(supplies(whole), supplies(resumed))
        assertEquals(whole.owner, resumed.owner)
        assertContentEquals(whole.control, resumed.control)
    }
}
