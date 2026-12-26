# Extra Reality — Post-MVP Hardening Design Spec

Round 3. Source: the Post-MVP polish backlog (#98), carried out of the
Epic 1 holistic review of 2026-08-21. Unlike rounds 1 and 2 — both
driven by play-session feedback and both client-only — this round is
hygiene and hardening. Little of it is visible in play; that is the
point.

## Backlog triage

The backlog milestone held six issues. They are not equally actionable,
and the round is shaped by that:

| Issue | Disposition |
|---|---|
| #92 Promote inline balance constants to `Tuning` | **Task 1** — verified still present |
| #93 Rate-limit `/auth/login` | **Task 2** |
| #94 Chunk-seam gutters | **Task 3** — measure first, fix only if observed |
| #95 Near-mode pan rebuild cost | **Task 4** — profile first, fix only if observed |
| #96 Cap marker stroke widths at high zoom | **Close as already fixed** |
| #97 Real-device spot check | **Stays open, assigned to Georg** |

**#96 is already done.** Round 2's Task 4 (commit `6873309`,
"feat(client): make markers findable at every zoom") introduced
`MAX_STROKE_SCREEN_PX = 3` in `client/src/map.ts:60` and routes every
marker stroke through
`strokeWidth(world) = Math.min(world, MAX_STROKE_SCREEN_PX * perPx)`
(`map.ts:590`) — the screen-space cap #96 asked for, applied to the
capital border, the halo ring, the cross, and the army/garrison
outlines. Close it citing that commit rather than reimplementing it.

**#97 cannot be an agent task.** Touch latency, pinch feel, GPU
behaviour and Safari quirks on physical hardware are not reachable from
Playwright at a mobile viewport. It stays open against the backlog
milestone for Georg's next play session.

**#94 and #95 are conditional by their own terms** — "only act if a
playtest actually observes the hairlines", "profile first — this is a
'when observed' optimization, not speculative work". Round 3 does not
wait for a play session to find out. Each becomes a measure-then-act
task with a stated trigger, and *not finding the problem is a passing
outcome* that closes the issue with evidence attached.

## Decisions

- **No stack.** The four tasks touch disjoint files — `sim/` (Task 1),
  `server/` (Task 2), `client/src/chunk.ts` + far-mode texture path
  (Task 3), `client/src/map.ts` near-mode rebuild path (Task 4). Every
  PR bases on `main`, no "Blocked by" chain, and they merge in any order
  as approvals land. Round 2 stacked because all seven tasks edited the
  same client files; carrying that here would only reintroduce the
  retarget-and-re-review cycle PR #112 needed after its rebase.
- **Rate limiting lives in the app, not in Caddy.** In-repo means the
  existing Testcontainers/`ktor-server-test-host` suite can prove it,
  an agent can implement it and a reviewer can independently verify it.
  Caddy-level config is untestable by the round's agents, and would not
  cover Railway PR previews at all — which, once #114 lands, are exactly
  where reachable accounts with published credentials live.
- **A measurement task's deliverable is the measurement.** Tasks 3 and 4
  are done when the question is answered, whether or not code changes.
  The evidence (screenshots, frame timings) is posted to the issue.

## 1. Promote inline balance constants to `Tuning` (#92)

Two constants sit inline in passes, against the global constraint that
tuning lives only in `Tuning.kt`:

- `sim/src/main/kotlin/er/sim/pass/FrontPass.kt:98` —
  `val deficit = maxOf(1, (enemy - friendly) / 16)`
- `sim/src/main/kotlin/er/sim/pass/IncomePass.kt:57,65` —
  `minOf(strength, maxOf(1, strength / 10))`, for armies and garrisons
  respectively

Add to `Tuning` (`sim/src/main/kotlin/er/sim/Tuning.kt`), following the
existing field style — `Int`, defaulted, one-line comment where the name
does not carry the meaning:

