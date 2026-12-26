// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bootSequence } from "../src/boot";
import { clearSessionSeen, markSessionSeen } from "../src/session";
import type { Meta } from "../src/net";

function metaFixture(): Meta {
  return {
    width: 200, height: 140, chunkSize: 64, chunksX: 4, chunksY: 3,
    tick: 12, nextTickAt: "2026-08-28T21:00:00Z", tickMinutes: 180,
    terrainMoveCost: [-1, 1, 2, 2, 4], armyMovePointsPerTick: 30, supplyFreeRadius: 40, decayPerTick: 3,
    armyCostPerStrength: 10, garrisonCostPerStrength: 8,
    empires: [], me: { empireId: 1, treasury: 5000, armies: [], garrisons: [] }, forces: []
  };
}

/** jsdom 30 ships no localStorage at all, so the hint's backing store is stubbed explicitly. */
function makeFakeStorage(): Storage {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
    clear: () => map.clear(),
    key: (i: number) => [...map.keys()][i] ?? null,
    get length() { return map.size; }
  } as Storage;
}

describe("bootSequence (issue #336)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  /** The #342 hint: these tests exercise the PROBE paths, so a session has been seen before. */
  beforeEach(() => {
    vi.stubGlobal("localStorage", makeFakeStorage());
    markSessionSeen();
  });

  it("a valid session resumes straight into the game — the login form never renders", async () => {
    // Georg's "logged out on the next tick": the session was never lost; any page reload
    // (background-tab discard, a deploy, a habitual refresh) rendered the login form
    // unconditionally. A 200 probe of the gated /world/meta IS proof the cookie is valid.
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 200, json: async () => metaFixture() })));
    const host = document.createElement("div");
    const started: Meta[] = [];
    const renderLogin = vi.fn();

    const result = await bootSequence(host, async (m) => { started.push(m); }, renderLogin);

    expect(result).toBe("resumed");
    expect(started).toHaveLength(1);
    expect(started[0].tick).toBe(12);
    expect(renderLogin).not.toHaveBeenCalled();
    expect(host.querySelector(".login-form")).toBeNull();
  });

  it("a 401 probe falls back to the login form exactly as before", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 401, json: async () => ({}) })));
    const host = document.createElement("div");
    const startGame = vi.fn();
    const renderLogin = vi.fn();

    const result = await bootSequence(host, startGame, renderLogin);

    expect(result).toBe("login");
    expect(renderLogin).toHaveBeenCalledOnce();
    expect(startGame).not.toHaveBeenCalled();
  });

  it("a network failure also lands on the login form — never a blank page", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    const host = document.createElement("div");
    const renderLogin = vi.fn();

    const result = await bootSequence(host, vi.fn(), renderLogin);

    expect(result).toBe("login");
    expect(renderLogin).toHaveBeenCalledOnce();
  });

  it("a valid cookie with a failed mount never asks for a password", async () => {
    // The review's scenario: an iOS PWA reopening on a flaky connection — the probe's 200 just
    // PROVED the cookie, then one transient chunk fetch rejects startGame. Rendering the login
    // form here is false, and worse: a re-login would succeed, startGame would fail again, and
    // the pre-existing catch would tell the player their USERNAME AND PASSWORD are wrong. The
    // honest outcome is an error the player can act on.
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 200, json: async () => metaFixture() })));
    const host = document.createElement("div");
    const renderLogin = vi.fn();

    const result = await bootSequence(
      host,
      async () => { throw new TypeError("Failed to fetch"); }, // one chunk of Promise.all rejecting
      renderLogin
    );

    expect(result).toBe("mount-failed");
    expect(renderLogin).not.toHaveBeenCalled();
    expect(host.querySelector(".login-form")).toBeNull();
    expect(host.textContent).toContain("failed to load");
    expect(host.querySelector(".boot-retry")).not.toBeNull();
  });

  it("shows the resuming placeholder while the probe is in flight, not a login-form flash", async () => {
    let resolveFetch!: (v: unknown) => void;
    vi.stubGlobal("fetch", vi.fn(() => new Promise((r) => { resolveFetch = r; })));
    const host = document.createElement("div");
    const done = bootSequence(host, vi.fn(), vi.fn());

    expect(host.textContent).toContain("Resuming");
    expect(host.querySelector(".login-form")).toBeNull();

    resolveFetch({ ok: false, status: 401, json: async () => ({}) });
    await done;
  });
});


describe("the cold-visitor console stays clean (issue #342)", () => {
  beforeEach(() => {
    vi.stubGlobal("localStorage", makeFakeStorage());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("a cold load with no prior session issues NO probe — straight to the login form", async () => {
    // The loop's first console error in 61 sessions: every cold visitor's browser logged the
    // probe's 401 as a failed resource, and script cannot suppress that line nor read the
    // HttpOnly cookie. No hint in storage means no session was ever seen here: don't provoke it.
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const host = document.createElement("div");
    const renderLogin = vi.fn();

    const result = await bootSequence(host, vi.fn(), renderLogin);

    expect(result).toBe("login");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(renderLogin).toHaveBeenCalledOnce();
  });

  it("a successful resume keeps the hint set for the next reload", async () => {
    markSessionSeen();
    vi.stubGlobal("fetch", vi.fn(async () => ({
      ok: true, status: 200,
      json: async () => ({ width: 200, height: 140, chunkSize: 64, chunksX: 4, chunksY: 3,
        tick: 12, nextTickAt: "2026-08-28T21:00:00Z", tickMinutes: 180,
        terrainMoveCost: [-1, 1, 2, 2, 4], armyMovePointsPerTick: 30, supplyFreeRadius: 40, decayPerTick: 3,
        armyCostPerStrength: 10, garrisonCostPerStrength: 8,
        empires: [], me: null, forces: [] })
    })));
    const host = document.createElement("div");

    await bootSequence(host, vi.fn(), vi.fn());

    expect(localStorage.getItem("er-had-session")).not.toBeNull();
  });

  it("a failed probe clears the hint, so the NEXT load is quiet too", async () => {
    // The 401 still fires once for a genuinely expired session — that visitor's cookie really is
    // gone and the form is the right answer — but the hint clears with it, so the noise never
    // repeats visit after visit.
    markSessionSeen();
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 401, json: async () => ({}) })));
    const host = document.createElement("div");

    const result = await bootSequence(host, vi.fn(), vi.fn());

    expect(result).toBe("login");
    expect(localStorage.getItem("er-had-session")).toBeNull();
  });

  it("clearSessionSeen and markSessionSeen round-trip", () => {
    markSessionSeen();
    expect(localStorage.getItem("er-had-session")).not.toBeNull();
    clearSessionSeen();
    expect(localStorage.getItem("er-had-session")).toBeNull();
  });
});
