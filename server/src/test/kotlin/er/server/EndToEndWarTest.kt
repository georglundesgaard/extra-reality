package er.server

import er.sim.Hexes
import er.sim.Terrain
import er.sim.Traversal
import er.sim.Tuning
import er.sim.WorldState
import io.ktor.client.HttpClient
import io.ktor.client.plugins.cookies.*
import io.ktor.client.request.*
import io.ktor.client.statement.*
import io.ktor.http.*
import io.ktor.server.testing.*
import kotlinx.serialization.json.*
import kotlin.test.*

/**
 * Task 29: the final MVP smoke test. Plays a miniature two-empire war entirely through the real
 * HTTP surface (Ktor `testApplication`, real `/auth/login`, `/orders`, `/world/meta`,
 * `/world/chunks` routes) with [TickScheduler.runOneTick] driving 30 ticks synchronously (no
 * wall-clock). Nothing here is mocked below the HTTP boundary: the same `WorldHolder`/`WorldRepo`
 * the routes read from is what the scheduler advances, exactly like production.
 */
class EndToEndWarTest {
    companion object {
        /**
         * Number of ticks to drive. 30 (the brief's original number) reliably produces actual
         * contact at seed 42/200x140 within the shared container's determinism (`Spawn` placement
         * and `MapGen` are pure functions of the seed; `FrontPass`'s only randomness is
         * `SplittableRandom(seed + tick)`, itself seed-derived) -- verified below via the
         * accumulated `hexesLost` assertion, not just area drift. Kept as a named constant so a
         * future seed/map-size change that stops producing contact within 30 ticks has one place
         * to bump.
         */
        private const val TICK_COUNT = 30
    }

    /**
     * Cleans the shared container's `orders`/`ticks` tables, same rationale as
     * [TickSchedulerTest]/[OrderRoutesTest]: this test seeds its own fresh in-RAM [WorldHolder]
     * via `testDeps()`, but `replaceOrders`/`pendingOrders`/`saveTick` all hit the shared Postgres
     * container, so leftovers from another test class could change what `pendingOrders()` returns
     * or which `tick` numbers are already taken.
     */
    private fun cleanTables(deps: ServerDeps) {
        deps.ds.connection.use { c ->
            c.createStatement().use { st ->
                st.execute("DELETE FROM orders")
                st.execute("DELETE FROM ticks")
            }
        }
    }

    /**
     * Shortest TRAVERSABLE path from [from] (exclusive) to [to] (inclusive), via plain BFS over
     * [Hexes.neighbors] — a straight-line "advance on the enemy capital" route computed test-side,
     * the same adjacency [MovementPass] itself walks. BFS (rather than a naive greedy
     * nearest-neighbor walk) guarantees a route is always found even where the generated
     * continent's coastline isn't convex, without the test having to reason about
     * [er.sim.MapGen]'s noise field.
     *
     * "Traversable", not "land": round 7 made mountains impassable, and a march routed straight
     * through a range is now refused at submission — correctly, but it made this test fail on the
     * generator's new walls rather than on anything about the war. [Traversal] is the same rule
     * the server validates with, so the route this builds is one the server will accept.
     *
     * Round 8 adds the other wall: an unbridged river edge is not a step, so the expansion skips
     * one. Same reasoning — the war is what this test is about, and a route the server refuses
     * would fail it on the map rather than on the fighting.
     */
    private fun landPath(s: WorldState, from: Int, to: Int, t: Tuning): List<Int> {
        if (from == to) return emptyList()
        val prev = IntArray(s.size) { -1 }
        val visited = BooleanArray(s.size)
        visited[from] = true
        val queue = ArrayDeque<Int>()
        queue.addLast(from)
        val buf = IntArray(6)
        while (queue.isNotEmpty()) {
            val h = queue.removeFirst()
            if (h == to) break
            val n = Hexes.neighbors(h, s.width, s.height, buf)
            for (i in 0 until n) {
                val nh = buf[i]
                if (visited[nh] || !Traversal.isTraversable(s, t, nh)) continue
                if (Hexes.edgeBetween(s, h, nh) == Hexes.EDGE_RIVER) continue
                visited[nh] = true
                prev[nh] = h
                queue.addLast(nh)
            }
        }
        check(visited[to]) { "no land path found from $from to $to" }
        val path = mutableListOf<Int>()
        var cur = to
        while (cur != from) {
            path.add(cur)
            cur = prev[cur]
        }
        path.reverse()
        return path
    }

    private fun pathJson(path: List<Int>): String = path.joinToString(",", "[", "]")

