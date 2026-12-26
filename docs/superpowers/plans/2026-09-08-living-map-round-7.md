# Living Map I — Ranges and Cities Implementation Plan (Round 7)

> **For agentic workers:** this round runs through the GitHub agent
> workflow, not through an in-session executor. Follow
> `docs/superpowers/agent-protocol.md`: claim the issue, work the task
> below TDD, open a PR, wait for a reviewer verdict. Steps use checkbox
> (`- [ ]`) syntax for tracking.

**Goal:** A freshly generated world has mountain *ranges* with passes that
armies cannot cross elsewhere, and named *cities* that are hidden until an
empire reaches them, then public, income-bearing and scored — so fronts
form around places instead of wherever two blankets happen to meet.

**Architecture:** Sim-first, then wire, then client. `MapGen` gains a ridge
pass and a city pass, both deterministic from the seed and both ending in
a connectivity invariant over *traversable* land. Mountains become
impassable by changing one tuning default; the only rule that has to
follow is spawn's landmass labelling. Cities are entities (a new list in
`WorldState`, snapshot codec v2), discovered by a new tick pass that runs
after fronts and before supply decay, paid by `IncomePass`, and exposed by
`/world/meta` as *discovered cities only* — the server, not the client,
keeps the secret. The client adds one scoreboard suffix, one Empire-tab
section, one story sentence, two Legend entries and a third marker shape.
Rivers are **round 8** (spec §3) and appear nowhere in this plan.

**Tech Stack:** Kotlin sim + Ktor server (Testcontainers), TypeScript /
PixiJS client (Vitest + jsdom), game-icons.net SVG (CC BY 3.0,
`client/CREDITS.md`).

**Spec:** `docs/superpowers/specs/2026-09-08-living-map-epic-design.md`
— sections 1, 2 and 4. Read it before any task; the *Decisions* table and
"walls for armies, not for control" govern every ambiguity here.

## Global Constraints

- TDD: failing test first, watched failing for the stated reason.
- Sim/server gate after every sim or server change:
  `./gradlew :server:test :sim:test` (Docker required). Client gate after
  every client change:
  `cd client && npx vitest run && npx tsc --noEmit && npx vite build`.
- **Determinism:** everything in `MapGen` derives from `seed` and hex
  coordinates via `SplittableRandom(seed xor SALT)` — no wall clock, no
  unseeded PRNG. Every new salt is a new `private const val` with a
  distinct value.
- **Existing worlds keep loading.** Snapshot codec v1 decodes with an
  empty city list; nothing migrates a running world. Every `Tuning`
  addition has a default so dev boots unchanged with nothing new set.
- **New knobs** are `Tuning` fields with `er.tuning.*` overrides added to
  `Config.loadTuning` (the `int(...)` helper — there is no double helper,
  so densities are **integers per 10,000 land hexes**: the spec's "0.6 per
  thousand" is `ridgesPer10kLand = 6`, "1.2 per thousand" is
  `citiesPer10kLand = 12`. Named deviation, same numbers.)
- **The principle:** ranges are walls for armies, not for control.
  `EmissionPass`, `FrontPass`, `SupplyDecayPass`, `IncomePass` keep
  filtering on `Terrain.WATER` only. Do not "improve" that.
