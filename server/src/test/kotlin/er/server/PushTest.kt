package er.server

import er.sim.MapGen
import er.sim.ReportEvent
import er.sim.TickReport
import er.sim.pass.ForceKind
import io.ktor.client.plugins.cookies.HttpCookies
import io.ktor.client.request.delete
import io.ktor.client.request.header
import io.ktor.client.request.post
import io.ktor.client.request.setBody
import io.ktor.http.HttpStatusCode
import io.ktor.server.testing.testApplication
import kotlinx.coroutines.runBlocking
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

class PushTest {
    private val world = MapGen.generate(42L, 200, 140).also {
        it.empires += er.sim.Empire(1, "Aurelia", 100, 500)
        it.empires += er.sim.Empire(2, "Redmark", 200, 500)
    }

    private fun report(vararg events: ReportEvent): TickReport {
        val r = TickReport(2400)
        r.empire(1).events += events
        return r
    }

    // --- the high-signal policy, pure ------------------------------------------------------

    @Test fun `an own battle is push-worthy, with the tick and the losses`() {
        val line = pushWorthy(2401, 1, report(
            ReportEvent.BattleTick(ForceKind.ARMY, 7, 12, 88, emptyList(), hex = 0)
        ), world)
        assertEquals("Tick 2401: a force in battle (−12)", line)
    }

    @Test fun `an own force destroyed is push-worthy`() {
        val line = pushWorthy(2401, 1, report(
            ReportEvent.ForceDestroyed(1, ForceKind.ARMY, 7, 100, listOf(2))
        ), world)
        assertEquals("Tick 2401: a force destroyed", line)
    }

    @Test fun `ground lost to a rival is push-worthy and names them`() {
        val line = pushWorthy(2401, 1, report(
            ReportEvent.TerritoryExchange(2, takenFromThem = 0, lostToThem = 210)
        ), world)
        assertEquals("Tick 2401: you lost 210 hexes to Redmark", line)
    }

    @Test fun `an elimination is push-worthy — theirs and yours`() {
        assertEquals("Tick 2401: Redmark has been eliminated",
            pushWorthy(2401, 1, report(ReportEvent.EmpireEliminated(2)), world))
        assertEquals("Tick 2401: your empire has fallen",
            pushWorthy(2401, 1, report(ReportEvent.EmpireEliminated(1)), world))
    }

    @Test fun `a quiet tick, movement, economy, and ground TAKEN are not push-worthy`() {
        assertNull(pushWorthy(2401, 1, TickReport(2400), world))
        assertNull(pushWorthy(2401, 1, report(
            ReportEvent.ArmyMoved(7, 100, 101, 3, 4),
            ReportEvent.Economy(500, 300, 1800, false),
            ReportEvent.TerritoryExchange(2, takenFromThem = 9, lostToThem = 0),
        ), world))
    }

    @Test fun `several high-signal events compose ONE line`() {
        val line = pushWorthy(2401, 1, report(
            ReportEvent.BattleTick(ForceKind.ARMY, 7, 12, 88, emptyList(), hex = 0),
            ReportEvent.BattleTick(ForceKind.GARRISON, 9, 4, 46, emptyList(), hex = 0),
            ReportEvent.TerritoryExchange(2, takenFromThem = 0, lostToThem = 3),
        ), world)
        assertEquals("Tick 2401: 2 forces in battle (−16); you lost 3 hexes to Redmark", line)
    }

    // --- the dispatcher --------------------------------------------------------------------

    private class RecordingSender(
        private val outcome: PushOutcome = PushOutcome.DELIVERED,
        private val perEndpoint: Map<String, PushOutcome> = emptyMap(),
    ) : PushSender {
        val sends = mutableListOf<Pair<String, String>>() // endpoint to payload
        override fun send(subscription: PushSubscription, payload: String): PushOutcome {
            sends += subscription.endpoint to payload
            return perEndpoint[subscription.endpoint] ?: outcome
        }
    }

    private fun cleanPush(deps: ServerDeps) {
        deps.ds.connection.use { c ->
            c.createStatement().use { st ->
                st.execute("DELETE FROM push_subscriptions")
                st.execute("DELETE FROM accounts")
            }
        }
    }

    @Test fun `one send per account per tick, and only to accounts with a push-worthy report`() {
        val deps = testDeps()
        cleanPush(deps)
        deps.world.state.empires += er.sim.Empire(1, "Aurelia", 100, 500)
        deps.world.state.empires += er.sim.Empire(2, "Redmark", 200, 500)
        val subs = PushSubscriptions(deps.ds)
        val eventful = deps.accounts.create("push-a", "pw"); deps.accounts.linkEmpire(eventful, 1)
        val quiet = deps.accounts.create("push-b", "pw"); deps.accounts.linkEmpire(quiet, 2)
        subs.upsert(eventful, "https://push.example/a", "k", "s")
        subs.upsert(quiet, "https://push.example/b", "k", "s")
        val sender = RecordingSender()
        val r = TickReport(deps.world.state.tick)
        r.empire(1).events += ReportEvent.BattleTick(ForceKind.ARMY, 7, 12, 88, emptyList(), hex = 0)
        r.empire(1).events += ReportEvent.ForceDestroyed(1, ForceKind.ARMY, 8, 100, listOf(2))
        r.empire(1).events += ReportEvent.TerritoryExchange(2, 0, 3)

        PushDispatcher(subs, sender).afterTick(deps.world.state, r)

        assertEquals(1, sender.sends.size, "three events, ONE notification; the quiet account none")
        assertEquals("https://push.example/a", sender.sends.single().first)
        assertTrue("in battle" in sender.sends.single().second)
    }

