package er.server

import er.sim.Army
import er.sim.Empire
import er.sim.Garrison
import er.sim.Hexes
import er.sim.ReportEvent
import er.sim.Terrain
import er.sim.TickReport
import er.sim.WorldState
import er.sim.pass.ForceKind
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.sql.SQLException
import kotlin.test.*

/**
 * A [TickRepo] stub whose [pendingOrders] returns a fixed set of rows and whose [saveTick]
 * always throws — simulates a transient DB failure (e.g. a dropped connection) that surfaces
 * only *after* orders were read and the pipeline already ran successfully, which a real
 * [WorldRepo] pointed at a fully-broken [javax.sql.DataSource] can't isolate (that would fail at
 * [pendingOrders] too, before [TickScheduler.runOneTick] ever reaches [saveTick]).
 */
private class SaveTickFailingRepo(private val pending: List<PendingOrder>) : TickRepo {
    override fun pendingOrders(): List<PendingOrder> = pending
    override fun saveTick(
        state: WorldState,
        report: TickReport,
        reportJson: String,
        consumed: List<PendingOrder>,
    ): Nothing = throw SQLException("simulated transient failure")

    // No committed world to recover from — which is also what keeps these tests meaning what
    // they always meant: a transient failure (no SQLSTATE) must retry, never "recover".
    override fun latestSnapshot(): WorldState? = null
}

class TickSchedulerTest {
    /**
     * Cleans the shared container's `orders`/`ticks` tables before each test, same rationale as
     * [WorldRepoTest]/[OrderRoutesTest]: every test seeds its own fresh in-RAM [WorldHolder] via
     * `testDeps()`, but `replaceOrders`/`pendingOrders`/`saveTick` all hit the shared Postgres
     * container, so leftovers from an earlier test (in this class or another) would change what
     * `pendingOrders()` returns or which `tick` numbers are already taken.
     */
    private fun cleanTables(deps: ServerDeps) {
        deps.ds.connection.use { c ->
            c.createStatement().use { st ->
                st.execute("DELETE FROM orders")
                st.execute("DELETE FROM ticks")
            }
        }
    }

    /** First non-water hex in raster order, so tests have a stable place to plant a capital. */
    private fun firstLandHex(s: WorldState): Int {
        for (i in 0 until s.size) if (s.terrain[i].toInt() != Terrain.WATER) return i
        error("no land hex in generated world")
    }

    /**
     * A land hex more than 20 hexes away (by hex distance) from [from], scanned from the far end
     * of the map. Used to corrupt `control`/`owner` somewhere no pass in [er.sim.TickPipeline]
     * (whose farthest reach is `emissionRadiusMax` = 15) could plausibly touch during a tick, so
     * the corruption survives untouched through to the final invariant check.
     */
    private fun farLandHex(s: WorldState, from: Int): Int {
        for (i in s.size - 1 downTo 0) {
            if (s.terrain[i].toInt() != Terrain.WATER && Hexes.distance(from, i, s.width) > 20) return i
        }
        error("no sufficiently distant land hex found")
    }

    /**
     * Seeds empire 1 (treasury 5000, owned capital only) directly into [deps]'s [WorldHolder].
     * Sets both `owner` *and* `control` on the capital hex — `TickPipeline.tick(checkInvariants =
     * true)` requires `(control > 0) == (owner != 0)` for every hex, and this seeding runs before
     * any pass has a chance to raise `control` off of the array's zero default itself.
     */
    private fun seedEmpire(deps: ServerDeps): Int {
        val s = deps.world.state
        val capital = firstLandHex(s)
        s.owner[capital] = 1
        s.control[capital] = 100
        s.empires += Empire(id = 1, name = "Testland", capitalHex = capital, treasury = 5000)
        return capital
    }

