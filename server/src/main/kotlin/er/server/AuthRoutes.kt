package er.server

import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.server.application.Application
import io.ktor.server.application.createRouteScopedPlugin
import io.ktor.server.application.ApplicationCall
import io.ktor.server.application.install
import io.ktor.server.plugins.ratelimit.RateLimitName
import io.ktor.server.plugins.ratelimit.rateLimit
import io.ktor.server.request.receive
import io.ktor.server.response.respond
import io.ktor.server.routing.Route
import io.ktor.server.routing.post
import io.ktor.server.routing.route
import io.ktor.server.sessions.Sessions
import io.ktor.server.sessions.SessionTransportTransformerEncrypt
import io.ktor.server.sessions.clear
import io.ktor.server.sessions.cookie
import io.ktor.server.sessions.get
import io.ktor.server.sessions.sessions
import io.ktor.server.sessions.serialization.KotlinxSessionSerializer
import io.ktor.server.sessions.set
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import java.security.MessageDigest

/**
 * What's kept in the signed+encrypted SESSION cookie: who's logged in — and nothing derived.
 * The cookie used to carry `empireId` minted at login, and every authenticated route believed
 * it while `ensureEmpireFor` re-linked the ACCOUNT on respawn — so a respawned player kept
 * driving their own corpse until a manual re-login (issue #386, six playtest sessions of a
 * spectator toolbar over a live empire). The empire is the account's; resolve it per request
 * with [currentEmpireId]. Pre-#386 cookies still carry the dropped field; the lenient
 * serializer in [installSessions] keeps them decoding, and the stale value is simply ignored.
 */
@Serializable
data class UserSession(val accountId: Int)

/** The account's CURRENT empire — the per-request resolution issue #386 exists for. Null when
 *  no session or the account holds no empire (both render as spectator/`me: null`). */
fun ApplicationCall.currentEmpireId(accounts: Accounts): Int? =
    sessions.get<UserSession>()?.let { accounts.byId(it.accountId)?.empireId }

@Serializable
private data class LoginRequest(val username: String, val password: String)

@Serializable
private data class LoginResponse(val accountId: Int, val empireId: Int?)

/**
 * Installs the Ktor `Sessions` plugin with a single cookie provider named `SESSION` carrying
 * [UserSession], encrypted and signed with keys derived from [AppConfig.sessionSecret].
 *
 * Keys: SHA-256(secret) truncated to its first 16 bytes for the AES-128 encryption key, and
 * the full SHA-256(secret + ":sign") digest (32 bytes) for the HMAC-SHA256 signing key — two
 * distinct keys from one secret without needing a separate KDF. The encryption key is
 * deliberately 16 bytes rather than the full 32-byte digest: `SessionTransportTransformerEncrypt`'s
 * default IV generator sizes the IV to the encryption key's length, but AES/CBC requires a
 * 16-byte IV regardless of key size, so a 24- or 32-byte key makes every request fail with
 * `InvalidAlgorithmParameterException`. 16 bytes keeps key size and IV size equal and correct.
 */
fun Application.installSessions(cfg: AppConfig) {
    val digest = MessageDigest.getInstance("SHA-256")
    val encryptionKey = digest.digest(cfg.sessionSecret.toByteArray(Charsets.UTF_8)).copyOf(16)
    val signKey = digest.digest("${cfg.sessionSecret}:sign".toByteArray(Charsets.UTF_8))

    install(Sessions) {
        cookie<UserSession>("SESSION") {
            // Lenient on unknown keys so pre-#386 cookies (which baked in `empireId`) keep
            // decoding after the field was dropped: the default strict Json rejects them, which
            // Ktor surfaces as "no session" — logging every live player out at deploy. The extra
            // field is dead weight, not input: the cookie is encrypted+signed with server-side
            // keys, so nothing a client controls gets ignored here.
            serializer = KotlinxSessionSerializer(Json { ignoreUnknownKeys = true })
            cookie.path = "/"
            cookie.httpOnly = true
            cookie.extensions["SameSite"] = "Lax"
            // Config-driven: off by default so local dev/tests over plain HTTP still get the
            // cookie set; the deploy task turns this on (er.cookie.secure / ER_COOKIE_SECURE)
            // once the server sits behind TLS, so the cookie is never sent over plain HTTP there.
            cookie.secure = cfg.cookieSecure
            transform(SessionTransportTransformerEncrypt(encryptionKey, signKey))
        }
    }
}

/** Configuration for [RequireSession]: the gate needs [Accounts] to reject disabled ones. */
class RequireSessionConfig {
    lateinit var accounts: Accounts
}

