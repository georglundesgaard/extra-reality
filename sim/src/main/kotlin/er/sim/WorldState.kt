package er.sim

class WorldState(
    val width: Int, val height: Int,
    val terrain: ByteArray,      // size width*height
    val owner: OwnerPlane,
    val control: ByteArray,      // unsigned: read via control[i].toInt() and 0xFF
    val empires: MutableList<Empire>,
    val armies: MutableList<Army>,
    val garrisons: MutableList<Garrison>,
    var tick: Long, val seed: Long, var nextEntityId: Int,
    /** The map's named places (round-7 spec §2). Defaulted and last so every existing
     *  construction site — the v1 snapshot decoder included — stays valid. */
    val cities: MutableList<City> = mutableListOf(),
    /** One byte per hex, holding the three edges that hex owns (round-8 spec §3, see Hexes).
     *  Defaulted and last so every existing construction site — both older snapshot decoders
     *  included — stays valid and gets a river-free world. */
    val edges: ByteArray = ByteArray(width * height),
) {
    val size get() = width * height
    fun empire(id: Int): Empire? = empires.firstOrNull { it.id == id }
    fun city(id: Int): City? = cities.firstOrNull { it.id == id }
    companion object {
        fun empty(width: Int, height: Int, seed: Long): WorldState = WorldState(
            width, height,
            ByteArray(width * height), OwnerPlane(width * height), ByteArray(width * height),
            mutableListOf(), mutableListOf(), mutableListOf(),
            tick = 0L, seed = seed, nextEntityId = 1,
            cities = mutableListOf(),
            edges = ByteArray(width * height),
        )
    }
}
