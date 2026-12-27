# Extra Reality

[![status: paused](https://img.shields.io/badge/status-paused%20%C2%B7%20rewrite%20planned-yellow)](docs/superpowers/plans/2026-12-26-isometric-rewrite.md)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![design spec](https://img.shields.io/badge/design%20spec-2026--08--18-informational)](docs/superpowers/specs/2026-08-18-extra-reality-design.md)
[![server: Kotlin + Ktor](https://img.shields.io/badge/server-Kotlin%20%2B%20Ktor-7F52FF?logo=kotlin&logoColor=white)](https://ktor.io)
[![client: TypeScript + PixiJS](https://img.shields.io/badge/client-TypeScript%20%2B%20PixiJS-3178C6?logo=typescript&logoColor=white)](https://pixijs.com)
[![db: PostgreSQL](https://img.shields.io/badge/db-PostgreSQL-4169E1?logo=postgresql&logoColor=white)](https://www.postgresql.org)
[![deploy: Railway](https://img.shields.io/badge/deploy-Railway-0B0D0E?logo=railway&logoColor=white)](deploy/README.md)

> A persistent browser strategy world where territorial control is dragged
> behind your armies like a wool blanket.

Extra Reality is an online strategy game for a group of friends, inspired in
mood by the classic Mighty Empires campaign game — but mechanically its own
thing. The map is one continent of hundreds of thousands of hexes, so fine
they read as pixels. There are no provinces and no discrete battles:

- **The blanket.** Control flows behind your field armies as they move,
  painting the map in your color.
- **Elastic decay.** Unheld territory contracts back toward your capital and
  garrisons — empires breathe, and overextension punishes itself.
- **Pressure fronts.** Where empires meet, the locally stronger side grinds
  the frontline forward, a few hexes per tick. War is the moving of the line.
- **Attrition battles.** Forces that cross into enemy land grind against the
  defenders each tick — weaker sides die first, and losing your forces loses
  the area. Every tick, the log tells the war as a story.
- **Area is income.** Every hex you hold pays for the armies and garrisons
  that hold it.

The world advances on slow ticks, every few hours. You check in a couple of
times a day, adjust orders, and watch the fronts creep. A war takes weeks.

## Status

**Paused (December 2026).** The hosted worlds are switched off and the
production watchdog is disabled while a rewrite is planned: a desktop
client with isometric graphics, a backend for game clients, a web admin
GUI and a homepage — see the
[master plan](docs/superpowers/plans/2026-12-26-isometric-rewrite.md).
What follows describes the game as it ran from launch until then.

The production world launched on 2026-09-02: a 500×350 continent
on three-hour ticks, invite-only, deployed from the `production` branch on
Railway with a scheduled watchdog that opens a `needs-human` issue if the
tick stalls or the database goes quiet. The full loop is in play: accounts
and self-service passwords, order queueing, the tick pipeline (movement,
blanket, decay, fronts, battles, economy), live map updates over WebSocket,
web-push attack notifications, and a PixiJS map client with drawer UI,
empire panel, tick log, and legend. A separate dev world runs on Railway
from `main`, with a preview environment per PR.

Development runs in feedback rounds — play, collect feedback, spec, plan,
implement:

- [Founding design spec](docs/superpowers/specs/2026-08-18-extra-reality-design.md) →
  [MVP plan](docs/superpowers/plans/2026-08-18-extra-reality-mvp.md)
- [Feedback round 1](docs/superpowers/specs/2026-08-19-mvp-feedback-round-1-design.md) — merged
- [Feedback round 2](docs/superpowers/specs/2026-08-21-mvp-feedback-round-2-design.md) — merged
- [Round 3: post-MVP hardening](docs/superpowers/specs/2026-08-21-post-mvp-hardening-design.md) — merged
- [Round 4: state visibility](docs/superpowers/specs/2026-08-25-mvp-feedback-round-4-design.md) — merged
- [Round 5: battle resolution & tick story](docs/superpowers/specs/2026-08-25-mvp-battle-resolution-design.md) — merged
- [Round 6: launch](docs/superpowers/specs/2026-08-27-launch-round-design.md) — merged:
  [production environment](docs/superpowers/specs/2026-08-26-production-environment-design.md),
  admin surface, self-service passwords, web-push attack notifications, and
  the invite checklist
- Next: the [post-launch backlog](docs/superpowers/plans/2026-08-18-epics.md)
  (naval, fog of war, diplomacy, replays, …), triaged from playtest feedback

The rounds themselves are executed by multiple Claude Code agents
(implementer / reviewer / coordinator / playtester) coordinating purely
through GitHub issues, labels, and PRs — see
[`docs/superpowers/agent-protocol.md`](docs/superpowers/agent-protocol.md),
the [playtester design](docs/superpowers/specs/2026-08-27-playtester-agent-design.md),
and [`CLAUDE.md`](CLAUDE.md).

## Layout

| Directory | Contents |
|---|---|
| `sim/` | Pure Kotlin world simulation — deterministic tick pipeline over flat arrays |
| `server/` | Ktor API/WS server + Postgres persistence, bearer-gated `/admin` surface, CLI (`genworld`, `create-account`) |
| `client/` | Vite + PixiJS map client (TypeScript, WebGL). **Frozen:** the legacy web client, kept as the behavioural reference until the rewrite's client replaces it |
| `deploy/` | Dockerfile + compose stack, production promotion and watchdog runbooks — see [`deploy/README.md`](deploy/README.md) |
| `.railway/` | Railway infrastructure as code for the `dev` and `production` environments |
| `.github/workflows/` | CI (sim and server tests, the web client's gate) and the production watchdog (health + tick-freshness probe; manual only while nothing is hosted) |
| `tools/` | Agent-orchestration dashboard (dev only) and the watchdog probe script |
| `docs/superpowers/` | Design specs, implementation plans, and the agent workflow docs |
| `.claude/` | The `agent-loop` skill and the `review-deep` multi-agent PR review workflow |

The rewrite changes this layout: `server/` becomes `backend/`, and
`protocol/`, `game/`, `admin/` and `site/` are added. None of them
exists yet — see
[Repository layout](docs/superpowers/plans/2026-12-26-isometric-rewrite.md#repository-layout)
in the master plan.

## Running it

```bash
# Server + sim tests (Docker required for Testcontainers):
./gradlew :server:test :sim:test

# Client gate:
cd client && npx vitest run && npx tsc --noEmit && npx vite build

# Watchdog probe tests:
cd tools/watchdog && node --test

# Local dev loop (small fast-ticking world + Vite dev server), the full
# docker-compose deploy procedure, and promoting main to production:
# see deploy/README.md.
```

### Mutation testing

Diagnostic, not a gate — nothing in the normal build runs these, and they
answer a question the gates cannot: not "do the tests pass" but "what would
they fail to notice". Run on demand.

```bash
# sim (pitest) — report at sim/build/reports/pitest/index.html
./gradlew :sim:pitest

# client (Stryker) — report at client/reports/mutation/mutation.html
cd client && npm run mutate
```

Both take minutes, not hours (see the baseline in #172). Reports land under
already-ignored paths; neither command touches the gates above.

## Where it stands

The first version did what it set out to do: a multi-week war among
friends on a persistent, invite-only server, where battles resolve, the
UI shows the war and the tick log narrates it. That server is switched
off for now. From here the work is the rewrite described in the
[master plan](docs/superpowers/plans/2026-12-26-isometric-rewrite.md),
and after it the long backlog of epics beyond V1.

## History

This repository starts from a snapshot of a privately developed project.
Issue and PR numbers up to #1084 in code comments and documents refer to
that private tracker — see [`docs/HISTORY.md`](docs/HISTORY.md).

## Contributing and security

The repository is open to read; it does not take contributions in the
usual way. [`CONTRIBUTING.md`](CONTRIBUTING.md) says what happens to an
issue or a pull request from outside, and [`SECURITY.md`](SECURITY.md)
how to report a vulnerability privately.

## License

Code is released under the [MIT License](LICENSE). Third-party files keep
their own licenses — see [`THIRD-PARTY-NOTICES.md`](THIRD-PARTY-NOTICES.md):
the icons are from game-icons.net under CC BY 3.0, as listed per file in
[`client/CREDITS.md`](client/CREDITS.md).

A rewrite into a desktop client, a backend for game clients, a web admin
GUI and a homepage is planned — see the
[master plan](docs/superpowers/plans/2026-12-26-isometric-rewrite.md).
