import type { Chunk } from "./chunk";
import { chunkId } from "./chunk";
import type { Meta, OrderDto, TickEvent } from "./net";
import { foldCheckpoint } from "./net";

/**
 * What the player currently has selected. One selection at a time across both kinds: selecting a
 * garrison clears an army selection and vice versa, which is what makes the ring unambiguous.
 */
export type Selection = { kind: "army" | "garrison"; id: number };

export interface AppState {
  meta: Meta | null;
  chunks: Map<number, Chunk>;
  selection: Selection | null;
  pendingOrders: OrderDto[];
  /**
   * Orders already sent to the server (via a successful POST /orders) but
   * not yet known to have been consumed by a tick. POST /orders REPLACES
   * the empire's entire pending list server-side, so every submit must
   * resend these alongside the newly-queued snapshot — see markSubmitted.
   */
  submittedOrders: OrderDto[];
  lastReport: TickEvent | null;
}

type Listener = (s: AppState) => void;

/**
 * Plain, framework-free observable store for client-side world state.
 * Every mutating method notifies subscribers exactly once, after the
 * mutation is applied (no-ops, like dropped stale chunks or ignored
 * duplicate tick events, do not notify).
 */
export class Store {
  readonly state: AppState;
  private readonly listeners = new Set<Listener>();
  /** Newest tick observed anywhere: meta, chunk headers, or tick events. */
  private maxSeenTick = 0;

