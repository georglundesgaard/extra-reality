# Phase 1b Follow-up Implementation Plan (Round 13)

> **For agentic workers:** this round runs through the GitHub agent
> workflow, not through an in-session executor. Follow
> `docs/superpowers/agent-protocol.md`: claim the issue, work the task
> below TDD, open a PR, wait for a reviewer verdict. Steps use checkbox
> (`- [ ]`) syntax for tracking.

**Goal:** Reinforcements arrive with a full stock, a realm without its
capital hex cannot reinforce, and the defects the reviews of rounds 11
and 12 met in older code are closed — before Phase 1c builds on this
code.

**Architecture:** Two rule changes in `TickPipeline.applyReinforceArmy`,
mirrored in the order intake. Six repairs that do not touch each other:
the tick loop remembers the boundary it served; the order queue is
stored as the intake decoded it; the intake counts a body's nesting
before it decodes; the snapshot decoder reads to the end of its stream
and checks what it read; `Tuning` and the config loader refuse values
the sim cannot use; one soak assertion moves. No new stored state and
no new snapshot version.

**Tech Stack:** Kotlin, `sim/` (pure) and `server/` (Ktor, Postgres via
Testcontainers), JUnit 5 through `kotlin.test`.

**Spec:** `docs/superpowers/specs/2027-01-01-phase-1b-follow-up-design.md`
("the design") — rulings D38 and D39, and its sections 4 to 9, one or
two per task here. It amends
`docs/superpowers/specs/2026-12-26-unit-types-and-supply-design.md`
(sections 3, 5.5, 6.3), which stays binding for everything else.

**Builds on:** `main` with rounds 11 and 12 (`58c8c2d`) and the design's
PR. The tasks are independent in design and run one at a time in the
order below, each cut from `main` after the one before has merged. The
two repairs of the order queue come first: of everything here they are
what a server that is hosted needs soonest.

## Global Constraints

- TDD: failing test first, watched failing for the stated reason. A test
  that this plan says passes already is a guard, and says so.
- Gate after every change: `./gradlew :sim:test :server:test` (Docker
  required). CI runs the same gate, and the client's, on every PR; a PR
  merges only with CI green at its head. The reviewer still runs the
  gate independently.
- **Two rules change and no other:** D38 and D39. Every other task
  repairs a defect. Two of the repairs make the intake refuse what it
  queues today, by the design's calls 2 and 4: a reinforce or a recruit
  the tick would refuse for the capital (Task 5), and a body nested past
  the limit (Task 2) — as the count measures it, which for text that is
  not JSON can be deeper than the orders a decoder reads out of it
  (design 6.2 as amended). Nothing else a player can send is refused that is
  queued today; what `GET /orders` gives back changes only as the
  design's call 3 says (Task 1). No snapshot an encoder has written and
  no tuning the sim can use is treated differently.
- **No new snapshot version.** `Snapshot.VERSION` stays 8 and the
  encoder's output does not change by one byte. A world saved by round
  12 loads, and a world saved after this round loads in round 12's
  build.
- **No expected value changes in an existing test**, with the exceptions
  this plan names in "Test edits". This plan was checked against a
  prototype of D38 and D39 on `main` at `58c8c2d`: of 632 sim and server
  tests, the two named there change and no other. If another test
  changes its result, stop and say which on the issue.
- The numbers are the design's and the tuning's: a full stock is
  `Tuning.stockMax` (16), a connected tick adds 4, a cut-off tick takes
  1.
- Integer-only and deterministic, as everywhere in `sim/`.
- Refusals by the sim are an `OrderRejected` event **and** a note, as
  every refusal in `TickPipeline` is today.
- `client/` is frozen: no file under it changes. Nothing under
  `deploy/` or `.github/` changes.
- Not in this round, by decision: who may read whose report (#58, Phase
  2); any tuning default; a ceiling on `supplyReach`; the window in
  which the intake judges a world one tick old (design, call 8).

## Review Focus

The ways this round is most likely to be wrong while its tests pass.
Each has its test in the task named.

1. **Two copies of the stock arithmetic.** D38 is "as a merge". If the
   reinforce computes its own average, the two drift the next time one
   is touched. One function serves both, and the merge cases that exist
   must pass unchanged through it (Task 3).
2. **The "full" marker read as a number.** `Army.FULL_STOCK` is
   `Int.MAX_VALUE`. The arithmetic reads `stockLevel(t)`, never `stock`,
   and multiplies in `Long` (Task 3).
3. **The parity war recorded again for more than D39.** The constants
   may move for the one order the design names and for nothing else. A
   test shows where the old war and the new one part, before the
   constants are touched, and the commit that touches them touches
   nothing else (Task 4).
4. **An intake that refuses what the tick would apply.** The two new
   refusals must agree with the sim for every world a submission can be
   judged on between two ticks — an army that stands on the capital, a
   capital hex held by nobody, by a rival, by the realm (Task 5).
5. **A queue that comes back different to the frozen client.** The
   client reads back what it queued. Every key it sends must come back
   with the value it sent, in the shape it sent, and a row stored by an
   older build must still run (Task 1).
6. **A limit that refuses real orders.** The depth limit counts
   brackets in the body's text: a bracket inside a string is not
   nesting, and a path of 10,000 steps is one level, not 10,000 (Task
   2). The other way round, added after the review of #72: text that is
   not JSON must never measure shallower than the decoder reads it
   (Task 2).
7. **A decoder that now refuses what the encoder writes**, or a stored
   world of an older version. Every snapshot the tests already decode —
   the hand-written layouts of versions 1 to 7 among them — must still
   decode (Task 7).
8. **A skipped boundary turned into a burst.** The loop must not run
   the ticks it missed while the process was suspended (Task 6).

## Choices this plan makes where the design leaves them to the builder

The design's section 12 leaves these open (choices 10 and 11 go a step
beyond it; 12 and 13 were added during the round, after the review of
Task 2's PR). Georg can overturn any of them; the round's closing issue
lists them for him.

1. **The intake's two sentences:** `army <id> not at capital` and
   `capital not owned`.
2. **A recruit at the intake** is refused for its units first and for
   the capital second; the treasury comes last, as for every order.
3. **The depth limit is 32.** An order is three levels deep.
4. **The tick's skip uses the intake's limit and the intake's
   function.** That the tick skips such a row is the design's (6.2),
   not a choice.
5. **The scheduler's clock and its sleep are two constructor
   parameters**, defaulted to the system clock and `delay`.
6. **A snapshot that fails the new checks fails with
   `IllegalStateException`**, as an unknown unit type does.
7. **A whole number written with a fraction part of zero**
   (`stockMax = 2.0`) is accepted as 2.
