package er.server

import er.sim.ChunkCodec
import er.sim.UnitTypes
import er.sim.WorldState
import io.ktor.http.ContentType
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.server.application.ApplicationCall
import io.ktor.server.application.call
import io.ktor.server.request.header
import io.ktor.server.response.header
import io.ktor.server.response.respond
import io.ktor.server.response.respondBytes
import io.ktor.server.response.respondText
import io.ktor.server.routing.Route
import io.ktor.server.routing.get
import io.ktor.server.sessions.get
import io.ktor.server.sessions.sessions
import kotlinx.serialization.Serializable
import java.time.Instant

/**
 * A curated qualitative palette (drawn from Sasha Trubetskoy's "20 distinct colors" set). Each
 * empire serves `EMPIRE_PALETTE[empire.colorIndex]`: an index stored on the empire at creation
 * (issue #949 — `er.sim.EmpireColors.next`, the lowest slot no living empire wears), where it used
 * to be derived as `id % size` and wrapped onto a living rival's color past 8 ids.
 *
 * The palette is CURATED, not merely large: every hue stays clearly distinct from the client's
 * terrain colors (greens, browns, greys, deep blue), because an empire's color is what its
 * territory border is drawn in — a green or brown empire would read as more landscape rather
 * than as identity. Terrain-adjacent hues are banned; anything added here must clear that bar
 * (WorldRoutesTest pins the set).
 */
internal val EMPIRE_PALETTE = arrayOf(
    "#e6194b", // red
    "#f58231", // orange
    "#ffe119", // yellow
    "#f032e6", // magenta
    "#911eb4", // purple
    "#46f0f0", // cyan
    "#fabebe", // pink
    "#e6beff", // lavender
)

@Serializable
data class EmpireMetaDto(
    val id: Int,
    val name: String,
    val eliminated: Boolean,
    val capitalHex: Int,
    val area: Int,
    val color: String,
    /** Discovered cities standing on this empire's ground (round-7 spec §2): the scoreboard's
     *  second number. Derived from the hex owner every request, never stored — "the city is its
     *  hex", so a second copy of that answer could only drift from it. Defaulted and last, the
     *  #231 lesson: a required field breaks every fixture in every open branch on the day it
     *  merges. */
    val cities: Int = 0,
)

/**
 * A city on the wire (round-7 spec §2). Only DISCOVERED cities are ever built into one: an
 * undiscovered city never leaves the server, so the client cannot leak it, cheat with it, or
 * render it early — which is the whole worth of discovery on a map that is otherwise public.
 *
 * `ownerEmpireId` is 0 for a city nobody holds, matching the owner plane's own encoding.
 */
@Serializable
data class CityDto(
    val id: Int,
    val name: String,
    val hex: Int,
    val ownerEmpireId: Int,
    val discoveredTick: Long,
)

/**
 * [strength] is the army's size, the sum of [counts] over the unit types, which are keyed by name.
 * [stock] is the ticks of supplies it has left ([er.sim.Army.stockLevel]) and [connected] whether
 * its realm's land fed it when a tick last decided. Neither has a default value, so both keys are
 * on the wire for every army whatever the encoder does with defaults.
 */
@Serializable
data class ArmyDto(
    val id: Int,
    val hex: Int,
    val strength: Int,
    val path: List<Int>,
    val counts: Map<String, Int> = emptyMap(),
    val stock: Int,
    val connected: Boolean,
)

@Serializable
data class GarrisonDto(val id: Int, val hex: Int, val strength: Int)

@Serializable
data class MeDto(
    val empireId: Int,
    val treasury: Int,
    val armies: List<ArmyDto>,
    val garrisons: List<GarrisonDto>,
)

/**
 * Publicly-visible army position — everyone sees everyone's army positions (no fog of war), but
 * NOT their pending orders: [path] deliberately has no public equivalent, so waypoints stay
 * private to the owning empire (only visible via [MeDto.armies]). [stock] and [connected] are
 * public, as in [ArmyDto]: a raider has to see that the cut worked.
 */
@Serializable
data class PublicArmyDto(
    val id: Int,
    val hex: Int,
    val strength: Int,
    val counts: Map<String, Int> = emptyMap(),
    val stock: Int,
    val connected: Boolean,
)