  constructor() {
    this.state = {
      meta: null,
      chunks: new Map(),
      selection: null,
      pendingOrders: [],
      submittedOrders: [],
      lastReport: null
    };
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  private notify(): void {
    for (const fn of this.listeners) {
      fn(this.state);
    }
  }

  private noteSeenTick(tick: number): void {
    if (tick > this.maxSeenTick) {
      this.maxSeenTick = tick;
    }
  }

  setMeta(m: Meta): void {
    if (this.state.meta !== null && m.tick < this.maxSeenTick) {
      return; // stale meta (e.g. a delayed poll response); would roll tick backward
    }
    this.state.meta = m;
    this.noteSeenTick(m.tick);
    this.notify();
  }

  putChunk(c: Chunk): void {
    if (c.tick < this.maxSeenTick) {
      return; // stale relative to the newest tick seen anywhere; drop it
    }
    this.noteSeenTick(c.tick);
    const chunksX = this.state.meta?.chunksX ?? 0;
    const id = chunkId(c.cx, c.cy, chunksX);
    this.state.chunks.set(id, c);
    this.notify();
  }

  select(sel: Selection | null): void {
    this.state.selection = sel;
    this.notify();
  }

  queueOrder(o: OrderDto): void {
    this.state.pendingOrders = [...this.state.pendingOrders, o];
    this.dropSupersededMoves();
    this.notify();
  }

  /**
   * At most one order per redundancy key, the latest one — the queue must never show two rows
   * that mean one thing. #273 established it for moves (a new move supersedes the army's queued
   * one); #285 extends it to the orders whose repetition the sim discards silently: a second
   * disband of the same force, a second garrison on the same hex. Recruit and reinforce carry NO
   * key on purpose — each repeat is a real intent (two armies; two increments) and must stack,
   * and a disband beside a move for the same army is a cross-type CONFLICT, refused loudly at
   * queue time by OrderBuilder rather than resolved silently here. Runs on every mutation that
   * can introduce a duplicate: queueing (the direct case), markSubmitted (an in-flight snapshot
   * may re-append a superseded order mid-request), and seeding (GET /orders can return a set
   * that already carries the defect — playtest #271's world held both move rows).
   */
  private dropSupersededMoves(): void {
    // One key per "single thing the player asked for"; null = always stacks.
    const keyOf = (o: OrderDto): string | null => {
      switch (o.type) {
        case "move": return `move:${o.armyId}`;
        case "disband_army": return `disband_army:${o.armyId}`;
        case "disband_garrison": return `disband_garrison:${o.garrisonId}`;
        case "garrison": return `garrison:${o.hex}`;
        default: return null;
      }
    };
    // Later wins; pendingOrders is younger than submittedOrders, so it is scanned second.
    const latest = new Map<string, OrderDto>();
    for (const o of [...this.state.submittedOrders, ...this.state.pendingOrders]) {
      const key = keyOf(o);
      if (key !== null) latest.set(key, o);
    }
    const keep = (o: OrderDto): boolean => {
      const key = keyOf(o);
      return key === null || latest.get(key) === o;
    };
    this.state.submittedOrders = this.state.submittedOrders.filter(keep);
    this.state.pendingOrders = this.state.pendingOrders.filter(keep);
  }

  /**
   * What `GET /orders` is known to have returned, or what this client last successfully POSTed —
   * the server's set as far as this client knows it. Deliberately NOT part of AppState: nothing
   * renders it, it exists only so a write can tell "an order another client queued" from "an
   * order we put there ourselves" (#606).
   *
   * `submittedOrders` cannot do that job: a cancel removes the order from `submittedOrders`
   * immediately but the server still holds it until the cancelling POST lands, so diffing against
   * the display would adopt the just-cancelled order straight back.
   */
  private serverHeldOrders: OrderDto[] = [];

  get serverHeld(): readonly OrderDto[] {
    return this.serverHeldOrders;
  }

  /** Records the set the server holds — after a successful POST, or after reading GET /orders. */
  noteServerHeld(orders: readonly OrderDto[]): void {
    this.serverHeldOrders = [...orders];
  }

  /**
   * Backfills `submittedOrders` from what the server already holds (GET /orders at boot), so this
   * session's first POST carries the existing set plus the new order instead of REPLACING the set
   * with the new order alone — which is how a second session silently wiped a confirmed move
   * (issue #194). Returns whether it took.
   *
   * Refused the moment this session has ANY local order state, pending or submitted — the same
   * conservative shape as seedReport's guard (#177). A local submit that resolved before this
   * seed has already REPLACED the server's set, making the seeded body stale; adopting it then
   * would resurrect orders the server no longer holds and re-send them on the next POST. The
   * seed is issued at boot before the player can act, so a non-empty local state means the race
   * was lost and backing off is the truthful move.
   */
  seedSubmittedOrders(orders: OrderDto[]): boolean {
    if (orders.length === 0) return false;
    if (this.state.pendingOrders.length > 0 || this.state.submittedOrders.length > 0) return false;
    this.state.submittedOrders = [...orders];
    this.serverHeldOrders = [...orders];
    this.dropSupersededMoves();
    this.notify();
    return true;
  }

  clearOrders(): void {
    this.state.pendingOrders = [];
    this.notify();
  }

  /**
   * Removes exactly `orders` from pendingOrders by reference identity (not
   * value equality), leaving anything queued after they were captured
   * intact.
   */
  removeOrders(orders: OrderDto[]): void {
    this.state.pendingOrders = this.withoutOrders(this.state.pendingOrders, orders);
    this.notify();
  }

  /**
   * Records that `sent` was just POSTed successfully: moves it from
   * pendingOrders into submittedOrders (by reference identity, same
   * semantics as removeOrders), leaving anything queued after the snapshot
   * was taken untouched. Used by OrderBuilder.submit, which must resend
   * submittedOrders on the next POST because the server's /orders endpoint
   * REPLACES the empire's whole pending list rather than appending to it.
   */
  markSubmitted(sent: OrderDto[]): void {
    this.state.pendingOrders = this.withoutOrders(this.state.pendingOrders, sent);
    this.state.submittedOrders = [...this.state.submittedOrders, ...sent];
    this.dropSupersededMoves();
    this.notify();
  }

  /**
   * Drops `orders` from submittedOrders by reference identity — what a reconcile does when the
   * server turns out NOT to hold something this client believed it held: another client cancelled
   * it, or a tick this client has not seen yet consumed it (#606 review).
   *
   * Only submittedOrders: pendingOrders has never been sent, so the server's set says nothing
   * about it.
   */
  dropSubmitted(orders: readonly OrderDto[]): void {
    if (orders.length === 0) return;
    this.state.submittedOrders = this.withoutOrders(this.state.submittedOrders, [...orders]);
    this.notify();
  }

  /**
   * Removes `o` from pendingOrders AND submittedOrders, by reference identity.
   *
   * Both lists, because a cancel can land on either side of a submit — and by REFERENCE, because
   * two orders can be value-equal ("recruit 100" twice) and cancelling one must not silently take
   * the other with it. One notify, so subscribers see a single consistent state.
   */
  removeOrder(o: OrderDto): void {
    this.state.pendingOrders = this.withoutOrders(this.state.pendingOrders, [o]);
    this.state.submittedOrders = this.withoutOrders(this.state.submittedOrders, [o]);
    this.notify();
  }

  private withoutOrders(orders: OrderDto[], toRemove: OrderDto[]): OrderDto[] {
    const remove = new Set(toRemove);
    return orders.filter((o) => !remove.has(o));
  }

  /**
   * Backfills `lastReport` from the newest report the SERVER has stored (GET /world/report/latest),
   * so a session that starts after the interesting tick still shows it. Returns whether it took.
   *
   * `lastReport` is otherwise written only by applyTick, i.e. only by events that arrive while
   * this client is connected — so a player attacked overnight logged in to "No reports yet" even
   * though the server had the report all along (#177).
   *
   * Refused when a live event already recorded the same tick or a newer one: the fetch is issued
   * at startup alongside the WS connect, so a tick landing in between would otherwise be replaced
   * by an older body that arrived second. Deliberately narrower than applyTick — it does not move
   * meta.tick (meta was just fetched and is authoritative) and does not clear submittedOrders
   * (nothing here says the server consumed them). This is a display-only backfill of missed news.
   * It leaves maxSeenTick alone for the same reason: that guard drops chunks older than the newest
   * tick SEEN, and nothing here refetches chunks, so advancing it could blank the map instead.
   */
  seedReport(e: TickEvent): boolean {
    const seen = this.state.lastReport;
    if (seen !== null && seen.tick >= e.tick) {
      return false;
    }
    this.state.lastReport = e;
    this.notify();
    return true;
  }

  /**
   * Returns the chunk ids that need refetching in response to a tick event.
   * - Stale/duplicate (e.tick <= current meta.tick): ignored, returns [].
   * - Sequential (e.tick === meta.tick + 1): advances meta.tick, records the
   *   report, and returns exactly the event's changedChunks.
   * - Gapped (e.tick > meta.tick + 1, i.e. ticks were missed while
   *   disconnected): advances meta.tick, records the report, and returns
   *   ALL currently loaded chunk ids so the caller can do a full refetch.
   *
   * Either accepted case (sequential or gapped) also clears submittedOrders
   * and the known server set: the server consumed whatever it had queued for
   * this empire as of this tick. A stale/duplicate event must NOT clear
   * either, since nothing new was actually consumed.
   */
  applyTick(e: TickEvent): number[] {
    const currentTick = this.state.meta?.tick ?? 0;
    if (e.tick <= currentTick) {
      return [];
    }

    this.noteSeenTick(e.tick);
    if (this.state.meta) {
      this.state.meta = { ...this.state.meta, tick: e.tick };
    }
    // A checkpoint (issue #935) is news told between ticks, not a tick that ran: it adds to the
    // last real report instead of replacing it, and it consumed nothing, so the queue stands. The
    // tick number still moves above, or the next real tick would read as gapped.
    if (e.checkpoint === true) {
      this.state.lastReport = foldCheckpoint(this.state.lastReport, e);
      const gappedCheckpoint = e.tick > currentTick + 1;
      this.notify();
      return gappedCheckpoint ? [...this.state.chunks.keys()] : e.changedChunks;
    }
    this.state.lastReport = e;
    this.state.submittedOrders = [];
    // The server consumed its list too, so nothing it holds NEXT can have come from us (#606).
    this.serverHeldOrders = [];

    const gapped = e.tick > currentTick + 1;
    const result = gapped ? [...this.state.chunks.keys()] : e.changedChunks;

    this.notify();
    return result;
  }
}