8. **The two tests that held the split floor's guard stay, at a floor
   of 1**, and the refusal gets tests of its own beside them (the
   design's call 7 has them "become tests of the refusal").
9. **A session whose realm is not in the world** is answered
   `capital not owned`, for a recruit and for a reinforce of an army
   that carries the realm's id. No test reaches the second and play
   cannot.
10. **The order of the tasks.** The two repairs of the order queue come
    first, as Georg chose on 2027-01-01 (design, section 10); then the
    rules; the other repairs in the order a reviewer can take them one
    at a time.
11. **The close shows the refusal away from the capital, not the one on
    a lost capital.** The design's section 11 leaves the second to the
    tests: a capital hex its realm has lost takes a war to stage.
12. **Order text is decoded in one function, `decodeOrders`, which turns
    an overflow of the decoder's stack into a `SerializationException`**
    (design 6.2 as amended after the review of #72). The intake and the
    tick already treat that exception as text they cannot read.
13. **A closing bracket with nothing open closes nothing** in the count
    (the builder's, in #72, whose own `NestingTest` case
    `a close with nothing open closes nothing` holds it): stray closes at the start of a text cannot hide the depth of
    what comes after them.

## File structure

| File | Change |
|---|---|
| `sim/src/main/kotlin/er/sim/TickPipeline.kt` | The reinforce's stock and its capital check; one stock average for merge and reinforce; the split floor read as it is. |
| `sim/src/main/kotlin/er/sim/Snapshot.kt` | The decoder reads to the end and checks counts and the `connected` byte. |
| `sim/src/main/kotlin/er/sim/Tuning.kt` | `splitMinUnits` has a floor. |
| `server/src/main/kotlin/er/server/OrderRoutes.kt` | The capital at the intake; the queue stored as decoded; the depth limit; the split floor read as it is. |
| `server/src/main/kotlin/er/server/OrderDto.kt` | `nestingDeeperThan`; `decodeOrders`, the one place order text is decoded. |
| `server/src/main/kotlin/er/server/TickScheduler.kt` | One tick per boundary; a deep stored row is skipped. |
| `server/src/main/kotlin/er/server/WorldRoutes.kt` | `TickTiming.nextBoundary`. |
| `server/src/main/kotlin/er/server/Config.kt` | Whole numbers only under `er.tuning`. |
| `server/src/main/resources/application.conf` | The comment on the tuning keys says both. |

### Test edits

Every place an existing test's own lines change. No other expected
value changes anywhere.

| Where | Today | Becomes | Task |
|---|---|---|---|
| `ArmyOrdersTest`, `a reinforce leaves the army's stock as it is` | 100 at stock 3 reinforced by 50 stand at 3 | replaced by the cases of Task 3; the same army stands at 7 | 3 |
| `ParityWarTest`, `PARITY_DIGEST`, `PARITY_CHECKPOINTS` and the comment above them | the war recorded before round 11, "never re-recorded" | the values of Task 4, and a comment that says which ruling moved them and from which tick | 4 |
| `SessionEmpireTest`, `seedTwoEmpires` and the third test's own seeding | realms 2 and 3 have capital hexes (200, 300) that nobody owns, and each queues a recruit | `s.owner[200] = 2` and `s.owner[300] = 3` beside the realms: each owns its capital hex, as a realm that recruits does | 5 |
| `OrderRoutesTest.asPlayer`, "a queued submission is stored as it was sent" | the stored queue equals the body as JSON | the stored queue equals the body as the server reads it (Task 1 gives the line) | 1 |
| `SnapshotTest`, the helper `encodeV8With` | writes `connected` with `writeBoolean` | takes the byte to write and writes it with `writeByte`; a `Boolean` form is kept for the existing callers. No test's expected value changes | 7 |
| `ArmyOrdersTest`, `a split never leaves an army of nobody, whatever the floor is set to` | builds `Tuning(splitMinUnits = 0)` | the floor is 1, the smallest `Tuning` allows; same order, same refusal; renamed | 8 |
| `OrderRoutesTest`, `a least half below one still leaves one unit on each side` | `Tuning(splitMinUnits = 0)` | `Tuning(splitMinUnits = 1)`; same submissions, same answers; renamed | 8 |
| `SoakTest`, first soak (500 ticks) | asserts that some army starved | does not; every per-tick invariant stays | 8 |
| `SoakTest`, second soak (300 ticks) | asserts that some army starved | also asserts a cut and a restoration | 8 |

Additions to existing test files — new cases beside the old — are not
listed; each task names its own.

---

### Task 1: The queue is stored as the intake read it

Design 6.1. Server only.

**Files:**
- Modify: `server/src/main/kotlin/er/server/OrderRoutes.kt`,
  `server/src/main/kotlin/er/server/OrderDto.kt` (a comment only)
- Test: `server/src/test/kotlin/er/server/OrderRoutesTest.kt`,
  `server/src/test/kotlin/er/server/TickSchedulerTest.kt`

**Interfaces:**
- Changes: `POST /orders` stores `ordersToJson(dtos)` — the list it
  decoded and judged — where it stores `bodyText` today. `ordersJson`
  keeps its settings: it does not write a key whose value is the
  default, so an order sent with `strength` alone is stored without
  `counts`, and the other way round.
- Nothing changes in `GET /orders`, in `ordersFromJson` or in how the
  tick reads a row: a row stored as raw text by an older build is
  decoded as today.
- The comment on `ordersJson` in `OrderDto.kt` that speaks of "the
  exact bytes it's about to store" is brought up to date, and so is any
  comment on the route that says the body is stored as sent.

- [x] **Step 1: Write the failing tests.** In `OrderRoutesTest`:

```kotlin
/** What `GET /orders` holds after [body] was queued, as JSON. */
private suspend fun heldAfter(client: HttpClient, body: String): JsonElement {
    val resp = client.post("/orders") { contentType(ContentType.Application.Json); setBody(body) }
    assertEquals(HttpStatusCode.OK, resp.status, resp.bodyAsText())
    return Json.parseToJsonElement(client.get("/orders").bodyAsText())
}
```

  and, with a world prepared as `mixedArmies` does, plus a garrison of
  realm 1's on its capital (`Garrison(id = 5, empireId = 1, hex = capital,
  strength = 10)`) and one hex beside the capital made passable as
  `TickSchedulerTest.openNeighbour` makes one, and a logged-in client as
  `asPlayer` builds one (give `asPlayer`'s setup a second entry point
  that hands over the client and the deps, or build them in place):

```kotlin
@Test fun `every order comes back with the keys it was sent with, and no other`() {
    // One order of each of the eight types, a recruit and a reinforce in both shapes, a split with and
    // without a path: held == the body, as JSON.
    val orders = listOf(
        """{"type":"move","armyId":3,"path":[]}""",
        """{"type":"recruit","strength":5}""",
        """{"type":"recruit","counts":{"cavalry":2,"infantry":1}}""",
        """{"type":"reinforce","armyId":3,"amount":4}""",
        """{"type":"reinforce","armyId":3,"counts":{"siege":1}}""",
        """{"type":"split","armyId":3,"counts":{"cavalry":20}}""",
        """{"type":"split","armyId":4,"counts":{"cavalry":20},"path":[$beside]}""",
        """{"type":"merge","armyId":4,"intoArmyId":3}""",
        """{"type":"garrison","hex":$capital,"strength":5}""",
        """{"type":"disband_army","armyId":1}""",
        """{"type":"disband_garrison","garrisonId":5}""",
    )
    val body = orders.joinToString(",", "[", "]")
    assertEquals(Json.parseToJsonElement(body), heldAfter(client, body))
}

@Test fun `a key the server does not know is not stored`() {
    assertEquals(
        Json.parseToJsonElement("""[{"type":"recruit","strength":5}]"""),
        heldAfter(client, """[{"type":"recruit","strength":5,"banner":"red","nested":{"a":[1,2]}}]"""),
    )
}

@Test fun `a number sent in another form comes back as the number`() {
    assertEquals(
        Json.parseToJsonElement("""[{"type":"reinforce","armyId":3,"amount":4}]"""),
        heldAfter(client, """[{"type":"reinforce","armyId":3,"amount":"4"}]"""),
    )
}

/**
 * The body the review of #40 sent: judged as a move, it ran as a split of 999,999. What the tick
 * will run is what `ordersFromJson` makes of the stored row, so that is what is read here.
 */
@Test fun `a body with two type keys is stored as the order the intake judged`() {
    val judgedAsMove = """[{"type":"move","armyId":3,"path":[],"type":"split","counts":{"infantry":999999}}]"""
    assertEquals(Json.parseToJsonElement("""[{"type":"move","armyId":3,"path":[]}]"""), heldAfter(client, judgedAsMove))
    assertEquals(listOf<Order>(MoveArmy(1, 3, emptyList())), ordersFromJson(client.get("/orders").bodyAsText(), 1))

    // The keys the other way round: the intake judges a split the army cannot give, and stores nothing.
    cleanOrders(deps)
    val judgedAsSplit = """[{"type":"split","counts":{"infantry":999999},"armyId":3,"path":[],"type":"move"}]"""
    val resp = client.post("/orders") { contentType(ContentType.Application.Json); setBody(judgedAsSplit) }
    assertEquals(HttpStatusCode.UnprocessableEntity, resp.status)
    assertEquals(listOf("split takes more than the army has"), errorReasons(resp))
    assertEquals("[]", client.get("/orders").bodyAsText())
}
```

  In `TickSchedulerTest`, one guard:
  `a row stored as raw text by an older build, unknown keys and all, still runs`
  — `replaceOrders` with
  `[{"type":"recruit","strength":20,"banner":"red"}]`, one tick, the
  recruit applied. It passes already, and says so. Imports the new
  cases need: `io.ktor.client.HttpClient`, `er.sim.MoveArmy`,
  `er.sim.Order`.
- [x] **Step 2: Run and see them fail.** Expected on `main`: the
  unknown keys come back, the quoted number comes back quoted, and the
  first two-type body is held with `"type":"split"`. The first test is a
  guard, and so is the second half of the last: that body is refused
  today as well.
- [x] **Step 3: Implement** the one line, and bring the two comments up
  to date.
- [x] **Step 4: The test edit.** `asPlayer`'s assertion
  `assertEquals(Json.parseToJsonElement(body), held, "a queued submission is stored as it was sent")`
  becomes

```kotlin
val read = ordersToJson(ordersJson.decodeFromString<List<OrderDto>>(body))
assertEquals(Json.parseToJsonElement(read), held, "a queued submission is stored as the server read it")
```

  Then run the gate. For every existing case that now compares against
  something other than its own body — a body with an unknown key, an
  explicit `null`, an empty `path` on a split, a number in another form
  — name the case in the PR body (this plan's check found one:
  `a split is free, and refused in the order the sim would refuse it`,
  which sends `"path":[]`). None may change what it is refused for.
- [x] **Step 5: Commit.**
  `git commit -m "fix(server): the order queue is stored as the intake read it"`

---

### Task 2: Deep bodies and deep rows

Design 6.2. Server only.

**Files:**
- Modify: `server/src/main/kotlin/er/server/OrderDto.kt`,
  `server/src/main/kotlin/er/server/OrderRoutes.kt`,
  `server/src/main/kotlin/er/server/TickScheduler.kt`
- Test: a new `server/src/test/kotlin/er/server/NestingTest.kt`,
  `OrderRoutesTest.kt`, `TickSchedulerTest.kt`

**Interfaces:**
- Consumes, from Task 1: the queue is stored as the intake read it, and
  `asPlayer` compares the stored queue with the body as the server
  reads it. The route test below queues a body with an unknown key and
  rests on both.
- Produces, in `OrderDto.kt`: `const val MAX_ORDER_NESTING = 32` and
  `fun nestingDeeperThan(json: String, limit: Int): Boolean` — one pass
  over the text, no recursion, returning as soon as the depth passes
  `limit`. `[` and `{` open a level and `}` closes one. A `]` closes one
  only when the next character after it that is not a space, a tab, a
  line feed or a carriage return is `,`, `]`, `}` or `:`, or when there
  is none (design 6.2 as amended: the decoder reads a closed array with
  a value directly after it as still open). A close with nothing open
  closes nothing. Nothing inside a JSON string counts, and `\"` does not
  end a string. It does not judge whether the text is JSON: that stays
  the decoder's. The look-ahead reads forward from the `]` without
  copying the text, and the whole stays linear in the text's length on
  the largest body the route takes.
