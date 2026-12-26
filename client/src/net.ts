import type { Chunk } from "./chunk";
import { decodeChunk } from "./chunk";
import { clearSessionSeen, markSessionSeen } from "./session";

export interface EmpireSummary {
  id: number;
  name: string;
  eliminated: boolean;
  /** Negative (the server's NO_CAPITAL, -1) only for an eliminated empire a world regenerate kept
   *  as a record: its capital never stood on this map (#1002). */
  capitalHex: number;
  area: number;
  color: string;
  /** Discovered cities standing on this empire's ground (round-7 spec §2) — the scoreboard's
   *  second number. Optional for the #231 reason every other late field records: a required one
   *  breaks every Meta fixture in every open branch the day it merges, and a client newer than
   *  its server must read a pre-epic world as "no cities", not as broken. */
  cities?: number;
}

/**
 * A city the world has already found (round-7 spec §2). Only DISCOVERED cities are ever on the
 * wire — an undiscovered one never leaves the server — so anything in this list is public and
 * safe to render.
 *
 * `ownerEmpireId` is 0 when nobody holds it, matching the owner plane's own encoding.
 */
export interface CityMeta {
  id: number;
  name: string;
  hex: number;
  ownerEmpireId: number;
  discoveredTick: number;
}

export interface ArmyDto {
  id: number;
  hex: number;
  strength: number;
  path: number[];
}

export interface GarrisonDto {
  id: number;
  hex: number;
  strength: number;
}

export interface MeDto {
  empireId: number;
  treasury: number;
  armies: ArmyDto[];
  garrisons: GarrisonDto[];
}

/**
 * Publicly-visible army position — no fog of war, everyone sees everyone's
 * army positions, but never their pending move order (no `path` field;
 * that's only ever exposed for your own armies, via MeDto.armies).
 */
export interface PublicArmyDto {
  id: number;
  hex: number;
  strength: number;
}

export interface EmpireForcesDto {
  empireId: number;
  armies: PublicArmyDto[];
  garrisons: GarrisonDto[];
}

/** What the SERVER was built from (issue #636) — the facts; version.ts owns the wording. */
export interface BuildInfo {
  commit: string;
  branch: string;
  environment: string;
}

