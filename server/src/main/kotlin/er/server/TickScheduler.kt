package er.server

import er.sim.Order
import er.sim.ReportEvent
import er.sim.Snapshot
import er.sim.TickPipeline
import er.sim.TickReport
import er.sim.WorldState
import er.sim.pass.ForceKind
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import org.slf4j.LoggerFactory
import java.time.Duration
import java.time.Instant

/**
 * The subset of [WorldRepo] [TickScheduler] needs. Exists so tests can exercise
 * [TickScheduler]'s failure handling (a persistence call throwing mid-tick) with a small
 * hand-rolled stub instead of pointing a real [WorldRepo] at a broken [javax.sql.DataSource] —
 * which would fail at [pendingOrders] too, before the scenario under test (a failure specifically
 * from [saveTick], after orders were already read and the pipeline already ran) is even reached.
 */
interface TickRepo {
    fun pendingOrders(): List<PendingOrder>
    fun saveTick(state: WorldState, report: TickReport, reportJson: String, consumed: List<PendingOrder>)
    /** The newest committed world, or null before the first tick — the recovery path's source of
     *  truth when this instance loses a tick race (see [TickAlreadyCommitted]). */
    fun latestSnapshot(): WorldState?
}

/**
 * Thrown by [TickRepo.saveTick] when the database already holds this tick (or a newer one):
 * another instance committed it first — the #226 incident's shape, two deploys overlapping at a
 * boundary. This is not a transient failure: retrying from the same in-RAM world recomputes the
 * same tick number forever. The scheduler answers it by adopting the committed world instead
 * ([TickScheduler.runOneTick]'s recovery path).
 */
class TickAlreadyCommitted(val attemptedTick: Long, val dbTick: Long) :
    RuntimeException("tick $attemptedTick already committed by another instance (db is at $dbTick)")

/**
 * Wire shape of a completed tick, broadcast over `/events` and stored verbatim as `ticks.report`
 * (see [WorldRepo.saveTick]). This exact shape is the contract the client (Task 23's `TickEvent`)
 * decodes against, so field names/nesting must not drift without updating both sides.
 * `perEmpire`'s `Int` keys serialize as JSON object keys (`"1"`, `"2"`, ...) automatically —
 * kotlinx.serialization stringifies primitive map keys for JSON without any extra configuration.
 */
@Serializable
data class TickCompletedDto(
    val type: String,
    val tick: Long,
    val changedChunks: List<Int>,
    val perEmpire: Map<Int, EmpireReportDto>,
    /**
     * True only on the spawn path's synthetic row (issue #935): news told between ticks, not a
     * tick that ran. Clients fold it into the newest real report rather than letting it replace
     * one — its ledger is zeros and it holds no battles, and nothing it carries consumed an order
     * (#939 review). Defaulted, and the encoder omits defaults, so a real tick's wire shape is
     * unchanged.
     */
    val checkpoint: Boolean = false,
    /**
     * Set only on the row a world op writes (issue #951): `"regenerate"` (a new map) or `"restart"`
     * (same map), every empire started over. Not a tick that ran — the client draws it as a divider
     * in the Log, and `/world/report/history` stops at the newest one, so the replaced world is no
     * longer told as this empire's recent past. Null and omitted on every other row, so a real
     * tick's wire shape is unchanged.
     */
    val reset: String? = null,
)

@Serializable
data class EmpireReportDto(
    val income: Int,
    val upkeep: Int,
    val hexesGained: Int,
    val hexesLost: Int,
    val notes: List<String>,
    val events: List<ReportEventDto>,
)

/**
 * One flat shape for every [er.sim.ReportEvent] subtype, discriminated by [type].
 *
 * Flat and nullable rather than a polymorphic serializer on purpose: the client parses this
 * defensively from `Record<string, unknown>` without a schema, and a sealed-hierarchy encoding
 * would put a discriminator contract and a class registry between the sim and a browser that only
 * wants to read fields. Every field below is nullable and defaulted, so an event carries only the
 * keys it actually has — the encoder omits the rest rather than sending twenty nulls.
 *
 * **These field names are the client contract.** Task 5's `ui/story.ts` reads exactly these, so
 * renaming one is a breaking change rather than a refactor — the same rule [TickCompletedDto]
 * already states for its own shape.
 */
