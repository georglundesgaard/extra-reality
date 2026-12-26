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
repository.

**Architecture:** The deterministic Kotlin `sim` and the Postgres-backed
Ktor server stay; the server becomes a versioned game API plus an admin
API and stops hosting a web client. A new native client renders the same
hex world through a fixed-angle camera with zoom-banded level of detail.
Admin GUI and homepage are two small web apps. The existing web client is
frozen, kept as the behavioural reference until the new client reaches
parity, then removed.

**Tech Stack:** Kotlin + Ktor + PostgreSQL (kept). Desktop client:
**recommended Godot 4, to be confirmed by the Phase 1 spike**. Admin GUI:
TypeScript + Vite + Vitest + Playwright (the toolchain already here).
Homepage: static site on GitHub Pages. CI and release builds: GitHub
Actions.

**Spec:** none yet. This document carries the design decisions until the
phase specs exist; it amends the founding spec
(`docs/superpowers/specs/2026-08-18-extra-reality-design.md`) where listed
under *Founding-spec amendments*.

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

Everything else in this document is a proposal. Section 3 lists the
decisions that are Georg's to confirm, each with the default this plan
assumes.

## 2. Where the code stands

Snapshot of `main` at `a36e6de` (last commit 2026-10-03). The hosted dev
and production environments are switched off to save money, so there are
no live players and no protocol-compatibility obligation during the
rewrite.

| Part | Size | What it is | What the rewrite does to it |
|---|---|---|---|
| `sim/` | 3,300 lines main, 3,800 test | Pure Kotlin tick pipeline over flat arrays: `MapGen`, `Rivers`, nine passes, snapshot codec. Hex grid, odd-r rows. Forces are `Army(strength: Int)` and `Garrison(strength: Int)`. | **Kept unchanged.** The rewrite is about presentation and packaging, not rules. |
| `server/` | 4,200 lines main, 5,000 test | Ktor: cookie-session auth, `/world/meta`, `/world/chunks/{cx}/{cy}` (64×64 binary), `/world/report/*`, `/orders`, `/respawn`, `/auth/*`, `/push/subscription`, WebSocket `/events` doorbell, bearer-gated `/admin/*` (status, accounts CRUD, world restart/regenerate), and static hosting of the built web client. | **Evolved in place** into `backend/`: versioned game API, token auth, admin API with real logins, version handshake, no static client. |
| `client/` | 14,650 lines src, 25,000 test (about 1,575 tests) | Vite + PixiJS 8. Two render modes, far and near, switched at one zoom threshold. DOM UI (toolbar, panel, drawer, legend, log). Client-side order building, pathfinding, cost, ETA, danger, and the tick story (`ui/story.ts` 1,490 lines, `story.test.ts` 3,545 lines). PWA manifest, service worker, web push. | **Frozen now, removed at cutover.** Its tests are the written record of the UX rulings made over nine rounds; they are ported, not discarded (Phase 2). |
| `tools/dashboard` | small Node app | Agent-orchestration dashboard (dev only). | Untouched. Not the admin GUI. |
| `deploy/`, `.railway/` | Dockerfile, compose, Railway IaC | One image: server + built web client. | Image loses the client stage; compose stays the local stack. Hosting is re-decided at cutover. |
| CI | one scheduled workflow (now disabled) | There is **no test CI**: the only PR check was the Railway preview deploy. | Real CI on GitHub Actions (Phase 0). |

Three findings shape the plan:

1. **The rules are duplicated in the client.** `client/src/pathfind.ts`,
   `cost.ts`, `eta.ts` and `danger.ts` re-implement sim rules in
   TypeScript, and `story.ts` turns report events into prose on the
   client. A second client in a third language would triple that. The
   backend must own what the game *says*, and shared fixtures must pin what
   clients *compute*.
2. **The agent workflow assumes a browser.** The screenshot pass and the
   playtester both drive the client with Playwright. A native client
   breaks both unless it ships its own automation hook from day one.
