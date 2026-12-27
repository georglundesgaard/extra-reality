class_name WorldView
extends Node3D
## The ground: one data texture for the whole world, one shader for every
## band, geometry per 64×64 chunk that exists only while the chunk is on
## screen, and trees (a real CC0 model) per chunk from L2 on.
##
## Everything visual is derived: relief, tree positions and sizes are
## functions of the public visual seed, the hex and its terrain. Nothing here
## is stored and nothing uses the world seed.

const CHUNK := 64
const VISUAL_SEED := 20261227

## Band thresholds, pixels per hex (section 6 of the master plan), and the
## widths of the cross-fades around them.
const L1_MIN := 6.0
const L2_MIN := 24.0
const L3_MIN := 96.0
const RELIEF_FADE := Vector2(4.5, 8.0)     # flat -> relief, around L0|L1
const DETAIL_FADE := Vector2(18.0, 28.0)   # canopy -> trees, block -> figures, around L1|L2
const UNIT_FADE := Vector2(80.0, 110.0)    # posed figures -> animated, around L2|L3
const DENSE_MIN := 4.5                      # below this the ground is one flat quad
const TREES_ON := 16.0
const TREES_OFF := 14.0

var width := 0
var height := 0
var chunks_x := 0
var chunks_y := 0
var chunks: Dictionary = {}                 # Vector2i -> ChunkCodec.Chunk
var material: ShaderMaterial
var tree_material: ShaderMaterial

var px_per_hex := 1.0
var relief := 0.0
var detail := 0.0
var unit := 0.0

var stats := {"chunk_nodes": 0, "tree_nodes": 0, "trees": 0, "chunk_builds": 0, "tree_builds": 0, "max_tree_build_ms": 0.0}

var _image: Image
var _texture: ImageTexture
var _dirty := false
var _palette_tex: ImageTexture
var _dense_mesh: ArrayMesh
var _far: MeshInstance3D
var _chunk_nodes: Dictionary = {}           # Vector2i -> MeshInstance3D
var _tree_nodes: Dictionary = {}            # Vector2i -> MultiMeshInstance3D
var _tree_mesh: Mesh
var _visible := Rect2i()


## Hexes that carry an army or a place when the world loads: no trees are planted there, so the
## figures and buildings stay visible. (An army that walks into a forest later would need the
## hex's trees thinned at that moment; the spike's world stands still.)
var clear_hexes: Dictionary = {}


func setup(meta: Dictionary) -> void:
	for e in meta.get("empires", []):
		clear_hexes[HexMath.from_id(int(e["capitalHex"]), int(meta["width"]))] = true
	for c in meta.get("cities", []):
		clear_hexes[HexMath.from_id(int(c["hex"]), int(meta["width"]))] = true
	for force in meta.get("forces", []):
		for g in force["garrisons"]:
			clear_hexes[HexMath.from_id(int(g["hex"]), int(meta["width"]))] = true
		for a in force["armies"]:
			clear_hexes[HexMath.from_id(int(a["hex"]), int(meta["width"]))] = true
	width = int(meta["width"])
	height = int(meta["height"])
	chunks_x = int(meta["chunksX"])
	chunks_y = int(meta["chunksY"])
	_image = Image.create_empty(chunks_x * CHUNK, chunks_y * CHUNK, false, Image.FORMAT_RGBA8)
	_image.fill(Color8(255, 0, 0, 0))  # terrain 255: not loaded yet
	_texture = ImageTexture.create_from_image(_image)

	var pal := Image.create_empty(256, 1, false, Image.FORMAT_RGBA8)
	pal.fill(Color(1, 1, 1))
	for e in meta["empires"]:
		var id := int(e["id"])
		if id < 256:
			pal.set_pixel(id, 0, Color.html(e["color"]))
	_palette_tex = ImageTexture.create_from_image(pal)

	material = ShaderMaterial.new()
	material.shader = load("res://shaders/ground.gdshader")
	material.set_shader_parameter("world_data", _texture)
	material.set_shader_parameter("palette", _palette_tex)
	material.set_shader_parameter("world_size", Vector2i(width, height))
	material.set_shader_parameter("visual_seed", VISUAL_SEED)

	_dense_mesh = _build_dense_mesh()
	_far = MeshInstance3D.new()
	_far.mesh = _build_far_mesh()
	_far.material_override = material
	_far.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
	add_child(_far)

	tree_material = ShaderMaterial.new()
	tree_material.shader = load("res://shaders/prop.gdshader")
	tree_material.set_shader_parameter("atlas", load("res://assets/kaykit_hexagon/hexagons_medieval.png"))
	var tree_scene: Node = load("res://assets/kaykit_hexagon/tree_single_A.gltf").instantiate()
	_tree_mesh = find_mesh(tree_scene)
	tree_scene.free()


