/**
 * The one sentence two surfaces both say: how often the world moves.
 *
 * The Legend and the tutorial card each state the tick cadence, and tutorialCard's own comment
 * says why that is dangerous — "two surfaces stating one goal must state it the same way, or a
 * player who reads both learns two games". They still drifted: the Legend branched on the
 * singular and the tutorial did not, so at a one-minute cadence one read "every 1 minute" and the
 * other "every 1 minutes" (issue #713, playtest #712 obs 1).
 *
 * It survived because neither live cadence can reach it — dev runs at 5 minutes and production at
 * 180 — so no screenshot could ever have shown it. A shared phrase is what makes the next such
 * divergence impossible rather than merely unlikely: there is one place to change.
 */
export function cadencePhrase(tickMinutes: number): string {
  return `The world moves every ${tickMinutes} ${tickMinutes === 1 ? "minute" : "minutes"}`;
}
