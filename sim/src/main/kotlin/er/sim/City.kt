package er.sim

/**
 * A named place on the map, hidden until an empire reaches it (round-7 spec §2).
 *
 * Georg's ruling on what a city is FOR: economy (the prize hexes), objective (cities held is
 * scored), flavour (named, seeds the story). Explicitly not a military base — nothing recruits
 * from a city and nothing anchors supply to one — so this entity carries no strength, no owner
 * and no garrison. Who holds it is a question about the hex it stands on, answered by
 * `owner[hex]`, which is why there is no `empireId` here to drift out of agreement with it.
 *
 * Cities are ENTITIES, not terrain: the chunk planes are unchanged, so a client that has never
 * heard of cities renders the map exactly as before.
 *
 * [discovered] and its two companions are the visibility exception the founding spec gains this
 * round — the map is otherwise fully public. Once true it never goes back: a city that vanished
 * from the board when its finder was pushed off it would take the memory of the discovery with
 * it, and the discovery is the story beat.
 */
class City(
    val id: Int,
    val name: String,
    val hex: Int,
    var discovered: Boolean = false,
    /** The empire that found it, or null while nobody has. */
    var discoveredBy: Int? = null,
    var discoveredTick: Long? = null,
)