    @Test fun `runOneTick commits a recruit order and advances the world`() {
        val deps = testDeps()
        cleanTables(deps)
        seedEmpire(deps)
        deps.repo.replaceOrders(1, """[{"type":"recruit","strength":50}]""", deps.world.state.tick)

        val scheduler = TickScheduler(deps.cfg, deps.world, deps.repo, deps.events)
        val report = assertNotNull(scheduler.runOneTick())

        // report.tick is stamped from the *pre*-increment world tick (see tickCompletedJson's
        // doc comment); the world itself (and the saved ticks row) is now at tick 1.
        assertEquals(0L, report.tick)
        assertEquals(1L, deps.world.state.tick)
        assertTrue(
            deps.world.state.armies.any { it.empireId == 1 && it.size == 50 },
            "expected a strength-50 army for empire 1, got ${deps.world.state.armies}",
        )
        assertTrue(deps.repo.pendingOrders().isEmpty())

        deps.ds.connection.use { c ->
            c.prepareStatement("SELECT count(*) FROM ticks WHERE tick = 1").use { ps ->
                ps.executeQuery().use { rs ->
                    rs.next()
                    assertEquals(1, rs.getInt(1), "expected a ticks row for tick 1")
                }
            }
        }
    }

    @Test fun `runOneTick refuses to commit a tick that would violate invariants`() {
        val deps = testDeps()
        cleanTables(deps)
        val capital = seedEmpire(deps)
        val s = deps.world.state

        // Orphan control on a neutral (owner == 0) hex far from the capital: no pass touches an
        // unowned hex this far away in one tick, so this survives to the final invariant check,
        // which requires (control > 0) == (owner != 0).
        val farHex = farLandHex(s, capital)
        s.control[farHex] = 5

        deps.repo.replaceOrders(1, """[{"type":"recruit","strength":10}]""", s.tick)

        val scheduler = TickScheduler(deps.cfg, deps.world, deps.repo, deps.events)
        val report = scheduler.runOneTick()

        assertNull(report, "an invariant-violating tick must not be reported as successful")
        assertEquals(0L, deps.world.state.tick, "holder must stay at the last good tick")
        assertEquals(1, deps.repo.pendingOrders().size, "orders must be left pending, not consumed")

        deps.ds.connection.use { c ->
            c.prepareStatement("SELECT count(*) FROM ticks").use { ps ->
                ps.executeQuery().use { rs ->
                    rs.next()
                    assertEquals(0, rs.getInt(1), "nothing should have been saved")
                }
            }
        }
    }

    @Test fun `runOneTick consumes but skips an order row that fails to parse`() {
        val deps = testDeps()
        cleanTables(deps)
        seedEmpire(deps)

        // Valid JSON, but "not_a_real_order" isn't a recognized OrderDto discriminator, so
        // ordersFromJson throws when decoding it — this is the "fails to parse" case, not a
        // Postgres-level invalid-JSON case (jsonb itself would reject genuinely malformed JSON
        // at INSERT time, so that failure mode can't reach the scheduler at all).
        deps.repo.replaceOrders(1, """[{"type":"not_a_real_order"}]""", deps.world.state.tick)

        val scheduler = TickScheduler(deps.cfg, deps.world, deps.repo, deps.events)
        val report = assertNotNull(scheduler.runOneTick())

        assertEquals(0L, report.tick)
        assertEquals(1L, deps.world.state.tick, "the tick must still run despite the bad row")
        assertTrue(deps.repo.pendingOrders().isEmpty(), "the unparseable row must still be consumed")
        assertTrue(deps.world.state.armies.isEmpty(), "no order was actually applied from the bad payload")
    }

    @Test fun `saved report JSON has the tick_completed wire shape`() {
        val deps = testDeps()
        cleanTables(deps)
        seedEmpire(deps)
        deps.repo.replaceOrders(1, """[{"type":"recruit","strength":10}]""", deps.world.state.tick)

        val scheduler = TickScheduler(deps.cfg, deps.world, deps.repo, deps.events)
        val report = assertNotNull(scheduler.runOneTick())
        val worldTick = deps.world.state.tick // post-increment; what the saved row is keyed by

        val storedJson = deps.ds.connection.use { c ->
            c.prepareStatement("SELECT report::text FROM ticks WHERE tick = ?").use { ps ->
                ps.setLong(1, worldTick)
                ps.executeQuery().use { rs ->
                    rs.next()
                    rs.getString(1)
                }
            }
        }

        val dto = Json.decodeFromString<TickCompletedDto>(storedJson)
        assertEquals("tick_completed", dto.type)
        assertEquals(worldTick, dto.tick)
        assertEquals(report.changedChunks.toList(), dto.changedChunks)
        assertTrue(dto.perEmpire.containsKey(1), "expected a report entry for empire 1")

        // The exact string handed to broadcast() must match what round-trips through storage.
        assertEquals(
            Json.parseToJsonElement(tickCompletedJson(worldTick, report)),
            Json.parseToJsonElement(storedJson),
        )
    }

