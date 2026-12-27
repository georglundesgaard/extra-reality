#!/usr/bin/env bash
# A throwaway PostgreSQL for the standalone check: its own data directory, TCP on 127.0.0.1
# only, role and database `er`, no password asked on the loopback address.
#
#   start_postgres.sh <port> <data dir>      stop it again:  stop_postgres.sh / pg_ctl -D <dir> stop
#
# Uses the PostgreSQL that the machine already has (the GitHub runner images carry one).
# Exit code 3: no initdb found.
set -euo pipefail
PORT=$1
DATA=$2

BIN=""
for c in "${PGBIN:-}" /usr/lib/postgresql/*/bin /opt/homebrew/opt/postgresql*/bin \
    /usr/local/opt/postgresql*/bin /opt/homebrew/bin /usr/local/bin; do
    if [ -n "$c" ] && { [ -x "$c/initdb" ] || [ -x "$c/initdb.exe" ]; }; then
        BIN=$c
    fi
done
if [ -z "$BIN" ]; then
    echo "no initdb on this machine" >&2
    exit 3
fi
echo "PostgreSQL binaries: $BIN"
"$BIN/postgres" --version

rm -rf "$DATA"
"$BIN/initdb" -D "$DATA" -U er -A trust -E UTF8 --no-sync >/dev/null
{
    echo "port = $PORT"
    echo "listen_addresses = '127.0.0.1'"
    echo "unix_socket_directories = ''"
    echo "fsync = off"
} >> "$DATA/postgresql.conf"
# No handle of ours may stay open in the server: on Windows the postmaster inherits them, and a
# caller that pipes this script's output then waits for an end-of-file that never comes.
"$BIN/pg_ctl" -D "$DATA" -l "$DATA/server.log" -w start </dev/null >"$DATA/pg_ctl.out" 2>&1 || {
    cat "$DATA/pg_ctl.out" "$DATA/server.log" 2>/dev/null
    exit 1
}
cat "$DATA/pg_ctl.out"
"$BIN/createdb" -h 127.0.0.1 -p "$PORT" -U er er
echo "$BIN" > "$DATA/.bin"
echo "PostgreSQL is up on 127.0.0.1:$PORT (database er, user er)"
