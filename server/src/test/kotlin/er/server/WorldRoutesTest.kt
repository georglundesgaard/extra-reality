package er.server

import er.sim.Army
import er.sim.ChunkCodec
import er.sim.City
import er.sim.Empire
import er.sim.Garrison
import er.sim.Hexes
import er.sim.Terrain
import er.sim.TickReport
import er.sim.UnitTypes
import er.sim.WorldState
import io.ktor.client.plugins.cookies.*
import io.ktor.client.request.*
import io.ktor.client.statement.*
import io.ktor.http.*
import io.ktor.server.testing.*
import kotlinx.serialization.json.*
import java.time.Instant
import kotlin.test.*

/** The sim's color slots and the server's palette are one list (issue #949): a stored index past the
 *  palette would be a color the server cannot serve. */
class PaletteSizeTest {
    @kotlin.test.Test fun `the palette has exactly the sim's number of color slots`() {
        kotlin.test.assertEquals(er.sim.EmpireColors.PALETTE_SIZE, EMPIRE_PALETTE.size)
    }
}

/** The palette WorldRoutes.PALETTE is expected to hand out — see the comment on the assertion below. */
private val CURATED_EMPIRE_COLORS = setOf(
    "#e6194b", // red
    "#f58231", // orange
    "#ffe119", // yellow
    "#f032e6", // magenta
    "#911eb4", // purple
    "#46f0f0", // cyan
    "#fabebe", // pink
    "#e6beff", // lavender
)

class WorldRoutesTest {
    /** First non-water hex in raster order (excluding [exclude]), so tests have a stable place
     *  to plant a capital. */
    private fun firstLandHex(s: WorldState, exclude: Set<Int> = emptySet()): Int {
        for (i in 0 until s.size) if (s.terrain[i].toInt() != Terrain.WATER && i !in exclude) return i
        error("no land hex in generated world")
    }

    /** Seeds one empire (id 1) with an owned capital + a couple of neighboring hexes, one army
     *  with a non-empty path, and one garrison, directly into [deps]'s [WorldHolder]. */
    private fun seedEmpire(deps: ServerDeps): Triple<Int, Int, Int> {
        val s = deps.world.state
        val capital = firstLandHex(s)
        s.owner[capital] = 1
        val neighbors = IntArray(6)
        val n = Hexes.neighbors(capital, s.width, s.height, neighbors)
        var owned = 1
        for (i in 0 until n) {
            s.owner[neighbors[i]] = 1
            owned++
        }
        s.empires += Empire(id = 1, name = "Testland", capitalHex = capital, treasury = 5000)
        val armyHex = if (n > 0) neighbors[0] else capital
        val pathHex = if (n > 1) neighbors[1] else capital
        s.armies += Army(id = 1, empireId = 1, hex = armyHex, strength = 100).apply { path.addLast(pathHex) }
        s.garrisons += Garrison(id = 2, empireId = 1, hex = capital, strength = 50)
        return Triple(capital, armyHex, pathHex)
    }

    /** Seeds a second, "enemy" empire (id 2) elsewhere on the map — including an army with a
     *  pending move order — so tests can assert that non-owned forces are visible in `forces`
     *  but their order data (path) is not. [exclude] keeps its capital off empire 1's tiles. */
    private fun seedEnemyEmpire(deps: ServerDeps, exclude: Set<Int>): Triple<Int, Int, Int> {
        val s = deps.world.state
        val capital = firstLandHex(s, exclude)
        s.owner[capital] = 2
        s.empires += Empire(id = 2, name = "Enemyland", capitalHex = capital, treasury = 3000)
        s.armies += Army(id = 3, empireId = 2, hex = capital, strength = 80).apply { path.addLast(capital) }
        s.garrisons += Garrison(id = 4, empireId = 2, hex = capital, strength = 30)
        return Triple(capital, capital, capital)
    }

    @Test fun `unauthenticated meta is 401`() = testApplication {
        val deps = testDeps()
        application { module(deps) }
        assertEquals(HttpStatusCode.Unauthorized, client.get("/world/meta").status)
    }

    /** Empties the shared container's `ticks` table so "newest stored report" is this test's own. */
    private fun clearTicks() {
        TestDb.dataSource.connection.use { c ->
            c.createStatement().use { st -> st.execute("DELETE FROM ticks") }
        }
    }

    /**
     * The login seed (#177): `lastReport` on the client is filled only by in-session WS events, so
     * a player attacked while offline logged in to "No reports yet". This route hands back the
     * newest stored report, and its body must satisfy the SAME contract as the `tick_completed` WS
     * event — the client parses both with one parser, so a divergence here is a silent client bug.
     *
     * Compared as parsed JSON rather than as text: `ticks.report` is a `jsonb` column, so Postgres
     * stores a normalized document (key order and whitespace are its own), not the byte sequence
     * [tickCompletedJson] emitted. Field-for-field equality is the contract; byte equality is not.
     */
    @Test fun `report latest returns the newest stored report in the tick_completed shape`() = testApplication {
        clearTicks()
        val deps = testDeps()
        seedEmpire(deps)
        application { module(deps) }
        val client = createClient { install(HttpCookies) }
        loginAs(client, deps, "report-latest-user", empireId = 1)

        val older = TickReport(4).apply { empire(1).income = 1 }
        deps.world.state.tick = 5
        deps.repo.saveTick(deps.world.state, older, tickCompletedJson(5, older), emptyList())

        val newest = TickReport(5).apply {
            changedChunks.add(3)
            empire(1).apply {
                income = 42
                upkeep = 7
                hexesGained = 2
                hexesLost = 1
                notes += "held the line"
            }
        }
        deps.world.state.tick = 6
        deps.repo.saveTick(deps.world.state, newest, tickCompletedJson(6, newest), emptyList())

        val resp = client.get("/world/report/latest")
        assertEquals(HttpStatusCode.OK, resp.status)
        assertEquals(
            Json.parseToJsonElement(tickCompletedJson(6, newest)),
            Json.parseToJsonElement(resp.bodyAsText()),
            "the seeded report must match the WS tick_completed contract field for field",
        )

        val json = Json.parseToJsonElement(resp.bodyAsText()).jsonObject
        assertEquals("tick_completed", json.getValue("type").jsonPrimitive.content)
        assertEquals(6L, json.getValue("tick").jsonPrimitive.long)
        assertEquals(42, json.getValue("perEmpire").jsonObject.getValue("1").jsonObject.getValue("income").jsonPrimitive.int)
    }

