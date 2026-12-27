#!/bin/sh
# Phase 1 client spike — wrapper around docker compose for the spike's own local stack.
# Project name er-spike, ports 28100 (1,008,000-hex world), 28101 (Postgres), 28102
# (175,000-hex world), all bound to the loopback address. deploy/ is used unchanged.
#
#   spike/stack/stack.sh up      first boot: database, image, both worlds, both servers
#   spike/stack/stack.sh down    stop and remove containers AND this project's own volume
#   spike/stack/stack.sh <any other docker compose arguments>
set -eu
root=$(cd "$(dirname "$0")/../.." && pwd)
compose() {
  docker compose -p er-spike -f "$root/deploy/docker-compose.yml" \
    -f "$root/spike/stack/compose.spike.yml" "$@"
}
case "${1:-}" in
  up)
    compose up -d db
    # Wait until Postgres accepts connections, then make the second world's database.
    i=0
    until compose exec -T db pg_isready -U er -d er >/dev/null 2>&1; do
      i=$((i + 1)); [ "$i" -gt 60 ] && { echo "db did not come up" >&2; exit 1; }
      sleep 1
    done
    compose exec -T db psql -U er -d er -tAc "select 1 from pg_database where datname='er175'" \
      | grep -q 1 || compose exec -T db createdb -U er er175
    compose build game game175
    # genworld refuses when a world exists, so a second `up` is harmless.
    compose run --rm game genworld || true
    compose run --rm game175 genworld || true
    compose up -d game game175
    ;;
  down)
    # -v removes only volumes of the er-spike project (er-spike_db-data and friends).
    compose down -v
    ;;
  *)
    compose "$@"
    ;;
esac
