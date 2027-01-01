package er.server

import er.sim.Army
import er.sim.Empire
import er.sim.Garrison
import er.sim.Hexes
import er.sim.MoveArmy
import er.sim.Order
import er.sim.Terrain
import er.sim.Tuning
import er.sim.UnitTypes
import er.sim.WorldState
import io.ktor.client.HttpClient
import io.ktor.client.plugins.cookies.*
import io.ktor.client.request.*
import io.ktor.client.statement.*
import io.ktor.http.*
import io.ktor.server.testing.*
import kotlinx.serialization.json.*
import kotlin.test.*

class OrderRoutesTest {
    /**
     * Cleans the shared container's `orders` table, using [deps]'s own (shared, lazily-created)
     * datasource rather than opening a fresh `Db.connect(...)` pool — JUnit5 instantiates this
     * class once per `@Test` method, and with 11 methods a per-method HikariCP pool (10
     * connections apiece by default, eagerly warmed) is enough to exhaust the test Postgres
     * container's connection limit and fail unrelated test classes with "too many clients
     * already". Every test method here seeds empire id 1 (and 2) into its own fresh in-RAM
     * [WorldHolder], but `replaceOrders`/`pendingOrderFor` hit the *shared* Postgres container
     * used by every test class, so a pending row for empire 1 left behind by an earlier test (in
     * this class or another) would make an unrelated test's `GET /orders` assertion see stale
     * data instead of a clean slate.
     */
    private fun cleanOrders(deps: ServerDeps) {
        deps.ds.connection.use { c ->
            c.createStatement().use { st -> st.execute("DELETE FROM orders") }
        }
    }

    /** First non-water hex in raster order, so tests have a stable place to plant a capital. */
    private fun firstLandHex(s: WorldState): Int {
        for (i in 0 until s.size) if (s.terrain[i].toInt() != Terrain.WATER) return i
        error("no land hex in generated world")
    }

    /** First water hex in raster order, for a guaranteed-invalid move-path target. */
    private fun firstWaterHex(s: WorldState): Int {
        for (i in 0 until s.size) if (s.terrain[i].toInt() == Terrain.WATER) return i
        error("no water hex in generated world")
    }

    /**
     * Seeds empire 1 (treasury 1000, owned capital + neighboring hexes, one army) and a second,
     * unrelated empire 2 with its own army, directly into [deps]'s [WorldHolder]. Returns
     * (capital hex, empire 1's army id, empire 2's army id) so tests can submit both legitimate
     * orders and orders that reference an army that belongs to someone else.
     */
    private fun seedEmpire(deps: ServerDeps): Triple<Int, Int, Int> {
        val s = deps.world.state
        val capital = firstLandHex(s)
        s.owner[capital] = 1
        val neighbors = IntArray(6)
        val n = Hexes.neighbors(capital, s.width, s.height, neighbors)
        for (i in 0 until n) s.owner[neighbors[i]] = 1

        s.empires += Empire(id = 1, name = "Testland", capitalHex = capital, treasury = 1000)
        s.armies += Army(id = 1, empireId = 1, hex = capital, strength = 100)

        s.empires += Empire(id = 2, name = "Otherland", capitalHex = capital, treasury = 1000)
        s.armies += Army(id = 2, empireId = 2, hex = capital, strength = 50)

        return Triple(capital, 1, 2)
    }

    private suspend fun errorReasons(resp: HttpResponse): List<String> =
        runCatching {
            Json.parseToJsonElement(resp.bodyAsText()).jsonObject
        }.getOrNull()?.let { obj ->
            obj["errors"]?.jsonArray?.map { it.jsonObject.getValue("reason").jsonPrimitive.content }
        } ?: emptyList()

    @Test fun `valid move and recruit orders succeed and GET echoes them`() = testApplication {
        val deps = testDeps()
        cleanOrders(deps)
        val (capital, armyId, _) = seedEmpire(deps)
        application { module(deps) }
        val client = createClient { install(HttpCookies) }
        loginAs(client, deps, "orders-valid", empireId = 1)

        val body = """[{"type":"move","armyId":$armyId,"path":[$capital]},{"type":"recruit","strength":10}]"""
        val resp = client.post("/orders") {
            contentType(ContentType.Application.Json)
            setBody(body)
        }
        assertEquals(HttpStatusCode.OK, resp.status, resp.bodyAsText())
        val json = Json.parseToJsonElement(resp.bodyAsText()).jsonObject
        assertEquals(deps.world.state.tick + 1, json.getValue("queuedForTick").jsonPrimitive.long)

        val getResp = client.get("/orders")
        assertEquals(HttpStatusCode.OK, getResp.status)
        assertEquals(Json.parseToJsonElement(body), Json.parseToJsonElement(getResp.bodyAsText()))
    }

    @Test fun `move of a foreign army is rejected as not yours`() = testApplication {
        val deps = testDeps()
        cleanOrders(deps)
        val (_, _, foreignArmyId) = seedEmpire(deps)
        application { module(deps) }
        val client = createClient { install(HttpCookies) }
        loginAs(client, deps, "orders-foreign-army", empireId = 1)

        val resp = client.post("/orders") {
            contentType(ContentType.Application.Json)
            setBody("""[{"type":"move","armyId":$foreignArmyId,"path":[]}]""")
        }
        assertEquals(HttpStatusCode.UnprocessableEntity, resp.status)
        val reasons = errorReasons(resp)
        assertTrue(reasons.any { it.contains("not yours") }, "reasons=$reasons")

        // Nothing stored.
        assertEquals(JsonArray(emptyList()), Json.parseToJsonElement(client.get("/orders").bodyAsText()))
    }

    /** Round 10: 257 is 1 under an 8-bit mask, so a narrow check would let realm 1 build here. */
    @Test fun `realm 257 may garrison its own hex and realm 1 may not`() = testApplication {
        val deps = testDeps()
        cleanOrders(deps)
        seedEmpire(deps)
        val s = deps.world.state
        val hex = (0 until s.size).first { s.owner[it] == 0 && s.terrain[it].toInt() != Terrain.WATER }
        s.owner[hex] = 257
        s.empires += Empire(id = 257, name = "Farland", capitalHex = hex, treasury = 1000)
        application { module(deps) }
        val body = """[{"type":"garrison","hex":$hex,"strength":10}]"""

        val owner = createClient { install(HttpCookies) }
        loginAs(owner, deps, "orders-realm-257", empireId = 257)
        val accepted = owner.post("/orders") {
            contentType(ContentType.Application.Json)
            setBody(body)
        }
        assertEquals(HttpStatusCode.OK, accepted.status, accepted.bodyAsText())
        assertEquals(Json.parseToJsonElement(body), Json.parseToJsonElement(owner.get("/orders").bodyAsText()))

        val other = createClient { install(HttpCookies) }
        loginAs(other, deps, "orders-realm-1", empireId = 1)
        val refused = other.post("/orders") {
            contentType(ContentType.Application.Json)
            setBody(body)
        }
        assertEquals(HttpStatusCode.UnprocessableEntity, refused.status)
        assertEquals(listOf("hex $hex not yours"), errorReasons(refused))
    }

