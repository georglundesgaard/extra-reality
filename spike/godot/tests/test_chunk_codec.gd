extends RefCounted
## The chunk wire format of sim/src/main/kotlin/er/sim/ChunkCodec.kt: a 16-byte
## big-endian header (cx, cy, tickLow, version) and 64×64 hexes, row-major;
## v2 is [terrain, owner, control, edges], v3 has a two-byte owner.

var t


func _chunk(version: int, bytes_per_hex: int) -> PackedByteArray:
	var b := PackedByteArray()
	b.resize(16 + 64 * 64 * bytes_per_hex)
	b.fill(0)
	# cx = 3, cy = 258, tick = 70000, version
	b[3] = 3
	b[6] = 1; b[7] = 2
	b[9] = 1; b[10] = 0x11; b[11] = 0x70
	b[15] = version
	return b


func test_decodes_a_v2_chunk() -> void:
	var b := _chunk(2, 4)
	var at := 16 + (5 * 64 + 7) * 4  # hex lx=7, ly=5
	b[at] = 3; b[at + 1] = 9; b[at + 2] = 200; b[at + 3] = 0x15
	var c := ChunkCodec.decode(b)
	t.eq(c.error, "", "no error")
	t.eq(c.cx, 3, "cx"); t.eq(c.cy, 258, "cy"); t.eq(c.tick, 70000, "tick"); t.eq(c.version, 2, "version")
	t.eq(c.rgba.size(), 64 * 64 * 4, "one RGBA texel per hex")
	t.eq(c.terrain(7, 5), 3, "terrain"); t.eq(c.owner(7, 5), 9, "owner")
	t.eq(c.control(7, 5), 200, "control"); t.eq(c.edges(7, 5), 0x15, "edges")


func test_decodes_a_v3_chunk_with_a_two_byte_owner() -> void:
	var b := _chunk(3, 5)
	var at := 16 + (5 * 64 + 7) * 5
	b[at] = 2; b[at + 1] = 1; b[at + 2] = 44; b[at + 3] = 17; b[at + 4] = 0x02
	var c := ChunkCodec.decode(b)
	t.eq(c.error, "", "no error")
	t.eq(c.terrain(7, 5), 2, "terrain"); t.eq(c.owner(7, 5), 300, "owner is hi * 256 + lo")
	t.eq(c.control(7, 5), 17, "control"); t.eq(c.edges(7, 5), 0x02, "edges")


func test_refuses_what_it_does_not_know() -> void:
	t.ok(ChunkCodec.decode(PackedByteArray([1, 2, 3])).error != "", "a short payload is an error")
	t.ok(ChunkCodec.decode(_chunk(9, 4)).error != "", "an unknown version is an error")
	var truncated := _chunk(2, 4)
	truncated.resize(100)
	t.ok(ChunkCodec.decode(truncated).error != "", "a truncated payload is an error")
