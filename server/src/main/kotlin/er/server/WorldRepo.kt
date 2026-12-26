package er.server

import er.sim.MapGen
import er.sim.Snapshot
import er.sim.TickReport
import er.sim.WorldState
import org.postgresql.util.PGobject
import java.sql.Connection
import javax.sql.DataSource

/** How many recent `ticks` rows to retain; older ones are pruned in the same transaction as the save. */
private const val TICK_HISTORY_LIMIT = 200

/** Fixed key for `pg_advisory_xact_lock` in [WorldRepo.saveTick]: overlapping instances (two
 *  deploys live across a tick boundary — incident #226) serialize their tick transactions on it
 *  instead of racing `ticks_pkey`. The loser then *sees* the winner's committed row in the
 *  ahead-check and gets the typed [TickAlreadyCommitted] instead of a constraint violation.
 *  Value is arbitrary but must never change while two versions can overlap in production. */
private const val TICK_ADVISORY_LOCK_KEY = 0x7872_5449_434bL // "xrTICK"

/** Wraps [json] as a `jsonb`-typed [PGobject] so the JDBC driver sends it with the right OID. */
private fun jsonb(json: String): PGobject = PGobject().apply { type = "jsonb"; value = json }

/** One not-yet-executed `orders` row: its id and [revision] (together, what
 *  [WorldRepo.saveTick]'s consumed list targets so a mid-tick resubmit isn't destroyed -- see that
 *  function's doc comment), the empire that submitted it, and its raw payload JSON to replay via
 *  `ordersFromJson`. */
data class PendingOrder(val id: Int, val empireId: Int, val payload: String, val revision: Int = 0)

class WorldRepo(private val ds: DataSource) : TickRepo {
    /** Decodes the newest `ticks.snapshot`, or null if no tick has ever been saved. */
    override fun latestSnapshot(): WorldState? {
        ds.connection.use { c ->
            c.prepareStatement("SELECT snapshot FROM ticks ORDER BY tick DESC LIMIT 1").use { ps ->
                ps.executeQuery().use { rs ->
                    if (!rs.next()) return null
                    return Snapshot.decode(rs.getBytes("snapshot"))
                }
            }
        }
    }

    /** The newest committed tick number and its `completed_at`, or null before the first tick.
     *  Doubles as `/healthz`'s DB probe: one trivial query answers both "is the database
     *  reachable" and "how stale is the world", which is exactly what the check reports. */
    fun latestTickInfo(): Pair<Long, String>? {
        ds.connection.use { c ->
            c.prepareStatement("SELECT tick, completed_at FROM ticks ORDER BY tick DESC LIMIT 1").use { ps ->
                ps.executeQuery().use { rs ->
                    if (!rs.next()) return null
                    return rs.getLong("tick") to rs.getTimestamp("completed_at").toInstant().toString()
                }
            }
        }
    }

    /**
     * The newest stored `ticks.report`, or null if no tick has ever been saved.
     *
     * Returned as raw JSON text and never decoded here: the column holds exactly what
     * [tickCompletedJson] produced, and `GET /world/report/latest` hands it straight to the
     * client, which parses it with the same parser it uses for the `tick_completed` WS event.
     * Decoding it into a DTO and re-encoding would add a second place for that shape to drift.
     *
     * (The column is `jsonb`, so Postgres returns a normalized document — same fields and values,
     * its own key order and spacing. Equivalent as JSON, not byte-identical to what went in.)
     */
    fun latestReport(): String? {
        ds.connection.use { c ->
            c.prepareStatement("SELECT report FROM ticks ORDER BY tick DESC LIMIT 1").use { ps ->
                ps.executeQuery().use { rs ->
                    if (!rs.next()) return null
                    return rs.getString("report")
                }
            }
        }
    }

    /**
     * The newest [limit] stored reports, newest first — empty before the world's first tick.
     * The history seed behind `GET /world/report/history` (#279): [latestReport] left a player
     * with exactly one tick of visible history, so an evening away lost whole campaigns.
     *
     * Same raw pass-through contract as [latestReport]: each string is handed to the client
     * undecoded, so the `tick_completed` shape has no second place to drift. The store itself
     * keeps the last [TICK_HISTORY_LIMIT] rows (saveTick prunes), which bounds any [limit].
     */
    /**
     * The world generation — a random value seeded once per DATABASE by V5 (issue #328). Part of
     * every chunk cache key: a wipe-and-reseed restarts the tick counter and re-traverses old
     * tick numbers, and this is what keeps the new world's `immutable` chunk URLs disjoint from
     * the old world's. Constant for the life of a database, so callers may read it once at boot.
     */
    fun worldGen(): Long {
        ds.connection.use { c ->
            c.prepareStatement("SELECT gen FROM world_gen").use { ps ->
                ps.executeQuery().use { rs ->
                    check(rs.next()) { "world_gen row missing — V5 seeds exactly one" }
                    return rs.getLong("gen")
                }
            }
        }
    }

