package er.sim

import er.sim.pass.ForceKind
import java.util.SplittableRandom
import kotlin.test.Test
import kotlin.test.assertEquals

/**
 * One war of pure infantry. Recorded on main before round 11 gave armies unit types, and recorded
 * again once, on 2027-01-01, for ruling D39: a realm that does not own its capital hex cannot
 * reinforce. The two wars are the same through the war's 12th tick and part on its 13th, at the
 * order `the war's first reinforce on a capital hex its realm does not own` names. Nothing else
 * may move these constants.
 */
private const val PARITY_DIGEST = 1606487515777004732L

/** The running digest after every [CHECKPOINT_TICKS] ticks: names the first stretch that diverged. */
private val PARITY_CHECKPOINTS: List<Long> = listOf(
    -6658334861626738565L,
    8936904293587471852L,
    -8282166443722014654L,
    -1681671165484399008L,
    -7869535827976514508L,
    -4922833070008032933L,
    -6839378055305676155L,
    1606487515777004732L,
)

private const val WAR_TICKS = 200
private const val CHECKPOINT_TICKS = 25
private const val MAP_WIDTH = 60
private const val MAP_HEIGHT = 40

class ParityWarTest {
    @Test fun `today's war, tick for tick`() {
        val (digest, checkpoints, seen) = war()
        assertEquals(
            setOf(
                "battle:army", "battle:garrison", "battle:army+garrison", "destroyed",
                "bankrupt", "army lost to bankruptcy", "army of 400", "recruit", "cannot afford",
                "march over rough ground", "reinforce", "disband_army", "eliminated",
            ),
            seen,
        )
        assertEquals(PARITY_CHECKPOINTS, checkpoints)
        assertEquals(PARITY_DIGEST, digest)
    }

    @Test fun `the war is the same war twice`() = assertEquals(war(), war())

    /**
     * D39 (2027-01-01) refuses a reinforce by a realm that does not own its capital hex. This is the
     * first such order in the war, and so the tick from which the war recorded before round 11 and
     * the war recorded for D39 are two wars.
     */
    @Test fun `the war's first reinforce on a capital hex its realm does not own`() {
        val s = battlefield()
        val rng = SplittableRandom(3L)
        val t = Tuning(stockMax = 1_000_000)
        for (tick in 1..WAR_TICKS) {
            val orders = s.empires.filter { !it.eliminated }.flatMap { ordersOf(s, it, rng) }
            val order = orders.filterIsInstance<ReinforceArmy>().firstOrNull { o ->
                s.empire(o.empireId)!!.let { s.owner[it.capitalHex] != it.id }
            }
            if (order == null) { TickPipeline.tick(s, orders, t); continue }

            val realm = s.empire(order.empireId)!!
            val army = s.armies.first { it.id == order.armyId }
            val foreign = s.armies.filter { it.hex == realm.capitalHex && it.empireId != realm.id }
            assertEquals(
                listOf(
                    13, "Dunmark", 48, listOf(82, 0, 0), "Cascade",
                    listOf("Cascade" to 378, "Aurora" to 11), listOf("Dunmark" to 76),
                ),
                listOf(
                    tick, realm.name, army.size, order.counts, s.empire(s.owner[realm.capitalHex])!!.name,
                    foreign.map { s.empire(it.empireId)!!.name to it.size },
                    s.garrisons.filter { it.hex == realm.capitalHex }.map { s.empire(it.empireId)!!.name to it.strength },
                ),
            )
            val r = TickPipeline.tick(s, orders, t)
            val told = r.empire(realm.id).events.mapNotNull {
                when (it) {
                    is ReportEvent.OrderApplied -> if (it.orderType == "reinforce") "applied" else null
                    is ReportEvent.OrderRejected -> if (it.orderType == "reinforce") it.reason else null
                    else -> null
                }
            }
            assertEquals(listOf("capital not owned"), told)
            return
        }
        error("the war holds no such order")
    }

    private data class War(val digest: Long, val checkpoints: List<Long>, val seen: Set<String>)