- Produces, in `OrderDto.kt`: `fun decodeOrders(json: String): List<OrderDto>`
  — `ordersJson.decodeFromString<List<OrderDto>>(json)`, with a
  `StackOverflowError` caught and thrown on as
  `SerializationException("order text nests deeper than the decoder reads")`.
  The route's decode and `ordersFromJson` both call it, and nothing else
  under `server/src/main` calls `ordersJson.decodeFromString`. The
  route's handler and the tick's already catch that exception as text
  they cannot read (422 `malformed order payload`; a skipped row), so
  neither gains a `catch`. No test can tell that the route calls it —
  there is no text that passes the count and overflows to write one
  with — so the reviewer reads for it:
  `grep -rn 'ordersJson.decodeFromString' server/src/main` prints one
  line, inside `decodeOrders`.
- The comments say what is now so: the one in `OrderRoutes.kt` on the
  count (in #72 it says the limit "does not lean on the decoder") and
  the one on `nestingDeeperThan` (the rule for `]`).
- Changes: `POST /orders` answers 422 `malformed order payload` when
  `nestingDeeperThan(bodyText, MAX_ORDER_NESTING)`, after the size check
  and before it decodes.
- Changes: `TickScheduler.runOneTick` skips a pending row for which
  `nestingDeeperThan(row.payload, MAX_ORDER_NESTING)`, with the warning
  it logs for a row it cannot parse; the row is consumed as such a row
  is today. The design calls this required: without it the decoder's
  `StackOverflowError` is no `Exception`, passes the tick's handlers and
  ends the loop.

- [x] **Step 1: Write the failing tests.**

```kotlin
// NestingTest
class NestingTest {
    private fun deep(levels: Int) = "[".repeat(levels) + "]".repeat(levels)

    @Test fun `depth is counted in brackets, and the limit itself is allowed`() {
        assertEquals(false, nestingDeeperThan(deep(32), 32))
        assertEquals(true, nestingDeeperThan(deep(33), 32))
        assertEquals(true, nestingDeeperThan("""[{"a":{"b":[1]}}]""", 3))
        assertEquals(false, nestingDeeperThan("""[{"a":{"b":[1]}}]""", 4))
        assertEquals(false, nestingDeeperThan("[" + "[],".repeat(10_000) + "[]]", 2))   // wide is not deep
    }

    @Test fun `a bracket inside a string is not nesting`() {
        assertEquals(false, nestingDeeperThan("""[{"name":"[[[[[[{{{{"}]""", 2))
        assertEquals(false, nestingDeeperThan("""[{"name":"a\"[[[[[[","other":"\\"}]""", 2))
        assertEquals(true, nestingDeeperThan("""[{"name":"\\","x":[[1]]}]""", 2))       // the string ended at the second quote
    }

    @Test fun `text that is not JSON is measured, not judged`() {
        assertEquals(false, nestingDeeperThan("]]]]", 1))
        assertEquals(true, nestingDeeperThan("[[[", 2))
        assertEquals(false, nestingDeeperThan("", 0))
    }

    @Test fun `a hundred thousand levels are measured without a deep stack`() {
        assertEquals(true, nestingDeeperThan(deep(100_000), 32))
    }

    // The two below were added after the review of #72 (design 6.2 as amended).

    @Test fun `a closed array with a value directly after it is still open to the decoder, and is counted so`() {
        assertEquals(false, nestingDeeperThan("[" + "[1]".repeat(20), 32))
        assertEquals(true, nestingDeeperThan("[" + "[1]".repeat(40), 32))
        assertEquals(true, nestingDeeperThan("[" + "[1]".repeat(40) + "]".repeat(40), 32))   // the closes come too late
        assertEquals(true, nestingDeeperThan("[" + "[1] \n\t{\"a\":".repeat(20), 32))          // whitespace between, an object after
        // In JSON a comma, a closing bracket or the end follows every `]`, and each closes its level.
        assertEquals(false, nestingDeeperThan("[" + "[1],".repeat(10_000) + "[1]]", 2))
        assertEquals(false, nestingDeeperThan("""[{"a":[1] , "b":[[2] ] }]""", 4))
        assertEquals(true, nestingDeeperThan("""[{"a":[1] , "b":[[2] ] }]""", 3))
        // Ten thousand times a `]` before a `]` and a `]` before a `}`: a level that leaked once in each would show.
        assertEquals(false, nestingDeeperThan("[" + """{"a":[[1]]},""".repeat(10_000) + """{"a":[[1]]}]""", 4))
    }

    @Test fun `an overflow of the decoder's stack is a text that cannot be read`() {
        // Asked directly, past the count: decodeOrders is the second line and holds without the first.
        // On a thread with a small stack, so that the overflow does not depend on the machine.
        fun onSmallStack(block: () -> Unit): Throwable? {
            var thrown: Throwable? = null
            val thread = Thread(null, { thrown = runCatching(block).exceptionOrNull() }, "small-stack", 512L * 1024)
            thread.start()
            thread.join()
            return thrown
        }
        assertIs<SerializationException>(onSmallStack { decodeOrders("[".repeat(100_000)) })
        assertIs<SerializationException>(onSmallStack { ordersFromJson("[" + "[1]".repeat(80_000), 1) })
        assertEquals(null, onSmallStack { decodeOrders("""[{"type":"recruit","strength":5}]""") })
    }
}
```

  In `OrderRoutesTest`, with `asPlayer`:

```kotlin
@Test fun `a body nested past the limit is a malformed body, and the server answers the next request`() =
    asPlayer("orders-deep") { submit ->
        fun nested(levels: Int) = "[".repeat(levels) + "]".repeat(levels)
        for (levels in listOf(3_000, 20_000, 100_000)) {
            assertEquals(listOf("0: malformed order payload"), submit(nested(levels)), "$levels arrays")
            // An unknown key, wherever it stands in the order: after the keys the server knows, and before them.
            assertEquals(
                listOf("0: malformed order payload"),
                submit("""[{"type":"recruit","strength":5,"x":${nested(levels)}}]"""),
                "$levels levels inside an unknown key",
            )
            assertEquals(
                listOf("0: malformed order payload"),
                submit("""[{"x":${nested(levels)},"type":"recruit","strength":5}]"""),
                "$levels levels inside an unknown key that comes first",
            )
            assertEquals(emptyList(), submit("""[{"type":"recruit","strength":5}]"""), "the next request after $levels")
        }
        // Up to the limit an unknown key may hold structure, as before: the order is two levels, the key 30 more.
        assertEquals(emptyList(), submit("""[{"type":"recruit","strength":5,"x":${nested(30)}}]"""))
        assertEquals(
            listOf("0: malformed order payload"),
            submit("""[{"type":"recruit","strength":5,"x":${nested(31)}}]"""),
        )
        // A long path is wide, not deep.
        assertEquals(
            listOf("0: path too long"),
            submit("""[{"type":"move","armyId":1,"path":[${(1..10_001).joinToString(",") { "1" }}]}]"""),
        )
        // Added after the review of #72. Text that is not JSON and that the decoder reads as nested: a closed
        // array with another directly after it — as the body, closed late, and inside an unknown key that comes first.
        for (n in listOf(40, 5_000, 60_000)) {
            val row = "[1]".repeat(n)
            assertEquals(listOf("0: malformed order payload"), submit("[$row"), "$n arrays in a row")
            assertEquals(listOf("0: malformed order payload"), submit("[$row${"]".repeat(n)}"), "$n in a row, closed late")
            assertEquals(
                listOf("0: malformed order payload"),
                submit("""[{"x":$row${"]".repeat(n - 1)},"type":"recruit","strength":5}]"""),
                "$n in a row inside an unknown key that comes first",
            )
            assertEquals(
                listOf("0: malformed order payload"),
                submit("""[{"type":"recruit","strength":5,"x":$row${"]".repeat(n - 1)}}]"""),
                "$n in a row inside an unknown key that comes last",
            )
            assertEquals(emptyList(), submit("""[{"type":"recruit","strength":5}]"""), "the next request after $n in a row")
        }
    }
