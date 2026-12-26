package er.server

import er.sim.TickReport
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull

/**
 * Exercises `genworld`/`create-account` via the extracted testable functions ([runGenworld],
 * [runCreateAccount]) against the shared `TestDb` container, rather than spawning a real JVM
 * process for [main]/[dispatch] — `runServe` (the third subcommand) blocks forever running a real
 * server and isn't covered here; it's exercised by hand/deploy instead.
 */
class MainTest {
    private val cfg = TestDb.config()
    private val ds = TestDb.dataSource
    private val repo = WorldRepo(ds)
    private val accounts = Accounts(ds)

    /** Cleans the shared container's tables so leftover rows from other test classes/runs can't
     *  change `latestSnapshot()`/`byUsername()` results. */
    @BeforeTest fun cleanTables() {
        ds.connection.use { c ->
            c.createStatement().use { st ->
                st.execute("DELETE FROM orders")
                st.execute("DELETE FROM ticks")
                st.execute("DELETE FROM accounts")
            }
        }
    }

    @Test fun `genworld generates and saves tick 0, then refuses a second call`() {
        assertEquals(0, runGenworld(cfg, ds))

        val world = repo.latestSnapshot()
        assertNotNull(world)
        assertEquals(0L, world.tick)
        assertEquals(cfg.worldWidth, world.width)
        assertEquals(cfg.worldHeight, world.height)

        assertEquals(1, runGenworld(cfg, ds), "second genworld call must refuse, not overwrite")
    }

    @Test fun `create-account refuses when no world exists yet`() {
        assertEquals(1, runCreateAccount(cfg, ds, "nobody", "pw-12345", "Empire"))
        assertNull(accounts.byUsername("nobody"))
    }

    @Test fun `create-account creates the account, spawns an empire, and advances the tick`() {
        runGenworld(cfg, ds)
        val tickBefore = repo.latestSnapshot()!!.tick

        assertEquals(0, runCreateAccount(cfg, ds, "georg", "hunter22", "Georgia"))

        val account = accounts.byUsername("georg")
        assertNotNull(account)
        assertNotNull(account.empireId)

        val world = repo.latestSnapshot()!!
        assertEquals(tickBefore + 1, world.tick)

        val empire = world.empire(account.empireId)
        assertNotNull(empire)
        assertEquals("Georgia", empire.name)
        assertFalse(empire.eliminated)
        assertEquals(5000, empire.treasury)
    }

    @Test fun `create-account refuses a second call for a username with a still-alive empire`() {
        runGenworld(cfg, ds)
        runCreateAccount(cfg, ds, "alive-player", "pw-12345", "Alivia")

        assertEquals(
            1,
            runCreateAccount(cfg, ds, "alive-player", "pw-12345", "Alivia2"),
            "must refuse: the account's empire is still alive",
        )
    }

    @Test fun `create-account respawns and re-links an eliminated account's empire`() {
        runGenworld(cfg, ds)
        runCreateAccount(cfg, ds, "eliminated-player", "pw-12345", "Doomed")

        var world = repo.latestSnapshot()!!
        val originalAccount = accounts.byUsername("eliminated-player")!!
        val originalEmpire = world.empire(originalAccount.empireId!!)!!
        originalEmpire.eliminated = true
        world.tick += 1
        val eliminationReport = TickReport(world.tick)
        eliminationReport.empire(originalEmpire.id).notes.add("eliminated")
        repo.saveTick(world, eliminationReport, tickCompletedJson(world.tick, eliminationReport), emptyList())

        assertEquals(0, runCreateAccount(cfg, ds, "eliminated-player", "pw-12345", "Reborn"))

        val respawnedAccount = accounts.byUsername("eliminated-player")!!
        assertNotEquals(originalAccount.empireId, respawnedAccount.empireId, "must re-link to a fresh empire id")

        val finalWorld = repo.latestSnapshot()!!
        val newEmpire = finalWorld.empire(respawnedAccount.empireId!!)!!
        assertEquals("Reborn", newEmpire.name)
        assertFalse(newEmpire.eliminated)

        val oldEmpireStillThere = finalWorld.empire(originalEmpire.id)
        assertNotNull(oldEmpireStillThere)
        assertEquals(true, oldEmpireStillThere.eliminated)
    }
}

/**
 * [dispatch]'s own argument-parsing, isolated from the subcommands it dispatches to: these
 * branches (no command, unknown command, too few `create-account` args) all return before
 * touching config or the database, so they need neither [TestDb] nor a real Postgres connection.
 */
class DispatchTest {
    @Test fun `no command prints usage and exits 1`() {
        assertEquals(1, dispatch(arrayOf()))
    }

    @Test fun `unknown command prints usage and exits 1`() {
        assertEquals(1, dispatch(arrayOf("not-a-real-command")))
    }

    @Test fun `create-account with too few args prints usage and exits 1`() {
        assertEquals(1, dispatch(arrayOf("create-account")))
        assertEquals(1, dispatch(arrayOf("create-account", "onlyuser")))
        assertEquals(1, dispatch(arrayOf("create-account", "user", "pw")))
    }
}

/**
 * `ER_SEED_TEST_USERS` parsing, isolated from the database: pure string handling, so no [TestDb].
 */
class SeedTestUsersParseTest {
    @Test fun `an empty or blank spec seeds nothing`() {
        assertEquals(emptyList(), parseSeedTestUsers(""))
        assertEquals(emptyList(), parseSeedTestUsers("   "))
    }

