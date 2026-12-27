class_name Entities
extends Node3D
## Armies, capitals and garrisons, drawn differently in each band:
##
##   L0  army = a banner of constant screen size; capital = a token
##   L1  army = a banner over a block; capital = the castle model
##   L2  army = a formation of posed figures (one MultiMesh per figure type)
##   L3  army = individually animated figures; a click on one selects its army
##
## Figures are honest (rendering rule 3): the number of figures is a fixed
## function of the army's strength. Unit types do not exist in the backend
## yet, so the split into two figure types is a stand-in derived from the
## army id — it shows that a mixed army reads, nothing more.

const STRENGTH_PER_FIGURE := 10
const MAX_FIGURES := 36
const AIM_HEIGHT := 0.1485           # where a click on a figure is aimed: mid-body, above its base
const MAX_ANIMATED_ARMIES := 12
const TYPE_NAMES: Array[String] = ["infantry", "cavalry (stand-in)"]

## The figure kits that can be shown (--figure-kit=<name>). Per kit: the scale that makes a figure
## about 0.31 world units tall, the name of its idle animation, and per figure type the scene,
## which bone attachments to keep (absent: all of them) and textures to bind by material name
## where the file does not carry them.
const KITS := {
	"kaykit": {
		"scale": 0.135,                  # figures about 2.3 units tall
		"idle": "Idle",
		"figures": [
			{"scene": "res://assets/kaykit_adventurers/Knight.glb", "keep": ["1H_Sword", "Round_Shield", "Knight_Helmet", "Knight_Cape"]},
			{"scene": "res://assets/kaykit_adventurers/Mage.glb", "keep": ["2H_Staff", "Mage_Hat", "Mage_Cape"]},
		],
	},
	"quaternius": {
		"scale": 0.107,                  # figures about 2.9 units tall
		"idle": "CharacterArmature|Idle",
		"figures": [
			{"scene": "res://assets/quaternius_rpg/Warrior.fbx", "textures": {
				"Warrior_Texture": "res://assets/quaternius_rpg/Warrior_Texture.png",
				"Warrior_Sword_Texture": "res://assets/quaternius_rpg/Warrior_Sword_Texture.png"}},
			{"scene": "res://assets/quaternius_rpg/Ranger.fbx", "textures": {
				"Ranger_Texture": "res://assets/quaternius_rpg/Ranger_Texture.png",
				"Bow_Texture": "res://assets/quaternius_rpg/Ranger_Bow_Texture.png"}},
		],
	},
}

var armies: Dictionary = {}          # army id -> ArmyView
var stats := {"armies": 0, "figures": 0, "animated_figures": 0, "animated_armies": 0}

var _world: WorldView
var _camera: CameraRig
var _empires: Dictionary = {}        # empire id -> {name, color}
var kit_name := "kaykit"
var _kit: Dictionary = KITS["kaykit"]
var _scenes: Array[PackedScene] = []
var _posed: Array[Mesh] = []
var _places: Array[Node3D] = []      # capitals and garrisons
var _place_hexes: Dictionary = {}    # Vector2i -> true
var _selection_ring: MeshInstance3D
var _selected_army := -1
var _anim_paused := false


class ArmyView:
	var id := 0
	var empire_id := 0
	var hex := Vector2i.ZERO
	var strength := 0
	var counts: Array[int] = [0, 0]
	var slots: Array[Vector3] = []   # figure positions, relative to the army's node
	var types: Array[int] = []
	var node: Node3D
	var banner: Node3D
	var block: MeshInstance3D
	var formation: Node3D
	var posed: Array[MultiMeshInstance3D] = []
	var animated: Node3D             # null until the view is at L3 over this army
	var offset := Vector3.ZERO       # where the formation stands in its hex (south of a building)