    private fun war(): War {
        val s = battlefield()
        val rng = SplittableRandom(3L)
        val t = Tuning(stockMax = 1_000_000)
        val digest = Digest()
        val checkpoints = mutableListOf<Long>()
        val seen = mutableSetOf<String>()
        for (tick in 1..WAR_TICKS) {
            val orders = s.empires.filter { !it.eliminated }.flatMap { ordersOf(s, it, rng) }
            val largeBefore = largeArmies(s)
            val r = TickPipeline.tick(s, orders, t)
            if (largeArmies(s).any { it in largeBefore }) seen += "army of 400"
            for (realmId in r.perEmpire.keys.sorted()) {
                for (event in r.empire(realmId).events) witness(s, event, seen)
            }
            digest.world(s)
            digest.reports(r)
            if (tick % CHECKPOINT_TICKS == 0) checkpoints += digest.value
        }
        return War(digest.value, checkpoints, seen)
    }

    // --- The map ------------------------------------------------------------------------------

    /**
     * Plains with slanting bands of forest and hills, a mountain wall down the middle with a gap,
     * and a lake to the west of it. Integer arithmetic only: MapGen's elevation noise is floating
     * point, and this war has to be the same on every machine.
     */
    private fun battlefield(): WorldState {
        val s = WorldState.empty(MAP_WIDTH, MAP_HEIGHT, 2711L)
        for (h in 0 until s.size) {
            val x = Hexes.x(h, s.width); val y = Hexes.y(h, s.width)
            val lakeX = x - 19; val lakeY = y - 20
            s.terrain[h] = when {
                lakeX * lakeX + lakeY * lakeY <= 12 -> Terrain.WATER
                x in 29..30 && y !in 16..23 -> Terrain.MOUNTAIN
                (x + 2 * y) % 11 < 2 -> Terrain.FOREST
                (3 * x + y) % 13 < 2 -> Terrain.HILLS
                else -> Terrain.PLAINS
            }.toByte()
        }
        realm(s, 1, "Aurora", Hexes.id(10, 9, s.width), treasury = 16_000)
        realm(s, 2, "Borealis", Hexes.id(49, 9, s.width), treasury = 14_000)
        realm(s, 3, "Cascade", Hexes.id(10, 31, s.width), treasury = 60)
        // Cascade starts with an army it cannot pay, and a small one that bankruptcy will finish.
        val camp = Hexes.id(8, 33, s.width)
        s.armies += Army(s.nextEntityId++, 3, camp, 900)
        s.armies += Army(s.nextEntityId++, 3, camp, 6)
        realm(s, 4, "Dunmark", Hexes.id(49, 31, s.width), treasury = 15_000)
        return s
    }

    private fun realm(s: WorldState, id: Int, name: String, capital: Int, treasury: Int) {
        s.terrain[capital] = Terrain.PLAINS.toByte()
        s.empires += Empire(id, name, capital, treasury)
        for (h in 0 until s.size) {
            if (s.terrain[h].toInt() == Terrain.WATER || Hexes.distance(capital, h, s.width) > 8) continue
            s.owner[h] = id
            s.control[h] = 150.toByte()
        }
        s.armies += Army(s.nextEntityId++, id, capital, 100)
        s.garrisons += Garrison(s.nextEntityId++, id, capital, 200)
    }

    // --- The orders ---------------------------------------------------------------------------

