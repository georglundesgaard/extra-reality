# Extra Reality — Launch Round Design Spec (Round 6)

*2026-08-27 — approved section-by-section in brainstorming with Georg.
Builds on the production-environment spec
(`2026-08-26-production-environment-design.md`) and Georg's seven rulings
on PR #175; where the two differ, this spec and the rulings win.*

## Motivation

Every capability the V1 criterion needs now exists except the place to
run it and the people in it. This round turns "production is specced"
into "friends are playing": the boot-time guard, the admin surface,
self-service passwords, web-push notifications for offline players, the
production project itself, and Georg's launch checklist.

## Decisions

| Question | Decision |
|---|---|
| Base | The production spec's task breakdown, minus pause (dropped by ruling), minus #235/#236 (already independent backlog tasks) |
| Deletion semantics | Soft-delete (ruling 2): account disabled, empire plays on under no control |
| Tick numbering across resets | Monotonic (ruling 1b) |
| Production deploys | From a **`production` branch**; promotion = `git push origin <sha>:production` + annotated `prod-YYYY-MM-DD` tag; Georg's act (ruling 6) |
| Onboarding | Admin-created accounts with temp passwords + **self-service password change**; no email/reset machinery |
| Notifications | **Web Push** (VAPID, no third party); high-signal events only; one push per account per tick; iOS = installed-PWA caveat, documented in-app |
| Launch world | **500×350 (~175k hexes)**; the 1M-hex vision stays Epic 7 |
| Human steps | One checklist issue assigned to Georg — the human lane is its tracker |

## 1. `ER_ENV` + production preflight (spec Part 4, verbatim)

`ER_ENV` (default `dev`). With `ER_ENV=production`, boot **fails fatally**
when: `ER_SEED_TEST_USERS` is non-empty; `ER_SESSION_SECRET` equals the
checked-in default; or `ER_COOKIE_SECURE=false`. Refusal, not warning.
Tests: each refusal, and that `dev` boots unchanged.

## 2. Admin scaffolding

`ER_ADMIN_TOKEN` (bearer). **Fail-closed:** unset token ⇒ `/admin/*` is
not mounted at all. `GET /admin/status` (tick, next tick at, account
count, DB reachable). The **admin queue**: mutations enqueue a lambda the
scheduler drains on its single thread, triggered **on enqueue** (not just
boundaries — a 180-minute wait is not an admin experience), with the
invariant *never concurrently with a tick*. Every admin call audit-logged
(who=token-hash prefix, what, when, outcome). No destructive ops in this
task.

## 3. Account admin

Per the spec's endpoint table: `GET/POST /admin/accounts`,
`PATCH /admin/accounts/{username}` (password, empire rename),
`DELETE` = **soft-delete**: `accounts.disabled` flag; login refused, and
existing sessions die in effect because the auth path consults the flag
on every authed request (signed cookies cannot be revoked directly); the
empire remains on the map under no control (decays naturally). Un-delete = `PATCH {disabled: false}`. `POST` is the
`create-account` CLI's logic live, through the admin queue (spawn touches
the world).

## 4. World restart / regenerate

`POST /admin/world/restart` (same map, empires re-spawned to starting
state) and `/admin/world/regenerate` (new map from a given seed). Both:
destructive-confirmation body (`{"confirm": "<current world seed>"}`),
pending-`orders` wiped, run through the admin queue, and **tick numbering
continues monotonically** (ruling 1b) so every client cache key stays
valid. Precondition stated in the response contract: refuse unless the
caller passes `{"backupTaken": true}` — the server cannot verify a
backup, but it can refuse to pretend one wasn't needed.

## 5. Self-service password

`POST /auth/password` (session-authed): `{current, new}` — verify
`current` against the hash, reject weak/empty `new` (min 8 chars), update
hash, keep the session. `Accounts` gains `updatePassword`. Client: a
"Change password" form in the Empire tab (current + new + confirm,
inline success/error). Invite flow becomes: admin-create with temp
password → friend logs in → changes it. Forgotten password = admin
`PATCH`, no reset-by-email machinery.

