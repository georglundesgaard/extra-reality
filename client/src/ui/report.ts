import type { Meta, TickEvent } from "../net";
import { foldCheckpoint, foldCheckpoints } from "../net";
import { tickStory } from "./story";
import type { AppState } from "../store";
import type { Store } from "../store";

/**
 * How many tick entries the Log keeps — matched to what the server actually retains and sends
 * (`WorldRepo.TICK_HISTORY_LIMIT`, 200).
 *
 * It was 20, from the original live-feed commit, before any server-side history existed. #280
 * then shipped `GET /world/report/history` and [ReportLog.merge] in full — and merge's own
 * `.slice()` threw 180 of the 200 records away after downloading and parsing all of them, so a
 * player back from an evening away could read the last ~100 minutes of a 16-hour window and
 * could not reach the rest (issue #577, playtest #576). The server half of #279 landed; this is
 * the client half catching up.
 *
 * The coupling is a constant on each side rather than a number on the wire, so it is stated in
 * a test as well as here — neither side should silently outgrow the other.
 */
export const MAX_LOG_ENTRIES = 200;

/**
 * The wire shape of one empire's slice of a tick report (see server's
 * `EmpireReportDto` in TickScheduler.kt). `TickEvent.perEmpire` is typed as
 * `Record<string, unknown>` on the wire, so this is validated defensively
 * with `isEmpireReportEntry` rather than trusted via a blind cast.
 */
export interface EmpireReportEntry {
  income: number;
  upkeep: number;
  hexesGained: number;
  hexesLost: number;
  notes: string[];
}

function isEmpireReportEntry(v: unknown): v is EmpireReportEntry {
  if (typeof v !== "object" || v === null) return false;
  const o = v as Record<string, unknown>;
  return (
    typeof o.income === "number" &&
    typeof o.upkeep === "number" &&
    typeof o.hexesGained === "number" &&
    typeof o.hexesLost === "number" &&
    Array.isArray(o.notes) &&
    o.notes.every((n) => typeof n === "string")
  );
}

/** Reads `e.perEmpire[empireId]`, validated, or null if absent/malformed/empireId unknown. */
export function readEmpireReport(e: TickEvent | null, empireId: number | undefined): EmpireReportEntry | null {
  if (e === null || empireId === undefined) return null;
  const raw = e.perEmpire[String(empireId)];
  return isEmpireReportEntry(raw) ? raw : null;
}

/**
 * "Tick 13: +120 / −30 hexes, income 15, upkeep 5", or null if `myEmpireId` has no entry in
 * `e.perEmpire`. Appends " — tag1; tag2" when the tick's report carries notes for my empire —
 * each note as a plain tag ([noteTag], issue #994: "your recruit order failed", never the sim's
 * raw "recruit: capital not owned") — without which per-tick order-rejection and bankruptcy
 * feedback was silently dropped even though the server sent it.
 */
export function formatTickSummary(e: TickEvent, myEmpireId: number, age: string | null = null): string | null {
  const report = readEmpireReport(e, myEmpireId);
  if (report === null) return null;
  // The age rides beside the NUMBER, because it is that number it dates. The number stays: it is
  // the identity the story ("Tick 12.") and the server's stored reports both speak, and the time
  // is an anchor next to it rather than a replacement (issue #719).
  const when = age === null ? "" : ` (${age})`;
  const base = `Tick ${e.tick}${when}: +${report.hexesGained} / −${report.hexesLost} hexes, income ${report.income}, upkeep ${report.upkeep}`;
  // Notes that have prose of their own are dropped here rather than echoed: the row's mark and
  // the story both say what a respawn was, and "— respawn" beside them would tell one thing twice,
  // once badly (#365, #680). Every other note becomes a short plain tag (issue #994) — never the
  // sim's raw developer string — each tag once.
  const tags = [...new Set(report.notes.filter((n) => !TOLD_NOTES.has(n)).map(noteTag))];
  return tags.length > 0 ? `${base} — ${tags.join("; ")}` : base;
}

