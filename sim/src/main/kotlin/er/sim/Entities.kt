package er.sim

/**
 * [announced] is false only between an empire being placed and the next tick telling the world it
 * exists (issue #774) — an elimination is everyone's news and an arrival was nobody's. It defaults
 * to true so that a world built in a test, or decoded from a snapshot written before the field
 * existed, is one whose empires have all long since been seen; the live spawn path sets it false
 * deliberately. Persisted, because the placement happens BETWEEN ticks (the respawn route) and the
 * news has to survive a restart in the gap.
 */
/**
 * [colorIndex] is the empire's stored slot in the server's color palette (issue #949), chosen once
 * at creation by [EmpireColors.next] and never re-derived. The default is the old `id % 8`, which is
 * what every empire decoded from a pre-v5 snapshot — and every test fixture — already had.
 */
class Empire(val id: Int, var name: String, var capitalHex: Int,
             var treasury: Int, var eliminated: Boolean = false, var announced: Boolean = true,
             var colorIndex: Int = Math.floorMod(id, EmpireColors.PALETTE_SIZE)) {
    companion object {
        /**
         * The [capitalHex] of an empire with no capital on this map (issue #1002): an orphan a
         * world REGENERATE kept as an eliminated record (#987), whose old hex would index
         * arbitrary ground on the new map. Only ever on an eliminated empire; every reader of
         * [capitalHex] across all empires skips it (the passes already skip eliminated empires,
         * and Spawn's placement filters it out of the capitals it measures from).
         */
        const val NO_CAPITAL = -1
    }
}

/**
 * Which color a NEW empire takes (issue #949, Georg's ruling). It was `PALETTE[id % 8]`, so any
 * ninth empire — and, since every respawn mints a new id, a respawned player among five — could
 * wear a living rival's color, and "is that yellow army theirs or theirs?" had no answer at a glance.
 *
 * The lowest palette index no LIVING empire uses; with all of them in use, the least-used, ties to
 * the lowest. Deterministic, and stored on the empire rather than recomputed: deriving it from the
 * living set at read time would recolor empires whenever a rival died, which is worse than a clash.
 */
object EmpireColors {
    /** The size of the server's curated palette (WorldRoutes.PALETTE; a server test pins the two together). */
    const val PALETTE_SIZE = 8

    fun next(s: WorldState): Int {
        val uses = IntArray(PALETTE_SIZE)
        for (e in s.empires) if (!e.eliminated) uses[Math.floorMod(e.colorIndex, PALETTE_SIZE)]++
        var best = 0
        for (i in 1 until PALETTE_SIZE) if (uses[i] < uses[best]) best = i
        return best
    }
}

class Army(val id: Int, val empireId: Int, var hex: Int, counts: IntArray,
           val path: ArrayDeque<Int> = ArrayDeque()) {
    /**
     * How many units of each type the army has, indexed by the ids in [UnitTypes]. Its own copy:
     * two armies built from one array must not share their losses.
     */
    val counts: IntArray = counts.copyOf()

    /**
     * The supplies the army carries, in ticks. Read it through [stockLevel]: [FULL_STOCK] is a
     * marker and not a number to add to, and an old snapshot may hold more than today's maximum.
     */
    var stock: Int = FULL_STOCK

    /** Whether the army was connected to its capital's land when that was last decided. */
    var connected: Boolean = true

    init {
        require(counts.size == UnitTypes.COUNT) {
            "army $id has ${counts.size} counts, not one for each of the ${UnitTypes.COUNT} unit types"
        }
    }

    /** That many infantry — what every army was before unit types. */
    constructor(id: Int, empireId: Int, hex: Int, strength: Int, path: ArrayDeque<Int> = ArrayDeque()) :
        this(id, empireId, hex, UnitTypes.counts(infantry = strength), path)

    val size: Int get() = Composition.size(counts)

    /** The army's [stock] as a number of ticks, from none to the most [t] allows. */
    fun stockLevel(t: Tuning): Int = stock.coerceIn(0, t.stockMax)

    /** Takes [units] from the army, spread by [Composition.spreadLoss]; returns what each type lost. */
    fun lose(units: Int): IntArray {
        val parts = Composition.spreadLoss(counts, units)
        for (i in counts.indices) counts[i] -= parts[i]
        return parts
    }

    /** Takes in [more], one count per type and none negative; refuses anything else before changing a count. */
    fun add(more: IntArray) {
        require(more.size == counts.size && more.all { it >= 0 }) {
            "army $id cannot take in ${more.toList()}: that is not a count per unit type, none negative"
        }
        for (i in counts.indices) counts[i] += more[i]
    }

    companion object {
        /** A full stock, whatever the tuning says full is. */
        const val FULL_STOCK = Int.MAX_VALUE
    }
}

class Garrison(val id: Int, val empireId: Int, val hex: Int, var strength: Int)
