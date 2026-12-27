package er.sim

/** What follows from an army's counts per unit type. No pass does this arithmetic itself. */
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
}
