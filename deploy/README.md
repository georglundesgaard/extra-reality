# Deploying Extra Reality

A single `docker compose` stack: `db` (Postgres), `game` (the Ktor server, which also hosts the
built client at `/`), and an optional `caddy` reverse proxy for real TLS deploys.

All commands below assume you're at the repo root; pass `-f deploy/docker-compose.yml`
explicitly, or `cd deploy` first and drop it.

## First boot

```bash
# 1. Start the database and wait for it to become healthy.
docker compose -f deploy/docker-compose.yml up -d db

# 2. Generate the world (refuses if one already exists — see Tuning changes below).
docker compose -f deploy/docker-compose.yml run --rm game genworld

# 3. Create one account per player. Run once per player, while `game` isn't serving yet
#    (create-account writes straight to the database — see the note it prints).
docker compose -f deploy/docker-compose.yml run --rm game create-account georg s3cret "Georg"
docker compose -f deploy/docker-compose.yml run --rm game create-account alice s3cret "Alice"

# 4. Bring the server up for real.
docker compose -f deploy/docker-compose.yml up -d game
```

At this point the game is reachable at `http://<host>:8080/`. For a real deploy, also start
Caddy in front of it (see **Production TLS** below) instead of exposing 8080 to the internet
directly.

## Player onboarding

Give each player their username/password from step 3 above and the URL. They log in at `/` —
the client is served from the same origin as the API, so there's nothing else to configure.
To add a player after first boot, just run `create-account` again (server can be running; the
new account won't show up in a `serve` process until it restarts — see the tuning-change
procedure below, which is the same "edit something, restart game" shape).

## Backup

Everything lives in the `db` service's Postgres. The world grid itself is also persisted (as a
binary snapshot per tick) inside Postgres — there's no separate volume to back up for it.

```bash
# One-off logical dump to a local file. Uses the db container's own POSTGRES_USER/POSTGRES_DB
# env vars (set from docker-compose.yml's ${POSTGRES_USER:-er}/${POSTGRES_DB:-er}) rather than
# hardcoding "er", so this keeps working if you ever change those in deploy/.env.
docker compose -f deploy/docker-compose.yml exec -T db \
  sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB"' > backup-$(date +%F).sql

# Restore into a fresh db volume:
cat backup-2026-08-19.sql | docker compose -f deploy/docker-compose.yml exec -T db \
  sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"'
```

The `db-data` named volume (`docker volume ls | grep db-data`) is the durable state; the
`pg_dump` above is the portable/off-host copy. `docker compose down` alone leaves the volume
intact; only `docker compose down -v` (or `docker volume rm`) destroys it — see **Teardown**.

## Tuning-change procedure

Tuning (`ER_TICK_MINUTES`, `ER_WORLD_*`, and the `er.tuning.*` combat/economy knobs — set via
`docker-compose.yml`'s `environment:` block, or a `.env` file next to it for the `${VAR:-default}`
substitutions) is read once at process start. To change it:

```bash
# edit deploy/docker-compose.yml (or .env), then:
docker compose -f deploy/docker-compose.yml up -d game
```

`up -d` recreates just the `game` container with the new environment; `db` (and the world state
inside it) is untouched. This is safe for tick cadence, world-generation defaults (which only
take effect on the *next* `genworld`, not retroactively), and combat/economy tuning — none of it
touches the persisted world.

Note `ER_WORLD_SEED`/`ER_WORLD_WIDTH`/`ER_WORLD_HEIGHT` only matter to `genworld`, which refuses
to run if a world already exists — regenerating a live world means dropping the `ticks` table (or
the whole `db-data` volume) first, which discards all empires. Everything else (tick minutes,
`er.tuning.*`) applies live on the next `game` restart with no data loss.