/** Notes the Log and the story render as sentences, so the raw string must not also appear. */
const TOLD_NOTES = new Set(["respawn", "spawn"]);

/**
 * The order kind behind TickPipeline's `<prefix>: <reason>` rejection notes, in the story's own
 * noun — its sentence is "Your <noun> order failed: …" (REJECTION_PROSE), so the row's tag is that
 * sentence's opening, one wording for one fact (#537).
 */
const REJECTED_ORDER_NOUN: Record<string, string> = {
  recruit: "recruit",
  reinforce: "reinforce",
  "build garrison": "garrison",
  move: "move",
  "disband army": "disband",
  "disband garrison": "disband"
};

/**
 * A note as the Log row's tag (issue #994, playtest #989): "recruit: capital not owned" is the
 * sim's developer string, and the row ended with it beside plain tags like "— battle". A known
 * rejection note becomes "your <noun> order failed"; the bankruptcy note says so in words; and a
 * note this client does not know falls back to a neutral phrase — never shown raw.
 */
function noteTag(note: string): string {
  const prefix = note.includes(": ") ? note.slice(0, note.indexOf(": ")) : null;
  const noun = prefix === null ? undefined : REJECTED_ORDER_NOUN[prefix];
  if (noun !== undefined) return `your ${noun} order failed`;
  if (note === "forces underpaid") return "your forces went underpaid";
  return "an order was refused";
}

/**
 * What a tick held that a 200-row scan should be able to find — "battle", "kill", "eliminated",
 * or null for an ordinary movement/economy tick (issue #583).
 *
 * #577 widened the Log to all 200 entries the server sends, and playtest #582 found every one of
 * them shaped the same: only the NEWEST tick is narrated, so the tick that ended the war rendered
 * smaller than a quiet tick where one army walked. The events were already in hand — that window
 * carried 140 battles, 18 kills and 5 eliminations — and this renderer read only territory and
 * economy.
 *
 * Named in the row rather than only marked with a class, because the report's own repro was a
 * text search across all 200 rows for "eliminat"/"battle"/"captur" that found nothing. A class
 * alone leaves that search empty; a word makes the row findable as well as visible.
 *
 * Strictly a MARK, not narration: one word, in event-severity order, after the numbers the row
 * already carried. Narrating every tick is the larger version this deliberately is not — the
 * renderer's own comment warns that a scrolling wall of prose buries what it exists to surface.
 */
export function notableMark(e: TickEvent, empireId: number | undefined): string | null {
  if (empireId === undefined) return null;
  const raw = e.perEmpire[String(empireId)] as Record<string, unknown> | undefined;
  const events: unknown[] = Array.isArray(raw?.events) ? raw.events : [];
  const has = (type: string): boolean =>
    events.some((x) => typeof x === "object" && x !== null && (x as Record<string, unknown>).type === type);
  // The reader's OWN fall, which reaches them as a note rather than as an event: the elimination
  // event names an empire id this account no longer has (#680). Checked first — on the tick you
  // lost everything, that is the news, not whatever else the tick also contained.
  const notes: unknown[] = Array.isArray(raw?.notes) ? (raw!.notes as unknown[]) : [];
  if (notes.includes("respawn")) return "your empire fell — you have started again";
  if (has("empire_eliminated")) return "an empire was eliminated";
  // A city changing hands, when it was THIS reader's (issue #693). Above a destroyed force because
  // cities are what the scoreboard counts and what the Legend sends a player out for — and the
  // repro was a scan of 200 rows for any mention of a city finding nothing on the tick one was
  // taken.
  //
  // Scoped to captures the reader was part of, unlike the story sentence beside it: the event is
  // global news and every empire's report carries it, so marking on the bare type would put a mark
  // on every row where any two empires anywhere swapped a city — which is how a mark stops meaning
  // anything, the rule #583 set for itself.
  if (
    events.some((x) => {
      if (typeof x !== "object" || x === null) return false;
      const o = x as Record<string, unknown>;
      return o.type === "city_captured" && (o.toEmpireId === empireId || o.fromEmpireId === empireId);
    })
  ) {
    return "a city changed hands";
  }
  if (has("force_destroyed")) return "a force was destroyed";
  if (has("battle")) return "battle";
  return null;
}

