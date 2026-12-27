package er.sim

import er.sim.pass.ArmySupplyPass
import er.sim.pass.ForceKind
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class TickPipelineTest {
    private fun world(): WorldState {
        val s = WorldState.empty(30, 30, 5L)
        s.terrain.fill(Terrain.PLAINS.toByte())
        val cap = Hexes.id(5, 5, 30)
        s.empires += Empire(1, "A", cap, 10_000)
        s.owner[cap] = 1; s.control[cap] = 255.toByte()
        return s
    }

    /**
     * Issue #693, and the reason this lives at the PIPELINE level rather than only on the pass:
     * deleting `CityCapturePass.run(...)` from the tick left every one of the pass's own nine tests
     * green, because they call the pass directly. A pass nothing runs reports nothing, which is the
     * exact shape of the defect the issue describes.
     *
     * Driven through a real ownership flip — an enemy army standing on a barely-held city hex, so
     * EmissionPass takes it — rather than by writing `owner` by hand, so the snapshot's placement
     * around the whole tick is what is being tested and not just the comparison.
     */
    @Test fun `a city changing hands during a tick reaches the report`() {
        val s = world()
        val cityHex = Hexes.id(12, 12, 30)
        s.empires += Empire(2, "B", Hexes.id(25, 25, 30), 10_000)
        s.owner[Hexes.id(25, 25, 30)] = 2; s.control[Hexes.id(25, 25, 30)] = 255.toByte()
        s.cities += City(1, "Karsk", cityHex, discovered = true, discoveredBy = 1)
        s.owner[cityHex] = 1; s.control[cityHex] = 1
        s.armies += Army(50, empireId = 2, hex = cityHex, strength = 200)

        val r = TickPipeline.tick(s, emptyList(), Tuning())

        assertEquals(2, s.owner[cityHex], "the fixture must actually flip the hex")
        val taken = r.empire(1).events.filterIsInstance<ReportEvent.CityCaptured>().single()
        assertEquals("Karsk", taken.name)
        assertEquals(2, taken.toEmpireId)
        assertEquals(1, taken.fromEmpireId)
        // The loser hears it too — the empire the issue is about.
        assertEquals(1, r.empire(2).events.filterIsInstance<ReportEvent.CityCaptured>().size)
    }

    /**
     * Issue #774: an empire being eliminated is told to every empire in the world, and an empire
     * being BORN was told to nobody but itself — the same board change, narrated only one way.
     * The flag lives on the empire (and in the snapshot) because the creation happens BETWEEN
     * ticks, on the respawn route, and the news has to survive until the next tick runs.
     */
    @Test fun `a newly placed empire is announced to every living empire, once`() {
        val s = world()
        val rival = Empire(2, "B", Hexes.id(25, 25, 30), 10_000)
        rival.announced = false
        s.empires += rival
        s.owner[rival.capitalHex] = 2; s.control[rival.capitalHex] = 255.toByte()

        val first = TickPipeline.tick(s, emptyList(), Tuning())

        assertEquals(
            listOf(2),
            first.empire(1).events.filterIsInstance<ReportEvent.EmpireCreated>().map { it.empireId },
            "the empire already on the board hears about the new one"
        )
        assertEquals(1, first.empire(2).events.filterIsInstance<ReportEvent.EmpireCreated>().size,
            "and so does the empire itself")
        assertTrue(s.empire(2)!!.announced, "the world has now been told")

        val second = TickPipeline.tick(s, emptyList(), Tuning())
        assertTrue(second.empire(1).events.filterIsInstance<ReportEvent.EmpireCreated>().isEmpty(),
            "news, not a standing fact: the next tick says nothing")
    }

    /**
     * Issue #935: the placement happens BETWEEN ticks, and until the next one ran the news reached
     * nobody at all — the respawn route stored the previous tick's report and broadcast nothing.
     * The server now tells it at placement time, which it can only do without inventing a second
     * wording by calling the same rule this pipeline runs.
     */
    @Test fun `announceNewEmpires is the rule itself, callable between ticks`() {
        val s = world()
        val rival = Empire(2, "B", Hexes.id(25, 25, 30), 10_000)
        rival.announced = false
        s.empires += rival

        val r = TickReport(s.tick)
        TickPipeline.announceNewEmpires(s, r)

        assertEquals(listOf(2), r.empire(1).events.filterIsInstance<ReportEvent.EmpireCreated>().map { it.empireId })
        assertEquals(1, r.empire(2).events.filterIsInstance<ReportEvent.EmpireCreated>().size)
        assertTrue(s.empire(2)!!.announced, "and the flag is cleared, so the next tick does not repeat it")
    }

    @Test fun `a tick after a between-ticks announcement says nothing about it again`() {
        // The half that makes the flag load-bearing: told once, by whoever told it first.
        val s = world()
        val rival = Empire(2, "B", Hexes.id(25, 25, 30), 10_000)
        rival.announced = false
        s.empires += rival
        s.owner[rival.capitalHex] = 2; s.control[rival.capitalHex] = 255.toByte()
        TickPipeline.announceNewEmpires(s, TickReport(s.tick))

        val r = TickPipeline.tick(s, emptyList(), Tuning())

        assertTrue(r.empire(1).events.filterIsInstance<ReportEvent.EmpireCreated>().isEmpty(),
            "the tick must not announce an empire the spawn path already announced")
    }

    @Test fun `an empire the world already knows about is announced to nobody`() {
        val s = world()
        s.empires += Empire(2, "B", Hexes.id(25, 25, 30), 10_000)

        val r = TickPipeline.tick(s, emptyList(), Tuning())

        assertTrue(r.empire(1).events.filterIsInstance<ReportEvent.EmpireCreated>().isEmpty())
    }

    @Test fun `recruit order creates an army at the capital`() {
        val s = world()
        val r = TickPipeline.tick(s, listOf(RecruitArmy(1, strength = 100)), Tuning())
        assertEquals(1, s.armies.size)
        assertEquals(s.empire(1)!!.capitalHex, s.armies[0].hex)
        assertTrue(s.empire(1)!!.treasury < 10_000)
        assertEquals(1L, s.tick)
        assertTrue(r.changedChunks.isNotEmpty())
    }

    @Test fun `unaffordable order is skipped with a note`() {
        val s = world(); s.empire(1)!!.treasury = 5
        TickPipeline.tick(s, listOf(RecruitArmy(1, 100)), Tuning())
        assertEquals(0, s.armies.size)
    }

    @Test fun `full determinism - same snapshot and orders give identical bytes`() {
        val s1 = world(); val s2 = Snapshot.decode(Snapshot.encode(s1))
        val orders = listOf(RecruitArmy(1, 100))
        repeat(5) {
            TickPipeline.tick(s1, if (s1.tick == 0L) orders else emptyList(), Tuning())
            TickPipeline.tick(s2, if (s2.tick == 0L) orders else emptyList(), Tuning())
        }
        assertContentEquals(Snapshot.encode(s1), Snapshot.encode(s2))
    }

    @Test fun `unanchored conquest reverts within k ticks`() {
        val s = world()
        // paint a far blob owned by 1, way beyond supplyFreeRadius, no garrison
        val far = Hexes.id(28, 28, 30)
        s.owner[far] = 1; s.control[far] = 60.toByte()
        val t = Tuning(supplyFreeRadius = 5, decayPerTick = 30)
        repeat(3) { TickPipeline.tick(s, emptyList(), t) }
        assertEquals(0, s.owner[far])
    }

    @Test fun `invariant violation throws`() {
        val s = world()
        s.control[Hexes.id(9, 9, 30)] = 50   // control>0 but owner==0
        kotlin.test.assertFailsWith<IllegalStateException> {
            TickPipeline.tick(s, emptyList(), Tuning())
        }
    }
    /**
     * Round-7 Task 4: the pass ORDER, pinned by behaviour rather than by reading the file.
     *
     * DiscoveryPass runs after movement, emission and fronts, so a city an army reaches this tick
     * is found this tick — not next. An order that put discovery before movement would leave the
     * player who marched onto a city looking at nothing until the following tick, which is exactly
     * the beat the feature exists for.
     */
    @Test fun `a city is discovered on the tick the army arrives beside it`() {
        val s = WorldState.empty(20, 10, seed = 3L)
        s.terrain.fill(Terrain.PLAINS.toByte())
        s.empires += Empire(1, "A", capitalHex = 0, treasury = 10_000)
        val city = City(1, "Karsk", hex = 45)
        s.cities += city
        // TWO hexes out, with a path that closes the gap this tick. The distance is asserted
        // rather than assumed: the first cut started the army at `beside + 1`, which for this hex
        // on a 20-wide map IS the city hex — so the postcondition held before the pass under test
        // ran and the pin was green wherever DiscoveryPass sat (#663 review).
        val out = IntArray(6)
        Hexes.neighbors(45, s.width, s.height, out)
        val beside = out[0]
        val start = beside - 1
        assertEquals(2, Hexes.distance(start, 45, s.width), "the army must start OUT of discovery range")
        val army = Army(1, empireId = 1, hex = start, strength = 100)
        army.path.addAll(listOf(beside))
        s.armies += army
        assertFalse(city.discovered, "and undiscovered before the tick")

        val r = TickPipeline.tick(s, emptyList(), Tuning())

        assertTrue(city.discovered, "the city must be found on the tick the army gets there")
        assertEquals(1, city.discoveredBy)
        assertEquals(0L, city.discoveredTick, "discoveredTick is the tick the pass ran in")
        assertTrue(
            r.empire(1).events.any { it is ReportEvent.CityDiscovered },
            "and the tick's report must carry the news"
        )
    }

    // --- Round 11 Task 2: recruiting and reinforcing cost what the type table says -----------

    @Test fun `recruiting and reinforcing charge infantry's cost per unit`() {
        val s = world()
        s.armies += Army(50, empireId = 1, hex = s.empire(1)!!.capitalHex, strength = 100)
        val t = Tuning(incomeDivisor = 1_000_000)
            .withUnitType(UnitTypes.INFANTRY) { it.copy(cost = 7, upkeep = 0) }

        TickPipeline.tick(s, listOf(RecruitArmy(1, 100), ReinforceArmy(1, 50, 30)), t)

        assertEquals(10_000 - 130 * 7, s.empire(1)!!.treasury)
        assertEquals(listOf(130, 100), s.armies.sortedByDescending { it.id == 50 }.map { it.size })
    }

    @Test fun `an order whose cost passes Int is refused, not wrapped into a bargain`() {
        val s = world()
        s.armies += Army(50, empireId = 1, hex = s.empire(1)!!.capitalHex, strength = 100)

        val r = TickPipeline.tick(
            s, listOf(RecruitArmy(1, 300_000_000), ReinforceArmy(1, 50, 300_000_000)), Tuning(),
        )

        assertEquals(
            listOf("recruit" to "cannot afford", "reinforce" to "cannot afford"),
            r.empire(1).events.filterIsInstance<ReportEvent.OrderRejected>().map { it.orderType to it.reason },
        )
        assertEquals(100, s.armies.single().size)
    }

    // --- Round 12 Task 3: armies live on a supply stock ---------------------------------------

    /** Plains with realm 1's capital at (1, [capitalY]) and the ground that [mine] picks held at control 255. */
    private fun plains(width: Int, height: Int, treasury: Int, capitalY: Int, mine: (Int, Int) -> Boolean): WorldState {
        val s = WorldState.empty(width, height, 5L)
        s.terrain.fill(Terrain.PLAINS.toByte())
        s.empires += Empire(1, "A", Hexes.id(1, capitalY, width), treasury)
        for (y in 0 until height) for (x in 0 until width) if (mine(x, y)) {
            s.owner[Hexes.id(x, y, width)] = 1
            s.control[Hexes.id(x, y, width)] = 255.toByte()
        }
        return s
    }

    /** [ArmySupplyPass]'s own test world: columns 0 to 5 of 40 around the capital, and money enough. */
    private fun front() = plains(40, 9, treasury = 100, capitalY = 4) { x, _ -> x <= 5 }

    /** The capital's hex and nothing else, which pays nothing, and an empty treasury. */
    private fun pauper() = plains(40, 9, treasury = 0, capitalY = 4) { x, y -> x == 1 && y == 4 }

    private fun WorldState.army(x: Int, y: Int, size: Int, stock: Int = Army.FULL_STOCK, connected: Boolean = true): Army =
        Army(nextEntityId++, 1, Hexes.id(x, y, width), size).also {
            it.stock = stock
            it.connected = connected
            armies += it
        }

    private inline fun <reified T : ReportEvent> TickReport.of(): List<T> = empire(1).events.filterIsInstance<T>()

    @Test fun `an army is cut off on the tick its line decays, not the next`() {
        // Column 45 is beyond supplyFreeRadius and held by one point, which the land rule takes.
        val s = plains(80, 5, treasury = 1_000, capitalY = 2) { x, _ -> x <= 60 }
        for (y in 0 until 5) s.control[Hexes.id(45, y, 80)] = 1
        val a = s.army(58, 2, 100)

        val r = TickPipeline.tick(s, emptyList(), Tuning())

        assertTrue((0 until 5).all { s.owner[Hexes.id(45, it, 80)] == 0 }, "the line must break this tick")
        assertEquals(listOf(ReportEvent.SupplyCut(a.id, a.hex, 15)), r.of<ReportEvent.SupplyCut>())
    }

    @Test fun `an army starved to nothing is lost once, to starvation`() {
        val s = front()
        val a = s.army(30, 4, 1, stock = 0, connected = false)
        val r = TickPipeline.tick(s, emptyList(), Tuning())
        assertEquals(
            listOf(ReportEvent.ForceLost(ForceKind.ARMY, a.id, a.hex, "starvation")),
            r.of<ReportEvent.ForceLost>(),
        )
        assertTrue(s.armies.isEmpty())
    }

    @Test fun `bankruptcy and starvation both take their tenth`() {
        val s = pauper()
        val a = s.army(30, 4, 100, stock = 0, connected = false)
        val r = TickPipeline.tick(s, emptyList(), Tuning())
        assertTrue(r.of<ReportEvent.Economy>().single().bankrupt)
        assertEquals(81, a.size)                 // 10 of 100, then 9 of 90
        assertEquals(9, r.of<ReportEvent.Starving>().single().loss)
    }

    /** A guard: it passes before the supply pass is in the tick. */
    @Test fun `an army bankrupted to nothing is bankruptcy's, not starvation's`() {
        val s = pauper()
        val a = s.army(30, 4, 1, stock = 0, connected = false)
        val r = TickPipeline.tick(s, emptyList(), Tuning())
        assertEquals(
            listOf(ReportEvent.ForceLost(ForceKind.ARMY, a.id, a.hex, "bankruptcy")),
            r.of<ReportEvent.ForceLost>(),
        )
        assertTrue(r.of<ReportEvent.Starving>().isEmpty())
    }

    @Test fun `a realm without its capital is out on the tick its last army starves`() {
        val s = plains(40, 9, treasury = 100, capitalY = 4) { _, _ -> false }
        val a = s.army(38, 4, 1, stock = 0, connected = false)
        val r = TickPipeline.tick(s, emptyList(), Tuning())
        assertEquals(1, r.of<ReportEvent.Starving>().single().loss)
        assertEquals(
            listOf(ReportEvent.ForceLost(ForceKind.ARMY, a.id, a.hex, "starvation")),
            r.of<ReportEvent.ForceLost>(),
        )
        assertEquals(listOf(ReportEvent.EmpireEliminated(1)), r.of<ReportEvent.EmpireEliminated>())
        assertTrue(s.empire(1)!!.eliminated)
    }

    @Test fun `in a world from before supply only the army that is cut off reports anything`() {
        val s = front()
        val home = s.army(3, 4, 100)
        val far = s.army(30, 4, 100)
        val r = TickPipeline.tick(s, emptyList(), Tuning())
        val supply = r.empire(1).events.filter {
            it is ReportEvent.SupplyCut || it is ReportEvent.SupplyRestored || it is ReportEvent.Starving
        }
        assertEquals(listOf<ReportEvent>(ReportEvent.SupplyCut(far.id, far.hex, 15)), supply)
        assertEquals(listOf(16, 15), listOf(home.stock, far.stock))
    }

    @Test fun `a detachment of an army already cut off reports no new cut`() {
        val s = front()
        val parent = s.army(30, 4, 100, stock = 7, connected = false)
        val r = TickPipeline.tick(s, listOf(SplitArmy(1, parent.id, listOf(40, 0, 0))), Tuning())
        assertEquals(listOf(60, 40), s.armies.map { it.size })
        assertEquals(listOf(6 to false, 6 to false), s.armies.map { it.stock to it.connected })
        assertTrue(r.of<ReportEvent.SupplyCut>().isEmpty())
    }
}