    fun reportHistory(limit: Int): List<String> {
        ds.connection.use { c ->
            // Nothing older than the newest world reset (issue #951): a regenerate or restart
            // replaced the world, and its rows are not this empire's recent past. A query-side cut
            // — nothing is deleted. `->>` rather than jsonb's `?`, which JDBC reads as a parameter.
            c.prepareStatement(
                """
                SELECT report FROM ticks
                WHERE tick >= COALESCE((SELECT MAX(tick) FROM ticks WHERE report->>'reset' IS NOT NULL), 0)
                ORDER BY tick DESC LIMIT ?
                """.trimIndent()
            ).use { ps ->
                ps.setInt(1, limit)
                ps.executeQuery().use { rs ->
                    val reports = mutableListOf<String>()
                    while (rs.next()) reports += rs.getString("report")
                    return reports
                }
            }
        }
    }

    /**
     * Persists the result of a tick in one transaction: inserts the `ticks` row, marks [consumed]
     * as executed at [state]'s tick, and prunes `ticks` rows older than the last
     * [TICK_HISTORY_LIMIT].
     *
     * [consumed] carries each order's revision alongside its id, and [markOrdersExecuted] only
     * stamps a row `executed_tick` when its *current* revision still matches -- guarding against a
     * resubmit that races the scheduler: [WorldRepo.replaceOrders] bumps `revision` on every
     * upsert of an already-pending row, so if an empire resubmits between [pendingOrders] being
     * read (start of tick) and this call (end of tick), the row's live revision has moved past
     * what [consumed] was built from. That resubmitted payload never actually ran through the
     * pipeline this tick, so the row must stay pending (picked up next tick) instead of being
     * wrongly marked executed and silently dropped.
     */
    override fun saveTick(state: WorldState, report: TickReport, reportJson: String, consumed: List<PendingOrder>) {
        ds.connection.use { c ->
            c.autoCommit = false
            try {
                acquireTickLockAndCheck(c, state)
                insertTick(c, state, reportJson)
                markOrdersExecuted(c, state.tick, consumed)
                pruneOldTicks(c, state.tick)
                c.commit()
            } catch (e: Exception) {
                c.rollback()
                throw e
            }
        }
    }

    /** Serialize competing instances on the advisory key, then check the ground before writing
     *  on it: a loser that raced straight to INSERT could only learn about the winner from a
     *  ticks_pkey violation — this way it learns from the ahead-check and throws the typed
     *  signal the scheduler's recovery path is built around (issue #228). Shared by every
     *  tick-writing path. */
    private fun acquireTickLockAndCheck(c: Connection, state: WorldState) {
        c.prepareStatement("SELECT pg_advisory_xact_lock(?)").use { ps ->
            ps.setLong(1, TICK_ADVISORY_LOCK_KEY)
            ps.executeQuery().close()
        }
        val dbTick = maxCommittedTick(c)
        if (dbTick != null && dbTick >= state.tick) {
            throw TickAlreadyCommitted(state.tick, dbTick)
        }
    }

    /** The newest committed tick number, or null when no tick has ever been saved. */
    private fun maxCommittedTick(c: Connection): Long? {
        c.prepareStatement("SELECT MAX(tick) FROM ticks").use { ps ->
            ps.executeQuery().use { rs ->
                if (!rs.next()) return null
                val v = rs.getLong(1)
                return if (rs.wasNull()) null else v
            }
        }
    }

    /** [saveTick], plus `DELETE` of every pending order in the SAME transaction — the world
     *  reset's contract (round-6 Task 4): a crash between the reset landing and the wipe would
     *  otherwise leave stale orders to execute against a world they were never aimed at. */
    fun saveTickWipingPending(state: WorldState, report: TickReport, reportJson: String) {
        ds.connection.use { c ->
            c.autoCommit = false
            try {
                acquireTickLockAndCheck(c, state)
                insertTick(c, state, reportJson)
                c.prepareStatement("DELETE FROM orders WHERE executed_tick IS NULL").use { it.executeUpdate() }
                pruneOldTicks(c, state.tick)
                c.commit()
            } catch (e: Exception) {
                c.rollback()
                throw e
            }
        }
    }