/**
 * Ring buffer of the last MAX_LOG_ENTRIES tick events, newest first. main.ts
 * feeds this from net.ts's onTick handler as events arrive; it deliberately
 * stores the raw TickEvent (not a preformatted string) because "which
 * empire is mine" can only be resolved from the *current* AppState at
 * render time, not from the event itself when it's pushed.
 */
/**
 * What a world reset's divider row says (issue #951) — the one place these words live, so the Log
 * and anything else that mentions a reset tell it the same way (#537). It also explains the
 * treasury: every empire started over, so the drop needs no sentence of its own.
 */
export function resetSentence(kind: "regenerate" | "restart"): string {
  return kind === "regenerate"
    ? "The world was regenerated: a new map, and every empire started over."
    : "The world was restarted: same map, every empire started over.";
}

export class ReportLog {
  private readonly items: TickEvent[] = [];

  push(e: TickEvent): void {
    // A checkpoint (issue #935) is not a row of its own — a row of zeros between two real ticks —
    // but news added to the newest one, the same fold the story's report gets in Store.applyTick.
    if (e.checkpoint === true && this.items.length > 0 && this.items[0].reset === undefined) {
      this.items[0] = foldCheckpoint(this.items[0], e);
      return;
    }
    this.items.unshift(e);
    if (this.items.length > MAX_LOG_ENTRIES) {
      this.items.length = MAX_LOG_ENTRIES;
    }
  }

  /**
   * Folds a seeded history (issue #279) into whatever live ticks are already logged: union by
   * tick number with the LIVE entry winning, newest first, capped at MAX_LOG_ENTRIES. Live wins for
   * the same reason seedReport's guard exists (#177) — the WS event is at least as fresh as any
   * stored copy of the same tick, and a slower seed must never clobber or duplicate it.
   */
  merge(events: TickEvent[]): void {
    const byTick = new Map<number, TickEvent>();
    for (const e of [...foldCheckpoints(events), ...this.items]) byTick.set(e.tick, e); // later write wins → live wins
    const merged = [...byTick.values()].sort((a, b) => b.tick - a.tick).slice(0, MAX_LOG_ENTRIES);
    this.items.splice(0, this.items.length, ...merged);
  }

  entries(): TickEvent[] {
    return [...this.items];
  }
}

/**
 * Seeds a session that began after the tick with the server's newest stored report: `lastReport`,
 * which the story reads, AND the same event into the `log` the detail list reads. Returns whether
 * the seed took — false when a live WS event already recorded this tick or a newer one, in which
 * case nothing is written anywhere.
 *
 * The PAIRING is why this is a function rather than two lines at the call site. Seed only
 * `lastReport` and renderReport puts "No reports yet" directly underneath the very story that
 * disproves it; push only to the log and the story never appears at all. Keeping both halves here,
 * where a test can drive them, is what stops a later reader deleting one and watching every test
 * stay green (#177 review).
 */
export function seedReportInto(store: Store, log: ReportLog, e: TickEvent): boolean {
  if (!store.seedReport(e)) return false;
  log.push(e);
  return true;
}

/**
 * The multi-tick successor of [seedReportInto] (issue #279): seeds the newest report into the
 * story via the same #177-guarded [Store.seedReport], and folds the WHOLE history into the log
 * the detail list reads. The two halves diverge deliberately when a live WS event won the race:
 * the story keeps the live tick (the guard refuses the seed), while the log still gains every
 * OLDER seeded tick below it — a player back from an evening away gets the missed history even
 * though the current tick arrived live. Returns whether anything was seeded at all.
 */
export function seedReportHistoryInto(store: Store, log: ReportLog, events: TickEvent[]): boolean {
  if (events.length === 0) return false;
  // Folded first (issue #935): a checkpoint's zeros must not become the story's report.
  const newest = foldCheckpoints(events)[0];
  store.seedReport(newest);
  log.merge(events);
  return true;
}

