package er.server

import er.sim.Snapshot
import er.sim.TickReport
import io.ktor.http.HttpStatusCode
import io.ktor.server.application.ApplicationCall
import io.ktor.server.request.receive
import io.ktor.server.response.respond
import io.ktor.server.routing.Route
import io.ktor.server.routing.delete
import io.ktor.server.routing.get
import io.ktor.server.routing.patch
import io.ktor.server.routing.post
import io.ktor.server.routing.route
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.Serializable
import org.slf4j.LoggerFactory
import java.security.MessageDigest
import java.time.Instant

private val logger = LoggerFactory.getLogger("er.server.AdminRoutes")

@Serializable
data class AdminStatusDto(
    val tick: Long,
    val nextTickAt: String,
    val accountCount: Int?,
    val dbReachable: Boolean,
)

/** First 8 hex chars of SHA-256 — enough to tell tokens apart in an audit line without ever
 *  writing the token itself anywhere near a log. */
internal fun tokenId(token: String): String =
    MessageDigest.getInstance("SHA-256").digest(token.toByteArray())
        .joinToString("") { "%02x".format(it) }.take(8)

/**
 * The bearer-gated admin surface (round-6 Task 2). NOT MOUNTED AT ALL when `adminToken` is
 * empty (see App.kt) — fail closed: a tokenless deployment has no admin routes to probe, and
 * every /admin path 404s like any unknown path.
 *
 * Every call — authorized or not — writes one audit INFO line:
 * `admin <method> <path> by token#<first-8-of-sha256> -> <status>` (the hash is of the
 * PRESENTED token, `token#none` when absent, so a probing wrong token is distinguishable from a
 * missing one across log lines without ever logging a secret).
 *
 * World mutations added by later tasks run as `deps.worldMutex.withLock { mutate copy; publish }`
 * — the same mutex the tick holds, so an admin mutation can never interleave with a tick.
 */
@Serializable
data class AdminAccountDto(
    val username: String,
    val empireId: Int?,
    val alive: Boolean,
    val disabled: Boolean,
    val createdAt: String,
    val lastLoginAt: String?,
    val loginCount: Int,
)

@Serializable
data class AdminCreateAccountRequest(val username: String, val password: String, val empireName: String)

@Serializable
data class AdminPatchAccountRequest(
    val password: String? = null,
    val empireName: String? = null,
    val disabled: Boolean? = null,
)

@Serializable
data class AdminResultDto(val ok: Boolean, val detail: String? = null)

@Serializable
data class WorldOpRequest(val confirm: String, val backupTaken: Boolean = false, val seed: Long? = null)

fun Route.adminRoutes(deps: ServerDeps) {
    route("/admin") {
        accountAdminRoutes(deps)
        worldOpsRoutes(deps)
        get("/status") {
            audited(call, deps) {
                val (accountCount, dbReachable) = try {
                    deps.accounts.count() to true
                } catch (e: Exception) {
                    logger.warn("admin status: database probe failed: {}", e.message)
                    null to false
                }
                call.respond(
                    AdminStatusDto(
                        tick = deps.world.state.tick,
                        nextTickAt = TickTiming.nextTickAt(Instant.now(), deps.cfg.tickMinutes).toString(),
                        accountCount = accountCount,
                        dbReachable = dbReachable,
                    )
                )
            }
        }
    }
}

/**
 * Bearer check + audit line around one admin handler. A helper rather than a pipeline
 * interceptor so each route added by tasks 3/4/6 states its gating visibly at the call site,
 * and the audit line can carry the final status in every path.
 */
internal suspend fun audited(call: ApplicationCall, deps: ServerDeps, handler: suspend () -> Unit) {
    val presented = call.request.headers["Authorization"]?.removePrefix("Bearer ")?.takeIf {
        it != call.request.headers["Authorization"] // only when the prefix was actually there
    }
    val id = presented?.let(::tokenId) ?: "none"
    val authorized = presented != null &&
        MessageDigest.isEqual(presented.toByteArray(), deps.cfg.adminToken.toByteArray())

    if (!authorized) {
        call.respond(HttpStatusCode.Unauthorized, mapOf("error" to "admin token required"))
        logger.info("admin {} {} by token#{} -> {}", call.request.local.method.value, call.request.local.uri, id, 401)
        return
    }
    // try/finally, not a straight-line call: an admin action that half-succeeded and then threw
    // is precisely the call the audit trail must keep (review on PR #253) — without this, a
    // throwing mutating handler from tasks 3/4/6 would vanish from the log entirely.
    var status = 0
    try {
        handler()
        status = call.response.status()?.value ?: 200
    } catch (e: Throwable) {
        status = call.response.status()?.value ?: 500
        throw e
    } finally {
        logger.info("admin {} {} by token#{} -> {}", call.request.local.method.value, call.request.local.uri, id, status)
    }
}