    /** A world that has never ticked has no report to seed — 404, not an empty-shaped body the
     *  client would have to tell apart from a real report. */
    @Test fun `report latest is 404 before the first tick`() = testApplication {
        clearTicks()
        val deps = testDeps()
        application { module(deps) }
        val client = createClient { install(HttpCookies) }
        loginAs(client, deps, "report-latest-empty-user", empireId = 1)

        assertEquals(HttpStatusCode.NotFound, client.get("/world/report/latest").status)
    }

    /**
     * The history endpoint (#279): the newest day's worth of reports, newest first, each element
     * the same raw pass-through document `/report/latest` serves — one parser on the client, no
     * second shape to drift.
     */
    @Test fun `report history returns the recent reports newest-first in the tick_completed shape`() = testApplication {
        clearTicks()
        val deps = testDeps()
        seedEmpire(deps)
        application { module(deps) }
        val client = createClient { install(HttpCookies) }
        loginAs(client, deps, "report-history-user", empireId = 1)

        for (t in 5L..7L) {
            val r = TickReport(t).apply { empire(1).income = t.toInt() }
            deps.world.state.tick = t + 1
            deps.repo.saveTick(deps.world.state, r, tickCompletedJson(t + 1, r), emptyList())
        }

        val resp = client.get("/world/report/history")
        assertEquals(HttpStatusCode.OK, resp.status)
        val arr = Json.parseToJsonElement(resp.bodyAsText()).jsonArray
        assertEquals(listOf(8L, 7L, 6L), arr.map { it.jsonObject.getValue("tick").jsonPrimitive.long }, "newest first")
        assertTrue(arr.all { it.jsonObject.getValue("type").jsonPrimitive.content == "tick_completed" })
    }

    /** No ticks yet is an empty LIST, not a 404: unlike `/report/latest`'s single document, an
     *  empty array already says "no history" unambiguously, and the client seeds nothing from it. */
    @Test fun `report history is an empty array before the first tick`() = testApplication {
        clearTicks()
        val deps = testDeps()
        application { module(deps) }
        val client = createClient { install(HttpCookies) }
        loginAs(client, deps, "report-history-empty-user", empireId = 1)

        val resp = client.get("/world/report/history")
        assertEquals(HttpStatusCode.OK, resp.status)
        assertTrue(Json.parseToJsonElement(resp.bodyAsText()).jsonArray.isEmpty())
    }

    /**
     * Regression test for issue #328: the dev world was reseeded (DB wiped, tick counter back to
     * 1) and every chunk URL World 2 serves re-traverses tick numbers World 1 already used — with
     * `immutable` caching, a returning browser would show World 1's terrain for up to a year. The
     * ETag (and the URL the client builds) now carry a per-database world generation, so two
     * worlds can never share a chunk cache key even at the same (tick, cx, cy). The `:254`
     * comment's premise — "a given (cx, cy) at a fixed tick never changes" — is only true WITHIN
     * a generation, and the key now says so.
     */
    @Test fun `chunk ETags differ across world generations at the same tick and chunk`() = testApplication {
        val deps = testDeps()
        application { module(deps) }
        val client = createClient { install(HttpCookies) }
        loginAs(client, deps, "world-gen-user-a", empireId = 1)
        val first = client.get("/world/chunks/0/0").headers[HttpHeaders.ETag]!!

        // A different database gets a different random generation (V5 seeds it once per DB);
        // simulate that world-2 database by moving the row, then boot a fresh app the way a
        // post-wipe process would.
        TestDb.dataSource.connection.use { c ->
            c.createStatement().use { st -> st.execute("UPDATE world_gen SET gen = gen + 1") }
        }
        testApplication {
            val deps2 = testDeps()
            application { module(deps2) }
            val client2 = createClient { install(HttpCookies) }
            loginAs(client2, deps2, "world-gen-user-b", empireId = 1)
            val second = client2.get("/world/chunks/0/0").headers[HttpHeaders.ETag]!!
            assertTrue(first != second, "same (tick, cx, cy) across two generations must never share an ETag: $first vs $second")
        }
    }

    @Test fun `meta carries the world generation the chunk URLs need`() = testApplication {
        val deps = testDeps()
        seedEmpire(deps)
        application { module(deps) }
        val client = createClient { install(HttpCookies) }
        loginAs(client, deps, "world-gen-meta-user", empireId = 1)

        val meta = Json.parseToJsonElement(client.get("/world/meta").bodyAsText()).jsonObject
        val gen = meta.getValue("worldGen").jsonPrimitive.long
        val stored = TestDb.dataSource.connection.use { c ->
            c.createStatement().use { st ->
                st.executeQuery("SELECT gen FROM world_gen").use { rs -> rs.next(); rs.getLong(1) }
            }
        }
        assertEquals(stored, gen, "the client keys chunk URLs on this — it must match the database's generation")
    }