export interface Meta {
  width: number;
  height: number;
  chunkSize: number;
  chunksX: number;
  chunksY: number;
  tick: number;
  nextTickAt: string;
  tickMinutes: number;
  /** Per-terrain step cost, indexed by terrain id (-1 = impassable) — the sim's
   *  Tuning.terrainMoveCost, used to weight client-side pathfinding (see pathfind.ts). */
  terrainMoveCost: number[];
  /** Tuning.armyMovePointsPerTick — the per-tick movement budget, so the client can replay
   *  MovementPass's walk for per-tick notches and ETAs instead of guessing (see eta.ts). */
  armyMovePointsPerTick: number;
  /** Tuning.supplyFreeRadius / Tuning.decayPerTick — the supply rule SupplyDecayPass enforces:
   *  territory further than `supplyFreeRadius` BFS steps (over the empire's own contiguous land)
   *  from its capital or any of its garrisons loses `decayPerTick` control per tick. The Legend
   *  reads these rather than keeping a copy that would outlive a retuning (#459). */
  supplyFreeRadius: number;
  decayPerTick: number;
  /** Tuning.homeGroundFactor / Tuning.attritionDivisor — how BattlePass resolves a fight: a force
   *  standing where its own side holds the hex-and-neighbours disc hits `homeGroundFactor`%
   *  harder, and each force loses the effective strength aimed at it divided by
   *  `attritionDivisor`. The Legend's Battles entry teaches both (#554). OPTIONAL for the #231
   *  reason the vapid key records: a required field breaks every Meta fixture in every open
   *  branch the moment it merges, and the Legend already knows how to say less when a number is
   *  missing. */
  homeGroundFactor?: number;
  attritionDivisor?: number;
  /** Tuning.armyCostPerStrength / garrisonCostPerStrength — the rates OrderRoutes charges when
   *  it validates a submission, so the client can price an action and sum a queue before the
   *  player confirms rather than keeping its own copy of the tuning (see cost.ts). */
  armyCostPerStrength: number;
  garrisonCostPerStrength: number;
  empires: EmpireSummary[];
  me: MeDto | null;
  /** Every non-eliminated empire's army/garrison positions (own included). */
  forces: EmpireForcesDto[];
  /** VAPID public key for web push, absent/null when the operator has not set keys — the notify
   *  toggle hides itself then. OPTIONAL on purpose (the #231 lesson): a required field here
   *  breaks every Meta fixture in every open branch the moment this merges. */
  vapidPublicKey?: string | null;
  /** The map's discovered cities (round-7 spec §2). Absent on a pre-epic server, which is why it
   *  is optional and why every reader defaults it to `[]` rather than branching on undefined. */
  cities?: CityMeta[];
  /** Tuning.cityIncome / Tuning.incomeDivisor — what a held, discovered city adds to its owner's
   *  income sum each tick, and the divisor IncomePass applies to that sum. The Legend and the
   *  Cities list state the per-tick value from these (#689) rather than keeping a copy of the
   *  tuning that would outlive a retuning. OPTIONAL for the #231 reason the fields around it
   *  record: a client newer than its server prints the bare name instead of guessing a number. */
  cityIncome?: number;
  incomeDivisor?: number;
  /** Tuning.armyUpkeepPerStrength / garrisonUpkeepPerStrength — what every 100 strength costs its
   *  owner EVERY tick, charged by IncomePass as a ceiling per force. The cost rates above price a
   *  purchase once; these are the recurring half no buying surface could name (#822), which a
   *  playtester could only recover by subtracting upkeep across ticks. OPTIONAL for the #231
   *  reason the fields around it record: against a pre-#822 server the surfaces say nothing about
   *  upkeep rather than guessing a rate. */
  armyUpkeepPerStrength?: number;
  garrisonUpkeepPerStrength?: number;
  /** What the server was built from (#636). OPTIONAL for the #231 reason every field above
   *  records: a required field breaks every Meta fixture in every open branch the moment it
   *  merges — and a client newer than its server must render "local", not crash. */
  build?: BuildInfo | null;
  /** The chunk-URL generation (issue #328) — optional so fixtures and an ahead-of-server client
   *  keep working (the #231 lesson); without it getChunk falls back to tick-only URLs. */
  worldGen?: number | null;
}

export type OrderDto =
  | { type: "move"; armyId: number; path: number[] }
  | { type: "recruit"; strength: number }
  | { type: "reinforce"; armyId: number; amount: number }
  | { type: "garrison"; hex: number; strength: number }
  | { type: "disband_army"; armyId: number }
  | { type: "disband_garrison"; garrisonId: number };

export interface TickEvent {
  type: "tick_completed";
  tick: number;
  changedChunks: number[];
  perEmpire: Record<string, unknown>;
  /**
   * Set only on a spawn's synthetic row (issue #935): news told BETWEEN ticks — a birth — not a
   * tick that ran. Its ledger is zeros, it holds no battles and it consumed no orders, so it is
   * never a report in its own right: [foldCheckpoint] adds it to the newest real one (#939 review).
   */
  checkpoint?: boolean;
  /**
   * Set only on the row a world op writes (issue #951): the world was regenerated (a new map) or
   * restarted (same map), and every empire started over. Not a tick that ran: the Log draws it as
   * a divider, no story is told of it, and a checkpoint never folds into it.
   */
  reset?: "regenerate" | "restart";
}

/**
 * The newest real report with a checkpoint's news added to it — the one way a checkpoint reaches
 * the ledger, the force rows, the story or the Log (#939 review).
 *
 * Every surface that reads "the newest report" read the checkpoint's zeros and missing battles as
 * the last tick's truth: `Income 0 − Upkeep 0`, an army mid-siege reading idle, and a false "The
 * area lies open" for every fight it did not mention. Folding keeps `base` whole — its tick number
 * too, so the story, the Log row and its age still speak of the tick that actually ran — and
 * appends the checkpoint's notes and events per empire. An empire `base` never heard of (the one
 * just placed) takes the checkpoint's own entry.
 *
 * With no real report to fold into — a fresh world's first spawn — the checkpoint stands alone:
 * there is no truer ledger to keep.
 */
