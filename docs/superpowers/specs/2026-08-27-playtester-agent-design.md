# Extra Reality — Playtester Agent Design Spec

*2026-08-27 — approved section-by-section in brainstorming with Georg.*

## Motivation

The feedback-round engine runs on play feedback, and every round so far
(1, 2, 4) waited on Georg's own play sessions to produce it. A fourth
agent role keeps that pipeline full between his sessions: it plays the
dev world with the seeded users, reports friction the way Georg's gripe
lists do, and absorbs post-deploy smoke duties so a broken `main`
surfaces within the hour instead of at the next human session.

This is the one role whose job inverts the repo's "don't drive a browser
at Georg" convention: the browser **is** its instrument. It never writes
code, never labels anything `task`, and its output is raw material for
triage — never directly implementable work.

## Decisions

| Question | Decision |
|---|---|
| World access | **Dev is disposable.** The agent plays both seeded users freely — real moves, real wars, real battles once round 5 lands. Reseeds are Georg's, flagged via `needs-human`. |
| Reporting | **Session report + bug split.** One `feedback` issue per session (numbered, ranked observations); hard failures get their own immediate issue. |
| Cadence | **Tick-aware + deploy-triggered.** One `/loop 30m`: cheap poll every iteration; smoke only on a new deploy; play session only when ≥2 ticks passed since the last session. |
| Label | New `feedback` label, **never combined with `task`** — the implementer's pick filter (`--label task`) is structurally blind to it. |
| Identity | `xr-playtester@alias.lundesgaard.no` + own SSH key, bound by `/agent-loop` like the other roles (uniformity; the role itself only writes issues via `gh`). |
| Dashboard | Deliberately deferred — `feedback` issues are invisible to all lanes today, which is correct. |

## 1. The loop

`/agent-loop playtester` → `/loop 30m`. Each iteration, in order:

1. **Cheap poll** — `GET /healthz` and `GET /world/meta` on the dev
   world (address: the `XR_DEV_URL` repository variable). Record current
   tick. If neither a new
   deploy nor ≥2 new ticks since the last session: one-line "nothing to
   do", end (same idle discipline as the other loops).
2. **Smoke pass** — only when a new deploy landed since the last
   iteration's note (deploy identity = the running commit, from the
   Railway deploy status or a `/healthz`-adjacent build stamp; falling
   back to "meta changed shape/tick jumped after a merge to main").
3. **Play session** — only when ≥2 ticks have passed since the tick
   recorded in the previous session report.

State between iterations lives in the session reports themselves (last
session's tick and last-seen deploy are read from the newest `feedback`
session issue) — GitHub is the only channel, per the protocol.

## 2. Smoke pass (deploy-triggered, ~5 minutes, scripted)

For each seeded test user (logins supplied to the session, not written
here): log in,
map renders, drawer tabs open, queue one move order, confirm it echoes
in `GET /orders`, confirm the next tick consumes it (or, when the tick
is far off, that the order survives re-login). Any failure → an
**immediate bug issue** (`feedback`, severity in the title, exact repro)
filed before anything else. A broken deploy outranks observation.

## 3. Play session (Playwright, both users, one lens)

Playwright against the real client at desktop AND the session lens's
viewport. The agent actually wages the war: moves toward contact,
garrisons at the front, recruiting under treasury pressure — and once
round 5 lands, deliberate border crossings to exercise battles, reading
the tick story against what the map shows.

Each session runs under one **lens**, rotated in order and named in the
report:

1. **Fresh eyes** — act only on what the UI teaches; every place prior
   knowledge was needed is an observation.
2. **Veteran at war** — efficiency and intent: "I wanted to X and
   couldn't", pacing feel, whether the war is progressing.
3. **Mobile** — 390×844 viewport, touch flows, drawer/toolbar reach.

## 4. Reporting

- **Label:** `feedback` on everything this role files; never `task`.
  Triage into rounds is Georg's, exactly like his own gripe lists.
- **Session report** (one issue per play session): title
  `Playtest <date> — <lens> lens (ticks A–B)`; body = lens, world state
  summary, numbered observations **ranked by how much each hurt**, each
  with exact repro (user, location as hex/screen description, steps).
- **Bug issues:** reproducible hard failures (smoke regression, crash,
  unplayable flow) filed separately and immediately, referenced from the
  session report if one is open.
- **Honesty rules** (the PR #151 lesson, made standing): no screenshot
  claims — an agent session cannot attach images, so repro must stand on
  text; every number traced to `meta`/report data, never estimated;
  "nothing hurt this session" is a legitimate one-line report, not a
  failure to produce content.

## 5. World stewardship

Sessions end with a world-health check. A dead world (all but one empire
eliminated) or a documented stalemate (same fronts across 3+ session
reports) → one `feedback` + `needs-human` issue proposing a reseed with
the evidence. The reseed itself is Georg's (deploy surface, per the
protocol's standing rule).

## 6. Harness integration

- `agent-protocol.md` gains a **§playtester** section: duties, the
  `feedback`-never-`task` rule, the report formats, the honesty rules,
  and the boundary list (writes issues only — never code, labels beyond
  its own, reviews, or merges).
- `agent-prompts.md` gains the playtester block (`/loop 30m`, pointer
  semantics identical to the other roles).
- The `agent-loop` skill's role list grows to four; identity binding is
  unchanged (`xr-playtester@alias.lundesgaard.no`, own key). Georg
  creates the email alias and adds the public key; the role works
  degraded without them (it pushes nothing), so a missing key downgrades
  to a warning for this role rather than a refusal to start.
- Dashboard: no change now; a playtest panel is a later task if triage
  volume warrants it.

## Out of scope

Production play (no production exists — #126); screenshot capture or
upload in reports; auto-triage of feedback into rounds; load/perf
testing; any sim/server/client code changes; playing against or
alongside real human players.