    @Test fun `report history requires a session`() = testApplication {
        val deps = testDeps()
        application { module(deps) }
        assertEquals(HttpStatusCode.Unauthorized, client.get("/world/report/history").status)
    }

    /** Reports name who attacked whom, so the route sits behind the session gate like the rest of
     *  `/world` — an anonymous caller gets the gate's 401, never a body. */
    @Test fun `report latest requires a session`() = testApplication {
        val deps = testDeps()
        application { module(deps) }
        assertEquals(HttpStatusCode.Unauthorized, client.get("/world/report/latest").status)
    }

    @Test fun `meta reports world shape, my empire and eligible fields`() = testApplication {
        val deps = testDeps()
        val (capital, armyHex, pathHex) = seedEmpire(deps)
        application { module(deps) }
        val client = createClient { install(HttpCookies) }
        loginAs(client, deps, "meta-user", empireId = 1)

        val resp = client.get("/world/meta")
        assertEquals(HttpStatusCode.OK, resp.status)
        val json = Json.parseToJsonElement(resp.bodyAsText()).jsonObject

        assertEquals(200, json.getValue("width").jsonPrimitive.int)
        assertEquals(140, json.getValue("height").jsonPrimitive.int)
        assertEquals(64, json.getValue("chunkSize").jsonPrimitive.int)
        assertEquals(4, json.getValue("chunksX").jsonPrimitive.int)
        assertEquals(3, json.getValue("chunksY").jsonPrimitive.int)
        assertEquals(0L, json.getValue("tick").jsonPrimitive.long)
        assertEquals(1, json.getValue("tickMinutes").jsonPrimitive.int)
        // Parses as an Instant without throwing; that's the contract ("ISO-8601 UTC string").
        Instant.parse(json.getValue("nextTickAt").jsonPrimitive.content)
        // Per-terrain move costs (indexed by terrain id, -1 = impassable) so the client's
        // pathfinder can weight steps the same way the sim's MovementPass charges them.
        assertEquals(
            deps.cfg.tuning.terrainMoveCost.toList(),
            json.getValue("terrainMoveCost").jsonArray.map { it.jsonPrimitive.int },
        )
        // The per-tick movement budget, so the client can replay MovementPass's walk and place
        // per-tick notches and ETAs on routes rather than guessing at them.
        assertEquals(
            deps.cfg.tuning.unitTypes[UnitTypes.INFANTRY].movePoints,
            json.getValue("armyMovePointsPerTick").jsonPrimitive.int,
        )
        // The supply rule SupplyDecayPass enforces, so the Legend can teach why a garrison is
        // worth buying (#459) with the same numbers the sim decays by — not a client-side copy
        // that would keep reading well after a retuning made it false.
        assertEquals(
            deps.cfg.tuning.supplyFreeRadius,
            json.getValue("supplyFreeRadius").jsonPrimitive.int,
        )
        assertEquals(
            deps.cfg.tuning.decayPerTick,
            json.getValue("decayPerTick").jsonPrimitive.int,
        )
        // The two numbers a battle actually turns on (#554): a force standing where its own side
        // holds the ground hits homeGroundFactor% harder, and each side loses what is aimed at it
        // divided by attritionDivisor. The Legend's Battles entry teaches those, and every other
        // entry beside it reads its numbers off this payload rather than keeping a copy.
        assertEquals(
            deps.cfg.tuning.homeGroundFactor,
            json.getValue("homeGroundFactor").jsonPrimitive.int,
        )
        assertEquals(
            deps.cfg.tuning.attritionDivisor,
            json.getValue("attritionDivisor").jsonPrimitive.int,
        )
        // What a held city pays its owner (#689). The Legend states the incentive but named no
        // number, and the playtest showed it is not derivable by watching either: with five
        // empires on exactly 631 hexes each, income did not order by city count. Both halves of
        // the arithmetic travel — IncomePass adds `cityIncome` to the empire's sum and the whole
        // sum is divided by `incomeDivisor` — so the client can state the per-tick value without
        // a copy of the tuning that would outlive a retuning.
        assertEquals(
            deps.cfg.tuning.cityIncome,
            json.getValue("cityIncome").jsonPrimitive.int,
        )
        assertEquals(
            deps.cfg.tuning.incomeDivisor,
            json.getValue("incomeDivisor").jsonPrimitive.int,
        )
        // Recruit/reinforce and garrison rates, so the client can price an action BEFORE it is
        // submitted (#186). Sourced from the same Tuning the affordability check in OrderRoutes
        // charges against — asserted against `deps.cfg.tuning` rather than against 10 and 8, so
        // retuning the game moves both sides together instead of reddening this test.
        assertEquals(
            deps.cfg.tuning.unitTypes[UnitTypes.INFANTRY].cost,
            json.getValue("armyCostPerStrength").jsonPrimitive.int,
        )
        assertEquals(
            deps.cfg.tuning.garrisonCostPerStrength,
            json.getValue("garrisonCostPerStrength").jsonPrimitive.int,
        )
        // What a purchase costs EVERY tick after the one that pays for it (#822). The rates above
        // let the client name a one-off price; these are the recurring half IncomePass charges,
        // which no buying surface could name and which a playtester could only recover by
        // subtracting upkeep across ticks — the same shape as the #186 problem, one level down.
        // Asserted against Tuning for the same reason: a retuning moves both sides together.
        assertEquals(
            deps.cfg.tuning.unitTypes[UnitTypes.INFANTRY].upkeep,
            json.getValue("armyUpkeepPerStrength").jsonPrimitive.int,
        )
        assertEquals(
            deps.cfg.tuning.garrisonUpkeepPerStrength,
            json.getValue("garrisonUpkeepPerStrength").jsonPrimitive.int,
        )

        val empires = json.getValue("empires").jsonArray
        assertEquals(1, empires.size)
        val e = empires[0].jsonObject
        assertEquals(1, e.getValue("id").jsonPrimitive.int)
        assertEquals("Testland", e.getValue("name").jsonPrimitive.content)
        assertEquals(false, e.getValue("eliminated").jsonPrimitive.boolean)
        assertEquals(capital, e.getValue("capitalHex").jsonPrimitive.int)
        assertTrue(e.getValue("area").jsonPrimitive.int > 0)
        // Empire colors come from a CURATED palette: every hue must stay clearly distinct from the
        // client's terrain colors (greens, browns, greys, deep blue) so a border reads as empire
        // identity rather than as more landscape. Terrain-adjacent hues are banned — anything added
        // here has to clear that bar too.
        assertTrue(
            e.getValue("color").jsonPrimitive.content in CURATED_EMPIRE_COLORS,
            "empire color should come from the curated palette",
        )

        val me = json.getValue("me").jsonObject
        assertEquals(1, me.getValue("empireId").jsonPrimitive.int)
        assertEquals(5000, me.getValue("treasury").jsonPrimitive.int)
        val armies = me.getValue("armies").jsonArray
        assertEquals(1, armies.size)
        val a = armies[0].jsonObject
        assertEquals(1, a.getValue("id").jsonPrimitive.int)
        assertEquals(armyHex, a.getValue("hex").jsonPrimitive.int)
        assertEquals(100, a.getValue("strength").jsonPrimitive.int)
        assertEquals(listOf(pathHex), a.getValue("path").jsonArray.map { it.jsonPrimitive.int })

        val garrisons = me.getValue("garrisons").jsonArray
        assertEquals(1, garrisons.size)
        val g = garrisons[0].jsonObject
        assertEquals(2, g.getValue("id").jsonPrimitive.int)
        assertEquals(capital, g.getValue("hex").jsonPrimitive.int)
        assertEquals(50, g.getValue("strength").jsonPrimitive.int)
    }

