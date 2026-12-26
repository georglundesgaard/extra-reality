package er.server

import io.ktor.http.HttpStatusCode
import io.ktor.server.response.respond
import io.ktor.server.routing.Route
import io.ktor.server.routing.get
import kotlinx.serialization.Serializable
import org.slf4j.LoggerFactory

@Serializable
data class BuildDto(val commit: String, val branch: String, val environment: String)

@Serializable
data class HealthDto(
    val tick: Long? = null,
    val lastTickAt: String? = null,
    val error: String? = null,
    /** What is running (#636) — unauthenticated on purpose: the watchdog and a bare curl are the
     *  readers that most need to know which commit they are looking at. Null on the error path,
     *  where the process cannot vouch for anything. */
    val build: BuildDto? = null,
)

fun BuildInfo.toDto(): BuildDto = BuildDto(commit = commit, branch = branch, environment = environment)

private val logger = LoggerFactory.getLogger("er.server.HealthRoutes")

/**
 * `GET /healthz` — unauthenticated, like the dashboard's (the naming precedent): 200 only when
 * the database answers a trivial query, 503 when it does not. The body carries the newest
 * committed tick and its timestamp so a human curl shows staleness at a glance.
 *
 * Deliberately does NOT fail on tick staleness alone (issue #236): a paused or slow-ticking
 * world is not an unhealthy process, and a healthcheck that restarted the container on every
 * stall would have turned #226's frozen half hour into a restart loop. Stall detection belongs
 * to the logs (#235's success line) and the client's own banner (#230); this check's job is
 * process-and-database liveness — which is precisely what the old `healthcheckPath: "/"` (the
 * static index, 200 with the DB dead) never measured.
 */
fun Route.healthRoutes(deps: ServerDeps) {
    get("/healthz") {
        val info = try {
            deps.repo.latestTickInfo()
        } catch (e: Exception) {
            logger.warn("healthz: database probe failed: {}", e.message)
            call.respond(HttpStatusCode.ServiceUnavailable, HealthDto(error = "db unreachable"))
            return@get
        }
        call.respond(
            HealthDto(
                tick = info?.first ?: deps.world.state.tick,
                lastTickAt = info?.second,
                build = deps.cfg.build.toDto(),
            )
        )
    }
}
