package er.server

import kotlin.test.Test
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/**
 * Per-username login throttling, driven by a fake clock so no test ever sleeps.
 *
 * Note there is deliberately no case-insensitivity test here: `accounts.username` is plain
 * `TEXT` and [Accounts.verify] looks it up with `WHERE username = ?`, which Postgres compares
 * case-sensitively — so "GEORG" is a *different account* than "georg", and spending its budget
 * could never help an attacker reach "georg". A case-folding throttle key would be a
 * normalisation the rest of the app does not do. See the PR body.
 */
class LoginThrottleTest {
    private var now = 0L

    private fun throttle() = LoginThrottle(limit = 3, windowMillis = 60_000, clock = { now })

    @Test fun `attempts under the limit are allowed`() {
        val t = throttle()
        repeat(3) { assertTrue(t.tryAcquire("georg")) }
    }

    @Test fun `the attempt past the limit is refused`() {
        val t = throttle()
        repeat(3) { t.tryAcquire("georg") }
        assertFalse(t.tryAcquire("georg"))
    }

    @Test fun `a different username has its own budget`() {
        val t = throttle()
        repeat(3) { t.tryAcquire("georg") }
        assertTrue(t.tryAcquire("opponent"))
    }

    @Test fun `the window slides so old attempts stop counting`() {
        val t = throttle()
        repeat(3) { t.tryAcquire("georg") }
        assertFalse(t.tryAcquire("georg"))
        now += 60_001
        assertTrue(t.tryAcquire("georg"))
    }

    @Test fun `a username whose attempts have all aged out stops occupying memory`() {
        val t = throttle()
        repeat(3) { t.tryAcquire("sprayed-$it") }
        now += 60_001
        t.tryAcquire("someone-else")
        // Pruning must evict the emptied deques, not just their contents — otherwise a
        // username-spraying attacker grows the map without bound, which is the memory
        // exhaustion vector this endpoint would otherwise hand them.
        assertTrue(t.trackedUsernames() <= 1, "aged-out usernames should be evicted, not retained")
    }
}
