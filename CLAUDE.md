# Extra Reality (xr)

Slow-tick hex strategy game — a full war among friends. Kotlin sim +
Ktor server (Postgres), TypeScript/PixiJS client. The world advances on
a fixed tick (`ER_TICK_MINUTES`); players queue orders between ticks.

**Fresh clones only.** This repository started from one commit
(`b9758fa`, see `docs/HISTORY.md`). A clone of its private predecessor
must never push here or gain this repository as a remote — that would
publish history that was deliberately left out.

## Layout

- `sim/` — pure world simulation (tick pipeline, terrain, orders)
- `server/` — Ktor API/WS + persistence (Testcontainers for tests)
- `client/` — **frozen** legacy web client (Vite + PixiJS, Vitest + jsdom tests): the
  behavioural reference until the rewrite's client replaces it. Change it only
  where an approved design or plan names the change
- `deploy/` — Dockerfile + compose; nothing is hosted while the rewrite is planned
  (Railway is switched off)
- `docs/superpowers/` — specs, implementation plans, and the agent workflow docs

## Commands

- Client gate (when `client/` is touched; CI runs it on every PR regardless): `cd client && npx vitest run && npx tsc --noEmit && npx vite build`
- Server/sim tests: `./gradlew :server:test :sim:test` (Docker required; Colima needs `TESTCONTAINERS_RYUK_DISABLED=true`, already set in the build)
- Local dev stack recipe: `deploy/README.md` → "Dev loop"
- CI (`.github/workflows/ci.yml`) runs both gates on every PR and on `main`. Both jobs are required on `main`: nothing merges, and nothing can be pushed there directly, without them — documents go through a PR too
- Mutation testing (diagnostic, not a gate, on demand): `./gradlew :sim:pitest` and `cd client && npm run mutate` — see README's "Mutation testing"

## How this repo is developed

Work happens in feedback rounds driven by multiple Claude Code agents in
separate clones (`playground/xr/clones/xr-agent-N`), coordinating ONLY
through GitHub:

1. Brainstorm → spec (`docs/superpowers/specs/`) → plan
   (`docs/superpowers/plans/`) → GitHub epic + task issues (label `task`,
   one milestone per round, "Blocked by #N" chains).
2. An **implementer** agent picks the next unblocked task issue, works
   TDD (failing test first), and opens stacked PRs
   (`r<round>-task-<n>-<slug>`, "Task N: title", body "Closes #<issue>").
3. A **reviewer** agent posts verdicts as PR comments
   ("Verdict: Approve/Changes requested" with the head sha) and sets
   `approved`/`changes-requested`/`needs-human` labels.
4. A **coordinator** agent merges approved-at-head PRs in stack order
   (retarget → merge WITHOUT `--delete-branch` → delete branches only
   after the whole stack). `needs-human` blocks merging until Georg
   removes it.
5. A **playtester** agent plays the dev world (Playwright, seeded
   users) and files `feedback`-labeled session reports and bug issues —
   never `task`-labeled; Georg triages them into rounds.

**Read `docs/superpowers/agent-protocol.md` before acting in any of these
roles** — it is the source of truth for picking work, labels, and merge
eligibility. Ready-made `/loop` prompts per role:
`docs/superpowers/agent-prompts.md`.

**Starting a role:** type `/agent-loop <role>` (or say "run agent loop:
<role>") in that clone's session — the `agent-loop` project skill loads
the role's canonical prompt and cadence and starts the loop.
A round can also be run from one session with the roles as sub-agents —
see the protocol's "Running a round with sub-agents".

Conventions: TDD everywhere; UI changes get a screenshot pass (green
tests have missed visible bugs before) whose frames are pushed to
`georglundesgaard/extra-reality-screenshots` (`pr-<n>/` or `playtest-<issue>/`)
and linked from the PR/report body; role-loop sessions commit and
push as their role identity (`xr-<role> (Claude)` /
`xr-<role>@alias.lundesgaard.no`, push via the `git@github-xr-<role>:`
SSH alias — all bound automatically by `/agent-loop`); everything else
pushes via the `git@github-georglundesgaard:` SSH alias; commits end
with the `Co-Authored-By: Claude …` + `Claude-Session: …` trailers used
throughout `git log`.

Two behaviors that look similar but aren't: when Georg asks to run or
see the app, start the stack and hand him a run recipe (URL, seeded
login, what to look for) — don't drive a browser on his behalf. The
Playwright screenshot pass for UI-task PRs is the opposite case and
stays mandatory. And if a push fails on auth/passphrase, stop and hand
Georg the exact command rather than inventing workarounds.
