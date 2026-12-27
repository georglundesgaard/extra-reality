#!/usr/bin/env bash
# Fetches the pinned Godot release from Godot's own release page and checks it against the
# SHA-512 sums recorded here (copied from the release's SHA512-SUMS.txt on 2026-12-27).
# Nothing is run before its checksum has matched.
#
#   fetch_godot.sh editor      -> $GODOT_HOME/godot           (Linux x86_64 editor, runs headless)
#   fetch_godot.sh templates   -> the export templates for Linux, Windows and macOS in the
#                                 place the editor looks for them
set -euo pipefail

VERSION=4.8-stable
TEMPLATE_DIR_NAME=4.8.stable
BASE="https://github.com/godotengine/godot/releases/download/$VERSION"
EDITOR_ZIP="Godot_v${VERSION}_linux.x86_64.zip"
EDITOR_SHA512=3b56f9fe8f0ea24c9af9ed820d6f7897664aef4aa0fba5fa8cfc2ed6022782bba1a7a1ca69b940e680b0e942b3e154c651db1609c9eb9c96f31f2fad8352193b
TEMPLATES_TPZ="Godot_v${VERSION}_export_templates.tpz"
TEMPLATES_SHA512=1a9f118018565249d83751c9278940b08c1c00bf5c02951a55741a122cefed497fe7178832ec3818b3887f7adab03b0e4f07b0526080325292d2a08679f7e307

GODOT_HOME=${GODOT_HOME:-$HOME/godot-$VERSION}
DL=${RUNNER_TEMP:-/tmp}/godot-download
mkdir -p "$GODOT_HOME" "$DL"

fetch() { # name sha512
    curl -fsSL --retry 3 --retry-delay 5 -o "$DL/$1" "$BASE/$1"
    echo "$2  $DL/$1" | sha512sum -c -
}

for what in "$@"; do
    case "$what" in
        editor)
            fetch "$EDITOR_ZIP" "$EDITOR_SHA512"
            unzip -q -o "$DL/$EDITOR_ZIP" -d "$GODOT_HOME"
            mv "$GODOT_HOME/Godot_v${VERSION}_linux.x86_64" "$GODOT_HOME/godot"
            chmod +x "$GODOT_HOME/godot"
            "$GODOT_HOME/godot" --headless --version
            ;;
        templates)
            fetch "$TEMPLATES_TPZ" "$TEMPLATES_SHA512"
            DEST="$HOME/.local/share/godot/export_templates/$TEMPLATE_DIR_NAME"
            mkdir -p "$DEST"
            unzip -q -o -j "$DL/$TEMPLATES_TPZ" templates/version.txt \
                templates/linux_release.x86_64 templates/linux_debug.x86_64 \
                templates/windows_release_x86_64.exe templates/windows_release_x86_64_console.exe \
                templates/windows_debug_x86_64.exe templates/windows_debug_x86_64_console.exe \
                templates/macos.zip -d "$DEST"
            cat "$DEST/version.txt"
            rm -f "$DL/$TEMPLATES_TPZ"
            ;;
        *)
            echo "unknown: $what" >&2
            exit 2
            ;;
    esac
done