    @Test fun `meta forces cover every living empire and never leak path outside me`() = testApplication {
        val deps = testDeps()
        val (capital, armyHex, _) = seedEmpire(deps)
        val (enemyCapital, _, _) = seedEnemyEmpire(deps, exclude = setOf(capital, armyHex))
        // An eliminated empire's forces must not appear in `forces`.
        deps.world.state.empires += Empire(
            id = 3, name = "Deadland", capitalHex = enemyCapital, treasury = 0, eliminated = true,
        )
        application { module(deps) }
        val client = createClient { install(HttpCookies) }
        loginAs(client, deps, "forces-user", empireId = 1)

        val resp = client.get("/world/meta")
        assertEquals(HttpStatusCode.OK, resp.status)
        val body = resp.bodyAsText()
        val json = Json.parseToJsonElement(body).jsonObject

        val forces = json.getValue("forces").jsonArray
        val byEmpire = forces.associateBy { it.jsonObject.getValue("empireId").jsonPrimitive.int }
        assertEquals(setOf(1, 2), byEmpire.keys, "forces must list every non-eliminated empire, and no others")

        val mine = byEmpire.getValue(1).jsonObject
        assertEquals(1, mine.getValue("armies").jsonArray.size)
        assertEquals(1, mine.getValue("garrisons").jsonArray.size)

        val enemy = byEmpire.getValue(2).jsonObject
        val enemyArmies = enemy.getValue("armies").jsonArray
        assertEquals(1, enemyArmies.size)
        val enemyArmy = enemyArmies[0].jsonObject
        assertEquals(3, enemyArmy.getValue("id").jsonPrimitive.int)
        assertEquals(enemyCapital, enemyArmy.getValue("hex").jsonPrimitive.int)
        assertEquals(80, enemyArmy.getValue("strength").jsonPrimitive.int)
        assertFalse(enemyArmy.containsKey("path"), "enemy army must not expose its pending order path")

        val enemyGarrisons = enemy.getValue("garrisons").jsonArray
        assertEquals(1, enemyGarrisons.size)
        assertFalse(enemyGarrisons[0].jsonObject.containsKey("path"))

        // Belt-and-suspenders: no "path" key anywhere in the raw JSON once "me" is stripped out.
        val withoutMe = JsonObject(json.filterKeys { it != "me" })
        val withoutMeText = Json.encodeToString(JsonElement.serializer(), withoutMe)
        assertFalse(withoutMeText.contains("\"path\""), "no army/garrison outside `me` may expose a path")
        assertTrue(body.contains("\"path\""), "sanity check: `me`'s own army path is still present")
    }

    @Test fun `me is null when the account has no empire`() = testApplication {
        val deps = testDeps()
        seedEmpire(deps)
        application { module(deps) }
        val client = createClient { install(HttpCookies) }
        loginAs(client, deps, "no-empire-user")

        val resp = client.get("/world/meta")
        assertEquals(HttpStatusCode.OK, resp.status)
        val json = Json.parseToJsonElement(resp.bodyAsText()).jsonObject
        assertEquals(JsonNull, json.getValue("me"))
    }

