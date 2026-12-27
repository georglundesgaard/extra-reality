class_name BackendProcess
extends RefCounted
## Starts the bundled backend as a child process, waits for it to answer on the loopback
## address, and stops it again. Spike code for exit criterion 10 -- see NOTES at the bottom for
## what was verified and what was only read.
##
## Bundle layout (built by make_bundle.sh):
##   <bundle>/runtime/bin/java[.exe]     the jlinked Java runtime
##   <bundle>/server/lib/*.jar           the server's jars
##   <bundle>/server/classpath.txt       jar names in launch order, one per line
##   <bundle>/bundle.json                {"main_class": ..., "java_feature": ..., "modules": ...}
##
## Use:
##   var backend := BackendProcess.new()
##   if backend.start(bundle_dir, {"ER_DB_URL": ..., "ER_DB_USER": ..., "ER_DB_PASSWORD": ...}) == OK:
##       if backend.wait_until_ready(30_000): print(backend.port, " after ", backend.started_ms, " ms")
##   ...
##   backend.stop()
##
## A client with a frame loop calls poll() once per frame instead of wait_until_ready(); poll()
## also drains the child's output, which MUST keep happening for as long as the child lives
## (see "The pipe trap" in NOTES).

enum State { IDLE, STARTING, READY, FAILED, STOPPED }

const MAIN_CLASS := "er.server.MainKt"
const HEALTH_PATH := "/healthz"
## How long one health probe may take. A refused loopback connection is immediate on macOS and
## Linux; on Windows it can take about two seconds (read, not measured), so a probe is abandoned
## rather than waited for.
const PROBE_TIMEOUT_MS := 250
## The newest part of the child's output that is kept, in bytes.
const LOG_KEEP := 64 * 1024

var state: State = State.IDLE
var bundle_dir := ""
var port := 0
var pid := -1
## Milliseconds from just before the child was spawned to the first 200 on /healthz; -1 until then.
var started_ms := -1
## Why the state is FAILED.
var failure := ""
## True when the last stop() saw the child leave by itself, without OS.kill.
var stopped_gracefully := false
## Extra arguments for the JVM, before -cp (for example ["-Xmx512m"]).
var jvm_args := PackedStringArray()
## The class the JVM runs. launcher/StandaloneLauncher.java is the other candidate.
var main_class := MAIN_CLASS
## Directories or jars placed before the server's jars on the class path (for the launcher).
var extra_classpath := PackedStringArray()
## The newest LOG_KEEP bytes of the child's stdout and stderr.
var log_text := ""

var _spawned_at := 0
var _stdio: FileAccess
var _stderr: FileAccess
var _drainer: Thread
var _drain_run := false
var _log_mutex := Mutex.new()


## Spawns the backend. Returns at once: OK means the process exists, not that it answers.
## [param env] holds the ER_* variables for the child (database URL, user, password, world size,
## tick minutes). ER_PORT is set here. [param fixed_port] 0 picks a free loopback port: any the
## operating system offers, or the first free one of [param port_range] ([first, last]).
func start(p_bundle_dir: String, env: Dictionary, fixed_port: int = 0, port_range: Array = []) -> Error:
	if state == State.STARTING or state == State.READY:
		return ERR_ALREADY_IN_USE
	bundle_dir = p_bundle_dir
	started_ms = -1
	failure = ""
	log_text = ""

	var java := java_path(bundle_dir)
	if not FileAccess.file_exists(java):
		return _fail(ERR_FILE_NOT_FOUND, "no Java runtime at " + java)
	var classpath := build_classpath(bundle_dir)
	if classpath.is_empty():
		return _fail(ERR_FILE_NOT_FOUND, "no usable server/classpath.txt under " + bundle_dir)

	if fixed_port > 0:
		port = fixed_port
	elif port_range.size() == 2:
		port = find_free_port(int(port_range[0]), int(port_range[1]))
	else:
		port = find_free_port()
	if port <= 0:
		return _fail(ERR_CANT_CREATE, "no free loopback port")

	if not extra_classpath.is_empty():
		var separator := ";" if OS.get_name() == "Windows" else ":"
		classpath = separator.join(extra_classpath) + separator + classpath

	var args := PackedStringArray(jvm_args)
	args.append_array(["-cp", classpath, main_class, "serve"])

	# The child inherits this process's environment (verified on macOS for OS.create_process and
	# OS.execute_with_pipe; there is no per-child environment argument in Godot 4.8). So the
	# variables are set here, the child is spawned, and the old values are put back -- the
	# database password does not need to stay in the client's own environment.
	var child_env := env.duplicate()
	child_env["ER_PORT"] = str(port)
	var previous := {}
	for key: String in child_env:
		previous[key] = OS.get_environment(key) if OS.has_environment(key) else null
		OS.set_environment(key, str(child_env[key]))

	_spawned_at = Time.get_ticks_msec()
	# Non-blocking pipes: reads return at once with whatever is there.
	var child := OS.execute_with_pipe(java, args, false)

	for key: String in previous:
		if previous[key] == null:
			OS.unset_environment(key)
		else:
			OS.set_environment(key, previous[key])

	if child.is_empty() or int(child.get("pid", -1)) <= 0:
		return _fail(ERR_CANT_FORK, "could not start " + java)
	pid = child["pid"]
	_stdio = child["stdio"]
	_stderr = child["stderr"]
	_start_drainer()
	state = State.STARTING
	return OK


