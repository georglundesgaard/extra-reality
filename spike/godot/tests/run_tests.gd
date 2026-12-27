extends SceneTree
## Minimal headless test runner (exit criterion 4). No add-on: it loads every
## res://tests/test_*.gd, calls each method whose name starts with `test_`,
## and exits with the number of failures.
##
##   godot --headless --path spike/godot -s res://tests/run_tests.gd

var _failures := 0
var _checks := 0
var _current := ""
var _done := false


func _initialize() -> void:
	var dir := DirAccess.open("res://tests")
	var files: Array[String] = []
	for f in dir.get_files():
		if f.begins_with("test_") and f.ends_with(".gd"):
			files.append(f)
	files.sort()
	var tests := 0
	for f in files:
		var script: GDScript = load("res://tests/" + f)
		if script == null:
			_failures += 1
			printerr("FAIL  could not load ", f)
			continue
		if not script.can_instantiate():
			_failures += 1
			printerr("FAIL  ", f, " does not compile")
			continue
		var suite = script.new()
		suite.t = self
		for m in script.get_script_method_list():
			var name: String = m["name"]
			if name.begins_with("test_"):
				tests += 1
				_current = "%s::%s" % [f, name]
				var before := _failures
				suite.call(name)
				print(("ok    " if _failures == before else "FAIL  ") + _current)
	print("%d tests, %d checks, %d failures" % [tests, _checks, _failures])
	_done = true
	quit(1 if _failures > 0 or tests == 0 else 0)


func _process(_delta: float) -> bool:
	# A script error aborts _initialize without reaching quit(); never hang CI on that.
	if not _done:
		printerr("FAIL  the runner was aborted by a script error")
		quit(1)
	return false


func eq(actual, expected, what: String = "") -> void:
	_checks += 1
	if typeof(actual) != typeof(expected) or actual != expected:
		_failures += 1
		printerr("  %s: %s — expected %s, got %s" % [_current, what, str(expected), str(actual)])


func near(actual: float, expected: float, what: String = "", eps: float = 1e-4) -> void:
	_checks += 1
	if absf(actual - expected) > eps:
		_failures += 1
		printerr("  %s: %s — expected %f, got %f" % [_current, what, expected, actual])


func ok(cond: bool, what: String = "") -> void:
	_checks += 1
	if not cond:
		_failures += 1
		printerr("  %s: %s" % [_current, what])