export function foldCheckpoint(base: TickEvent | null, cp: TickEvent): TickEvent {
  // A world reset (#951) is not a real report either: the birth stands alone after it, as on a
  // fresh world, rather than hiding the divider under a row of news.
  if (base === null || base.reset !== undefined) return cp;
  const perEmpire: Record<string, unknown> = { ...base.perEmpire };
  for (const [id, news] of Object.entries(cp.perEmpire)) {
    const had = perEmpire[id] as Record<string, unknown> | undefined;
    if (had === undefined) {
      perEmpire[id] = news;
      continue;
    }
    const add = news as Record<string, unknown>;
    const list = (o: Record<string, unknown>, key: string): unknown[] => (Array.isArray(o[key]) ? (o[key] as unknown[]) : []);
    perEmpire[id] = {
      ...had,
      notes: [...list(had, "notes"), ...list(add, "notes")],
      events: [...list(had, "events"), ...list(add, "events")]
    };
  }
  return { ...base, perEmpire };
}

/**
 * A stored history with every checkpoint folded into the tick before it (issue #935) — the seeded
 * Log and story's half of [foldCheckpoint]. Newest first, like the Log. A checkpoint with nothing
 * older in the window stands alone. A checkpoint stored twice at one tick — an admin rename copies
 * the newest row verbatim (#255's carry-forward) — is folded once.
 */
export function foldCheckpoints(events: TickEvent[]): TickEvent[] {
  const folded: TickEvent[] = [];
  const checkpointTicks = new Set<number>();
  for (const e of [...events].sort((a, b) => a.tick - b.tick)) {
    if (e.checkpoint === true) {
      if (checkpointTicks.has(e.tick)) continue;
      checkpointTicks.add(e.tick);
    }
    const prev = folded.length > 0 ? folded[folded.length - 1] : null;
    // Never into a world reset's divider (#951): the checkpoint stands alone after it.
    if (e.checkpoint === true && prev !== null && prev.reset === undefined) folded[folded.length - 1] = foldCheckpoint(prev, e);
    else folded.push(e);
  }
  return folded.reverse();
}

/**
 * Best-effort extraction of a `{"errors":[{"index":N,"reason":"..."}]}` body (the shape
 * OrderRoutes.kt's 422 responses use) into a human-readable ": reason1, reason2" suffix, or "" if
 * the body isn't that shape (a non-JSON body, or a 401/403 with a plain `{"error":"..."}`).
 * Without this, a rejected order submission collapsed into a bare status code with no indication
 * of *why* (insufficient treasury, army not yours, etc.), leaving the player with no actionable
 * feedback.
 */
async function readErrorDetail(res: Response): Promise<string> {
  try {
    const body: unknown = await res.json();
    if (body && typeof body === "object" && Array.isArray((body as { errors?: unknown }).errors)) {
      const reasons = (body as { errors: unknown[] }).errors
        .map((e) => (e && typeof e === "object" && "reason" in e ? String((e as { reason: unknown }).reason) : null))
        .filter((r): r is string => r !== null);
      if (reasons.length > 0) return `: ${reasons.join(", ")}`;
    }
  } catch {
    // non-JSON or unexpected-shape error body; fall back to a bare status code
  }
  return "";
}

/**
 * The transport failure `request()` throws, carrying the HTTP status so a caller can branch on it
 * (issue #601: a rate-limited login needs a different sentence from a rejected one). The message
 * is unchanged from the plain Error it replaces — callers that only log it see exactly what they
 * saw before; only the status is new.
 */
export class RequestError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message);
    this.name = "RequestError";
  }
}