func add_chunk(chunk: ChunkCodec.Chunk) -> void:
	var key := Vector2i(chunk.cx, chunk.cy)
	chunks[key] = chunk
	var img := Image.create_from_data(CHUNK, CHUNK, false, Image.FORMAT_RGBA8, chunk.rgba)
	_image.blit_rect(img, Rect2i(0, 0, CHUNK, CHUNK), key * CHUNK)
	_dirty = true
	# Trees of a chunk that arrives after it came into view are built on the next update.


func world_bounds() -> Rect2:
	return Rect2(-0.5, -HexMath.RADIUS, width + 0.5, (height - 1) * HexMath.ROW + 2.0 * HexMath.RADIUS)


# --- per-frame -----------------------------------------------------------------------------

## Called by the camera rig's owner every frame with the ground rectangle on screen.
func update_view(p_px_per_hex: float, ground: Rect2) -> void:
	if _dirty:
		_texture.update(_image)
		_dirty = false
	px_per_hex = p_px_per_hex
	relief = smoothstep(RELIEF_FADE.x, RELIEF_FADE.y, px_per_hex)
	detail = smoothstep(DETAIL_FADE.x, DETAIL_FADE.y, px_per_hex)
	unit = smoothstep(UNIT_FADE.x, UNIT_FADE.y, px_per_hex)
	material.set_shader_parameter("px_per_hex", px_per_hex)
	material.set_shader_parameter("relief", relief)
	material.set_shader_parameter("canopy", 1.0 - detail)
	material.set_shader_parameter("grid", detail)
	tree_material.set_shader_parameter("grow", detail)

	var dense := px_per_hex >= DENSE_MIN
	_far.position.y = -0.3 if dense else 0.0
	var want := Rect2i()
	if dense:
		var g := ground.grow(3.0)
		var c0 := Vector2i(floori(g.position.x / CHUNK), floori(g.position.y / (CHUNK * HexMath.ROW)))
		var c1 := Vector2i(floori(g.end.x / CHUNK), floori(g.end.y / (CHUNK * HexMath.ROW)))
		c0 = c0.clamp(Vector2i.ZERO, Vector2i(chunks_x - 1, chunks_y - 1))
		c1 = c1.clamp(Vector2i.ZERO, Vector2i(chunks_x - 1, chunks_y - 1))
		want = Rect2i(c0, c1 - c0 + Vector2i.ONE)
	_visible = want

	# Geometry exists only for chunks on screen.
	for key: Vector2i in _chunk_nodes.keys():
		if not want.has_point(key):
			_chunk_nodes[key].queue_free()
			_chunk_nodes.erase(key)
	for cy in range(want.position.y, want.end.y):
		for cx in range(want.position.x, want.end.x):
			var key := Vector2i(cx, cy)
			if not _chunk_nodes.has(key):
				var mi := MeshInstance3D.new()
				mi.mesh = _dense_mesh
				mi.material_override = material
				mi.position = Vector3(cx * CHUNK, 0.0, cy * CHUNK * HexMath.ROW)
				mi.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
				add_child(mi)
				_chunk_nodes[key] = mi
				stats.chunk_builds += 1

	# Trees: built one chunk a frame, so that crossing into L2 never costs a long frame.
	var trees_wanted := px_per_hex >= TREES_ON
	var trees_kept := px_per_hex >= TREES_OFF
	for key: Vector2i in _tree_nodes.keys():
		if not trees_kept or not want.has_point(key):
			stats.trees -= _tree_nodes[key].multimesh.instance_count
			_tree_nodes[key].queue_free()
			_tree_nodes.erase(key)
	if trees_wanted:
		for cy in range(want.position.y, want.end.y):
			var built := false
			for cx in range(want.position.x, want.end.x):
				var key := Vector2i(cx, cy)
				if not _tree_nodes.has(key) and chunks.has(key):
					var t0 := Time.get_ticks_usec()
					_tree_nodes[key] = _build_trees(key)
					stats.tree_builds += 1
					stats.max_tree_build_ms = maxf(stats.max_tree_build_ms, (Time.get_ticks_usec() - t0) / 1000.0)
					built = true
					break
			if built:
				break
	stats.chunk_nodes = _chunk_nodes.size()
	stats.tree_nodes = _tree_nodes.size()


