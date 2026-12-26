package er.server

import com.zaxxer.hikari.HikariDataSource
import er.sim.MapGen
import er.sim.TickReport
import io.ktor.client.request.get
import io.ktor.client.statement.bodyAsText
import io.ktor.http.HttpStatusCode
import io.ktor.server.testing.testApplication
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

/**
 * `/healthz` exists because Railway's healthcheck hit the static index and returned 200 with the
 * DB dead and the world frozen for 33 minutes (#226, issue #236). The endpoint's contract: 200
 * only when the database answers a trivial query; the body carries `{tick, lastTickAt}` so a
 * human curl shows staleness at a glance — but staleness alone never fails the check (a paused
 * world is not an unhealthy process).
 */
class HealthRoutesTest {
    private fun clearTicks() {
        TestDb.dataSource.connection.use { c ->
            c.createStatement().use { st -> st.execute("DELETE FROM ticks") }
        }
    }

    @Test fun `healthz is 200 with the DB up, carrying the committed tick and its timestamp`() = testApplication {
        val deps = testDeps()
        clearTicks()
        val s = MapGen.generate(42L, 200, 140)
        s.tick = 777
        deps.repo.saveTick(s, TickReport(776), """{"tick":777}""", emptyList())
        application { module(deps) }

        val res = client.get("/healthz")

        assertEquals(HttpStatusCode.OK, res.status)
        val body = Json.parseToJsonElement(res.bodyAsText()).jsonObject
        assertEquals(777L, body["tick"]!!.jsonPrimitive.long)
        assertNotNull(body["lastTickAt"]!!.jsonPrimitive.content, "the committed tick's timestamp")
    }

    @Test fun `healthz is 200 before the first tick, with no lastTickAt to claim`() = testApplication {
        val deps = testDeps()
        clearTicks()
        application { module(deps) }

        val res = client.get("/healthz")

        assertEquals(HttpStatusCode.OK, res.status)
        val body = Json.parseToJsonElement(res.bodyAsText()).jsonObject
        assertTrue(body["lastTickAt"] == null || body["lastTickAt"]!!.jsonPrimitive.content == "null")
    }

    @Test fun `healthz is 503 when the database pool is closed`() = testApplication {
        // A fresh pool to the same container, closed before the request — "DB unreachable"
        // without stopping the shared Testcontainers instance every other test relies on.
        val cfg = TestDb.config()
        val dead = Db.connect(cfg)
        (dead as HikariDataSource).close()
        val deps = ServerDeps(
            cfg = cfg,
            ds = dead,
            accounts = Accounts(dead),
            world = WorldHolder(MapGen.generate(cfg.worldSeed, cfg.worldWidth, cfg.worldHeight)),
            repo = WorldRepo(dead),
            events = Events(),
        )
        application { module(deps) }

        assertEquals(HttpStatusCode.ServiceUnavailable, client.get("/healthz").status)
    }
    /**
     * #636: the watchdog and a bare curl are the readers that most need to know which commit they
     * are looking at, and both reach only the unauthenticated endpoint. Absent Railway variables
     * read as empty strings rather than a missing object, so a consumer never has to branch on
     * "is the field there" as well as "is it set".
     */
    @Test fun `healthz reports what the process was built from`() = testApplication {
        val deps = testDeps(BuildInfo(commit = "6728898abc", branch = "main", environment = "production"))
        application { module(deps) }

        val body = Json.parseToJsonElement(client.get("/healthz").bodyAsText()).jsonObject
        val build = assertNotNull(body["build"]).jsonObject
        assertEquals("6728898abc", build.getValue("commit").jsonPrimitive.content)
        assertEquals("main", build.getValue("branch").jsonPrimitive.content)
        assertEquals("production", build.getValue("environment").jsonPrimitive.content)
    }

    @Test fun `a process that knows nothing about its build says so with empty strings`() = testApplication {
        application { module(testDeps()) }

        val build = assertNotNull(
            Json.parseToJsonElement(client.get("/healthz").bodyAsText()).jsonObject["build"]
        ).jsonObject
        assertEquals("", build.getValue("commit").jsonPrimitive.content)
        assertEquals("", build.getValue("environment").jsonPrimitive.content)
    }

}
