package er.sim

import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

class SnapshotTest {
    private fun sample(): WorldState {
        val s = WorldState.empty(20, 10, seed = 99L)
        s.tick = 12L; s.nextEntityId = 4
        s.terrain.fill(Terrain.PLAINS.toByte())
        s.owner[35] = 2; s.control[35] = 200.toByte()
        s.empires += Empire(2, "Blå", capitalHex = 35, treasury = 1234)
        s.armies += Army(1, 2, hex = 36, strength = 150).also { it.path.addAll(listOf(37, 38)) }
        s.garrisons += Garrison(3, 2, hex = 35, strength = 80)
        return s
    }

    @Test fun `encode-decode roundtrips byte-identically`() {
        val a = sample()
        val b = Snapshot.decode(Snapshot.encode(a))
        assertEquals(a.tick, b.tick); assertEquals(a.seed, b.seed)
        assertEquals(a.nextEntityId, b.nextEntityId)
        assertContentEquals(a.terrain, b.terrain)
        assertEquals(a.owner, b.owner)
        assertContentEquals(a.control, b.control)
        assertEquals("Blå", b.empire(2)?.name)
        assertEquals(listOf(37, 38), b.armies.single().path.toList())
        assertEquals(80, b.garrisons.single().strength)
        // stable encoding: encoding the decoded state is byte-identical
        assertContentEquals(Snapshot.encode(a), Snapshot.encode(b))
    }

    @Test fun `snapshot compresses uniform worlds well`() {
        val s = WorldState.empty(1200, 840, 1L)
        assertTrue(Snapshot.encode(s).size < 50_000)
    }
    // --- Round 7 Task 3: cities ------------------------------------------------------------

    @Test fun `v2 round trip preserves every city field`() {
        val a = sample()
        a.cities += City(1, "Karsk", hex = 40)
        a.cities += City(2, "Beloven", hex = 55, discovered = true, discoveredBy = 2, discoveredTick = 9L)

        val b = Snapshot.decode(Snapshot.encode(a))

        assertEquals(2, b.cities.size)
        val karsk = b.city(1)!!
        assertEquals("Karsk", karsk.name); assertEquals(40, karsk.hex)
        assertEquals(false, karsk.discovered)
        assertEquals(null, karsk.discoveredBy); assertEquals(null, karsk.discoveredTick)
        val beloven = b.city(2)!!
        assertEquals("Beloven", beloven.name); assertEquals(55, beloven.hex)
        assertEquals(true, beloven.discovered)
        assertEquals(2, beloven.discoveredBy); assertEquals(9L, beloven.discoveredTick)
    }

    /**
     * Georg's rollout ruling: "New worlds only. Existing snapshots load unchanged." A world
     * written before this round has no city block at all, so the decoder has to branch on the
     * version rather than read past the garrisons and fail — this is the test that would catch a
     * codec that only ever round-trips its own writes.
     */
    @Test fun `a v1 snapshot still decodes, with no cities`() {
        val a = sample()
        val v1 = encodeV1(a)

        val b = Snapshot.decode(v1)

        assertEquals(0, b.cities.size)
        assertEquals(a.tick, b.tick)
        assertContentEquals(a.terrain, b.terrain)
        assertEquals("Blå", b.empire(2)?.name)
        assertEquals(150, b.armies.single().size)
        assertEquals(80, b.garrisons.single().strength)
    }

    // --- Round 8: the edge plane ------------------------------------------------------------

    @Test fun `a v3 snapshot round-trips the edge plane`() {
        val a = sample()
        val centre = Hexes.id(2, 2, a.width)
        val buf = IntArray(6)
        val n = Hexes.neighbors(centre, a.width, a.height, buf)
        Hexes.setEdge(a, centre, buf[0], Hexes.EDGE_RIVER)
        Hexes.setEdge(a, centre, buf[n - 1], Hexes.EDGE_BRIDGE)

        val b = Snapshot.decode(Snapshot.encode(a))

        assertContentEquals(a.edges, b.edges)
        assertEquals(Hexes.EDGE_RIVER, Hexes.edgeBetween(b, centre, buf[0]))
        assertEquals(Hexes.EDGE_BRIDGE, Hexes.edgeBetween(b, centre, buf[n - 1]))
    }

    /**
     * A world written by round 7 has no edge block at all, so the decoder has to branch on the
     * version rather than read the empire count out of the river bytes. Same rule the v1 case
     * above pins, one round later.
     */
    @Test fun `a v2 snapshot decodes with a river-free edge plane`() {
        val a = sample()
        val v2 = encodeV2(a)

        val b = Snapshot.decode(v2)

        assertEquals(b.size, b.edges.size)
        assertTrue(b.edges.all { it.toInt() == 0 })
        assertEquals(a.cities.size, b.cities.size)
        assertEquals(a.tick, b.tick)
        assertEquals(150, b.armies.single().size)
    }