    @Test fun `recruit costing more than treasury is rejected`() = testApplication {
        val deps = testDeps()
        cleanOrders(deps)
        seedEmpire(deps)
        application { module(deps) }
        val client = createClient { install(HttpCookies) }
        loginAs(client, deps, "orders-overspend", empireId = 1)

        // treasury is 1000; armyCostPerStrength defaults to 10, so 101 strength costs 1010.
        val costPerStrength = deps.cfg.tuning.unitTypes[UnitTypes.INFANTRY].cost
        val strength = (1000 / costPerStrength) + 1
        val resp = client.post("/orders") {
            contentType(ContentType.Application.Json)
            setBody("""[{"type":"recruit","strength":$strength}]""")
        }
        assertEquals(HttpStatusCode.UnprocessableEntity, resp.status)
        assertEquals(JsonArray(emptyList()), Json.parseToJsonElement(client.get("/orders").bodyAsText()))
    }

    /**
     * Issue #381: elimination never touches the treasury (CapturePass flips the flag, clears
     * garrisons and reverts hexes), so a fallen empire keeps what it banked and every cost check
     * here happily passes. Without an elimination check the order is accepted, stored, and only
     * the tick refuses it — "recruit: empire not found or eliminated", a whole tick later. The
     * client's disabled buttons are the first line; this is the one a stale tab cannot walk past.
     */
    @Test fun `orders from an eliminated empire are refused at submission, not a tick later`() = testApplication {
        val deps = testDeps()
        cleanOrders(deps)
        seedEmpire(deps)
        deps.world.state.empire(1)!!.eliminated = true
        application { module(deps) }
        val client = createClient { install(HttpCookies) }
        loginAs(client, deps, "orders-eliminated", empireId = 1)

        // Comfortably affordable against the seeded 1000 treasury: the refusal must be about
        // being dead, not about the price.
        val resp = client.post("/orders") {
            contentType(ContentType.Application.Json)
            setBody("""[{"type":"recruit","strength":10}]""")
        }

        assertEquals(HttpStatusCode.UnprocessableEntity, resp.status)
        assertTrue(
            errorReasons(resp).any { "eliminated" in it },
            "the refusal should say why: ${'$'}{errorReasons(resp)}",
        )
        // And nothing was stored — a refused submission must not leave a pending row behind.
        assertEquals(JsonArray(emptyList()), Json.parseToJsonElement(client.get("/orders").bodyAsText()))
    }

    @Test fun `the same order from a living empire is still queued`() = testApplication {
        val deps = testDeps()
        cleanOrders(deps)
        seedEmpire(deps)
        application { module(deps) }
        val client = createClient { install(HttpCookies) }
        loginAs(client, deps, "orders-still-alive", empireId = 1)

        val resp = client.post("/orders") {
            contentType(ContentType.Application.Json)
            setBody("""[{"type":"recruit","strength":10}]""")
        }

        assertEquals(HttpStatusCode.OK, resp.status)
    }

    @Test fun `SOMEONE ELSE's elimination does not block my orders`() = testApplication {
        // The mirror of the client's `e.id == myId` pin: gate on "any empire is eliminated" and
        // every survivor loses the ability to give orders the moment one player falls.
        val deps = testDeps()
        cleanOrders(deps)
        seedEmpire(deps)
        deps.world.state.empire(2)!!.eliminated = true
        application { module(deps) }
        val client = createClient { install(HttpCookies) }
        loginAs(client, deps, "orders-other-fell", empireId = 1)

        val resp = client.post("/orders") {
            contentType(ContentType.Application.Json)
            setBody("""[{"type":"recruit","strength":10}]""")
        }

        assertEquals(HttpStatusCode.OK, resp.status)
    }

    @Test fun `move path through water is rejected`() = testApplication {
        val deps = testDeps()
        cleanOrders(deps)
        val (_, armyId, _) = seedEmpire(deps)
        val waterHex = firstWaterHex(deps.world.state)
        application { module(deps) }
        val client = createClient { install(HttpCookies) }
        loginAs(client, deps, "orders-water", empireId = 1)

        val resp = client.post("/orders") {
            contentType(ContentType.Application.Json)
            setBody("""[{"type":"move","armyId":$armyId,"path":[$waterHex]}]""")
        }
        assertEquals(HttpStatusCode.UnprocessableEntity, resp.status)
        val reasons = errorReasons(resp)
        assertTrue(reasons.any { it.contains("water") }, "reasons=$reasons")
    }

    // Round 7 Task 2: a range is a wall, and the wall has to answer at submission time. Without
    // this the order is accepted, the army walks to the foot of the mountain and stops there for
    // good — a plan that fails silently a tick later, which is the #184 shape the client already
    // refuses to ship anywhere else.
    @Test fun `move path through a mountain is rejected`() = testApplication {
        val deps = testDeps()
        cleanOrders(deps)
        val (_, armyId, _) = seedEmpire(deps)
        val mountainHex = deps.world.state.let { st ->
            (0 until st.size).first { st.terrain[it].toInt() == Terrain.MOUNTAIN }
        }
        application { module(deps) }
        val client = createClient { install(HttpCookies) }
        loginAs(client, deps, "orders-mountain", empireId = 1)

        val resp = client.post("/orders") {
            contentType(ContentType.Application.Json)
            setBody("""[{"type":"move","armyId":$armyId,"path":[$mountainHex]}]""")
        }

        assertEquals(HttpStatusCode.UnprocessableEntity, resp.status)
        val reasons = errorReasons(resp)
        assertTrue(reasons.any { it.contains("impassable") }, "reasons=$reasons")
    }