@Serializable
data class ReportEventDto(
    val type: String,
    val kind: String? = null,
    val forceId: Int? = null,
    val empireId: Int? = null,
    val hex: Int? = null,
    val fromHex: Int? = null,
    val toHex: Int? = null,
    val hexesRemaining: Int? = null,
    /** ArmyMoved (#768): steps walked this tick, which is what `hexesRemaining` is counted in —
     *  the distance between `fromHex` and `toHex` is not, on a route that bends. */
    val hexesMoved: Int? = null,
    val lossTaken: Int? = null,
    val strengthAfter: Int? = null,
    val opponents: List<OpponentDto>? = null,
    val byEmpireIds: List<Int>? = null,
    val cause: String? = null,
    val orderType: String? = null,
    val strength: Int? = null,
    val reason: String? = null,
    val gained: Int? = null,
    val lost: Int? = null,
    val takenFromThem: Int? = null,
    val lostToThem: Int? = null,
    val income: Int? = null,
    val upkeep: Int? = null,
    val treasuryAfter: Int? = null,
    val bankrupt: Boolean? = null,
    /** CityDiscovered (round 7): the city's own id and name, since this event is the first time a
     *  client hears of it and has nothing to look the name up in. */
    val cityId: Int? = null,
    val name: String? = null,
    val byEmpireId: Int? = null,
    /** CityCaptured (#693): who holds the city now and who held it before, 0 for nobody at either
     *  end. `empireId` above is already spoken for by the eliminated/exchange events. */
    val toEmpireId: Int? = null,
    val fromEmpireId: Int? = null,
    /** An applied order (round 11): `strength` by unit type name. Absent on an order that names no
     *  composition, a move or a garrison's. */
    val counts: Map<String, Int>? = null,
    /** An applied order, an army's battle or its starving: what army `forceId` holds after it. A destroyed army
     *  holds zero of every type; a disbanded one, and a garrison, carry none. */
    val countsAfter: Map<String, Int>? = null,
    /** An army's battle or its starving: `lossTaken` by unit type name. */
    val lossByType: Map<String, Int>? = null,
    /** A split's new army; in a merge, the army that ceased to exist. */
    val otherForceId: Int? = null,
    /** An army's supply cut or restored (round 12): the ticks of stock it has after this one. */
    val stock: Int? = null,
)

@Serializable
data class OpponentDto(
    val empireId: Int,
    val kind: String,
    val forceId: Int,
    val lossInflicted: Int,
    val strengthAfter: Int,
    /** The two above by unit type name; absent for a garrison, which has no types. */
    val lossByType: Map<String, Int>? = null,
    val countsAfter: Map<String, Int>? = null,
)

private fun ForceKind.wire(): String = when (this) {
    ForceKind.ARMY -> "army"
    ForceKind.GARRISON -> "garrison"
}

/**
 * Sim event -> wire DTO. Exhaustive `when` over the sealed family with no `else`, so adding a
 * [ReportEvent] subtype without a wire mapping is a COMPILE error rather than an event that
 * silently never reaches the client.
 *
 * The compiler cannot catch two branches emitting the same [ReportEventDto.type] tag, which would
 * make two events indistinguishable downstream — there is a test for that.
 */
