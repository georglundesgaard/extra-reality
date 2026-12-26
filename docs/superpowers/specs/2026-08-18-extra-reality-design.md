# Extra Reality — Design Spec

*2026-08-18 — validated through brainstorming; approved by Georg.*
*Revised same day after spec review: TDD mandated, mobile browsers made
first-class in the MVP, CC graphics sources identified, future directions
sketched.*

## Vision

A persistent browser strategy world for a group of 5–20 friends, inspired in
mood by Mighty Empires but mechanically its own thing. The map is a continent
of ~1 million hexes — so fine they read as pixels. Players command a few field
armies and place garrisons; territorial control is dragged behind forces like a
wool blanket, decays elastically back toward the heartland when unheld, and war
is opposing pressure grinding frontlines back and forth. Territory itself is
income. The world resolves on slow ticks (every few hours); a war takes weeks.

**The blanket is the heart.** Every mechanic serves the near-pixel control
field and its elastic, draggable behavior.

**V1 success criterion:** a full multi-week war among friends actually happens
on a persistent server — accounts, orders, ticks, fronts, the whole loop.

## Core decisions

| Question | Decision |
|---|---|
| Game shape | Persistent shared world (campaign instances possible later) |
| Core identity | Near-pixel control field; frontlines dragged behind forces |
| Control behavior | Elastic/decaying — contracts toward anchors unless maintained |
| Forces | Discrete field armies + static garrisons |
| Combat | Pressure fronts — no discrete battles; the moving line is the war |
| Pacing | Slow ticks, every few hours (configurable; minutes in dev) |
| Economy | Area = income, terrain-weighted |
| Scale (v1) | One continent, ~1M hexes, 5–20 empires, invite-only |
| Platform | Browser client (TypeScript + PixiJS/WebGL) for desktop **and mobile** browsers, JVM backend (Kotlin + Ktor), PostgreSQL |
| Simulation model | Owner-per-hex grid with explicit blanket rules (Approach A) |
| Process | Test-driven development throughout (test first, then implementation) |

### Rejected alternatives

- **Per-empire influence fields (diffusion physics):** maximally emergent
  blanket behavior, but notoriously hard to tune into a game, hard to explain
  to players, and scales memory/compute with empire count. The tick pipeline
  is structured so a diffusion pass could be added later as one more rule.
- **Coarse simulation with fine rendering:** cheaper, but fakes exactly the
  thing that is the game. The near-pixel field must be real.

## Architecture

```
┌─────────────────┐   binary chunks / JSON   ┌──────────────────┐
│  Browser client │ ◄──────────────────────► │   Ktor server    │
│  TS + PixiJS    │   REST + WebSocket       │  (API + auth +   │
└─────────────────┘                          │   order intake)  │
                                             └───────┬──────────┘
                                                     │ in-process
                                             ┌───────▼──────────┐
                                             │ Simulation core  │
                                             │ plain Kotlin,    │
                                             │ arrays + rules   │
                                             └───────┬──────────┘
                                                     │ snapshots + entities
                                             ┌───────▼──────────┐
                                             │   PostgreSQL     │
                                             └──────────────────┘
```

- **Simulation core (`sim`)** — pure Kotlin, zero framework dependencies.
  Input: world state + pending orders. Output: new world state + tick report.
  Deterministic: same state + same orders = same result, byte for byte.
- **Server (`server`)** — Ktor app: accounts/sessions, order validation and
  queuing, tick scheduler, map chunk serving, WebSocket tick notifications.
- **Client (`client`)** — TypeScript SPA; PixiJS/WebGL renders the control
  field from binary chunks. No game logic beyond display and order
  construction.
- **PostgreSQL** — accounts, empires, orders, tick log as tables; the hex grid
  as compressed binary snapshots (one per tick, retain last ~200). The grid
  lives in RAM between ticks; the database is for durability, not hex queries.

One world per server process. No microservices, queues, or horizontal scaling
in v1 — 20 players on 1M hexes fits in one JVM.

## World model

Flat arrays indexed by hex (axial coordinates packed into one int; ~1M hexes ≈
a 1200×840 continent):

| Array | Type | Meaning |
|---|---|---|
| `terrain` | byte | plains, forest, hills, mountain, water…; affects income, movement cost, and how well control sticks |
| `owner` | byte | empire id; 0 = neutral (supports up to 255 empires) |
| `control` | byte | 0–255, how firmly the owner holds the hex |

