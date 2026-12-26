package er.sim

object ChunkCodec {
    const val SIZE = 64

    /**
     * Wire version of the chunk payload (round-8 spec §3). v1 was a 12-byte header and three bytes
     * a hex; v2 adds a version word and the edge plane as a fourth.
     *
     * The word exists so a client older than this round can refuse politely rather than read
     * terrain out of an edge byte — the client decodes BOTH for the deploy window, since a client
     * refreshed before its server is still a client.
     */
    const val VERSION = 2

    fun chunksX(width: Int): Int = (width + SIZE - 1) / SIZE
    fun chunksY(height: Int): Int = (height + SIZE - 1) / SIZE

    fun encode(s: WorldState, cx: Int, cy: Int): ByteArray {
        val result = ByteArray(16 + SIZE * SIZE * 4)

        // Write header: cx, cy, tickLow, version (4 × Int32 BE)
        val tickLow = (s.tick and 0x7FFFFFFF).toInt()
        writeInt32BE(result, 0, cx)
        writeInt32BE(result, 4, cy)
        writeInt32BE(result, 8, tickLow)
        writeInt32BE(result, 12, VERSION)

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
                    result[payloadIdx++] = owner.toByte()
                    result[payloadIdx++] = s.control[id]
                    result[payloadIdx++] = s.edges[id]
                } else {
                    // Outside world bounds - pad with WATER, 0, 0, and no edges: there is no hex
                    // there to own one.
                    result[payloadIdx++] = Terrain.WATER.toByte()
                    result[payloadIdx++] = 0
                    result[payloadIdx++] = 0
                    result[payloadIdx++] = 0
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