    // The pass is the point of the wall: hills inside a range must stay submittable, or the
    // refusal above would have made ranges uncrossable rather than crossable in one place.
    @Test fun `move path through a hills pass is accepted`() = testApplication {
        val deps = testDeps()
        cleanOrders(deps)
        val (armyHex, armyId, _) = seedEmpire(deps)
        val buf = IntArray(6)
        val st = deps.world.state
        val n = Hexes.neighbors(armyHex, st.width, st.height, buf)
        val step = (0 until n).map { buf[it] }.first { st.terrain[it].toInt() != Terrain.WATER }
        st.terrain[step] = Terrain.HILLS.toByte()
        application { module(deps) }
        val client = createClient { install(HttpCookies) }
        loginAs(client, deps, "orders-pass", empireId = 1)

        val resp = client.post("/orders") {
            contentType(ContentType.Application.Json)
            setBody("""[{"type":"move","armyId":$armyId,"path":[$step]}]""")
        }

        assertEquals(HttpStatusCode.OK, resp.status)
    }

    @Test fun `resubmission replaces the pending order, GET shows only the latest`() = testApplication {
        val deps = testDeps()
        cleanOrders(deps)
        val (_, armyId, _) = seedEmpire(deps)
        application { module(deps) }
        val client = createClient { install(HttpCookies) }
        loginAs(client, deps, "orders-resubmit", empireId = 1)

        val first = """[{"type":"recruit","strength":10}]"""
        val second = """[{"type":"move","armyId":$armyId,"path":[]}]"""
        assertEquals(HttpStatusCode.OK, client.post("/orders") {
            contentType(ContentType.Application.Json); setBody(first)
        }.status)
        assertEquals(HttpStatusCode.OK, client.post("/orders") {
            contentType(ContentType.Application.Json); setBody(second)
        }.status)

        val getResp = client.get("/orders")
        assertEquals(HttpStatusCode.OK, getResp.status)
        assertEquals(Json.parseToJsonElement(second), Json.parseToJsonElement(getResp.bodyAsText()))
    }

    @Test fun `session without an empire is forbidden`() = testApplication {
        val deps = testDeps()
        cleanOrders(deps)
        seedEmpire(deps)
        application { module(deps) }
        val client = createClient { install(HttpCookies) }
        loginAs(client, deps, "orders-no-empire")

        val postResp = client.post("/orders") {
            contentType(ContentType.Application.Json)
            setBody("""[]""")
        }
        assertEquals(HttpStatusCode.Forbidden, postResp.status)
        assertEquals("no empire", Json.parseToJsonElement(postResp.bodyAsText()).jsonObject.getValue("error").jsonPrimitive.content)

        assertEquals(HttpStatusCode.Forbidden, client.get("/orders").status)
    }

    @Test fun `unauthenticated orders request is 401`() = testApplication {
        val deps = testDeps()
        cleanOrders(deps)
        application { module(deps) }
        assertEquals(HttpStatusCode.Unauthorized, client.get("/orders").status)
        assertEquals(HttpStatusCode.Unauthorized, client.post("/orders") {
            contentType(ContentType.Application.Json); setBody("[]")
        }.status)
    }

    @Test fun `absurdly large recruit strength is rejected, not treated as free via overflow`() = testApplication {
        val deps = testDeps()
        cleanOrders(deps)
        seedEmpire(deps)
        application { module(deps) }
        val client = createClient { install(HttpCookies) }
        loginAs(client, deps, "orders-huge-strength", empireId = 1)

        // 300_000_000 * armyCostPerStrength overflows Int32 (wraps negative), which used to slip
        // past the `cost > 0` accumulation and be accepted for free. Must be rejected outright.
        val resp = client.post("/orders") {
            contentType(ContentType.Application.Json)
            setBody("""[{"type":"recruit","strength":300000000}]""")
        }
        assertEquals(HttpStatusCode.UnprocessableEntity, resp.status, resp.bodyAsText())
        val reasons = errorReasons(resp)
        assertTrue(reasons.any { it.contains("out of range") }, "reasons=$reasons")
        assertEquals(JsonArray(emptyList()), Json.parseToJsonElement(client.get("/orders").bodyAsText()))
    }

    @Test fun `negative recruit strength is rejected`() = testApplication {
        val deps = testDeps()
        cleanOrders(deps)
        seedEmpire(deps)
        application { module(deps) }
        val client = createClient { install(HttpCookies) }
        loginAs(client, deps, "orders-negative-strength", empireId = 1)

        val resp = client.post("/orders") {
            contentType(ContentType.Application.Json)
            setBody("""[{"type":"recruit","strength":-5}]""")
        }
        assertEquals(HttpStatusCode.UnprocessableEntity, resp.status, resp.bodyAsText())
        val reasons = errorReasons(resp)
        assertTrue(reasons.any { it.contains("out of range") }, "reasons=$reasons")
    }

    @Test fun `malformed JSON body is a 422, not a 500`() = testApplication {
        val deps = testDeps()
        cleanOrders(deps)
        seedEmpire(deps)
        application { module(deps) }
        val client = createClient { install(HttpCookies) }
        loginAs(client, deps, "orders-malformed", empireId = 1)

        val resp = client.post("/orders") {
            contentType(ContentType.Application.Json)
            setBody("""not valid json at all {""")
        }
        assertEquals(HttpStatusCode.UnprocessableEntity, resp.status)
        val reasons = errorReasons(resp)
        assertTrue(reasons.any { it.contains("malformed") }, "reasons=$reasons")
        // The generic reason must not leak the raw parser exception text back to the client.
        assertFalse(resp.bodyAsText().contains("kotlinx.serialization"))
    }

    @Test fun `more than 200 orders in one submission is rejected as too many orders`() = testApplication {
        val deps = testDeps()
        cleanOrders(deps)
        seedEmpire(deps)
        application { module(deps) }
        val client = createClient { install(HttpCookies) }
        loginAs(client, deps, "orders-too-many", empireId = 1)

        // 201 cheap, individually-valid orders (0 cost -- disband of a nonexistent army would fail
        // structurally, so use recruit with strength 0... no, strength must be >=1; use a
        // zero-cost order type instead: DisbandArmy would fail "not found". Recruit at strength 1
        // has a nonzero but affordable cost with the default tuning and this empire's treasury.)
        val body = (0 until 201).joinToString(",", prefix = "[", postfix = "]") {
            """{"type":"recruit","strength":1}"""
        }
        val resp = client.post("/orders") {
            contentType(ContentType.Application.Json)
            setBody(body)
        }
        assertEquals(HttpStatusCode.UnprocessableEntity, resp.status, resp.bodyAsText())
        val reasons = errorReasons(resp)
        assertTrue(reasons.any { it.contains("too many orders") }, "reasons=$reasons")
        assertEquals(JsonArray(emptyList()), Json.parseToJsonElement(client.get("/orders").bodyAsText()))
    }

