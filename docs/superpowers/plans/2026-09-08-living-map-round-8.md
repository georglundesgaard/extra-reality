# Living Map II — Rivers on Hex Edges Implementation Plan (Round 8)

> **For agentic workers:** this round runs through the GitHub agent
> workflow, not through an in-session executor. Follow
> `docs/superpowers/agent-protocol.md`: claim the issue, work the task
> below TDD, open a PR, wait for a reviewer verdict. Steps use checkbox
> (`- [ ]`) syntax for tracking.

**Goal:** A freshly generated world has rivers running *between* hexes,
flowing downhill from the ranges to the coast, crossed by armies only at
bridges — so a river is a border you can see, a bridge is a place worth
holding, and a march that ignores them is refused before it is queued.

**Architecture:** One new per-hex byte, the **edge plane**, packs the three
edges each hex owns (E, SW, SE) at two bits apiece; `Hexes.edgeBetween`
is the single lookup every consumer uses. The sim gains river generation
(downhill along edges, bridges at intervals, the traversability invariant
re-run edge-aware) and one movement rule in three places (movement pass,
order validation, client pathfinder). The chunk codec goes to **v2** (4
bytes per hex + a version word) and the snapshot codec to **v3**; both
decode the previous version with a zero edge plane, and the client
accepts both chunk versions for the deploy window. Rendering draws river
strokes along shared hex boundaries and a bridge cross-stroke, in a river
ink token mirrored from the design-system canvas. Emission, supply and
fronts do not change: **a river is a wall for armies, not for control.**

**Depends on round 7** (`2026-09-08-living-map-round-7.md`): `Traversal`
(task 1 there) gains an edge-aware mode here; snapshot **v2** (round 7,
task 3) becomes **v3** here. Round-8 task 1 is blocked by round 7's task 7.

**Tech Stack:** Kotlin sim + Ktor server (Testcontainers), TypeScript /
PixiJS client (Vitest + jsdom).

**Spec:** `docs/superpowers/specs/2026-09-08-living-map-epic-design.md`
— sections 3 and 4. Read it first; §3's *Data* paragraph fixes the edge
ownership rule and the lookup, and every task below leans on both.

## Global Constraints

- TDD: failing test first, watched failing for the stated reason.
- Sim/server gate after every sim or server change:
  `./gradlew :server:test :sim:test` (Docker). Client gate after every
  client change: `cd client && npx vitest run && npx tsc --noEmit && npx vite build`.
- **Determinism** as in round 7: `SplittableRandom(seed xor SALT)`, new
  salts as distinct `private const val`s, no wall clock.
- **Edge ownership rule (spec §3), verbatim:** a hex owns its edges toward
  **E, SW, SE** (`Hexes` direction indices 1, 4, 5). The neighbour on the
  other side owns W, NW, NE. Opposites: W↔E, NW↔SE, NE↔SW. Edge state:
  `0 = none, 1 = river, 2 = bridge` (bridge implies river). Nobody reads
  the byte directly except `Hexes.edgeBetween` and the codecs.
- **Old data keeps loading:** snapshot v1/v2 and chunk v1 decode with a
  zero edge plane; nothing migrates a running world. New `Tuning` fields
  default so dev boots unchanged.
- **Densities are integers per 10,000 land hexes** (no double loader):
  spec "0.8 per thousand" → `riversPer10kLand = 8`.
- **The principle:** `EmissionPass`, `FrontPass`, `SupplyDecayPass`,
  `BattlePass`, `IncomePass` do not learn about edges. Only movement does.