    @Test fun `a real tick carries no checkpoint key, so every client already reads it as one that ran`() {
        // The key exists only on the spawn path's synthetic row (#935, #939 review). Omitted rather
        // than `false` here, so the wire shape of every real tick is byte-for-byte what it was.
        val json = Json.parseToJsonElement(tickCompletedJson(3, TickReport(2))).jsonObject
        assertTrue("checkpoint" !in json, "a real tick is not a checkpoint: $json")
        assertTrue("reset" !in json, "nor a world reset (#951): $json")
        val marked = Json.parseToJsonElement(tickCompletedJson(3, TickReport(2), checkpoint = true)).jsonObject
        assertEquals(true, marked.getValue("checkpoint").jsonPrimitive.boolean)
    }

    @Test fun `events reach the wire as flat DTOs with the contracted field names`() {
        // The field names below ARE the client contract (see TickCompletedDto's docstring): Task 5
        // decodes exactly these, so a rename here is a breaking change, not a refactor.
        val report = TickReport(4)
        report.empire(1).events += ReportEvent.BattleTick(
            kind = ForceKind.ARMY,
            forceId = 7,
            lossTaken = 12,
            strengthAfter = 88,
            opponents = listOf(
                ReportEvent.BattleTick.Opponent(
                    empireId = 2, kind = ForceKind.GARRISON, forceId = 9,
                    lossInflicted = 20, strengthAfter = 30
                )
            ),
            hex = 4210
        )
        report.empire(1).events += ReportEvent.TerritoryDelta(gained = 340, lost = 120)

        val json = Json.parseToJsonElement(tickCompletedJson(5, report))
        val events = json.jsonObject.getValue("perEmpire").jsonObject
            .getValue("1").jsonObject.getValue("events").jsonArray

        assertEquals(2, events.size)

        val battle = events[0].jsonObject
        assertEquals("battle", battle.getValue("type").jsonPrimitive.content)
        assertEquals("army", battle.getValue("kind").jsonPrimitive.content)
        assertEquals(7, battle.getValue("forceId").jsonPrimitive.int)
        assertEquals(12, battle.getValue("lossTaken").jsonPrimitive.int)
        assertEquals(88, battle.getValue("strengthAfter").jsonPrimitive.int)
        // Issue #882: where this force fought from. The one addition — every other key a battle
        // carried before is exactly as it was, and nothing else joined them.
        assertEquals(4210, battle.getValue("hex").jsonPrimitive.int)
        assertEquals(
            setOf("type", "kind", "forceId", "lossTaken", "strengthAfter", "opponents", "hex"),
            battle.keys
        )

        val opponent = battle.getValue("opponents").jsonArray.single().jsonObject
        assertEquals(2, opponent.getValue("empireId").jsonPrimitive.int)
        assertEquals("garrison", opponent.getValue("kind").jsonPrimitive.content)
        assertEquals(9, opponent.getValue("forceId").jsonPrimitive.int)
        assertEquals(20, opponent.getValue("lossInflicted").jsonPrimitive.int)
        assertEquals(30, opponent.getValue("strengthAfter").jsonPrimitive.int)

        val territory = events[1].jsonObject
        assertEquals("territory_delta", territory.getValue("type").jsonPrimitive.content)
        assertEquals(340, territory.getValue("gained").jsonPrimitive.int)
        assertEquals(120, territory.getValue("lost").jsonPrimitive.int)

        // Absent, not null: the DTO is one flat shape for ten event types, so every event would
        // otherwise carry twenty nulls it has no use for.
        assertTrue("toHex" !in battle, "unset fields must be omitted, not sent as null: $battle")
        assertTrue("income" !in battle, "unset fields must be omitted, not sent as null: $battle")
        assertTrue("kind" !in territory, "unset fields must be omitted, not sent as null: $territory")
    }

