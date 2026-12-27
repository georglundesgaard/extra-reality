package er.sim.pass

import er.sim.Composition
import er.sim.Hexes
import er.sim.ReportEvent
import er.sim.TickReport
import er.sim.Tuning
import er.sim.WorldState

enum class ForceKind { ARMY, GARRISON }

/**
 * A force as the battle model sees it — armies and garrisons flattened into one shape so
 * engagement and attrition never have to branch on which list a combatant came from.
 *
 * A snapshot, deliberately: [size] and the two powers are the values at the start of the tick, so
 * simultaneous resolution reads pre-battle numbers no matter what order losses are applied in.
 *
 * [size] is how much force is here — it takes the losses and draws its share of a blow. The powers
 * are how hard it hits, by the kind of force it hits. A garrison has no unit types: its strength is
 * all three.
 */
data class Combatant(
    val kind: ForceKind,
    val id: Int,
    val empireId: Int,
    val hex: Int,
    val size: Int,
    val powerVsArmies: Int = size,
    val powerVsGarrisons: Int = size,
)

object BattlePass {
    /**
     * Living forces of non-eliminated empires: armies (id ascending) then garrisons (id
     * ascending). The ordering is fixed rather than incidental — every downstream step iterates
     * this list, and a deterministic sim cannot inherit the order two mutable lists happen to be
     * in.
     */
    fun combatants(s: WorldState, t: Tuning): List<Combatant> {
        val alive = s.empires.filter { !it.eliminated }.map { it.id }.toHashSet()
        val armies = s.armies
            .filter { it.empireId in alive && it.size > 0 }
            .sortedBy { it.id }
            .map {
                Combatant(
                    ForceKind.ARMY, it.id, it.empireId, it.hex, it.size,
                    powerVsArmies = Composition.powerVsArmies(it.counts, t),
                    powerVsGarrisons = Composition.powerVsGarrisons(it.counts, t),
                )
            }
        val garrisons = s.garrisons
            .filter { it.empireId in alive && it.strength > 0 }
            .sortedBy { it.id }
            .map { Combatant(ForceKind.GARRISON, it.id, it.empireId, it.hex, it.strength) }
        return armies + garrisons
    }

    /**
     * Does empire [x] hold the ground under [hex] against [own]? True when `x` owns strictly more
     * of the 7-hex disc (the hex plus its neighbours) than `own` does.
     *
     * "Strictly more" is what keeps a peaceful border quiet: a force standing on its own side
     * with an even split of the disc is not an intruder, so a shared frontier does not put every
     * facing pair into permanent battle.
     *
     * Neutral hexes count for nobody, and so do hexes off the map edge — [Hexes.neighbors]
     * returns only real neighbours, so a corner's disc is genuinely smaller rather than padded
     * with phantom neutral ground that could dilute a majority.
     */
    fun trespassing(s: WorldState, hex: Int, own: Int, x: Int): Boolean {
        val buf = IntArray(6)
        val n = Hexes.neighbors(hex, s.width, s.height, buf)
        var ownCount = 0
        var xCount = 0
        fun count(id: Int) {
            when (s.owner[id]) {
                own -> ownCount++
                x -> xCount++
            }
        }
        count(hex)
        for (i in 0 until n) count(buf[i])
        return xCount > ownCount
    }

    /**
     * Are these two close enough to fight, and is at least one of them away from home?
     *
     * Rivals within [Tuning.battleContactRadius] fight UNLESS BOTH stand at home — each holding at
     * least as much of its own 7-hex disc as the rival does, and at least one hex of it ([atHome]).
     * That keeps a shared frontier quiet, even split included, while every other pair in range fights.
     *
     * It used to require one force to be TRESPASSING on the other's ground (issue #957, playtest
     * #956). On a third empire's land, or neutral land, both counts are zero, so two rivals could
     * stand a hex apart in C's core forever and never fight. Georg's ruling changed the rule; the
     * accepted consequence is that a force on ground it does not hold fights a rival in range even
     * when that rival is at home — a border garrison engages an army passing on neutral land.
     * Symmetric by construction, so the defender fights back.
     */
    fun engaged(s: WorldState, t: Tuning, a: Combatant, b: Combatant): Boolean {
        if (a.empireId == b.empireId) return false
        if (Hexes.distance(a.hex, b.hex, s.width) > t.battleContactRadius) return false
        return !(atHome(s, a.hex, own = a.empireId, x = b.empireId) && atHome(s, b.hex, own = b.empireId, x = a.empireId))
    }

