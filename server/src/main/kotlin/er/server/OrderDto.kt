package er.server

import er.sim.BuildGarrison
import er.sim.MergeArmies
import er.sim.MoveArmy
import er.sim.Order
import er.sim.ReinforceArmy
import er.sim.RecruitArmy
import er.sim.SplitArmy
import er.sim.UnitTypes
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import er.sim.DisbandArmy as SimDisbandArmy
import er.sim.DisbandGarrison as SimDisbandGarrison

/**
 * Wire shape of a single order, mirroring [er.sim.Order]'s eight variants one-to-one but carrying
 * no `empireId` — that comes from the submitting session, never the client, so a player can't
 * forge orders for another empire. Discriminated on the JSON key `type` (kotlinx.serialization's
 * default polymorphism discriminator, so no extra config is needed on the `Json` instance used
 * to decode it).
 *
 * A composition on the wire is an object keyed by unit type name; in an order, a type left out is
 * zero. A recruit and a reinforce name either that or one number, never both: the number is that
 * many infantry, which is all an order could say before unit types and all the frozen web client
 * can say now.
 */
@Serializable
sealed class OrderDto {
    @Serializable
    @SerialName("move")
    data class Move(val armyId: Int, val path: List<Int>) : OrderDto()

    @Serializable
    @SerialName("recruit")
    data class Recruit(val strength: Int? = null, val counts: Map<String, Int>? = null) : OrderDto()

    @Serializable
    @SerialName("reinforce")
    data class Reinforce(val armyId: Int, val amount: Int? = null, val counts: Map<String, Int>? = null) : OrderDto()

    @Serializable
    @SerialName("split")
    data class Split(val armyId: Int, val counts: Map<String, Int>, val path: List<Int> = emptyList()) : OrderDto()

    @Serializable
    @SerialName("merge")
    data class Merge(val armyId: Int, val intoArmyId: Int) : OrderDto()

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
 * The single `Json` instance used everywhere an [OrderDto] list is decoded or encoded, the decoding
 * always through [decodeOrders]. The `POST /orders` route decodes a body, judges the list, and
 * stores that list encoded again by [ordersToJson]; [ordersFromJson] (Task 20's scheduler) decodes
 * the stored payload.
 * `ignoreUnknownKeys` is on so a body survives forward-compatible client changes (e.g. an extra
 * field a newer client sends): the key is skipped and never stored. A row an older build stored as
 * the text that was sent may still hold such a key, and must still run.
 *
 * Defaults are not encoded, so an order comes back from `GET /orders` without the keys it was sent
 * without: one sent with `strength` alone has no `counts`, and the other way round.
 */
val ordersJson = Json { ignoreUnknownKeys = true }

/**
 * How deep the arrays and objects of a submission may nest. An order is three levels deep: the list, the order, its
 * `counts` or `path`. The rest is room for the structure of a key the server does not know and skips.
 *
 * The intake and the tick both hold to it, before either decodes.
 */
const val MAX_ORDER_NESTING = 32

/**
 * Whether the arrays and objects in [json] nest more than [limit] deep: one pass over the text, without recursion, that
 * stops at the first bracket past the limit. Brackets inside a string are text and do not count.
 *
 * A `]` closes a level only when what follows it, after whitespace, cannot begin a value: a comma, a closing bracket, a
 * colon or the end of the text. In JSON that is every `]`. In text that is not JSON the decoder reads an array with a
 * value directly after it as still open, and the count follows the decoder, so as not to measure less than it reads.
 *
 * It measures and does not judge: whether the text is JSON at all stays the decoder's to say. A close with nothing open
 * closes nothing, so it cannot make up for an opening that comes after it.
 */
fun nestingDeeperThan(json: String, limit: Int): Boolean {
    var depth = 0
    var inString = false
    var i = 0
    while (i < json.length) {
        val c = json[i]
        when {
            inString -> when (c) {
                '\\' -> i++ // the escaped character, a quote among them, does not end the string
                '"' -> inString = false
            }
            c == '"' -> inString = true
            c == '[' || c == '{' -> if (++depth > limit) return true
            c == '}' || (c == ']' && closesArray(json, i)) -> if (depth > 0) depth--
        }
        i++
    }
    return false
}

/**
 * Whether the `]` at [at] closes its level, as [nestingDeeperThan] counts. It reads no further than the first character
 * that is not whitespace, so no stretch of the text is looked at for more than one `]`.
 */
private fun closesArray(json: String, at: Int): Boolean {
    var next = at + 1
    while (next < json.length && json[next] in " \t\n\r") next++
    return next == json.length || json[next] in ",]}:"
}

/**
 * The one place order text is decoded, for the intake's body and the tick's stored row alike.
 *
 * [nestingDeeperThan] is the first defence against text too deep for the decoder, and this is the second, which does not
 * rest on it: an overflow of the decoder's stack becomes the [SerializationException] that both callers already treat as
 * text they cannot read.
 */
fun decodeOrders(json: String): List<OrderDto> = try {
    ordersJson.decodeFromString<List<OrderDto>>(json)
} catch (e: StackOverflowError) {
    throw SerializationException("order text nests deeper than the decoder reads")
}

/** Counts by unit type id as the wire says them: by name, every type present. */
fun countsByName(counts: List<Int>): Map<String, Int> = UnitTypes.NAMES.zip(counts).toMap()

/** The inverse of [countsByName], a type left out being zero; null when a key names no unit type. */
fun countsById(counts: Map<String, Int>): List<Int>? =
    if (UnitTypes.NAMES.containsAll(counts.keys)) UnitTypes.NAMES.map { counts[it] ?: 0 } else null

/**
 * The units a recruit or a reinforce asks for, by type id, from its one [number] or its [counts];
 * null when it carries both or neither, or names an unknown type.
 */
fun unitsById(number: Int?, counts: Map<String, Int>?): List<Int>? = when {
    (number == null) == (counts == null) -> null
    number != null -> UnitTypes.counts(infantry = number).toList()
    else -> countsById(counts.orEmpty())
}

/** Counts the sim rejects, for a stored order whose own cannot be read. */
private val NO_UNITS = emptyList<Int>()

/**
 * Attaches the submitting session's empire id to build the sim [Order] the pipeline consumes.
 *
 * Never throws: this runs inside the tick, over whatever is stored. A shape intake would have
 * refused becomes an order the sim rejects, with a reason in the player's report.
 */
fun OrderDto.toSim(empireId: Int): Order = when (this) {
    is OrderDto.Move -> MoveArmy(empireId, armyId, path)
    is OrderDto.Recruit -> RecruitArmy(empireId, unitsById(strength, counts) ?: NO_UNITS)
    is OrderDto.Reinforce -> ReinforceArmy(empireId, armyId, unitsById(amount, counts) ?: NO_UNITS)
    is OrderDto.Split -> SplitArmy(empireId, armyId, countsById(counts) ?: NO_UNITS, path)
    is OrderDto.Merge -> MergeArmies(empireId, armyId, intoArmyId)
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
    decodeOrders(json).map { it.toSim(empireId) }

/** Inverse of decoding a DTO array: the form in which `POST /orders` stores a submission. */
fun ordersToJson(list: List<OrderDto>): String = ordersJson.encodeToString(list)