    @Test fun `a v1 snapshot still decodes, with no cities and no rivers`() {
        val b = Snapshot.decode(encodeV1(sample()))

        assertEquals(0, b.cities.size)
        assertEquals(b.size, b.edges.size)
        assertTrue(b.edges.all { it.toInt() == 0 })
    }

    // --- #774: which empires the world has not been told about yet ---------------------------

    @Test fun `a v4 snapshot round-trips an empire the world has not been told about`() {
        val a = sample()
        a.empires += Empire(3, "Ny", capitalHex = 40, treasury = 500, announced = false)

        val b = Snapshot.decode(Snapshot.encode(a))

        assertEquals(false, b.empire(3)?.announced, "the pending news must survive a restart")
        assertEquals(true, b.empire(2)?.announced, "and the empires already seen stay seen")
    }

    /**
     * A world written before this field existed has no such block, and every empire in it has
     * long since been seen — decoding it as "nobody has been told" would announce the whole board
     * on the next tick.
     */
    @Test fun `a v3 snapshot decodes with every empire already announced`() {
        val b = Snapshot.decode(encodeV3(sample()))

        assertTrue(b.empires.all { it.announced })
        assertEquals(1, b.empires.size)
    }

    // --- #949: a stored color per empire ------------------------------------------------------

    @Test fun `a v5 snapshot round-trips each empire's stored color`() {
        val a = sample()
        a.empires += Empire(9, "Ny", capitalHex = 40, treasury = 500, colorIndex = 6)

        val b = Snapshot.decode(Snapshot.encode(a))

        assertEquals(6, b.empire(9)?.colorIndex, "a stored color must survive a restart")
        assertEquals(a.empires.first().colorIndex, b.empires.first().colorIndex)
    }

    /**
     * A world written before colors were stored decodes every empire with the color it already
     * had — `id % 8` — so nobody recolors on the deploy; only empires created afterwards use the
     * new rule (Georg's ruling on #949).
     */
    @Test fun `a v4 snapshot decodes each empire with its id-derived color`() {
        val a = sample()
        a.empires += Empire(9, "Nine", capitalHex = 40, treasury = 500)
        a.empires += Empire(12, "Twelve", capitalHex = 41, treasury = 500)

        val b = Snapshot.decode(encodeV4(a))

        assertEquals(1, b.empire(9)?.colorIndex)
        assertEquals(4, b.empire(12)?.colorIndex)
    }

    // --- Round 10: hex ownership in two bytes --------------------------------------------------

    @Test fun `a v6 snapshot round-trips owners beyond one byte`() {
        val s = sample()
        val ids = intArrayOf(0, 1, 200, 257, 40_000, 65_535)
        for (id in ids) if (id != 0) s.empires += Empire(id, "R$id", capitalHex = 0, treasury = 0)
        for (h in ids.indices) { s.owner[h] = ids[h]; s.control[h] = if (ids[h] == 0) 0 else 50 }
        assertEquals(s.owner, Snapshot.decode(Snapshot.encode(s)).owner)
    }

    @Test fun `a v5 snapshot decodes with its owners widened and unsigned`() {
        val s = sample().also { it.empires += Empire(200, "R200", 0, 0); it.owner[0] = 200; it.control[0] = 50 }
        assertEquals(200, Snapshot.decode(encodeV5(s)).owner[0])
    }

    // --- Round 11: a count per unit type on every army -----------------------------------------

    @Test fun `a v7 snapshot round-trips an army's composition and path`() {
        val s = sample().also { it.armies += Army(90, 1, 3, UnitTypes.counts(60, 30, 10), ArrayDeque(listOf(4, 5))) }
        val a = Snapshot.decode(Snapshot.encode(s)).armies.first { it.id == 90 }
        assertContentEquals(intArrayOf(60, 30, 10), a.counts); assertEquals(listOf(4, 5), a.path.toList())
    }

    @Test fun `a v6 snapshot decodes with every army as infantry`() {
        val s = sample().also { it.armies += Army(90, 1, 3, 150, ArrayDeque(listOf(4, 5))) }
        val a = Snapshot.decode(encodeV6(s)).armies.first { it.id == 90 }
        assertContentEquals(intArrayOf(150, 0, 0), a.counts); assertEquals(listOf(4, 5), a.path.toList())
    }

    @Test fun `a v7 record with fewer types than this build knows is padded with zeros`() {
        val s = Snapshot.decode(encodeV7With(intArrayOf(60, 30)))
        assertContentEquals(intArrayOf(60, 30, 0), s.armies.first { it.id == 90 }.counts)
        assertRestOfV7Record(s)
    }

