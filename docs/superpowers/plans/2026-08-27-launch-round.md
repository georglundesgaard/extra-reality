# Launch Round Implementation Plan (Round 6)

> **For agentic workers:** this round runs through the GitHub agent
> workflow, not through an in-session executor. Follow
> `docs/superpowers/agent-protocol.md`: claim the issue, work the task
> below TDD, open a PR, wait for a reviewer verdict. Steps use checkbox
> (`- [ ]`) syntax for tracking.

**Goal:** Friends can actually play: production refuses unsafe boots, an
admin API manages accounts and the world without restarts, players change
their own passwords, offline players get pushed when attacked, and the
production project deploys from a `production` branch.

**Architecture:** Server-heavy. A boot preflight keyed on `ER_ENV`; an
`/admin` surface whose world mutations serialize against ticks via a
shared mutex (the spec's drain-on-enqueue queue, implemented as
suspend-on-lock — same invariant, prompt execution, less machinery — the
deviation is named here deliberately); bcrypt stays the only password
machinery; Web Push via VAPID with subscriptions in Postgres and the
sender hooked after the tick broadcast. Client gets two small surfaces
(password form, notify toggle) plus a service worker and PWA manifest.
IaC gains the explicit `XR_IAC_ENV` gate and the production project
definition. Tasks 1–7 stack (shared `Config.kt`/`App.kt`/`Main.kt`);
task 8 (IaC only) bases on `main`; task 9 is Georg's checklist.

**Tech Stack:** Kotlin + Ktor 3.3.3, Postgres (Flyway migrations,
Testcontainers), bcrypt (`at.favre.lib`), Java web-push
(`nl.martijndwars:web-push` + BouncyCastle), TypeScript/PixiJS client
(Vitest + jsdom), Railway IaC (`railway/iac` TS).

**Spec:** `docs/superpowers/specs/2026-08-27-launch-round-design.md` —
read it AND the production spec it builds on
(`2026-08-26-production-environment-design.md`) before any task.

## Global Constraints

- TDD: failing test first, watched failing for the stated reason.
- Server/sim gate after every server change:
  `./gradlew :server:test :sim:test` (Docker required). Client gate after
  every client change:
  `cd client && npx vitest run && npx tsc --noEmit && npx vite build`.
- Screenshot passes (frames to `xr-screenshots` via the contents API,
  linked from the PR) for tasks 5 and 7's client surfaces.
- New env keys follow the existing HOCON pattern: declared in
  `application.conf` as `er.<area>.<name>` with a `${?ER_...}` override,
  read in `Config.kt`'s `loadConfig`, defaulted so **dev boots unchanged
  with nothing new set**.
