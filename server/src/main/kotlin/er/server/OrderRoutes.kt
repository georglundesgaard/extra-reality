package er.server

import er.sim.Army
import er.sim.Composition
import er.sim.Hexes
import er.sim.Terrain
import er.sim.Tuning
import er.sim.WorldState
import io.ktor.http.ContentType
import io.ktor.http.HttpStatusCode
import io.ktor.server.application.call
import io.ktor.server.request.receiveText
import io.ktor.server.response.respond
import io.ktor.server.response.respondText
import io.ktor.server.routing.Route
import io.ktor.server.routing.get
import io.ktor.server.routing.post
import io.ktor.server.sessions.get
import io.ktor.server.sessions.sessions
import kotlinx.serialization.Serializable

@Serializable
private data class ErrorResponse(val error: String)

@Serializable
data class OrderError(val index: Int, val reason: String)

@Serializable
private data class OrderErrorsResponse(val errors: List<OrderError>)

@Serializable
private data class QueuedResponse(val queuedForTick: Long)

/** Upper bound on a single order's `strength`/`amount`, or the total of its `counts`: keeps intake sane and, combined with the
 *  Long cost arithmetic below, forecloses any integer-overflow route to a free-cost order. */
private const val MAX_ORDER_STRENGTH = 1_000_000

/** Upper bound on `MoveArmy.path` length: an absurdly long path is never a legitimate order and
 *  would otherwise let a client force a large, pointless in-bounds/water scan per hex. */
private const val MAX_PATH_LENGTH = 10_000

/** Upper bound on the raw request body, in bytes: a legitimate submission (<= 200 orders, each
 *  with a small bounded path) never comes close to this; anything past it is rejected outright,
 *  before it's even handed to the JSON decoder. */
private const val MAX_PAYLOAD_BYTES = 262_144

/** Upper bound on the number of orders in one submission: caps the per-request cost of structural
 *  validation (and, downstream, of replaying the payload every tick) regardless of how small each
 *  individual order's fields are. */
private const val MAX_ORDER_COUNT = 200

/**
 * Whether any step of `path` — starting from the army's own hex — crosses a river with no bridge
 * (round-8 spec §3).
 *
 * Consecutive pairs, because a river is a property of the EDGE between two hexes and not of either
 * one: a path can be entirely dry land and still be uncrossable.
 */
private fun crossesUnbridgedRiver(s: WorldState, from: Int, path: List<Int>): Boolean {
    var current = from
    for (next in path) {
        if (Hexes.edgeBetween(s, current, next) == Hexes.EDGE_RIVER) return true
        current = next
    }
    return false
}

/** The first check of every order that names an army: it exists and is [empireId]'s. Then [problem] has its say. */
private inline fun withArmy(armyId: Int, empireId: Int, s: WorldState, problem: (Army) -> String?): String? {
    val army = s.armies.firstOrNull { it.id == armyId }
    return when {
        army == null -> "army $armyId not found"
        army.empireId != empireId -> "army $armyId not yours"
        else -> problem(army)
    }
}

/** Why an army standing on [from] cannot be sent along [path]: a move's, or a new detachment's. */
private fun pathProblem(path: List<Int>, from: Int, s: WorldState, t: Tuning): String? = when {
    path.size > MAX_PATH_LENGTH -> "path too long"
    path.any { it !in 0 until s.size } -> "move path leaves the map"
    path.any { s.terrain[it].toInt() == Terrain.WATER } -> "move path crosses water"
    // Round 7: ranges are walls. Refused here rather than left to MovementPass, which
    // would accept the order, walk the army to the foot of the mountain and park it there
    // for good — a plan that fails silently a tick later, which is exactly the shape #184
    // established the client must not ship. Water keeps its own sentence above because
    // "crosses water" is the truer thing to say about a coast.
    path.any { t.terrainMoveCost[s.terrain[it].toInt()] == -1 } ->
        "move path crosses impassable terrain"
    // Round 8: the same reasoning one line up, for the other wall. Checked LAST of the
    // terrain rules so water and mountains keep their own sentences — "crosses water" is
    // the truer thing to say about a coast, whatever the edge into it happens to hold.
    crossesUnbridgedRiver(s, from, path) ->
        "move path crosses a river without a bridge"
    else -> null
}

/** Why [counts] cannot be ordered. The total is summed in [Long]: three counts can wrap an [Int] into range. */
private fun countsProblem(counts: Map<String, Int>, outOfRange: String): String? {
    val units = countsById(counts) ?: return "unknown unit type"
    val total = units.sumOf { it.toLong() }
    return if (units.any { it < 0 } || total !in 1L..MAX_ORDER_STRENGTH) outOfRange else null
}

/** The same for an order that names its units by one [number] or by [counts], and by exactly one of them. */
private fun unitsProblem(number: Int?, counts: Map<String, Int>?, notOne: String, outOfRange: String): String? = when {
    (number == null) == (counts == null) -> notOne
    counts != null -> countsProblem(counts, outOfRange)
    number !in 1..MAX_ORDER_STRENGTH -> outOfRange
    else -> null
}