```

  (`submit` already checks that a refused submission stores nothing.)
  In `TickSchedulerTest`:

```kotlin
@Test fun `a stored row nested past the limit is skipped, and the tick runs the rest`() {
    // Seed realm 1 and a second realm with a capital hex of its own (owned, control 100). Store for
    // realm 1, straight into the table with replaceOrders, one row of two recruits, each with an unknown
    // key holding 5,000 nested arrays: "x", which the database's ordering puts before `type`, and
    // "zzzzzzzzzzzz", which it puts after every key of a recruit:
    //   [{"type":"recruit","strength":5,"x":<deep>},{"type":"recruit","strength":5,"zzzzzzzzzzzz":<deep>}]
    // and for realm 2 [{"type":"recruit","strength":7}]. runOneTick(): a report comes back, the world's
    // tick is one more, the only army is realm 2's of 7, and no row is left pending.
}
```

- [x] **Step 2: Run and see them fail.** `NestingTest` does not compile
  until the function exists; give it a body that returns `false` and
  run: the `true` cases fail. The route test fails at its first
  assertion with a 500 (the test helper reports the status). The
  scheduler test fails with a `StackOverflowError` that escapes
  `runOneTick`. The depth at which the decoder overflows is not stable
  from run to run; if the row happens to decode at 5,000 levels, say so
  in the PR body and do not raise the number past what the database
  stores.
  The cases added after the review of #72, on the PR's head as it was
  reviewed (`66cf289`): the new `NestingTest` case fails at its second
  assertion (40 arrays in a row measure 2; its last assertion, the ten
  thousand orders, is a guard and passes there); the overflow case,
  which needs `kotlinx.serialization.SerializationException` imported,
  does not
  compile until `decodeOrders` exists — give it a body that only
  decodes — and then fails at its first assertion, holding a
  `StackOverflowError`; the route test fails at the unknown-key body of
  40 arrays in a row, which is answered 200 (the same text in an
  unknown key that comes last is a guard: the decoder refuses it there
  already). The database does not
  store text that is not JSON, so no stored row is of this kind and the
  scheduler gets no new case: the tick's second line is held by the
  overflow case, through `ordersFromJson`.
- [x] **Step 3: Implement.**
- [x] **Step 4: Run the gate; commit.**
  `git commit -m "fix(server): a body or a stored row nested past 32 levels is not decoded"`

---

### Task 3: Reinforcements arrive with a full stock (D38)

Design 4.1 and 4.3. Sim only.

**Files:**
- Modify: `sim/src/main/kotlin/er/sim/TickPipeline.kt`
- Test: `sim/src/test/kotlin/er/sim/ArmyOrdersTest.kt`,
  `sim/src/test/kotlin/er/sim/SupplyWarsTest.kt`

**Interfaces:**
- Changes, in `TickPipeline`: `mergedStock(a, b, t)` gives way to
  `private fun averagedStock(level: Int, size: Int, otherLevel: Int, otherSize: Int): Int`
  — `(level × size + otherLevel × otherSize) / (size + otherSize)` in
  `Long`, rounded down; `level` when both sizes are 0. A merge calls it
  with the two armies' `stockLevel(t)` and sizes, as before. A
  reinforce sets
  `army.stock = averagedStock(army.stockLevel(t), army.size, t.stockMax, Composition.size(counts))`
  after the treasury is charged and before `army.add(counts)`.
- Nothing else changes: `connected` is not written, no event changes, a
  refused reinforce leaves the stock as it was.

- [x] **Step 1: Write the failing tests.** In `ArmyOrdersTest`, replace
  `a reinforce leaves the army's stock as it is` with:

```kotlin
@Test fun `a reinforce brings a full stock, and the army's becomes the average by size`() {
    // (size, stock) reinforced by so many, and what the order leaves: the design's table, 4.1.
    val rows = listOf(
        Triple(100 to 0, 100, 8),       // (0 × 100 + 16 × 100) / 200
        Triple(100 to 4, 300, 13),      // (4 × 100 + 16 × 300) / 400
        Triple(100 to 3, 50, 7),        // (3 × 100 + 16 × 50) / 150 = 7.33
        Triple(300 to 16, 1, 16),
        Triple(1_000 to 0, 1, 0),       // 16 / 1,001 rounds down to nothing
    )
    for ((army, added, expected) in rows) {
        val s = world(treasury = 100_000)
        val a = s.addArmy(UnitTypes.counts(infantry = army.first)).also { it.stock = army.second }
        TickPipeline.tick(s, listOf(ReinforceArmy(1, a.id, added)), still)
        assertEquals(army.first + added, a.size, "$army reinforced by $added")
        assertEquals(expected, a.stock, "$army reinforced by $added")
    }
}

@Test fun `the tick's supply pass then counts a connected tick for the reinforced army as for any other`() {
    // The same rows under the default tuning: what the order left, and four more up to sixteen.
    val afterTheTick = listOf(Triple(100 to 0, 100, 12), Triple(100 to 4, 300, 16), Triple(300 to 16, 1, 16), Triple(1_000 to 0, 1, 4))
    for ((army, added, expected) in afterTheTick) {
        val s = world(treasury = 100_000)
        val a = s.addArmy(UnitTypes.counts(infantry = army.first)).also { it.stock = army.second }
        TickPipeline.tick(s, listOf(ReinforceArmy(1, a.id, added)), t)
        assertEquals(expected, a.stock, "$army reinforced by $added")
        assertTrue(a.connected)
    }
}

@Test fun `a reinforce does not touch the army's connection`() {
    // An army flagged as cut, standing on its own capital: the order leaves the flag as it is, so the
    // tick's supply pass is what finds the army connected, and reports the restoration.
    val s = world(treasury = 100_000)
    val a = s.addArmy(UnitTypes.counts(infantry = 100)).also { it.stock = 4; it.connected = false }
    val r = TickPipeline.tick(s, listOf(ReinforceArmy(1, a.id, 100)), t)
    assertTrue(a.connected)
    assertEquals(1, r.empire(1).events.count { it is ReportEvent.SupplyRestored })
}

@Test fun `a full army that is reinforced is full`() {
    val s = world()
    val a = s.addArmy(UnitTypes.counts(infantry = 100))
    assertEquals(Army.FULL_STOCK, a.stock)
    TickPipeline.tick(s, listOf(ReinforceArmy(1, a.id, 50)), still)
    assertEquals(t.stockMax, a.stockLevel(t))
}

@Test fun `reinforcements count by their number, whatever their type, and by what the tuning calls full`() {
    val s = world()
    val a = s.addArmy(UnitTypes.counts(infantry = 100)).also { it.stock = 0 }
    TickPipeline.tick(s, listOf(ReinforceArmy(1, a.id, listOf(0, 40, 10))), still.copy(stockMax = 9))
    assertEquals(3, a.stock)            // (0 × 100 + 9 × 50) / 150
}

@Test fun `a reinforce of a million at a stock of two thousand million does not wrap`() {
    val vast = (0 until UnitTypes.COUNT)
        .fold(Tuning(stockMax = Int.MAX_VALUE, stockRefillPerTick = 0)) { tuning, id -> tuning.withUnitType(id) { it.copy(upkeep = 0) } }
    val s = world(treasury = 20_000_000)
    val a = s.addArmy(UnitTypes.counts(infantry = 1_000_000)).also { it.stock = 2_000_000_000 }
    TickPipeline.tick(s, listOf(ReinforceArmy(1, a.id, 1_000_000)), vast)
    assertEquals(2_073_741_823, a.stock)  // (2,000,000,000 + 2,147,483,647) / 2, rounded down
}

@Test fun `a refused reinforce leaves the stock as it was`() {
    val s = world(treasury = 0)
    val a = s.addArmy(UnitTypes.counts(infantry = 100)).also { it.stock = 3 }
    val r = TickPipeline.tick(s, listOf(ReinforceArmy(1, a.id, 5_000)), still)
    assertEquals(listOf("reinforce" to "cannot afford"), r.rejections())
    assertEquals(3, a.stock)
}

/**
 * Choice 3 of round 12: the army that keeps its id keeps its own `connected`. At home the two are
 * connected in truth; realm 2's pair stands deep in realm 1's land, far from realm 2's one hex,
 * and is cut off in truth. The tick's supply pass then reports a change only for an army whose
 * own flag said otherwise.
 */
