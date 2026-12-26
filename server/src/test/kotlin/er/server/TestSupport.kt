package er.server

import er.sim.MapGen
import io.ktor.client.HttpClient
import io.ktor.client.request.post
import io.ktor.client.request.setBody
import io.ktor.http.ContentType
import io.ktor.http.HttpStatusCode
import io.ktor.http.contentType

/**
 * The process-wide pool from [TestDb] (see its docstring for why there is exactly one). Each
 * [testDeps] call still gets its own fresh [Accounts] wrapper, but they all talk to the same
 * datasource/tables, so tests must use unique usernames to avoid colliding with accounts
 * created by other test classes.
 */
private val sharedDs: javax.sql.DataSource get() = TestDb.dataSource

/** [build] lets a test say what the process was built from (#636); the default is a process that
 *  knows nothing, which is exactly what a local run and the test container are. */
fun testDeps(build: BuildInfo = BuildInfo()): ServerDeps {
    val cfg = TestDb.config().copy(build = build)
    return ServerDeps(
        cfg = cfg,
        ds = sharedDs,
        accounts = Accounts(sharedDs),
        // Generated directly from MapGen, not bootstrapWorld(cfg, repo): testDeps() must not
        // depend on whatever ticks rows other test classes (e.g. WorldRepoTest) happen to have
        // left in the shared container, so every caller gets the same deterministic seed-42
        // world regardless of db state.
        world = WorldHolder(MapGen.generate(cfg.worldSeed, cfg.worldWidth, cfg.worldHeight)),
        repo = WorldRepo(sharedDs),
        events = Events(),
    )
}

/**
 * Creates a fresh account named [username] (unique per call site, since the shared container is
 * reused across test classes), optionally links it to [empireId] *before* logging in — the
 * session snapshot's `empireId` is read from the `accounts` row at login time, so linking has to
 * happen first for a logged-in session to carry it — then logs in [client] against [deps]'s
 * `/auth/login`, leaving the session cookie set on [client] for subsequent requests. Returns the
 * new account id.
 */
suspend fun loginAs(
    client: HttpClient,
    deps: ServerDeps,
    username: String,
    password: String = "test-password-1",
    empireId: Int? = null,
): Int {
    val accountId = deps.accounts.create(username, password)
    if (empireId != null) deps.accounts.linkEmpire(accountId, empireId)
    val resp = client.post("/auth/login") {
        contentType(ContentType.Application.Json)
        setBody("""{"username":"$username","password":"$password"}""")
    }
    check(resp.status == HttpStatusCode.OK) { "loginAs($username) failed: ${resp.status}" }
    return accountId
}

/**
 * An [Events] that keeps what it was told to send, so a test can assert that something was
 * announced (issue #935).
 *
 * A subclass rather than a real WebSocket client: the broadcast is one call on one seam, and
 * pulling in `ktor-client-websockets` — a dependency the server does not otherwise need — to watch
 * it arrive would cost the build more than the assertion is worth.
 */
class RecordingEvents : Events() {
    val sent = mutableListOf<String>()

    override suspend fun broadcast(json: String) {
        sent += json
        super.broadcast(json)
    }
}