/**
 * Account CRUD (round-6 Task 3). Listing never carries hashes — [AccountSummary] does not have
 * the column, so a serializer cannot leak it. Every world mutation (spawn on create, empire
 * rename) runs the Task-2 contract: `worldMutex.withLock { mutate a copy; persist; publish }`,
 * so it can never interleave with a tick — and unlike the create-account CLI, the running
 * server sees the change immediately because the holder itself is republished.
 */
private fun Route.accountAdminRoutes(deps: ServerDeps) {
    get("/accounts") {
        audited(call, deps) {
            val alive = deps.world.state.empires.filter { !it.eliminated }.map { it.id }.toSet()
            call.respond(deps.accounts.list().map {
                AdminAccountDto(
                    username = it.username,
                    empireId = it.empireId,
                    alive = it.empireId in alive,
                    disabled = it.disabled,
                    createdAt = it.createdAt,
                    lastLoginAt = it.lastLoginAt,
                    loginCount = it.loginCount,
                )
            })
        }
    }

    post("/accounts") {
        audited(call, deps) {
            val req = call.receive<AdminCreateAccountRequest>()
            // The mechanics live in provisionEmpire (issue #543) so this route and /me/respawn
            // cannot drift; only the wording of each outcome belongs to the admin audience.
            when (val outcome = provisionEmpire(deps, req.username, req.password, req.empireName)) {
                is Provisioned.AlreadyActive -> call.respond(
                    HttpStatusCode.Conflict,
                    AdminResultDto(false, "username has an active empire: ${outcome.empireName}"),
                )
                is Provisioned.Failed -> call.respond(
                    HttpStatusCode.Conflict,
                    AdminResultDto(false, "spawn failed: ${outcome.message}"),
                )
                is Provisioned.Spawned -> call.respond(
                    AdminResultDto(true, "spawned empire #${outcome.empireId}"),
                )
            }
        }
    }

    patch("/accounts/{username}") {
        audited(call, deps) {
            val username = call.parameters["username"]!!
            val req = call.receive<AdminPatchAccountRequest>()

            if (req.password != null && !deps.accounts.updatePassword(username, req.password)) {
                call.respond(HttpStatusCode.NotFound, AdminResultDto(false, "no such account"))
                return@audited
            }
            if (req.disabled != null && !deps.accounts.setDisabled(username, req.disabled)) {
                call.respond(HttpStatusCode.NotFound, AdminResultDto(false, "no such account"))
                return@audited
            }
            if (req.empireName != null) {
                val empireId = deps.accounts.byUsername(username)?.empireId
                if (empireId == null) {
                    call.respond(HttpStatusCode.NotFound, AdminResultDto(false, "no empire linked to that account"))
                    return@audited
                }
                deps.worldMutex.withLock {
                    val copy = Snapshot.decode(Snapshot.encode(deps.world.state))
                    val empire = copy.empire(empireId)
                    if (empire == null) {
                        call.respond(HttpStatusCode.NotFound, AdminResultDto(false, "empire #$empireId not in the world"))
                        return@withLock
                    }
                    empire.name = req.empireName
                    copy.tick += 1
                    val report = TickReport(copy.tick - 1)
                    // A rename produces no news of its own — no placement, no board change a
                    // report could carry — so this row keeps #255's carry-forward: an empty
                    // report here really would replace the last tick's story with a quiet tick.
                    // The create path stopped needing it at #935, where the synthetic tick gained
                    // something to say; this one still has nothing.
                    val reportJson = deps.repo.latestReport() ?: tickCompletedJson(copy.tick, report)
                    deps.repo.saveTick(copy, report, reportJson, emptyList())
                    deps.world.state = copy
                }
            }
            if (call.response.status() == null) call.respond(AdminResultDto(true))
        }
    }

    delete("/accounts/{username}") {
        audited(call, deps) {
            val username = call.parameters["username"]!!
            if (deps.accounts.setDisabled(username, true)) {
                call.respond(AdminResultDto(true, "disabled"))
            } else {
                call.respond(HttpStatusCode.NotFound, AdminResultDto(false, "no such account"))
            }
        }
    }
}

