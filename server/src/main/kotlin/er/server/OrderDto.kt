package er.server

import er.sim.BuildGarrison
import er.sim.MoveArmy
import er.sim.Order
import er.sim.ReinforceArmy
import er.sim.RecruitArmy
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import er.sim.DisbandArmy as SimDisbandArmy
import er.sim.DisbandGarrison as SimDisbandGarrison

/**
 * Wire shape of a single order, mirroring [er.sim.Order]'s six variants one-to-one but carrying
 * no `empireId` — that comes from the submitting session, never the client, so a player can't
 * forge orders for another empire. Discriminated on the JSON key `type` (kotlinx.serialization's
 * default polymorphism discriminator, so no extra config is needed on the `Json` instance used
 * to decode it).
 */
@Serializable
sealed class OrderDto {
    @Serializable
    @SerialName("move")
    data class Move(val armyId: Int, val path: List<Int>) : OrderDto()

    @Serializable
    @SerialName("recruit")
    data class Recruit(val strength: Int) : OrderDto()

    @Serializable
    @SerialName("reinforce")
    data class Reinforce(val armyId: Int, val amount: Int) : OrderDto()

    @Serializable
    @SerialName("garrison")
    data class Garrison(val hex: Int, val strength: Int) : OrderDto()

    @Serializable
    @SerialName("disband_army")
    data class DisbandArmy(val armyId: Int) : OrderDto()

    @Serializable
    @SerialName("disband_garrison")
    data class DisbandGarrison(val garrisonId: Int) : OrderDto()
}

/**
 * The single `Json` instance used everywhere an [OrderDto] list is decoded or encoded — the
 * `POST /orders` route (validation, against the exact bytes it's about to store) and
 * [ordersFromJson] (Task 20's scheduler, replaying a stored payload) must agree on lenience, or a
 * payload the route accepted could later fail to parse at execution time. `ignoreUnknownKeys`
 * is on so a stored payload survives forward-compatible client changes (e.g. an extra field a
 * newer client sends) without becoming unparseable server-side.
 */
val ordersJson = Json { ignoreUnknownKeys = true }

/** Attaches the submitting session's empire id to build the sim [Order] the pipeline consumes. */
fun OrderDto.toSim(empireId: Int): Order = when (this) {
    is OrderDto.Move -> MoveArmy(empireId, armyId, path)
    is OrderDto.Recruit -> RecruitArmy(empireId, strength)
    is OrderDto.Reinforce -> ReinforceArmy(empireId, armyId, amount)
    is OrderDto.Garrison -> BuildGarrison(empireId, hex, strength)
    is OrderDto.DisbandArmy -> SimDisbandArmy(empireId, armyId)
    is OrderDto.DisbandGarrison -> SimDisbandGarrison(empireId, garrisonId)
}

/**
 * Decodes a JSON array of [OrderDto] and stamps each with [empireId]. Shared by [OrderRoutes]'s
 * intake validation and Task 20's tick scheduler when it replays each empire's stored payload —
 * one mapping, two callers, so the DTO-to-sim rule can't drift between submission-time checks and
 * execution-time behavior.
 */
fun ordersFromJson(json: String, empireId: Int): List<Order> =
    ordersJson.decodeFromString<List<OrderDto>>(json).map { it.toSim(empireId) }

/** Inverse of decoding a DTO array; mainly useful for tests and any future re-serialization needs. */
fun ordersToJson(list: List<OrderDto>): String = ordersJson.encodeToString(list)