    /** What one realm orders this tick. Every draw comes from [rng], in a fixed order. */
    private fun ordersOf(s: WorldState, realm: Empire, rng: SplittableRandom): List<Order> = buildList {
        val armies = s.armies.filter { it.empireId == realm.id }
        val rivals = s.empires.filter { !it.eliminated && it.id != realm.id }
        for (army in armies) {
            if (army.hex == realm.capitalHex && rng.nextInt(3) == 0) {
                add(ReinforceArmy(realm.id, army.id, 1 + rng.nextInt(220)))
            }
            if (army.path.isEmpty() && rng.nextInt(24) == 0) {
                // Mostly at a rival's capital, sometimes anywhere at all.
                val target = if (rivals.isNotEmpty() && rng.nextInt(3) != 0) {
                    rivals[rng.nextInt(rivals.size)].capitalHex
                } else {
                    rng.nextInt(s.size)
                }
                add(MoveArmy(realm.id, army.id, route(s, army.hex, target)))
            }
            if (rng.nextInt(12) == 0) add(BuildGarrison(realm.id, army.hex, 20 + rng.nextInt(120)))
            if (rng.nextInt(150) == 0) add(DisbandArmy(realm.id, army.id))
        }
        if (rng.nextInt(6) == 0) {
            // One recruit in three is a handful of men: small enough for bankruptcy to finish.
            add(RecruitArmy(realm.id, 1 + rng.nextInt(if (rng.nextInt(3) == 0) 8 else 300)))
        }
        val garrisons = s.garrisons.filter { it.empireId == realm.id }
        if (garrisons.isNotEmpty() && rng.nextInt(40) == 0) {
            add(DisbandGarrison(realm.id, garrisons[rng.nextInt(garrisons.size)].id))
        }
    }

    /** The fewest steps from [from] to [to] over ground an army can enter; empty when there are none. */
    private fun route(s: WorldState, from: Int, to: Int): List<Int> {
        val cameFrom = IntArray(s.size) { -1 }
        cameFrom[from] = from
        val queue = ArrayDeque(listOf(from))
        val around = IntArray(6)
        while (queue.isNotEmpty() && cameFrom[to] == -1) {
            val h = queue.removeFirst()
            val n = Hexes.neighbors(h, s.width, s.height, around)
            for (i in 0 until n) {
                val next = around[i]
                val terrain = s.terrain[next].toInt()
                if (terrain == Terrain.WATER || terrain == Terrain.MOUNTAIN || cameFrom[next] != -1) continue
                cameFrom[next] = h
                queue.addLast(next)
            }
        }
        if (cameFrom[to] == -1) return emptyList()
        val steps = ArrayDeque<Int>()
        var h = to
        while (h != from) {
            steps.addFirst(h)
            h = cameFrom[h]
        }
        return steps.toList()
    }

    // --- What the war must contain ------------------------------------------------------------

    /** Army and the hex it stands on, for armies of 400 or more. */
    private fun largeArmies(s: WorldState): Set<Pair<Int, Int>> =
        s.armies.filter { it.size >= 400 }.map { it.id to it.hex }.toSet()

    private fun witness(s: WorldState, event: ReportEvent, seen: MutableSet<String>) {
        when (event) {
            is ReportEvent.BattleTick -> {
                seen += if (event.kind == ForceKind.ARMY) "battle:army" else "battle:garrison"
                val bothKinds = event.opponents.groupBy { it.empireId }.values
                    .any { foes -> foes.map { it.kind }.toSet().size == 2 }
                if (bothKinds) seen += "battle:army+garrison"
            }
            is ReportEvent.ForceDestroyed -> seen += "destroyed"
            is ReportEvent.Economy -> if (event.bankrupt) seen += "bankrupt"
            is ReportEvent.ForceLost ->
                if (event.kind == ForceKind.ARMY && event.cause == "bankruptcy") seen += "army lost to bankruptcy"
            is ReportEvent.OrderApplied ->
                if (event.orderType in setOf("recruit", "reinforce", "disband_army")) seen += event.orderType
            is ReportEvent.OrderRejected ->
                if (event.orderType == "recruit" && event.reason == "cannot afford") seen += "cannot afford"
            is ReportEvent.ArmyMoved -> {
                val terrain = s.terrain[event.toHex].toInt()
                if (terrain == Terrain.FOREST || terrain == Terrain.HILLS) seen += "march over rough ground"
            }
            is ReportEvent.EmpireEliminated -> seen += "eliminated"
            else -> Unit
        }
    }

    // --- The digest ---------------------------------------------------------------------------

    /**
     * Folds integers, field by field. Never an event's `toString` or `hashCode`: those move when an
     * event gains a field, and this digest must not.
     */
    private class Digest {
        var value = 17L
            private set