@Serializable
data class EmpireForcesDto(
    val empireId: Int,
    val armies: List<PublicArmyDto>,
    val garrisons: List<GarrisonDto>,
)

@Serializable
data class WorldMetaDto(
    val width: Int,
    val height: Int,
    val chunkSize: Int,
    val chunksX: Int,
    val chunksY: Int,
    val tick: Long,
    val nextTickAt: String,
    val tickMinutes: Int,
    /** VAPID public key for web push (round-6 Task 6), null when the operator has not set keys —
     *  the client's subscribe flow (task 7) reads this and hides the toggle when absent. */
    val vapidPublicKey: String? = null,
    /**
     * Per-terrain move cost, indexed by terrain id ([er.sim.Terrain]), -1 = impassable — the
     * same [er.sim.Tuning.terrainMoveCost] the sim's MovementPass charges, exposed so the
     * client's pathfinder can weight steps identically instead of assuming uniform cost.
     */
    val terrainMoveCost: List<Int>,
    /**
     * Infantry's [er.sim.UnitType.movePoints] — lets the client replay MovementPass's budget walk
     * to place per-tick notches and ETAs on routes.
     */
    val armyMovePointsPerTick: Int,
    /**
     * Infantry's [er.sim.UnitType.cost] and [er.sim.Tuning.garrisonCostPerStrength] — the same
     * rates `OrderRoutes.orderCost` charges when it validates a submission, exposed so the client
     * can price an action and sum a queue BEFORE the player confirms. Without them the client has
     * no way to name a price short of hardcoding a copy of the tuning, which would then drift
     * silently the first time either rate is retuned.
     */
    /**
     * [er.sim.Tuning.supplyFreeRadius] and [er.sim.Tuning.decayPerTick] — the supply rule
     * [er.sim.pass.SupplyDecayPass] enforces: territory further than `supplyFreeRadius` BFS steps
     * (over the empire's OWN contiguous land) from its capital or any of its garrisons loses
     * `decayPerTick` control each tick and reverts to neutral when that bottoms out.
     *
     * Exposed because the Legend has to teach why a garrison is worth buying (#459), and a
     * garrison's real job is anchoring that radius rather than defending one hex. The client
     * cannot name the radius without either this field or a second copy of the tuning that would
     * keep reading well after a retuning made it false — the same reason the rates above travel.
     */
    val supplyFreeRadius: Int,
    val decayPerTick: Int,
    /**
     * [er.sim.Tuning.homeGroundFactor] and [er.sim.Tuning.attritionDivisor] — the two numbers
     * [er.sim.pass.BattlePass] resolves a fight by: a force standing where its own side holds the
     * majority of the hex-and-neighbours disc hits `homeGroundFactor`% harder, and each force
     * loses the total effective strength aimed at it divided by `attritionDivisor` (floor 1).
     *
     * Exposed for the same reason the supply rule above is (#554): the Legend's Battles entry was
     * the one "How it works" line with no arithmetic in it, and the four words it did have —
     * "weaker sides die first" — invite exactly the comparison that loses, since #506 now hands
     * the player both strengths to compare. Naming the factors from a client-side copy would keep
     * reading well after a retuning made it false.
     */
    val homeGroundFactor: Int,
    val attritionDivisor: Int,
    val armyCostPerStrength: Int,
    val garrisonCostPerStrength: Int,
    val empires: List<EmpireMetaDto>,
    val me: MeDto?,
    val forces: List<EmpireForcesDto>,
    /** The chunk-URL generation (issue #328) — tail-position with a default so existing
     *  construction sites and fixtures keep compiling (the #231 lesson). */
    val worldGen: Long = 0,
    /** What this server was built from (issue #636), so the client can name the running version
     *  without a second request. Same object /healthz carries; the wording is the client's. */
    val build: BuildDto? = null,
    /** The map's DISCOVERED cities (round-7 spec §2) — see [CityDto]. Defaulted for the #231
     *  reason every optional field above records. */
    val cities: List<CityDto> = emptyList(),
    /**
     * [er.sim.Tuning.cityIncome] and [er.sim.Tuning.incomeDivisor] — what a held, discovered city
     * adds to its owner's income sum each tick, and the divisor [er.sim.pass.IncomePass] applies
     * to that sum.
     *
     * Exposed for the reason the supply and battle numbers above are (#689): the Legend states
     * the incentive — "the empire that holds one earns its income" — and named no number, so the
     * decision the whole mechanic exists to create ("is this city worth marching for?") had no
     * input. Playtest #687 showed it is not derivable by watching either: five empires on exactly
     * 631 hexes each did not order by city count, because terrain swamps the difference. Both
     * halves travel rather than a pre-divided answer, so the client states the arithmetic the sim
     * actually performs instead of a rounding of it.
     *
     * Defaulted for the #231 reason: a required field breaks every fixture in every open branch
     * the moment it merges.
     */
    val cityIncome: Int = 0,
    val incomeDivisor: Int = 1,
    /**
     * Infantry's [er.sim.UnitType.upkeep] and [er.sim.Tuning.garrisonUpkeepPerStrength] — what
     * every 100 strength costs its owner EVERY tick, charged by [er.sim.pass.IncomePass] as a
     * ceiling per force.
     *
     * The cost rates above let the client name a purchase's one-off price (#186); these are its
     * recurring half, which no buying surface could name at all. Playtest #821 recovered it the
     * only way left — subtracting upkeep across three ticks — which is precisely the measurement
     * #186 exists to spare a player, one level down. At production's 180-minute tick an army
     * quietly costs its own purchase price again about every 500 ticks.
     *
     * Defaulted for the #231 reason every optional field above records.
     */
    val armyUpkeepPerStrength: Int = 0,
    val garrisonUpkeepPerStrength: Int = 0,
)

