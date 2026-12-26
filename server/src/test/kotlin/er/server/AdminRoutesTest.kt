package er.server

import com.zaxxer.hikari.HikariDataSource
import er.sim.MapGen
import io.ktor.client.request.delete
import io.ktor.client.request.get
import io.ktor.client.request.header
import io.ktor.client.request.patch
import io.ktor.client.request.post
import io.ktor.client.request.setBody
import io.ktor.client.statement.bodyAsText
import io.ktor.http.HttpStatusCode
import io.ktor.server.routing.get as routeGet
import io.ktor.server.routing.route
import io.ktor.server.routing.routing
import io.ktor.server.testing.testApplication
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.long
import java.util.concurrent.CountDownLatch
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

/** Round-6 Task 2: the admin surface is bearer-gated, fail-closed when tokenless, audited per
 *  call — and every world mutation shares ONE mutex with the tick, the round's load-bearing
 *  invariant. */
class AdminRoutesTest {
    private val token = "test-admin-token-1234"

    private fun adminDeps(adminToken: String = token): ServerDeps {
        val deps = testDeps()
        return ServerDeps(
            cfg = deps.cfg.copy(adminToken = adminToken),
            ds = deps.ds, accounts = deps.accounts, world = deps.world,
            repo = deps.repo, events = deps.events,
        )
    }

    @Test fun `status is 401 without a bearer`() = testApplication {
        application { module(adminDeps()) }
        assertEquals(HttpStatusCode.Unauthorized, client.get("/admin/status").status)
    }

    @Test fun `status is 401 with the wrong token`() = testApplication {
        application { module(adminDeps()) }
        val res = client.get("/admin/status") { header("Authorization", "Bearer wrong-token") }
        assertEquals(HttpStatusCode.Unauthorized, res.status)
    }

    @Test fun `status answers the bearer with tick, nextTickAt, accountCount, dbReachable`() = testApplication {
        application { module(adminDeps()) }
        val res = client.get("/admin/status") { header("Authorization", "Bearer $token") }
        assertEquals(HttpStatusCode.OK, res.status)
        val body = Json.parseToJsonElement(res.bodyAsText()).jsonObject
        assertEquals(adminDeps().world.state.tick, body["tick"]!!.jsonPrimitive.long)
        assertNotNull(body["nextTickAt"]!!.jsonPrimitive.content)
        assertTrue(body["accountCount"]!!.jsonPrimitive.content.toInt() >= 0)
        assertEquals(true, body["dbReachable"]!!.jsonPrimitive.boolean)
    }

    @Test fun `status reports dbReachable false when the pool is closed`() = testApplication {
        val cfg = TestDb.config().copy(adminToken = token)
        val dead = Db.connect(cfg)
        (dead as HikariDataSource).close()
        val deps = ServerDeps(
            cfg = cfg, ds = dead, accounts = Accounts(dead),
            world = WorldHolder(MapGen.generate(cfg.worldSeed, cfg.worldWidth, cfg.worldHeight)),
            repo = WorldRepo(dead), events = Events(),
        )
        application { module(deps) }
        val res = client.get("/admin/status") { header("Authorization", "Bearer $token") }
        assertEquals(HttpStatusCode.OK, res.status)
        val body = Json.parseToJsonElement(res.bodyAsText()).jsonObject
        assertEquals(false, body["dbReachable"]!!.jsonPrimitive.boolean)
    }

    @Test fun `with no admin token the surface does not exist — 404, fail closed`() = testApplication {
        application { module(adminDeps(adminToken = "")) }
        assertEquals(HttpStatusCode.NotFound, client.get("/admin/status").status)
    }