- Copy follows the shipped voice: input-neutral (#433), subject-first
  Legend entries (#430), the Log and the panel describe one fact with one
  wording (#537).
- Screenshot passes (frames to `xr-screenshots/pr-<n>/`, linked from the
  PR) for tasks 2, 6 and 7 at **390×844** and **1280×800**.
- Branches `r7-task-<n>-<slug>`, **all stacked** (each on the previous —
  tasks share `Tuning.kt`, `MapGen.kt`, `WorldState.kt`, `net.ts`). PR
  bodies carry "Blocked by #<prev>" and "Closes #<issue>". Commits end
  with the repo's standard trailers.

## File structure

| File | Task | Responsibility |
|---|---|---|
| `sim/.../Tuning.kt` | 1,2,3,4 | new knobs; `terrainMoveCost[MOUNTAIN]` → `-1` |
| `sim/.../MapGen.kt` | 1,3 | ridge pass + passes + invariant; city placement; `generate(seed, w, h, t: Tuning = Tuning())` |
| `sim/.../Traversal.kt` | 1 | **Create** — `traversableRegions(s, t): IntArray` labels, `largestRegion`, shared by MapGen and Spawn |
| `sim/.../City.kt`, `CityNames.kt` | 3 | **Create** — entity; deterministic names |
| `sim/.../WorldState.kt`, `Snapshot.kt` | 3 | `cities` list; codec **v2** with v1 fallback |
| `sim/.../pass/DiscoveryPass.kt` | 4 | **Create** — reveal rule, `CityDiscovered` event |
| `sim/.../pass/IncomePass.kt`, `ReportEvent.kt`, `TickPipeline.kt` | 4 | `cityIncome`; new event; pass order |
| `server/.../Spawn.kt` | 2 | landmass labels by traversability (uses `Traversal`) |
| `server/.../Config.kt`, `application.conf` | 1,3,4 | knob overrides |
| `server/.../TickScheduler.kt` | 4 | `ReportEventDto` for `city_discovered` |
| `server/.../WorldRoutes.kt` | 5 | `CityDto`, `cities` in meta (discovered only), `EmpireMetaDto.cities` |
| `client/src/net.ts` | 6 | `CityMeta`, `Meta.cities`, `EmpireMeta.cities` |
| `client/src/ui/panel.ts`, `story.ts`, `legend.ts`, `tutorialCard.ts` | 6 | scoreboard suffix, Cities section, sentence, entries, objective clause |
| `client/src/colors.ts`, `markerGeom.ts`, `map.ts`, `assets/city.svg`, `CREDITS.md` | 7 | neutral city ink; hexagon geometry; marker + label; glyph |
| `docs/superpowers/specs/2026-08-18-extra-reality-design.md`, `plans/2026-08-18-epics.md`, `deploy/README.md` | 8 | amendments, epic row, regenerate note |

---

### Task 1: Ridges and passes in `MapGen`, with the traversability invariant

**Files:** `sim/.../MapGen.kt`, **create** `sim/.../Traversal.kt`,
`sim/.../Tuning.kt`, `server/.../Config.kt` + `application.conf`
(overrides), tests `sim/src/test/.../MapGenTest.kt`, **create**
`TraversalTest.kt`. Callers of `MapGen.generate` (`Main.kt` genworld,
`WorldRepo.kt` fallback, `WorldOps.regenerate`, tests) keep compiling via
the default parameter.

**Interfaces produced:**
- `Tuning.ridgesPer10kLand: Int = 6`, `Tuning.ridgeLength: Int = 45`,
  `Tuning.passSpacing: Int = 12`.
- `MapGen.generate(seed: Long, width: Int, height: Int, t: Tuning = Tuning()): WorldState`.
- `object Traversal { fun regions(s: WorldState, t: Tuning): IntArray /* label per hex, -1 = not traversable */; fun sizes(labels: IntArray): IntArray; fun isTraversable(s, t, hex): Boolean = s.terrain[hex] != WATER && t.terrainMoveCost[terrain] != -1 }`.

- [ ] Failing tests (`TraversalTest`): a 10×10 world with a vertical
  mountain wall (cost `-1` in the tuning passed) labels two regions; the
  same wall with one hills hex labels one; water is `-1`; labels are
  deterministic (same input → same array).
- [ ] Failing tests (`MapGenTest`), over `seeds = 1L..20L` at 200×140 and
  `listOf(1337L, 20260907L, 42L)` at 500×350 (the batch is a loop; assert
  per seed with the seed in the message):
  1. **no blob mountains** — every `MOUNTAIN` hex has at least one
     `MOUNTAIN` neighbour, and the count of mountain hexes is within
     `[0.5, 1.5] × ridges × ridgeLength × 1.5` (one-to-two wide);
  2. **passes exist** — for every mountain hex, some `HILLS` hex that has a
     mountain neighbour lies within `passSpacing` steps (BFS over
     mountain+hills);
  3. **one traversable region per landmass** — `Traversal.regions` with
     the tuning used has exactly as many non-empty labels as
     water-separated landmasses (compute landmasses the old way, "not
     water", and compare counts);
  4. **determinism** — `generate(seed,…)` twice is byte-equal in `terrain`.
  Watch 1–3 fail on today's generator (blobs exist, no passes needed).
- [ ] Implement `MapGen`: first lift the inline elevation computation into a
  private `elevationAt(seed: Long, x: Int, y: Int): Double` helper (the
  city pass in task 3 and round 8's river pass both reuse it — do not
  duplicate the noise call). Then, after the existing terrain assignment, (a) demote
  every `MOUNTAIN` to `HILLS`; (b) `ridgeCount = landHexes * t.ridgesPer10kLand / 10_000`
  (min 1 when land > 0); for each ridge, `SplittableRandom(seed xor RIDGE_SALT xor i)`
  picks a start among the top decile of `elevationNoise` land hexes, then
  walks `t.ridgeLength` steps choosing the neighbour with the highest
  elevation noise not yet on this ridge (seeded tie-break), stopping at
  water/edge; each step marks the hex `MOUNTAIN` and, when the rng says
  so (p = 0.5), one perpendicular neighbour too; (c) every
  `t.passSpacing`-th step along the walk, and the first step adjacent to
  water, is left `HILLS`; (d) invariant: `Traversal.regions`; while more
  than one region exists on a landmass, find the mountain hex on the
  boundary of a non-largest region with the most traversable neighbours,
  set it `HILLS`, recompute. Bound the loop by mountain count.
- [ ] `Config.loadTuning`: three `int(...)` lines; `application.conf`
  comment lists the new keys. Gates. Commit `r7-task-1-ridges-and-passes`.

### Task 2: Mountains impassable — tuning default, spawn labelling, Legend clause

**Files:** `sim/.../Tuning.kt` (`terrainMoveCost` default
`intArrayOf(-1, 1, 2, 2, -1)`), `server/.../Spawn.kt`
(`landmassSizes` → `Traversal.regions(s, t)`), `client/src/ui/legend.ts`
(*Armies* entry clause), tests `MovementPassTest.kt`, `OrderRoutesTest`
(or wherever `validateSubmission` is tested), `SpawnTest.kt`,
`client/test/pathfind.test.ts`, `client/test/legend.test.ts`. **Stacked
on task 1.**

**Interfaces consumed:** `Traversal.regions(s, t)` from task 1.

- [ ] Failing tests: `MovementPassTest` — an army with a path through a
  `MOUNTAIN` hex stops at the last traversable hex with the existing
  impassable note and keeps its path; through a `HILLS` pass it walks.
  `validateSubmission` — a path through mountain is refused with the
  existing message; through a pass, accepted. `SpawnTest` — two land
  regions split by an unbroken ridge are two landmasses (a capital is not
  placed across the ridge from the incumbent); with one pass hex, one
  landmass. `pathfind.test.ts` — fixture: a 12×12 grid with a mountain
  column and one hills gap; the route goes through the gap and never
  enters a mountain hex; with no gap, `null` ("No land route").
  `legend.test.ts` — the *Armies* entry contains "mountains and rivers
  stop them; look for passes and bridges" and the Mountain terrain row
  reads "impassable" (already derived from `terrainMoveCost`).
- [ ] Implement: the one-array default change; `Spawn` swaps its
  water-based flood fill for `Traversal.regions(s, t)` (keep the
  `sizeAt`/`labelAt` accessors the picker uses); the Legend clause.
  Gates both sides. **Screenshot pass**: Legend at both sizes showing
  "Mountain — impassable" and the new clause. Commit
  `r7-task-2-impassable-mountains` (stacked).

### Task 3: City entity, deterministic names, placement, snapshot codec v2

**Files:** **create** `sim/.../City.kt`, `sim/.../CityNames.kt`;
`sim/.../WorldState.kt` (`cities: MutableList<City>`, `empty()` gives an
empty list), `sim/.../Snapshot.kt` (`VERSION = 2`; v1 accepted),
`sim/.../MapGen.kt` (city pass after ridges), `sim/.../Tuning.kt`
(`citiesPer10kLand = 12`, `citySpacing = 18`), `Config.kt` overrides;
tests `SnapshotTest.kt`, `MapGenTest.kt`, **create** `CityNamesTest.kt`.
**Stacked on task 2.**

**Interfaces produced:**
- `class City(val id: Int, val name: String, val hex: Int, var discovered: Boolean = false, var discoveredBy: Int? = null, var discoveredTick: Long? = null)`
- `object CityNames { fun generate(seed: Long, index: Int): String }` —
  two or three syllables from fixed onset/vowel/coda tables, capitalised;
  `MapGen` retries `index + 1000*k` on a collision so names are unique per map.
- `WorldState.cities`, `WorldState.city(id): City?`.

- [ ] Failing tests: `CityNamesTest` — deterministic (`generate(7, 3)`
  twice equal), 4–10 characters, capitalised, distinct across
  `index 0..199` for one seed after MapGen's collision rule.
  `SnapshotTest` — v2 round trip preserves every `City` field; a v1 byte
  stream (build one by hand: write `VERSION=1` and the v1 layout) decodes
  to an empty `cities` list. `MapGenTest` (same seed batch as task 1) —
  city count equals `land * 12 / 10_000` ±1, no city on `WATER` or
  `MOUNTAIN`, pairwise `Hexes.distance ≥ citySpacing`, distance to the
  nearest water hex ≥ `citySpacing` (BFS), names unique, deterministic.
- [ ] Implement: entity; names; `Snapshot` writes `VERSION 2` and after
  garrisons writes `cities.size` then per city `id, name (UTF), hex,
  discovered, discoveredBy (-1 for null), discoveredTick (-1 for null)`;
  `decode` accepts `1` (no city block) and `2`. `MapGen`: candidates =
  traversable land hexes with `PLAINS|FOREST|HILLS` and coast distance ≥
  `citySpacing`; seeded shuffle (`CITY_SALT`); greedy accept while
  spacing holds; `id` = 1-based index in placement order. Gates. Commit
  `r7-task-3-cities-entity` (stacked).

### Task 4: `DiscoveryPass`, `CityDiscovered` event, city income, pipeline order

**Files:** **create** `sim/.../pass/DiscoveryPass.kt`;
`sim/.../ReportEvent.kt` (`data class CityDiscovered(val cityId: Int, val name: String, val hex: Int, val byEmpireId: Int)`),
`sim/.../TickPipeline.kt` (call after `FrontPass.run`, before
`SupplyDecayPass.run`), `sim/.../pass/IncomePass.kt`,
`sim/.../Tuning.kt` (`cityIncome = 1000`), `Config.kt`,
`server/.../TickScheduler.kt` (`is ReportEvent.CityDiscovered -> ReportEventDto(type = "city_discovered", cityId, name, hex, byEmpireId)`);
tests **create** `DiscoveryPassTest.kt`, `IncomePassTest.kt`,
`TickPipelineTest.kt`, `ReportEventsTest.kt`. **Stacked on task 3.**

**Interfaces consumed:** `WorldState.cities`, `City` from task 3.

- [ ] Failing tests: `DiscoveryPassTest` — (a) an army on a neighbouring
  hex discovers, `discoveredBy` = its owner, `discoveredTick = s.tick`;
  (b) the city hex owned by empire 2 with no army discovers, credited to
  2; (c) both in one tick → the army's owner; (d) an already-discovered
  city is untouched when the army leaves and the hex goes neutral; (e)
  the `CityDiscovered` event appears in **every** empire's report
  (`r.perEmpire` for all non-eliminated empires), once. `IncomePassTest`
  — an owned discovered city adds `cityIncome / incomeDivisor` to income;
  unowned adds nothing; the hex's terrain income is still counted.
  `TickPipelineTest` — pass order pin: with an army that moves adjacent to
  a city this tick, the city is discovered in the same tick (proves
  Discovery runs after Movement/Emission/Front). `ReportEventsTest` — the
  server DTO mapping emits `type: "city_discovered"` with the four fields.
- [ ] Implement per spec §2 *Discovery* and *Economy*. Gates. Commit
  `r7-task-4-discovery-and-income` (stacked).

### Task 5: `/world/meta` — discovered cities only, cities-held count

**Files:** `server/.../WorldRoutes.kt` (`data class CityDto(val id: Int, val name: String, val hex: Int, val ownerEmpireId: Int, val discoveredTick: Long)`;
`WorldMetaDto.cities: List<CityDto>`; `EmpireMetaDto.cities: Int`),
tests `WorldRoutesTest.kt`. **Stacked on task 4.**

- [ ] Failing tests (`WorldRoutesTest`, Testcontainers): a world with two
  cities, one discovered and owned by empire 1, one undiscovered — the
  **raw JSON** of `/world/meta` contains the discovered city's name and
  **does not contain** the undiscovered city's name or hex (assert on the
  response text, not a decoded DTO); `empires[0].cities == 1`; a
  pre-epic-shaped world (no cities) yields `cities: []` and `cities: 0`.
- [ ] Implement: filter `s.cities.filter { it.discovered }`;
  `ownerEmpireId = s.owner[city.hex]`; held count per empire = discovered
  cities whose hex owner is that empire. Gates. Commit
  `r7-task-5-meta-cities` (stacked).

### Task 6: Client — scoreboard suffix, Cities section, story sentence, Legend entry, objective clause

**Files:** `client/src/net.ts` (`export interface CityMeta { id: number; name: string; hex: number; ownerEmpireId: number; discoveredTick: number }`;
`Meta.cities: CityMeta[]` (default `[]` when absent — pre-deploy server);
`EmpireMeta.cities?: number`), `client/src/ui/panel.ts`,
`client/src/ui/story.ts`, `client/src/ui/legend.ts`,
`client/src/ui/tutorialCard.ts`, tests `ui.test.ts`, `story.test.ts`,
`legend.test.ts`, `tutorialCard.test.ts`. **Stacked on task 5** (types
mirror the DTOs).

- [ ] Failing tests: `ui.test.ts` — scoreboard row reads
  `Georg — 1,204 hexes · 3 cities` (singular `1 city`); when
  `meta.cities` is empty the row is exactly today's `Georg — 1,204 hexes`
  (pin: pre-epic worlds unchanged); a "Cities" section lists held cities
  by name, tapping a row calls `cb.onCenterHex(hex)` (reuse the garrison
  row's centre callback); no section when none held. `story.test.ts` —
  `city_discovered` by another empire renders
  `Aurelia's scouts found the city of Karsk, 40 hexes north-east of your capital.`
  (bearing via the existing helper); by me, `Your scouts found the city of Karsk…`.
  `legend.test.ts` — a *Cities* entry: "are found by marching or spreading
  onto them; once found, everyone sees them; the empire that holds one
  earns its income and it counts on the scoreboard". `tutorialCard.test.ts`
  + `legend.test.ts` — the objective copy reads
  `…hold more land than your rivals, and the cities you find.` in both
  places (#432 pins updated, negative pin on "win/victory/season" kept).
- [ ] Implement; client gate; **screenshot pass**: Empire tab with the
  scoreboard suffix and Cities section, Log with the discovery line,
  Legend entry, at both sizes (fixture world via the dev API or jsdom
  render + a real frame on the PR preview). Commit
  `r7-task-6-client-cities-copy` (stacked).

### Task 7: Client — the city marker (hexagon, neutral / owner ink, glyph, label)

**Files:** `client/src/colors.ts` (`export const CITY_NEUTRAL = 0xe8e8f0` —
**proposal; Georg may set it on the design-system canvas first, the client
mirrors the canvas**), `client/src/markerGeom.ts`
(`export const CITY_WORLD_RADIUS = 0.4`; `export function hexagonPoints(cx, cy, r): number[]`),
`client/src/map.ts` (`refreshMarkers`: draw discovered cities from
`meta.cities` between capitals and forces; fill `CITY_NEUTRAL` when
`ownerEmpireId === 0`, else the owner's **border ink** (`borderColor(empireColors.get(owner))`);
outline `MARKER_OUTLINE`; glyph via the existing `addGlyph` with a new
`city` texture; name label above the marker past the same zoom threshold
as the capital label), **create** `client/src/assets/city.svg` (a filled
game-icons "medieval village"/"castle"-family icon, normalised like the
others), `client/CREDITS.md` (row), `client/src/ui/legend.ts` (marker
row: hexagon, "City — neutral until held"), tests `markerGeom.test.ts`,
`colors.test.ts`, `legend.test.ts`. **Stacked on task 6.**

- [ ] Failing tests: `markerGeom.test.ts` — `hexagonPoints` returns 12
  numbers on a circle of radius `r` around the centre (pointy-top, first
  vertex straight up); `colors.test.ts` — `CITY_NEUTRAL` is not within the
  empire palette and its luminance clears `glyphTint`'s 0.5 threshold so
  the glyph is outline ink on it; `legend.test.ts` — the marker legend has
  a "City" row after Capital. (Pixi drawing itself is screenshot-pass
  territory.)
- [ ] Implement; add the asset + credits row; client gate; **screenshot
  pass**: a discovered neutral city and a held city at world zoom and a
  mid zoom with the name label, both sizes; the Legend marker row. Commit
  `r7-task-7-city-marker` (stacked).

### Task 8: Round close — spec amendments, epic row, dev regenerate (coordinator + Georg)

**Files:** `docs/superpowers/specs/2026-08-18-extra-reality-design.md`
(Visibility + Winning + Map generation lines per spec §4), `deploy/README.md`
(one line: "a regenerate after a map-generation change is how a dev world
picks it up"), `docs/superpowers/plans/2026-08-18-epics.md` (Epic 12 row →
this plan). Then **Georg**: `POST /admin/world/regenerate` on dev with a
new seed (a new seed on purpose — the round is about the map), and one
playtest day on the knob defaults before any production regenerate.

- [ ] Docs PR with the three amendments (coordinator, after task 7
  merges); dev regenerate (Georg, via the `!` recipe on #444/#463);
  calibration note on the epic issue after the first playtest reports:
  do ranges read as ranges at world zoom, are cities found within a few
  ticks of expansion, is `cityIncome = 1000` felt.

## Self-review notes (already applied)

- **Spec coverage:** §1 generation/invariant → task 1; §1 movement +
  spawn rule + Legend → task 2; §2 data/placement/names/codec → task 3;
  §2 discovery/economy/holding → task 4 (holding needs no code: ordinary
  flips); §2 wire → task 5; §2 client copy → task 6; §2 marker → task 7;
  §4 amendments/epic/regenerate → task 8. §4 design-system canvas values
  are Georg's; task 7 names the proposal and mirrors the canvas.
- **Deviation named:** densities as integers per 10k land hexes (no
  double loader), same values as the spec's per-thousand figures.
- **Type consistency:** `Traversal.regions(s, t)` (task 1) is what task 2
  uses; `City` fields (task 3) match `CityDto` (task 5) and `CityMeta`
  (task 6); `ReportEvent.CityDiscovered` fields (task 4) match the DTO
  and `story.ts`'s reads (task 6).
- **Round 8 boundary:** nothing here touches edges, the chunk codec, or
  `pathfind.ts` beyond the impassable-terrain test in task 2.