    @Test fun `chunk endpoint returns the encoded bytes and supports conditional get`() = testApplication {
        val deps = testDeps()
        seedEmpire(deps)
        application { module(deps) }
        val client = createClient { install(HttpCookies) }
        loginAs(client, deps, "chunk-user", empireId = 1)

        val resp = client.get("/world/chunks/1/0")
        assertEquals(HttpStatusCode.OK, resp.status)
        val bytes = resp.readRawBytes()
        // Round 8: four bytes a hex plus the version word (ChunkCodec v2).
        assertEquals(16 + 64 * 64 * 4, bytes.size)
        assertEquals(ChunkCodec.encodeV2(deps.world.state, 1, 0).toList(), bytes.toList())

        val etag = resp.headers[HttpHeaders.ETag]
        // "<gen>-<tick>-<cx>-<cy>" since #328 — the generation half is the database's random V5
        // seed, so the shape is pinned rather than the literal value.
        assertTrue(etag!!.matches(Regex("\"\\d+-0-1-0\"")), "etag shape <gen>-0-1-0, got $etag")
        assertEquals("private, max-age=31536000, immutable", resp.headers[HttpHeaders.CacheControl])

        val cached = client.get("/world/chunks/1/0") {
            header(HttpHeaders.IfNoneMatch, etag!!)
        }
        assertEquals(HttpStatusCode.NotModified, cached.status)
        assertEquals(0, cached.readRawBytes().size)
    }

    @Test fun `chunk endpoint ignores a tick query param cache-buster`() = testApplication {
        val deps = testDeps()
        seedEmpire(deps)
        application { module(deps) }
        val client = createClient { install(HttpCookies) }
        loginAs(client, deps, "chunk-tick-param-user", empireId = 1)

        // The client appends ?tick=N to defeat the browser's own HTTP cache after a tick (the
        // year-long max-age + immutable below is otherwise correct: content at a fixed (cx, cy) is
        // truly immutable *for a given tick*, but the browser has no way to know the tick changed
        // without a new URL). The server must serve the same bytes regardless of this param.
        val resp = client.get("/world/chunks/1/0?tick=999")
        assertEquals(HttpStatusCode.OK, resp.status)
        assertEquals(ChunkCodec.encodeV2(deps.world.state, 1, 0).toList(), resp.readRawBytes().toList())
    }

    @Test fun `chunk outside the grid is 404`() = testApplication {
        val deps = testDeps()
        seedEmpire(deps)
        application { module(deps) }
        val client = createClient { install(HttpCookies) }
        loginAs(client, deps, "oob-user", empireId = 1)

        assertEquals(HttpStatusCode.NotFound, client.get("/world/chunks/99/0").status)
        assertEquals(HttpStatusCode.NotFound, client.get("/world/chunks/not-a-number/0").status)
    }

    /** Round 10: the version-2 bytes cannot name a realm past 255, so the old URL refuses such a
     *  world rather than draw a wrong map, and nothing about the refusal may be cached. */
    @Test fun `a world past 255 realms is refused on the old chunk url and served on v3`() = testApplication {
        val deps = testDeps()
        seedEmpire(deps)
        val s = deps.world.state
        val hex = firstLandHex(s, (0 until s.size).filter { s.owner[it] != 0 }.toSet())
        s.empires += Empire(id = 257, name = "Farland", capitalHex = hex, treasury = 0)
        s.owner[hex] = 257
        application { module(deps) }
        val client = createClient { install(HttpCookies) }
        loginAs(client, deps, "chunk-crowded-user", empireId = 1)

        val v3 = client.get("/world/chunks/v3/0/0")
        // A cached copy must not turn the refusal into a 304: ask with each ETag too.
        for (ifNoneMatch in listOf(null, v3.headers[HttpHeaders.ETag], oldChunkEtag(deps))) {
            val old = client.get("/world/chunks/0/0") {
                if (ifNoneMatch != null) header(HttpHeaders.IfNoneMatch, ifNoneMatch)
            }
            assertEquals(HttpStatusCode.Conflict, old.status)
            assertEquals("""{"error":"chunk_v3_required"}""", old.bodyAsText())
            assertFalse("immutable" in old.headers[HttpHeaders.CacheControl].orEmpty(), "the refusal must not be cached")
            assertNull(old.headers[HttpHeaders.ETag])
        }

        assertEquals(HttpStatusCode.OK, v3.status)
        val bytes = v3.readRawBytes()
        assertEquals(16 + 64 * 64 * 5, bytes.size)
        assertContentEquals(ChunkCodec.encodeV3(s, 0, 0), bytes)
    }

    /** The ETag the old route gives chunk 0,0 of [deps]'s world while its ids fit one byte. */
    private fun oldChunkEtag(deps: ServerDeps): String = "\"${deps.repo.worldGen()}-${deps.world.state.tick}-0-0\""

    @Test fun `the v3 chunk url caches like the old one under an etag of its own`() = testApplication {
        val deps = testDeps()
        seedEmpire(deps)
        application { module(deps) }
        val client = createClient { install(HttpCookies) }
        loginAs(client, deps, "chunk-v3-user", empireId = 1)

        val old = client.get("/world/chunks/0/0")
        val v3 = client.get("/world/chunks/v3/0/0")
        assertEquals(HttpStatusCode.OK, old.status)
        assertEquals(HttpStatusCode.OK, v3.status)
        assertEquals(oldChunkEtag(deps), old.headers[HttpHeaders.ETag])
        val etag = assertNotNull(v3.headers[HttpHeaders.ETag])
        assertNotEquals(old.headers[HttpHeaders.ETag], etag)
        assertEquals("private, max-age=31536000, immutable", v3.headers[HttpHeaders.CacheControl])

        val cached = client.get("/world/chunks/v3/0/0") { header(HttpHeaders.IfNoneMatch, etag) }
        assertEquals(HttpStatusCode.NotModified, cached.status)
        assertEquals(HttpStatusCode.NotFound, client.get("/world/chunks/v3/99/0").status)
    }

