package er.server

import er.sim.Empire
import er.sim.TickPipeline
import er.sim.TickReport
import io.ktor.client.plugins.cookies.*
import io.ktor.client.request.*
import io.ktor.client.statement.*
import io.ktor.http.*
import io.ktor.server.testing.*
import kotlinx.serialization.json.*
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * Issue #543 — self-service respawn. The founding spec's "Winning" paragraph already rules that
 * an eliminated empire "may respawn as a new small empire elsewhere"; the server half existed
 * only behind the admin bearer, so a real friend who fell had to message Georg to keep playing.
 *
 * The guard IS the rate limit: a living empire cannot respawn, so there is nothing to throttle.
 */
class RespawnRoutesTest {
    /** The `ticks` table is shared by every test class (one container), so each test here starts
     *  from a known-empty one — same reason and same move as AdminRoutesTest's cleanAccounts. */
    private fun cleanTicks(deps: ServerDeps) {
        deps.ds.connection.use { c ->
            c.createStatement().use { st -> st.execute("DELETE FROM ticks") }
        }
    }

    private fun tickCount(deps: ServerDeps): Int {
        deps.ds.connection.use { c ->
            c.createStatement().use { st ->
                st.executeQuery("SELECT count(*) FROM ticks").use { rs -> rs.next(); return rs.getInt(1) }
            }
        }
    }

    /** A fallen empire for [name], already persisted as the world's newest tick. */
    /**
     * An empire placed by the world's OWN spawn rule and then killed — not a hand-built one at an
     * arbitrary hex. #488 requires a new capital to sit on a landmass connected to an existing
     * capital, so a fixture capital dropped on the first land hex in raster order lands on some
     * corner islet and nothing can ever spawn beside it. Spawning properly is also the truer
     * fixture: this is what a real fall leaves behind.
     */
    private fun seedSpawned(deps: ServerDeps, name: String, fallen: Boolean): Empire {
        val s = deps.world.state
        val e = Spawn.spawnEmpire(s, deps.cfg.tuning, name)
        e.eliminated = fallen
        deps.repo.saveTick(s, TickReport(s.tick), """{"tick":${s.tick},"real":true}""", emptyList())
        return e
    }

    @Test fun `an eliminated account gets a fresh empire, same name, and keeps its password`() = testApplication {
        val deps = testDeps()
        cleanTicks(deps)
        val fallen = seedSpawned(deps, "Ashfall", fallen = true)
        application { module(deps) }
        val client = createClient { install(HttpCookies) }
        loginAs(client, deps, "respawn-fallen", password = "keep-this-1", empireId = fallen.id)
        val ticksBefore = tickCount(deps)

        val resp = client.post("/me/respawn")

        assertEquals(HttpStatusCode.OK, resp.status, resp.bodyAsText())
        val newId = Json.parseToJsonElement(resp.bodyAsText()).jsonObject.getValue("empireId").jsonPrimitive.int
        assertNotEquals(fallen.id, newId, "a respawn is a NEW empire, not the corpse revived")

        // The session follows the account to the new empire (#386's rule, exercised for real).
        val meta = Json.parseToJsonElement(client.get("/world/meta").bodyAsText()).jsonObject
        assertEquals(newId, meta.getValue("me").jsonObject.getValue("empireId").jsonPrimitive.int)

        val fresh = deps.world.state.empire(newId)!!
        assertEquals("Ashfall", fresh.name, "the spec's 'new small empire' is about size and place, not identity")
        assertTrue(!fresh.eliminated)
        assertTrue(fresh.treasury > 0)
        assertTrue(deps.world.state.armies.any { it.empireId == newId }, "a starter army stands at the new capital")
        assertTrue(fallen.eliminated, "the old empire stays fallen — its history is not rewritten")

        // A synthetic checkpoint row, and the last REAL tick's story still served — from its own
        // row in the history the client actually reads (#255's concern, #279's endpoint; see the
        // #935 block below for why the newest row now carries the birth instead of a copy).
        assertEquals(ticksBefore + 1, tickCount(deps))
        // Parsed, not substring-matched: the column is jsonb, so Postgres normalises whitespace
        // and key order on the way in — the value is what matters, not the bytes.
        val stories = deps.repo.reportHistory(10).map { Json.parseToJsonElement(it).jsonObject }
        assertTrue(stories.any { it["real"]?.jsonPrimitive?.boolean == true },
            "the last REAL tick's story must survive the synthetic checkpoint (#255)")

        // The password is untouched, or a respawn would lock the player out.
        assertTrue(deps.accounts.verify("respawn-fallen", "keep-this-1") != null)
    }