    @Test fun `every event type reaches the wire with a distinct type tag`() {
        // The mapper is an exhaustive `when` over a sealed family, so the compiler catches a
        // MISSING branch. It cannot catch two branches emitting the same tag, which would make
        // two different events indistinguishable to the client — hence this test.
        val report = TickReport(1)
        val e = report.empire(1).events
        e += ReportEvent.BattleTick(ForceKind.ARMY, 1, 1, 1, emptyList(), hex = 0)
        e += ReportEvent.ForceDestroyed(1, ForceKind.ARMY, 1, 5, listOf(2))
        e += ReportEvent.ArmyMoved(1, 5, 6, 3, 2)
        e += ReportEvent.ForceLost(ForceKind.GARRISON, 2, 7, "bankruptcy")
        e += ReportEvent.OrderApplied("recruit", 50, 5, 3)
        e += ReportEvent.OrderRejected("recruit", "cannot afford")
        e += ReportEvent.TerritoryDelta(1, 2)
        e += ReportEvent.TerritoryExchange(2, 3, 4)
        e += ReportEvent.Economy(10, 5, 100, false)
        e += ReportEvent.EmpireEliminated(3)
        e += ReportEvent.EmpireCreated(4)
        e += ReportEvent.CityDiscovered(4, "Karsk", 45, 2)
        e += ReportEvent.CityCaptured(4, "Karsk", 45, toEmpireId = 2, fromEmpireId = 3)

        val events = Json.parseToJsonElement(tickCompletedJson(1, report)).jsonObject
            .getValue("perEmpire").jsonObject.getValue("1").jsonObject
            .getValue("events").jsonArray
        val tags = events.map { it.jsonObject.getValue("type").jsonPrimitive.content }

        assertEquals(
            listOf(
                "battle", "force_destroyed", "army_moved", "force_lost", "order_applied",
                "order_rejected", "territory_delta", "territory_exchange", "economy",
                "empire_eliminated", "empire_created", "city_discovered", "city_captured"
            ),
            tags
        )
        assertEquals(tags.size, tags.toSet().size, "every event type needs its own tag: $tags")
    }

    @Test fun `a march carries the steps it took as well as what is left`() {
        // The client's march sentence puts the two numbers side by side, so a step count the
        // mapper drops would leave the reader adding a displacement to a step count (issue #768).
        val report = TickReport(1)
        report.empire(1).events += ReportEvent.ArmyMoved(armyId = 7, fromHex = 100, toHex = 106, hexesRemaining = 29, hexesMoved = 10)

        val moved = Json.parseToJsonElement(tickCompletedJson(1, report)).jsonObject
            .getValue("perEmpire").jsonObject.getValue("1").jsonObject
            .getValue("events").jsonArray.single().jsonObject

        assertEquals("army_moved", moved.getValue("type").jsonPrimitive.content)
        assertEquals(10, moved.getValue("hexesMoved").jsonPrimitive.int)
        assertEquals(29, moved.getValue("hexesRemaining").jsonPrimitive.int)
    }

    /**
     * The runbook (deploy/README.md) names the per-tick success line as the MAIN health signal
     * and #226's diagnosis had to infer health from an absence of errors (issue #235). This
     * asserts the line actually exists and carries the numbers the runbook quotes.
     */
    @Test fun `a completed tick logs one INFO line with the runbook's numbers`() {
        val deps = testDeps()
        cleanTables(deps)
        seedEmpire(deps)
        deps.repo.replaceOrders(1, """[{"type":"recruit","strength":50}]""", deps.world.state.tick)

        val logger = org.slf4j.LoggerFactory.getLogger(TickScheduler::class.java)
            as ch.qos.logback.classic.Logger
        val appender = ch.qos.logback.core.read.ListAppender<ch.qos.logback.classic.spi.ILoggingEvent>()
        appender.start()
        logger.addAppender(appender)
        try {
            val scheduler = TickScheduler(deps.cfg, deps.world, deps.repo, deps.events)
            assertNotNull(scheduler.runOneTick())
        } finally {
            logger.detachAppender(appender)
        }

        val successLines = appender.list
            .filter { it.level == ch.qos.logback.classic.Level.INFO }
            .map { it.formattedMessage }
            .filter { it.contains("completed") }
        assertEquals(1, successLines.size, "exactly one success line per tick, got: ${appender.list.map { it.formattedMessage }}")
        val line = successLines.single()
        // The runbook quotes this shape; the numbers are the tick, its consumed orders, the
        // changed-chunk count, and a duration.
        assertTrue(
            Regex("""tick 1 completed: 1 orders consumed, \d+ chunks changed, \d+ ms""").containsMatchIn(line),
            "unexpected success line: $line",
        )
    }