        private fun fold(v: Int) { value = value * 31 + v }
        private fun fold(v: Boolean) = fold(if (v) 1 else 0)
        private fun fold(v: String) { fold(v.length); for (c in v) fold(c.code) }
        private fun fold(v: ForceKind) = fold(if (v == ForceKind.ARMY) 1 else 2)
        private fun fold(v: Int?) { fold(v != null); if (v != null) fold(v) }

        fun world(s: WorldState) {
            for (realmId in s.owner.toIntArray()) fold(realmId)
            for (control in s.control) fold(control.toInt() and 0xFF)
            fold(s.nextEntityId)
            fold(s.empires.size)
            for (e in s.empires) {
                fold(e.id); fold(e.name); fold(e.capitalHex); fold(e.treasury)
                fold(e.eliminated); fold(e.announced); fold(e.colorIndex)
            }
            fold(s.armies.size)
            for (a in s.armies) {
                fold(a.id); fold(a.empireId); fold(a.hex); fold(a.size)
                fold(a.path.size)
                for (h in a.path) fold(h)
            }
            fold(s.garrisons.size)
            for (g in s.garrisons) {
                fold(g.id); fold(g.empireId); fold(g.hex); fold(g.strength)
            }
        }

        fun reports(r: TickReport) {
            for (realmId in r.perEmpire.keys.sorted()) {
                val events = r.empire(realmId).events.filterNot {
                    it is ReportEvent.SupplyCut || it is ReportEvent.SupplyRestored || it is ReportEvent.Starving
                }
                fold(realmId); fold(events.size)
                for (event in events) event(event)
            }
        }

        private fun event(e: ReportEvent) {
            when (e) {
                is ReportEvent.BattleTick -> {
                    fold(1); fold(e.kind); fold(e.forceId); fold(e.lossTaken); fold(e.strengthAfter); fold(e.hex)
                    fold(e.opponents.size)
                    for (o in e.opponents) {
                        fold(o.empireId); fold(o.kind); fold(o.forceId); fold(o.lossInflicted); fold(o.strengthAfter)
                    }
                }
                is ReportEvent.ArmyMoved -> {
                    fold(2); fold(e.armyId); fold(e.fromHex); fold(e.toHex); fold(e.hexesRemaining); fold(e.hexesMoved)
                }
                is ReportEvent.ForceLost -> { fold(3); fold(e.kind); fold(e.forceId); fold(e.hex); fold(e.cause) }
                is ReportEvent.OrderApplied -> {
                    fold(4); fold(e.orderType); fold(e.strength); fold(e.hex); fold(e.forceId)
                }
                is ReportEvent.OrderRejected -> { fold(5); fold(e.orderType); fold(e.reason) }
                is ReportEvent.TerritoryDelta -> { fold(6); fold(e.gained); fold(e.lost) }
                is ReportEvent.TerritoryExchange -> {
                    fold(7); fold(e.empireId); fold(e.takenFromThem); fold(e.lostToThem)
                }
                is ReportEvent.Economy -> {
                    fold(8); fold(e.income); fold(e.upkeep); fold(e.treasuryAfter); fold(e.bankrupt)
                }
                is ReportEvent.EmpireEliminated -> { fold(9); fold(e.empireId) }
                is ReportEvent.EmpireCreated -> { fold(10); fold(e.empireId) }
                is ReportEvent.CityDiscovered -> {
                    fold(11); fold(e.cityId); fold(e.name); fold(e.hex); fold(e.byEmpireId)
                }
                is ReportEvent.CityCaptured -> {
                    fold(12); fold(e.cityId); fold(e.name); fold(e.hex); fold(e.toEmpireId); fold(e.fromEmpireId)
                }
                is ReportEvent.ForceDestroyed -> {
                    fold(13); fold(e.empireId); fold(e.kind); fold(e.forceId); fold(e.hex)
                    fold(e.byEmpireIds.size)
                    for (id in e.byEmpireIds) fold(id)
                }
                is ReportEvent.SupplyCut, is ReportEvent.SupplyRestored, is ReportEvent.Starving -> Unit
            }
        }
    }
}
