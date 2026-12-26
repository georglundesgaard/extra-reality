package er.server

import io.ktor.serialization.kotlinx.json.json
import io.ktor.server.application.Application
import io.ktor.server.application.install
import io.ktor.server.plugins.contentnegotiation.ContentNegotiation
import io.ktor.server.plugins.forwardedheaders.XForwardedHeaders
import io.ktor.server.plugins.origin
import io.ktor.server.plugins.ratelimit.RateLimit
import io.ktor.server.plugins.ratelimit.RateLimitName
import io.ktor.server.routing.routing
import kotlin.time.Duration.Companion.seconds
import io.ktor.server.websocket.WebSockets
import javax.sql.DataSource

/**
 * Everything [module] needs to wire up the application. Constructed once at startup (and by
 * `testDeps()` in tests) with the pieces that exist as of Task 20: config, datasource, accounts,
 * the in-RAM world holder, the world repository, and the tick-event WS doorbell. This stays a
 * plain `class` (not `data class`) so new fields can be appended without breaking existing
 * construction call sites.
 */
class ServerDeps(
    val cfg: AppConfig,
    val ds: DataSource,
    val accounts: Accounts,
    val world: WorldHolder,
    val repo: WorldRepo,
    val events: Events,
    /** THE world mutex (round 6): every tick and every admin world mutation runs under it, so an
     *  admin mutation can never interleave with a tick. Enqueue = suspend on the lock; drain =
     *  lock release. Owned here so TickScheduler and adminRoutes share one instance. */
    val worldMutex: kotlinx.coroutines.sync.Mutex = kotlinx.coroutines.sync.Mutex(),
)

/** Per-IP login attempts allowed per minute. Paired with [LoginThrottle]'s per-username budget;
 *  higher than that one because a household or office shares an address. */
private const val LOGIN_ATTEMPTS_PER_IP_PER_MINUTE = 10

fun Application.module(deps: ServerDeps) {
    install(ContentNegotiation) { json() }
    // Behind Railway/Caddy, `origin.remoteHost` is the PROXY, so without this every request
    // shares one bucket and the per-IP limit becomes a global one that locks out the whole
    // friend group at once. useLastProxy() is the load-bearing detail: the default trusts the
    // FIRST X-Forwarded-For entry, which the client supplies, so an attacker sending a random
    // value per request would get a fresh bucket every time. The last entry is the peer the
    // nearest trusted proxy actually saw, which the client cannot forge.
    install(XForwardedHeaders) { useLastProxy() }
    install(RateLimit) {
        register(RateLimitName("login-ip")) {
            rateLimiter(limit = LOGIN_ATTEMPTS_PER_IP_PER_MINUTE, refillPeriod = 60.seconds)
            requestKey { call -> call.request.origin.remoteHost }
        }
    }
    installSessions(deps.cfg)
    install(WebSockets)

    routing {
        // Before the auth gates on purpose, same rule as the dashboard's: platform probes send
        // no session, and a healthcheck behind auth reads as forever-unhealthy to Railway.
        healthRoutes(deps)

        // Fail closed: no admin token, no admin surface — the routes are not mounted, so every
        // /admin path 404s exactly like any unknown path (see AdminRoutes.kt).
        if (deps.cfg.adminToken.isNotEmpty()) adminRoutes(deps)
        authRoutes(deps.accounts)
        passwordRoutes(deps.accounts)

        gated("/world", deps.accounts) {
            worldRoutes(deps)
        }
        gated("/orders", deps.accounts) {
            orderRoutes(deps)
        }
        gated("/me", deps.accounts) {
            respawnRoutes(deps)
        }
        pushRoutes(PushSubscriptions(deps.ds), deps.accounts)
        gated("/events", deps.accounts) {
            eventsRoutes(deps.events)
        }
    }
}