private fun ReportEvent.toDto(): ReportEventDto = when (this) {
    is ReportEvent.BattleTick -> ReportEventDto(
        type = "battle",
        kind = kind.wire(),
        forceId = forceId,
        lossTaken = lossTaken,
        strengthAfter = strengthAfter,
        opponents = opponents.map {
            OpponentDto(
                it.empireId, it.kind.wire(), it.forceId, it.lossInflicted, it.strengthAfter,
                lossByType = it.lossByType?.let(::countsByName),
                countsAfter = it.countsAfter?.let(::countsByName),
            )
        },
        // Where this force fought from (issue #882). Reports stored before it carry no `hex` on a
        // battle, and the client falls back to deriving one for those.
        hex = hex,
        lossByType = lossByType?.let(::countsByName),
        countsAfter = countsAfter?.let(::countsByName),
    )
    is ReportEvent.ForceDestroyed -> ReportEventDto(
        type = "force_destroyed",
        empireId = empireId,
        kind = kind.wire(),
        forceId = forceId,
        hex = hex,
        byEmpireIds = byEmpireIds,
    )
    is ReportEvent.ArmyMoved -> ReportEventDto(
        type = "army_moved",
        forceId = armyId,
        fromHex = fromHex,
        toHex = toHex,
        hexesRemaining = hexesRemaining,
        hexesMoved = hexesMoved,
    )
    is ReportEvent.ForceLost -> ReportEventDto(
        type = "force_lost",
        kind = kind.wire(),
        forceId = forceId,
        hex = hex,
        cause = cause,
    )
    is ReportEvent.OrderApplied -> ReportEventDto(
        type = "order_applied",
        orderType = orderType,
        strength = strength,
        hex = hex,
        forceId = forceId,
        counts = counts?.let(::countsByName),
        countsAfter = countsAfter?.let(::countsByName),
        otherForceId = otherForceId,
    )
    is ReportEvent.OrderRejected -> ReportEventDto(
        type = "order_rejected",
        orderType = orderType,
        reason = reason,
    )
    is ReportEvent.TerritoryDelta -> ReportEventDto(
        type = "territory_delta",
        gained = gained,
        lost = lost,
    )
    is ReportEvent.TerritoryExchange -> ReportEventDto(
        type = "territory_exchange",
        empireId = empireId,
        takenFromThem = takenFromThem,
        lostToThem = lostToThem,
    )
    is ReportEvent.Economy -> ReportEventDto(
        type = "economy",
        income = income,
        upkeep = upkeep,
        treasuryAfter = treasuryAfter,
        bankrupt = bankrupt,
    )
    is ReportEvent.EmpireEliminated -> ReportEventDto(
        type = "empire_eliminated",
        empireId = empireId,
    )
    is ReportEvent.EmpireCreated -> ReportEventDto(
        type = "empire_created",
        empireId = empireId,
    )
    is ReportEvent.CityDiscovered -> ReportEventDto(
        type = "city_discovered",
        cityId = cityId,
        name = name,
        hex = hex,
        byEmpireId = byEmpireId,
    )
    is ReportEvent.CityCaptured -> ReportEventDto(
        type = "city_captured",
        cityId = cityId,
        name = name,
        hex = hex,
        toEmpireId = toEmpireId,
        fromEmpireId = fromEmpireId,
    )
    is ReportEvent.SupplyCut -> ReportEventDto(
        type = "supply_cut",
        forceId = armyId,
        hex = hex,
        stock = stock,
    )
    is ReportEvent.SupplyRestored -> ReportEventDto(
        type = "supply_restored",
        forceId = armyId,
        hex = hex,
        stock = stock,
    )
    is ReportEvent.Starving -> ReportEventDto(
        type = "starving",
        forceId = armyId,
        hex = hex,
        lossTaken = loss,
        strengthAfter = sizeAfter,
        lossByType = countsByName(lossByType),
        countsAfter = countsByName(countsAfter),
    )
}

/**
 * Renders [report] into the exact wire/storage JSON shape described by [TickCompletedDto].
 * [tick] is deliberately a separate parameter rather than `report.tick`: [TickReport] is stamped
 * with the world's tick number *before* [TickPipeline.tick] increments it (see that function's
 * `TickReport(s.tick)` at the top, ahead of `s.tick++`), so `report.tick` is one behind the tick
 * number the resulting state (and the `ticks` row it's saved under) actually carries. Callers
 * pass the post-increment tick — the same number `/world/meta` and `ticks.tick` use — so the
 * event's `tick` field always matches "what tick is the world at now", not "what tick was it at
 * when this report's actions were applied".
 */
fun tickCompletedJson(tick: Long, report: TickReport, checkpoint: Boolean = false, reset: String? = null): String {
    val dto = TickCompletedDto(
        type = "tick_completed",
        tick = tick,
        changedChunks = report.changedChunks.toList(),
        perEmpire = report.perEmpire.mapValues { (_, e) ->
            EmpireReportDto(
                e.income, e.upkeep, e.hexesGained, e.hexesLost,
                e.notes.toList(), e.events.map { ev -> ev.toDto() },
            )
        },
        checkpoint = checkpoint,
        reset = reset,
    )
    return Json.encodeToString(dto)
}

