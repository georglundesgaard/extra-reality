extends Node
## The automation bridge (exit criterion 6): the playtester's future hands and
## eyes. A TCP server on the loopback address, opened only when the client is
## started with `--bridge-port=<n>`. One JSON object per line in, one per line
## out. Clicks are injected as real input events, so they take the same path
## as a mouse.
##
## The spike has no secret on this socket; a real client must take one at
## launch (the standalone design already hands the client a launch secret).

var main: Node
var port := 0

var _server := TCPServer.new()
var _peers: Array[StreamPeerTCP] = []
var _buffers: Dictionary = {}
var _busy := false
var _queue: Array = []


func _ready() -> void:
	var err := _server.listen(port, "127.0.0.1")
	if err != OK:
		printerr("SPIKE_ERROR bridge cannot listen on %d (%d)" % [port, err])
		return
	print("SPIKE_BRIDGE port=%d" % _server.get_local_port())


func _process(_delta: float) -> void:
	while _server.is_connection_available():
		var p := _server.take_connection()
		p.set_no_delay(true)
		_peers.append(p)
		_buffers[p] = ""
	for p: StreamPeerTCP in _peers.duplicate():
		p.poll()
		if p.get_status() != StreamPeerTCP.STATUS_CONNECTED:
			_peers.erase(p)
			_buffers.erase(p)
			continue
		var n := p.get_available_bytes()
		if n > 0:
			_buffers[p] += p.get_utf8_string(n)
			while true:
				var buf: String = _buffers[p]
				var nl := buf.find("\n")
				if nl < 0:
					break
				_queue.append([p, buf.substr(0, nl)])
				_buffers[p] = buf.substr(nl + 1)
	if not _busy and not _queue.is_empty():
		var item: Array = _queue.pop_front()
		_busy = true
		_handle(item[0], item[1])


func _reply(p: StreamPeerTCP, id: Variant, body: Dictionary) -> void:
	body["id"] = id
	if p.get_status() == StreamPeerTCP.STATUS_CONNECTED:
		p.put_data((JSON.stringify(body) + "\n").to_utf8_buffer())
	_busy = false


func _fail(p: StreamPeerTCP, id: Variant, message: String) -> void:
	_reply(p, id, {"ok": false, "error": message})


func _frames(n: int) -> void:
	for i in n:
		await get_tree().process_frame


func _state() -> Dictionary:
	var s := {
		"ok": true,
		"ready": main.world != null,
		"error": main.last_error,
		"marks": main.marks,
		"frames": main.frames_drawn,
		"backend": main.backend_info,
		"notify": main.notify_result,
	}
	if main.world != null:
		var vp: Vector2 = main.camera.viewport_px()
		s.merge({
			"band": main.band(),
			"pxPerHex": main.camera.px_per_hex,
			"minPxPerHex": main.camera.min_px_per_hex,
			"target": [main.camera.target.x, main.camera.target.y],
			"viewport": [int(vp.x), int(vp.y)],
			"world": {"width": main.world.width, "height": main.world.height, "hexes": main.world.width * main.world.height},
			"chunks": [main.source.chunks_done, main.source.chunks_total],
			"bytesReceived": main.source.bytes_received,
			"settled": main.is_settled(),
			"selection": main.selection,
			"worldStats": main.world.stats,
			"entityStats": main.entities.stats,
			"fps": Engine.get_frames_per_second(),
			"memory": {
				"static": Performance.get_monitor(Performance.MEMORY_STATIC),
				"video": Performance.get_monitor(Performance.RENDER_VIDEO_MEM_USED),
				"texture": Performance.get_monitor(Performance.RENDER_TEXTURE_MEM_USED),
				"buffer": Performance.get_monitor(Performance.RENDER_BUFFER_MEM_USED),
			},
			"render": {
				"drawCalls": Performance.get_monitor(Performance.RENDER_TOTAL_DRAW_CALLS_IN_FRAME),
				"primitives": Performance.get_monitor(Performance.RENDER_TOTAL_PRIMITIVES_IN_FRAME),
				"objects": Performance.get_monitor(Performance.RENDER_TOTAL_OBJECTS_IN_FRAME),
			},
		})
	return s


func _click(screen: Vector2) -> void:
	for pressed in [true, false]:
		var ev := InputEventMouseButton.new()
		ev.button_index = MOUSE_BUTTON_LEFT
		ev.pressed = pressed
		# Events enter in window coordinates; `screen` is in viewport coordinates. The two differ
		# only under --fixed-viewport on a window that is not the viewport's size.
		var at: Vector2 = get_viewport().get_final_transform() * screen
		ev.position = at
		ev.global_position = at
		Input.parse_input_event(ev)
		await _frames(2)


