class_name WorldSource
extends Node
## Where the world comes from: the backend over HTTP (login, `/world/meta`,
## then every chunk through today's `/world/chunks/{cx}/{cy}`), or a directory
## holding those same responses recorded earlier (`--record-world=<dir>`
## writes one, `--world-cache=<dir>` reads one). CI on a runner without the
## backend uses a recording; the bytes are what the backend served.

signal meta_loaded(meta: Dictionary)
signal chunk_loaded(chunk: ChunkCodec.Chunk)
signal all_chunks_loaded
signal failed(message: String)

const PARALLEL := 8

var parallel := PARALLEL
var threaded := true
var net_log := false
## Seconds before a request is given up. The limit is counted by the frame loop, so it has to
## outlast the longest frame as well as the server: on the Windows runner's software Direct3D
## one frame of the first world view took 75 s, and a 30 s limit failed requests that the
## server had answered within 70 ms.
var request_timeout := 120.0
var base_url := ""
var username := ""
var password := ""
var cache_dir := ""
var record_dir := ""

var meta: Dictionary = {}
var chunks_total := 0
var chunks_done := 0
var bytes_received := 0

var _cookie := ""
var _queue: Array[Vector2i] = []
var _idle: Array[HTTPRequest] = []


func start() -> void:
	if cache_dir != "":
		_start_from_cache.call_deferred()
		return
	var login := _new_request()
	login.request_completed.connect(_on_login.bind(login))
	_sent(login, "login")
	var body := JSON.stringify({"username": username, "password": password})
	var err := login.request(base_url + "/auth/login", ["content-type: application/json"], HTTPClient.METHOD_POST, body)
	if err != OK:
		failed.emit("login request could not be sent (%d)" % err)


func _new_request() -> HTTPRequest:
	var r := HTTPRequest.new()
	r.use_threads = threaded
	r.timeout = request_timeout
	add_child(r)
	return r


func _sent(r: HTTPRequest, what: String) -> void:
	r.set_meta("what", what)
	r.set_meta("sent", Time.get_ticks_msec())


func _log(r: HTTPRequest, result: int, code: int, size: int) -> void:
	if net_log:
		var now := Time.get_ticks_msec()
		print("SPIKE_NET t=%d %s took=%dms result=%d status=%d bytes=%d" % [now, r.get_meta("what", "?"), now - int(r.get_meta("sent", now)), result, code, size])


func _on_login(result: int, code: int, headers: PackedStringArray, _body: PackedByteArray, req: HTTPRequest) -> void:
	_log(req, result, code, _body.size())
	req.queue_free()
	if result != HTTPRequest.RESULT_SUCCESS or code != 200:
		failed.emit("login failed (result %d, status %d)" % [result, code])
		return
	for h in headers:
		if h.to_lower().begins_with("set-cookie:"):
			_cookie = h.substr(11).strip_edges().get_slice(";", 0)
	var m := _new_request()
	m.request_completed.connect(_on_meta.bind(m))
	_sent(m, "meta")
	m.request(base_url + "/world/meta", ["cookie: " + _cookie])


func _on_meta(result: int, code: int, _headers: PackedStringArray, body: PackedByteArray, req: HTTPRequest) -> void:
	_log(req, result, code, body.size())
	req.queue_free()
	if result != HTTPRequest.RESULT_SUCCESS or code != 200:
		failed.emit("meta failed (result %d, status %d)" % [result, code])
		return
	bytes_received += body.size()
	if record_dir != "":
		DirAccess.make_dir_recursive_absolute(record_dir.path_join("chunks"))
		_write(record_dir.path_join("meta.json"), body)
	_accept_meta(JSON.parse_string(body.get_string_from_utf8()))
	for i in parallel:
		var r := _new_request()
		r.request_completed.connect(_on_chunk.bind(r))
		_idle.append(r)
	_pump()


func _accept_meta(m: Variant) -> void:
	if typeof(m) != TYPE_DICTIONARY:
		failed.emit("meta is not a JSON object")
		return
	meta = m
	var cxn := int(meta["chunksX"])
	var cyn := int(meta["chunksY"])
	chunks_total = cxn * cyn
	# Centre outwards, so the middle of the continent is on screen first.
	var mid := Vector2((cxn - 1) / 2.0, (cyn - 1) / 2.0)
	for cy in cyn:
		for cx in cxn:
			_queue.append(Vector2i(cx, cy))
	_queue.sort_custom(func(a: Vector2i, b: Vector2i) -> bool:
		return Vector2(a).distance_squared_to(mid) < Vector2(b).distance_squared_to(mid))
	meta_loaded.emit(meta)


func _pump() -> void:
	while not _idle.is_empty() and not _queue.is_empty():
		var c: Vector2i = _queue.pop_front()
		var r: HTTPRequest = _idle.pop_back()
		r.set_meta("chunk", c)
		_sent(r, "chunk %d,%d" % [c.x, c.y])
		r.request(base_url + "/world/chunks/%d/%d" % [c.x, c.y], ["cookie: " + _cookie])


func _on_chunk(result: int, code: int, _headers: PackedStringArray, body: PackedByteArray, req: HTTPRequest) -> void:
	var c: Vector2i = req.get_meta("chunk")
	_log(req, result, code, body.size())
	if result != HTTPRequest.RESULT_SUCCESS or code != 200:
		failed.emit("chunk %d,%d failed (result %d, status %d)" % [c.x, c.y, result, code])
		return
	bytes_received += body.size()
	if record_dir != "":
		_write(record_dir.path_join("chunks/%d_%d.bin" % [c.x, c.y]), body)
	_accept_chunk(body)
	_idle.append(req)
	_pump()


func _accept_chunk(body: PackedByteArray) -> void:
	var chunk := ChunkCodec.decode(body)
	if chunk.error != "":
		failed.emit("chunk refused: " + chunk.error)
		return
	chunks_done += 1
	chunk_loaded.emit(chunk)
	if chunks_done == chunks_total:
		all_chunks_loaded.emit()


func _start_from_cache() -> void:
	var text := FileAccess.get_file_as_string(cache_dir.path_join("meta.json"))
	if text == "":
		failed.emit("no meta.json in " + cache_dir)
		return
	_accept_meta(JSON.parse_string(text))
	# A recording is local, so there is nothing to wait for; still hand the chunks over a few
	# per frame, the way they arrive from a server.
	while not _queue.is_empty():
		for i in 32:
			if _queue.is_empty():
				break
			var c: Vector2i = _queue.pop_front()
			var body := FileAccess.get_file_as_bytes(cache_dir.path_join("chunks/%d_%d.bin" % [c.x, c.y]))
			bytes_received += body.size()
			_accept_chunk(body)
		await get_tree().process_frame


func _write(path: String, bytes: PackedByteArray) -> void:
	var f := FileAccess.open(path, FileAccess.WRITE)
	if f == null:
		failed.emit("cannot write " + path)
		return
	f.store_buffer(bytes)
	f.close()