## True when every chunk on screen has its data (and, from L2 on, its trees).
func is_settled() -> bool:
	if px_per_hex < DENSE_MIN:
		return true
	for cy in range(_visible.position.y, _visible.end.y):
		for cx in range(_visible.position.x, _visible.end.x):
			var key := Vector2i(cx, cy)
			if not chunks.has(key):
				return false
			if px_per_hex >= TREES_ON and not _tree_nodes.has(key):
				return false
	return true


# --- derived relief (must match shaders/ground.gdshader) ------------------------------------

func hex_data(col: int, row: int) -> Color:
	# r terrain, g owner, b control, a edges, as integers in a Color's floats.
	if col < 0 or row < 0 or col >= width or row >= height:
		return Color(0, 0, 0, 0)
	var chunk: ChunkCodec.Chunk = chunks.get(Vector2i(col / CHUNK, row / CHUNK))
	if chunk == null:
		return Color(255, 0, 0, 0)
	var i := ((row % CHUNK) * CHUNK + (col % CHUNK)) * 4
	return Color(chunk.rgba[i], chunk.rgba[i + 1], chunk.rgba[i + 2], chunk.rgba[i + 3])


func terrain_at(col: int, row: int) -> int:
	return int(hex_data(col, row).r)


static func hex_rand(col: int, row: int) -> float:
	var x := ((col * 0x9E3779B1) ^ (row * 0x85EBCA77) ^ (VISUAL_SEED * 0xC2B2AE3D)) & 0xFFFFFFFF
	x ^= x >> 15
	x = (x * 0x2C1B3C6D) & 0xFFFFFFFF
	x ^= x >> 12
	x = (x * 0x297A2D39) & 0xFFFFFFFF
	x ^= x >> 15
	return float(x & 0xFFFF) / 65535.0


func hex_level(col: int, row: int) -> float:
	match terrain_at(col, row):
		0: return -0.12
		1: return 0.02
		2: return 0.04 + 0.12 * (1.0 - detail)
		3: return 0.16
		4: return 0.42
	return 0.0


func hex_peak(col: int, row: int) -> float:
	var r := hex_rand(col, row)
	match terrain_at(col, row):
		1: return 0.03 * r
		2: return 0.02 + 0.05 * r + 0.08 * (1.0 - detail)
		3: return 0.12 + 0.20 * r
		4: return 0.50 + 0.70 * r
	return 0.0


## Height of a hex centre, before the relief factor.
func hex_height(col: int, row: int) -> float:
	return hex_level(col, row) + hex_peak(col, row)


# Corners clockwise on the map from the south-east one, and the two neighbours (sim
# direction indices) that share each corner with the hex.
const CORNER_NEIGHBOURS: Array = [[1, 5], [5, 4], [4, 0], [0, 2], [2, 3], [3, 1]]


func _corner_level(h: Vector2i, k: int) -> float:
	var a := HexMath.neighbour(h.x, h.y, CORNER_NEIGHBOURS[k][0])
	var b := HexMath.neighbour(h.x, h.y, CORNER_NEIGHBOURS[k][1])
	return (hex_level(h.x, h.y) + hex_level(a.x, a.y) + hex_level(b.x, b.y)) / 3.0