    @Test fun `a v7 record with an unknown type it has none of decodes`() {
        val s = Snapshot.decode(encodeV7With(intArrayOf(60, 30, 10, 0)))
        assertContentEquals(intArrayOf(60, 30, 10), s.armies.first { it.id == 90 }.counts)
        assertRestOfV7Record(s)
    }

    @Test fun `a v7 record with units of an unknown type fails and names the army`() {
        val e = assertFailsWith<IllegalStateException> { Snapshot.decode(encodeV7With(intArrayOf(60, 30, 10, 5))) }
        assertTrue("army 90" in e.message.orEmpty(), "was: ${e.message}")
    }

    /** What follows army 90's counts in [encodeV7With]: a miscounted record would misread it. */
    private fun assertRestOfV7Record(s: WorldState) {
        assertEquals(listOf(4, 5), s.armies.first { it.id == 90 }.path.toList())
        assertEquals(80, s.garrisons.single().strength)
    }

    // --- Round 12: a supply stock on every army ------------------------------------------------

    @Test fun `a v8 snapshot round-trips an army's stock and connection`() {
        val s = sample().also {
            it.armies += Army(90, 1, 3, UnitTypes.counts(60, 30, 10), ArrayDeque(listOf(4, 5)))
                .also { a -> a.stock = 5; a.connected = false }
            it.armies += Army(91, 1, 3, 100)
        }
        val back = Snapshot.decode(Snapshot.encode(s))
        val a = back.armies.first { it.id == 90 }
        val b = back.armies.first { it.id == 91 }
        assertEquals(5, a.stock); assertEquals(false, a.connected); assertEquals(listOf(4, 5), a.path.toList())
        assertEquals(Army.FULL_STOCK, b.stock); assertEquals(true, b.connected)
    }

    @Test fun `what follows an army with a stock decodes intact`() {
        val s = sample().also {
            it.armies.first().stock = 5
            it.armies += Army(91, 2, 40, UnitTypes.counts(7, 8, 9), ArrayDeque(listOf(41, 42)))
        }
        val back = Snapshot.decode(Snapshot.encode(s))
        assertEquals(listOf(1, 91), back.armies.map { it.id })
        assertEquals(listOf(37, 38), back.armies.first().path.toList())
        val next = back.armies.last()
        assertEquals(2, next.empireId); assertEquals(40, next.hex)
        assertContentEquals(intArrayOf(7, 8, 9), next.counts); assertEquals(listOf(41, 42), next.path.toList())
        val garrison = back.garrisons.single()
        assertEquals(listOf(3, 2, 35, 80), garrison.run { listOf(id, empireId, hex, strength) })
    }

    @Test fun `stocks from empty to full encode the same after a round trip`() {
        val s = sample()
        for ((i, stock) in listOf(0, 5, 16, Army.FULL_STOCK).withIndex()) {
            s.armies += Army(90 + i, 2, 3, 100).also { it.stock = stock; it.connected = i % 2 == 0 }
        }
        val bytes = Snapshot.encode(s)
        val back = Snapshot.decode(bytes)
        assertEquals(listOf(0, 5, 16, Army.FULL_STOCK), back.armies.drop(1).map { it.stock })
        assertContentEquals(bytes, Snapshot.encode(back))
    }

    @Test fun `a stock outside what the tuning allows is stored as it is`() {
        val stocks = listOf(-3, Int.MIN_VALUE, Tuning().stockMax + 1, 40)
        val s = sample()
        for ((i, stock) in stocks.withIndex()) s.armies += Army(90 + i, 2, 3, 100).also { it.stock = stock }
        assertEquals(stocks, Snapshot.decode(Snapshot.encode(s)).armies.drop(1).map { it.stock })
    }

    /**
     * The other v8 cases go through the encoder and back, and would not see the two fields swapped,
     * or moved, on both sides alike.
     */
    @Test fun `a v8 army record is its counts, its stock, its connection and its path, byte for byte`() {
        val s = sample().also {
            it.armies.clear()
            it.armies += Army(90, 2, 3, UnitTypes.counts(60, 30, 10), ArrayDeque(listOf(4, 5)))
                .also { a -> a.stock = 5; a.connected = false }
        }
        val written = encodeV8With(stock = 5, connected = false)
        assertContentEquals(unzipped(written), unzipped(Snapshot.encode(s)))

        val back = Snapshot.decode(written)
        val a = back.armies.single()
        assertEquals(5, a.stock); assertEquals(false, a.connected)
        assertContentEquals(intArrayOf(60, 30, 10), a.counts); assertEquals(listOf(4, 5), a.path.toList())
        assertEquals(80, back.garrisons.single().strength)
    }