    @Test fun `every admin call logs one audit line with the token hash and status`() = testApplication {
        val logger = org.slf4j.LoggerFactory.getLogger("er.server.AdminRoutes")
            as ch.qos.logback.classic.Logger
        val appender = ch.qos.logback.core.read.ListAppender<ch.qos.logback.classic.spi.ILoggingEvent>()
        appender.start()
        logger.addAppender(appender)
        try {
            application { module(adminDeps()) }
            client.get("/admin/status") { header("Authorization", "Bearer $token") }
            client.get("/admin/status") { header("Authorization", "Bearer wrong-token") }
        } finally {
            logger.detachAppender(appender)
        }
        val lines = appender.list.map { it.formattedMessage }.filter { it.startsWith("admin ") }
        assertEquals(2, lines.size, "one audit line per admin call, got: $lines")
        assertTrue(
            Regex("""^admin GET /admin/status by token#[0-9a-f]{8} -> 200$""").matches(lines[0]),
            lines[0],
        )
        assertTrue(lines[1].endsWith("-> 401"), lines[1])
    }

    // --- account admin (round-6 Task 3) ----------------------------------------------------

    private fun cleanAccounts(deps: ServerDeps) {
        deps.ds.connection.use { c ->
            c.createStatement().use { st ->
                st.execute("DELETE FROM accounts")
                st.execute("DELETE FROM ticks")
            }
        }
    }

    @Test fun `accounts list carries username, empire id, alive — and never a hash`() = testApplication {
        val deps = adminDeps()
        cleanAccounts(deps)
        deps.accounts.create("adm3-user", "s3cret")
        application { module(deps) }

        val res = client.get("/admin/accounts") { header("Authorization", "Bearer $token") }

        assertEquals(HttpStatusCode.OK, res.status)
        val text = res.bodyAsText()
        assertTrue("adm3-user" in text, text)
        assertTrue("\u00242a\u0024" !in text && "passwordHash" !in text && "password_hash" !in text,
            "an account listing must never carry hashes: $text")
    }

    /** Round-6 Task 483: Georg's "has this friend logged in yet, and when?" question is answered
     *  by the listing itself — no new endpoint, no UI. */
    @Test fun `accounts list reports last login and login count, before and after a login`() = testApplication {
        val deps = adminDeps()
        cleanAccounts(deps)
        val user = "adm3-lastlogin"
        deps.accounts.create(user, "s3cret12")
        application { module(deps) }

        suspend fun listed(): kotlinx.serialization.json.JsonObject {
            val res = client.get("/admin/accounts") { header("Authorization", "Bearer $token") }
            assertEquals(HttpStatusCode.OK, res.status, res.bodyAsText())
            return Json.parseToJsonElement(res.bodyAsText()).jsonArray
                .map { it.jsonObject }.single { it["username"]!!.jsonPrimitive.content == user }
        }

        val before = listed()
        assertTrue(before["lastLoginAt"] is kotlinx.serialization.json.JsonNull,
            "an account that never logged in reports no timestamp: $before")
        assertEquals(0, before["loginCount"]!!.jsonPrimitive.int)

        assertEquals(HttpStatusCode.OK, client.post("/auth/login") {
            header("Content-Type", "application/json")
            setBody("""{"username":"$user","password":"s3cret12"}""")
        }.status)

        val after = listed()
        assertNotNull(after["lastLoginAt"]!!.jsonPrimitive.contentOrNull,
            "a logged-in account reports when: $after")
        assertEquals(1, after["loginCount"]!!.jsonPrimitive.int)
    }

    @Test fun `POST accounts spawns an empire through the admin path, visible in the next snapshot`() = testApplication {
        val deps = adminDeps()
        cleanAccounts(deps)
        // The admin spawn persists a synthetic tick, so the world must exist in the DB first.
        deps.repo.saveTick(deps.world.state, er.sim.TickReport(deps.world.state.tick),
            """{"tick":${deps.world.state.tick}}""", emptyList())
        application { module(deps) }

        val res = client.post("/admin/accounts") {
            header("Authorization", "Bearer $token")
            header("Content-Type", "application/json")
            setBody("""{"username":"adm3-adm3-newplayer","password":"pw12345","empireName":"Novaria"}""")
        }

        assertEquals(HttpStatusCode.OK, res.status, res.bodyAsText())
        // Visible to the RUNNING server immediately (unlike the CLI, which needs a restart) …
        assertTrue(deps.world.state.empires.any { it.name == "Novaria" && !it.eliminated })
        // … and durably, in the snapshot an instance would boot from.
        val snap = assertNotNull(deps.repo.latestSnapshot())
        assertTrue(snap.empires.any { it.name == "Novaria" })
        assertNotNull(deps.accounts.verify("adm3-adm3-newplayer", "pw12345"))
    }

