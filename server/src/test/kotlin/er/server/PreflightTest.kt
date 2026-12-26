package er.server

import com.typesafe.config.ConfigFactory
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

/**
 * `preflight` is the boot-time refusal that keeps dev-only settings out of production (round-6
 * Task 1): a production process must never carry seeded test accounts, the checked-in session
 * secret, or insecure cookies. Each refusal message must be actionable — it names what is wrong
 * and how to fix it.
 */
class PreflightTest {
    /** The default HOCON's literal, read from the config itself rather than restated here, so a
     *  drifted application.conf fails THIS test instead of silently weakening the guard. */
    private val confDefaultSecret: String = ConfigFactory.load().getString("er.session.secret")

    /** A config that would pass a production preflight; tests break one field at a time. */
    private fun productionConfig(): AppConfig = TestDb.config().copy(
        env = "production",
        seedTestUsers = "",
        sessionSecret = "a-real-secret-set-by-the-operator-1234",
        cookieSecure = true,
    )

    @Test fun `production refuses seeded test users`() {
        val e = assertFailsWith<IllegalStateException> {
            preflight(productionConfig().copy(seedTestUsers = "georg:seedpw-1:Georg"))
        }
        assertTrue(e.message!!.startsWith("ER_ENV=production refuses to boot:"), e.message)
        assertTrue("ER_SEED_TEST_USERS" in e.message!!, e.message)
    }

    @Test fun `production refuses the checked-in default session secret`() {
        val e = assertFailsWith<IllegalStateException> {
            preflight(productionConfig().copy(sessionSecret = confDefaultSecret))
        }
        assertTrue(e.message!!.startsWith("ER_ENV=production refuses to boot:"), e.message)
        assertTrue("ER_SESSION_SECRET" in e.message!!, e.message)
    }

    @Test fun `production refuses insecure cookies`() {
        val e = assertFailsWith<IllegalStateException> {
            preflight(productionConfig().copy(cookieSecure = false))
        }
        assertTrue(e.message!!.startsWith("ER_ENV=production refuses to boot:"), e.message)
        assertTrue("ER_COOKIE_SECURE" in e.message!!, e.message)
    }

    @Test fun `dev boots fine with all three violations at once`() {
        preflight(
            TestDb.config().copy(
                env = "dev",
                seedTestUsers = "georg:seedpw-1:Georg",
                sessionSecret = confDefaultSecret,
                cookieSecure = false,
            )
        )
    }

    @Test fun `a clean production config passes`() {
        preflight(productionConfig())
    }

    @Test fun `an unrecognized environment refuses to boot, naming the accepted values`() {
        // Georg's ruling on the PR's design question (2026-08-27): ER_ENV is hand-typed at
        // launch, so a typo like "prod" must be a loud refusal — treating it as "not production"
        // would silently disarm every guard above.
        val e = assertFailsWith<IllegalStateException> {
            preflight(productionConfig().copy(env = "prod"))
        }
        assertTrue("prod" in e.message!!, e.message)
        assertTrue("\"dev\"" in e.message!! && "\"production\"" in e.message!!, e.message)
    }

    @Test fun `the config default is dev`() {
        assertEquals("dev", loadConfig().env)
    }
}