func setup(meta: Dictionary, world: WorldView, camera: CameraRig, kit := "kaykit") -> void:
	_world = world
	_camera = camera
	if KITS.has(kit):
		kit_name = kit
		_kit = KITS[kit]
	for e in meta["empires"]:
		_empires[int(e["id"])] = {"name": e["name"], "color": Color.html(e["color"]), "capital": int(e["capitalHex"]), "eliminated": e["eliminated"]}
	for f: Dictionary in _kit["figures"]:
		var scene: PackedScene = load(f["scene"])
		_scenes.append(scene)
		_bake_posed(scene, f)

	var castle: PackedScene = load("res://assets/kaykit_hexagon/building_castle_blue.gltf")
	var tower: PackedScene = load("res://assets/kaykit_hexagon/building_tower_A_blue.gltf")
	for id: int in _empires:
		var e: Dictionary = _empires[id]
		if e.eliminated or e.capital < 0:
			continue
		_add_place(castle, 0.34, HexMath.from_id(e.capital, world.width), e.color, "capital")
	for c in meta.get("cities", []):
		# A city nobody holds is off-white; a held one wears its owner's colour.
		var owner_id := int(c["ownerEmpireId"])
		var color: Color = _empires[owner_id].color if _empires.has(owner_id) else Color(0.91, 0.91, 0.94)
		_add_place(tower, 0.24, HexMath.from_id(int(c["hex"]), world.width), color, "city")
	for force in meta["forces"]:
		var empire_id := int(force["empireId"])
		for g in force["garrisons"]:
			_add_place(tower, 0.32, HexMath.from_id(int(g["hex"]), world.width), _empires[empire_id].color, "garrison")
		for a in force["armies"]:
			_add_army(int(a["id"]), empire_id, int(a["hex"]), int(a["strength"]))

	_selection_ring = MeshInstance3D.new()
	var torus := TorusMesh.new()
	torus.inner_radius = 0.43
	torus.outer_radius = 0.50
	torus.rings = 48
	torus.ring_segments = 6
	_selection_ring.mesh = torus
	_selection_ring.scale = Vector3(1, 0.25, 1)
	var ring_mat := StandardMaterial3D.new()
	ring_mat.shading_mode = BaseMaterial3D.SHADING_MODE_UNSHADED
	ring_mat.albedo_color = Color(1.0, 0.95, 0.6)
	_selection_ring.material_override = ring_mat
	_selection_ring.visible = false
	add_child(_selection_ring)
	stats.armies = armies.size()


## How many figures an army of `strength` shows. Fixed, so a bigger army looks bigger and a
## halved army visibly thins.
static func figure_count(strength: int) -> int:
	return clampi(ceili(float(strength) / STRENGTH_PER_FIGURE), 1, MAX_FIGURES)


## Stand-in composition: between a quarter and a half of the figures are the second type,
## chosen by the army id.
static func stand_in_counts(army_id: int, figures: int) -> Array[int]:
	var share := 0.25 + 0.125 * (army_id % 3)
	var second := clampi(roundi(figures * share), 0, figures - 1)
	return [figures - second, second]


func _flat_material(color: Color, unshaded: bool) -> StandardMaterial3D:
	var m := StandardMaterial3D.new()
	m.albedo_color = color
	m.roughness = 1.0
	if unshaded:
		m.shading_mode = BaseMaterial3D.SHADING_MODE_UNSHADED
	return m


func _banner(color: Color) -> Node3D:
	# A pole and a flag, one unit tall; scaled per frame.
	var root := Node3D.new()
	var pole := MeshInstance3D.new()
	var pm := BoxMesh.new()
	pm.size = Vector3(0.07, 1.0, 0.07)
	pole.mesh = pm
	pole.position.y = 0.5
	pole.material_override = _flat_material(Color(0.13, 0.11, 0.10), true)
	root.add_child(pole)
	var edge := MeshInstance3D.new()
	var em := BoxMesh.new()
	em.size = Vector3(0.66, 0.50, 0.03)
	edge.mesh = em
	edge.position = Vector3(0.33, 0.75, -0.01)
	edge.material_override = _flat_material(Color(0.08, 0.07, 0.06), true)
	root.add_child(edge)
	var flag := MeshInstance3D.new()
	var fm := BoxMesh.new()
	fm.size = Vector3(0.56, 0.40, 0.05)
	flag.mesh = fm
	flag.position = Vector3(0.33, 0.75, 0.0)
	flag.material_override = _flat_material(color, true)
	root.add_child(flag)
	return root