    private suspend fun meta(client: HttpClient): JsonObject {
        val resp = client.get("/world/meta")
        assertEquals(HttpStatusCode.OK, resp.status, resp.bodyAsText())
        return Json.parseToJsonElement(resp.bodyAsText()).jsonObject
    }

    private fun areaOf(meta: JsonObject, empireId: Int): Int =
        meta.getValue("empires").jsonArray
            .first { it.jsonObject.getValue("id").jsonPrimitive.int == empireId }
            .jsonObject.getValue("area").jsonPrimitive.int

    private fun myArmyHex(meta: JsonObject, armyId: Int): Int =
        meta.getValue("me").jsonObject.getValue("armies").jsonArray
            .first { it.jsonObject.getValue("id").jsonPrimitive.int == armyId }
            .jsonObject.getValue("hex").jsonPrimitive.int

    private fun myTreasury(meta: JsonObject): Int =
        meta.getValue("me").jsonObject.getValue("treasury").jsonPrimitive.int

    private suspend fun submitOrders(client: HttpClient, body: String) {
        val resp = client.post("/orders") {
            contentType(ContentType.Application.Json)
            setBody(body)
        }
        assertEquals(HttpStatusCode.OK, resp.status, resp.bodyAsText())
    }

    @Test fun `two empires wage a miniature war end to end through the http surface`() = testApplication {
        val deps = testDeps()
        cleanTables(deps)
        val s = deps.world.state

        val empireA = Spawn.spawnEmpire(s, deps.cfg.tuning, "Empire A")
        val empireB = Spawn.spawnEmpire(s, deps.cfg.tuning, "Empire B")
        val armyA = s.armies.first { it.empireId == empireA.id }
        val armyAId = armyA.id
        val startHexA = armyA.hex
        val startAreaA = (0 until s.size).count { s.owner[it] == empireA.id }
        val startAreaB = (0 until s.size).count { s.owner[it] == empireB.id }

        application { module(deps) }

        val clientA = createClient { install(HttpCookies) }
        val clientB = createClient { install(HttpCookies) }
        loginAs(clientA, deps, "war-empire-a", empireId = empireA.id)
        loginAs(clientB, deps, "war-empire-b", empireId = empireB.id)

        val startTreasuryA = myTreasury(meta(clientA))

        // B digs in at its capital.
        submitOrders(clientB, """[{"type":"garrison","hex":${empireB.capitalHex},"strength":100}]""")

        // A recruits reinforcements, reinforces the marching army, and starts the march on B's
        // capital, chunked to <=30 waypoints (armyMovePointsPerTick's worth) per submission.
        //
        // The reinforce is what makes this an invasion rather than a suicide. Since BattlePass
        // landed, a 100-strength army walking into B's 100-strength capital garrison loses: the
        // garrison fights at 150% dug-in and 125% home ground while the trespasser gets neither,
        // so the attacker takes ~18/tick and deals 10. Every assertion below still needs A's
        // army ALIVE at tick 30 -- "empire A's army never moved" reads its final hex -- so the
        // fixture has to field a force that can actually win the fight it is being sent into.
        val firstLeg = landPath(deps.world.state, startHexA, empireB.capitalHex, Tuning()).take(30)
        submitOrders(
            clientA,
            """[{"type":"recruit","strength":50},""" +
                """{"type":"reinforce","armyId":$armyAId,"amount":400},""" +
                """{"type":"move","armyId":$armyAId,"path":${pathJson(firstLeg)}}]""",
        )

        val scheduler = TickScheduler(deps.cfg, deps.world, deps.repo, deps.events)
        val chunkTouchCounts = mutableMapOf<Int, Int>()
        var garrisonsAfterFirstTick = 0
        var etagTick1: String? = null
        var totalAHexesLost = 0
        var totalBHexesLost = 0

        for (tick in 1..TICK_COUNT) {
            val report = assertNotNull(scheduler.runOneTick(), "tick $tick returned null (invariant violation)")
            for (c in report.changedChunks) chunkTouchCounts[c] = (chunkTouchCounts[c] ?: 0) + 1
            totalAHexesLost += report.perEmpire[empireA.id]?.hexesLost ?: 0
            totalBHexesLost += report.perEmpire[empireB.id]?.hexesLost ?: 0

            if (tick == 1) {
                etagTick1 = clientA.get("/world/chunks/0/0").headers[HttpHeaders.ETag]
                // Checked HERE, not at tick 30. The assertion is about B's garrison ORDER having
                // been accepted, and since BattlePass landed, "still standing at the end" is a
                // different claim entirely -- A's army can now destroy it, which is the war
                // working rather than the order failing.
                garrisonsAfterFirstTick =
                    meta(clientB).getValue("me").jsonObject.getValue("garrisons").jsonArray.size
            }

            // Every 5 ticks (except the last), re-plan A's march from wherever the real client
            // flow says the army now sits -- the same GET /world/meta -> POST /orders round trip
            // a real player would do.
            if (tick % 5 == 0 && tick != TICK_COUNT) {
                val hexNow = myArmyHex(meta(clientA), armyAId)
                val leg = landPath(deps.world.state, hexNow, empireB.capitalHex, Tuning()).take(30)
                if (leg.isNotEmpty()) {
                    submitOrders(clientA, """[{"type":"move","armyId":$armyAId,"path":${pathJson(leg)}}]""")
                }
            }
        }

        val etagTick30 = clientA.get("/world/chunks/0/0").headers[HttpHeaders.ETag]
        assertNotNull(etagTick1)
        assertNotNull(etagTick30)
        assertNotEquals(etagTick1, etagTick30, "chunk ETag should differ between tick 1 and tick 30")

        val metaAFinal = meta(clientA)
        val metaBFinal = meta(clientB)

        assertNotEquals(startAreaA, areaOf(metaAFinal, empireA.id), "empire A's area did not change")
        assertNotEquals(startAreaB, areaOf(metaBFinal, empireB.id), "empire B's area did not change")
        assertNotEquals(startHexA, myArmyHex(metaAFinal, armyAId), "empire A's army never moved")
        assertNotEquals(startTreasuryA, myTreasury(metaAFinal), "empire A's treasury never changed")

        assertTrue(garrisonsAfterFirstTick > 0, "empire B's garrison order never took effect")

        assertTrue(
            chunkTouchCounts.values.any { it > 1 },
            "expected at least one chunk to appear in changedChunks across multiple ticks, got $chunkTouchCounts",
        )

        // Area/army/treasury drift alone can't tell "A actually invaded B" apart from "A and B
        // each independently grew into unrelated neutral land" -- both empires' blankets and
        // marching armies claim neutral hexes too (see EmissionPass's `ownerId == 0` branch), and
        // that alone would already move every assertion above. Contested captures -- B losing
        // hexes specifically because A's advancing army/emission out-pressured it (EmissionPass's
        // `else` branch, or FrontPass flipping a boundary hex) -- are the one signal that can only
        // come from actual contact between the two empires.
        assertTrue(
            totalBHexesLost > 0,
            "empire A's invasion never made contact: empire B lost 0 hexes to capture across " +
                "$TICK_COUNT ticks (empire A lost $totalAHexesLost); A's army/emission never " +
                "out-pressured B's territory",
        )
    }

