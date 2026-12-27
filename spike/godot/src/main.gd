extends Node3D
## Phase 1 client spike — the whole client in one scene.
##
## Arguments go after `--`:
##   --server=http://127.0.0.1:28102   backend to log in to (with --user / --password)
##   --world-cache=<dir>               read a recorded world instead of a backend
##   --record-world=<dir>              write what the backend served to <dir>
##   --bridge-port=<n>                 open the automation bridge on 127.0.0.1:<n>
##   --size=1920x1080                  window size in pixels
##   --bench=<file.json>               run the zoom benchmark, write the result, quit
##   --freeze                          no animation and no fps counter (repeatable frames)
##   --vsync                           keep vsync on (default off, to measure frame cost)

const Bridge := preload("res://src/bridge.gd")
const Bench := preload("res://src/bench.gd")

var args: Dictionary = {}
var source: WorldSource
var world: WorldView
var entities: Entities
var camera: CameraRig
var hud: Label
var marks: Dictionary = {}          # milestone -> ms since the engine started
var selection: Dictionary = {"kind": "none"}
var frames_drawn := 0
var settled_frames := 0
var frozen := false
var last_error := ""

var _drag_from := Vector2.ZERO
var _dragging := false
var _pressed := false
var _fps_smooth := 0.0


func _ready() -> void:
	for a in OS.get_cmdline_user_args():
		var kv := a.trim_prefix("--").split("=", true, 1)
		args[kv[0]] = kv[1] if kv.size() > 1 else "1"
	frozen = args.has("freeze")
	DisplayServer.window_set_vsync_mode(DisplayServer.VSYNC_ENABLED if args.has("vsync") else DisplayServer.VSYNC_DISABLED)
	if args.has("size"):
		var wh: PackedStringArray = args["size"].split("x")
		var scale := DisplayServer.screen_get_scale()
		get_window().size = Vector2i(int(wh[0]), int(wh[1]))
		if get_window().size.x != int(wh[0]):
			get_window().size = Vector2i(roundi(int(wh[0]) / scale), roundi(int(wh[1]) / scale))
	marks["main_ready"] = Time.get_ticks_msec()

	var env := Environment.new()
	env.background_mode = Environment.BG_COLOR
	env.background_color = Color(0.055, 0.118, 0.243)
	env.ambient_light_source = Environment.AMBIENT_SOURCE_COLOR
	env.ambient_light_color = Color(1.0, 0.98, 0.95)
	env.ambient_light_energy = 0.62
	env.tonemap_mode = Environment.TONE_MAPPER_LINEAR
	var we := WorldEnvironment.new()
	we.environment = env
	add_child(we)
	var sun := DirectionalLight3D.new()
	sun.rotation_degrees = Vector3(-48.0, -140.0, 0.0)
	sun.light_energy = 0.75
	sun.shadow_enabled = args.has("shadows")
	sun.directional_shadow_max_distance = 1200.0
	add_child(sun)

	camera = CameraRig.new()
	add_child(camera)
	camera.make_current()

	var layer := CanvasLayer.new()
	add_child(layer)
	hud = Label.new()
	hud.position = Vector2(12, 8)
	hud.add_theme_font_size_override("font_size", 18)
	hud.add_theme_color_override("font_color", Color(1, 1, 1))
	hud.add_theme_color_override("font_outline_color", Color(0, 0, 0))
	hud.add_theme_constant_override("outline_size", 6)
	layer.add_child(hud)

	source = WorldSource.new()
	add_child(source)
	source.base_url = args.get("server", "http://127.0.0.1:28102")
	source.username = args.get("user", "georg")
	source.password = args.get("password", "seedpw-1")
	source.cache_dir = args.get("world-cache", "")
	source.record_dir = args.get("record-world", "")
	source.meta_loaded.connect(_on_meta)
	source.chunk_loaded.connect(_on_chunk)
	source.all_chunks_loaded.connect(func() -> void: marks["all_chunks"] = Time.get_ticks_msec())
	source.failed.connect(_on_failed)
	source.start()

	if args.has("bridge-port"):
		var bridge := Bridge.new()
		bridge.main = self
		bridge.port = int(args["bridge-port"])
		add_child(bridge)
	if args.has("bench"):
		var bench := Bench.new()
		bench.main = self
		bench.out_path = args["bench"]
		add_child(bench)


func _on_failed(message: String) -> void:
	last_error = message
	printerr("SPIKE_ERROR " + message)
	hud.text = "ERROR: " + message
	if args.has("bench") or args.has("quit-on-error"):
		get_tree().quit(2)


func _on_meta(meta: Dictionary) -> void:
	marks["meta"] = Time.get_ticks_msec()
	world = WorldView.new()
	add_child(world)
	world.setup(meta)
	entities = Entities.new()
	add_child(entities)
	entities.setup(meta, world, camera)
	entities.set_animation_paused(frozen)
	camera.fit(world.world_bounds())
	marks["scene_built"] = Time.get_ticks_msec()


func _on_chunk(chunk: ChunkCodec.Chunk) -> void:
	if not marks.has("first_chunk"):
		marks["first_chunk"] = Time.get_ticks_msec()
	world.add_chunk(chunk)