    @Test fun `a v7 snapshot decodes with every army full and connected`() {
        val s = sample().also { it.armies += Army(90, 1, 3, UnitTypes.counts(60, 30, 10), ArrayDeque(listOf(4, 5))) }
        val a = Snapshot.decode(encodeV7(s)).armies.first { it.id == 90 }
        assertEquals(Army.FULL_STOCK, a.stock); assertEquals(true, a.connected)
        assertContentEquals(intArrayOf(60, 30, 10), a.counts); assertEquals(listOf(4, 5), a.path.toList())
    }

    @Test fun `the snapshot version is 8`() = assertEquals(8, Snapshot.VERSION)

    // --- Round 13: a snapshot that does not decode cleanly -------------------------------------

    @Test fun `a snapshot missing bytes from its end does not decode`() {
        val whole = Snapshot.encode(sample())
        for (cut in 1..8) {
            val e = assertFailsWith<IllegalStateException>("$cut bytes short") { Snapshot.decode(whole.copyOf(whole.size - cut)) }
            assertEquals("snapshot is cut short or its checksum does not match", e.message)
        }
    }

    @Test fun `a snapshot whose checksum does not match does not decode`() {
        val damaged = Snapshot.encode(sample()).also { it[it.size - 8] = (it[it.size - 8] + 1).toByte() }   // the first byte of the CRC
        assertEquals(
            "snapshot is cut short or its checksum does not match",
            assertFailsWith<IllegalStateException> { Snapshot.decode(damaged) }.message,
        )
    }

    @Test fun `a snapshot with bytes after the world does not decode`() {
        val longer = zipped(unzipped(Snapshot.encode(sample())) + byteArrayOf(0))
        assertEquals(
            "snapshot holds bytes after the world",
            assertFailsWith<IllegalStateException> { Snapshot.decode(longer) }.message,
        )
    }

    @Test fun `a negative count does not decode, in a record by type or in an old strength`() {
        val byType = assertFailsWith<IllegalStateException> { Snapshot.decode(encodeV7With(intArrayOf(5, -1, 0))) }
        assertTrue("-1 units of type 1" in byType.message!!, byType.message)
        // Versions 1 to 6 store one strength, which `encodeV6` takes from the army's size.
        val old = assertFailsWith<IllegalStateException> {
            Snapshot.decode(encodeV6(sample().also { it.armies += Army(90, 1, 3, -5) }))
        }
        assertTrue("army 90 has -5 units of type 0" in old.message!!, old.message)
    }

    @Test fun `counts that add up past what an army can hold do not decode`() {
        val e = assertFailsWith<IllegalStateException> {
            Snapshot.decode(encodeV7With(intArrayOf(Int.MAX_VALUE, Int.MAX_VALUE, 3)))
        }
        assertTrue("holds more units than an army can" in e.message!!, e.message)
        // The largest army there is still loads.
        assertEquals(Int.MAX_VALUE, Snapshot.decode(encodeV7With(intArrayOf(Int.MAX_VALUE, 0, 0))).armies.single().size)
    }

    @Test fun `a connected byte that is neither 0 nor 1 does not decode`() {
        for (byte in listOf(2, 255)) {
            val e = assertFailsWith<IllegalStateException> { Snapshot.decode(encodeV8With(stock = 5, connectedByte = byte)) }
            assertTrue("connected byte of" in e.message!!, e.message)
        }
        assertEquals(true, Snapshot.decode(encodeV8With(stock = 5, connectedByte = 1)).armies.single().connected)
        assertEquals(false, Snapshot.decode(encodeV8With(stock = 5, connectedByte = 0)).armies.single().connected)
    }

    private fun unzipped(bytes: ByteArray): ByteArray =
        java.util.zip.GZIPInputStream(java.io.ByteArrayInputStream(bytes)).use { it.readBytes() }

    private fun zipped(bytes: ByteArray): ByteArray {
        val buffer = java.io.ByteArrayOutputStream()
        java.util.zip.GZIPOutputStream(buffer).use { it.write(bytes) }
        return buffer.toByteArray()
    }

    private fun encodeV8With(stock: Int, connected: Boolean): ByteArray =
        encodeV8With(stock, connectedByte = if (connected) 1 else 0)

