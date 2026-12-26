# Extra Reality — MVP Feedback Round 1 Design Spec

*2026-08-19 — from Georg's first-play feedback; approved section-by-section in
brainstorming.*

## Feedback being addressed

1. The map renders squares, not hexagons.
2. Zoom is cumbersome: no buttons, cannot zoom close enough.
3. Gameplay is not intuitive — specifically: no sense of what to do first, the
   order flow is confusing, and the map is hard to read.

**Scope: client-only.** No server or sim changes. All work in `client/` plus
docs. Base spec: `2026-08-18-extra-reality-design.md` (all its constraints
still bind: TDD, mobile first-class, CC licensing).

## Decisions

| Question | Decision |
|---|---|
| Hex rendering | Dual-mode renderer (Approach A): textures far, vector hexes near |
| Hex look | Thin borders when zoomed in; soft blur acceptable zoomed out |
| Zoom controls | +/− buttons, Home button, double-tap zoom; max scale 24 → 256 px/hex |
| Order flow | Tap destination + client pathfinding; Confirm sends immediately; Submit button removed; manual waypoints behind an "advanced" toggle |
| Readability | Legend overlay, Home + login centered on capital, front emphasis at all zooms, contrast retune, own-capital prominence |
| Tutorial | Guided first-steps card: real actions auto-advance the steps; dismissible, re-openable via "?" |

## 1. Dual-mode map rendering

**Far mode (camera scale < 14 px/hex)** — existing chunk textures with two
changes:

- Linear filtering (not nearest): the control field reads as a soft blanket
  when zoomed out.
- Front baking: while building chunk pixels, darken a hex's texel ~40% when
  any neighbor has a different non-neutral owner. Cross-chunk-edge neighbor
  checks use loaded adjacent chunk data; a missing neighbor chunk means no
  darkening (self-corrects when it loads and the chunk refreshes).

**Near mode (scale ≥ 14 px/hex)** — a viewport-culled vector layer replaces
the textures:

- True odd-r pointy-top hexagons (odd rows offset half a hex), same fill
  colors as the textures, thin border stroke (~1px equivalent, subtle dark,
  alpha fades toward the threshold to soften the mode switch).
- Front contour: shared edges between different empires drawn as a heavier
  contrasting stroke.
- Culling: visible hexes + 1 ring drawn into one Graphics, rebuilt on camera
  change, throttled to animation frames (≤ ~5,000 hexes at threshold).
- Markers, overlays, and selection highlights render identically in both
  modes (separate container, unchanged).

**Hit-testing uses exact geometry at ALL zooms** (amended during planning):
`client/src/hexgeo.ts` — hex center, corner polygon, pixel→hex — is the
single geometry source for hit-testing, markers, and overlays in both modes;
only the far-mode texture remains square-approximate (≤ half-hex visual
offset on odd rows, imperceptible below the threshold). Fully unit-tested:
`pixelToHex(hexCenter(h)) === h`, and edge-adjacent points resolve
consistently with `neighborsOddR`.

Threshold and all colors are named constants in one place.

## 2. Zoom and camera controls

- Scale range [0.25, 256] px/hex (was [0.25, 24]) — max zoom shows a handful
  of hexes on a phone. All zoom paths clamp identically.
- Button cluster on the map edge (≥44px targets, thumb-reachable): **+**,
  **−** (×1.6 steps anchored at screen center, ~150ms eased animation) and
  **⌂ Home** (animated jump to own capital at ~6 px/hex).
- Double-tap / double-click: ×2 zoom anchored at the tap point. Second tap
  within 300ms/24px cancels the pending single-tap. The single-tap
  confirmation delay applies only when nothing is selected; mid-order-flow
  taps fire immediately (no lag while laying paths).
- Login starts the camera at the Home position (own capital) instead of the
  map corner.
- Camera tween: small `animateTo(camera, target, ms)` helper driven by the
  Pixi ticker, cancelled by any user input. Pure math, unit-tested.

## 3. Order flow

- **Tap destination:** tap own army → tap any land hex → client A*
  (odd-r neighbors, water impassable, hex-distance heuristic, 50,000
  explored-node cap) computes the path; full path renders as overlay with a
  destination marker. Tapping another hex re-routes. Undo clears the
  destination. Unreachable target (enclosure or cap): target flashes red +
  hint "No land route"; stays in dest mode.
