package er.server

import er.sim.Army
import er.sim.Empire
import er.sim.Garrison
import er.sim.Hexes
import er.sim.Terrain
import er.sim.Tuning
import er.sim.UnitTypes
import er.sim.WorldState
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

    /**
     * Seeds as [seedEmpire] does, logs in as empire 1, and hands [play] a `submit` that posts one
     * submission and returns its refusals as "index: reason" — an empty list means it was queued.
     */
    private fun asPlayer(
        username: String,
        tuning: Tuning = Tuning(),
        prepare: (WorldState) -> Unit = {},
        play: suspend (submit: suspend (String) -> List<String>) -> Unit,
    ) = testApplication {
        val base = testDeps()
        val deps = ServerDeps(base.cfg.copy(tuning = tuning), base.ds, base.accounts, base.world, base.repo, base.events)
        cleanOrders(deps)
        seedEmpire(deps)
        prepare(deps.world.state)
        application { module(deps) }
        val client = createClient { install(HttpCookies) }
        loginAs(client, deps, username, empireId = 1)
        play { body ->
            cleanOrders(deps)
            val resp = client.post("/orders") {
                contentType(ContentType.Application.Json)
                setBody(body)
            }
            val held = Json.parseToJsonElement(client.get("/orders").bodyAsText())
            if (resp.status == HttpStatusCode.OK) {
                assertEquals(Json.parseToJsonElement(body), held, "a queued submission is stored as it was sent")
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
}