## Height of the drawn ground at a map point. The mesh is a fan per hex — centre to its six
## corners — so this is the barycentric mix over the fan triangle the point is in.
func ground_height(p: Vector2) -> float:
	if relief <= 0.0:
		return 0.0
	var h := HexMath.hex_at(p)
	var l := p - HexMath.center(h.x, h.y)
	var k := int(floor(fposmod(atan2(l.y, l.x) - PI / 6.0, TAU) / (PI / 3.0))) % 6
	var a0 := PI / 6.0 + k * PI / 3.0
	var va := Vector2(cos(a0), sin(a0)) * HexMath.RADIUS
	var vb := Vector2(cos(a0 + PI / 3.0), sin(a0 + PI / 3.0)) * HexMath.RADIUS
	var det := va.x * vb.y - va.y * vb.x
	var wa := (l.x * vb.y - l.y * vb.x) / det
	var wb := (va.x * l.y - va.y * l.x) / det
	var h0 := hex_height(h.x, h.y)
	return (h0 + wa * (_corner_level(h, k) - h0) + wb * (_corner_level(h, (k + 1) % 6) - h0)) * relief


func ground_point(col: int, row: int) -> Vector3:
	var c := HexMath.center(col, row)
	return Vector3(c.x, hex_height(col, row) * relief, c.y)


## A point of the hex that faces the camera (which looks north): a quarter of the way from the
## centre to the southern corner, on the drawn ground. The centre itself is the apex of the
## hex's fan, and a ray through an apex grazes it — on a mountain it lands on the hex behind.
func click_point(col: int, row: int) -> Vector3:
	var c := HexMath.center(col, row) + Vector2(0.0, HexMath.RADIUS * 0.3)
	return Vector3(c.x, ground_height(c), c.y)


## The hex under a ray, walking down from above the highest relief until the ray is under
## the ground. Returns (-1, -1) when the ray misses the world.
func pick_hex(origin: Vector3, dir: Vector3) -> Vector2i:
	if dir.y >= -1e-6:
		return Vector2i(-1, -1)
	var top := 1.5 * relief
	var t := (top - origin.y) / dir.y
	var t_end := (-0.2 - origin.y) / dir.y
	var steps := 48 if relief > 0.0 else 1
	var dt := (t_end - t) / steps
	var p := origin + dir * t_end
	for i in steps + 1:
		var q := origin + dir * (t + dt * i)
		if q.y <= ground_height(Vector2(q.x, q.z)):
			# Halve the last step a few times: the first point under the ground, not a point
			# up to one step behind it.
			var lo := t + dt * maxi(i - 1, 0)
			var hi := t + dt * i
			for _j in 6:
				var mid := (lo + hi) * 0.5
				var m := origin + dir * mid
				if m.y <= ground_height(Vector2(m.x, m.z)):
					hi = mid
				else:
					lo = mid
			p = origin + dir * hi
			break
	var h := HexMath.hex_at(Vector2(p.x, p.z))
	if h.x < 0 or h.y < 0 or h.x >= width or h.y >= height:
		return Vector2i(-1, -1)
	return h


# --- geometry ------------------------------------------------------------------------------

func _build_dense_mesh() -> ArrayMesh:
	# A fan per hex: its centre and six corners. Every corner of the lattice is some hex's
	# north or south corner, so three vertices per hex cover it; the grid runs one hex past
	# the chunk on every side for the corners that belong to neighbours. UV.x tells the
	# vertex stage what a vertex is (0 centre, 1 north corner, 2 south corner). The vertex
	# stage lifts them, so this one mesh serves every chunk.
	var n := CHUNK + 2
	var verts := PackedVector3Array()
	var uvs := PackedVector2Array()
	verts.resize(n * n * 3)
	uvs.resize(n * n * 3)
	for gy in n:
		for gx in n:
			var c := HexMath.center(gx - 1, gy - 1)
			var i := (gy * n + gx) * 3
			verts[i] = Vector3(c.x, 0.0, c.y)
			verts[i + 1] = Vector3(c.x, 0.0, c.y - HexMath.RADIUS)
			verts[i + 2] = Vector3(c.x, 0.0, c.y + HexMath.RADIUS)
			uvs[i] = Vector2(0, 0)
			uvs[i + 1] = Vector2(1, 0)
			uvs[i + 2] = Vector2(2, 0)
	var idx := PackedInt32Array()
	idx.resize(CHUNK * CHUNK * 18)
	var k := 0
	for row in CHUNK:
		for col in CHUNK:
			var base := ((row + 1) * n + (col + 1)) * 3
			var ne := HexMath.neighbour(col, row, 3)
			var nw := HexMath.neighbour(col, row, 2)
			var se := HexMath.neighbour(col, row, 5)
			var sw := HexMath.neighbour(col, row, 4)
			# Corners clockwise seen from above: N, NE, SE, S, SW, NW.
			var ring: Array[int] = [
				base + 1,
				((ne.y + 1) * n + (ne.x + 1)) * 3 + 2,
				((se.y + 1) * n + (se.x + 1)) * 3 + 1,
				base + 2,
				((sw.y + 1) * n + (sw.x + 1)) * 3 + 1,
				((nw.y + 1) * n + (nw.x + 1)) * 3 + 2,
			]
			for j in 6:
				idx[k] = base
				idx[k + 1] = ring[j]
				idx[k + 2] = ring[(j + 1) % 6]
				k += 3
	var arrays := []
	arrays.resize(Mesh.ARRAY_MAX)
	arrays[Mesh.ARRAY_VERTEX] = verts
	arrays[Mesh.ARRAY_TEX_UV] = uvs
	arrays[Mesh.ARRAY_INDEX] = idx
	var mesh := ArrayMesh.new()
	mesh.add_surface_from_arrays(Mesh.PRIMITIVE_TRIANGLES, arrays)
	mesh.custom_aabb = AABB(Vector3(-2, -1, -2), Vector3(CHUNK + 4.5, 4, CHUNK * HexMath.ROW + 4))
	return mesh


