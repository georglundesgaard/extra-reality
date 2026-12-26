# Extra Reality — Living Map Epic Design Spec (Rounds 7 and 8)

*Brainstormed with Georg on 2026-09-08. Amends the founding spec
(`2026-08-18-extra-reality-design.md`) where stated; where the two differ,
this spec and its rulings win. Georg's ask: "the map is pretty empty and is
missing things like cities, rivers and mountain ranges. In Mighty Empires
cities are discovered randomly when exploring new tiles. Rivers should be
impassable or have travel penalties."*

## Motivation

The continent reads as noise: plains, forest blobs, hill blobs, mountain
blobs, coast. Nothing on it is a place. Fronts form wherever two blankets
happen to meet, not around anything worth holding; armies march in straight
lines because nothing channels them; and the game has no prize smaller than
"the whole map" (#432 landed the objective as "hold more land than your
rivals" because there was nothing else to point at). Mighty Empires got its
texture from named cities found while exploring, and from rivers and ranges
that made some routes matter more than others. This epic brings those three
things to Extra Reality in a form that fits a fully visible map and a
control-field war.

## Decisions (Georg, 2026-09-08)

| Question | Ruling |
|---|---|
| What is a city for? | **Economy** (the prize hexes), **objective** (cities held is scored), **flavour** (named, seeds the story). Not a military base: no recruiting or supply anchoring from cities. |
| How do cities appear on a fully visible map? | **Hidden until found, then public.** Generation places them; they render as ordinary land until any empire's control or army reaches the hex; from that tick everyone sees them forever. |
| Rivers | **On hex edges**, Mighty-Empires style: crossed only at bridges. Not river hexes. |
| Mountains | **Ridges with passes.** Long ranges instead of blobs; mountain hexes impassable to armies; pass hexes cut through at intervals. |
| Rollout | **New worlds only.** Existing snapshots load unchanged. Dev regenerates after each round; production regenerates when Georg says. No overlay onto a running map. |
| Shape of the work | **One epic, three sub-specs (the numbered sections below), two rounds.** Round 7: ranges + cities. Round 8: rivers. |

Two founding-spec lines change (see *Spec amendments*): visibility gains a
single exception for undiscovered cities, and the scoreboard counts cities.

The recurring principle, stated once: **ranges and rivers are walls for
armies, not for control.** Emission, supply and fronts are untouched by
either; only movement is.

---

## 1. Mountain ranges and passes (round 7)

### Generation

`MapGen.generate` gains a ridge pass after the land mask and elevation bands:

1. **Demote blobs.** Every hex the old `MOUNTAIN_THRESHOLD` made mountain
   becomes hills. All mountains will be ranges.
2. **Draw ridges.** For each ridge (count = `ridgesPerThousandLandHexes` ×
   land / 1000, seeded): pick a start hex weighted toward high elevation
   noise; random-walk `ridgeLength` steps, each step **outward-preferring**
   (candidates no closer to the start rank first, elevation noise ranks
   within that, seeded tie-break), one to two hexes wide; every hex on the
   walk becomes `MOUNTAIN`. A ridge that reaches water or the map edge
   **resumes from fresh high ground** (bounded restarts) to deliver its
   length rather than stopping as a stub. Foothills come for free from the
   existing elevation bands around them. [amended 2026-09-08 by ruling on
   PR #657: the shipped walk measured better ranges than the literal
   "highest neighbour, stop at water" text.]
3. **Cut passes.** Every `passSpacing` hexes along a ridge, and wherever a
   ridge touches the coast, one ridge hex is left as `HILLS`. A pass costs
   what hills cost.
4. **Connectivity invariant.** Flood-fill the landmass over *traversable*
   hexes (`terrainMoveCost != -1`). If any land region is cut off from the
   largest one, cut one more pass at the narrowest point of the separating
   ridge (the mountain hex on the region boundary with the most traversable
   neighbours), and repeat until one traversable region per landmass
   remains. A generated map is never a #444.

All of it derives from the seed and hex coordinates; no wall clock, no
unseeded PRNG (the existing `MapGen` rule).

### Movement

`Tuning.terrainMoveCost[MOUNTAIN]` default changes from `4` to `-1`
(impassable). Nothing else in movement changes: `MovementPass` already stops
on `-1`, `validateSubmission` already refuses a path through it, and the
client pathfinder (`pathfind.ts`) already treats `<= 0` as impassable. Passes
are hills, cost 2.

### Unchanged on purpose

Mountains stay paintable, ownable, supply-conducting and income-bearing
(`terrainIncome[MOUNTAIN]` stays 1). `EmissionPass`, `FrontPass`,
`SupplyDecayPass` and `IncomePass` filter on water only today and keep doing
so.

### One rule moves

`Spawn.landmassSizes` (the #488 connected-placement rule) labels landmasses by
"not water". It becomes "traversable" (`terrainMoveCost != -1`), so a
capital is never placed in a pocket armies cannot leave. The connectivity
invariant above makes such pockets impossible on a freshly generated map;
the spawn rule is the belt to that brace.

### Client

The Legend's Mountain row already renders `terrainCostSuffix(meta, id)` from
`terrainMoveCost`; it will read "impassable" without a code change. One
clause is added to the Legend's *Armies* entry: "…mountains and rivers stop
them; look for passes and bridges." No new rendering — ranges are visible as
shape in the existing mountain colour (`#8d8d99`).

### Tests

- Determinism: same seed, same map, byte for byte (existing pin, extended).
- Over a batch of ≥ 20 seeds at 200×140 and 3 at 500×350: no blob mountains
  (every mountain hex has a mountain neighbour along a ridge), every ridge
  has a pass within `passSpacing` hexes, and **one traversable region per
  landmass**.
- `MovementPass`: an army ordered through a mountain hex stops at the last
  traversable hex with the existing "impassable" note; through a pass, it
  walks.
- `validateSubmission`: a path through mountain is refused with the existing
  message; through a pass, accepted.
- `SpawnTest`: two land regions separated by an unbroken ridge count as two
  landmasses; with a pass, one.
- Client `pathfind.test.ts`: routes go through the pass, never over the
  ridge (fixture with a ridge and one gap).

---

## 2. Cities (round 7)

### Data

```kotlin
class City(val id: Int, val name: String, val hex: Int,
           var discovered: Boolean, var discoveredBy: Int?, var discoveredTick: Long?)
```

`WorldState.cities: MutableList<City>`, persisted in the snapshot codec
under a new version; snapshots written before this round decode with an
empty list. Cities are entities, not terrain: the chunk planes do not change
for them.

### Placement (generation)

After ridges: `citiesPerThousandLandHexes` × land / 1000 cities, seeded.
Candidate hexes are plains, forest or hills (never water or mountain), at
least `citySpacing` hexes from every other city, and at least `citySpacing`
hexes from the coast (bias inland, so cities are found by pushing in, not by
walking the shore). Placement is greedy over a seeded shuffle of candidates.
Names come from `CityNames.generate(seed, index)`: a deterministic
syllable-pattern generator (two or three syllables from a fixed table, first
letter capitalised, no two cities on a map share a name). Same seed, same
Karsk in the same place.

Spawn does not avoid cities. A starting blanket that covers a city discovers
it on the first tick — "your realm holds the city of Karsk" is a fine
opening line.

### Discovery (a new tick pass)

`DiscoveryPass.run(s, t, r)` after `FrontPass` and before `SupplyDecayPass`
(ownership changes from both emission and fronts are in). For every
undiscovered city: it becomes discovered when **(a)** any army stands on the
city hex or on a neighbouring hex, or **(b)** the city hex is owned by any
empire. The discovering empire is the army's owner for (a), the hex owner
for (b); if both hold in one tick, (a) wins (the scout gets the credit).
Sets `discovered = true`, `discoveredBy`, `discoveredTick = s.tick`, and
emits `ReportEvent.CityDiscovered(cityId, name, hex, byEmpireId)` **to every
empire's report** — discovery is global.

Discovery is permanent. Nothing undiscovers a city.

### Economy

`IncomePass`: for every discovered city whose hex is owned, add
`Tuning.cityIncome` (default `1000`, i.e. `1000 / incomeDivisor = 10` treasury
per tick — about the yield of 330 plains hexes) to the owner's income sum.
An undiscovered city yields nothing — which is automatic, because an owned
city is discovered by rule (b). The city hex's own terrain income still
counts as before.

Calibration: a fresh empire at dev's experimental radius-15 blanket (631
hexes, see #463) earns ~12/tick, so one city roughly doubles its economy; at
the radius-30 default (~2,600 hexes, ~70/tick) a city is a meaningful but not
dominant bonus. `cityIncome` is the knob if
that reads wrong in play.

### Holding

The city is its hex. Whoever owns the hex holds the city, through the
ordinary `EmissionPass` and `FrontPass` flips. **No special defence this
round** — no control floor, no defence factor. Players will garrison cities
to anchor supply and hold them; that is the intended interaction and it
uses mechanics that exist.

### Wire

`/world/meta` gains `cities: [{ id, name, hex, ownerEmpireId, discoveredTick }]`
containing **discovered cities only**. Undiscovered cities never leave the
server, so the client cannot leak them, cheat with them, or render them
early. `EmpireDto` gains `cities: Int` (held count). No chunk change.

### Client

- **Marker.** A third marker shape (after circle = army, square = garrison,
  circle-with-crosshairs = capital): a **hexagon** drawn at the city hex,
  sized with the same `markerWorldRadius` floor/cap as own-army markers so it
  is findable at world zoom. Fill: **neutral city ink** when unowned, the
  owner's border ink when held (identity in the ink, per the design
  system). Inside: a new filled **city glyph** (game-icons, `CREDITS.md`
  line), tinted by the existing `glyphTint` rule. Name label above the
  marker past a zoom threshold, same style as the capital label. Not
  tappable: a city is not an order target (the hex under it still is).
- **Scoreboard.** `Georg — 1,204 hexes · 3 cities`; the `cities` span is
  omitted while the world has no discovered cities, so pre-epic worlds read
  exactly as today.
- **Empire tab.** A "Cities" section listing held cities by name; tapping a
  row centres the camera on it (the garrison row's existing callback
  pattern).
- **Story.** "Aurelia's scouts found the city of **Karsk**, 40 hexes
  north-east of your capital." for everyone; for the finder, "Your scouts
  found…". Uses the existing bearing helper.
- **Legend.** A *Cities* entry in the help list ("are found by marching or
  spreading onto them; once found, everyone sees them; the empire that holds
  one earns its income and it counts on the scoreboard") and the marker
  shape in the marker legend.
- **Objective copy** (#432): Legend "The war" entry and tutorial final step
  gain "…and hold the cities you find".

### Tests

- Generation over a seed batch: city count **≤ the formula, exact on
  production-size maps, and maximal** (no remaining hex satisfies every
  placement rule) — small maps may have fewer legal sites than the formula
  asks for; none on water/mountain, pairwise spacing ≥ `citySpacing`, coast
  distance ≥ `citySpacing`, names unique, deterministic. [amended 2026-09-08
  by ruling on PR #660; was "within ±1 of the formula".]
- `DiscoveryPass`: army adjacent → discovered, credited to the army's owner;
  hex owned → discovered, credited to the owner; both → the army; a
  discovered city stays discovered when the army leaves and the hex goes
  neutral; the event lands in **every** empire's report.
- `IncomePass`: owned discovered city adds `cityIncome`; unowned adds
  nothing; the terrain income under it is unchanged.
- Snapshot codec: round trip with cities; a pre-epic snapshot decodes with
  an empty list.
- `/world/meta`: undiscovered cities are absent from the payload (assert on
  the raw JSON, not the DTO); discovered ones carry the owner.
- Client (jsdom): scoreboard string with and without cities; Empire tab
  section; story sentence for finder and for others; Legend entry present;
  marker fill neutral vs owner ink (`markerGeom`/colour helper level — Pixi
  drawing is screenshot-pass territory).

---

## 3. Rivers on hex edges (round 8)

### Data

Each hex owns three of its six edges — towards **E, SW and SE** (directions
1, 4 and 5 in `Hexes`' W, E, NW, NE, SW, SE order). The other three belong to
the neighbour on that side (W ↔ E, NW ↔ SE, NE ↔ SW), so every edge is stored
exactly once. `WorldState.edges: ByteArray(size)`, one byte per hex packing
three 2-bit states: `0 = none, 1 = river, 2 = bridge` (bridge implies river).

`Hexes.edgeBetween(a, b, width, height): Int` returns the state of the shared
edge (looking it up on whichever hex owns it), or `0` when `a` and `b` are
not neighbours. It is the only entry point the passes use.

Chunk codec: payload grows from 3 to **4 bytes per hex** and the chunk header
gains a **version byte**. Version 1 (today) decodes with a zero edge plane;
version 2 carries edges. Snapshot codec likewise. The client's decoder reads
the version and accepts both for the deploy window.

### Generation

After ridges and cities:

*[Steps 1–3 rewritten 2026-09-09 by rulings on PRs #685, #681 and #701.
The original text walked hex to hex and marked the edge the walk crossed;
consecutive edges of such a walk never share a corner, so every river edge
was an isolated gate an army stepped around (98% of edges bypassable). A
river is a path on the **corner graph**.]*

1. **Geometry.** A corner is a point where three hexes meet. A river is a
   sequence of corners; each step is one hex edge, with a **left-bank** and a
   **right-bank** hex; consecutive edges share a corner, so the line blocks
   every step from one bank to the other except at a bridge. A corner's
   height is the mean elevation of its hexes; a corner one of whose hexes is
   water is a **mouth** candidate.
2. **Sources.** `riverCount` = `riversPer10kLand` × land / 10,000, seeded.
   A source is a corner whose hexes are all land and none mountain, adjacent
   to hills or mountain, weighted toward height.
3. **Flow.** Depth-first with backtracking over the corner graph, preference
   order: **downhill** (lowest neighbouring corner) where one exists; where
   the ground closes, **spill** over the rim nearest the sea (mountain-free
   hop distance, height breaking ties); seeded jitter among equals. Edges
   with a mountain bank and edges already on this river are excluded. Stop
   at a **mouth** — only when a coastal edge can actually be laid at that
   corner — or at a **confluence** (the next edge is already an older
   river's, accepted once the course is ≥ `riverMinLength`). A course that
   exhausts its options, or exceeds `riverMinLength × 8` edges, is a dead
   end: discarded and its source redrawn (bounded attempts). Measured on the
   23-seed batch: 0 dead ends, every river a mouth or a confluence.
4. **Bridges.** Along each river, every `bridgeSpacing` edges, the edge
   becomes `bridge`; the mouth edge is marked too. A confluence's final edge
   is marked `bridge`, so every junction is a ford on the older river —
   intended. Known gap: the mouth edge is land–water, so the last window
   before the coast can run up to `bridgeSpacing − 1` land edges without a
   usable crossing — #744 bridges the last land edge.
4. **Connectivity invariant**, edge-aware: flood-fill traversable land where
   a step is allowed only if `edgeBetween(a, b) != river`. An isolated region
   gets a bridge at the river edge on its boundary with the shortest
   crossing (fewest hexes to the largest region); repeat until one region per
   landmass. The section-1 invariant is re-run here, once, with this rule.

### Movement

A step from `a` to `b` is **blocked when `edgeBetween(a, b) == river`**
(unbridged). Three places learn it:

- `MovementPass`: stop at `a` with a new note, "river blocks — no bridge",
  keeping the path (the "water blocks — stop but keep path" pattern).
- `validateSubmission`: refuse with `"move path crosses a river without a
  bridge"`.
- Client `pathfind.ts`: neighbour expansion skips edges that are unbridged
  rivers; the "No land route" refusal already covers the unreachable case.

Nothing else changes: emission radii cross rivers, supply BFS crosses rivers,
fronts move across rivers, and forces on opposite banks fight when within
`battleContactRadius`. A river is a wall for armies, not for control.

### Client

- **Rendering.** River edges are drawn as strokes along the shared hex
  boundary in the **river ink** token (`#3d7bd6`, design system Map board),
  width scaled with zoom and floored at a screen-pixel minimum (the marker
  floor pattern). Bridges: a short bar across the stroke — one third of the
  edge — in the outline ink `#141414` at the edge midpoint. Drawn in the
  terrain layer (under markers, over fills), per chunk. *[amended 2026-09-09
  by ruling on PR #681: round 8 ships rivers in **near mode only** (≥ 14
  px/hex). The far texture is one texel per hex and a river runs between
  hexes, so "1-px lines in the far texture" was not implementable; rivers at
  world zoom are #692, a vector polyline overlay.]*
- **Legend.** *Rivers* and *Bridges* entries in the help list; a river
  swatch in the terrain legend.
- **Route planning.** The existing red-mark and "No land route" behaviours
  apply unchanged; a route that detours to a bridge simply renders longer.

### Tests

- `Hexes.edgeBetween` symmetry: `edgeBetween(a,b) == edgeBetween(b,a)` for
  every neighbour pair on odd and even rows; `0` for non-neighbours; the
  owning hex is unique.
- Codec: v2 round trip with edges; a v1 chunk decodes with a zero edge plane;
  the client decoder accepts both.
- Generation over a seed batch: every river ends at water or joins another;
  no river edge touches a mountain hex; bridge spacing honoured; mouth
  bridged; **one traversable region per landmass** under the edge-aware
  rule; deterministic.
- `MovementPass`: blocked at an unbridged edge with the note and the path
  kept; crosses at a bridge.
- `validateSubmission`: refusal message for an unbridged crossing; accepted
  at a bridge.
- Client `pathfind.test.ts`: routes around an unbridged river to the bridge;
  refuses when no bridge exists.

---

## 4. Cross-cutting

### Epic and rounds

- New epic issue **"Living map"** (Epic 12) with this spec linked; a row in
  `docs/superpowers/plans/2026-08-18-epics.md`.
- **Round 7 — "Living map I: ranges and cities"**: sections 1 and 2, one
  plan, one milestone, tasks via the normal pipeline. Ends with a dev
  regenerate.
- **Round 8 — "Living map II: rivers"**: section 3, its own plan and
  milestone. Ends with a dev regenerate.
- Production regenerates when Georg says, after at least one dev world of
  playtesting per round.

### Spec amendments (founding spec)

- **Visibility**: "…No fog of war in v1." gains: "One exception: cities are
  hidden until any empire's control or army reaches them, then public to
  everyone, permanently (Living Map epic)."
- **Winning**: "The scoreboard (area, income, hexes taken/lost per tick)…"
  gains "cities held".
- **Map generation**: already says "seeded noise → continent mask, terrain
  bands, rivers"; gains "ridges with passes, cities".

### Design-system additions (the canvas Georg maintains)

Proposed values; Georg adjusts on the canvas, the client mirrors the canvas.

- **Map board**: *River ink* — a blue clearly lighter than water `#0e1e3e`
  so it reads on plains and forest (proposal `#3d7bd6`); *Bridge* — outline
  ink `#141414` cross-stroke; *City marker* — hexagon, neutral fill
  `#e8e8f0` (reads as neither landscape nor any empire hue; the grey/brown
  ban is about empires, and a city is not one), owner-ink fill when held;
  *Pass* — nothing new, it is hills.
- **Icons board**: a **city** glyph (filled, game-icons style) added to the
  set; `client/CREDITS.md` gains its attribution line.
- **Legend**: the new entries listed above.

### Tick pipeline

`IncomePass → MovementPass → BattlePass → EmissionPass → FrontPass →
DiscoveryPass → SupplyDecayPass → CapturePass`. Report gains
`CityDiscovered`; the story gains one sentence; order validation gains one
refusal.

### Tuning (all new knobs, defaults to be playtested on dev before production regenerates)

| Knob | Default | Section |
|---|---|---|
| `terrainMoveCost[MOUNTAIN]` | `4 → -1` | 1 |
| `ridgesPerThousandLandHexes` | `0.6` | 1 |
| `ridgeLength` | `45` | 1 |
| `passSpacing` | `12` | 1 |
| `citiesPerThousandLandHexes` | `1.2` | 2 |
| `citySpacing` | `18` | 2 |
| `cityIncome` | `1000` | 2 |
| `riversPerThousandLandHexes` | `0.8` | 3 |
| `riverMinLength` | `15` | 3 |
| `bridgeSpacing` | `10` | 3 |

Every knob is a `Tuning` field with an `er.tuning.*` override, like the rest.

### Compatibility

- Existing snapshots and chunks load with an empty city list and a zero edge
  plane; a running world is never migrated.
- The client accepts chunk codec v1 and v2 during the round-8 deploy window;
  the server emits v2 from the round-8 deploy on.
- `Tuning` defaults changing (`MOUNTAIN` cost) apply on the next server
  start to any world — a pre-epic world's blob mountains become impassable
  blobs. Acceptable on dev; production regenerates before it matters.

### Testing & gates

TDD throughout. Sim: deterministic-generation batch tests asserting the
invariants named per section; pass-level unit tests. Server: codec round
trips and version fallback (Testcontainers where persistence is involved);
`/world/meta` payload assertions on raw JSON. Client: jsdom tests for
scoreboard, Legend, story, Empire tab, pathfinder; **screenshot passes for
every visible change** (ranges at world zoom, a discovered city neutral and
held, a river with a bridge, the Legend) at 390×844 and 1280×800, frames to
`xr-screenshots/pr-<n>/`. Gates per task as today: client gate and/or
`./gradlew :server:test :sim:test`.

## Out of scope (named so nobody drifts into it)

- Per-empire fog of war (Epic 4). Discovery is the only hidden state, and it
  is global once triggered.
- Naval movement, rivers as sea lanes (Epic 6).
- City growth, levels, walls, defence bonuses, recruiting at cities.
- World events hooked to cities — barbarians, plagues, golden ages (Epic 10;
  cities are the natural anchor for them later).
- Overlaying rivers, ranges or cities onto the running production map.
- Rivers as hexes, or river hexes with a crossing cost (considered, rejected
  in favour of edges).
- A tactical layer at bridges and passes (Epic 11).
