class_name OsNotifier
extends RefCounted
## Spike helper: raise an OS notification (toast / banner) from GDScript using
## only engine built-ins (DisplayServer, OS.execute*). No add-ons, no GDExtension.
##
## Every entry point returns the same Dictionary:
##   { ok: bool, method: String, exit_code: int, output: String }
## `ok` only means "the hand-off to the OS succeeded" (API returned an id, or
## the helper process exited 0). None of these paths can prove that a banner
## was actually drawn on screen (Focus / Do Not Disturb, per-app notification
## settings and missing notification daemons are all invisible from here).
##
## Text is never interpolated into script source and never passes a shell:
##   macOS    argv of an AppleScript `on run argv` handler
##   Linux    argv of notify-send / a GVariant string literal for gdbus
##   Windows  environment variables read by a constant PowerShell script
## (see _run_without_shell for why OS.execute is avoided on Unix)

const APP_NAME := "Extra Reality"

## AppUserModelID of Windows PowerShell 5.1 (as listed by `Get-StartApps`).
## Toasts raised through it are attributed to "Windows PowerShell".
const POWERSHELL_AUMID := "{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe"

const RUN_TIMEOUT_MSEC := 15000

const ENV_TITLE := "XR_NOTIFY_TITLE"
const ENV_BODY := "XR_NOTIFY_BODY"

const METHOD_BUILTIN := "displayserver_toast"
const METHOD_OSASCRIPT := "osascript"
const METHOD_NOTIFY_SEND := "notify-send"
const METHOD_GDBUS := "gdbus"
const METHOD_POWERSHELL := "powershell_toast"

## Constant script; must stay free of title/body text. Windows PowerShell 5.1
## only: PowerShell 7 (pwsh) cannot load WinRT types this way.
const POWERSHELL_SCRIPT := """
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$null = [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]
$null = [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime]
$aumid = '__AUMID__'
$xml = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)
$text = $xml.GetElementsByTagName('text')
$null = $text.Item(0).AppendChild($xml.CreateTextNode([string]$env:__ENV_TITLE__))
$null = $text.Item(1).AppendChild($xml.CreateTextNode([string]$env:__ENV_BODY__))
$toast = [Windows.UI.Notifications.ToastNotification]::new($xml)
$notifier = [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($aumid)
try { Write-Output ('setting=' + $notifier.Setting) } catch { Write-Output ('setting=unavailable: ' + $_.Exception.Message) }
$notifier.Show($toast)
try {
	$count = @([Windows.UI.Notifications.ToastNotificationManager]::History.GetHistory($aumid)).Count
	Write-Output ('history=' + $count)
} catch { Write-Output ('history=unavailable: ' + $_.Exception.Message) }
exit 0
"""


## Raise a notification with the best method available on this OS.
static func notify(title: String, body: String) -> Dictionary:
	if title.is_empty():
		return _result(false, "none", -1, "empty title")
	# Godot 4.8 ships DisplayServer.send_toast_notification(), implemented on
	# Windows only. Everywhere else (and under --headless) it returns
	# INVALID_NOTIFICATION_ID, so trying it first is harmless.
	var builtin := notify_builtin(title, body)
	if builtin.ok:
		return builtin
	match OS.get_name():
		"macOS":
			return notify_macos(title, body)
		"Windows":
			return notify_windows_powershell(title, body)
		"Linux", "FreeBSD", "NetBSD", "OpenBSD", "BSD":
			if not find_in_path("notify-send").is_empty():
				return notify_linux_notify_send(title, body)
			return notify_linux_gdbus(title, body)
	return _result(false, "none", -1, "unsupported OS: %s" % OS.get_name())