A **map-generation change** (new terrain rules, cities, rivers) reaches a running world only
through a regenerate: `POST /admin/world/regenerate` with the current seed as `confirm` and a new
seed — same accounts, fresh map. Dev is regenerated at every Living Map round close (#649, #656);
production regenerates on Georg's word, and **before** a round that changes movement rules is
promoted (a pre-round capital on a hex that becomes impassable could never be besieged).

## Seeding test accounts (dev + PR previews only)

`ER_SEED_TEST_USERS` makes `serve` create playtest accounts at startup if they are missing, so a
freshly deployed dev or PR-preview environment is immediately loggable-into without running the
`create-account` CLI against a stopped server. Format — comma-separated
`username:password:EmpireName` triples:

```
ER_SEED_TEST_USERS=georg:seedpw-1:Georg,opponent:seedpw-2222:Opponent
```

Behaviour is idempotent, so it is safe on every restart:

| State at startup | What happens |
|---|---|
| username missing | account created, empire spawned and linked |
| username exists, empire alive | skipped; password and empire untouched |
| username exists, empire eliminated | fresh empire spawned and re-linked (same account, same password) |

All seeded users share **one** synthetic tick, and it is only written when something actually
changed — a restart that finds everything in place does not advance the world. A seeding failure
(e.g. no room left to place an empire) logs and continues; it never stops the server booting.

**Never set this in production.** It is empty by default in `application.conf` and in
`docker-compose.yml`, so production is unaffected unless someone explicitly sets it — and the
value contains plaintext passwords for accounts that anyone who reads the config can then log
into. Two empires also make a more useful playtest world than one, which is why the dev
environment sets both entries above rather than just `georg`.

**Railway:** set `ER_SEED_TEST_USERS` to the value above as a **shared variable on the dev
environment and on PR-preview environments only** (Railway → project → Variables), leaving it
unset on production. This is a manual dashboard step — this repo's compose file covers local dev
only, and Railway environments are not configured from it.

## Production on Railway (round-6; re-homed 2026-08-31)

Production is a second ENVIRONMENT ("production") inside the one Railway project
("Extra Reality"), declared in the same [`.railway/railway.ts`](../.railway/railway.ts) as dev
and selected by `XR_IAC_ENV`. (Round-6 originally shipped it as a separate project; Georg's
2026-08-31 ruling merged it back: Railway environments have independent service sets and
`railway config plan/apply` scopes to the linked environment — verified before the merge — so
the separate project bought isolation the environment boundary already provides. The one
discipline that ruling keeps: the production environment is created CLEAN — never
`railway environment new production --duplicate dev`, which would copy `ER_SEED_TEST_USERS`'s
plaintext credentials in.)

- `XR_IAC_ENV` is **required** — an unset value makes the config throw instead of guessing
  which environment a plan/apply targets. That inversion is deliberate (production spec): the
  old dashboard gate defaulted toward "probably dev", and a guess is what an apply destroys
  things with. It must match the LINKED environment — the plan header prints both project and
  environment; read them before every apply.
- The production game service deploys from the **`production` branch** — releasing means
  fast-forwarding that branch, never pushing `main` — with the same `watchPatterns`,
  `/healthz` as the healthcheck, literal `ER_ENV=production` + `ER_COOKIE_SECURE=true`
  (the server's boot preflight refuses to start without them being truthful), and
  `preserve()` skeletons for the operator-set secrets (`ER_DB_*`, `ER_SESSION_SECRET`,
  `ER_ADMIN_TOKEN`, `ER_VAPID_*`).
- **No dashboard, no `ER_SEED_TEST_USERS`** in production — ever.

Every plan/apply is Georg's step, from a checkout linked to the right environment
(`railway environment link dev` / `railway environment link production`):

```bash
# Dev (must be a no-op unless dev config changed):
XR_IAC_ENV=dev railway config plan

# Production (first apply creates the environment's resources; secrets are set in the
# dashboard beforehand or preserved from a manual first pass):
XR_IAC_ENV=production railway config plan
XR_IAC_ENV=production railway config apply
```

## Promoting main to production

Georg's step, and the only way production moves: the `production` branch is fast-forwarded to a
`main` sha, never pushed from `main` itself.

```bash
# 1. Write the release note FIRST, so it ships with the release it describes.
#    tools/release-notes/draft.mjs prints the PRs merged since the last prod-* tag as a starting
#    point — every line still has to be rewritten in player voice before it is worth reading.
node tools/release-notes/draft.mjs > client/release-notes/$(date +%F).md
$EDITOR client/release-notes/$(date +%F).md
# The client gate parses every note in that directory, so a malformed one fails here, not in
# front of a player:
(cd client && npx vitest run test/releaseNotes.test.ts)

# 2. Merge the note to main (PR like anything else), then promote that sha.
git push origin <sha>:production
git tag -a prod-$(date +%F) <sha> -m "Production release $(date +%F)"
git push origin prod-$(date +%F)
```

The note's file name is the tag's date suffix: `client/release-notes/2026-09-08.md` ships under
`prod-2026-09-08`. Players read it in the game's **News** tab, and the ☰ badge tells them a
release has landed since they last looked (issue #627).

**The production version label is the newest release note's date** (issue #636), so the note for a
promotion has to be on `main` before the branch is pushed — which is the order above anyway. The
running version shows in the login card's credits line and at the foot of the Legend tab, and
`GET /healthz` carries `build: {commit, branch, environment}` for the watchdog and for curl.

Dev deploys `main`, so a note is visible on dev before production ships it. That is fine — dev is
disposable, and it is where the note gets looked at before it is real.

## Agent-orchestration dashboard (dev environment only)

`tools/dashboard/` is a small dependency-free Node (≥22) service showing what each agent role
would do right now, what is waiting on Georg, and where every task stands — derived from GitHub
per `docs/superpowers/agent-protocol.md` rather than from raw labels. It is deliberately NOT part
of the Ktor game server: the game process stays a game process, and a dashboard bug or a GitHub
outage cannot take the game down.

Run it locally:

```bash
GITHUB_TOKEN=$(gh auth token) node tools/dashboard/server.js
# then open http://localhost:8081
```

| env var | default | meaning |
|---|---|---|
| `GITHUB_TOKEN` | — (**required**) | read-only token; `gh auth token` works locally |
| `XR_REPO` | `georglundesgaard/extra-reality` | repository to watch |
| `XR_POLL_SECONDS` | `60` | GitHub poll interval |
| `PORT` | `8081` | listen port (Railway sets this) |
| `DASHBOARD_PASSWORD` | unset | when set, everything is behind HTTP basic auth |

Poll cost is `2 + (open PRs)` requests per cycle — a few hundred per hour at the default
cadence, comfortably inside GitHub's 5000/h limit. A failed poll never crashes the server and
never blanks the page: the last good state keeps rendering under a "stale since …" banner.

Tests: `cd tools/dashboard && node --test`. `tools/` sits outside both the Gradle and the client
builds, so the repo's normal gates do not cover it. The production watchdog under
`tools/watchdog` is tested the same way (`cd tools/watchdog && node --test`); see
[Production watchdog](#production-watchdog) below.

### Railway setup (declared in IaC; only the secret values are manual)

The `xr-dashboard` service is **declared in [`.railway/railway.ts`](../.railway/railway.ts)** —
do not create it by hand. That file is the source of truth for the service (name, GitHub source,
`tools/dashboard` root directory, `/healthz` healthcheck), and it gates the dashboard to the
**dev environment only**: it is not gameplay, and its `GITHUB_TOKEN` should not multiply into
forked PR environments. Changes go through `railway config plan` (read-only preview) and
`railway config apply` (Georg's step).

The resource list in that file is **authoritative**. Anything deployed but undeclared — a
hand-created service, a variable missing from an `env` block — is proposed for **deletion** by
the next `railway config plan`, which is why hand-creation is no longer the pattern.

> **Apply only while linked to `dev`.** The dev gate reads `ctx.environment`, which arrives empty
> in CLI 5.43.1, so it falls back to `"dev"` and is inert today: an apply run against any other
> environment would still declare the dashboard there. The gate activates by itself once the CLI
> starts passing the environment.

Both of the dashboard's variables are declared as `preserve()` — which says the variable exists
without putting its value in source — so **setting the values stays manual**:

```bash
railway variable set GITHUB_TOKEN --stdin --service xr-dashboard --environment dev
# paste the token, then Ctrl-D — --stdin keeps it out of shell history
railway variable set DASHBOARD_PASSWORD=<password> --service xr-dashboard --environment dev
```

- `GITHUB_TOKEN`: a **fine-grained PAT**, read-only on Issues and Pull requests for this repo
  only. It needs no write scope; the dashboard never mutates anything.
- `DASHBOARD_PASSWORD`: optional but recommended, since the page exposes repository activity.

The dashboard is read-only by design — label toggling and merging stay in `gh`, where the audit
trail is.

## Production watchdog

`.github/workflows/production-watchdog.yml` probes production every 30 minutes and, on failure,
opens **one** issue labeled `production-alert` + `needs-human`. The point is that nobody — human
or agent — polls a healthy server: agents only diagnose once an alert exists, and the coordinator's
stuck-state survey lists open `production-alert` issues.

What it checks, all read-only (two GETs; no admin writes, no player logins, no Railway calls):

| Check | Passes when |
|---|---|
| `GET /healthz` | 200 |
| `GET /admin/status` (bearer) | 200 with `dbReachable: true` |
| Tick freshness | the tick has advanced within `ER_TICK_MINUTES + 30` minutes of the current tick's own timestamp |

The freshness rule is the server-side twin of the client's stall banner, and the check that would
have caught the dead-DB freeze (#226) from the outside. It lives in `tools/watchdog/check.mjs`
rather than in the workflow YAML so it can be unit tested (`cd tools/watchdog && node --test`)
instead of by waiting three hours for production to go quiet. State between runs is one small
JSON file in the Actions cache; a lost cache costs one seeded run, never a false alert, because
the staleness clock starts at the server's own `lastTickAt`, not at the moment the watchdog looked.

While an alert issue is open the workflow appends to it rather than opening a second one. On the
first healthy run afterwards it comments "Recovered at …" and **leaves the issue open** — closing
it is Georg's call, because "the check passes again" and "the incident is understood" are
different facts.

**Setup Georg owns:** one repo variable, `XR_BASE_URL` (the production origin the watchdog
probes — the address is deliberately not written in this repository; a run without it fails with
"XR_BASE_URL is required"), and one repo secret, `XR_PROD_ADMIN_TOKEN`, whose value is the `xr`
service's `ER_ADMIN_TOKEN`. Without the secret every run reports a failing `/admin/status` check.

```bash
gh variable set XR_BASE_URL --repo georglundesgaard/extra-reality --body https://<production-origin>
```

```bash
gh secret set XR_PROD_ADMIN_TOKEN --repo georglundesgaard/extra-reality   # paste, then Ctrl-D
```

Failure drill (worth running once after the workflow reaches `main`, to prove the alert path):

```bash
# 404 the health check on purpose, watch the alert issue appear, then close it by hand.
gh workflow run production-watchdog.yml -f health_path=/healthz-does-not-exist
gh run watch "$(gh run list --workflow=production-watchdog.yml --limit 1 --json databaseId --jq '.[0].databaseId')"
```

## Production TLS

**Before going live — work through this checklist, not just the TLS bit:**

- [ ] **Strong secrets.** Create `deploy/.env` (same directory as `docker-compose.yml`; compose
  loads it automatically, and it should never be committed) and set:
  ```
  POSTGRES_PASSWORD=<32+ random chars>
  ER_SESSION_SECRET=<32+ random chars>
  ER_COOKIE_SECURE=true
  ```
  Generate the secrets with e.g. `openssl rand -base64 32`. The compose file's built-in defaults
  (`POSTGRES_PASSWORD=er`, `ER_SESSION_SECRET=dev-only-secret-change-me-before-prod`,
  `ER_COOKIE_SECURE=false`) are for local plain-HTTP smoke testing only. `ER_SESSION_SECRET`
  especially: it's a fixed string checked into this repo, so leaving the default means anyone
  can forge a valid session cookie for any account.
- [ ] **`ER_COOKIE_SECURE=true`**, once players reach the game over HTTPS (i.e. through the
  `caddy` service's real-domain block, see below) — this governs the cookie's browser-facing
  leg, not the internal Caddy -> `game` hop, which stays plain HTTP either way. Leaving it
  `false` while players connect over HTTPS omits the cookie's `Secure` attribute, letting it
  leak over a downgraded plain-HTTP connection.
- [ ] **Stop publishing `game`'s port directly.** Comment out (or delete) the `game` service's
  `ports: ["8080:8080"]` in `docker-compose.yml` once Caddy is the intended entry point, so the
  plain-HTTP origin isn't reachable from outside the compose network.
- [ ] **Real domain in `deploy/Caddyfile`** — see below.

The `caddy` service is behind the `prod` compose profile so local smoke testing doesn't need it:

```bash
docker compose -f deploy/docker-compose.yml --profile prod up -d
```

Before that, in `deploy/Caddyfile`: comment out the `:80` block, uncomment the domain block, and
replace `your-domain.example` with your real domain (DNS must already point at this host; Caddy
handles ACME/TLS automatically once it can answer challenges on 80/443).

## Dev loop

For iterating on gameplay/tuning without rebuilding Docker images each time, run the server and
client directly, against a small fast-ticking world:

```bash
# Terminal 1 — small world, 1-minute ticks, needs a local Postgres (see server/src/main/resources/
# application.conf for ER_DB_* defaults, or point ER_DB_URL at any Postgres you have running).
ER_TICK_MINUTES=1 ER_WORLD_WIDTH=200 ER_WORLD_HEIGHT=140 ./gradlew :server:run --args=serve

# Terminal 2 — Vite dev server, proxies /auth, /world, /orders, /events to localhost:8080
# (see client/vite.config.ts).
cd client && npm run dev
```

`genworld`/`create-account` also work standalone against the same local Postgres:
`./gradlew :server:run --args="genworld"` etc.

## Troubleshooting

```bash
# Logs for one service, following:
docker compose -f deploy/docker-compose.yml logs -f game
docker compose -f deploy/docker-compose.yml logs -f db

# Is the container up / healthy?
docker compose -f deploy/docker-compose.yml ps
```

The tick scheduler logs one INFO line every time it completes a tick, shaped exactly like:
`tick 2353 completed: 2 orders consumed, 14 chunks changed, 187 ms`
(the format is pinned by a test beside the scheduler, so this quote and reality cannot drift
apart silently). A `game` container that's up but never logs a tick completion past its first
`nextTickAt` is the main health signal to watch for: check `docker compose logs game` for
exceptions in the tick pipeline, and confirm `db` is still healthy (`docker compose ps`) — a lost
database connection is the most likely cause. `GET /world/meta`'s `nextTickAt` field also tells
you, from the outside, whether the schedule looks right.

## Railway (hosted deploys)

Railway auto-deploys `main` (the `dev` environment) and a preview environment per PR; PR
environments fork from `dev` and inherit its service settings. The Railway project is defined
as Infrastructure as Code in `.railway/railway.ts` (the deprecated `railway.json` was migrated
2026-08-24 — its build/healthcheck settings now live on the service itself). The root
`package.json` exists only to provide the `railway` SDK that the CLI needs to evaluate that
file. Preview changes with `railway config plan` (read-only), apply with `railway config apply`
— apply mutates the live project, so it is Georg's step, same as dashboard variable changes.

## Teardown

```bash
docker compose -f deploy/docker-compose.yml down          # stop + remove containers, keep volumes (world state safe)
docker compose -f deploy/docker-compose.yml down -v        # also destroy db-data / caddy-* volumes — irreversible, takes the world with it
```
