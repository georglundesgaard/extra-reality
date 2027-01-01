# Unit Types and Supply — Phase 1b of the Isometric Rewrite (Epic 5)

**Date:** 2026-12-26
**Status:** design, approved by Georg 2026-12-26; amended 2027-01-01
(rulings D38 and D39, in sections 3, 5.5 and 6.3; the wall's count in 5.2
reworded; a pointer to the fourth round in section 10)
**Belongs to:** the isometric rewrite master plan
(`docs/superpowers/plans/2026-12-26-isometric-rewrite.md`), Phase 1b. It
builds on rulings D1 (an army holds a count per unit type) and D14
(armies have supplies they can run out of), and it is what Phase 1c (the
steward) and Phase 2 (`/api/v1`) build on. It is a design, not an
implementation plan.

## 1. Intent

Today an army is one number. Every army moves at the same pace, fights
the same way and claims land the same way, so the only choices are how
big an army is and where it goes. Nothing in the rules makes a line of
communication matter: an army deep in enemy land is as strong on its
hundredth tick there as on its first.

This phase gives a player two new things to decide. **Which army does
which job**, because infantry, cavalry and siege troops are each good at
something the other two cannot do. And **how far to reach**, because an
army that loses its connection home lives on a stock that runs out.

It lands in `sim/` and the server's order intake before any client work,
so that the new client is built around armies as they will be, and so
that `/api/v1` is fixed once.

## 2. Goals, non-goals, anti-goals

**Goals**

- Three unit types with distinct jobs on the map. Each rule fits in one
  sentence a player can repeat.
- Armies can be composed, split and joined in the field.
- A supply rule in which lines can be cut and must be protected, and in
  which a player who visits once a day has time to answer a cut.
- Room for far more than 127 realms over a world's life.
- **Unit types change nothing for a world of pure infantry.** Every new
  number is defined relative to today's single strength number, so when
  unit types land the existing sim tests keep their expected values.
  Supply is the deliberate exception: it changes how every army lives,
  infantry included (section 10).

**Non-goals**

- Counters between types (spear beats horse). The model allows them
  later; nobody can playtest them now.
