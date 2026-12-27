package er.sim

import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.DataInputStream
import java.io.DataOutputStream
import java.util.zip.GZIPInputStream
import java.util.zip.GZIPOutputStream

object Snapshot {
    /**
     * v2 adds the city block (round-7 spec §2). v1 is still ACCEPTED on decode, because Georg's
     * rollout ruling is "new worlds only — existing snapshots load unchanged": a world written
     * before this round has no city block at all, and reading past its garrisons would fail on
     * every stored tick rather than on none.
     *
     * v6 widens the owner plane, in place, from one byte per hex to two (round 10).
     *
     * v7 gives an army record, in place of its one strength, a type count and then one count per
     * unit type (round 11), so that a further type needs no new version.
     *
     * v8 adds an army's supply stock and whether it was connected, between its counts and its path
     * (round 12). Every army of an older world loads with a full stock, connected.
     */
    const val VERSION = 8
    /** The oldest layout this codec can still read. */
    const val MIN_VERSION = 1

    fun encode(s: WorldState): ByteArray {
        val buffer = ByteArrayOutputStream()
        GZIPOutputStream(buffer).use { gzip ->
            DataOutputStream(gzip).use { dos ->
                // Header
                dos.writeInt(VERSION)
                dos.writeInt(s.width)
                dos.writeInt(s.height)
                dos.writeLong(s.tick)
                dos.writeLong(s.seed)
                dos.writeInt(s.nextEntityId)

                // Arrays
                dos.write(s.terrain)
                dos.write(ownerBytes(s.owner))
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
                    dos.writeInt(army.stock)
                    dos.writeBoolean(army.connected)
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

    fun decode(bytes: ByteArray): WorldState {
        val buffer = ByteArrayInputStream(bytes)
        return GZIPInputStream(buffer).use { gzip ->
            DataInputStream(gzip).use { dis ->
                // Header
                val version = dis.readInt()
                check(version in MIN_VERSION..VERSION) { "Unsupported snapshot version: $version" }
                val width = dis.readInt()
                val height = dis.readInt()
                val tick = dis.readLong()
                val seed = dis.readLong()
                val nextEntityId = dis.readInt()

                // Arrays
                val terrain = ByteArray(width * height)
                dis.readFully(terrain)
                val owner = readOwners(dis, version, width * height)
                val control = ByteArray(width * height)
                dis.readFully(control)

                // Empires
                val empires = mutableListOf<Empire>()
                val empireCount = dis.readInt()
                for (i in 0 until empireCount) {
                    val id = dis.readInt()
                    val name = dis.readUTF()
                    val capitalHex = dis.readInt()
                    val treasury = dis.readInt()
                    val eliminated = dis.readBoolean()
                    empires += Empire(id, name, capitalHex, treasury, eliminated)
                }

                // Armies
                val armies = mutableListOf<Army>()
                val armyCount = dis.readInt()
                for (i in 0 until armyCount) {
                    val id = dis.readInt()
                    val empireId = dis.readInt()
                    val hex = dis.readInt()
                    val counts = readCounts(dis, version, id)
                    val stock = if (version >= 8) dis.readInt() else Army.FULL_STOCK
                    val connected = if (version >= 8) dis.readBoolean() else true
                    val pathSize = dis.readInt()
                    val path = ArrayDeque<Int>()
                    for (j in 0 until pathSize) {
                        path.add(dis.readInt())
                    }
                    armies += Army(id, empireId, hex, counts, path).also {
                        it.stock = stock
                        it.connected = connected
                    }
                }

                // Garrisons
                val garrisons = mutableListOf<Garrison>()
                val garrisonCount = dis.readInt()
                for (i in 0 until garrisonCount) {
                    val id = dis.readInt()
                    val empireId = dis.readInt()
                    val hex = dis.readInt()
                    val strength = dis.readInt()
                    garrisons += Garrison(id, empireId, hex, strength)
                }

                // v1 wrote nothing after the garrisons, so there is nothing to read: an empty
                // list is what a pre-cities world honestly has.
                val cities = mutableListOf<City>()
                if (version >= 2) {
                    val cityCount = dis.readInt()
                    for (i in 0 until cityCount) {
                        val id = dis.readInt()
                        val name = dis.readUTF()
                        val hex = dis.readInt()
                        val discovered = dis.readBoolean()
                        val discoveredBy = dis.readInt().takeIf { it >= 0 }
                        val discoveredTick = dis.readLong().takeIf { it >= 0 }
                        cities += City(id, name, hex, discovered, discoveredBy, discoveredTick)
                    }
                }

                // v3 carries the edge plane; anything older simply has no rivers, which is what
                // a world written before they existed honestly has. Same rule the city block
                // follows one version down.
                val edges = ByteArray(width * height)
                if (version >= 3) dis.readFully(edges)

                // v4 carries the news the world still owes (issue #774). Older worlds carry no
                // such block and are read as "every empire has been seen" — the constructor's own
                // default — rather than as a board about to announce all of itself at once.
                if (version >= 4) {
                    val pending = dis.readInt()
                    for (i in 0 until pending) {
                        val id = dis.readInt()
                        empires.firstOrNull { it.id == id }?.announced = false
                    }
                }

                // v5 carries each empire's stored color (issue #949). Older worlds keep the
                // constructor's `id % 8` — the color every empire in them already had.
                if (version >= 5) {
                    for (empire in empires) empire.colorIndex = dis.readInt()
                }

                WorldState(
                    width, height, terrain, owner, control, empires, armies, garrisons,
                    tick, seed, nextEntityId, cities, edges = edges,
                )
            }
        }
    }

    /** The v6 owner plane: two bytes per hex, big-endian and unsigned. */
    private fun ownerBytes(owner: OwnerPlane): ByteArray {
        val bytes = ByteArray(owner.size * 2)
        for (h in 0 until owner.size) {
            val realmId = owner[h]
            bytes[2 * h] = (realmId ushr 8).toByte()
            bytes[2 * h + 1] = realmId.toByte()
        }
        return bytes
    }

    /** Versions 1 to 5 stored one unsigned byte per hex, where v6 stores two. */
    private fun readOwners(dis: DataInputStream, version: Int, size: Int): OwnerPlane {
        val owner = OwnerPlane(size)
        if (version >= 6) {
            val bytes = ByteArray(size * 2)
            dis.readFully(bytes)
            for (h in 0 until size) {
                owner[h] = ((bytes[2 * h].toInt() and 0xFF) shl 8) or (bytes[2 * h + 1].toInt() and 0xFF)
            }
        } else {
            val bytes = ByteArray(size)
            dis.readFully(bytes)
            for (h in 0 until size) owner[h] = bytes[h].toInt() and 0xFF
        }
        return owner
    }

    /**
     * Versions 1 to 6 stored one strength, which is that many infantry. A v7 record says how many
     * types it names: one this build knows and the record does not has no units, and one this build
     * does not know must have none, since the army would otherwise lose them without a word.
     */
    private fun readCounts(dis: DataInputStream, version: Int, armyId: Int): IntArray {
        if (version < 7) return UnitTypes.counts(infantry = dis.readInt())
        val counts = IntArray(UnitTypes.COUNT)
        val typeCount = dis.readInt()
        for (type in 0 until typeCount) {
            val count = dis.readInt()
            if (type < UnitTypes.COUNT) {
                counts[type] = count
            } else {
                check(count == 0) { "army $armyId has $count units of type $type, which this build does not know" }
            }
        }
        return counts
    }
}
