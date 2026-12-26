package er.server

import io.ktor.client.plugins.cookies.*
import io.ktor.client.request.*
import io.ktor.client.statement.*
import io.ktor.http.*
import io.ktor.server.testing.*
import kotlinx.coroutines.runBlocking
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull

class AuthTest {
    @Test fun `login sets session, bad password rejected, world routes gated`() = testApplication {
        val deps = testDeps()                       // helper building ServerDeps on TestDb
        deps.accounts.create("georg", "hunter22")
        application { module(deps) }
        val client = createClient { install(HttpCookies) }

        assertEquals(HttpStatusCode.Unauthorized,
            client.get("/world/meta").status)
        assertEquals(HttpStatusCode.Unauthorized,
            client.post("/auth/login") { contentType(ContentType.Application.Json)
                setBody("""{"username":"georg","password":"wrong"}""") }.status)
        assertEquals(HttpStatusCode.OK,
            client.post("/auth/login") { contentType(ContentType.Application.Json)
                setBody("""{"username":"georg","password":"hunter22"}""") }.status)
        assertEquals(HttpStatusCode.OK, client.get("/world/meta").status)
    }

    /**
     * Round-6 Task 483: the login route is where "has this friend shown up yet?" is answered.
     * A failed attempt must not count — the throttle already owns failures, and a wrong-password
     * bump would make the admin listing read as activity that never happened.
     */
    @Test fun `only a successful login is recorded on the account`() = testApplication {
        val deps = testDeps()
        val user = "auth-lastlogin-${System.nanoTime()}"
        deps.accounts.create(user, "hunter22")
        application { module(deps) }
        val client = createClient { install(HttpCookies) }
        fun summary() = deps.accounts.list().single { it.username == user }

        assertEquals(HttpStatusCode.Unauthorized,
            client.post("/auth/login") { contentType(ContentType.Application.Json)
                setBody("""{"username":"$user","password":"wrong"}""") }.status)
        assertNull(summary().lastLoginAt, "a rejected attempt must not stamp a login")
        assertEquals(0, summary().loginCount)

        assertEquals(HttpStatusCode.OK,
            client.post("/auth/login") { contentType(ContentType.Application.Json)
                setBody("""{"username":"$user","password":"hunter22"}""") }.status)
        assertNotNull(summary().lastLoginAt)
        assertEquals(1, summary().loginCount)
    }
}

/**
 * Rate limiting on `POST /auth/login` — two keys, per-IP (Ktor `RateLimit`) and per-username
 * ([LoginThrottle]). With `XForwardedHeaders { useLastProxy() }` installed, the address Ktor
 * keys on is the LAST `X-Forwarded-For` entry, i.e. the peer the nearest trusted proxy actually
 * saw, so these tests set that header to control which bucket they land in.
 */
class LoginRateLimitTest {
    /** Unique per test so the shared TestDb container's accounts table can't collide. */
    private fun freshUser(tag: String) = "rl-$tag-${System.nanoTime()}"

    private suspend fun login(client: io.ktor.client.HttpClient, user: String, password: String, xff: String) =
        client.post("/auth/login") {
            contentType(ContentType.Application.Json)
            header(HttpHeaders.XForwardedFor, xff)
            setBody("""{"username":"$user","password":"$password"}""")
        }

    @Test fun `a valid login still succeeds after a couple of failures`() = testApplication {
        val deps = testDeps()
        val user = freshUser("ok")
        deps.accounts.create(user, "hunter22")
        application { module(deps) }
        val client = createClient { install(HttpCookies) }

        repeat(2) { assertEquals(HttpStatusCode.Unauthorized, login(client, user, "wrong", "10.0.0.1").status) }
        assertEquals(HttpStatusCode.OK, login(client, user, "hunter22", "10.0.0.1").status)
    }

    @Test fun `one address is cut off after its per-IP budget, with Retry-After`() = testApplication {
        val deps = testDeps()
        application { module(deps) }
        val client = createClient { install(HttpCookies) }

        // Vary the username so the per-username limit (5) can't be what trips first; the per-IP
        // limit is 10, so the 11th request from this address is the one that must be refused.
        repeat(10) { login(client, freshUser("ip$it"), "wrong", "10.0.0.9") }
        val refused = login(client, freshUser("ip-last"), "wrong", "10.0.0.9")

        assertEquals(HttpStatusCode.TooManyRequests, refused.status)
        assertNotNull(refused.headers[HttpHeaders.RetryAfter], "a 429 should tell the client when to retry")
    }

    @Test fun `a different address keeps its own budget while the first is throttled`() = testApplication {
        val deps = testDeps()
        application { module(deps) }
        val client = createClient { install(HttpCookies) }

        repeat(11) { login(client, freshUser("a$it"), "wrong", "10.0.0.11") }
        assertEquals(HttpStatusCode.TooManyRequests, login(client, freshUser("a-x"), "wrong", "10.0.0.11").status)

        // Same client, different trusted-proxy peer: proves the key is the address, not a
        // global counter that would lock out the whole friend group at once.
        assertEquals(HttpStatusCode.Unauthorized, login(client, freshUser("b"), "wrong", "10.0.0.12").status)
    }

    @Test fun `hammering an unknown username is throttled too, so 429 is not an account oracle`() = testApplication {
        val deps = testDeps()
        application { module(deps) }
        val client = createClient { install(HttpCookies) }

        // This username was never created. If the per-username bucket only depleted for real
        // accounts, this would return 401 forever and a 429 would prove an account exists —
        // undoing the timing-equalisation Accounts.verify already does.
        val ghost = freshUser("ghost")
        repeat(5) { assertEquals(HttpStatusCode.Unauthorized, login(client, ghost, "wrong", "10.0.0.21").status) }
        assertEquals(HttpStatusCode.TooManyRequests, login(client, ghost, "wrong", "10.0.0.21").status)
    }

    @Test fun `a client-supplied X-Forwarded-For does not buy a fresh bucket per request`() = testApplication {
        val deps = testDeps()
        application { module(deps) }
        val client = createClient { install(HttpCookies) }

        // Each request claims a different LEADING entry, as a spoofing client would. useLastProxy
        // means only the trailing entry counts, so all of these share one bucket; with the
        // default (first-entry) configuration every request would get a fresh one and never 429.
        repeat(10) { login(client, freshUser("sp$it"), "wrong", "203.0.113.$it, 10.0.0.31") }
        assertEquals(
            HttpStatusCode.TooManyRequests,
            login(client, freshUser("sp-last"), "wrong", "203.0.113.99, 10.0.0.31").status,
        )
    }
}