func _add_place(model: PackedScene, model_scale: float, hex: Vector2i, color: Color, kind: String) -> void:
	if _place_hexes.has(hex):
		return
	var root := Node3D.new()
	root.set_meta("hex", hex)
	root.set_meta("kind", kind)
	root.set_meta("scale", model_scale)
	var building := Node3D.new()
	building.name = "Building"
	var model_node: Node3D = model.instantiate()
	building.add_child(model_node)
	if kind != "capital":
		# A pennant in the holder's colour over a tower: garrisons and held cities.
		var flag := _banner(color)
		flag.scale = Vector3.ONE * 0.9
		flag.position = Vector3(0.0, 2.1, 0.0)
		building.add_child(flag)
	root.add_child(building)
	# The far-zoom token: a dark disc carrying a shape in the holder's colour — a spike for a
	# capital, a block for a garrison, a dome for a city.
	var token := Node3D.new()
	token.name = "Token"
	var disc := MeshInstance3D.new()
	var dm := CylinderMesh.new()
	dm.top_radius = 0.5
	dm.bottom_radius = 0.5
	dm.height = 0.2
	disc.mesh = dm
	disc.material_override = _flat_material(Color(0.08, 0.07, 0.06), true)
	token.add_child(disc)
	var inner := MeshInstance3D.new()
	if kind == "city":
		var sm := SphereMesh.new()
		sm.radius = 0.34
		sm.height = 0.5
		sm.is_hemisphere = true
		inner.mesh = sm
		inner.position.y = 0.1
	else:
		var im := CylinderMesh.new()
		im.top_radius = 0.0 if kind == "capital" else 0.34
		im.bottom_radius = 0.36
		im.height = 0.6 if kind == "capital" else 0.3
		inner.mesh = im
		inner.position.y = 0.3
	inner.material_override = _flat_material(color, true)
	token.add_child(inner)
	root.add_child(token)
	add_child(root)
	_places.append(root)
	_place_hexes[hex] = true