Entity lists (not per-hex): **armies** (owner, position, strength, waypoint
path), **garrisons** (owner, position, strength), and each empire's
**capital** — the fixed anchor its blanket contracts toward.

## Tick pipeline

Ordered passes, each a pure function on the state. Pass order is part of the
design:

1. **Upkeep & income** — every owned hex yields terrain-weighted income;
   armies and garrisons cost upkeep. Treasury cannot go negative: unpaid
   forces shrink. Area = army capacity; overextension is punished
   economically as well as territorially.
2. **Movement** — each army advances along its ordered path by its movement
   budget (terrain-weighted). Armies are slow — a few dozen hexes per tick;
   crossing the continent takes weeks.
3. **Emission (the drag)** — each army and garrison radiates control onto
   nearby hexes: full strength at its position, falling off with distance
   (radius ~8–15 hexes, scaled by strength). Owned hexes get `control` topped
   up; neutral or weakly-held enemy hexes convert once emitted pressure
   exceeds current `control`. An army moving through enemy land drags a
   corridor of its color behind it.
4. **Front pressure** — for every boundary hex (owner differs from a
   neighbor), compare local pressure: sum of friendly vs. enemy `control` in a
   small neighborhood. The weaker side's boundary hexes lose control; hexes at
   0 flip to the stronger side. Fronts creep a few hexes per tick where one
   side is stronger and freeze where balanced.
5. **Elastic decay** — every owned hex loses control based on distance from
   its empire's nearest anchor (capital or garrison), computed as a supply
   field (BFS from anchors). Near anchors: no decay. Far beyond them: control
   drains each tick; hexes reaching 0 revert to neutral. Garrisons are how you
   keep what armies took.
6. **Capture & elimination** — an enemy flip of a capital hex eliminates that
   empire when it has no surviving armies; its land decays to neutral (v1
   rule). If armies survive, the empire lives on without its capital anchor
   (garrisons still anchor) and is eliminated the moment its last army dies
   while the capital remains lost; retaking the capital restores it. The tick report is generated: hexes flipped per front, income,
   losses.

All integer math. Fixed pass order. Seeded RNG only where explicitly wanted
(small front noise so lines look organic rather than ruler-straight). Every
tuning knob (emission radius, decay curve, pressure ratio) is a named constant
in one tuning file (`sim/tuning.conf`).

Cost: every pass is O(hexes) or O(boundary); a 1M-hex tick completes in well
under a second, allowing dev worlds at minutes-per-tick.

## The player's game

All interaction is order-giving; orders queue and execute at the next tick.

- **Move army** — draw a waypoint path; the army follows it over subsequent
  ticks. Editable any time before the tick.
- **Recruit** — spend treasury to raise a new army at the capital, or
  reinforce an army stationed there. Army counts are small (~1–5 for a young
  empire): few pieces, big decisions.
- **Build garrison** — convert treasury into a fixed garrison on a controlled
  hex. Garrisons anchor the blanket and hold the frontier; placing them well
  is the empire-building game.
- **Disband / downsize** — reclaim upkeep.

No tech trees, no unit types, no diplomacy mechanics in v1 — diplomacy happens
in the group chat.

**Visibility:** the whole map, including army positions, is visible to
everyone. No fog of war in v1. The spectacle of watching every front is the
game's soul; surprise comes from slow movement and commitment, not hidden
information. [amended 2026-09-08, Living Map epic: one exception — cities
are hidden until any empire's control or army reaches them, then public to
everyone, permanently. Undiscovered cities never leave the server.]

**Joining:** a new player picks or is assigned a spawn far from existing
fronts: capital placed, starting blanket of ~radius-30 hexes, one army,
starter treasury. Joining mid-world is expected — the world is persistent.

**Winning:** no formal victory in v1. Elimination is real (capital lost with
no armies left → out, may respawn as a new small empire elsewhere). The
scoreboard (area, income, hexes taken/lost per tick, and — since the Living
Map epic, 2026-09-08 — cities held) drives bragging rights. Seasonal resets or
victory conditions can come later.

**Client UI** — one screen: pan/zoom WebGL map (continent down to individual
hexes), empire panel (treasury, income, upkeep, forces), order tools, tick
countdown, and a tick report feed. Stretch goal: a time-scrubber replaying
recent ticks from stored snapshots.

