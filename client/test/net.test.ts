import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHUNK_SIZE } from "../src/chunk";
import {
  connectEvents,
  getBuildInfo,
  getChunk,
  getLatestReport,
  getMeta,
  login,
  loginErrorMessage,
  logout,
  REQUEST_TIMEOUT_MS,
  respawn,
  submitOrders
} from "../src/net";
import type { Meta, OrderDto, TickEvent } from "../src/net";

function metaFixture(tick = 12): Meta {
  return {
    width: 200,
    height: 140,
    chunkSize: 64,
    chunksX: 4,
    chunksY: 3,
    tick,
    nextTickAt: "2026-08-18T21:00:00Z",
    tickMinutes: 180,
    terrainMoveCost: [-1, 1, 2, 2, 4],
    armyMovePointsPerTick: 30,
    supplyFreeRadius: 40,
    decayPerTick: 3,
    armyCostPerStrength: 10,
    garrisonCostPerStrength: 8,
    empires: [
      { id: 1, name: "A", eliminated: false, capitalHex: 4210, area: 812, color: "#e6194b" }
    ],
    me: {
      empireId: 1,
      treasury: 5000,
      armies: [{ id: 1, hex: 4211, strength: 100, path: [4212] }],
      garrisons: [{ id: 2, hex: 4210, strength: 50 }]
    },
    forces: [
      {
        empireId: 1,
        armies: [{ id: 1, hex: 4211, strength: 100 }],
        garrisons: [{ id: 2, hex: 4210, strength: 50 }]
      }
    ]
  };
}

function jsonResponse(body: unknown, ok = true, status = 200): Response {
  return {
    ok,
    status,
    json: async () => body,
    arrayBuffer: async () => {
      throw new Error("not an arrayBuffer response");
    }
  } as unknown as Response;
}

function bufferResponse(buf: ArrayBuffer, ok = true, status = 200): Response {
  return {
    ok,
    status,
    json: async () => {
      throw new Error("not a json response");
    },
    arrayBuffer: async () => buf
  } as unknown as Response;
}

function sampleChunkBuffer(cx: number, cy: number, tick: number): ArrayBuffer {
  const buf = new ArrayBuffer(12 + CHUNK_SIZE * CHUNK_SIZE * 3);
  const dv = new DataView(buf);
  dv.setInt32(0, cx);
  dv.setInt32(4, cy);
  dv.setInt32(8, tick);
  return buf;
}

