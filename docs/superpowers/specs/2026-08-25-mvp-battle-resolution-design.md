# Extra Reality — MVP Battle Resolution & Tick Story Design Spec

*2026-08-25 — approved section-by-section in brainstorming with Georg.*

## Motivation

Until Epic 11 (tactical battle layer) exists, the MVP needs a simple way
battles resolve and a clear answer to "who wins control over an area."
Today armies are immortal: nothing in the sim ever reduces a force's
strength from combat, so two colliding armies radiate opposing pressure at
each other forever and a war cannot be *won* by destroying the enemy's
forces — only stalled. And when a tick does change the world, the log
gives no account a player can follow.

Two deliverables, one round:

1. **Mutual attrition battles** — engaged opposing forces grind each
   other's strength down each tick; battles resolve over days as one
   side's forces die, and the existing supply/front passes then hand the
   winner the ground.
2. **The tick story** — a detailed, narrative log of what happened in the
   last tick, readable as a story, so cause and effect can be traced.

This is the interim resolution Epic 11 will later augment or replace.

## Decisions

| Question | Decision |
|---|---|
| Battle model | Mutual attrition per tick (Lanchester-style); no discrete one-tick battles |
| Engagement | Fixed `battleContactRadius` (default 3) **and** a trespass gate |
| Trespass test | Disc-majority: a force trespasses against empire X if X owns strictly more hexes than the force's own empire in the 7-hex disc around it (radius 1) |
| Modifiers | Garrison defense ×, home-ground ×, per-terrain × — one integer-percent knob each, in `Tuning` |
| Loss application | Computed from a pre-battle snapshot of all strengths, applied simultaneously; integer math; deterministic |
| Pipeline placement | New `BattlePass` after `MovementPass`, before `EmissionPass` |
| Death & area | No new cleanup: `CapturePass` already culls strength ≤ 0; decay/front passes flip the dead side's blanket |
| Tick log | Sim emits **typed, language-free events** in the tick report; the client composes them into a second-person narrative |
| Story scope | Latest tick only (as the Log tab works today), own-empire perspective |

## 1. Engagement

The naive gate — "engaged if the enemy stands on your territory" — breaks
against the blanket mechanic: an invader's emission flips the hexes under
its feet to its own empire as it walks, so a force deep in enemy land
technically stands on its own hexes. The gate therefore looks *around*
the force, not under it:

- **Trespass:** force F (empire E) is trespassing against empire X if,
  among the hexes of the 7-hex disc centered on F's hex (F's hex plus its
  up-to-6 neighbors), X owns **strictly more** hexes than E does. An
  invader in a dragged pocket is surrounded by X's hexes → trespassing.
  A border patrol on its own side keeps a majority of its own hexes →
  safe. Neutral hexes count for nobody.
- **Engagement:** forces F (empire A) and G (empire B, B ≠ A) are engaged
  when `Hexes.distance(F.hex, G.hex) ≤ battleContactRadius` **and** (F is
  trespassing against B, **or** G is trespassing against A).

Properties this buys: peaceful neighbors can stand armies eye-to-eye
across a border indefinitely; the war starts when someone crosses; once
one side crosses, *both* sides bleed. Armies and garrisons both
participate — killing the defending garrison is how an area actually
falls.

## 2. The loss formula

Per engaged force F, per tick, all integer math:

```
effective(G) = G.strength
             × garrisonDefenseFactor(G)                    // 100 unless G is a garrison
             × homeGroundFactor(G)                         // 100 unless G's disc-majority is its own empire
             × terrainBattleFactor[terrain(G.hex)]
             / 1_000_000                                   // three percent factors
loss(F)      = max(1, Σ effective(G) over all G engaged against F / attritionDivisor)
loss is capped at F.strength.
```

`Tuning` gains five fields, following the existing field style:

```kotlin
val battleContactRadius: Int = 3,        // forces this close to a trespassing enemy fight
val attritionDivisor: Int = 10,          // per-tick loss = enemy effective strength / divisor
val garrisonDefenseFactor: Int = 150,    // % — dug-in garrisons punch above their weight
val homeGroundFactor: Int = 125,         // % — majority-own disc (same test as trespass)
val terrainBattleFactor: IntArray = ...  // % per terrain id — see below
```

`terrainBattleFactor` defaults to one entry per `Terrain` id, **all 100**
(no terrain effect until someone tunes one; water's entry exists for
index alignment but is never read — forces cannot stand on water).

Losses are computed against a snapshot of strengths taken before any are
applied — simultaneous resolution, no first-mover advantage, and no
dependence on iteration order. Forces iterate in ascending id order so
the report's event order is deterministic too.

**Pacing at defaults** (3-hour ticks): 100 vs 100 → each loses 10/tick,
mutual destruction in ~10 ticks ≈ 30 hours. 200 vs 100 → the weaker dies
in 5 ticks, the winner marches on with ~150. A 50-strength garrison at
150% × 125% home ground punches like ~94. Battles are multi-day events;
a war still takes weeks. All of it retunable without code changes.

## 3. Pipeline & aftermath