/**
 * How long any one request may take before the client stops waiting for it (issue #847).
 *
 * `fetch` does not always reject when a connection drops mid-request — a phone that loses its
 * network can leave the promise pending indefinitely, and everything above this layer waits on
 * it: `OrderBuilder.doSend` sets `sending` and only its `catch` reaches `failed`, the state that
 * makes Retry reachable. A submit made in a tunnel therefore sat in "sending…" for good, silent
 * and permanent, and looked exactly like a working client (playtest #846 obs 1).
 *
 * 15 seconds: long enough that a slow mobile network is not called dead — the client's own
 * requests are small and a tick is minutes away — and short enough that a player who queued an
 * order between ticks finds out while they still care.
 */
export const REQUEST_TIMEOUT_MS = 15_000;

/** The status a timed-out request carries: no HTTP answer arrived, so there is no HTTP status. */
const TIMEOUT_STATUS = 0;

/**
 * `fetch`, but it gives up (issue #847). Every request this module makes goes through here — the
 * three that do not use [request] have the same failure mode and the same cure.
 *
 * A controller on a `setTimeout` rather than `AbortSignal.timeout`, which is the same mechanism
 * with a clock the tests cannot drive; this way the timeout is asserted rather than waited out.
 * The signal goes to fetch so the REQUEST stops too: rejecting while it ran on would leave the
 * browser holding a socket, and would let a submit land server-side after the client had already
 * called it failed.
 */
async function fetchWithTimeout(path: string, init?: RequestInit): Promise<Response> {
  const abort = new AbortController();
  const timer = setTimeout(
    () => abort.abort(new RequestError(`Request to ${path} timed out`, TIMEOUT_STATUS)),
    REQUEST_TIMEOUT_MS
  );
  try {
    return await fetch(path, { ...init, signal: abort.signal });
  } finally {
    // Cleared on every path: one pending timer per request would otherwise outlive the answer.
    clearTimeout(timer);
  }
}

async function request(path: string, init?: RequestInit): Promise<Response> {
  const res = await fetchWithTimeout(path, { ...init, credentials: "include" });
  if (!res.ok) {
    const detail = await readErrorDetail(res);
    throw new RequestError(`Request to ${path} failed with status ${res.status}${detail}`, res.status);
  }
  return res;
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await request(path, init);
  return (await res.json()) as T;
}

function jsonInit(method: string, body: unknown): RequestInit {
  return {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  };
}

export async function getMeta(): Promise<Meta> {
  return requestJson<Meta>("/world/meta");
}

/**
 * The newest tick report the SERVER has stored, or null if the world has not ticked yet.
 *
 * The login seed for `lastReport` (#177): tick reports otherwise reach the client only as live WS
 * events, so a session that starts after the interesting tick — anyone attacked while logged out —
 * showed "No reports yet" for news the server had all along. Same shape as the WS `tick_completed`
 * event, so both paths parse identically.
 *
 * 404 resolves to null rather than throwing, because "no tick has happened yet" is an ordinary
 * state of a brand-new world, not a failure the caller should log. Every other non-2xx still
 * throws.
 */