```kotlin
val frontCollapseDeficitDivisor: Int = 16,  // front collapse rate = (enemy - friendly) / divisor
val bankruptcyShrinkDivisor: Int = 10,      // bankrupt upkeep loss = strength / divisor, min 1
```

Both passes read the field instead of the literal. Defaults preserve
today's behaviour exactly, so no existing test changes.

The single garrison/army shrink divisor covers both `IncomePass` call
sites: they use the same literal today and there is no design reason for
them to diverge. One field, two uses.

**Testing.** The new tests must drive a **non-default** `Tuning` through
the pass and assert the behaviour moves — e.g. a world where a front
with a known deficit collapses at a different rate under
`frontCollapseDeficitDivisor = 4` than under the default, and a bankrupt
empire that loses a different amount under `bankruptcyShrinkDivisor = 2`.
A test asserting `Tuning().frontCollapseDeficitDivisor == 16` restates
the source and proves nothing; the issue's own words are "tests should
keep asserting behavior, not the constants themselves".

Gate: `./gradlew :sim:test`.

## 2. Rate-limit `/auth/login` (#93)

`POST /auth/login` (`server/src/main/kotlin/er/server/AuthRoutes.kt:84`)
has no throttling. bcrypt at cost 12 self-throttles a single connection
to roughly ten attempts a second, and the game is invite-only, so this
was acceptable for the MVP — but it is the one unauthenticated,
credential-accepting endpoint in the app.

Add `io.ktor:ktor-server-rate-limit:$ktorVersion` (3.3.3, already the
pinned version in `server/build.gradle.kts`) and install `RateLimit`
with a named registration applied **only** to the login route.
`/auth/logout` and the `gated(...)` routes stay untouched — they are
session-bearing and not a guessing surface.

**Two keys, both required:**

- **Per-IP**, so one address cannot cycle usernames for free.
- **Per-username**, so an attacker spraying one account from many
  addresses is still throttled.

Keying on only one leaves the other attack whole: per-IP alone is beaten
by a botnet against a single account, per-username alone by one host
walking the user list.

**The 401/429 shape constraint.** `Accounts.verify` deliberately
equalises timing between "unknown username" and "wrong password" so the
endpoint is not a username oracle. A limiter can reintroduce exactly
what that defends against: if a username-keyed bucket only depletes for
usernames that exist, then a 429 proves an account exists. The
username-keyed bucket must therefore be consumed on **every** attempt
against that username, existing or not.

**Limits.** 10 attempts per minute per IP, 5 per minute per username,
both sliding. Generous enough that a person mistyping a password several
times is never locked out, tight enough that online guessing is
pointless against bcrypt-cost-12 hashes. Exceeding either returns
`429 Too Many Requests` with a `Retry-After` header.

**Testing** (`ktor-server-test-host`, existing server suite):

1. Attempts under the limit still authenticate normally.
2. The (limit+1)th attempt from one IP returns 429.
3. A different IP is unaffected while the first is throttled — proves
   the key is the IP, not a global counter.
4. Attempts against a **non-existent** username deplete that username's
   bucket and eventually 429 — the oracle guard, and the test most
   likely to be left out.
5. A successful login still works for a username whose *other-IP*
   attackers were throttled, or the limiter is a denial-of-service tool
   against legitimate users.

Gate: `./gradlew :server:test :sim:test`.

## 3. Chunk-seam hunt in the linear-filtering band (#94)

Far-mode chunk sprites can show hairline seams where linear filtering
samples past a chunk texture's edge. Round 2's Task 3 narrowed where
this can happen: `farTextureScaleMode(scale)`
(`client/src/hexgeo.ts:37`) now returns `"nearest"` at or above
`FAR_SHARP_MIN_SCALE` and `"linear"` only below it. Nearest-neighbour
sampling cannot produce the artifact, so the entire remaining risk lives
in the band between `MIN_SCALE` and `FAR_SHARP_MIN_SCALE`.