func _build_far_mesh() -> ArrayMesh:
	var m := 4000.0
	var x1 := width + m
	var z1 := height * HexMath.ROW + m
	var verts := PackedVector3Array([Vector3(-m, 0, -m), Vector3(x1, 0, -m), Vector3(x1, 0, z1), Vector3(-m, 0, z1)])
	var arrays := []
	arrays.resize(Mesh.ARRAY_MAX)
	arrays[Mesh.ARRAY_VERTEX] = verts
	arrays[Mesh.ARRAY_INDEX] = PackedInt32Array([0, 1, 2, 0, 2, 3])
	var mesh := ArrayMesh.new()
	mesh.add_surface_from_arrays(Mesh.PRIMITIVE_TRIANGLES, arrays)
	return mesh


func _build_trees(key: Vector2i) -> MultiMeshInstance3D:
	var chunk: ChunkCodec.Chunk = chunks[key]
	var buf := PackedFloat32Array()
	var count := 0
	# Trees stand on the L2 ground, where the canopy mass has gone.
	for ly in CHUNK:
		var row := key.y * CHUNK + ly
		if row >= height:
			break
		for lx in CHUNK:
			if chunk.rgba[(ly * CHUNK + lx) * 4] != 2:
				continue
			var col := key.x * CHUNK + lx
			if col >= width:
				break
			if clear_hexes.has(Vector2i(col, row)):
				continue
			var c := HexMath.center(col, row)
			var base := 0.04 + 0.5 * (0.02 + 0.05 * hex_rand(col, row))
			for i in 3:
				var r1 := hex_rand(col * 4 + i, row * 4 + 1)
				var r2 := hex_rand(col * 4 + i, row * 4 + 2)
				var r3 := hex_rand(col * 4 + i, row * 4 + 3)
				var ang := r1 * TAU
				var rad := 0.10 + 0.22 * r2
				var s := 0.48 + 0.26 * r3
				var yaw := r3 * TAU
				var cs := cos(yaw) * s
				var sn := sin(yaw) * s
				buf.append_array([cs, 0.0, sn, c.x + cos(ang) * rad, 0.0, s, 0.0, base, -sn, 0.0, cs, c.y + sin(ang) * rad])
				count += 1
	var mm := MultiMesh.new()
	mm.transform_format = MultiMesh.TRANSFORM_3D
	mm.mesh = _tree_mesh
	mm.instance_count = count
	if count > 0:
		mm.buffer = buf
	var node := MultiMeshInstance3D.new()
	node.multimesh = mm
	node.material_override = tree_material
	node.custom_aabb = AABB(Vector3(key.x * CHUNK - 1, -1, key.y * CHUNK * HexMath.ROW - 1), Vector3(CHUNK + 2.5, 4, CHUNK * HexMath.ROW + 2))
	add_child(node)
	stats.trees += count
	return node


static func find_mesh(node: Node) -> Mesh:
	if node is MeshInstance3D and node.mesh != null:
		return node.mesh
	for child in node.get_children():
		var m := find_mesh(child)
		if m != null:
			return m
	return null