    @Test fun `an oversized payload is rejected as too large`() = testApplication {
        val deps = testDeps()
        cleanOrders(deps)
        seedEmpire(deps)
        application { module(deps) }
        val client = createClient { install(HttpCookies) }
        loginAs(client, deps, "orders-oversized", empireId = 1)

        // A single order padded with a huge unknown field -- structurally still "one order" (under
        // the 200-order cap) but the raw body exceeds the byte-size cap on its own.
        val padding = "x".repeat(300_000)
        val body = """[{"type":"recruit","strength":1,"padding":"$padding"}]"""
        val resp = client.post("/orders") {
            contentType(ContentType.Application.Json)
            setBody(body)
        }
        assertEquals(HttpStatusCode.UnprocessableEntity, resp.status, resp.bodyAsText())
        val reasons = errorReasons(resp)
        assertTrue(reasons.any { it.contains("payload too large") }, "reasons=$reasons")
        assertEquals(JsonArray(emptyList()), Json.parseToJsonElement(client.get("/orders").bodyAsText()))
    }

    @Test fun `unknown field on a stored order round-trips through ordersFromJson without throwing`() =
        testApplication {
            val deps = testDeps()
            cleanOrders(deps)
            val (_, armyId, _) = seedEmpire(deps)
            application { module(deps) }
            val client = createClient { install(HttpCookies) }
            loginAs(client, deps, "orders-unknown-field", empireId = 1)

            // "surprise":"field" is not part of the move DTO; ignoreUnknownKeys must let the
            // submission through and the exact same lenience must apply when the stored payload
            // is later replayed by ordersFromJson (Task 20's scheduler), or a payload accepted
            // here could crash execution.
            val body = """[{"type":"move","armyId":$armyId,"path":[],"surprise":"field"}]"""
            val resp = client.post("/orders") {
                contentType(ContentType.Application.Json)
                setBody(body)
            }
            assertEquals(HttpStatusCode.OK, resp.status, resp.bodyAsText())

            val stored = client.get("/orders").bodyAsText()
            val orders = ordersFromJson(stored, empireId = 1)
            assertEquals(1, orders.size)
            assertTrue(orders.single() is er.sim.MoveArmy)
        }
    // --- Round 8 Task 3: a river with no bridge is refused at submission ----------------------
    //
    // Refused here rather than left to MovementPass, for the reason the mountain refusal above
    // records: the pass would accept the order, walk the army to the near bank and park it there,
    // which is a plan that fails silently a tick later.

    /** The army's own hex and a dry neighbour of it, with `state` on the edge between them. */
    private fun bankAndCrossing(deps: ServerDeps, armyHex: Int, state: Int): Int {
        val s = deps.world.state
        val out = IntArray(6)
        val n = Hexes.neighbors(armyHex, s.width, s.height, out)
        val across = (0 until n).map { out[it] }
            .first { s.terrain[it].toInt() != Terrain.WATER && t9MoveCost(s, it) != -1 }
        Hexes.setEdge(s, armyHex, across, state)
        return across
    }

    private fun t9MoveCost(s: WorldState, hex: Int): Int =
        Tuning().terrainMoveCost[s.terrain[hex].toInt()]

    @Test fun `move path across an unbridged river is rejected`() = testApplication {
        val deps = testDeps()
        cleanOrders(deps)
        val (_, armyId, _) = seedEmpire(deps)
        val army = deps.world.state.armies.first { it.id == armyId }
        val across = bankAndCrossing(deps, army.hex, Hexes.EDGE_RIVER)
        application { module(deps) }
        val client = createClient { install(HttpCookies) }
        loginAs(client, deps, "orders-river", empireId = 1)

        val resp = client.post("/orders") {
            contentType(ContentType.Application.Json)
            setBody("""[{"type":"move","armyId":$armyId,"path":[$across]}]""")
        }

        assertEquals(HttpStatusCode.UnprocessableEntity, resp.status)
        val reasons = errorReasons(resp)
        assertTrue(
            reasons.any { it == "move path crosses a river without a bridge" },
            "reasons=$reasons"
        )
    }

    @Test fun `the same path with a bridge is accepted`() = testApplication {
        // The bridge is the point of the wall, exactly as the pass is the point of a range.
        val deps = testDeps()
        cleanOrders(deps)
        val (_, armyId, _) = seedEmpire(deps)
        val army = deps.world.state.armies.first { it.id == armyId }
        val across = bankAndCrossing(deps, army.hex, Hexes.EDGE_BRIDGE)
        application { module(deps) }
        val client = createClient { install(HttpCookies) }
        loginAs(client, deps, "orders-bridge", empireId = 1)

        val resp = client.post("/orders") {
            contentType(ContentType.Application.Json)
            setBody("""[{"type":"move","armyId":$armyId,"path":[$across]}]""")
        }

        assertEquals(HttpStatusCode.OK, resp.status)
    }

    @Test fun `water still gets the truer sentence about a coast`() = testApplication {
        // Ordering pin: a water hex behind a river edge must still read "crosses water", because
        // that is the thing about it a player can act on.
        val deps = testDeps()
        cleanOrders(deps)
        val (_, armyId, _) = seedEmpire(deps)
        val s = deps.world.state
        val army = s.armies.first { it.id == armyId }
        val out = IntArray(6)
        val n = Hexes.neighbors(army.hex, s.width, s.height, out)
        val water = (0 until n).map { out[it] }.firstOrNull { s.terrain[it].toInt() == Terrain.WATER }
            ?: run {
                // No coast beside this army: make one, so the ordering is still exercised.
                val victim = out[0]
                s.terrain[victim] = Terrain.WATER.toByte()
                victim
            }
        Hexes.setEdge(s, army.hex, water, Hexes.EDGE_RIVER)
        application { module(deps) }
        val client = createClient { install(HttpCookies) }
        loginAs(client, deps, "orders-river-water", empireId = 1)

        val resp = client.post("/orders") {
            contentType(ContentType.Application.Json)
            setBody("""[{"type":"move","armyId":$armyId,"path":[$water]}]""")
        }

        assertEquals(HttpStatusCode.UnprocessableEntity, resp.status)
        assertTrue(errorReasons(resp).any { it.contains("water") }, "reasons=${errorReasons(resp)}")
    }

    // --- Round 11 Task 7: orders by unit type -------------------------------------------------

    /** Seeds as [seedEmpire] does, logs in as empire 1, and hands [play] the client and the server's own parts. */
    private fun asClient(
        username: String,
        tuning: Tuning = Tuning(),
        prepare: (WorldState) -> Unit = {},
        play: suspend (client: HttpClient, deps: ServerDeps) -> Unit,
    ) = testApplication {
        val base = testDeps()
        val deps = ServerDeps(base.cfg.copy(tuning = tuning), base.ds, base.accounts, base.world, base.repo, base.events)
        cleanOrders(deps)
        seedEmpire(deps)
        prepare(deps.world.state)
        application { module(deps) }
        val client = createClient { install(HttpCookies) }
        loginAs(client, deps, username, empireId = 1)
        play(client, deps)
    }