- Copy: input-neutral (#433), subject-first Legend entries (#430), one
  wording per fact across Log and panel (#537).
- Screenshot passes for tasks 5 and 6 at **390×844** and **1280×800**.
- Branches `r8-task-<n>-<slug>`, **all stacked**, the first based on
  round 7's task-7 branch (or `main` once it has merged). PR bodies carry
  "Blocked by" + "Closes #<issue>"; commits end with the standard trailers.

## File structure

| File | Task | Responsibility |
|---|---|---|
| `sim/.../Hexes.kt` | 1 | `EDGE_*` constants, `ownsEdge`, `edgeBetween`, `setEdge` |
| `sim/.../WorldState.kt`, `Snapshot.kt` | 1 | `edges: ByteArray`; snapshot **v3**, v1/v2 fallback |
| `sim/.../Traversal.kt` | 2 | `regions(s, t, edgeAware = true)` |
| `sim/.../MapGen.kt`, `Tuning.kt`, `server/.../Config.kt` | 2 | river pass, bridges, edge-aware invariant; 3 knobs |
| `sim/.../pass/MovementPass.kt`, `server/.../OrderRoutes.kt` | 3 | the movement rule, the note, the refusal |
| `sim/.../ChunkCodec.kt`, `client/src/chunk.ts` | 4 | chunk **v2** (4 B/hex + version), client decodes v1 and v2, `Chunk.edges`, `edgeBetween` |
| `client/src/pathfind.ts`, `client/src/orders.ts`, `client/src/main.ts` | 5 | edge-aware neighbour expansion; wiring; refusal copy |
| `client/src/colors.ts`, `client/src/map.ts`, `client/src/ui/legend.ts` | 6 | `RIVER_INK`, strokes + bridges (near Graphics + far texture), Legend entries + swatch |
| docs / dev regenerate | 7 | round close (coordinator + Georg) |

---

### Task 1: The edge plane — `Hexes.edgeBetween`, `WorldState.edges`, snapshot v3

**Files:** `sim/.../Hexes.kt`, `sim/.../WorldState.kt` (`edges: ByteArray`
sized `width*height`; `empty()` zero-filled; the full constructor gains
the parameter with a zero default so every caller compiles),
`sim/.../Snapshot.kt` (`VERSION = 3`; v1 and v2 accepted), tests
`HexesTest.kt`, `SnapshotTest.kt`, `WorldStateTest.kt`.

**Interfaces produced:**
```kotlin
object Hexes {
    const val EDGE_NONE = 0; const val EDGE_RIVER = 1; const val EDGE_BRIDGE = 2
    /** Direction index (W=0,E=1,NW=2,NE=3,SW=4,SE=5) from a to b, or -1 if not neighbours. */
    fun direction(a: Int, b: Int, width: Int, height: Int): Int
    /** The state (0/1/2) of the edge shared by a and b; 0 when not neighbours. */
    fun edgeBetween(s: WorldState, a: Int, b: Int): Int
    /** Sets the shared edge's state on whichever hex owns it. */
    fun setEdge(s: WorldState, a: Int, b: Int, state: Int)
}
```
Owned slots: direction 1 (E) → bits 0–1, 4 (SW) → bits 2–3, 5 (SE) →
bits 4–5 of `edges[hex]`. For directions 0, 2, 3 the lookup goes to the
neighbour's slot for the opposite direction (E, SE, SW respectively).

- [ ] Failing tests: `HexesTest` — `direction` is correct for all six
  neighbours on an even and an odd row and `-1` for a non-neighbour;
  `edgeBetween(a,b) == edgeBetween(b,a)` after `setEdge(a,b,RIVER)` for
  every neighbour pair of a centre hex on both row parities; setting one
  edge leaves the other five of both hexes `0`; `setEdge` on a
  non-neighbour pair throws. `SnapshotTest` — v3 round trip preserves
  `edges`; a v2 stream (as round 7 writes it) decodes with all-zero
  `edges`; a v1 stream still decodes (empty cities, zero edges).
  `WorldStateTest` — `empty()` has `edges.size == size`, all zero.
- [ ] Implement; gates; commit `r8-task-1-edge-plane` (stacked on round
  7's task-7 branch, or `main` once merged).

### Task 2: Rivers and bridges in `MapGen`, edge-aware traversability

**Files:** `sim/.../MapGen.kt` (river pass after cities),
`sim/.../Traversal.kt` (`regions(s, t, edgeAware: Boolean = false)` —
when true a step `a→b` is disallowed if `edgeBetween(s,a,b) == EDGE_RIVER`),
`sim/.../Tuning.kt` (`riversPer10kLand = 8`, `riverMinLength = 15`,
`bridgeSpacing = 10`), `server/.../Config.kt`, tests `MapGenTest.kt`,
`TraversalTest.kt`. **Stacked on task 1.**

**Interfaces consumed:** `Hexes.edgeBetween/setEdge` (task 1);
`MapGen`'s elevation noise (round 7 exposes it as a private
`elevationAt(seed, x, y)` — reuse, do not duplicate).

- [ ] Failing tests: `TraversalTest` — a plains 10×10 with a river drawn
  down one column of edges: `edgeAware=false` → one region,
  `edgeAware=true` → two; one bridge edge → one. `MapGenTest` (same seed
  batch as round 7): river count within ±1 of `land*8/10_000`; **every
  river ends at water or at another river edge** (walk each river from
  its source: the last edge borders a water hex, or the next edge is
  already river); **no river edge touches a mountain hex** on either
  side; along each river every window of `bridgeSpacing` edges contains a
  bridge and the mouth edge is a bridge; `Traversal.regions(edgeAware=true)`
  has one region per landmass; determinism (`edges` byte-equal across two
  runs); rivers shorter than `riverMinLength` do not exist.
- [ ] Implement per spec §3 *Generation*: sources from the top quintile of
  elevation among non-mountain land hexes adjacent to hills or mountains
  (`RIVER_SALT`); flow: at hex `h`, candidate edges are those to
  non-mountain neighbours with elevation ≤ current and not already river
  on this river; pick the lowest (seeded tie-break); mark `EDGE_RIVER`;
  stop at water (mouth) or when the chosen edge is already river
  (confluence); discard and redraw (bounded 20 attempts) when shorter than
  `riverMinLength`; bridges every `bridgeSpacing` edges plus the mouth;
  then the edge-aware invariant: for each non-largest region, the river
  edge on its boundary whose crossing reaches the largest region in the
  fewest hexes becomes `EDGE_BRIDGE`; repeat. Gates; commit
  `r8-task-2-rivers-and-bridges` (stacked).

### Task 3: The movement rule — pass, validation, messages

**Files:** `sim/.../pass/MovementPass.kt` (before the terrain-cost check:
`if (Hexes.edgeBetween(s, army.hex, nextHex) == Hexes.EDGE_RIVER) { note "river blocks — no bridge"; break }`
— keeps the path, like water), `server/.../OrderRoutes.kt`
(`validateStructural` Move branch: consecutive pairs
`(army.hex, path[0]), (path[i], path[i+1])` with an unbridged river →
`"move path crosses a river without a bridge"`), tests
`MovementPassTest.kt`, the `validateSubmission` tests. **Stacked on task 2.**

- [ ] Failing tests: `MovementPassTest` — army at `a`, path `[b, c]`, river
  on `a–b`: after the tick the army is at `a`, path intact, note present;
  bridge on `a–b`: it walks; river on `b–c` only: it reaches `b` and stops
  with the note. Validation — a path with an unbridged crossing is refused
  with the exact message; the same path with a bridge is accepted; the
  existing water refusal still fires first for water.
- [ ] Implement; gates; commit `r8-task-3-river-movement-rule` (stacked).

### Task 4: Chunk codec v2 (server) and a dual-version client decoder

**Files:** `sim/.../ChunkCodec.kt` (header becomes 16 bytes:
`cx, cy, tickLow, version=2`; payload `terrain, owner, control, edges`
per hex; `SIZE` unchanged), `client/src/chunk.ts` (`Chunk.edges: Uint8Array`;
`decodeChunk` accepts `byteLength 12300` → v1 (zero edges) and `16400` →
v2; anything else throws with both expected lengths in the message;
`export function edgeBetween(a: number, b: number, width: number, height: number, edgesAt: (hex: number) => number | null): number`
mirroring `Hexes.edgeBetween`, returning `0` for unloaded), tests
`ChunkCodecTest.kt`, `client/test/chunk.test.ts`. **Stacked on task 3.**
Server chunk responses are cached per tick already; new bytes per tick
need no cache change.

- [ ] Failing tests: `ChunkCodecTest` — length `16 + 64*64*4`, version word
  `2`, edges round-trip for a chunk straddling the world edge (padding
  hexes carry `0`). `chunk.test.ts` — a v1 buffer decodes with zero
  `edges` and the same terrain/owner/control as today's test fixtures; a
  v2 buffer decodes `edges`; a wrong length throws naming both sizes;
  `edgeBetween` symmetry on both row parities via `edgesAt`; `0` when a
  side is unloaded.
- [ ] Implement; gates both sides; commit `r8-task-4-chunk-codec-v2`
  (stacked).

### Task 5: Client pathfinder learns the rule; refusal copy

**Files:** `client/src/pathfind.ts` (`findPath(..., terrainMoveCost?, edgeBetween?: (a: number, b: number) => number)`
— skip a neighbour when `edgeBetween(current, neighbor) === 1`),
`client/src/orders.ts` (pass an `edgeBetween` built from the store's
chunks via `chunk.ts`'s helper), `client/src/main.ts` (wiring), tests
`client/test/pathfind.test.ts`, `orders.test.ts`. **Stacked on task 4.**

- [ ] Failing tests: `pathfind.test.ts` — a 12×12 plains grid with a
  river along a column of edges and one bridge: the route crosses at the
  bridge and nowhere else; with no bridge → `null` and the existing
  "No land route" surface; the water and mountain behaviours from round 7
  unchanged. `orders.test.ts` — dest mode with the river fixture yields a
  path through the bridge; the toolbar's route estimate reflects the
  detour (hex count grows).
- [ ] Implement; client gate; **screenshot pass**: a planned route detouring
  to a bridge at both sizes (fixture world on the PR preview or a local
  world). Commit `r8-task-5-client-pathfind-rivers` (stacked).

### Task 6: Rendering — river ink, bridge cross-strokes, Legend

**Files:** `client/src/colors.ts` (`export const RIVER_INK = 0x3d7bd6` —
**proposal; mirror the design-system canvas if Georg has set it**),
`client/src/map.ts` (near mode: in the per-hex Graphics pass, for each
hex and each of its three owned edges with state ≥ 1, stroke the segment
between the two shared corners — corner indices per direction documented
in `hexgeo.ts` — width `max(0.12, 2.5 * perPx)` in `RIVER_INK`; state `2`
adds a perpendicular cross-stroke of length one third of the edge in
`MARKER_OUTLINE`; far mode: `rebuildChunkTexture` draws the same edges as
1-px lines so rivers read at world zoom), `client/src/hexgeo.ts`
(`export function edgeCorners(hex, dir, width): [number, number, number, number]`),
`client/src/ui/legend.ts` (*Rivers* entry: "run between hexes and stop
armies; cross at a bridge — the short bar across the line"; *Bridges*
folded into it as one entry; terrain legend gains a river swatch row),
tests `hexgeo.test.ts`, `colors.test.ts`, `legend.test.ts`. **Stacked on
task 5.**

- [ ] Failing tests: `hexgeo.test.ts` — `edgeCorners(h, dir)` for the
  three owned directions returns the two corners shared with the
  neighbour in that direction (assert the same segment from the
  neighbour's opposite direction); `colors.test.ts` — `RIVER_INK` is not
  within the empire palette and is distinguishable from `TERRAIN_COLORS[WATER]`
  (luminance delta ≥ 0.2); `legend.test.ts` — the Rivers entry text and
  the swatch row exist. (Pixi drawing: screenshot pass.)
- [ ] Implement; client gate; **screenshot pass**: a river with a bridge at
  world zoom and mid zoom, the Legend row, both sizes. Commit
  `r8-task-6-river-rendering` (stacked).

### Task 7: Round close — dev regenerate, design-system mirror, calibration (coordinator + Georg)

**Files:** none new in code. `docs/superpowers/plans/2026-08-18-epics.md`
(Epic 12 row → "round 8 shipped"); the founding-spec *Map generation*
line already names rivers (round 7 task 8 amends it once for both rounds).

- [ ] After task 6 merges: Georg regenerates dev with a **new seed** (the
  `POST /admin/world/regenerate` recipe); if the canvas river ink differs
  from the shipped proposal, a one-line `colors.ts` follow-up mirrors it.
  Calibration on Epic #641 after the first playtest reports: do rivers
  read at world zoom; are bridges findable without the Legend; does a
  detour to a bridge feel like strategy or like friction (`bridgeSpacing`
  is the knob). Production regenerates only on Georg's word, after both
  rounds have had a dev playtest.

## Self-review notes (already applied)

- **Spec coverage:** §3 *Data* → task 1 (plane, lookup, snapshot) + task
  4 (chunk codec, client decoder); §3 *Generation* → task 2; §3
  *Movement* → task 3 (pass, validation) + task 5 (client pathfinder); §3
  *Client* → task 5 (route planning) + task 6 (rendering, Legend); §3
  *Tests* → distributed as listed; §4 rounds/regenerate/design-system →
  task 7.
- **Type consistency:** `Hexes.edgeBetween(s, a, b)` (task 1) is what
  tasks 2, 3 use; the client `edgeBetween(a, b, width, height, edgesAt)`
  (task 4) is what task 5 injects into `findPath`; `Chunk.edges` (task 4)
  feeds task 6's drawing. Edge states `0/1/2` are the same constants on
  both sides.
- **Deviation named:** river density as an integer per 10k land hexes.
- **Deploy window:** server emits chunk v2 from the task-4 deploy; the
  client from task 4 on decodes both, so a client that loads before the
  server restarts, or after, works either way.