    @Test fun `an admin create does not replace the story players are served`() = testApplication {
        // The synthetic tick must not turn the last battle into "a quiet tick" (review on #255).
        // Since #935 it answers that by telling its OWN news — the spawn note and the birth — and
        // the real story keeps its own row, which is where `GET /world/report/history` (#279)
        // reads it and where the client has read it since. What #255 forbids is an EMPTY newest
        // report, and a birth is not empty.
        val deps = adminDeps()
        cleanAccounts(deps)
        val realStory = """{"tick":${deps.world.state.tick},"marker":"the-real-story"}"""
        deps.repo.saveTick(deps.world.state, er.sim.TickReport(deps.world.state.tick), realStory, emptyList())
        application { module(deps) }

        client.post("/admin/accounts") {
            header("Authorization", "Bearer $token")
            header("Content-Type", "application/json")
            setBody("""{"username":"adm3-carry","password":"pw12345","empireName":"Carriwick"}""")
        }

        val history = deps.repo.reportHistory(10)
        assertTrue(history.any { "the-real-story" in it },
            "the last real tick's story must survive the synthetic checkpoint, got: $history")
        val served = assertNotNull(deps.repo.latestReport())
        assertTrue("empire_created" in served,
            "and the newest report is the placement's own news, not a copy of that story: $served")
    }

    @Test fun `PATCH password rotates it — the old stops verifying, the new verifies`() = testApplication {
        val deps = adminDeps()
        cleanAccounts(deps)
        deps.accounts.create("adm3-user", "old-password")
        application { module(deps) }

        val res = client.patch("/admin/accounts/adm3-user") {
            header("Authorization", "Bearer $token")
            header("Content-Type", "application/json")
            setBody("""{"password":"new-password"}""")
        }

        assertEquals(HttpStatusCode.OK, res.status, res.bodyAsText())
        assertEquals(null, deps.accounts.verify("adm3-user", "old-password"))
        assertNotNull(deps.accounts.verify("adm3-user", "new-password"))
    }

    @Test fun `PATCH empireName renames the empire in the live world and the snapshot`() = testApplication {
        val deps = adminDeps()
        cleanAccounts(deps)
        deps.repo.saveTick(deps.world.state, er.sim.TickReport(deps.world.state.tick),
            """{"tick":${deps.world.state.tick}}""", emptyList())
        application { module(deps) }
        client.post("/admin/accounts") {
            header("Authorization", "Bearer $token")
            header("Content-Type", "application/json")
            setBody("""{"username":"adm3-user","password":"pw","empireName":"Oldname"}""")
        }

        val res = client.patch("/admin/accounts/adm3-user") {
            header("Authorization", "Bearer $token")
            header("Content-Type", "application/json")
            setBody("""{"empireName":"Newname"}""")
        }

        assertEquals(HttpStatusCode.OK, res.status, res.bodyAsText())
        assertTrue(deps.world.state.empires.any { it.name == "Newname" })
        assertTrue(deps.world.state.empires.none { it.name == "Oldname" })
        assertTrue(assertNotNull(deps.repo.latestSnapshot()).empires.any { it.name == "Newname" })
    }