func _add_army(id: int, empire_id: int, hex_id: int, strength: int) -> void:
	var a := ArmyView.new()
	a.id = id
	a.empire_id = empire_id
	a.hex = HexMath.from_id(hex_id, _world.width)
	a.strength = strength
	var n := figure_count(strength)
	a.counts = stand_in_counts(id, n)
	var color: Color = _empires[empire_id].color

	a.node = Node3D.new()
	add_child(a.node)
	a.banner = _banner(color)
	a.node.add_child(a.banner)
	a.block = MeshInstance3D.new()
	var bm := BoxMesh.new()
	bm.size = Vector3(0.62, 0.20, 0.42)
	a.block.mesh = bm
	a.block.position.y = 0.10
	a.block.material_override = _flat_material(color.darkened(0.25), false)
	a.node.add_child(a.block)

	# Formation: ranks of up to six, the second type on the wings of the front rank first.
	a.formation = Node3D.new()
	a.node.add_child(a.formation)
	var per_rank := mini(6, ceili(sqrt(n * 1.6)))
	var ranks := ceili(float(n) / per_rank)
	var dx := minf(0.15, 0.84 / per_rank)
	var dz := minf(0.15, 0.62 / ranks)
	if _place_hexes.has(a.hex):
		# The hex has a castle or a tower: the army forms up in front of it.
		a.offset = Vector3(0.0, 0.0, 0.24)
		dz = minf(0.13, 0.36 / ranks)
	for i in n:
		var rank := i / per_rank
		var in_rank := mini(per_rank, n - rank * per_rank)
		var file := i % per_rank
		var jitter := Vector3(WorldView.hex_rand(id * 64 + i, 11) - 0.5, 0.0, WorldView.hex_rand(id * 64 + i, 12) - 0.5) * 0.03
		a.slots.append(Vector3((file - (in_rank - 1) * 0.5) * dx, 0.0, ((ranks - 1) * 0.5 - rank) * dz) + jitter)
	# Type per slot: the second type takes the last slots (the rear ranks).
	for i in n:
		a.types.append(1 if i >= a.counts[0] else 0)
	var disc := CylinderMesh.new()
	disc.top_radius = 0.052
	disc.bottom_radius = 0.058
	disc.height = 0.014
	disc.radial_segments = 12
	var bases := MultiMesh.new()
	bases.transform_format = MultiMesh.TRANSFORM_3D
	bases.mesh = disc
	bases.instance_count = n
	for i in n:
		bases.set_instance_transform(i, Transform3D(Basis.IDENTITY, a.slots[i] + Vector3(0, 0.007, 0)))
	var bases_node := MultiMeshInstance3D.new()
	bases_node.multimesh = bases
	bases_node.material_override = _flat_material(color, false)
	a.formation.add_child(bases_node)
	for t in 2:
		var mm := MultiMesh.new()
		mm.transform_format = MultiMesh.TRANSFORM_3D
		mm.mesh = _posed[t]
		mm.instance_count = a.counts[t]
		var k := 0
		for i in n:
			if a.types[i] == t:
				mm.set_instance_transform(k, _figure_transform(a, i))
				k += 1
		var mmi := MultiMeshInstance3D.new()
		mmi.multimesh = mm
		a.formation.add_child(mmi)
		a.posed.append(mmi)
	armies[id] = a
	stats.figures += n


func _figure_transform(a: ArmyView, i: int) -> Transform3D:
	var yaw := (WorldView.hex_rand(a.id * 64 + i, 13) - 0.5) * 0.5
	return Transform3D(Basis(Vector3.UP, yaw).scaled(Vector3.ONE * float(_kit["scale"])), a.slots[i] + Vector3(0, 0.014, 0))


## One static mesh per figure type, in the first frame of the idle animation, with only the
## kit accessories this spike keeps: one surface per material. L2 draws these through MultiMesh.
func _bake_posed(scene: PackedScene, figure: Dictionary) -> void:
	var inst: Node3D = scene.instantiate()
	add_child(inst)
	_prepare(inst, figure)
	var player: AnimationPlayer = inst.get_node("AnimationPlayer")
	player.play(_kit["idle"])
	player.advance(0.0)
	var skeleton: Skeleton3D = inst.find_child("Skeleton3D", true, false)
	skeleton.force_update_all_bone_transforms()
	var skeleton_xf := _local_to(inst, skeleton)
	var tools: Dictionary = {}           # Material -> SurfaceTool
	var order: Array[Material] = []
	for mi: MeshInstance3D in inst.find_children("*", "MeshInstance3D", true, false):
		if not mi.visible:
			continue
		var mesh: Mesh = mi.mesh
		var xf: Transform3D
		if mi.skin != null:
			mesh = mi.bake_mesh_from_current_skeleton_pose()
			xf = _local_to(inst, mi)
		else:
			var parent := mi.get_parent()
			if parent is BoneAttachment3D:
				xf = skeleton_xf * skeleton.get_bone_global_pose(skeleton.find_bone(parent.bone_name)) * mi.transform
			else:
				xf = _local_to(inst, mi)
		for surface in mesh.get_surface_count():
			var material := mi.get_active_material(surface)
			if not tools.has(material):
				tools[material] = SurfaceTool.new()
				order.append(material)
			tools[material].append_from(mesh, surface, xf)
	var posed := ArrayMesh.new()
	for material in order:
		tools[material].commit(posed)
		posed.surface_set_material(posed.get_surface_count() - 1, material)
	_posed.append(posed)
	remove_child(inst)
	inst.free()