    /** The v8 layout, written by hand: [sample]'s world with army 90 alone in it, 60, 30 and 10 of the three types. */
    private fun encodeV8With(stock: Int, connectedByte: Int): ByteArray {
        val s = sample()
        val buffer = java.io.ByteArrayOutputStream()
        java.util.zip.GZIPOutputStream(buffer).use { gzip ->
            java.io.DataOutputStream(gzip).use { dos ->
                dos.writeInt(8)
                dos.writeInt(s.width); dos.writeInt(s.height)
                dos.writeLong(s.tick); dos.writeLong(s.seed); dos.writeInt(s.nextEntityId)
                dos.write(s.terrain); dos.write(wideOwnerBytes(s)); dos.write(s.control)
                dos.writeInt(s.empires.size)
                for (e in s.empires) {
                    dos.writeInt(e.id); dos.writeUTF(e.name); dos.writeInt(e.capitalHex)
                    dos.writeInt(e.treasury); dos.writeBoolean(e.eliminated)
                }
                dos.writeInt(1) // one army: id, empire, hex, its counts, its stock, its connection, its path
                dos.writeInt(90); dos.writeInt(2); dos.writeInt(3)
                dos.writeInt(3); dos.writeInt(60); dos.writeInt(30); dos.writeInt(10)
                dos.writeInt(stock)
                dos.writeByte(connectedByte)
                dos.writeInt(2); dos.writeInt(4); dos.writeInt(5)
                dos.writeInt(s.garrisons.size)
                for (g in s.garrisons) {
                    dos.writeInt(g.id); dos.writeInt(g.empireId); dos.writeInt(g.hex); dos.writeInt(g.strength)
                }
                dos.writeInt(0) // no cities
                dos.write(s.edges)
                dos.writeInt(0) // no news owed
                for (e in s.empires) dos.writeInt(e.colorIndex)
            }
        }
        return buffer.toByteArray()
    }

    /** The v7 layout, written by hand: [sample]'s world with army 90 alone in it, holding [counts]. */
    private fun encodeV7With(counts: IntArray): ByteArray {
        val s = sample()
        val buffer = java.io.ByteArrayOutputStream()
        java.util.zip.GZIPOutputStream(buffer).use { gzip ->
            java.io.DataOutputStream(gzip).use { dos ->
                dos.writeInt(7)
                dos.writeInt(s.width); dos.writeInt(s.height)
                dos.writeLong(s.tick); dos.writeLong(s.seed); dos.writeInt(s.nextEntityId)
                dos.write(s.terrain); dos.write(wideOwnerBytes(s)); dos.write(s.control)
                dos.writeInt(s.empires.size)
                for (e in s.empires) {
                    dos.writeInt(e.id); dos.writeUTF(e.name); dos.writeInt(e.capitalHex)
                    dos.writeInt(e.treasury); dos.writeBoolean(e.eliminated)
                }
                dos.writeInt(1) // one army: id, empire, hex, then its counts, then its path
                dos.writeInt(90); dos.writeInt(2); dos.writeInt(3)
                dos.writeInt(counts.size)
                for (c in counts) dos.writeInt(c)
                dos.writeInt(2); dos.writeInt(4); dos.writeInt(5)
                dos.writeInt(s.garrisons.size)
                for (g in s.garrisons) {
                    dos.writeInt(g.id); dos.writeInt(g.empireId); dos.writeInt(g.hex); dos.writeInt(g.strength)
                }
                dos.writeInt(0) // no cities
                dos.write(s.edges)
                dos.writeInt(0) // no news owed
                for (e in s.empires) dos.writeInt(e.colorIndex)
            }
        }
        return buffer.toByteArray()
    }

    /** The v7 layout: the encoder's own body as it was before v8, no supply stock on an army. */
    private fun encodeV7(s: WorldState): ByteArray {
        val buffer = java.io.ByteArrayOutputStream()
        java.util.zip.GZIPOutputStream(buffer).use { gzip ->
            java.io.DataOutputStream(gzip).use { dos ->
                // Header
                dos.writeInt(7)
                dos.writeInt(s.width)
                dos.writeInt(s.height)
                dos.writeLong(s.tick)
                dos.writeLong(s.seed)
                dos.writeInt(s.nextEntityId)

                // Arrays
                dos.write(s.terrain)
                dos.write(wideOwnerBytes(s))
                dos.write(s.control)

                // Empires
                dos.writeInt(s.empires.size)
                for (empire in s.empires) {
                    dos.writeInt(empire.id)
                    dos.writeUTF(empire.name)
                    dos.writeInt(empire.capitalHex)
                    dos.writeInt(empire.treasury)
                    dos.writeBoolean(empire.eliminated)
                }

                // Armies
                dos.writeInt(s.armies.size)
                for (army in s.armies) {
                    dos.writeInt(army.id)
                    dos.writeInt(army.empireId)
                    dos.writeInt(army.hex)
                    dos.writeInt(army.counts.size)
                    for (count in army.counts) dos.writeInt(count)
                    dos.writeInt(army.path.size)
                    for (hex in army.path) {
                        dos.writeInt(hex)
                    }
                }

                // Garrisons
                dos.writeInt(s.garrisons.size)
                for (garrison in s.garrisons) {
                    dos.writeInt(garrison.id)
                    dos.writeInt(garrison.empireId)
                    dos.writeInt(garrison.hex)
                    dos.writeInt(garrison.strength)
                }

                // Cities (v2). -1 stands for a null discoverer/tick: the stream is fixed-width
                // per field, so an absent value needs a value rather than an absent field.
                dos.writeInt(s.cities.size)
                for (city in s.cities) {
                    dos.writeInt(city.id)
                    dos.writeUTF(city.name)
                    dos.writeInt(city.hex)
                    dos.writeBoolean(city.discovered)
                    dos.writeInt(city.discoveredBy ?: -1)
                    dos.writeLong(city.discoveredTick ?: -1L)
                }

                // The edge plane (v3): one byte per hex, the three edges that hex owns.
                dos.write(s.edges)

                // News the world still owes (v4, issue #774): the ids of empires placed since the
                // last tick, which nobody has been told about yet. Appended last, so a v3 reader
                // that stopped after the edges is exactly what a v3 world is — one whose empires
                // have all long since been seen.
                val unannounced = s.empires.filter { !it.announced }
                dos.writeInt(unannounced.size)
                for (empire in unannounced) dos.writeInt(empire.id)

                // Each empire's stored color (v5, issue #949), in the empire block's own order.
                // Appended last, like the news block: a v4 reader stops before it, and a v4 world
                // decodes every empire with the `id % 8` color it already had.
                for (empire in s.empires) dos.writeInt(empire.colorIndex)
            }
        }
        return buffer.toByteArray()
    }