func band() -> String:
	var px := camera.px_per_hex
	if px < WorldView.L1_MIN:
		return "L0"
	if px < WorldView.L2_MIN:
		return "L1"
	if px < WorldView.L3_MIN:
		return "L2"
	return "L3"


func is_settled() -> bool:
	return world != null and source.chunks_done == source.chunks_total and world.is_settled() and entities.is_settled()


func _process(delta: float) -> void:
	frames_drawn += 1
	if not marks.has("first_frame") and frames_drawn == 2:
		marks["first_frame"] = Time.get_ticks_msec()
	if world == null:
		return
	camera.apply()
	world.update_view(camera.px_per_hex, camera.ground_rect())
	entities.update_view(camera.ground_rect())
	if is_settled():
		settled_frames += 1
		if settled_frames == 3 and not marks.has("world_ready"):
			marks["world_ready"] = Time.get_ticks_msec()
			print("SPIKE_READY " + JSON.stringify(marks))
	else:
		settled_frames = 0
	if delta > 0.0:
		_fps_smooth = lerpf(_fps_smooth, 1.0 / delta, 0.05)
	var text := "%s  ·  %.1f px/hex" % [band(), camera.px_per_hex]
	if not frozen:
		text += "  ·  %d fps" % roundi(_fps_smooth)
	if source.chunks_done < source.chunks_total:
		text += "  ·  chunks %d/%d" % [source.chunks_done, source.chunks_total]
	text += "\n" + selection_text()
	hud.text = text


func selection_text() -> String:
	match selection.get("kind", "none"):
		"army":
			var a: Dictionary = selection["army"]
			var s := "%s — strength %d, %d figures (%d infantry, %d cavalry stand-in)" % [a["name"], a["strength"], a["figures"], a["composition"][Entities.TYPE_NAMES[0]], a["composition"][Entities.TYPE_NAMES[1]]]
			if selection.has("figure"):
				s += " — figure %d, %s" % [selection["figure"], selection["figureType"]]
			return s
		"hex":
			return "Hex %d,%d — %s%s" % [selection["hex"][0], selection["hex"][1], selection["terrain"], (" — held by " + selection["owner"]) if selection["owner"] != "" else ""]
	return "Nothing selected"


## The one click path: figures first (from L2 on), then the army standing on the hex, then
## the hex itself. The bridge's clicks arrive here through real input events.
func click(screen: Vector2) -> void:
	if world == null:
		return
	var fig := entities.pick_figure(screen)
	if not fig.is_empty():
		selection = {"kind": "army", "army": entities.describe_army(fig["army"]), "figure": fig["figure"], "figureType": fig["type"]}
		entities.select_army(fig["army"])
		world.material.set_shader_parameter("selected", Vector2i(-9999, -9999))
		return
	var hex := world.pick_hex(camera.project_ray_origin(screen), camera.project_ray_normal(screen))
	if hex.x < 0:
		selection = {"kind": "none"}
		entities.select_army(-1)
		world.material.set_shader_parameter("selected", Vector2i(-9999, -9999))
		return
	var army := entities.army_at_hex(hex)
	if army >= 0:
		selection = {"kind": "army", "army": entities.describe_army(army)}
		entities.select_army(army)
		world.material.set_shader_parameter("selected", Vector2i(-9999, -9999))
		return
	var d := world.hex_data(hex.x, hex.y)
	const TERRAIN: Array[String] = ["water", "plains", "forest", "hills", "mountain"]
	selection = {
		"kind": "hex",
		"hex": [hex.x, hex.y],
		"hexId": HexMath.id(hex.x, hex.y, world.width),
		"terrain": TERRAIN[int(d.r)] if int(d.r) < 5 else "unknown",
		"ownerId": int(d.g),
		"owner": entities.empire_name(int(d.g)),
		"control": int(d.b),
	}
	entities.select_army(-1)
	world.material.set_shader_parameter("selected", hex)


func _unhandled_input(event: InputEvent) -> void:
	if world == null:
		return
	if event is InputEventMouseButton:
		var mb: InputEventMouseButton = event
		if mb.pressed and mb.button_index == MOUSE_BUTTON_WHEEL_UP:
			camera.zoom_at(mb.position, 1.12)
		elif mb.pressed and mb.button_index == MOUSE_BUTTON_WHEEL_DOWN:
			camera.zoom_at(mb.position, 1.0 / 1.12)
		elif mb.button_index == MOUSE_BUTTON_LEFT:
			if mb.pressed:
				_pressed = true
				_dragging = false
				_drag_from = mb.position
			else:
				if _pressed and not _dragging:
					click(mb.position)
				_pressed = false
				_dragging = false
	elif event is InputEventMouseMotion and _pressed:
		var mm: InputEventMouseMotion = event
		if not _dragging and mm.position.distance_to(_drag_from) > 6.0:
			_dragging = true
		if _dragging:
			camera.pan_px(mm.relative)
	elif event is InputEventMagnifyGesture:
		camera.zoom_at(event.position, event.factor)
	elif event is InputEventPanGesture:
		camera.zoom_at(event.position, 1.0 - event.delta.y * 0.03)
	elif event is InputEventKey and event.pressed and event.keycode == KEY_ESCAPE:
		get_tree().quit()
