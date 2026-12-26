package er.server

import er.sim.Snapshot
import er.sim.TickPipeline
import er.sim.TickReport
import kotlinx.coroutines.sync.withLock

/** What [provisionEmpire] did, in the caller's terms. Each route words it for its own audience. */
internal sealed interface Provisioned {
    data class Spawned(val empireId: Int, val note: String) : Provisioned
    data class AlreadyActive(val empireId: Int, val empireName: String) : Provisioned
    data class Failed(val message: String?) : Provisioned
}

/**
 * Spawn (or respawn) an empire for [username] and make it durable — the whole live-server
 * mechanic, in one place, shared by `POST /admin/accounts` and `POST /me/respawn` (issue #543).
 *
 * Extracted rather than copied because every line here is a rule that took an incident to learn,
 * and two copies would drift apart at the first fix:
 *
 * - **One mutex with the tick** (round-6 Task 2's load-bearing invariant): mutate a decoded COPY,
 *   persist it, and only then republish, so this can never interleave with a tick and a crash
 *   mid-way leaves the old world intact.
 * - **The synthetic tick tells its own news, and tells it live** (issue #935). It used to store a
 *   copy of the newest REAL report and broadcast nothing, so the spawn note the sim writes was
 *   never served at all and the birth #774 tells the whole map about waited for the next real
 *   tick — up to `ER_TICK_MINUTES` after a player pressed "Start again". The row now carries the
 *   placement's own report and the same document goes out over `/events`, marked as a
 *   `checkpoint`: a client applies every other `tick_completed` as a tick that RAN, which would
 *   replace the ledger and the battles with this report's zeros and empty the order queue of
 *   orders that still stand (#939 review). A checkpoint is folded into the newest real report
 *   instead — the birth is added to it, nothing is taken away.
 *
 *   That is #255's rule turned right way round, not dropped: what it forbids is the newest report
 *   being EMPTY — "a quiet tick" replacing the last story — and a birth is not quiet. The last
 *   real tick's story is still there, in its own row, which is where `GET /world/report/history`
 *   (#279) reads it and where the client has read it since. The row is still a snapshot
 *   checkpoint, not a claim that a tick ran.
 * - **Nothing is written on the refusal paths.** A failed spawn or an already-living empire must
 *   leave the world exactly as it was — no tick row, no republish.
 * - The account's password is never touched (see [ensureEmpireFor]), so a respawn cannot lock a
 *   player out.
 */
internal suspend fun provisionEmpire(
    deps: ServerDeps,
    username: String,
    password: String,
    empireName: String,
): Provisioned = deps.worldMutex.withLock {
    val copy = Snapshot.decode(Snapshot.encode(deps.world.state))
    val report = TickReport(copy.tick)
    when (val outcome =
        ensureEmpireFor(deps.cfg, copy, deps.accounts, username, password, empireName, report)) {
        is EnsureEmpire.AlreadyActive -> Provisioned.AlreadyActive(outcome.empireId, outcome.empireName)
        is EnsureEmpire.SpawnFailed -> Provisioned.Failed(outcome.message)
        is EnsureEmpire.Spawned -> {
            copy.tick += 1
            // The sim's own rule, called here rather than copied (issue #935): the placement
            // happens between ticks, so whoever gets there first tells the news and clears the
            // flag. Without this call the next real tick would announce it — the delay this task
            // is about; with a copy of the loop, one board change would have two wordings (#774).
            TickPipeline.announceNewEmpires(copy, report)
            val reportJson = tickCompletedJson(copy.tick, report, checkpoint = true)
            deps.repo.saveTick(copy, report, reportJson, emptyList())
            deps.world.state = copy
            // After the world is published, like the scheduler's own broadcast: a client that
            // refetches on this must not find the old world still standing. Inside the mutex,
            // also like the scheduler, so a tick cannot interleave between the two.
            deps.events.broadcast(reportJson)
            Provisioned.Spawned(outcome.empireId, outcome.note)
        }
    }
}