**Measure.** A Playwright sweep across that band — several scales, the
camera positioned so a chunk boundary crosses mid-viewport, at
device-pixel-ratio 1 and 2 (the artifact is a texel-alignment problem
and can appear at one ratio and not the other). Read the PNGs; a seam is
a one-pixel line of wrong colour tracking the boundary. Note that Task 7
fades markers out toward the bottom of this band, so the terrain is
unobstructed there — convenient for this check.

**Act, conditionally.** If seams appear: give each chunk texture a
1-texel gutter by duplicating its border texels, and re-run the same
sweep as the proof. If they do not: close #94 as not-needed, posting the
screenshots and the scales checked. The issue was written conditionally
and is allowed to end this way.

Gate: the client gate (`npx vitest run`, `npx tsc --noEmit`,
`npx vite build`) — plus the screenshots either way.

## 4. Near-mode pan rebuild profile (#95)

In near mode (`Camera.scale >= NEAR_MODE_MIN_SCALE`), panning rebuilds
the viewport-culled vector hex `Graphics` once per animation frame
through `scheduleNearRebuild` → `rebuildNearMode` (`client/src/map.ts`).
Desktop absorbs this; the issue's concern is a mid-range phone at high
hex counts.

**Measure.** Profile a sustained pan at a near-mode scale, at a mobile
viewport (390x844), under CPU throttling — measurement on an
unthrottled dev machine would answer a question nobody asked. Record the
per-frame cost attributable to `rebuildNearMode` and the frame interval.

**Trigger:** sustained frame times above ~16.7 ms with `rebuildNearMode`
the dominant contributor. Isolated spikes during the first frames of a
pan are not the trigger — the issue is about sustained jank while
panning.

**Act, conditionally.** If it fires, implement the **margin ring**: cull
to a viewport expanded by a ring several hexes wide and rebuild only
when the camera leaves it, so small pans reuse the existing `Graphics`.
Of the three options the issue lists this is the cheapest and the least
invasive — incremental rebuild needs per-hex bookkeeping, and caching
`Graphics` adds a lifetime problem to a class that already destroys and
rebuilds markers. If it does not fire, close #95 with the numbers.

Gate: the client gate, plus the recorded timings.

## Error handling

Task 2 is the only task adding a user-facing failure mode. A throttled
caller gets `429` with `Retry-After`; the client is not changed to
handle it in this round, so the existing login error path shows its
generic failure message. That is acceptable — a rate-limited attacker is
the expected recipient, and a legitimate user hitting 10 attempts a
minute has a different problem. A friendlier client message is a
follow-up, not a blocker.

Tasks 1, 3 and 4 add no new failure modes: Task 1 preserves behaviour at
default tuning, and Tasks 3 and 4 either change a rendering constant or
change nothing.

## Testing

Per task above. Round-level: `main` must stay green on both gates
throughout — `./gradlew :server:test :sim:test` and the client gate —
and because the tasks are unstacked, each PR is verified against `main`
independently rather than against a predecessor's head.

Tasks 3 and 4 are the round's screenshot/measurement surface; there is
no separate visual-polish task this round, because no task changes a
surface a player looks at unless its trigger fires — and if one does,
the fix carries its own before/after evidence.

## Process

Agents follow `docs/superpowers/agent-protocol.md` unchanged: implementer
claims the lowest unblocked `task` issue in the milestone, works TDD,
opens a PR titled `Task N: <title>` with body `Closes #<issue>`; reviewer
posts one verdict comment carrying the head sha and sets labels;
coordinator merges approved-at-head PRs and escalates the rest.

The only deviation is the dropped stack (see Decisions): branches are
named `r3-task-<n>-<slug>` and every one bases on `main`, so the
coordinator's retarget step is a no-op and merge order is free.

Task 2 touches an auth surface, which the protocol's escalation clause
covers — expect `needs-human` on its PR by design, not as a defect.

## Out of scope

Gameplay and balance changes (Task 1 moves constants, it does not
retune them); the Future-directions epics (#2–#11); client handling of
429; anything requiring physical hardware (#97); and the seeded-preview
credential exposure raised by #114, which is tracked on that PR and is
Georg's call.