- Veterancy, morale, formations, or damage per individual unit.
- Unit types for garrisons, and fortress upgrades.
- Supplies as things on the map: convoys, depots, captured stores.
- Recruiting anywhere but the capital.
- The steward, the pathfinder and threat assessment (Phase 1c).
- `/api/v1` itself (Phase 2) and anything in the new client.
- The two open rules questions on sieges and garrison anchors (public
  issues #1 and #2). Section 8 says how this design sits beside them.

**Anti-goals** — these would make the phase a failure even if it works

- A rule whose effect a player cannot predict from what the map shows.
- Floating point, or any result that depends on iteration order. The sim
  stays deterministic and integer-only.
- A pure-infantry world that behaves differently from today for any
  reason other than the supply rule.
- Balance presented as settled. No player has seen these rules; the
  numbers here are starting values.

## 3. Decisions

### Georg's rulings (2026-12-26)

Numbered on from the master plan's D23.

| # | Ruling |
|---|---|
| D24 | **Unit types are roles on the map.** Types differ in what job they do — pace, fighting, reach over land — not in which type beats which. Counters wait until there are players to test them. |
| D25 | **Three types: infantry, cavalry, siege troops.** Infantry is slow and strong and wins battles. Cavalry is fast, claims land widely and cuts supply lines, and is weak in battle. Siege troops are very slow and weak in the open, and strong against garrisons. |
| D26 | **Armies can be split and merged in the field**, by two new orders. |
| D27 | **Supply is a connection and a stock.** An army's stock stays full while the army stands on its realm's land and that land connects to the capital. Cut off, the stock drains each tick; empty, the army weakens each tick; reconnected, it fills again. **The capital is the only source.** Garrisons hold the land along a line; they do not produce supplies. |
| D28 | **A cut-off army lasts two days.** The stock is sixteen ticks at the default eight ticks a day; after that the army loses a tenth each tick. Starting values. |
| D29 | **An army at the front is supplied.** An army is connected when connected land of its realm lies within eight hexes of it, even if the hex under it is not yet its own. This refines D27's "stands on its realm's land". |
| D30 | **An army that marches faster than it claims land lives on its stock.** No trail of claimed land follows a marching army. |

D29 and D30 were ruled after an independent review of this document
against the code showed two places where D27's wording met the land
rules as they are. Sections 6.2 and 6.4 give the reasoning.

Proposed in the same conversation and not objected to — Georg's
approval of this document is what settles them: a mixed army moves at
the pace of its slowest type; fighting and control are the sum of what
each type contributes; losses fall across the types in proportion;
garrisons stay untyped and need no supply; supplies cannot be captured;
one stock per army, the same for every type; the existing rule that land
far from an anchor decays stands unchanged.

### Georg's rulings (2027-01-01)

Made after rounds 11 and 12 had landed, and numbered on from the master
plan's D37. The follow-up design,
`docs/superpowers/specs/2027-01-01-phase-1b-follow-up-design.md`, gives
the cases.

| # | Ruling |
|---|---|
| D38 | **Reinforcements arrive with a full stock.** A reinforced army's stock is the average of its own level and a full stock, weighted by the army's size and the number of units added, rounded down, as in a merge. |
| D39 | **A realm that does not own its capital hex cannot reinforce**, as it cannot recruit — a capital under assault included, once its hex has changed owner. |

### Calls made in this document

Georg left the how to this document. Each of these is a call he has not
ruled on and can overturn.

1. **Counts on the army, properties in the tuning** (section 4).
2. **The starting numbers** in section 5.2, including that infantry
   keeps every value today's army has, that siege troops are priced so
   that bringing them is worth it, and that cavalry may project control
   further than today's largest radius.
3. **A split order carries an optional path**, so a detachment marches
   in the tick it is created (section 5.6).
4. **Both halves of a split must hold at least ten units** (section
   5.6). Splitting is free, and without a floor it is a free way to
   scatter one-unit armies that each claim a disc of neutral land.
5. **Merged stock is the size-weighted average** (section 6.3).
6. **Stock refills at four ticks' worth per connected tick**, not all at
   once (section 6.3). Repeated short cuts then add up.
7. **A starving army shrinks; it does not also fight worse** (section
   6.3). One consequence per cause. A realm that has lost its capital
   therefore lasts about a week on its armies, not two days.
8. **Composition and supply state are public**, like the rest of the map
   (section 9). A raider has to see that the cut worked.
9. **The frozen web client keeps running as a developer reference**
   on a compatibility default, while a world's realm ids fit one byte
   (section 7.3).
10. **Build order:** ownership, then unit types, then supply (section
    10). Parity with today is the gate for the second round; the third
    round rewrites the existing scenarios that supply changes, and there
    is no switch that turns supply off.

## 4. Approaches

**Chosen — counts on the army, properties in the tuning.** An army
carries a count per unit type. What a type is — pace, fighting, reach,
pressure, cost, upkeep — is a row in `Tuning`. Each pass asks one shared
derivation for the number it needs. This is D1 as ruled, it matches how
the sim is written (flat data, pure passes, integer tuning), and a
fourth type later is a new row.

**Rejected — every unit its own entity with its own health.** It would
allow veterans and wounded units, and it is what a zoomed-in client
would love to show. It multiplies the state, the snapshot and the API
by the number of units, and D1 says a count per type.

**Rejected — single-type formations grouped into a host.** Splitting
becomes trivial, but every pass, order and report then deals with two
levels of thing, and a host's behaviour still has to be derived from its
parts.

## 5. Unit types

### 5.1 The model

- A unit type has a stable small integer id and a wire name:
  `0 infantry`, `1 cavalry`, `2 siege`. Ids are never reused.
- An army holds a count per type, each zero or more. Its **size** is the
  sum of the counts. A living army has size one or more.
- One unit is the same scale as one point of today's strength: the
  starter army is 100 infantry.
- A garrison stays as it is: one strength number, no types.

**Size** replaces `strength` wherever today's code means "how much army
is here": sharing an incoming blow, the loss floors, bankruptcy and
starvation shrink, disbanding, and the totals in reports. Where today's
code means "how hard" or "how far", a derived value from section 5.3
replaces it.

### 5.2 The types — starting values

| | Infantry | Cavalry | Siege |
|---|---|---|---|
| Move points per tick | 30 | 45 | 15 |
| Battle against armies, % | 100 | 60 | 20 |
| Battle against garrisons, % | 100 | 50 | 500 |
| Reach, % | 100 | 300 | 0 |
| Largest control radius | 15 | 20 | 15 |
| Pressure, % | 100 | 50 | 20 |
| Cost per unit | 10 | 20 | 20 |
| Upkeep per 100 units per tick | 2 | 4 | 4 |

The infantry column is today's army, value for value. The other two
columns are a first guess at D25 and will move; what must hold is the
ordering each row expresses, and section 11 pins those orderings.

The siege column is set by one constraint. Losses fall per unit, so a
type that costs more per unit loses more of its worth to every blow. A
first draft at 300 % and cost 30 gave siege troops the same power
against a garrison per coin as infantry and a third of the bodies, and
an army that brought them never did better than infantry alone. At
500 % and cost 20, an attacker that spends a third of its treasury on
siege troops takes a garrison at least as fast as infantry of the same
cost wherever the garrison can be taken at all, and clearly faster
where it is a real obstacle — 7 exchanges against 12 for 3,000 treasury
against a garrison of 200, or 8 ticks against 13 when one tick without
an exchange is counted — and loses fewer units doing it, 118 against
186.

The cavalry column has a constraint of the same kind. Today's control
radius stops at 15, which 350 infantry reach. If cavalry stopped there
too, a large cavalry army would claim exactly the land a large infantry
army does, and "claims land widely" would be true only of small ones.
Cavalry therefore has a larger cap. For the same treasury:

| Treasury | Infantry: radius, hexes claimed | Cavalry: radius, hexes claimed |
|---|---|---|
| 1,000 | 10, 331 | 11, 397 |
| 2,000 | 12, 469 | 14, 631 |
| 4,000 | 15, 721 | 20, 1,261 |

Under about 1,000 treasury the two are within a hex of each other and
often equal. Pace adds distance, not land: an army claims only where it ends
the tick, so cavalry gets to distant land first and claims more of it
on arrival.

### 5.3 What an army derives from its composition

All integer arithmetic, summed over the types first and divided once.

- **Pace.** The move budget for the tick is the lowest move points among
  the types present. Terrain costs and river rules are unchanged.
- **Battle power**, separately against armies and against garrisons:
  `sum(count × battle%) / 100`. This replaces `strength` as the starting
  value of the blow an army lands; the home-ground and terrain factors
  then apply in today's order. A garrison's blow is unchanged.
- **Reach**: `sum(count × reach%) / 100`. It replaces `strength` in the
  emission radius: `min(cap, radiusBase + reach / divisor)`, where the
  cap is the average of the types' largest radii weighted by count,
  rounded down — 15 for any army without cavalry, as today. A hundred
  cavalry project radius 14 where a hundred infantry project 10.
- **Pressure**: `sum(count × pressure%) / 100`. It replaces `strength` in
  the emission pressure formula. Cavalry claims empty land widely and
  thinly; it does not push a held front the way infantry does.
- **Upkeep**: `ceil(sum(count × upkeep) / 100)` per army per tick, the
  same rounding as today.
- **Cost** of recruiting or reinforcing: `sum(count × cost)`.

### 5.4 Battle

Who fights whom, home ground, terrain and simultaneous resolution are
unchanged. Two things change.

**The blow depends on the kind of target.** An army's blow against an
opposing army starts from its power against armies; against a garrison,
from its power against garrisons. A force's blow is still shared among
all the forces it is fighting in proportion to their size (a garrison's
size is its strength): the share landing on target `k` is
`floor(blow against k × size of k / total size of all targets)`.
Today's top-up by largest remainder, which makes the shares sum exactly
to the blow, applies when every target belongs to one realm. That stays
the condition, with one addition: the blow must also be numerically the
same against every target. For infantry it always is, whatever mix of
armies and garrisons it faces, so today's results are unchanged. For an
army whose power against garrisons differs from its power against
armies, facing both at once, the floors stand — as they do today
against several realms.

**Losses fall across the types in proportion.** A loss of `L` units
takes `floor(L × count / size)` from each type; the units still owed go
one each to the types with the largest remainders, ties to the lowest
type id. The parts always sum to `L`. The same distribution is used for
bankruptcy and for starvation, so there is one function and one
rounding rule. An army is removed when its size reaches zero.

A siege unit dies as easily as an infantry unit and costs three times as
much. Keeping siege troops out of a field battle is the player's job,
and splitting is how it is done.

### 5.5 Recruiting and reinforcing

Both stay at the capital, with today's conditions. Each names counts per
type instead of one number. A recruit is a new army with a full stock.
Reinforcing adds the counts to an army standing on the capital; the new
units arrive full, and the army's stock becomes the average weighted by
size (D38, section 6.3). A realm that does not own its capital hex
cannot recruit, as before, and cannot reinforce either (D39).

### 5.6 Splitting and merging (D26)

**Split.** Names an army, the counts to detach, and optionally a path.
A new army appears on the same hex with those counts and the parent's
stock level. If a path is given, the new army has it as if by a move
order and marches this tick; without it the detachment stands. Orders
are applied before movement, and a new army's id is not known until
then, so without the path a detachment could not be given its first
move until the following tick. Rejected when the counts exceed what the
army has, or when either half would hold fewer than ten units (a tuning
value). The parent keeps its id and path.

**Merge.** Names an army and the army it joins. Both must belong to the
realm and stand on the same hex when the order is applied. The joined
army keeps its id and its path; the other ceases to exist without being
reported as lost. Counts add. A reinforcement marched up from the
capital therefore joins the tick after it arrives.

Neither costs anything, and both conserve units exactly.

## 6. Supply

### 6.1 Two rules that share a word

The sim already has a rule called supply: land more than a set distance
from an anchor — the capital or a garrison — loses control each tick and
goes neutral. That rule is about **land** and is unchanged.

The new rule is about **armies**. They meet in one place, which is the
point of the design: an army's line home is made of land, and land far
from an anchor decays. A long line therefore needs garrisons along it,
not because garrisons feed the army but because they keep the land that
connects it.

### 6.2 Connected

A realm's **connected land** is every hex it owns that a chain of
neighbouring hexes, all its own, joins to its capital, which it must
still hold. There is no distance limit. Rivers and mountains do not
break the chain — they are walls for armies, not for control — but water
does, since water is never owned. This is one flood fill per realm from
the capital over its own land, the same walk the land rule does, seeded
from the capital alone.

An army is **connected** when connected land of its realm lies within
its **supply reach** of the hex it stands on: eight hexes, a tuning
value, counted as plain hex distance. Standing on connected land is the
case of distance zero.

**Why a reach (D29).** D27 as first worded said the army stands on its
own land. Read literally, that makes every attack a sprint on the
stock, because an army does not own the ground it attacks across. An army entering land an enemy holds firmly claims nothing on
arrival: a hundred infantry standing still on undefended land at
control 200 take the hex under them after four ticks and open a path
eight hexes long only after fifteen, and beside a garrison of their own
size they never take even their own hex. With the reach, an army
fighting at the edge of its realm is supplied, and "cut off" means what
it says — behind enemy lines, or with the land behind it taken. Without
it, the two-day stock is the length of every offensive, and a siege
that lasts longer starves the besieger with nobody having cut anything.
The reach also gives the client something to draw: a realm's supplied
zone is its connected land and a fringe eight hexes wide.

It is read once per tick, after every pass that moves land (emission,
fronts, land decay) and before the pass that removes dead forces and
eliminates realms.

### 6.3 The stock

- Every army carries a stock counted in ticks, from zero to sixteen
  (D28). A recruit starts full.
- **A connected tick** adds four, up to the maximum.
- **A cut-off tick** with stock left takes one.
- **A cut-off tick with an empty stock** costs the army
  `max(1, size / 10)` units, spread over its types as in section 5.4.
  An army that reaches zero is removed and reported lost to starvation.
- A split gives both halves the parent's level. A merge gives the joined
  army the average of the two levels weighted by size, rounded down. A
  reinforce does the same, with the units added counted as full (D38).
- Starvation and bankruptcy are separate and can both apply.
- Garrisons have no stock.

A realm whose capital has fallen while armies remain in the field has no
connected armies. Today such a realm lingers for as long as an army
survives. Under this rule its armies have their stock and then shrink
by a tenth a tick, which ends a hundred units after about 52 ticks from
the cut and a thousand after about 75 — a week or so, not for ever. An
army of its that still stands on the lost capital hex cannot be
reinforced there (D39). The elimination rule itself is unchanged.

### 6.4 Marching faster than the land follows

An army claims land only where it ends the tick, in a disc whose radius
grows with its reach. A hundred infantry claim radius 10 and can march
30 hexes of open ground in a tick. Two such discs 30 hexes apart do not
touch. So an army that crosses land it does not own at full pace ends
each tick on an island of its own making, cut off, with nobody having
attacked anything. The same army advancing 20 hexes a tick, or a larger
one whose radius reaches 15, keeps a continuous strip behind it.

Land decay then acts on that strip: once the line runs beyond the reach
of an anchor it thins and breaks within a few ticks unless a garrison
holds it.

This is about land nobody holds, or holds weakly. On land an enemy
holds firmly the army claims little or nothing on arrival, and the
supply reach of section 6.2 is what decides.

**This is the rule, not a flaw in it (D30).** The stock is two
things at once — the time a player has to answer a cut, and the distance
an army can sprint ahead of the land it secures. A fast advance spends
stock; a consolidating advance keeps it; a deep campaign needs garrisons
behind it. Cavalry, the fastest type, is out of supply almost by nature
when it raids and must come home or be joined by slower troops. It is
the tension the land rule was written for — you cannot hold what you
sprint across — applied to armies.

**The alternative, not chosen,** was that an army lays a trail of
claimed land along the path it walks, so the line follows it
automatically and only an enemy or decay can break it. That is
friendlier and removes the distinction between racing and advancing. It
also lets a single fast army draw long thin claims across the map, needs
rules of its own for how wide and how strongly held the trail is, and
changes the land in every existing scenario with a moving army.

How easily a line can be cut is the first thing the scripted wars will
show. Land an army claimed in passing is thinly held, and thinnest
where two tick-end discs meet; land near a garrison is held at full
control. Cavalry at half pressure should cut the first and not the
second. If it cannot cut even a thin line, its pressure is the value to
move.

## 7. Realm ids and hex ownership

### 7.1 The change

A hex's owner is stored in one byte and read as a signed value in most
places, which caps a world at 127 realm ids over its whole life: ids are
never reused, and every respawn takes a new one. The living world wants
up to a hundred AI realms in a campaign without end.

Owner ids become unsigned 16-bit: 0 is nobody, realms are 1 to 65,535.

- Every read and write of a hex's owner goes through one accessor that
  returns a plain integer, so no call site can read it signed again. How
  the plane is stored in memory is the builder's choice.
- The fixed 256-slot per-realm accumulators are sized from the realms
  present: in the income and front passes, and in the server's world
  routes, where two more are indexed through a one-byte mask and would
  silently credit one realm with another's land and cities.
- The id allocator's ceiling rises to 65,535; ids are still never
  reused.

### 7.2 Stored and sent

- **Snapshot versions 6, 7 and 8**, one per round, because the rounds
  land separately and a world saved between them must still load.
  Version 6 makes the owner plane two bytes per hex. Version 7 gives an
  army record its counts (a type count, then one count per type, so a
  fourth type needs no new version). Version 8 adds its stock and
  whether it was connected last tick. Every older version still loads:
  owners widen, an army's strength becomes that many infantry, and its
  stock is full.
- **Chunk wire version 3** carries a two-byte owner. Its exact layout is
  Phase 2's to fix as part of `/api/v1`; this phase needs it only to
  carry a world with ids above 255 end to end in server tests.

### 7.3 The frozen web client

The web client is frozen and is removed at cutover, but until the new
client reaches parity it is the only way to look at a running world. It
keeps working without being changed:

- The existing chunk route keeps serving version 2 for a world whose ids
  all fit one byte, and answers with an error for a world that has
  passed 255.
- The existing order shapes keep working: a recruit or reinforce that
  names one number means that many infantry.
- The existing army shapes keep their `strength` field, now the army's
  size.

It cannot split, merge, recruit cavalry or show supply. It is a
developer reference, not a way to play the new rules.

## 8. Beside the open rules questions

- **Sieges that stall** (public issue #1): a defender standing near a
  besieged hex keeps it from falling without fighting. That is about how
  land changes hands, not about how forces fight, and it still waits for
  its own ruling. Siege troops here break the *garrison*; whether the
  hex then falls is the existing land rules' business. The scripted
  siege in section 11 has no second defender nearby, so it does not
  depend on that ruling.
- **A few garrisons end decay everywhere** (public issue #2): if cheap
  garrisons make all land permanent, they also make every supply line
  permanent against decay, and only an enemy can cut one. This design
  does not change the land rule or its numbers. It is a reason to settle
  that issue before the playtest round, and the scripted line in section
  11 gives it the controlled comparison it asks for.
- **The standing auto-frontier order** (public issue #5) is a behaviour,
  and belongs to the steward in Phase 1c.

## 9. Orders, reports and what `/api/v1` must expose

**Orders.** Eight, up from six:

| Order | Carries |
|---|---|
| Recruit army | counts per type |
| Reinforce army | army, counts per type |
| Split army | army, counts per type to detach, optional path |
| Merge armies | army, army to join |
| Move army, build garrison, disband army, disband garrison | unchanged |

Intake validates counts as it validates strength today: per-order upper
bound on the total, cost computed with the per-type costs, overflow
safe.

**Reports.** Every event that names an army's strength also carries its
counts after the event. A battle exchange carries the units lost per
type on both sides. New events:

- an army was split, or merged (as applied orders, with both ids);
- **supply cut** — an army went from connected to cut off, with its
  stock;
- **supply restored**;
- **starving** — units lost this tick to an empty stock, and the size
  left;
- a force lost with the cause **starvation**.

The steward (Phase 1c) reads the first two to do its supply duty.
Phase 2c decides which of them are worth a notification; a cut caused
by an army's own sprint and a cut caused by an enemy look the same to
the sim and may not deserve the same alarm.

**What `/api/v1` must expose** (Phase 2 fixes the shapes):

- for every army on the map: counts per type, size, stock, connected or
  not — public, like the map;
- the unit type table and the supply numbers, from the server's tuning,
  so the client computes cost, pace and reach from the same values the
  sim uses and never from a copy;
- the eight orders;
- the events above, with composition;
- two-byte owners in world data.

## 10. Build order

Three rounds, each leaving the sim and server tests green. (A fourth,
for rulings D38 and D39 and repairs, was added on 2027-01-01; it has its
own design.)

1. **Ownership.** The accessor, the 16-bit owner, snapshot version 6,
   the allocator's ceiling. No rule changes; the existing
   tests are the proof, plus a world with a realm id above 255.
2. **Unit types.** Composition on the army, the type table, the derived
   values in each pass, battle by target kind, proportional losses,
   recruit and reinforce by type, split and merge, snapshot and reports,
   server intake and the compatibility default.
3. **Supply.** Connection, stock, starvation, the events. This round
   changes existing scenarios on purpose — a long march into enemy land
   now costs something — and rewrites their expectations. A test that
   is not about supply may set the stock high enough not to matter.

The scripted wars of section 11 are written with the round whose rules
they pin.

## 11. How the rules are pinned

There is nobody to playtest with until the new client reaches parity.
The rules are pinned by scripted wars in sim tests: small fixed maps,
fixed orders, and assertions about orderings and outcomes rather than
about exact numbers, so the tuning can move without rewriting them.
Each runs twice and must give the same war.

1. **Parity.** With unit types in and supply not yet, a world of
   infantry only, played through the existing scenarios, matches today's
   results exactly.
2. **The race.** Cavalry reaches a distant point before infantry, and
   infantry before siege troops; a mixed army arrives with its slowest.
3. **The land grab.** For the same treasury, at 1,000 and at 4,000,
   cavalry claims more empty land in a fixed number of ticks than
   infantry does.
4. **The field.** For the same treasury, infantry destroys cavalry in
   open battle.
5. **The wall.** Against one garrison and for one treasury, an attacker
   with siege troops takes it in fewer ticks than infantry alone, and
   cavalry alone fails where both succeed.
6. **The cut.** Cavalry takes the land behind a besieging army, far
   enough back that no connected land is left within its reach. The
   besieger's stock drains for sixteen ticks, then it shrinks; a relief
   that retakes the strip restores it and the stock refills.
7. **The front and the sprint** (D29, D30). An army besieging at the
   edge of its realm stays supplied and one deep behind the lines does
   not; an army crossing unowned land at full pace is cut off and one
   advancing at a consolidating pace is not.
8. **The long line.** A line running beyond anchor reach breaks from
   decay alone without a garrison, and holds with one.
9. **The fallen capital.** A realm that loses its capital with armies
   still in the field starves and is eliminated, within the number of
   ticks section 6.3 gives.
10. **Conservation.** Splitting and merging in any order conserve units
    per type; a split with a path moves in the same tick.
11. **A crowded world.** A realm with an id above 255 fights a war, and
    the world survives a snapshot round trip.

Steward against steward (Phase 1c) is the balance signal these tests do
not give. The numbers stay open for the playtest round after parity.

## 12. Left to the builder

- Names of classes, functions, tuning fields and environment overrides.
- How composition and the owner plane are held in memory.
- The exact report event shapes and the compatibility route's error.
- Where the shared derivation lives, as long as each pass asks one place.
- The fixed maps and orders of the scripted wars.
