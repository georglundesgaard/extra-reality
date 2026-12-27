#!/usr/bin/env bash
# Criterion 5: compares every pair of frame sets that CI produced and writes one table.
#
#   compare_all.sh <godot> <dir holding results-*/ as downloaded> <out dir>
set -uo pipefail
GODOT=$1
ALL=$(cd "$2" && pwd)
OUT=$3
mkdir -p "$OUT"
OUT=$(cd "$OUT" && pwd)
HERE=$(cd "$(dirname "$0")/.." && pwd)

pair() { # label dirA dirB
    if [ ! -f "$2/01-L0-continent.png" ] || [ ! -f "$3/01-L0-continent.png" ]; then
        echo "| $1 | not available | | | |" >> "$OUT/summary.md"
        return
    fi
    "$GODOT" --headless --no-header --path "$HERE/godot" -s res://tools/compare_frames.gd -- \
        "$2" "$3" "$OUT/$1.json" > "$OUT/$1.txt" 2>&1
    python3 - "$OUT/$1.json" "$1" >> "$OUT/summary.md" <<'PY'
import json, sys
r = json.load(open(sys.argv[1]))
frames = [f for f in r["frames"] if f.get("comparable")]
if not frames:
    print(f"| {sys.argv[2]} | sizes differ | | | |")
else:
    print("| %s | %d of %d | %.3f %% | %.3f %% | %d |" % (
        sys.argv[2], r["identical"], r["compared"],
        100 * max(f["differingShare"] for f in frames),
        100 * max(f["over8Share"] for f in frames),
        max(f["maxDiff"] for f in frames)))
PY
}

{
    echo "### Scenario frames compared (14 frames, 1920x1080)"
    echo
    echo "| Pair | Identical frames | Worst frame: pixels that differ | Worst frame: pixels off by more than 8/255 | Largest channel difference |"
    echo "|---|---|---|---|---|"
} > "$OUT/summary.md"

pair linux-editor-run1-vs-run2 "$ALL/results-linux-editor/frames-1" "$ALL/results-linux-editor/frames-2"
for os in linux macos macos-intel windows; do
    pair "$os-run1-vs-run2" "$ALL/results-$os/frames" "$ALL/results-$os/frames-2"
done
pair linux-editor-vs-linux-export "$ALL/results-linux-editor/frames-1" "$ALL/results-linux/frames"
pair linux-vs-macos "$ALL/results-linux/frames" "$ALL/results-macos/frames"
pair linux-vs-macos-intel "$ALL/results-linux/frames" "$ALL/results-macos-intel/frames"
pair linux-vs-windows "$ALL/results-linux/frames" "$ALL/results-windows/frames"
pair macos-vs-macos-intel "$ALL/results-macos/frames" "$ALL/results-macos-intel/frames"
pair macos-vs-windows "$ALL/results-macos/frames" "$ALL/results-windows/frames"
if [ -d "$HERE/frames/local-macos-metal" ]; then
    pair local-macos-metal-vs-linux "$HERE/frames/local-macos-metal" "$ALL/results-linux/frames"
    pair local-macos-metal-vs-macos "$HERE/frames/local-macos-metal" "$ALL/results-macos/frames"
    pair local-macos-metal-vs-windows "$HERE/frames/local-macos-metal" "$ALL/results-windows/frames"
fi

{
    echo
    echo "### Renderer per machine"
    echo
    echo "| Set | Variant | Driver / method | Adapter | Seconds to world on screen |"
    echo "|---|---|---|---|---|"
    for d in results-linux-editor/frames-1 results-linux/frames results-macos/frames results-macos-intel/frames results-windows/frames; do
        python3 - "$ALL/$d/result.json" "$d" <<'PY'
import json, sys
try:
    r = json.load(open(sys.argv[1]))
    c = r.get("client", {})
    print("| %s | `%s` | %s / %s | %s | %s |" % (sys.argv[2], r.get("variant", ""), c.get("renderingDriver"),
          c.get("renderingMethod"), c.get("adapter"), r.get("wallSecondsToReady")))
except OSError:
    print(f"| {sys.argv[2]} | no result | | | |")
PY
    done
} >> "$OUT/summary.md"
cat "$OUT/summary.md"