## One step: drains the child's output, notices a child that died, and while STARTING makes one
## health probe. Call it every frame (or from a timer); it blocks for at most PROBE_TIMEOUT_MS.
func poll() -> State:
	if state != State.STARTING and state != State.READY:
		return state
	if not OS.is_process_running(pid):
		_stop_drainer()
		_drain()
		_close_pipes()
		var code := OS.get_process_exit_code(pid)
		pid = -1
		state = State.FAILED
		failure = "backend exited with code %d" % code
		return state
	if state == State.STARTING:
		var answer := http_get(port, HEALTH_PATH, PROBE_TIMEOUT_MS)
		if answer["status"] == 200:
			started_ms = Time.get_ticks_msec() - _spawned_at
			state = State.READY
	return state


## Blocks until the backend answers 200 on /healthz, it dies, or the time runs out.
func wait_until_ready(timeout_ms: int = 30_000) -> bool:
	var deadline := Time.get_ticks_msec() + timeout_ms
	while poll() == State.STARTING:
		if Time.get_ticks_msec() >= deadline:
			failure = "no 200 on %s within %d ms" % [HEALTH_PATH, timeout_ms]
			return false
		OS.delay_msec(5)
	return state == State.READY


## GET /healthz now. {"status": int (0 = no answer), "body": String}
func healthz(timeout_ms: int = 2000) -> Dictionary:
	return http_get(port, HEALTH_PATH, timeout_ms)


## Stops the child and waits until the process is gone. True when it is gone.
##
## OS.kill is SIGKILL on macOS and Linux and TerminateProcess on Windows: the JVM gets no chance
## to run shutdown hooks. For this server that is acceptable only because every write is a
## PostgreSQL transaction. With [param graceful_ms] > 0 the pipes are closed first and the child
## is given that long to leave by itself -- which only a backend that treats end-of-file on
## standard input as "stop" does (launcher/StandaloneLauncher.java; today's server alone does not).
func stop(wait_ms: int = 5000, graceful_ms: int = 0) -> bool:
	if pid <= 0:
		state = State.STOPPED if state != State.FAILED else state
		return true
	var target := pid
	_stop_drainer()
	_drain()
	var left_by_itself := false
	if graceful_ms > 0:
		_close_pipes()
		var soft_deadline := Time.get_ticks_msec() + graceful_ms
		while Time.get_ticks_msec() < soft_deadline:
			# Also collects the exit status, so no zombie is left for pid_exists to see.
			if not OS.is_process_running(target):
				left_by_itself = true
				break
			OS.delay_msec(10)
	stopped_gracefully = left_by_itself
	if not left_by_itself:
		OS.kill(target)
	_close_pipes()
	var deadline := Time.get_ticks_msec() + wait_ms
	while pid_exists(target):
		if Time.get_ticks_msec() >= deadline:
			return false
		OS.delay_msec(10)
	pid = -1
	state = State.STOPPED
	return true


