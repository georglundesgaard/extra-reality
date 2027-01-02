package er.sim

import java.util.SplittableRandom
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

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

    /** Realm 2, solvent and with an army of its own in the corner, out of reach of any battle. */
    private fun WorldState.addRival(counts: IntArray): Army {
        empires += Empire(2, "Borealis", 0, 5_000)
        owner[0] = 2; control[0] = 255.toByte()
        return addArmy(counts, hex = 0, realm = 2)
    }

    /** Untouched by upkeep, for armies too large for any treasury to pay. */
    private val free = (0 until UnitTypes.COUNT).fold(t) { tuning, id -> tuning.withUnitType(id) { it.copy(upkeep = 0) } }

    /**
     * [order] is refused with [reason], as an event and as a note, and the tick leaves the very
     * world it leaves with no order at all.
     */
    private fun assertRefused(
        order: Order, orderType: String, reason: String, tuning: Tuning = t, build: () -> WorldState,
    ) {
        val s = build()
        val r = TickPipeline.tick(s, listOf(order), tuning)
        assertEquals(listOf(orderType to reason), r.rejections(), "$order")
        assertEquals(emptyList(), r.applied(), "$order")
        assertTrue("$orderType: $reason" in r.empire(1).notes, "$order: ${r.empire(1).notes}")

        val untouched = build()
        TickPipeline.tick(untouched, emptyList(), tuning)
        assertContentEquals(Snapshot.encode(untouched), Snapshot.encode(s), "$order must change nothing")
    }

    // --- Recruit ------------------------------------------------------------------------------

    @Test fun `a recruit by type costs each type's price and reports its composition`() {
        val order = RecruitArmy(1, listOf(100, 50, 10))
        assertRefused(order, "recruit", "cannot afford") { world(treasury = 2_199) }

        val s = world(treasury = 2_200)
        val r = TickPipeline.tick(s, listOf(order), t)

        val army = s.armies.single()
        assertContentEquals(intArrayOf(100, 50, 10), army.counts)
        assertEquals(capital, army.hex)
        assertEquals(
            listOf(
                ReportEvent.OrderApplied(
                    "recruit", strength = 160, hex = capital, forceId = army.id,
                    counts = listOf(100, 50, 10), countsAfter = listOf(100, 50, 10),
                ),
            ),
            r.applied(),
        )
    }

    private val notAnArmy = listOf(
        listOf(-5, 10), listOf(0, 0, 0), listOf(1, 1, 1, 1), listOf(1, 1, 1, 0), emptyList(),
    )

    @Test fun `a recruit whose counts are no army is refused and costs nothing`() {
        for (counts in notAnArmy) {
            assertRefused(RecruitArmy(1, counts), "recruit", "strength must be positive") { world() }
        }
    }

    @Test fun `one number still means that many infantry`() {
        assertEquals(RecruitArmy(1, listOf(70, 0, 0)), RecruitArmy(1, 70))
        assertEquals(ReinforceArmy(1, 4, listOf(70, 0, 0)), ReinforceArmy(1, 4, 70))
    }

    // --- Reinforce ----------------------------------------------------------------------------

    @Test fun `a reinforce by type adds to the army at the capital`() {
        val s = world()
        val army = s.addArmy(UnitTypes.counts(infantry = 100, cavalry = 5))

        val r = TickPipeline.tick(s, listOf(ReinforceArmy(1, army.id, listOf(0, 20))), t)

        assertContentEquals(intArrayOf(100, 25, 0), army.counts)
        assertEquals(5_000 - 400 + 12 - 3, s.empire(1)!!.treasury)
        assertEquals(
            listOf(
                ReportEvent.OrderApplied(
                    "reinforce", strength = 20, hex = capital, forceId = army.id,
                    counts = listOf(0, 20, 0), countsAfter = listOf(100, 25, 0),
                ),
            ),
            r.applied(),
        )
    }

    @Test fun `a reinforce away from the capital, or of no units, is refused`() {
        assertRefused(ReinforceArmy(1, 1, listOf(0, 20)), "reinforce", "army not at capital") {
            world().also { it.addArmy(UnitTypes.counts(infantry = 100), hex = capital + 1) }
        }
        for (counts in notAnArmy) {
            assertRefused(ReinforceArmy(1, 1, counts), "reinforce", "amount must be positive") {
                world().also { it.addArmy(UnitTypes.counts(infantry = 100)) }
            }
        }
    }

    @Test fun `a reinforce that would pass Int is refused, and one that just fits is applied`() {
        fun nearlyFull() = world().also { it.addArmy(UnitTypes.counts(infantry = Int.MAX_VALUE - 47)) }
        assertRefused(ReinforceArmy(1, 1, listOf(0, 48)), "reinforce", "too many units", free, ::nearlyFull)

        val s = nearlyFull()
        TickPipeline.tick(s, listOf(ReinforceArmy(1, 1, listOf(0, 47))), free)
        assertEquals(Int.MAX_VALUE, s.armies.single().size)
    }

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

    // --- Disband ------------------------------------------------------------------------------

    @Test fun `a disbanded army is reported by type`() {
        val s = world()
        val army = s.addArmy(UnitTypes.counts(60, 30, 10))

        val r = TickPipeline.tick(s, listOf(DisbandArmy(1, army.id)), t)

        assertEquals(
            listOf(
                ReportEvent.OrderApplied(
                    "disband_army", strength = 100, hex = capital, forceId = army.id, counts = listOf(60, 30, 10),
                ),
            ),
            r.applied(),
        )
    }

    // --- Split --------------------------------------------------------------------------------

    private val eastFive = (1..5).map { capital + it }
    private val westThree = (1..3).map { capital - it }

    @Test fun `a detachment marches its own path in the tick it is made, and the parent keeps its own`() {
        val s = world()
        val parent = s.addArmy(UnitTypes.counts(infantry = 100, cavalry = 40))
        parent.path.addAll(westThree)
        val nextId = s.nextEntityId

        val r = TickPipeline.tick(s, listOf(SplitArmy(1, parent.id, listOf(0, 40), eastFive)), t)

        assertEquals(listOf(parent.id, nextId), s.armies.map { it.id })
        val detached = s.armies.last()
        assertEquals(1, detached.empireId)
        assertContentEquals(intArrayOf(0, 40, 0), detached.counts)
        assertEquals(eastFive.last(), detached.hex)
        assertContentEquals(intArrayOf(100, 0, 0), parent.counts)
        assertEquals(westThree.last(), parent.hex)
        assertEquals(
            listOf(
                ReportEvent.OrderApplied(
                    "split", strength = 40, hex = capital, forceId = parent.id,
                    counts = listOf(0, 40, 0), countsAfter = listOf(100, 0, 0), otherForceId = nextId,
                ),
            ),
            r.applied(),
        )
    }

    @Test fun `a detachment without a path stands where it was made`() {
        val s = world()
        val parent = s.addArmy(UnitTypes.counts(infantry = 100, cavalry = 40))
        parent.path.addAll(westThree)

        TickPipeline.tick(s, listOf(SplitArmy(1, parent.id, listOf(0, 40))), t)

        val detached = s.armies.last()
        assertContentEquals(intArrayOf(0, 40, 0), detached.counts)
        assertEquals(capital, detached.hex)
        assertTrue(detached.path.isEmpty())
        assertEquals(westThree.last(), parent.hex)
    }

    @Test fun `a detachment is made where the parent stands, not at the capital`() {
        val field = Hexes.id(4, 5, 20)
        val s = world()
        val parent = s.addArmy(UnitTypes.counts(infantry = 100, cavalry = 40), hex = field)

        val r = TickPipeline.tick(s, listOf(SplitArmy(1, parent.id, listOf(0, 40))), t)

        assertEquals(listOf(field, field), s.armies.map { it.hex })
        assertEquals(field, r.applied().single().hex)
    }

    @Test fun `a split that cannot be made changes nothing`() {
        fun splitOf(units: IntArray, take: List<Int>, reason: String) =
            assertRefused(SplitArmy(1, 1, take, eastFive), "split", reason) { world().also { it.addArmy(units) } }

        val mixed = UnitTypes.counts(infantry = 100, cavalry = 40)
        splitOf(mixed, listOf(0, 41), "not enough units")
        splitOf(UnitTypes.counts(infantry = 15), listOf(6), "half too small")
        splitOf(UnitTypes.counts(infantry = 15), listOf(10), "half too small")
        for (counts in notAnArmy + listOf(listOf(-1, 1))) splitOf(mixed, counts, "counts invalid")

        assertRefused(SplitArmy(1, 1, listOf(0, 40)), "split", "army not found or not owned") {
            world().also { it.addRival(mixed) }
        }
        assertRefused(SplitArmy(1, 99, listOf(0, 40)), "split", "army not found or not owned") { world() }
    }

    @Test fun `both halves of a split may hold exactly the fewest units`() {
        val s = world()
        s.addArmy(UnitTypes.counts(infantry = 20))
        TickPipeline.tick(s, listOf(SplitArmy(1, 1, listOf(10))), t)
        assertEquals(listOf(10, 10), s.armies.map { it.size })
    }

    @Test fun `a split never leaves an army of nobody, at the lowest floor there is`() {
        assertRefused(SplitArmy(1, 1, listOf(20)), "split", "half too small", Tuning(splitMinUnits = 1)) {
            world().also { it.addArmy(UnitTypes.counts(infantry = 20)) }
        }
    }

    @Test fun `the least half of a split cannot be set below one`() {
        for (floor in listOf(0, -3)) {
            val e = assertFailsWith<IllegalArgumentException> { Tuning(splitMinUnits = floor) }
            assertEquals("splitMinUnits is $floor, below 1", e.message)
        }
        assertEquals(1, Tuning(splitMinUnits = 1).splitMinUnits)
    }

    // --- Merge --------------------------------------------------------------------------------

    @Test fun `a merged army joins the other, which keeps its id and its path`() {
        val s = world()
        val joining = s.addArmy(UnitTypes.counts(infantry = 30, cavalry = 40))
        joining.path.addAll(eastFive)
        val into = s.addArmy(UnitTypes.counts(infantry = 100, siege = 10))
        into.path.addAll(westThree)

        val r = TickPipeline.tick(s, listOf(MergeArmies(1, joining.id, into.id)), t)

        assertEquals(listOf(into.id), s.armies.map { it.id })
        assertContentEquals(intArrayOf(130, 40, 10), into.counts)
        assertEquals(westThree.last(), into.hex)
        assertEquals(emptyList(), r.empire(1).events.filterIsInstance<ReportEvent.ForceLost>())
        assertEquals(
            listOf(
                ReportEvent.OrderApplied(
                    "merge", strength = 70, hex = capital, forceId = into.id,
                    counts = listOf(30, 40, 0), countsAfter = listOf(130, 40, 10), otherForceId = joining.id,
                ),
            ),
            r.applied(),
        )
    }

    @Test fun `a merge that cannot be made changes nothing`() {
        val hundred = UnitTypes.counts(infantry = 100)
        assertRefused(MergeArmies(1, 1, 2), "merge", "armies not on the same hex") {
            world().also { it.addArmy(hundred); it.addArmy(hundred, hex = capital + 1) }
        }
        assertRefused(MergeArmies(1, 1, 1), "merge", "cannot merge an army with itself") {
            world().also { it.addArmy(hundred) }
        }
        for (order in listOf(MergeArmies(1, 1, 2), MergeArmies(1, 2, 1), MergeArmies(1, 2, 2))) {
            assertRefused(order, "merge", "army not found or not owned") {
                world().also { it.addArmy(hundred); it.addRival(hundred) }
            }
        }
    }

    @Test fun `a merge that would pass Int is refused, and one that just fits is applied`() {
        fun two(cavalry: Int) = world().also {
            it.addArmy(UnitTypes.counts(infantry = 1_500_000_000))
            it.addArmy(UnitTypes.counts(cavalry = cavalry))
        }
        assertRefused(MergeArmies(1, 1, 2), "merge", "too many units", free) { two(cavalry = 647_483_648) }

        val s = two(cavalry = 647_483_647)
        TickPipeline.tick(s, listOf(MergeArmies(1, 1, 2)), free)
        assertEquals(Int.MAX_VALUE, s.armies.single().size)
    }

    @Test fun `an army merged away can take no more orders that tick`() {
        val s = world()
        val a = s.addArmy(UnitTypes.counts(infantry = 100))
        val b = s.addArmy(UnitTypes.counts(infantry = 100))

        val r = TickPipeline.tick(s, listOf(MergeArmies(1, a.id, b.id), MoveArmy(1, a.id, eastFive)), t)

        assertEquals(listOf("merge"), r.applied().map { it.orderType })
        assertEquals(listOf("move" to "army not found or not owned"), r.rejections())
        assertEquals(capital, s.armies.single().hex)
    }

    @Test fun `a joined army with no path stands, whatever path the army joining it had`() {
        val s = world()
        val joining = s.addArmy(UnitTypes.counts(infantry = 30))
        joining.path.addAll(eastFive)
        val into = s.addArmy(UnitTypes.counts(infantry = 100))

        TickPipeline.tick(s, listOf(MergeArmies(1, joining.id, into.id)), t)

        assertEquals(listOf(into.id), s.armies.map { it.id })
        assertEquals(capital, into.hex)
        assertTrue(into.path.isEmpty())
    }

    // --- The supply stock -----------------------------------------------------------------------

    /**
     * No refill. Every army here stands at home, on the capital, where a connected tick adds to its
     * stock; under this tuning the tick leaves the stock as the order left it, so these cases read
     * what the ORDER did.
     */
    private val still = t.copy(stockRefillPerTick = 0)

    @Test fun `a recruit starts with a full stock, connected`() {
        val s = world()
        TickPipeline.tick(s, listOf(RecruitArmy(1, 100)), t)
        val a = s.armies.single()
        assertEquals(t.stockMax, a.stockLevel(t))
        assertTrue(a.connected)
    }

    @Test fun `a reinforce brings a full stock, and the army's becomes the average by size`() {
        // (size, stock) reinforced by so many, and what the order leaves: the design's table, 4.1.
        val rows = listOf(
            Triple(100 to 0, 100, 8),       // (0 × 100 + 16 × 100) / 200
            Triple(100 to 4, 300, 13),      // (4 × 100 + 16 × 300) / 400
            Triple(100 to 3, 50, 7),        // (3 × 100 + 16 × 50) / 150 = 7.33
            Triple(300 to 16, 1, 16),
            Triple(1_000 to 0, 1, 0),       // 16 / 1,001 rounds down to nothing
        )
        for ((army, added, expected) in rows) {
            val s = world(treasury = 100_000)
            val a = s.addArmy(UnitTypes.counts(infantry = army.first)).also { it.stock = army.second }
            TickPipeline.tick(s, listOf(ReinforceArmy(1, a.id, added)), still)
            assertEquals(army.first + added, a.size, "$army reinforced by $added")
            assertEquals(expected, a.stock, "$army reinforced by $added")
        }
    }

    @Test fun `the tick's supply pass then counts a connected tick for the reinforced army as for any other`() {
        // The same rows under the default tuning: what the order left, and four more up to sixteen.
        val afterTheTick = listOf(Triple(100 to 0, 100, 12), Triple(100 to 4, 300, 16), Triple(300 to 16, 1, 16), Triple(1_000 to 0, 1, 4))
        for ((army, added, expected) in afterTheTick) {
            val s = world(treasury = 100_000)
            val a = s.addArmy(UnitTypes.counts(infantry = army.first)).also { it.stock = army.second }
            TickPipeline.tick(s, listOf(ReinforceArmy(1, a.id, added)), t)
            assertEquals(expected, a.stock, "$army reinforced by $added")
            assertTrue(a.connected)
        }
    }

    @Test fun `a reinforce does not touch the army's connection`() {
        // An army flagged as cut, standing on its own capital: the order leaves the flag as it is, so the
        // tick's supply pass is what finds the army connected, and reports the restoration.
        val s = world(treasury = 100_000)
        val a = s.addArmy(UnitTypes.counts(infantry = 100)).also { it.stock = 4; it.connected = false }
        val r = TickPipeline.tick(s, listOf(ReinforceArmy(1, a.id, 100)), t)
        assertTrue(a.connected)
        assertEquals(1, r.empire(1).events.count { it is ReportEvent.SupplyRestored })
    }

    @Test fun `a full army that is reinforced is full`() {
        val s = world()
        val a = s.addArmy(UnitTypes.counts(infantry = 100))
        assertEquals(Army.FULL_STOCK, a.stock)
        TickPipeline.tick(s, listOf(ReinforceArmy(1, a.id, 50)), still)
        assertEquals(t.stockMax, a.stockLevel(t))
    }

    @Test fun `reinforcements count by their number, whatever their type, and by what the tuning calls full`() {
        val s = world()
        val a = s.addArmy(UnitTypes.counts(infantry = 100)).also { it.stock = 0 }
        TickPipeline.tick(s, listOf(ReinforceArmy(1, a.id, listOf(0, 40, 10))), still.copy(stockMax = 9))
        assertEquals(3, a.stock)            // (0 × 100 + 9 × 50) / 150
    }

    @Test fun `a reinforce of a million at a stock of two thousand million does not wrap`() {
        val vast = (0 until UnitTypes.COUNT)
            .fold(Tuning(stockMax = Int.MAX_VALUE, stockRefillPerTick = 0)) { tuning, id -> tuning.withUnitType(id) { it.copy(upkeep = 0) } }
        val s = world(treasury = 20_000_000)
        val a = s.addArmy(UnitTypes.counts(infantry = 1_000_000)).also { it.stock = 2_000_000_000 }
        TickPipeline.tick(s, listOf(ReinforceArmy(1, a.id, 1_000_000)), vast)
        assertEquals(2_073_741_823, a.stock)  // (2,000,000,000 + 2,147,483,647) / 2, rounded down
    }

    @Test fun `a refused reinforce leaves the stock as it was`() {
        val s = world(treasury = 0)
        val a = s.addArmy(UnitTypes.counts(infantry = 100)).also { it.stock = 3 }
        val r = TickPipeline.tick(s, listOf(ReinforceArmy(1, a.id, 5_000)), still)
        assertEquals(listOf("reinforce" to "cannot afford"), r.rejections())
        assertEquals(3, a.stock)
    }

    /**
     * Choice 3 of round 12: the army that keeps its id keeps its own `connected`. At home the two are
     * connected in truth; realm 2's pair stands deep in realm 1's land, far from realm 2's one hex,
     * and is cut off in truth. The tick's supply pass then reports a change only for an army whose
     * own flag said otherwise.
     */
    @Test fun `a joined army keeps its own connection, and the tick reports only what is news to it`() {
        fun supplyNews(home: Boolean, intoConnected: Boolean): List<String> {
            val s = world()
            s.empires += Empire(2, "Borealis", 0, 5_000)
            s.owner[0] = 2; s.control[0] = 255.toByte()
            val realm = if (home) 1 else 2
            val hex = if (home) capital else Hexes.id(15, 15, 20)
            val into = s.addArmy(UnitTypes.counts(infantry = 100), hex = hex, realm = realm)
                .also { it.connected = intoConnected; it.stock = 9 }
            val joining = s.addArmy(UnitTypes.counts(infantry = 50), hex = hex, realm = realm)
                .also { it.connected = !intoConnected; it.stock = 9 }
            val r = TickPipeline.tick(s, listOf(MergeArmies(realm, joining.id, into.id)), t)
            assertEquals(listOf(into.id), s.armies.map { it.id })
            assertEquals(home, into.connected)
            assertEquals(if (home) 13 else 8, into.stock)
            return r.empire(realm).events.mapNotNull {
                when (it) {
                    is ReportEvent.SupplyCut -> "cut"
                    is ReportEvent.SupplyRestored -> "restored"
                    else -> null
                }
            }
        }
        assertEquals(emptyList(), supplyNews(home = true, intoConnected = true))
        assertEquals(listOf("restored"), supplyNews(home = true, intoConnected = false))
        assertEquals(listOf("cut"), supplyNews(home = false, intoConnected = true))
        assertEquals(emptyList(), supplyNews(home = false, intoConnected = false))
    }

    @Test fun `both halves of a split have the parent's stock and its connection`() {
        val s = world()
        val parent = s.addArmy(UnitTypes.counts(infantry = 100)).also { it.stock = 5; it.connected = false }
        val order = SplitArmy(1, parent.id, UnitTypes.counts(infantry = 40).toList())
        val r = TickPipeline.tick(s, listOf(order), still)
        val detached = s.armies.first { it.id == r.applied().single().otherForceId }
        assertEquals(listOf(5, 5), listOf(parent.stock, detached.stock))
        // Against the parent, not against false: the two agree whatever the rest of the tick makes of them.
        assertEquals(parent.connected, detached.connected)
    }

    @Test fun `a merge weighs the two stocks by size and rounds down`() {
        val s = world()
        val into = s.addArmy(UnitTypes.counts(infantry = 100)).also { it.stock = 4 }
        val joining = s.addArmy(UnitTypes.counts(cavalry = 50)).also { it.stock = 9; it.connected = false }
        TickPipeline.tick(s, listOf(MergeArmies(1, joining.id, into.id)), still)
        assertEquals(5, into.stock)          // (4 × 100 + 9 × 50) / 150 = 5.67
        assertTrue(into.connected)           // the joined army keeps its own
    }

    @Test fun `a merge counts a full army as the most the tuning allows`() {
        val s = world()
        val into = s.addArmy(UnitTypes.counts(infantry = 100)).also { it.stock = 0 }
        val joining = s.addArmy(UnitTypes.counts(infantry = 100))
        assertEquals(Army.FULL_STOCK, joining.stock)
        TickPipeline.tick(s, listOf(MergeArmies(1, joining.id, into.id)), still)
        assertEquals(8, into.stock)
    }

    /**
     * Carries out one order and nothing else of the tick. A whole tick cannot show what the two cases
     * below pin: its supply pass turns every marker into a number before anyone can look.
     */
    private fun applyAlone(s: WorldState, order: Order) {
        val apply = TickPipeline::class.java.getDeclaredMethod(
            "applyOrder", WorldState::class.java, Order::class.java, Tuning::class.java, TickReport::class.java,
        )
        apply.isAccessible = true
        val r = TickReport(s.tick)
        apply.invoke(TickPipeline, s, order, t, r)
        assertEquals(emptyList(), r.rejections())
    }

    @Test fun `a detachment of an army that has never ticked holds the marker, not a number`() {
        val s = world()
        val parent = s.addArmy(UnitTypes.counts(infantry = 100))
        applyAlone(s, SplitArmy(1, parent.id, listOf(40)))
        assertEquals(listOf(Army.FULL_STOCK, Army.FULL_STOCK), s.armies.map { it.stock })
    }

    @Test fun `a merge of two armies that have never ticked leaves a number, not the marker`() {
        val s = world()
        val into = s.addArmy(UnitTypes.counts(infantry = 100))
        val joining = s.addArmy(UnitTypes.counts(infantry = 50))
        applyAlone(s, MergeArmies(1, joining.id, into.id))
        assertEquals(listOf(t.stockMax), s.armies.map { it.stock })
    }

    @Test fun `a merge of two huge armies weighs their stocks without overflow`() {
        val s = world()
        val into = s.addArmy(UnitTypes.counts(infantry = 1_500_000_000)).also { it.stock = 16 }
        val joining = s.addArmy(UnitTypes.counts(infantry = 600_000_000)).also { it.stock = 1 }
        TickPipeline.tick(s, listOf(MergeArmies(1, joining.id, into.id)), free.copy(stockRefillPerTick = 0))
        assertEquals(11, into.stock)         // 24,600,000,000 / 2,100,000,000 = 11.71
    }

    /** No order leads here; a stored world that already holds two empty armies must still tick. */
    @Test fun `a merge of two armies of nobody is applied, and the joined army keeps its stock`() {
        for ((stock, level) in listOf(5 to 5, Army.FULL_STOCK to t.stockMax)) {
            val s = world()
            val into = s.addArmy(UnitTypes.counts()).also { it.stock = stock }
            val joining = s.addArmy(UnitTypes.counts()).also { it.stock = 9 }
            val r = TickPipeline.tick(s, listOf(MergeArmies(1, joining.id, into.id)), still)
            assertEquals(
                listOf(
                    ReportEvent.OrderApplied(
                        "merge", strength = 0, hex = capital, forceId = into.id,
                        counts = listOf(0, 0, 0), countsAfter = listOf(0, 0, 0), otherForceId = joining.id,
                    )
                ),
                r.applied(),
            )
            assertEquals(level, into.stock)
        }
    }

    // --- Which reason comes first ---------------------------------------------------------------

    @Test fun `a split with two things wrong is refused for the first of them`() {
        val mixed = UnitTypes.counts(infantry = 100, cavalry = 40)
        // Another realm's army, before the counts.
        assertRefused(SplitArmy(1, 1, listOf(-1)), "split", "army not found or not owned") {
            world().also { it.addRival(mixed) }
        }
        // A negative count, before the 41 cavalry the army does not have.
        assertRefused(SplitArmy(1, 1, listOf(-1, 41)), "split", "counts invalid") {
            world().also { it.addArmy(mixed) }
        }
        // More than the army has, before the half that would be left.
        assertRefused(SplitArmy(1, 1, listOf(16)), "split", "not enough units") {
            world().also { it.addArmy(UnitTypes.counts(infantry = 15)) }
        }
    }

    @Test fun `a reinforce with two things wrong is refused for the first of them`() {
        val hundred = UnitTypes.counts(infantry = 100)
        // Another realm's army, before its standing away from the capital.
        assertRefused(ReinforceArmy(1, 1, 50), "reinforce", "army not found or not owned") {
            world().also { it.addRival(hundred) }
        }
        // Away from the capital, before the units that are none.
        assertRefused(ReinforceArmy(1, 1, 0), "reinforce", "army not at capital") {
            world().also { it.addArmy(hundred, hex = capital + 1) }
        }
    }

    @Test fun `a realm that does not own its capital hex cannot reinforce`() {
        val hundred = UnitTypes.counts(infantry = 100)
        // Held by nobody.
        assertRefused(ReinforceArmy(1, 1, 50), "reinforce", "capital not owned") {
            world().also { it.addArmy(hundred); it.owner[capital] = 0; it.control[capital] = 0 }
        }
        // Held by a rival, whose own army is far away.
        assertRefused(ReinforceArmy(1, 1, 50), "reinforce", "capital not owned") {
            world().also { it.addArmy(hundred); it.addRival(hundred); it.owner[capital] = 2 }
        }
    }

    @Test fun `a reinforce is refused for the first thing wrong with it, in the sim's order`() {
        val hundred = UnitTypes.counts(infantry = 100)
        // The realm, before an army that does not exist.
        assertRefused(ReinforceArmy(1, 77, 50), "reinforce", "empire not found or eliminated") {
            world().also { it.empires[0].eliminated = true }
        }
        // The army's hex, before the capital's owner.
        assertRefused(ReinforceArmy(1, 1, 50), "reinforce", "army not at capital") {
            world().also { it.addArmy(hundred, hex = capital + 1); it.owner[capital] = 0; it.control[capital] = 0 }
        }
        // The capital's owner, before the units that are none.
        assertRefused(ReinforceArmy(1, 1, 0), "reinforce", "capital not owned") {
            world().also { it.addArmy(hundred); it.owner[capital] = 0; it.control[capital] = 0 }
        }
        // The size limit, before the treasury.
        assertRefused(ReinforceArmy(1, 1, 100), "reinforce", "too many units", free) {
            world(treasury = 0).also { it.addArmy(UnitTypes.counts(infantry = Int.MAX_VALUE - 10)) }
        }
    }

    @Test fun `a recruit on a capital hex the realm does not own is refused as before`() {
        assertRefused(RecruitArmy(1, 50), "recruit", "capital not owned") {
            world().also { it.owner[capital] = 0; it.control[capital] = 0 }
        }
    }

    @Test fun `a reinforce too large for the army is refused for that before its price`() {
        assertRefused(ReinforceArmy(1, 1, listOf(0, 48)), "reinforce", "too many units", free) {
            world(treasury = 959).also { it.addArmy(UnitTypes.counts(infantry = Int.MAX_VALUE - 47)) }
        }
    }

    @Test fun `a merge too large for one army is refused for that last`() {
        val huge = UnitTypes.counts(infantry = 1_500_000_000)
        assertRefused(MergeArmies(1, 1, 2), "merge", "army not found or not owned", free) {
            world().also { it.addArmy(huge); it.addRival(huge) }
        }
        assertRefused(MergeArmies(1, 1, 1), "merge", "cannot merge an army with itself", free) {
            world().also { it.addArmy(huge) }
        }
        assertRefused(MergeArmies(1, 1, 2), "merge", "armies not on the same hex", free) {
            world().also { it.addArmy(huge); it.addArmy(huge, hex = capital + 1) }
        }
    }

    // --- Conservation -------------------------------------------------------------------------

    /** The steps from [from] towards [to], at most [most] of them. */
    private fun steps(from: Int, to: Int, most: Int): List<Int> {
        val around = IntArray(6)
        return generateSequence(from) { h ->
            if (h == to) return@generateSequence null
            val n = Hexes.neighbors(h, 20, 20, around)
            around.take(n).minBy { Hexes.distance(it, to, 20) }
        }.drop(1).take(most).toList()
    }

    private fun shuffleOrders(s: WorldState, rng: SplittableRandom): List<Order> = List(6) {
        val army = s.armies[rng.nextInt(s.armies.size)]
        // Mostly to the capital, so that armies meet again; sometimes a path that starts nowhere near.
        val path = when (rng.nextInt(8)) {
            0 -> listOf(rng.nextInt(s.size))
            1, 2 -> steps(army.hex, rng.nextInt(s.size), 1 + rng.nextInt(12))
            else -> steps(army.hex, capital, 20)
        }
        when (rng.nextInt(5)) {
            0, 1 -> SplitArmy(
                1, army.id, army.counts.map { rng.nextInt(it + 2) - if (rng.nextInt(20) == 0) 1 else 0 },
                if (rng.nextBoolean()) path else emptyList(),
            )
            2, 3 -> {
                val here = s.armies.filter { it.hex == army.hex }
                val into = if (rng.nextInt(4) == 0) rng.nextInt(s.nextEntityId + 1) else here[rng.nextInt(here.size)].id
                MergeArmies(1, army.id, into)
            }
            else -> MoveArmy(1, army.id, path)
        }
    }

    /** 200 ticks of splits, merges and marches; returns the armies as they stood after each. */
    private fun shuffle(): List<List<List<Any>>> {
        val s = world(treasury = 1_000_000)
        s.addArmy(UnitTypes.counts(300, 200, 100))
        val rng = SplittableRandom(26L)
        val seen = mutableMapOf<String, Int>()
        val history = (1..200).map { tick ->
            val r = TickPipeline.tick(s, shuffleOrders(s, rng), t)

            val total = (0 until UnitTypes.COUNT).map { type -> s.armies.sumOf { it.counts[type] } }
            assertEquals(listOf(300, 200, 100), total, "tick $tick")
            assertTrue(s.armies.all { it.size >= t.splitMinUnits }, "tick $tick: ${s.armies.map { it.size }}")

            r.applied().forEach { seen.merge("${it.orderType} applied", 1, Int::plus) }
            r.rejections().forEach { (type, _) -> seen.merge("$type rejected", 1, Int::plus) }
            s.armies.map { listOf(it.id, it.hex, it.counts.toList(), it.path.toList()) }
        }
        for (what in listOf("split applied", "split rejected", "merge applied", "merge rejected", "move applied")) {
            assertTrue((seen[what] ?: 0) >= 20, "the shuffle must hold enough of each to mean anything: $seen")
        }
        return history
    }

    @Test fun `splitting and merging conserve every unit, the same way twice`() {
        assertEquals(shuffle(), shuffle())
    }
}
