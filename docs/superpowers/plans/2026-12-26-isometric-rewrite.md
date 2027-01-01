# Isometric Rewrite — Master Plan (Epic 14)

> **For agentic workers:** this is a roadmap, not a round plan. Nothing in
> it is pickable. Each phase below gets its own brainstorm → spec → plan →
> GitHub epic + task issues, exactly as `docs/superpowers/agent-protocol.md`
> describes, before any implementation. Until a phase has its own plan, the
> only work this document authorizes is the reading it asks for.

**Goal:** Extra Reality becomes an installed desktop game with a rich
isometric world that gains detail continuously as you zoom, down to
individual units — delivered as four parts (desktop client, backend for
game clients, web admin GUI, homepage) in a public, MIT-licensed
repository. The world it shows lives on its own: every realm has a
steward, AI rulers fill the map, and players come and go (Epic 15). It
can be played on the official server, on a server anyone hosts for
themselves, or standalone on one machine with no server to connect to
(D31, D32).

**Architecture:** The deterministic Kotlin `sim` keeps its tick pipeline
and gains unit types, supply and a steward; the Postgres-backed Ktor server stays; the server becomes a versioned game API
plus an admin API, and stops hosting the game client. A new native client
renders the same hex world through a fixed-angle camera with zoom-banded
level of detail. Admin GUI and homepage are two small web apps. The
existing web client is frozen, kept as the behavioural reference until the
new client reaches parity, then removed. The same backend runs in three
places: hosted, self-hosted from a published image or server app, and as
a local process the desktop client starts for standalone play.