/**
 * Folds a freshly fetched history back into an ALREADY-SEEDED log (issue #775, playtest #771).
 *
 * The Log skipped ticks that definitely happened — three holes across a 200-tick span, while the
 * server's rows for that span were contiguous. No backlog replays over the WS, and
 * [seedReportHistoryInto] ran once, at startup: so every tick that landed while the socket was
 * down was missing from that session's Log permanently, however long the player stayed logged in.
 * main.ts's onReconnect already refetches meta and every loaded chunk for exactly this reason
 * ("any ticks that landed while disconnected never arrive after the fact"); the Log was the
 * surface it forgot.
 *
 * Deliberately NOT [seedReportHistoryInto]: that one also writes the newest report into the story
 * via the #177-guarded seedReport, which is right at startup and wrong here — the story belongs to
 * the newest tick this session has actually seen, and a reconnect that fills older holes must not
 * rewrite it. This is the log half alone, and [ReportLog.merge] is union-by-tick with the LIVE
 * entry winning, which is what makes calling it on every reconnect safe.
 */
export function refreshReportHistory(store: Store, log: ReportLog, events: TickEvent[]): void {
  if (events.length === 0) return;
  const newest = foldCheckpoints(events)[0];
  // The story still catches up when this session has never seen a NEWER tick — a player who was
  // away for the whole drop should not be left reading a stale story under a filled log.
  store.seedReport(newest);
  log.merge(events);
}

/** A `.tick-story` block of one paragraph per sentence — the Log's one prose renderer. */
function storyBlock(paragraphs: string[], extraClass = ""): HTMLDivElement {
  const story = document.createElement("div");
  story.className = extraClass === "" ? "tick-story" : `tick-story ${extraClass}`;
  for (const paragraph of paragraphs) {
    const p = document.createElement("p");
    p.className = "tick-story-line";
    p.textContent = paragraph;
    story.appendChild(p);
  }
  return story;
}

/**
 * Pure DOM-from-state: clears `el` and rebuilds the feed from `log`'s entries against the current
 * AppState.
 *
 * `expanded` holds the ticks the player has opened out of the list (issue #684) and is OWNED BY
 * THE CALLER, deliberately: this function clears `el` on every call and the drawer re-renders its
 * open tab on every store change — a tick landing, a chunk arriving, an order queued — so
 * expansion kept in the DOM would close under a player mid-sentence. It is a plain mutable Set
 * rather than a callback pair because the toggle's whole job is to flip one number and re-render;
 * a required parameter rather than an optional one because a caller that forgets it would ship a
 * Log where nothing opens and every test here would still be green (#184).
 */