    @Test fun `two devices on one account BOTH receive the tick's one notification`() {
        // Georg's ruling on the device question (2026-08-27): one notification's WORTH per
        // account per tick, fanned out to every subscription the account holds — a player with
        // a phone and a laptop expects both to buzz, and the earlier oldest-row-only reading
        // hardens exactly as people subscribe second devices.
        val deps = testDeps()
        cleanPush(deps)
        deps.world.state.empires += er.sim.Empire(1, "Aurelia", 100, 500)
        val subs = PushSubscriptions(deps.ds)
        val a = deps.accounts.create("push-e", "pw"); deps.accounts.linkEmpire(a, 1)
        subs.upsert(a, "https://push.example/phone", "k", "s")
        subs.upsert(a, "https://push.example/laptop", "k", "s")
        val sender = RecordingSender()
        val r = TickReport(deps.world.state.tick)
        r.empire(1).events += ReportEvent.BattleTick(ForceKind.ARMY, 7, 12, 88, emptyList(), hex = 0)

        PushDispatcher(subs, sender).afterTick(deps.world.state, r)

        assertEquals(
            setOf("https://push.example/phone", "https://push.example/laptop"),
            sender.sends.map { it.first }.toSet(),
            "every subscription gets the buzz",
        )
        assertEquals(1, sender.sends.map { it.second }.toSet().size, "…but it is ONE payload's worth")
    }

    @Test fun `a dead endpoint is pruned independently — the phone's 410 never silences the laptop`() {
        val deps = testDeps()
        cleanPush(deps)
        deps.world.state.empires += er.sim.Empire(1, "Aurelia", 100, 500)
        val subs = PushSubscriptions(deps.ds)
        val a = deps.accounts.create("push-f", "pw"); deps.accounts.linkEmpire(a, 1)
        subs.upsert(a, "https://push.example/dead-phone", "k", "s")
        subs.upsert(a, "https://push.example/live-laptop", "k", "s")
        val sender = RecordingSender(perEndpoint = mapOf("https://push.example/dead-phone" to PushOutcome.GONE))
        val r = TickReport(deps.world.state.tick)
        r.empire(1).events += ReportEvent.BattleTick(ForceKind.ARMY, 7, 12, 88, emptyList(), hex = 0)

        PushDispatcher(subs, sender).afterTick(deps.world.state, r)

        assertTrue(sender.sends.any { it.first == "https://push.example/live-laptop" }, "laptop still buzzed")
        assertEquals(
            listOf("https://push.example/live-laptop"),
            subs.allDeliverable().map { it.endpoint },
            "only the dead row is pruned",
        )
    }

    @Test fun `the real WebPushSender registers BouncyCastle itself, before constructing PushService`() {
        // Launch blocker #329: production's first boot with ER_VAPID_* set crash-looped on
        // `NoSuchProviderException: no such provider: BC`. The idempotent registration EXISTED —
        // but as an init block declared AFTER the `service` property, and Kotlin runs property
        // initializers and init blocks in declaration order, so PushService constructed one step
        // before the provider registered. The fake-sender suite never ran this constructor;
        // keyless environments never construct it at all — the crash lived only in the exact
        // configuration launch needs. Provider removed first so the pin holds regardless of what
        // ran before it in this JVM.
        java.security.Security.removeProvider("BC")

        val sender = WebPushSender(
            publicKey = "BH6pincMbzgaWHtfz4OJt8xE0l1DrY0ZkeOdJCFqtm1WqI7HJTGTY9OohLqupFDMopIpTyeRQ-f1xw5pKrIHOxU",
            privateKey = "N-NPTC8mfPL-wCkEtNPU5U6Elcjs8wIhg0guYelzhDs",
            subject = "mailto:xr-test@example.com",
        )

        // Encryption is pre-network: sending to an unroutable endpoint exercises the full crypto
        // path (ECDH against the subscriber key, payload encryption, VAPID signing) and only then
        // fails on the connection, which send()'s catch turns into FAILED. Anything thrown OUT of
        // send() fails this test — and before the fix, the construction above already throws.
        val outcome = sender.send(
            PushSubscription(
                accountId = 1,
                endpoint = "http://127.0.0.1:9/push",
                p256dh = "BDpZVn3y4pxRpClgE-zotzS1teBzrE7aIJuJWs87d5NjeAkpGWPge6GTtiqRpfUoLn2fbNo356ALiAe5B4ainek",
                auth = "-oQfBwoaCDuHtemwKI2u1Q",
                empireId = 1,
            ),
            "Tick 1: a force in battle",
        )
        assertEquals(PushOutcome.FAILED, outcome)
    }