3. **Phone play is load-bearing today.** The game is designed around
   checking in a couple of times a day; a large share of the polish
   backlog is 320 px phone work. A desktop-only client removes that
   (decision D5).

## 3. Decisions to confirm

Defaults below are this plan's assumptions, chosen so work can start.
Each is Georg's to overturn; the last column says what moves if he does.

| # | Question | Default assumed here | If decided otherwise |
|---|---|---|---|
| D1 | What is an "individual unit"? The sim has only a strength number per army. | **Figures are presentation.** An army of strength *S* is drawn as a deterministic number of figures; selecting a figure selects its army. The sim is untouched. Real unit types stay Epic 5. | Unit types in the sim pull Epic 5 into the critical path: new orders, battle rules, snapshot version, and a balance round before any client work on units. |
| D2 | Does the grid change? | **No.** Same hex grid; "isometric" is a fixed-angle orthographic camera over it. | A square/diamond grid rewrites `Hexes`, `Rivers`, `Corners`, `MapGen` and every snapshot. Not recommended. |
| D3 | Client technology. | **Godot 4**, gated by the Phase 1 spike (section 4). | See section 4 for what each alternative keeps and costs. |
| D4 | Where does the art come from? | **Procedural terrain from world data, plus CC0 model kits** for props and figures; CC BY accepted with per-file attribution; no NC/ND. Look: a tabletop diorama of painted miniatures on a campaign map, which is where the game's Mighty Empires inspiration comes from. | Commissioned or hand-made art changes cost and schedule, not architecture. A 2D sprite look changes Phase 1's spike and Phase 5's asset pipeline. |
| D5 | What happens to browser and phone play? | **Desktop first.** The web client is frozen now and removed at cutover. Phones return later as a mobile export of the same client (new epic), not as a second codebase. | Keeping a web client alive means maintaining two clients and keeps `client/` in every round's scope. |
| D6 | How do players hear about attacks when the client is closed? | **Keep web push, move the opt-in to the homepage** (a small "notify me" page reusing `sw.js` and `Push.kt`); the desktop client adds OS notifications while running. Open inside this default: a page on GitHub Pages calls the backend from another origin as a logged-in player, which the cookie model does not allow today; the Phase 7 spec must settle that (token login on the page, or the backend serving that one page). | Dropping push removes `Push*.kt`, `sw.js` and the VAPID config; e-mail or a chat webhook would be new work. |
| D7 | Where does it run, and what may cost money? | **Nothing hosted is required until cutover.** Every phase is verifiable on the local compose stack; homepage on GitHub Pages; builds on GitHub Actions; backend hosting chosen in Phase 8. | An always-on dev world earlier restores the old playtester loop sooner, at a monthly cost. |
| D8 | Public with full history, or a fresh repository? | **Decided by Georg, 2026-12-26: a fresh public repository with no history.** The private repository (`georglundesgaard/xr`) stays private as the record. Carried out the same day — section 8. | — |
| D9 | Code signing for macOS and Windows. | **Ship unsigned to invited friends first**, with install notes; sign when the audience widens. | Signing needs a paid Apple Developer membership and a Windows certificate, and adds secrets to the release workflow. |
| D10 | Who writes the player-facing text? | **The backend.** Story lines, threat sentences and blocked-order reasons are composed server-side and sent as text plus the structured facts behind them. | Client-side prose means porting `story.ts` to the client language and re-porting it for every future client. |

## 4. Client technology: three approaches

Requirements the choice has to meet: native builds for three desktop
operating systems; continuous zoom from the whole continent to one figure
over a world of 175,000 hexes today and 1,000,000 by design; rich,
animated detail at the near end; testable and screenshot-able by agents
without a human at the keyboard; MIT-compatible.

