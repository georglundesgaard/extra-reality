package er.server

import er.sim.ReportEvent
import er.sim.TickReport
import er.sim.WorldState
import nl.martijndwars.webpush.Notification
import nl.martijndwars.webpush.PushService
import nl.martijndwars.webpush.Subscription
import org.slf4j.LoggerFactory
import java.security.Security

private val logger = LoggerFactory.getLogger("er.server.Push")

/**
 * The high-signal policy (round-6 Task 6), pure: one line for a report that carries an event a
 * player would want a phone buzz for — an own force in battle, an own force destroyed, ground
 * lost to a named rival, any elimination — and null for everything else. Movement, economy,
 * quiet ticks: never a notification. One LINE, not a story: the client's Log tells the story,
 * the push only says "something happened, come look".
 */
fun pushWorthy(tick: Long, ownEmpireId: Int, report: TickReport, world: WorldState): String? {
    val own = report.perEmpire[ownEmpireId] ?: return null
    val parts = mutableListOf<String>()

    val battles = own.events.filterIsInstance<ReportEvent.BattleTick>()
    if (battles.isNotEmpty()) {
        val losses = battles.sumOf { it.lossTaken }
        parts += if (battles.size == 1) "a force in battle (−$losses)" else "${battles.size} forces in battle (−$losses)"
    }

    val destroyed = own.events.filterIsInstance<ReportEvent.ForceDestroyed>().filter { it.empireId == ownEmpireId }
    if (destroyed.isNotEmpty()) {
        parts += if (destroyed.size == 1) "a force destroyed" else "${destroyed.size} forces destroyed"
    }

    val losses = own.events.filterIsInstance<ReportEvent.TerritoryExchange>().filter { it.lostToThem > 0 }
    for (ex in losses) {
        val rival = world.empire(ex.empireId)?.name ?: "a rival"
        parts += "you lost ${ex.lostToThem} ${if (ex.lostToThem == 1) "hex" else "hexes"} to $rival"
    }

    for (el in own.events.filterIsInstance<ReportEvent.EmpireEliminated>()) {
        parts += if (el.empireId == ownEmpireId) "your empire has fallen"
        else "${world.empire(el.empireId)?.name ?: "an empire"} has been eliminated"
    }

    if (parts.isEmpty()) return null
    return "Tick $tick: ${parts.joinToString("; ")}"
}

/** What one delivery attempt came to. GONE means the endpoint said 404/410 — prune the row. */
enum class PushOutcome { DELIVERED, GONE, FAILED }

/** The delivery seam: tests inject a recording fake; production wires [WebPushSender]. */
interface PushSender {
    fun send(subscription: PushSubscription, payload: String): PushOutcome
}

/** The real RFC 8291/8292 sender. Constructed only when all three VAPID values are set. */
class WebPushSender(publicKey: String, privateKey: String, subject: String) : PushSender {
    // DECLARATION ORDER IS EXECUTION ORDER: this init must stay ABOVE the `service` property.
    // PushService's constructor asks JCA for the "BC" provider, and with the registration
    // declared below it the server crash-looped on its first boot with VAPID keys set —
    // production's first boot, caught on dev by #274's playtest-before-launch step (#329).
    // Idempotent and in the sender rather than Main: the sender owns its dependency, so a test
    // constructing it alone must work too.
    init {
        if (Security.getProvider("BC") == null) {
            Security.addProvider(org.bouncycastle.jce.provider.BouncyCastleProvider())
        }
    }

    private val service = PushService(publicKey, privateKey, subject)

    override fun send(subscription: PushSubscription, payload: String): PushOutcome {
        return try {
            val response = service.send(
                Notification(
                    Subscription(subscription.endpoint, Subscription.Keys(subscription.p256dh, subscription.auth)),
                    payload,
                )
            )
            when (response.statusLine.statusCode) {
                in 200..299 -> PushOutcome.DELIVERED
                404, 410 -> PushOutcome.GONE
                else -> PushOutcome.FAILED
            }
        } catch (e: Exception) {
            logger.warn("push send failed for {}: {}", subscription.endpoint.take(40), e.message)
            PushOutcome.FAILED
        }
    }
}

/**
 * The per-tick dispatch: ONE notification's worth per account per tick however many high-signal
 * events its report carries, fanned out to EVERY subscription the account holds (Georg's ruling
 * on PR #259: a phone and a laptop both buzz — the earlier oldest-row-only reading went quiet on
 * exactly the devices players add second). 410/404 prunes each dead row independently, and
 * nothing thrown in here may ever fail the tick — the scheduler wraps the hook, and this class
 * also refuses to let one bad subscription stop the rest.
 */
open class PushDispatcher(
    private val subscriptions: PushSubscriptions,
    private val sender: PushSender,
) {
    open fun afterTick(world: WorldState, report: TickReport) {
        val worklist = subscriptions.allDeliverable()
        val payloadByAccount = mutableMapOf<Int, String?>()
        for (sub in worklist) {
            val empireId = sub.empireId ?: continue
            val payload = payloadByAccount.getOrPut(sub.accountId) {
                pushWorthy(world.tick, empireId, report, world)
            } ?: continue
            try {
                if (sender.send(sub, payload) == PushOutcome.GONE) {
                    subscriptions.delete(sub.endpoint)
                    logger.info("pruned gone push endpoint for account {}", sub.accountId)
                }
            } catch (e: Exception) {
                logger.warn("push dispatch failed for account {}: {}", sub.accountId, e.message)
            }
        }
    }
}
