package er.sim

import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class ChunkCodecTest {
    @Test fun `encodes header and per-hex quads`() {
        val s = WorldState.empty(130, 70, 1L); s.tick = 9
        val id = Hexes.id(65, 3, 130)   // chunk (1,0), local (1,3)
        s.terrain[id] = Terrain.HILLS.toByte(); s.owner[id] = 4; s.control[id] = 200.toByte()
        val b = ChunkCodec.encodeV2(s, 1, 0)
        assertEquals(16 + 64 * 64 * 4, b.size)
        fun int(off: Int) = ((b[off].toInt() and 0xFF) shl 24) or ((b[off+1].toInt() and 0xFF) shl 16) or
                            ((b[off+2].toInt() and 0xFF) shl 8) or (b[off+3].toInt() and 0xFF)
        assertEquals(1, int(0)); assertEquals(0, int(4)); assertEquals(9, int(8))
        val local = (3 * 64 + 1) * 4 + 16
        assertEquals(Terrain.HILLS, b[local].toInt())
        assertEquals(4, b[local + 1].toInt())
        assertEquals(200, b[local + 2].toInt() and 0xFF)
    }

    @Test fun `edge chunks pad out-of-world hexes with water`() {
        val s = WorldState.empty(130, 70, 1L)
        s.terrain.fill(Terrain.PLAINS.toByte())
        val b = ChunkCodec.encodeV2(s, ChunkCodec.chunksX(130) - 1, 0) // covers x 128..191
        val inside = (0 * 64 + 0) * 4 + 16    // x=128 < 130: real
        val outside = (0 * 64 + 5) * 4 + 16   // x=133 >= 130: padded
        assertEquals(Terrain.PLAINS, b[inside].toInt())
        assertEquals(Terrain.WATER, b[outside].toInt())
    }

    @Test fun `chunk counts round up`() {
        assertEquals(19, ChunkCodec.chunksX(1200))
        assertEquals(14, ChunkCodec.chunksY(840))
    }
    // --- Round 8 Task 4: the edge plane on the wire -------------------------------------------

    @Test fun `a chunk is four bytes a hex and says which version it is`() {
        val s = WorldState.empty(70, 70, seed = 1L)
        s.terrain.fill(Terrain.PLAINS.toByte())

        val bytes = ChunkCodec.encodeV2(s, 0, 0)

        assertEquals(16 + ChunkCodec.SIZE * ChunkCodec.SIZE * 4, bytes.size)
        // The version word is what lets a client older than this round refuse politely instead of
        // reading terrain out of an edge byte.
        assertEquals(2, readInt32BE(bytes, 12))
    }

    @Test fun `edges round-trip, and the padding beyond the world carries none`() {
        // A chunk straddling the world edge is the case that would hide a payload-stride bug: the
        // padded hexes have no world hex to read from, so a codec that wrote three bytes for them
        // and four for the rest would still decode the first row correctly.
        val s = WorldState.empty(70, 70, seed = 1L)
        s.terrain.fill(Terrain.PLAINS.toByte())
        val a = Hexes.id(3, 3, s.width)
        val b = Hexes.id(4, 3, s.width)
        Hexes.setEdge(s, a, b, Hexes.EDGE_RIVER)
        val c = Hexes.id(10, 10, s.width)
        val d = Hexes.id(10, 11, s.width)
        Hexes.setEdge(s, c, d, Hexes.EDGE_BRIDGE)

        val bytes = ChunkCodec.encodeV2(s, 0, 0)

        fun edgeByteAt(lx: Int, ly: Int): Int = bytes[16 + (ly * ChunkCodec.SIZE + lx) * 4 + 3].toInt() and 0xFF
        assertEquals(s.edges[a].toInt() and 0xFF, edgeByteAt(3, 3))
        assertEquals(s.edges[c].toInt() and 0xFF, edgeByteAt(10, 10))
        // Column 64+ of chunk (1,0) is beyond a 70-wide world: nothing there, edge byte included.
        val far = ChunkCodec.encodeV2(s, 1, 0)
        val padded = far[16 + (0 * ChunkCodec.SIZE + 10) * 4 + 3].toInt() and 0xFF
        assertEquals(0, padded, "padding beyond the world must carry no edges")
    }

    @Test fun `a real hex after a padded run sits where four bytes a hex puts it`() {
        // What the test above CLAIMS to cover and does not (review on PR #676): every assertion up
        // there reads either chunk (0,0), which has no padding in a 70-wide world, or a padded byte
        // that is 0 under a three-byte stride and a four-byte one alike. Write three bytes for
        // padded hexes and four for the rest and the suite stays green.
        //
        // The case that tells them apart is a REAL hex that follows a padded run. Chunk (1,0)
        // covers columns 64..127, so columns 64..69 are world and 70..127 are padding: local row 0
        // ends with 58 padded hexes, and local (2,1) — world hex (66, 1) — is the first row after
        // them. Under a three-byte padding stride its four bytes land 58 bytes early.
        val s = WorldState.empty(70, 70, seed = 1L)
        s.terrain.fill(Terrain.PLAINS.toByte())
        val hex = Hexes.id(66, 1, s.width)
        val east = Hexes.id(67, 1, s.width)
        s.terrain[hex] = Terrain.HILLS.toByte()
        s.owner[hex] = 3
        s.control[hex] = 200.toByte()
        Hexes.setEdge(s, hex, east, Hexes.EDGE_BRIDGE)

        val bytes = ChunkCodec.encodeV2(s, 1, 0)

        val at = 16 + (1 * ChunkCodec.SIZE + 2) * 4
        assertEquals(Terrain.HILLS, bytes[at].toInt() and 0xFF, "terrain of the first hex after the padding")
        assertEquals(3, bytes[at + 1].toInt() and 0xFF, "owner")
        assertEquals(200, bytes[at + 2].toInt() and 0xFF, "control")
        assertEquals(s.edges[hex].toInt() and 0xFF, bytes[at + 3].toInt() and 0xFF, "edge byte")
    }

    // --- Round 10 Task 4: two-byte owners on the wire -----------------------------------------

    @Test fun `a v3 chunk is five bytes a hex with a two-byte owner`() {
        val s = WorldState.empty(64, 64, 1).also {
            it.empires += Empire(40_000, "R", capitalHex = 0, treasury = 0)
            it.terrain[0] = Terrain.PLAINS.toByte(); it.owner[0] = 40_000; it.control[0] = 77
        }
        val b = ChunkCodec.encodeV3(s, 0, 0)
        assertEquals(16 + 64 * 64 * 5, b.size)
        assertEquals(3, readInt32BE(b, 12))
        assertContentEquals(
            byteArrayOf(Terrain.PLAINS.toByte(), 0x9C.toByte(), 0x40, 77, 0), b.copyOfRange(16, 21))
    }

    @Test fun `a world fits v2 until a realm id passes 255`() {
        val s = WorldState.empty(4, 4, 1)
        s.empires += Empire(255, "A", 0, 0); assertTrue(ChunkCodec.fitsV2(s))
        s.empires += Empire(256, "B", 0, 0); assertFalse(ChunkCodec.fitsV2(s))
        assertFailsWith<IllegalArgumentException> { ChunkCodec.encodeV2(s, 0, 0) }
    }

    @Test fun `a real hex after a padded v3 run sits where five bytes a hex puts it`() {
        // As the v2 test above: world hex (66, 1) is the first row after 58 padded hexes, so a
        // padding stride other than five bytes would shift it.
        val s = WorldState.empty(70, 70, seed = 1L)
        s.terrain.fill(Terrain.PLAINS.toByte())
        val hex = Hexes.id(66, 1, s.width)
        s.empires += Empire(257, "R", capitalHex = hex, treasury = 0)
        s.terrain[hex] = Terrain.HILLS.toByte()
        s.owner[hex] = 257
        s.control[hex] = 200.toByte()
        Hexes.setEdge(s, hex, Hexes.id(67, 1, s.width), Hexes.EDGE_BRIDGE)

        val bytes = ChunkCodec.encodeV3(s, 1, 0)

        val at = 16 + (1 * ChunkCodec.SIZE + 2) * 5
        assertContentEquals(
            byteArrayOf(Terrain.HILLS.toByte(), 1, 1, 200.toByte(), s.edges[hex]), bytes.copyOfRange(at, at + 5))
        val padded = 16 + 10 * 5
        assertContentEquals(
            byteArrayOf(Terrain.WATER.toByte(), 0, 0, 0, 0), bytes.copyOfRange(padded, padded + 5))
    }

    private fun readInt32BE(arr: ByteArray, offset: Int): Int =
        ((arr[offset].toInt() and 0xFF) shl 24) or
            ((arr[offset + 1].toInt() and 0xFF) shl 16) or
            ((arr[offset + 2].toInt() and 0xFF) shl 8) or
            (arr[offset + 3].toInt() and 0xFF)

}
