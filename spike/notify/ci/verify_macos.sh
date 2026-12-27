#!/usr/bin/env bash
# Criterion 9 on macOS (a developer machine or a macOS runner): the client raises one
# notification; then the unified log is searched for the notification daemon presenting it.
#
#   OUT_DIR=<dir> WORLD=<fixture dir> REQUIRE_BANNER=0 verify_macos.sh <client command and engine arguments ...>
#
# Exit code: the driver's; with REQUIRE_BANNER=1 also 2 when the log does not show the banner
# being presented. Log wording was observed on macOS 27 and may differ on other releases.
set -uo pipefail

OUT="${OUT_DIR:-notify-evidence}"
HERE="$(cd "$(dirname "$0")/.." && pwd)"
mkdir -p "$OUT"

if launchctl print "gui/$(id -u)" >/dev/null 2>&1; then
	echo "gui session for current uid: yes"
else
	echo "gui session for current uid: no (a banner cannot be drawn)"
fi

start="$(date '+%Y-%m-%d %H:%M:%S')"
python3 "$HERE/run_notify.py" --out "$OUT" --world "$WORLD" -- "$@"
rc=$?
echo "driver exit code: $rc"

sleep 3
# ndjson keeps each (multi-line) log message on one line.
/usr/bin/log show --start "$start" --info --style ndjson \
	--predicate '(process == "usernoted" OR process == "NotificationCenter") AND eventMessage CONTAINS "com.apple.ScriptEditor2"' \
	2>/dev/null >"$OUT/delivery.ndjson" || true

if grep -Eq 'Presenting .*as banner|displaying as banner' "$OUT/delivery.ndjson"; then
	echo "delivery: system log shows the banner being presented"
else
	echo "delivery: NOT confirmed by the system log (see $OUT/delivery.ndjson)"
	if [ "${REQUIRE_BANNER:-0}" = "1" ] && [ "$rc" -eq 0 ]; then
		rc=2
	fi
fi
grep -c . "$OUT/delivery.ndjson" | sed 's/^/log lines about the notification: /'

exit "$rc"