/**
 * The destructive world operations (round-6 Task 4). Both demand the full confirmation
 * contract — `confirm` must equal the current world seed (typed, not clicked), and
 * `backupTaken: true` (the server cannot verify a backup, but it can refuse to pretend one
 * wasn't needed) — and both run the Task-2 mutex contract with tick numbering continuing
 * monotonically (ruling 1b), persisted with the pending-order wipe in one transaction.
 * Connected clients converge on the next real tick: its number arrives 2 ahead of what they
 * saw, and the gapped-tick path already does a full refetch.
 */
private fun Route.worldOpsRoutes(deps: ServerDeps) {
    suspend fun ApplicationCall.validateWorldOp(): WorldOpRequest? {
        val req = receive<WorldOpRequest>()
        if (req.confirm != deps.world.state.seed.toString()) {
            respond(HttpStatusCode.BadRequest, AdminResultDto(false, "confirm must be the current world seed"))
            return null
        }
        if (!req.backupTaken) {
            respond(HttpStatusCode.BadRequest, AdminResultDto(false, "refusing without backupTaken: true — take a backup first"))
            return null
        }
        return req
    }

    /** The empires a live account plays — the only ones a world op revives (issue #987). */
    fun playedEmpires(deps: ServerDeps): Set<Int> =
        deps.accounts.list().filter { !it.disabled }.mapNotNull { it.empireId }.toSet()

    post("/world/restart") {
        audited(call, deps) {
            val req = call.validateWorldOp() ?: return@audited
            deps.worldMutex.withLock {
                val old = deps.world.state
                val report = TickReport(old.tick)
                val fresh = WorldOps.restart(old, deps.cfg.tuning, report, revive = playedEmpires(deps))
                fresh.tick = old.tick + 1
                // Marked (issue #951): the Log says the world restarted, and history stops here.
                deps.repo.saveTickWipingPending(fresh, report, tickCompletedJson(fresh.tick, report, reset = "restart"))
                deps.world.state = fresh
                call.respond(AdminResultDto(true, "world restarted at tick ${fresh.tick}"))
            }
        }
    }

    post("/world/regenerate") {
        audited(call, deps) {
            val req = call.validateWorldOp() ?: return@audited
            if (req.seed == null) {
                call.respond(HttpStatusCode.BadRequest, AdminResultDto(false, "regenerate requires a seed"))
                return@audited
            }
            deps.worldMutex.withLock {
                val old = deps.world.state
                val report = TickReport(old.tick)
                // The placement rule refuses rather than strand an empire on a landmass no one
                // can reach (issue #488) — a seed this world's empires do not fit is the
                // operator's problem to solve by picking another, so it answers like the other
                // "cannot do that" cases here (409 + why) rather than as a server fault. Nothing
                // is saved on this path: `regenerate` builds the fresh state in full before the
                // first write, so the old world is still the live one.
                val fresh = try {
                    WorldOps.regenerate(old, deps.cfg.tuning, req.seed, report, revive = playedEmpires(deps))
                } catch (e: IllegalStateException) {
                    call.respond(
                        HttpStatusCode.Conflict,
                        AdminResultDto(false, "regenerate failed: ${e.message} — the old world is untouched"),
                    )
                    return@withLock
                }
                fresh.tick = old.tick + 1
                // Marked (issue #951): the Log says the world was regenerated, and history stops here.
                deps.repo.saveTickWipingPending(fresh, report, tickCompletedJson(fresh.tick, report, reset = "regenerate"))
                deps.world.state = fresh
                call.respond(AdminResultDto(true, "world regenerated from seed ${req.seed} at tick ${fresh.tick}"))
            }
        }
    }
}