    @Test fun `DELETE disables — login refused and a pre-delete session cookie rejected`() = testApplication {
        val deps = adminDeps()
        cleanAccounts(deps)
        deps.repo.saveTick(deps.world.state, er.sim.TickReport(deps.world.state.tick),
            """{"tick":${deps.world.state.tick}}""", emptyList())
        application { module(deps) }
        val session = createClient { install(io.ktor.client.plugins.cookies.HttpCookies) }
        session.post("/admin/accounts") {
            header("Authorization", "Bearer $token")
            header("Content-Type", "application/json")
            setBody("""{"username":"adm3-user","password":"pw12345","empireName":"Georgia"}""")
        }
        // A live session from BEFORE the delete.
        assertEquals(HttpStatusCode.OK, session.post("/auth/login") {
            header("Content-Type", "application/json")
            setBody("""{"username":"adm3-user","password":"pw12345"}""")
        }.status)
        assertEquals(HttpStatusCode.OK, session.get("/world/meta").status)

        val res = session.delete("/admin/accounts/adm3-user") { header("Authorization", "Bearer $token") }
        assertEquals(HttpStatusCode.OK, res.status, res.bodyAsText())

        // Fresh logins refuse …
        assertEquals(null, deps.accounts.verify("adm3-user", "pw12345"))
        // … and the cookie minted before the delete is rejected at the gate.
        assertEquals(HttpStatusCode.Unauthorized, session.get("/world/meta").status)
    }

    @Test fun `PATCH disabled=false restores a soft-deleted account`() = testApplication {
        val deps = adminDeps()
        cleanAccounts(deps)
        deps.accounts.create("adm3-user", "pw12345")
        application { module(deps) }
        client.delete("/admin/accounts/adm3-user") { header("Authorization", "Bearer $token") }
        assertEquals(null, deps.accounts.verify("adm3-user", "pw12345"))

        val res = client.patch("/admin/accounts/adm3-user") {
            header("Authorization", "Bearer $token")
            header("Content-Type", "application/json")
            setBody("""{"disabled":false}""")
        }

        assertEquals(HttpStatusCode.OK, res.status, res.bodyAsText())
        assertNotNull(deps.accounts.verify("adm3-user", "pw12345"))
    }

    // --- world restart / regenerate (round-6 Task 4) ---------------------------------------

    private suspend fun io.ktor.client.HttpClient.adminCreate(u: String, e: String) {
        post("/admin/accounts") {
            header("Authorization", "Bearer $token")
            header("Content-Type", "application/json")
            setBody("""{"username":"$u","password":"pw12345","empireName":"$e"}""")
        }
    }

    private fun seedWorldRow(deps: ServerDeps) {
        deps.repo.saveTick(deps.world.state, er.sim.TickReport(deps.world.state.tick),
            """{"tick":${deps.world.state.tick}}""", emptyList())
    }

    @Test fun `world ops refuse without the exact confirmation contract`() = testApplication {
        val deps = adminDeps()
        cleanAccounts(deps)
        seedWorldRow(deps)
        application { module(deps) }
        val auth: io.ktor.client.request.HttpRequestBuilder.() -> Unit = {
            header("Authorization", "Bearer $token")
            header("Content-Type", "application/json")
        }

        for (path in listOf("/admin/world/restart", "/admin/world/regenerate")) {
            // Wrong seed.
            assertEquals(HttpStatusCode.BadRequest, client.post(path) {
                auth(); setBody("""{"confirm":"not-the-seed","backupTaken":true,"seed":7}""")
            }.status, path)
            // Missing backupTaken.
            assertEquals(HttpStatusCode.BadRequest, client.post(path) {
                auth(); setBody("""{"confirm":"${deps.world.state.seed}","seed":7}""")
            }.status, path)
        }
        // Nothing happened: tick unchanged.
        assertEquals(deps.repo.latestSnapshot()!!.tick, deps.world.state.tick)
    }