describe("net (fetch-based)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /**
   * A request that never settles (issue #847, playtest #846 obs 1).
   *
   * `fetch` does not always reject when a connection drops mid-request — a phone that loses its
   * network can leave the promise pending indefinitely. Everything above this layer waits on that
   * promise: `OrderBuilder.doSend` sets `sending`, and only its `catch` reaches `failed`, which is
   * the state that makes Retry reachable. So a submit made in a tunnel sat in "sending…" forever,
   * silent and permanent, and looked exactly like a working client.
   */
  describe("a request that never answers (issue #847)", () => {
    it("gives up after the timeout instead of waiting forever", async () => {
      vi.useFakeTimers();
      try {
        // What a real fetch does when its request is aborted: reject with the signal's reason.
        const fetchMock = vi.fn(
          (_url: string, init?: RequestInit) =>
            new Promise<Response>((_resolve, reject) => {
              init?.signal?.addEventListener("abort", () => reject(init.signal!.reason));
            })
        );
        vi.stubGlobal("fetch", fetchMock);

        const pending = submitOrders([{ type: "recruit", strength: 10 }]);
        const settled = vi.fn();
        void pending.then(settled, settled);

        await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS - 1);
        expect(settled, "must not give up early — a slow network is not a dead one").not.toHaveBeenCalled();

        await vi.advanceTimersByTimeAsync(2);
        await expect(pending).rejects.toThrow(/timed out/);
      } finally {
        vi.useRealTimers();
      }
    });

    it("passes the abort signal to fetch, so the request itself stops too", async () => {
      // Rejecting the promise while the request runs on would leave the browser holding a socket
      // and, worse, let a submit land server-side after the client called it failed.
      const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => jsonResponse({ queuedForTick: 6 }));
      vi.stubGlobal("fetch", fetchMock);

      await submitOrders([]);

      expect(fetchMock.mock.calls[0][1]?.signal).toBeInstanceOf(AbortSignal);
    });

    it("covers the requests that do not go through request(), which hang the same way", async () => {
      // /world/report/latest is on the login path — a hang there stalls the whole start-up — and
      // /healthz is what the login screen reads its version from. Both call fetch directly
      // because of their own 404/best-effort contracts, and both had the same silent hang.
      const fetchMock = vi.fn(async (url: string, _init?: RequestInit) =>
        url === "/healthz" ? jsonResponse({ build: null }) : jsonResponse({ type: "tick_completed" })
      );
      vi.stubGlobal("fetch", fetchMock);

      await getLatestReport();
      await getBuildInfo();

      for (const [url, init] of fetchMock.mock.calls) {
        expect(init?.signal, `${url} must be abortable`).toBeInstanceOf(AbortSignal);
      }
    });

    it("covers the player-facing calls too — respawn is pressed exactly where the network is worst", async () => {
      // changePassword, respawn and the two push calls share playerFacingFetch, which had the
      // same bare fetch. "Start again" is the one a player presses having just lost everything,
      // very likely on a phone in a gap (issue #847 review).
      const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => jsonResponse({}));
      vi.stubGlobal("fetch", fetchMock);

      await respawn();

      expect(fetchMock.mock.calls[0][1]?.signal).toBeInstanceOf(AbortSignal);
    });

    it("says a stall in prose, not as a developer string", async () => {
      // What this function throws is rendered straight into the panel, so the abort's own
      // "Request to /me/respawn timed out" would put plumbing on screen (#365). It is also not
      // the callers' refusal fallback: the server did not refuse, it said nothing.
      vi.useFakeTimers();
      try {
        const fetchMock = vi.fn(
          (_url: string, init?: RequestInit) =>
            new Promise<Response>((_resolve, reject) => {
              init?.signal?.addEventListener("abort", () => reject(init.signal!.reason));
            })
        );
        vi.stubGlobal("fetch", fetchMock);

        const pending = respawn();
        const seen = pending.catch((err: Error) => err.message);
        await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS + 1);

        expect(await seen).toBe("The server did not answer — try again.");
      } finally {
        vi.useRealTimers();
      }
    });

    it("clears its timer when the answer arrives in time", async () => {
      // A pending timer per request would keep the process awake and, in a browser, hold the
      // closure for as long as the timeout — for every request the client makes.
      vi.useFakeTimers();
      try {
        const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => jsonResponse(metaFixture()));
        vi.stubGlobal("fetch", fetchMock);

        await getMeta();

        expect(vi.getTimerCount()).toBe(0);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it("getMeta issues a credentialed GET to /world/meta and parses json", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => jsonResponse(metaFixture()));
    vi.stubGlobal("fetch", fetchMock);

    const meta = await getMeta();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/world/meta");
    expect(init!.credentials).toBe("include");
    expect(meta.tick).toBe(12);
  });

  it("login posts credentials then fetches meta", async () => {
    const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => {
      if (url === "/auth/login") {
        return jsonResponse({ accountId: 1, empireId: 1 });
      }
      return jsonResponse(metaFixture());
    });
    vi.stubGlobal("fetch", fetchMock);

    const fakeStore = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => fakeStore.get(k) ?? null,
      setItem: (k: string, v: string) => void fakeStore.set(k, v),
      removeItem: (k: string) => void fakeStore.delete(k)
    });

    const meta = await login("georg", "hunter22");

    // #342/#343 review: login is the ONLY place the resume hint can come into existence (the
    // resume-path mark needs the hint already set to run at all) — dropping this mark silently
    // reverts #336 for every future session, so it lives here, behind a tested seam.
    expect(fakeStore.get("er-had-session")).toBe("1");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [loginUrl, loginInit] = fetchMock.mock.calls[0];
    expect(loginUrl).toBe("/auth/login");
    expect(loginInit!.method).toBe("POST");
    expect(loginInit!.credentials).toBe("include");
    expect(JSON.parse(loginInit!.body as string)).toEqual({
      username: "georg",
      password: "hunter22"
    });
    const [metaUrl] = fetchMock.mock.calls[1];
    expect(metaUrl).toBe("/world/meta");
    expect(meta.tick).toBe(12);
  });

  /**
   * #601: from the 6th failed attempt in a minute the server stops checking credentials at all
   * (`LoginThrottle`, 5/username/minute) and answers 429 — yet the screen still said "Check your
   * username and password", the one thing that cannot help, because main.ts's `.catch(() => …)`
   * took no argument and discarded the error. The status the client needs is right there on the
   * response, so it rides on the thrown error rather than being sniffed back out of its message.
   */
  /**
   * Leaving a device (issue #918, playtest #917 obs 1).
   *
   * `POST /auth/logout` has cleared the session cookie since the MVP and nothing in the client
   * ever called it, so on a shared or borrowed phone the only way to stop being logged in as one
   * player was to clear site data for the origin.
   */
  describe("logout (issue #918)", () => {
    const fakeStore = (): Map<string, string> => {
      const map = new Map<string, string>();
      vi.stubGlobal("localStorage", {
        getItem: (k: string) => map.get(k) ?? null,
        setItem: (k: string, v: string) => void map.set(k, v),
        removeItem: (k: string) => void map.delete(k)
      });
      return map;
    };

    it("posts to the endpoint that clears the cookie, with the session attached", async () => {
      const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => jsonResponse({}));
      vi.stubGlobal("fetch", fetchMock);
      fakeStore();

      await logout();

      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe("/auth/logout");
      expect(init!.method).toBe("POST");
      // Without the cookie the server would clear nobody's session — the request would succeed
      // and change nothing, which is the worst possible outcome for this control.
      expect(init!.credentials).toBe("include");
    });

    it("clears the resume hint, so the next load asks instead of probing", async () => {
      vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({})));
      const store = fakeStore();
      store.set("er-had-session", "1");

      await logout();

      expect(store.get("er-had-session")).toBeUndefined();
    });

    it("throws when the server did not clear the session, rather than pretending", async () => {
      // On someone else's phone a false "logged out" is worse than an error: the player walks
      // away believing the session is gone while the cookie still opens their empire.
      vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({}, false, 500)));
      const store = fakeStore();
      store.set("er-had-session", "1");

      await expect(logout()).rejects.toMatchObject({ status: 500 });
      expect(store.get("er-had-session")).toBe("1");
    });
  });

  it("a failed login throws an error carrying the response status", async () => {
    for (const status of [401, 429]) {
      const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => jsonResponse({}, false, status));
      vi.stubGlobal("fetch", fetchMock);
      await expect(login("georg", "wrong")).rejects.toMatchObject({ status });
    }
  });

  it("loginErrorMessage tells a throttled player to wait, not to re-check credentials", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => jsonResponse({}, false, 429));
    vi.stubGlobal("fetch", fetchMock);
    const err = await login("georg", "hunter22").catch((e: unknown) => e);

    const message = loginErrorMessage(err);
    expect(message).toMatch(/too many/i);
    // Entering the CORRECT password would fail identically while throttled, so the message must
    // not send the player back to the credentials they may well have right.
    expect(message).not.toMatch(/password/i);
    // And it says the block lifts on its own — LoginThrottle.tryAcquire does not record the
    // rejected attempt, so waiting is genuinely enough (verified in LoginThrottle.kt:62-66).
    expect(message).toMatch(/minute/i);
  });

  it("loginErrorMessage keeps the credentials message for a 401 and for anything unrecognised", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => jsonResponse({}, false, 401));
    vi.stubGlobal("fetch", fetchMock);
    const unauthorized = await login("georg", "wrong").catch((e: unknown) => e);

    const credentials = "Login failed. Check your username and password.";
    expect(loginErrorMessage(unauthorized)).toBe(credentials);
    // A dropped connection throws a bare TypeError with no status: unchanged behaviour, never a
    // rate-limit claim the client cannot support.
    expect(loginErrorMessage(new TypeError("Failed to fetch"))).toBe(credentials);
  });

  it("getChunk fetches an ArrayBuffer and decodes it, with a ?tick= cache-buster", async () => {
    const buf = sampleChunkBuffer(2, 1, 99);
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => bufferResponse(buf));
    vi.stubGlobal("fetch", fetchMock);

    const chunk = await getChunk(2, 1, 99);

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/world/chunks/2/1?tick=99");
    expect(init!.credentials).toBe("include");
    expect([chunk.cx, chunk.cy, chunk.tick]).toEqual([2, 1, 99]);
  });

  it("getChunk keys the URL on the world generation too — a reset must never reuse a URL (#328)", async () => {
    // Chunk responses are cached `immutable`, so the URL is the only cache key that matters: a
    // wiped-and-reseeded world re-traverses old tick numbers, and without the generation a
    // returning browser would serve the OLD world's terrain without ever revalidating.
    const buf = sampleChunkBuffer(2, 1, 99);
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => bufferResponse(buf));
    vi.stubGlobal("fetch", fetchMock);

    await getChunk(2, 1, 99, 7111001);
    await getChunk(2, 1, 99, 7111002);

    expect(fetchMock.mock.calls[0][0]).toBe("/world/chunks/2/1?tick=99&g=7111001");
    expect(fetchMock.mock.calls[1][0]).toBe("/world/chunks/2/1?tick=99&g=7111002");
    expect(fetchMock.mock.calls[0][0]).not.toBe(fetchMock.mock.calls[1][0]);
  });

  it("submitOrders posts JSON to /orders", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => jsonResponse({ queuedForTick: 13 }));
    vi.stubGlobal("fetch", fetchMock);

    const orders: OrderDto[] = [{ type: "move", armyId: 1, path: [4212] }];
    const result = await submitOrders(orders);

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/orders");
    expect(init!.method).toBe("POST");
    expect(init!.credentials).toBe("include");
    expect(JSON.parse(init!.body as string)).toEqual(orders);
    expect(result).toEqual({ queuedForTick: 13 });
  });

  it("getLatestReport fetches the stored report credentialed and parses it as a TickEvent", async () => {
    const stored: TickEvent = { type: "tick_completed", tick: 12, changedChunks: [3], perEmpire: {} };
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => jsonResponse(stored));
    vi.stubGlobal("fetch", fetchMock);

    const report = await getLatestReport();

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/world/report/latest");
    expect(init!.credentials).toBe("include");
    expect(report).toEqual(stored);
  });

  it("getLatestReport resolves to null on 404 — a world that has not ticked yet is not an error", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => jsonResponse({}, false, 404));
    vi.stubGlobal("fetch", fetchMock);

    await expect(getLatestReport()).resolves.toBeNull();
  });

  it("getLatestReport still throws on a real failure", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => jsonResponse({}, false, 500));
    vi.stubGlobal("fetch", fetchMock);

    await expect(getLatestReport()).rejects.toThrow(/500/);
  });

  it("throws an Error including the status code on non-2xx responses", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => jsonResponse({}, false, 401));
    vi.stubGlobal("fetch", fetchMock);

    await expect(getMeta()).rejects.toThrow(/401/);
  });

  it("surfaces per-order validation reasons from a 422 order-submission response", async () => {
    const errorBody = {
      errors: [
        { index: 0, reason: "recruit: cannot afford" },
        { index: 1, reason: "army 5 not yours" }
      ]
    };
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => jsonResponse(errorBody, false, 422));
    vi.stubGlobal("fetch", fetchMock);

    const orders: OrderDto[] = [{ type: "recruit", strength: 1000 }];
    await expect(submitOrders(orders)).rejects.toThrow(/recruit: cannot afford/);
    await expect(submitOrders(orders)).rejects.toThrow(/army 5 not yours/);
  });
});

