package er.server

import er.sim.*
import kotlinx.serialization.json.*
import kotlin.test.*

class WorldRepoTest {
    private val ds = TestDb.dataSource
    private val repo = WorldRepo(ds)

    /**
     * Cleans the shared container's `orders`/`ticks` tables before each test so leftover rows
     * from a prior run of this class (or a prior test in this class) can't change `pendingOrders()`
     * counts, `latestSnapshot()` results, or which empire ids look "fresh".
     */
    @BeforeTest fun cleanTables() {
        ds.connection.use { c ->
            c.createStatement().use { st ->
                st.execute("DELETE FROM orders")
                st.execute("DELETE FROM ticks")
            }
        }
    }

    @Test fun `saveTick + latestSnapshot roundtrips and consumes orders`() {
        val s = MapGen.generate(42L, 200, 140); s.tick = 1
        repo.replaceOrders(1, """[{"type":"recruit","strength":100}]""", 0)
        val pending = repo.pendingOrders()
        assertEquals(1, pending.size)
        repo.saveTick(s, TickReport(1), """{"tick":1}""", pending)
        assertContentEquals(s.terrain, repo.latestSnapshot()!!.terrain)
        assertEquals(0, repo.pendingOrders().size)
    }

    /**
     * A resubmit that lands between [pendingOrders] being read (start of a tick) and [saveTick]
     * committing (end of that same tick) must not have its new payload silently destroyed: the
     * scheduler executed the *old* payload, so only that (id, revision) may be marked executed.
     * [replaceOrders] bumps `revision` on every upsert of an already-pending row, so a `saveTick`
     * call built from the stale (pre-resubmit) revision must leave the row pending -- with the new
     * payload -- rather than stamping `executed_tick` on it.
     */
    @Test fun `saveTick with a stale revision leaves a mid-tick resubmit pending with its new payload`() {
        repo.replaceOrders(88, """[{"type":"recruit","strength":10}]""", 0)
        val old = repo.pendingOrders().single { it.empireId == 88 }

        // Resubmit races ahead of the tick that already read `old`.
        repo.replaceOrders(88, """[{"type":"recruit","strength":20}]""", 0)

        val s = MapGen.generate(42L, 200, 140); s.tick = 600
        repo.saveTick(s, TickReport(600), """{"tick":600}""", listOf(old))

        val stillPending = repo.pendingOrders().single { it.empireId == 88 }
        assertEquals(old.id, stillPending.id, "resubmit upserts the same row (single pending row per empire), not a new id")
        assertTrue(stillPending.payload.contains("20"), "the resubmitted payload must survive: ${stillPending.payload}")
    }

    /**
     * The login seed for `GET /world/report/latest` (#177): the client's `lastReport` is filled
     * only by in-session WS events, so a fresh login needs the newest STORED report. Null before
     * the world's first tick is a real state (a brand-new world), not an error.
     */
    @Test fun `latestReport returns the newest stored report, or null before any tick`() {
        assertNull(repo.latestReport(), "cleanTables left no ticks rows")

        val s = MapGen.generate(42L, 200, 140)
        s.tick = 5
        repo.saveTick(s, TickReport(5), """{"type":"tick_completed","tick":5,"changedChunks":[1],"perEmpire":{}}""", emptyList())
        s.tick = 6
        repo.saveTick(s, TickReport(6), """{"type":"tick_completed","tick":6,"changedChunks":[2],"perEmpire":{}}""", emptyList())

        // Newest by `tick`, not by insertion order — the same ordering latestSnapshot() uses.
        val json = Json.parseToJsonElement(repo.latestReport()!!).jsonObject
        assertEquals(6, json.getValue("tick").jsonPrimitive.int)
        assertEquals(listOf(2), json.getValue("changedChunks").jsonArray.map { it.jsonPrimitive.int })
    }

    /**
     * The history seed for `GET /world/report/history` (#279): one tick of visible history means
     * a player away for an evening loses whole campaigns. Same raw pass-through contract as
     * [WorldRepo.latestReport] — the strings are handed to the client undecoded.
     */
    @Test fun `reportHistory returns the newest N reports newest-first, fewer when fewer exist`() {
        assertTrue(repo.reportHistory(5).isEmpty(), "cleanTables left no ticks rows")

        val s = MapGen.generate(42L, 200, 140)
        for (t in 5L..8L) {
            s.tick = t
            repo.saveTick(s, TickReport(t), """{"type":"tick_completed","tick":$t,"changedChunks":[],"perEmpire":{}}""", emptyList())
        }

        val tickOf = { json: String -> Json.parseToJsonElement(json).jsonObject.getValue("tick").jsonPrimitive.long }
        assertEquals(listOf(8L, 7L), repo.reportHistory(2).map(tickOf), "newest first, capped at the limit")
        assertEquals(listOf(8L, 7L, 6L, 5L), repo.reportHistory(10).map(tickOf), "fewer than the limit is fine")
    }