**Tech Stack:** Kotlin + Ktor + PostgreSQL (kept). Desktop client:
**Godot 4, pinned to 4.8-stable, GDScript (Georg's choice, confirmed 2026-12-27 after the Phase 1 spike)**, with the Forward+ renderer for players and the Compatibility renderer in CI. Admin GUI:
TypeScript + Vite + Vitest (the toolchain already here) plus a committed
Playwright suite (new). Homepage: static site on GitHub Pages. CI and
release builds: GitHub Actions.

**Spec:** none for the rewrite itself yet; this document carries the
design decisions until the phase specs exist. The living world (D12–D23)
has its design in
`docs/superpowers/specs/2026-12-26-living-world-ai-rulers-design.md`,
and Phase 1b (D24–D30) in
`docs/superpowers/specs/2026-12-26-unit-types-and-supply-design.md`.
This document amends the founding spec
(`docs/superpowers/specs/2026-08-18-extra-reality-design.md`) where listed
under *Founding-spec amendments*.

*Reviewed 2026-12-26 against the code by an independent pass; the
corrections are folded in. Statements about tools the project has not yet
used (Godot, Electron, libGDX, platform signing) are from general
knowledge and are marked as unverified where they matter.*

---

## 1. What was asked (Georg, 2026-12-26)

| # | Ruling |
|---|---|
| R1 | A major rewrite. |
| R2 | Graphics become isometric, richer and more detailed. |
| R3 | The level of detail grows the further you zoom in. |
| R4 | You can zoom in on individual units. |
| R5 | The game is split into four parts: a thick client (Windows, Linux, Mac), a backend for game clients, a web-based admin GUI, and a homepage. |
| R6 | The repository goes public, under an MIT license. |

Section 3 records the decisions Georg made the same day on the questions
those six rulings left open. Everything else in this document is a
proposal.

## 2. Where the code stands

State of the code on 2026-12-26; the last feature work is from
2026-10-03. The hosted dev and production environments are switched off
to save money, so there are no live players and no
protocol-compatibility obligation during the rewrite.

| Part | Size | What it is | What the rewrite does to it |
|---|---|---|---|
| `sim/` | 3,300 lines main, 3,800 test (209 tests) | Pure Kotlin tick pipeline over flat arrays: `MapGen`, `Rivers`, nine passes, snapshot codec. Hex grid, odd-r rows. Forces are `Army(strength: Int)` and `Garrison(strength: Int)`. It moves armies along paths it is given; it contains **no pathfinder**. | **Gains unit types** (D1, Phase 1b): an army holds a count per type. The tick pipeline and everything else stay, plus small additions: a relief derivation and reference helpers for the fixtures of section 5. |
| `server/` | 4,200 lines main incl. SQL and config, 5,000 test (199 tests) | Ktor: cookie-session auth, `/world/meta`, `/world/chunks/{cx}/{cy}` (64×64 binary), `/world/report/*`, `/orders`, `/me/respawn`, `/auth/*`, `/push/subscription`, `/healthz`, a WebSocket `/events` that sends each completed tick's whole report to every connection, bearer-gated `/admin/*` (status, accounts, world restart/regenerate), and static hosting of the built web client. Order cost is computed here, not in `sim`. | **Evolved in place** into `backend/`: versioned game API, token auth, per-empire reports, admin API with real logins, version handshake; hosts the admin GUI instead of the game client. |
| `client/` | 14,650 lines src, 25,000 test (about 1,575 tests) | Vite + PixiJS 8. Two render modes, far and near, switched at 14 px per hex. DOM UI (toolbar, panel, drawer, legend, log). The only pathfinder (`pathfind.ts`), plus order building, cost, ETA, danger, and the tick story (`ui/story.ts` 1,490 lines, `story.test.ts` 3,545 lines). PWA manifest, service worker, web push. | **Frozen now, removed at cutover.** Its tests are the written record of the UX rulings made over nine rounds; they are ported, not discarded. |
| `tools/dashboard` | small Node app | Agent-orchestration dashboard (dev only). | Untouched. Not the admin GUI. |
| `deploy/`, `.railway/` | Dockerfile, compose, Railway IaC | One image: server + built web client. | The image swaps the game-client build stage for the admin GUI's; compose stays the local stack. Hosting is re-decided at cutover. |
| CI | one scheduled workflow (disabled) | There is **no test CI**: the only PR check was the Railway preview deploy. No Playwright suite is committed; agents install it ad hoc for screenshot passes. | Real CI on GitHub Actions (Phase 0). |

Four findings shape the plan:

1. **The client holds rules the backend does not.** The only pathfinder
   is in TypeScript. `cost.ts`, `eta.ts` and `danger.ts` mirror the
   server's order cost and the sim's movement and reach, and `story.ts`
   turns report events into prose. A new client in another language would
   re-implement all of it a second time, unpinned. The backend must own
   what the game *reports*, and shared fixtures must pin what clients
   *compute* (D10).
2. **The agent workflow assumes a browser.** The screenshot pass and the
   playtester both drive the client with Playwright. A native client
   breaks both unless it ships its own automation hook from day one.
3. **Phone play is load-bearing today.** The game is designed around
   checking in a couple of times a day; a large share of the polish
   backlog is 320 px phone work. A desktop-only client removes that
   (decision D5).
4. **Two things were safe only while the source was private.** Every
   connection receives every empire's tick report, and the world seed
   determines where the undiscovered cities are. With a documented public
   API and public generation code, reports must be served per empire and
   the seed must never leave the backend (section 5).

## 3. Decisions (Georg, 2026-12-26)

Each question was put to Georg with the alternatives and this plan's
recommendation. Nine rulings follow the recommendation; **D1 and D8 do
not**, and D1 moves the most.

| # | Question | Ruling | What it means |
|---|---|---|---|
| D1 | What is an "individual unit"? The sim had only a strength number per army. | **Real unit types in the rules, before the client work on units. An army holds a count per type.** (The recommendation was figures as presentation only.) | Epic 5 joins the critical path as Phase 1b. Strength, speed and the rest derive from an army's composition; the figures on screen show exactly that composition. New orders, battle rules, snapshot version and balance work come before `/api/v1` is fixed. |
| D2 | Does the grid change? | **No.** Same hex grid; "isometric" is a fixed-angle orthographic camera over it. | `Hexes`, `Rivers`, `Corners`, `MapGen` and the snapshots are untouched by the camera. |
| D3 | Client technology. | **Godot 4.** Confirmed by Georg on 2026-12-27 after the Phase 1 spike (section 4; memo: `docs/superpowers/specs/2026-12-27-client-technology-spike.md`). | Nothing of the web client is reused; verification is rebuilt around an automation bridge. The engine version is pinned in the repository, 4.8-stable to begin with. Players get the Forward+ renderer; CI renders with Compatibility (Georg, 2026-12-27). |
| D4 | Where does the art come from? | **Procedural terrain from world data, plus CC0 model kits** for props and figures; CC BY accepted with per-file attribution; no NC/ND. Figures come from KayKit (Georg, 2026-12-27, after the Phase 1 spike). Look: a tabletop diorama of painted miniatures on a campaign map, which is where the game's Mighty Empires inspiration comes from. | 3D, not sprites. The kits must cover one figure per unit type (D1). |
| D5 | What happens to browser and phone play? | **Desktop first.** The web client is frozen now and removed at cutover. Phones return later as an export of the same client (new epic), not as a second codebase. | One client to maintain. Phone check-ins are gone until that epic. Phones do get notifications before they get a client, through ntfy (D17). |
| D6 | How do players hear about events when the client is closed? | **Superseded by D17.** Web push is dropped; e-mail, the desktop client with OS notifications, and push to phones through ntfy replace it. (The first ruling was to keep web push behind an opt-in page.) | No opt-in page, no service worker and no VAPID keys in `/api/v1`. Delivery works only once a backend is hosted (Phase 8). |
| D7 | Where does it run, and what may cost money? | **Nothing hosted until cutover.** | Every phase is verifiable on the local compose stack; homepage on GitHub Pages; builds on GitHub Actions; backend hosting chosen in Phase 8. From Phase 8 there are running costs beyond hosting: the Claude API under a monthly cap (D18) and a mail sender. Until then rulers are scripted and mail goes to a local catcher. |
| D8 | Public with full history, or a fresh repository? | **A fresh public repository with no history.** (The recommendation was to publish with history.) | The private repository (`georglundesgaard/xr`) stays private as the record. Carried out the same day — section 8. |
| D9 | Code signing for macOS and Windows. | **No paid signing at first.** Builds go to invited friends with install notes; signing follows when the audience widens. | Unverified and to be tested on a clean machine in Phase 7b: a Mac build needs at least an ad-hoc signature to run at all, and current macOS makes opening an un-notarized download a detour through System Settings. |
| D10 | Who writes the player-facing text, and who computes the planning aids? | **Split.** The backend composes the tick story and log, per empire. The client computes the planning aids. | Path, cost, ETA, danger along a route, threat at a destination and why a control is blocked follow the cursor and depend on the unsent draft of orders, so they live in the client; a Kotlin reference implementation and golden fixtures pin them. |
| D11 | What happens to contributions from outside? | **Open to read, closed to act on.** | Anyone may open issues and PRs; agents never act on them (the trusted-authors rule), never run fork code, and Georg decides case by case whether to re-file something in his own words. |

### Decisions on the living world (Georg, 2026-12-26)

Made the same day, after the plan above was reviewed. The design is in
`docs/superpowers/specs/2026-12-26-living-world-ai-rulers-design.md`
(Epic 15). It carries the reasoning, the calls made on Georg's behalf,
and what each phase spec must settle; this table is the index.

| # | Ruling | Lands in |
|---|---|---|
| D12 | The world is filled with many distinct AI players, each with a goal and a strategy; the thinking may be done by the Claude API. | 1c, 2b |
| D13 | Defence first: every realm keeps three standing duties — sufficient defence, supplied armies, armies strengthened when needed. | 1c |
| D14 | Armies have supplies they can run out of. A new rule in the sim. | 1b |
| D15 | Rulers write letters to players and to each other. No effect in the rules. | 2b, 4 |
| D16 | A realm whose player stops coming gets a Claude regent and can be taken back. A new player founds a realm or inherits a random AI realm. | 2, 2b |
| D17 | Web push is dropped. Notifications by e-mail, in the desktop client with an OS notification, and by push to phones (ntfy first). SMS later if needed. Supersedes D6. | 1, 2c, 4 |
| D18 | The number of AI rulers is set in the admin GUI, 20 by default, up to 100. A monthly cap on Claude API spend, 80 USD by default; the admin is notified as it approaches. | 2b, 6 |
| D19 | Two layers: a steward in ordinary code gives the orders every tick; a ruler is a single Claude call that revises a goal and strategy seldom. The tick never touches the network. | 1c, 2b |
| D20 | New players come in through a private, reusable invitation link; the admin is notified of every new account. | 2, 6 |
| D21 | The steward is on by default for human realms too; a player can switch it off or exempt single armies. | 1c, 4 |
| D22 | A regency ends after 90 days (adjustable); the realm becomes an ordinary AI realm. A player can abdicate, with the same effect. | 2, 2b |
| D23 | The rulers start on Claude Opus 5.6 with 20 realms; adjusted later if needed. | 2b |

### Decisions on unit types and supply (Georg, 2026-12-26)

Made in the Phase 1b brainstorm. The design is in
`docs/superpowers/specs/2026-12-26-unit-types-and-supply-design.md`
(Epic 5); this table is the index.

| # | Ruling | Lands in |
|---|---|---|
| D24 | Unit types are roles on the map — pace, fighting, reach over land — not counters between types. | 1b |
| D25 | Three types: infantry, cavalry and siege troops. | 1b, 5 |
| D26 | Armies can be split and merged in the field, by two new orders. | 1b, 4 |
| D27 | Supply is a connection and a stock: full while the army is joined to the capital through its realm's land, draining when cut off. The capital is the only source; garrisons hold the land along a line. | 1b |
| D28 | A cut-off army lasts two days (sixteen ticks), then loses a tenth each tick. | 1b |
| D29 | An army at the front is supplied: connected land within eight hexes is enough. | 1b |
| D30 | An army that marches faster than it claims land lives on its stock; no trail of land follows it. | 1b, 1c |

Two more, ruled on 2027-01-01 after rounds 11 and 12 had landed. They
amend the same design; the follow-up design is
`docs/superpowers/specs/2027-01-01-phase-1b-follow-up-design.md`.

| # | Ruling | Lands in |
|---|---|---|
| D38 | Reinforcements arrive with a full stock: the army's stock becomes the size-weighted average, as in a merge. | 1b |
| D39 | A realm that does not own its capital hex cannot reinforce, as it cannot recruit — a capital under assault included. | 1b |

### Decisions on standalone play and self-hosting (Georg, 2026-12-27)

Made after round 10 had landed; D33–D37 are Georg's answers, the same
day, to the questions the first two raised. They have no design
document yet; *Standalone and self-hosting* in section 5 carries this
plan's proposal for them until the phase specs take them up.

| # | Ruling | Lands in |
|---|---|---|
| D31 | The desktop app can be run standalone, without connecting to a server — if need be by starting a local server itself. | 1, 2, 3, 4, 7b |
| D32 | A server app and a Docker image, so that anyone can host their own server. | 2, 7b, 8 |
| D33 | Time in a standalone world stops when the player is not playing. The player can instead choose to keep a local server running, so that the world goes on while they are away; and can choose to speed time up while playing locally. | 2, 4 |
| D34 | A standalone world can be opened to friends on the local network. | 2, 4 |
| D35 | A world can be moved from standalone to a server, and from a server to standalone. | 2, 4, 6 |
| D36 | The server app is the standalone backend: one program and one store, with the limit to the player's own machine lifted. | 2, 7b |
| D37 | A standalone player may put in their own Claude API key, to give the rulers their voices. | 2b, 4 |

## 4. Client technology: three approaches

Requirements the choice has to meet: native builds for three desktop
operating systems; continuous zoom from the whole continent to one figure
over a world of 175,000 hexes (the last production world) up to
1,000,000 (the design size, and the local stack's default); rich,
animated detail at the near end; testable and screenshot-able by agents
without a human at the keyboard; MIT-compatible.

The cells below are from general knowledge of these tools, not from
tests in this project.

| | A. Game engine (Godot 4) | B. Web tech in a desktop shell (Electron + WebGL) | C. Kotlin/JVM (libGDX) |
|---|---|---|---|
| Reuses from today | Nothing in the client. Sim and server are not affected by this choice. | The DOM UI, order logic, pathfinder and most of the existing tests; Playwright keeps working. Renderer is rewritten either way. | `sim` as a library inside the client: movement, battle and economy rules are shared, and an offline sandbox comes cheaply. A pathfinder still has to be written and order cost moved out of `server/`. |
| Rendering toolkit | An engine: scene system, GPU instancing, animation, shaders, particles, audio, asset import with LOD. | Assembled from libraries; more of the pipeline is ours to own. | A framework rather than an engine: 3D, instancing and animation exist, but no editor, scene system or LOD tooling. |
| Desktop packaging | Export templates for all three systems. | Works; large bundles. | JVM bundled per platform; workable, heavier. |
| Agent workflow | Text scene files and scripts. Unit tests need an add-on. Headless mode does not render, so capturing frames in CI needs a real or software GPU. Screenshot pass and playtester need a new automation hook. | Unchanged. | Unit tests fine; frames and automation need the same new hook as A. |
| Later phone and browser play (D5) | Has mobile and web export targets; what they cost here is unknown. | Same code runs in a browser, phones included. | Has mobile targets; no browser path worth counting on. |
| Main risk | A new language and toolchain for every agent; the browser-based verification habits must be rebuilt. | "Thick client" in name; richness at the unit level is the hardest thing to reach here. | Building an engine instead of a game. |

**Recommendation: A.** R2–R4 are graphics requirements, and they are the
reason for the rewrite; an engine is the tool built for them. B is the
fallback if the spike shows the workflow cost of A is too high. C is
attractive for rule-sharing but spends the rewrite on infrastructure.

This is a judgement from the requirements, not a measurement. Georg
chose A (D3); Phase 1 existed to replace the judgement with a
measurement. It ran on 2026-12-27, no criterion failed outright, and
Georg confirmed A the same day. Candidate B was not started. What the
spike measured, and what it left open, is in its memo
(`docs/superpowers/specs/2026-12-27-client-technology-spike.md`) and, phase by phase, under
*What the spike hands on* in section 7.

**Standalone play (D31) came after this comparison and was not weighed
in it.** It adds weight to C, whose row already says an offline sandbox
comes cheaply, because there the rules run inside the client. A and B
meet it the same way as each other: the client starts the backend as a
local process (section 5). The recommendation stands on that footing,
and the spike had to show that it holds (criterion 10). It does on
macOS and Linux as built; on Windows it was only seen on a CI runner
without a GPU, where it works once software rendering is out of the
way.

## 5. Target architecture

```
                 ┌──────────────────────┐        ┌──────────────────────┐
                 │  Desktop client      │        │  Homepage (static)   │
                 │  game/               │        │  site/               │
                 │  Windows·Linux·macOS │        │  downloads · news ·  │
                 └──────────┬───────────┘        │  privacy note        │
       /api/v1  REST + WS   │                    └──────────────────────┘
       bearer token,        │
       version handshake    │               e-mail · ntfy · Claude API
                 ┌──────────▼────────────────────────────▲──────────────┐
                 │  Backend  backend/                                   │
                 │  game API · narrative · order intake · tick scheduler│
                 │  rulers · letters · notifier · admin API             │
                 └──────────┬───────────────────────────────┬───────────┘
                            │ in-process                    │ same origin
                 ┌──────────▼───────────┐        ┌──────────▼───────────┐
                 │  sim/ units + steward│        │  Admin GUI  admin/   │
                 └──────────┬───────────┘        │  served by backend   │
                 ┌──────────▼───────────┐        └──────────────────────┘
                 │  PostgreSQL          │
                 └──────────────────────┘
```

### Repository layout

| Directory | Contents | Gate |
|---|---|---|
| `sim/` | As today, plus unit types (Phase 1b) and the small additions named below. | `./gradlew :sim:test` |
| `backend/` | Today's `server/`, renamed. Game API, admin API, narrative, persistence; serves the admin GUI's static files. Released three ways: a Docker image, a server app, and inside the desktop client for standalone play (D31, D32, D36). | `./gradlew :backend:test` |
| `protocol/` | The contract: OpenAPI document for both APIs, the binary chunk format, and golden fixtures (requests, responses, chunks, routes with cost and arrival tick) generated by backend tests and consumed by client tests. | Fixture drift check in CI |
| `game/` | The desktop client project. | Engine unit tests + scenario capture |
| `admin/` | Web admin GUI. | `vitest run && tsc --noEmit && vite build` + a committed Playwright suite |
| `site/` | Homepage. | Build + link check |
| `client/` | Legacy web client, frozen. Deleted in Phase 8. | Today's client gate, only when touched |
| `deploy/`, `tools/`, `docs/` | As today; `deploy/` gains the compose file and guide for hosting your own server (D32). | — |

### Backend for game clients

- **Versioned surface.** Everything a game client calls lives under
  `/api/v1`. The current unversioned routes stay until `client/` is
  deleted, then go. Until then they keep serving the frozen client on
  a compatibility default: what it recruits is infantry, it sees an
  army's size as its strength, and it works only for a world whose
  realm ids fit one byte.
- **Token auth.** `POST /api/v1/auth/login` returns an opaque bearer token
  backed by a server-side session row, revocable per device. Cookie
  sessions remain only for the admin GUI (same origin).
- **Version handshake.** Clients send their version and protocol number;
  `GET /api/v1/meta` returns the minimum and latest client versions and the
  download URL. Below the minimum, every call is refused with an explicit
  "client too old" error (the status code is the Phase 2 spec's choice).
  A desktop client cannot be force-refreshed the way a web page can, so
  this ships with the first API version.
- **World data in layers.** Static per-world layers — terrain, river
  edges, and a relief layer — are immutable for the life of a world and
  cached under a world-generation key. A regenerate must bump that key;
  today's key is set once per database and regenerate leaves it alone,
  which is safe only because chunk URLs carry the tick. Dynamic layers
  (owner, control) change per tick, as today.
- **Relief is derived by the backend.** `MapGen` computes an elevation
  per hex and throws it away, and the final terrain no longer follows it
  (ranges are laid afterwards, water has none). The relief layer is
  therefore a function of the final terrain plus noise, added to `sim` as
  a pure function and served as a static layer.
- **The world seed stays in the backend.** With the generation code
  public, the seed reveals every undiscovered city. No API returns it,
  and anything a client derives for itself is keyed on a separate public
  *visual seed*, never the world seed.
- **Reports per empire.** `/api/v1` serves a report rendered for the
  asking empire, and the WebSocket only announces that a tick has landed.
  What a player may read about rivals is stated in the Phase 2 spec; the
  map itself stays fully visible, as the founding spec rules.
- **Narrative on the server (D10).** A `narrative` package turns
  `ReportEvent`s into the tick story and log. Three things follow from
  how `story.ts` works today: it renders at view time from the current
  roster, so the server must render at tick commit and store the text; it
  must render once per empire; and its 3,545 lines of test cases are
  built on client state and have to be rebuilt on `WorldState` as the
  failing tests of the port. The package also takes over the
  player-facing English the server already writes: intake rejections,
  notification lines, and the sim's movement notes.
- **Planning aids in the client, pinned (D10).** Path, cost, ETA, route
  danger, destination threat and blocked-control reasons are computed in
  the client. What does not exist today is added in two steps: a
  pathfinder in Kotlin in Phase 1c (the steward needs it first), and in
  Phase 2 the fixtures that pin route cost, arrival tick,
  danger and the blocked reasons with their wording. Arrival ticks come
  from replaying the sim's own `MovementPass`. The fixtures pin cost and
  arrival, not the exact hexes of a route, unless the tie-break is made
  part of the contract.
- **The backend stays the authority.** Intake validates ownership,
  bounds, terrain, rivers, path length and cost; adjacency is enforced
  when the tick moves the army. A client that computes wrongly is
  refused, not believed.
- **Admin API.** `/admin/api/v1`, authorised by an admin role on accounts.
  The shared `ER_ADMIN_TOKEN` routes under `/admin/*` remain for scripts
  and the watchdog until Phase 8 moves them.
- **The living world (Epic 15).** Its design is in
  `docs/superpowers/specs/2026-12-26-living-world-ai-rulers-design.md`.
  In short: a *steward*, a pure function in `sim`, turns a realm's goal
  and strategy into orders every tick, for human and AI realms alike; a
  *ruler* in the backend revises that goal and strategy seldom, through
  a single Claude call whose answer is stored as data, under a monthly
  spend cap; rulers and players exchange *letters* that the rules ignore;
  a *notifier* reaches players by e-mail, in the client and on their
  phones. Accounts gain an e-mail address, which is personal data. The
  tick never waits for a network call.

### Standalone and self-hosting (D31, D32)

Georg's rulings are in section 3 (D31–D37). How they are carried out —
everything below that is not one of those rulings — is this plan's
proposal, to be settled by the phase specs.

One backend, three places it runs:

| | Official server | Your own server (D32) | Standalone (D31) |
|---|---|---|---|
| Who runs it | Georg, from Phase 8 | Anyone, from the published image or the server app | The desktop client starts it on the player's machine; it stops with the game unless the player keeps it running (D33) |
| Store | PostgreSQL | PostgreSQL with the image; the server app uses the standalone store (D36) | One that needs nothing installed — the Phase 2 spec's call |
| Accounts | Invitation link (D20) | The host's own invitation link; the host is the admin | None while it is one player; friends on the local network need a way in (D34) |
| Rulers | Claude under the cap (D18) | Scripted, unless the host sets their own Claude API key and cap | Scripted, unless the player sets their own key and cap (D37) |
| Time | The slow tick, always | The host's tick setting, always | Stands still when the game is closed, unless the server is kept running; can be sped up while playing (D33) |
| Notifications | E-mail, ntfy, in the client | In the client; e-mail and ntfy if the host configures them | In the client and the operating system |

- **Standalone is a local server, not rules in the client.** The client
  holds no rules (D10; section 2, finding 1), and a second
  implementation of the sim in the client's language is exactly the
  drift risk 4 names. So the desktop client carries a copy of the
  backend and a Java runtime, starts it as a child process bound to the
  loopback address, speaks `/api/v1` to it like to any other server, and
  stops it when the game closes. There is one client code path, and a
  standalone world plays by the same rules as a hosted one. Georg's
  ruling allows this explicitly.
- **What it costs: a backend that runs without PostgreSQL.** Today's
  server is PostgreSQL only — Flyway with its PostgreSQL module, six
  migrations, and PostgreSQL's own SQL in the migrations and the
  repositories — and a player's machine has neither PostgreSQL nor
  Docker. Standalone needs a store that needs nothing installed: an
  embedded SQL database behind the same repositories, a bundled
  PostgreSQL, or plain files. The Phase 2 spec chooses; whichever it is,
  the backend's tests run against both stores.
- **A standalone run mode.** Loopback only, on a free port, with a
  secret made at each launch and handed to the client, so that no other
  program on the machine can use the server. No account to create. The
  world is made from the client: its size, the number of AI realms, a
  random seed. Worlds are saved in the player's data directory, and
  there can be several.
- **Time is the player's (D33).** By default the world's clock runs
  only while the game is open: close it and nothing happens until you
  come back. Two choices change that. The player can keep the local
  server running after the game closes, and then the world goes on at
  its tick — which is the game as it was designed, on one machine, with
  the steward (D21) looking after the realm meanwhile. And while playing
  locally the player can speed time up. How fast, whether that includes
  jumping straight to the next tick, and how a kept-running server is
  started, shown and stopped on each operating system, are for the
  Phase 2 and Phase 4 specs. Speeding up belongs to a local world: on a
  world others play in, the tick is the host's.
- **One program, two reaches (D36).** The server app of D32 is this
  same backend on the same store, with the loopback limit lifted. A
  player who keeps their server running, or opens their world to
  friends, is running the server app; nothing else is installed. The
  Docker image with PostgreSQL is the other way to host, for the
  official server and for anyone who wants a database beside it.
- **Friends on the local network (D34).** A standalone world can be
  opened: the server then listens on the network and not only on the
  loopback address, and the launch secret is no longer enough. Friends
  need a way in — the invitation link of D20 or something lighter, the
  Phase 2 spec's call — and the player who opened the world is its
  admin. Opening is a deliberate act the client asks about, never a
  default, and it can be undone.
- **Worlds move (D35).** A world can be taken from standalone to a
  server and from a server to standalone. What moves is the world: the
  snapshot, the orders in flight, the directives, the chronicle and the
  letters. What must not move is personal data and secrets: no password
  hashes, e-mail addresses or tokens, and no Claude API key. On the way
  in, realms are tied to accounts again — the player's own realm to
  their account on a server; on the way to standalone the other
  players' realms are left to their stewards. Only a world's admin can
  take it out, because whoever holds the file holds the seed. The two
  stores make this an export and an import in a format of its own, not
  a copy of a database.
- **A server anyone can run (D32).** The release publishes a Docker
  image and a compose file with its database, and the server app — the
  standalone backend with its own Java runtime (D36) — for a host
  without Docker. First
  boot needs no command-line steps: it generates the world and makes
  the first admin from the environment or a one-time set-up link, where
  today `genworld` and `create-account` are run by hand. The published
  image refuses to start on the development secrets. The server has a
  preflight that does this for a production process, but `ER_ENV`
  defaults to `dev` and the compose file ships a default session secret
  and database password, so the image must default the other way.
- **The client chooses a server.** Official, an address the player
  types, or standalone; each is remembered with its own token. The
  version handshake is what keeps a client and somebody's older server
  honest with each other, and the client, the image and the archive are
  released together under one version number.
- **The world seed is a secret on a hosted world only.** On a player's
  own machine the player is the host and can read it. The rule in
  *Backend for game clients* protects worlds that others play in.
- **No Claude API key is shipped.** Scripted rulers are the default
  everywhere but the official server; Phase 2b already builds them for
  any world without a key. A host, and a standalone player (D37), may
  put in their own key with their own monthly cap, and the meter of D18
  works for them as it does on the official server. The key is kept on
  the machine, outside the saved world, and is never part of a world
  that moves (D35). With a key set, realm names and letters leave the
  machine for the Claude API, and the client says so where the key is
  entered.
- **Hosts get a guide, not support.** D11 is unchanged: issues from
  hosts are read, and agents never act on them.

Georg answered this subsection's five open questions on 2026-12-27;
the answers are D33–D37.

### Admin GUI

A small TypeScript single-page app served by the backend at `/admin/`.

| First-version feature | In the API today? |
|---|---|
| Server and tick status | Yes — `GET /admin/status`, `/healthz`. |
| Accounts: list, create, disable, reset password, rename empire | Yes. |
| World restart and regenerate, with the seed-and-backup confirmation the server enforces | Yes. |
| Link an account to an existing empire | No — linking happens only inside create and respawn. |
| Tick report browser | No — reports are player routes, and only the last 200 ticks are kept. |
| Tuning in effect | No — players see 12 of the 35 tuning values; admins see nothing more. |
| Minimum client version; an announcement shown to players | No — neither exists. |
| The invitation link: show and replace (D20) | No — accounts are created by an admin only. |
| AI rulers: how many, which model, the monthly cap and the spend so far, a pause switch (D18) | No — there is no AI. |
| Ruler list with persona and last revision; reading letters for moderation (D15) | No. |

The four missing ones are Phase 2 work; the last three rows belong to
Epic 15 and come with Phases 2, 2b and 2c. A read-only world map is a later
addition, and a natural home for the legacy PixiJS far-mode renderer.

### Homepage

Static site: what the game is, screenshots and clips, downloads per
platform (links to GitHub Releases, from Phase 7b), the server download
and the guide to hosting your own (D32), news, credits and
licenses, link to the repository, and a privacy note saying in plain
words what leaves the game (letters and realm names to the Claude API,
e-mail addresses to the mail sender) — on the official server; a
standalone game sends nothing off the machine (D31) unless the player
has put in a Claude API key of their own (D37). Hosted on GitHub
Pages from this repository.

News today is a directory of Markdown notes, `client/release-notes` (one
note so far), bundled into the web client's News panel at build time. The
site renders the same files. The directory moves out of `client/` only at
cutover, because the frozen client's build and tests depend on it;
whether the desktop client shows news itself or links to the site is the
Phase 4 spec's call.

## 6. Rendering design

**Projection.** The hex world is laid out in 3D on the ground plane and
viewed through an orthographic camera at a fixed pitch. Zoom changes the
camera's size, never the perspective. Rotation in 60° steps is a later
option the layout must not preclude.

**Detail bands.** Bands are defined by screen pixels per hex so they are
testable; the thresholds are starting values for the spike to tune.
Neighbouring bands cross-fade.

| Band | Pixels per hex | What you see |
|---|---|---|
| L0 Strategic | under 6 | The campaign map: the control field as flat colour, border ink, coastline, rivers and ranges as lines, capitals and cities as icons, armies as banners. The job today's far mode does (below 14 px per hex), redrawn. |
| L1 Regional | 6 – 24 | Relief: hills and ridges have height, forests are canopy masses, water has depth; cities are clusters; armies are a banner over a block. |
| L2 Local | 24 – 96 | Individual trees, houses, walls, bridges, roads at passes; armies are formations of simple figures; garrisons are towers with a wall. |
| L3 Unit | over 96 | Individual animated figures with equipment and empire heraldry, camp details, banners; a figure can be selected and names its army. |

**Rules the rendering must keep.**

1. *The blanket stays the heart.* The control field is readable in every
   band. Epic 13's rule carries over unchanged: territory darkens terrain,
   identity lives in the border ink.
2. *Everything visual is derived, nothing is stored.* Relief comes from
   the backend as a static layer. Tree positions, building layouts and
   figure placement are deterministic functions of the public visual
   seed, hex index, terrain and, for figures, army id and strength. Two
   players looking at the same hex see the same hex. The sim gains no
   presentational state, and the world seed is never an input on the
   client.
3. *Figures are honest.* An army's figures show its composition: the
   number of figures of each type is a fixed function of the army's count
   of that type (D1), so a bigger army looks bigger, a halved army
   visibly thins, and cavalry on screen is cavalry in the rules.
4. *Streaming, not loading screens.* Geometry is built per 64×64 chunk,
   the unit the backend already serves, and discarded when off screen.

**Budgets (guesses for the spike to confirm or replace).** 60 fps at
1080p on a laptop with integrated graphics at 175,000 hexes; 30 fps at
1,000,000; no frame over 100 ms when crossing a band; cold start under
5 s; under 1.5 GB of memory.

*As measured (2026-12-27).* The spike kept the band thresholds and
neither confirmed nor replaced the budgets as written: it had no weak
integrated GPU to run on. On Georg's machine (an Apple M5 laptop) with
Godot's Forward+ renderer the frame rate, the band crossings and memory
are inside them with a wide margin, at both world sizes; a start is
inside 5 s except the first start of a new build, which took up to
12.6 s for a reason that was not found. With the Compatibility renderer
on the same machine one animated army of 36 figures brought L3 to
22 fps; players get Forward+, so that number bears on CI only. The
budgets stand as targets until they are measured on the
machine they name; the memo has the numbers.

## 7. Phases

```
Phase 0  Launch follow-up + freeze ──(0.5: Actions on)──┐
                                                        ▼
Phase 1  Client technology spike ──┐    Phase 1b Unit types + supply
                                   │        │    (Epic 5; alongside Phase 1)
                                   │        ▼
                                   │    Phase 1c Steward (pathfinder first)
                                   ▼        │
Phase 2  Restructure + game API ◄───────────┘
         ──────────────────────────┬──► Phase 2b Rulers + the living world
                                   │    Phase 2c Notifications
                                   │    Phase 6  Admin GUI
                                   │    Phase 7a Homepage
                                   ▼
Phase 3  Client foundation: world + LOD
                                   ▼
Phase 4  Gameplay parity, goals, letters ──► Phase 7b Release pipeline
                                   ▼
Phase 5  Rich detail + unit zoom
                                   ▼
Phase 8  Cutover   (needs 2b, 2c, 5, 6 and 7b)
```

The spike needs one thing from Phase 0: Actions switched on (task 0.5),
for its two CI criteria. Phase 1b touches only `sim/` and the server's
order intake, so it can run alongside the spike; it must land before
Phase 2 fixes the API. Phase 1c follows 1b, because the steward plans
with unit types and supply; its first task is the Kotlin pathfinder,
which Phase 2 also needs. Phases 2b, 2c, 6 and 7a are side lanes for a
second implementer once Phase 2 has landed; 2b also needs 1c.

Sizes are not estimated here; each phase's own plan does that. For
scale: Phases 0, 1, 1b, 6 and 7 look like a round each of the size this
project has run before (1b possibly two, with its balance work and now
the supply rule). Phases 2 to 5 do not — Phase 4 alone re-creates what
the web client took nine rounds and a long polish backlog to reach —
and should be expected to take several rounds each. Phases 1c, 2b and
2c are new and not sized.

### Phase 0 — Launch follow-up and freeze

The repository went public on 2026-12-26 (section 8). What remains makes
it a place to work in: real CI, contributor documents, the freeze. All
of it was done by 2026-12-27.

| Task | Deliverable |
|---|---|
| 0.1 License and notices | **Done 2026-12-27.** `LICENSE` (MIT), and a README that says the game is paused. `THIRD-PARTY-NOTICES.md` names what MIT does not cover: the game-icons.net SVGs (CC BY 3.0, listed per file in `client/CREDITS.md`) and the Gradle wrapper (Apache-2.0). The copy of the credits that the web client serves had lost two icons and lists all twelve again. Both package manifests carry a `license` field. The README marks `client/` frozen and points to the layout the rewrite brings; it does not list the new directories as present, because they arrive with Phase 2. |
| 0.2 Secret scan | **Done 2026-12-26**, on the private history and tracker before the decision for a fresh repository, and on the published tree: clean, one throwaway test key pair in `PushTest.kt` aside, confirmed not to be the pair either hosted environment used. |
| 0.3 Disclosure review | **Decided 2026-12-26 (D8): fresh repository.** |
| 0.4 Agent protocol for a public repo | **Done 2026-12-26.** Trusted-authors rule in `agent-protocol.md`, in each role prompt, and in the repository settings (8.3 step 4). |
| 0.5 CI | **Done 2026-12-27.** GitHub Actions is on, limited to GitHub's own actions: `ci.yml` runs the sim and server tests and the legacy client gate on every PR and on `main`, with a read-only token and no secrets; every outside contributor's PR needs approval before it runs. CI green at the head is a merge condition in the protocol, and since 2026-12-27 (Georg) the ruleset `protect-main` requires both jobs: nothing reaches `main` without them, so documents go through a pull request too. |
| 0.6 Contributor documents | **Done 2026-12-27.** `CONTRIBUTING.md` states D11. `SECURITY.md` sends reports through GitHub's private vulnerability reporting, switched on the same day; no e-mail address is published. |
| 0.7 Freeze and backlog | **Done 2026-12-27.** `CLAUDE.md` and the README mark `client/` frozen, and the client gate is run when `client/` is touched (CI runs it on every PR regardless). The backlog was re-filed on 2026-12-26 as issues #1–#6, with the old-to-new table in `docs/HISTORY.md` (section 10). |
| 0.8 Go public | **Done 2026-12-26.** |

### Phase 1 — Client technology spike

**Done on 2026-12-27.** The decision record is
`docs/superpowers/specs/2026-12-27-client-technology-spike.md`; the code, frames
and measurements are on the branch `spike/client`, which is never
merged.

Georg's choices after the spike (2026-12-27):

- **D3 is confirmed:** the client is built in Godot 4.
- **Players get the Forward+ renderer; CI renders with the Compatibility
  renderer.** Compatibility is not a renderer players are given.
- **D4's direction stands:** procedural terrain from world data, and CC0
  kits for props and figures.
- **The figures come from KayKit.** At Georg's request a second CC0 kit
  was tried, and the memo's addendum to criterion 8 has both side by
  side; he chose the first from those frames.

Still his to rule on from the
record: the machine the budgets are measured on, and signing (D9). Criterion 9 is open on
Windows, where nothing confirmed that a banner was shown.

Throwaway code on a branch, no review process, time-boxed to one round.
Candidate A first; candidate B only if A fails a criterion, and then on
Georg's word.

Georg's choices before the spike (2026-12-27):

- The spike works from the exit criteria below, without a brainstorm or
  a spec of its own.
- The scripting language is **GDScript**.
- The budgets are measured on Georg's own machine, which the decision
  record names; the CI runners give a weaker point of comparison.
- The spike picks its model kits itself, within D4. Georg judges the
  look afterwards (criteria 2 and 8).

Exit criteria, all measured against a real world served by the local
backend through today's chunk endpoint. That endpoint carries no relief,
so the spike computes a stand-in from terrain class; the real layer is
Phase 2's.

1. Continuous zoom from the whole continent to one figure, through all
   four bands, within the budgets in section 6.
2. The control field is readable in every band — judged by Georg from
   captured frames.
3. An army shows as figures at L3, the count follows strength, and
   clicking a figure selects the army. (Unit types do not exist yet when
   the spike runs; it uses a stand-in composition of two figure types to
   show that mixed armies read.)
4. One unit test runs in CI without a display.
5. One scripted scenario produces frames in CI, and it is known how
   stable they are from run to run and machine to machine. (Whether they
   can be identical is a finding, not an assumption.)
6. A script outside the client can click a hex and read back what is
   selected (the playtester's future hands and eyes).
7. CI produces a runnable build for each of the three operating systems,
   and each has been started once on a clean machine.
8. Three real assets from the proposed art sources are in the scene, so
   the look is judged on evidence.
9. The client raises an OS notification on each of the three operating
   systems, or it is known what that would take (D17).
10. The client starts a bundled backend with its own Java runtime as a
    child process, connects to it on the loopback address and stops it
    on exit, on each of the three operating systems and from an unsigned
    build (D9) — or it is known what that would take. The size of the
    download and the time to start are measured (D31). Today's server
    needs PostgreSQL, so the spike may point it at the compose stack's
    database: the criterion is about the process and the bundle, not the
    store.

Output: a decision record in `docs/superpowers/specs/` confirming or
replacing D3 and D4, the measured budgets, the frames, and the automation
approach. The spike code is not merged.

#### What the spike hands on

Findings that later phases have to take up. Each was seen in a run; the
memo has the evidence. None of them is a ruling: the phase's own spec
settles how.

| Finding | Phase |
|---|---|
| The server listens on every interface, so a standalone backend can be reached from the network. It needs a bind-address setting, loopback by default (risk 15). | 2 |
| A client that is killed leaves the backend running unless the backend watches for its parent. The spike used a small launcher that stops on end-of-file on standard input; the server should have this built in. | 2 |
| The order of the class path is part of the server's distribution: started with a wildcard class path it boots and then fails its first request. A bundle must start it as the generated start script does. | 2, 7b |
| A Java 21 runtime cut down with `jlink` and the server's jars come to about 55 MB zipped; with the client a standalone download is 92–115 MB. PostgreSQL was outside the bundle, as criterion 10 allowed; the store is still Phase 2's. | 2, 7b |
| Godot has no notification call that works on all three systems. macOS needs native code in a signed app to raise one in the game's name; Linux can go straight to D-Bus; Windows is not settled. | 2c, 4 |
| The scenario frames are bit-identical on the same kind of machine with the same renderer, software rendering across CPU vendors included, and never across graphics stacks. A screenshot gate renders with the Compatibility renderer on llvmpipe on Linux and compares exactly; frames from other machines are for people to look at. | 3 |
| The automation bridge (JSON lines over a loopback socket, opened by a command-line flag), a recorded world for scenario runs without a server, and a small headless test runner without an add-on were enough for the spike's tests, clicks and frames. | 3 |
| Building the chunk meshes of a view in one frame at a band threshold costs up to 22 ms on Georg's machine and 0.4–0.5 s on a virtual GPU. The work has to be spread over frames, and shaders warmed, before the crossing budget can be met on a modest machine. | 3 |
| The two renderers differ in ways only frames show (colour space of shader output, the sign of a screen-space derivative): on the same machine no frame was identical between them, and about 1 % of the pixels differed by more than 8 of 255. With Forward+ for players and Compatibility in CI (Georg's ruling), a fault that shows on Forward+ only passes the CI gate. The screenshot pass and Georg's own look at a change need Forward+ frames from a machine with a GPU; where those come from, and what a machine that cannot run Forward+ is given, are for the Phase 3 spec. | 3 |
| Picking has to be tested on relief: a click on the centre of a mountain hex selected the hex behind it. | 3, 4 |
| Skinned, animated figures are cheap on Forward+ and expensive on Compatibility (measured on Apple's OpenGL only). With Forward+ for players the Compatibility cost does not reach them; CI freezes animation for its frames. More than one animated army in view was not measured on either renderer, so whether crowds need a cheaper path — baked poses or vertex-animation textures — is still to be found out. | 5 |
| KayKit, the figure kit Georg chose, has no mounted figure (nor has the other kit tried), so D25's cavalry has no model yet. A block of 36 of its figures merges at the spacing and scale the spike used, so how an army's figures are spaced and sized is still to be worked out. A kit is brought in as data — scale, animation names, which accessories to show, textures to bind where a file does not carry them — so changing kit later costs frames to judge, not code. | 5 |
| Gatekeeper's assessment rejects the ad-hoc-signed Mac build, and the Windows build is unsigned. Opening a downloaded build by hand was not tried on any system; the install notes of D9 cannot be written before it is. | 7b |
| All three builds are exported by one Linux job from a pinned editor and templates fetched with checksums, with GitHub's own actions only. Artifacts lose the executable bit, so a Linux release is a `.tar.gz`. | 7b |

Not tried by the spike, and still to be done before the budgets or the
builds can be called proven: a run on a weak integrated GPU; any run on
a Windows or Linux machine with a GPU; a build opened by a person from a
download.

### Phase 1b — Unit types and supply in the sim (Epic 5)

Designed 2026-12-26:
`docs/superpowers/specs/2026-12-26-unit-types-and-supply-design.md`
(rulings D24–D30). In short:

- **Three unit types as roles** (D24, D25): infantry wins battles,
  cavalry is fast, claims land widely and cuts supply lines, siege
  troops are slow and break garrisons. An army holds a count per type
  (D1); pace is that of its slowest type, and fighting, reach and
  pressure are sums over its types. Garrisons stay untyped.
- **Eight orders, up from six** (D26): recruiting and reinforcing name
  counts per type, and armies can be split and merged in the field.
- **Supply** (D14, D27–D30): an army is supplied while land joined to
  its capital lies within eight hexes of it. Cut off, a sixteen-tick
  stock drains, and then the army shrinks by a tenth a tick. The capital
  is the only source. An army that sprints ahead of the land it claims
  is on its stock.
- **Hex ownership widens from one byte to two**, which lifts the limit
  of 127 realms over a world's life to 65,535. One snapshot version
  per round: 6, 7 and 8.
- **The frozen web client keeps running** as a developer reference on a
  compatibility default, for worlds whose realm ids fit one byte.
- A world of pure infantry plays exactly as today once unit types land;
  supply then changes it on purpose.

Balance is the hard part, and there are no players and no client to
playtest with until Phase 4. The rules are pinned by eleven scripted
wars in sim tests that assert orderings, not exact numbers, and every
tuning value is a starting value for a playtest round after parity.

Three rounds: ownership, unit types, supply. Each is planned against the
code the round before leaves. A fourth, a follow-up
for two later rulings and repairs, was added on 2027-01-01.

- **Round 1 — two-byte ownership (round 10): done 2026-12-27.** Plan:
  `docs/superpowers/plans/2026-12-26-unit-types-round-10-ownership.md`.
  Five tasks merged with CI green, and Georg checked the frozen web
  client on a fresh local world: the map draws, a recruit and a move go
  through, a tick runs. Snapshot version 6; hex ownership holds realm
  ids up to 65,535.
- **Round 2 — unit types (round 11): planned.**
  `docs/superpowers/plans/2026-12-27-unit-types-round-11-unit-types.md`.
- **Round 3 — supply (round 12):** planned after round 11.
- **Round 4 — follow-up (round 13):** designed 2027-01-01 in
  `docs/superpowers/specs/2027-01-01-phase-1b-follow-up-design.md`:
  rulings D38 and D39, and the defects the reviews of rounds 11 and 12
  met in older code. No new snapshot version.

Exit: the sim and order intake carry composition and supply end to end,
the scripted wars pass, and `/api/v1` can be specified from section 9 of
the design.

### Phase 1c — Steward (Epic 15)

After Phase 1b. A pure function in `sim` that turns a realm's
*directive* — a goal and a strategy — into orders, for human and AI
realms alike (D13, D19, D21).

- A pathfinder and a threat assessment in Kotlin, in `sim`. Neither
  exists outside the web client today. The pathfinder is the first task,
  so that Phase 2 can build its fixtures on it.
- Directives: the goals *Hold*, *Grow*, *Take*, *War* and *Build up*,
  and a strategy of a few settings. The spec fixes the exact fields,
  because Phase 2 puts them in `/api/v1`.
- The three standing duties before any goal: defence, supply, strength.
- How the steward and orders given by hand interleave.
- Scripted wars of steward against steward, which are also the balance
  signal Phase 1b lacks (risk 8).

Exit: two stewards with different directives fight a scripted war to a
conclusion in a sim test, with no network and no client, and the same
inputs give the same war.

### Phase 2 — Restructure and the backend for game clients

- Rename `server/` → `backend/`; create `protocol/`, `game/`, `admin/`,
  `site/` with their gates; update `CLAUDE.md`, the Dockerfile and
  compose.
- `/api/v1` with token auth, the version handshake, per-empire reports,
  army composition and typed orders (from Phase 1b), layered world data with the generation key bumped on regenerate, the
  relief layer, and the visual seed.
- Port the narrative to Kotlin, test cases first. The ported cases are
  the proof of the port. The legacy client is frozen and keeps its own
  `story.ts` on the unversioned routes until it is deleted.
- The golden fixtures in `protocol/` for chunks, meta, reports, routes,
  danger and blocked reasons, generated from the pathfinder and threat
  assessment Phase 1c built in `sim`.
- Sign-up through the private invitation link with a username and a
  password, the choice at first login between founding a realm and
  inheriting one, and abdication (D20, D16, D22). E-mail addresses come
  with Phase 2c. Until Phase 2b there are no AI realms to inherit, and
  an abdicated realm is kept by its steward alone.
- Directives in `/api/v1`, in the shape Phase 1c's spec fixed. From
  here on `/api/v1` grows by additions only; a breaking change needs
  `/api/v2`.
- Admin API v1 with admin roles and the four additions of section 5.
- A second store that needs nothing installed, behind the same
  repositories, with the backend's tests run against both; and the
  standalone run mode of section 5 (D31), which is also the server app
  (D36): the same program kept running, or opened to the local network
  (D33, D34).
- A clock the local player controls: stopped with the game by default,
  running on when the server is kept up, and a faster pace on request
  (D33). The tick pipeline is untouched; what changes is when the
  scheduler fires.
- Moving a world out and in, without personal data or secrets (D35).
- First boot without command-line steps, the first admin, and a server
  that refuses to start on the development secrets unless it is told it
  is a development stack (D32).

Exit: a client that knows nothing but `protocol/` can log in, load the
world, submit every order type, and read its own tick story; a test
client that implements the planning aids passes the fixtures; the
backend starts on a machine with no PostgreSQL and no set-up step,
makes a world and serves that same client; and a world taken out of
that backend and put into the PostgreSQL one, and back, ticks on to the
same state as one that never moved.

### Phase 2b — Rulers and the living world (Epic 15)

After Phases 1c and 2. Backend only.

- `Ruler` with two implementations: a scripted one for tests, local
  development and any world without an API key, and one that calls
  Claude through the official Java SDK with a fixed output schema.
- An early measurement task: real token counts and cost for the starting
  model (Claude Opus 5.6, D23) and one cheaper candidate.
- The spend meter and the monthly cap (D18). Every failure of a ruler
  call, the cap included, means the last stored directive stays. The
  key and the cap can be the host's or a standalone player's own (D37),
  stored outside the world.
- Personas, the chronicle, letters and their routes in `/api/v1`.
- The AI population, the regent, the end of a regency and inheritance
  (D16, D22).

Exit: a local world of scripted rulers runs for a simulated month with
realms falling and being replaced, a regent taking over and handing
back, and letters delivered; and the same world with the Claude ruler
stops thinking at the cap and keeps ticking.

### Phase 2c — Notifications (Epic 15)

A side lane after Phase 2. `Notifier` with e-mail and ntfy behind it;
e-mail addresses on accounts with verification and password reset; the
per-player choice of which event goes to which channel; the digest; the
admin notices (new account, spend warnings). Verified against a mail
catcher in the compose stack — real delivery waits for Phase 8.

Exit: every notification event reaches a local inbox and an ntfy
subscription, an address can be deleted on request, and no address
appears in a log or a fixture.

### Phase 3 — Client foundation

Networking and login; the choice of server — official, an address, or
standalone — and starting and stopping the local backend (D31, D32);
token storage; chunk streaming; camera, zoom and the
band framework; terrain and water for L0–L2; the control field and border
ink; rivers, bridges, ranges and passes; cities, capitals, garrisons and
armies as placeholder models; the automation bridge and scenario capture
as first-class features.

Exit: you can log in, fly over a world on the local stack at every zoom,
and watch a tick land; and you can do the same standalone, with nothing
running but the game.

### Phase 4 — Gameplay parity

Selection; every order type (eight after Phase 1b, with splitting and merging)
with the planning aids (path preview,
cost, ETA, danger, threat, blocked reasons) passing the fixtures; the
order queue and confirmation; tick report, log and story; empire panel
and scoreboard; legend and help; the tutorial; respawn; password change;
news; keyboard play. The parity checklist is written from the legacy
client's test names, so nothing ruled on before is silently lost.

Beyond parity, from Epic 15: the goal and strategy panel with the
steward's switch and per-army exemption (D21), the letters inbox, the
chronicle, notification settings, and in-client and OS notifications
(D17).

For standalone play (D31): starting a new world from the client and
saved worlds; the controls over time — keep the server running, speed
time up (D33); opening a world to friends on the local network and
closing it again (D34); taking a world out and bringing one in (D35);
and where the player puts in a Claude API key and its cap (D37).

Exit: a full war can be played on the local stack without opening the
legacy client, and a realm can be left on a goal and found looked after
a simulated week later; and the same war can be played standalone
against stewarded realms.

### Phase 5 — Rich detail and unit zoom

The asset pipeline (import, LOD variants, attribution manifest enforced in
CI); props and buildings for L2; a figure per unit type, animation and
heraldry for L3;
battles, sieges and marches shown in the world rather than only in the
log; water, light and ambience; sound.

Exit: R2, R3 and R4 are true on screen, within the measured budgets.

### Phase 6 — Admin GUI

After Phase 2; the Epic 15 rows after 2b and 2c. Scope as in section 5,
plus taking a world out and bringing one in (D35). Verified with its
Playwright suite against the local stack.

### Phase 7 — Homepage and distribution

7a (after Phase 2 has created `site/`): the site, on GitHub Pages,
without downloads at first; the privacy note follows Phase 2b. 7b (after Phase 4): tagged
release workflow that builds the three clients, attaches them to a GitHub
Release, and updates the site's download links; in-client "update
available" prompt driven by the handshake; signing per D9, with the
install notes tested on a clean machine per system. The same tagged
workflow publishes the server (D32): the Docker image, the server
app (D36) and the compose file, with the self-hosting guide on the site,
tried once from nothing on a clean machine. The desktop builds carry the
backend for standalone play (D31). Two things to settle in this phase's
plan: Actions is limited to GitHub's own actions, so the image is built
with the plain `docker` command unless Georg widens that setting; and
publishing an image needs a token that may write packages, in the
release workflow only.

From 7b the game can be played by anyone who downloads it, standalone or
on a server of their own, before anything is hosted. D7 is unchanged:
the official server still waits for Phase 8.

### Phase 8 — Cutover

Choose hosting (D7); deploy backend and admin — the official server is
one deployment of the published image (D32); generate a fresh world
from a new, random seed; set up the mail sender and the Claude API key
with its cap (D17, D18);
run a playtest round on the new client; delete `client/`, the game's
static-file route, the unversioned API and the token-only `/admin/*`
routes once the watchdog uses the new ones; move `release-notes` to the
site; delete the manifest, the service worker, the VAPID keys and the
push route with the client (D17); rewrite the README and `CLAUDE.md`;
re-enable the watchdog against the new health endpoint.

## 8. Going public: a fresh repository

Georg's ruling (D8): the public repository,
`georglundesgaard/extra-reality`, starts from one commit. The private
repository, `georglundesgaard/xr`, stays private and keeps its name, its
commits and its 1,084 issues and PRs; it is archived read-only once work
has moved. Nothing of its history, its tracker or its commit
metadata is published.

### 8.1 What the fresh start settles, and what it does not

| Concern | With a fresh repository |
|---|---|
| Names and e-mail addresses in commit metadata | Not published. The first commit and Georg's later ones use his GitHub no-reply address. |
| Issue, PR and review history | Not published. |
| Screenshot evidence in the private screenshots repository | Not published; the new repository gets a public one when its first UI PR needs it. |
| Secrets in history | No history to carry them. The published tree is scanned on its own (clean on 2026-12-26, one throwaway test key pair aside). |
| Seeded test logins written out in documents | **Fixed** before publishing (8.2, S1). |
| Agents reading strangers' text | **Still applies** — the trusted-authors rule is in `agent-protocol.md` and the repository settings are in place; the role prompts still have to repeat the rule (8.3). |
| References to the old tracker | **Still there** — about 2,700 `#NNN` references in 173 files point at issues nobody outside can read; `docs/HISTORY.md` says how to read them (8.2, S4). |

### 8.2 Changes to the tree before it was published

Made as ordinary commits in the private repository first, so they were
reviewed as a diff and the private `main` and the public first commit
are the same tree.

- **S1 Seeded logins.** The literal test passwords left
  `deploy/README.md`, `deploy/docker-compose.yml`, `agent-protocol.md`,
  the playtester spec and the usage text in `Main.kt`, replaced by a
  placeholder form; the test fixtures were changed with them so the old
  values appear nowhere in the tree. From here on a hosted environment
  takes its seeded users from a secret, never from a value that is
  written down in the repository.
- **S2 Repository name.** Of 26 references to `georglundesgaard/xr`, 24
  became the new name and two stay on purpose, in this section; links
  into the private tracker became plain text; the 7 references to the
  screenshots repository name its public successor, which does not exist
  yet.
- **S3 Hostnames.** The two Railway hostnames (five mentions) left the
  tree: the watchdog reads its target from a repository variable, and the
  agent documents say "the dev world" without an address.
- **S4 Old issue numbers.** Left as they are, with one note in the
  README and a `docs/HISTORY.md`: numbers up to #1084 refer to the
  private development tracker. A mechanical rewrite to a prefixed form is
  possible later but was not worth delaying the launch for, and has to
  avoid the hex colours that look the same.
- **S5 Role identities.** The role e-mail aliases and SSH alias names in
  `CLAUDE.md` and the agent documents stay; they were made to be visible.

### 8.3 Procedure

Steps 1–6 were carried out on 2026-12-26.

1. **Done.** S1–S3 and the S4 note committed in the private repository;
   gates green (server 199 tests, sim 209, watchdog 11, dashboard 102).
2. **Done.** The resulting tree scanned with the secret scanner and
   searched for e-mail addresses, hostnames, the old passwords, the
   production world seed and the launch players' names: clean, the
   throwaway test key pair aside.
3. **Done.** `georglundesgaard/extra-reality` created private and given
   one root commit, `b9758fa`, holding exactly the private `main` tree
   and authored with the no-reply address.
4. **Done.** Actions switched off for the whole repository; workflow
   token read-only; labels recreated; wiki off. After the flip: ruleset
   `protect-main` (no deletion, no force-push), secret scanning and push
   protection on.
5. **Done.** Verified without credentials at the moment of the flip: MIT,
   one root commit, one branch, no issues.
6. **Done.** Public.
7. Still to do:
   - **Fresh clones only.** A clone of the private repository carries its
     whole history, and any branch pushed from one to the public
     repository publishes that history. Never add the public repository
     as a remote in an old clone. The `agent-loop` skill refuses to start
     unless the clone's root commit is `b9758fa`.
   - Re-file the surviving backlog (section 10) in fresh words under the
     trusted account, with the old-to-new table in `docs/HISTORY.md`;
     recreate milestones as rounds are planned.
   - **Done 2026-12-26.** The trusted-authors rule is repeated in each
     role prompt.
   - **Done 2026-12-26.** Actions is on with CI (task 0.5): approval
     required for every outside contributor, and the watchdog workflow
     has lost its schedule until something is hosted again.
   - The `XR_BASE_URL` and `XR_DEV_URL` repository variables are unset;
     nothing is hosted.
   - The public screenshots repository named in the documents does not
     exist yet; create it with the first UI PR.
   - `.railway/railway.ts` already names the public repository, which has
     no `production` branch. Do not run `railway config apply` before
     Phase 8.
   - Archive the private repository on GitHub. Its `CLAUDE.md` and
     `agent-loop` skill already say it is archived; GitHub does not yet.

The name `extra-reality` matches the Gradle root project. `xr` was not
reused: that would have meant renaming the private repository first,
after which every existing clone's `origin` would silently have pointed
at the public one.

## 9. Workflow changes

| Today | After |
|---|---|
| One client gate (`vitest`, `tsc`, `vite build`). | One gate per part (section 5 table); a PR runs the gates of the parts it touches. |
| Screenshot pass on UI PRs, with Playwright installed ad hoc by the agent. | **Game:** scenario capture — the client runs a named scripted scenario and writes frames; where that can run (a CI runner with a GPU or software renderer, or only a developer machine) is a Phase 1 finding. **Admin and site:** Playwright, now as a committed suite. The rule itself is unchanged: UI changes ship with frames. |
| Playtester drives a browser against the dev world. | Playtester drives the client through the automation bridge against a local stack, until there is a hosted world again. |
| Railway preview deploy is the only PR check. | GitHub Actions is the check. Previews return, if at all, in Phase 8. |
| `r<round>-task-<n>-<slug>` branches, verdict comments, coordinator merges. | Unchanged. |

The automation bridge is a debug-build-only local interface that lets a
script query what is on screen, inject input and capture a frame. It is a
Phase 1 exit criterion and a Phase 3 deliverable because without it the
reviewer and playtester roles go blind.

## 10. What happens to the open backlog

The 33 open issues and one open PR live in the private tracker, which is
archived. Nothing is closed or kept open there; the question was what is
written anew in the public repository. Georg approved this triage on
2026-12-26, and the six issues were filed the same day
(`docs/HISTORY.md` has the old-to-new table).

| In the public repository | From the private tracker |
|---|---|
| **Not carried over** — web-client layout work that dies with the web client. | #986 and PR #996, #1040, #950, #833, #733 |
| **Open questions for the Phase 2 narrative spec.** Both are about what the game says, which moves to the backend. | #769 (the siege countdown's wording when the defender outweighs the besieger; same root as the stalled sieges), #1027 (when a blocked-reason sentence is shown) |
| **Open questions for the Phase 4 spec.** All were still drafts, so they arrive as questions, not as settled requirements. | #907 (finding things in the log), #1036 (showing what a disband saves), #674 (moving several armies as one), #872 (warning before an attack arrives — needs server work and a ruling, since rivals' paths are private), #1045 (explaining why notifications cannot be enabled in a private window; goes with the opt-in page under D6) |
| **Filed as open issues** — rules and server, independent of which client exists. | #946 → **#1** (sieges stall; needs a ruling on FrontPass), #463 → **#2** (garrison supply balance), #1031 → **#3** (restart placement ignores armies), #300 → **#4** (what a losing player does), #305 → **#5** (an auto-frontier order: a seventh order type, so it touches the client too), and the balance questions left open in #641 → **#6** (city income, discovery pace, bridge spacing) |
| **Not carried over.** | Playtest reports #1080–#1083; #781 and the rendering questions of #641, overtaken by the new renderer |
| **Future epics.** | #2–#11 of the private tracker are the founding spec's *Future directions* and the epics table; they are filed as issues only when one is picked up. Epic 5 is picked up now, as Phase 1b. |

In that table, numbers in bold are issues of this repository; all others
are the private tracker's.

## Founding-spec amendments

To be written into the founding spec as part of Phase 0, each marked with
this plan's date:

- *Core decisions → Forces:* armies gain a composition by unit type
  (D1): infantry, cavalry and siege troops, as roles and not as counters
  (D24, D25); "Unit types & doctrine" leaves *Future directions*, where
  scouts and fortress upgrades stay.
- *Core decisions → Platform:* desktop client for Windows, Linux and
  macOS replaces the browser client; mobile browsers leave scope (D5).
- *Architecture and Repository shape:* four deliverables; `server/`
  becomes `backend/`; `protocol/` is the contract.
- *API and protocol:* versioned API, bearer tokens, version handshake,
  layered world data, per-empire reports, the WebSocket as a true
  doorbell; the server no longer hosts the game client.
- *Graphics and art assets:* imported CC0 and CC BY models are allowed
  for props and figures; terrain remains generated from world data; the
  "near-pixel aesthetic" survives as the L0 band, not as the whole game.
- *Out of scope for v1:* the line "native mobile apps (mobile browser
  support is in scope)" turns around — mobile browsers leave scope, and
  native mobile stays out until an export epic takes it up.
- *Scale:* "5–20 empires, invite-only" becomes a world of many AI realms
  (20 by default, up to 100) that players join by a private invitation
  link (D12, D18, D20).
- *Rules:* "no diplomacy mechanics in v1 — diplomacy happens outside the
  game" becomes letters inside the game, still without mechanics (D15);
  armies gain supply (D14, D27–D30).
- *Accounts:* "username + password, no registration or email flows"
  becomes sign-up by invitation link, and an e-mail address that the
  player adds and verifies to be notified and to reset a password
  (D17, D20).
- *Winning:* still no victory. Elimination stays real; a realm can also
  be left to a regent, abdicated, or inherited (D16, D22).
- *Core decisions → Platform, and Scale:* one hosted world among friends
  becomes three ways to play — the official server, a server anyone
  hosts for themselves, and standalone on one machine against AI realms
  (D31, D32).

## Risks

1. **Art is the hard part, and agents are weakest at it.** Rich detail
   needs models and animation that no test can judge. Mitigation: the
   look is locked on real assets in Phase 1; Phase 5 builds from
   consistent kits; Georg reviews frames, as he does today.
2. **Verification goes blind.** If scenario capture and the automation
   bridge slip — or turn out not to run in CI at all — reviewers approve
   on green tests alone, which has missed visible bugs here before.
   Mitigation: both are exit criteria of the spike, not follow-ups.
   Both held in the spike (criteria 5 and 6); Phase 3 builds them as
   features of the client.
3. **Rulings are lost in the port.** Some 1,575 client tests encode
   decisions nobody remembers individually, and their fixtures cannot be
   reused as they are. Mitigation: tests are ported before code, and the
   parity checklist is generated from test names.
4. **Rules drift between backend and client.** Mitigation: golden
   fixtures from a Kotlin reference; the backend refuses what it does not
   agree with.
5. **A long rewrite with no players.** Nothing is playable before Phase 4
   and nothing is hosted before Phase 8. Mitigation: Phase 3 ends in
   something Georg can open and fly over; richness comes after parity,
   not before. Standalone play (D31) shortens the wait: from Phase 7b
   friends can play without anything being hosted.
6. **A public repository with autonomous agents.** Covered in 8.1 and
   8.3; no role loop starts on the public repository before the prompts
   carry the rule.
7. **Phone check-ins disappear** until an export for phones exists (D5).
   This changes how the game is played, not just where. Notifications
   reach phones through ntfy (D17), and the steward (D21) is what makes
   not checking in survivable.
8. **New rules with nobody to play them.** Unit types change combat and
   economy while there are no players and no client. Mitigation: scripted
   wars in the sim pin the behaviour; tuning stays open until a playtest
   round after parity; the model is the smallest one that is real (a
   count per type), not regiments with their own state.
9. **The seed and the reports.** Publishing the code turned two
   conveniences into leaks (section 2, finding 4). Mitigation: both are
   closed in Phase 2, before anything is hosted again.
10. **A language model in the loop.** Cost that nobody has measured,
    refusals, letters as a way to try to steer a ruler, and output no
    unit test can judge. Mitigation: the model only ever picks a goal and
    a strategy from a fixed schema and the steward does the rest within
    the rules; the cap is enforced by the backend; a scripted ruler
    stands in everywhere a test or a local stack runs; cost is measured
    as the first thing Phase 2b does.
11. **Three new rule systems before any player.** Unit types, supply and
    stewards all change how a war goes, and Phase 4 is the first time a
    person plays. Mitigation: steward-against-steward wars in sim tests
    are the only balance signal until then, so they are an exit
    criterion of Phase 1c, not a nice-to-have.

12. **Two stores.** A backend that runs on PostgreSQL and on a store
    for standalone play can come to behave differently on each.
    Mitigation: one set of repository tests, run against both in CI;
    the sim's snapshot stays the same opaque bytes in either.
13. **A server inside a game.** A Java runtime in the desktop download,
    a child process started from the engine, and unsigned builds on
    macOS and Windows (D9) are all untried here. Mitigation: spike
    criterion 10 measures them before Phase 2 builds on the idea; if it
    fails, D3 is reopened with D31 on the scale. It did not fail: the
    child process starts, serves and stops on macOS and Linux as built.
    What is left of this risk is Windows on a machine with a GPU, and
    what an unsigned download takes to open on macOS and Windows.
14. **Other people's servers.** A published image gets installed
    carelessly, runs old versions, and its hosts expect help.
    Mitigation: the image refuses the development secrets and needs no
    command-line set-up; the handshake names the client a server needs;
    the guide says what is not offered (D11).
15. **A game that opens a port.** A world opened to the local network
    (D34), or a server kept running after the game has closed (D33),
    turns a player's machine into a host without their having set out
    to be one. Mitigation: both are choices the client asks about and
    shows afterwards; loopback is the default; nothing listens on the
    network without a way in for friends that is not the launch secret.
16. **A world file is a world's secrets.** A world that moves (D35)
    carries its seed, and could carry accounts. Mitigation: only the
    admin can take a world out; the format has no place for password
    hashes, addresses, tokens or API keys, and a test says so.

## Next steps

1. Phase 1b has its design, its first round (two-byte ownership) is
   done and its second (unit types) has its plan. Phase 0 is done.
   Phase 1 (the spike) is done, D3 is confirmed and D4's direction
   stands, with KayKit as the figure kit; the machine the budgets are
   measured on and signing (D9) wait for Georg. Task
   issues are created under a new milestone per round.
2. Epic 14's GitHub issue is opened when the first of those plans lands.
3. The open questions of section 10 are picked up by the Phase 2 and
   Phase 4 specs.
4. Phases 1c, 2b and 2c (Epic 15) follow the living-world design. Phase
   1c's spec must exist before Phase 2's, because it fixes the shape of
   a directive.
5. Standalone play and self-hosting (D31–D37) have no design of their
   own. The spike took criterion 10, and its findings are listed under
   *What the spike hands on*; Phase 2's spec takes the
   store, the run mode, the clock, the local network, moving worlds and
   first boot; Phase 4's takes what the player sees of them.
