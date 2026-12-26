package er.server

import er.sim.MapGen
import er.sim.Terrain
import er.sim.TickReport
import io.ktor.http.HttpHeaders
import io.ktor.server.application.Application
import io.ktor.server.engine.embeddedServer
import io.ktor.server.http.content.staticFiles
import io.ktor.server.netty.Netty
import io.ktor.server.routing.routing
import java.io.File
import javax.sql.DataSource
import kotlin.system.exitProcess

/**
 * Process entrypoint for the `:server` module — three subcommands: `serve` (the actual HTTP
 * server + tick scheduler), and two admin CLI operations, `genworld` and `create-account`, that
 * talk directly to the database rather than through a running server (there is no `POST /admin`
 * route in this MVP; see [Spawn]'s doc comment). [dispatch] is the thin, testable dispatcher —
 * [runGenworld]/[runCreateAccount] take an already-connected [DataSource] and return a process
 * exit code, so tests exercise them directly against `TestDb` without spawning a JVM; [runServe]
 * is the one branch that isn't unit-tested here (it blocks forever running the real server), the
 * same way it would be exercised by hand or in an integration/deploy check.
 */
fun main(args: Array<String>) {
    val exitCode = dispatch(args)
    if (exitCode != 0) exitProcess(exitCode)
}

internal fun dispatch(args: Array<String>): Int {
    return when (args.getOrNull(0)) {
        "serve" -> {
            runServe(loadConfig())
            0
        }
        "genworld" -> {
            val cfg = loadConfig()
            runGenworld(cfg, Db.connect(cfg))
        }
        "create-account" -> {
            if (args.size < 4) {
                printUsage()
                1
            } else {
                val cfg = loadConfig()
                runCreateAccount(cfg, Db.connect(cfg), args[1], args[2], args[3])
            }
        }
        else -> {
            printUsage()
            1
        }
    }
}

private fun printUsage() {
    println(
        """
        Usage: er.server.MainKt <command> [args]

        Commands:
          serve
              Starts the HTTP server and the tick scheduler. Serves ./client/dist as static
              files at / if that directory exists (single-origin deploy).

          genworld
              Generates a fresh world from the configured seed (er.world.seed / ER_WORLD_SEED)
              and saves it as tick 0. Refuses (exit 1) if a tick already exists in the database
              — drop the database (or at least its `ticks` table) to regenerate.

          create-account <username> <password> <empire-name>
              Creates a login account and spawns a new empire into the current world. If
              <username> already exists and its linked empire has since been eliminated, this
              instead respawns a fresh empire and re-links the account to it. Requires a world
              to already exist (run genworld first).

              This writes directly to the database, bypassing any running server: run it while
              the server is stopped, or restart the server afterward so its in-RAM world picks
              up the change. A `serve` process that's already running will NOT see a CLI-side
              spawn until it restarts — it only reads the world once, at boot.
        """.trimIndent()
    )
}

/**
 * Starts the real server: connects the database, loads (or generates) the world, starts the
 * tick scheduler on an application-scoped [kotlinx.coroutines.CoroutineScope] (Ktor's
 * `Application` implements `CoroutineScope`, tied to the server's lifetime), and blocks forever
 * serving HTTP. If the database has no `ticks` rows yet (a brand-new deployment), the freshly
 * generated world is saved as tick 0 before serving starts, so a restart before the first real
 * tick still finds a consistent tick-0 snapshot instead of regenerating (deterministically the
 * same world either way, but persisting it up front avoids ever silently discarding CLI-side
 * spawns a `genworld`+`create-account` pair might have added between two `serve` starts... note
 * `serve` itself never spawns anything; this guard only covers "no world was ever saved at all").
 */