export async function getLatestReport(): Promise<TickEvent | null> {
  const res = await fetchWithTimeout("/world/report/latest", { credentials: "include" });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Request to /world/report/latest failed with status ${res.status}`);
  return (await res.json()) as TickEvent;
}

/**
 * Ends the session, cookie and resume hint together (issue #918, playtest #917 obs 1).
 *
 * `POST /auth/logout` has cleared the session cookie since the MVP and nothing in the client ever
 * called it, so on a shared or borrowed phone the only way to stop being logged in as one player
 * was to clear site data for the origin — and the same friction hit two accounts sharing a laptop.
 *
 * `credentials: "include"` is what makes it mean anything: without the cookie the server clears
 * nobody's session and answers 200 all the same. The hint is cleared only AFTER the server has
 * answered, and a failure throws rather than resolving: on someone else's phone a false "logged
 * out" is worse than an error, because the player walks away while the cookie still opens their
 * empire. Clearing the hint is the mirror of login()'s mark — it is what stops the next load from
 * probing a session that is gone (#336/#342).
 */
export async function logout(): Promise<void> {
  await request("/auth/logout", { method: "POST" });
  clearSessionSeen();
}

export async function login(username: string, password: string): Promise<Meta> {
  await request("/auth/login", jsonInit("POST", { username, password }));
  // The resume hint is marked HERE, not at a call site (#343 review): login is the only place a
  // session can come into existence — the resume-path mark needs the hint already set to run at
  // all — so a forgotten mark at some caller would silently revert #336 for every future
  // session. Behind this seam, net.test.ts pins it.
  markSessionSeen();
  return getMeta();
}

/**
 * The sentence the login screen shows for a failed `login()`.
 *
 * `/auth/login` is throttled two ways (`LoginThrottle`: 5 attempts per username per minute, plus
 * a per-IP budget), and from the first rejection onwards the server never reaches the password
 * check — the correct password fails identically. Telling that player to check their username and
 * password names the one thing that cannot help (#601, playtest #600 obs 1), so a 429 gets its
 * own sentence: the block lifts on its own, because `LoginThrottle.tryAcquire` does not record
 * the attempt it rejected, so waiting really is the whole remedy.
 *
 * Everything else — a genuine 401, a dropped connection, an unparseable response — keeps the
 * credentials message: the client can only claim a rate limit when the server said so.
 */
export function loginErrorMessage(err: unknown): string {
  if (err instanceof RequestError && err.status === 429) {
    return "Too many attempts. Wait a minute and try again.";
  }
  return "Login failed. Check your username and password.";
}

/**
 * `tick` is appended as a `?tick=N` cache-buster: the chunk endpoint is served with a year-long
 * `immutable` cache header (content at a fixed (cx, cy) never changes *for a given tick*), so a
 * post-tick refetch needs a new URL to actually reach the server rather than being silently
 * answered from the browser's HTTP cache with the pre-tick bytes. Pass `meta.tick` for the initial
 * load, or the relevant `tick_completed` event's `tick` for a post-tick refetch.
 */
export async function getChunk(cx: number, cy: number, tick: number, worldGen?: number | null): Promise<Chunk> {
  // The URL is the cache key — chunk responses are `immutable`, so the browser never revalidates
  // an URL it has seen. `g` is the world generation (issue #328): a wiped-and-reseeded world
  // restarts the tick counter and re-traverses old tick numbers, and without the generation a
  // returning browser would serve the OLD world's terrain from its own cache for up to a year.
  // Omitted (old server, no worldGen in meta) the URL degrades to the tick-only form.
  const gen = worldGen != null ? `&g=${worldGen}` : "";
  const res = await request(`/world/chunks/${cx}/${cy}?tick=${tick}${gen}`);
  const buf = await res.arrayBuffer();
  return decodeChunk(buf);
}

/** The empire's pending order set as the server currently holds it — the stored array verbatim,
 *  `[]` when nothing is queued. Fetched once at boot to seed the store (issue #194): POST /orders
 *  REPLACES the whole set, so a session that never reads it wipes it on first submit. */
export async function getOrders(): Promise<OrderDto[]> {
  return requestJson<OrderDto[]>("/orders");
}

/**
 * `/healthz`'s build block — the only version source the LOGIN screen can reach, since it has no
 * session and `/world/meta` is gated (issue #636). Best-effort by contract: any failure resolves
 * to null and the caller says "local" rather than nothing at all.
 */
export async function getBuildInfo(): Promise<BuildInfo | null> {
  try {
    const res = await fetchWithTimeout("/healthz");
    if (!res.ok) return null;
    const body = (await res.json()) as { build?: BuildInfo | null };
    return body.build ?? null;
  } catch {
    return null;
  }
}

/** The recent tick reports, newest first — the login seed for the Log's history (issue #279).
 *  Empty array before the world's first tick; each element is the same `tick_completed` shape
 *  the WS events and `/world/report/latest` carry, parsed by the same parser. */
export async function getReportHistory(): Promise<TickEvent[]> {
  return requestJson<TickEvent[]>("/world/report/history");
}

/**
 * Fetches an endpoint whose failure message a PLAYER will read verbatim in a status line. On
 * failure it throws the SERVER'S prose (`{"error": "current password is wrong"}` → "Current
 * password is wrong.") or the given fallback sentence — never request()'s transport wrapper:
 * "Request to /auth/password failed with status 403" is plumbing, not something a player should
 * read (PR #258 review; the same standard #184 set for the Log). Shared by every mutation the
 * Empire tab renders errors for — the #258 fix applied to changePassword alone and the identical
 * leak resurfaced in the notify toggle one task later (#260 review).
 */
async function playerFacingFetch(path: string, init: RequestInit, fallback: string): Promise<void> {
  let res: Response;
  try {
    res = await fetchWithTimeout(path, { ...init, credentials: "include" });
  } catch (err) {
    // The timeout reaches here as the RequestError the abort carries, and this function's whole
    // contract is that what it throws is read by a player (issue #847 review): "Request to
    // /me/respawn timed out" is the developer string #365 exists to keep off the screen. The
    // fallbacks beside each caller are written for a REFUSAL ("could not start again"), and a
    // stall is a different fact — the server said nothing at all — so it gets its own sentence.
    throw err instanceof RequestError && err.status === TIMEOUT_STATUS
      ? new Error("The server did not answer — try again.")
      : err;
  }
  if (res.ok) return;
  let detail = "";
  try {
    const body: unknown = await res.json();
    if (body && typeof body === "object" && typeof (body as { error?: unknown }).error === "string") {
      detail = (body as { error: string }).error;
    }
  } catch {
    // non-JSON body; fall through to the generic prose
  }
  throw new Error(detail !== "" ? detail.charAt(0).toUpperCase() + detail.slice(1) + "." : fallback);
}

/**
 * Rotates the player's own password (round-6 Task 5). The session cookie survives the change
 * server-side.
 */
export async function changePassword(current: string, newPassword: string): Promise<void> {
  await playerFacingFetch(
    "/auth/password",
    jsonInit("POST", { current, "new": newPassword }),
    "Could not change the password — try again."
  );
}

/**
 * Starts again after elimination (issue #543): the server spawns a new small empire for this
 * account, keeping its name, and re-links the account to it. Refused with the server's own reason
 * when the empire still stands or the world has no room — surfaced through playerFacingFetch, so
 * the panel renders that sentence rather than a status code.
 */
export async function respawn(): Promise<void> {
  await playerFacingFetch(
    "/me/respawn",
    jsonInit("POST", {}),
    "Could not start again — try again."
  );
}

/** Registers this device's push subscription server-side (round-6 Task 7). */
export async function subscribePush(endpoint: string, p256dh: string, auth: string): Promise<void> {
  await playerFacingFetch(
    "/push/subscription",
    jsonInit("POST", { endpoint, keys: { p256dh, auth } }),
    "Could not update notifications — try again."
  );
}

/** Drops this device's push subscription server-side. */
export async function unsubscribePush(endpoint: string): Promise<void> {
  await playerFacingFetch(
    "/push/subscription",
    jsonInit("DELETE", { endpoint }),
    "Could not update notifications — try again."
  );
}

export async function submitOrders(orders: OrderDto[]): Promise<{ queuedForTick: number }> {
  return requestJson<{ queuedForTick: number }>("/orders", jsonInit("POST", orders));
}

const RECONNECT_DELAY_MS = 5000;
const POLL_INTERVAL_MS = 60000;

function wsUrl(path: string): string {
  if (typeof window !== "undefined" && window.location) {
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    return `${proto}//${window.location.host}${path}`;
  }
  return `ws://localhost${path}`;
}

