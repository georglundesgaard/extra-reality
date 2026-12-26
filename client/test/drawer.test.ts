// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { Drawer } from "../src/ui/drawer";

const drawers = new WeakMap<HTMLElement, Drawer>();

function build(renderTab = vi.fn(), onTabShown = vi.fn()) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const drawer = new Drawer(host, { renderTab, onTabShown });
  drawers.set(host, drawer);
  return { host, drawer, renderTab, onTabShown };
}

/** The Drawer built into `host` — lets a helper that only has the host reach its drawer. */
function drawerOf(host: HTMLElement): Drawer {
  const d = drawers.get(host);
  if (!d) throw new Error("no drawer for host");
  return d;
}

describe("Drawer", () => {
  it("builds a ☰ button and starts closed", () => {
    const { host, drawer } = build();
    expect(host.querySelector(".menu-btn")).not.toBeNull();
    expect(drawer.isOpen()).toBe(false);
    expect(drawer.currentTab()).toBeNull();
  });

  it("☰ click opens on the empire tab initially and renders it", () => {
    const { host, drawer, renderTab, onTabShown } = build();
    host.querySelector<HTMLElement>(".menu-btn")!.click();
    expect(drawer.isOpen()).toBe(true);
    expect(drawer.currentTab()).toBe("empire");
    expect(renderTab).toHaveBeenCalledWith("empire", expect.any(HTMLElement));
    expect(onTabShown).toHaveBeenCalledWith("empire");
  });

  it("tab clicks switch content and aria-selected", () => {
    const { host, drawer, renderTab } = build();
    drawer.open();
    const logTab = [...host.querySelectorAll<HTMLElement>(".drawer-tab")].find((t) => t.textContent === "Log")!;
    logTab.click();
    expect(drawer.currentTab()).toBe("log");
    expect(logTab.getAttribute("aria-selected")).toBe("true");
    expect(renderTab).toHaveBeenLastCalledWith("log", expect.any(HTMLElement));
  });

  it("reopens on the last-used tab", () => {
    const { drawer } = build();
    drawer.open("legend");
    drawer.close();
    drawer.open();
    expect(drawer.currentTab()).toBe("legend");
  });

  it("closes via ✕, Escape, and scrim click — each restores focus", () => {
    const { host, drawer } = build();
    const trigger = document.createElement("button");
    document.body.appendChild(trigger);
    for (const closeIt of [
      () => host.querySelector<HTMLElement>(".drawer-close")!.click(),
      () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })),
      () => host.querySelector<HTMLElement>(".drawer-scrim")!.click()
    ]) {
      trigger.focus();
      drawer.open();
      expect(document.activeElement).toBe(host.querySelector(".drawer-close"));
      closeIt();
      expect(drawer.isOpen()).toBe(false);
      expect(document.activeElement).toBe(trigger);
    }
    trigger.remove();
  });

  describe("the unread-news badge is exposed non-visually (issue #431)", () => {
    const menuBtn = (host: HTMLElement): HTMLButtonElement => {
      const btn = host.querySelector<HTMLButtonElement>(".menu-btn");
      if (!btn) throw new Error("no menu button");
      return btn;
    };
    /** The button's accessible name: aria-label overrides its "☰" content. */
    const accessibleName = (host: HTMLElement): string => menuBtn(host).getAttribute("aria-label") ?? "";

    it("says nothing about unread news before a tick lands", () => {
      const { host } = build();
      expect(accessibleName(host)).toBe("Menu");
    });

    it("names the unread report while the badge is up", () => {
      // The visual badge was the ONLY signal, and it is aria-hidden — so on a game whose whole
      // loop is "a tick landed, go read it", a screen-reader user was never told the world moved.
      const { host } = build();
      drawerOf(host).setBadge(true);
      expect(accessibleName(host)).toMatch(/unread/i);
      expect(accessibleName(host)).toContain("Menu");
    });

    it("drops back to the plain name once the news is read", () => {
      const { host, drawer } = build();
      drawer.setBadge(true);
      drawer.setBadge(false);
      expect(accessibleName(host)).toBe("Menu");
    });

    it("is idempotent — a second unread tick does not accumulate on the name", () => {
      // setBadge(true) fires on every tick whose report is unread, so this runs repeatedly.
      const { host, drawer } = build();
      drawer.setBadge(true);
      const once = accessibleName(host);
      drawer.setBadge(true);
      drawer.setBadge(true);
      expect(accessibleName(host)).toBe(once);
    });

    it("leaves the visual badge and its lifecycle exactly as they were", () => {
      // Issue step 3: this change is additive. The dot, its hidden toggle, and its aria-hidden
      // (the name now carries the meaning, so the dot must stay out of the tree) are untouched.
      const { host, drawer } = build();
      const badge = host.querySelector<HTMLElement>(".menu-badge")!;
      expect(badge.hidden).toBe(true);
      expect(badge.getAttribute("aria-hidden")).toBe("true");
      drawer.setBadge(true);
      expect(badge.hidden).toBe(false);
      expect(badge.getAttribute("aria-hidden")).toBe("true");
      drawer.setBadge(false);
      expect(badge.hidden).toBe(true);
    });

    /**
     * #627: release notes are a second thing the dot can mean. One dot, one button — so the NAME
     * is what has to distinguish them, and it has to keep working when both are unread at once.
     */
    it("names new release notes when that is what is unread", () => {
      const { host, drawer } = build();
      drawer.setBadge(true, "news");
      expect(accessibleName(host)).toBe("Menu — new release notes");
    });

    it("names both when both are unread, and one dot still covers them", () => {
      const { host, drawer } = build();
      drawer.setBadge(true, "report");
      drawer.setBadge(true, "news");
      expect(accessibleName(host)).toBe("Menu — unread report, new release notes");
      expect(host.querySelectorAll(".menu-badge")).toHaveLength(1);
      expect(host.querySelector<HTMLElement>(".menu-badge")!.hidden).toBe(false);
    });

    it("keeps the dot up while either source is still unread", () => {
      // Reading the Log must not clear a badge that the News tab has also raised — the two
      // sources are cleared by two different tabs.
      const { host, drawer } = build();
      drawer.setBadge(true, "report");
      drawer.setBadge(true, "news");
      drawer.setBadge(false, "report");
      expect(host.querySelector<HTMLElement>(".menu-badge")!.hidden).toBe(false);
      expect(accessibleName(host)).toBe("Menu — new release notes");
      drawer.setBadge(false, "news");
      expect(host.querySelector<HTMLElement>(".menu-badge")!.hidden).toBe(true);
      expect(accessibleName(host)).toBe("Menu");
    });

    it("defaults to the report source, so every existing call site still means what it said", () => {
      const { host, drawer } = build();
      drawer.setBadge(true);
      expect(accessibleName(host)).toBe("Menu — unread report");
    });

    it("adds no live region — the badge is a standing state, not an announcement", () => {
      // Deliberate: see the PR body. A polite live region would fire once per tick and is gone if
      // missed; the name is there whenever the user reaches the button.
      const { host } = build();
      expect(host.querySelector("[aria-live]")).toBeNull();
    });
  });

  it("offers a News tab after Legend, and shows it like any other (issue #627)", () => {
    const { host, drawer, renderTab, onTabShown } = build();
    const labels = [...host.querySelectorAll(".drawer-tab")].map((n) => n.textContent);
    expect(labels).toEqual(["Empire", "Log", "Legend", "News"]);

    host.querySelector<HTMLElement>(".menu-btn")!.click();
    [...host.querySelectorAll<HTMLElement>(".drawer-tab")].find((n) => n.textContent === "News")!.click();

    expect(drawer.currentTab()).toBe("news");
    expect(renderTab).toHaveBeenCalledWith("news", expect.any(HTMLElement));
    expect(onTabShown).toHaveBeenCalledWith("news");
  });

  it("refresh re-renders only while open; setBadge toggles the dot", () => {
    const { host, drawer, renderTab } = build();
    drawer.refresh();
    expect(renderTab).not.toHaveBeenCalled();
    drawer.open("log");
    renderTab.mockClear();
    drawer.refresh();
    expect(renderTab).toHaveBeenCalledWith("log", expect.any(HTMLElement));
    drawer.setBadge(true);
    expect(host.querySelector(".menu-badge:not([hidden])")).not.toBeNull();
    drawer.setBadge(false);
    expect(host.querySelector(".menu-badge:not([hidden])")).toBeNull();
  });
});
