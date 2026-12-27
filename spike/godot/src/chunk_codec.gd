class_name ChunkCodec
extends RefCounted
## Decoder for the backend's chunk payload (`sim/.../ChunkCodec.kt`).
##
## Whatever the wire version, a decoded chunk holds one RGBA texel per hex —
## R terrain, G owner (low byte), B control, A edges — which is exactly the
## v2 payload, so a v2 chunk goes to the GPU without being touched. A v3
## chunk also keeps the owner's high byte in `owner_hi`.

const SIZE := 64
const HEADER := 16


class Chunk:
	var error := ""
	var cx := 0
	var cy := 0
	var tick := 0
	var version := 0
	var rgba := PackedByteArray()
	var owner_hi := PackedByteArray()

	func terrain(lx: int, ly: int) -> int:
		return rgba[(ly * SIZE + lx) * 4]

	func owner(lx: int, ly: int) -> int:
		var i := ly * SIZE + lx
		var hi := 0 if owner_hi.is_empty() else owner_hi[i]
		return hi * 256 + rgba[i * 4 + 1]

	func control(lx: int, ly: int) -> int:
		return rgba[(ly * SIZE + lx) * 4 + 2]

	func edges(lx: int, ly: int) -> int:
		return rgba[(ly * SIZE + lx) * 4 + 3]


static func _int32(b: PackedByteArray, at: int) -> int:
	return (b[at] << 24) | (b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3]


static func decode(bytes: PackedByteArray) -> Chunk:
	var c := Chunk.new()
	if bytes.size() < HEADER:
		c.error = "payload shorter than the header"
		return c
	c.cx = _int32(bytes, 0)
	c.cy = _int32(bytes, 4)
	c.tick = _int32(bytes, 8)
	c.version = _int32(bytes, 12)
	var hexes := SIZE * SIZE
	if c.version == 2:
		if bytes.size() != HEADER + hexes * 4:
			c.error = "v2 payload has the wrong length"
			return c
		c.rgba = bytes.slice(HEADER)
	elif c.version == 3:
		if bytes.size() != HEADER + hexes * 5:
			c.error = "v3 payload has the wrong length"
			return c
		c.rgba.resize(hexes * 4)
		c.owner_hi.resize(hexes)
		var at := HEADER
		for i in hexes:
			c.rgba[i * 4] = bytes[at]
			c.owner_hi[i] = bytes[at + 1]
			c.rgba[i * 4 + 1] = bytes[at + 2]
			c.rgba[i * 4 + 2] = bytes[at + 3]
			c.rgba[i * 4 + 3] = bytes[at + 4]
			at += 5
	else:
		c.error = "unknown chunk version %d" % c.version
	return c