    /**
     * The #226 incident, reconstructed (issue #228): two instances share one database; A commits
     * the tick, then B — whose in-RAM world is still one tick behind — tries to commit the same
     * tick number. Before the fix, B hit `ticks_pkey`, rolled back, and recomputed the SAME tick
     * at every boundary forever, serving a stale world throughout.
     */
    @Test fun `a scheduler that lost the tick race adopts the committed world and carries on`() {
        val deps = testDeps()
        cleanTables(deps)
        seedEmpire(deps)
        val baseTick = deps.world.state.tick

        // Instance B: same starting world in its own holder, its own repo, same database.
        val worldB = WorldHolder(er.sim.Snapshot.decode(er.sim.Snapshot.encode(deps.world.state)))
        val schedulerA = TickScheduler(deps.cfg, deps.world, deps.repo, Events())
        val schedulerB = TickScheduler(deps.cfg, worldB, WorldRepo(deps.ds), Events())

        assertNotNull(schedulerA.runOneTick(), "A wins the race and commits")
        assertEquals(baseTick + 1, deps.world.state.tick)

        // B is stale: it recomputes the tick A already committed. Recovery, not a stall — and
        // null, not a report: the winner already broadcast this tick.
        assertNull(schedulerB.runOneTick(), "the lost race must not be re-broadcast")
        assertEquals(baseTick + 1, worldB.state.tick, "B adopts the committed world")

        // Exactly one row for the contested tick — the constraint's job, still done.
        deps.ds.connection.use { c ->
            c.prepareStatement("SELECT count(*) FROM ticks WHERE tick = ?").use { ps ->
                ps.setLong(1, baseTick + 1)
                ps.executeQuery().use { rs -> rs.next(); assertEquals(1, rs.getInt(1)) }
            }
        }

        // The stall is gone: B's next boundary succeeds on top of the adopted world.
        assertNotNull(schedulerB.runOneTick(), "B's next tick must succeed after recovery")
        assertEquals(baseTick + 2, worldB.state.tick)
    }

    @Test fun `the recovery reload leaves the loser serving exactly the DB's snapshot`() {
        val deps = testDeps()
        cleanTables(deps)
        seedEmpire(deps)

        val worldB = WorldHolder(er.sim.Snapshot.decode(er.sim.Snapshot.encode(deps.world.state)))
        val schedulerA = TickScheduler(deps.cfg, deps.world, deps.repo, Events())
        val schedulerB = TickScheduler(deps.cfg, worldB, WorldRepo(deps.ds), Events())

        assertNotNull(schedulerA.runOneTick())
        assertNull(schedulerB.runOneTick())

        val dbSnapshot = deps.ds.connection.use { c ->
            c.prepareStatement("SELECT snapshot FROM ticks ORDER BY tick DESC LIMIT 1").use { ps ->
                ps.executeQuery().use { rs -> rs.next(); rs.getBytes("snapshot") }
            }
        }
        assertContentEquals(dbSnapshot, er.sim.Snapshot.encode(worldB.state),
            "after recovery, B serves byte-for-byte what the DB committed")
    }

    @Test fun `runOneTick propagates a transient repo failure and leaves the world untouched`() {
        val deps = testDeps()
        seedEmpire(deps)
        val startingTick = deps.world.state.tick

        val failingRepo = SaveTickFailingRepo(
            listOf(PendingOrder(id = 1, empireId = 1, payload = """[{"type":"recruit","strength":10}]""")),
        )
        val scheduler = TickScheduler(deps.cfg, deps.world, failingRepo, deps.events)

        // runOneTick() is the raw, synchronous core: a persistence failure that happens *after*
        // the pipeline already ran successfully is not an invariant violation, so it isn't
        // swallowed into a `null` return — it propagates, same as any other unexpected exception.
        assertFailsWith<SQLException> { scheduler.runOneTick() }

        // world.state = copy only happens after saveTick() returns; saveTick() throwing means
        // that assignment never runs, so the holder is exactly as it was before this attempt.
        assertEquals(startingTick, deps.world.state.tick, "a saveTick failure must leave the holder untouched")
    }

