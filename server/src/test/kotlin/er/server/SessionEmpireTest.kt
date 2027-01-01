package er.server

import er.sim.Empire
import io.ktor.client.plugins.cookies.*
import io.ktor.client.request.*
import io.ktor.client.statement.*
import io.ktor.http.*
import io.ktor.server.sessions.SessionTransportTransformerEncrypt
import io.ktor.server.testing.*
import kotlinx.serialization.json.*
import java.security.MessageDigest
import kotlin.test.*

/**
 * The session cookie must never freeze the empire (issue #386): `UserSession` carried `empireId`
 * minted at login, `ensureEmpireFor` re-links the ACCOUNT on respawn, and every authenticated
 * route believed the cookie — so a respawned player kept driving their own corpse across six
 * playtest sessions until a manual re-login. The empire is the account's, resolved per request.
 */
class SessionEmpireTest {
    private fun seedTwoEmpires(deps: ServerDeps) {
        val s = deps.world.state
        s.empires += Empire(id = 1, name = "Old", capitalHex = 100, treasury = 5000)
        s.empires += Empire(id = 2, name = "New", capitalHex = 200, treasury = 5000)
        s.owner[200] = 2
    }

    @Test fun `a stale cookie follows the account to its NEW empire`() = testApplication {
        val deps = testDeps()
        seedTwoEmpires(deps)
        application { module(deps) }
        val client = createClient { install(HttpCookies) }
        val accountId = loginAs(client, deps, "se-stale-meta-user", empireId = 1)

        // The respawn path: the ACCOUNT is re-linked while the cookie still says empire 1.
        deps.accounts.linkEmpire(accountId, 2)

        val meta = Json.parseToJsonElement(client.get("/world/meta").bodyAsText()).jsonObject
        assertEquals(2, meta.getValue("me").jsonObject.getValue("empireId").jsonPrimitive.int,
            "the same cookie must drive the account's CURRENT empire, not the one it had at login")
    }

    @Test fun `orders queue against the account's current empire, not the cookie's`() = testApplication {
        val deps = testDeps()
        seedTwoEmpires(deps)
        application { module(deps) }
        val client = createClient { install(HttpCookies) }
        val accountId = loginAs(client, deps, "se-stale-orders-user", empireId = 1)
        deps.accounts.linkEmpire(accountId, 2)

        val resp = client.post("/orders") {
            contentType(ContentType.Application.Json)
            setBody("""[{"type":"recruit","strength":100}]""")
        }
        assertEquals(HttpStatusCode.OK, resp.status)
        val mine = deps.repo.pendingOrders().filter { it.payload.contains("recruit") }
        assertTrue(mine.any { it.empireId == 2 }, "queued for the NEW empire; rows: $mine")
        assertTrue(mine.none { it.empireId == 1 }, "and never for the old one")
    }

    @Test fun `the boot seed reads the CURRENT empire's queue, never the old one's`() = testApplication {
        val deps = testDeps()
        // Own empire ids: 1 and 2's pending_orders rows are written by the other tests in this
        // class (shared datasource), so this test's staleness signal must be unmistakably its own.
        val s = deps.world.state
        s.empires += Empire(id = 3, name = "Old", capitalHex = 300, treasury = 5000)
        s.owner[300] = 3
        s.empires += Empire(id = 4, name = "New", capitalHex = 400, treasury = 5000)
        application { module(deps) }
        val client = createClient { install(HttpCookies) }
        val accountId = loginAs(client, deps, "se-stale-get-user", empireId = 3)

        val post = client.post("/orders") {
            contentType(ContentType.Application.Json)
            setBody("""[{"type":"recruit","strength":250}]""")
        }
        assertEquals(HttpStatusCode.OK, post.status)

        // The respawn: the account moves on while empire 3's queue — and the cookie — stay behind.
        deps.accounts.linkEmpire(accountId, 4)
        deps.repo.replaceOrders(4, "[]", s.tick)

        // GET /orders feeds seedSubmittedOrders at boot (#194): if it resolved the OLD empire, the
        // respawned player would seed the corpse's queue and the next submit would push it back out.
        val body = client.get("/orders").bodyAsText()
        assertFalse(body.contains("250"), "the old empire's queue must never seed the new session; got $body")
        assertEquals("[]", body, "the new empire's (empty) queue is what boot must see")
    }

    @Test fun `a pre-386 cookie still works after deploy — decoded leniently, its stale field ignored`() = testApplication {
        val deps = testDeps()
        seedTwoEmpires(deps)
        application { module(deps) }
        val accountId = deps.accounts.create("se-legacy-cookie-user", "test-password-1")
        deps.accounts.linkEmpire(accountId, 2)

        // A cookie minted before #386: same keys, same transform, but the payload still carries
        // the dropped empireId field — and a STALE one at that. Strict decoding would turn every
        // returning player's first request after deploy into a failure; lenient decoding keeps the
        // session alive while the resolution above ignores the legacy field entirely.
        val legacy = legacyCookie(deps.cfg, """{"accountId":$accountId,"empireId":1}""")
        val resp = client.get("/world/meta") {
            header(HttpHeaders.Cookie, "SESSION=${legacy.encodeURLParameter()}")
        }
        assertEquals(HttpStatusCode.OK, resp.status,
            "a legacy cookie must keep working after deploy, not 500 or log the player out")
        val meta = Json.parseToJsonElement(resp.bodyAsText()).jsonObject
        assertEquals(2, meta.getValue("me").jsonObject.getValue("empireId").jsonPrimitive.int,
            "and its baked-in empireId must be ignored in favor of the account's current empire")
    }

    /** A SESSION cookie exactly as [installSessions] would have minted it pre-#386: the same
     *  key derivation, the same encrypt+sign transform, only the payload shape is the old one. */
    private fun legacyCookie(cfg: AppConfig, payload: String): String {
        val digest = MessageDigest.getInstance("SHA-256")
        val encryptionKey = digest.digest(cfg.sessionSecret.toByteArray(Charsets.UTF_8)).copyOf(16)
        val signKey = digest.digest("${cfg.sessionSecret}:sign".toByteArray(Charsets.UTF_8))
        return SessionTransportTransformerEncrypt(encryptionKey, signKey).transformWrite(payload)
    }

    @Test fun `the ordinary case is untouched — login then meta reports the linked empire`() = testApplication {
        val deps = testDeps()
        seedTwoEmpires(deps)
        application { module(deps) }
        val client = createClient { install(HttpCookies) }
        loginAs(client, deps, "se-plain-user", empireId = 1)

        val meta = Json.parseToJsonElement(client.get("/world/meta").bodyAsText()).jsonObject
        assertEquals(1, meta.getValue("me").jsonObject.getValue("empireId").jsonPrimitive.int)
    }

    @Test fun `an account with no empire yields me null, never a throw`() = testApplication {
        val deps = testDeps()
        seedTwoEmpires(deps)
        application { module(deps) }
        val client = createClient { install(HttpCookies) }
        loginAs(client, deps, "se-empireless-user", empireId = null)

        val resp = client.get("/world/meta")
        assertEquals(HttpStatusCode.OK, resp.status)
        val meta = Json.parseToJsonElement(resp.bodyAsText()).jsonObject
        assertTrue(meta.getValue("me") is JsonNull, "no empire means me: null")
    }
}
