// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Meta } from "../src/net";
import * as net from "../src/net";
import type { AppState } from "../src/store";
import type { PanelCallbacks } from "../src/ui/panel";
import { renderPanel } from "../src/ui/panel";

const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

function noop(): PanelCallbacks {
  return {
    onChangePassword: async () => {},
  onLogout: async () => {}, onRespawn: async () => {},
    onArmyTap: () => {}, onGarrisonTap: () => {}, onCenterHex: () => {}, onMoveArmy: () => {},
    onDisbandArmy: () => {}, onDisbandGarrison: () => {},
    orders: { onCancelOrder: () => {}, onOrderTap: () => {} }
  };
}

function meta(vapid: string | null): Meta {
  return {
    width: 200, height: 140, chunkSize: 64, chunksX: 4, chunksY: 3,
    tick: 12, nextTickAt: "2026-08-18T21:00:00Z", tickMinutes: 180,
    terrainMoveCost: [-1, 1, 2, 2, 4], armyMovePointsPerTick: 30, supplyFreeRadius: 40, decayPerTick: 3,
    armyCostPerStrength: 10, garrisonCostPerStrength: 8,
    empires: [{ id: 1, name: "Aurelia", eliminated: false, capitalHex: 4210, area: 500, color: "#e6194b" }],
    me: { empireId: 1, treasury: 5000, armies: [], garrisons: [] },
    forces: [],
    vapidPublicKey: vapid
  };
}

function state(vapid: string | null): AppState {
  return { meta: meta(vapid), chunks: new Map(), selection: null, pendingOrders: [], submittedOrders: [], lastReport: null };
}

interface FakeSub {
  endpoint: string;
  toJSON(): { keys: { p256dh: string; auth: string } };
  unsubscribe(): Promise<boolean>;
}