    @Test fun `runOneTickSafely absorbs a transient repo failure and keeps the ticker alive`() = runBlocking {
        val deps = testDeps()
        seedEmpire(deps)
        val startingTick = deps.world.state.tick

        val failingRepo = SaveTickFailingRepo(
            listOf(PendingOrder(id = 1, empireId = 1, payload = """[{"type":"recruit","strength":10}]""")),
        )
        val scheduler = TickScheduler(deps.cfg, deps.world, failingRepo, deps.events)

        // This is exactly what start()'s wall-clock loop calls at every boundary; a transient
        // failure here must be caught and logged, not thrown, or the loop would die permanently.
        // Testing runOneTickSafely() directly (rather than start()) verifies the catch-and-continue
        // behavior deterministically, without depending on real delay()/wall-clock timing.
        scheduler.runOneTickSafely()

        assertEquals(startingTick, deps.world.state.tick, "the holder must stay untouched after an absorbed failure")
    }
    /** Round-7 Task 4: the four fields the client needs to name a discovery and put it on the map. */
    @Test fun `a discovered city reaches the wire with its id, name, hex and finder`() {
        val report = TickReport(1)
        report.empire(1).events += ReportEvent.CityDiscovered(4, "Karsk", 45, 2)

        val event = Json.parseToJsonElement(tickCompletedJson(1, report)).jsonObject
            .getValue("perEmpire").jsonObject.getValue("1").jsonObject
            .getValue("events").jsonArray.single().jsonObject

        assertEquals("city_discovered", event.getValue("type").jsonPrimitive.content)
        assertEquals(4, event.getValue("cityId").jsonPrimitive.int)
        assertEquals("Karsk", event.getValue("name").jsonPrimitive.content)
        assertEquals(45, event.getValue("hex").jsonPrimitive.int)
        assertEquals(2, event.getValue("byEmpireId").jsonPrimitive.int)
    }

    /**
     * Issue #693: the taker and the loser both have to reach the client, because the LOSER is the
     * player the issue is about — nothing else in the game tells them a city left their hands.
     *
     * `empireId` is deliberately not reused for either end: it already means the eliminated empire
     * on one event and the trading partner on another, and a third meaning on a third event is how
     * a client reads the wrong number without anything failing.
     */
    @Test fun `a captured city reaches the wire with both sides of the change`() {
        val report = TickReport(1)
        report.empire(1).events += ReportEvent.CityCaptured(4, "Karsk", 45, toEmpireId = 2, fromEmpireId = 3)

        val event = Json.parseToJsonElement(tickCompletedJson(1, report)).jsonObject
            .getValue("perEmpire").jsonObject.getValue("1").jsonObject
            .getValue("events").jsonArray.single().jsonObject

        assertEquals("city_captured", event.getValue("type").jsonPrimitive.content)
        assertEquals(4, event.getValue("cityId").jsonPrimitive.int)
        assertEquals("Karsk", event.getValue("name").jsonPrimitive.content)
        assertEquals(45, event.getValue("hex").jsonPrimitive.int)
        assertEquals(2, event.getValue("toEmpireId").jsonPrimitive.int)
        assertEquals(3, event.getValue("fromEmpireId").jsonPrimitive.int)
        assertTrue("empireId" !in event, "empireId means something else on other events; do not overload it")
    }

    // --- Round 11 Task 7: orders by unit type -------------------------------------------------

    /** The events of empire 1 in the newest stored report, read back from the database. */
    private fun storedEvents(deps: ServerDeps): List<JsonObject> {
        val json = assertNotNull(deps.repo.latestReport())
        return Json.parseToJsonElement(json).jsonObject.getValue("perEmpire").jsonObject
            .getValue("1").jsonObject.getValue("events").jsonArray.map { it.jsonObject }
    }

    private fun json(text: String): JsonObject = Json.parseToJsonElement(text).jsonObject

