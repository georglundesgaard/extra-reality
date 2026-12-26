import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { LAST_STEP, shouldSkipArmyWalkthrough, Tutorial } from "../src/tutorial";

describe("Tutorial", () => {
  it("fresh (never seen) starts visible at step 0", () => {
    const t = new Tutorial(false);
    expect(t.state).toEqual({ step: 0, visible: true, tickSeen: false, dismissedAt: null });
  });

  it("already seen starts hidden past the last card (done)", () => {
    const t = new Tutorial(true);
    expect(t.state).toEqual({ step: LAST_STEP + 1, visible: false, tickSeen: false, dismissedAt: null });
  });

  it("happy path: in-order events advance 0 -> 3, staying visible", () => {
    const t = new Tutorial(false);

    t.handle("army-selected");
    expect(t.state).toEqual({ step: 1, visible: true, tickSeen: false, dismissedAt: null });

    t.handle("path-shown");
    expect(t.state).toEqual({ step: 2, visible: true, tickSeen: false, dismissedAt: null });

    t.handle("orders-sent");
    expect(t.state).toEqual({ step: 3, visible: true, tickSeen: false, dismissedAt: null });
  });

  it("step 0 waits for the player, like every other step (issue #569)", () => {
    // Playtest #568 obs 1: the opening card was on screen for ~1.2-1.8s and then replaced itself
    // with no input at all, because a post-login timer ("camera-settled") satisfied step 0. Every
    // other step waits for something the player DOES; this one now does too.
    const t = new Tutorial(false);
    expect(t.state).toEqual({ step: 0, visible: true, tickSeen: false, dismissedAt: null });

    t.handle("army-selected");
    expect(t.state).toEqual({ step: 1, visible: true, tickSeen: false, dismissedAt: null });
  });

  it("the opening card advances on the thing it asks for, and nothing else (issue #860)", () => {
    // The defect: step 0 advanced on `home-pressed` alone, and a new player has no reason to press
    // ⌂ — they are already looking at home. Their first real action is selecting an army, which
    // was step 1's trigger, so the out-of-order rule ran 0 -> 2 and card 1 ("Select your army —
    // the round marker with your color") was never shown to anyone who did not press Home first.
    // Georg's ruling: merge the two cards, and let the opening one advance on the selection.
    const shown: number[] = [];
    const t = new Tutorial(false);
    t.onChange = () => shown.push(t.state.step);
    expect(t.state.step).toBe(0);

    t.handle("army-selected");
    expect(shown, "the opening card must hand straight over, skipping nothing").toEqual([1]);
    expect(t.state).toEqual({ step: 1, visible: true, tickSeen: false, dismissedAt: null });
  });

  it("out-of-order: orders-sent fired while still on the march card jumps to the terminal one", () => {
    const t = new Tutorial(false);
    t.handle("army-selected"); // step 0 -> 1
    expect(t.state.step).toBe(1);

    t.handle("orders-sent"); // future-step event: jumps to just past its own step (2 -> 3)
    expect(t.state).toEqual({ step: LAST_STEP, visible: true, tickSeen: false, dismissedAt: null });
  });

  it("out-of-order: path-shown fired on the opening card jumps past the march card", () => {
    const t = new Tutorial(false);
    t.handle("path-shown");
    expect(t.state).toEqual({ step: 2, visible: true, tickSeen: false, dismissedAt: null });
  });

  it("past-step events are ignored once their step has already been passed", () => {
    const t = new Tutorial(false);
    t.handle("path-shown"); // jumps 0 -> 2
    expect(t.state.step).toBe(2);

    t.handle("army-selected"); // the opening card's event, already past -> ignored
    expect(t.state).toEqual({ step: 2, visible: true, tickSeen: false, dismissedAt: null });
  });

  it("the terminal card stays put on further game events until dismissed", () => {
    const t = new Tutorial(false);
    t.handle("army-selected");
    t.handle("path-shown");
    t.handle("orders-sent");
    expect(t.state.step).toBe(LAST_STEP);

    t.handle("orders-sent");
    expect(t.state).toEqual({ step: LAST_STEP, visible: true, tickSeen: false, dismissedAt: null });
  });

  it("dismissed hides the tutorial, marks it done, and remembers the card", () => {
    const t = new Tutorial(false);
    t.handle("army-selected");

    t.handle("dismissed");
    expect(t.state).toEqual({ step: LAST_STEP + 1, visible: false, tickSeen: false, dismissedAt: 1 });
  });

  it("game events after dismissed are ignored", () => {
    const t = new Tutorial(false);
    t.handle("dismissed");

    t.handle("army-selected");
    expect(t.state).toEqual({ step: LAST_STEP + 1, visible: false, tickSeen: false, dismissedAt: 0 });
  });

  it("reopened starts at the opening card when the walkthrough was never started", () => {
    const t = new Tutorial(true); // already seen, nothing remembered
    t.handle("reopened");
    expect(t.state).toEqual({ step: 0, visible: true, tickSeen: false, dismissedAt: null });
  });

  it("reopened comes back to the card the player left, not the first one (issue #938)", () => {
    // "?" is what a stuck player presses, and it answered by sending them to "This colored area
    // is your empire" — then asking them to re-perform every earlier trigger to get back to the
    // card they were stuck on. Dismissing at card 1 remembers card 1.
    const t = new Tutorial(false);
    t.handle("army-selected");
    expect(t.state.step).toBe(1);

    t.handle("dismissed");
    expect(t.state).toEqual({ step: LAST_STEP + 1, visible: false, tickSeen: false, dismissedAt: 1 });

    t.handle("reopened");
    expect(t.state).toEqual({ step: 1, visible: true, tickSeen: false, dismissedAt: 1 });
  });

  it("reopened starts over once the walkthrough has been completed (issue #938)", () => {
    // The terminal card is the end of it. Someone who dismissed THAT one has finished, and "?"
    // is them asking to see the walkthrough again — from the top.
    const t = new Tutorial(false);
    t.handle("orders-sent");
    expect(t.state.step).toBe(LAST_STEP);

    t.handle("dismissed");
    t.handle("reopened");
    expect(t.state.step).toBe(0);
  });

  it("remembers across a reload, the way the seen flag does (issue #938)", () => {
    // main.ts persists it beside "er-tutorial-seen"; the machine takes it back through the
    // constructor, so a player who closed the tab mid-walkthrough is not sent to the start.
    const t = new Tutorial(true, 2);
    expect(t.state).toEqual({ step: LAST_STEP + 1, visible: false, tickSeen: false, dismissedAt: 2 });

    t.handle("reopened");
    expect(t.state.step).toBe(2);
  });

  it("calls onChange whenever handle() changes the state", () => {
    const t = new Tutorial(false);
    let calls = 0;
    t.onChange = () => {
      calls++;
    };

    t.handle("army-selected");
    expect(calls).toBe(1);

    t.handle("army-selected"); // already past the opening card -> ignored, no change
    expect(calls).toBe(1);

    t.handle("dismissed");
    expect(calls).toBe(2);
  });

  it("no-armies skips the impossible army walkthrough and lands on the terminal step", () => {
    const t = new Tutorial(false);
    expect(t.state.step).toBe(0); // the opening card asks for a selection this empire cannot make

    // An empire that owns no armies can never satisfy the walkthrough (#427): there is no own
    // marker to tap, so the card parked on that instruction with the X as the only way out.
    t.handle("no-armies");
    expect(t.state).toEqual({ step: LAST_STEP, visible: true, tickSeen: false, dismissedAt: null });
  });

  it("no-armies fired on the terminal step changes nothing", () => {
    const t = new Tutorial(false);
    t.handle("orders-sent");
    expect(t.state.step).toBe(LAST_STEP);

    let changes = 0;
    t.onChange = () => { changes++; };
    t.handle("no-armies");
    expect(t.state).toEqual({ step: LAST_STEP, visible: true, tickSeen: false, dismissedAt: null });
    expect(changes).toBe(0);
  });

  it("no-armies after a reopen skips again rather than re-parking", () => {
    const t = new Tutorial(false);
    t.handle("no-armies");
    expect(t.state.step).toBe(LAST_STEP);

    t.handle("reopened"); // the "?" button restarts at the opening card
    expect(t.state).toEqual({ step: 0, visible: true, tickSeen: false, dismissedAt: null });
    t.handle("no-armies");
    expect(t.state).toEqual({ step: LAST_STEP, visible: true, tickSeen: false, dismissedAt: null });
  });
});

