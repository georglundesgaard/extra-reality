extends Node
## The zoom benchmark (criterion 1 and the budgets of section 6): once the
## world is loaded, zoom continuously from the whole continent down to one
## figure and back, recording every frame's time against the band it was
## drawn in, and the longest frame around each band crossing.
##
##   --bench=<file.json> [--bench-seconds=24]

var main: Node
var out_path := ""

var _phase := 0            # 0 waiting, 1 zooming in, 2 holding, 3 zooming out, 4 done
var _t := 0.0
var _seconds := 24.0
var _from := 1.0
var _to := 200.0
var _from_target := Vector2.ZERO
var _to_target := Vector2.ZERO
var _last_usec := 0
var _samples: Array = []   # [px_per_hex, frame_ms, phase, render_cpu_ms, render_gpu_ms]
var _started_msec := 0
var _peak_static := 0.0
var _peak_video := 0.0
var _hold := 0.0
var _army_strength := 0


func _ready() -> void:
	_seconds = float(main.args.get("bench-seconds", "24"))
	_to = float(main.args.get("bench-to", "200"))
	RenderingServer.viewport_set_measure_render_time(get_viewport().get_viewport_rid(), true)


func _sample(frame_ms: float) -> void:
	var vp := get_viewport().get_viewport_rid()
	_samples.append([main.camera.px_per_hex, frame_ms, _phase,
		RenderingServer.viewport_get_measured_render_time_cpu(vp) + RenderingServer.get_frame_setup_time_cpu(),
		RenderingServer.viewport_get_measured_render_time_gpu(vp)])


func _process(_delta: float) -> void:
	var now := Time.get_ticks_usec()
	var frame_ms := (now - _last_usec) / 1000.0
	_last_usec = now
	if main.world == null:
		return
	_peak_static = maxf(_peak_static, Performance.get_monitor(Performance.MEMORY_STATIC))
	_peak_video = maxf(_peak_video, Performance.get_monitor(Performance.RENDER_VIDEO_MEM_USED))
	match _phase:
		0:
			if main.marks.has("world_ready"):
				_from = main.camera.min_px_per_hex
				_from_target = main.camera.target
				# The "one figure": the first army of the logged-in empire, else any army.
				var ids: Array = main.entities.armies.keys()
				ids.sort()
				var a = main.entities.armies[ids[0]]
				if main.args.get("bench-army", "") == "strongest":
					for id in ids:
						if main.entities.armies[id].strength > a.strength:
							a = main.entities.armies[id]
				_army_strength = int(a.strength)
				_to_target = HexMath.center(a.hex.x, a.hex.y)
				_started_msec = Time.get_ticks_msec()
				_phase = 1
				_t = 0.0
		1, 3:
			_sample(frame_ms)
			_t += frame_ms / 1000.0
			var u := clampf(_t / (_seconds * 0.5), 0.0, 1.0)
			if _phase == 3:
				u = 1.0 - u
			# Exponential in zoom, so every band gets the same share of the time.
			var px := _from * pow(_to / _from, u)
			# Move the target early in the zoom: by L1 the camera is over the army.
			var w := smoothstep(0.0, 0.35, u)
			main.camera.look_at_map(_from_target.lerp(_to_target, w), px)
			if _t >= _seconds * 0.5:
				_t = 0.0
				_phase += 1
				_hold = 0.0
		2:
			_sample(frame_ms)
			_hold += frame_ms / 1000.0
			if _hold > 2.0:
				_phase = 3
		4:
			_finish()
			_phase = 5


func _band_of(px: float) -> String:
	if px < WorldView.L1_MIN:
		return "L0"
	if px < WorldView.L2_MIN:
		return "L1"
	if px < WorldView.L3_MIN:
		return "L2"
	return "L3"


func _stats(ms: Array) -> Dictionary:
	if ms.is_empty():
		return {}
	ms.sort()
	var total := 0.0
	for v: float in ms:
		total += v
	var n := ms.size()
	return {
		"frames": n,
		"avgFps": 1000.0 * n / total,
		"medianMs": ms[n / 2],
		"p99Ms": ms[mini(n - 1, int(n * 0.99))],
		"maxMs": ms[n - 1],
		"onePercentLowFps": 1000.0 / ms[mini(n - 1, int(n * 0.99))],
	}


func _finish() -> void:
	var by_band := {"L0": [], "L1": [], "L2": [], "L3": []}
	var cpu_band := {"L0": [], "L1": [], "L2": [], "L3": []}
	var gpu_band := {"L0": [], "L1": [], "L2": [], "L3": []}
	var all := []
	for s in _samples:
		by_band[_band_of(s[0])].append(s[1])
		cpu_band[_band_of(s[0])].append(s[3])
		gpu_band[_band_of(s[0])].append(s[4])
		all.append(s[1])
	var bands := {}
	for b: String in by_band:
		bands[b] = _stats(by_band[b])
		if not bands[b].is_empty():
			var c: Dictionary = _stats(cpu_band[b])
			var g: Dictionary = _stats(gpu_band[b])
			bands[b]["renderCpuMs"] = {"median": c["medianMs"], "p99": c["p99Ms"], "max": c["maxMs"]}
			bands[b]["renderGpuMs"] = {"median": g["medianMs"], "p99": g["p99Ms"], "max": g["maxMs"]}
	# Longest frame within a tenth (in zoom) of each band threshold, either direction.
	var crossings := {}
	for edge: float in [WorldView.L1_MIN, WorldView.L2_MIN, WorldView.L3_MIN]:
		var worst := 0.0
		for s in _samples:
			if s[0] > edge / 1.6 and s[0] < edge * 1.6:
				worst = maxf(worst, s[1])
		crossings["%d" % int(edge)] = worst
	var vp: Vector2 = main.camera.viewport_px()
	var result := {
		"engine": Engine.get_version_info()["string"],
		"os": OS.get_name(),
		"renderingMethod": RenderingServer.get_current_rendering_method(),
		"renderingDriver": RenderingServer.get_current_rendering_driver_name(),
		"adapter": RenderingServer.get_video_adapter_name(),
		"viewport": [int(vp.x), int(vp.y)],
		"vsync": main.args.has("vsync"),
		"vsyncMode": DisplayServer.window_get_vsync_mode(),
		"windowSize": [get_window().size.x, get_window().size.y],
		"screenScale": DisplayServer.screen_get_scale(),
		"screenRefreshHz": DisplayServer.screen_get_refresh_rate(),
		"focused": get_window().has_focus(),
		"world": {"width": main.world.width, "height": main.world.height, "hexes": main.world.width * main.world.height},
		"zoom": {"fromPxPerHex": _from, "toPxPerHex": _to, "seconds": _seconds},
		"army": {"strength": _army_strength, "figures": main.entities.figure_count(_army_strength), "animated": not main.frozen},
		"marksMs": main.marks,
		"bands": bands,
		"all": _stats(all),
		"worstFrameNearBandEdgeMs": crossings,
		"peakStaticMemoryBytes": _peak_static,
		"peakVideoMemoryBytes": _peak_video,
		"worldStats": main.world.stats,
		"entityStats": main.entities.stats,
	}
	var f := FileAccess.open(out_path, FileAccess.WRITE)
	f.store_string(JSON.stringify(result, "  "))
	f.close()
	print("SPIKE_BENCH " + JSON.stringify(result))
	get_tree().quit(0)
