package er.sim

/**
 * What follows from an army's counts per unit type. No pass does this arithmetic itself.
 *
 * Every derived value is summed over the types first, in [Long], and divided once. An army with no
 * units left — bankruptcy can do that, and CapturePass removes it only at the end of the tick —
 * has infantry's pace and radius cap, and zero of everything else.
 */
object Composition {
    fun size(counts: IntArray): Int = counts.sum()

    /**
     * How a loss of [loss] units falls on the types: floor(loss × count / size) each, the units
     * still owed one each to the largest remainders, ties to the lowest type id. The parts sum to
     * min(loss, size) and no part exceeds its count.
     */
    fun spreadLoss(counts: IntArray, loss: Int): IntArray {
        val parts = IntArray(counts.size)
        val size = size(counts)
        val lost = minOf(loss, size)
        if (lost <= 0) return parts
        val remainders = LongArray(counts.size)
        for (i in counts.indices) {
            val scaled = lost.toLong() * counts[i]
            parts[i] = (scaled / size).toInt()
            remainders[i] = scaled % size
        }
        // Fewer units are owed than there are types with a remainder, so one each is enough, and a
        // type with a remainder has lost less than all it has.
        val owed = lost - parts.sum()
        val byRemainder = counts.indices.sortedWith(compareByDescending<Int> { remainders[it] }.thenBy { it })
        for (i in byRemainder.take(owed)) parts[i]++
        return parts
    }

    /** The move budget for a tick: that of the slowest type present. */
    fun movePoints(counts: IntArray, t: Tuning): Int =
        t.unitTypes.filter { counts[it.id] > 0 }.minOfOrNull { it.movePoints }
            ?: t.unitTypes[UnitTypes.INFANTRY].movePoints

    /** The blow the army starts from against an opposing army. */
    fun powerVsArmies(counts: IntArray, t: Tuning): Int = percent(counts, t) { it.battleVsArmies }

    /** The blow the army starts from against a garrison. */
    fun powerVsGarrisons(counts: IntArray, t: Tuning): Int = percent(counts, t) { it.battleVsGarrisons }

    /** What widens the control radius, before [radiusCap]. */
    fun reach(counts: IntArray, t: Tuning): Int = percent(counts, t) { it.reach }

    /** The largest control radius: the types' own, weighted by count, rounded down. */
    fun radiusCap(counts: IntArray, t: Tuning): Int {
        val size = size(counts)
        if (size == 0) return t.unitTypes[UnitTypes.INFANTRY].maxRadius
        return (sum(counts, t) { it.maxRadius } / size).toInt()
    }

    /** How hard the army presses its control onto the land within its radius. */
    fun pressure(counts: IntArray, t: Tuning): Int = percent(counts, t) { it.pressure }

    /** Per tick, rounded up: any army pays at least 1 while its types' rates are positive. */
    fun upkeep(counts: IntArray, t: Tuning): Int = ((sum(counts, t) { it.upkeep } + 99) / 100).toInt()

    /** The price of recruiting these units. */
    fun cost(counts: IntArray, t: Tuning): Long = sum(counts, t) { it.cost }

    private inline fun percent(counts: IntArray, t: Tuning, rate: (UnitType) -> Int): Int =
        (sum(counts, t, rate) / 100).toInt()

    private inline fun sum(counts: IntArray, t: Tuning, rate: (UnitType) -> Int): Long {
        var sum = 0L
        for (type in t.unitTypes) sum += counts[type.id].toLong() * rate(type)
        return sum
    }
}