@Test fun `a joined army keeps its own connection, and the tick reports only what is news to it`() {
    fun supplyNews(home: Boolean, intoConnected: Boolean): List<String> {
        val s = world()
        s.empires += Empire(2, "Borealis", 0, 5_000)
        s.owner[0] = 2; s.control[0] = 255.toByte()
        val realm = if (home) 1 else 2
        val hex = if (home) capital else Hexes.id(15, 15, 20)
        val into = s.addArmy(UnitTypes.counts(infantry = 100), hex = hex, realm = realm)
            .also { it.connected = intoConnected; it.stock = 9 }
        val joining = s.addArmy(UnitTypes.counts(infantry = 50), hex = hex, realm = realm)
            .also { it.connected = !intoConnected; it.stock = 9 }
        val r = TickPipeline.tick(s, listOf(MergeArmies(realm, joining.id, into.id)), t)
        assertEquals(listOf(into.id), s.armies.map { it.id })
        assertEquals(home, into.connected)
        assertEquals(if (home) 13 else 8, into.stock)
        return r.empire(realm).events.mapNotNull {
            when (it) {
                is ReportEvent.SupplyCut -> "cut"
                is ReportEvent.SupplyRestored -> "restored"
                else -> null
            }
        }
    }
    assertEquals(emptyList(), supplyNews(home = true, intoConnected = true))
    assertEquals(listOf("restored"), supplyNews(home = true, intoConnected = false))
    assertEquals(listOf("cut"), supplyNews(home = false, intoConnected = true))
    assertEquals(emptyList(), supplyNews(home = false, intoConnected = false))
}
```

  In `SupplyWarsTest`, after the sprint:

```kotlin
/**
 * D38 in the field: 100 at a stock of 4 are reinforced by 300 and march 30 hexes in the same tick.
 * The land ends at column 10, so that the 400's own disc of claimed land does not reach back to it.
 */
@Test fun `the reinforced sprint - reinforcements bring their stock into the field`() {
    fun day(march: Boolean): Day = twice {
        val war = War(120)
        war.realm(1, war.hex(3, 4))
        war.hold(1, 0..10, control = 255)
        val army = war.army(1, war.hex(3, 4), UnitTypes.counts(infantry = 100)).also { it.stock = 4 }
        val reinforce = ReinforceArmy(1, army.id, 300)
        if (march) war.tick(reinforce, war.march(army, 33)) else war.tick(reinforce)
        war to war.life(army).single()
    }
    val marched = day(march = true)
    assertEquals(listOf(400, 12), listOf(marched.size, marched.stock))   // 13 from the order, one taken by the cut
    assertTrue(marched.cut)
    val stayed = day(march = false)
    assertEquals(listOf(400, 16), listOf(stayed.size, stayed.stock))     // 13 and four, up to the most
    assertTrue(stayed.connected)
}
```

- [x] **Step 2: Run them and see them fail.**
  `./gradlew :sim:test --tests 'er.sim.ArmyOrdersTest' --tests 'er.sim.SupplyWarsTest'`.
  Expected: the rows fail at the first (`expected: <8> but was: <0>`),
  the same rows after the tick with 4 for 12, the tuning case with 0
  for 3, the vast case with 2,000,000,000, the
  reinforced sprint with `[400, 3]` for `[400, 12]` (its second half
  would fail too, with 8 for 16). Four are guards and pass already: the
  full army, the army's connection, the refused reinforce and the joined
  army's four cases. Say so in the PR. `ArmyOrdersTest` needs
  `kotlin.test.assertFailsWith` among its imports.
- [x] **Step 3: Implement** `averagedStock` and the one line in
  `applyReinforceArmy`. The merge's existing cases
  (`a merge weighs the two stocks by size and rounds down`,
  `a merge counts a full army as the most the tuning allows`) must pass
  untouched.
- [x] **Step 4: Run the gate.** `./gradlew :sim:test :server:test`.
  Expected: all green. `ParityWarTest` does not move: its digest folds
  neither the stock nor the supply events.
- [x] **Step 5: Commit.**
  `git commit -m "feat(sim): reinforcements arrive with a full stock (D38)"`

---

### Task 4: No reinforce without the capital hex (D39), and the parity war recorded again

Design 4.2 and 11. Sim only. Three commits, in this order; the gate is
red between the second and the third, for the one test named.

**Files:**
- Modify: `sim/src/main/kotlin/er/sim/TickPipeline.kt`
- Test: `sim/src/test/kotlin/er/sim/ArmyOrdersTest.kt`,
  `sim/src/test/kotlin/er/sim/ParityWarTest.kt`

**Interfaces:**
- Changes: `applyReinforceArmy` refuses with the note
  `reinforce: capital not owned` and
  `OrderRejected("reinforce", "capital not owned")` when
  `s.owner[empire.capitalHex] != empire.id`. The check sits directly
  after `army not at capital`, so the hex it reads is the army's own and
  is on the map. A reinforce's reasons then come in this order: the
  realm, the army, the army's hex, the capital's owner, the amount, the
  size limit, the treasury.
- A recruit is untouched.

- [x] **Step 1: Pin where the wars part, before the rule exists.** In
  `ParityWarTest`:

```kotlin
/**
 * D39 (2027-01-01) refuses a reinforce by a realm that does not own its capital hex. This is the
 * first such order in the war, and so the tick from which the war recorded before round 11 and
 * the war recorded for D39 are two wars.
 */
@Test fun `the war's first reinforce on a capital hex its realm does not own`() {
    val s = battlefield()
    val rng = SplittableRandom(3L)
    val t = Tuning(stockMax = 1_000_000)
    for (tick in 1..WAR_TICKS) {
        val orders = s.empires.filter { !it.eliminated }.flatMap { ordersOf(s, it, rng) }
        val order = orders.filterIsInstance<ReinforceArmy>().firstOrNull { o ->
            s.empire(o.empireId)!!.let { s.owner[it.capitalHex] != it.id }
        }
        if (order == null) { TickPipeline.tick(s, orders, t); continue }

        val realm = s.empire(order.empireId)!!
        val army = s.armies.first { it.id == order.armyId }
        val foreign = s.armies.filter { it.hex == realm.capitalHex && it.empireId != realm.id }
        assertEquals(
            listOf(
                13, "Dunmark", 48, listOf(82, 0, 0), "Cascade",
                listOf("Cascade" to 378, "Aurora" to 11), listOf("Dunmark" to 76),
            ),
            listOf(
                tick, realm.name, army.size, order.counts, s.empire(s.owner[realm.capitalHex])!!.name,
                foreign.map { s.empire(it.empireId)!!.name to it.size },
                s.garrisons.filter { it.hex == realm.capitalHex }.map { s.empire(it.empireId)!!.name to it.strength },
            ),
        )
        val r = TickPipeline.tick(s, orders, t)
        val told = r.empire(realm.id).events.mapNotNull {
            when (it) {
                is ReportEvent.OrderApplied -> if (it.orderType == "reinforce") "applied" else null
                is ReportEvent.OrderRejected -> if (it.orderType == "reinforce") it.reason else null
                else -> null
            }
        }
        assertEquals(listOf("applied"), told)
        return
    }
    error("the war holds no such order")
}
```

  Run it: `./gradlew :sim:test --tests 'er.sim.ParityWarTest'`. Expected:
  PASS — it is a guard on `main`, and it is the evidence the design's
  section 11 asks for. (The 13 is the count the checkpoints use; that
  tick's report is stamped 12.) Commit it alone:
  `git commit -m "test(sim): where the parity war meets a reinforce on a lost capital"`
- [x] **Step 2: Write the failing tests of the rule.** In
  `ArmyOrdersTest`:

```kotlin
@Test fun `a realm that does not own its capital hex cannot reinforce`() {
    val hundred = UnitTypes.counts(infantry = 100)
    // Held by nobody.
    assertRefused(ReinforceArmy(1, 1, 50), "reinforce", "capital not owned") {
        world().also { it.addArmy(hundred); it.owner[capital] = 0; it.control[capital] = 0 }
    }
    // Held by a rival, whose own army is far away.
    assertRefused(ReinforceArmy(1, 1, 50), "reinforce", "capital not owned") {
        world().also { it.addArmy(hundred); it.addRival(hundred); it.owner[capital] = 2 }
    }
}