export function renderReport(
  el: HTMLElement,
  log: ReportLog,
  s: AppState,
  expanded: Set<number>,
  now: Date = new Date()
): void {
  el.innerHTML = "";

  const myEmpireId = s.meta?.me?.empireId;

  // The tick before `tick`, when the log still holds it: the story reads it only to notice a fight
  // that ended because contact broke (#504). entries() is newest-first, so the first older tick is
  // the immediately preceding one the client actually has.
  const before = (tick: number): TickEvent | null => log.entries().find((x) => x.tick < tick) ?? null;

  // The story LEADS; the structured list below stays as the detail view. Only the latest tick is
  // narrated HERE — a scrolling wall of prose would bury the very thing it exists to surface, so
  // the rest of the ticks are narrated on request, in place, from the rows below.
  let storyRendered = false;
  // No story of a world reset's row (#951): nothing ran in it, and its divider below says what
  // happened. A story of its empty report would read as a quiet tick.
  if (s.lastReport !== null && s.lastReport.reset === undefined && s.meta) {
    storyRendered = true;
    el.appendChild(storyBlock(tickStory(s.lastReport, s, before(s.lastReport.tick))));
  }
  const narratedTick = storyRendered ? s.lastReport!.tick : null;
  const list = document.createElement("ul");
  list.className = "report-list";

  if (myEmpireId !== undefined) {
    for (const e of log.entries()) {
      // A world reset is a divider, not a tick (#951): the replaced world's rows are gone from the
      // history below it, and this line says why the map and the treasury changed.
      if (e.reset !== undefined) {
        const li = document.createElement("li");
        li.className = "report-entry report-reset";
        li.textContent = resetSentence(e.reset);
        list.appendChild(li);
        continue;
      }
      const line = formatTickSummary(e, myEmpireId, tickAge(e.tick, s.meta, now));
      if (line === null) continue;
      const li = document.createElement("li");
      li.className = "report-entry";
      const mark = notableMark(e, myEmpireId);
      const text = mark === null ? line : `${line} — ${mark}`;
      if (mark !== null) li.classList.add("report-entry-notable");

      // The tick the block above already tells stays a plain row: a toggle on it would open a
      // second copy of the same paragraphs a few centimetres under the first.
      if (e.tick === narratedTick) {
        li.textContent = text;
        list.appendChild(li);
        continue;
      }

      // A real button, not a click handler on the <li>: every other control in the drawer is
      // reachable by tab key, and the row carries the same words it always did so #583's mark
      // stays inside the row's own text where a 200-row search can find it.
      const toggle = document.createElement("button");
      toggle.type = "button";
      toggle.className = "report-entry-toggle";
      toggle.textContent = text;
      const open = expanded.has(e.tick);
      toggle.setAttribute("aria-expanded", String(open));
      toggle.addEventListener("click", () => {
        if (!expanded.delete(e.tick)) expanded.add(e.tick);
        renderReport(el, log, s, expanded);
      });
      li.appendChild(toggle);
      // `historical`, always: this is not the tick the client is living in, and every pass that
      // reads live state would otherwise describe this afternoon in the past tense (#684).
      if (open) li.appendChild(storyBlock(tickStory(e, s, before(e.tick), { historical: true }), "tick-story-past"));
      list.appendChild(li);
    }
  }

  el.appendChild(list);

  // Nothing logged yet (a fresh session — the log only fills as ticks arrive over WS): say so,
  // and point at when the first entry will show up rather than leaving an empty box. Never under
  // a story, though (#376): an eliminated empire is absent from perEmpire, so every summary row
  // formats to null and the list comes out empty while the story still narrates — and 'No
  // reports yet' is false the moment the story block above it exists. The seeding guard
  // (seedReportInto's pairing) covers only that path; this is the same contradiction reached by
  // a different route, so the gate lives here at the render.
  if (list.childElementCount === 0 && !storyRendered && s.meta) {
    const empty = document.createElement("p");
    empty.className = "report-empty";
    empty.textContent = `No reports yet — first tick in ${formatCountdown(s.meta.nextTickAt, new Date())}`;
    el.appendChild(empty);
  }
}

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/**
 * When a past tick actually fired, from what meta already carries (issue #719), or null when the
 * server sent no cadence to count in.
 *
 * `nextTickAt` is the deadline for the tick AFTER the current one, so the current tick fired one
 * interval before it and tick `n` fired `(current - n + 1)` intervals before it. That exactness is
 * the reason this is not the issue's own `(current - n) * tickMinutes`: that form measures from
 * the current tick rather than from now, so it dates the newest row as though it had only just
 * landed for the whole interval it has actually been sitting there — three hours, in production.
 */
export function tickFiredAt(tick: number, meta: Meta | null): Date | null {
  if (meta === null || !Number.isFinite(meta.tickMinutes) || meta.tickMinutes <= 0) return null;
  const next = new Date(meta.nextTickAt).getTime();
  if (!Number.isFinite(next)) return null;
  return new Date(next - (meta.tick - tick + 1) * meta.tickMinutes * MINUTE_MS);
}

/**
 * "25m ago" / "14h ago" / "1d ago" / "just now" — how long ago a tick fired, or null when it
 * cannot be told.
 *
 * One unit, largest that fits: the Log is a 200-row list scanned at a glance, and "1d 14h 25m ago"
 * on every row would bury the numbers the row exists for. Never negative — a device whose clock
 * runs behind the server's would otherwise read "-2h ago", so anything not yet in the past reads
 * as just landed.
 */