fun runServe(cfg: AppConfig) {
    // First, before any connection or side effect: a production process carrying dev-only
    // settings must refuse to boot, not boot and leak (see Preflight.kt).
    preflight(cfg)
    val ds = Db.connect(cfg)
    val repo = WorldRepo(ds)

    val world = bootstrapWorld(cfg, repo)
    if (repo.latestSnapshot() == null) {
        val report = TickReport(0)
        repo.saveTick(world, report, tickCompletedJson(0, report), emptyList())
    }

    val accounts = Accounts(ds)
    // Dev/PR-preview account seeding, before `world` is handed to WorldHolder below, so the
    // in-RAM world the server actually serves already contains the seeded empires — a running
    // `serve` never re-reads the world (see runCreateAccount's closing note). No-op unless
    // ER_SEED_TEST_USERS is set, which production never does.
    runSeedTestUsers(cfg, repo, accounts, world, parseSeedTestUsers(cfg.seedTestUsers))

    val deps = ServerDeps(
        cfg = cfg,
        ds = ds,
        accounts = accounts,
        world = WorldHolder(world),
        repo = repo,
        events = Events(),
    )
    // Web push (round-6 Task 6): the real sender exists only when all three VAPID values are
    // set; otherwise the hook is null and push is inert — the dev default.
    val pushDispatcher =
        if (cfg.vapidPublicKey.isNotEmpty() && cfg.vapidPrivateKey.isNotEmpty() && cfg.vapidSubject.isNotEmpty()) {
            PushDispatcher(PushSubscriptions(ds), WebPushSender(cfg.vapidPublicKey, cfg.vapidPrivateKey, cfg.vapidSubject))
        } else null
    val scheduler = TickScheduler(cfg, deps.world, deps.repo, deps.events, deps.worldMutex, pushDispatcher)
    val clientDir = File("client/dist")

    embeddedServer(Netty, port = cfg.port) {
        module(deps)
        if (clientDir.exists()) {
            clientStatic(clientDir)
        }
        scheduler.start(this)
    }.start(wait = true)
}

/**
 * Serves the built client, with the cache headers Ktor's `staticFiles` does not send on its own
 * (issue #468). It sent none at all, which is the exact inverse of what is safe: `index.html`
 * became heuristically cacheable (RFC 9111 §4.2.2 allows a heuristic freshness lifetime when
 * there is neither a validator nor an explicit lifetime), while the content-addressed assets —
 * which can never denote different bytes under one name — were not marked cacheable at all.
 *
 * The rule is the BUILD's, not a guess: Vite fingerprints what it emits into `assets/` and copies
 * everything else through under a fixed name (`index.html`, `styles.css`, `sw.js`, icons). So
 * `assets/` earns the immutable year and nothing else does — an immutable year on `sw.js` would
 * pin a stale service worker, which is far worse than re-fetching it.
 *
 * A separate extension rather than a line inside `module` so it can be tested: the static route
 * is mounted only when a built client exists, which is a property of the deployment, not of the
 * API. See StaticCacheHeadersTest.
 */
fun Application.clientStatic(clientDir: File) {
    routing {
        staticFiles("/", clientDir) {
            modify { file, call ->
                val hashed = file.absoluteFile.normalize().parentFile?.name == "assets"
                call.response.headers.append(
                    HttpHeaders.CacheControl,
                    if (hashed) "public, max-age=31536000, immutable" else "no-cache",
                )
            }
        }
    }
}

private val TERRAIN_NAMES = listOf("water", "plains", "forest", "hills", "mountain")

/**
 * `genworld`: generates a fresh world from [cfg]'s seed/dimensions and saves it as tick 0,
 * refusing (without touching the database) if a tick already exists — [WorldRepo.latestSnapshot]
 * is the same idempotence check [bootstrapWorld] uses, so "does a world already exist" always
 * means the same thing everywhere in this codebase. Returns the process exit code (0 success, 1
 * refusal) rather than calling [exitProcess] itself, so tests can call this directly.
 */
fun runGenworld(cfg: AppConfig, ds: DataSource): Int {
    val repo = WorldRepo(ds)
    if (repo.latestSnapshot() != null) {
        println(
            "genworld: a world already exists (the `ticks` table is non-empty) — refusing to " +
                "overwrite it. Drop the database (or at least its `ticks` table) to regenerate."
        )
        return 1
    }

    val world = MapGen.generate(cfg.worldSeed, cfg.worldWidth, cfg.worldHeight)
    val report = TickReport(0)
    repo.saveTick(world, report, tickCompletedJson(0, report), emptyList())

    val histogram = IntArray(Terrain.COUNT)
    for (h in 0 until world.size) histogram[world.terrain[h].toInt()]++
    val landCount = world.size - histogram[Terrain.WATER]

    println("genworld: generated ${world.width}x${world.height} world (seed=${cfg.worldSeed}), saved as tick 0")
    println("  land: $landCount / ${world.size} (${"%.1f".format(100.0 * landCount / world.size)}%)")
    for (i in 0 until Terrain.COUNT) {
        println("  ${TERRAIN_NAMES[i]}: ${histogram[i]} (${"%.1f".format(100.0 * histogram[i] / world.size)}%)")
    }
    return 0
}