    /**
     * Issue #935: the placement happens between ticks, and the news reached nobody until the next
     * one ran — the synthetic row stored a copy of the PREVIOUS report and `/events` heard
     * nothing at all. A player who pressed "Start again" watched their empire appear with no
     * story line, and rivals learned of it up to a whole tick later.
     */
    @Test fun `a respawn tells its own story, and tells it live`() = testApplication {
        val deps = testDeps()
        cleanTicks(deps)
        val fallen = seedSpawned(deps, "Emberfall", fallen = true)
        val heard = RecordingEvents()
        val listening = ServerDeps(deps.cfg, deps.ds, deps.accounts, deps.world, deps.repo, heard, deps.worldMutex)
        application { module(listening) }
        val client = createClient { install(HttpCookies) }
        loginAs(client, deps, "respawn-announced", empireId = fallen.id)

        val resp = client.post("/me/respawn")
        assertEquals(HttpStatusCode.OK, resp.status, resp.bodyAsText())
        val newId = Json.parseToJsonElement(resp.bodyAsText()).jsonObject.getValue("empireId").jsonPrimitive.int

        // Stored: the newest report is the synthetic tick's OWN news — the spawn note and the
        // birth event — rather than a copy of the last real tick's story.
        val latest = Json.parseToJsonElement(deps.repo.latestReport()!!).jsonObject
        assertEquals(deps.world.state.tick, latest.getValue("tick").jsonPrimitive.long,
            "the row's report is the synthetic tick's, so the client can log it as its own entry")
        val mine = latest.getValue("perEmpire").jsonObject.getValue("$newId").jsonObject
        assertTrue(mine.getValue("notes").jsonArray.any { it.jsonPrimitive.content == "respawn" },
            "the note the sim wrote was never served at all before this")
        assertTrue(
            mine.getValue("events").jsonArray.any { it.jsonObject["type"]?.jsonPrimitive?.content == "empire_created" },
            "and the birth #774 tells the whole map about"
        )

        // Broadcast: connected clients refetch on this exactly as they do for a real tick.
        val sent = heard.sent.map { Json.parseToJsonElement(it).jsonObject }
        assertEquals(1, sent.size, "one broadcast for one placement")
        assertEquals("tick_completed", sent[0].getValue("type").jsonPrimitive.content)
        assertEquals(deps.world.state.tick, sent[0].getValue("tick").jsonPrimitive.long)
        // Parsed, not string-compared: the column is jsonb, so what comes back out is normalised
        // (same fields and values, Postgres's own key order) — WorldRepo's own contract.
        assertEquals(Json.parseToJsonElement(deps.repo.latestReport()!!), sent[0],
            "what is stored and what is sent are one document, not two shapes of it")

        // Marked as a checkpoint (#939 review): connected clients apply every `tick_completed` as a
        // tick that RAN — replacing the ledger, the battles and the order queue with this report's
        // near-empty contents. The flag is what lets them fold the birth into the last real tick
        // instead.
        assertEquals(true, sent[0]["checkpoint"]?.jsonPrimitive?.boolean,
            "the synthetic tick says it is a checkpoint, not a tick that ran")
    }