    /** The v6 layout: the encoder's own body as it was before v7, one strength per army. */
    private fun encodeV6(s: WorldState): ByteArray {
        val buffer = java.io.ByteArrayOutputStream()
        java.util.zip.GZIPOutputStream(buffer).use { gzip ->
            java.io.DataOutputStream(gzip).use { dos ->
                // Header
                dos.writeInt(6)
                dos.writeInt(s.width)
                dos.writeInt(s.height)
                dos.writeLong(s.tick)
                dos.writeLong(s.seed)
                dos.writeInt(s.nextEntityId)

                // Arrays
                dos.write(s.terrain)
                dos.write(wideOwnerBytes(s))
                dos.write(s.control)

                // Empires
                dos.writeInt(s.empires.size)
                for (empire in s.empires) {
                    dos.writeInt(empire.id)
                    dos.writeUTF(empire.name)
                    dos.writeInt(empire.capitalHex)
                    dos.writeInt(empire.treasury)
                    dos.writeBoolean(empire.eliminated)
                }

                // Armies
                dos.writeInt(s.armies.size)
                for (army in s.armies) {
                    dos.writeInt(army.id)
                    dos.writeInt(army.empireId)
                    dos.writeInt(army.hex)
                    dos.writeInt(army.size)
                    dos.writeInt(army.path.size)
                    for (hex in army.path) {
                        dos.writeInt(hex)
                    }
                }

                // Garrisons
                dos.writeInt(s.garrisons.size)
                for (garrison in s.garrisons) {
                    dos.writeInt(garrison.id)
                    dos.writeInt(garrison.empireId)
                    dos.writeInt(garrison.hex)
                    dos.writeInt(garrison.strength)
                }

                // Cities (v2). -1 stands for a null discoverer/tick: the stream is fixed-width
                // per field, so an absent value needs a value rather than an absent field.
                dos.writeInt(s.cities.size)
                for (city in s.cities) {
                    dos.writeInt(city.id)
                    dos.writeUTF(city.name)
                    dos.writeInt(city.hex)
                    dos.writeBoolean(city.discovered)
                    dos.writeInt(city.discoveredBy ?: -1)
                    dos.writeLong(city.discoveredTick ?: -1L)
                }

                // The edge plane (v3): one byte per hex, the three edges that hex owns.
                dos.write(s.edges)

                // News the world still owes (v4, issue #774): the ids of empires placed since the
                // last tick, which nobody has been told about yet. Appended last, so a v3 reader
                // that stopped after the edges is exactly what a v3 world is — one whose empires
                // have all long since been seen.
                val unannounced = s.empires.filter { !it.announced }
                dos.writeInt(unannounced.size)
                for (empire in unannounced) dos.writeInt(empire.id)

                // Each empire's stored color (v5, issue #949), in the empire block's own order.
                // Appended last, like the news block: a v4 reader stops before it, and a v4 world
                // decodes every empire with the `id % 8` color it already had.
                for (empire in s.empires) dos.writeInt(empire.colorIndex)
            }
        }
        return buffer.toByteArray()
    }

