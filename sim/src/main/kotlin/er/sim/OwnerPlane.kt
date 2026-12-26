package er.sim

/**
 * Who holds each hex: `0` for nobody, else a realm id in `1..`[MAX_ID].
 *
 * The storage is private so that a caller can only ever see a plain `Int`. A bare array leaves
 * every read site to choose signed or masked, and the wrong choice shows only once a world has
 * enough realms.
 */
class OwnerPlane(val size: Int) {
    // Two bytes a hex. A Char is Kotlin's unsigned 16-bit value, so reads need no mask.
    private val ids = CharArray(size)

    operator fun get(hex: Int): Int = ids[hex].code

    operator fun set(hex: Int, realmId: Int) {
        require(realmId in 0..MAX_ID) { "realm id $realmId is outside 0..$MAX_ID" }
        ids[hex] = realmId.toChar()
    }

    fun copyOf(): OwnerPlane = OwnerPlane(size).also { ids.copyInto(it.ids) }

    fun toIntArray(): IntArray = IntArray(size) { this[it] }

    override fun equals(other: Any?): Boolean = other is OwnerPlane && ids.contentEquals(other.ids)

    override fun hashCode(): Int = ids.contentHashCode()

    companion object {
        const val MAX_ID = 65_535
    }
}