export function tickAge(tick: number, meta: Meta | null, now: Date): string | null {
  const firedAt = tickFiredAt(tick, meta);
  if (firedAt === null) return null;
  const elapsed = now.getTime() - firedAt.getTime();
  if (elapsed < MINUTE_MS) return "just now";
  if (elapsed < HOUR_MS) return `${Math.floor(elapsed / MINUTE_MS)}m ago`;
  if (elapsed < DAY_MS) return `${Math.floor(elapsed / HOUR_MS)}h ago`;
  return `${Math.floor(elapsed / DAY_MS)}d ago`;
}

/** The world's pulse as the client can see it — see [TickWatch]. */
export type TickHealth =
  | { state: "ticking" }
  | { state: "late"; lastTick: number }
  | { state: "stalled"; lastTick: number; sinceMs: number };

/**
 * Detects a stalled world from evidence the client already holds (issue #230): the server slides
 * `nextTickAt` forward every boundary whether or not a tick fired, so each countdown render is
 * individually truthful while the sequence lies. A stall is exactly "the promised deadline
 * passed, the promise moved, and `tick` did not" — no new endpoint needed.
 *
 * One missed boundary may be a slow tick under load, so it reads as "late", not "paused".
 * Incident #226 slid three boundaries before anyone noticed; two misses is where the message
 * stops being a promise ("stalled"). Recovery is immediate: any tick advance resets to ticking.
 */
export class TickWatch {
  private lastTick: number | null = null;
  private promised: string | null = null;
  /** When we first observed the current tick number — the client's honest "no tick since". */
  private tickSeenAt = 0;
  private missedBoundaries = 0;
  /**
   * True while `promised` is a deadline the current tick has ALREADY satisfied (issue #416).
   * main.ts advances `meta.tick` straight off the WS event (`store.applyTick`) and only learns
   * the slid `nextTickAt` a `getMeta` round trip later, so every healthy boundary is observed
   * twice: `{new tick, expired old promise}`, then `{same tick, slid promise}`. Reading the
   * second as a missed boundary made a 1-minute world that never dropped a beat sit on
   * "Tick is late" for all but the milliseconds between the two. While the flag is set the
   * class has no promise it can honestly hold to, so it falls back to the deadline the tick
   * advance itself implies — one interval from [tickSeenAt] — which keeps the miss thresholds
   * armed for a world that freezes immediately after a tick.
   */
  private promiseIsSpent = false;

  observe(tick: number, nextTickAt: string, now: Date, tickMinutes: number): TickHealth {
    const nowMs = now.getTime();
    if (this.lastTick === null || tick > this.lastTick) {
      this.lastTick = tick;
      this.promised = nextTickAt;
      this.tickSeenAt = nowMs;
      this.missedBoundaries = 0;
      // A deadline that is already spent when the tick advance carries it is the promise this
      // very tick satisfied, not a promise about the next one — see [promiseIsSpent].
      this.promiseIsSpent = new Date(nextTickAt).getTime() <= nowMs;
      return { state: "ticking" };
    }
    // Tick unchanged. A miss is the promise MOVING after it expired: a slide before expiry would
    // be a reschedule, not a miss — and a slide off a SPENT promise is the refresh this class was
    // waiting for (#416), which is the opposite of evidence that a boundary went by unserved.
    if (this.promised !== null && nextTickAt !== this.promised) {
      if (this.promiseIsSpent) {
        this.promised = nextTickAt;
        this.promiseIsSpent = false;
      } else if (new Date(this.promised).getTime() <= nowMs) {
        this.missedBoundaries++;
        this.promised = nextTickAt;
      }
    }
    // The slide rule alone is blind to the CONNECTED stall (PR #233's review): with the socket
    // healthy nothing refetches meta, so nextTickAt freezes and no slide is ever observed. An
    // expired-but-unslid promise still gets its grace — the tick may land any moment — but the
    // grace is bounded: a promise that stays expired for a full interval counts as a miss, two
    // as a stall, whether or not it moved. Both signals feed one count via max(), so whichever
    // evidence arrives first (a slide, or plain elapsed time) trips the same thresholds.
    const intervalMs = Math.max(1, tickMinutes) * MINUTE_MS;
    const deadlineMs = this.effectiveDeadlineMs(intervalMs, nowMs);
    const overrunIntervals = Math.max(0, Math.floor((nowMs - deadlineMs) / intervalMs));
    const misses = Math.max(this.missedBoundaries, overrunIntervals);

    if (misses >= 2) {
      return { state: "stalled", lastTick: tick, sinceMs: nowMs - this.tickSeenAt };
    }
    if (misses === 1) return { state: "late", lastTick: tick };
    return { state: "ticking" };
  }