/**
 * Pure next-tick-time arithmetic, split out of the route handler so Task 20's tick scheduler can
 * reuse the exact same rule instead of re-deriving it: the next strict multiple of [tickMinutes]
 * (measured from the epoch) that is after [now]. "Strict" matters at the boundary — if [now] lands
 * exactly on a tick multiple, the result is the *following* one, not [now] itself.
 */
object TickTiming {
    fun nextTickAt(now: Instant, tickMinutes: Int): Instant {
        val intervalMillis = tickMinutes * 60_000L
        val nextIndex = Math.floorDiv(now.toEpochMilli(), intervalMillis) + 1
        return Instant.ofEpochMilli(nextIndex * intervalMillis)
    }

    /**
     * The boundary the tick loop waits for: the first one after both [now] and [lastServed], the
     * boundary it served last (null before the first). A clock that still reads a moment before a
     * served boundary therefore cannot bring it back (#57), and boundaries the clock has already
     * passed are skipped, not caught up on.
     */
    fun nextBoundary(now: Instant, lastServed: Instant?, tickMinutes: Int): Instant =
        nextTickAt(if (lastServed != null && lastServed > now) lastServed else now, tickMinutes)
}

/** A zeroed counter per empire, indexed by empire id, so sized by the largest; 0 is nobody. */
private fun perEmpireCounts(s: WorldState): IntArray = IntArray((s.empires.maxOfOrNull { it.id } ?: 0) + 1)

/** Hex counts indexed by empire id, in one pass over [WorldState.owner]. */
private fun areaByOwner(s: WorldState): IntArray {
    val counts = perEmpireCounts(s)
    for (h in 0 until s.size) counts[s.owner[h]]++
    return counts
}

