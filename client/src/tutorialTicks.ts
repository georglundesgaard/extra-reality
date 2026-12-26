import type { Store } from "./store";
import type { Tutorial } from "./tutorial";

/**
 * Feeds the tutorial the tick its terminal card told the player to wait for (issue #594).
 *
 * The signal is the newest tick that actually RAN — the tick of the store's last real report —
 * not meta.tick. A spawn's checkpoint (issue #935) moves meta.tick so the next real tick is not
 * gapped, but no tick ran: keyed on meta.tick, anyone's spawn made the card say "That was a tick —
 * your color spread" under a countdown saying it had not happened (#939 review). The fold keeps a
 * checkpoint out of lastReport.tick on every path — live (applyTick), startup seed and reconnect
 * refresh (both fold history before seedReport) — and a lone checkpoint on a fresh world carries
 * its flag, so it is skipped too.
 *
 * The one path that no longer flips the card on its own is the 60s poll fallback, which carries
 * meta only: a real tick seen that way lands on the card at reconnect, when the history refresh
 * seeds its report — because meta alone cannot tell a real tick from a checkpoint.
 *
 * Compared with `>` against the meta.tick the session started at, so the startup history seed
 * (a real tick at or below it, possibly below a checkpoint-numbered meta) is not news.
 * Tutorial.handle ignores the event unless the terminal card is showing, so this may fire freely.
 */
export function syncTutorialToTicks(store: Store, tutorial: Tutorial): void {
  let lastSeenTick = store.state.meta?.tick ?? 0;
  store.subscribe(() => {
    const report = store.state.lastReport;
    // A world reset's row (#951) is not a tick that ran either.
    if (report === null || report.checkpoint === true || report.reset !== undefined || report.tick <= lastSeenTick) return;
    lastSeenTick = report.tick;
    tutorial.handle("tick-seen");
  });
}
