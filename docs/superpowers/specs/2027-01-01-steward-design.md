# The Steward — Phase 1c of the Isometric Rewrite (Epic 15)

**Date:** 2027-01-01
**Status:** draft for Georg's approval. Written directly at his request,
without a brainstorm. On 2027-01-01 he ruled on the six choices a
player would feel and on the five questions the first draft left open
(D38–D48, section 3); every other choice in it is a call made here,
and section 3 lists them. Nothing is built from it until he approves
the document.
**Belongs to:** the isometric rewrite master plan
(`docs/superpowers/plans/2026-12-26-isometric-rewrite.md`), Phase 1c, and
the living-world design
(`docs/superpowers/specs/2026-12-26-living-world-ai-rulers-design.md`),
whose section 11 names what this document must settle: the exact fields
of a directive, how "sufficient defence" is computed, how the steward
and orders given by hand interleave beyond that design's rule for a
single tick, how the steward picks routes and targets for each goal,
and what the scripted wars must show. Where this draft departs from
that design, section 3 says so. It builds
on the rules of Phase 1b as they stand on `main`
(`docs/superpowers/specs/2026-12-26-unit-types-and-supply-design.md`).
It is a design, not an implementation plan.

## 1. Intent

A realm should keep working towards what its owner wants while nobody
is giving it orders. The owner may be a player who looks in once a day,
or once a week, or an AI ruler that thinks once a day. Between those
moments somebody has to garrison the capital, bring a cut-off army
home, and carry on with the siege.

That somebody is the steward: ordinary code, the same for every realm,
that turns a short standing instruction — a **directive** — into the
same eight orders a player can give. It is what makes being away safe
(D21), what lets an AI ruler be one seldom call and not a player at the
keyboard (D19), and, because two stewards can fight each other with
nobody watching, the first balance signal the new rules get (master
plan, risk 8).

Phase 2 puts the directive into `/api/v1`, and from there that API
grows by additions only. So the fields of a directive are fixed here.

## 2. Goals, non-goals, anti-goals

**Goals**

- A realm left on any goal is found looked after: defended, supplied,
  solvent, and further along with its goal where that was possible.
- A player can say in one sentence what the steward will do with a
  given directive, and can read afterwards what it did and why.
- Orders given by hand are never undone by the steward.
- The same world, directives and hand-given orders give the same
  steward orders, on any machine, with no network and no clock.
- Two stewards fight a war to a conclusion in a sim test.
- A pathfinder and a threat assessment in Kotlin that Phase 2 builds
  its fixtures on.

**Non-goals**

- Playing as well as possible. Plausible and predictable beats optimal
  (living-world design, section 2).
- Rulers, personas, letters, the regent, founding and inheriting realms
  (Phase 2b).
- Storing directives, the routes that set them, and running the steward
  in the server's tick (Phase 2). This phase ends in `sim`.
- The goal and strategy panel, and the wording of anything the player
  reads (Phases 4 and 2).
- Treaties. The rules have none, so the steward knows no friends: it
  knows the realm its goal names, and everybody else.
- Rules of the steward's own. It gives orders a player could have
  given, and is bound by the rules as any player is. The three rules
  this phase does change (D44–D46, section 11) change them for
  everyone.

**Anti-goals** — it has failed if any of these is true, even if it works

- The steward undoes, redirects or outbids an order the player gave.
- The steward knows something a player of that realm is not meant to
  see: a rival's route, treasury or directive, or a city nobody has
  found.
- An AI realm's steward differs from a human realm's.
- A world of stewards in which nothing happens: every realm behind its
  walls with its treasury, for ever.
- A steward that wins by a known hole in the rules.
- A realm ruined by its own steward: starved by a march it chose, or
  bankrupted by troops it raised.
- A second copy of any of the sim's arithmetic, free to drift from the
  first.

## 3. Decisions

### Georg's rulings this design is bound by

From the master plan, the living-world design and the unit types
design; none is reopened here.

| # | Ruling, as far as it concerns the steward |
|---|---|
| D13 | Defence comes first. Every realm keeps three standing duties: a sufficient defence, armies that are supplied, and armies that are strengthened when needed. |
| D19 | Two layers. The steward, in ordinary code, gives the orders every tick; a ruler revises a goal and a strategy seldom. The tick never touches the network. |
| D21 | The steward is on by default for a human realm too, and a new realm starts on *Hold*. The player can switch it off, or exempt single armies. |
| D24–D30 | Unit types as roles, eight orders, and the supply rule the steward has to live by. |

Approved with the living-world design: the steward is the same for
every realm; a goal is one of a few fixed choices and a strategy is a
few settings; orders given by hand override the steward; the steward is
a pure function in `sim`; the five goals *Hold*, *Grow*, *Take*, *War*
and *Build up*.

### Georg's rulings on this design (2027-01-01)

Numbered on from the master plan's D37. Each was put to him with its
alternatives after the first draft. D44 to D46 change rules of the
sim, for every realm and player, and are built in this phase
(sections 11 and 13).