/** Why [army], as it stands, cannot give up [counts]: the sim's own two rules, in its order. */
private fun detachProblem(army: Army, counts: Map<String, Int>, t: Tuning): String? {
    val units = countsById(counts).orEmpty()
    // The sim's floor of one unit, whatever a host sets: see TickPipeline.applySplitArmy.
    val fewest = maxOf(1, t.splitMinUnits)
    return when {
        units.indices.any { units[it] > army.counts[it] } -> "split takes more than the army has"
        units.sum() < fewest || army.size - units.sum() < fewest -> "split leaves a half under $fewest units"
        else -> null
    }
}

/**
 * Why the realm's capital rules out an order that buys units: its hex is not the realm's, or there is no such realm.
 *
 * What is refused here the next tick would refuse too: orders are applied before any pass moves an army or changes an
 * owner, and no order does either. The limit is a submission judged while a tick is running: it is judged on the world
 * from before that tick, as by every check here, so a capital won back in that very tick still counts as lost.
 */
private fun capitalProblem(empireId: Int, s: WorldState): String? {
    val capital = s.empire(empireId)?.capitalHex
    return if (capital == null || capital !in 0 until s.size || s.owner[capital] != empireId) "capital not owned" else null
}

/**
 * Per-order structural/ownership check against the *current* world snapshot: does the referenced
 * army/garrison exist and belong to [empireId], is a move path in-bounds and dry land. This is
 * intentionally best-effort — [er.sim.TickPipeline] re-checks everything (and is authoritative)
 * at execution time, since the world can change between submission and the next tick.
 *
 * An order with two faults gets the reason the sim would have given: the checks are in its order. The one exception is
 * a recruit the realm cannot pay for, on a capital it does not own: refused here for the capital, and by the sim for the
 * price, because the treasury is judged last here, over the whole submission.
 *
 * [joined] holds the armies that an earlier order of the same submission adds units to. What such an
 * army will have when the sim reaches this order is the sim's to say, so a split of one is not held
 * to what the army has now.
 */
private fun validateStructural(
    dto: OrderDto,
    empireId: Int,
    s: WorldState,
    t: Tuning,
    joined: Set<Int>,
): String? = when (dto) {
    is OrderDto.Move -> withArmy(dto.armyId, empireId, s) { pathProblem(dto.path, it.hex, s, t) }
    is OrderDto.Recruit -> unitsProblem(
        dto.strength, dto.counts, "recruit needs strength or counts", "recruit strength out of range",
    ) ?: capitalProblem(empireId, s)
    is OrderDto.Reinforce -> withArmy(dto.armyId, empireId, s) { army ->
        val realm = s.empire(empireId)
        if (realm != null && army.hex != realm.capitalHex) {
            "army ${dto.armyId} not at capital"
        } else {
            capitalProblem(empireId, s)
                ?: unitsProblem(dto.amount, dto.counts, "reinforce needs amount or counts", "reinforce amount out of range")
        }
    }
    is OrderDto.Split -> withArmy(dto.armyId, empireId, s) { army ->
        countsProblem(dto.counts, "split counts out of range")
            ?: (if (dto.armyId in joined) null else detachProblem(army, dto.counts, t))
            ?: pathProblem(dto.path, army.hex, s, t)
    }
    is OrderDto.Merge -> withArmy(dto.armyId, empireId, s) { army ->
        withArmy(dto.intoArmyId, empireId, s) { into ->
            when {
                army === into -> "cannot merge an army with itself"
                army.hex != into.hex -> "armies not on the same hex"
                else -> null
            }
        }
    }
    is OrderDto.Garrison -> when {
        dto.hex !in 0 until s.size -> "garrison hex out of bounds"
        s.owner[dto.hex] != empireId -> "hex ${dto.hex} not yours"
        dto.strength !in 1..MAX_ORDER_STRENGTH -> "garrison strength out of range"
        else -> null
    }
    is OrderDto.DisbandArmy -> withArmy(dto.armyId, empireId, s) { null }
    is OrderDto.DisbandGarrison -> {
        val garrison = s.garrisons.firstOrNull { it.id == dto.garrisonId }
        when {
            garrison == null -> "garrison ${dto.garrisonId} not found"
            garrison.empireId != empireId -> "garrison ${dto.garrisonId} not yours"
            else -> null
        }
    }
}

/**
 * Treasury cost of one order, using the same rates the pipeline charges at
 * execution. Computed in [Long]: `strength * costPerStrength` as an [Int] multiplication can
 * wrap around to a negative (or small positive) value for a large-enough `strength`, which would
 * let an absurd recruit slip past the `cost > 0` accumulation below for free. [MAX_ORDER_STRENGTH]
 * already forecloses this at the per-field range check, but the arithmetic is kept overflow-safe
 * independently — the two are separate defenses, not a substitute for each other.
 */
private fun orderCost(dto: OrderDto, tuning: Tuning): Long = when (dto) {
    is OrderDto.Recruit -> unitsCost(dto.strength, dto.counts, tuning)
    is OrderDto.Reinforce -> unitsCost(dto.amount, dto.counts, tuning)
    is OrderDto.Garrison -> dto.strength.toLong() * tuning.garrisonCostPerStrength
    else -> 0L
}