class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  url: string;
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  closed = false;
  /** 1 = OPEN, 3 = CLOSED — the two states nudge() distinguishes (#337). */
  readyState = 1;
  /** Every close() CALL, counted before any guard — "not double-closed" must assert its own
   *  name, not lean on close() being idempotent (#340 review). */
  closeCalls = 0;
  /** Half-open mode (#340 review): close() records the call but delivers NOTHING — no onclose,
   *  readyState stays OPEN — modeling a close whose handshake never completes on a dead TCP
   *  path, which is the failure mode this whole feature exists for and which the old mock's
   *  always-synchronous onclose could not express. */
  silentClose = false;

  constructor(url: string) {
    this.url = url;
    FakeWebSocket.instances.push(this);
  }

  close(): void {
    this.closeCalls++;
    if (this.silentClose) return;
    if (this.closed) return;
    this.closed = true;
    this.readyState = 3;
    this.onclose?.();
  }

  emitMessage(data: unknown): void {
    this.onmessage?.({ data: JSON.stringify(data) });
  }
}

describe("connectEvents (WebSocket reconnect + polling fallback)", () => {
  beforeEach(() => {
    FakeWebSocket.instances = [];
    vi.useFakeTimers();
    vi.stubGlobal("WebSocket", FakeWebSocket as unknown as typeof WebSocket);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("opens a socket immediately and delivers tick_completed messages", () => {
    const onTick = vi.fn();
    const { disconnect } = connectEvents({ onTick });

    expect(FakeWebSocket.instances.length).toBe(1);
    const event: TickEvent = { type: "tick_completed", tick: 6, changedChunks: [1], perEmpire: {} };
    FakeWebSocket.instances[0].emitMessage(event);

    expect(onTick).toHaveBeenCalledWith(event);
    disconnect();
  });

  it("reconnects with a 5s backoff after the socket closes", () => {
    const onTick = vi.fn();
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => jsonResponse(metaFixture()));
    vi.stubGlobal("fetch", fetchMock);
    const { disconnect } = connectEvents({ onTick });

    expect(FakeWebSocket.instances.length).toBe(1);
    FakeWebSocket.instances[0].close();

    // not reconnected yet before the backoff elapses
    vi.advanceTimersByTime(4999);
    expect(FakeWebSocket.instances.length).toBe(1);

    vi.advanceTimersByTime(1);
    expect(FakeWebSocket.instances.length).toBe(2);

    disconnect();
  });

  it("also reconnects after a socket error", () => {
    const onTick = vi.fn();
    const { disconnect } = connectEvents({ onTick });

    FakeWebSocket.instances[0].onerror?.();
    vi.advanceTimersByTime(5000);
    expect(FakeWebSocket.instances.length).toBe(2);

    disconnect();
  });

  it("polls getMeta every 60s while disconnected and stops once reconnected", async () => {
    const onTick = vi.fn();
    const onMeta = vi.fn();
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => jsonResponse(metaFixture(20)));
    vi.stubGlobal("fetch", fetchMock);

    const { disconnect } = connectEvents({ onTick, onMeta });
    FakeWebSocket.instances[0].close();

    await vi.advanceTimersByTimeAsync(60000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(onMeta).toHaveBeenCalledWith(expect.objectContaining({ tick: 20 }));

    // reconnect happens at 5s, well before the poll tick; once reconnected the
    // fake socket's onopen fires and polling should stop.
    FakeWebSocket.instances[1].onopen?.();

    await vi.advanceTimersByTimeAsync(60000);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    disconnect();
  });

  it("fires onReconnect when the socket successfully reopens after a drop", () => {
    const onTick = vi.fn();
    const onReconnect = vi.fn();
    const { disconnect } = connectEvents({ onTick, onReconnect });

    // The initial connect is not a reconnect: onReconnect must not fire yet.
    FakeWebSocket.instances[0].onopen?.();
    expect(onReconnect).not.toHaveBeenCalled();

    FakeWebSocket.instances[0].close();
    vi.advanceTimersByTime(5000);
    expect(FakeWebSocket.instances.length).toBe(2);

    FakeWebSocket.instances[1].onopen?.();
    expect(onReconnect).toHaveBeenCalledTimes(1);

    disconnect();
  });

  it("disconnect() stops future reconnects", () => {
    const onTick = vi.fn();
    const { disconnect } = connectEvents({ onTick });

    disconnect();
    expect(FakeWebSocket.instances[0].closed).toBe(true);

    vi.advanceTimersByTime(10000);
    expect(FakeWebSocket.instances.length).toBe(1);
  });
});

describe("changePassword error prose (round-6 Task 5 review)", () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = originalFetch; });

  it("throws the server's error field as capitalized prose", async () => {
    globalThis.fetch = (async () => ({
      ok: false, status: 403,
      json: async () => ({ error: "current password is wrong" })
    })) as unknown as typeof fetch;
    const { changePassword } = await import("../src/net");
    await expect(changePassword("a", "b")).rejects.toThrow("Current password is wrong.");
  });

  it("a non-JSON failure still yields prose, never the transport wrapper", async () => {
    globalThis.fetch = (async () => ({
      ok: false, status: 500,
      json: async () => { throw new Error("not json"); }
    })) as unknown as typeof fetch;
    const { changePassword } = await import("../src/net");
    await expect(changePassword("a", "b")).rejects.toThrow("Could not change the password — try again.");
  });
});

