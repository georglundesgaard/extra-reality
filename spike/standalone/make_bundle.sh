#!/bin/sh
# Builds the standalone backend bundle: a jlinked Java runtime plus the server's jars.
#
#   make_bundle.sh <installDist dir> <output dir> [archive]
#
#   <installDist dir>  server/build/install/server  (from `./gradlew :server:installDist`)
#   <output dir>       created fresh; receives
#                        runtime/               the jlinked runtime (bin/java or bin/java.exe)
#                        server/lib/*.jar       the jars, unchanged
#                        server/classpath.txt   jar names, one per line, IN LAUNCH ORDER
#                        server/launcher/       StandaloneLauncher.class (stops with the client)
#                        bundle.json            main class, Java feature version, module list
#   [archive]          optional: also write <archive> (.zip or .tar.gz, chosen by suffix)
#
# Environment:
#   JAVA_HOME     the JDK whose jlink builds the runtime. jlink links for the operating system
#                 of the JDK it is given, so run this once per system, each on its own runner.
#   ER_MODULES    overrides the module list below (comma separated).
#   ER_JDEPS=1    print what jdeps computes for the jars and exit.
#
# Why classpath.txt: the distribution holds two generations of Netty (4.2 for Ktor, 4.1 behind
# the web-push client) that define the same classes. The start script lists the jars in an order
# where the right one wins; `java -cp 'lib/*'` leaves the order to the directory listing, and on
# the machine this was written on every HTTP request then failed with NoSuchMethodError. The
# order is therefore part of the bundle, read from the start script that Gradle generated.
#
# POSIX sh: runs on the Linux and macOS runners and in Git Bash on the Windows runner.
set -eu

# Found by booting, not by jdeps alone. jdeps reports
#   java.base,java.desktop,java.instrument,java.management,java.naming,java.security.jgss,
#   java.sql,jdk.jfr,jdk.unsupported
# The server boots and serves login, world, chunks and the websocket on java.base, java.sql and
# java.naming alone. Added on top of those three: jdk.unsupported (Netty falls back to heap
# buffers without it and says so), java.management (HikariCP, the PostgreSQL driver and Ktor all
# reference it) and jdk.crypto.ec (elliptic-curve TLS on Java 21; an empty module from 22 on).
# java.desktop is what jdeps adds the most weight for (about 15 MiB unpacked) and nothing on
# the boot path loaded it.
DEFAULT_MODULES="java.base,java.sql,java.naming,java.management,jdk.unsupported,jdk.crypto.ec"

