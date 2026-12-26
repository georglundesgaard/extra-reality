/**
 * Production watchdog (round-6 Task 485) — the deterministic half of "is production alive?".
 *
 * Run from `.github/workflows/production-watchdog.yml` every 30 minutes. It probes three
 * things and writes a verdict to `$GITHUB_OUTPUT`; deciding what to do with a failing verdict
 * (open or append to the alert issue) belongs to the workflow, so that nothing here needs
 * write access to anything.
 *
 *   1. `GET /healthz`            — 200, and its body carries the newest committed tick.
 *   2. `GET /admin/status`       — 200 with `dbReachable: true` (bearer-gated).
 *   3. tick freshness            — [evaluateTickFreshness], the only real logic here, unit
 *                                  tested in `test/check.test.mjs`.
 *
 * Read-only by construction: two GETs and a state file. No admin writes, no player logins,
 * no Railway calls.
 *
 * Usage: `node tools/watchdog/check.mjs`, configured through the environment —
 *   XR_BASE_URL         production origin (required)
 *   XR_ADMIN_TOKEN      bearer for /admin/status (required)
 *   XR_TICK_MINUTES     the world's tick interval, default 180 (production's ER_TICK_MINUTES)
 *   XR_STATE_FILE       where the tick-freshness state is kept across runs
 *   XR_HEALTH_PATH      default /healthz — an input exists only so the failure drill the task
 *                       asks for can point it somewhere that 404s on purpose
 */

import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";

/**
 * How long past a full tick interval the world may stay quiet before it counts as stalled.
 * Wide enough that a tick landing a few minutes late — or a watchdog run landing a few minutes
 * early — never pages anyone, narrow enough that #226's half-hour freeze would have been caught
 * on the following run.
 */
export const STALL_GRACE_MINUTES = 30;

/**
 * The stall rule. Pure: every input is passed in, so the workflow's behaviour can be tested
 * without a network, a clock, or a three-hour wait.
 *
 * @param {object|null} previous   last run's `{ tick, firstSeenAt }`, or null on the first run
 * @param {object} current         `{ tick, lastTickAt }` as read from /healthz
 * @param {Date} now               the moment of this run
 * @param {number} tickMinutes     the world's tick interval
 * @returns {{ok: boolean, reason: string, stalledMinutes: number|null, state: object}}
 */
export function evaluateTickFreshness({ previous, current, now, tickMinutes }) {
  const windowMinutes = tickMinutes + STALL_GRACE_MINUTES;
  // The server's own timestamp for the current tick, not the moment this run happened to look:
  // seeding from `now` would restart the staleness clock every time the state went missing, so
  // a world that froze hours ago would read as fresh for one more window after every cache loss.
  const seenAt = current.lastTickAt ?? now.toISOString();

  if (previous == null) {
    return {
      ok: true,
      reason: `seeded at tick ${current.tick}`,
      stalledMinutes: null,
      state: { tick: current.tick, firstSeenAt: seenAt },
    };
  }

  if (current.tick !== previous.tick) {
    // Includes a tick that went BACKWARDS: that is a reseed, and a reseeded world is
    // emphatically moving. Alerting on it would cry wolf every time Georg reseeds.
    const direction = current.tick > previous.tick ? "advanced" : "reset";
    return {
      ok: true,
      reason: `tick ${direction} ${previous.tick} -> ${current.tick}`,
      stalledMinutes: null,
      state: { tick: current.tick, firstSeenAt: seenAt },
    };
  }

  const elapsedMinutes = Math.round((now.getTime() - Date.parse(previous.firstSeenAt)) / 60_000);
  // The state is carried forward unchanged on a failure — re-stamping it would reset the clock
  // on every 30-minute run, and the same freeze would never be reported twice.
  const state = previous;

  if (elapsedMinutes > windowMinutes) {
    return {
      ok: false,
      reason:
        `tick ${current.tick} has not advanced in ${elapsedMinutes} minutes ` +
        `(limit ${windowMinutes} = ${tickMinutes} tick minutes + ${STALL_GRACE_MINUTES} grace)`,
      stalledMinutes: elapsedMinutes,
      state,
    };
  }

  return {
    ok: true,
    reason: `tick ${current.tick} is ${elapsedMinutes} minutes old, within ${windowMinutes}`,
    stalledMinutes: elapsedMinutes,
    state,
  };
}

/** Reads the cross-run state, treating a missing or unreadable file as "first run". */
/**
 * The one-line "what is running" note for the alert body (issue #636), or null when the server
 * said nothing about its build.
 *
 * The watchdog is the reader that most needs this: an alert that names a symptom without naming
 * the commit it was observed on leaves whoever opens it grepping the bundle to find out. Every
 * field is optional — a server older than #636 sends no `build` at all, and the alert must read
 * exactly as it did before rather than growing an empty line.
 */
