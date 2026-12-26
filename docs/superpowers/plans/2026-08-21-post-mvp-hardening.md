# Post-MVP Hardening Implementation Plan (Round 3)

> **For agentic workers:** this round runs through the GitHub agent
> workflow, not through an in-session executor. Follow
> `docs/superpowers/agent-protocol.md`: claim the issue, work the task
> below TDD, open a PR, wait for a reviewer verdict. Steps use checkbox
> (`- [ ]`) syntax for tracking.

**Goal:** Close out the Post-MVP polish backlog (#98) — move the last two
inline balance constants into `Tuning`, put real throttling on the one
unauthenticated credential-accepting endpoint, and settle the two
"only if observed" performance/rendering questions with measurements
instead of leaving them open indefinitely.

**Architecture:** Four independent tasks touching disjoint trees. No
stack: every branch is `r3-task-<n>-<slug>` based on `main`, and PRs
merge in whatever order approvals land. Tasks 3 and 4 are
*measure-then-act*: they carry a stated trigger, and finding no problem
is a passing outcome that closes the issue with evidence.

**Tech Stack:** Kotlin sim + Ktor 3.3.3 server (Postgres, Testcontainers),
TypeScript/PixiJS client (Vitest + jsdom), Playwright installed ad-hoc in
the scratchpad for screenshot/profiling work.

**Spec:** `docs/superpowers/specs/2026-08-21-post-mvp-hardening-design.md`
— read it before any task.

## Global Constraints

- Tuning lives **only** in `sim/src/main/kotlin/er/sim/Tuning.kt`. No
  balance literal belongs inline in a pass.
- TDD: the failing test comes first and you must watch it fail for the
  stated reason before implementing.
- Tests assert **behaviour**, never constants. A test that reads a
  `Tuning` default and asserts its value restates the source.
- Client gate, after every client change:
  `cd client && npx vitest run && npx tsc --noEmit && npx vite build`.
- Server/sim gate, after every server or sim change:
  `./gradlew :server:test :sim:test` (Docker required; the Colima
  `TESTCONTAINERS_RYUK_DISABLED=true` flag is already set in the build).
- Ktor version is pinned once in `server/build.gradle.kts` as
  `val ktorVersion = "3.3.3"` — new Ktor artifacts use that variable, never
  a literal version.
- Commits end with the repo's standard
  `Co-Authored-By: Claude …` + `Claude-Session: …` trailers.
- Branches: `r3-task-<n>-<slug>`, **all based on `main`**. There is no
  stack this round; do not base one task's branch on another's.

Dev stack recipe (needed by Tasks 3 and 4): start Postgres
`docker run -d --name er-devdb -e POSTGRES_USER=er -e POSTGRES_PASSWORD=er -e POSTGRES_DB=er -p 5432:5432 postgres:16-alpine`;
env `ER_DB_URL=jdbc:postgresql://localhost:5432/er ER_DB_USER=er ER_DB_PASSWORD=er ER_TICK_MINUTES=1 ER_WORLD_WIDTH=200 ER_WORLD_HEIGHT=140 ER_WORLD_SEED=42`;
then `./gradlew :server:run --args=genworld`,
`./gradlew :server:run --args="create-account georg dev-password-1 Georg"`,
`./gradlew :server:run --args=serve` (background),
`cd client && npx vite --port 5173` (background). Playwright:
`npm i playwright && npx playwright install chromium` in the scratchpad.

## File structure

| File | Task | Responsibility |
|---|---|---|
| `sim/src/main/kotlin/er/sim/Tuning.kt` | 1 | Gains two fields |
| `sim/src/main/kotlin/er/sim/pass/FrontPass.kt` | 1 | Reads `frontCollapseDeficitDivisor` |
| `sim/src/main/kotlin/er/sim/pass/IncomePass.kt` | 1 | Reads `bankruptcyShrinkDivisor` (both call sites) |
| `sim/src/test/kotlin/er/sim/pass/FrontPassTest.kt` | 1 | Behaviour-under-non-default-tuning test |
| `sim/src/test/kotlin/er/sim/pass/IncomePassTest.kt` | 1 | Behaviour-under-non-default-tuning test |
| `server/build.gradle.kts` | 2 | Adds rate-limit + forwarded-header artifacts |
| `server/src/main/kotlin/er/server/LoginThrottle.kt` | 2 | **Create** — per-username sliding window |
| `server/src/main/kotlin/er/server/AuthRoutes.kt` | 2 | Login route wrapped in both limits |
| `server/src/main/kotlin/er/server/App.kt` | 2 | Installs `RateLimit` + `XForwardedHeaders`, wires the throttle |
| `server/src/test/kotlin/er/server/LoginThrottleTest.kt` | 2 | **Create** — unit tests for the window |
| `server/src/test/kotlin/er/server/AuthTest.kt` | 2 | End-to-end 429 tests |
| `client/src/chunk.ts` or the far-mode texture path | 3 | Gutter, **only if seams observed** |
| `client/src/map.ts` (`rebuildNearMode`) | 4 | Margin ring, **only if jank observed** |

---

### Task 1: Promote inline balance constants to `Tuning` (#92)

**Files:**
- Modify: `sim/src/main/kotlin/er/sim/Tuning.kt` (add two fields)
- Modify: `sim/src/main/kotlin/er/sim/pass/FrontPass.kt:98`
- Modify: `sim/src/main/kotlin/er/sim/pass/IncomePass.kt:57,65`
- Test: `sim/src/test/kotlin/er/sim/pass/FrontPassTest.kt`,
  `sim/src/test/kotlin/er/sim/pass/IncomePassTest.kt`

**Interfaces:**
- Produces: `Tuning.frontCollapseDeficitDivisor: Int = 16`,
  `Tuning.bankruptcyShrinkDivisor: Int = 10`. No other task consumes them.

One field covers both `IncomePass` call sites (armies and garrisons). They
use the same literal today and there is no design reason to let them
diverge; a reviewer should push back on two fields here, not ask for them.

- [ ] **Step 1: Write the failing `IncomePass` test.** Add to
  `IncomePassTest.kt`, beside the existing
  `bankruptcy clamps treasury and shrinks forces` test which pins the
  default 10% behaviour:

```kotlin
@Test fun `bankruptcy shrink rate follows the tuning divisor`() {
    val s = world(); val r = TickReport(1)
    s.empire(1)!!.treasury = 0
    s.armies += Army(1, 1, hex = 0, strength = 200)
    s.garrisons += Garrison(2, 1, hex = 1, strength = 100)
    IncomePass.run(
        s,
        Tuning(incomeDivisor = 1000, armyUpkeepPerStrength = 100, bankruptcyShrinkDivisor = 2),
        r,
    )
    // bankrupt at divisor 2 -> each force loses half, not a tenth
    assertEquals(100, s.armies.single().strength)
    assertEquals(50, s.garrisons.single().strength)
}
```

- [ ] **Step 2: Write the failing `FrontPass` test.** Add to
  `FrontPassTest.kt`. Read the existing tests in that file first and
  build the world the same way they do — the pass needs a contested hex
  with a known `enemy - friendly` deficit and `frontNoiseAmplitude = 0`
  so the RNG cannot move the result. Assert that the surviving control
  value differs between `frontCollapseDeficitDivisor = 16` (default) and
  a smaller divisor, i.e. that a smaller divisor collapses control
  faster. Assert control values, never the divisor.

- [ ] **Step 3: Run both and watch them fail.**
  `./gradlew :sim:test --tests '*IncomePassTest*' --tests '*FrontPassTest*'`
  Expected: compilation failure — `Tuning` has no parameter
  `bankruptcyShrinkDivisor` / `frontCollapseDeficitDivisor`. A
  compile failure IS the red state here; do not "fix" it by adding the
  fields before you have seen it.

- [ ] **Step 4: Add the fields to `Tuning`,** following the existing
  field style (trailing comma, aligned inline comment where the name
  does not carry the meaning):

```kotlin
val frontCollapseDeficitDivisor: Int = 16,  // front collapse = (enemy - friendly) / divisor, min 1
val bankruptcyShrinkDivisor: Int = 10,      // bankrupt upkeep loss = strength / divisor, min 1
```

- [ ] **Step 5: Point the passes at the fields.**
  `FrontPass.kt:98` becomes
  `val deficit = maxOf(1, (enemy - friendly) / t.frontCollapseDeficitDivisor)`
  — check what the `Tuning` parameter is actually named in that function's
  signature and use it rather than assuming `t`. Both `IncomePass` sites
  become `maxOf(1, army.strength / t.bankruptcyShrinkDivisor)` and
  `maxOf(1, garrison.strength / t.bankruptcyShrinkDivisor)`.

- [ ] **Step 6: Run the sim suite green.** `./gradlew :sim:test`. Every
  pre-existing test must pass untouched — the defaults preserve today's
  behaviour exactly, so any pre-existing test that now fails means a
  default was typed wrong.

- [ ] **Step 7: Full gate and commit.** `./gradlew :server:test :sim:test`,
  then commit.

---

### Task 2: Rate-limit `/auth/login` (#93)

**Files:**
- Modify: `server/build.gradle.kts:24-29` (dependency block)
- Create: `server/src/main/kotlin/er/server/LoginThrottle.kt`
- Modify: `server/src/main/kotlin/er/server/AuthRoutes.kt:83-93`
- Modify: `server/src/main/kotlin/er/server/App.kt:27-33` — `Application.module(deps)`
  installs the plugins (beside `installSessions(deps.cfg)` at line 29) and passes
  the throttle at the `authRoutes(deps.accounts)` call on line 33
- Create: `server/src/test/kotlin/er/server/LoginThrottleTest.kt`
- Test: `server/src/test/kotlin/er/server/AuthTest.kt`

**Interfaces:**
- Produces: `class LoginThrottle(val limit: Int = 5, val windowMillis: Long = 60_000, val clock: () -> Long = System::currentTimeMillis)`
  with `fun tryAcquire(username: String): Boolean` — returns `false` when
  the username has already used its budget inside the window. No other
  task consumes it.

**Mechanism note — read before implementing.** The spec calls for two
keys, per-IP and per-username. They are implemented differently *on
purpose*:

- **Per-IP** uses the Ktor `RateLimit` plugin. It needs nothing from the
  request body, so a plugin-level `requestKey` works cleanly and you get
  standard `429` + `Retry-After` handling for free.
- **Per-username** is a hand-rolled `LoginThrottle` consulted inside the
  handler. It cannot be a plugin `requestKey`: the username lives in the
  JSON body, and calling `call.receive()` inside `requestKey` consumes the
  body stream so the handler's own `receive()` then fails. Working around
  that needs the `DoubleReceive` plugin, which buys a body-caching
  behaviour change across the whole app to avoid writing fifteen lines.
  A small class is the smaller change, and it is directly unit-testable
  without a server at all.

**The X-Forwarded-For subtlety — this is the part most likely to be got
wrong.** Behind Railway/Caddy, `call.request.origin.remoteHost` is the
proxy, so without `XForwardedHeaders` every request shares one bucket and
the per-IP limit becomes a global limit that locks out the whole friend
group at once. But `XForwardedHeaders` in its default configuration
trusts the *first* XFF entry, which the client supplies — so an attacker
sends `X-Forwarded-For: <random>` per request and gets a fresh bucket
every time. Configure it with `useLastProxy()`, so the address used is
the one the nearest trusted proxy appended (the peer it actually saw),
not the one the client claimed. The per-username limit is the backstop
if this is ever misconfigured, which is the second reason both keys are
required rather than either alone.

- [ ] **Step 1: Write the failing `LoginThrottle` unit tests.** Create
  `LoginThrottleTest.kt`. Inject a fake clock so the test never sleeps:

```kotlin
package er.server

import kotlin.test.Test
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class LoginThrottleTest {
    private var now = 0L

    private fun throttle() = LoginThrottle(limit = 3, windowMillis = 60_000, clock = { now })

    @Test fun `attempts under the limit are allowed`() {
        val t = throttle()
        repeat(3) { assertTrue(t.tryAcquire("georg")) }
    }

    @Test fun `the attempt past the limit is refused`() {
        val t = throttle()
        repeat(3) { t.tryAcquire("georg") }
        assertFalse(t.tryAcquire("georg"))
    }

    @Test fun `a different username has its own budget`() {
        val t = throttle()
        repeat(3) { t.tryAcquire("georg") }
        assertTrue(t.tryAcquire("opponent"))
    }

    @Test fun `the window slides so old attempts stop counting`() {
        val t = throttle()
        repeat(3) { t.tryAcquire("georg") }
        assertFalse(t.tryAcquire("georg"))
        now += 60_001
        assertTrue(t.tryAcquire("georg"))
    }

    @Test fun `usernames are matched case-insensitively`() {
        val t = throttle()
        repeat(3) { t.tryAcquire("georg") }
        assertFalse(t.tryAcquire("GEORG"))
    }
}
```

  The last test matters: if `Accounts.verify` treats usernames
  case-insensitively then a case-sensitive throttle key is a free bypass.
  **Check how `Accounts.verify` actually compares usernames before you
  implement** — if it is case-*sensitive*, drop that test and say so in
  the PR body rather than inventing a normalisation the rest of the app
  does not do.

- [ ] **Step 2: Run and watch them fail.**
  `./gradlew :server:test --tests '*LoginThrottleTest*'`
  Expected: unresolved reference `LoginThrottle`.

- [ ] **Step 3: Implement `LoginThrottle`.** A `HashMap<String, ArrayDeque<Long>>`
  of attempt timestamps per username; on `tryAcquire`, drop timestamps
  older than `windowMillis`, refuse if the remaining count is at `limit`,
  otherwise record now and allow. Guard the map with a `synchronized`
  block or use a `ConcurrentHashMap` with per-key locking — Netty serves
  requests on multiple threads and an unsynchronised `HashMap` here is a
  data race, not a theoretical one. Evict empty deques while pruning so
  the map cannot grow without bound under a username-spraying attack;
  that unbounded growth is itself the memory-exhaustion vector this
  endpoint would otherwise hand an attacker.

- [ ] **Step 4: Run the unit tests green.**
  `./gradlew :server:test --tests '*LoginThrottleTest*'`

- [ ] **Step 5: Write the failing end-to-end tests** in `AuthTest.kt`,
  following the existing `testApplication` + `testDeps()` pattern in that
  file. Five tests, and the fourth is the one most likely to be skipped:

  1. Attempts under both limits still authenticate normally (a valid
     login after two bad ones still returns `200`).
  2. The 11th attempt from one IP returns `429`
     (`HttpStatusCode.TooManyRequests`), with a `Retry-After` header
     present.
  3. A request carrying a *different* trusted proxy address is unaffected
     while the first is throttled — proves the key is the address, not a
     global counter.
  4. **The oracle guard:** repeated attempts against a username that does
     **not exist** eventually return `429` rather than `401` forever. If
     the username bucket only depletes for real accounts, `429` proves an
     account exists and the limiter has undone the timing-equalisation
     `Accounts.verify` already does.
  5. **The spoof guard:** a client that sends its own
     `X-Forwarded-For` value does not get a fresh bucket per request —
     send N+1 requests each with a different client-supplied leading XFF
     entry and assert the last one is `429`.

  For tests 2–5 you need control over the address Ktor sees. With
  `XForwardedHeaders(useLastProxy)` installed, the *last* XFF entry wins,
  so the test client sets `X-Forwarded-For` accordingly and test 5 varies
  only the leading entry.

- [ ] **Step 6: Run and watch them fail.**
  `./gradlew :server:test --tests '*AuthTest*'` — expected: `401`/`200`
  where `429` was asserted.

- [ ] **Step 7: Add the dependencies** to `server/build.gradle.kts`,
  using the existing `$ktorVersion` variable:

```kotlin
implementation("io.ktor:ktor-server-rate-limit:$ktorVersion")
implementation("io.ktor:ktor-server-forwarded-header:$ktorVersion")
```

- [ ] **Step 8: Install the plugins** in `App.kt`'s `Application.module(deps)`,
  beside the existing `installSessions(deps.cfg)` on line 29:

```kotlin
install(XForwardedHeaders) { useLastProxy() }
install(RateLimit) {
    register(RateLimitName("login-ip")) {
        rateLimiter(limit = 10, refillPeriod = 60.seconds)
        requestKey { call -> call.request.origin.remoteHost }
    }
}
```

- [ ] **Step 9: Wrap the login route and consult the throttle.** In
  `AuthRoutes.kt`, `authRoutes` takes the throttle
  (`fun Route.authRoutes(accounts: Accounts, throttle: LoginThrottle = LoginThrottle())`),
  and the login route moves inside a `rateLimit(RateLimitName("login-ip")) { ... }`
  block. `/auth/logout` stays outside it. Inside the handler, after
  `call.receive<LoginRequest>()` and **before** `accounts.verify`:

```kotlin
if (!throttle.tryAcquire(req.username)) {
    call.response.headers.append(HttpHeaders.RetryAfter, "60")
    call.respond(HttpStatusCode.TooManyRequests)
    return@post
}
```

  Consulting it before `verify` is what makes the bucket deplete for
  unknown usernames too — move it after and you have built the oracle
  test 4 exists to catch.

- [ ] **Step 10: Run the server suite green.**
  `./gradlew :server:test :sim:test`

- [ ] **Step 11: Commit,** and in the PR body state the chosen limits
  (10/min per IP, 5/min per username) and the `useLastProxy` reasoning, so
  the reviewer checks the XFF decision rather than only the tests.

**Expect `needs-human` on this PR.** It touches an auth surface, which
the protocol's escalation clause covers. That is by design, not a defect.

---

### Task 3: Chunk-seam hunt in the linear-filtering band (#94)

**Files:**
- Investigate: `client/src/chunk.ts`, the far-mode texture build in
  `client/src/map.ts` (`rebuildChunkTexture`, `buildChunkPixels`)
- Modify **only if seams are observed**: whichever of those builds the
  texture
- Screenshots: session scratchpad

**Interfaces:** none — this task exposes no API to other tasks.

Round 2's Task 3 narrowed this. `farTextureScaleMode(scale)`
(`client/src/hexgeo.ts:37`) returns `"nearest"` at or above
`FAR_SHARP_MIN_SCALE` and `"linear"` only below it. Nearest-neighbour
sampling cannot produce a filtering seam, so the entire remaining risk
lives between `MIN_SCALE` and `FAR_SHARP_MIN_SCALE`. Read those two
constants out of `hexgeo.ts` before you start — do not assume values.

- [ ] **Step 1: Bring up the dev stack** per the recipe in Global
  Constraints, and install Playwright in the scratchpad.

- [ ] **Step 2: Screenshot the linear band at chunk boundaries.** At least
  four scales spread across `[MIN_SCALE, FAR_SHARP_MIN_SCALE)`, each with
  the camera placed so a chunk boundary crosses mid-viewport (chunks are
  `CHUNK_SIZE = 64` hexes square — position the camera at a multiple of 64
  to guarantee a boundary is in frame). Capture each at
  `deviceScaleFactor: 1` and `2`: this is a texel-alignment artifact and
  it can appear at one ratio and not the other. Save every PNG to the
  scratchpad with the scale and DPR in the filename.

- [ ] **Step 3: READ every PNG.** Do not skim them, and do not report a
  verdict you have not looked at — the round-1 lesson is that this is
  exactly where green tests miss visible bugs. A seam is a one-pixel line
  of wrong colour tracking the chunk boundary, most visible where two
  chunks meet across a colour change (an owned/unowned edge or a terrain
  change). Markers fade out toward the bottom of this band (round 2 Task
  7), so terrain is unobstructed there.

- [ ] **Step 4a: If NO seams appear** — this is a passing outcome. Post
  the screenshots and the exact scales and DPRs checked as a comment on
  #94, open the PR as a docs-only change recording the finding (or, if
  there is nothing to commit, say so in the issue and close #94 as
  not-needed, noting it in the round's epic). Do not invent a fix for a
  problem you could not reproduce.

- [ ] **Step 4b: If seams DO appear** — implement the 1-texel gutter:
  when building each chunk's texture, duplicate the border texels
  outward so linear sampling at the edge reads a copy of the edge colour
  rather than the neighbouring chunk's or transparent black. Adjust the
  sprite's UVs/size so the gutter is not itself drawn. Then re-run the
  exact same sweep from Step 2 as the proof, and put before/after PNGs
  in the PR body.

- [ ] **Step 5: Client gate and commit.**
  `cd client && npx vitest run && npx tsc --noEmit && npx vite build`

**RESOLVED — no seams observed (2026-08-21).** Step 4a outcome: the hunt
found nothing, so nothing was changed. Recorded here rather than only in
the issue because this has now been carried across three issues
(#84 → #90 → #94) and a future reader landing on this task should not
have to re-run it a fourth time.

Measured on a two-empire world (200x140, seed 42), scales read from the
rendered world width rather than derived from `ZOOM_STEP`, because camera
clamping means the zoom button does not land on the arithmetic values:

| scale (px/hex) | filter | interior seam candidates, DPR 1 | DPR 2 |
|---|---|---|---|
| 6.200 | nearest (control) | 4 rows | 6 rows |
| 4.800 | nearest (control) | 0 | 5 rows |
| 3.000 | nearest (control) | 0 | 5 rows |
| 1.875 | **linear** | 0 | 5 rows |
| 1.175 | **linear** | 0 | 6 rows |
| 0.730 | **linear** | 0 | 5 rows |
| 0.460 | **linear** | 0 | 12 rows |
| 0.320 | **linear** (button floor) | 0 | 6 rows |

Method: a chunk seam is a column of wrong colour tracking a boundary, so
it must show up as a column-to-column colour step inside a contiguous run
of WATER, which is one flat colour spanning all four chunk columns. The
world's own outer edges are excluded — those are a legitimate colour
change and do register (375 and 883 rows), which is what calibrates the
scale of a real full-height artifact.

Two things make this a negative result rather than an inconclusive one:

1. **DPR 1 is exactly zero** at every linear scale.
2. **DPR 2's candidates are the same size at nearest-filter scales as at
   linear ones** (5-6 rows either side of the threshold). Nearest-neighbour
   sampling cannot produce a filtering seam, so an artifact that does not
   change across that boundary is not one. Their x positions also scatter
   instead of sitting at chunk spacing, and they run 5-12 rows where a
   genuine seam would run the world's full height.

Not covered: the zoom button bottoms out at 0.320 px/hex, so the last
0.07 of the range down to `MIN_SCALE` (0.25) is reachable only by
pinch/wheel. At that size a texel is under a third of a pixel, so a
one-texel seam is not resolvable regardless.

---

### Task 4: Near-mode pan rebuild profile (#95)

**Files:**
- Investigate: `client/src/map.ts:472-540` (`rebuildNearMode`) and
  `scheduleNearRebuild` (`map.ts:189-195`)
- Modify **only if the trigger fires**: `client/src/map.ts`
- Timings: session scratchpad

**Interfaces:** none.

In near mode (`Camera.scale >= NEAR_MODE_MIN_SCALE`) every pan frame runs
`rebuildNearMode`, which destroys all children and rebuilds a viewport-
culled `Graphics`. The current cull margin is one hex
(`map.ts:484-487`), so essentially any pan invalidates it.

- [ ] **Step 1: Bring up the dev stack** and install Playwright in the
  scratchpad.

- [ ] **Step 2: Script a sustained pan** at a near-mode scale, viewport
  390×844, under CPU throttling via CDP:
  `client.send('Emulation.setCPUThrottlingRate', { rate: 4 })`. Four times
  slower approximates the mid-range phone the issue is about; measuring on
  an unthrottled dev machine answers a question nobody asked. Drive the
  pan with a mouse drag over several seconds so it is sustained, not a
  flick.

- [ ] **Step 3: Record frame intervals.** Collect `requestAnimationFrame`
  deltas in-page during the pan and pull the array out with
  `page.evaluate`. Report min / median / p95 / max. This needs no
  production-code instrumentation at all.

- [ ] **Step 4: Decide against the trigger.** The trigger is **sustained
  frame intervals above ~16.7 ms with `rebuildNearMode` the dominant
  contributor**. Isolated spikes in the first frames of a pan are not the
  trigger — the issue is about sustained jank. If p95 clears 16.7 ms,
  confirm attribution before acting: wrap `rebuildNearMode` in a
  temporary `performance.measure` in your working tree (do **not** commit
  it) and check it dominates the frame, rather than assuming the obvious
  suspect is guilty.

- [ ] **Step 5a: If the trigger does NOT fire** — passing outcome. Post
  the numbers (throttling rate, viewport, scale, the percentiles) to #95
  and close it as not-needed. Record them precisely enough that a future
  reader can tell whether their situation differs.

- [ ] **Step 5b: If the trigger DOES fire** — implement the margin ring,
  which the spec picks over the issue's other two options as cheapest:
  widen the cull margin at `map.ts:484-487` from 1 hex to a constant
  `NEAR_CULL_MARGIN_HEXES` (start at 6), and cache the built band
  (`colLo/colHi/rowLo/rowHi` plus the `scale` and the data version the
  build used). At the top of `rebuildNearMode`, return early when the new
  viewport still sits inside the cached band **and** scale and data are
  unchanged — so small pans reuse the existing `Graphics` instead of
  rebuilding. The cached band must be invalidated by every existing path
  that calls `scheduleNearRebuild` (chunk data changes, empire colour
  changes, mode transitions), or a stale map is drawn — this is the
  failure mode to be most careful about, because it is invisible in a
  frame-time measurement and shows up as territory that does not update.

- [ ] **Step 6: If you implemented the ring, add a unit test** for the
  band-containment predicate. Extract it as a pure function
  (`viewportInsideBand(camera, screen, scale, band): boolean`) so it is
  testable in Vitest without PixiJS: assert it returns `true` for a small
  pan inside the ring, `false` once the viewport crosses the band edge,
  and `false` when the scale changed. Then re-run the profile from Step 2
  and put before/after percentiles in the PR body.

- [ ] **Step 7: Client gate and commit.**
  `cd client && npx vitest run && npx tsc --noEmit && npx vite build`

---

## Dispositions (coordinator, not implementer tasks)

- **#96 — close as already fixed.** Round 2's Task 4 (commit `6873309`)
  added `MAX_STROKE_SCREEN_PX = 3` (`client/src/map.ts:60`) and routes
  every marker stroke through
  `strokeWidth(world) = Math.min(world, MAX_STROKE_SCREEN_PX * perPx)`
  (`map.ts:590`) — the screen-space cap the issue asked for. Close citing
  that commit.
- **#97 — stays open, assigned to Georg.** Physical-device testing is not
  reachable from Playwright at a mobile viewport. It stays on the backlog
  milestone for the next play session.

## Self-review notes (already applied)

- **Spec coverage:** every spec section maps to a task — §1→Task 1,
  §2→Task 2, §3→Task 3, §4→Task 4, plus the two dispositions above.
- **Task 2's mechanism differs from the spec's phrasing.** The spec says
  "install `RateLimit` … two keys"; the plan splits per-IP (plugin) from
  per-username (`LoginThrottle`) because a plugin `requestKey` cannot read
  the body without `DoubleReceive`. Same two keys, same guarantees; the
  rationale is stated inline in Task 2 so a reviewer can judge it.
- **The XFF `useLastProxy` requirement is new here**, not in the spec —
  it emerged from thinking through how the per-IP key behaves behind
  Railway's proxy. Without it the limit is either global (locks everyone
  out at once) or trivially evadable (client-supplied first entry). Test 5
  in Task 2 exists specifically to pin it.
- **Tasks 3 and 4 can close their issues without changing code.** That is
  intended, and the steps say so explicitly, so an implementer does not
  feel obliged to produce a fix for an unreproduced problem.