| | A. Game engine (Godot 4) | B. Web tech in a desktop shell (Electron + WebGL) | C. Kotlin/JVM (libGDX) |
|---|---|---|---|
| Reuses from today | Nothing in the client. Sim and server untouched. | The DOM UI, order logic and most of the existing tests; Playwright keeps working. Renderer is rewritten either way. | `sim` as a library inside the client: no duplicated path, cost or ETA rules, and an offline sandbox for free. |
| Rendering toolkit | Scene system, GPU instancing, animation, shaders, particles, audio, asset import with LOD — built in. | Assembled from libraries; a lower ceiling and more code to own. | Low-level: scene management, LOD, animation blending are ours to write. |
| Desktop packaging | Export templates for all three; small self-contained binaries. | Works, large bundles; a native-webview shell is smaller but uneven on Linux. | JVM bundled per platform; workable, heavier. |
| Agent workflow | Text scene files and scripts; headless test runs. Screenshot pass and playtester need a new automation hook. | Unchanged. | Unit tests fine; screenshots need the same new hook as A. |
| Later phone play (D5) | Same project exports to mobile. | Same code runs in a browser. | A second, different effort. |
| Main risk | A new language and toolchain for every agent; the browser-based verification habits must be rebuilt. | "Thick client" in name; richness at the unit level is the hardest thing to reach here. | Building an engine instead of a game. |

**Recommendation: A.** R2–R4 are graphics requirements, and they are the
reason for the rewrite; an engine is the tool built for them. B is the
fallback if the spike shows the workflow cost of A is too high. C is
attractive for rule-sharing but spends the rewrite on infrastructure.

This is a judgement from the requirements, not a measurement. Phase 1
exists to replace it with one.

## 5. Target architecture

```
                 ┌──────────────────────┐        ┌──────────────────────┐
                 │  Desktop client      │        │  Homepage (static)   │
                 │  game/               │        │  site/               │
                 │  Windows·Linux·macOS │        │  downloads · news ·  │
                 └──────────┬───────────┘        │  notify-me opt-in    │
       /api/v1  REST + WS   │                    └──────────┬───────────┘
       bearer token,        │                               │ /api/v1/push
       version handshake    │                               │
                 ┌──────────▼───────────────────────────────▼───────────┐
                 │  Backend  backend/                                   │
                 │  game API · narrative · order intake · tick scheduler│
                 │  admin API (/admin/api/v1, admin logins)             │
                 └──────────┬───────────────────────────────┬───────────┘
                            │ in-process                    │ same origin
                 ┌──────────▼───────────┐        ┌──────────▼───────────┐
                 │  sim/  (unchanged)   │        │  Admin GUI  admin/   │
                 └──────────┬───────────┘        │  served by backend   │
                 ┌──────────▼───────────┐        └──────────────────────┘
                 │  PostgreSQL          │
                 └──────────────────────┘
```

### Repository layout

| Directory | Contents | Gate |
|---|---|---|
| `sim/` | As today. | `./gradlew :sim:test` |
| `backend/` | Today's `server/`, renamed. Game API, admin API, narrative, persistence. | `./gradlew :backend:test` |
| `protocol/` | The contract: OpenAPI document for both APIs, the binary chunk format, and golden fixtures (requests, responses, chunks, paths with costs) generated by backend tests and consumed by client tests. | Fixture drift check in CI |
| `game/` | The desktop client project. | Engine unit tests headless + scenario capture |
| `admin/` | Web admin GUI. | `vitest run && tsc --noEmit && vite build` + Playwright |
| `site/` | Homepage. | Build + link check |
| `client/` | Legacy web client, frozen. Deleted in Phase 8. | Today's client gate, only when touched |
| `deploy/`, `tools/`, `docs/` | As today. | — |

### Backend for game clients

- **Versioned surface.** Everything a game client calls lives under
  `/api/v1`. The current unversioned routes stay until `client/` is
  deleted, then go.
- **Token auth.** `POST /api/v1/auth/login` returns an opaque bearer token
  backed by a server-side session row, revocable per device. Cookie
  sessions remain only for the admin GUI (same origin).
- **Version handshake.** Clients send their version and protocol number;
  `GET /api/v1/meta` returns the minimum and latest client versions and the
  download URL. Below the minimum, every call answers
  `426 Upgrade Required`. A desktop client cannot be force-refreshed the
  way a web page can, so this ships with the first API version.
