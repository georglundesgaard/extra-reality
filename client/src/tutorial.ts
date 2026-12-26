/**
 * Pure state machine for the guided first-steps tutorial (Task 7). Holds no
 * DOM/store references — main.ts feeds it real in-game events (via existing
 * seams: the Home button, store subscription, OrderBuilder callbacks) and
 * re-renders `ui/tutorialCard.ts` off `onChange`.
 *
 * Four steps (0..3), each with a specific in-game event that advances past
 * it (see TRIGGER_STEP) — plus "no-armies", which reports that the army
 * walkthrough is impossible for this empire rather than that a step was
 * completed. Step 3 is terminal until the player dismisses it
 * (step becomes 4 = "done", never shown again this session, and the caller
 * persists localStorage's "er-tutorial-seen" flag so a fresh Tutorial(true)
 * starts there too).
 *
 * Out-of-order play (e.g. a fast player sends an order before ever tapping
 * an army through the tutorial's own prompts — shouldn't happen given the
 * game's flow, but the state machine doesn't assume in-order play) still
 * advances correctly: firing an event whose step is still ahead of the
 * current one jumps straight to just past that step, skipping whatever was
 * in between. Firing an event for a step already passed is a no-op — see
 * handle()'s docstring.
 */
export type TutorialEvent =
  | "army-selected"
  | "path-shown"
  | "orders-sent"
  | "no-armies"
  | "dismissed"
  | "reopened"
  | "tick-seen";

export interface TutorialState {
  step: number; // 0..3, 4 = done/closed
  visible: boolean;
  /** Whether a tick has landed while the terminal card was showing (issue #594). The card tells
   *  the player to come back after the next tick; without this it read byte-identical once that
   *  tick arrived, with only its countdown reset — which says "not yet" about something that
   *  just happened. Lives in the state rather than in main.ts because it has to be cleared on
   *  "reopened", and a rule answered in two places is how the two drift (the #447 lesson). */
  tickSeen: boolean;
  /**
   * The card the player was on when they last dismissed the walkthrough, or null if they never
   * did (issue #938).
   *
   * "?" is what a stuck player presses, and it used to answer by sending them back to "This
   * colored area is your empire" — then asking them to re-perform every earlier trigger to reach
   * the card they were stuck on, which #427's lineage shows is not always possible. So a dismissal
   * mid-walkthrough is remembered and the restart resumes there.
   *
   * Dismissing the TERMINAL card is not being stuck, it is finishing: that reopens at the top,
   * which is what "show me the walkthrough again" means. Persisted by main.ts beside
   * "er-tutorial-seen" and handed back through the constructor, so a closed tab is not a reset.
   */
  dismissedAt: number | null;
}

/** The step index each in-game event advances the tutorial PAST, once reached.
 *  "dismissed"/"reopened" aren't tied to a step; they're handled as control events in handle().
 *
 *  Every entry here is something the PLAYER does. Step 0 also accepted "camera-settled" — a flat
 *  2s post-login timer — until issue #569: the opening card, the one meant to orient a brand-new
 *  player, replaced itself after ~1.2-1.8s with no input at all (playtest #568 obs 1), which made
 *  it the only step gated on a clock. The founding spec did specify "Home press or 2s after the
 *  login camera settles"; the measured behaviour is what that produced, and the issue rules
 *  against it.
 *
 *  What #569 left behind was "home-pressed" as step 0's ONLY trigger, and issue #860 measured the
 *  cost: a new player has no reason to press ⌂ — they are already looking at home — so their
 *  first real action is selecting an army, which was step 1's trigger, and the out-of-order rule
 *  ran 0 -> 2. The card that taught what an army looks like was shown to nobody who did not press
 *  Home first. Georg's ruling merged the two cards, so the opening card now advances on the very
 *  thing it asks for, and Home is a camera action again with no tutorial meaning at all. */
const TRIGGER_STEP: Partial<Record<TutorialEvent, number>> = {
  "army-selected": 0,
  "path-shown": 1,
  "orders-sent": 2,
  // Steps 0..2 are the army walkthrough — find your army and select it, choose a destination,
  // confirm.
  // An empire that owns no armies can satisfy none of them: every marker on screen belongs to
  // someone else, so the card parked with the X as the only way out (#427/#447). Trigger 2
  // puts it past the whole stretch, onto the terminal card, and makes the event a no-op once the
  // tutorial is already there — the same past-step rule every other event follows.
  "no-armies": 2
  // "tick-seen" is deliberately absent: a tick advances no step. It only records that the event
  // the TERMINAL card points at has occurred, so the card can stop asking for it — see handle().
};

