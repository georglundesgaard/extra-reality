package er.sim

object ChunkCodec {
    const val SIZE = 64

    /**
     * Wire versions of the chunk payload, written as the header's fourth word so that a client can
     * refuse a layout it does not know instead of misreading it. v1 was a 12-byte header and three
     * bytes a hex.
     *
     * v2 (round 8): terrain, owner, control, edges. One owner byte, so only worlds that [fitsV2].
     * v3 (round 10): terrain, owner high byte, owner low byte, control, edges.
     */
    private const val V2 = 2
    private const val V3 = 3

    /** The largest realm id v2's single owner byte can name. */
    private const val V2_MAX_REALM_ID = 255

    fun chunksX(width: Int): Int = (width + SIZE - 1) / SIZE
    fun chunksY(height: Int): Int = (height + SIZE - 1) / SIZE

    /** Whether v2 can carry [s]: every realm id, eliminated realms included, fits one byte. */
    fun fitsV2(s: WorldState): Boolean = s.empires.all { it.id <= V2_MAX_REALM_ID }

    fun encodeV2(s: WorldState, cx: Int, cy: Int): ByteArray {
        require(fitsV2(s)) { "chunk v2 cannot carry a realm id above $V2_MAX_REALM_ID" }
        return encode(s, cx, cy, V2)
    }

    fun encodeV3(s: WorldState, cx: Int, cy: Int): ByteArray = encode(s, cx, cy, V3)

    private fun encode(s: WorldState, cx: Int, cy: Int, version: Int): ByteArray {
        val wideOwner = version >= V3
        val bytesPerHex = if (wideOwner) 5 else 4
        val result = ByteArray(16 + SIZE * SIZE * bytesPerHex)

        // Write header: cx, cy, tickLow, version (4 × Int32 BE)
        val tickLow = (s.tick and 0x7FFFFFFF).toInt()
        writeInt32BE(result, 0, cx)
        writeInt32BE(result, 4, cy)
        writeInt32BE(result, 8, tickLow)
        writeInt32BE(result, 12, version)

        // Write payload: for each hex in chunk, row-major
        var payloadIdx = 16
        for (ly in 0 until SIZE) {
            for (lx in 0 until SIZE) {
                val wx = cx * SIZE + lx
                val wy = cy * SIZE + ly

                if (wx < s.width && wy < s.height) {
                    // Inside world bounds
                    val id = Hexes.id(wx, wy, s.width)
                    val owner = s.owner[id]
                    result[payloadIdx++] = s.terrain[id]
                    if (wideOwner) result[payloadIdx++] = (owner shr 8).toByte()
                    result[payloadIdx++] = owner.toByte()
                    result[payloadIdx++] = s.control[id]
                    result[payloadIdx++] = s.edges[id]
                } else {
                    // Outside world bounds - pad with WATER and zeros (no owner, control or
                    // edges): there is no hex there to own one.
                    result[payloadIdx] = Terrain.WATER.toByte()
                    payloadIdx += bytesPerHex
                }
            }
        }

        return result
    }

    private fun writeInt32BE(arr: ByteArray, offset: Int, value: Int) {
        arr[offset] = (value shr 24).toByte()
        arr[offset + 1] = (value shr 16).toByte()
        arr[offset + 2] = (value shr 8).toByte()
        arr[offset + 3] = value.toByte()
    }
}