/**
 * Drives the tick loop: on each boundary, replays every empire's pending order against a deep
 * copy of the live world, and only publishes that copy back to [world] once it's durably saved.
 * [runOneTick] is the synchronous, directly-testable core (no timing involved); [start] wraps it
 * in the real wall-clock loop used at runtime.
 */
class TickScheduler(
    private val cfg: AppConfig,
    private val world: WorldHolder,
    private val repo: TickRepo,
    private val events: Events,
    /** The shared world mutex (see ServerDeps.worldMutex). Defaulted so existing constructors
     *  stay valid; Main passes the deps-owned instance so admin mutations serialize with ticks. */
    private val worldMutex: kotlinx.coroutines.sync.Mutex = kotlinx.coroutines.sync.Mutex(),
    /** Optional web-push hook (round-6 Task 6), fired after the tick broadcast. Null (the
     *  default, and always when VAPID is unset) means push is inert. */
    private val pushDispatcher: PushDispatcher? = null,
    /** What [start]'s loop reads the time from and sleeps with. Defaulted to the system clock and
     *  [delay], which is what Main runs on; a test passes its own to drive the loop. */
    private val clock: () -> Instant = Instant::now,
    private val pause: suspend (Long) -> Unit = { delay(it) },
) {
    private val logger = LoggerFactory.getLogger(TickScheduler::class.java)

    /**
     * Runs exactly one tick, transactionally: pending orders are read and parsed, the pipeline
     * runs against a *copy* of the current world, and only if that succeeds (no invariant
     * violation) and [WorldRepo.saveTick] durably commits it does [world.state] get replaced —
     * in that order, so a crash between saving and publishing still leaves the DB and the
     * in-RAM holder consistent on restart (the DB is the source of truth on boot; see
     * [bootstrapWorld]).
     *
     * A pending order row whose payload fails to parse (e.g. hand-edited/corrupted JSON), or
     * that nests past [MAX_ORDER_NESTING] and so is never decoded, is logged and skipped, but its
     * row is still consumed — a malformed order must not jam the tick queue for every empire
     * forever, and the empire submitted it, so retrying with the same bad payload wouldn't help
     * anyway.
     *
     * Returns null (holder untouched, orders left pending, nothing saved) if [TickPipeline.tick]
     * throws [IllegalStateException] for an invariant violation — the world stays at its last
     * good tick rather than commit a state that fails its own consistency checks.
     */
    fun runOneTick(): TickReport? {
        val startedAt = System.nanoTime()
        val pending = repo.pendingOrders()
        val orders = mutableListOf<Order>()
        for (row in pending) {
            try {
                // The intake's own limit, whatever stored the row; a row past it is skipped as one that fails to parse.
                require(!nestingDeeperThan(row.payload, MAX_ORDER_NESTING)) {
                    "nested more than $MAX_ORDER_NESTING levels deep"
                }
                orders += ordersFromJson(row.payload, row.empireId)
            } catch (e: Exception) {
                logger.warn(
                    "skipping unparseable order row {} (empire {}): {}",
                    row.id, row.empireId, e.message,
                )
            }
        }
        val copy = Snapshot.decode(Snapshot.encode(world.state))
        val report = try {
            TickPipeline.tick(copy, orders, cfg.tuning, checkInvariants = true)
        } catch (e: IllegalStateException) {
            logger.error("tick invariant violation at tick {}, refusing to commit", copy.tick, e)
            return null
        }

        // Pass the (id, revision) pairs read at the top of this tick, not just ids: saveTick only
        // marks a row executed if its revision hasn't moved since, so a resubmit that races this
        // tick's execution leaves the row pending with its new payload instead of being destroyed.
        try {
            repo.saveTick(copy, report, tickCompletedJson(copy.tick, report), pending)
        } catch (e: Exception) {
            // Losing a tick race is recoverable, and ONLY by reloading (incident #226): another
            // instance committed this tick, so retrying from this in-RAM world recomputes the
            // same number at every boundary forever. Adopt the committed world and return null —
            // the winner already broadcast this tick, so re-broadcasting would double it.
            // [TickAlreadyCommitted] is the advisory-lock path's typed signal; the raw unique
            // violation stays handled too, for any write that slips past the pre-check.
            if (e is TickAlreadyCommitted || isUniqueViolation(e)) {
                val latest = repo.latestSnapshot()
                if (latest != null && latest.tick >= copy.tick) {
                    logger.warn(
                        "lost tick race at tick {} (db already at {}): adopting the committed " +
                            "world and skipping this boundary's broadcast",
                        copy.tick, latest.tick,
                    )
                    world.state = latest
                    return null
                }
            }
            throw e
        }
        world.state = copy
        // The runbook's main health signal (issue #235): one INFO line per completed tick, whose
        // absence past nextTickAt means the scheduler is dead or stalled. Logged here rather than
        // in runOneTickSafely because all four numbers live in this scope; deploy/README.md
        // quotes this exact shape, so changing it means changing the runbook in the same commit.
        logger.info(
            "tick {} completed: {} orders consumed, {} chunks changed, {} ms",
            copy.tick, pending.size, report.changedChunks.size,
            (System.nanoTime() - startedAt) / 1_000_000,
        )
        return report
    }

    /** Whether [e] (or anything in its cause chain) is Postgres's unique-violation SQLSTATE. */
    private fun isUniqueViolation(e: Throwable): Boolean {
        var cause: Throwable? = e
        while (cause != null) {
            if (cause is java.sql.SQLException && cause.sqlState == "23505") return true
            cause = cause.cause
        }
        return false
    }

    /**
     * Launches the real-time loop on [scope]: sleeps until the next `tickMinutes` wall-clock
     * boundary it has not served yet (via [TickTiming.nextBoundary], the rule `/world/meta` uses
     * to advertise `nextTickAt` plus a memory of the last boundary served), then runs
     * [runOneTickSafely]. Boundaries missed by an overrunning tick or a suspended process are
     * skipped, not run in a burst. A failed tick (invariant violation, or a transient failure
     * like a dropped DB connection) never kills this loop — it just goes around to try again at
     * the following boundary, with whatever orders are still pending plus anything newly
     * submitted.
     */
    fun start(scope: CoroutineScope): Job = scope.launch {
        var lastServed: Instant? = null
        while (true) {
            val now = clock()
            val next = TickTiming.nextBoundary(now, lastServed, cfg.tickMinutes)
            pause(Duration.between(now, next).toMillis().coerceAtLeast(0))
            runOneTickSafely()
            lastServed = next
        }
    }

    /**
     * Runs [runOneTick] and, on success, broadcasts the result — catching and logging any
     * failure that escapes [runOneTick] so the caller (the [start] loop) survives it instead of
     * dying. [runOneTick] itself only handles the invariant-violation case (returns `null`);
     * anything else it throws (e.g. a transient [java.sql.SQLException] from [TickRepo.saveTick])
     * propagates out of it by design — [WorldRepo.saveTick] rolls back its transaction atomically
     * on any exception, so the world (DB and in-RAM holder alike) is left exactly as it was
     * before this tick attempt, and retrying at the next boundary is safe.
     *
     * [CancellationException] is deliberately *not* caught here — swallowing it would break
     * structured concurrency (e.g. the scope's own cancellation, or a test using `runTest`, would
     * silently fail to stop this loop). `internal` (not `private`) so tests can call it directly
     * to verify the catch-and-continue behavior without depending on wall-clock timing.
     */
    internal suspend fun runOneTickSafely() = worldMutex.withLock {
        try {
            val report = runOneTick()
            if (report != null) {
                // world.state was already published to the just-committed copy inside
                // runOneTick(), so world.state.tick here is that copy's post-increment tick.
                events.broadcast(tickCompletedJson(world.state.tick, report))
                // Its own try, not the outer catch: a push failure after a COMMITTED tick must
                // not be logged as the tick failing — the tick succeeded; only the buzz did not.
                try {
                    pushDispatcher?.afterTick(world.state, report)
                } catch (e: Exception) {
                    logger.warn("push dispatch failed after tick {}: {}", world.state.tick, e.message)
                }
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            logger.error("tick failed, world stays at last good tick; retrying next boundary", e)
        }
    }
}