    @Test fun `restart keeps the terrain, resets every empire, wipes orders, and stays monotonic`() = testApplication {
        val deps = adminDeps()
        cleanAccounts(deps)
        seedWorldRow(deps)
        application { module(deps) }
        client.adminCreate("adm4-a", "Alpha")
        client.adminCreate("adm4-b", "Beta")
        // A pending order that must not survive the reset.
        deps.repo.replaceOrders(1, """[{"type":"recruit","strength":10}]""", deps.world.state.tick)
        // Disturb the war state so "back to starting state" is observable.
        deps.world.state.empire(1)!!.treasury = 7
        val terrainBefore = deps.world.state.terrain.copyOf()
        val capitalsBefore = deps.world.state.empires.associate { it.id to it.capitalHex }
        val tickBefore = deps.world.state.tick

        val res = client.post("/admin/world/restart") {
            header("Authorization", "Bearer $token")
            header("Content-Type", "application/json")
            setBody("""{"confirm":"${deps.world.state.seed}","backupTaken":true}""")
        }

        assertEquals(HttpStatusCode.OK, res.status, res.bodyAsText())
        val s = deps.world.state
        assertEquals(tickBefore + 1, s.tick, "ruling 1b: tick numbering continues monotonically")
        assertTrue(terrainBefore.contentEquals(s.terrain), "restart keeps the map")
        assertEquals(setOf("Alpha", "Beta"), s.empires.map { it.name }.toSet())
        for (e in s.empires) {
            assertEquals(capitalsBefore[e.id], e.capitalHex, "restart is capital-anchored")
            assertEquals(deps.cfg.tuning.starterTreasury, e.treasury)
            assertEquals(false, e.eliminated)
            val armies = s.armies.filter { it.empireId == e.id }
            assertEquals(1, armies.size)
            assertEquals(e.capitalHex, armies.single().hex)
            assertEquals(deps.cfg.tuning.starterArmyStrength, armies.single().strength)
            assertEquals(e.id, s.owner[e.capitalHex].toInt(), "the starting blanket is painted")
        }
        assertTrue(deps.repo.pendingOrders().isEmpty(), "pending orders wiped")
        assertEquals(s.tick, deps.repo.latestSnapshot()!!.tick, "persisted via the normal tick path")
        // Issue #951: the row says the world was reset, so the client can say so and history can stop there.
        val row = Json.parseToJsonElement(deps.repo.latestReport()!!).jsonObject
        assertEquals("restart", row.getValue("reset").jsonPrimitive.content)
    }

    @Test fun `regenerate builds new terrain from the given seed and re-places the same empires`() = testApplication {
        val deps = adminDeps()
        cleanAccounts(deps)
        seedWorldRow(deps)
        application { module(deps) }
        client.adminCreate("adm4-c", "Gamma")
        val tickBefore = deps.world.state.tick
        val oldTerrain = deps.world.state.terrain.copyOf()

        val res = client.post("/admin/world/regenerate") {
            header("Authorization", "Bearer $token")
            header("Content-Type", "application/json")
            setBody("""{"confirm":"${deps.world.state.seed}","backupTaken":true,"seed":777}""")
        }

        assertEquals(HttpStatusCode.OK, res.status, res.bodyAsText())
        val s = deps.world.state
        assertEquals(tickBefore + 1, s.tick, "monotonic across regeneration too")
        assertTrue(er.sim.MapGen.generate(777L, s.width, s.height).terrain.contentEquals(s.terrain),
            "terrain is the given seed's")
        assertTrue(!oldTerrain.contentEquals(s.terrain), "and genuinely different from the old map")
        assertEquals(listOf("Gamma"), s.empires.map { it.name })
        assertEquals(s.tick, deps.repo.latestSnapshot()!!.tick)
        // Issue #951: the row says the world was reset, so the client can say so and history can stop there.
        val row = Json.parseToJsonElement(deps.repo.latestReport()!!).jsonObject
        assertEquals("regenerate", row.getValue("reset").jsonPrimitive.content)
    }

