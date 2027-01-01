# Phase 1b Follow-up — Two Rulings and the Defects the Reviews Met (Round 13)

**Date:** 2027-01-01
**Status:** design, approved by Georg on 2027-01-01 as it stood before
the review of #59; the corrections made after that review change no
ruling. Section 6.2 was amended on 2027-01-01, during the round, after
the review of #72 found a hole in its method; that amendment (and the
sentence it adds to call 4) is the coordinator's, changes no ruling, and
was held in #73 for Georg's word before it merged (it is also listed for
him in the round's closing issue, #70)
**Belongs to:** Epic 5 (issue #12), Phase 1b of the isometric rewrite. It
amends `docs/superpowers/specs/2026-12-26-unit-types-and-supply-design.md`
("the unit-types design") in the two places section 3 names, rewords
one sentence of its section 5.2 (section 3, the paragraph before the
calls), and is otherwise a list of repairs. It is a design, not an
implementation plan.

## 1. Intent

Rounds 11 and 12 put unit types and supply into the sim and the order
intake. Their reviewers approved every task and left two kinds of
things behind in the closing issues (#29, #49): places where the plans
chose for a design that was silent, and defects in older code that the
new rules make more expensive. Georg went through them on 2027-01-01,
ruled on two, and asked for one round that clears the rest before
Phase 1c (the steward) builds on this code.

## 2. Goals, non-goals, anti-goals

**Goals**

- The two rulings of section 3 are in the sim, in the order intake and
  in the unit-types design.
- The tick loop never serves one tick boundary twice (#57).
- What the intake judged is what the tick runs.
- A request body cannot make `POST /orders` answer 500.
- A damaged snapshot is refused when it is loaded, not on a later tick.
- A tuning value the sim cannot use is refused at start-up.

**Non-goals**

- Who may read whose tick report (#58). The master plan closes that in
  Phase 2 with `/api/v1` (its section 2 finding 4, and risk 9).
- Balance: the wall siege against a reach of eight, the cost column, any
  tuning default.
- A ceiling on `er.tuning.supplyReach`; what `er.tuning.emissionRadiusMax`
  means on a world that sets it; the split cap of 1,000,000, which
  stands.
- Why a scheduler wakes before its boundary. The loop is made safe
  against it; the cause is not chased.
- `/api/v1`, the steward, anything in `client/`.

**Anti-goals**

- A new snapshot version. Nothing here adds stored state; a world saved
  by round 12 loads unchanged and a world saved after this round loads
  in round 12's build.
- A change to any rule other than the two in section 3.
- The frozen web client losing anything it reads today: the keys it
  sends with an order come back from `GET /orders` with the same values,
  and `/world/meta` and the report routes keep their shapes.

## 3. Decisions

### Georg's rulings (2027-01-01)

Numbered on from the master plan's D37.

| # | Ruling |
|---|---|
| D38 | **Reinforcements arrive with a full stock.** A reinforced army's stock is the average of its own level and a full stock, weighted by the army's size and the number of units added, rounded down — the rule a merge already follows. This overturns choice 1 of the round 12 plan ("a reinforce leaves the army's stock as it is"). |
| D39 | **A realm that does not own its capital hex cannot reinforce.** The order is refused as a recruit is, with the same reason. An army that stands on a capital its realm has lost can no longer buy units. This holds for a capital under assault as well: once the hex has changed owner, an army of the realm that is still fighting on it is not reinforced. |

Georg also chose the scope in section 2, that it runs as one round, and
that the parity war's constants are recorded again once for D39
(section 11).

**One sentence of the unit-types design is reworded without a ruling.**
Its section 5.2 gave the wall as "8 ticks against 13". The code and that
design's own arithmetic in 5.4 give 7 exchanges against 12, with the
losses the sentence names (118 and 186); 8 and 13 count one tick without
an exchange (the review of #38, note 8; listed for Georg in #29). The
sentence now gives both counts and says which is which. No number in the
rules changes.

### Calls made in this document

Each is a call Georg has not ruled on and can overturn.

1. **Where the new refusal sits among a reinforce's reasons:** directly
   after `army not at capital`, before the amount is looked at (section
   4.2).
2. **The intake refuses at once what it can know the tick will refuse**
   about the capital — for a reinforce and for a recruit (section 5).
3. **The order queue is stored as the intake read it**, not as the text
   that was sent (section 6.1).
4. **A body nested deeper than a fixed limit is a malformed body**, with
   the sentence the intake already has for one. The limit is counted
   before anything is decoded and is far above what an order holds
   (section 6.2). A body that passes the count and still overflows the
   decoder's stack is answered the same way (added after the review of
   #72).
5. **A snapshot that does not decode cleanly is refused whole** (section
   7), rather than repaired.
6. **The soak's starvation assertion lives on the 300-tick soak only**
   (section 8).
7. **With `splitMinUnits` refused below 1, the two guards that read it
   as 1 go**, and the two tests that hold them become tests of the
   refusal (section 8).
8. **The window in which the intake judges a world one tick old is left
   as it is** (section 5). It is older than this round and every state
   check the intake makes shares it.

## 4. Reinforcing

### 4.1 The stock (D38)

When a reinforce is applied to an army of size `n` at stock level `s`
(its `stockLevel`, so 0 to the tuning's `stockMax`), adding `k` units:

    new stock = (s × n + stockMax × k) / (n + k), rounded down

in `Long`, as `mergedStock` computes it for two armies. It should be the
same code: the ruling is "as a merge", and two copies of the arithmetic
can drift.

- `connected` is not touched. Orders are applied before the supply pass,
  so the pass of the same tick then adds four or takes one as for any
  army.
- No event is added and none changes; `OrderApplied` for a reinforce
  carries what it carries today.
- A detachment and a recruit are unchanged.
- A full army that is reinforced is full afterwards. Whether the stored
  value is then the number or the marker for "full" is as a merge
  stores it today.

Worked examples, at the default tuning (`stockMax` 16, refill 4):

| Army | Reinforced by | After the order | After the tick's supply pass |
|---|---|---|---|
| 100 at stock 0, on a held capital | 100 | 8 | 12 (connected) |
| 100 at stock 4 | 300 | 13 | 12 if it marches out of reach this tick, 16 if it stays |
| 300 at stock 16 | 1 | 16 | 16 |
| 1,000 at stock 0 | 1 | 0 | 4 (connected) |

The second row is the case the ruling was made for: under round 12 that
army stood at 3 after the march. A test of it has to end the march
where the army is in fact cut off: emission runs before the supply pass,
and 400 infantry claim a disc of neutral land where they stop, so the
army must end well beyond its own reach of connected land, or on
another realm's land.

### 4.2 The lost capital (D39)

A reinforce is refused when the realm does not own its capital hex, with
the reason a recruit gives: `capital not owned`. The sim checks it
directly after `army not at capital` and before it looks at the counts,
so a reinforce's reasons come in this order: the realm, the army, the
army's hex, the capital's owner, the amount, the size limit, the
treasury.

The order of the first three is today's. `ArmyOrdersTest` holds the
army before its hex, and the hex before the amount; nothing holds the
realm before the army. This round's tests hold the whole order.

`ArmyOrdersTest`'s `a reinforce leaves the army's stock as it is` holds
the rule D38 overturns and is rewritten.

A recruit keeps its own order of reasons.

The rule does not only meet a capital long lost. It meets one that is
falling. In the recorded parity war (section 11), on the war's
thirteenth tick — the thirteenth pass of the test's loop, whose report
is stamped 12 — Dunmark's army of 48 stands on Dunmark's capital hex
beside Dunmark's garrison; two foreign armies stand there too, and the
hex already belongs to Cascade. Dunmark orders a reinforce. Under round
12 it is applied; under D39 it is refused, as a recruit there is under
either. Two ticks later the army is 16 and the same happens. Georg was
shown this case on 2027-01-01 and ruled that D39 covers it.

### 4.3 The joined army's `connected`

Choice 3 of the round 12 plan stands: the army that keeps its id keeps
its own `connected` through a merge. No test can tell today: the one
that asserts `connected` after a merge reads it after the same tick's
supply pass has decided it again. This round adds the case that can:
two armies on one hex with different `connected`, merged in each
direction, and the event the tick's supply pass then reports — a cut
exactly when the army that keeps its id had none reported, and no
restoration for an army that was already connected.

## 5. The order intake and the capital

Today the intake knows neither `army not at capital` nor `capital not
owned`. A reinforce away from the capital is queued, its price is counted
in the submission's running cost — which can refuse a later order the
tick would have applied — and the tick then rejects it.

The intake refuses, with a sentence in its own style:

- a reinforce of an army that does not stand on the realm's capital hex;
- a reinforce, or a recruit, by a realm that does not own its capital
  hex.

A refused order adds nothing to the running cost, as for every other
refusal.

For a recruit the sim gives `cannot afford` before `capital not owned`.
The intake judges the treasury last, for every order and over the whole
submission, so at the intake a recruit is refused for the capital before
it is priced. The comment at the intake that promises "the reason the
sim would have given" is brought up to date.

A submission is queued whole or not at all. A realm without its capital
hex that sends a recruit together with a move has the move run today;
after this round the whole submission is refused at once and says why.
The frozen client does not offer a recruit on a lost capital, but it
offers a reinforce wherever the army stands on the capital hex, and it
sends its whole queue each time: such a reinforce then fails the send of
everything queued with it. The client has a sentence of its own for a
recruit refused with `capital not owned` and none for a reinforce. The
closing issue says so.

The rounds have kept one rule for the intake: it must not refuse what
the tick would apply. The two checks keep it as well as the intake's
other checks do, and no better:

- A submission judged between two ticks is judged on the world the next
  tick starts from. Orders are applied before any pass moves an army or
  changes an owner, and no order changes an army's hex or a hex's owner,
  so what the intake saw is what the tick will see. A restart or a
  regenerate wipes the queue; a failed tick leaves world and queue as
  they were.
- **A submission judged while a tick is running** is judged on the world
  from before that tick, and runs a tick later. `POST /orders` does not
  wait for the running tick. If the army reached the capital in that
  tick, or the capital hex came back, the intake refuses an order the
  next tick would have applied. Every check the intake makes against the
  world has this window today (a garrison on a hex won in the running
  tick, a move from a hex the army has just left); it is as wide as one
  tick's run, its save included.

Closing the window is not in this round (call 8). The plan pins the
first bullet with a test that queues the order, runs the tick and shows
the sim agreeing, and the closing issue names the window.

Many of `OrderRoutesTest`'s cases submit a reinforce; each is checked
against the two new refusals, and the plan lists the ones whose world
has to change.

## 6. What the intake judged is what the tick runs

### 6.1 The stored queue

`POST /orders` decodes the body into orders, judges those, and then
stores the body's text. The tick decodes the stored row again. The two
decoders can read two different orders out of one body with a duplicate
`type` key, because the database's JSON column keeps the last of two
equal keys and reorders the rest: on a real stack a body judged as a
move ran as a split (the review of #40, note 2). The sim judged the
order again and nothing was gained, but the intake's limits and
sentences can be skipped that way.

The queue is stored as the list the intake decoded, encoded again by the
server. Then there is one reading of a submission, and a key the server
does not know never reaches the database (which also ends the 500 the
database gave for an unknown key nested 20,000 deep).

Constraints:

- **`GET /orders` gives back what the client sent, as far as the server
  knows it.** Every key the server reads comes back with the value that
  was sent, in both shapes an order can have today (`strength` or
  `amount`, and `counts`). A key that was not sent is not invented: an
  order sent with `strength` alone does not come back with `counts`, nor
  the other way round. Unknown keys are dropped. A key sent with the
  value it has when it is left out — an explicit `null`, an empty `path`
  on a split — may be dropped too; the frozen client sends neither.
- **A queue stored by an older build still runs.** Rows written as raw
  text before this round are decoded by the tick as today.
- The tick's own decoding stays as forgiving as it is: a row it cannot
  read is skipped whole, as today.

### 6.2 Deep nesting

A body of about 3,000 nested arrays overflows the decoder's stack, and
the `StackOverflowError` is not an `Exception`, so the route's handler
misses it and the server answers 500. For that body a session is needed,
nothing is stored and the server stays up.

Such a body is answered like any other body the intake cannot read: 422
with `malformed order payload`. The intake counts the nesting of the
body's text before it decodes anything and refuses a body deeper than a
fixed limit. The limit is not left to the decoder: whether a decoder
recurses into a value it skips depends on where the key stands in the
order, so a limit kept by the decoder would hold for one arrangement of
a body and not for another.

**What the count follows (amended after the review of #72).** As first
written, this section had every `]` close a level, called the count "the
defence" and said that it "does not lean on the decoder". The review of
Task 2 showed that to be too much. The decoder reads some text that is
not JSON as nested: an array that is closed and directly followed by
another array or object is read on as one array, with the second inside
the first. A body of that kind measured two or three levels and was
still answered 500. So:

- The count takes a `]` to close a level only when what follows it,
  after whitespace, cannot begin a value: a comma, a closing bracket, a
  colon or the end of the text. In JSON that is every `]`, so a JSON
  text measures exactly as it did; text that is not JSON can only
  measure deeper than it did. One thing follows for whoever sends it: a
  body that is not JSON, that the decoder happens to read as good
  orders, and that the count now measures past the limit is answered 422
  where it was queued before. A body that is JSON is answered as before,
  so no client that writes JSON meets this, the frozen client among
  them.
- The count is the first defence and no longer the only one. The server
  decodes order text in one function, for the intake's body and for the
  tick's stored row alike, and an overflow of the decoder's stack is
  caught there and becomes the error that a text which cannot be read
  already is: 422 `malformed order payload` at the intake, a skipped row
  in the tick. The overflow happens today whether or not it is caught;
  catching it changes only the answer.

The first of the two leans on how one decoder reads text that is not
JSON, which is what this section set out to avoid. The second is there
so that nothing rests on the first.

The limit is the builder's number. An order is three levels deep (the
list, the order, its `counts` or `path`); the limit is well above that,
so that an unknown key holding a few levels of structure is still
skipped as today, and well below what any decoder or the database can
take.

The test sends 3,000, 20,000 and 100,000 levels — as an array, and as
the value of an unknown key wherever that key stands in the order — and
sees a 422 each time, nothing stored, and a server that answers the next
request. It sends the text of the kind the review found in the same
three places, from a few tens of arrays to close to as many as the size
limit lets through, and sees the same. The function that decodes is also
asked directly, past the count, for a text that overflows the decoder,
and answers with the error of a text it cannot read.

**The tick's own decoding.** The tick decodes a stored row in one place,
`TickScheduler.runOneTick`, and catches `Exception` only, as does
`runOneTickSafely` around it. A stored row deep enough to overflow that
decoder is therefore not skipped whole: the error ends the loop. The
tick skips a row nested past the same limit before it decodes it, as it
skips any row it cannot read; and since the amendment above, an overflow
in that decoding is itself a row it cannot read.
This is required, not a precaution, and it does not matter what stored
the row. The test stores such rows directly — with the deep value under
a key that the database's ordering puts before the keys the server
knows, and under one it puts after — and sees the tick run, the row
consumed and another realm's order applied.

## 7. Snapshots that do not decode cleanly

Three things load today that no encoder writes:

- **A truncated file.** The decoder stops when it has read the world and
  never reaches the gzip trailer, so a snapshot missing bytes from its
  end decodes as whole (the trailer's eight bytes for certain; the
  reviews saw up to nine). The decoder reads to the end of the stream,
  so the trailer's checksum and length are verified; unpacked bytes
  after the world are an error too. Bytes after the gzip stream itself
  are not looked at, as today.
- **Counts.** A negative count loads; depending on the army's total the
  next tick's invariant check then refuses every tick, or the army is
  removed as if by bankruptcy. Three counts whose sum passes `Int` load
  as an army of the wrapped size; the review of this design saw larger
  counts still make the next tick throw an error that is not the
  invariant's, which the tick does not turn into a refused tick. A count
  below zero, or a sum over `Int`, is refused.
- **The `connected` byte.** Anything but 0 or 1 reads as true. It is
  refused.

Each is refused the way the decoder refuses an unknown unit type today:
loading fails with a message that names what was wrong. Nothing is
repaired. This applies to every version the decoder reads, and it
changes nothing in what the encoder writes.

A stock outside `0..stockMax` is not among these: it is legal in a
snapshot and read as the nearest end (choice 4 of the round 12 plan).

## 8. Tuning and the soak

- **`splitMinUnits` below 1** is accepted by the configuration, and the
  sim and the intake then each treat it as 1. `Tuning` refuses it at
  construction, as it refuses the four supply values below their
  floors. No `Tuning` can then hold the value, so the two guards
  (`TickPipeline.kt:249`, `OrderRoutes.kt:117`) go, and the two tests
  that build `Tuning(splitMinUnits = 0)` to hold them
  (`ArmyOrdersTest`, `OrderRoutesTest`) become tests of the refusal.
- **A fraction for an integer tuning value** (`er.tuning.stockMax=1.5`)
  loads as 1. The server refuses to start, naming the key. This covers
  every integer the server reads from `er.tuning` — the two lists and
  the unit type table's fields among them — not `stockMax` alone.
- **The 500-tick soak's "some army starved"** holds at the committed
  seeds and failed at four of twelve other seed pairs with no invariant
  broken (the review of #54, note 2). The assertion is kept on the
  300-tick soak, which had 30 to 1,433 starvations and 1 to 35
  restorations in all twelve, and that soak also asserts that it saw a
  cut and a restoration. The 500-tick soak keeps every per-tick
  invariant.

## 9. The doubled tick (#57)

`TickScheduler.start` reads the wall clock, sleeps to the next boundary
and runs a tick without looking at the clock again. Two reviewers saw
the tick complete a fraction of a second before the boundary, and the
loop then serve the same boundary a second time.

The loop serves each boundary at most once: after serving the boundary
`B` it waits for the first boundary that is after both `B` and the
clock, so a clock that still reads a moment before `B` cannot bring `B`
back. Nothing else changes: a tick that overruns one or more
boundaries, or a process that was suspended across them, skips them and
goes on to the next one after the clock, as today — it does not run the
missed ticks in a burst. A tick that fails is not tried again at the
same boundary, as today.

It needs a test that drives the loop with a clock it controls — one that
reads early after the sleep — and sees one tick per boundary. How the
clock is handed to the scheduler is the builder's call; the real-time
path keeps the system clock.

`/world/meta`'s `nextTickAt` keeps its rule.

## 10. Approaches

How the work is cut was Georg's choice among three:

- **One round of all of it — chosen.** One plan, one closing issue. The
  tasks touch different files and do not wait on each other's design.
  After the review of this design Georg chose, on 2027-01-01, that the
  two repairs of the order queue (section 6) are built first and the
  rules after them.
- **Two rounds**, rules and then repairs: the rule change could be
  checked on its own, at the price of two plans and two closing issues.
- **The rules and #57 only**, the rest left as issues: the least work,
  and Phase 1c would then start on an intake and a decoder with known
  holes.

## 11. How it is pinned

- **The sim's rules** by cases in `ArmyOrdersTest` and the supply wars'
  style: each row of the table in 4.1 as an assertion, the order of a
  reinforce's refusals, the merge cases of 4.3. The existing wars must
  pass unchanged; if one's expected value moves because of D38, the plan
  names the line and why.
- **Parity.** `ParityWarTest` digests a pure-infantry war recorded
  before round 11, and raises `stockMax` so that supply never starves
  anyone there. D38 does not move the digest: it folds neither the stock
  nor the supply events. D39 does: tried on `main` at `58c8c2d` with the
  rule added, the war first differs on its thirteenth tick (the report
  stamped 12), at the reinforce named in 4.2, and every checkpoint from
  the first is different. The test's
  text says its constants are never recorded again. Georg ruled that
  they are, once, for this rule:
  - in a commit that changes the digest, the eight checkpoints and the
    test's text, and nothing else;
  - the text says which ruling moved them and from which tick, by the
    count the checkpoints use;
  - before that commit, a test shows which order it is: the war's first
    reinforce by a realm that does not own its capital hex — the tick,
    the realm, the army and what stands on the hex — applied before the
    rule and refused with `capital not owned` under it. Other events of
    that tick's report differ too, as they follow from it. The reviewer
    repeats the run.
  The set of things the war must witness (`seen`) is expected to stay as
  it is; if it does not, the plan says what fell out and why.
- **The intake** by server tests against a real database, and the upgrade
  case by a row stored in the old form.
- **Every repair** by a test that fails on today's `main` for the reason
  this document gives.
- **The round's close** is Georg's: a run recipe on a local stack that
  shows a reinforce-and-march standing at 12, a reinforce away from the
  capital refused at once, and the frozen client still queueing and
  reading back its orders. The refusal on a lost capital takes a war to
  stage and is left to the tests.

## 12. Left to the builder

The names; where the shared stock arithmetic lives; the intake's
sentences for the two capital refusals; the depth limit's number; how
the scheduler gets its clock; whether the decoder's new checks
share one helper; the order of the tasks after the queue's repairs and
the rules. The plan decides each and the closing issue lists any that a
player or a host could meet.