- Admin/world mutations must hold the world mutex (Task 2's invariant) —
  no direct `WorldHolder` writes anywhere else, ever.
- Branches: `r6-task-<n>-<slug>`; tasks 1–7 stacked (each on the
  previous), task 8 based on `main`. PR bodies carry "Blocked by" +
  "Closes #<issue>".
- Commits end with the repo's standard trailers.

## File structure

| File | Task | Responsibility |
|---|---|---|
| `server/.../Config.kt`, `resources/application.conf` | 1,2,6 | `ER_ENV`, `ER_ADMIN_TOKEN`, VAPID keys |
| `server/.../Preflight.kt` | 1 | **Create** — production refusals |
| `server/.../Main.kt` | 1,2 | Preflight call; mutex wiring |
| `server/.../TickScheduler.kt` | 2,6 | Mutex around ticks; push-sender hook |
| `server/.../AdminRoutes.kt` | 2,3,4 | **Create** — status, accounts, world ops |
| `server/.../Accounts.kt` | 3,5 | list/patch/soft-delete; `updatePassword` |
| `server/.../AuthRoutes.kt` | 5 | `POST /auth/password`; disabled-check on verify |
| `server/.../PushSubscriptions.kt`, `Push.kt` | 6 | **Create** — repo + VAPID sender |
| `server/.../WorldRoutes.kt` | 6 | meta gains `vapidPublicKey` |
| `resources/db/migration/V3__accounts_disabled.sql` | 3 | `disabled` flag |
| `resources/db/migration/V4__push_subscriptions.sql` | 6 | subscriptions table |
| `server/build.gradle.kts` | 6 | web-push + BouncyCastle artifacts (via `ktorVersion`-style pinning) |
| `client/src/ui/panel.ts`, `client/src/net.ts`, `styles.css` | 5,7 | password form; notify toggle; `vapidPublicKey` on `Meta` |
| `client/public/sw.js`, `client/public/manifest.webmanifest`, icon | 7 | **Create** — push SW + PWA shell |
| `client/index.html`, `client/src/main.ts` | 7 | manifest link; SW registration |
| `client/src/ui/legend.ts` | 7 | iOS add-to-home-screen line |
| `.railway/railway.ts` | 8 | `XR_IAC_ENV` gate; production project config |

---

### Task 1: `ER_ENV` + production preflight

**Files:** Create `server/.../Preflight.kt` + `PreflightTest.kt`; modify
`Config.kt` (+`env: String` from `er.env`, default `"dev"`),
`application.conf`, `Main.kt` (`runServe` calls preflight first).

**Interfaces — produces:** `AppConfig.env: String`;
`fun preflight(cfg: AppConfig)` throwing `IllegalStateException` with an
actionable message on the first violation.

- [ ] Failing tests, one per refusal with `env = "production"`:
  non-empty `seedTestUsers`; `sessionSecret` equal to the
  `application.conf` default (read the literal from the test's own
  `ConfigFactory.load()`, don't restate it); `cookieSecure == false`.
  Plus: all three violations with `env = "dev"` boot fine (preflight
  no-ops), and a clean production config passes.
- [ ] Implement `preflight` as three guard clauses; call it at the top of
  `runServe`. Message format:
  `"ER_ENV=production refuses to boot: <what> — <how to fix>"`.
- [ ] Gates green; commit `r6-task-1-production-preflight`.

### Task 2: Admin scaffolding — token, mutex, status, audit

**Files:** Create `AdminRoutes.kt` + `AdminRoutesTest.kt`; modify
`Config.kt` (+`adminToken: String`, default `""`), `application.conf`,
`App.kt` (conditional mount), `TickScheduler.kt` + `Main.kt` (mutex).

**Interfaces — produces (tasks 3,4,6 consume):**

```kotlin
// Main/App wiring: one kotlinx.coroutines.sync.Mutex, the WORLD MUTEX,
// owned by ServerDeps and passed to both TickScheduler and adminRoutes.
// runOneTickSafely body wraps in worldMutex.withLock { ... }.
// Admin world mutations run as: worldMutex.withLock { mutate copy; publish }.
// This IS the spec's drain-on-enqueue queue: enqueue = suspend on the
// lock; drain trigger = lock release; invariant = never during a tick.
fun Route.adminRoutes(deps: ServerDeps)   // mounted ONLY if adminToken.isNotEmpty()
```

- [ ] Failing tests: `/admin/status` 401 without bearer, 401 with wrong
  token, 200 with `Authorization: Bearer <token>` returning
  `{tick, nextTickAt, accountCount, dbReachable}`; **and the fail-closed
  case: with `adminToken = ""` the route returns 404** (not mounted).
- [ ] Failing mutex tests (the round's load-bearing invariant, in
  `TickSchedulerTest` style): (a) an admin lambda submitted while a tick
  holds the mutex executes only after the tick completes — assert
  ordering via a gate latch in a slow fake pass; (b) submitted between
  ticks it executes promptly (no boundary wait); (c) the tick path still
  passes its existing tests wrapped in the lock.
- [ ] Audit log: one INFO line per admin call —
  `admin <method> <path> by token#<first-8-of-sha256> -> <status>`.
  Test via the same appender pattern #235 establishes.
- [ ] Implement; gates; commit `r6-task-2-admin-scaffolding` (stacked on
  task 1's branch).

### Task 3: Account admin — list, create, patch, soft-delete

**Files:** `AdminRoutes.kt`, `Accounts.kt`,
`V3__accounts_disabled.sql` (`ALTER TABLE accounts ADD COLUMN disabled
BOOLEAN NOT NULL DEFAULT FALSE`), tests.

**Interfaces — produces:** `Accounts.list(): List<AccountSummary>`,
`Accounts.setDisabled(username, disabled)`,
`Accounts.updatePassword(username, newPassword)` (bcrypt, cost 12 — the
existing `BCRYPT_COST`); `Accounts.verify` gains the disabled check
(returns null for disabled accounts) — **task 5's session gate rides on
this same flag via `gated`'s account lookup; pin both**.

- [ ] Failing tests: `GET /admin/accounts` lists username/empire
  id/alive/created — **never** hashes (assert absence); `POST` creates
  account + spawns empire through the world mutex (world mutated via the
  admin path, spawn visible in next `latestSnapshot`); `PATCH` password
  → old password stops verifying, new one verifies; `PATCH` empire
  rename → name changes in meta; `DELETE` → `disabled = true`, login
  refused, authed request with a pre-delete session cookie rejected;
  `PATCH {"disabled": false}` restores.
- [ ] Implement; the spawn logic reuses `runCreateAccount`'s core
  (extract the shared function rather than duplicating `Spawn` wiring).
- [ ] Gates; commit `r6-task-3-account-admin` (stacked).

### Task 4: World restart / regenerate

**Files:** `AdminRoutes.kt`, tests; possibly a small `WorldOps.kt` for
the reset/regen pure parts.

- [ ] Failing tests: both endpoints 400 without
  `{"confirm": "<current world seed>", "backupTaken": true}` (wrong
  seed, missing backupTaken, each separately); `restart` → same terrain,
  every empire back to starting state (capital-anchored blanket, starting
  army/treasury), pending `orders` wiped, **tick number continues from
  the pre-restart value + 1** (monotonic — assert it, this is ruling
  1b); `regenerate {seed}` → new terrain from that seed, empires
  re-spawned, same monotonic property; both run under the world mutex
  and persist via the normal `saveTick` path so a crash mid-op loses
  nothing (transactional).
- [ ] Implement — reuse `runGenworld`'s generation core; gates; commit
  `r6-task-4-world-ops` (stacked).

### Task 5: Self-service password

**Files:** `AuthRoutes.kt` (+`POST /auth/password`), `Accounts.kt` (from
task 3), client `panel.ts` + `net.ts` + `styles.css`, tests both sides.

- [ ] Server failing tests: authed `{current, new}` with correct current
  → 200, old stops verifying; wrong current → 403 and hash unchanged;
  `new` shorter than 8 → 422; unauthenticated → 401. Session survives
  the change (same cookie still gated-in).
- [ ] Client: `changePassword(current, new)` in `net.ts` (the
  `request()` error-detail pattern); a "Change password" details-section
  in the Empire tab — current/new/confirm fields, inline success and
  error text, jsdom tests for submit-wiring and mismatch handling.
- [ ] Gates both sides; **screenshot pass** (form idle/success/error,
  desktop + mobile); commit `r6-task-5-self-service-password` (stacked).

### Task 6: Web push — server

**Files:** Create `PushSubscriptions.kt`, `Push.kt`,
`V4__push_subscriptions.sql` (`account_id INT REFERENCES accounts,
endpoint TEXT UNIQUE, p256dh TEXT, auth TEXT, created_at`); modify
`Config.kt` (+`vapidPublicKey/PrivateKey/Subject`, defaults `""` = push
disabled), `build.gradle.kts` (web-push + BouncyCastle),
`TickScheduler.kt` (sender hook), `WorldRoutes.kt`
(`vapidPublicKey: String?` in meta), `AuthRoutes`-style
`POST/DELETE /push/subscription` in a new `PushRoutes.kt`.

**Interfaces — produces (task 7 consumes):** meta field
`vapidPublicKey` (null when unset); `POST /push/subscription`
`{endpoint, keys:{p256dh, auth}}` upsert; `DELETE` `{endpoint}`.

- [ ] Failing tests: subscribe/unsubscribe round-trip; upsert on same
  endpoint; **high-signal selection** — a pure
  `pushWorthy(events): String?` returning the one-line body ("Tick N:
  Army 2 in battle (−12); you lost 210 hexes to Redmark") for reports
  carrying own `battle`/`force_destroyed`/`lostToThem>0`/
  `empire_eliminated` events and null otherwise (fixture per event
  class, and a quiet tick → null); **one send per account per tick**
  against a recording fake sender; a 410 response prunes the
  subscription row; sender exceptions never fail the tick (existing
  tick tests stay green with the hook in place); with VAPID unset the
  hook is inert.
- [ ] Implement; the real sender behind an interface so tests inject the
  fake; hook placed after `events.broadcast` in `runOneTickSafely`.
- [ ] Gates; commit `r6-task-6-web-push-server` (stacked).

### Task 7: Web push — client + PWA shell

**Files:** Create `client/public/sw.js`, `client/public/manifest.webmanifest`,
`client/public/icon-512.png` (generate a simple hex-blanket mark);
modify `client/index.html` (manifest link, theme color), `main.ts` (SW
registration after login), `net.ts` (`vapidPublicKey` on `Meta` +
subscribe/unsubscribe calls), `panel.ts` ("Notify me about attacks"
toggle), `legend.ts` (iOS line), `styles.css`.

- [ ] Failing tests (jsdom, mock `navigator.serviceWorker`/
  `PushManager`/`Notification`): toggle hidden when `vapidPublicKey`
  null; toggle ON requests permission then subscribes and POSTs; denied
  permission → toggle reverts with inline hint; toggle OFF →
  unsubscribes + DELETEs; state restored from
  `pushManager.getSubscription()` on render.
- [ ] `sw.js`: `push` → `showNotification(title, {body, tag: "xr-tick"})`
  (tag collapses repeats), `notificationclick` → focus existing client
  or `openWindow("/")`. Keep it dependency-free and tiny; unit-test the
  pure payload-parsing helper by importing it in a vitest node test.
- [ ] Manifest: name "Extra Reality", standalone, theme/background from
  the map palette, the icon; Legend "How it works" gains: "iPhone:
  add to Home Screen to receive attack notifications."
- [ ] Client gate; **screenshot pass** (toggle states, a delivered
  notification on desktop); commit `r6-task-7-web-push-client` (stacked).

### Task 8: IaC — `XR_IAC_ENV` gate + production project

**Files:** `.railway/railway.ts`; `deploy/README.md` (production
section).

- [ ] Replace the `(ctx.environment ?? "dev") === "dev"` dashboard gate:
  read `process.env.XR_IAC_ENV`; **unset ⇒ `throw` with a message
  naming the fix** (`XR_IAC_ENV=dev railway config plan`) — refuse to
  guess, per the production spec. Dashboard declared only when
  `XR_IAC_ENV === "dev"`.
- [ ] Add the production project export (same file, selected by
  `XR_IAC_ENV === "production"`): game service from
  `github("georglundesgaard/extra-reality", { branch: "production" })` with the
  same `watchPatterns`, Postgres + volume, healthcheck `/healthz`
  (assumes #236), env skeleton `preserve()` for
  `ER_DB_*`, `ER_SESSION_SECRET`, `ER_ADMIN_TOKEN`, `ER_VAPID_*`,
  plus literal `ER_ENV=production`, `ER_COOKIE_SECURE=true` — and NO
  dashboard, NO seed users.
- [ ] PR body carries the exact `plan` output for `XR_IAC_ENV=dev`
  (must be a no-op against the live dev config) and the commands Georg
  runs for production. **No apply in this task** — reviewer verifies the
  dev plan converges; production apply is checklist step work.
- [ ] Commit `r6-task-8-iac-production` (base `main` — touches only
  `.railway/` + docs, no code collision with the stack).

### Task 9: Georg's launch checklist (assigned issue — no agent picks it)

Filed as a `task` issue **assigned to georglundesgaard** (the human-
assignee exclusion keeps agents off it; the dashboard human lane tracks
it). Ordered steps, each with its exact command, per spec §9: create
production project + Postgres; set env (real secrets, `ER_ENV=production`,
`ER_ADMIN_TOKEN`, VAPID keys via
`npx web-push generate-vapid-keys`); `XR_IAC_ENV=production railway
config plan` → `apply`; `genworld` 500×350 + chosen seed; managed
backups + **one verified restore**; first promotion
(`git push origin <sha>:production` + `prod-<date>` tag); create friend
accounts via `POST /admin/accounts`; send invites (temp password +
change-it note + iPhone add-to-home-screen note); real-device check
(#97 folds in).

---

## Self-review notes (already applied)

- The spec's drain-on-enqueue **queue is implemented as the world
  mutex** — enqueue = suspend on lock, drain = lock release. Same
  invariant (never concurrent with a tick), prompt execution, less
  machinery; named as a deliberate refinement so reviewers judge it
  against the spec's *intent*, which the spec itself states as the
  invariant.
- `Accounts.verify` gaining the disabled check in task 3 is what makes
  task 3's "pre-delete session rejected" test pass through `gated` —
  the two are pinned together deliberately.
- Task 8 deliberately ships config without applying: the reviewer can
  verify the dev plan converges to no-op, and every apply stays Georg's.
- Spec coverage: §1→T1, §2→T2, §3→T3, §4→T4, §5→T5, §6→T6, §7→T7,
  §8→T8, §9→T9; #235/#236 referenced, not duplicated.