    /**
     * As [asClient], but hands [play] a `submit` that posts one submission and returns its refusals
     * as "index: reason" — an empty list means it was queued.
     */
    private fun asPlayer(
        username: String,
        tuning: Tuning = Tuning(),
        prepare: (WorldState) -> Unit = {},
        play: suspend (submit: suspend (String) -> List<String>) -> Unit,
    ) = asClient(username, tuning, prepare) { client, deps ->
        play { body ->
            cleanOrders(deps)
            val resp = client.post("/orders") {
                contentType(ContentType.Application.Json)
                setBody(body)
            }
            val held = Json.parseToJsonElement(client.get("/orders").bodyAsText())
            if (resp.status == HttpStatusCode.OK) {
                val read = ordersToJson(ordersJson.decodeFromString<List<OrderDto>>(body))
                assertEquals(Json.parseToJsonElement(read), held, "a queued submission is stored as the server read it")
                emptyList()
            } else {
                assertEquals(HttpStatusCode.UnprocessableEntity, resp.status, resp.bodyAsText())
                assertEquals(JsonArray(emptyList()), held, "a refused submission stores nothing")
                Json.parseToJsonElement(resp.bodyAsText()).jsonObject.getValue("errors").jsonArray.map {
                    val error = it.jsonObject
                    "${error.getValue("index").jsonPrimitive.int}: ${error.getValue("reason").jsonPrimitive.content}"
                }
            }
        }
    }

    private fun overspend(index: Int, cost: Int, treasury: Int) =
        "$index: insufficient treasury: cumulative cost $cost exceeds treasury $treasury"

    @Test fun `a reinforce of infantry is priced at intake`() =
        asPlayer("orders-reinforce-price", prepare = { it.empire(1)!!.treasury = 1001 }) { submit ->
            assertEquals(emptyList(), submit("""[{"type":"reinforce","armyId":1,"amount":100}]"""))
            assertEquals(
                listOf(overspend(0, 1010, 1001)),
                submit("""[{"type":"reinforce","armyId":1,"amount":101}]"""),
            )
        }

    /** Every order the frozen web client can send, in its own shapes, at the prices it computes. */
    @Test fun `the frozen client's six orders are queued and priced as before`() {
        val spare = { s: WorldState ->
            val capital = s.empire(1)!!.capitalHex
            s.armies += Army(id = 3, empireId = 1, hex = capital, strength = 30)
            s.garrisons += Garrison(id = 4, empireId = 1, hex = capital, strength = 10)
        }
        lateinit var world: WorldState
        asPlayer("orders-frozen-client", prepare = { spare(it); world = it }) { submit ->
            val capital = world.empire(1)!!.capitalHex
            val body = """[{"type":"recruit","strength":50},{"type":"reinforce","armyId":1,"amount":42},""" +
                """{"type":"move","armyId":1,"path":[$capital]},{"type":"disband_army","armyId":3},""" +
                """{"type":"disband_garrison","garrisonId":4},{"type":"garrison","hex":$capital,"strength":10}]"""
            assertEquals(emptyList(), submit(body), "500 + 420 + 80 is all of a treasury of 1,000")
            world.empire(1)!!.treasury = 999
            assertEquals(listOf(overspend(5, 1000, 999)), submit(body))
        }
    }

    @Test fun `the old orders are refused with the sentences they always had`() =
        asPlayer("orders-old-sentences") { submit ->
            for (strength in listOf(0, -5, 1_000_001)) {
                assertEquals(listOf("0: recruit strength out of range"), submit("""[{"type":"recruit","strength":$strength}]"""))
                assertEquals(
                    listOf("0: reinforce amount out of range"),
                    submit("""[{"type":"reinforce","armyId":1,"amount":$strength}]"""),
                )
            }
            // Two faults at once: the army comes first, as it does in the sim.
            assertEquals(listOf("0: army 2 not yours"), submit("""[{"type":"reinforce","armyId":2,"amount":0}]"""))
            assertEquals(listOf("0: army 77 not found"), submit("""[{"type":"reinforce","armyId":77,"amount":0}]"""))
            assertEquals(listOf("0: army 77 not found"), submit("""[{"type":"move","armyId":77,"path":[-1]}]"""))
            assertEquals(listOf("0: army 2 not yours"), submit("""[{"type":"disband_army","armyId":2}]"""))
            assertEquals(listOf("0: move path leaves the map"), submit("""[{"type":"move","armyId":1,"path":[-1]}]"""))
            val long = List(10_001) { 0 }
            assertEquals(listOf("0: path too long"), submit("""[{"type":"move","armyId":1,"path":$long}]"""))
        }

    @Test fun `a recruit by type is priced by type`() = asPlayer("orders-typed-recruit") { submit ->
        assertEquals(emptyList(), submit("""[{"type":"recruit","counts":{"cavalry":50}}]"""), "20 a head is all of 1,000")
        assertEquals(
            listOf(overspend(1, 1010, 1000)),
            submit("""[{"type":"recruit","counts":{"cavalry":50}},{"type":"recruit","counts":{"infantry":1}}]"""),
        )
        assertEquals(
            listOf(overspend(1, 1010, 1000)),
            submit("""[{"type":"recruit","counts":{"infantry":40,"cavalry":15,"siege":15}},{"type":"recruit","strength":1}]"""),
        )
    }

    @Test fun `a reinforce by type is priced by type`() = asPlayer("orders-typed-reinforce", prepare = {
        it.empire(1)!!.treasury = 999
    }) { submit ->
        assertEquals(listOf(overspend(0, 1000, 999)), submit("""[{"type":"reinforce","armyId":1,"counts":{"cavalry":50}}]"""))
        assertEquals(emptyList(), submit("""[{"type":"reinforce","armyId":1,"counts":{"cavalry":49}}]"""))
    }