export function describeBuild(build) {
  if (build === null || typeof build !== "object") return null;
  const parts = [];
  if (build.environment) parts.push(build.environment);
  if (build.branch) parts.push(build.branch);
  if (build.commit) parts.push(String(build.commit).slice(0, 7));
  return parts.length === 0 ? null : `Build: ${parts.join(" · ")}`;
}

export async function readState(path) {
  try {
    const parsed = JSON.parse(await readFile(path, "utf8"));
    return typeof parsed?.tick === "number" && typeof parsed?.firstSeenAt === "string" ? parsed : null;
  } catch {
    return null;
  }
}

async function writeState(path, state) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(state, null, 2)}\n`);
}

async function probe(url, headers = {}) {
  try {
    const res = await fetch(url, { headers, redirect: "manual" });
    const text = await res.text();
    let body = null;
    try {
      body = JSON.parse(text);
    } catch {
      body = null;
    }
    return { status: res.status, body, text: text.slice(0, 300) };
  } catch (e) {
    return { status: 0, body: null, text: `request failed: ${e.message}` };
  }
}

async function main() {
  const baseUrl = (process.env.XR_BASE_URL ?? "").replace(/\/+$/, "");
  const token = process.env.XR_ADMIN_TOKEN ?? "";
  const tickMinutes = Number(process.env.XR_TICK_MINUTES ?? 180);
  const statePath = process.env.XR_STATE_FILE ?? "watchdog-state/state.json";
  const healthPath = process.env.XR_HEALTH_PATH ?? "/healthz";
  if (!baseUrl) throw new Error("XR_BASE_URL is required");

  const failures = [];
  const notes = [];

  const health = await probe(`${baseUrl}${healthPath}`);
  if (health.status !== 200) {
    failures.push(`GET ${healthPath} returned ${health.status || "no response"} — ${health.text}`);
  } else {
    notes.push(`\`GET ${healthPath}\` 200, tick ${health.body?.tick}, last tick at ${health.body?.lastTickAt}`);
    const build = describeBuild(health.body?.build ?? null);
    if (build !== null) notes.push(build);
  }

  // The token is used for exactly this one read. Missing token is a configuration failure, not
  // a production failure, so it is reported as its own line rather than as "production is down".
  if (!token) {
    failures.push("XR_PROD_ADMIN_TOKEN is not set — /admin/status could not be checked");
  } else {
    const status = await probe(`${baseUrl}/admin/status`, { Authorization: `Bearer ${token}` });
    if (status.status !== 200) {
      failures.push(`GET /admin/status returned ${status.status || "no response"} — ${status.text}`);
    } else if (status.body?.dbReachable !== true) {
      failures.push(`GET /admin/status reports dbReachable: ${status.body?.dbReachable}`);
    } else {
      notes.push(`\`GET /admin/status\` 200, dbReachable, accountCount ${status.body?.accountCount}`);
    }
  }

  // Freshness only runs when /healthz actually answered — without a tick there is nothing to
  // compare, and a down server already has its own failure line.
  if (health.status === 200 && typeof health.body?.tick === "number") {
    const previous = await readState(statePath);
    const freshness = evaluateTickFreshness({
      previous,
      current: { tick: health.body.tick, lastTickAt: health.body.lastTickAt ?? null },
      now: new Date(),
      tickMinutes,
    });
    if (freshness.ok) notes.push(`Tick freshness: ${freshness.reason}`);
    else failures.push(`Tick freshness: ${freshness.reason}`);
    await writeState(statePath, freshness.state);
  }

  const ok = failures.length === 0;
  const title = ok ? "" : `Production alert: ${failures[0].split(" — ")[0]}`;
  const body = [
    `Checked \`${baseUrl}\` at ${new Date().toISOString()}.`,
    "",
    ...(failures.length ? ["**Failing:**", ...failures.map((f) => `- ${f}`), ""] : []),
    "**Observed:**",
    ...notes.map((n) => `- ${n}`),
  ].join("\n");

  console.log(body);

  const out = process.env.GITHUB_OUTPUT;
  if (out) {
    await writeFile(
      out,
      [
        `status=${ok ? "ok" : "fail"}`,
        `title=${title}`,
        "body<<WATCHDOG_EOF",
        body,
        "WATCHDOG_EOF",
        "",
      ].join("\n"),
      { flag: "a" },
    );
  }
}

// Only when run as a script: importing this module from the tests must not fire a probe.
if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  await main();
}