    @Test fun `parses comma-separated username colon password colon empire triples`() {
        assertEquals(
            listOf(
                SeedUser("georg", "seedpw-1", "Georg"),
                SeedUser("opponent", "seedpw-2222", "Opponent"),
            ),
            parseSeedTestUsers("georg:seedpw-1:Georg,opponent:seedpw-2222:Opponent"),
        )
    }

    @Test fun `tolerates surrounding whitespace around entries and fields`() {
        assertEquals(
            listOf(SeedUser("georg", "seedpw-1", "Georg")),
            parseSeedTestUsers("  georg : seedpw-1 : Georg  "),
        )
    }

    @Test fun `skips malformed entries rather than failing the whole spec`() {
        assertEquals(
            listOf(SeedUser("ok", "pw", "Empire")),
            parseSeedTestUsers("no-colons,too:few,ok:pw:Empire,::"),
        )
    }
}

/**
 * Startup seeding ([runSeedTestUsers]) against the shared `TestDb` container. Exercised directly
 * rather than through [runServe], which blocks forever running a real server — same approach the
 * [MainTest] cases above take for `genworld`/`create-account`.
 */
class SeedTestUsersTest {
    private val cfg = TestDb.config()
    private val ds = TestDb.dataSource
    private val repo = WorldRepo(ds)
    private val accounts = Accounts(ds)

    private val users = listOf(
        SeedUser("seed-georg", "seedpw-1", "Georg"),
        SeedUser("seed-opponent", "seedpw-2222", "Opponent"),
    )

    @BeforeTest fun cleanTables() {
        ds.connection.use { c ->
            c.createStatement().use { st ->
                st.execute("DELETE FROM orders")
                st.execute("DELETE FROM ticks")
                st.execute("DELETE FROM accounts")
            }
        }
    }

    @Test fun `a fresh seed creates every account with a living empire, in one synthetic tick`() {
        runGenworld(cfg, ds)
        val world = repo.latestSnapshot()!!
        val tickBefore = world.tick

        assertEquals(true, runSeedTestUsers(cfg, repo, accounts, world, users), "should report a change")

        assertEquals(tickBefore + 1, world.tick, "one synthetic tick for the whole seed run")
        for (user in users) {
            val account = accounts.byUsername(user.username)
            assertNotNull(account, "${user.username} should exist")
            val empire = world.empire(account.empireId!!)
            assertNotNull(empire)
            assertEquals(user.empireName, empire.name)
            assertFalse(empire.eliminated)
            assertNotNull(accounts.verify(user.username, user.password), "seeded password should work")
        }
        // The seeded empires must be in the PERSISTED world too, not just the in-RAM one.
        val persisted = repo.latestSnapshot()!!
        assertEquals(world.tick, persisted.tick)
        for (user in users) {
            val empireId = accounts.byUsername(user.username)!!.empireId!!
            assertNotNull(persisted.empire(empireId))
        }
    }

    @Test fun `a second run is a no-op - no new tick, password untouched, login still works`() {
        runGenworld(cfg, ds)
        val first = repo.latestSnapshot()!!
        runSeedTestUsers(cfg, repo, accounts, first, users)
        val tickAfterFirst = first.tick
        val empireIds = users.map { accounts.byUsername(it.username)!!.empireId }

        val second = repo.latestSnapshot()!!
        assertEquals(false, runSeedTestUsers(cfg, repo, accounts, second, users), "nothing changed")

        assertEquals(tickAfterFirst, second.tick, "a no-op restart must not advance the tick")
        assertEquals(tickAfterFirst, repo.latestSnapshot()!!.tick)
        assertEquals(empireIds, users.map { accounts.byUsername(it.username)!!.empireId }, "same empires")
        for (user in users) {
            assertNotNull(accounts.verify(user.username, user.password), "password must be untouched")
        }
    }

    @Test fun `an eliminated empire is respawned and re-linked, keeping the same account`() {
        runGenworld(cfg, ds)
        val world = repo.latestSnapshot()!!
        runSeedTestUsers(cfg, repo, accounts, world, users)

        val account = accounts.byUsername("seed-georg")!!
        val doomedEmpireId = account.empireId!!
        world.empire(doomedEmpireId)!!.eliminated = true
        world.tick += 1
        val elimination = TickReport(world.tick)
        elimination.empire(doomedEmpireId).notes.add("eliminated")
        repo.saveTick(world, elimination, tickCompletedJson(world.tick, elimination), emptyList())

        val reloaded = repo.latestSnapshot()!!
        assertEquals(true, runSeedTestUsers(cfg, repo, accounts, reloaded, users), "respawn is a change")

        val after = accounts.byUsername("seed-georg")!!
        assertEquals(account.id, after.id, "same account row")
        assertNotEquals(doomedEmpireId, after.empireId, "re-linked to a fresh empire")
        assertFalse(reloaded.empire(after.empireId!!)!!.eliminated)
        assertNotNull(accounts.verify("seed-georg", "seedpw-1"), "respawn must not touch the password")
    }

    @Test fun `an empty user list neither changes nor persists anything`() {
        runGenworld(cfg, ds)
        val world = repo.latestSnapshot()!!
        val tickBefore = world.tick

        assertEquals(false, runSeedTestUsers(cfg, repo, accounts, world, emptyList()))
        assertEquals(tickBefore, repo.latestSnapshot()!!.tick)
    }
}