    private fun insertTick(c: Connection, state: WorldState, reportJson: String) {
        c.prepareStatement("INSERT INTO ticks (tick, report, snapshot) VALUES (?, ?, ?)").use { ps ->
            ps.setLong(1, state.tick)
            ps.setObject(2, jsonb(reportJson))
            ps.setBytes(3, Snapshot.encode(state))
            ps.executeUpdate()
        }
    }

    /**
     * Stamps each row in [consumed] executed at [tick] -- but only if its revision still matches
     * what was read at the start of this tick, and it hasn't already been executed. A resubmit
     * that landed mid-tick bumped the row's live revision (see [replaceOrders]); this WHERE clause
     * is exactly what stops that resubmit's new payload from being marked executed (and thus
     * dropped) despite never having run.
     */
    private fun markOrdersExecuted(c: Connection, tick: Long, consumed: List<PendingOrder>) {
        if (consumed.isEmpty()) return
        c.prepareStatement(
            "UPDATE orders SET executed_tick = ? WHERE id = ? AND executed_tick IS NULL AND revision = ?"
        ).use { ps ->
            for (order in consumed) {
                ps.setLong(1, tick)
                ps.setInt(2, order.id)
                ps.setInt(3, order.revision)
                ps.addBatch()
            }
            ps.executeBatch()
        }
    }

    private fun pruneOldTicks(c: Connection, latestTick: Long) {
        c.prepareStatement("DELETE FROM ticks WHERE tick <= ?").use { ps ->
            ps.setLong(1, latestTick - TICK_HISTORY_LIMIT)
            ps.executeUpdate()
        }
    }

    /**
     * All not-yet-executed orders, ordered by empire for determinism. Carries [PendingOrder.empireId]
     * alongside the row id and raw payload so Task 20's tick scheduler can call [ordersFromJson]
     * without a second query — the payload itself never contains the submitting empire's id (see
     * [OrderDto]'s doc comment on why: a client can't forge orders for another empire).
     */
    override fun pendingOrders(): List<PendingOrder> {
        ds.connection.use { c ->
            c.prepareStatement(
                "SELECT id, empire_id, payload::text, revision FROM orders " +
                    "WHERE executed_tick IS NULL ORDER BY empire_id"
            ).use { ps ->
                ps.executeQuery().use { rs ->
                    val result = mutableListOf<PendingOrder>()
                    while (rs.next()) {
                        result += PendingOrder(
                            rs.getInt("id"), rs.getInt("empire_id"), rs.getString("payload"), rs.getInt("revision"),
                        )
                    }
                    return result
                }
            }
        }
    }

    /**
     * The single pending (not-yet-executed) payload JSON for [empireId], or null if it has none
     * queued — the `orders_pending` partial unique index guarantees at most one row matches.
     * Backs `GET /orders`, which echoes back exactly what the empire has queued for next tick.
     */
    fun pendingOrderFor(empireId: Int): String? {
        ds.connection.use { c ->
            c.prepareStatement(
                "SELECT payload::text FROM orders WHERE empire_id = ? AND executed_tick IS NULL"
            ).use { ps ->
                ps.setInt(1, empireId)
                ps.executeQuery().use { rs ->
                    return if (rs.next()) rs.getString("payload") else null
                }
            }
        }
    }

    /**
     * Upserts [empireId]'s single pending order row via a true `ON CONFLICT` against the partial
     * `orders_pending` index. A delete-then-insert would race on concurrent double-submit for the
     * same empire (the second insert can hit the still-live unique index from a submit that
     * hasn't committed yet, or the first delete-insert can interleave with a second delete-insert
     * and throw instead of leaving latest-wins); this single statement is atomic, so latest submit
     * always wins with no explicit transaction needed.
     */
    fun replaceOrders(empireId: Int, payloadJson: String, currentTick: Long) {
        ds.connection.use { c ->
            c.prepareStatement(
                """
                INSERT INTO orders (empire_id, payload, submitted_tick) VALUES (?, ?, ?)
                ON CONFLICT (empire_id) WHERE executed_tick IS NULL
                DO UPDATE SET payload = EXCLUDED.payload, submitted_tick = EXCLUDED.submitted_tick,
                              revision = orders.revision + 1
                """.trimIndent()
            ).use { ps ->
                ps.setInt(1, empireId)
                ps.setObject(2, jsonb(payloadJson))
                ps.setLong(3, currentTick)
                ps.executeUpdate()
            }
        }
    }
}

/** Loads the persisted world, or generates a fresh one from [AppConfig] if none has been saved yet. */
fun bootstrapWorld(cfg: AppConfig, repo: WorldRepo): WorldState =
    repo.latestSnapshot() ?: MapGen.generate(cfg.worldSeed, cfg.worldWidth, cfg.worldHeight)