function installPushMocks(opts: {
  permission?: NotificationPermission;
  existing?: FakeSub | null;
}): { subscribed: unknown[]; unsubscribed: number } {
  const record = { subscribed: [] as unknown[], unsubscribed: 0 };
  const makeSub = (): FakeSub => ({
    endpoint: "https://push.example/device-1",
    toJSON: () => ({ keys: { p256dh: "k1", auth: "a1" } }),
    unsubscribe: async () => { record.unsubscribed++; return true; }
  });
  const existing = opts.existing === undefined ? null : opts.existing;
  const reg = {
    pushManager: {
      getSubscription: async () => existing,
      subscribe: async (o: unknown) => { record.subscribed.push(o); return makeSub(); }
    }
  };
  Object.defineProperty(navigator, "serviceWorker", {
    configurable: true,
    value: { ready: Promise.resolve(reg), register: async () => reg }
  });
  (globalThis as Record<string, unknown>).Notification = {
    requestPermission: async () => opts.permission ?? "granted"
  };
  return record;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("notify toggle (round-6 Task 7)", () => {
  it("is hidden when the server has no VAPID key", () => {
    installPushMocks({});
    const el = document.createElement("div");
    renderPanel(el, state(null), noop());
    expect(el.querySelector(".notify-section")).toBeNull();
  });

  it("sits below the per-tick facts, not above them (issue #900)", () => {
    // Playtest #898 obs 1, measured in landscape (844x390): the drawer body has 329px of height,
    // and 88px of it — 27% of the viewport — went to two controls a player touches once ever,
    // before the first Forces row appeared. A siege warning or an army's status needed a scroll
    // past account settings. Portrait has the height to absorb the ordering; a short viewport does
    // not, and the panel is 3.9 screens long there.
    //
    // Both settings sections, checked in ONE test because they are one block on screen and moving
    // only half of it would leave the same defect wearing a smaller hat.
    installPushMocks({});
    const el = document.createElement("div");
    renderPanel(el, state("QUJD"), noop());

    const order = [...el.querySelectorAll("*")];
    const at = (selector: string): number => {
      const found = el.querySelector(selector);
      expect(found, `no ${selector} in the panel`).not.toBeNull();
      return order.indexOf(found!);
    };
    /** The section headings are the fold markers a player actually scrolls past. */
    const heading = (text: string): number => {
      const found = [...el.querySelectorAll(".panel-section-title")].find((h) => h.textContent === text);
      expect(found, `no "${text}" heading in the panel`).toBeDefined();
      return order.indexOf(found!);
    };

    for (const settings of [".password-section", ".notify-section"]) {
      expect(at(settings), `${settings} renders above "Orders this tick"`).toBeGreaterThan(heading("Orders this tick"));
      expect(at(settings), `${settings} renders above the forces list`).toBeGreaterThan(at(".forces-list"));
      expect(at(settings), `${settings} renders above the scoreboard`).toBeGreaterThan(at(".scoreboard"));
    }
  });

  it("toggle ON asks permission, subscribes with the key, and registers server-side", async () => {
    const record = installPushMocks({ permission: "granted" });
    const spy = vi.spyOn(net, "subscribePush").mockResolvedValue(undefined);
    const el = document.createElement("div");
    renderPanel(el, state("QUJD"), noop()); // "ABC" base64url
    await flush();

    const toggle = el.querySelector(".notify-toggle") as HTMLInputElement;
    toggle.checked = true;
    toggle.dispatchEvent(new Event("change"));
    await flush();

    expect(record.subscribed).toHaveLength(1);
    expect(spy).toHaveBeenCalledWith("https://push.example/device-1", "k1", "a1");
    expect(el.querySelector(".notify-status")?.textContent).toContain("Notifications on");
  });

  it("denied permission reverts the toggle with an inline hint and never subscribes", async () => {
    const record = installPushMocks({ permission: "denied" });
    const spy = vi.spyOn(net, "subscribePush").mockResolvedValue(undefined);
    const el = document.createElement("div");
    renderPanel(el, state("QUJD"), noop());
    await flush();

    const toggle = el.querySelector(".notify-toggle") as HTMLInputElement;
    toggle.checked = true;
    toggle.dispatchEvent(new Event("change"));
    await flush();

    expect(toggle.checked).toBe(false);
    expect(record.subscribed).toHaveLength(0);
    expect(spy).not.toHaveBeenCalled();
    expect(el.querySelector(".notify-status")?.textContent).toContain("blocked");
  });

  it("a server rejection on toggle ON reverts the toggle and shows prose, not plumbing", async () => {
    installPushMocks({ permission: "granted" });
    vi.spyOn(net, "subscribePush").mockRejectedValue(new Error("Not logged in."));
    const el = document.createElement("div");
    renderPanel(el, state("QUJD"), noop());
    await flush();

    const toggle = el.querySelector(".notify-toggle") as HTMLInputElement;
    toggle.checked = true;
    toggle.dispatchEvent(new Event("change"));
    await flush();

    expect(toggle.checked).toBe(false);
    const status = el.querySelector(".notify-status") as HTMLElement;
    expect(status.textContent).toBe("Not logged in.");
    expect(status.textContent).not.toContain("Request to");
    expect(status.classList.contains("notify-error")).toBe(true);
  });

  it("a server rejection on toggle OFF shows prose, not plumbing", async () => {
    const existing: FakeSub = {
      endpoint: "https://push.example/device-1",
      toJSON: () => ({ keys: { p256dh: "k1", auth: "a1" } }),
      unsubscribe: async () => true
    };
    installPushMocks({ existing });
    vi.spyOn(net, "unsubscribePush").mockRejectedValue(new Error("Could not update notifications — try again."));
    const el = document.createElement("div");
    renderPanel(el, state("QUJD"), noop());
    await flush();

    const toggle = el.querySelector(".notify-toggle") as HTMLInputElement;
    toggle.checked = false;
    toggle.dispatchEvent(new Event("change"));
    await flush();

    const status = el.querySelector(".notify-status") as HTMLElement;
    expect(status.textContent).toBe("Could not update notifications — try again.");
    expect(status.textContent).not.toContain("Request to");
    expect(status.classList.contains("notify-error")).toBe(true);
  });

  it("toggle OFF unsubscribes the device and deletes the server row", async () => {
    const existing: FakeSub = {
      endpoint: "https://push.example/device-1",
      toJSON: () => ({ keys: { p256dh: "k1", auth: "a1" } }),
      unsubscribe: async () => true
    };
    installPushMocks({ existing });
    const spy = vi.spyOn(net, "unsubscribePush").mockResolvedValue(undefined);
    const el = document.createElement("div");
    renderPanel(el, state("QUJD"), noop());
    await flush();

    const toggle = el.querySelector(".notify-toggle") as HTMLInputElement;
    expect(toggle.checked).toBe(true); // restored from the live subscription
    toggle.checked = false;
    toggle.dispatchEvent(new Event("change"));
    await flush();

    expect(spy).toHaveBeenCalledWith("https://push.example/device-1");
    expect(el.querySelector(".notify-status")?.textContent).toContain("off");
  });
});

describe("browser push-service failures become actionable hints (issue #333)", () => {
  it("Chromium's 'push daemon' failure renders the Brave/Chrome hint, not the raw plumbing", async () => {
    // The mocked subscribe rejects the way Brave does with Google services for push disabled —
    // the exact failure Georg's first live toggle use hit with a fully working server.
    const record = installPushMocks({ permission: "granted" });
    const reg = {
      pushManager: {
        getSubscription: async () => null,
        subscribe: async () => { throw new Error("Registration failed - no connection to push daemon"); }
      }
    };
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: { ready: Promise.resolve(reg), register: async () => reg }
    });
    const el = document.createElement("div");
    renderPanel(el, state("QUJD"), noop());
    await flush();

    const toggle = el.querySelector(".notify-toggle") as HTMLInputElement;
    toggle.checked = true;
    toggle.dispatchEvent(new Event("change"));
    await flush();

    expect(toggle.checked).toBe(false);
    const status = el.querySelector(".notify-status") as HTMLElement;
    expect(status.textContent).toContain("Use Google services for push messaging");
    expect(status.textContent).not.toContain("push daemon");
    expect(status.classList.contains("notify-error")).toBe(true);
    expect(record.subscribed).toHaveLength(0);
  });

  it("an unknown subscribe failure still shows its own message", async () => {
    installPushMocks({ permission: "granted" });
    const reg = {
      pushManager: {
        getSubscription: async () => null,
        subscribe: async () => { throw new Error("QuotaExceededError: too many subscriptions"); }
      }
    };
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: { ready: Promise.resolve(reg), register: async () => reg }
    });
    const el = document.createElement("div");
    renderPanel(el, state("QUJD"), noop());
    await flush();

    const toggle = el.querySelector(".notify-toggle") as HTMLInputElement;
    toggle.checked = true;
    toggle.dispatchEvent(new Event("change"));
    await flush();

    expect((el.querySelector(".notify-status") as HTMLElement).textContent).toBe(
      "QuotaExceededError: too many subscriptions"
    );
  });
});