    @Test fun `TickTiming picks the next strict multiple of tickMinutes after now`() {
        val epoch = Instant.EPOCH
        // Mid-interval: 90 minutes into a 180-minute window rounds up to the 180-minute mark.
        assertEquals(
            epoch.plusSeconds(180 * 60),
            TickTiming.nextTickAt(epoch.plusSeconds(90 * 60), tickMinutes = 180),
        )
        // Exactly on a boundary: the *next* boundary, not the one we're standing on.
        assertEquals(
            epoch.plusSeconds(360 * 60),
            TickTiming.nextTickAt(epoch.plusSeconds(180 * 60), tickMinutes = 180),
        )
        // tickMinutes = 1: next whole minute strictly after now.
        assertEquals(
            epoch.plusSeconds(60),
            TickTiming.nextTickAt(epoch.plusSeconds(30), tickMinutes = 1),
        )
    }

    @Test fun `a boundary that was served is not the next one, even to a clock that reads just before it`() {
        val b = Instant.parse("2027-01-01T10:01:00Z")
        val minute = 1
        // Nothing served yet: as nextTickAt.
        assertEquals(b, TickTiming.nextBoundary(b.minusMillis(164), null, minute))
        // Served, and the clock reads 164 ms before it: the one after.
        assertEquals(b.plusSeconds(60), TickTiming.nextBoundary(b.minusMillis(164), b, minute))
        assertEquals(b.plusSeconds(60), TickTiming.nextBoundary(b, b, minute))
        assertEquals(b.plusSeconds(60), TickTiming.nextBoundary(b.plusMillis(6), b, minute))
        // The clock is far ahead of what was served: the next after the clock, not the ones missed.
        assertEquals(b.plusSeconds(7 * 60), TickTiming.nextBoundary(b.plusSeconds(6 * 60 + 30), b, minute))
    }

    /**
     * #636: the client names the running version in the login credits and the Legend footer, and
     * gets the facts here rather than from a second request — meta is already fetched on every
     * login and every tick.
     */
    @Test fun `world meta carries what the server was built from`() = testApplication {
        val deps = testDeps(BuildInfo(commit = "6728898abc", branch = "r6-task-636", environment = "xr-pr-636"))
        seedEmpire(deps)
        application { module(deps) }
        val client = createClient { install(HttpCookies) }
        loginAs(client, deps, "wr-build-user", empireId = 1)

        val meta = Json.parseToJsonElement(client.get("/world/meta").bodyAsText()).jsonObject
        val build = assertNotNull(meta["build"]).jsonObject
        assertEquals("6728898abc", build.getValue("commit").jsonPrimitive.content)
        assertEquals("r6-task-636", build.getValue("branch").jsonPrimitive.content)
        assertEquals("xr-pr-636", build.getValue("environment").jsonPrimitive.content)
    }

    // --- Round 7 Task 5: cities on the wire --------------------------------------------------

    /**
     * Spec §2 *Wire*: `/world/meta` carries **discovered cities only**. Undiscovered cities never
     * leave the server, so the client cannot leak them, cheat with them, or render them early —
     * which is the entire reason discovery is worth anything on a map that is otherwise public.
     *
     * Asserted against the RAW JSON, not a decoded DTO: a decoder only shows the fields it was
     * told to look for, and the thing being tested is that a name and a hex are not in the bytes
     * at all.
     */
    @Test fun `meta carries discovered cities and never mentions an undiscovered one`() = testApplication {
        val deps = testDeps()
        val (capital, _, _) = seedEmpire(deps)
        val s = deps.world.state
        s.cities.clear()
        s.cities += City(1, "Karsk", hex = capital, discovered = true, discoveredBy = 1, discoveredTick = 4L)
        s.cities += City(2, "Zephyrun", hex = firstLandHex(s, exclude = setOf(capital)))
        application { module(deps) }
        val client = createClient { install(HttpCookies) }
        loginAs(client, deps, "wr-cities-user", empireId = 1)

        val text = client.get("/world/meta").bodyAsText()

        assertTrue(text.contains("Karsk"), "the discovered city must be on the wire")
        assertFalse(text.contains("Zephyrun"), "an undiscovered city must never leave the server")
        assertFalse(
            text.contains("\"id\":2,\"name\"") ,
            "nor may its id/hex ride along under any other field"
        )

        val cities = Json.parseToJsonElement(text).jsonObject.getValue("cities").jsonArray
        assertEquals(1, cities.size)
        val city = cities.single().jsonObject
        assertEquals(1, city.getValue("id").jsonPrimitive.int)
        assertEquals("Karsk", city.getValue("name").jsonPrimitive.content)
        assertEquals(capital, city.getValue("hex").jsonPrimitive.int)
        assertEquals(1, city.getValue("ownerEmpireId").jsonPrimitive.int)
        assertEquals(4L, city.getValue("discoveredTick").jsonPrimitive.long)
    }

    @Test fun `each empire's held-city count is the discovered cities on its ground`() {
        // The count is derived from the hex owner, never stored on the city: "the city is its hex"
        // (spec §2 Holding), so a second copy of that answer could only drift from it.
        testApplication {
            val deps = testDeps()
            val (capital, _, _) = seedEmpire(deps)
            val s = deps.world.state
            val other = firstLandHex(s, exclude = setOf(capital))
            s.cities.clear()
            s.cities += City(1, "Karsk", hex = capital, discovered = true, discoveredBy = 1, discoveredTick = 4L)
            s.cities += City(2, "Beloven", hex = other, discovered = true, discoveredBy = 1, discoveredTick = 5L)
            s.owner[other] = 0 // discovered, but nobody holds it
            application { module(deps) }
            val client = createClient { install(HttpCookies) }
            loginAs(client, deps, "wr-cities-count-user", empireId = 1)

            val meta = Json.parseToJsonElement(client.get("/world/meta").bodyAsText()).jsonObject
            val mine = meta.getValue("empires").jsonArray
                .map { it.jsonObject }
                .single { it.getValue("id").jsonPrimitive.int == 1 }

            assertEquals(1, mine.getValue("cities").jsonPrimitive.int)
            assertEquals(2, meta.getValue("cities").jsonArray.size, "both discovered cities are still listed")
            assertEquals(
                0,
                meta.getValue("cities").jsonArray.map { it.jsonObject }
                    .single { it.getValue("id").jsonPrimitive.int == 2 }
                    .getValue("ownerEmpireId").jsonPrimitive.int,
                "an unheld city reports owner 0, not a missing field"
            )
        }
    }