@Test fun `a reinforce is refused for the first thing wrong with it, in the sim's order`() {
    val hundred = UnitTypes.counts(infantry = 100)
    // The realm, before an army that does not exist.
    assertRefused(ReinforceArmy(1, 77, 50), "reinforce", "empire not found or eliminated") {
        world().also { it.empires[0].eliminated = true }
    }
    // The army's hex, before the capital's owner.
    assertRefused(ReinforceArmy(1, 1, 50), "reinforce", "army not at capital") {
        world().also { it.addArmy(hundred, hex = capital + 1); it.owner[capital] = 0; it.control[capital] = 0 }
    }
    // The capital's owner, before the units that are none.
    assertRefused(ReinforceArmy(1, 1, 0), "reinforce", "capital not owned") {
        world().also { it.addArmy(hundred); it.owner[capital] = 0; it.control[capital] = 0 }
    }
    // The size limit, before the treasury.
    assertRefused(ReinforceArmy(1, 1, 100), "reinforce", "too many units", free) {
        world(treasury = 0).also { it.addArmy(UnitTypes.counts(infantry = Int.MAX_VALUE - 10)) }
    }
}

@Test fun `a recruit on a capital hex the realm does not own is refused as before`() {
    assertRefused(RecruitArmy(1, 50), "recruit", "capital not owned") {
        world().also { it.owner[capital] = 0; it.control[capital] = 0 }
    }
}
```

  and in `ParityWarTest`, in the test of Step 1, the last assertion
  becomes `assertEquals(listOf("capital not owned"), told)`.

  Run: the first test fails at its first case (the reinforce is
  applied: `expected: <[(reinforce, capital not owned)]> but was: <[]>`),
  the second at its third case with `amount must be positive`, and the
  parity test of Step 1 with `applied`. The recruit is a guard and
  passes already, as do the second test's first two cases.
- [x] **Step 3: Implement the check.** Run
  `./gradlew :sim:test :server:test`. Expected: everything green except
  `ParityWarTest`'s `today's war, tick for tick`, which fails on
  `PARITY_CHECKPOINTS` from the first checkpoint. The set the war must
  witness (`seen`) is asserted first in that test and must still hold;
  if the failure is on `seen`, stop and say so on the issue. Commit:
  `git commit -m "feat(sim): a realm without its capital hex cannot reinforce (D39)"`
- [x] **Step 4: Record the war again, and nothing else.** Replace
  `PARITY_DIGEST`, `PARITY_CHECKPOINTS` and the comment above them.
  The values this plan's prototype gave (D39 on `main` at `58c8c2d`):

```kotlin
/**
 * One war of pure infantry. Recorded on main before round 11 gave armies unit types, and recorded
 * again once, on 2027-01-01, for ruling D39: a realm that does not own its capital hex cannot
 * reinforce. The two wars are the same through the war's 12th tick and part on its 13th, at the
 * order `the war's first reinforce on a capital hex its realm does not own` names. Nothing else
 * may move these constants.
 */
private const val PARITY_DIGEST = 1606487515777004732L

/** The running digest after every [CHECKPOINT_TICKS] ticks: names the first stretch that diverged. */
private val PARITY_CHECKPOINTS: List<Long> = listOf(
    -6658334861626738565L,
    8936904293587471852L,
    -8282166443722014654L,
    -1681671165484399008L,
    -7869535827976514508L,
    -4922833070008032933L,
    -6839378055305676155L,
    1606487515777004732L,
)
```

  If the run gives other values, do not record them: stop and say which
  on the issue — either Task 3 moved the war, which it must not, or
  this plan's prototype was wrong. Run the gate: all green. Commit, with
  `ParityWarTest.kt` the only file in it and no line changed but these:
  `git commit -m "test(sim): the parity war recorded again for D39"`
- [x] **Step 5: In the PR body**, give the three commits' shas in order
  and say at which the gate is red and why.

---

### Task 5: The intake knows the capital

Design 5. Server only.

**Files:**
- Modify: `server/src/main/kotlin/er/server/OrderRoutes.kt`
- Test: `server/src/test/kotlin/er/server/OrderRoutesTest.kt`,
  `server/src/test/kotlin/er/server/TickSchedulerTest.kt`

**Interfaces:**
- Produces, in `OrderRoutes.kt`:
  `private fun capitalProblem(empireId: Int, s: WorldState): String?` —
  `"capital not owned"` when the realm is not in the world, or its
  capital hex is not on the map or is not the realm's; null otherwise.
- Changes, in `validateStructural`:
  - `Reinforce`: inside `withArmy`, first
    `"army ${dto.armyId} not at capital"` when the realm is in the world
    and the army's hex is not its capital hex, then `capitalProblem`
    (which answers for a realm that is not in the world), then the units
    as today.
  - `Recruit`: the units as today, then `capitalProblem`.
- A refused order adds nothing to the running cost (already so: the
  loop leaves before `orderCost`).
- Above `capitalProblem`, a comment with the design's argument (section
  5, first bullet) and its limit (second bullet), in three or four
  lines.
- The comment on `validateStructural` that says an order with two
  faults "gets the reason the sim would have given" gains the one
  exception: a recruit the realm cannot pay for, on a capital it does
  not own, is refused here for the capital, and by the sim for the
  price (the intake judges the treasury last, over the whole
  submission).

- [x] **Step 1: Write the failing tests.** In `OrderRoutesTest`, with
  its own helpers (`asPlayer`, `seedEmpire`: realm 1 holds its capital
  and the six hexes around it, army 1 stands on the capital, realm 2's
  army 2 too; treasury 1,000):

```kotlin
/** A second army of realm 1's, on a hex of its own beside the capital. */
private fun awayArmy(s: WorldState) {
    val around = IntArray(6)
    Hexes.neighbors(s.empire(1)!!.capitalHex, s.width, s.height, around)
    s.armies += Army(id = 3, empireId = 1, hex = around[0], strength = 100)
}

@Test fun `a reinforce away from the capital is refused at once, and costs nothing`() =
    asPlayer("orders-reinforce-away", prepare = ::awayArmy) { submit ->
        val away = """{"type":"reinforce","armyId":3,"amount":100}"""
        assertEquals(listOf("0: army 3 not at capital"), submit("[$away]"))
        // 1,000 for the reinforce would leave nothing for the recruit. It is refused, so the recruit is judged alone.
        assertEquals(listOf("0: army 3 not at capital"), submit("""[$away,{"type":"recruit","strength":100}]"""))
        assertEquals(emptyList(), submit("""[{"type":"reinforce","armyId":1,"amount":100}]"""))
    }

@Test fun `a realm that does not own its capital hex can neither reinforce nor recruit`() =
    asPlayer("orders-capital-lost", prepare = { awayArmy(it); it.owner[it.empire(1)!!.capitalHex] = 2 }) { submit ->
        assertEquals(listOf("0: capital not owned"), submit("""[{"type":"reinforce","armyId":1,"amount":10}]"""))
        assertEquals(listOf("0: capital not owned"), submit("""[{"type":"reinforce","armyId":1,"counts":{"siege":1}}]"""))
        assertEquals(listOf("0: capital not owned"), submit("""[{"type":"recruit","strength":10}]"""))
        assertEquals(listOf("0: capital not owned"), submit("""[{"type":"recruit","counts":{"cavalry":1}}]"""))
        // In the sim's order: the army, its hex, the capital's owner, the units.
        assertEquals(listOf("0: army 2 not yours"), submit("""[{"type":"reinforce","armyId":2,"amount":10}]"""))
        assertEquals(listOf("0: army 3 not at capital"), submit("""[{"type":"reinforce","armyId":3,"amount":10}]"""))
        assertEquals(listOf("0: capital not owned"), submit("""[{"type":"reinforce","armyId":1,"amount":0}]"""))
        // A recruit is refused for its units first.
        assertEquals(listOf("0: recruit strength out of range"), submit("""[{"type":"recruit","strength":0}]"""))
        // Every other order is judged as before.
        assertEquals(emptyList(), submit("""[{"type":"disband_army","armyId":1}]"""))
    }

@Test fun `a capital hex held by nobody is not owned either`() =
    asPlayer("orders-capital-nobody", prepare = { it.owner[it.empire(1)!!.capitalHex] = 0 }) { submit ->
        assertEquals(listOf("0: capital not owned"), submit("""[{"type":"reinforce","armyId":1,"amount":10}]"""))
        assertEquals(listOf("0: capital not owned"), submit("""[{"type":"recruit","strength":10}]"""))
        // A submission is queued whole or not at all: the order beside the refused one is not queued either.
        assertEquals(
            listOf("1: capital not owned"),
            submit("""[{"type":"disband_army","armyId":1},{"type":"recruit","strength":10}]"""),
        )
    }