- **World data in layers.** Static per-world layers (terrain, river edges,
  a visual elevation layer derived from the seed) are immutable and cached
  for the life of the world. Dynamic layers (owner, control) change per
  tick, as today. The WebSocket stays a doorbell.
- **Narrative on the server (D10).** A `narrative` package turns
  `ReportEvent`s into player-facing lines, and answers order previews
  (blocked reasons, threat on arrival, upkeep). The cases in
  `client/test/story.test.ts` and its neighbours are ported to Kotlin
  first, as the failing tests.
- **Client-computed rules are pinned.** Path preview has to follow the
  cursor, so the client keeps a local pathfinder. `protocol/` carries
  golden path-and-cost fixtures emitted by the sim's own `Traversal`; the
  client's implementation must reproduce them. The backend stays
  authoritative at order intake, as today.
- **Admin API.** `/admin/api/v1`, authorised by an admin role on accounts.
  The shared `ER_ADMIN_TOKEN` remains for scripts and the watchdog.

### Admin GUI

A small TypeScript single-page app served by the backend at `/admin/`.
Scope for its first version, all of which the API already supports or
nearly so: server and tick status; accounts (create, disable, reset
password, link to empire); world operations (restart, regenerate, with the
confirmation the scripts have today); tick report browser; tuning in
effect; minimum client version and announcement text. A read-only world
map is a later addition, and a natural home for the legacy PixiJS far-mode
renderer.

### Homepage

Static site: what the game is, screenshots and clips, downloads per
platform (links to GitHub Releases), news (the existing
`client/release-notes` feed moves here), credits and licenses, link to the
repository, and the notification opt-in page (D6). Hosted on GitHub Pages
from this repository.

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
| L0 Strategic | under 6 | The campaign map: the control field as flat colour, border ink, coastline, rivers and ranges as lines, capitals and cities as icons, armies as banners. Today's far mode, redrawn. |
| L1 Regional | 6 – 24 | Relief: hills and ridges have height, forests are canopy masses, water has depth; cities are clusters; armies are a banner over a block. |
| L2 Local | 24 – 96 | Individual trees, houses, walls, bridges, roads at passes; armies are formations of simple figures; garrisons are towers with a wall. |
| L3 Unit | over 96 | Individual animated figures with equipment and empire heraldry, camp details, banners; a figure can be selected and names its army. |

**Rules the rendering must keep.**

1. *The blanket stays the heart.* The control field is readable in every
   band. Epic 13's rule carries over unchanged: territory darkens terrain,
   identity lives in the border ink.
2. *Everything visual is derived, nothing is stored.* Elevation, tree
   positions, building layouts and figure placement are deterministic
   functions of world seed, hex index, terrain and, for figures, army id
   and strength. Two players looking at the same hex see the same hex.
   The sim gains no presentational state.
3. *Figures are honest.* The number of figures is a fixed function of
   strength, so a bigger army looks bigger and a halved army visibly
   thins.
4. *Streaming, not loading screens.* Geometry is built per 64×64 chunk,
   the unit the backend already serves, and discarded when off screen.

**Budgets (to be confirmed or replaced by the spike).** 60 fps at 1080p
on a laptop with integrated graphics at 175,000 hexes; 30 fps at
1,000,000; no frame over 100 ms when crossing a band; cold start under
5 s; under 1.5 GB of memory.

## 7. Phases

```
Phase 0  Public-ready + freeze ──────────────┐
Phase 1  Client technology spike ──┐         │
                                   ▼         ▼
Phase 2  Restructure + game API ───┬──► Phase 6  Admin GUI
                                   │    Phase 7a Homepage (any time after 0)
                                   ▼
Phase 3  Client foundation: world + LOD
                                   ▼
Phase 4  Gameplay parity ──────────┬──► Phase 7b Release pipeline
                                   ▼
Phase 5  Rich detail + unit zoom
                                   ▼
Phase 8  Cutover
```