    /**
     * Does [own] stand at home at [hex] against rival [x]: at least as much of the 7-hex disc as
     * [x], and at least one hex of it? The complement of [trespassing] plus the case trespass never
     * covered — a force holding none of its disc is not at home, whoever else holds it (#957).
     */
    fun atHome(s: WorldState, hex: Int, own: Int, x: Int): Boolean {
        val buf = IntArray(6)
        val n = Hexes.neighbors(hex, s.width, s.height, buf)
        var ownCount = 0
        var xCount = 0
        fun count(id: Int) {
            when (s.owner[id]) {
                own -> ownCount++
                x -> xCount++
            }
        }
        count(hex)
        for (i in 0 until n) count(buf[i])
        return ownCount >= xCount && ownCount >= 1
    }

    /**
     * How hard [c] hits [target] specifically.
     *
     * Per-pair rather than per-force for two reasons. An army's unit types fight armies and
     * garrisons differently, so the blow starts from its power against the kind of force [target]
     * is. And home ground is relational: a force is on home ground against the empire whose claim
     * to the disc it beats, and the same force can be at home against one enemy and adrift against
     * another.
     *
     * The three factors are applied in a FIXED order — garrison, then home ground, then terrain —
     * each as an integer percentage with truncation at every step. Order matters because integer
     * division is not associative, and fixing it is what lets the tests assert exact numbers
     * rather than approximate ones.
     *
     * In [Long] from the first factor on: siege troops' power against a garrison is five times
     * their number, and a percentage of that need not fit an [Int].
     */
    private fun effective(s: WorldState, t: Tuning, c: Combatant, target: Combatant): Long {
        var v = when (target.kind) {
            ForceKind.ARMY -> c.powerVsArmies
            ForceKind.GARRISON -> c.powerVsGarrisons
        }.toLong()
        if (c.kind == ForceKind.GARRISON) v = v * t.garrisonDefenseFactor / 100
        if (trespassing(s, c.hex, own = target.empireId, x = c.empireId)) {
            v = v * t.homeGroundFactor / 100
        }
        val terrain = s.terrain[c.hex].toInt() and 0xFF
        val factor = t.terrainBattleFactor.getOrElse(terrain) { 100 }
        return v * factor / 100
    }

