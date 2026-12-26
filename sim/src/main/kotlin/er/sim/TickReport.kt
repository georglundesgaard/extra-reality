package er.sim

class EmpireReport {
    var income = 0
    var upkeep = 0
    var hexesGained = 0
    var hexesLost = 0
    val notes = mutableListOf<String>()

    /** Typed, language-free facts about this tick — see [ReportEvent]. Ordered as emitted. */
    val events = mutableListOf<ReportEvent>()

    /**
     * Ground exchanged with each specific rival this tick, keyed by that rival's empire id.
     *
     * Separate from [hexesGained]/[hexesLost], which are totals and include neutral ground. These
     * only count flips where an owner actually changed hands, which is what makes
     * "you took 4 hexes from Borealis" sayable rather than just "you gained 9 hexes".
     */
    val takenFrom = mutableMapOf<Int, Int>()
    val lostTo = mutableMapOf<Int, Int>()
}

class TickReport(val tick: Long) {
    val perEmpire = mutableMapOf<Int, EmpireReport>()
    val changedChunks = sortedSetOf<Int>()

    fun empire(id: Int): EmpireReport = perEmpire.getOrPut(id) { EmpireReport() }

    /** Call whenever owner/control changes at hex. chunksX = ceil(width/64). */
    fun touch(hex: Int, width: Int) {
        val cx = (hex % width) / 64
        val cy = (hex / width) / 64
        changedChunks.add(cy * ((width + 63) / 64) + cx)
    }
}