fun Route.worldRoutes(deps: ServerDeps) {
    // Constant for the life of a database (V5 seeds it once); a wipe means a new process, so one
    // memoized read serves every chunk request (#328). Lazy rather than eager: the app must still
    // BOOT with a dead pool — /healthz's whole job is reporting that state (#236), and an eager
    // read here would turn it into a startup crash.
    val worldGen: Long by lazy { deps.repo.worldGen() }
    get("/meta") {
        val s = deps.world.state
        val areas = areaByOwner(s)
        val session = call.sessions.get<UserSession>()

        // Discovered only: the filter IS the security boundary for #645's discovery rule, so it
        // happens once, here, and nothing downstream sees an undiscovered city to leak.
        val cities = s.cities.filter { it.discovered }.map { c ->
            CityDto(
                id = c.id,
                name = c.name,
                hex = c.hex,
                ownerEmpireId = s.owner[c.hex],
                discoveredTick = c.discoveredTick ?: 0L,
            )
        }
        val citiesHeld = perEmpireCounts(s)
        for (c in cities) citiesHeld[c.ownerEmpireId]++

        val empires = s.empires.map { e ->
            EmpireMetaDto(
                id = e.id,
                name = e.name,
                eliminated = e.eliminated,
                capitalHex = e.capitalHex,
                area = areas[e.id],
                color = EMPIRE_PALETTE[Math.floorMod(e.colorIndex, EMPIRE_PALETTE.size)],
                cities = citiesHeld[e.id],
            )
        }

        val myEmpireId = call.currentEmpireId(deps.accounts)
        val me = myEmpireId?.let { empireId ->
            val empire = s.empire(empireId)
            MeDto(
                empireId = empireId,
                treasury = empire?.treasury ?: 0,
                armies = s.armies.filter { it.empireId == empireId }
                    .map {
                        ArmyDto(
                            it.id, it.hex, it.size, it.path.toList(), countsByName(it.counts.toList()),
                            it.stockLevel(deps.cfg.tuning), it.connected,
                        )
                    },
                garrisons = s.garrisons.filter { it.empireId == empireId }
                    .map { GarrisonDto(it.id, it.hex, it.strength) },
            )
        }

        // No fog of war: every living empire's army/garrison positions are visible to everyone.
        // Pending move orders (Army.path) are NOT — those only ever go out via MeDto above.
        val forces = s.empires.filter { !it.eliminated }.map { empire ->
            EmpireForcesDto(
                empireId = empire.id,
                armies = s.armies.filter { it.empireId == empire.id }
                    .map {
                        PublicArmyDto(
                            it.id, it.hex, it.size, countsByName(it.counts.toList()),
                            it.stockLevel(deps.cfg.tuning), it.connected,
                        )
                    },
                garrisons = s.garrisons.filter { it.empireId == empire.id }
                    .map { GarrisonDto(it.id, it.hex, it.strength) },
            )
        }

        // The army rates on the wire date from before unit types, when every army was infantry.
        val infantry = deps.cfg.tuning.unitTypes[UnitTypes.INFANTRY]
        call.respond(
            WorldMetaDto(
                width = s.width,
                height = s.height,
                chunkSize = ChunkCodec.SIZE,
                chunksX = ChunkCodec.chunksX(s.width),
                chunksY = ChunkCodec.chunksY(s.height),
                tick = s.tick,
                nextTickAt = TickTiming.nextTickAt(Instant.now(), deps.cfg.tickMinutes).toString(),
                vapidPublicKey = deps.cfg.vapidPublicKey.ifEmpty { null },
                tickMinutes = deps.cfg.tickMinutes,
                terrainMoveCost = deps.cfg.tuning.terrainMoveCost.toList(),
                armyMovePointsPerTick = infantry.movePoints,
                supplyFreeRadius = deps.cfg.tuning.supplyFreeRadius,
                decayPerTick = deps.cfg.tuning.decayPerTick,
                homeGroundFactor = deps.cfg.tuning.homeGroundFactor,
                attritionDivisor = deps.cfg.tuning.attritionDivisor,
                armyCostPerStrength = infantry.cost,
                garrisonCostPerStrength = deps.cfg.tuning.garrisonCostPerStrength,
                empires = empires,
                me = me,
                forces = forces,
                worldGen = worldGen,
                build = deps.cfg.build.toDto(),
                cities = cities,
                cityIncome = deps.cfg.tuning.cityIncome,
                incomeDivisor = deps.cfg.tuning.incomeDivisor,
                armyUpkeepPerStrength = infantry.upkeep,
                garrisonUpkeepPerStrength = deps.cfg.tuning.garrisonUpkeepPerStrength,
            )
        )
    }

    /**
     * The newest stored tick report, in the same shape the `tick_completed` WS event carries.
     *
     * The client's `lastReport` is otherwise filled only by events that arrive while it is
     * connected, so a fresh login started blank — a player attacked overnight had no way to learn
     * it happened (#177). This is the login seed for that state; live updates still come over WS.
     *
     * The stored JSON is passed through as text rather than decoded and re-encoded: it already IS
     * [tickCompletedJson]'s output, so round-tripping it through the DTOs would only add a place
     * for the two paths to drift. 404 before the world's first tick — an empty-shaped body would
     * make the client tell "no report yet" apart from a real one by inspecting fields.
     */
    get("/report/latest") {
        val json = deps.repo.latestReport()
        if (json == null) {
            call.respond(HttpStatusCode.NotFound)
            return@get
        }
        call.respondText(json, ContentType.Application.Json)
    }

    /**
     * The recent tick reports, newest first, as a JSON array of the same raw pass-through
     * documents `/report/latest` serves (#279 — one tick of visible history meant an evening
     * away lost whole campaigns). Bounded to a day of ticks at ER_TICK_MINUTES — the natural
     * "what did I miss" unit — and by the store's own retention either way. No client-supplied
     * limit: nothing to validate, nothing to abuse. Empty array (not 404) before the first
     * tick: unlike a single document, an empty list already says "no history" unambiguously.
     */
    get("/report/history") {
        val ticksPerDay = ((24 * 60) / deps.cfg.tickMinutes.coerceAtLeast(1)).coerceIn(1, 200)
        val reports = deps.repo.reportHistory(ticksPerDay)
        call.respondText(reports.joinToString(",", "[", "]"), ContentType.Application.Json)
    }

    /**
     * Chunk version 2, for the frozen web client. Its one owner byte cannot name a realm past 255,
     * so a world that holds one is refused rather than drawn wrong. The refusal comes before any
     * cache header or conditional check: the client may cache a chunk for a year, never this.
     */
    get("/chunks/{cx}/{cy}") {
        val s = deps.world.state
        val (cx, cy) = call.chunkInGrid(s) ?: return@get call.respond(HttpStatusCode.NotFound)
        if (!ChunkCodec.fitsV2(s)) {
            return@get call.respond(HttpStatusCode.Conflict, mapOf("error" to "chunk_v3_required"))
        }
        call.respondChunk("\"$worldGen-${s.tick}-$cx-$cy\"") { ChunkCodec.encodeV2(s, cx, cy) }
    }

    /** Chunk version 3: two-byte owners, for any world. */
    get("/chunks/v3/{cx}/{cy}") {
        val s = deps.world.state
        val (cx, cy) = call.chunkInGrid(s) ?: return@get call.respond(HttpStatusCode.NotFound)
        call.respondChunk("\"v3-$worldGen-${s.tick}-$cx-$cy\"") { ChunkCodec.encodeV3(s, cx, cy) }
    }
}