    @Test fun `every living empire hears about the newcomer, and the next tick does not repeat it`() = testApplication {
        val deps = testDeps()
        cleanTicks(deps)
        // Both empires in ONE row: seedSpawned saves a tick each time, and two saves at the same
        // tick number is the #226 race the repo refuses by design.
        val s = deps.world.state
        val standing = Spawn.spawnEmpire(s, deps.cfg.tuning, "Watcher")
        val fallen = Spawn.spawnEmpire(s, deps.cfg.tuning, "Ashborn").also { it.eliminated = true }
        standing.announced = true
        deps.repo.saveTick(s, TickReport(s.tick), """{"tick":${s.tick},"real":true}""", emptyList())
        application { module(deps) }
        val client = createClient { install(HttpCookies) }
        loginAs(client, deps, "respawn-heard-by-all", empireId = fallen.id)

        val resp = client.post("/me/respawn")
        assertEquals(HttpStatusCode.OK, resp.status, resp.bodyAsText())
        val newId = Json.parseToJsonElement(resp.bodyAsText()).jsonObject.getValue("empireId").jsonPrimitive.int

        val latest = Json.parseToJsonElement(deps.repo.latestReport()!!).jsonObject.getValue("perEmpire").jsonObject
        val toldStanding = latest.getValue("${standing.id}").jsonObject.getValue("events").jsonArray
        assertTrue(
            toldStanding.any { it.jsonObject["empireId"]?.jsonPrimitive?.int == newId },
            "the empire already on the board hears about the new one, at placement time"
        )

        // Told once: the flag the sim clears is the world's memory that the news is owed, so the
        // next real tick must not tell it again (#774's own rule, from the other side).
        val next = TickPipeline.tick(deps.world.state, emptyList(), deps.cfg.tuning)
        assertTrue(
            next.empire(standing.id).events.none { it is er.sim.ReportEvent.EmpireCreated },
            "the tick after a placement says nothing about it again"
        )
    }

    @Test fun `a refused respawn broadcasts nothing`() = testApplication {
        // The refusal paths write no row and publish nothing (Provisioning's own rule); a
        // broadcast would be news about a world that did not change.
        val deps = testDeps()
        cleanTicks(deps)
        val standing = seedSpawned(deps, "Unmoved", fallen = false)
        val heard = RecordingEvents()
        val listening = ServerDeps(deps.cfg, deps.ds, deps.accounts, deps.world, deps.repo, heard, deps.worldMutex)
        application { module(listening) }
        val client = createClient { install(HttpCookies) }
        loginAs(client, deps, "respawn-refused-quiet", empireId = standing.id)

        client.post("/me/respawn")

        assertTrue(heard.sent.isEmpty(), "nothing happened, so nothing is announced")
    }

    @Test fun `a living empire is refused, and the world is not touched`() = testApplication {
        val deps = testDeps()
        cleanTicks(deps)
        val standing = seedSpawned(deps, "Standing", fallen = false)
        val s = deps.world.state
        application { module(deps) }
        val client = createClient { install(HttpCookies) }
        loginAs(client, deps, "respawn-living", empireId = standing.id)
        val ticksBefore = tickCount(deps)
        val empiresBefore = s.empires.size

        val resp = client.post("/me/respawn")

        assertEquals(HttpStatusCode.Conflict, resp.status)
        assertTrue("has not fallen" in resp.bodyAsText(), resp.bodyAsText())
        assertEquals(ticksBefore, tickCount(deps), "a refused respawn writes no tick")
        assertEquals(empiresBefore, deps.world.state.empires.size)
    }

    @Test fun `without a session it is 401, like every other gated route`() = testApplication {
        val deps = testDeps()
        application { module(deps) }

        assertEquals(HttpStatusCode.Unauthorized, client.post("/me/respawn").status)
    }

    @Test fun `a world with no room refuses with the spawn's own reason, and changes nothing`() = testApplication {
        val deps = testDeps()
        // Every hex water: pickCapitalHex has no candidate, so spawnEmpire throws and the route
        // must surface THAT reason rather than a generic failure (#488's clear-failure ruling).
        cleanTicks(deps)
        val drowned = seedSpawned(deps, "Drowned", fallen = true)
        // The sea rises AFTER the fixture is persisted: pickCapitalHex now has no candidate, so
        // spawnEmpire throws and the route must surface THAT reason (#488's clear-failure ruling).
        val s = deps.world.state
        java.util.Arrays.fill(s.terrain, 0.toByte())
        application { module(deps) }
        val client = createClient { install(HttpCookies) }
        loginAs(client, deps, "respawn-noroom", empireId = drowned.id)
        val ticksBefore = tickCount(deps)
        val empiresBefore = s.empires.size

        val resp = client.post("/me/respawn")

        assertEquals(HttpStatusCode.Conflict, resp.status)
        assertTrue(resp.bodyAsText().isNotEmpty())
        assertEquals(ticksBefore, tickCount(deps), "a failed spawn writes no tick")
        assertEquals(empiresBefore, deps.world.state.empires.size)
        assertNull(deps.world.state.empires.firstOrNull { !it.eliminated })
    }
}