| # | Ruling |
|---|---|
| D38 | **An army the player gives an order to is the player's until the player hands it back.** The steward gives it no order in the meantime. This replaces the rule in the living-world design, section 5.1, that the steward leaves such an army alone for that tick only. Not chosen: the player's until it arrives, and the player's for a set number of ticks. |
| D39 | **The steward may disband only garrisons it built itself.** It never disbands an army, and never a garrison the player built. Every garrison therefore carries who built it, stored in the world. Not chosen: never disbanding anything, which leaves worn garrisons to pile up, and disbanding any worn garrison, the player's included. |
| D40 | **The steward is peaceful unless told otherwise.** On *Hold*, *Grow* and *Build up* its armies do not enter land another realm owns, and stand where their control does not reach it. Only *Take* and *War* send armies out. Three exceptions: a force that has entered the realm's own land, its own capital if lost, and the way to one of its own armies that has been cut off. Not chosen: pressing back wherever the border is pressed, under which two realms on *Hold* eat into each other for ever. |
| D41 | **Walls for the first tick, treasury for the rest.** The steward always answers one tick late, so what stands at a place must keep the place, and something of itself, through one tick of what can reach it. Beyond that the realm keeps a defence fund and buys the defence when the attacker is there. Not chosen: everything in place in advance, and treasury alone. |
| D42 | **The realm always keeps one army at home**, and the steward raises one if the only armies are held by the player and away. A realm ends when its capital is lost and no army is left; garrisons and treasury do not count. |
| D43 | ***Take* names a city or a hex**, where the living-world design says a city or a region. A radius can be added to the field later without breaking it. |
| D44 | **Whoever stands on a hex holds it** (issue #1). Control is not refilled from a distance on a hex an enemy army stands on, and the front rule does not turn a hex back under a living army of its owner. A defender has to come into battle range and fight to save a besieged place. The first half was ruled and tried before; the second is new and not yet tried. Not chosen: widening battle range to wherever control reaches, and leaving the rule. |
| D45 | **An anchor holds land as far as its strength reaches** (issue #2). A garrison keeps land from decay within a radius that grows with its strength, up to today's forty steps. The capital keeps forty. Not chosen: a shorter radius for every anchor, and leaving the rule. |
| D46 | **Small armies reach short.** An army's control radius is limited by its size, so that one unit claims next to nothing; armies from about a hundred units are unchanged. This is for recruits and detachments alike. Not chosen: a least size for recruiting, which the split floor of ten shows does not close the hole. |
| D47 | **The goal *Grow* answers issue #5**, a standing auto-frontier order. No new order type, and no standing job for a single army. The issue is closed when the goals round has landed. |
| D48 | **The exit war finds the number.** The war of section 12 is run with a growing economic edge until it ends; the edge it takes is the phase's first balance number. If no reasonable edge is enough, that is brought to Georg as a finding about the rules and not tuned around in the steward. Not chosen: changing a rule for the attacker now, and softening the phase's exit. |

### Calls made in this document

Each is mine and open to correction.

1. **A directive is a goal, what the goal names, and three settings**
   (section 4). The switch and the list of held armies are the
   player's own settings and sit beside the directive, not in it.
2. **What is defended is the capital and the cities.** The
   living-world design also names supply anchors and the lines to
   armies. Here lines are kept against decay and retaken when cut
   (section 5.2), but not garrisoned against raids in advance.
3. **The steward has no memory of its own** (section 8). What it
   decided last tick is visible in the world — where its armies are,
   where their routes end, which garrisons it built — and it decides
   again from that. A goal's status is likewise a reading of the world
   and can go back.
4. **It plans from what a player of that realm is meant to see**, and
   a test holds it to that (section 8). It reads the world and not the
   tick's reports, so it reads an army's connection and stock where
   the unit types design (section 9) has it read the supply events.
5. **Every order it gives carries its reason**, from a fixed list
   (section 9). The wording is Phase 2's.
6. **Numbers are starting values** in a steward section of the tuning
   (section 5.4). The wars of section 12 assert orderings, not numbers.
7. **The steward calls the sim's own arithmetic** for pace, income,
   upkeep, cost, control and battle. Where a pass keeps that arithmetic
   to itself today, it is moved to a shared place first (section 10).
8. **A route's contract is its cost and its arrival, not its hexes**
   (section 10), as the master plan already leans.
9. **The steward raises no army smaller than a set size** (section 6).
10. **This phase does not run the steward in the server.** The frozen
    web client cannot set a directive, and a development world whose
    armies move by themselves is a worse reference. Phase 2 stores
    directives, settings, reasons and status, and switches it on; that
    adds to Phase 2's list in the master plan, which is amended when
    this design is approved.
11. **Three rounds**: the planner's tools, then the duties, then the
    goals (section 13).
12. **Every order says who gave it**, the player or the steward
    (section 7). The pipeline copies that onto a garrison it builds
    (D39) and onto the report's applied and refused events, which is
    also how the held armies are kept (D38) and how Phase 2 can tell
    the player what the steward did.
13. **When the steward clears a garrison of its own** (D39): one worn
    below a set strength once another garrison of the realm covers the
    same place, and an anchor whose land another anchor now holds
    (section 7). A garrison from a world stored before this design
    counts as the player's.
14. **The three rule changes are a round of their own, before the
    duties** (section 13), each with a scripted test, and the starting
    values of D45 and D46 are proposed from measurements made there.
15. **"No reasonable edge" in D48 means:** a realm with twice the
    income has not eliminated its neighbour on *Hold* within four
    hundred ticks. Proposed to Georg with D48 and not objected to; it
    is a starting value like the others.

### Open for Georg

- **The numbers of D45 and D46**: how an anchor's radius grows with its
  strength, and how an army's radius is limited by its size. They are
  proposed to him with the measurements of the rules round
  (section 13), before the duties are built on them.
- **Approval of this document.**

## 4. The directive

A directive is the only thing a ruler or a player hands the steward
about what to want. Its fields are fixed here, because Phase 2 puts
them in `/api/v1` and a ruler's revision (Phase 2b) is the same record
in a fixed schema.

| Field | Values | Default |
|---|---|---|
| `goal` | `hold`, `grow`, `take`, `war`, `build_up` | `hold` |
| `target` | a city by id, or a hex. Required by `take`, refused on every other goal. | — |
| `realm` | a realm by id. Required by `war`, refused on every other goal. | — |
| `strategy.risk` | `cautious`, `balanced`, `bold` | `balanced` |
| `strategy.defence` | `garrisons`, `balanced`, `armies` | `balanced` |
| `strategy.front` | a realm by id, or a hex, or nothing | nothing |

- **`risk`** moves every margin at once: how much stronger than a
  threat the defence must be, what odds an attack needs, how far an
  army may go on its stock, and how close upkeep may come to income
  (section 5.4).
- **`defence`** is the split between garrisons and field armies when a
  defence has to be made stronger.
- **`front`** is what comes first when there is not enough for
  everything: the neighbour to guard against first, or the place to
  grow towards first. It names no enemy and starts no war.

**What is valid.** A target city must be discovered; a target or front
hex must be on the map and ground an army can stand on; a named realm
must exist, be alive, and not be the realm's own. One function in `sim`
decides this, for Phase 2's intake and Phase 2b's revisions alike.

**When what it names goes away.** The steward checks the directive
against the world every tick and never fails on it. A realm named by
`war` that has been eliminated makes the goal *reached*. Anything else
that no longer holds — a front realm that fell, a world regenerated
under the directive — is treated as absent, and a goal that cannot be
read at all is treated as *Hold*.

**Beside the directive: the player's own settings.** Two things are the
player's alone and are not part of what a ruler can revise:

- **the switch** — on by default (D21). Off, the steward gives no
  orders at all;
- **the held armies** — the armies the steward leaves alone
  (section 7).

A regent switches the steward on and hands every army back (Phase 2b;
the living-world design already says the first).

## 5. The standing duties

Before anything a goal asks for, in this order (D13). A goal gets the
armies and the treasury the duties leave.

### 5.1 Defence

**What is defended:** the capital, and every discovered city the realm
holds.

**One tick late.** A tick applies orders, then moves armies, then
fights. The steward plans a tick from the world the tick before left.
An attacker ordered this tick arrives and fights this tick; the
steward first sees it there when it plans the next. Whatever defends a
place therefore takes one blow before the steward can answer. The
whole of this section follows from that.

**Fighting** means what the battle rule means, here and everywhere in
this document: two rival forces within the contact radius fight unless
both stand at home. The steward asks the sim's own rule and keeps no
version of its own.

**The threat to a place** is the strongest single foreign realm's
armies that could be fighting there after one tick of movement — the
sim's own movement: each army's pace from its unit types, the
terrain's cost, rivers and ranges as the walls they are. An army's
weight is the harder of its two blows, against armies or against
garrisons. The strongest realm and not the sum of all, because realms
do not act together in the rules. One tick and not more, because
capitals are normally founded sixty hexes apart and infantry walks
thirty on open ground: a neighbour at home is then no threat, and a
neighbour massed on the border is. The horizon is a tuning value.

**In place: enough for the first tick.** Two things must be true after
one tick of the threat standing on the place, both worked out with the
sim's own arithmetic and with the margin `risk` sets:

- *something is left standing.* A force loses a tenth of the blow
  aimed at it each tick, so the forces that would fight at the place
  must together be more than a tenth of the threat;
- *the hex is still the realm's.* Armies standing on a hex press on its
  control, and several large ones can turn a capital in the tick they
  arrive. Two armies of 255 infantry standing on a capital at full
  control, defended by a garrison of 100 and an army of 100, own the
  hex after the first or the second tick; against a garrison of 300 it
  holds. (Measured for this draft on open ground at the default
  tuning, with a test that was not kept.)

Garrisons first, as the living-world design says, and on the hex
itself. A garrison cannot be strengthened once built. When the one on
the hex is too small and is the steward's own, it is cleared and a
larger one built in its place (D39, section 7); when it is the
player's, the steward builds another beside it, which fights but does
not hold the hex as well. With no threat in reach
there is still a floor: the capital has a garrison of a set least
strength, bought on the first tick a realm is stewarded.

**In the treasury: enough to win.** The **defence fund** is treasury
the steward will not spend on a goal: what it would cost to outweigh
the threat at the margin `risk` sets, less what is in place, up to a
ceiling counted in ticks of income. The ceiling is what stops defence
from swallowing everything (the turtle of section 2).

**When the fund is spent.** Not on a threat that could come, but on a
force that is there: a foreign force fighting at the place, or
standing on the realm's land within a tick's march of it. Then the
steward buys until the defence outweighs it at the margin, and says
why (section 9):

- a garrison on a free hex of the realm's own land, in range of the
  place — the only thing the rules let a realm buy away from its
  capital;
- at the capital, also an army, in the share `strategy.defence` sets.
  For a city elsewhere an army raised at the capital arrives a tick
  later, if the city is within its march.

Armies within a tick's march are recalled before anything is bought.

**Standing on the hex.** A place is lost when its hex changes owner,
and that is decided by control, not by the battle. A force adds its
whole pressure to the hex it stands on. So when an enemy is at a
place, the armies defending it stand on the hex itself.

**An intruder** — a foreign army standing on the realm's land, or
fighting at a defended place — is met by the nearest armies that
together outweigh it by the odds `risk` sets. If none can, the steward
does not feed armies to it one at a time: they gather on the defended
place, beside its garrison.

**One army at home.** The realm always keeps at least one army within
a tick's march of its capital, and its last army is never sent on a
goal. If the only armies are held by the player (section 7) and away,
the steward raises one of the smallest size. A realm with garrisons, a
full treasury and no army ends the tick its capital's hex changes
hands.

**A lost capital.** A realm whose capital is another's but which still
has armies has one job, on every goal: to stand on the capital's hex
until it is the realm's again. Until then no army is in supply and no
new army can be raised; garrisons can still be built on land the realm
has left, and an army standing on the capital's hex can still be
reinforced, which the steward does. Its armies go in at once if
together they outweigh what holds the hex. If not, they gather within
a march of it, out of battle, and go in when the holder leaves or when
their stock is down to the reserve of section 5.2 — there is nothing
to keep them for.

### 5.2 Supply

- **By default a march ends every tick within supply reach of land
  that is connected now.**
- **A goal may spend stock in three cases:** a *crossing* of land
  nobody holds between the realm and its target; an *assault*, standing
  on a target in land an enemy holds firmly, where the land does not
  follow the army; and a *raid* behind an enemy's armies. In each the
  army lives on its stock, and turns back with enough left for the way
  home and the reserve `risk` sets.
- **Then the army goes back** to the nearest stand within reach of
  connected land, refills — four ticks' worth a tick — and returns. A
  siege of firmly held land therefore goes in waves, and a cautious
  realm's waves are short. If the way there and back leaves no tick to
  fight in, the goal is *blocked*, beyond supply. Going back outranks
  the goal. The steward reads the army's own state, connected or not
  and its stock, which is in the world.
- **Lines are kept against decay.** Land beyond an anchor's reach
  decays, and a line home made of decaying land breaks. Where land the
  realm needs — the way to a field army, a held city — lies near that
  limit, the steward builds a garrison on the line as an anchor, of
  the strength that reaches the land it is there to hold (D45).
- **A line that is cut is retaken.** When one of the realm's armies is
  cut off, the nearest army that can be spared goes to stand where the
  line broke, on any goal.
- **Upkeep stays under income**, by a share `risk` sets. The steward
  raises nothing that would take the realm past it. If income falls
  under upkeep anyway — land was lost — it raises nothing more and
  notes it; it disbands no army (D39), and the rules' own shrinking
  of unpaid forces takes its course.

### 5.3 Strength

Every army the steward has given a job has a strength that job needs:
enough to beat what it is sent against at the odds `risk` sets, or its
part of a defence. An army that has fallen under it is strengthened.
The rules allow reinforcing only on the capital's hex, so:

- an army at the capital is reinforced there;
- an army in the field is sent a reinforcement raised at the capital,
  which marches to it and merges with it;
- an army that has shrunk so far that its job is out of reach, and that
  no reinforcement can reach in time, is brought home.

Two of the steward's own armies on one hex with one job are merged.
The steward raises no army, reinforcements included, smaller than a set
size (call 9).

### 5.4 What `risk` moves

Starting values, in the steward's part of the tuning. The wars are
written so that these can move without rewriting them.

| | cautious | balanced | bold |
|---|---|---|---|
| In place, against the first tick of a threat | 200 % | 150 % | 110 % |
| Bought, against a force that is there | 150 % | 110 % | 80 % |
| Odds before attacking or meeting an intruder | 200 % | 150 % | 110 % |
| Stock kept in reserve on a crossing, an assault or a raid | three quarters | half | a quarter |
| Upkeep as a share of income, at most | 70 % | 85 % | 100 % |
| Ceiling on the defence fund, in ticks of income | 40 | 25 | 10 |

The other starting values: the defence horizon (one tick), the
capital's least garrison (100), the
smallest army the steward raises (100, the size a realm starts with),
and what mix of unit types is raised for which job (section 6).

## 6. The goals

A goal decides what the armies and treasury left by the duties are used
for: what is not needed for a defence, not in the defence fund, and
under the upkeep ceiling.

Every goal reports a **status** — *pursuing*, *reached* or *blocked*,
with a reason from a fixed list (no route, outmatched, beyond supply,
cannot afford it, target gone) — because a ruler is called when a goal
is reached or out of reach (living-world design, section 6.4) and a
player wants to see it. The status is a reading of the world each
tick. It can go back: a hex taken can be lost again. Whoever acts on
it acts on the change.

**Peaceful unless told otherwise (D40).** Control spreads from
where a force stands, on its own land too, and two forces that are
both at home never fight. An army parked at a border therefore takes a
neighbour's land without a battle. So "peaceful" is about where armies
stand, not only where they walk: on *Hold*, *Grow* and *Build up* the
steward's armies do not enter land another realm owns, and stand where
their control covers their own land and free land and as little of
anyone else's as it can. Borders still move where two realms meet —
that is the land rules' doing — and a garrison or army at a defended
place presses on whatever is near it. If the hex under an army changes
owner, the army steps back. The three exceptions are in D40.

| Goal | What the steward does with what the duties leave |
|---|---|
| **Hold** | Nothing more than the duties. Spare armies stand where they reach the most defended places soonest, towards `front` first, and far enough inside the realm that their control reaches no neighbour's land. Never *reached*: it is what a realm does until told otherwise. |
| **Grow** | Sends armies to stand where the land their control reaches is land nobody owns, as much of it as possible, inside supply. Raises cavalry for it, which Phase 1b's scripted land grab shows claiming more than infantry for the same treasury, and places anchors behind it (section 5.2) so that what was claimed is kept. Prefers the direction of `front`. *Blocked* when no unowned land is left within reach. |
| **Take** | Gathers a force that outweighs what would fight at the target at the odds `risk` sets — siege troops with an infantry escort if a garrison is among it, infantry if not — brings it to the nearest supplied stand, and then stands on the target hex, in waves if the land does not follow (section 5.2). *Reached* when the realm owns the hex and nothing is fighting there; then it anchors it, and the realm behaves as on *Hold* with the target among its defended places. |
| **War** | Fights the named realm. In this order, each only at the odds `risk` sets: its armies on the steward's own land; its field armies within reach; its cities, nearest first, or nearest to `front` first; its capital. Cavalry not needed for the rest raids the land behind its armies in the field, to cut them off. *Reached* when the realm is eliminated. |
| **Build up** | Raises armies up to the upkeep ceiling and keeps them at home; saves the rest. Never *reached*. |

**How much is raised.** A force sent against something is sized to
outweigh it at the odds, and not raised at all if the realm cannot pay
for that size — the status is then *blocked*. Armies raised to claim
land are of one set size. Nothing is raised below the smallest size
(call 9), however well a crowd of one-unit armies would claim land.

**Choosing among equals.** Wherever two choices are equally good —
two cities as near, two hexes with as much free land — the one with the
lower id wins. The steward draws no random numbers.

**Routes.** The cheapest by the sim's own movement costs. The steward
then walks the route tick by tick as the movement rule will, and:

- does not end a tick where it would fight a force it was not sent to
  fight and does not outweigh — it ends the route on the last hex
  before that;
- does not end a tick out of supply, except as section 5.2 allows;
- gives the whole route as one move order, as a player would, and does
  not give it again while the army is still on it and nothing has
  changed.

## 7. Orders given by hand

**The steward plans around the player.** Each tick it is handed the
orders the realm's player has queued for that tick. It does not touch
an army or garrison those orders name, and it spends only the treasury
they leave. The player's orders are applied first.

**A held army is the player's.** The steward gives no order to a held
army: it does not move it, merge it, split it or reinforce it. It does
count it, where it stands, when it weighs a defence — the army is real
— but it plans nothing that depends on moving it, and a held army that
is away is not the army at home of section 5.1.

An army becomes held when:

- the player gives it any order that intake accepts, whether or not
  the tick then applies it — the player's hand was on it;
- the player raises it, or detaches it from another army, by hand;
- the player says so, without giving an order.

It stops being held when the player hands it back — one army, or all of
them — or when a regent takes over. An army that dies is forgotten.

This is what D21 calls exempting single armies, made automatic: the
list is what the player has touched. The client must show which armies
are held and offer the handing back (Phase 4).

**If a held army is in trouble** — cut off and running low, or standing
alone in battle range of something stronger — the steward leaves it
and says so in its notes (section 9). Whether that is worth a
notification is Phase 2c's call.

**What the steward may clear (D39).** The steward never disbands an
army, and never a garrison the player built. A garrison it built
itself it may disband, in two cases (call 13):

- the garrison is worn below a set strength and another garrison of
  the realm covers the same place — or it stands on the hex of a place
  that needs a larger one, which is then built there in the same tick;
- it is an anchor, and every hex it keeps from decay is kept by
  another anchor too.

Nothing comes back to the treasury for it; the rules give no refund.

**Who gave the order (call 12).** Every order carries who gave it, the
player or the steward, the player unless said otherwise. The pipeline
writes it on the garrison an order builds, where it is stored with the
world, and on the report's applied and refused events. The realm's own
player is shown which garrisons are the steward's; rivals are not.

**The bookkeeping is a pure function too.** Which armies are held after
a tick follows from which were held before, the tick's hand-given
orders, and the tick's report (which names the armies a recruit or a
split created). It lives in `sim` beside the steward and is tested
there; Phase 2 stores its result. It reads who gave each order from
the report (call 12).

## 8. How it is built

**Approaches weighed.** The question is where the steward's intentions
live between ticks.

1. **Nowhere of its own — chosen.** The steward is a function of the
   world, the directive, the player's settings and the tick's
   hand-given orders. What it meant last tick is what the world shows:
   where its armies stand, where their routes end, and which garrisons
   it built. An army on a route keeps it
   unless a duty calls it away or the reason for the route is gone.
   A tick is reproducible from the world, the hand-given orders, the
   directives and the players' settings, as the living-world design
   requires. One thing is added to the snapshot, by D39: who built
   each garrison. It is a fact about the world, not a plan.
   The cost is that it can change its mind. Two things keep that in
   hand: it acts at one level and stands down at another, so a number
   hovering at a threshold does not flip it each tick; and jobs are
   handed to armies nearest-first with ties to the lower id, so the
   army already on its way stays the nearest.
2. **A plan per army stored in the world.** Steadier, and the player
   could be shown the plan. It adds steward state to the snapshot and
   to every place that copies a world, and a bug in a stored plan
   outlives the tick that made it.
3. **A memory beside the directive.** The steward takes its own notes
   in and hands new ones out. It keeps the snapshot clean, but a tick
   is then reproducible only with the notes, which is one more thing
   to store, move with a world (D35) and get wrong.

**The call.**

    plan(world, realm, directive, settings, handOrders, tuning)
        -> orders, each with its reason; and the goal's status

It extends the signature in the living-world design by the player's
settings and the tick's hand-given orders, which section 7 needs. It
has no I/O, reads no clock and draws no random numbers.

**What it may read (call 4).** Of its own realm, everything. Of other
realms, what the map shows a player: land, armies with their place,
composition, stock and connection, garrisons, capitals, and discovered
cities. Not a rival's routes, treasury, directive or settings, and not
a city nobody has found. A test changes each of those in turn and
requires the same orders. (Today's tick reports show every player more
than this — every realm's entry, issue #58 — which Phase 2 closes. The
steward reads no report, so it is unaffected.)

**The stewarded tick.** One function in `sim` runs a whole tick the way
the backend will: every living realm whose steward is on plans against
the same world, none seeing another's orders; the orders go to the
pipeline as the players' own first, then each steward's in realm order.
Phase 2's scheduler calls it; the wars of section 12 are written
against it.

**Every order is a player's order.** The steward's orders go through
the same pipeline and must also pass what the server's intake checks
today — ownership, bounds, terrain, rivers, path length, cost. Those
checks live in the server; the ones about the world move into `sim`,
where intake and the steward's tests both call them. In every war of
section 12, no steward order is refused.

**Time.** Planning for every realm is part of the tick. The target:
a hundred stewarded realms on a world of a million hexes add no more
than two seconds to a tick on the machine the budgets are measured on.
It is measured in the first round, on the 175,000 and 1,000,000-hex
worlds the client spike used, before behaviour is built on it. A
standalone world run at speed (D33) is what pays for a slow steward.
Searches are bounded by what an army can walk in a few ticks, and what
every realm needs — connected land, walkable regions — is worked out
once a tick and shared.

## 9. What the steward says

Each order comes with the duty or goal it serves and a reason from a
fixed list, with the forces and places it concerns. The first list:

| Duty or goal | Reasons |
|---|---|
| Defence | garrison the capital; wall a place against what can reach it; buy against a force that is there; recall to a threatened place; meet an intruder; gather on a place; replace a worn garrison; keep an army at home; retake the capital |
| Supply | turn back for supply; anchor a line; retake a cut line; clear an anchor no longer needed; hold recruiting, upkeep at its ceiling |
| Strength | reinforce at the capital; send a reinforcement; bring a spent army home; merge |
| Goal | stand ready at home; claim free land; step back off another's land; gather a force; march on the target; stand on the target; strike an army; raid a line; raise for later |

And notes without an order: a held army in trouble; income under
upkeep; the goal's status changed.

The steward hands these out as data. How they reach the player — a
line in the tick's story, a panel, a notification — and in what words
is for Phases 2, 2c and 4. That they exist is this phase's, because "my
steward did something and I cannot tell why" is the quickest way to the
switch.

## 10. The planner's tools

Built first, because Phase 2 needs them for its fixtures whether or not
a steward exists (master plan, section 5, planning aids).

- **The cheapest route** between two hexes for an army, by the tuning's
  terrain costs, with water and ranges impassable and an unbridged
  river not a step. Among routes of equal cost the search gives the
  same one every time, with ties to the lower hex id. It is not
  promised to be the hexes the web client would draw: that client's
  choice among equals falls out of its own search, and the master plan
  has the fixtures pin cost and arrival, not hexes (call 8).
- **Arrival**: the tick-by-tick walk of a route for an army's own pace.
  It is the movement pass's budget walk, moved out of the pass so that
  the pass and the planner cannot disagree. The web client walks every
  army at infantry's pace; the port does not copy that.
- **Reach**: every hex an army could stand on within a number of ticks,
  with the cost of getting there. The threat to a place, and the choice
  of where to stand, are built on it.
- **Route danger**, as the web client marks it: the stands of a route
  that are on a foreign force, the hexes it crosses that hold one, and
  the stands within the contact radius of one. And **destination
  threat**, as the web client tells it: what foreign force stands on a
  hex or within the contact radius of it. The client's tests are the
  reference for both ports, and these two are what Phase 2's fixtures
  pin. They are the player's planning aids and deliberately simpler
  than the steward's own judgement.
- **The threat to a place and its defence**, as section 5.1 defines
  them. The steward's, not a planning aid.

And the shared arithmetic of call 7, each in one place that its pass
and the steward both call: an army's budget walk; a realm's income and
upkeep; the cost of a garrison, which intake and the pipeline each
write out today; a force's control radius and pressure; what a force's
blow is worth against a given target where it stands. Pace and the
battle rule's test for fighting are shared already.

## 11. Three rules that change, and two questions that do not

The first draft listed these as open. Georg ruled on them on
2027-01-01 (D44–D47). The first three are changes to the sim's rules
for everyone; the steward is only the reason they could not wait.

- **Whoever stands on a hex holds it (D44, issue #1).** Today a
  defender standing near a besieged hex, outside battle range, keeps
  the hex from falling without ever fighting: forces on other hexes
  refill its control, and where that is stopped the front rule turns
  the hex back the same tick. A steward defending a capital keeps its
  armies near that capital, so every war between stewards would meet
  this. The change has two halves. Control is not refilled from a
  distance on a hex an enemy army stands on; a force on the hex itself
  still refills it. And the front rule does not turn a hex back while
  a living army of its owner stands on it. Section 5.1 already has
  defenders stand on the hex they defend. The second half has not been
  tried in code; if it does not do what is said here, that comes back
  to Georg.
- **An anchor holds land as far as its strength reaches (D45, issue
  #2).** Today any garrison, of any strength, keeps land from decay
  within forty steps, so a handful of the cheapest garrisons makes a
  whole realm's land permanent — and the steward would place them for
  every realm. Now a garrison's radius grows with its strength, up to
  forty, and the capital keeps forty. Holding a large realm then costs
  in proportion to its size. The issue asks for one control before any
  number is chosen — the same realm over the same ticks with and
  without its garrisons — and the rules round runs it.
- **Small armies reach short (D46).** Today every army claims free land
  to a radius of at least eight whatever its size. Measured on open
  ground at the default tuning: one infantry unit claims 217 hexes in
  a tick for a treasury of 10, ten units the same 217, a hundred 331.
  The land one unit claims pays for the unit in two ticks. The unit
  types design put a floor of ten units on each half of a split to
  stop this, and the measurement shows the floor does not. Now an
  army's radius is limited by its size; armies from about a hundred
  units keep the radius they have.
- **A standing auto-frontier order (D47, issue #5).** *Grow* is that
  behaviour, for the realm. No new order type, and no standing job for
  a single army: a player who wants one front worked by hand sets the
  realm on *Grow* and holds the armies of that front.
- **Reinforcing on a lost capital.** Recruiting is refused when the
  capital is not the realm's; reinforcing an army that stands on the
  capital's hex is not. Section 5.1 uses it, because it is the rule.
  Whether the difference is meant is not this design's to say.
- **What a losing player does (issue #4)** is not answered here. A
  steward keeps a losing realm defended for as long as it can be; it
  does not make losing more interesting.

**What these do to Phase 1b's tests.** D44 to D46 change outcomes on
purpose. Where an existing scripted war or scenario depended on the
old rule — a line held by a token garrison, a disc claimed by a small
detachment — its expectation is rewritten in the rules round, as the
supply round rewrote the scenarios that supply changed.

## 12. What the scripted wars must show

As in Phase 1b: small fixed maps, fixed directives, assertions about
orderings and outcomes and not about exact numbers, every war run twice
and required to be the same war. Ticks at the default tuning.

**The rules round** (D44–D46) has four of its own, with no steward in
them:

- **The siege decided.** An army stands on a garrisoned hex while a
  defender stands near it, outside battle range. The hex falls; under
  the old rule it never did. The defender that comes into range
  fights.
- **The anchor's reach.** The same realm over the same ticks, three
  times: with no garrisons, with a few of the weakest, and with
  garrisons strong enough to reach its land. The first two lose the
  same land to decay; the third keeps it.
- **A hundred as before.** An army of a hundred infantry claims the
  same land in a tick as it does today.
- **Ten tens.** Ten armies of ten units claim clearly less free land
  than one army of a hundred.

**The steward's wars:**

1. **The same war twice.** Any world, any directives: the same orders,
   tick for tick.
2. **Blind to what is private.** Changing a rival's routes, treasury or
   directive, or adding an undiscovered city, changes no order.
3. **Nothing refused.** In every war here, every steward order is
   applied.
4. **The quiet realm.** A realm alone on *Hold* for two hundred ticks:
   never unpaid, no army lost to hunger, no less land at the end than
   at the start, and no army off its own land.
5. **The open door.** A new realm's capital has its garrison after its
   first stewarded tick, and the realm never sends its last army away.
6. **The first tick.** A scripted attacker that stood inside one
   tick's march of a stewarded capital arrives on it. After that tick
   the capital is still the realm's and something of its defence is
   standing, and the steward's answer fights in the second. At each of
   the three `risk` settings.
7. **By hand.** A held army is given no order in any tick; the
   steward's spending and the player's together never pass the
   treasury; an army handed back is put to work the next tick.
8. **Only its own, nothing tiny.** In no war does a steward disband an
   army or a garrison built by hand, or raise an army under the
   smallest size. A garrison of its own that has been worn down and
   replaced is gone the tick after; one the player built in the same
   state still stands.
9. **Good neighbours.** Two realms on *Hold* side by side for two
   hundred ticks: no battle is fought, and no army of either ends a
   tick on the other's land.
10. **Grow.** From the same start, a realm on *Grow* holds more land
    after a fixed number of ticks than one on *Hold*, all of it
    connected to its capital, and none of it decaying.
11. **Defence first.** A realm on *Take* whose capital comes under
    threat turns to defend it before it goes on, and does not lose it
    to an attacker its whole force outweighs.
12. **Take.** A realm takes a garrisoned city from a weaker realm on
    *Hold* within a bound; it brings siege troops; its army loses no
    unit to hunger.
13. **The cut answered.** A scripted raid takes the land behind a
    steward's besieging army. The army is back in supply, or its line
    is retaken, before it loses a unit to hunger.
14. **The capital retaken.** A realm with an army in the field loses
    its capital to a scripted attacker that then leaves. The army
    marches on the capital and the realm has it back.
15. **War to a conclusion** — the phase's exit. A realm on *War*
    against a weaker realm on *Hold* eliminates it within a bound. How
    much weaker is found by the war, run with a growing edge, and is
    the first balance number this phase gives (D48). If twice the
    income is not enough within four hundred ticks, the finding goes to
    Georg. Two equal realms on *War* against each other give the
    same war twice, whatever its outcome.
16. **A crowded world.** Twenty stewarded realms with mixed directives
    on a generated map for five hundred ticks: the invariants hold, the
    tick stays within its budget, no realm is unpaid through its own
    recruiting — and the world is not still: battles are fought and
    land changes hands between realms.

The last war also prints what nobody can assert yet, as the balance
signal Phase 1b lacks: whether any realm fell; the share of each unit
type raised and lost; how forces were lost (battle, hunger, unpaid);
how long sieges and wars lasted; how many garrisons each realm ended
with; and how much of each realm's income went to defence. Those
numbers are read by Georg, and the tuning values they point at are
moved by him.

## 13. Build order

Four rounds, each planned against the code the round before leaves,
each leaving the sim and server tests green. Numbered when planned.

1. **The planner's tools** (section 10): the shared arithmetic, the
   route, arrival, reach, route danger, destination threat, threat and
   defence, the world checks of intake moved into `sim`, and the
   measurement on the two large worlds. Exit: Phase 2 can start on its
   fixtures.
2. **The rules** (D44–D46, section 11): whoever stands on a hex holds
   it; an anchor's reach follows its strength, after the control that
   issue #2 asks for; small armies reach short. The four tests of
   section 12, and the existing scenarios these rules change,
   rewritten. The numbers of D45 and D46 go to Georg before the round
   closes.
3. **The duties**: the directive and its validity, who gave an order
   and who built a garrison — snapshot version 9, with the frozen web
   client's routes unchanged — the player's settings and the
   bookkeeping of held armies, the stewarded tick, the reasons, the
   three duties, and the goals *Hold* and *Build up*. Wars 1 to 9 and
   14.
4. **The goals**: *Grow*, *Take*, *War*, the status, wars 10 to 13, 15
   and 16, and the printed balance table. Then issue #5 is closed
   (D47) and the master plan's Phase 1c is marked done.

The master plan's Phase 1c gains the rules round, and its Phase 2 the
storing named in call 10; both are amended when this design is
approved.

## 14. What Phase 2 and Phase 2b get

- **Phase 2:** the directive's fields and the function that says
  whether one is valid; the player's settings and the held-armies
  bookkeeping; who built each garrison, to show its own realm; the
  stewarded tick for its scheduler; orders with
  reasons, and the goal's status, to store and to narrate; the route,
  arrival, route danger and destination threat functions for the golden
  fixtures; the world checks of intake in `sim`.
- **Phase 2b:** a directive is what a revision carries; the goal's
  status is what tells the backend a goal was reached or is out of
  reach; a regent switches the steward on and hands the armies back.

## 15. Left to the builder

- Names of packages, classes, functions and tuning fields.
- How the shared per-tick work is held and passed.
- The exact search algorithms, as long as the results are the cheapest
  routes and the sim's own arrival ticks.
- How jobs are matched to armies, as long as it is nearest first with
  ties to the lower id, and the wars pass.
- The two levels of each threshold (act, stand down).
- The mix of unit types per job beyond what section 6 says.
- The fixed maps and directives of the wars, and their bounds.
- The full list of reasons, as long as every order has one and the
  list is closed.