```

  In `TickSchedulerTest`, the agreement the design asks for — what the
  intake now refuses, the tick refuses too, with the sim's own reason.
  Seed as `a row stored in the old order shapes still runs` does (realm
  1 with its capital and army 1 on it), store each row with
  `deps.repo.replaceOrders` as that test does, run `runOneTick()`, and
  read the realm's `OrderRejected` events:

```kotlin
@Test fun `what the intake refuses about the capital, the tick refuses too`() {
    // army away from the capital        -> listOf("reinforce" to "army not at capital")
    // capital hex held by nobody        -> listOf("reinforce" to "capital not owned")
    // capital hex held by a second realm -> listOf("reinforce" to "capital not owned")
    // the same world, a recruit         -> listOf("recruit" to "capital not owned")
    // army on an owned capital          -> no rejection, and the reinforce applied
}
```

  Five cases, each a fresh world; the comment lines above are the
  assertions. Where a case changes a hex's owner, give the hex a
  `control` above zero if it has an owner and zero if it has none: the
  tick checks that the two agree and refuses to commit a world where
  they do not.
- [x] **Step 2: Run and see them fail.**
  `./gradlew :server:test --tests 'er.server.OrderRoutesTest' --tests 'er.server.TickSchedulerTest'`.
  Expected: the three intake tests fail where a submission they expect
  refused is queued (and the second submission of the first test with
  `1: insufficient treasury: cumulative cost 2000 exceeds treasury 1000`
  beside nothing for index 0). The scheduler test is a guard and passes
  once Task 4 has merged.
- [x] **Step 3: Implement.**
- [x] **Step 4: The test edit, and the rest.** `SessionEmpireTest`
  queues a recruit for realms whose capital hexes nobody owns; make the
  edit "Test edits" names. Then go through every other case that
  submits a reinforce or a recruit
  (`grep -rn '"reinforce"\|"recruit"' server/src/test`) and check that
  its world has the army on an owned capital. This plan's check, which
  ran the whole server suite with the change in, found only those two
  tests. If another changes its answer, stop and say which on the
  issue.
- [x] **Step 5: Run the gate; commit.**
  `git commit -m "feat(server): the intake refuses a reinforce or recruit the capital rules out"`

---

### Task 6: One tick per boundary (#57)

Design 9. Server only.

**Files:**
- Modify: `server/src/main/kotlin/er/server/WorldRoutes.kt`
  (`TickTiming`), `server/src/main/kotlin/er/server/TickScheduler.kt`
- Test: `server/src/test/kotlin/er/server/WorldRoutesTest.kt` (beside
  the `nextTickAt` cases), `server/src/test/kotlin/er/server/TickSchedulerTest.kt`

**Interfaces:**
- Produces:
  `TickTiming.nextBoundary(now: Instant, lastServed: Instant?, tickMinutes: Int): Instant`
  — `nextTickAt` of the later of `now` and `lastServed`. `nextTickAt`
  itself is unchanged, and `/world/meta` and the admin route keep
  calling it.
- Changes: `TickScheduler` gains two constructor parameters, last and
  defaulted: `clock: () -> Instant = Instant::now` and
  `pause: suspend (Long) -> Unit = { delay(it) }`. Each turn of
  `start`'s loop reads `clock()` exactly once, asks `nextBoundary` with
  that reading and the boundary it last served (a local variable, null
  at first), calls `pause` for the milliseconds from the reading to the
  boundary (never below zero), runs `runOneTickSafely()` and then
  records that boundary as served. `Main` passes neither.

- [x] **Step 1: Write the failing tests.** `TickSchedulerTest` needs
  `java.time.Instant` and `kotlinx.coroutines.CancellationException`
  among its imports.

```kotlin
// WorldRoutesTest, beside the nextTickAt cases
@Test fun `a boundary that was served is not the next one, even to a clock that reads just before it`() {
    val b = Instant.parse("2027-01-01T10:01:00Z")
    val minute = 1
    // Nothing served yet: as nextTickAt.
    assertEquals(b, TickTiming.nextBoundary(b.minusMillis(164), null, minute))
    // Served, and the clock reads 164 ms before it: the one after.
    assertEquals(b.plusSeconds(60), TickTiming.nextBoundary(b.minusMillis(164), b, minute))
    assertEquals(b.plusSeconds(60), TickTiming.nextBoundary(b, b, minute))
    assertEquals(b.plusSeconds(60), TickTiming.nextBoundary(b.plusMillis(6), b, minute))
    // The clock is far ahead of what was served: the next after the clock, not the ones missed.
    assertEquals(b.plusSeconds(7 * 60), TickTiming.nextBoundary(b.plusSeconds(6 * 60 + 30), b, minute))
}

// TickSchedulerTest
@Test fun `the loop serves each boundary once, whatever the clock reads when it wakes`() = runBlocking {
    val deps = testDeps()
    cleanTables(deps)
    seedEmpire(deps)
    val startingTick = deps.world.state.tick
    val readings = listOf(
        "2027-01-01T10:00:30.000Z",   // sleeps 30 s to 10:01
        "2027-01-01T10:00:59.836Z",   // woke 164 ms early: 10:01 is served, so 60.164 s to 10:02
        "2027-01-01T10:02:00.006Z",   // 59.994 s to 10:03
        "2027-01-01T10:07:30.000Z",   // suspended for minutes: 30 s to 10:08, and no burst for 10:04 to 10:07
        "2027-01-01T10:08:00.000Z",
    ).map(Instant::parse).iterator()
    val pauses = mutableListOf<Long>()
    val scheduler = TickScheduler(
        deps.cfg.copy(tickMinutes = 1), deps.world, deps.repo, deps.events,
        clock = { readings.next() },
        pause = { ms -> if (pauses.size == 4) throw CancellationException("enough") else pauses += ms },
    )
    scheduler.start(this).join()
    assertEquals(listOf(30_000L, 60_164L, 59_994L, 30_000L), pauses)
    assertEquals(startingTick + 4, deps.world.state.tick)
}
```

- [x] **Step 2: Run and see them fail.** Before `nextBoundary` and the
  two parameters exist the tests do not compile. Add them so that the
  loop does what it does today, through the new parameters: it reads
  `clock()` once a turn and calls `pause`, and `nextBoundary` returns
  `nextTickAt(now, tickMinutes)` whatever was served. (A loop that still
  called `Instant.now()` and `delay` would never call `pause`, and the
  test would hang.) Run: the first fails at its second assertion, the
  second with `[30000, 164, 59994, 30000]` — the doubled tick, on a
  clock the test controls.
- [x] **Step 3: Implement** `nextBoundary` and the loop.
- [x] **Step 4: Run the gate; commit.**
  `git commit -m "fix(server): the tick loop serves each boundary once (#57)"`.
  The PR body says `Closes` for its task issue and `Refs #57`: closing #57 is Georg's.

---

### Task 7: Snapshots that do not decode cleanly

Design 7. Sim only.

**Files:**
- Modify: `sim/src/main/kotlin/er/sim/Snapshot.kt`
- Test: `sim/src/test/kotlin/er/sim/SnapshotTest.kt`

**Interfaces:**
- Changes, in `Snapshot.decode`, for every version it reads:
  - after the last field, the stream must be at its end: one more
    `read()` must give -1, else
    `IllegalStateException("snapshot holds bytes after the world")`.
    That read is also what makes `GZIPInputStream` verify its trailer;
    any `IOException` from that one read — an `EOFException` for a
    missing trailer, a `ZipException` for a wrong one — becomes
    `IllegalStateException("snapshot is cut short or its checksum does not match", e)`.
    An `EOFException` from any earlier read is left as it is.
  - a count below zero:
    `IllegalStateException("army <id> has <count> units of type <type>")`;
    for versions 1 to 6, whose one strength is infantry, the same with
    type 0.
  - counts whose sum passes `Int.MAX_VALUE`, summed in `Long`:
    `IllegalStateException("army <id> holds more units than an army can")`.
  - a `connected` byte (version 8) other than 0 or 1:
    `IllegalStateException("army <id> has a connected byte of <byte>")`.
- The encoder does not change. A stock outside `0..stockMax` is still
  stored and loaded as it is.

- [x] **Step 1: Write the failing tests.** In `SnapshotTest`. Give
  `encodeV8With` a sibling that takes the `connected` byte as an `Int`
  and writes it with `writeByte` (a `Boolean` form is kept for the
  existing callers), and
  add `private fun zipped(bytes: ByteArray): ByteArray` as the inverse
  of `unzipped`.

