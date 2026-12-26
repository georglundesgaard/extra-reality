import { describe, expect, it } from "vitest";
import { countdownLine, TickWatch } from "../src/ui/report";

/** Minutes after an arbitrary epoch, so sequences read as timelines. */
const T0 = new Date("2026-08-27T12:00:00Z").getTime();
const at = (min: number): Date => new Date(T0 + min * 60_000);
const deadline = (min: number): string => new Date(T0 + min * 60_000).toISOString();
const atSec = (sec: number): Date => new Date(T0 + sec * 1000);
const deadlineAt = (sec: number): string => new Date(T0 + sec * 1000).toISOString();

describe("TickWatch (issue #230)", () => {
  it("a normally ticking world stays 'ticking' through deadline slides that follow tick advances", () => {
    const w = new TickWatch();
    const obs = (tick: number, next: string, now: Date) => w.observe(tick, next, now, 5);
    expect(obs(10, deadline(5), at(0)).state).toBe("ticking");
    expect(obs(10, deadline(5), at(4)).state).toBe("ticking"); // same promise, not yet due
    expect(obs(11, deadline(10), at(5)).state).toBe("ticking"); // tick advanced with the slide
  });

  it("one slid deadline without a tick reads as 'late', not 'stalled' — it may be slow, not dead", () => {
    const w = new TickWatch();
    const obs = (tick: number, next: string, now: Date) => w.observe(tick, next, now, 5);
    obs(10, deadline(5), at(0));
    const h = obs(10, deadline(10), at(6)); // deadline passed, promise moved, tick did not
    expect(h).toEqual({ state: "late", lastTick: 10 });
  });

  it("the #226 shape — two-plus slid deadlines, tick frozen — reads as 'stalled'", () => {
    const w = new TickWatch();
    const obs = (tick: number, next: string, now: Date) => w.observe(tick, next, now, 5);
    obs(2352, deadline(5), at(0));
    obs(2352, deadline(10), at(6));
    const h = obs(2352, deadline(15), at(11));
    expect(h.state).toBe("stalled");
    if (h.state === "stalled") {
      expect(h.lastTick).toBe(2352);
      expect(h.sinceMs).toBe(11 * 60_000); // since we first saw this tick
    }
    // Still stalled while it keeps sliding.
    expect(obs(2352, deadline(20), at(16)).state).toBe("stalled");
  });

  it("an unslid expired deadline is not a miss inside the first interval — but the grace is bounded", () => {
    const w = new TickWatch();
    const obs = (tick: number, next: string, now: Date) => w.observe(tick, next, now, 5);
    obs(10, deadline(5), at(0));
    // Two minutes over: the tick may land any moment.
    expect(obs(10, deadline(5), at(7)).state).toBe("ticking");
    // A full interval over with the same frozen promise: no longer a promise anyone should trust.
    expect(obs(10, deadline(5), at(10)).state).toBe("late");
    // Two intervals over: stalled, promise moved or not.
    expect(obs(10, deadline(5), at(15)).state).toBe("stalled");
  });

  it("the CONNECTED stall — meta frozen, so nextTickAt never slides — is still detected", () => {
    // The reviewer's sequence (PR #233): with the socket healthy nothing refetches meta during a
    // stall, so the promise cannot move. The overrun bound is what makes this case visible; the
    // slide rule alone reported 'ticking' at 12:35 of a 12:05 stall.
    const w = new TickWatch();
    const obs = (tick: number, next: string, now: Date) => w.observe(tick, next, now, 5);
    obs(2352, deadline(5), at(0));
    expect(obs(2352, deadline(5), at(6)).state).toBe("ticking"); // 1m over — any moment now
    expect(obs(2352, deadline(5), at(11)).state).toBe("late");   // one interval past the promise
    const h = obs(2352, deadline(5), at(16));                    // two intervals past
    expect(h.state).toBe("stalled");
    if (h.state === "stalled") expect(h.lastTick).toBe(2352);
    // Recovery is the same as ever.
    expect(obs(2353, deadline(20), at(17)).state).toBe("ticking");
  });

  it("the client's own tick-then-refetch sequence never flaps to 'late' (issue #416)", () => {
    // main.ts advances meta.tick straight off the WS event (store.applyTick) but only learns the
    // NEW nextTickAt a getMeta round trip later, so every healthy boundary is observed twice:
    // once as {new tick, expired old promise}, then as {same tick, slid promise}. The second
    // observation is the awaited refresh, not a missed boundary -- counting it made a
    // demonstrably healthy 1-minute world read "Tick is late" for all but the few ms in between.
    const w = new TickWatch();
    const obs = (tick: number, next: string, now: Date) => w.observe(tick, next, now, 1);
    expect(obs(5205, deadlineAt(60), atSec(30)).state).toBe("ticking");
    for (let i = 0; i < 3; i++) {
      const boundary = 60 * (i + 1);
      // WS tick_completed: tick advances, nextTickAt is still the promise it just satisfied.
      expect(obs(5206 + i, deadlineAt(boundary), atSec(boundary + 0.2)).state).toBe("ticking");
      // getMeta resolves a beat later with the slid promise -- NOT a miss.
      expect(obs(5206 + i, deadlineAt(boundary + 60), atSec(boundary + 0.5)).state).toBe("ticking");
      // …and it stays healthy for the rest of the interval, at the pill's own refresh cadence.
      expect(obs(5206 + i, deadlineAt(boundary + 60), atSec(boundary + 30)).state).toBe("ticking");
    }
  });

  it("the grace for that refetch is bounded: a promise that never refreshes still goes late", () => {
    // The forgiveness above is for the round trip, not for silence. If getMeta never answers, the
    // only deadline the client can still justify is the one the tick advance itself implies --
    // one interval from when that tick was seen. Overrunning THAT is a real miss, on the same
    // thresholds as ever, so a world that freezes right after a tick is still caught.
    const w = new TickWatch();
    const obs = (tick: number, next: string, now: Date) => w.observe(tick, next, now, 1);
    obs(5205, deadlineAt(60), atSec(30));
    expect(obs(5206, deadlineAt(60), atSec(60.2)).state).toBe("ticking"); // tick seen at 60.2s
    expect(obs(5206, deadlineAt(60), atSec(105)).state).toBe("ticking");  // inside the implied interval
    expect(obs(5206, deadlineAt(60), atSec(185)).state).toBe("late");     // one interval past it
    expect(obs(5206, deadlineAt(60), atSec(245)).state).toBe("stalled");  // two intervals past it
  });

  it("recovery is immediate: a tick advance returns to 'ticking' and resets the miss count", () => {
    const w = new TickWatch();
    const obs = (tick: number, next: string, now: Date) => w.observe(tick, next, now, 5);
    obs(2352, deadline(5), at(0));
    obs(2352, deadline(10), at(6));
    obs(2352, deadline(15), at(11));
    expect(obs(2353, deadline(20), at(15)).state).toBe("ticking");
    // One later slide is 'late' again, not instantly 'stalled' — the count restarted.
    expect(obs(2353, deadline(25), at(21)).state).toBe("late");
  });
});