describe("push subscription error prose (round-6 Task 7 review)", () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = originalFetch; });

  it("subscribePush surfaces the server's error field as capitalized prose", async () => {
    globalThis.fetch = (async () => ({
      ok: false, status: 401,
      json: async () => ({ error: "not logged in" })
    })) as unknown as typeof fetch;
    const { subscribePush } = await import("../src/net");
    const msg = await subscribePush("https://push.example/d", "k", "a").then(() => "", (e: Error) => e.message);
    expect(msg).toBe("Not logged in.");
    expect(msg).not.toContain("Request to");
  });

  it("subscribePush on a bodyless 500 yields generic prose, never the transport wrapper", async () => {
    globalThis.fetch = (async () => ({
      ok: false, status: 500,
      json: async () => { throw new Error("not json"); }
    })) as unknown as typeof fetch;
    const { subscribePush } = await import("../src/net");
    const msg = await subscribePush("https://push.example/d", "k", "a").then(() => "", (e: Error) => e.message);
    expect(msg).toBe("Could not update notifications — try again.");
    expect(msg).not.toContain("Request to");
  });

  it("unsubscribePush fails with the same prose standard", async () => {
    globalThis.fetch = (async () => ({
      ok: false, status: 500,
      json: async () => { throw new Error("not json"); }
    })) as unknown as typeof fetch;
    const { unsubscribePush } = await import("../src/net");
    const msg = await unsubscribePush("https://push.example/d").then(() => "", (e: Error) => e.message);
    expect(msg).toBe("Could not update notifications — try again.");
    expect(msg).not.toContain("Request to");
  });
});