    /** Round 10: 257 is 1 under an 8-bit mask, so a narrow count gives realm 1 the other's land. */
    @Test fun `meta counts land and cities apart for two realms 256 ids apart`() = testApplication {
        val deps = testDeps()
        seedEmpire(deps)
        val s = deps.world.state
        val realm1Area = (0 until s.size).count { s.owner[it] == 1 }
        val realm257Area = realm1Area + 3
        val land = (0 until s.size)
            .filter { s.owner[it] == 0 && s.terrain[it].toInt() != Terrain.WATER }
            .take(realm257Area)
        for (h in land) s.owner[h] = 257
        s.empires += Empire(id = 257, name = "Farland", capitalHex = land.first(), treasury = 0)
        s.cities.clear()
        s.cities += City(1, "Karsk", hex = land.last(), discovered = true, discoveredBy = 257, discoveredTick = 4L)
        application { module(deps) }
        val client = createClient { install(HttpCookies) }
        loginAs(client, deps, "wr-crowded-meta-user", empireId = 1)

        val resp = client.get("/world/meta")
        assertEquals(HttpStatusCode.OK, resp.status)
        val meta = Json.parseToJsonElement(resp.bodyAsText()).jsonObject
        val counts = meta.getValue("empires").jsonArray.map { it.jsonObject }.map { e ->
            listOf("id", "area", "cities").map { e.getValue(it).jsonPrimitive.int }
        }
        assertEquals(listOf(listOf(1, realm1Area, 0), listOf(257, realm257Area, 1)), counts, "id, area, cities")
        val city = meta.getValue("cities").jsonArray.single().jsonObject
        assertEquals(257, city.getValue("ownerEmpireId").jsonPrimitive.int)
    }

    @Test fun `a world generated before this round reports no cities rather than nothing`() = testApplication {
        // Georg's rollout ruling: existing snapshots load unchanged, so a running world with no
        // cities has to answer with empty collections — a client that branches on "is the field
        // there" as well as "is it empty" would be two bugs waiting.
        val deps = testDeps()
        seedEmpire(deps)
        deps.world.state.cities.clear()
        application { module(deps) }
        val client = createClient { install(HttpCookies) }
        loginAs(client, deps, "wr-no-cities-user", empireId = 1)

        val meta = Json.parseToJsonElement(client.get("/world/meta").bodyAsText()).jsonObject

        assertEquals(0, meta.getValue("cities").jsonArray.size)
        assertEquals(
            0,
            meta.getValue("empires").jsonArray.map { it.jsonObject }
                .single { it.getValue("id").jsonPrimitive.int == 1 }
                .getValue("cities").jsonPrimitive.int
        )
    }

    /** Round 11: a report stored before unit types names no composition, and is served as it was stored. */
    @Test fun `reports stored before unit types are still served as they were`() = testApplication {
        clearTicks()
        val deps = testDeps()
        seedEmpire(deps)
        application { module(deps) }
        val client = createClient { install(HttpCookies) }
        loginAs(client, deps, "report-before-types", empireId = 1)
        val stored = """{"type":"tick_completed","tick":6,"changedChunks":[3],"perEmpire":{"1":{"income":4,"upkeep":2,
            "hexesGained":0,"hexesLost":0,"notes":[],"events":[
            {"type":"battle","kind":"army","forceId":1,"lossTaken":3,"strengthAfter":97,"hex":5,"opponents":[
            {"empireId":2,"kind":"army","forceId":3,"lossInflicted":10,"strengthAfter":70}]},
            {"type":"order_applied","orderType":"recruit","strength":50,"hex":5,"forceId":9}]}}}"""
        deps.world.state.tick = 6
        deps.repo.saveTick(deps.world.state, TickReport(5), stored, emptyList())

        val latest = client.get("/world/report/latest").bodyAsText()
        assertEquals(Json.parseToJsonElement(stored), Json.parseToJsonElement(latest))
        assertEquals(
            listOf(Json.parseToJsonElement(stored)),
            Json.parseToJsonElement(client.get("/world/report/history").bodyAsText()).jsonArray.toList(),
        )
        // The shape decodes into today's DTO too, whatever the server adds to it.
        val events = Json.decodeFromString<TickCompletedDto>(latest).perEmpire.getValue(1).events
        assertEquals(listOf(97, null), events.map { it.strengthAfter })
        assertEquals(listOf(null, 50), events.map { it.strength })
    }