    /** Round 11: a mixed army recruited, split on the march, and joined again, over HTTP throughout. */
    @Test fun `a player recruits by type, splits an army and joins it again`() = testApplication {
        val deps = testDeps()
        cleanTables(deps)
        val empire = Spawn.spawnEmpire(deps.world.state, deps.cfg.tuning, "Empire A")
        val capital = empire.capitalHex
        val starterId = deps.world.state.armies.single().id
        application { module(deps) }
        val client = createClient { install(HttpCookies) }
        loginAs(client, deps, "typed-war-empire", empireId = empire.id)
        val scheduler = TickScheduler(deps.cfg, deps.world, deps.repo, deps.events)

        /** Submits, runs the tick, and returns each army but the starter as `/world/meta` shows it: id to (hex, counts). */
        suspend fun play(body: String): Map<Int, Pair<Int, List<Int>>> {
            submitOrders(client, body)
            assertNotNull(scheduler.runOneTick())
            return meta(client).getValue("me").jsonObject.getValue("armies").jsonArray.map { it.jsonObject }
                .associate { army ->
                    val counts = army.getValue("counts").jsonObject
                    val byType = listOf("infantry", "cavalry", "siege").map { counts.getValue(it).jsonPrimitive.int }
                    assertEquals(byType.sum(), army.getValue("strength").jsonPrimitive.int)
                    army.getValue("id").jsonPrimitive.int to (army.getValue("hex").jsonPrimitive.int to byType)
                }.minus(starterId)
        }

        val recruited = play("""[{"type":"recruit","counts":{"infantry":30,"cavalry":50}}]""")
        val parent = recruited.keys.single()
        assertEquals(mapOf(parent to (capital to listOf(30, 50, 0))), recruited)

        val s = deps.world.state
        val out = IntArray(6)
        val step = (0 until Hexes.neighbors(capital, s.width, s.height, out)).map { out[it] }.first {
            Traversal.isTraversable(s, deps.cfg.tuning, it) && Hexes.edgeBetween(s, capital, it) != Hexes.EDGE_RIVER
        }
        val apart = play("""[{"type":"split","armyId":$parent,"counts":{"cavalry":20},"path":[$step]}]""")
        val detachment = apart.keys.single { it != parent }
        assertEquals(mapOf(parent to (capital to listOf(30, 30, 0)), detachment to (step to listOf(0, 20, 0))), apart)

        val together = play("""[{"type":"move","armyId":$parent,"path":[$step]}]""")
        assertEquals(mapOf(parent to (step to listOf(30, 30, 0)), detachment to (step to listOf(0, 20, 0))), together)

        val joined = play("""[{"type":"merge","armyId":$detachment,"intoArmyId":$parent}]""")
        assertEquals(mapOf(parent to (step to listOf(30, 50, 0))), joined)

        val stored = assertNotNull(deps.repo.latestSnapshot())
        assertEquals(
            mapOf(starterId to listOf(100, 0, 0), parent to listOf(30, 50, 0)),
            stored.armies.associate { it.id to it.counts.toList() },
        )
    }