## The last [param lines] lines of the child's output, for an error dialog or a log file.
func log_tail(lines: int = 20) -> String:
	_log_mutex.lock()
	var all := log_text.split("\n")
	_log_mutex.unlock()
	return "\n".join(all.slice(maxi(0, all.size() - lines)))


## A free loopback port. With no arguments: bind port 0, read what the operating system chose,
## let go again. With a range: the first port of [first, last] that can be bound. Either way
## another process can take the port before the backend binds it; the caller then sees a child
## that exits, and starts again.
static func find_free_port(first: int = 0, last: int = 0) -> int:
	var server := TCPServer.new()
	if first <= 0:
		if server.listen(0, "127.0.0.1") != OK:
			return 0
		var found := server.get_local_port()
		server.stop()
		return found
	for candidate in range(first, last + 1):
		if server.listen(candidate, "127.0.0.1") == OK:
			server.stop()
			return candidate
	return 0


static func java_path(p_bundle_dir: String) -> String:
	var name := "java.exe" if OS.get_name() == "Windows" else "java"
	return p_bundle_dir.path_join("runtime").path_join("bin").path_join(name)


## The -cp value: every jar of server/classpath.txt, in that order, as absolute paths.
## Never `lib/*`: the order then comes from the directory listing, and this distribution has two
## jars defining the same Netty classes (see make_bundle.sh).
static func build_classpath(p_bundle_dir: String) -> String:
	var list_path := p_bundle_dir.path_join("server").path_join("classpath.txt")
	if not FileAccess.file_exists(list_path):
		return ""
	var lib := p_bundle_dir.path_join("server").path_join("lib")
	var separator := ";" if OS.get_name() == "Windows" else ":"
	var entries := PackedStringArray()
	for line in FileAccess.get_file_as_string(list_path).split("\n"):
		var name := line.strip_edges()
		if not name.is_empty():
			entries.append(lib.path_join(name))
	return separator.join(entries)


## Where an exported client would look for its bundle: next to the executable, or in
## Contents/Resources of a macOS application bundle.
static func default_bundle_dir() -> String:
	var exe_dir := OS.get_executable_path().get_base_dir()
	if OS.get_name() == "macOS":
		return exe_dir.path_join("..").path_join("Resources").path_join("backend").simplify_path()
	return exe_dir.path_join("backend")


## A small blocking GET against 127.0.0.1. {"status": int (0 = no answer), "body": String}
static func http_get(p_port: int, path: String, timeout_ms: int) -> Dictionary:
	var answer := {"status": 0, "body": ""}
	var http := HTTPClient.new()
	if http.connect_to_host("127.0.0.1", p_port) != OK:
		return answer
	var deadline := Time.get_ticks_msec() + timeout_ms
	while http.get_status() == HTTPClient.STATUS_RESOLVING or http.get_status() == HTTPClient.STATUS_CONNECTING:
		http.poll()
		if Time.get_ticks_msec() >= deadline:
			http.close()
			return answer
		OS.delay_msec(1)
	if http.get_status() != HTTPClient.STATUS_CONNECTED:
		http.close()
		return answer
	if http.request(HTTPClient.METHOD_GET, path, PackedStringArray()) != OK:
		http.close()
		return answer
	while http.get_status() == HTTPClient.STATUS_REQUESTING:
		http.poll()
		if Time.get_ticks_msec() >= deadline:
			http.close()
			return answer
		OS.delay_msec(1)
	if not http.has_response():
		http.close()
		return answer
	answer["status"] = http.get_response_code()
	var body := PackedByteArray()
	while http.get_status() == HTTPClient.STATUS_BODY and Time.get_ticks_msec() < deadline:
		http.poll()
		var chunk := http.read_response_body_chunk()
		if chunk.is_empty():
			OS.delay_msec(1)
		else:
			body.append_array(chunk)
	answer["body"] = body.get_string_from_utf8()
	http.close()
	return answer


## True while a process with this id exists. Deliberately not OS.is_process_running on macOS and
## Linux: OS.kill there already waits for the child, after which is_process_running logs "does
## not exist or is not a child" (verified) -- and an answer from outside Godot's own bookkeeping
## is the better witness anyway.
static func pid_exists(p_pid: int) -> bool:
	if p_pid <= 0:
		return false
	if OS.get_name() == "Windows":
		return OS.is_process_running(p_pid)
	return OS.execute("/bin/kill", ["-0", str(p_pid)]) == 0