export interface EventHandlers {
  onTick(e: TickEvent): void;
  /** Optional: surfaces meta fetched by the 60s polling fallback while disconnected. */
  onMeta?(m: Meta): void;
  /**
   * Optional: fired when the socket successfully reopens after having dropped (not on the
   * initial connect). Any tick_completed events missed while disconnected never arrive after the
   * fact, so the caller should treat this as "assume everything may be stale" and do a full
   * meta + all-loaded-chunks refetch, the same way a gapped tick_completed event is handled.
   */
  onReconnect?(): void;
}

/**
 * Opens WS /events. Reconnects with a fixed 5s backoff whenever the socket
 * closes or errors. While disconnected it also polls getMeta every 60s as a
 * fallback so the UI doesn't go fully stale during a long outage; polling
 * stops as soon as the socket reconnects.
 */
/** The handle connectEvents returns: `disconnect` tears the connection down for good;
 *  `nudge` is #337's liveness lever — see its comment inside. */
export interface EventsHandle {
  disconnect(): void;
  nudge(): void;
}

export function connectEvents(handlers: EventHandlers): EventsHandle {
  let manuallyClosed = false;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let socket: WebSocket | null = null;
  /** Set by handleDrop, cleared once the resulting reopen fires onReconnect. Gates onReconnect so
   *  it never fires on the very first (non-reconnect) connect. */
  let hasDropped = false;

  function stopPolling(): void {
    if (pollTimer !== null) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  function startPolling(): void {
    if (pollTimer !== null) return;
    pollTimer = setInterval(() => {
      getMeta()
        .then((m) => handlers.onMeta?.(m))
        .catch(() => {
          // ignore transient poll errors; the next interval will retry
        });
    }, POLL_INTERVAL_MS);
  }

  function scheduleReconnect(): void {
    if (manuallyClosed || reconnectTimer !== null) return;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      open();
    }, RECONNECT_DELAY_MS);
  }

  function handleDrop(): void {
    if (manuallyClosed) return;
    hasDropped = true;
    startPolling();
    scheduleReconnect();
  }

  function open(): void {
    if (manuallyClosed) return;
    const ws = new WebSocket(wsUrl("/events"));
    socket = ws;
    ws.onopen = () => {
      stopPolling();
      if (hasDropped) {
        hasDropped = false;
        handlers.onReconnect?.();
      }
    };
    ws.onmessage = (ev: MessageEvent) => {
      try {
        const e = JSON.parse(ev.data as string) as TickEvent;
        if (e.type === "tick_completed") {
          handlers.onTick(e);
        }
      } catch {
        // ignore malformed messages
      }
    };
    ws.onclose = () => {
      // Staleness check (#340 review): on the dead path nudge() closes and drops immediately,
      // and THIS socket's close handshake can time out long after the replacement connected. An
      // unconditional handleDrop here would schedule another reconnect and orphan the fresh
      // socket — only the CURRENT socket's close is news.
      if (socket === ws) handleDrop();
    };
    ws.onerror = () => {
      ws.close();
    };
  }

  open();

  /**
   * Forces recovery when the world looks stalled but the socket believes it is OPEN (issue
   * #337, Georg's frozen tab): a half-open socket — server restarted behind the proxy without a
   * close frame reaching the client, or a wifi→cellular transition — fires neither onclose nor
   * onerror, so no reconnect and no polling ever start while the tick-overdue toast tells the
   * truth to no effect. Closing the socket and dropping immediately routes into the EXISTING
   * machinery: reconnect, onReconnect's full meta+chunk refetch, polling fallback while down.
   * A socket that is not OPEN is already mid-recovery, so nudging then is a no-op — never a
   * double-close, never an extra reconnect timer (handleDrop's guards hold either way).
   */
  function nudge(): void {
    if (manuallyClosed) return;
    if (socket !== null && socket.readyState === 1 /* OPEN */) {
      socket.close();
      // Don't wait for onclose: on a genuinely dead TCP path the close handshake can take its
      // own sweet time to time out, and the whole point is recovering NOW.
      handleDrop();
    }
  }

  const disconnect = (): void => {
    manuallyClosed = true;
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    stopPolling();
    socket?.close();
  };

  return { disconnect, nudge };
}
