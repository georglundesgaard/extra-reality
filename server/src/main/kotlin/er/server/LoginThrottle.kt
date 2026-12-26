package er.server

/**
 * Per-username sliding-window throttle for `POST /auth/login`, the second of the endpoint's two
 * rate-limit keys (the first, per-IP, is Ktor's `RateLimit` plugin — see `App.kt`).
 *
 * Why this is hand-rolled rather than a second `RateLimit` registration: a plugin `requestKey`
 * cannot read the username, because it lives in the JSON body and calling `call.receive()` there
 * consumes the body stream so the handler's own `receive()` fails. Working around that needs the
 * `DoubleReceive` plugin, which changes body-caching behaviour across the whole app to avoid
 * writing a few lines. This class is the smaller change and is unit-testable without a server.
 *
 * Why both keys rather than either alone: the per-IP limit depends on `XForwardedHeaders` being
 * configured with `useLastProxy()`, and if that is ever misconfigured behind a new proxy the
 * per-IP bucket silently becomes either global (locking everyone out) or client-controlled
 * (locking no one out). This one keys on something the client cannot forge into a fresh bucket.
 *
 * Usernames are compared exactly, not case-folded: `accounts.username` is plain `TEXT` looked up
 * with `WHERE username = ?`, so Postgres already treats "GEORG" and "georg" as different
 * accounts and spending one's budget cannot help an attacker reach the other.
 *
 * Thread-safe: Netty serves requests on multiple threads, so every access to the map is inside
 * one `synchronized` block. The critical section is a few array operations on a short deque.
 */
class LoginThrottle(
    private val limit: Int = 5,
    private val windowMillis: Long = 60_000,
    private val clock: () -> Long = System::currentTimeMillis,
) {
    private val attempts = HashMap<String, ArrayDeque<Long>>()

    /** When the whole map was last swept for aged-out usernames. See [tryAcquire]. Seeded from
     *  the clock rather than a sentinel: `now - Long.MIN_VALUE` overflows to a negative, so a
     *  sentinel would make the sweep condition permanently false and silently disable eviction. */
    private var lastSweep = clock()

    /**
     * Records an attempt for [username] and reports whether it is allowed: `false` once the
     * username has already used its budget inside the current window.
     *
     * Callers must consult this BEFORE verifying the password, so the budget depletes for
     * unknown usernames too. Consulting it afterwards would make a `429` mean "this account
     * exists", undoing the timing-equalisation [Accounts.verify] does to avoid exactly that.
     */
    fun tryAcquire(username: String): Boolean = synchronized(attempts) {
        val now = clock()
        val cutoff = now - windowMillis

        // A username's entry becomes garbage once its last attempt ages out, and nothing will
        // ever touch it again to notice — so pruning the current username's deque alone would
        // still let a username-spraying attacker grow this map without bound. Sweep the whole
        // map at most once per window instead: O(n) that rarely runs, and it bounds the map to
        // usernames seen within roughly the last two windows.
        if (now - lastSweep >= windowMillis) {
            attempts.entries.removeAll { (_, d) -> prune(d, cutoff); d.isEmpty() }
            lastSweep = now
        }

        val deque = attempts.getOrPut(username) { ArrayDeque() }
        prune(deque, cutoff)

        if (deque.size >= limit) {
            // Leave the (non-empty) deque in place: it is still inside the window, and its
            // oldest entry is what will let this username back in.
            return@synchronized false
        }
        deque.addLast(now)
        true
    }

    /** Drops timestamps at or before [cutoff]; the deque is ordered oldest-first by construction. */
    private fun prune(deque: ArrayDeque<Long>, cutoff: Long) {
        while (deque.isNotEmpty() && deque.first() <= cutoff) deque.removeFirst()
    }

    /**
     * How many usernames are currently being tracked. A pure read: it deliberately does NOT
     * prune, so the eviction test measures what [tryAcquire] actually does in production rather
     * than something the accessor did on its way past.
     */
    fun trackedUsernames(): Int = synchronized(attempts) { attempts.size }
}