/**
 * `create-account <username> <password> <empireName>`: loads the latest world snapshot (refusing
 * if none exists — run `genworld` first), then either:
 *  - a brand-new [username]: creates the account, spawns an empire for it, links the two.
 *  - an existing [username] whose linked empire has been [er.sim.Empire.eliminated]: spawns a
 *    *fresh* empire and re-links the same account to it (the respawn path).
 *  - an existing [username] whose linked empire is still alive (or that has no empire yet — an
 *    account left dangling by some earlier partial failure gets treated as a fresh spawn rather
 *    than refused, since there's nothing to protect there): the alive-empire case refuses.
 *
 * Either way, the mutated world is saved back as one synthetic tick (`world.tick + 1`, *not* run
 * through [er.sim.TickPipeline] — nothing else about the world changes), with a
 * [er.sim.TickReport] note ("spawn"/"respawn") against the new empire's id, so the change shows
 * up in `ticks.report`/`/events` history the same shape a real tick would. Returns the process
 * exit code rather than calling [exitProcess] itself, so tests can call this directly.
 */
fun runCreateAccount(cfg: AppConfig, ds: DataSource, username: String, password: String, empireName: String): Int {
    val repo = WorldRepo(ds)
    val accounts = Accounts(ds)

    val world = repo.latestSnapshot()
    if (world == null) {
        println("create-account: no world exists yet — run `genworld` first.")
        return 1
    }

    // Built before spawnEmpire so it can pass the report in and have every painted hex (plus the
    // capital) touched -- otherwise this synthetic tick's changedChunks would be empty and the new
    // territory would never reach a connected client's WS event (see Spawn.spawnEmpire's doc
    // comment on the [report] parameter).
    val report = TickReport(world.tick)
    val outcome = ensureEmpireFor(cfg, world, accounts, username, password, empireName, report)

    val empireId = when (outcome) {
        is EnsureEmpire.AlreadyActive -> {
            println(
                "create-account: username '$username' already exists with an active empire " +
                    "(#${outcome.empireId} '${outcome.empireName}') — refusing. Only an eliminated " +
                    "empire's account can be respawned."
            )
            return 1
        }
        is EnsureEmpire.SpawnFailed -> {
            println("create-account: could not place a new empire — ${outcome.message}")
            return 1
        }
        is EnsureEmpire.Spawned -> outcome.empireId
    }

    world.tick += 1
    repo.saveTick(world, report, tickCompletedJson(world.tick, report), emptyList())

    val empire = world.empire(empireId)!!
    println(
        "create-account: ${(outcome as EnsureEmpire.Spawned).note} — empire #${empire.id} " +
            "'${empire.name}' for '$username' at hex ${empire.capitalHex}, tick advanced to ${world.tick}."
    )
    println(
        "Note: this writes directly to the database. Run it while the server is stopped, or " +
            "restart the server afterward — a running `serve` process won't see this change " +
            "until it restarts."
    )
    return 0
}

/** What [ensureEmpireFor] did (or declined to do) for one username. */
internal sealed interface EnsureEmpire {
    /** A fresh empire was spawned and linked; [note] is "spawn" or "respawn" for the tick report. */
    data class Spawned(val empireId: Int, val note: String) : EnsureEmpire

    /** The username already has a living empire — nothing to do (and nothing touched). */
    data class AlreadyActive(val empireId: Int, val empireName: String) : EnsureEmpire

    /** The world had no room for another empire. */
    data class SpawnFailed(val message: String?) : EnsureEmpire
}

/**
 * The account-to-empire step shared by `create-account` and startup seeding: given a [username],
 * either spawn a fresh empire into [world] and link it (creating the account first if the
 * username is new), or report that the username already has a living one.
 *
 * The two callers differ only in POLICY, not in mechanics — the CLI treats an already-active
 * username as an error to refuse, while seeding treats it as the normal steady state to skip —
 * so the decision is returned rather than acted on here.
 *
 * Mutates [world] and [report] only on the [EnsureEmpire.Spawned] path; persisting the result is
 * the caller's job, since a seed run batches several of these into one synthetic tick. An
 * existing account's password is never touched, so a respawn cannot lock a player out.
 */