    /**
     * Issue #987: a world op revives only empires a LIVE account plays. A disabled account's empire
     * is not a player at the table, so it stays eliminated like any orphan.
     */
    @Test fun `regenerate leaves a disabled account's empire eliminated`() = testApplication {
        val deps = adminDeps()
        cleanAccounts(deps)
        seedWorldRow(deps)
        application { module(deps) }
        client.adminCreate("adm987-a", "Alive")
        client.adminCreate("adm987-b", "Gone")
        val res0 = client.delete("/admin/accounts/adm987-b") { header("Authorization", "Bearer $token") }
        assertEquals(HttpStatusCode.OK, res0.status, res0.bodyAsText())

        val res = client.post("/admin/world/regenerate") {
            header("Authorization", "Bearer $token")
            header("Content-Type", "application/json")
            setBody("""{"confirm":"${deps.world.state.seed}","backupTaken":true,"seed":777}""")
        }

        assertEquals(HttpStatusCode.OK, res.status, res.bodyAsText())
        val s = deps.world.state
        assertEquals(false, s.empires.single { it.name == "Alive" }.eliminated)
        assertEquals(true, s.empires.single { it.name == "Gone" }.eliminated, "a disabled account's empire is not revived")
        assertTrue(s.armies.none { a -> a.empireId == s.empires.single { it.name == "Gone" }.id })
    }

    @Test fun `a regenerate that cannot place every empire answers 409 and leaves the world alone`() = testApplication {
        // Issue #488: the placement rule refuses rather than strand an empire, and the operator
        // must see that as a clean failure — a 500 reads as "the server broke", where the truth
        // is "that seed cannot host these empires, pick another". The old world stays untouched
        // because `regenerate` builds the fresh state before anything is saved; this pins that.
        val base = testDeps()
        val deps = ServerDeps(
            // r = 40 puts the blanket floor at 4,921 hexes and the capital spacing at 80: seed
            // 66's continent can host one empire, never two.
            cfg = base.cfg.copy(adminToken = token, tuning = er.sim.Tuning(spawnBlanketRadius = 40)),
            ds = base.ds, accounts = base.accounts, world = base.world,
            repo = base.repo, events = base.events,
        )
        cleanAccounts(deps)
        deps.world.state.empires += er.sim.Empire(id = 1, name = "Alpha", capitalHex = 0, treasury = 0)
        deps.world.state.empires += er.sim.Empire(id = 2, name = "Beta", capitalHex = 0, treasury = 0)
        // Played by accounts, or #987's rule revives neither and there is nothing to place.
        deps.accounts.linkEmpire(deps.accounts.create("adm488-a", "pw-a-123456"), 1)
        deps.accounts.linkEmpire(deps.accounts.create("adm488-b", "pw-b-123456"), 2)
        seedWorldRow(deps)
        application { module(deps) }
        val tickBefore = deps.world.state.tick
        val terrainBefore = deps.world.state.terrain.copyOf()
        val empiresBefore = deps.world.state.empires.map { it.id }

        val res = client.post("/admin/world/regenerate") {
            header("Authorization", "Bearer $token")
            header("Content-Type", "application/json")
            setBody("""{"confirm":"${deps.world.state.seed}","backupTaken":true,"seed":66}""")
        }

        assertEquals(HttpStatusCode.Conflict, res.status, res.bodyAsText())
        assertTrue("candidate" in res.bodyAsText(), "the refusal must say why: ${res.bodyAsText()}")
        assertEquals(tickBefore, deps.world.state.tick, "a refused regenerate must not advance the tick")
        assertTrue(terrainBefore.contentEquals(deps.world.state.terrain), "the old map must survive")
        assertEquals(empiresBefore, deps.world.state.empires.map { it.id }, "the old empires must survive")
        assertEquals(tickBefore, deps.repo.latestSnapshot()!!.tick, "nothing may have been persisted")
    }

    // --- the world mutex: the round's load-bearing invariant --------------------------------