- **Confirm = send.** Confirm queues the move and immediately submits the
  full order set (safe and idempotent under the existing replace semantics +
  submittedOrders tracking). Garrison placement, Recruit, and Disband also
  submit on completion. The separate Submit button is removed.
- **Failure:** failed submit shows a persistent "Orders not sent — Retry"
  banner; the queue survives; Retry re-submits the full set. A status line
  always states the truth: "N orders locked in for the next tick" / "Not
  sent — retry".
- **Manual path toggle:** toolbar toggle (default off) restores
  adjacent-waypoint tapping for exact front tracing; same Confirm-sends
  behavior.
- **Selection legibility:** selected army gets a highlight ring; its
  currently queued path renders on selection.
- New pure module `client/src/pathfind.ts` (A* + caps), unit-tested on
  fixtures: shortest path, water avoidance, unreachable, cap-exceeded.
  Pathfinding treats hexes in unloaded chunks as impassable (hint: "map
  still loading"). `OrderBuilder` gains a `dest` mode alongside `path`.

## 4. Map readability

- **Legend:** toggleable overlay (map corner, both layouts): terrain
  swatches, control-shading gradient bar in the player's own color ("faint =
  weakly held"), front-seam sample, marker shapes, "enemy forces show in
  their empire's color". Pure DOM render (jsdom-tested) built from the same
  exported color constants the map uses.
- **Contrast retune:** one pass over the palette table: water unmistakably
  darker/bluer than land; raise the weak-control mixing floor so control
  1–40 is visibly owned; separate the terrain tones enough for a phone in
  daylight. Constants exported for the legend.
- **Own-capital prominence:** bigger marker with a white halo ring (enemy
  capitals unchanged).

## 5. Guided first steps (tutorial)

- **Trigger:** first login on a device (localStorage flag) when the account
  has an empire. Re-open via a **?** button; ✕ dismisses permanently (flag
  set; never auto-reopens).
- **Form:** slim card docked at the map top (safe with mobile bottom
  sheets), one step at a time with progress dots. Steps advance on real
  in-game events; the card never blocks input, grays the screen, or forces
  order:
  1. "This colored area is your empire." → advances on Home press.
     [amended 2026-09-08: the "or 2s after the login camera settles" timer
     was removed by #569 / PR #570 — it was the only step a clock could
     complete; every step now advances on a player action]
  2. "Tap your army — the round marker with your color." → on army selection.
     [amended: marker wording matches actual circle markers]
  3. "Tap where it should march. Anywhere on land." → when a destination
     path renders.
  4. "Confirm sends the order." → on successful submit.
  5. "The world moves every N minutes" (N from meta) "— your color follows
     your army like a blanket. Come back after the next tick." Shows the
     countdown, points at Legend, ✕ closes.
  Out-of-order play still advances the matching steps.
- **Mechanics:** pure `client/src/tutorial.ts` state machine (steps,
  advance-on-event, skip/reopen) fed by existing seams (store subscription,
  `OrderBuilder.onModeChange`, submit success). Unit-tested with event
  sequences incl. out-of-order. Card render is a small jsdom-tested DOM
  function.

## Error handling

- Unreachable destination → non-blocking hint, dest mode retained.
- Submit failure → persistent Retry banner, queue intact (already guaranteed
  by the store's snapshot semantics).
- Pathfinding over unloaded chunks → impassable + "map still loading" hint.

## Testing

TDD throughout, per the base spec. Pure modules carry the coverage: hexgeo,
pathfind, camera tween, double-tap discrimination, OrderBuilder dest mode,
auto-submit/banner state, tutorial sequences, legend render (jsdom), plus
the mode-threshold hit-test consistency check. The two render modes are
verified by eye — and an **on-device visual pass (desktop + real phone) is an
explicit final task this round**, not a deferral.

## Process

New GitHub epic issue "Epic: MVP feedback round 1" with task issues and the
same stacked-PR flow. Approximately 7 tasks: (1) hexgeo + dual-mode
renderer, (2) front baking/contour + contrast retune, (3) zoom controls +
camera animation, (4) pathfinding, (5) order-flow rework, (6) legend +
capital prominence, (7) tutorial + on-device visual pass.

## Out of scope

Server/sim changes of any kind; shader rendering; minimap; sound; any Future
directions epic content.
