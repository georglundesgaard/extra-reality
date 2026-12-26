# Extra Reality — Production Environment Design Spec

*2026-08-26 — answers #126. Georg's brief: "Plan the production
environment. In production, there should be a way to add/update/delete
users and also a way to re-create or re-start the world. Maybe also
pause ticks?" Decisions that remain his are marked **[Georg]**.*

## Motivation

#126 asked a narrow question — `ER_SEED_TEST_USERS` is documented as
"dev and PR previews only, never production", but there is no production
for the rule to bind to — and Georg answered it by widening the scope:
production should exist, and it should be operable.

"Operable" is the load-bearing word. Today the game is administered by
stopping the server and running CLI subcommands against the database.
That is workable for a laptop and untenable for a hosted world that
friends are playing in: every account added means downtime, and the
world's only reset procedure is manual SQL.

## What exists today

Established by reading the server (15 Kotlin files, 2182 lines), the
deploy surface, and `.railway/railway.ts`. This section is fact, not
proposal — the design below only makes sense against it.

**Auth is one bit.** An encrypted+signed session cookie carrying
`UserSession(accountId, empireId)` (`server/src/main/kotlin/er/server/AuthRoutes.kt:27`).
The only privilege axis in the entire server is *has a session* / *does
not*, plus *has an empire* / *does not* (which only gates the order
routes). The `accounts` table is `id, username, password_hash,
empire_id, created_at` — **no role column, no admin flag**
(`server/src/main/resources/db/migration/V1__init.sql:1-7`).

**The routes are seven.** `POST /auth/login`, `POST /auth/logout`,
`GET /world/meta`, `GET /world/chunks/{cx}/{cy}`, `POST /orders`,
`GET /orders`, `WS /events` (`server/src/main/kotlin/er/server/App.kt:54-66`),
plus the static client at `/` — which lives in `Main.kt:126`, not `App.kt`,
and is mounted only `if (clientDir.exists())`. That conditionality is real:
`/` is not unconditionally occupied. There is no `/admin` anything;
`Main.kt:17` records that as a deliberate MVP omission.

**Account management is create-only.** `Accounts` exposes `create`,
`verify`, `byUsername`, `linkEmpire`
(`server/src/main/kotlin/er/server/Accounts.kt`). There is **no password
change, no delete, no list** — in the CLI or anywhere else. The one
entry point is `create-account <user> <pass> <empire>`
(`Main.kt:183-230`), which writes straight to the database and prints a
warning that a running server will not see the account until it
restarts.

**A running server reads the world once.** `bootstrapWorld()` at boot
(`Main.kt:99`), then `WorldHolder` holds it in RAM and the DB is never
re-read (`Main.kt:77-79`). Every out-of-band mutation therefore needs a
restart. This single fact is why a CLI-only admin story cannot serve a
live world.

**There is no world reset.** `genworld` refuses outright if the `ticks`
table is non-empty (`Main.kt:143-149`). The documented procedure is
`DROP TABLE ticks` or destroying the volume
(`deploy/README.md:76-79`). Note the sharp edge: **`orders` rows survive
a `ticks` drop** and would be replayed against the new world by empire
id. Accounts self-heal (a dangling `empire_id` re-spawns), orders do
not.

**There is no pause.** The scheduler is
`while (true) { delay(untilNextBoundary); runOneTickSafely() }`
(`server/src/main/kotlin/er/server/TickScheduler.kt:283-290`), started
in-process with the HTTP server, and the `Job` it returns is discarded
at `Main.kt:128`. Nothing can stop it short of killing the process.

**The seed guard is documentation, not code.** `ER_SEED_TEST_USERS`
defaults to empty in `application.conf:40` and in
`docker-compose.yml:53`, and the README says never to set it in
production — but there is **no production-detection check anywhere in
the code**. The same is true of the other two production-critical
settings: `ER_SESSION_SECRET` ships with the checked-in default
`dev-only-secret-change-me-before-prod` (`application.conf:23`), and
`ER_COOKIE_SECURE` defaults to `false`.

