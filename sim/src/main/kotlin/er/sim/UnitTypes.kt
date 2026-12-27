package er.sim

/** The kinds of unit an army is made of. An id is an index into [Army.counts] and is never reused. */
object UnitTypes {
    const val INFANTRY = 0
    const val CAVALRY = 1
    const val SIEGE = 2
    const val COUNT = 3

    /** The wire names, by id. */
    val NAMES: List<String> = listOf("infantry", "cavalry", "siege")

    fun counts(infantry: Int = 0, cavalry: Int = 0, siege: Int = 0): IntArray =
        intArrayOf(infantry, cavalry, siege)
}