    @Test fun `counts that say nothing usable are refused, each with its own sentence`() =
        asPlayer("orders-counts-refused", prepare = { it.empire(1)!!.treasury = Int.MAX_VALUE }) { submit ->
            for ((fields, sentence) in listOf(
                """"NUMBER":5,"counts":{"cavalry":5}""" to "NEEDS",
                """"other":1""" to "NEEDS",
                """"NUMBER":null,"counts":null""" to "NEEDS",
                """"counts":{"dragons":1}""" to "unknown unit type",
                """"counts":{"infantry":5,"Cavalry":0}""" to "unknown unit type",
                """"counts":{"dragons":-1,"siege":-1}""" to "unknown unit type",
                """"counts":{"infantry":-1,"cavalry":10}""" to "RANGE",
                """"counts":{}""" to "RANGE",
                """"counts":{"infantry":0,"cavalry":0,"siege":0}""" to "RANGE",
                """"counts":{"infantry":500000,"siege":500001}""" to "RANGE",
                // Both would be cheap or free in 32 bits: a cost of six billion, and a total that wraps to 1.
                """"counts":{"siege":300000000}""" to "RANGE",
                """"counts":{"infantry":2147483647,"cavalry":2147483647,"siege":3}""" to "RANGE",
            )) {
                fun reason(needs: String, range: String) =
                    listOf("0: " + sentence.replace("NEEDS", needs).replace("RANGE", range))
                assertEquals(
                    reason("recruit needs strength or counts", "recruit strength out of range"),
                    submit("""[{"type":"recruit",${fields.replace("NUMBER", "strength")}}]"""),
                    fields,
                )
                assertEquals(
                    reason("reinforce needs amount or counts", "reinforce amount out of range"),
                    submit("""[{"type":"reinforce","armyId":1,${fields.replace("NUMBER", "amount")}}]"""),
                    fields,
                )
            }
            // The largest order there is, spread over the types.
            assertEquals(emptyList(), submit("""[{"type":"recruit","counts":{"infantry":500000,"siege":500000}}]"""))
            // The army comes before the counts, as in the sim.
            assertEquals(listOf("0: army 2 not yours"), submit("""[{"type":"reinforce","armyId":2,"counts":{"dragons":1}}]"""))
        }

    /** Army 3: 100 infantry and 40 cavalry at the capital. Army 4: 50 cavalry beside it. */
    private fun mixedArmies(s: WorldState) {
        val capital = s.empire(1)!!.capitalHex
        s.empire(1)!!.treasury = 1000
        s.armies += Army(id = 3, empireId = 1, hex = capital, counts = UnitTypes.counts(infantry = 100, cavalry = 40))
        s.armies += Army(id = 4, empireId = 1, hex = capital, counts = UnitTypes.counts(cavalry = 50))
    }

    private fun split(counts: String, armyId: Int = 3, path: String? = null) =
        """{"type":"split","armyId":$armyId,"counts":{$counts}${if (path == null) "" else ""","path":$path"""}}"""