func _fail(code: Error, why: String) -> Error:
	state = State.FAILED
	failure = why
	return code


func _drain() -> void:
	var got := ""
	for pipe: FileAccess in [_stdio, _stderr]:
		if pipe == null:
			continue
		while true:
			var chunk := pipe.get_buffer(8192)
			if chunk.is_empty():
				break
			got += chunk.get_string_from_utf8()
	if got.is_empty():
		return
	_log_mutex.lock()
	log_text += got
	if log_text.length() > LOG_KEEP:
		log_text = log_text.right(LOG_KEEP)
	_log_mutex.unlock()


# The child's output is read on a thread of its own, never from the frame loop. A pipe holds
# little (4 KiB on Windows); a server that logs a line per request fills it between two slow
# frames and then blocks in its own logging until someone reads. Seen on the Windows runner,
# where software rendering ran at about one frame a second and every chunk request timed out.
func _start_drainer() -> void:
	_drain_run = true
	_drainer = Thread.new()
	_drainer.start(_drain_loop)


func _drain_loop() -> void:
	while _drain_run:
		_drain()
		OS.delay_msec(15)


func _stop_drainer() -> void:
	if _drainer != null:
		_drain_run = false
		_drainer.wait_to_finish()
		_drainer = null


func _close_pipes() -> void:
	if _stdio != null:
		_stdio.close()
	if _stderr != null:
		_stderr.close()
	_stdio = null
	_stderr = null


# NOTES
#
# Verified on macOS (Apple Silicon), Godot 4.8 headless:
#   - OS.set_environment before OS.create_process / OS.execute_with_pipe: the child sees the value.
#   - TCPServer.listen(0, "127.0.0.1") yields a free port in get_local_port().
#   - OS.execute_with_pipe(path, args, false) returns {stdio, stderr, pid}; get_buffer returns at
#     once, empty when nothing is waiting (and sets error 14, which means nothing here).
#   - OS.kill returns immediately and the child is gone and reaped.
#   - Closing the stdio pipe gives the child end-of-file on its standard input.
#   - Killing the CLIENT with SIGKILL leaves the child running, re-parented to process 1. A child
#     started with execute_with_pipe sees end-of-file on standard input at that moment.
#
# The pipe trap: the child writes its log to the pipe. A pipe holds about 64 KiB; if nobody reads
# it, the JVM blocks inside a log call and the server stops answering. So poll() has to be called
# for as long as the child lives, or the child has to be started with OS.create_process instead
# (its output then goes wherever the client's goes, and there is no standard-input signal).
#
# Orphans: nothing in today's server ends it when the client dies. Three ways:
#   1. Standard input as a lifeline: the server -- or launcher/StandaloneLauncher.java placed in
#      front of er.server.MainKt, which needs no change to the server -- reads System.in on a
#      daemon thread and exits on end-of-file. Nothing in it is specific to one system, and it
#      gives stop() a graceful path: close the pipe, wait, then kill. Tried on macOS with the
#      launcher: see the spike report.
#   2. Parent polling: pass the client's process id (OS.get_process_id()) and let the server
#      check ProcessHandle.of(pid).isAlive() every few seconds.
#   3. Operating-system means: a Windows job object with KILL_ON_JOB_CLOSE, prctl
#      PR_SET_PDEATHSIG on Linux; nothing equivalent on macOS, and none reachable from GDScript.
#   Until one exists, a client that starts should look for a backend left from last time (a pid
#   file under user://, checked against the port it recorded) and stop it first.
#
# Binding: the server calls embeddedServer(Netty, port = ...) with no host, so it listens on every
# interface, not on the loopback address alone (seen in lsof as *:<port>). A standalone backend
# wants 127.0.0.1 only -- both for safety and because a wildcard listener is what makes the macOS
# and Windows firewalls ask the player for permission. That is a change to the server.
#
# Windows (read, not run): the classpath is about 85 absolute paths on one command line;
# CreateProcess allows 32,767 characters, so a bundle directory deeper than roughly 300
# characters would not start. A Java argument file (java @file) written next to the bundle
# removes the limit.