    /**
     * Resolves one tick of every battle in progress.
     *
     * Simultaneous by construction: every number is read from a pre-battle snapshot of the
     * combatants, all losses are accumulated, and only then are they applied. Nothing a force
     * suffers this tick can weaken the blow it lands this tick, so the result does not depend on
     * which force the loop happens to reach first.
     *
     * Forces ground to zero are removed HERE rather than left for CapturePass's cull. That is
     * load-bearing, not tidiness: EmissionPass coerces emission strength to a minimum of 1, so a
     * dead force still sitting in the list would go on projecting control this very tick.
     */
    fun run(s: WorldState, t: Tuning, r: TickReport) {
        val forces = combatants(s, t)
        if (forces.size < 2) return

        // force index -> accumulated effective strength aimed at it, and who aimed it
        val incoming = LongArray(forces.size)
        val foes = Array(forces.size) { mutableListOf<Int>() }

        for (i in forces.indices) {
            for (j in i + 1 until forces.size) {
                if (!engaged(s, t, forces[i], forces[j])) continue
                foes[i] += j
                foes[j] += i
            }
        }

        // Each force's blow is SHARED among the forces it fights, pro rata by their size
        // (issue #981, Georg's ruling). It used to land in full on every one of them, so a force
        // split into three armies took three times the damage of the same force in one — and every
        // recruit arrives as its own army. Dealt damage was always summed; now taken damage no
        // longer depends on the split either. Integers only: shares are floored, and when every
        // opponent is one empire and the blow is the same number against each of them, the leftover
        // goes out by largest remainder, ties to combatant order, so the shares sum EXACTLY to the
        // blow. An army that hits armies and garrisons differently and faces both at once has no
        // one blow for the shares to sum to, and its floors stand (design 2026-12-26, section 5.4).
        for (g in forces.indices) {
            val targets = foes[g].sorted()
            if (targets.isEmpty()) continue
            val total = targets.sumOf { forces[it].size.toLong() }
            val blows = LongArray(targets.size) { k -> effective(s, t, forces[g], target = forces[targets[k]]) }
            val shares = LongArray(targets.size)
            val remainders = LongArray(targets.size)
            for (k in targets.indices) {
                val scaled = blows[k] * forces[targets[k]].size
                shares[k] = scaled / total
                remainders[k] = scaled % total
            }
            val oneRealm = targets.all { forces[it].empireId == forces[targets[0]].empireId }
            if (oneRealm && blows.all { it == blows[0] }) {
                var left = blows[0] - shares.sum()
                val order = targets.indices.sortedWith(compareByDescending<Int> { remainders[it] }.thenBy { it })
                for (k in order) {
                    if (left <= 0) break
                    shares[k]++
                    left--
                }
            }
            for (k in targets.indices) incoming[targets[k]] += shares[k]
        }

        // Losses first, all of them, before a single one is applied.
        val loss = IntArray(forces.size)
        for (i in forces.indices) {
            if (foes[i].isEmpty()) continue
            // A floor of 1 keeps an evenly-matched stalemate from grinding forever at zero.
            loss[i] = minOf(forces[i].size.toLong(), maxOf(1L, incoming[i] / t.attritionDivisor)).toInt()
        }

        val byType = arrayOfNulls<TypeLosses>(forces.size)
        for (i in forces.indices) {
            if (foes[i].isEmpty()) continue
            byType[i] = applyLoss(s, forces[i], loss[i])
        }

        for (i in forces.indices) {
            if (foes[i].isEmpty()) continue
            val c = forces[i]
            val opponents = foes[i].sorted().map { j ->
                val o = forces[j]
                ReportEvent.BattleTick.Opponent(
                    empireId = o.empireId,
                    kind = o.kind,
                    forceId = o.id,
                    lossInflicted = loss[j],
                    strengthAfter = o.size - loss[j],
                    lossByType = byType[j]?.lost,
                    countsAfter = byType[j]?.left
                )
            }
            r.empire(c.empireId).events += ReportEvent.BattleTick(
                kind = c.kind,
                forceId = c.id,
                lossTaken = loss[i],
                strengthAfter = c.size - loss[i],
                opponents = opponents,
                hex = c.hex,
                lossByType = byType[i]?.lost,
                countsAfter = byType[i]?.left
            )
        }

        // Cull after reporting, so a destroyed force still appears in this tick's exchange.
        for (i in forces.indices) {
            if (foes[i].isEmpty() || forces[i].size - loss[i] > 0) continue
            val c = forces[i]
            val killers = foes[i].map { forces[it].empireId }.distinct().sorted()
            val event = ReportEvent.ForceDestroyed(
                empireId = c.empireId,
                kind = c.kind,
                forceId = c.id,
                hex = c.hex,
                byEmpireIds = killers
            )
            r.empire(c.empireId).events += event
            for (killer in killers) r.empire(killer).events += event
            remove(s, c)
        }
    }

    /** What an army's exchange cost it and left it, per unit type. */
    private class TypeLosses(val lost: List<Int>, val left: List<Int>)

    /** Takes [loss] from the force behind [c]; what that was per unit type, or null for a garrison. */
    private fun applyLoss(s: WorldState, c: Combatant, loss: Int): TypeLosses? {
        when (c.kind) {
            ForceKind.ARMY -> {
                val army = s.armies.first { it.id == c.id }
                val lost = army.lose(loss)
                return TypeLosses(lost.toList(), army.counts.toList())
            }
            ForceKind.GARRISON -> {
                s.garrisons.first { it.id == c.id }.strength -= loss
                return null
            }
        }
    }

    private fun remove(s: WorldState, c: Combatant) {
        when (c.kind) {
            ForceKind.ARMY -> s.armies.removeAll { it.id == c.id }
            ForceKind.GARRISON -> s.garrisons.removeAll { it.id == c.id }
        }
    }
}