## The transform of `node` in the space of its ancestor `root`, without needing the scene tree.
func _local_to(root: Node, node: Node3D) -> Transform3D:
	var xf := Transform3D.IDENTITY
	var n: Node = node
	while n != root and n != null:
		if n is Node3D:
			xf = (n as Node3D).transform * xf
		n = n.get_parent()
	return xf


## What every instance of a figure needs before it is shown: accessories the spike does not keep
## are hidden, and textures the file does not carry are bound (the materials belong to the loaded
## scene, so binding them once holds for every instance).
func _prepare(inst: Node, figure: Dictionary) -> void:
	var keep: Array = figure.get("keep", [])
	var textures: Dictionary = figure.get("textures", {})
	for mi: MeshInstance3D in inst.find_children("*", "MeshInstance3D", true, false):
		if not keep.is_empty() and mi.get_parent() is BoneAttachment3D and not keep.has(String(mi.name)):
			mi.visible = false
		for surface in mi.mesh.get_surface_count():
			var material := mi.get_active_material(surface) as BaseMaterial3D
			if material != null and material.albedo_texture == null and textures.has(material.resource_name):
				material.albedo_texture = load(textures[material.resource_name])
				material.albedo_color = Color.WHITE


func set_animation_paused(paused: bool) -> void:
	_anim_paused = paused
	for a: ArmyView in armies.values():
		if a.animated != null:
			_apply_pause(a.animated)


func _apply_pause(root: Node) -> void:
	for p: AnimationPlayer in root.find_children("*", "AnimationPlayer", true, false):
		if _anim_paused:
			p.play(_kit["idle"])
			p.seek(0.0, true)
			p.pause()
		else:
			p.play(_kit["idle"])


func _spawn_animated(a: ArmyView) -> void:
	a.animated = Node3D.new()
	for i in a.slots.size():
		var fig: Node3D = _scenes[a.types[i]].instantiate()
		_prepare(fig, _kit["figures"][a.types[i]])
		fig.transform = _figure_transform(a, i)
		a.animated.add_child(fig)
		var player: AnimationPlayer = fig.get_node("AnimationPlayer")
		player.get_animation(_kit["idle"]).loop_mode = Animation.LOOP_LINEAR
		player.play(_kit["idle"])
		if not _anim_paused:
			# Out of step with each other, by a fixed amount per figure.
			player.seek(WorldView.hex_rand(a.id * 64 + i, 14) * 1.0, true)
	a.formation.add_child(a.animated)
	if _anim_paused:
		_apply_pause(a.animated)
	for mmi in a.posed:
		mmi.visible = false
	stats.animated_figures += a.slots.size()
	stats.animated_armies += 1


func _drop_animated(a: ArmyView) -> void:
	a.animated.queue_free()
	a.animated = null
	for mmi in a.posed:
		mmi.visible = true
	stats.animated_figures -= a.slots.size()
	stats.animated_armies -= 1