    /** The owner plane as versions 6 and up store it: two bytes per hex, high byte first. */
    private fun wideOwnerBytes(s: WorldState): ByteArray =
        s.owner.toIntArray().flatMap { listOf((it ushr 8).toByte(), it.toByte()) }.toByteArray()

    /** The v5 layout: the encoder's own body as it was before v6, one byte per owner. */
    private fun encodeV5(s: WorldState): ByteArray {
        val buffer = java.io.ByteArrayOutputStream()
        java.util.zip.GZIPOutputStream(buffer).use { gzip ->
            java.io.DataOutputStream(gzip).use { dos ->
                // Header
                dos.writeInt(5)
                dos.writeInt(s.width)
                dos.writeInt(s.height)
                dos.writeLong(s.tick)
                dos.writeLong(s.seed)
                dos.writeInt(s.nextEntityId)

                // Arrays
                dos.write(s.terrain)
                dos.write(legacyOwnerBytes(s))
                dos.write(s.control)

                // Empires
                dos.writeInt(s.empires.size)
                for (empire in s.empires) {
                    dos.writeInt(empire.id)
                    dos.writeUTF(empire.name)
                    dos.writeInt(empire.capitalHex)
                    dos.writeInt(empire.treasury)
                    dos.writeBoolean(empire.eliminated)
                }

                // Armies
                dos.writeInt(s.armies.size)
                for (army in s.armies) {
                    dos.writeInt(army.id)
                    dos.writeInt(army.empireId)
                    dos.writeInt(army.hex)
                    dos.writeInt(army.size)
                    dos.writeInt(army.path.size)
                    for (hex in army.path) {
                        dos.writeInt(hex)
                    }
                }

                // Garrisons
                dos.writeInt(s.garrisons.size)
                for (garrison in s.garrisons) {
                    dos.writeInt(garrison.id)
                    dos.writeInt(garrison.empireId)
                    dos.writeInt(garrison.hex)
                    dos.writeInt(garrison.strength)
                }

                // Cities (v2). -1 stands for a null discoverer/tick: the stream is fixed-width
                // per field, so an absent value needs a value rather than an absent field.
                dos.writeInt(s.cities.size)
                for (city in s.cities) {
                    dos.writeInt(city.id)
                    dos.writeUTF(city.name)
                    dos.writeInt(city.hex)
                    dos.writeBoolean(city.discovered)
                    dos.writeInt(city.discoveredBy ?: -1)
                    dos.writeLong(city.discoveredTick ?: -1L)
                }

                // The edge plane (v3): one byte per hex, the three edges that hex owns.
                dos.write(s.edges)

                // News the world still owes (v4, issue #774): the ids of empires placed since the
                // last tick, which nobody has been told about yet. Appended last, so a v3 reader
                // that stopped after the edges is exactly what a v3 world is — one whose empires
                // have all long since been seen.
                val unannounced = s.empires.filter { !it.announced }
                dos.writeInt(unannounced.size)
                for (empire in unannounced) dos.writeInt(empire.id)

                // Each empire's stored color (v5, issue #949), in the empire block's own order.
                // Appended last, like the news block: a v4 reader stops before it, and a v4 world
                // decodes every empire with the `id % 8` color it already had.
                for (empire in s.empires) dos.writeInt(empire.colorIndex)
            }
        }
        return buffer.toByteArray()
    }

    /** The v4 layout, written by hand: v3 plus the news block, no colors. */
    private fun encodeV4(s: WorldState): ByteArray {
        val v3 = java.util.zip.GZIPInputStream(encodeV3(s).inputStream()).readBytes()
        val buffer = java.io.ByteArrayOutputStream()
        java.util.zip.GZIPOutputStream(buffer).use { gzip ->
            java.io.DataOutputStream(gzip).use { dos ->
                dos.writeInt(4)
                dos.write(v3, 4, v3.size - 4)
                val unannounced = s.empires.filter { !it.announced }
                dos.writeInt(unannounced.size)
                for (e in unannounced) dos.writeInt(e.id)
            }
        }
        return buffer.toByteArray()
    }

    /** The owner plane as versions 1 to 5 store it: one byte per hex. */
    private fun legacyOwnerBytes(s: WorldState): ByteArray =
        s.owner.toIntArray().map { it.toByte() }.toByteArray()