    /** A repo whose pendingOrders() blocks until released — a slow fake pass holding the tick
     *  (and with it the mutex) open while the test probes what else can run. */
    private class SlowRepo : TickRepo {
        val entered = CountDownLatch(1)
        val release = CompletableDeferred<Unit>()
        override fun pendingOrders(): List<PendingOrder> {
            entered.countDown()
            runBlocking { release.await() }
            return emptyList()
        }
        override fun saveTick(
            state: er.sim.WorldState, report: er.sim.TickReport, reportJson: String, consumed: List<PendingOrder>,
        ) { /* commit elided — ordering is the subject */ }
        override fun latestSnapshot(): er.sim.WorldState? = null
    }

    @Test fun `an admin mutation submitted mid-tick runs only after the tick completes`() = runBlocking {
        val cfg = TestDb.config()
        val world = WorldHolder(MapGen.generate(cfg.worldSeed, cfg.worldWidth, cfg.worldHeight))
        val mutex = Mutex()
        val repo = SlowRepo()
        val scheduler = TickScheduler(cfg, world, repo, Events(), mutex)
        val order = mutableListOf<String>()

        val tick = launch(Dispatchers.Default) {
            scheduler.runOneTickSafely()
            synchronized(order) { order.add("tick") }
        }
        repo.entered.await()

        val admin = launch(Dispatchers.Default) {
            mutex.withLock { synchronized(order) { order.add("admin") } }
        }
        delay(100) // the admin lambda gets every chance to (wrongly) jump the tick
        // Observe first, assert only after everything is released and joined — an assert that
        // throws while the fake pass still blocks would deadlock runBlocking instead of failing.
        val midTick = synchronized(order) { order.toList() }
        repo.release.complete(Unit)
        tick.join()
        admin.join()
        assertTrue(midTick.isEmpty(), "nothing may run while the tick holds the mutex: $midTick")
        assertEquals(listOf("tick", "admin"), order)
    }

    @Test fun `an admin mutation between ticks runs promptly — no boundary wait`() = runBlocking {
        // A real scheduler that has COMPLETED a tick: the property under test is that the tick
        // path releases the mutex when it is done, so an admin lambda between ticks acquires it
        // without waiting for any boundary. A tick that held the lock past completion (lock
        // without unlock, or a withLock that never returns) would hang the timeout and redden
        // this — which the previous version of this test, a bare uncontended Mutex, could not do.
        val cfg = TestDb.config()
        val world = WorldHolder(MapGen.generate(cfg.worldSeed, cfg.worldWidth, cfg.worldHeight))
        val mutex = Mutex()
        val repo = object : TickRepo {
            override fun pendingOrders(): List<PendingOrder> = emptyList()
            override fun saveTick(
                state: er.sim.WorldState, report: er.sim.TickReport, reportJson: String, consumed: List<PendingOrder>,
            ) { /* commit elided — lock lifecycle is the subject */ }
            override fun latestSnapshot(): er.sim.WorldState? = null
        }
        val scheduler = TickScheduler(cfg, world, repo, Events(), mutex)
        scheduler.runOneTickSafely()

        val ran = kotlinx.coroutines.withTimeout(2_000) { mutex.withLock { true } }
        assertTrue(ran)
    }

    @Test fun `a throwing admin handler still writes its audit line`() = testApplication {
        val logger = org.slf4j.LoggerFactory.getLogger("er.server.AdminRoutes")
            as ch.qos.logback.classic.Logger
        val appender = ch.qos.logback.core.read.ListAppender<ch.qos.logback.classic.spi.ILoggingEvent>()
        appender.start()
        logger.addAppender(appender)
        try {
            val deps = adminDeps()
            application {
                module(deps)
                routing {
                    route("/admin") {
                        routeGet("/boom") {
                            audited(call, deps) { throw IllegalStateException("half-done, then boom") }
                        }
                    }
                }
            }
            client.get("/admin/boom") { header("Authorization", "Bearer $token") }
        } finally {
            logger.detachAppender(appender)
        }
        val lines = appender.list.map { it.formattedMessage }.filter { "/admin/boom" in it }
        assertEquals(1, lines.size, "the half-succeeded call must reach the audit trail: $lines")
        assertTrue(lines.single().endsWith("-> 500"), lines.single())
    }
}