func update_view(ground: Rect2) -> void:
	var px := _world.px_per_hex
	var relief := _world.relief
	var detail := _world.detail
	var token_world := 15.0 / px                       # constant size on screen
	var banner_world := maxf(18.0 / px, 0.55)
	var on_screen := ground.grow(2.0)
	var spawned := false
	for a: ArmyView in armies.values():
		var p := _world.ground_point(a.hex.x, a.hex.y)
		a.node.position = p
		var seen := on_screen.has_point(Vector2(p.x, p.z))
		a.banner.scale = Vector3.ONE * banner_world
		a.banner.position = Vector3(-0.36 * detail, 0.0, a.offset.z * detail)
		a.formation.position = a.offset
		var block_w := relief * (1.0 - detail)
		a.block.visible = block_w > 0.01
		a.block.scale = Vector3.ONE * maxf(block_w, 0.01)
		a.formation.visible = detail > 0.01 and seen
		a.formation.scale = Vector3.ONE * maxf(detail, 0.01)
		var want_animated := seen and _world.unit > 0.5
		if want_animated and a.animated == null and not spawned and stats.animated_armies < MAX_ANIMATED_ARMIES:
			_spawn_animated(a)
			spawned = true                              # at most one army a frame
		elif not want_animated and a.animated != null:
			_drop_animated(a)
	for place in _places:
		var hex: Vector2i = place.get_meta("hex")
		place.position = _world.ground_point(hex.x, hex.y)
		var building: Node3D = place.get_node("Building")
		var token: Node3D = place.get_node("Token")
		building.visible = relief > 0.01
		var kind: String = place.get_meta("kind")
		building.scale = Vector3.ONE * float(place.get_meta("scale")) * maxf(relief, 0.01)
		building.position = Vector3(0.0, 0.0, -0.14)
		token.visible = relief < 0.99
		token.scale = Vector3.ONE * token_world * (1.0 if kind == "capital" else 0.62) * maxf(1.0 - relief, 0.01)
	if _selected_army >= 0 and armies.has(_selected_army):
		var s: ArmyView = armies[_selected_army]
		_selection_ring.visible = true
		_selection_ring.position = s.node.position + Vector3(0, 0.03, 0)
		_selection_ring.scale = Vector3(1, 0.25, 1) * maxf(1.0, 14.0 / px)
	else:
		_selection_ring.visible = false


func is_settled() -> bool:
	if _world.unit <= 0.5:
		return true
	var ground := _camera.ground_rect().grow(2.0)
	for a: ArmyView in armies.values():
		var c := HexMath.center(a.hex.x, a.hex.y)
		if ground.has_point(c) and a.animated == null and stats.animated_armies < MAX_ANIMATED_ARMIES:
			return false
	return true


func select_army(id: int) -> void:
	_selected_army = id


func army_at_hex(hex: Vector2i) -> int:
	for a: ArmyView in armies.values():
		if a.hex == hex:
			return a.id
	return -1


func figure_world_position(a: ArmyView, i: int) -> Vector3:
	return a.node.position + a.formation.position + a.slots[i] * a.formation.scale.x


## The figure under a screen position, when figures are drawn: {army, figure, type} or {}.
func pick_figure(screen: Vector2) -> Dictionary:
	if _world.detail < 0.5:
		return {}
	var reach := maxf(7.0, 0.09 * _world.px_per_hex)
	var best := {}
	var best_d := reach
	var ground := _camera.ground_rect().grow(2.0)
	for a: ArmyView in armies.values():
		if not ground.has_point(HexMath.center(a.hex.x, a.hex.y)):
			continue
		for i in a.slots.size():
			# Aim at the figure's middle, not its feet.
			var w := figure_world_position(a, i) + Vector3(0, AIM_HEIGHT * a.formation.scale.x, 0)
			var d := _camera.unproject_position(w).distance_to(screen)
			if d < best_d:
				best_d = d
				best = {"army": a.id, "figure": i, "type": TYPE_NAMES[a.types[i]]}
	return best


func describe_army(id: int) -> Dictionary:
	var a: ArmyView = armies[id]
	var e: Dictionary = _empires[a.empire_id]
	return {
		"id": a.id,
		"name": "Army %d of %s" % [a.id, e.name],
		"empire": e.name,
		"empireId": a.empire_id,
		"hex": [a.hex.x, a.hex.y],
		"strength": a.strength,
		"figures": a.slots.size(),
		"composition": {TYPE_NAMES[0]: a.counts[0], TYPE_NAMES[1]: a.counts[1]},
	}


func empire_name(id: int) -> String:
	return _empires[id].name if _empires.has(id) else ""