Phases 0 and 1 are independent of each other and can run at once. Phases
6 and 7a are side lanes for a second implementer. Each phase is one or
two rounds of the size this repository has run before (eight tasks or
so); round numbering continues from round 10.

### Phase 0 — Public-ready and freeze

Outcome: the repository can be made public without regret, has real CI,
and the legacy client is formally frozen.

| Task | Deliverable |
|---|---|
| 0.1 License and notices | `LICENSE` (MIT) — **done with this plan**. Add a third-party notice for assets (the game-icons.net SVGs are CC BY 3.0 and are not relicensed by MIT), `license` fields in the package manifests, and a README that states today's truth (not "Live") and the new layout. |
| 0.2 History scan | **Done 2026-12-26.** gitleaks over every commit on every ref, and over the text of all 1,084 issues and PRs and their 2,084 comments. Two findings, both the same throwaway push key pair in `PushTest.kt`, confirmed not to be the pair either hosted environment uses. Nothing to rotate. Repeat it on the day of the flip for whatever has landed since. |
| 0.3 Disclosure review | **Decided 2026-12-26 (D8): fresh repository.** |
| 0.4 Agent protocol for a public repo | Author-trust rule — **in `agent-protocol.md` since 2026-12-26** ("Trusted authors"); still to do: repeat it in each role prompt, and the repository settings of section 8.3. |
| 0.5 CI | GitHub Actions: sim and backend tests, legacy client gate, required on `main`. No secrets in PR workflows. |
| 0.6 Contributor documents | `CONTRIBUTING.md` (how the round workflow works, that outside PRs are welcome but agents will not act on them unprompted), `SECURITY.md`. |
| 0.7 Freeze and triage | `client/` marked frozen in `CLAUDE.md`; backlog triaged per section 10. |
| 0.8 Go public | The fresh-repository procedure of section 8, on Georg's word. |

### Phase 1 — Client technology spike

Throwaway code on a branch, no review process, time-boxed to one round.
Candidate A first; candidate B only if A fails a criterion.

Exit criteria, all measured against a real world served by the local
backend through today's chunk endpoint:

1. Continuous zoom from the whole continent to one figure, through all
   four bands, within the budgets in section 6.
2. The control field is readable in every band — judged by Georg from
   captured frames.
3. An army shows as figures at L3, the count follows strength, and
   clicking a figure selects the army.