    /** A neighbour of [hex] made plain, open ground, so that a march there takes one step. */
    private fun openNeighbour(s: WorldState, hex: Int): Int {
        val out = IntArray(6)
        Hexes.neighbors(hex, s.width, s.height, out)
        s.terrain[out[0]] = Terrain.PLAINS.toByte()
        Hexes.setEdge(s, hex, out[0], Hexes.EDGE_NONE)
        return out[0]
    }

    /**
     * A row queued before unit types, in the only shapes that existed then: the tick still reads
     * it, does what it did, and reports it in the keys the frozen client reads, value for value.
     */
    @Test fun `a row stored in the old order shapes still runs, and reports what it always did`() {
        val deps = testDeps()
        cleanTables(deps)
        val capital = seedEmpire(deps)
        val s = deps.world.state
        val step = openNeighbour(s, capital)
        s.nextEntityId = 10
        s.armies += Army(id = 1, empireId = 1, hex = capital, strength = 100)
        s.armies += Army(id = 2, empireId = 1, hex = capital, strength = 30)
        s.garrisons += Garrison(id = 3, empireId = 1, hex = capital, strength = 40)
        deps.repo.replaceOrders(
            1,
            """[{"type":"reinforce","armyId":1,"amount":50},{"type":"recruit","strength":20},""" +
                """{"type":"disband_army","armyId":2},{"type":"disband_garrison","garrisonId":3},""" +
                """{"type":"garrison","hex":$capital,"strength":25},{"type":"move","armyId":1,"path":[$step]},""" +
                """{"type":"recruit","strength":0}]""",
            s.tick,
        )

        assertNotNull(TickScheduler(deps.cfg, deps.world, deps.repo, deps.events).runOneTick())

        val after = deps.world.state
        assertEquals(listOf(1 to 150, 10 to 20), after.armies.map { it.id to it.size })
        assertEquals(step, after.armies.first { it.id == 1 }.hex)
        assertEquals(listOf(11 to 25), after.garrisons.map { it.id to it.strength })
        assertEquals(5000 - 500 - 200 - 200 - 5, after.empire(1)!!.treasury, "10 a head, 8 for a garrison, 5 in upkeep")

        val frozen = setOf("type", "orderType", "strength", "hex", "forceId", "reason")
        val told = storedEvents(deps).filter { it.getValue("type").jsonPrimitive.content.startsWith("order_") }
        assertEquals(
            listOf(
                json("""{"type":"order_applied","orderType":"reinforce","strength":50,"hex":$capital,"forceId":1}"""),
                json("""{"type":"order_applied","orderType":"recruit","strength":20,"hex":$capital,"forceId":10}"""),
                json("""{"type":"order_applied","orderType":"disband_army","strength":30,"hex":$capital,"forceId":2}"""),
                json("""{"type":"order_applied","orderType":"disband_garrison","strength":40,"hex":$capital,"forceId":3}"""),
                json("""{"type":"order_applied","orderType":"garrison","strength":25,"hex":$capital,"forceId":11}"""),
                json("""{"type":"order_applied","orderType":"move","hex":$step,"forceId":1}"""),
                json("""{"type":"order_rejected","orderType":"recruit","reason":"strength must be positive"}"""),
            ),
            told.map { event -> JsonObject(event.filterKeys { it in frozen }) },
        )
        // Orders that name no composition say nothing about one: left out, as every unset field is.
        for (event in told.filter { "garrison" in it.toString() || "\"move\"" in it.toString() }) {
            assertTrue(event.keys.all { it in frozen }, "nothing beside the old keys: $event")
        }
    }

    /** No realm can reach "too many units" in play; what matters is that no list of reasons stands in its way. */
    @Test fun `a rejection's reason reaches the wire as the sim gave it`() {
        val report = TickReport(1)
        report.empire(1).events += ReportEvent.OrderRejected("merge", "too many units")
        report.empire(1).events += ReportEvent.OrderRejected("anything", "a reason nobody has thought of")

        val events = json(tickCompletedJson(1, report)).getValue("perEmpire").jsonObject
            .getValue("1").jsonObject.getValue("events").jsonArray
        assertEquals(
            listOf(
                json("""{"type":"order_rejected","orderType":"merge","reason":"too many units"}"""),
                json("""{"type":"order_rejected","orderType":"anything","reason":"a reason nobody has thought of"}"""),
            ),
            events.map { it.jsonObject },
        )
    }
}
