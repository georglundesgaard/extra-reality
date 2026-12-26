# Extra Reality — MVP Feedback Round 4 Design Spec

*2026-08-25 — from Georg's third-play feedback; approved section-by-section
in brainstorming.*

## Feedback being addressed

1. No visible order queue — only a count of queued orders is shown.
2. It is not very visible which army or fortress is selected.
3. An army's path is not shown when the army is selected.
4. Move and build progress are not shown.

Clarified during brainstorming: builds stay instant-at-tick (no multi-tick
construction — the gap is that queued orders are invisible until the tick,
not that they resolve too fast). Everything below is display of state the
game already tracks.

**Scope: client + one server touch.** All work in `client/` except one
addition to the meta payload (`WorldRoutes.kt`). No sim changes. Base spec
`2026-08-18-extra-reality-design.md` still binds (TDD, mobile first-class),
as do rounds 1–2's decisions except where this spec explicitly supersedes
them.

## Decisions

| Question | Decision |
|---|---|
| Order queue | "Orders this tick" section in the Empire drawer tab; humanized rows; per-row Cancel (works on sent orders too, via wholesale re-POST); row tap selects/pans to the target |
| Selection model | `selection: { kind: "army" \| "garrison"; id } \| null` replaces `selectedArmyId`; garrisons selectable with full action parity; map ↔ panel selection synced both ways |
| Selection ring | Screen-space minimum size + capped stroke (round-2 marker machinery) + slow pulse |
| Route display | New route layer: solid executing routes for own moving armies, faint always-on, full-strength + destination marker when selected; screen-space-capped line widths |
| Tick notches / ETA | Client replays the movement-pass budget walk (`terrainMoveCost` × `armyMovePointsPerTick`) to place per-tick notches and derive "arrives in ~N ticks" |
| Queued-state ghosts | Dashed/semi-transparent previews from `pendingOrders`/`submittedOrders`: dashed route (queued move), ghost square (garrison), "+N" at capital (recruit); vanish when the tick consumes them |
| Server touch | Meta payload gains `armyMovePointsPerTick` from `Tuning` |
| Rendering architecture | Concrete containers with one job each (extend existing `map.ts` patterns) — no generic annotations framework |

The old near-invisible path-dot overlay is *replaced* by the route layer,
not debugged: whatever made it invisible dies with it.

## 1. Unified selection

`store.selectedArmyId` becomes
`selection: { kind: "army" | "garrison"; id: number } | null`.

- Tapping a garrison marker selects it; hit-testing mirrors army taps.
- Tapping a panel row selects and pans to the force; selecting on the map
  highlights the panel row. Both directions stay in sync.
- The selection ring gets the round-2 marker treatment it never received:
  screen-space minimum size and stroke cap (the `MAX_STROKE_SCREEN_PX`
  machinery already in `map.ts`), plus a slow pulse so it reads on a busy
  front.
- A selected garrison exposes the same acting affordances as its panel row
  (Disband, with confirm) — full parity with armies.

## 2. Route layer

A new container in `map.ts` draws routes for **own** armies only (enemy
paths are deliberately absent from the protocol — see Out of scope).

- **Executing route** (from `MeDto.armies[].path`, updated each tick):
  solid line from army to destination. Faint always-on for every moving
  army — the whole war plan at a glance — full-strength with a distinct
  destination end-marker when the army is selected.
- **Tick notches + ETA**: the client replays the sim's `MovementPass`
  budget walk (per-hex `terrainMoveCost`, per-tick `armyMovePointsPerTick`)
  to place a notch where each tick ends and to derive "arrives in
  ~N ticks" — shown in the panel row ("Army 2 — 100 str — moving,
  5 hexes · ~2 ticks") and beside the destination while selected.
- Line widths are screen-space-capped like marker strokes: visible at far
  zoom, not smothering at near zoom.

## 3. Queued-state ghosts

Orders that have not ticked yet appear on the map as ghosts
(semi-transparent, dashed), derived purely from the store's
`pendingOrders` + `submittedOrders`:

- Queued **move** → dashed route ("ordered, starts next tick", visually
  distinct from the solid executing route).
- Queued **garrison** → ghost square at the target hex.
- Queued **recruit** → "+N" ghost at the capital.

Ghosts vanish when the tick consumes their order (the store already drops
consumed orders on tick).

## 4. "Orders this tick" (Empire tab)

A new section between Treasury and Forces:

- One humanized row per queued order — "Move Army 2 — 5 hexes · ~2 ticks",
  "Build garrison — 50 str", "Recruit — 100 str", "Disband Army 3".
- Each row has a Cancel (✕), no confirm dialog — cancelling any queued
  order is harmless (the world simply stays as it is; the existing confirm
  guards the *issuing* of a disband, not its cancellation). Cancel works
  on both unsent and sent orders:
  cancelling a submitted order re-POSTs the remaining set — the server's
  `/orders` endpoint replaces wholesale, so this is one call, no new
  endpoint.
- Rows show a subtle "sent" state for `submittedOrders` vs unsent
  `pendingOrders`.
- Tapping a row selects/pans to the affected army or target hex, lighting
  up the corresponding ghost or route.
- Empty state: "No orders queued — they execute at the next tick."
- The old numeric orders-queued count display is retired in favor of this
  list.

## 5. Server touch (the round's only one)

The meta payload in `WorldRoutes.kt` gains `armyMovePointsPerTick`, read
from `Tuning`, next to the existing `terrainMoveCost`. One field; one
server test asserting presence and agreement with tuning.

## 6. Testing & guardrails

- TDD per convention. The tick-notch/ETA walk gets a parity-style unit
  test mirroring `MovementPass` semantics (same shape as the existing
  pathfind tests). Ghost derivation, order-row humanization,
  cancel-resubmit logic, and the selection-model change all get vitest
  coverage; drawer/panel DOM behavior extends the existing jsdom suites.
- **Screenshot pass is mandatory per map-side task** — this round exists
  because state was not *visible*, and green tests have missed exactly
  that before. Before/after at near and far zoom in each PR.
- Client gate after every change:
  `npx vitest run && npx tsc --noEmit && npx vite build`.

## Out of scope

Enemy route visibility (the protocol deliberately omits others' paths —
fog-of-war-adjacent design, Epic 4 territory); multi-tick construction;
minimap; notifications; sound; any Future-directions epic content.
