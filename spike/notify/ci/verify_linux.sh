#!/usr/bin/env bash
# Criterion 9 on Linux: a private session bus (under Xvfb when there is no display) with dunst as the notification
# daemon; dbus-monitor records every Notify call; the client is asked for both Linux paths
# (notify-send and gdbus).
#
#   OUT_DIR=<dir> WORLD=<fixture dir> verify_linux.sh <client command ...>
#
# Hard assertions: the client reports success for both methods (the daemon answered) and both
# titles were seen on the bus. Soft evidence: dunst's own log.
# Not verifiable here: that a real desktop shell would draw the popup.
set -uo pipefail

OUT="${OUT_DIR:-notify-evidence}"
HERE="$(cd "$(dirname "$0")/.." && pwd)"
TEXT="Extra Reality spike: notification test"

if [ "${1:-}" != "--inner" ]; then
	mkdir -p "$OUT" || exit 1
	if [ -n "${DISPLAY:-}" ]; then
		exec dbus-run-session -- "$0" --inner "$@"
	fi
	exec xvfb-run -a -s "-screen 0 1920x1080x24" dbus-run-session -- "$0" --inner "$@"
fi
shift

dunst -print >"$OUT/dunst.log" 2>&1 &
dunst_pid=$!

owned=false
for _ in $(seq 1 50); do
	if gdbus call --session --dest org.freedesktop.DBus --object-path /org/freedesktop/DBus \
		--method org.freedesktop.DBus.NameHasOwner org.freedesktop.Notifications 2>/dev/null | grep -q true; then
		owned=true
		break
	fi
	sleep 0.2
done
echo "notification daemon on the bus: $owned"

dbus-monitor --session \
	"type='method_call',interface='org.freedesktop.Notifications',member='Notify'" \
	>"$OUT/monitor.log" 2>&1 &
monitor_pid=$!
sleep 1

python3 "$HERE/run_notify.py" --out "$OUT" --world "$WORLD" --methods notify-send,gdbus \
	--title "$TEXT" -- "$@"
rc=$?
echo "driver exit code: $rc"

sleep 1
kill "$monitor_pid" "$dunst_pid" 2>/dev/null || true

for method in notify-send gdbus; do
	if grep -qF "$TEXT ($method)" "$OUT/monitor.log"; then
		echo "bus carried Notify for $method: yes"
	else
		echo "bus carried Notify for $method: NO"
		rc=1
	fi
	if grep -qF "$TEXT ($method)" "$OUT/dunst.log"; then
		echo "daemon logged $method: yes"
	else
		echo "daemon logged $method: no (soft check)"
	fi
done

exit "$rc"