describe("countdownLine", () => {
  it("ticking renders the ordinary promise", () => {
    expect(countdownLine({ state: "ticking" }, deadline(5), at(0))).toBe("Next tick: 5m");
  });

  it("late stops promising without crying wolf", () => {
    expect(countdownLine({ state: "late", lastTick: 2352 }, deadline(10), at(6)))
      .toBe("Tick is late — the world may be catching up…");
  });

  it("stalled says so, with the evidence", () => {
    expect(countdownLine({ state: "stalled", lastTick: 2352, sinceMs: 11 * 60_000 }, deadline(15), at(11)))
      .toBe("World paused — still at tick 2352 after 11m");
  });
});

describe("overdueNudge — the liveness trigger (issue #337)", () => {
  const at = (iso: string): Date => new Date(iso);

  it("fires once per overdue episode: past the grace, then never again for the same promise", () => {
    const w = new TickWatch();
    w.observe(16, "2026-08-28T14:00:00Z", at("2026-08-28T13:55:00Z"), 5);

    // Grace is max(60s, 20% of the interval) = 60s here; inside it nothing fires.
    expect(w.overdueNudge(at("2026-08-28T14:00:30Z"), 5)).toBe(false);
    // Past it: exactly one nudge…
    expect(w.overdueNudge(at("2026-08-28T14:01:30Z"), 5)).toBe(true);
    // …and the same episode never re-fires, however long it drags — recovery is already running,
    // and re-closing a freshly reopened socket would be the flap the grace exists to prevent.
    expect(w.overdueNudge(at("2026-08-28T14:10:00Z"), 5)).toBe(false);
  });

  it("a tick arriving within grace means no nudge at all", () => {
    const w = new TickWatch();
    w.observe(16, "2026-08-28T14:00:00Z", at("2026-08-28T13:55:00Z"), 5);
    w.observe(17, "2026-08-28T14:05:00Z", at("2026-08-28T14:00:40Z"), 5);
    expect(w.overdueNudge(at("2026-08-28T14:00:50Z"), 5)).toBe(false);
  });

  it("the grace scales with tickMinutes — 20% of a 180-minute interval is 36 minutes", () => {
    const w = new TickWatch();
    w.observe(2650, "2026-08-28T14:00:00Z", at("2026-08-28T12:00:00Z"), 180);
    expect(w.overdueNudge(at("2026-08-28T14:30:00Z"), 180)).toBe(false); // 30m overdue < 36m grace
    expect(w.overdueNudge(at("2026-08-28T14:37:00Z"), 180)).toBe(true);
  });

  it("a new tick or a slid promise starts a fresh episode", () => {
    const w = new TickWatch();
    w.observe(16, "2026-08-28T14:00:00Z", at("2026-08-28T13:55:00Z"), 5);
    expect(w.overdueNudge(at("2026-08-28T14:02:00Z"), 5)).toBe(true);

    // The reconnect refetched meta and the world HAD ticked: fresh episode, fresh watch.
    w.observe(17, "2026-08-28T14:05:00Z", at("2026-08-28T14:02:30Z"), 5);
    expect(w.overdueNudge(at("2026-08-28T14:03:00Z"), 5)).toBe(false);
    expect(w.overdueNudge(at("2026-08-28T14:07:00Z"), 5)).toBe(true);
  });

  it("a spent promise carried past a tick advance is not an overdue episode (issue #416)", () => {
    // Same root cause as the pill flap: between store.applyTick and getMeta the watch holds the
    // deadline the tick just satisfied. Measuring the grace from THAT would force-close a
    // demonstrably healthy socket 36 minutes into every 180-minute interval.
    const w = new TickWatch();
    w.observe(2650, "2026-08-28T14:00:00Z", at("2026-08-28T12:00:00Z"), 180);
    w.observe(2651, "2026-08-28T14:00:00Z", at("2026-08-28T14:00:00Z"), 180); // tick, stale promise
    expect(w.overdueNudge(at("2026-08-28T14:40:00Z"), 180)).toBe(false);
    // The refresh is still owed, though: past the interval the tick advance implies, kick it.
    expect(w.overdueNudge(at("2026-08-28T17:40:00Z"), 180)).toBe(true);
  });

  it("never fires before the first observation", () => {
    expect(new TickWatch().overdueNudge(at("2026-08-28T14:07:00Z"), 5)).toBe(false);
  });
});