func _handle(p: StreamPeerTCP, line: String) -> void:
	var req = JSON.parse_string(line)
	if typeof(req) != TYPE_DICTIONARY:
		_fail(p, null, "not a JSON object")
		return
	var id = req.get("id")
	var cmd: String = req.get("cmd", "")
	if cmd == "hello":
		_reply(p, id, {
			"ok": true,
			"client": "extra-reality-spike",
			"engine": Engine.get_version_info()["string"],
			"os": OS.get_name(),
			"renderingMethod": RenderingServer.get_current_rendering_method(),
			"renderingDriver": RenderingServer.get_current_rendering_driver_name(),
			"adapter": RenderingServer.get_video_adapter_name(),
			"adapterVendor": RenderingServer.get_video_adapter_vendor(),
			"adapterApi": RenderingServer.get_video_adapter_api_version(),
			"window": [get_window().size.x, get_window().size.y],
			"screen": [DisplayServer.screen_get_size().x, DisplayServer.screen_get_size().y],
			"cpu": OS.get_processor_name(),
			"cores": OS.get_processor_count(),
			"osVersion": OS.get_version(),
		})
		return
	if cmd == "state":
		_reply(p, id, _state())
		return
	if cmd == "quit":
		main.stop_backend()
		_reply(p, id, {"ok": true, "backend": main.backend_info})
		await _frames(2)
		get_tree().quit(0)
		return
	if cmd == "notify":
		_reply(p, id, {"ok": true, "result": main.raise_notification(str(req.get("title", "Extra Reality")), str(req.get("body", "Notification test")), str(req.get("method", "")))})
		return
	if main.world == null:
		if cmd == "wait_ready":
			var deadline := Time.get_ticks_msec() + int(req.get("timeoutMs", 60000))
			while main.world == null and main.last_error == "" and Time.get_ticks_msec() < deadline:
				await get_tree().process_frame
		if main.world == null:
			_fail(p, id, "world not ready" + ((": " + main.last_error) if main.last_error != "" else ""))
			return
	match cmd:
		"wait_ready":
			# Ready means the world is on screen: every chunk loaded and three settled frames drawn.
			var ready_deadline := Time.get_ticks_msec() + int(req.get("timeoutMs", 60000))
			while not main.marks.has("world_ready") and main.last_error == "" and Time.get_ticks_msec() < ready_deadline:
				await get_tree().process_frame
			if not main.marks.has("world_ready"):
				_fail(p, id, "world not on screen" + ((": " + main.last_error) if main.last_error != "" else ""))
				return
			_reply(p, id, _state())
		"fit":
			main.camera.fit(main.world.world_bounds())
			await _frames(1)
			_reply(p, id, _state())
		"camera":
			var target: Vector2 = main.camera.target
			if req.has("hex"):
				target = HexMath.center(int(req["hex"][0]), int(req["hex"][1]))
			elif req.has("x"):
				target = Vector2(float(req["x"]), float(req["y"]))
			main.camera.look_at_map(target, float(req.get("pxPerHex", main.camera.px_per_hex)))
			await _frames(1)
			_reply(p, id, _state())
		"wait_settled":
			var deadline := Time.get_ticks_msec() + int(req.get("timeoutMs", 60000))
			var need := int(req.get("frames", 4))
			var got := 0
			while got < need and Time.get_ticks_msec() < deadline:
				await get_tree().process_frame
				got = got + 1 if main.is_settled() else 0
			var s := _state()
			s["ok"] = got >= need
			if got < need:
				s["error"] = "not settled before the timeout"
			_reply(p, id, s)
		"click_px":
			await _click(Vector2(float(req["x"]), float(req["y"])))
			_reply(p, id, {"ok": true, "selection": main.selection})
		"click_hex":
			var col := int(req["col"])
			var row := int(req["row"])
			var screen: Vector2 = main.camera.unproject_position(main.world.click_point(col, row))
			await _click(screen)
			_reply(p, id, {"ok": true, "screen": [screen.x, screen.y], "selection": main.selection})
		"click_figure":
			var army_id := int(req["army"])
			if not main.entities.armies.has(army_id):
				_fail(p, id, "no such army")
				return
			var a = main.entities.armies[army_id]
			var idx := int(req.get("figure", 0))
			var w: Vector3 = main.entities.figure_world_position(a, idx) + Vector3(0, Entities.FIGURE_SCALE * 1.1 * a.formation.scale.x, 0)
			var screen: Vector2 = main.camera.unproject_position(w)
			await _click(screen)
			_reply(p, id, {"ok": true, "screen": [screen.x, screen.y], "selection": main.selection})
		"selection":
			_reply(p, id, {"ok": true, "selection": main.selection})
		"deselect":
			main.clear_selection()
			await _frames(2)
			_reply(p, id, {"ok": true, "selection": main.selection})
		"armies":
			var list := []
			for army_id: int in main.entities.armies:
				list.append(main.entities.describe_army(army_id))
			_reply(p, id, {"ok": true, "armies": list})
		"hex":
			var d: Color = main.world.hex_data(int(req["col"]), int(req["row"]))
			_reply(p, id, {"ok": true, "terrain": int(d.r), "owner": int(d.g), "control": int(d.b), "edges": int(d.a)})
		"find_hex":
			# First hex of a terrain class (and optionally unowned) scanning out from a start hex.
			var want := int(req["terrain"])
			var from := Vector2i(int(req.get("col", main.world.width / 2)), int(req.get("row", main.world.height / 2)))
			var found := Vector2i(-1, -1)
			for radius in range(0, 200):
				for dy in range(-radius, radius + 1):
					for dx in range(-radius, radius + 1):
						if maxi(absi(dx), absi(dy)) != radius:
							continue
						var h := from + Vector2i(dx, dy)
						if main.world.terrain_at(h.x, h.y) == want and main.entities.army_at_hex(h) < 0:
							found = h
							break
					if found.x >= 0:
						break
				if found.x >= 0:
					break
			_reply(p, id, {"ok": found.x >= 0, "col": found.x, "row": found.y})
		"screenshot":
			await RenderingServer.frame_post_draw
			var img: Image = get_viewport().get_texture().get_image()
			var path: String = req["path"]
			DirAccess.make_dir_recursive_absolute(path.get_base_dir())
			var err := img.save_png(path)
			var ctx := HashingContext.new()
			ctx.start(HashingContext.HASH_SHA256)
			ctx.update(img.get_data())
			_reply(p, id, {"ok": err == OK, "path": path, "width": img.get_width(), "height": img.get_height(), "pixelSha256": ctx.finish().hex_encode(), "band": main.band(), "pxPerHex": main.camera.px_per_hex})
		_:
			_fail(p, id, "unknown command " + cmd)