/** Route-scoped plugin: 401s any call under it that doesn't carry a valid [UserSession] — or
 *  whose account has been soft-deleted since the session was minted (round-6 Task 3): the
 *  `disabled` flag must end live sessions, not only future logins, or a deleted player keeps
 *  playing until their cookie expires. One indexed SELECT per gated call. */
private val RequireSession = createRouteScopedPlugin("RequireSession", ::RequireSessionConfig) {
    val accounts = pluginConfig.accounts
    onCall { call ->
        val session = call.sessions.get<UserSession>()
        if (session == null || accounts.isDisabled(session.accountId)) {
            call.respond(HttpStatusCode.Unauthorized)
        }
    }
}

/** Minimum length for a self-chosen password (launch spec §5). */
private const val MIN_PASSWORD_LENGTH = 8

@Serializable
data class ChangePasswordRequest(val current: String, val new: String)

@Serializable
private data class PasswordErrorResponse(val error: String)

/**
 * `POST /auth/password` (round-6 Task 5): a player rotates their own password by proving the
 * current one. Session-authed via the same [RequireSession] gate as the world routes — which
 * also means a soft-deleted account cannot rotate itself back in. The session survives the
 * change: nothing about the cookie is derived from the hash.
 *
 * Deliberately not throttled (unlike /auth/login's two-sided limit): the route is session-gated,
 * and each guess costs a full cost-12 bcrypt verify (~250ms serial), so a stolen session gets at
 * most ~4 guesses/second against exactly one account — accepted for launch rather than an
 * oversight. Revisit if sessions ever get long-lived refresh semantics.
 */
fun Route.passwordRoutes(accounts: Accounts) {
    route("/auth/password") {
        install(RequireSession) { this.accounts = accounts }
        post {
            val session = call.sessions.get<UserSession>()!!
            val req = call.receive<ChangePasswordRequest>()
            if (req.new.length < MIN_PASSWORD_LENGTH) {
                call.respond(
                    HttpStatusCode.UnprocessableEntity,
                    PasswordErrorResponse("new password must be at least $MIN_PASSWORD_LENGTH characters"),
                )
                return@post
            }
            val account = accounts.byId(session.accountId)
            // verify() re-proves the CURRENT password (and burns the same bcrypt time on any
            // mismatch); a stolen session alone must not be enough to take over the account.
            if (account == null || accounts.verify(account.username, req.current) == null) {
                call.respond(HttpStatusCode.Forbidden, PasswordErrorResponse("current password is wrong"))
                return@post
            }
            accounts.updatePassword(account.username, req.new)
            call.respond(mapOf("ok" to true))
        }
    }
}

/**
 * Groups routes under [path] behind [RequireSession] so every nested handler 401s without a
 * session, instead of each handler checking for one itself. Ktor merges route nodes with the
 * same selector, so later tasks can call `route("/world") { ... }` (or `/orders`) again to add
 * handlers and they'll inherit this gate automatically.
 */
fun Route.gated(path: String, accounts: Accounts, build: Route.() -> Unit): Route = route(path) {
    install(RequireSession) { this.accounts = accounts }
    build()
}

/**
 * [throttle] is the per-username half of the login rate limit; the per-IP half is the
 * `login-ip` [RateLimitName] registered in [module], which wraps the login route below.
 * `/auth/logout` deliberately stays outside that wrapper — it is session-bound and harmless.
 */
fun Route.authRoutes(accounts: Accounts, throttle: LoginThrottle = LoginThrottle()) {
    rateLimit(RateLimitName("login-ip")) {
        post("/auth/login") {
            val req = call.receive<LoginRequest>()

            // Before verify(), never after: consulting it afterwards would only deplete the
            // budget for usernames that exist, so a 429 would prove an account exists and undo
            // the timing-equalisation verify() does to prevent exactly that enumeration.
            if (!throttle.tryAcquire(req.username)) {
                call.response.headers.append(HttpHeaders.RetryAfter, "60")
                call.respond(HttpStatusCode.TooManyRequests)
                return@post
            }

            val account = accounts.verify(req.username, req.password)
            if (account == null) {
                call.respond(HttpStatusCode.Unauthorized)
                return@post
            }
            call.sessions.set(UserSession(account.id))
            // After the session is issued, never on the failed path above: the admin listing's
            // "has this friend shown up yet?" answer must count arrivals, not guesses.
            accounts.recordLogin(account.username)
            call.respond(LoginResponse(account.id, account.empireId))
        }
    }

    post("/auth/logout") {
        call.sessions.clear<UserSession>()
        call.respond(HttpStatusCode.OK)
    }
}
