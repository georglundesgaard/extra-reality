package er.server

import io.ktor.http.HttpStatusCode
import io.ktor.server.request.receive
import io.ktor.server.response.respond
import io.ktor.server.routing.Route
import io.ktor.server.routing.delete
import io.ktor.server.routing.post
import io.ktor.server.sessions.get
import io.ktor.server.sessions.sessions
import kotlinx.serialization.Serializable

@Serializable
data class PushKeys(val p256dh: String, val auth: String)

@Serializable
data class SubscribeRequest(val endpoint: String, val keys: PushKeys)

@Serializable
data class UnsubscribeRequest(val endpoint: String)

/**
 * `POST /push/subscription` (upsert) and `DELETE /push/subscription` (by endpoint), both behind
 * the session gate (round-6 Task 6). The routes exist whether or not VAPID is configured —
 * a device can subscribe before the operator sets keys, and starts receiving once they exist.
 */
fun Route.pushRoutes(subscriptions: PushSubscriptions, accounts: Accounts) {
    gated("/push/subscription", accounts) {
        post {
            val session = call.sessions.get<UserSession>()!!
            val req = call.receive<SubscribeRequest>()
            subscriptions.upsert(session.accountId, req.endpoint, req.keys.p256dh, req.keys.auth)
            call.respond(mapOf("ok" to true))
        }
        delete {
            val req = call.receive<UnsubscribeRequest>()
            subscriptions.delete(req.endpoint)
            call.respond(HttpStatusCode.NoContent)
        }
    }
}