    @Test fun `a split is free, and refused in the order the sim would refuse it`() =
        asPlayer("orders-split", prepare = { mixedArmies(it); it.empire(1)!!.treasury = 0 }) { submit ->
            assertEquals(emptyList(), submit("[${split(""""cavalry":40""")}]"))
            assertEquals(emptyList(), submit("[${split(""""infantry":90,"cavalry":40""")}]"), "ten stay behind")
            assertEquals(emptyList(), submit("[${split(""""infantry":10""", path = "[]")}]"))

            val cases = listOf(
                split(""""cavalry":10""", armyId = 77) to "army 77 not found",
                split(""""cavalry":10""", armyId = 2) to "army 2 not yours",
                split(""""dragons":10""") to "unknown unit type",
                split(""""infantry":-1,"cavalry":11""") to "split counts out of range",
                split("") to "split counts out of range",
                split(""""infantry":1000001""") to "split counts out of range",
                split(""""infantry":2147483647,"cavalry":2147483647,"siege":3""") to "split counts out of range",
                split(""""cavalry":41""") to "split takes more than the army has",
                split(""""infantry":10,"siege":1""") to "split takes more than the army has",
                split(""""cavalry":9""") to "split leaves a half under 10 units",
                split(""""infantry":91,"cavalry":40""") to "split leaves a half under 10 units",
                split(""""infantry":100,"cavalry":40""") to "split leaves a half under 10 units",
                // Two faults at once.
                split(""""dragons":-1""", armyId = 2) to "army 2 not yours",
                split(""""dragons":-1""") to "unknown unit type",
                split(""""siege":1""") to "split takes more than the army has",
                split(""""cavalry":9""", path = "[-1]") to "split leaves a half under 10 units",
            )
            for ((order, sentence) in cases) assertEquals(listOf("0: $sentence"), submit("[$order]"), order)
            assertEquals(listOf("0: malformed order payload"), submit("""[{"type":"split","armyId":3}]"""))
        }

    @Test fun `a split's path is checked as a move's is`() {
        lateinit var paths: List<Pair<String, String>>
        asPlayer("orders-split-path", prepare = { s ->
            mixedArmies(s)
            val out = IntArray(6)
            val capital = s.empire(1)!!.capitalHex
            Hexes.neighbors(capital, s.width, s.height, out)
            s.terrain[out[0]] = Terrain.PLAINS.toByte()
            Hexes.setEdge(s, capital, out[0], Hexes.EDGE_RIVER)
            val mountain = (0 until s.size).first { s.terrain[it].toInt() == Terrain.MOUNTAIN }
            paths = listOf(
                "[${firstWaterHex(s)}]" to "move path crosses water",
                "[$mountain]" to "move path crosses impassable terrain",
                "[${out[0]}]" to "move path crosses a river without a bridge",
                "[${s.size}]" to "move path leaves the map",
                "${List(10_001) { capital }}" to "path too long",
            )
        }) { submit ->
            for ((path, sentence) in paths) {
                assertEquals(listOf("0: $sentence"), submit("[${split(""""cavalry":20""", path = path)}]"))
                assertEquals(listOf("0: $sentence"), submit("""[{"type":"move","armyId":3,"path":$path}]"""))
            }
        }
    }

    /** Intake sees the world as it stands; the sim applies the orders in turn, and may well have the units by then. */
    @Test fun `a split is left to the sim once an earlier order adds to the army`() =
        asPlayer("orders-split-after", prepare = ::mixedArmies) { submit ->
            val tooMany = split(""""cavalry":45""")
            val tooFewLeft = split(""""infantry":95,"cavalry":40""")
            val reinforce = """{"type":"reinforce","armyId":3,"counts":{"cavalry":5}}"""
            val merge = """{"type":"merge","armyId":4,"intoArmyId":3}"""
            for (order in listOf(tooMany, tooFewLeft)) {
                assertEquals(emptyList(), submit("[$reinforce,$order]"))
                assertEquals(emptyList(), submit("[$merge,$order]"))
            }

            val refused = "split takes more than the army has"
            assertEquals(listOf("0: $refused"), submit("[$tooMany]"))
            assertEquals(listOf("0: $refused"), submit("[$tooMany,$reinforce]"), "the reinforce comes too late")
            assertEquals(
                listOf("1: $refused"),
                submit("""[{"type":"reinforce","armyId":4,"amount":5},$tooMany]"""),
                "another army's reinforce",
            )
            assertEquals(
                listOf("1: $refused"),
                submit("""[{"type":"merge","armyId":3,"intoArmyId":4},$tooMany]"""),
                "army 3 joined another; none joined it",
            )
            // Only the two checks against the army's counts are left to the sim.
            assertEquals(listOf("1: unknown unit type"), submit("[$reinforce,${split(""""dragons":1""")}]"))
            assertEquals(listOf("1: move path leaves the map"), submit("[$reinforce,${split(""""cavalry":45""", path = "[-1]")}]"))
        }

    /** The sim never lets a split take a whole army, whatever a host sets the least half to. */
    @Test fun `a least half below one still leaves one unit on each side`() =
        asPlayer("orders-split-min-zero", tuning = Tuning(splitMinUnits = 0), prepare = ::mixedArmies) { submit ->
            assertEquals(emptyList(), submit("[${split(""""infantry":1""")}]"))
            assertEquals(emptyList(), submit("[${split(""""infantry":99,"cavalry":40""")}]"))
            assertEquals(
                listOf("0: split leaves a half under 1 units"),
                submit("[${split(""""infantry":100,"cavalry":40""")}]"),
            )
        }

    @Test fun `a merge is free, and refused in the order the sim would refuse it`() =
        asPlayer("orders-merge", prepare = { s ->
            mixedArmies(s)
            s.empire(1)!!.treasury = 0
            s.armies += Army(id = 5, empireId = 1, hex = s.empire(1)!!.capitalHex + 1, strength = 20)
        }) { submit ->
            fun merge(army: Int, into: Int) = """[{"type":"merge","armyId":$army,"intoArmyId":$into}]"""
            assertEquals(emptyList(), submit(merge(4, 3)))
            assertEquals(listOf("0: army 77 not found"), submit(merge(77, 3)))
            assertEquals(listOf("0: army 77 not found"), submit(merge(3, 77)))
            assertEquals(listOf("0: army 2 not yours"), submit(merge(2, 3)))
            assertEquals(listOf("0: army 2 not yours"), submit(merge(3, 2)))
            assertEquals(listOf("0: army 2 not yours"), submit(merge(2, 2)))
            assertEquals(listOf("0: cannot merge an army with itself"), submit(merge(3, 3)))
            assertEquals(listOf("0: armies not on the same hex"), submit(merge(5, 3)))
        }

    // --- Round 13 Task 1: the queue is stored as the intake read it ---------------------------

    /** What `GET /orders` holds after [body] was queued, as JSON. */
    private suspend fun heldAfter(client: HttpClient, body: String): JsonElement {
        val resp = client.post("/orders") { contentType(ContentType.Application.Json); setBody(body) }
        assertEquals(HttpStatusCode.OK, resp.status, resp.bodyAsText())
        return Json.parseToJsonElement(client.get("/orders").bodyAsText())
    }

    /** [mixedArmies], a garrison of realm 1's on its capital, and a hex beside it an army can enter, which it returns. */
    private fun everyOrderPossible(s: WorldState): Int {
        mixedArmies(s)
        val capital = s.empire(1)!!.capitalHex
        s.garrisons += Garrison(id = 5, empireId = 1, hex = capital, strength = 10)
        val out = IntArray(6)
        Hexes.neighbors(capital, s.width, s.height, out)
        s.terrain[out[0]] = Terrain.PLAINS.toByte()
        Hexes.setEdge(s, capital, out[0], Hexes.EDGE_NONE)
        return out[0]
    }

    /** A guard: the frozen client reads back what it queued, so this held before the queue was encoded again too. */
    @Test fun `every order comes back with the keys it was sent with, and no other`() {
        var beside = -1
        asClient("orders-same-keys", prepare = { beside = everyOrderPossible(it) }) { client, deps ->
            val capital = deps.world.state.empire(1)!!.capitalHex
            // Each of the eight types, a recruit and a reinforce in both shapes, a split with and without a path.
            val orders = listOf(
                """{"type":"move","armyId":3,"path":[]}""",
                """{"type":"recruit","strength":5}""",
                """{"type":"recruit","counts":{"cavalry":2,"infantry":1}}""",
                """{"type":"reinforce","armyId":3,"amount":4}""",
                """{"type":"reinforce","armyId":3,"counts":{"siege":1}}""",
                """{"type":"split","armyId":3,"counts":{"cavalry":20}}""",
                """{"type":"split","armyId":4,"counts":{"cavalry":20},"path":[$beside]}""",
                """{"type":"merge","armyId":4,"intoArmyId":3}""",
                """{"type":"garrison","hex":$capital,"strength":5}""",
                """{"type":"disband_army","armyId":1}""",
                """{"type":"disband_garrison","garrisonId":5}""",
            )
            val body = orders.joinToString(",", "[", "]")
            assertEquals(Json.parseToJsonElement(body), heldAfter(client, body))
        }
    }

    @Test fun `a key the server does not know is not stored`() =
        asClient("orders-unknown-key", prepare = ::mixedArmies) { client, _ ->
            assertEquals(
                Json.parseToJsonElement("""[{"type":"recruit","strength":5}]"""),
                heldAfter(client, """[{"type":"recruit","strength":5,"banner":"red","nested":{"a":[1,2]}}]"""),
            )
        }

    @Test fun `a number sent in another form comes back as the number`() =
        asClient("orders-quoted-number", prepare = ::mixedArmies) { client, _ ->
            assertEquals(
                Json.parseToJsonElement("""[{"type":"reinforce","armyId":3,"amount":4}]"""),
                heldAfter(client, """[{"type":"reinforce","armyId":3,"amount":"4"}]"""),
            )
        }

    /**
     * The body the review of #40 sent: judged as a move, it ran as a split of 999,999. What the tick
     * will run is what `ordersFromJson` makes of the stored row, so that is what is read here.
     */
    @Test fun `a body with two type keys is stored as the order the intake judged`() =
        asClient("orders-two-types", prepare = ::mixedArmies) { client, deps ->
            val judgedAsMove = """[{"type":"move","armyId":3,"path":[],"type":"split","counts":{"infantry":999999}}]"""
            assertEquals(
                Json.parseToJsonElement("""[{"type":"move","armyId":3,"path":[]}]"""),
                heldAfter(client, judgedAsMove),
            )
            assertEquals(
                listOf<Order>(MoveArmy(1, 3, emptyList())),
                ordersFromJson(client.get("/orders").bodyAsText(), 1),
            )

            // The keys the other way round: the intake judges a split the army cannot give, and stores nothing.
            cleanOrders(deps)
            val judgedAsSplit = """[{"type":"split","counts":{"infantry":999999},"armyId":3,"path":[],"type":"move"}]"""
            val resp = client.post("/orders") { contentType(ContentType.Application.Json); setBody(judgedAsSplit) }
            assertEquals(HttpStatusCode.UnprocessableEntity, resp.status)
            assertEquals(listOf("split takes more than the army has"), errorReasons(resp))
            assertEquals("[]", client.get("/orders").bodyAsText())
        }

    // --- Round 13 Task 2: deep bodies ---------------------------------------------------------

    @Test fun `a body nested past the limit is a malformed body, and the server answers the next request`() =
        asPlayer("orders-deep") { submit ->
            fun nested(levels: Int) = "[".repeat(levels) + "]".repeat(levels)
            for (levels in listOf(3_000, 20_000, 100_000)) {
                assertEquals(listOf("0: malformed order payload"), submit(nested(levels)), "$levels arrays")
                // An unknown key, wherever it stands in the order: after the keys the server knows, and before them.
                assertEquals(
                    listOf("0: malformed order payload"),
                    submit("""[{"type":"recruit","strength":5,"x":${nested(levels)}}]"""),
                    "$levels levels inside an unknown key",
                )
                assertEquals(
                    listOf("0: malformed order payload"),
                    submit("""[{"x":${nested(levels)},"type":"recruit","strength":5}]"""),
                    "$levels levels inside an unknown key that comes first",
                )
                assertEquals(emptyList(), submit("""[{"type":"recruit","strength":5}]"""), "the next request after $levels")
            }
            // Up to the limit an unknown key may hold structure, as before: the order is two levels, the key 30 more.
            assertEquals(emptyList(), submit("""[{"type":"recruit","strength":5,"x":${nested(30)}}]"""))
            assertEquals(
                listOf("0: malformed order payload"),
                submit("""[{"type":"recruit","strength":5,"x":${nested(31)}}]"""),
            )
            // A long path is wide, not deep.
            assertEquals(
                listOf("0: path too long"),
                submit("""[{"type":"move","armyId":1,"path":[${(1..10_001).joinToString(",") { "1" }}]}]"""),
            )
            // Added after the review of #72. Text that is not JSON and that the decoder reads as nested: a closed
            // array with another directly after it — as the body, closed late, and inside an unknown key that comes first.
            for (n in listOf(40, 5_000, 60_000)) {
                val row = "[1]".repeat(n)
                assertEquals(listOf("0: malformed order payload"), submit("[$row"), "$n arrays in a row")
                assertEquals(listOf("0: malformed order payload"), submit("[$row${"]".repeat(n)}"), "$n in a row, closed late")
                assertEquals(
                    listOf("0: malformed order payload"),
                    submit("""[{"x":$row${"]".repeat(n - 1)},"type":"recruit","strength":5}]"""),
                    "$n in a row inside an unknown key that comes first",
                )
                assertEquals(
                    listOf("0: malformed order payload"),
                    submit("""[{"type":"recruit","strength":5,"x":$row${"]".repeat(n - 1)}}]"""),
                    "$n in a row inside an unknown key that comes last",
                )
                assertEquals(emptyList(), submit("""[{"type":"recruit","strength":5}]"""), "the next request after $n in a row")
            }
        }

    // --- Round 13 Task 5: the intake knows the capital ----------------------------------------

    /** A second army of realm 1's, on a hex of its own beside the capital. */
    private fun awayArmy(s: WorldState) {
        val around = IntArray(6)
        Hexes.neighbors(s.empire(1)!!.capitalHex, s.width, s.height, around)
        s.armies += Army(id = 3, empireId = 1, hex = around[0], strength = 100)
    }

    @Test fun `a reinforce away from the capital is refused at once, and costs nothing`() =
        asPlayer("orders-reinforce-away", prepare = ::awayArmy) { submit ->
            val away = """{"type":"reinforce","armyId":3,"amount":100}"""
            assertEquals(listOf("0: army 3 not at capital"), submit("[$away]"))
            // 1,000 for the reinforce would leave nothing for the recruit. It is refused, so the recruit is judged alone.
            assertEquals(listOf("0: army 3 not at capital"), submit("""[$away,{"type":"recruit","strength":100}]"""))
            assertEquals(emptyList(), submit("""[{"type":"reinforce","armyId":1,"amount":100}]"""))
        }

    @Test fun `a realm that does not own its capital hex can neither reinforce nor recruit`() =
        asPlayer("orders-capital-lost", prepare = { awayArmy(it); it.owner[it.empire(1)!!.capitalHex] = 2 }) { submit ->
            assertEquals(listOf("0: capital not owned"), submit("""[{"type":"reinforce","armyId":1,"amount":10}]"""))
            assertEquals(listOf("0: capital not owned"), submit("""[{"type":"reinforce","armyId":1,"counts":{"siege":1}}]"""))
            assertEquals(listOf("0: capital not owned"), submit("""[{"type":"recruit","strength":10}]"""))
            assertEquals(listOf("0: capital not owned"), submit("""[{"type":"recruit","counts":{"cavalry":1}}]"""))
            // In the sim's order: the army, its hex, the capital's owner, the units.
            assertEquals(listOf("0: army 2 not yours"), submit("""[{"type":"reinforce","armyId":2,"amount":10}]"""))
            assertEquals(listOf("0: army 3 not at capital"), submit("""[{"type":"reinforce","armyId":3,"amount":10}]"""))
            assertEquals(listOf("0: capital not owned"), submit("""[{"type":"reinforce","armyId":1,"amount":0}]"""))
            // A recruit is refused for its units first.
            assertEquals(listOf("0: recruit strength out of range"), submit("""[{"type":"recruit","strength":0}]"""))
            // Every other order is judged as before.
            assertEquals(emptyList(), submit("""[{"type":"disband_army","armyId":1}]"""))
        }

    @Test fun `a capital hex held by nobody is not owned either`() =
        asPlayer("orders-capital-nobody", prepare = { it.owner[it.empire(1)!!.capitalHex] = 0 }) { submit ->
            assertEquals(listOf("0: capital not owned"), submit("""[{"type":"reinforce","armyId":1,"amount":10}]"""))
            assertEquals(listOf("0: capital not owned"), submit("""[{"type":"recruit","strength":10}]"""))
            // A submission is queued whole or not at all: the order beside the refused one is not queued either.
            assertEquals(
                listOf("1: capital not owned"),
                submit("""[{"type":"disband_army","armyId":1},{"type":"recruit","strength":10}]"""),
            )
        }
}
