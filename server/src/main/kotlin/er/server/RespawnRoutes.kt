package er.server

import io.ktor.http.HttpStatusCode
import io.ktor.server.application.call
import io.ktor.server.response.respond
import io.ktor.server.routing.Route
import io.ktor.server.routing.post
import io.ktor.server.sessions.get
import io.ktor.server.sessions.sessions
import kotlinx.serialization.Serializable

@Serializable
data class RespawnResponse(val empireId: Int)

/** `{"error": "..."}` — the same envelope /orders uses for its refusals, so the client renders
 *  a respawn refusal through the path it already has for order errors. Its own copy because
 *  OrderRoutes' is file-private. */
@Serializable
private data class RespawnErrorResponse(val error: String)

/**
 * `POST /me/respawn` (issue #543) — the player-facing half of a mechanic the founding spec
 * already promised: an eliminated empire "may respawn as a new small empire elsewhere". Until
 * now it existed only behind the admin bearer, so a friend who fell had to message Georg to keep
 * playing, and elimination read as "spectator of nothing" (#363).
 *
 * Session-authenticated, mounted under the same [gated] wrapper as /world and /orders, so an
 * unauthenticated call 401s exactly like they do.
 *
 * No request body: the empire keeps its EXISTING name. The spec's "new small empire" is about
 * size and place, not identity, and the scoreboard and the tick story both reference names — a
 * respawn that renamed you would break the reader's thread through the war.
 *
 * The guard is `eliminated` and nothing else, which is also why no rate limit is needed: a living
 * empire cannot respawn, so there is no call to throttle. Keeping the guard that narrow is
 * deliberate — it is what keeps "concede then start again" a separate design question (#300)
 * rather than something this route quietly grants.
 */
fun Route.respawnRoutes(deps: ServerDeps) {
    post("/respawn") {
        val session = call.sessions.get<UserSession>()!!
        val account = deps.accounts.byId(session.accountId)
        if (account == null) {
            call.respond(HttpStatusCode.Forbidden, RespawnErrorResponse("no account"))
            return@post
        }

        // An account with no empire at all — the dangling case ensureEmpireFor already tolerates
        // — is allowed through: there is nothing there to protect.
        val current = account.empireId?.let { deps.world.state.empire(it) }
        if (current != null && !current.eliminated) {
            call.respond(HttpStatusCode.Conflict, RespawnErrorResponse("your empire has not fallen"))
            return@post
        }

        // The password is only ever used to CREATE an account that does not exist yet; this one
        // does, so ensureEmpireFor never reads it and the respawn cannot change what the player
        // logs in with. Passing a placeholder keeps that fact local instead of widening the
        // shared signature for a case it does not have.
        val name = current?.name ?: account.username
        when (val outcome = provisionEmpire(deps, account.username, RESPAWN_UNUSED_PASSWORD, name)) {
            is Provisioned.Spawned -> call.respond(RespawnResponse(outcome.empireId))
            // Unreachable behind the guard above, but a real outcome of the shared function:
            // answered honestly rather than swallowed into a success.
            is Provisioned.AlreadyActive -> call.respond(
                HttpStatusCode.Conflict,
                RespawnErrorResponse("your empire has not fallen"),
            )
            is Provisioned.Failed -> call.respond(
                HttpStatusCode.Conflict,
                RespawnErrorResponse(outcome.message ?: "could not place a new empire"),
            )
        }
    }
}

/** Never stored: the account always exists on this path, so ensureEmpireFor does not read it. */
private const val RESPAWN_UNUSED_PASSWORD = ""
