import test from "node:test";
import assert from "node:assert/strict";
import { describeBuild, evaluateTickFreshness, STALL_GRACE_MINUTES } from "../check.mjs";

/**
 * Round-6 Task 485: the stall rule, the one piece of the watchdog with real logic in it.
 * It lives outside the workflow YAML precisely so it can be tested here instead of by
 * waiting three hours for production to go quiet.
 *
 * The rule: the tick must advance whenever more than `tickMinutes + STALL_GRACE_MINUTES`
 * have passed since the current tick first landed. This is the server-side twin of the
 * client's stall banner (#230), and the check that would have caught #226's dead-DB freeze
 * from the outside.
 */

const TICK_MINUTES = 180;
const WINDOW = TICK_MINUTES + STALL_GRACE_MINUTES;
const NOW = new Date("2026-09-07T12:00:00Z");

/** Minutes before NOW, as the ISO string the endpoints hand back. */
const agoIso = (minutes) => new Date(NOW.getTime() - minutes * 60_000).toISOString();

const evaluate = (previous, current, now = NOW) =>
  evaluateTickFreshness({ previous, current, now, tickMinutes: TICK_MINUTES });

test("the first run seeds the state and passes", () => {
  const result = evaluate(null, { tick: 45, lastTickAt: agoIso(10) });

  assert.equal(result.ok, true);
  assert.equal(result.state.tick, 45);
  assert.equal(result.state.firstSeenAt, agoIso(10));
});

test("the seed prefers the server's own tick timestamp over the moment we looked", () => {
  // Seeding with `now` would restart the clock on every cache loss, so a world that froze
  // hours ago would read as fresh for one more window each time the state went missing.
  const result = evaluate(null, { tick: 45, lastTickAt: agoIso(600) });

  assert.equal(result.state.firstSeenAt, agoIso(600));
  // …and the very next run, with the state in hand, calls the stall.
  const next = evaluate(result.state, { tick: 45, lastTickAt: agoIso(630) }, new Date(NOW.getTime() + 30 * 60_000));
  assert.equal(next.ok, false);
});

test("a server with no tick timestamp falls back to the moment we looked", () => {
  const result = evaluate(null, { tick: 45, lastTickAt: null });

  assert.equal(result.ok, true);
  assert.equal(result.state.firstSeenAt, NOW.toISOString());
});

test("the same tick inside the window passes and keeps the original first-seen stamp", () => {
  const firstSeenAt = agoIso(WINDOW - 1);
  const result = evaluate({ tick: 45, firstSeenAt }, { tick: 45, lastTickAt: firstSeenAt });

  assert.equal(result.ok, true);
  assert.equal(result.state.firstSeenAt, firstSeenAt);
});

test("the same tick past the window fails and says how long it has been", () => {
  const firstSeenAt = agoIso(WINDOW + 45);
  const result = evaluate({ tick: 45, firstSeenAt }, { tick: 45, lastTickAt: firstSeenAt });

  assert.equal(result.ok, false);
  assert.equal(result.stalledMinutes, WINDOW + 45);
  assert.match(result.reason, /tick 45/);
  // The state is kept, not re-stamped: re-stamping on a failing run would reset the clock
  // every 30 minutes and the alert would never fire twice for the same freeze.
  assert.equal(result.state.firstSeenAt, firstSeenAt);
});

test("an advanced tick passes and updates the state", () => {
  const result = evaluate(
    { tick: 45, firstSeenAt: agoIso(WINDOW + 45) },
    { tick: 46, lastTickAt: agoIso(5) },
  );

  assert.equal(result.ok, true);
  assert.equal(result.state.tick, 46);
  assert.equal(result.state.firstSeenAt, agoIso(5));
});

test("a tick that went backwards is a reseed, not a stall", () => {
  // Georg reseeds worlds; the watchdog's job is detecting a world that stopped moving, and a
  // world that restarted at tick 0 is emphatically moving. Alerting here would cry wolf on
  // every deliberate reseed.
  const result = evaluate({ tick: 45, firstSeenAt: agoIso(WINDOW + 45) }, { tick: 0, lastTickAt: agoIso(2) });

  assert.equal(result.ok, true);
  assert.equal(result.state.tick, 0);
});

test("exactly at the window boundary is not yet a stall", () => {
  const firstSeenAt = agoIso(WINDOW);
  const result = evaluate({ tick: 45, firstSeenAt }, { tick: 45, lastTickAt: firstSeenAt });

  assert.equal(result.ok, true);
});

// #636: an alert that names a symptom without naming the commit it was seen on leaves whoever
// opens it grepping the served bundle to find out which version that was.
test("the alert names what production is running", () => {
  assert.equal(
    describeBuild({ environment: "production", branch: "production", commit: "6728898abcdef" }),
    "Build: production · production · 6728898"
  );
});

test("it prints whichever fields the server actually knows", () => {
  assert.equal(describeBuild({ environment: "", branch: "", commit: "6728898abcdef" }), "Build: 6728898");
  assert.equal(describeBuild({ environment: "dev", branch: "", commit: "" }), "Build: dev");
});

test("a server that says nothing about its build adds no line at all", () => {
  // Anything older than #636 sends no `build`, and the alert must read exactly as it did before
  // rather than growing an empty bullet.
  assert.equal(describeBuild(null), null);
  assert.equal(describeBuild(undefined), null);
  assert.equal(describeBuild({}), null);
  assert.equal(describeBuild({ environment: "", branch: "", commit: "" }), null);
});