New `sim/src/main/kotlin/er/sim/pass/BattlePass.kt`, run **after
`MovementPass`, before `EmissionPass`**: this tick's positions fight, and
a force destroyed this tick does not emit this tick. `CapturePass`
already removes strength ≤ 0 forces and handles elimination; the dead
side's blanket then decays (`SupplyDecayPass`) and flips (`FrontPass`/
`EmissionPass`) through mechanics that already exist. "Who wins the
area" is therefore: destroy the defenders, and the existing passes hand
you the ground.

No changes to any existing pass.

## 4. The tick story

### 4a. Typed events from the sim (language-free)

The sim must stay deterministic and presentation-free, so `TickReport`
gains a per-empire ordered event list — data, not prose. Sealed type
`ReportEvent`, serialized into the report JSON the server already stores
and broadcasts:

- `ArmyMoved(armyId, fromHex, toHex, hexesRemaining)` — emitted by
  `MovementPass` when an army advanced this tick.
- `BattleTick(kind, forceId, lossTaken, strengthAfter, opponents)` —
  emitted by `BattlePass` for each engaged own force; `opponents` is a
  list of `(empireId, kind, forceId, lossInflicted, strengthAfter)` — the
  numbers the story needs to narrate both sides of the exchange. One
  event per engaged force per tick.
- `ForceDestroyed(kind, forceId, hex, byEmpireIds)` — strength hit 0 in
  battle. Also emitted into each opposing empire's list (their story says
  they destroyed it).
- `ForceLost(kind, forceId, hex, cause)` — non-battle removal
  (bankruptcy shrink to 0, disband).
- `OrderApplied(type, ...)` / `OrderRejected(type, reason)` — recruit,
  garrison build, reinforce, disband; rejections carry the existing
  notes' reasons.
- `TerritoryDelta(gained, lost)` plus per-opponent
  `TerritoryExchange(empireId, takenFromThem, lostToThem)` where
  `FrontPass`/`EmissionPass` flips attribute an opponent.
- `Economy(income, upkeep, treasuryAfter, bankrupt)` — from `IncomePass`.
- `EmpireEliminated(empireId)` — world-visible: emitted into every
  empire's list.

Existing free-text `notes` remain for anything not yet typed; the story
renders them as a plain trailing list so nothing a pass reports is ever
silently dropped.

### 4b. The narrative renderer (client)

`client/src/ui/story.ts`, pure and fully unit-testable:
`tickStory(report, meta): string[]` — ordered paragraphs composed from
the viewing empire's events, second person, empires by name, forces by
their panel labels ("Army 2", "Garrison 1"). Locations are humanized as
compass bearings from the empire's capital ("north-east of your
capital"), computed from hex coordinates — no raw hex ids in the story.

Composition order tells the tick as a story: battles first (the dramatic
beat), then deaths, then movements, then territory, then economy, then
world events, then leftover notes. Example output the spec commits to
(same data as §2's worked examples):

> **Tick 214.**
> Your Army 2 fought Redmark's Garrison 1 north-east of your capital,
> taking 9 losses (now 88) and inflicting 14 (their garrison stands at
> 36). The battle continues.
> Your Army 1 marched 6 hexes north — 11 to go, about 2 more ticks.
> You took 340 hexes from Redmark and lost 120 to Redmark's push in the
> south. Net: +220 territory.
> Income 500 against upkeep 320 left the treasury at 1,840.
>
> **Tick 215.** (after the war ends)
> Your Army 2 destroyed Redmark's Garrison 1 north-east of your capital,
> taking 4 losses (now 84). The area lies open.

Rendering rules the tests pin: an engaged force always produces a battle
sentence; a destroyed force produces a destruction sentence in **both**
empires' stories; numbers in the story always match the report's numbers
exactly (the story is a *view* of the report, never a second source of
truth); an empty tick renders "A quiet tick." rather than nothing.

### 4c. Log tab

The Log tab leads with the story paragraphs; the existing structured
report rendering (`ui/report.ts`) stays below it as the detail view. The
unviewed-tick badge behavior is unchanged.

## 5. Server touch

The report JSON already flows through `saveTick`/the WebSocket event as
an opaque payload; the new events ride inside it. The server's only
schema-visible change: the per-empire report DTO gains the typed event
array. No new endpoints.

## 6. Testing

- TDD throughout. `BattlePass` unit tests: engagement gating (patrol vs
  invader, both sides bleed once one crosses), disc-majority trespass at
  the border and in a dragged pocket, simultaneous resolution (mirror
  battles are symmetric), each modifier's effect, the `max(1, …)` floor,
  the cap at current strength, determinism (same state → same report).
- Event-emission tests per emitting pass: the event list matches the
  pass's actual mutations (no event without a change, no change without
  an event for the typed categories).
- `story.ts` tests: the exact example paragraphs above from fixture
  reports; the both-sides destruction rule; numbers traced 1:1 to the
  report; the quiet tick.
- Screenshot pass for the Log tab.

## Out of scope

Epic 11's tactical layer (this is the interim it will replace); war/peace
diplomacy state (Epic 3 — the trespass gate is the MVP stand-in);
retreat/rout mechanics; battle markers on the map (panel/log only this
round); story history beyond the latest tick; localization (the story is
English prose composed client-side).