describe("shouldSkipArmyWalkthrough — one answer for arrival and restart (issue #447)", () => {
  const armies = (n: number) => ({ armies: Array.from({ length: n }, (_, i) => i) });
  const at = (step: number, visible = true) => ({ step, visible, tickSeen: false, dismissedAt: null });

  it("skips at step 0, which is exactly where the ? restart lands", () => {
    // The bug: syncArmyless guarded on `step < 1`, and "reopened" sets step 0 — so the armless
    // rule was guarded out of precisely the state the restart path produces. Step 0 then advances
    // only on tapping an army, which this player cannot do, so it became permanent.
    expect(shouldSkipArmyWalkthrough(at(0), armies(0))).toBe(true);
  });

  it("still skips across the whole army walkthrough", () => {
    for (const step of [0, 1, 2]) {
      expect(shouldSkipArmyWalkthrough(at(step), armies(0)), `step ${step}`).toBe(true);
    }
  });

  it("never fires for a player who has armies — the whole flow is byte-identical", () => {
    // Requirement 4: the control transcript in #447 is the spec. This rule must be invisible to
    // anyone who owns an army, on arrival and on restart alike.
    for (const step of [0, 1, 2, LAST_STEP]) {
      expect(shouldSkipArmyWalkthrough(at(step), armies(1)), `step ${step}`).toBe(false);
    }
  });

  it("does not fire on absent meta — the #434 review note, now reachable", () => {
    // syncArmyless read `meta?.me?.armies.length ?? 0`, treating "not loaded yet" as "no armies".
    // The step < 1 guard made that unreachable; removing the guard makes it reachable, and a
    // player WITH armies would be skipped past the walkthrough on a slow first load.
    expect(shouldSkipArmyWalkthrough(at(0), null)).toBe(false);
    expect(shouldSkipArmyWalkthrough(at(0), undefined)).toBe(false);
    expect(shouldSkipArmyWalkthrough(at(1), null)).toBe(false);
  });

  it("does nothing once the terminal card is reached, or while hidden", () => {
    expect(shouldSkipArmyWalkthrough(at(LAST_STEP), armies(0))).toBe(false);
    expect(shouldSkipArmyWalkthrough(at(LAST_STEP + 1, false), armies(0))).toBe(false);
    expect(shouldSkipArmyWalkthrough(at(0, false), armies(0))).toBe(false);
  });

  it("drives a real restart to the terminal card without any intervening event", () => {
    // The end-to-end shape of the defect, played through the state machine: reopen, then let the
    // rule run exactly as main.ts's subscriber does — no home-pressed, because nothing fires one.
    const t = new Tutorial(false);
    if (shouldSkipArmyWalkthrough(t.state, armies(0))) t.handle("no-armies");
    expect(t.state.step).toBe(LAST_STEP);

    t.handle("reopened");
    expect(t.state).toEqual({ step: 0, visible: true, tickSeen: false, dismissedAt: null });
    if (shouldSkipArmyWalkthrough(t.state, armies(0))) t.handle("no-armies");
    expect(t.state).toEqual({ step: LAST_STEP, visible: true, tickSeen: false, dismissedAt: null });
  });
});