if [ $# -lt 2 ]; then
    echo "usage: make_bundle.sh <installDist dir> <output dir> [archive]" >&2
    exit 2
fi
INSTALL_DIR=$1
OUT_DIR=$2
ARCHIVE=${3:-}

: "${JAVA_HOME:?JAVA_HOME must point at a JDK (jlink and jdeps live in its bin/)}"
[ -d "$INSTALL_DIR/lib" ] || { echo "no lib/ under $INSTALL_DIR" >&2; exit 2; }
[ -f "$INSTALL_DIR/bin/server" ] || { echo "no bin/server under $INSTALL_DIR" >&2; exit 2; }

MODULES=${ER_MODULES:-$DEFAULT_MODULES}
FEATURE=$("$JAVA_HOME/bin/java" -XshowSettings:properties -version 2>&1 |
    sed -n 's/^ *java\.specification\.version = //p')

if [ "${ER_JDEPS:-0}" = "1" ]; then
    # --multi-release picks the versioned classes the runtime will actually load.
    "$JAVA_HOME/bin/jdeps" --print-module-deps --ignore-missing-deps \
        --multi-release "$FEATURE" --class-path "$INSTALL_DIR/lib/*" "$INSTALL_DIR"/lib/*.jar |
        grep -v '^Warning: split package'
    exit 0
fi

rm -rf "$OUT_DIR"
mkdir -p "$OUT_DIR/server"

"$JAVA_HOME/bin/jlink" \
    --add-modules "$MODULES" \
    --strip-debug --no-header-files --no-man-pages \
    --compress zip-6 \
    --output "$OUT_DIR/runtime"

cp -R "$INSTALL_DIR/lib" "$OUT_DIR/server/lib"

# The launch order, from the line `CLASSPATH=$APP_HOME/lib/a.jar:$APP_HOME/lib/b.jar:...`.
sed -n 's/^CLASSPATH=//p' "$INSTALL_DIR/bin/server" | tr ':' '\n' | sed 's#.*/##' |
    grep . > "$OUT_DIR/server/classpath.txt"
LISTED=$(wc -l < "$OUT_DIR/server/classpath.txt" | tr -d ' ')
PRESENT=$(ls "$OUT_DIR/server/lib" | grep -c '\.jar$')
if [ "$LISTED" -eq 0 ] || [ "$LISTED" -ne "$PRESENT" ]; then
    echo "classpath.txt lists $LISTED jars, lib/ holds $PRESENT" >&2
    exit 1
fi
while IFS= read -r JAR; do
    [ -f "$OUT_DIR/server/lib/$JAR" ] || { echo "listed but missing: $JAR" >&2; exit 1; }
done < "$OUT_DIR/server/classpath.txt"

# The stdin-lifeline front (launcher/StandaloneLauncher.java): with it the backend stops by
# itself when the client that started it is gone. Compiled against the server jar, kept in its
# own directory, so the server's jars stay exactly what Gradle built.
HERE=$(cd "$(dirname "$0")" && pwd)
SERVER_JAR=$(ls "$OUT_DIR/server/lib" | grep '^server-.*\.jar$' | head -n 1)
mkdir -p "$OUT_DIR/server/launcher"
"$JAVA_HOME/bin/javac" --release "$FEATURE" -cp "$OUT_DIR/server/lib/$SERVER_JAR" \
    -d "$OUT_DIR/server/launcher" "$HERE/launcher/StandaloneLauncher.java"

# What the client needs to know to start it; the client never guesses a main class.
cat > "$OUT_DIR/bundle.json" <<EOF
{
  "main_class": "er.server.MainKt",
  "java_feature": "$FEATURE",
  "modules": "$MODULES"
}
EOF

# The runtime must be able to start before the bundle is called built.
"$OUT_DIR/runtime/bin/java" -version

if [ -n "$ARCHIVE" ]; then
    case "$ARCHIVE" in
        /* | [A-Za-z]:*) ;;
        *) ARCHIVE="$(pwd)/$ARCHIVE" ;;
    esac
    rm -f "$ARCHIVE"
    case "$ARCHIVE" in
        *.tar.gz)
            # tar keeps the executable bits; this is the form for Linux and macOS.
            tar -czf "$ARCHIVE" -C "$OUT_DIR" .
            ;;
        *.zip)
            if command -v zip >/dev/null 2>&1; then
                # -y keeps symbolic links as links (the macOS runtime has one in legal/).
                (cd "$OUT_DIR" && zip -q -r -y -9 "$ARCHIVE" .)
            else
                # Git Bash ships no zip; the Windows runner has 7z.
                (cd "$OUT_DIR" && 7z a -tzip -mx=9 -bso0 "$ARCHIVE" .)
            fi
            ;;
        *)
            echo "archive must end in .zip or .tar.gz: $ARCHIVE" >&2
            exit 2
            ;;
    esac
fi

echo "bundle: $OUT_DIR"
du -sk "$OUT_DIR/runtime" "$OUT_DIR/server/lib" "$OUT_DIR" | awk '{ printf "  %7d KiB  %s\n", $1, $2 }'
if [ -n "$ARCHIVE" ]; then
    du -k "$ARCHIVE" | awk '{ printf "  %7d KiB  %s\n", $1, $2 }'
fi