    /**
     * Round 12: an army sent at the rival's capital outruns its own land on the third tick. Its
     * owner is told so in its report; the rival is told nothing, and sees it on the map.
     */
    @Test fun `an army that outruns its land is cut off, for its owner to read and for everyone to see`() = testApplication {
        val deps = testDeps()
        cleanTables(deps)
        val s = deps.world.state
        val empireA = Spawn.spawnEmpire(s, deps.cfg.tuning, "Empire A")
        val empireB = Spawn.spawnEmpire(s, deps.cfg.tuning, "Empire B")
        val army = s.armies.single { it.empireId == empireA.id }
        val armyId = army.id
        val route = landPath(s, army.hex, empireB.capitalHex, deps.cfg.tuning)
        application { module(deps) }
        val clientA = createClient { install(HttpCookies) }
        val clientB = createClient { install(HttpCookies) }
        loginAs(clientA, deps, "supply-war-a", empireId = empireA.id)
        loginAs(clientB, deps, "supply-war-b", empireId = empireB.id)

        submitOrders(clientA, """[{"type":"move","armyId":$armyId,"path":${pathJson(route)}}]""")
        val scheduler = TickScheduler(deps.cfg, deps.world, deps.repo, deps.events)
        repeat(4) { assertNotNull(scheduler.runOneTick()) }

        /** The army's (stock, connected) in a list of armies as `/world/meta` shows it. */
        fun supply(of: JsonElement): Pair<Int?, Boolean?> = of.jsonObject.getValue("armies").jsonArray
            .map { it.jsonObject }.single { it.getValue("id").jsonPrimitive.int == armyId }
            .let { it["stock"]?.jsonPrimitive?.int to it["connected"]?.jsonPrimitive?.boolean }
        fun publicSupply(meta: JsonObject) = supply(
            meta.getValue("forces").jsonArray.single { it.jsonObject.getValue("empireId").jsonPrimitive.int == empireA.id },
        )
        val metaA = meta(clientA)
        assertEquals(14 to false, supply(metaA.getValue("me")), "cut on tick 3 with 15 left, one more spent on tick 4")
        assertEquals(14 to false, publicSupply(metaA))
        assertEquals(14 to false, publicSupply(meta(clientB)), "the rival sees that the army is cut off")

        /** The supply events in [empireId]'s own report, oldest first, each with its tick. */
        suspend fun supplyEvents(client: HttpClient, empireId: Int): List<Pair<Long, JsonObject>> {
            val resp = client.get("/world/report/history")
            assertEquals(HttpStatusCode.OK, resp.status)
            val reports = Json.parseToJsonElement(resp.bodyAsText()).jsonArray.map { it.jsonObject }.reversed()
            assertEquals(listOf(1L, 2L, 3L, 4L), reports.map { it.getValue("tick").jsonPrimitive.long })
            return reports.flatMap { report ->
                report.getValue("perEmpire").jsonObject.getValue("$empireId").jsonObject.getValue("events").jsonArray
                    .map { report.getValue("tick").jsonPrimitive.long to it.jsonObject }
            }.filter { (_, e) -> e.getValue("type").jsonPrimitive.content in setOf("supply_cut", "supply_restored", "starving") }
        }
        val (tick, cut) = supplyEvents(clientA, empireA.id).single()
        assertEquals(3L, tick)
        assertEquals("supply_cut", cut.getValue("type").jsonPrimitive.content)
        assertEquals(armyId, cut.getValue("forceId").jsonPrimitive.int)
        assertEquals(15, cut.getValue("stock").jsonPrimitive.int)
        assertEquals(emptyList(), supplyEvents(clientB, empireB.id), "a cut is told to the army's own realm only")
    }
}