```kotlin
@Test fun `a snapshot missing bytes from its end does not decode`() {
    val whole = Snapshot.encode(sample())
    for (cut in 1..8) {
        val e = assertFailsWith<IllegalStateException>("$cut bytes short") { Snapshot.decode(whole.copyOf(whole.size - cut)) }
        assertEquals("snapshot is cut short or its checksum does not match", e.message)
    }
}

@Test fun `a snapshot whose checksum does not match does not decode`() {
    val damaged = Snapshot.encode(sample()).also { it[it.size - 8] = (it[it.size - 8] + 1).toByte() }   // the first byte of the CRC
    assertEquals(
        "snapshot is cut short or its checksum does not match",
        assertFailsWith<IllegalStateException> { Snapshot.decode(damaged) }.message,
    )
}

@Test fun `a snapshot with bytes after the world does not decode`() {
    val longer = zipped(unzipped(Snapshot.encode(sample())) + byteArrayOf(0))
    assertEquals(
        "snapshot holds bytes after the world",
        assertFailsWith<IllegalStateException> { Snapshot.decode(longer) }.message,
    )
}

@Test fun `a negative count does not decode, in a record by type or in an old strength`() {
    val byType = assertFailsWith<IllegalStateException> { Snapshot.decode(encodeV7With(intArrayOf(5, -1, 0))) }
    assertTrue("-1 units of type 1" in byType.message!!, byType.message)
    // Versions 1 to 6 store one strength, which `encodeV6` takes from the army's size.
    val old = assertFailsWith<IllegalStateException> {
        Snapshot.decode(encodeV6(sample().also { it.armies += Army(90, 1, 3, -5) }))
    }
    assertTrue("army 90 has -5 units of type 0" in old.message!!, old.message)
}

@Test fun `counts that add up past what an army can hold do not decode`() {
    val e = assertFailsWith<IllegalStateException> {
        Snapshot.decode(encodeV7With(intArrayOf(Int.MAX_VALUE, Int.MAX_VALUE, 3)))
    }
    assertTrue("holds more units than an army can" in e.message!!, e.message)
    // The largest army there is still loads.
    assertEquals(Int.MAX_VALUE, Snapshot.decode(encodeV7With(intArrayOf(Int.MAX_VALUE, 0, 0))).armies.single().size)
}

@Test fun `a connected byte that is neither 0 nor 1 does not decode`() {
    for (byte in listOf(2, 255)) {
        val e = assertFailsWith<IllegalStateException> { Snapshot.decode(encodeV8With(stock = 5, connectedByte = byte)) }
        assertTrue("connected byte of" in e.message!!, e.message)
    }
    assertEquals(true, Snapshot.decode(encodeV8With(stock = 5, connectedByte = 1)).armies.single().connected)
    assertEquals(false, Snapshot.decode(encodeV8With(stock = 5, connectedByte = 0)).armies.single().connected)
}
```

  (`encodeV7With` and `encodeV8With` each write one army, id 90.)
- [x] **Step 2: Run and see them fail.**
  `./gradlew :sim:test --tests 'er.sim.SnapshotTest'`. Expected: every
  case that expects a failure decodes a world instead.
- [x] **Step 3: Implement.**
- [x] **Step 4: Run the gate.** Every existing `SnapshotTest` case —
  the hand-written layouts of versions 1 to 7 among them — and every
  server test that loads a stored world must pass untouched. If one
  fails, a real stored world would fail the same way: stop and say
  which on the issue.
- [x] **Step 5: Commit.**
  `git commit -m "fix(sim): a snapshot that does not decode cleanly is refused"`

---

### Task 8: Tuning the sim cannot use, and the soak

Design 8. Sim and server.

**Files:**
- Modify: `sim/src/main/kotlin/er/sim/Tuning.kt`,
  `sim/src/main/kotlin/er/sim/TickPipeline.kt`,
  `server/src/main/kotlin/er/server/OrderRoutes.kt`,
  `server/src/main/kotlin/er/server/Config.kt`,
  `server/src/main/resources/application.conf`
- Test: `sim/src/test/kotlin/er/sim/ArmyOrdersTest.kt`,
  `sim/src/test/kotlin/er/sim/SoakTest.kt`,
  `server/src/test/kotlin/er/server/ConfigTest.kt`,
  `server/src/test/kotlin/er/server/OrderRoutesTest.kt`

**Interfaces:**
- Changes: `Tuning.init` requires `splitMinUnits >= 1`, with the message
  `splitMinUnits is <value>, below 1`.
- Changes: `TickPipeline.applySplitArmy` and `OrderRoutes.detachProblem`
  read `t.splitMinUnits` as it is; `maxOf(1, …)` and the comments that
  explain it go.
- Changes, in `Config.loadTuning`: `int(name, default)` and
  `intArray(name, default)` first read the value with `getNumber` /
  `getNumberList` and refuse one that is not whole with
  `IllegalArgumentException("er.tuning.<name> is <value>, not a whole number")`,
  and then return `getInt` / `getIntList` as today, so that a number too
  large for an `Int` is still the error it is now. A whole number
  written with a fraction part of zero is accepted. This covers every
  key read through the two helpers, the unit type table's among them;
  it does not touch keys outside `er.tuning`.
- Changes: the comment block on the tuning keys in
  `server/src/main/resources/application.conf` says that
  `splitMinUnits` may not be below 1 and that every value is a whole
  number.

- [x] **Step 1: Write the failing tests.** `ConfigTest` needs
  `kotlin.test.assertFailsWith` and `kotlin.test.assertTrue` among its
  imports.

```kotlin
// ArmyOrdersTest — the existing case, edited (see "Test edits"), and one beside it
@Test fun `a split never leaves an army of nobody, at the lowest floor there is`() {
    assertRefused(SplitArmy(1, 1, listOf(20)), "split", "half too small", Tuning(splitMinUnits = 1)) {
        world().also { it.addArmy(UnitTypes.counts(infantry = 20)) }
    }
}

@Test fun `the least half of a split cannot be set below one`() {
    for (floor in listOf(0, -3)) {
        val e = assertFailsWith<IllegalArgumentException> { Tuning(splitMinUnits = floor) }
        assertEquals("splitMinUnits is $floor, below 1", e.message)
    }
    assertEquals(1, Tuning(splitMinUnits = 1).splitMinUnits)
}

// ConfigTest
@Test fun `a tuning value that is not a whole number is refused, and named`() {
    for (key in listOf("stockMax = 1.5", "splitMinUnits = 9.99", "unitTypes.cavalry.cost = 7.5", "terrainIncome = [1, 2.5, 3, 4, 5]")) {
        val e = assertFailsWith<IllegalArgumentException>(key) { tuningWith(key) }
        assertTrue("er.tuning.${key.substringBefore(" =")}" in e.message!! && "not a whole number" in e.message!!, e.message)
    }
    assertEquals(2, tuningWith("stockMax = 2.0").stockMax)
    assertEquals(24, tuningWith("stockMax = 24").stockMax)
}

@Test fun `a least half below one is refused when the config is loaded`() {
    assertFailsWith<IllegalArgumentException> { tuningWith("splitMinUnits = 0") }
}
```

  (Give `terrainIncome` as many entries as the default has.) In
  `OrderRoutesTest`, `a least half below one still leaves one unit on
  each side` becomes `a least half of one leaves one unit on each side`
  with `Tuning(splitMinUnits = 1)`; its submissions and the answers it
  expects stay as they are.

  In `SoakTest`: the first soak loses its `starved` counter and the
  assertion on it. The second counts, in its loop over the tick's
  events, `is ReportEvent.SupplyCut -> cuts++` and
  `is ReportEvent.SupplyRestored -> restored++`, and after the loop,
  beside the assertion on `starved`:

```kotlin
assertTrue(cuts > 0 && restored > 0, "the soak saw $cuts cuts and $restored restorations, and says too little of supply")
```

- [x] **Step 2: Run and see them fail.** Expected: `Tuning(splitMinUnits
  = 0)` is built without complaint; `stockMax = 1.5` loads as 1; the
  array case loads too. Guards that pass already: the edited split
  cases at a floor of 1, and the soak's new assertion — at the
  committed seeds the 300-tick soak has 23 cuts and 5 restorations.
  Say so in the PR.
- [x] **Step 3: Implement.** Then
  `grep -rn 'maxOf(1, t.splitMinUnits)\|splitMinUnits = 0' sim server`
  — expected: only the test that shows the refusal.
- [x] **Step 4: Run the gate; commit.**
  `git commit -m "fix: tuning the sim cannot use is refused when it is loaded"`

---

### Task 9: Round close (Georg and Georg's session)

- [ ] Start the local stack from `deploy/README.md` on a fresh world and
  open the frozen web client: the map draws, a recruit and a move go
  through, ticks run, and the orders panel shows what was queued after
  a reload.
- [ ] With curl and the session's cookie (the closing issue carries the
  commands, run beforehand): an army with a low stock reinforced on the
  capital and marched out of reach in the same tick stands at the
  average less one in `/world/meta`; a reinforce away from the capital
  is answered 422 at once, and takes with it everything queued in the
  same submission; a body nested 3,000 deep is answered 422. (A capital
  hex its realm has lost takes a war to make; that refusal is left to
  the tests.)
- [ ] The closing issue says what the frozen client shows for what the
  round changed at the intake: it has no sentence of its own for a
  reinforce refused with `capital not owned`, and a refused order fails
  the send of everything queued with it.
- [ ] Read "Calls made in this document" in the design and "Choices
  this plan makes" here, and overturn what should not stand.
- [ ] Decide what becomes of #58 (left for Phase 2) and of the window
  the design's call 8 names.
- [ ] Master plan: mark round 4 of Phase 1b done. Epic table: note the
  round on Epic 5's row.