/** Index of the tutorial's terminal step (the "come back after the next tick" card) — exported so
 *  callers (e.g. main.ts, deciding when to stop hiding the mobile countdown pill behind the
 *  tutorial card) can key off the same constant rather than a magic 4. */
export const LAST_STEP = 3;
const DONE_STEP = 4;

/**
 * Whether the army walkthrough (steps 0..2) is impossible for this player, so the tutorial should
 * jump to the terminal card.
 *
 * Lives here, beside the state machine, because the arrival path and the `?` restart path are the
 * same question — *which step should this player be on?* — and answering it in two places is how
 * they split (#447). #427 fixed arrival by guarding `step < 1` in main.ts; "reopened" sets step 0,
 * so the rule was guarded out of exactly the state the restart lands in, and the opening card
 * advances only on selecting an army an armless empire does not have. One predicate, both
 * callers.
 *
 * `me` absent means "not loaded yet", NOT "no armies" — the distinction the old
 * `armies.length ?? 0` collapsed. That was unreachable while the `step < 1` guard stood; removing
 * the guard makes it reachable, and reading absence as emptiness would skip a player WITH armies
 * past the whole walkthrough on a slow first load (PR #434's review note).
 */
export function shouldSkipArmyWalkthrough(
  state: TutorialState,
  me: { armies: readonly unknown[] } | null | undefined
): boolean {
  if (!state.visible || state.step >= LAST_STEP) return false;
  if (!me) return false;
  return me.armies.length === 0;
}

export class Tutorial {
  readonly state: TutorialState;
  onChange?: () => void;

  constructor(alreadySeen: boolean, dismissedAt: number | null = null) {
    this.state = alreadySeen
      ? { step: DONE_STEP, visible: false, tickSeen: false, dismissedAt }
      : { step: 0, visible: true, tickSeen: false, dismissedAt };
  }

  /**
   * "dismissed"/"reopened" are unconditional control transitions. Every other event is looked up
   * in TRIGGER_STEP: if the current step is already past that event's trigger, it's a stale/
   * past-step event and ignored; otherwise the tutorial jumps to just past it — a same-step hit
   * advances normally, a still-ahead step (out-of-order play) skips everything in between. Only
   * calls onChange when the state actually changes.
   */
  handle(e: TutorialEvent): void {
    if (e === "dismissed") {
      // Where they were when they closed it (#938) — the whole basis of the restart below.
      this.setState(DONE_STEP, false, false, this.state.step);
      return;
    }
    if (e === "reopened") {
      // Back to the card they left, unless they had reached the end of the walkthrough — see
      // dismissedAt. A remembered terminal card means "finished", and finished restarts at the
      // top. The memory itself survives the reopen; the next dismissal overwrites it.
      const remembered = this.state.dismissedAt;
      const resumeAt = remembered !== null && remembered < LAST_STEP ? remembered : 0;
      this.setState(resumeAt, true, false, remembered);
      return;
    }
    // A tick only means something on the terminal card, which is the only one that asked the
    // player to wait for one. Everywhere else it is mid-instruction noise, and once recorded a
    // second tick changes nothing. NOT a dismissal: #569 had just removed the tutorial's one
    // self-advancing step, and closing on a clock would put that pattern straight back.
    if (e === "tick-seen") {
      if (this.state.visible && this.state.step === LAST_STEP && !this.state.tickSeen) {
        this.setState(this.state.step, this.state.visible, true, this.state.dismissedAt);
      }
      return;
    }

    const trigger = TRIGGER_STEP[e];
    if (trigger === undefined || this.state.step > trigger) return; // unknown or already-past event

    const nextStep = Math.min(trigger + 1, LAST_STEP);
    if (nextStep !== this.state.step) {
      this.setState(nextStep, this.state.visible, this.state.tickSeen, this.state.dismissedAt);
    }
  }

  private setState(step: number, visible: boolean, tickSeen: boolean, dismissedAt: number | null): void {
    this.state.step = step;
    this.state.visible = visible;
    this.state.tickSeen = tickSeen;
    this.state.dismissedAt = dismissedAt;
    this.onChange?.();
  }
}
