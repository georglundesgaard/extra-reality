package er.server

import java.time.Instant
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * Round-6 Task 483: the `accounts` row remembers whether and when each friend last logged in.
 * The listing is the only surface, so these tests read the fields back through
 * [Accounts.list] exactly as `/admin/accounts` does.
 */
class AccountsTest {
    private val accounts = Accounts(TestDb.dataSource)

    /** Unique per call: the TestDb container is shared across every test class. */
    private fun freshUser(tag: String) = "ll-$tag-${System.nanoTime()}"

    private fun summaryOf(username: String) = accounts.list().single { it.username == username }

    @Test fun `a fresh account has never logged in`() {
        val user = freshUser("fresh")
        accounts.create(user, "hunter22")

        val summary = summaryOf(user)
        assertNull(summary.lastLoginAt, "an account that never logged in has no last-login stamp")
        assertEquals(0, summary.loginCount)
    }

    @Test fun `recordLogin stamps the time and counts the visit`() {
        val user = freshUser("once")
        accounts.create(user, "hunter22")

        accounts.recordLogin(user)

        val summary = summaryOf(user)
        assertNotNull(summary.lastLoginAt, "a recorded login must leave a timestamp")
        assertEquals(1, summary.loginCount)
    }

    @Test fun `a second login moves the stamp forward and increments the count`() {
        val user = freshUser("twice")
        accounts.create(user, "hunter22")

        accounts.recordLogin(user)
        val first = summaryOf(user).lastLoginAt
        // The two UPDATEs would otherwise land within the same microsecond-resolution instant
        // often enough to make "moved forward" flaky; this is about the column tracking the
        // LATEST login, not about clock precision.
        Thread.sleep(5)
        accounts.recordLogin(user)

        val summary = summaryOf(user)
        assertEquals(2, summary.loginCount)
        assertNotNull(first)
        assertTrue(
            // Parsed, not string-compared: an Instant whose fraction is exactly zero prints
            // without one ("…:29Z"), which sorts ABOVE "…:29.5Z" lexicographically.
            Instant.parse(summary.lastLoginAt!!) > Instant.parse(first),
            "the second login should move the stamp forward: $first -> ${summary.lastLoginAt}",
        )
    }

    @Test fun `recording a login for an unknown username changes nothing`() {
        val ghost = freshUser("ghost")
        accounts.recordLogin(ghost)
        assertTrue(accounts.list().none { it.username == ghost })
    }
}