describe("the terminal card registers the tick it told the player to wait for (issue #594)", () => {
  // The card says "Come back after the next tick", and the tick came and went with the card
  // byte-identical — only its countdown reset, which reads as "it hasn't happened yet" (playtest
  // #591's follow-up, sampled across a real 3099 -> 3100 boundary).
  it("tick-seen on the terminal step is recorded and announces the change", () => {
    const t = new Tutorial(false);
    t.handle("orders-sent");
    expect(t.state).toEqual({ step: LAST_STEP, visible: true, tickSeen: false, dismissedAt: null });

    let changes = 0;
    t.onChange = () => { changes++; };
    t.handle("tick-seen");

    expect(t.state).toEqual({ step: LAST_STEP, visible: true, tickSeen: true, dismissedAt: null });
    expect(changes).toBe(1);
  });

  // The card is not dismissed: #569 had just removed the tutorial's one self-advancing step, and
  // closing itself on a clock would put that pattern straight back. The player still leaves via ✕.
  it("does not dismiss the tutorial", () => {
    const t = new Tutorial(false);
    t.handle("orders-sent");
    t.handle("tick-seen");

    expect(t.state.visible).toBe(true);
    expect(t.state.step).toBe(LAST_STEP);
  });

  it("a second tick changes nothing — the acknowledgment is already standing", () => {
    const t = new Tutorial(false);
    t.handle("orders-sent");
    t.handle("tick-seen");

    let changes = 0;
    t.onChange = () => { changes++; };
    t.handle("tick-seen");

    expect(t.state).toEqual({ step: LAST_STEP, visible: true, tickSeen: true, dismissedAt: null });
    expect(changes).toBe(0);
  });

  // A tick during the walkthrough is not the one the card asked the player to wait for — that
  // sentence is only on the terminal card, and every earlier step is mid-instruction.
  it("a tick before the terminal step is ignored", () => {
    const t = new Tutorial(false);
    t.handle("army-selected"); // #569 removed the timer that used to stand in for this
    expect(t.state.step).toBe(1);

    let changes = 0;
    t.onChange = () => { changes++; };
    t.handle("tick-seen");

    expect(t.state).toEqual({ step: 1, visible: true, tickSeen: false, dismissedAt: null });
    expect(changes).toBe(0);
  });

  it("a tick with the tutorial closed is ignored", () => {
    const t = new Tutorial(true);
    expect(t.state).toEqual({ step: LAST_STEP + 1, visible: false, tickSeen: false, dismissedAt: null });

    let changes = 0;
    t.onChange = () => { changes++; };
    t.handle("tick-seen");

    expect(t.state).toEqual({ step: LAST_STEP + 1, visible: false, tickSeen: false, dismissedAt: null });
    expect(changes).toBe(0);
  });

  // "?" restarts the whole tutorial, so the acknowledgment has to go with it — otherwise the
  // re-run's terminal card opens already claiming a tick this run never saw. The reset lives here
  // beside the rule that sets it, for the reason #447 records: two homes is how they drift.
  it("reopening clears the acknowledgment", () => {
    const t = new Tutorial(false);
    t.handle("orders-sent");
    t.handle("tick-seen");
    expect(t.state.tickSeen).toBe(true);

    t.handle("reopened");

    expect(t.state).toEqual({ step: 0, visible: true, tickSeen: false, dismissedAt: null });
  });
});