**Railway has no production.** The project holds `dev` plus ephemeral
per-PR environments, which **fork from `dev` and inherit its
variables** — the exact mechanism that leaked `GITHUB_TOKEN` into
`xr-pr-122` (#121).

## Part 1 — Where production lives **[Georg]**

| | Option | Assessment |
|---|---|---|
| A | A `production` **environment inside the existing Railway project** | Cheapest to set up and one IaC file. But production then sits in the same blast radius as every `railway config apply` and every PR preview, and see the two hazards below. |
| B | A **separate Railway project** (`Extra Reality Production`) | **Recommended.** Separate link target, separate variable namespace, no fork path from `dev`. Costs a second IaC file and the discipline to keep service config in step. |
| C | **Self-hosted** via `deploy/docker-compose.yml` + Caddy | Already fully documented and needs no Railway spend, but puts backups, TLS renewal, and uptime on Georg. |

Recommending **B**, on two specific hazards rather than general
principle:

1. **Forking copies variables.** The natural gesture for creating a
   production environment in the Railway UI is "fork from dev", and dev
   is precisely where `ER_SEED_TEST_USERS` is set. That would carry the
   published plaintext credentials into production silently — which is
   #126's point 3, and the concrete failure it predicted.
2. **The IaC dev-gate is inert.** `.railway/railway.ts:52` gates the
   dashboard with `(ctx.environment ?? "dev") === "dev"`, and
   `ctx.environment` arrives **empty** in CLI 5.43.1 (documented in that
   file's own comment). So the fallback fires and the condition is true
   *whatever environment you are linked to*. An apply run while linked
   to a production environment in the same project would declare
   `xr-dashboard`, and its `GITHUB_TOKEN`, into production.

Both are same-project hazards; a separate project sidesteps them by
construction. If Georg prefers **A** anyway — a defensible call for a
game among friends, where one place to look beats isolation — then
hazard 2 must be fixed first, and Part 4's boot-time guard becomes
load-bearing rather than defence-in-depth.

### Fixing the IaC gate (needed for A, worth doing regardless)

`ctx.environment` cannot be trusted until the CLI populates it. Replace
the fallback with an explicit signal the operator must pass:

```ts
// Explicit beats inferred: an unset XR_IAC_ENV means "not dev", so a
// forgotten export omits the dashboard rather than leaking it.
const iacEnv = process.env.XR_IAC_ENV ?? "";
if (iacEnv === "dev") { resources.push(service("xr-dashboard", { ... })); }
```

This inverts the failure mode. Today a mistake declares the dashboard
where it does not belong; after, a mistake omits it from dev, which
`railway config plan` shows as a proposed deletion — visible, reversible,
and not a secret leak. **Note the migration hazard:** because IaC
resource lists are authoritative, the first apply after this change with
`XR_IAC_ENV` unset would propose *deleting* the dev dashboard. Always
`railway config plan` first.

## Part 2 — The admin surface

Georg's three asks (users, world, ticks) are all "change something in a
world that is currently running". Given that a live server never
re-reads the database, a CLI cannot deliver any of them without
downtime. So: **an HTTP admin surface, in the game process.**

### Authentication **[Georg]**

| | Option | Assessment |
|---|---|---|
| B1 | `is_admin` column on `accounts`, checked from the session | Models reality if there are ever several admins. Needs a migration, a bootstrap path for the first admin, and it puts a privilege bit inside the player session — a stolen player cookie becomes an escalation target. |
| B2 | **Static bearer token** in `ER_ADMIN_TOKEN`, checked on `/admin/*` | **Recommended.** No schema change, no privilege in the player session, and it matches the truth that the operator is one person. |

Recommending **B2**, with one property that matters more than the choice
itself: **when `ER_ADMIN_TOKEN` is unset, the admin routes are not
mounted at all.** Fail-closed by default, so dev and PR previews get no
admin surface unless someone deliberately asks for one, and a
misconfigured production exposes nothing rather than exposing everything.

The token is long-lived, which is the honest cost of B2. Mitigations:
Railway variable (never committed), rotate by editing the variable and
redeploying, and every admin call logged with its operation and outcome.
If a second operator ever appears, B1 is the migration path and this
design does not block it.

### Concurrency — the part that is easy to get wrong

`runOneTick` deep-copies the world, runs the pipeline against the copy,
and only then publishes it back to `WorldHolder`
(`TickScheduler.kt:246-273`). An admin mutation applied directly to
`world.state` while a tick is in flight would be **silently discarded**
when that tick publishes its copy.

So admin mutations must not touch `WorldHolder` directly. They go on a
queue that the scheduler drains **between** ticks:

```
adminQueue: Channel<AdminCommand>   // or a synchronized ArrayDeque
scheduler loop:
  delay(until next boundary)
  drainAdminQueue()      // apply, persist, publish — same thread as ticks
  runOneTickSafely()
```

This is the "queued lambda guarded by the scheduler's single thread"
that the round-1 MVP plan already anticipated
(`docs/superpowers/plans/2026-08-18-extra-reality-mvp.md:1799`). The
admin request enqueues and awaits its result, so the caller still gets a
synchronous answer.

**Latency consequence, and it is significant:** with
`ER_TICK_MINUTES=180`, a command that waits for the next boundary could
block for up to three hours. Draining must therefore be triggered
immediately on enqueue as well — the scheduler wakes, drains, and goes
back to waiting — with the tick boundary as a backstop, not the only
opportunity. The invariant to preserve is *never concurrently with a
tick*, not *only at boundaries*.

### Proposed endpoints

All under `/admin`, all requiring the bearer token, all returning the
affected object or a typed error.

| Method | Path | Notes |
|---|---|---|
| `GET` | `/admin/accounts` | List: username, empire id, empire alive/eliminated, created_at. **Never** password hashes. |
| `POST` | `/admin/accounts` | Create account + spawn empire. The `create-account` CLI's logic, live. |
| `PATCH` | `/admin/accounts/{username}` | Change password, rename empire. |
| `DELETE` | `/admin/accounts/{username}` | See the deletion semantics question below. |
| `POST` | `/admin/world/restart` | Same map, empires reset to starting state. |
| `POST` | `/admin/world/regenerate` | New map from a given seed; all empires re-spawned. |
| `POST` | `/admin/ticks/pause` | |
| `POST` | `/admin/ticks/resume` | |
| `GET` | `/admin/status` | Tick number, paused state, next tick at, account count, DB reachable. |

**Destructive calls require confirmation in the body** — e.g.
`{"confirm": "<current world seed>"}` for `regenerate`. A bearer token
that is one `curl` away from destroying the world is not enough on its
own.

### What "delete a user" means **[Georg]**

Genuinely ambiguous, and the options differ in what happens to a live
game:

- **Delete the account, leave the empire standing** — the empire becomes
  an unplayed AI-less shell that still holds territory and armies.
- **Delete the account and eliminate the empire** — its territory
  becomes neutral. Mid-war, this changes the balance for everyone else.
- **Soft-delete (disable login, keep everything)** — reversible, and
  probably what "delete" usually means in a game among friends.

Recommending **soft-delete as `DELETE`'s behaviour**, with elimination
as an explicit separate operation, because it is the only one of the
three that cannot ruin someone's afternoon by accident. Flagging it as
Georg's call.

### What "re-start the world" means **[Georg]**

Georg wrote "re-create or re-start", which reads as two operations, and
the design above treats them as two:

- **restart** — same map and same accounts; empires wiped and re-spawned
  at starting treasury/army. "New game, same board."
- **regenerate** — new map from a new seed; everything else follows.

Both must, and today's manual procedure does not:

1. **Delete `orders` rows.** Pending orders survive a world drop and
   would be replayed against the new world by empire id. This is a live
   bug in the documented manual procedure, not just a gap in the new one.
2. **Re-link accounts, explicitly.** `ensureEmpireFor` self-heals a
   dangling `empire_id` (`Main.kt:266-273`), but its only callers are
   `runCreateAccount` (`Main.kt:198`) and the seed path (`Main.kt:336`) —
   **nothing calls it on login**. The logic exists; the wiring does not,
   so the reset operation has to invoke it deliberately for every account.
3. **Take a backup first.** The operation should `pg_dump`-equivalent
   the current state, or at minimum refuse unless a recent backup exists.
4. **Publish the new world to `WorldHolder`** so no restart is needed.
5. **Keep the tick counter monotonic across the reset** — or rotate the
   chunk cache key. This is a correctness constraint, not a preference,
   and it is the one most likely to be missed.

   Chunks are served with `Cache-Control: private, max-age=31536000,
   immutable` and an ETag of `"<tick>-<cx>-<cy>"`
   (`WorldRoutes.kt:201-206`), and the client's *only* cache-buster is the
   `?tick=N` query param (`client/src/net.ts:141-148`). The payload is not
   just terrain — `ChunkCodec.encode` writes owner and control per hex —
   so **both** `restart` and `regenerate` change chunk bytes.

   So if a reset restarts the counter at 0, every
   `/world/chunks/{cx}/{cy}?tick=0` URL is one the browser already holds,
   marked `immutable`. It will not revalidate, so the ETag never gets the
   chance to differ, and returning players see the **previous world's map
   and ownership indefinitely** — with no refresh that fixes it.

   Continuing the counter monotonically makes every URL fresh and the
   hazard disappears. The alternative, if a reset should visibly restart
   the numbering for players, is a world-generation counter in both the
   ETag and the query param. **[Georg]** — either is fine, but one of them
   must be chosen before this is built.

## Part 3 — Pausing ticks **[Georg — he marked it "maybe"]**

Worth building, and cheap once the admin queue exists. Three
requirements beyond flipping a boolean:

1. **Persist the paused state.** A paused world that silently resumes
   because Railway redeployed the container is worse than no pause at
   all. Store it in the database, read it at boot.
2. **Tell the client.** `/world/meta` advertises `nextTickAt`
   (`WorldRoutes.kt:178`) and the client counts down to it. Paused, that
   countdown becomes a lie — so `meta` needs a `paused` field and the UI
   needs to say "paused" instead of counting toward a tick that will not
   come.
3. **Decide the resume semantics.** After a pause, does the next tick
   fire immediately, or at the next absolute wall-clock boundary?
   Boundaries are currently strict multiples of `tickMinutes` from the
   epoch (`WorldRoutes.kt:113-119`). Resuming at the next boundary keeps
   that invariant and is the recommendation; firing immediately would
   permanently offset the schedule.

## Part 4 — Making the `ER_SEED_TEST_USERS` guard real

This is #126's original complaint, and with a production environment it
becomes fixable rather than merely documentable. Add an explicit
`ER_ENV` (`dev` | `preview` | `production`, default `dev`) and a
**boot-time preflight that refuses to start** when `ER_ENV=production`
and any of:

| Condition | Why it must be fatal |
|---|---|
| `ER_SEED_TEST_USERS` non-empty | Creates real accounts with published plaintext passwords. #126's whole subject. |
| `ER_SESSION_SECRET` equals the checked-in default | The default is in this repo; anyone can forge a session cookie for any account. |
| `ER_COOKIE_SECURE` is false | Session cookie leaks over a downgraded plain-HTTP connection. |
| `ER_ADMIN_TOKEN` set but shorter than 32 chars | A guessable admin token is worse than none, because it reads as protection. |

Refuse loudly at boot rather than warn: a warning in a Railway log is a
warning nobody reads. This converts three documented rules into three
enforced ones, and it is the piece that gives #126's guard the teeth its
body asked for.

## Defects found while writing this spec

Both are real, both are outside #126's scope, and neither should be
smuggled into its PR:

1. **`deploy/README.md:244` documents a health signal that does not
   exist.** It says "The tick scheduler logs a line every time it
   completes a tick (report summary — empires, notable events)" and
   describes watching for its absence as the main health signal.
   `TickScheduler` has **no success-path logging at all** — only
   `logger.warn` on unparseable orders and `logger.error` on failure.
   Anyone following the runbook would conclude a healthy server is
   broken, or miss that a broken one is.
2. **The Railway healthcheck cannot detect an unhealthy game.**
   `.railway/railway.ts:17` sets `healthcheckPath: "/"`, which is the
   **static client index**. It returns 200 with the database unreachable
   and the tick loop dead. Production needs a real `/healthz` that
   checks the DB and reports tick liveness.

Both deserve their own issues.

## Proposed task breakdown

Ordered so each step is independently shippable and reviewable.

1. **`ER_ENV` + production preflight** (Part 4). Server-only, pure
   config, fully testable. Lands the #126 guard with no infrastructure
   dependency — worth doing first even if Part 1 is still undecided.
2. **`/healthz`** with DB and tick-liveness checks, plus fixing the
   README's fictional tick logging (defects 1 and 2).
3. **Admin scaffolding**: `ER_ADMIN_TOKEN`, fail-closed mounting,
   `GET /admin/status`, the drain-on-enqueue admin queue, audit logging.
   No destructive operations yet.
4. **Account admin**: list, create, patch, delete — once Georg has
   settled the deletion semantics.
5. **Tick pause/resume**, including persistence, `/world/meta.paused`,
   and the client's paused state.
6. **World restart/regenerate**, including the `orders` cleanup and the
   backup precondition. Last, deliberately: it is the only irreversible
   one.
7. **The Railway production environment itself** — Georg's step, and the
   IaC gate fix from Part 1 lands with it.

## Open questions for Georg

1. **Part 1** — separate project (recommended), environment in the
   existing project, or self-hosted?
1b. **Tick numbering across a world reset** — monotonic (recommended, and
   free), or restart at 0 with a world-generation counter added to the
   chunk cache key? See Part 2's item 5: getting this wrong leaves every
   returning player looking at the old world permanently.
2. **`DELETE /admin/accounts/{username}`** — soft-delete (recommended),
   delete-and-eliminate, or delete-and-orphan?
3. **Pause ticks** — build it, or drop it? It was marked "maybe".
4. **Admin UI** — is `curl`/`httpie` against the admin API enough, or
   does this eventually want a page? The API is the same either way;
   this only decides whether a UI task gets queued.
5. **Backups** — production needs a schedule, not just the manual
   `pg_dump` recipe in the README. Railway's managed backups, or a cron?