## Run one named method (see the METHOD_* constants). For tests and CI.
static func notify_with(method: String, title: String, body: String) -> Dictionary:
	match method:
		METHOD_BUILTIN:
			return notify_builtin(title, body)
		METHOD_OSASCRIPT:
			return notify_macos(title, body)
		METHOD_NOTIFY_SEND:
			return notify_linux_notify_send(title, body)
		METHOD_GDBUS:
			return notify_linux_gdbus(title, body)
		METHOD_POWERSHELL:
			return notify_windows_powershell(title, body)
	return _result(false, method, -1, "unknown method")


## Engine built-in (Godot 4.8+). Per the class reference it is implemented on
## Windows only (WinRT ToastNotificationManager). `callback` receives
## (id: int, status: DisplayServer.NotificationStatus) when the user clicks or
## dismisses the toast. Side effect on Windows: the engine creates a Start Menu
## shortcut carrying the game's AppUserModelID if none exists.
static func notify_builtin(title: String, body: String, callback: Callable = Callable()) -> Dictionary:
	if not DisplayServer.has_method("send_toast_notification"):
		return _result(false, METHOD_BUILTIN, -1, "DisplayServer.send_toast_notification missing")
	var id: int = DisplayServer.call("send_toast_notification", title, body, null, callback)
	if id == -1:  # DisplayServer.INVALID_NOTIFICATION_ID
		return _result(false, METHOD_BUILTIN, -1,
				"not supported by display server '%s'" % DisplayServer.get_name())
	return _result(true, METHOD_BUILTIN, 0, "notification id %d" % id)


## macOS: AppleScript `display notification`. The banner is attributed to
## Script Editor, not to the game, and clicking it opens Script Editor.
static func notify_macos(title: String, body: String) -> Dictionary:
	var args := macos_args(title, body)
	return _run(METHOD_OSASCRIPT, "/usr/bin/osascript", args)


static func macos_args(title: String, body: String) -> PackedStringArray:
	return PackedStringArray([
		"-e", "on run argv",
		"-e", "display notification (item 2 of argv) with title (item 1 of argv)",
		"-e", "end run",
		"--", title, body,
	])


## Linux: libnotify CLI. Note: daemons advertising "body-markup" interpret a
## small HTML subset in the body; the title is always plain text.
static func notify_linux_notify_send(title: String, body: String) -> Dictionary:
	return _run(METHOD_NOTIFY_SEND, "notify-send", notify_send_args(title, body))


static func notify_send_args(title: String, body: String) -> PackedStringArray:
	return PackedStringArray(["--app-name=" + APP_NAME, "--", title, body])


## Linux fallback: call org.freedesktop.Notifications.Notify directly.
static func notify_linux_gdbus(title: String, body: String) -> Dictionary:
	return _run(METHOD_GDBUS, "gdbus", gdbus_args(title, body))


static func gdbus_args(title: String, body: String) -> PackedStringArray:
	# Notify(s app_name, u replaces_id, s app_icon, s summary, s body,
	#        as actions, a{sv} hints, i expire_timeout)
	# Every argument is an explicitly typed GVariant literal so that gdbus
	# never has to guess, even when introspection of the daemon fails.
	return PackedStringArray([
		"call", "--session",
		"--dest", "org.freedesktop.Notifications",
		"--object-path", "/org/freedesktop/Notifications",
		"--method", "org.freedesktop.Notifications.Notify",
		gvariant_string(APP_NAME),
		"uint32 0",
		gvariant_string(""),
		gvariant_string(title),
		gvariant_string(body),
		"@as []",
		"@a{sv} {}",
		"int32 -1",
	])


## Encode text as a double-quoted GVariant text-format string literal.
static func gvariant_string(text: String) -> String:
	var out := "\""
	for i in text.length():
		var code := text.unicode_at(i)
		if code == 0x5C:  # backslash
			out += "\\\\"
		elif code == 0x22:  # double quote
			out += "\\\""
		elif code < 0x20 or code == 0x7F:
			out += "\\u%04x" % code
		else:
			out += String.chr(code)
	return out + "\""


