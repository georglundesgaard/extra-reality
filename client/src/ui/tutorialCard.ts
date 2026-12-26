import { cadencePhrase } from "./cadence";
import { formatCountdown } from "./report";
import type { TutorialState } from "../tutorial";

/** Step texts exactly per the design spec (section 5, "Guided first steps"). The terminal step's message
 *  interpolates N = tickMinutes (the world's tick cadence, from meta), and states the situation
 *  plainly for an empire that owns no armies rather than promising one it does not have (#427) —
 *  a forceless player is sent straight here, so this is the card they actually read. */
/** What the player is trying to do, in the spec's own terms (issue #432). The Legend's "The war"
 *  entry says the same thing at length; this is the one-clause version. */
// Round 7 adds the cities to the objective, in the Legend's own words: two surfaces stating one
// goal must state it the same way, or a player who reads both learns two games.
const OBJECTIVE = "Hold more land than your rivals, and the cities you find — there is no finish line.";

function stepText(step: number, tickMinutes: number, hasArmies: boolean, tickSeen: boolean): string {
  switch (step) {
    case 0:
      // One opening card where there were two (issue #860, Georg's ruling on playtest #856 obs 6).
      // The old card 1 — "Select your army — the round marker with your color" — advanced on the
      // selection it asked for, and step 0 advanced only on Home, which a new player has no reason
      // to press. So the machine ran 0 -> 2 and the card that teaches what an army even looks like
      // was shown to nobody. Both halves are said here instead: the colour that means "yours", and
      // the marker to select. Input-neutral (#433) — no "tap", no "click".
      return "This colored area is your empire. The round marker in your color is your army — select it.";
    case 1:
      return "Choose where it should march. Anywhere on land.";
    case 2:
      return "Confirm sends the order.";
    default:
      // The objective, first, on the last card a new player reads (issue #432). The walkthrough
      // teaches the gestures and stopped there, so a player finished the tutorial still not
      // knowing what they were playing FOR. One clause from the spec's "Winning" paragraph; each
      // variant's own sentence follows verbatim, #427's forceless wording included.
      // Once that tick has landed, the card stops asking for it (issue #594). It stayed
      // byte-identical across a real 3099 -> 3100 boundary with only its countdown reset, which
      // reads as "not yet" about the one thing the card had just promised. The replacement also
      // names the Log — the surface that keeps every tick, which the tutorial never mentions
      // otherwise (#476). The forceless variant says "the world moved" rather than claiming a
      // color spread they did not get, the same distinction #427 drew for the pre-tick text.
      if (tickSeen) {
        return hasArmies
          ? `${OBJECTIVE} That was a tick — your color spread. The Log under ☰ keeps every one.`
          : `${OBJECTIVE} That was a tick — the world moved. The Log under ☰ keeps every one.`;
      }
      // The cadence sentence comes from the shared phrase (issue #713): the Legend says the same
      // thing, and a copy of the wording here is what let the two disagree about "1 minute".
      return hasArmies
        ? `${OBJECTIVE} ${cadencePhrase(tickMinutes)} — your color follows your army ` +
          "like a blanket. Come back after the next tick."
        : `${OBJECTIVE} ${cadencePhrase(tickMinutes)} — you have no armies on the map ` +
          "right now. Come back after the next tick.";
  }
}

const STEP_COUNT = 4;
/** Index of the final step (the "come back after the next tick" one) — see stepText's default case. */
const FINAL_STEP = STEP_COUNT - 1;

/**
 * Renders (or clears, when `t.visible` is false) a slim top-docked card into `el`: the current
 * step's text, `STEP_COUNT` progress dots (the current one marked `.active`), and a ✕ button that
 * calls `onDismiss` (main.ts sets the "er-tutorial-seen" flag and feeds the state machine's
 * "dismissed" event from there — this function has no localStorage/Tutorial dependency of its
 * own).
 *
 * The final step additionally shows a live "Next tick: …" line (reusing ui/report.ts's
 * formatCountdown against `texts.nextTickAt`) so a player who reaches the terminal step doesn't
 * have to dismiss the card just to see the countdown — main.ts re-renders the card periodically
 * (same cadence as the sidebar's own countdown pill) to keep it live while it is showing.
 *
 * Pure re-render: clears `el` and rebuilds every call, same pattern as ui/legend.ts. Callers must
 * keep the card's own box pointer-events "auto" while its wrapper is "none" (styles.css) so it
 * never blocks map input outside its bounds.
 */
export function renderTutorialCard(
  el: HTMLElement,
  t: TutorialState,
  texts: { tickMinutes: number; nextTickAt: string; hasArmies?: boolean },
  onDismiss: () => void
): void {
  el.innerHTML = "";
  if (!t.visible) return;

  const card = document.createElement("div");
  card.className = "tutorial-card";

  const body = document.createElement("div");
  body.className = "tutorial-body";

  const text = document.createElement("p");
  text.className = "tutorial-text";
  text.textContent = stepText(t.step, texts.tickMinutes, texts.hasArmies ?? true, t.tickSeen);
  body.appendChild(text);

  if (t.step === FINAL_STEP) {
    const countdown = document.createElement("p");
    countdown.className = "tutorial-countdown";
    countdown.textContent = `Next tick: ${formatCountdown(texts.nextTickAt, new Date())}`;
    body.appendChild(countdown);
  }

  card.appendChild(body);

  const dots = document.createElement("div");
  dots.className = "tutorial-dots";
  // The dots are one decorative progress indicator, not four focusable things: announce them as
  // a single labelled image ("Step N of 4") rather than letting screen readers hit empty spans.
  dots.setAttribute("role", "img");
  dots.setAttribute("aria-label", `Step ${t.step + 1} of ${STEP_COUNT}`);
  for (let i = 0; i < STEP_COUNT; i++) {
    const dot = document.createElement("span");
    dot.className = i === t.step ? "tutorial-dot active" : "tutorial-dot";
    dots.appendChild(dot);
  }
  card.appendChild(dots);

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "tutorial-close";
  closeBtn.setAttribute("aria-label", "Dismiss tutorial");
  closeBtn.textContent = "✕";
  closeBtn.addEventListener("click", () => onDismiss());
  card.appendChild(closeBtn);

  el.appendChild(card);
}