4. One unit test runs headless in CI.
5. One scripted scenario produces the same frames twice.
6. A script outside the client can click a hex and read back what is
   selected (the playtester's future hands and eyes).
7. CI produces a runnable build for each of the three operating systems.
8. Three real assets from the proposed art sources are in the scene, so
   the look is judged on evidence.

Output: a decision record in `docs/superpowers/specs/` confirming or
replacing D3 and D4, the measured budgets, the frames, and the automation
approach. The spike code is not merged.

### Phase 2 — Restructure and the backend for game clients

- Rename `server/` → `backend/`; create `protocol/`, `game/`, `admin/`,
  `site/` with their gates; update `CLAUDE.md`, the Dockerfile and
  compose.
- `/api/v1` with token auth, the version handshake, layered world data
  and the elevation layer.
- Port the narrative: story, danger, blocked reasons and order preview
  move to Kotlin, test cases first. The legacy client is switched to
  consume the server's text, which proves the port against its existing
  tests before the TypeScript is deleted.
- Golden fixtures in `protocol/` for chunks, meta, reports and paths.
- Admin API v1 with admin roles.

Exit: a client that knows nothing but `protocol/` can log in, load the
world, preview and submit every order type, and read a tick's story.

### Phase 3 — Client foundation

Networking and login; token storage; chunk streaming; camera, zoom and the
band framework; terrain and water for L0–L2; the control field and border
ink; rivers, bridges, ranges and passes; cities, capitals, garrisons and
armies as placeholder models; the automation bridge and scenario capture
as first-class features.

Exit: you can log in, fly over the live world at every zoom, and watch a
tick land.

### Phase 4 — Gameplay parity

Selection; all six order types with path preview, cost, ETA and threat;
the order queue and confirmation; tick report, log and story; empire
panel and scoreboard; legend and help; the tutorial; respawn; password
change; news; keyboard play. The parity checklist is written from the
legacy client's test names, so nothing ruled on before is silently lost.

Exit: a full war can be played without opening the legacy client.

### Phase 5 — Rich detail and unit zoom

The asset pipeline (import, LOD variants, attribution manifest enforced in
CI); props and buildings for L2; figures, animation and heraldry for L3;
battles, sieges and marches shown in the world rather than only in the
log; water, light and ambience; sound.

Exit: R2, R3 and R4 are true on screen, within the measured budgets.

### Phase 6 — Admin GUI

After Phase 2. Scope as in section 5. Verified with Playwright against the
local stack.

### Phase 7 — Homepage and distribution

7a (any time after Phase 0): the site, on GitHub Pages. 7b (after
Phase 4): tagged release workflow that builds the three clients, attaches
them to a GitHub Release, and updates the site's download links; in-client
"update available" prompt driven by the handshake; signing per D9.

### Phase 8 — Cutover

Choose hosting (D7); deploy backend and admin; generate a fresh world;
run a playtest round on the new client; delete `client/`, the static-file
route, the unversioned API and the PWA manifest (the service worker has
moved to `site/` under D6, or is deleted with the rest if D6 drops push); close superseded issues;
rewrite the README and `CLAUDE.md`; re-enable the watchdog against the new
health endpoint.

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
| Seeded test logins written out in documents | **Still to fix** — they are in the tree (8.2, S1). |
| Agents reading strangers' text | **Still applies** — the trusted-authors rule is in `agent-protocol.md`; the role prompts and repository settings follow in 8.3. |
| References to the old tracker | **Still there** — about 2,700 `#NNN` references in 173 files point at issues nobody outside can read (8.2, S4). |

### 8.2 Changes to the tree before it is published

Made as ordinary commits in the private repository first, so they were
reviewed as a diff and the private `main` and the public first commit
are the same tree.

- **S1 Seeded logins.** The literal test passwords leave
  `deploy/README.md`, `deploy/docker-compose.yml`, `agent-protocol.md`,
  the playtester spec and the usage text in `Main.kt`, replaced by a
  placeholder form; the test fixtures are changed with them so the old
  values appear nowhere in the tree. From here on a
  hosted environment takes its seeded users from a secret, never from a
  value that is written down in the repository.
- **S2 Repository name.** The 24 references to `georglundesgaard/xr`
  become the new name; the 7 references to the screenshots repository
  point at its public successor.
- **S3 Hostnames.** The five Railway hostnames leave the tree: the
  watchdog reads its target from a repository variable, and the agent
  documents say "the dev world" without an address.
- **S4 Old issue numbers.** Left as they are, with one note in the
  README and a `docs/HISTORY.md`: numbers up to #1084 refer to the
  private development tracker. A mechanical rewrite to a prefixed form is
  possible later but is not worth delaying the launch for, and has to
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
5. **Done.** Verified without credentials: MIT, one commit, one branch,
   no issues.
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
   - Repeat the trusted-authors rule in each role prompt.
   - Actions stays off until task 0.5 adds CI. When it is switched on:
     approval required for outside contributors, and the watchdog
     workflow disabled or given `XR_BASE_URL` first — otherwise its
     schedule starts with nothing to probe and files alerts.
   - The `XR_BASE_URL` and `XR_DEV_URL` repository variables are unset;
     nothing is hosted.
   - The public screenshots repository named in the documents does not
     exist yet; create it with the first UI PR.
   - `.railway/railway.ts` already names the public repository, which has
     no `production` branch. Do not run `railway config apply` before
     Phase 8.
   - Archive the private repository.

The name `extra-reality` matches the Gradle root project. `xr` was not
reused: that would have meant renaming the private repository first,
after which every existing clone's `origin` would silently have pointed
at the public one.

## 9. Workflow changes

| Today | After |
|---|---|
| One client gate (`vitest`, `tsc`, `vite build`). | One gate per part (section 5 table); a PR runs the gates of the parts it touches. |
| Screenshot pass with Playwright on UI PRs. | **Game:** scenario capture — the client runs a named scripted scenario and writes frames. **Admin and site:** Playwright, unchanged. The rule itself is unchanged: UI changes ship with frames. |
| Playtester drives a browser against the dev world. | Playtester drives the client through the automation bridge against a local stack, until there is a hosted world again. |
| Railway preview deploy is the only PR check. | GitHub Actions is the check. Previews return, if at all, in Phase 8. |
| `r<round>-task-<n>-<slug>` branches, verdict comments, coordinator merges. | Unchanged. |

The automation bridge is a debug-build-only local interface that lets a
script query what is on screen, inject input and capture a frame. It is a
Phase 1 exit criterion and a Phase 3 deliverable because without it the
reviewer and playtester roles go blind.

## 10. What happens to the open backlog

Proposed triage, for Georg to apply in task 0.7.

| Fate | Issues |
|---|---|
| **Superseded by the rewrite** — web-client layout work with no successor. Close when the freeze is declared. | #986 and PR #996, #1040, #950, #833, #733, #1027 |
| **Carried forward as requirements** for the new client; close and reference from the Phase 4 spec. | #907 (find things in the log), #1036 (show what a disband saves), #674 (move several armies as one), #872 (warning before an attack arrives), #1045 (the push opt-in explains a private window; moves with the opt-in under D6, superseded if D6 drops push) |
| **Independent of the client** — sim and balance. Stay open; schedulable at any time. | #946 (sieges stall; still needs a FrontPass ruling), #769, #463, #1031, #300, #305 |
| **Read and close.** | Playtest reports #1080–#1083 |
| **Epics.** | #641 and #781 close: their open calibration questions are overtaken by the new renderer. #2–#11 stay as ideas. |

## Founding-spec amendments

To be written into the founding spec when Phase 0 lands, each marked with
this plan's date:

- *Core decisions → Platform:* desktop client for Windows, Linux and
  macOS replaces the browser client; mobile browsers leave scope (D5).
- *Architecture and Repository shape:* four deliverables; `server/`
  becomes `backend/`; `protocol/` is the contract.
- *API and protocol:* versioned API, bearer tokens, version handshake,
  layered world data; the server no longer hosts a client.
- *Graphics and art assets:* imported CC0 and CC BY models are allowed
  for props and figures; terrain remains generated from world data; the
  "near-pixel aesthetic" survives as the L0 band, not as the whole game.
- *Out of scope for v1:* "native apps" is removed from the list.

## Risks

1. **Art is the hard part, and agents are weakest at it.** Rich detail
   needs models and animation that no test can judge. Mitigation: the
   look is locked on real assets in Phase 1; Phase 5 builds from
   consistent kits; Georg reviews frames, as he does today.
2. **Verification goes blind.** If scenario capture and the automation
   bridge slip, reviewers approve on green tests alone, which has missed
   visible bugs here before. Mitigation: both are exit criteria, not
   follow-ups.
3. **Rulings are lost in the port.** Some 1,575 client tests encode decisions
   nobody remembers individually. Mitigation: tests are ported before
   code, and the parity checklist is generated from test names.
4. **Rules drift between sim and client.** Mitigation: golden fixtures;
   the backend validates every order regardless.
5. **A long rewrite with no players.** Nothing ships until Phase 4.
   Mitigation: Phase 3 ends in something Georg can open and fly over;
   richness comes after parity, not before.
6. **A public repository with autonomous agents.** Covered in 8.1 and
   8.3; no role loop starts on the public repository before the prompts
   carry the rule.
7. **Phone check-ins disappear** until a mobile export exists (D5). This
   changes how the game is played, not just where.

## Next steps

1. Georg reads section 3 and overturns any default he disagrees with.
2. Phase 0 and Phase 1 each get a spec and a plan; their task issues are
   created under a new milestone per round.
3. Epic 14's GitHub issue is opened when the first of those plans lands.