  /**
   * The deadline the client can honestly hold the world to: the standing promise, or — while
   * that promise is spent and its replacement is still in flight (#416) — one interval from the
   * tick advance. `nowMs` stands in when nothing has been promised at all.
   */
  private effectiveDeadlineMs(intervalMs: number, nowMs: number): number {
    if (this.promised === null) return nowMs;
    if (this.promiseIsSpent) return this.tickSeenAt + intervalMs;
    return new Date(this.promised).getTime();
  }

  /** The (tick, promise) pair the last nudge fired for — one nudge per episode, ever. */
  private nudgedEpisode: string | null = null;

  /**
   * The liveness trigger (issue #337): fires TRUE exactly once per overdue episode — when `now`
   * first passes the promised boundary by the grace. main.ts routes a TRUE into
   * EventsHandle.nudge(), which force-closes a half-open socket so the existing drop machinery
   * recovers; the toast this class already renders was truthful but acted on nothing.
   *
   * The grace is max(60s, 20% of a tick interval) so a slow-but-real tick is not flapped. An
   * episode is one (tick, promised) pair: a new tick or a slid promise — both of which require a
   * live connection to even observe — starts a fresh one. The same episode never re-fires,
   * however long it drags: recovery is already running, and re-closing the freshly reopened
   * socket every render would be the flap the grace exists to prevent.
   */
  overdueNudge(now: Date, tickMinutes: number): boolean {
    if (this.lastTick === null || this.promised === null) return false;
    const graceMs = Math.max(60_000, tickMinutes * 0.2 * MINUTE_MS);
    // Measured off the same effective deadline the pill uses, so a spent promise carried across
    // a tick advance cannot force-close a demonstrably healthy socket (#416).
    const deadlineMs = this.effectiveDeadlineMs(Math.max(1, tickMinutes) * MINUTE_MS, now.getTime());
    if (now.getTime() <= deadlineMs + graceMs) return false;
    const episode = `${this.lastTick}@${this.promised}`;
    if (this.nudgedEpisode === episode) return false;
    this.nudgedEpisode = episode;
    return true;
  }
}

/** The countdown pill's whole line, so the stall wording is pinned as data, not read off a DOM. */
export function countdownLine(health: TickHealth, nextTickAt: string, now: Date): string {
  switch (health.state) {
    case "stalled": {
      const mins = Math.max(1, Math.round(health.sinceMs / MINUTE_MS));
      return `World paused — still at tick ${health.lastTick} after ${mins}m`;
    }
    case "late":
      return "Tick is late — the world may be catching up…";
    default:
      return `Next tick: ${formatCountdown(nextTickAt, now)}`;
  }
}

/** "2h 14m" / "14m" / "under a minute" / "any moment now" (once `nextTickAt` has passed). */
export function formatCountdown(nextTickAt: string, now: Date): string {
  const diffMs = new Date(nextTickAt).getTime() - now.getTime();
  if (diffMs <= 0) return "any moment now";

  const totalMinutes = Math.floor(diffMs / MINUTE_MS);
  if (diffMs < MINUTE_MS) return "under a minute";

  const hours = Math.floor(diffMs / HOUR_MS);
  const minutes = totalMinutes % 60;
  return hours > 0 ? `${hours}h ${minutes}m` : `${minutes}m`;
}
