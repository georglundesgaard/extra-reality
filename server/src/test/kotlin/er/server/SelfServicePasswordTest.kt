package er.server

import io.ktor.client.plugins.cookies.HttpCookies
import io.ktor.client.request.get
import io.ktor.client.request.header
import io.ktor.client.request.post
import io.ktor.client.request.setBody
import io.ktor.http.HttpStatusCode
import io.ktor.server.testing.testApplication
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull

/** Round-6 Task 5: a player rotates their own password with their current one; the session that
 *  did it survives. The invite flow rests on this — admin-created temp password, friend logs in,
 *  changes it. */
class SelfServicePasswordTest {
    private fun cleanAccounts(deps: ServerDeps) {
        deps.ds.connection.use { c ->
            c.createStatement().use { st -> st.execute("DELETE FROM accounts") }
        }
    }

    private suspend fun io.ktor.client.HttpClient.login(u: String, p: String) =
        post("/auth/login") {
            header("Content-Type", "application/json")
            setBody("""{"username":"$u","password":"$p"}""")
        }

    @Test fun `correct current password rotates it and the session survives`() = testApplication {
        val deps = testDeps()
        cleanAccounts(deps)
        deps.accounts.create("ssp-a", "old-password")
        application { module(deps) }
        val session = createClient { install(HttpCookies) }
        assertEquals(HttpStatusCode.OK, session.login("ssp-a", "old-password").status)

        val res = session.post("/auth/password") {
            header("Content-Type", "application/json")
            setBody("""{"current":"old-password","new":"new-password-9"}""")
        }

        assertEquals(HttpStatusCode.OK, res.status)
        assertNull(deps.accounts.verify("ssp-a", "old-password"), "the old password must stop verifying")
        assertNotNull(deps.accounts.verify("ssp-a", "new-password-9"))
        // The cookie minted before the change still works — rotation must not log the player out.
        assertEquals(HttpStatusCode.OK, session.get("/world/meta").status)
    }

    @Test fun `wrong current password is 403 and the hash is untouched`() = testApplication {
        val deps = testDeps()
        cleanAccounts(deps)
        deps.accounts.create("ssp-b", "right-password")
        application { module(deps) }
        val session = createClient { install(HttpCookies) }
        session.login("ssp-b", "right-password")

        val res = session.post("/auth/password") {
            header("Content-Type", "application/json")
            setBody("""{"current":"wrong-guess","new":"new-password-9"}""")
        }

        assertEquals(HttpStatusCode.Forbidden, res.status)
        assertNotNull(deps.accounts.verify("ssp-b", "right-password"), "hash must be unchanged")
        assertNull(deps.accounts.verify("ssp-b", "new-password-9"))
    }

    @Test fun `a new password under 8 chars is 422 and the hash is untouched`() = testApplication {
        val deps = testDeps()
        cleanAccounts(deps)
        deps.accounts.create("ssp-c", "right-password")
        application { module(deps) }
        val session = createClient { install(HttpCookies) }
        session.login("ssp-c", "right-password")

        val res = session.post("/auth/password") {
            header("Content-Type", "application/json")
            setBody("""{"current":"right-password","new":"short"}""")
        }

        assertEquals(HttpStatusCode.UnprocessableEntity, res.status)
        assertNotNull(deps.accounts.verify("ssp-c", "right-password"))
    }

    @Test fun `unauthenticated is 401`() = testApplication {
        val deps = testDeps()
        cleanAccounts(deps)
        application { module(deps) }

        val res = client.post("/auth/password") {
            header("Content-Type", "application/json")
            setBody("""{"current":"x","new":"whatever-8"}""")
        }

        assertEquals(HttpStatusCode.Unauthorized, res.status)
    }
}