describe("nudge — half-open socket recovery (issue #337)", () => {
  beforeEach(() => {
    FakeWebSocket.instances = [];
    vi.useFakeTimers();
    vi.stubGlobal("WebSocket", FakeWebSocket as unknown as typeof WebSocket);
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 200, json: async () => ({}) })));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("an OPEN socket is force-closed and the whole reconnect flow runs", () => {
    const onReconnect = vi.fn();
    const { nudge } = connectEvents({ onTick: () => {}, onReconnect });
    const first = FakeWebSocket.instances[0];
    first.onopen?.();

    nudge();

    expect(first.closeCalls).toBe(1);
    vi.advanceTimersByTime(6000); // past RECONNECT_DELAY_MS
    expect(FakeWebSocket.instances.length).toBe(2);
    FakeWebSocket.instances[1].onopen?.();
    expect(onReconnect).toHaveBeenCalledOnce();
  });

  it("recovers even when close() delivers no onclose at all — the half-open case itself", () => {
    // Georg's actual socket: close() on a dead TCP path may never complete its handshake, so
    // onclose never fires. The immediate handleDrop inside nudge is the entire mechanism — a
    // 'simplified' nudge that only calls close() would hand the frozen tab straight back, and
    // with the old always-synchronous mock, 496 tests stayed green over exactly that (#340
    // review, M3).
    const { nudge } = connectEvents({ onTick: () => {} });
    const first = FakeWebSocket.instances[0];
    first.silentClose = true;
    first.onopen?.();

    nudge();

    expect(first.closeCalls).toBe(1);
    vi.advanceTimersByTime(6000);
    expect(FakeWebSocket.instances.length).toBe(2); // reconnect scheduled by nudge, not by onclose
  });

  it("a socket already recovering is not double-closed — counted, not inferred", () => {
    const { nudge } = connectEvents({ onTick: () => {} });
    const first = FakeWebSocket.instances[0];
    first.onopen?.();
    first.close(); // genuine drop — recovery already scheduled

    nudge();
    nudge();

    // The readyState guard is the thing under test: close() was called once (the drop), and the
    // nudges added nothing (#340 review, M1 — the old test only counted replacement sockets,
    // which idempotent close() and handleDrop's own guards held up regardless).
    expect(first.closeCalls).toBe(1);
    vi.advanceTimersByTime(6000);
    expect(FakeWebSocket.instances.length).toBe(2);
  });

  it("after manual disconnect, nudge is inert even on a socket still reading as OPEN", () => {
    // The half-open close during disconnect leaves readyState OPEN, so manuallyClosed is the
    // guard actually under test here (#340 review, M2 — the old test's socket read CLOSED, so
    // the readyState guard shadowed the one the test named).
    const { disconnect, nudge } = connectEvents({ onTick: () => {} });
    const first = FakeWebSocket.instances[0];
    first.silentClose = true;
    first.onopen?.();
    disconnect();
    expect(first.closeCalls).toBe(1);
    expect(first.readyState).toBe(1);

    nudge();

    expect(first.closeCalls).toBe(1);
    vi.advanceTimersByTime(6000);
    expect(FakeWebSocket.instances.length).toBe(1);
  });

  it("a late onclose from the nudged socket cannot orphan the replacement", () => {
    // The review's non-blocking find, closed here since the mock can now express it: on the dead
    // path, the old socket's onclose may arrive AFTER the replacement connected. An
    // unconditional handleDrop in onclose would schedule another reconnect and orphan the fresh
    // socket, costing a redundant onReconnect refetch — the staleness check makes 'never an
    // extra reconnect timer' fully true.
    const { nudge } = connectEvents({ onTick: () => {} });
    const first = FakeWebSocket.instances[0];
    first.silentClose = true;
    first.onopen?.();

    nudge();
    vi.advanceTimersByTime(6000);
    expect(FakeWebSocket.instances.length).toBe(2);
    FakeWebSocket.instances[1].onopen?.();

    first.onclose?.(); // the dead socket's close handshake finally times out
    vi.advanceTimersByTime(6000);
    expect(FakeWebSocket.instances.length).toBe(2); // no third socket, no orphaning
  });
});