internal fun ensureEmpireFor(
    cfg: AppConfig,
    world: er.sim.WorldState,
    accounts: Accounts,
    username: String,
    password: String,
    empireName: String,
    report: TickReport,
): EnsureEmpire {
    val existing = accounts.byUsername(username)
    val currentEmpire = existing?.empireId?.let { world.empire(it) }

    // An account left dangling by an earlier partial failure (no empire at all) is treated as a
    // fresh spawn rather than refused — there is nothing to protect there.
    if (currentEmpire != null && !currentEmpire.eliminated) {
        return EnsureEmpire.AlreadyActive(currentEmpire.id, currentEmpire.name)
    }

    val newEmpire = try {
        Spawn.spawnEmpire(world, cfg.tuning, empireName, report)
    } catch (e: IllegalStateException) {
        return EnsureEmpire.SpawnFailed(e.message)
    }

    val accountId = existing?.id ?: accounts.create(username, password)
    accounts.linkEmpire(accountId, newEmpire.id)
    val note = if (currentEmpire != null) "respawn" else "spawn"
    report.empire(newEmpire.id).notes.add(note)
    return EnsureEmpire.Spawned(newEmpire.id, note)
}

/** One `username:password:empireName` triple from `ER_SEED_TEST_USERS`. */
data class SeedUser(val username: String, val password: String, val empireName: String)

/**
 * Parses `ER_SEED_TEST_USERS` — comma-separated `username:password:empireName` triples, e.g.
 * `georg:seedpw-1:Georg,opponent:seedpw-2222:Opponent`. Blank input seeds nothing.
 *
 * Malformed entries are skipped rather than thrown: this is a dev convenience read at boot, and
 * a typo in one entry should not take the server down or silently drop the entries that were
 * fine. [runSeedTestUsers] logs what it actually seeded, so a dropped entry is visible there.
 */
fun parseSeedTestUsers(spec: String): List<SeedUser> =
    spec.split(",")
        .mapNotNull { entry ->
            val parts = entry.split(":").map { it.trim() }
            if (parts.size != 3 || parts.any { it.isEmpty() }) null
            else SeedUser(parts[0], parts[1], parts[2])
        }

/**
 * Seeds [users] into [world] at `serve` startup, so dev and PR-preview environments always have
 * known accounts to log in with. Idempotent by construction: a username that already has a living
 * empire is skipped untouched (password included), an eliminated one is respawned, a missing one
 * is created.
 *
 * Returns whether anything actually changed. All seeded users share ONE synthetic tick, saved
 * only when something changed — so a restart that finds everything already in place leaves the
 * tick counter exactly where it was, rather than advancing the world on every deploy.
 *
 * Mutates the caller's in-RAM [world] (that is the point: `runServe` hands this same instance to
 * [WorldHolder] afterwards, so the seeded empires are live without a second boot). Failures are
 * logged and skipped rather than propagated — a dev convenience must never stop the server from
 * coming up.
 */
internal fun runSeedTestUsers(
    cfg: AppConfig,
    repo: WorldRepo,
    accounts: Accounts,
    world: er.sim.WorldState,
    users: List<SeedUser>,
): Boolean {
    if (users.isEmpty()) return false

    val report = TickReport(world.tick)
    var changed = false

    for (user in users) {
        val outcome = try {
            ensureEmpireFor(cfg, world, accounts, user.username, user.password, user.empireName, report)
        } catch (e: Exception) {
            println("seed: '${user.username}' failed — ${e.message}; continuing without it.")
            continue
        }
        when (outcome) {
            is EnsureEmpire.Spawned -> {
                changed = true
                println("seed: ${outcome.note} — empire #${outcome.empireId} '${user.empireName}' for '${user.username}'.")
            }
            is EnsureEmpire.AlreadyActive ->
                println("seed: '${user.username}' already has empire #${outcome.empireId} '${outcome.empireName}' — skipping.")
            is EnsureEmpire.SpawnFailed ->
                println("seed: could not place an empire for '${user.username}' — ${outcome.message}; continuing.")
        }
    }

    if (changed) {
        world.tick += 1
        repo.saveTick(world, report, tickCompletedJson(world.tick, report), emptyList())
        println("seed: world saved as tick ${world.tick}.")
    }
    return changed
}