**Mobile and desktop are both first-class in the MVP.** The slow-tick pace
makes phone check-ins the natural way to play, so this is not a port
afterthought:

- Responsive single-column layout on small screens: map full-screen, empire
  panel and tick report as slide-up sheets, order tools as a floating toolbar.
- Touch controls with parity to mouse: drag to pan, pinch to zoom, tap to
  select, tap-tap-tap to lay army waypoints (with an undo button — no
  hover-dependent interactions anywhere).
- Performance budget set by mid-range phones: chunked texture rendering keeps
  GPU load flat regardless of zoom; target 60 fps pan/zoom on a mid-range
  device over a 1M-hex map.
- Same SPA, same protocol — no separate mobile app or endpoint.

## API and protocol

JSON over HTTPS via Ktor:

- `POST /auth/login` — session cookie. Accounts pre-created by the admin
  (invite-only): username + password. No registration or email flows.
- `GET /world/meta` — dimensions, tick schedule, empire list/colors, own
  empire state (treasury, forces).
- `GET /world/chunks/{x}/{y}?tick=N` — binary chunk of 64×64 hexes (owner +
  control + terrain packed; ~12 KB raw, ~1–2 KB gzipped). Immutable per tick,
  aggressively HTTP-cacheable. Full map ≈ 250 chunks fetched once; afterwards
  only chunks listed as changed in each tick report.
- `POST /orders` / `GET /orders` — submit/replace the order queue for the next
  tick; server validates ownership, affordability, and path sanity at intake.
- **WebSocket `/events`** — pushes `tick_completed {tick, changedChunks,
  report}`. A doorbell, not a data channel: the client refetches changed
  chunks over HTTP. If the socket drops, polling `/world/meta` degrades
  gracefully.

## Tick execution and persistence

A single scheduler thread: load orders → run pipeline on the in-RAM grid →
transactionally write (snapshot blob, entity states, treasuries, tick report,
orders marked executed) → notify sockets. Orders arriving during execution
apply to the next tick. One writer; no lock complexity.

PostgreSQL tables: `accounts`, `empires`, `armies`, `garrisons`, `orders`,
`ticks` (report JSON + compressed grid snapshot; retain last ~200 ≈ a week of
history for the scrubber and rollback). On server start: load latest snapshot
and entities, resume the schedule. A tick that crashes mid-way commits
nothing — the world stays at the last good tick and retries.

**Map generation** — a one-shot tool in the `sim` module: seeded noise →
continent mask, terrain bands, mountain ridges with passes, hidden cities,
rivers on hex edges with bridges (Living Map epic, 2026-09-08). Output is the
tick-0 snapshot.
Regenerate until the continent looks fun, then the world starts.

**Ops (v1):** one VM, one JVM process, one PostgreSQL, Caddy or nginx for TLS.
Config (tick interval, world seed, tuning constants) in one HOCON file.
Structured logs; the tick report doubles as the health signal.

## Error handling

- **Order validation at intake:** invalid orders (not your army, unaffordable,
  path off-map) are rejected at `POST /orders` with a reason. At tick time,
  orders that became invalid (army died, treasury drained) are skipped and
  noted in the owner's tick report — never a pipeline crash.
- **Simulation invariants:** after each pass, cheap assertions in dev mode
  (control > 0 ⇒ owner ≠ neutral; treasuries ≥ 0; armies on land). An
  invariant failure in production aborts the tick before commit: the world
  stays at the last good tick and alerts, rather than persisting corruption.
- **Client:** stale-tick detection via the server tick number in every
  response; on mismatch, refetch. Optimistic UI only for order submission,
  confirmed by server echo.

## Testing

**The project is built test-driven.** For every feature and bugfix, in every
module: write the failing test first, make it pass, refactor. The simulation
core's determinism makes this unusually pleasant — every blanket rule is
specified as a test before it exists. The client's chunk decoding, order
construction, and state handling are TDD'd too; only the visual rendering
layer is exempt (verified by eye).

The pure simulation core is where the value is:

- **Rule-pass unit tests** on tiny grids (e.g. 20×20): an army moving through
  neutral land leaves a corridor of ≥N-width control; an unanchored conquest
  fully reverts within K ticks; a 2:1 pressure front advances while a 1:1
  front holds.
- **Determinism test:** same snapshot + orders run twice ⇒ byte-identical
  state. The regression net for all tuning work.