/** The chunk coordinates in the request path, or null when they name no chunk of [s]. */
private fun ApplicationCall.chunkInGrid(s: WorldState): Pair<Int, Int>? {
    val cx = parameters["cx"]?.toIntOrNull()
    val cy = parameters["cy"]?.toIntOrNull()
    if (cx == null || cy == null ||
        cx !in 0 until ChunkCodec.chunksX(s.width) ||
        cy !in 0 until ChunkCodec.chunksY(s.height)
    ) {
        return null
    }
    return cx to cy
}

private suspend fun ApplicationCall.respondChunk(etag: String, encode: () -> ByteArray) {
    response.header(HttpHeaders.ETag, etag)
    // `immutable`: a given (cx, cy) at a fixed tick never changes WITHIN a world generation,
    // so once the client's cache has it there's no need to ever revalidate that exact URL.
    // Staleness after a tick is handled by the client requesting a *new* URL (?tick=N&g=gen
    // query params) rather than by ever expecting this response to change — see net.ts's
    // getChunk. The generation is what keeps that promise honest across a wipe-and-reseed
    // (issue #328): World 2 re-traverses World 1's tick numbers, and without it a returning
    // browser would serve the old world from cache for up to a year.
    response.header(HttpHeaders.CacheControl, "private, max-age=31536000, immutable")

    if (request.header(HttpHeaders.IfNoneMatch) == etag) {
        respond(HttpStatusCode.NotModified)
        return
    }

    respondBytes(encode(), ContentType.Application.OctetStream)
}
