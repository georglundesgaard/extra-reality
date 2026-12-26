package er.server

import io.ktor.server.routing.Route
import io.ktor.server.websocket.DefaultWebSocketServerSession
import io.ktor.server.websocket.webSocket
import io.ktor.websocket.Frame
import kotlinx.coroutines.CancellationException
import org.slf4j.LoggerFactory
import java.util.concurrent.ConcurrentHashMap

/**
 * The "doorbell": every currently-open `/events` WS session, so [TickScheduler] can push a
 * `tick_completed` notification to connected clients the instant a tick commits, instead of
 * clients polling `/world/meta`. A [ConcurrentHashMap]-backed set rather than a plain
 * `MutableSet` — [register]/[deregister] run on whichever coroutine owns that session's
 * connection lifecycle, concurrently with [broadcast] iterating for a tick, and none of those
 * calls are serialized against each other.
 */
open class Events {
    private val logger = LoggerFactory.getLogger(Events::class.java)
    private val sessions = ConcurrentHashMap.newKeySet<DefaultWebSocketServerSession>()

    fun register(session: DefaultWebSocketServerSession) {
        sessions += session
    }

    fun deregister(session: DefaultWebSocketServerSession) {
        sessions -= session
    }

    /**
     * Sends [json] to every open session. A session whose send fails (already closed, network
     * blip) is dropped from the set rather than aborting the rest of the broadcast — one dead
     * connection must never keep the tick notification from reaching everyone else.
     *
     * [CancellationException] is rethrown rather than treated as "this session is dead": it means
     * *this* coroutine (the broadcaster, e.g. the tick loop) is being cancelled, not that the
     * target session failed — swallowing it here would break structured concurrency (the
     * cancellation would silently stop propagating) instead of just dropping a session.
     */
    // `open` for one reason (issue #935): a test can subclass to record what was announced. The
    // alternative was pulling `ktor-client-websockets` into the build to watch a single frame
    // arrive, which is a dependency the server does not otherwise need.
    open suspend fun broadcast(json: String) {
        for (session in sessions) {
            try {
                session.send(Frame.Text(json))
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                logger.warn("dropping dead /events session: {}", e.message)
                sessions -= session
            }
        }
    }
}

/**
 * `GET /events` (upgraded to a WebSocket): registers the connecting session with [events] for the
 * lifetime of the connection, deregistering on close or failure so [Events.broadcast] never keeps
 * trying a dead session. The client isn't expected to send anything meaningful back — the
 * `incoming` loop exists purely to suspend until the client disconnects (or the framework's
 * ping/pong timeout fires one), at which point the channel closes and the loop (and the route)
 * exits.
 */
fun Route.eventsRoutes(events: Events) {
    webSocket {
        events.register(this)
        try {
            for (frame in incoming) {
                // No client-to-server protocol; frames are drained and ignored.
            }
        } finally {
            events.deregister(this)
        }
    }
}
