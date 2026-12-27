package er.sim

/**
 * What one unit of a type is worth: a row in [Tuning.unitTypes]. A percentage is of what one
 * infantry unit does at the default values. No pass reads a row itself — [Composition] does.
 */
data class UnitType(
    val id: Int,
    val name: String,
    val movePoints: Int,         // per tick; an army has its slowest type's
    val battleVsArmies: Int,     // %
    val battleVsGarrisons: Int,  // %
    val reach: Int,              // %
    val maxRadius: Int,          // largest control radius
    val pressure: Int,           // %
    val cost: Int,               // per unit
    val upkeep: Int,             // per 100 units, per tick
)

/** The kinds of unit an army is made of. An id is an index into [Army.counts] and is never reused. */
object UnitTypes {
    const val INFANTRY = 0
    const val CAVALRY = 1
    const val SIEGE = 2
    const val COUNT = 3

    /** The wire names, by id. */
    val NAMES: List<String> = listOf("infantry", "cavalry", "siege")

    /** Starting values, in id order. Infantry's row is what every army was before unit types. */
    val DEFAULTS: List<UnitType> = listOf(
        UnitType(
            INFANTRY, NAMES[INFANTRY], movePoints = 30, battleVsArmies = 100, battleVsGarrisons = 100,
            reach = 100, maxRadius = 15, pressure = 100, cost = 10, upkeep = 2,
        ),
        UnitType(
            CAVALRY, NAMES[CAVALRY], movePoints = 45, battleVsArmies = 60, battleVsGarrisons = 50,
            reach = 300, maxRadius = 20, pressure = 50, cost = 20, upkeep = 4,
        ),
        UnitType(
            SIEGE, NAMES[SIEGE], movePoints = 15, battleVsArmies = 20, battleVsGarrisons = 500,
            reach = 0, maxRadius = 15, pressure = 20, cost = 20, upkeep = 4,
        ),
    )

    fun counts(infantry: Int = 0, cavalry: Int = 0, siege: Int = 0): IntArray =
        intArrayOf(infantry, cavalry, siege)

    /**
     * The counts as an army holds them, or null when the list names more types than exist, holds a
     * negative count, or sums to zero or past Int.MAX_VALUE. An extra count is refused even when it
     * is zero: an order is fresh input, where a snapshot is stored data.
     */
    fun normalize(counts: List<Int>): IntArray? {
        if (counts.size > COUNT || counts.any { it < 0 }) return null
        if (counts.sumOf { it.toLong() } !in 1..Int.MAX_VALUE) return null
        return IntArray(COUNT) { counts.getOrElse(it) { 0 } }
    }
}