- **Scenario tests:** scripted multi-tick mini-wars (encirclement, garrison
  line holding, capital rush) asserting outcomes — "the blanket feels right"
  encoded as executable claims.
- **Long-run soak:** 500 ticks with random-bot empires on a full-size map — no
  invariant failures, tick time budget held, no degenerate outcomes (one
  empire owning everything by tick 50 is a tuning bug).
- **Server:** API tests for auth, order validation, chunk encoding.
- **Client:** chunk decoding unit-tested; rendering verified by eye.

## Repository shape

```
extra-reality/
  sim/        # pure Kotlin: world state, tick pipeline, mapgen, tuning.conf — no dependencies
  server/     # Ktor: auth, orders, chunks, scheduler, persistence — depends on sim
  client/     # TypeScript + PixiJS SPA
  docs/superpowers/specs/
```

`sim` never imports from `server`, enforced by module boundaries. A `devworld`
run configuration starts a local server with a small map and 1-minute ticks
for playtesting.

## Graphics and art assets

The map itself needs no *imported* sprite art [amended 2026-09-09, Terrain
Motifs epic: terrain motifs are procedural, drawn in code from the palette,
so the ruling stands in spirit] — terrain, control fields, and frontlines
are rendered procedurally from data, and that procedural look *is* the
near-pixel aesthetic. Art is needed only for markers and UI, and Creative
Commons sources cover it:

- **[game-icons.net](https://game-icons.net/)** (CC BY 3.0, ~4,180 SVG icons)
  — primary source for army/garrison/capital markers and order-tool icons:
  banners, castles, towers, crossed swords, medieval buildings. SVG scales
  cleanly at any zoom. Attribution required (author credit in an in-game
  credits screen + `CREDITS.md`).
- **[Kenney.nl](https://kenney.nl/assets/medieval-rts)** (CC0, no attribution
  required) — Medieval RTS pack (120+ assets), Hexagon tiles, and UI packs
  for buttons, panels, and cursors.
- **[OpenGameArt.org](https://opengameart.org/)** and
  [itch.io's CC0 medieval assets](https://itch.io/game-assets/assets-cc0/tag-medieval)
  — fallback pools, filterable by license, for anything the first two lack
  (e.g. subtle terrain noise textures).

Rules: prefer CC0, accept CC BY with attribution tracked per file in
`client/CREDITS.md` from the first asset onward; no NC/ND-licensed assets
(they constrain the project's future); empire heraldry is generated
(color + icon combinations), not hand-drawn.

## Future directions

Sketches, not commitments — roughly ordered by likelihood. The v1
architecture leaves room for each (the tick pipeline takes new passes; the
protocol takes new order types).

- **Time scrubber & replays.** Scrub the world's history from stored
  snapshots; shareable replay clips of great wars. Cheapest big win — the
  snapshots already exist.
- **Diplomacy tools.** Formalized non-aggression pacts, allied victory,
  tribute; shared-vision alliances once fog of war exists.
- **Fog of war.** You see clearly near your blanket and armies; elsewhere the
  map shows stale knowledge that ages visually (last-known control, faded).
  A hard, interesting design problem over a control field.
- **Unit types & doctrine.** Cavalry (fast, wide emission, weak pressure),
  infantry (slow, strong pressure), scouts; garrison upgrades into
  fortresses. Adds rock-paper-scissors to front composition.
- **Naval.** Coastal control, fleets dragging control along sea lanes,
  amphibious landings — makes water strategic instead of just impassable.
- **Multiple continents & bigger worlds.** The dream of huge continents:
  10M+ hexes, hundreds of empires, naval bridging between landmasses.
- **Campaign instances.** Small generated worlds played to a conclusion by
  4–12 players — the Mighty Empires evening-campaign experience, reusing the
  whole engine.
- **Seasons & resets.** If a persistent world stagnates: winter ticks that
  freeze fronts, era resets with legacy scoreboards.
- **World events.** Barbarian incursions from neutral land, plagues, golden
  ages — pressure that keeps large stable empires from calcifying.
- **Tactical battle layer.** The original Mighty Empires echo: when armies
  collide head-on, an optional player-fought tactical resolution replaces the
  pressure computation for that front.

## Out of scope for v1

Everything under Future directions, plus: tech trees, multiple worlds per
process, horizontal scaling, public registration, formal victory conditions,
native mobile apps (mobile *browser* support is in scope).