describe("one opening card, reached the way players actually arrive (issue #860)", () => {
  const MAIN = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../src/main.ts"), "utf8");
  const TUTORIAL = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../src/tutorial.ts"), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/.*$/gm, "");

  it("has four cards, not five", () => {
    // Cards 0 and 1 said one thing between them — "this is your empire" and "that marker is your
    // army" — and the second was unreachable. LAST_STEP is what every other surface keys off
    // (main.ts hides the countdown pill below it; tutorialCard draws a dot per step).
    expect(LAST_STEP).toBe(3);
  });

  it("no longer has a Home event at all, in the machine or in its caller", () => {
    // Home is a camera action again. Leaving the event in place would leave the trap it caused:
    // a card that advances on something a new player has no reason to do.
    expect(TUTORIAL).not.toContain("home-pressed");
    expect(MAIN).not.toContain("home-pressed");
  });

  it("hears a selection from the store, so the drawer and the map teach the same sequence", () => {
    // #856 obs 6 was filed against the drawer, and the reproduction showed the drawer had nothing
    // to do with it: both paths call store.select, and ONE subscriber turns that into the event.
    // A per-path call site is how the two would drift apart again, so this pins the single seam.
    const fires = MAIN.match(/tutorial\.handle\("army-selected"\)/g) ?? [];
    expect(fires, "army-selected should be fired from exactly one place").toHaveLength(1);
    const subscriber = MAIN.slice(MAIN.indexOf("store.subscribe(() => {"));
    expect(
      subscriber.slice(0, subscriber.indexOf("\n  });")),
      "the selection event should come from the store subscription, not from a tap handler"
    ).toContain('tutorial.handle("army-selected")');
  });
});

describe("the remembered card survives a reload (issue #938)", () => {
  const MAIN = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../src/main.ts"), "utf8");

  it("is written beside the seen flag, by the same dismissal", () => {
    expect(MAIN).toContain("er-tutorial-dismissed-at");
    const dismissal = MAIN.slice(MAIN.indexOf('localStorage.setItem(TUTORIAL_SEEN_KEY, "1")'));
    const upToEvent = dismissal.slice(0, dismissal.indexOf('tutorial.handle("dismissed")'));
    // BEFORE the event, which is the whole subtlety: handle("dismissed") moves the step off the
    // card being dismissed, so a write after it would remember "done" for everyone.
    expect(
      upToEvent,
      "the card must be recorded before the dismissal moves the step"
    ).toContain("TUTORIAL_DISMISSED_AT_KEY");
  });

  it("is read back into the machine at construction", () => {
    expect(MAIN).toMatch(/new Tutorial\([\s\S]{0,120}?rememberedCard\(\)\)/);
  });
});

describe("no clock advances the tutorial (issue #569)", () => {
  // The defect was not in the state machine's shape but in what fed it: main.ts armed a 2s
  // post-login timer that satisfied step 0 on its own. A behavioural test cannot see that — both
  // triggers left the machine at step 1 — so this pins the wiring, the same way
  // toolbarHint.test.ts pins a stylesheet rule it cannot measure.
  const MAIN = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../src/main.ts"), "utf8");

  it("main.ts never hands the tutorial an event from a timer", () => {
    expect(MAIN).not.toMatch(/setTimeout\([\s\S]{0,120}?tutorial\.handle/);
  });

  it("and the state machine has no clock-driven event left to hand it", () => {
    // A compile-time fact made checkable: "camera-settled" is gone from the union and the trigger
    // table, so no caller can reintroduce the timer without also reintroducing the event.
    //
    // Comments are stripped first (the no-hardcoded-costs guard's technique): the removal is
    // explained in prose right there, and a guard that forbade naming what it removed would
    // forbid the explanation with it.
    const code = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../src/tutorial.ts"), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\/\/.*$/gm, "");
    expect(code).not.toContain("camera-settled");
  });
});