    @Test fun `meta shows what an army is made of, to its owner and to everyone`() = testApplication {
        val deps = testDeps()
        val (capital, armyHex, _) = seedEmpire(deps)
        seedEnemyEmpire(deps, exclude = setOf(capital, armyHex))
        deps.world.state.armies += Army(
            id = 9, empireId = 1, hex = armyHex, counts = UnitTypes.counts(infantry = 60, cavalry = 40),
        )
        application { module(deps) }
        val client = createClient { install(HttpCookies) }
        loginAs(client, deps, "composition-user", empireId = 1)

        val meta = Json.parseToJsonElement(client.get("/world/meta").bodyAsText()).jsonObject
        fun armies(of: JsonElement) =
            of.jsonObject.getValue("armies").jsonArray.map { it.jsonObject }.associateBy { it.getValue("id").jsonPrimitive.int }
        val forces = meta.getValue("forces").jsonArray.associateBy { it.jsonObject.getValue("empireId").jsonPrimitive.int }

        val mixed = Json.parseToJsonElement("""{"infantry":60,"cavalry":40,"siege":0}""")
        for (army in listOf(armies(meta.getValue("me")).getValue(9), armies(forces.getValue(1)).getValue(9))) {
            assertEquals(100, army.getValue("strength").jsonPrimitive.int, "strength is the size")
            assertEquals(mixed, army.getValue("counts"))
        }
        assertEquals(
            Json.parseToJsonElement("""{"infantry":80,"cavalry":0,"siege":0}"""),
            armies(forces.getValue(2)).getValue(3).getValue("counts"),
            "a rival's army is as public as its size",
        )
    }

    /** Realm 1's army 1 at home, never ticked, and its army 9, cut off with five ticks of stock left. */
    private fun seedSupplied(deps: ServerDeps): Triple<Int, Int, Int> {
        val seeded = seedEmpire(deps)
        val (capital, armyHex, _) = seeded
        seedEnemyEmpire(deps, exclude = setOf(capital, armyHex))
        deps.world.state.armies += Army(
            id = 9, empireId = 1, hex = capital, counts = UnitTypes.counts(infantry = 60, cavalry = 40),
        ).apply { stock = 5; connected = false }
        return seeded
    }

    /** Realm 1's armies by id in a `/world/meta` body: its public ones, and its own when the body is the owner's. */
    private fun realm1Armies(body: String): Pair<Map<Int, JsonObject>, Map<Int, JsonObject>> {
        fun byId(of: JsonElement) = of.jsonObject.getValue("armies").jsonArray.map { it.jsonObject }
            .associateBy { it.getValue("id").jsonPrimitive.int }
        val meta = Json.parseToJsonElement(body).jsonObject
        val public = meta.getValue("forces").jsonArray.single { it.jsonObject.getValue("empireId").jsonPrimitive.int == 1 }
        val me = meta.getValue("me")
        return byId(public) to if (me.jsonObject.getValue("empireId").jsonPrimitive.int == 1) byId(me) else emptyMap()
    }

    /**
     * Both keys on every army, the full and connected one included. Neither field has a default
     * value, so this holds whatever the encoder does with defaults.
     */
    @Test fun `meta shows an army's stock and connection, to its owner and to everyone`() = testApplication {
        val deps = testDeps()
        seedSupplied(deps)
        application { module(deps) }
        val owner = createClient { install(HttpCookies) }
        val rival = createClient { install(HttpCookies) }
        loginAs(owner, deps, "supply-owner", empireId = 1)
        loginAs(rival, deps, "supply-rival", empireId = 2)

        val (publicToOwner, own) = realm1Armies(owner.get("/world/meta").bodyAsText())
        val (publicToRival, _) = realm1Armies(rival.get("/world/meta").bodyAsText())
        for ((view, armies) in mapOf("own" to own, "public, owner" to publicToOwner, "public, rival" to publicToRival)) {
            assertEquals(setOf(1, 9), armies.keys, view)
            assertContains(armies.getValue(1).toString(), """"stock":16,"connected":true""", message = view)
            assertContains(armies.getValue(9).toString(), """"stock":5,"connected":false""", message = view)
        }
    }

    @Test fun `the stock meta shows is read under the server's own tuning`() = testApplication {
        val deps = testDeps().let {
            val cfg = it.cfg.copy(tuning = it.cfg.tuning.copy(stockMax = 3))
            ServerDeps(cfg = cfg, ds = it.ds, accounts = it.accounts, world = it.world, repo = it.repo, events = it.events)
        }
        seedSupplied(deps)
        application { module(deps) }
        val client = createClient { install(HttpCookies) }
        loginAs(client, deps, "supply-tuning", empireId = 1)

        val (public, own) = realm1Armies(client.get("/world/meta").bodyAsText())
        for (army in own.values + public.values) assertEquals(3, army["stock"]?.jsonPrimitive?.int, "$army")
    }

    /** What the frozen web client reads: every key the two shapes had before supply, with its value. */
    @Test fun `the army shapes keep every key they had before supply`() = testApplication {
        val deps = testDeps()
        val (capital, armyHex, pathHex) = seedSupplied(deps)
        application { module(deps) }
        val client = createClient { install(HttpCookies) }
        loginAs(client, deps, "supply-guard", empireId = 1)

        val (public, own) = realm1Armies(client.get("/world/meta").bodyAsText())
        fun before(armies: Map<Int, JsonObject>) = armies.mapValues { (_, army) -> JsonObject(army - "stock" - "connected") }
        fun shape(id: Int, hex: Int, infantry: Int, cavalry: Int, path: String = "") = Json.parseToJsonElement(
            """{"id":$id,"hex":$hex,"strength":100,$path"counts":{"infantry":$infantry,"cavalry":$cavalry,"siege":0}}""",
        ).jsonObject
        assertEquals(mapOf(1 to shape(1, armyHex, 100, 0), 9 to shape(9, capital, 60, 40)), before(public))
        assertEquals(
            mapOf(
                1 to shape(1, armyHex, 100, 0, path = """"path":[$pathHex],"""),
                9 to shape(9, capital, 60, 40, path = """"path":[],"""),
            ),
            before(own),
        )
    }
}