    /** The v3 layout, written by hand — the format as round 8 left it: edges, no news block. */
    private fun encodeV3(s: WorldState): ByteArray {
        val buffer = java.io.ByteArrayOutputStream()
        java.util.zip.GZIPOutputStream(buffer).use { gzip ->
            java.io.DataOutputStream(gzip).use { dos ->
                dos.writeInt(3)
                dos.writeInt(s.width); dos.writeInt(s.height)
                dos.writeLong(s.tick); dos.writeLong(s.seed); dos.writeInt(s.nextEntityId)
                dos.write(s.terrain); dos.write(legacyOwnerBytes(s)); dos.write(s.control)
                dos.writeInt(s.empires.size)
                for (e in s.empires) {
                    dos.writeInt(e.id); dos.writeUTF(e.name); dos.writeInt(e.capitalHex)
                    dos.writeInt(e.treasury); dos.writeBoolean(e.eliminated)
                }
                dos.writeInt(s.armies.size)
                for (a in s.armies) {
                    dos.writeInt(a.id); dos.writeInt(a.empireId); dos.writeInt(a.hex); dos.writeInt(a.size)
                    dos.writeInt(a.path.size)
                    for (hex in a.path) dos.writeInt(hex)
                }
                dos.writeInt(s.garrisons.size)
                for (g in s.garrisons) {
                    dos.writeInt(g.id); dos.writeInt(g.empireId); dos.writeInt(g.hex); dos.writeInt(g.strength)
                }
                dos.writeInt(s.cities.size)
                for (c in s.cities) {
                    dos.writeInt(c.id); dos.writeUTF(c.name); dos.writeInt(c.hex)
                    dos.writeBoolean(c.discovered); dos.writeInt(c.discoveredBy ?: -1); dos.writeLong(c.discoveredTick ?: -1L)
                }
                dos.write(s.edges)
            }
        }
        return buffer.toByteArray()
    }

    /** The v2 layout, written by hand — the format as round 7 left it: cities, no edges. */
    private fun encodeV2(s: WorldState): ByteArray {
        val buffer = java.io.ByteArrayOutputStream()
        java.util.zip.GZIPOutputStream(buffer).use { gzip ->
            java.io.DataOutputStream(gzip).use { dos ->
                dos.writeInt(2)
                dos.writeInt(s.width); dos.writeInt(s.height)
                dos.writeLong(s.tick); dos.writeLong(s.seed); dos.writeInt(s.nextEntityId)
                dos.write(s.terrain); dos.write(legacyOwnerBytes(s)); dos.write(s.control)
                dos.writeInt(s.empires.size)
                for (e in s.empires) {
                    dos.writeInt(e.id); dos.writeUTF(e.name); dos.writeInt(e.capitalHex)
                    dos.writeInt(e.treasury); dos.writeBoolean(e.eliminated)
                }
                dos.writeInt(s.armies.size)
                for (a in s.armies) {
                    dos.writeInt(a.id); dos.writeInt(a.empireId); dos.writeInt(a.hex); dos.writeInt(a.size)
                    dos.writeInt(a.path.size)
                    for (hex in a.path) dos.writeInt(hex)
                }
                dos.writeInt(s.garrisons.size)
                for (g in s.garrisons) {
                    dos.writeInt(g.id); dos.writeInt(g.empireId); dos.writeInt(g.hex); dos.writeInt(g.strength)
                }
                dos.writeInt(s.cities.size)
                for (c in s.cities) {
                    dos.writeInt(c.id); dos.writeUTF(c.name); dos.writeInt(c.hex)
                    dos.writeBoolean(c.discovered); dos.writeInt(c.discoveredBy ?: -1); dos.writeLong(c.discoveredTick ?: -1L)
                }
            }
        }
        return buffer.toByteArray()
    }

    /** The v1 layout, written by hand — the format as it was before cities existed. */
    private fun encodeV1(s: WorldState): ByteArray {
        val buffer = java.io.ByteArrayOutputStream()
        java.util.zip.GZIPOutputStream(buffer).use { gzip ->
            java.io.DataOutputStream(gzip).use { dos ->
                dos.writeInt(1)
                dos.writeInt(s.width); dos.writeInt(s.height)
                dos.writeLong(s.tick); dos.writeLong(s.seed); dos.writeInt(s.nextEntityId)
                dos.write(s.terrain); dos.write(legacyOwnerBytes(s)); dos.write(s.control)
                dos.writeInt(s.empires.size)
                for (e in s.empires) {
                    dos.writeInt(e.id); dos.writeUTF(e.name); dos.writeInt(e.capitalHex)
                    dos.writeInt(e.treasury); dos.writeBoolean(e.eliminated)
                }
                dos.writeInt(s.armies.size)
                for (a in s.armies) {
                    dos.writeInt(a.id); dos.writeInt(a.empireId); dos.writeInt(a.hex); dos.writeInt(a.size)
                    dos.writeInt(a.path.size)
                    for (hex in a.path) dos.writeInt(hex)
                }
                dos.writeInt(s.garrisons.size)
                for (g in s.garrisons) {
                    dos.writeInt(g.id); dos.writeInt(g.empireId); dos.writeInt(g.hex); dos.writeInt(g.strength)
                }
            }
        }
        return buffer.toByteArray()
    }

}