private fun unitsCost(number: Int?, counts: Map<String, Int>?, tuning: Tuning): Long =
    unitsById(number, counts)?.let { Composition.cost(it.toIntArray(), tuning) } ?: 0L

/**
 * Validates a whole submission: per-order structural checks, plus a running-total treasury check
 * across all cost-bearing orders (recruit/reinforce/garrison) in submission order. An order is
 * only flagged for cost once the *cumulative* spend up to and including it would exceed the
 * empire's treasury — e.g. two recruits that individually fit but together overspend flag only
 * the second, matching "total cost across the whole submission" rather than a per-order cap.
 * Orders that already failed structurally are skipped for the cost check to avoid double-counting
 * the same index with an unrelated reason.
 */
private fun validateSubmission(
    dtos: List<OrderDto>,
    empireId: Int,
    s: WorldState,
    tuning: Tuning,
): List<OrderError> {
    val errors = mutableListOf<OrderError>()
    // Defence in depth for issue #381. The client disables the spend buttons for a fallen empire,
    // but a tab left open across an elimination has neither the new meta nor any reason to stop —
    // and elimination leaves the treasury untouched, so every cost check below passes. Refused
    // here, the player learns now; refused only by the tick, they learn a tick later, which is
    // the shape #186 exists to avoid. Same wording as TickPipeline's own rejection so the two
    // surfaces say one thing.
    //
    // MY elimination, not anyone's: gate on "some empire is eliminated" and every survivor loses
    // the ability to give orders the moment one player falls.
    if (s.empire(empireId)?.eliminated == true) {
        return dtos.indices.map { OrderError(it, "empire not found or eliminated") }
    }
    val treasury = (s.empire(empireId)?.treasury ?: 0).toLong()
    var runningCost = 0L
    val joined = mutableSetOf<Int>()
    dtos.forEachIndexed { index, dto ->
        val reason = validateStructural(dto, empireId, s, tuning, joined)
        if (dto is OrderDto.Reinforce) joined += dto.armyId
        if (dto is OrderDto.Merge) joined += dto.intoArmyId
        if (reason != null) {
            errors += OrderError(index, reason)
            return@forEachIndexed
        }
        val cost = orderCost(dto, tuning)
        if (cost > 0L) {
            runningCost += cost
            if (runningCost > treasury) {
                errors += OrderError(
                    index,
                    "insufficient treasury: cumulative cost $runningCost exceeds treasury $treasury",
                )
            }
        }
    }
    return errors
}

fun Route.orderRoutes(deps: ServerDeps) {
    post {
        val empireId = call.currentEmpireId(deps.accounts)
        if (empireId == null) {
            call.respond(HttpStatusCode.Forbidden, ErrorResponse("no empire"))
            return@post
        }

        val bodyText = call.receiveText()
        if (bodyText.toByteArray(Charsets.UTF_8).size > MAX_PAYLOAD_BYTES) {
            call.respond(
                HttpStatusCode.UnprocessableEntity,
                OrderErrorsResponse(listOf(OrderError(0, "payload too large"))),
            )
            return@post
        }

        // Counted in the text, before anything is decoded. This is the first defence; decodeOrders below is the second.
        if (nestingDeeperThan(bodyText, MAX_ORDER_NESTING)) {
            call.respond(
                HttpStatusCode.UnprocessableEntity,
                OrderErrorsResponse(listOf(OrderError(0, "malformed order payload"))),
            )
            return@post
        }

        val dtos = try {
            decodeOrders(bodyText)
        } catch (e: Exception) {
            // Deliberately not echoing e.message: deserializer exceptions can quote raw input
            // back, which is both unhelpful noise for a client and a way to leak internal
            // parser/type details it has no business seeing.
            call.respond(
                HttpStatusCode.UnprocessableEntity,
                OrderErrorsResponse(listOf(OrderError(0, "malformed order payload"))),
            )
            return@post
        }

        if (dtos.size > MAX_ORDER_COUNT) {
            call.respond(
                HttpStatusCode.UnprocessableEntity,
                OrderErrorsResponse(listOf(OrderError(0, "too many orders"))),
            )
            return@post
        }

        val state = deps.world.state
        val errors = validateSubmission(dtos, empireId, state, deps.cfg.tuning)
        if (errors.isNotEmpty()) {
            call.respond(HttpStatusCode.UnprocessableEntity, OrderErrorsResponse(errors))
            return@post
        }

        // The list that was judged, not the text it was read from: what the intake judged is what the tick runs.
        deps.repo.replaceOrders(empireId, ordersToJson(dtos), state.tick)
        call.respond(QueuedResponse(state.tick + 1))
    }

    get {
        val empireId = call.currentEmpireId(deps.accounts)
        if (empireId == null) {
            call.respond(HttpStatusCode.Forbidden, ErrorResponse("no empire"))
            return@get
        }
        call.respondText(deps.repo.pendingOrderFor(empireId) ?: "[]", ContentType.Application.Json)
    }
}