## Windows fallback (works under --headless): WinRT toast through Windows
## PowerShell 5.1, attributed to "Windows PowerShell".
static func notify_windows_powershell(title: String, body: String) -> Dictionary:
	OS.set_environment(ENV_TITLE, title)
	OS.set_environment(ENV_BODY, body)
	var result := _run(METHOD_POWERSHELL, powershell_path(), powershell_args())
	OS.unset_environment(ENV_TITLE)
	OS.unset_environment(ENV_BODY)
	return result


static func powershell_source() -> String:
	return POWERSHELL_SCRIPT \
			.replace("__AUMID__", POWERSHELL_AUMID) \
			.replace("__ENV_TITLE__", ENV_TITLE) \
			.replace("__ENV_BODY__", ENV_BODY)


static func powershell_args() -> PackedStringArray:
	# -EncodedCommand takes base64 of the UTF-16LE script, which sidesteps
	# every command-line quoting rule between Godot, CreateProcess and
	# PowerShell.
	var encoded := Marshalls.raw_to_base64(powershell_source().to_utf16_buffer())
	return PackedStringArray([
		"-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
		"-EncodedCommand", encoded,
	])


static func powershell_path() -> String:
	var root := OS.get_environment("SystemRoot")
	if not root.is_empty():
		var full := root.path_join("System32/WindowsPowerShell/v1.0/powershell.exe")
		if FileAccess.file_exists(full):
			return full
	return "powershell.exe"


## Absolute path of `program` if an executable of that name is on PATH, else "".
static func find_in_path(program: String) -> String:
	var separator := ";" if OS.get_name() == "Windows" else ":"
	for dir in OS.get_environment("PATH").split(separator, false):
		var candidate := dir.path_join(program)
		if FileAccess.file_exists(candidate):
			return candidate
	return ""


static func _run(method: String, program: String, args: PackedStringArray) -> Dictionary:
	if OS.get_name() == "Windows":
		# CreateProcessW with engine-quoted arguments; no shell involved, and
		# the arguments used here are constants anyway.
		var output: Array = []
		var exit_code := OS.execute(program, args, output, true)
		return _result(exit_code == 0, method, exit_code, "\n".join(PackedStringArray(output)).strip_edges())
	return _run_without_shell(method, program, args)


## Unix: OS.execute() must NOT be used with untrusted text. When it captures
## output it joins the arguments into one `sh` command line via popen(), each
## wrapped in plain double quotes, so $(...), backticks and quotes inside an
## argument are interpreted by the shell (seen in Godot 4.8
## drivers/unix/os_unix.cpp and reproduced). OS.execute_with_pipe() forks and
## execs with a real argument vector instead.
static func _run_without_shell(method: String, program: String, args: PackedStringArray) -> Dictionary:
	var process := OS.execute_with_pipe(program, args, false)
	if process.is_empty():
		return _result(false, method, -1, "could not start %s" % program)
	var pid: int = process["pid"]
	var pipes: Array[FileAccess] = [process["stdio"], process["stderr"]]
	var bytes := PackedByteArray()
	var deadline := Time.get_ticks_msec() + RUN_TIMEOUT_MSEC
	var timed_out := false
	while OS.is_process_running(pid):
		for pipe in pipes:
			bytes.append_array(pipe.get_buffer(4096))
		if Time.get_ticks_msec() > deadline:
			OS.kill(pid)
			timed_out = true
			break
		OS.delay_msec(10)
	for pipe in pipes:
		while true:
			var chunk := pipe.get_buffer(4096)
			if chunk.is_empty():
				break
			bytes.append_array(chunk)
		pipe.close()
	var text := bytes.get_string_from_utf8().strip_edges()
	if timed_out:
		return _result(false, method, -1, ("timed out. " + text).strip_edges())
	var exit_code := OS.get_process_exit_code(pid)
	return _result(exit_code == 0, method, exit_code, text)


static func _result(ok: bool, method: String, exit_code: int, output: String) -> Dictionary:
	return {"ok": ok, "method": method, "exit_code": exit_code, "output": output}