    @Test fun `a GONE outcome prunes the subscription row`() {
        val deps = testDeps()
        cleanPush(deps)
        deps.world.state.empires += er.sim.Empire(1, "Aurelia", 100, 500)
        val subs = PushSubscriptions(deps.ds)
        val a = deps.accounts.create("push-c", "pw"); deps.accounts.linkEmpire(a, 1)
        subs.upsert(a, "https://push.example/gone", "k", "s")
        val r = TickReport(deps.world.state.tick)
        r.empire(1).events += ReportEvent.BattleTick(ForceKind.ARMY, 7, 12, 88, emptyList(), hex = 0)

        PushDispatcher(subs, RecordingSender(PushOutcome.GONE)).afterTick(deps.world.state, r)

        assertTrue(subs.allDeliverable().isEmpty(), "410 must prune the dead endpoint")
    }

    @Test fun `a throwing dispatcher is a push WARN, never the runbook's tick-failed ERROR`() = runBlocking {
        // The guard's real contract is the LOG, not the tick number (review on PR #259): the
        // world is published before the hook runs and the outer catch swallows anyway, so the
        // tick advances with or without the inner try. What the inner try prevents is a push
        // outage emitting 'ERROR tick failed' every boundary — the exact line #235 made the
        // runbook's health signal — sending an operator hunting a pipeline bug during what is
        // really a push-provider outage.
        val deps = testDeps()
        deps.ds.connection.use { c -> c.createStatement().use { it.execute("DELETE FROM ticks") } }
        val logger = org.slf4j.LoggerFactory.getLogger(TickScheduler::class.java)
            as ch.qos.logback.classic.Logger
        val appender = ch.qos.logback.core.read.ListAppender<ch.qos.logback.classic.spi.ILoggingEvent>()
        appender.start()
        logger.addAppender(appender)
        try {
            val scheduler = TickScheduler(
                deps.cfg, deps.world, deps.repo, deps.events,
                worldMutex = kotlinx.coroutines.sync.Mutex(), pushDispatcher = ExplodingDispatcher(deps),
            )
            scheduler.runOneTickSafely()
        } finally {
            logger.detachAppender(appender)
        }
        assertTrue(deps.world.state.tick > 0, "the tick must commit and publish despite the push failure")
        val messages = appender.list.map { "${it.level} ${it.formattedMessage}" }
        assertTrue(messages.none { it.startsWith("ERROR") && "tick failed" in it },
            "a push failure must never be mislogged as the tick failing: $messages")
        assertTrue(messages.any { it.startsWith("WARN") && "push dispatch failed" in it },
            "the push failure itself must be visible as a WARN: $messages")
    }

    private class ExplodingDispatcher(deps: ServerDeps) :
        PushDispatcher(PushSubscriptions(deps.ds), object : PushSender {
            override fun send(subscription: PushSubscription, payload: String) = PushOutcome.DELIVERED
        }) {
        override fun afterTick(world: er.sim.WorldState, report: TickReport) =
            throw IllegalStateException("push infra down")
    }

    // --- the routes ------------------------------------------------------------------------

    @Test fun `subscribe upserts by endpoint and unsubscribe removes it`() = testApplication {
        val deps = testDeps()
        cleanPush(deps)
        deps.accounts.create("push-d", "pw12345")
        application { module(deps) }
        val session = createClient { install(HttpCookies) }
        session.post("/auth/login") {
            header("Content-Type", "application/json")
            setBody("""{"username":"push-d","password":"pw12345"}""")
        }

        val subscribe = suspend {
            session.post("/push/subscription") {
                header("Content-Type", "application/json")
                setBody("""{"endpoint":"https://push.example/d","keys":{"p256dh":"k1","auth":"s1"}}""")
            }
        }
        assertEquals(HttpStatusCode.OK, subscribe().status)
        assertEquals(HttpStatusCode.OK, subscribe().status) // same endpoint: upsert, not a 500
        assertEquals(1, PushSubscriptions(deps.ds).allDeliverable().size)

        val res = session.delete("/push/subscription") {
            header("Content-Type", "application/json")
            setBody("""{"endpoint":"https://push.example/d"}""")
        }
        assertEquals(HttpStatusCode.NoContent, res.status)
        assertEquals(0, PushSubscriptions(deps.ds).allDeliverable().size)
    }

    @Test fun `subscription routes are session-gated`() = testApplication {
        val deps = testDeps()
        application { module(deps) }
        val res = client.post("/push/subscription") {
            header("Content-Type", "application/json")
            setBody("""{"endpoint":"https://push.example/x","keys":{"p256dh":"k","auth":"s"}}""")
        }
        assertEquals(HttpStatusCode.Unauthorized, res.status)
    }
}