    /**
     * After a regenerate or restart the replaced world's rows sat directly under the reset in the
     * Log, told as this empire's recent past (issue #951). History stops at the newest reset row —
     * a query-side cut: nothing is deleted.
     */
    @Test fun `reportHistory stops at the newest reset row, and is unchanged without one`() {
        val s = MapGen.generate(42L, 200, 140)
        fun save(t: Long, extra: String = "") {
            s.tick = t
            repo.saveTick(s, TickReport(t), """{"type":"tick_completed","tick":$t,"changedChunks":[],"perEmpire":{}$extra}""", emptyList())
        }
        val tickOf = { json: String -> Json.parseToJsonElement(json).jsonObject.getValue("tick").jsonPrimitive.long }

        for (t in 5L..7L) save(t)
        assertEquals(listOf(7L, 6L, 5L), repo.reportHistory(10).map(tickOf), "no reset: history as before")

        save(8L, ""","reset":"restart"""")
        save(9L)
        save(10L, ""","reset":"regenerate"""")
        save(11L)
        save(12L)
        assertEquals(listOf(12L, 11L, 10L), repo.reportHistory(10).map(tickOf), "the newest reset and newer only")
        assertEquals(listOf(12L, 11L), repo.reportHistory(2).map(tickOf), "still capped at the limit")
    }

    @Test fun `replaceOrders keeps a single pending row per empire`() {
        repo.replaceOrders(2, """[]""", 0)
        repo.replaceOrders(2, """[{"type":"recruit","strength":50}]""", 0)
        val mine = repo.pendingOrders().filter { it.payload.contains("50") }
        assertEquals(1, mine.size)
    }

    @Test fun `replaceOrders upserts without conflict, latest submit wins`() {
        val first = """[{"type":"recruit","strength":10}]"""
        val second = """[{"type":"recruit","strength":20}]"""
        // Two sequential calls for the same empire simulate a client retry (e.g. after a
        // dropped response): the second submit must not throw a duplicate-key violation
        // against the orders_pending partial unique index, and must win over the first.
        repo.replaceOrders(3, first, 0)
        repo.replaceOrders(3, second, 0)
        val mine = repo.pendingOrders().filter { it.payload.contains("recruit") }
        assertEquals(1, mine.size)
        // Compare parsed JSON rather than raw text: Postgres's jsonb column re-serializes with
        // its own canonical whitespace, so a byte-for-byte string match against the submitted
        // literal isn't guaranteed even though the value is semantically identical.
        assertEquals(Json.parseToJsonElement(second), Json.parseToJsonElement(mine.single().payload))
    }

    /**
     * Real `WorldRepo` + real Postgres, no stubs: proves `saveTick`'s transaction actually rolls
     * back order consumption when persistence fails partway through, not just that
     * `TickScheduler` happens to check things in the right order around it (see
     * `TickSchedulerTest`'s `SaveTickFailingRepo`-based tests for that half of the picture).
     *
     * A first `saveTick` at tick 500 succeeds. A pending order is then queued. Calling `saveTick`
     * again for the *same* tick 500 — with that order's id in the consumed list — now trips the
     * ahead-check inside the advisory-locked transaction (issue #228) and throws the typed
     * [TickAlreadyCommitted] BEFORE any write, so nothing needs rolling back: the pkey violation
     * this test originally rode is defense-in-depth behind that check. The property being pinned
     * is unchanged — a duplicate-tick save must leave the order pending, never consumed against
     * a tick that did not land.
     */
    @Test fun `saveTick refuses a duplicate tick with the typed signal and consumes nothing`() {
        val s = MapGen.generate(42L, 200, 140); s.tick = 500
        repo.saveTick(s, TickReport(500), """{"tick":500}""", emptyList())

        repo.replaceOrders(77, """[{"type":"recruit","strength":10}]""", 0)
        val pending = repo.pendingOrders().single { it.empireId == 77 }

        val e = assertFailsWith<TickAlreadyCommitted> {
            repo.saveTick(s, TickReport(500), """{"tick":500}""", listOf(pending))
        }
        assertEquals(500L, e.dbTick)

        assertTrue(
            repo.pendingOrders().any { it.id == pending.id },
            "order must still be pending after a saveTick call that failed and rolled back",
        )
    }
}