## 6. Web push — server

- Table `push_subscriptions(account_id, endpoint UNIQUE, p256dh, auth,
  created_at)`; `POST /push/subscription` (authed, upsert) and
  `DELETE /push/subscription` (by endpoint).
- VAPID keys from env: `ER_VAPID_PUBLIC_KEY`, `ER_VAPID_PRIVATE_KEY`,
  `ER_VAPID_SUBJECT` (mailto:). Unset ⇒ push disabled, everything else
  unaffected (dev default).
- Sender, hooked after the tick broadcast: per empire whose report
  carries **high-signal events** — own force with a `battle` or
  `force_destroyed` event, `territory_exchange` with `lostToThem > 0`,
  any `empire_eliminated` — compose **one** notification per account per
  tick, reusing tick-story vocabulary ("Tick 2410: Army 2 in battle
  (−12); you lost 210 hexes to Redmark"). Standard Java web-push library
  (BouncyCastle). `404`/`410` responses prune the subscription. Send
  failures never fail the tick.
- The public key is exposed via `/world/meta` (`vapidPublicKey`,
  nullable) so the client needs no config.

## 7. Web push — client

Service worker (`push` → `showNotification`, click → focus or open the
game); "Notify me about attacks" toggle in the Empire tab — permission
requested on that gesture, never on load; subscribe/unsubscribe against
the endpoints; toggle hidden when `vapidPublicKey` is null. Minimal PWA
manifest + icon (name, colors, standalone) — required for iOS, where
push reaches only installed PWAs; the Legend's How-it-works gains a line
saying exactly that ("iPhone: add to Home Screen to get notifications").
Screenshot pass for both new surfaces.

## 8. IaC — the gate fix and the production project

- Replace the inert `(ctx.environment ?? "dev")` dashboard gate with an
  explicit `XR_IAC_ENV` check per the production spec, inverting the
  failure mode (unset ⇒ refuse to plan, not guess).
- Add the production project's IaC: game service sourced from the
  **`production` branch** with the same `watchPatterns`, Postgres +
  volume, `healthcheckPath: /healthz` once #236 lands, env skeleton with
  `preserve()` for secrets, **no dashboard, no seed users**.
- Every apply is Georg's step; the PR's deliverable is the reviewed
  config plus the exact `plan`/`apply` commands.

## 9. Georg's launch checklist (assigned issue, not agent work)

Ordered, each step with its exact command: create the production Railway
project + Postgres; set env (real secrets, `ER_ENV=production`,
`ER_ADMIN_TOKEN`, no seed vars); generate VAPID keys; `genworld`
**500×350** with a chosen seed; configure managed backups (or cron
`pg_dump`) and run **one verified restore**; first promotion
(`git push origin <sha>:production` + `prod-` tag); create friend
accounts via the admin API; send invites with the temp-password +
change-it instruction; real-device check (#97 folds in here naturally).

## Testing & gates

TDD throughout. Server: Testcontainers coverage for every refusal in §1,
fail-closed mounting and the queue's never-during-a-tick invariant in §2
(a queued mutation during a running tick waits; one enqueued mid-gap
executes promptly), soft-delete semantics in §3, confirmation and
monotonic numbering in §4, password verify/reject/update in §5, and the
push sender against a fake push endpoint (compose-once-per-tick, prune on
410) in §6. Client gate + screenshot passes for §5 and §7 surfaces.
Server/sim gate on every server task.

## Out of scope

Email (fallback or reset flows); notification preferences beyond on/off;
admin UI; tick pause; scale beyond 500×350 (Epic 7); public
registration; any Future-directions epic content. #235 and #236 remain
independent backlog tasks — this round does not duplicate them, but the
checklist's healthcheck step assumes #236 has merged.
