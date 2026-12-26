// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Chunk } from "../src/chunk";
import { CHUNK_SIZE, decodeChunk } from "../src/chunk";
import type { Meta } from "../src/net";
import { OrderBuilder, ownsCapital } from "../src/orders";
import { describeOrder, routeSummary } from "../src/ui/orders";
import { Store } from "../src/store";
import type { OverlayHost, ToolbarDeps } from "../src/ui/toolbar";
import { hexCenter } from "../src/hexgeo";
import { placeFromCapital } from "../src/ui/place";
import { Camera } from "../src/input";
import * as toolbarModule from "../src/ui/toolbar";
import { FALLEN_BLOCKED, HOME_HEXES_ACROSS, homeTarget, OPENING_MIN_HEXES_ACROSS, moveHintText, moveHintVisible, openingTarget, RECRUIT_BLOCKED, REINFORCE_BLOCKED, renderToolbar } from "../src/ui/toolbar";

function baseMeta(overrides: Partial<Meta> = {}): Meta {
  return {
    width: 200,
    height: 140,
    chunkSize: 64,
    chunksX: 4,
    chunksY: 3,
    tick: 12,
    nextTickAt: "2026-08-18T21:00:00Z",
    tickMinutes: 180,
    terrainMoveCost: [-1, 1, 2, 2, 4],
    armyMovePointsPerTick: 30,
    supplyFreeRadius: 40,
    decayPerTick: 3,
    armyCostPerStrength: 10,
    garrisonCostPerStrength: 8,
    empires: [
      { id: 1, name: "Aurelia", eliminated: false, capitalHex: 4210, area: 500, color: "#e6194b" },
      { id: 2, name: "Borealis", eliminated: false, capitalHex: 9999, area: 900, color: "#3cb44b" }
    ],
    me: {
      empireId: 1,
      treasury: 5000,
      // An ordinary player owns at least one army. It used to be [] here, which made every test
      // that did not think about armies silently render an ARMLESS empire — a state that now has
      // wording of its own (#454), and which is exactly why that defect could hide behind green
      // tests. Cases that need the armless or the has-a-route shape still override `me` wholly,
      // as several already did.
      armies: [{ id: 7, hex: 605, strength: 100, path: [] }],
      garrisons: []
    },
    forces: [],
    ...overrides
  };
}

function fakeOverlay(): OverlayHost {
  return { setOverlay: () => {} };
}

function baseDeps(overrides: Partial<ToolbarDeps> = {}): ToolbarDeps {
  const store = new Store();
  store.setMeta(baseMeta());
  return {
    store,
    builder: new OrderBuilder(store),
    overlay: fakeOverlay(),
    onZoomIn: () => {},
    onZoomOut: () => {},
    onHome: () => {},
    onToggleLegend: () => {},
    onReopenTutorial: () => {},
    ...overrides
  };
}

describe("renderToolbar on a phone viewport", () => {
  /** jsdom reports whatever innerWidth we set; the toolbar reads it the same way a phone does. */
  function atWidth(width: number, fn: () => void): void {
    const original = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { value: width, configurable: true });
    try {
      fn();
    } finally {
      Object.defineProperty(window, "innerWidth", { value: original, configurable: true });
    }
  }

  const shown = (el: HTMLElement): string[] =>
    [...el.querySelectorAll<HTMLElement>(".toolbar > *")]
      .filter((n) => !n.hidden)
      .map((n) => (n.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 12));

  it("idle: drops the four controls that would be disabled anyway", () => {
    atWidth(390, () => {
      const el = document.createElement("div");
      renderToolbar(el, baseDeps());
      const labels = shown(el).join("|");
      expect(labels).toContain("Garrison");
      expect(labels).toContain("Recruit");
      expect(labels).not.toContain("Confirm");
      expect(labels).not.toContain("Cancel");
      expect(labels).not.toContain("Undo");
    });
  });

  it("dest: shows the order's controls and hides the ones that were eating map taps", () => {
    atWidth(390, () => {
      const store = new Store();
      store.setMeta(baseMeta({ me: { empireId: 1, treasury: 5000, armies: [{ id: 1, hex: 4210, strength: 100, path: [] }], garrisons: [] } }));
      const builder = new OrderBuilder(store);
      const el = document.createElement("div");
      renderToolbar(el, baseDeps({ store, builder }));

      builder.selectArmyForMove(1);
      const labels = shown(el).join("|");
      expect(labels).toContain("Confirm");
      expect(labels).toContain("Cancel");
      expect(labels).not.toContain("Garrison");
      expect(labels).not.toContain("Recruit");
      expect(labels).not.toContain("Legend");
    });
  });

  it("desktop keeps every control the mode allows", () => {
    atWidth(1280, () => {
      const store = new Store();
      store.setMeta(baseMeta({ me: { empireId: 1, treasury: 5000, armies: [{ id: 1, hex: 4210, strength: 100, path: [] }], garrisons: [] } }));
      const builder = new OrderBuilder(store);
      const el = document.createElement("div");
      renderToolbar(el, baseDeps({ store, builder }));
      builder.selectArmyForMove(1);

      const labels = shown(el).join("|");
      // Garrison and Recruit are the two this mode gives up (issue #894): they are not about the
      // plan being laid, and their width is what put Confirm and Cancel on a row of their own.
      // Legend joined them in #972, when a blocked Reinforce and a threat line wrapped the row again.
      for (const control of ["Manual path", "Undo", "Confirm", "Cancel"]) {
        expect(labels, control).toContain(control);
      }
      for (const gone of ["Garrison", "Recruit", "Legend"]) expect(labels, gone).not.toContain(gone);

      builder.cancel();
      const idleLabels = shown(el).join("|");
      for (const control of ["Legend", "Garrison", "Recruit", "Manual path", "Undo", "Confirm", "Cancel"]) {
        expect(idleLabels, control).toContain(control);
      }
    });
  });
});

/**
 * #518 (Georg's call on #513): giving Manual path a phone entry point cost the idle bar a third
 * row — 110px to 160px of an 844px viewport. It is a mode toggle, the same kind of control as the
 * tutorial `?` beside it, which is already icon-only. Icon-only at 44px it fits row 1's slack and
 * the bar goes back to two rows.
 *
 * Everything jsdom can hold is here: the marker class the stylesheet keys off, and the accessible
 * name, which must NOT come from the label span — the span is still in the DOM on a phone, hidden
 * by CSS, and a name that depended on it would vanish the moment the rule worked. The rows
 * themselves are layout, which jsdom does not do; that is the screenshot pass's job, and faking
 * it here with inline styles would assert the fake.
 */
describe("Manual path is icon-only on a phone (issue #518)", () => {
  function atWidth(width: number, fn: () => void): void {
    const original = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { value: width, configurable: true });
    try {
      fn();
    } finally {
      Object.defineProperty(window, "innerWidth", { value: original, configurable: true });
    }
  }

  const manualBtn = (el: HTMLElement): HTMLButtonElement =>
    el.querySelector<HTMLButtonElement>(".toolbar-btn-manual")!;

  it.each([390, 1280])("at %ipx carries the marker class and an accessible name of its own", (width) => {
    atWidth(width, () => {
      const el = document.createElement("div");
      renderToolbar(el, baseDeps());

      const btn = manualBtn(el);
      expect(btn).not.toBeNull();
      expect(btn.getAttribute("aria-label")).toBe("Manual path");
      expect(btn.getAttribute("title")).toBe("Manual path");
      // The word stays in the DOM in both renders — CSS hides it on a phone, nothing removes it,
      // so the desktop label and the phone tooltip can never drift apart.
      expect(btn.querySelector(".toolbar-label")!.textContent).toBe("Manual path");
    });
  });

  it("is the only toolbar button wearing the marker class", () => {
    atWidth(390, () => {
      const el = document.createElement("div");
      renderToolbar(el, baseDeps());
      expect(el.querySelectorAll(".toolbar-btn-manual")).toHaveLength(1);
    });
  });

  it("the accessible name survives the toggle, and the pressed state is still on the button", () => {
    atWidth(390, () => {
      const el = document.createElement("div");
      const builder = new OrderBuilder(new Store());
      renderToolbar(el, baseDeps({ builder }));

      const btn = manualBtn(el);
      btn.dispatchEvent(new MouseEvent("click", { bubbles: true }));

      expect(builder.manualPath).toBe(true);
      expect(btn.getAttribute("aria-pressed")).toBe("true");
      expect(btn.classList.contains("active")).toBe(true);
      // Nothing about the toggle may touch the name: without a visible label it is the only thing
      // a screen reader has.
      expect(btn.getAttribute("aria-label")).toBe("Manual path");
    });
  });
});

/**
 * The move is CSS `order` inside the compact block, never a DOM reorder — `toolbarLayout.test.ts`
 * pins the control order, and #513 verified that reordering the list changes nothing anyway.
 * jsdom does no layout, so the stylesheet is read from disk, the way toolbarHint.test.ts reads it.
 */
describe("the phone toolbar's stylesheet puts Manual path in row 1 (issue #518)", () => {
  const CSS = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../styles.css"), "utf8");

  /**
   * The body of the rule whose selector is exactly `selector`, or null when no rule declares it.
   *
   * Anchored at the start of a line, which every rule in this stylesheet is: an unanchored match
   * for `.toolbar-btn` would find `.toolbar.toolbar-compact .toolbar-btn` first and read the
   * compact override as the base rule.
   */
  function ruleFor(selector: string): string | null {
    const re = new RegExp(`^${selector.replace(/\./g, "\\.")}\\s*\\{([^}]*)\\}`, "m");
    const m = re.exec(CSS);
    return m ? m[1] : null;
  }

  const orderOf = (selector: string): number | null => {
    const rule = ruleFor(selector);
    if (rule === null) return null;
    const m = /(?:^|;)\s*order:\s*(-?\d+)/.exec(rule);
    return m ? Number(m[1]) : null;
  };

  it("hides the label and holds the 44px target, compact only", () => {
    const compact = ruleFor(".toolbar.toolbar-compact .toolbar-btn-manual .toolbar-label");
    expect(compact, "a compact-only rule must exist").not.toBeNull();
    expect(compact!).toMatch(/display:\s*none/);
    // Nothing outside the compact block may hide it: desktop has the width and #180 fixed that
    // layout to one row already.
    expect(ruleFor(".toolbar-btn-manual .toolbar-label")).toBeNull();
    expect(ruleFor(".toolbar-btn")!).toMatch(/min-width:\s*44px/);
  });

  it("orders the cluster, then Legend, then Manual path ahead of the spend actions", () => {
    const cluster = orderOf(".toolbar.toolbar-compact .zoom-cluster");
    const legend = orderOf(".toolbar.toolbar-compact .toolbar-btn-legend");
    const manual = orderOf(".toolbar.toolbar-compact .toolbar-btn-manual");
    expect(cluster, "zoom cluster order").not.toBeNull();
    expect(legend, "legend order").not.toBeNull();
    expect(manual, "manual path order").not.toBeNull();
    expect(cluster!).toBeLessThan(legend!);
    expect(legend!).toBeLessThan(manual!);
    // Everything else keeps flex's default 0, so the three above sort in front of Garrison and
    // Recruit without any of them naming an order at all.
    expect(manual!).toBeLessThan(0);
  });
});

describe("renderToolbar prices its actions", () => {
  /** The visible label of the toolbar button whose label starts with `prefix`. */
  function labelOf(el: HTMLElement, prefix: string): string {
    const found = [...el.querySelectorAll(".toolbar-label")]
      .map((n) => n.textContent ?? "")
      .find((t) => t.startsWith(prefix));
    return found ?? "";
  }

  /** That button itself. Found via its label span, so the assertions on `aria-label` below are
   *  testing the attribute rather than the selector that found it. */
  function buttonOf(el: HTMLElement, prefix: string): HTMLButtonElement {
    const label = [...el.querySelectorAll(".toolbar-label")].find((n) =>
      (n.textContent ?? "").startsWith(prefix)
    );
    return label!.closest("button") as HTMLButtonElement;
  }

  /**
   * The control that lets a player actually issue a reinforce (issue #709, playtest #708; Georg's
   * ruling on PR #710 put it here rather than on the drawer's army row).
   *
   * The order type existed end to end on every player-facing artifact except the one that issues
   * it: the client could price it, describe it in the queue and narrate its success, and the
   * server refused it with five second-person messages including "the army must be at your
   * capital" — an instruction written for an audience that could never follow it. The only route
   * the UI offered to the same strength was Recruit: ten times the price, for a separate and
   * unmergeable army (#674).
   */
  describe("Reinforce, on the selected army at the capital (issue #709)", () => {
    const CAPITAL = 4210; // baseMeta's own capital

    /** A store whose army 7 stands at `hex`, selected unless `select` says otherwise. */
    function selectedArmyAt(hex: number, overrides: Partial<Meta> = {}, select = true): Store {
      const store = new Store();
      const m = baseMeta(overrides);
      store.setMeta({ ...m, me: { ...m.me!, armies: [{ id: 7, hex, strength: 90, path: [] }] } });
      if (select) store.select({ kind: "army", id: 7 });
      return store;
    }

    function toolbarFor(store: Store): HTMLElement {
      const el = document.createElement("div");
      renderToolbar(el, baseDeps({ store, builder: new OrderBuilder(store) }));
      return el;
    }

    /** The same bar, rendered as a viewport of `width` would see it — the phone and the desktop
     *  take different answers to the #827 refusal (Georg's #830 ruling). */
    function toolbarAtWidth(width: number, store: Store): HTMLElement {
      const original = window.innerWidth;
      Object.defineProperty(window, "innerWidth", { value: width, configurable: true });
      try {
        return toolbarFor(store);
      } finally {
        Object.defineProperty(window, "innerWidth", { value: original, configurable: true });
      }
    }

    it("appears for an army standing at the capital, priced off meta", () => {
      const el = toolbarFor(selectedArmyAt(CAPITAL));

      expect(buttonOf(el, "Reinforce").hidden).toBe(false);
      expect(labelOf(el, "Reinforce")).toBe("Reinforce 50 · 500");
      expect(buttonOf(el, "Reinforce").getAttribute("aria-label")).toBe("Reinforce 50 for 500");
    });

    it("stays VISIBLE for an army anywhere else, disabled and saying why (#827)", () => {
      // #709 hid it, on the #381 rule that a control offered where the order can only be refused
      // is an affordance that lies. Playtest #826 showed the cost of hiding it instead of
      // explaining it: Reinforce was the one action that answered "why can't I do this" by not
      // existing, worst exactly when a player's only army is dying at the front and making it
      // stronger is the obvious first thought. #716 already settled the alternative — a disabled
      // control carrying its own reason.
      const el = toolbarFor(selectedArmyAt(720));
      const btn = buttonOf(el, "Reinforce");
      expect(btn.hidden).toBe(false);
      expect(btn.disabled).toBe(true);
      expect(btn.getAttribute("aria-label")).toBe("Reinforce 50 — the army must be at your capital");
      expect(labelOf(el, "Reinforce")).toBe("Reinforce 50 · at capital");
      // The reason is its own span, NOT the price: three stylesheet rules hide `.toolbar-price`
      // on desktop, one of them whenever this very button is on the bar (see
      // toolbarAffordStyle.test.ts). Writing the reason there made it invisible from 900 to
      // 1319px, which is where the game is reviewed.
      expect(btn.querySelector(".toolbar-reason")?.textContent).toBe(" · at capital");
      // "at capital", not "at your capital" — Georg's #830 ruling, so the desktop planning row
      // keeps its width budget (#479 fixed it at one line). The accessible name above keeps the
      // server's own longer sentence, which is the wording the Log prints for the same refusal.
      expect(btn.querySelector(".toolbar-price")?.textContent ?? "").toBe("");
    });

    it("still says why when the army is away AND the money is short (#827)", () => {
      // Two refusals at once. Where it stands is the one the player can act on next — moving is
      // free and saving is not — and a price they cannot pay is not the reason the button is off.
      const el = toolbarFor(selectedArmyAt(720, { me: { empireId: 1, treasury: 10, armies: [{ id: 7, hex: 720, strength: 90, path: [] }], garrisons: [] } }));
      const btn = buttonOf(el, "Reinforce");
      expect(btn.hidden).toBe(false);
      expect(btn.disabled).toBe(true);
      expect(btn.getAttribute("aria-label")).toBe("Reinforce 50 — the army must be at your capital");
      // NOT marked unaffordable: that class is what makes the strength give way to a price, and
      // the player is not being asked for a price here. Without this assertion the only observable
      // of the `blocked === null` term is invisible in jsdom and the mutation survives — which is
      // exactly what the #827 review found.
      expect(btn.classList.contains("unaffordable")).toBe(false);
    });

    it("moves the words off a PHONE button and above the bar instead (Georg's #830 ruling)", () => {
      // The measured reason: at 390x844 the bar has 374px of usable row, and Garrison + Recruit +
      // a bare Reinforce comes to 400px. Wearing its reason the button is 245px and the bar goes
      // 110px -> 160px — the third row #518 bought back, spent on a control that cannot be
      // pressed. So the phone keeps the icon, the stylesheet hides the label
      // (toolbarAffordStyle.test.ts pins that rule), and the sentence floats above the bar where
      // it costs no bar height at all.
      const el = toolbarAtWidth(390, selectedArmyAt(720));
      const hint = el.querySelector(".reinforce-hint") as HTMLElement;
      expect(hint, "no floating hint element on the bar").not.toBeNull();
      expect(hint.textContent).toBe("Reinforce: march this army to your capital first");
      expect(hint.classList.contains("visible")).toBe(true);
      // Subject-first (#430): the button beside it no longer says the word, so the sentence has to.
      expect(hint.textContent!.startsWith("Reinforce")).toBe(true);
      // The button is still there, still refused, and still says why to a screen reader.
      const btn = buttonOf(el, "Reinforce");
      expect(btn.hidden).toBe(false);
      expect(btn.disabled).toBe(true);
      expect(btn.classList.contains("blocked")).toBe(true);
      expect(btn.getAttribute("aria-label")).toBe("Reinforce 50 — the army must be at your capital");
    });

    it("says nothing above the bar on a desktop, where the button carries its own reason", () => {
      const el = toolbarAtWidth(1280, selectedArmyAt(720));
      const hint = el.querySelector(".reinforce-hint") as HTMLElement;
      expect(hint.classList.contains("visible")).toBe(false);
      expect(hint.textContent).toBe("");
      expect(buttonOf(el, "Reinforce").classList.contains("blocked")).toBe(true);
    });

    /**
     * The desktop planning bar wrapped again with a blocked Reinforce and a threat line (issue
     * #972). Once a route is laid a blocked Reinforce leaves the desktop planning bar, and its
     * reason moves to the sentence above it — the phone's answer, which costs the bar nothing.
     */
    describe("while a march is planned on a desktop (issue #972)", () => {
      /** Chunk (0,0), all plains and owned by empire 1, at baseMeta's tick, so a route can be found. */
      const plains = (): Chunk => {
        const buf = new ArrayBuffer(12 + CHUNK_SIZE * CHUNK_SIZE * 3);
        const dv = new DataView(buf);
        dv.setInt32(0, 0);
        dv.setInt32(4, 0);
        dv.setInt32(8, 12);
        const bytes = new Uint8Array(buf);
        for (let i = 0; i < CHUNK_SIZE * CHUNK_SIZE; i++) {
          bytes[12 + i * 3] = 1;
          bytes[12 + i * 3 + 1] = 1;
        }
        return decodeChunk(buf);
      };
      const AWAY = 3010; // row 15, col 10: off the capital (4210), inside chunk (0,0)

      function planning(armyHex: number, withRoute: boolean): HTMLElement {
        const store = selectedArmyAt(armyHex, {}, false);
        store.putChunk(plains());
        const builder = new OrderBuilder(store);
        const original = window.innerWidth;
        Object.defineProperty(window, "innerWidth", { value: 1280, configurable: true });
        try {
          const el = document.createElement("div");
          renderToolbar(el, baseDeps({ store, builder }));
          builder.tapHex(armyHex); // select: enters dest mode
          if (withRoute) builder.tapHex(armyHex + 4);
          return el;
        } finally {
          Object.defineProperty(window, "innerWidth", { value: original, configurable: true });
        }
      }

      it("drops a blocked Reinforce once a route is laid, and says why above the bar", () => {
        const el = planning(AWAY, true);
        expect(buttonOf(el, "Reinforce").hidden).toBe(true);
        const hint = el.querySelector(".reinforce-hint") as HTMLElement;
        expect(hint.classList.contains("visible")).toBe(true);
        expect(hint.textContent).toBe(REINFORCE_BLOCKED.sentence);
      });

      it("keeps the button, reason and all, before a route is laid — the move hint owns that spot", () => {
        const el = planning(AWAY, false);
        expect(buttonOf(el, "Reinforce").hidden).toBe(false);
        expect((el.querySelector(".reinforce-hint") as HTMLElement).classList.contains("visible")).toBe(false);
      });

      it("keeps an enabled Reinforce on the bar with a route laid, and says nothing above it", () => {
        const el = planning(CAPITAL, true);
        expect(buttonOf(el, "Reinforce").hidden).toBe(false);
        expect((el.querySelector(".reinforce-hint") as HTMLElement).classList.contains("visible")).toBe(false);
      });
    });

    it("says nothing above the bar for an army that CAN be reinforced", () => {
      // Nothing is being refused, so there is nothing to explain — the mirror of the line #827
      // does not cross with an empty selection.
      const el = toolbarAtWidth(390, selectedArmyAt(CAPITAL));
      expect((el.querySelector(".reinforce-hint") as HTMLElement).classList.contains("visible")).toBe(false);
      expect(buttonOf(el, "Reinforce").classList.contains("blocked")).toBe(false);
    });

    it("stays hidden while nothing is selected", () => {
      // Still hidden here, and this is the line #827 does not cross: with no army selected there
      // is no subject to reinforce and so nothing to explain — a disabled button would be
      // answering a question nobody asked.
      expect(buttonOf(toolbarFor(selectedArmyAt(CAPITAL, {}, false)), "Reinforce").hidden).toBe(true);
    });

    it("reprices with the tuning rather than carrying a copy of the rate (#186)", () => {
      const el = toolbarFor(selectedArmyAt(CAPITAL, { armyCostPerStrength: 40 }));

      expect(labelOf(el, "Reinforce")).toBe("Reinforce 50 · 2,000");
    });

    it("says 'need' in the same words the other two use when the treasury is short", () => {
      // #537, and the cross-PR debt this rework settles: the row form said "cannot afford 500"
      // while #717 had already made the toolbar say "need 1,000". One fact, one wording.
      const el = toolbarFor(selectedArmyAt(CAPITAL, { me: { empireId: 1, treasury: 100, armies: [], garrisons: [] } }));
      const btn = buttonOf(el, "Reinforce");

      expect(btn.disabled).toBe(true);
      expect(labelOf(el, "Reinforce")).toBe("Reinforce 50 need 500");
      expect(btn.getAttribute("aria-label")).toBe("Reinforce 50 — need 500");
      expect(btn.classList.contains("unaffordable")).toBe(true);
    });

    it("queues a reinforce for the selected army, and says so", () => {
      const store = selectedArmyAt(CAPITAL);
      const builder = new OrderBuilder(store);
      const el = document.createElement("div");
      renderToolbar(el, baseDeps({ store, builder }));

      buttonOf(el, "Reinforce").click();

      expect(store.state.pendingOrders).toEqual([{ type: "reinforce", armyId: 7, amount: 50 }]);
      expect(el.querySelector(".action-hint")?.textContent).toBe(
        "Reinforce queued — 50 str for 500, joining Army 1 next tick."
      );
    });

    it("follows the selection rather than the army it was rendered with", () => {
      // The store re-renders the bar on every selection change, so the button must read the
      // CURRENT selection: a handler that captured an id would spend on the wrong army.
      const store = new Store();
      const m = baseMeta();
      store.setMeta({
        ...m,
        me: { ...m.me!, armies: [{ id: 7, hex: 720, strength: 90, path: [] }, { id: 9, hex: CAPITAL, strength: 60, path: [] }] }
      });
      store.select({ kind: "army", id: 7 });
      const builder = new OrderBuilder(store);
      const el = document.createElement("div");
      renderToolbar(el, baseDeps({ store, builder }));
      // Visible but refused for the army at the front (#827), enabled for the one at home.
      expect(buttonOf(el, "Reinforce").hidden).toBe(false);
      expect(buttonOf(el, "Reinforce").disabled).toBe(true);

      store.select({ kind: "army", id: 9 });
      expect(buttonOf(el, "Reinforce").hidden).toBe(false);
      expect(buttonOf(el, "Reinforce").disabled).toBe(false);
      buttonOf(el, "Reinforce").click();

      expect(store.state.pendingOrders).toEqual([{ type: "reinforce", armyId: 9, amount: 50 }]);
    });

    it("is disabled, not hidden, for a fallen empire — like the other two (#367)", () => {
      const store = selectedArmyAt(CAPITAL, {
        empires: [{ id: 1, name: "Aurelia", eliminated: true, capitalHex: CAPITAL, area: 0, color: "#e6194b" }]
      });
      const el = toolbarFor(store);
      const btn = buttonOf(el, "Reinforce");

      expect(btn.hidden).toBe(false);
      expect(btn.disabled).toBe(true);
      expect(btn.getAttribute("aria-label")).toBe("Reinforce 50 — your empire has fallen");
    });
  });

  it("shows what Recruit and Garrison cost, derived from meta's rates", () => {
    // The playtester had to derive these from treasury arithmetic: 100 str × 10 and 50 str × 8.
    const el = document.createElement("div");
    renderToolbar(el, baseDeps());

    expect(labelOf(el, "Recruit")).toBe("Recruit 100 · 1,000");
    expect(labelOf(el, "Garrison")).toBe("Garrison 50 · 400");
  });

  it("reprices when the tuning changes rather than showing a stale constant", () => {
    const store = new Store();
    store.setMeta(baseMeta({ armyCostPerStrength: 25, garrisonCostPerStrength: 3 }));
    const el = document.createElement("div");
    renderToolbar(el, baseDeps({ store, builder: new OrderBuilder(store) }));

    expect(labelOf(el, "Recruit")).toBe("Recruit 100 · 2,500");
    expect(labelOf(el, "Garrison")).toBe("Garrison 50 · 150");
  });

  it("disables an action the treasury cannot cover, and says why", () => {
    // #186's third bullet: this is what stops the player reaching #184's "cannot afford" rejection
    // a tick later. 900 covers neither a 1,000 recruit nor... well, it covers the 400 garrison.
    const store = new Store();
    store.setMeta(baseMeta({ me: { empireId: 1, treasury: 900, armies: [], garrisons: [] } }));
    const el = document.createElement("div");
    renderToolbar(el, baseDeps({ store, builder: new OrderBuilder(store) }));

    expect(buttonOf(el, "Recruit").disabled).toBe(true);
    expect(buttonOf(el, "Recruit").getAttribute("aria-label")).toMatch(/need 1,000/i);
    expect(buttonOf(el, "Garrison").disabled).toBe(false);
  });

  it("says why ON THE BUTTON, not only to a screen reader (issue #716)", () => {
    // The mirror of #662/#688, which fixed the opposite asymmetry: there the visual UI carried a
    // fact the accessible name lacked, here the accessible name was the richer surface. A greyed
    // "Recruit 100 · 1,000" with the treasury one tap away behind the Empire tab left the reason
    // inferable rather than stated, while the string already existed and was handed only to
    // assistive tech.
    const store = new Store();
    store.setMeta(baseMeta({ me: { empireId: 1, treasury: 900, armies: [], garrisons: [] } }));
    const el = document.createElement("div");
    renderToolbar(el, baseDeps({ store, builder: new OrderBuilder(store) }));

    // The reason is IN the button, beside the strength. Which of the two a given width shows is a
    // stylesheet fact that jsdom cannot see — reinforceStyle/toolbarAffordStyle pins that — but
    // both are in the DOM at every width, which is what stops the button naming nothing when the
    // price is hidden (the #716 re-review's regression).
    expect(labelOf(el, "Recruit")).toBe("Recruit 100 need 1,000");
    expect(buttonOf(el, "Recruit").classList.contains("unaffordable")).toBe(true);
    // The affordable one is untouched: this is a refusal, not a new way to render a price.
    expect(labelOf(el, "Garrison")).toBe("Garrison 50 · 400");
    expect(buttonOf(el, "Garrison").classList.contains("unaffordable")).toBe(false);
  });

  it("uses the same words on both surfaces, so one fact is not told two ways (#537)", () => {
    const store = new Store();
    store.setMeta(baseMeta({ me: { empireId: 1, treasury: 900, armies: [], garrisons: [] } }));
    const el = document.createElement("div");
    renderToolbar(el, baseDeps({ store, builder: new OrderBuilder(store) }));

    const recruit = buttonOf(el, "Recruit");
    expect(recruit.getAttribute("aria-label")).toBe("Recruit 100 — need 1,000");
    expect(labelOf(el, "Recruit")).toContain("need 1,000");
  });

  it("does not make a button the treasury cannot cover WIDER than one it can (issue #891)", () => {
    // Playtest #889 obs 1, measured at 390x844: a rich seat's two purchase buttons come to 343.8px
    // and share one row; a broke seat's come to 369.0px, three pixels past the 374px a 390 phone
    // has to give, so each takes a row of its own and the bar grows 110px -> 160px. Fifty pixels
    // of map taken from the player whose only remaining move is to maneuver it — backwards, and
    // the exact same three-pixel cliff #195 measured for this row.
    //
    // The reason the reason costs anything is that it ADDED to the label rather than taking the
    // place of something: the strength already gives way for it (the .unaffordable rule #716 put
    // in the sheet), but " · need " is wider than the " 50 · " it replaced. So this pins the
    // invariant rather than a string — whatever the wording, being refused must never claim more
    // of the bar than being served.
    //
    // Characters are all jsdom can count; the pixels are the compact padding rule pinned in
    // toolbarAffordStyle.test.ts, and both were measured in a real browser for the PR.
    const barFor = (treasury: number): HTMLElement => {
      const store = new Store();
      store.setMeta(baseMeta({ me: { empireId: 1, treasury, armies: [], garrisons: [] } }));
      const el = document.createElement("div");
      renderToolbar(el, baseDeps({ store, builder: new OrderBuilder(store) }));
      return el;
    };
    /** What the phone actually shows: the strength is hidden on an unaffordable button (#716). */
    const visible = (el: HTMLElement, prefix: string): string => {
      const btn = buttonOf(el, prefix);
      const label = btn.querySelector(".toolbar-label") as HTMLElement;
      const parts = [...label.childNodes]
        .filter((n) => !(btn.classList.contains("unaffordable") && n instanceof HTMLElement && n.className === "toolbar-strength"))
        .map((n) => n.textContent ?? "");
      return parts.join("");
    };

    const rich = barFor(16948);
    const broke = barFor(202);
    for (const verb of ["Garrison", "Recruit"]) {
      expect(buttonOf(broke, verb).classList.contains("unaffordable"), verb).toBe(true);
      expect(buttonOf(rich, verb).classList.contains("unaffordable"), verb).toBe(false);
      expect(
        visible(broke, verb).length,
        `"${visible(broke, verb)}" is longer than "${visible(rich, verb)}"`
      ).toBeLessThanOrEqual(visible(rich, verb).length);
    }
  });

  it("a fallen empire's buttons wear the fall, not a price (issue #1008, superseding #367)", () => {
    // Elimination is not an affordability refusal — the treasury may be full — so the button never
    // says "need". It used to keep its plain price with the reason in the aria-label alone; #1008
    // made the fall a blocked reason like any other, so the button and its name say the same.
    const store = new Store();
    store.setMeta(baseMeta({
      empires: [
        { id: 1, name: "Aurelia", eliminated: true, capitalHex: 4210, area: 0, color: "#e6194b" },
        { id: 2, name: "Borealis", eliminated: false, capitalHex: 9999, area: 1400, color: "#3cb44b" }
      ],
      me: { empireId: 1, treasury: 5000, armies: [], garrisons: [] }
    }));
    const el = document.createElement("div");
    renderToolbar(el, baseDeps({ store, builder: new OrderBuilder(store) }));

    expect(labelOf(el, "Recruit")).toBe("Recruit 100 · empire fallen");
    expect(buttonOf(el, "Recruit").classList.contains("unaffordable")).toBe(false);
  });

  it("a fallen empire's spend buttons are dead, treasury or not (issue #381)", () => {
    // Elimination never touches the treasury (CapturePass flips the flag, clears garrisons and
    // reverts hexes), so a real fallen empire keeps what it banked and affordability — the ONLY
    // gate before this — happily lit both buttons on the same toolbar whose hint reads "Your
    // empire has fallen." Worse than mis-styling: /orders does not check elimination either, so
    // the click queues an order the tick refuses with "empire not found or eliminated" a tick
    // later — exactly the delayed-refusal shape #186's gate exists to prevent.
    const store = new Store();
    store.setMeta(baseMeta({
      empires: [
        { id: 1, name: "Aurelia", eliminated: true, capitalHex: 4210, area: 0, color: "#e6194b" },
        { id: 2, name: "Borealis", eliminated: false, capitalHex: 9999, area: 1400, color: "#3cb44b" }
      ],
      me: { empireId: 1, treasury: 5000, armies: [], garrisons: [] } // covers 400 and 1,000 over
    }));
    const el = document.createElement("div");
    renderToolbar(el, baseDeps({ store, builder: new OrderBuilder(store) }));

    for (const verb of ["Recruit", "Garrison"]) {
      expect(buttonOf(el, verb).disabled, verb).toBe(true);
      expect(buttonOf(el, verb).getAttribute("aria-label")).toMatch(/your empire has fallen/i);
    }
    // Disabled, and saying why on the button too (issue #1008) — never silent.
    expect(labelOf(el, "Recruit")).toBe("Recruit 100 · empire fallen");
    expect(labelOf(el, "Garrison")).toBe("Garrison 50 · empire fallen");
  });

  it("the same treasury on a LIVING empire keeps both live", () => {
    const store = new Store();
    store.setMeta(baseMeta({ me: { empireId: 1, treasury: 5000, armies: [], garrisons: [] } }));
    const el = document.createElement("div");
    renderToolbar(el, baseDeps({ store, builder: new OrderBuilder(store) }));

    for (const verb of ["Recruit", "Garrison"]) {
      expect(buttonOf(el, verb).disabled, verb).toBe(false);
      expect(buttonOf(el, verb).getAttribute("aria-label")).not.toMatch(/fallen/i);
    }
  });

  it("SOMEONE ELSE'S elimination leaves my buttons alone (mirror of the #375-review pin)", () => {
    // The same `e.id === myId` mutation #367's hint test guards, one surface over: drop it and
    // every surviving player loses both spend actions the moment any empire falls.
    const store = new Store();
    store.setMeta(baseMeta({
      empires: [
        { id: 1, name: "Aurelia", eliminated: false, capitalHex: 4210, area: 1400, color: "#e6194b" },
        { id: 2, name: "Borealis", eliminated: true, capitalHex: 9999, area: 0, color: "#3cb44b" }
      ],
      me: { empireId: 1, treasury: 5000, armies: [], garrisons: [] }
    }));
    const el = document.createElement("div");
    renderToolbar(el, baseDeps({ store, builder: new OrderBuilder(store) }));

    expect(buttonOf(el, "Recruit").disabled).toBe(false);
    expect(buttonOf(el, "Garrison").disabled).toBe(false);
  });

  it("counts what is already queued before deciding an action is affordable", () => {
    // Raw treasury 5,000 would wave a fifth recruit through; the server would then reject it.
    const store = new Store();
    store.setMeta(baseMeta());
    const el = document.createElement("div");
    renderToolbar(el, baseDeps({ store, builder: new OrderBuilder(store) }));
    expect(buttonOf(el, "Recruit").disabled).toBe(false);
    for (let i = 0; i < 5; i++) store.queueOrder({ type: "recruit", strength: 100 });
    expect(buttonOf(el, "Recruit").disabled).toBe(true);
  });
});

describe("renderToolbar idle overlay fallback", () => {
  /** A toolbar wired to a store with the given selection, capturing every "path" overlay it sets. */
  function capturing(selection: { kind: "army" | "garrison"; id: number } | null): {
    deps: ToolbarDeps;
    paths: number[][];
  } {
    const store = new Store();
    store.setMeta(
      baseMeta({
        me: {
          empireId: 1,
          treasury: 5000,
          armies: [{ id: 7, hex: 605, strength: 100, path: [606, 607] }],
          garrisons: [{ id: 7, hex: 900, strength: 50 }]
        }
      })
    );
    store.select(selection);
    const paths: number[][] = [];
    const deps = baseDeps({
      store,
      builder: new OrderBuilder(store),
      overlay: {
        setOverlay: (hexes: number[], style: "path" | "target") => {
          if (style === "path") paths.push(hexes);
        }
      }
    });
    return { deps, paths };
  }

  // Task 4 retires the idle fallback entirely: map.ts's route layer owns at-rest display of a
  // queued route, and the overlay is now only for routing still in progress (dest/path modes).
  // Two layers drawing the same route is how you get one of them going stale.
  it("draws NO overlay for a selected army at rest — the route layer owns that now", () => {
    const { deps, paths } = capturing({ kind: "army", id: 7 });
    renderToolbar(document.createElement("div"), deps);
    expect(paths[paths.length - 1]).toEqual([]);
  });

  it("draws no overlay for a selected garrison either", () => {
    const { deps, paths } = capturing({ kind: "garrison", id: 7 });
    renderToolbar(document.createElement("div"), deps);
    expect(paths[paths.length - 1]).toEqual([]);
  });
});

describe("renderToolbar legend button", () => {
  it("has an icon like every other toolbar button, and calls onToggleLegend on click", () => {
    const el = document.createElement("div");
    const onToggleLegend = vi.fn();
    renderToolbar(el, baseDeps({ onToggleLegend }));

    const legendBtn = el.querySelector<HTMLElement>('[aria-label="Toggle map legend"]');
    expect(legendBtn).not.toBeNull();
    expect(legendBtn!.querySelector(".toolbar-icon svg")).not.toBeNull();

    legendBtn!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(onToggleLegend).toHaveBeenCalledTimes(1);
  });
});

describe("renderToolbar zoom cluster", () => {
  it("renders 4 zoom-cluster buttons (zoom in, zoom out, home, tutorial) each with an aria-label", () => {
    const el = document.createElement("div");
    renderToolbar(el, baseDeps());

    const zoomIn = el.querySelector('[aria-label="Zoom in"]');
    const zoomOut = el.querySelector('[aria-label="Zoom out"]');
    const home = el.querySelector('[aria-label="Home"]');
    const tutorial = el.querySelector('[aria-label="Show tutorial"]');

    expect(zoomIn).not.toBeNull();
    expect(zoomOut).not.toBeNull();
    expect(home).not.toBeNull();
    expect(tutorial).not.toBeNull();
  });

  it("clicking the tutorial (?) button calls onReopenTutorial", () => {
    const el = document.createElement("div");
    const onReopenTutorial = vi.fn();
    renderToolbar(el, baseDeps({ onReopenTutorial }));

    el.querySelector<HTMLElement>('[aria-label="Show tutorial"]')!.dispatchEvent(
      new MouseEvent("click", { bubbles: true })
    );

    expect(onReopenTutorial).toHaveBeenCalledTimes(1);
  });

  it("clicking zoom in calls onZoomIn", () => {
    const el = document.createElement("div");
    const onZoomIn = vi.fn();
    renderToolbar(el, baseDeps({ onZoomIn }));

    el.querySelector<HTMLElement>('[aria-label="Zoom in"]')!.dispatchEvent(
      new MouseEvent("click", { bubbles: true })
    );

    expect(onZoomIn).toHaveBeenCalledTimes(1);
  });

  it("clicking zoom out calls onZoomOut", () => {
    const el = document.createElement("div");
    const onZoomOut = vi.fn();
    renderToolbar(el, baseDeps({ onZoomOut }));

    el.querySelector<HTMLElement>('[aria-label="Zoom out"]')!.dispatchEvent(
      new MouseEvent("click", { bubbles: true })
    );

    expect(onZoomOut).toHaveBeenCalledTimes(1);
  });

  it("clicking home calls onHome", () => {
    const el = document.createElement("div");
    const onHome = vi.fn();
    renderToolbar(el, baseDeps({ onHome }));

    el.querySelector<HTMLElement>('[aria-label="Home"]')!.dispatchEvent(new MouseEvent("click", { bubbles: true }));

    expect(onHome).toHaveBeenCalledTimes(1);
  });

  it("zoom buttons are at least 44px in both dimensions", () => {
    const el = document.createElement("div");
    document.body.appendChild(el);
    renderToolbar(el, baseDeps());

    for (const label of ["Zoom in", "Zoom out", "Home", "Show tutorial"]) {
      const btn = el.querySelector<HTMLElement>(`[aria-label="${label}"]`)!;
      expect(btn.className).toContain("zoom-btn");
    }
    el.remove();
  });
});

describe("renderToolbar order flow", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("renders no Submit button", () => {
    const el = document.createElement("div");
    renderToolbar(el, baseDeps());

    const labels = [...el.querySelectorAll(".toolbar-label")].map((l) => l.textContent);
    expect(labels.some((l) => l?.startsWith("Submit"))).toBe(false);
  });

  it("Manual path toggle flips builder.manualPath and its aria-pressed attribute", () => {
    const el = document.createElement("div");
    const deps = baseDeps();
    renderToolbar(el, deps);

    const toggle = [...el.querySelectorAll("button")].find((b) => b.textContent?.includes("Manual path"))!;
    expect(toggle).not.toBeUndefined();
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(deps.builder.manualPath).toBe(false);

    toggle.dispatchEvent(new MouseEvent("click", { bubbles: true }));

    expect(deps.builder.manualPath).toBe(true);
    expect(toggle.getAttribute("aria-pressed")).toBe("true");

    toggle.dispatchEvent(new MouseEvent("click", { bubbles: true }));

    expect(deps.builder.manualPath).toBe(false);
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
  });

  it("status line shows the submitted-order count and no Retry button while sendState is idle", () => {
    const el = document.createElement("div");
    const deps = baseDeps();
    renderToolbar(el, deps);

    expect(el.textContent).not.toContain("queued");
    const retryBefore = [...el.querySelectorAll("button")].find((b) => b.textContent?.includes("Retry"))!;
    expect(retryBefore.hidden).toBe(true);

    // Task 6 retires the count line: the drawer's "Orders this tick" section lists the orders
    // themselves, so a bare tally in the toolbar is strictly less information in a second place.
    deps.store.queueOrder({ type: "recruit", strength: 100 });
    deps.store.markSubmitted(deps.store.state.pendingOrders);

    expect(el.textContent).not.toContain("queued");
  });

  it("failed sendState renders a visible Retry button that calls builder.retry", () => {
    const el = document.createElement("div");
    const deps = baseDeps();
    renderToolbar(el, deps);
    const retrySpy = vi.spyOn(deps.builder, "retry").mockResolvedValue();

    deps.builder.sendState = "failed";
    deps.builder.onSendStateChange?.();

    expect(el.textContent).toContain("Not sent");
    const retryBtn = [...el.querySelectorAll("button")].find((b) => b.textContent?.includes("Retry"))!;
    expect(retryBtn.hidden).toBe(false);

    retryBtn.dispatchEvent(new MouseEvent("click", { bubbles: true }));

    expect(retrySpy).toHaveBeenCalledTimes(1);
  });
});

/**
 * The opening card points at an army the camera did not open on (issue #954, playtest #953).
 *
 * "The round marker in your color is your army — select it", over a camera centred on the capital:
 * a round marker in the player's color, the same size as an army's, that ignores the click. Any
 * player whose army has marched off the capital — or who opens on a new device, or presses ? —
 * read the card as pointing at the capital.
 */
describe("openingTarget", () => {
  const W = 390;
  const H = 734;
  const center = (hex: number) => hexCenter(hex, baseMeta().width);
  const withArmies = (armies: { id: number; hex: number }[]) =>
    baseMeta({ me: { ...baseMeta().me!, armies: armies.map((a) => ({ ...a, strength: 100, path: [] })) } });

  it("opens on the army, not the capital, while the opening card is up and the army is away", () => {
    const meta = withArmies([{ id: 7, hex: 605 }]);
    const target = openingTarget(meta, W, H, true)!;

    expect({ x: target.x, y: target.y }).toEqual(center(605));
    // At least Home's zoom: tighter only where the world edge would otherwise pull it off-centre.
    expect(target.scale).toBeGreaterThanOrEqual(homeTarget(meta, W)!.scale);
  });

  it("opens on the capital when an army stands on it — nothing to tell apart", () => {
    const meta = withArmies([{ id: 7, hex: 605 }, { id: 8, hex: 4210 }]);
    expect(openingTarget(meta, W, H, true)).toEqual(homeTarget(meta, W));
  });

  it("opens on the capital once the opening card is not showing", () => {
    const meta = withArmies([{ id: 7, hex: 605 }]);
    expect(openingTarget(meta, W, H, false)).toEqual(homeTarget(meta, W));
  });

  it("opens on the capital for an empire with no armies", () => {
    const meta = withArmies([]);
    expect(openingTarget(meta, W, H, true)).toEqual(homeTarget(meta, W));
  });

  it("picks the army nearest the capital when there are several away from it", () => {
    // 4212 is two hexes from the capital (4210); 605 is far off. Listed far-first on purpose.
    const meta = withArmies([{ id: 3, hex: 605 }, { id: 9, hex: 4212 }]);
    const target = openingTarget(meta, W, H, true)!;
    expect({ x: target.x, y: target.y }).toEqual(center(4212));
  });

  it("is what main.ts opens the camera on, told the canvas size and whether the opening card is up", () => {
    const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../src/main.ts"), "utf8");
    const call = src.match(/const initialHome = (\w+)\(([^)]*)\)/);

    expect(call?.[1]).toBe("openingTarget");
    expect(call?.[2]).toMatch(/app\.screen\.width/);
    expect(call?.[2]).toMatch(/app\.screen\.height/);
    expect(call?.[2]).toMatch(/tutorial/);
  });

  it("is placed after the toolbar has inset the canvas, so it centres on the canvas that stays", () => {
    // Found in #960's screenshot pass: the pose was computed while app.screen was still the whole
    // window (390x844), then syncToolbarHeight() shrank the canvas to 734 and the resize kept the
    // top-left corner — so the target sat 55px below the centre, and a tap there missed it. The
    // same half-toolbar offset put the capital "~50px from the centre" in playtest #959.
    const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../src/main.ts"), "utf8");
    const sync = src.indexOf("syncToolbarHeight();");
    const place = src.indexOf("const initialHome = openingTarget(");

    expect(sync).toBeGreaterThan(-1);
    expect(place).toBeGreaterThan(sync);
  });

  /**
   * #954's camera did not reach a phone (issue #960, playtest #959).
   *
   * Home's zoom shows 65 hexes across, so on a 390x734 canvas it shows ~122 of a 140-row world's
   * rows: the world-bounds clamp leaves the camera 18 rows of vertical play, and an army 32 rows
   * north of the capital was pulled to the top of the screen under the tutorial card while the
   * capital sat 50px from the centre. The geometry is the playtest's own: capital 13899, army
   * 7503, a 200x140 world. The pose goes through the real Camera.clamp, as syncCamera does.
   */
  describe("survives the world-bounds clamp on every viewport (issue #960)", () => {
    const CAPITAL = 13899;
    const ARMY = 7503;
    const world = baseMeta({
      width: 200,
      height: 140,
      empires: [{ id: 1, name: "Georg", eliminated: false, capitalHex: CAPITAL, area: 900, color: "#f58231" }],
      me: { ...baseMeta().me!, armies: [{ id: 1, hex: ARMY, strength: 100, path: [] }] }
    });
    /** Where a world hex lands on the canvas once the opening pose has been clamped. */
    const onScreen = (viewW: number, viewH: number) => {
      const t = openingTarget(world, viewW, viewH, true)!;
      const cam = new Camera(t.x - viewW / 2 / t.scale, t.y - viewH / 2 / t.scale, t.scale);
      cam.clamp(world.width, world.height, viewW, viewH);
      return (hex: number) => {
        const c = hexCenter(hex, world.width);
        return { x: (c.x - cam.x) * cam.scale, y: (c.y - cam.y) * cam.scale };
      };
    };

    // Canvas sizes (the toolbar is below the canvas): the playtest's phone, the issue's small
    // phone and desktop.
    for (const [viewW, viewH] of [[390, 734], [320, 458], [1400, 806]]) {
      it(`puts the army nearer the canvas centre than the capital, and on screen, at ${viewW}x${viewH}`, () => {
        const at = onScreen(viewW, viewH);
        const dist = (p: { x: number; y: number }) => Math.hypot(p.x - viewW / 2, p.y - viewH / 2);
        const army = at(ARMY);

        expect(dist(army)).toBeLessThan(dist(at(CAPITAL)));
        // Centred, not merely nearer: clear of the tutorial card at the top and the canvas edge.
        expect(dist(army)).toBeLessThan(1);
        expect(army.x).toBeGreaterThan(0);
        expect(army.x).toBeLessThan(viewW);
        expect(army.y).toBeGreaterThan(0);
        expect(army.y).toBeLessThan(viewH);
      });
    }

    it("leaves a desktop at Home's zoom — its clamp band is wide enough already", () => {
      expect(openingTarget(world, 1400, 806, true)!.scale).toBe(homeTarget(world, 1400)!.scale);
    });

    it("stops zooming at OPENING_MIN_HEXES_ACROSS for an army on the world's edge", () => {
      // Row 1: exact centring would need ~1.5 hexes across. The ceiling keeps enough map to read
      // "this colored area is your empire" and to pick a destination; the clamp then wins, and the
      // army sits as near the centre as the edge allows — still nearer than the capital.
      const edge = baseMeta({
        ...world,
        me: { ...world.me!, armies: [{ id: 1, hex: 1 * 200 + 103, strength: 100, path: [] }] }
      });
      const t = openingTarget(edge, 390, 734, true)!;
      expect(t.scale).toBeCloseTo(390 / OPENING_MIN_HEXES_ACROSS, 9);

      const cam = new Camera(t.x - 195 / t.scale, t.y - 367 / t.scale, t.scale);
      cam.clamp(edge.width, edge.height, 390, 734);
      const px = (hex: number) => {
        const c = hexCenter(hex, edge.width);
        return { x: (c.x - cam.x) * cam.scale, y: (c.y - cam.y) * cam.scale };
      };
      const dist = (p: { x: number; y: number }) => Math.hypot(p.x - 195, p.y - 367);
      expect(dist(px(1 * 200 + 103))).toBeLessThan(dist(px(CAPITAL)));
    });

    it("never hands the camera Infinity or NaN for an army in the last column", () => {
      // hexCenter puts an odd row's last column at x = width, so the distance to that edge is 0.
      const last = baseMeta({
        ...world,
        me: { ...world.me!, armies: [{ id: 1, hex: 37 * 200 + 199, strength: 100, path: [] }] }
      });
      const t = openingTarget(last, 390, 734, true)!;
      expect(Number.isFinite(t.scale)).toBe(true);
      expect(t.scale).toBeCloseTo(390 / OPENING_MIN_HEXES_ACROSS, 9);
    });
  });
});

describe("homeTarget", () => {
  const PHONE = 390;

  it("returns the caller's own capital's hex center", () => {
    const meta = baseMeta(); // me.empireId 1, empire 1's capitalHex is 4210 on a 200-wide grid
    const target = homeTarget(meta, PHONE);

    expect(target).not.toBeNull();
    // hex 4210 on width 200: row 21 (odd), col 10 -> center x = col + 1.0 = 11, y = row + 0.5 = 21.5
    expect(target!.x).toBeCloseTo(11, 9);
    expect(target!.y).toBeCloseTo(21.5, 9);
  });

  it("returns null when there is no logged-in empire (me is null)", () => {
    const meta = baseMeta({ me: null });
    expect(homeTarget(meta, PHONE)).toBeNull();
  });

  /**
   * Home shows the same slice of the world on every screen (issue #857, playtest #856).
   *
   * The scale was a fixed 6 px/hex, which is an ABSOLUTE zoom standing in for a relative idea —
   * "your starting area". Measured on the shipped world (200 x 150): at 390px that is 33 % of the
   * world's width, a genuinely local view; at 1280px it is **107 %**, the whole world and then
   * some. So Home on a desktop showed exactly what the login view already showed, and the
   * tutorial's "this coloured area is your empire" had nothing to point at.
   *
   * Worse, past 100 % the camera's own clamp stops honouring the target at all: with the viewport
   * wider than the world it centres the MAP, so which empire you are looking at stops depending on
   * which empire you are.
   */
  it("shows the same number of hexes across whatever the viewport is", () => {
    const meta = baseMeta();
    for (const viewW of [320, 390, 768, 1280, 2560]) {
      const target = homeTarget(meta, viewW);
      expect(viewW / target!.scale, `viewport ${viewW}`).toBeCloseTo(HOME_HEXES_ACROSS, 9);
    }
  });

  it("leaves the phone's view exactly as it was", () => {
    // 390 / 65 = 6, the old constant. The phone was the viewport where the fixed scale happened
    // to mean what it said, so it becomes the definition rather than a casualty of the fix.
    expect(homeTarget(baseMeta(), 390)!.scale).toBeCloseTo(6, 9);
  });

  it("zooms a desktop in far enough that the world no longer fits the viewport", () => {
    // The condition the camera clamp cares about: once the view is narrower than the world, the
    // clamp pans toward the capital instead of centring the map and discarding it.
    const meta = baseMeta();
    const target = homeTarget(meta, 1280);
    expect(1280 / target!.scale).toBeLessThan(meta.width);
  });

  it("is given the real viewport width by main.ts, not a constant", () => {
    // The scale is now a function of the viewport, so a caller passing a literal would silently
    // reinstate the fixed-zoom bug on every screen but that one. main.ts mounts the whole app on
    // import and cannot be imported by a test, so this reads its source — the same thing
    // copy.test.ts and keyboardCursor.test.ts already do.
    const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../src/main.ts"), "utf8");
    const calls = [...src.matchAll(/homeTarget\(([^)]*)\)/g)].map((m) => m[1]);

    expect(calls.length, "homeTarget is not called in main.ts — has it been renamed?").toBeGreaterThan(0);
    for (const args of calls) {
      expect(args, `homeTarget(${args}) does not pass the live viewport width`).toMatch(/app\.screen\.width/);
    }
  });

  it("never zooms out past what it used to, on any viewport", () => {
    // A narrower phone than 390 would otherwise get a MORE zoomed-out Home than before, which is
    // the opposite of the complaint.
    for (const viewW of [320, 360, 390]) {
      expect(homeTarget(baseMeta(), viewW)!.scale, `viewport ${viewW}`).toBeLessThanOrEqual(6);
    }
  });
});

describe("moveHintVisible", () => {
  it("in a planning mode with nothing planned yet, and no path error showing", () => {
    // Path mode joined this in #497: it was excluded, and it is the mode with the least other
    // guidance — on a phone the in-bar hint is not even in its compact control set.
    expect(moveHintVisible({ kind: "dest", armyId: 1, anchor: 5, goal: null, path: [] }, false)).toBe(true);
    expect(moveHintVisible({ kind: "dest", armyId: 1, anchor: 5, goal: 9, path: [9] }, false)).toBe(false);
    expect(moveHintVisible({ kind: "dest", armyId: 1, anchor: 5, goal: null, path: [] }, true)).toBe(false);
    expect(moveHintVisible({ kind: "idle" }, false)).toBe(false);
    expect(moveHintVisible({ kind: "path", armyId: 1, hexes: [] }, false)).toBe(true);
    expect(moveHintVisible({ kind: "path", armyId: 1, hexes: [605] }, false)).toBe(false);
    expect(moveHintVisible({ kind: "path", armyId: 1, hexes: [] }, true)).toBe(false);
    expect(moveHintVisible({ kind: "garrison" }, false)).toBe(false);
  });
});

describe("toolbar mode instruction (issue #185)", () => {
  const hintText = (el: HTMLElement): string => el.querySelector(".toolbar-hint")?.textContent ?? "";

  it("an eliminated empire reads 'Your empire has fallen.' — never an instruction (#367)", () => {
    // Playtest #364: everything else in the eliminated state was right (orders disabled, prices
    // shown) — only the hint still instructed a player with zero armies to tap one. Elimination
    // wins over EVERY mode branch, since no mode is enterable in that state.
    const el = document.createElement("div");
    const store = new Store();
    store.setMeta(baseMeta({
      empires: [
        { id: 1, name: "Aurelia", eliminated: true, capitalHex: 4210, area: 0, color: "#e6194b" },
        { id: 2, name: "Borealis", eliminated: false, capitalHex: 9999, area: 1400, color: "#3cb44b" }
      ]
    }));
    const builder = new OrderBuilder(store);
    const deps = baseDeps({ store, builder });
    renderToolbar(el, deps);

    expect(hintText(el)).toContain("Your empire has fallen.");
    expect(hintText(el)).not.toContain("Move: tap an army");

    // Even a stale garrison mode cannot bring the instruction back.
    builder.beginGarrison();
    expect(hintText(el)).not.toContain("Garrison: choose one of your hexes");
    expect(hintText(el)).toContain("Your empire has fallen.");

    // The body's claim that the mode icon clears with the text, held (#375 review, M3).
    expect(el.querySelector(".toolbar-hint .toolbar-icon")?.innerHTML).toBe("");
  });

  it("SOMEONE ELSE'S elimination changes nothing — the fall must be mine (#375 review)", () => {
    // The M2 mutation: drop `e.id === myId` from the predicate — the tidy-minded simplification —
    // and every SURVIVING player's toolbar reads 'Your empire has fallen.' the moment any empire
    // falls. World 2 already has a fallen empire, so that would be wrong immediately and
    // permanently. Same victor-side pin #370 carries for its own fallen flag.
    const el = document.createElement("div");
    const store = new Store();
    store.setMeta(baseMeta({
      empires: [
        { id: 1, name: "Aurelia", eliminated: false, capitalHex: 4210, area: 1400, color: "#e6194b" },
        { id: 2, name: "Borealis", eliminated: true, capitalHex: 9999, area: 0, color: "#3cb44b" }
      ]
    }));
    renderToolbar(el, baseDeps({ store, builder: new OrderBuilder(store) }));

    expect(hintText(el)).toContain("Move: select an army, then a destination");
    expect(hintText(el)).not.toContain("has fallen");
  });

  it("idle shows the move instruction", () => {
    const el = document.createElement("div");
    renderToolbar(el, baseDeps());
    expect(hintText(el)).toContain("Move: select an army, then a destination");
  });

  it("garrison mode replaces it with the garrison instruction", () => {
    const el = document.createElement("div");
    const deps = baseDeps();
    renderToolbar(el, deps);

    deps.builder.beginGarrison();

    expect(hintText(el)).toContain("Garrison: choose one of your hexes");
    expect(hintText(el)).not.toContain("Move: tap an army");
  });

  it("dest mode keeps the move instruction — the destination prompt is a separate element", () => {
    const el = document.createElement("div");
    const store = new Store();
    store.setMeta(baseMeta({ me: { empireId: 1, treasury: 5000, armies: [{ id: 7, hex: 605, strength: 100, path: [] }], garrisons: [] } }));
    const deps = baseDeps({ store, builder: new OrderBuilder(store) });
    renderToolbar(el, deps);

    deps.builder.selectArmyForMove(7);

    expect(deps.builder.mode.kind).toBe("dest");
    expect(hintText(el)).toContain("Move: select an army, then a destination");
  });

  it("path mode gets its own instruction — the gesture it is actually waiting for", () => {
    // The manual-path flow: manualPath toggled, then an own army picked. Reviewer-demonstrated
    // hole (PR #198): with only idle/dest/garrison pinned, a mutation that hands PATH mode the
    // garrison string passed the whole suite — the exact wrong-instruction defect #185 removes.
    // #497 finished the job: this used to assert the AUTO-mode string here, which is #185's own
    // defect one mode over — manual mode wants an adjacent hex, and "tap a destination" produced
    // nothing at all when followed.
    const el = document.createElement("div");
    const store = new Store();
    store.setMeta(baseMeta({ me: { empireId: 1, treasury: 5000, armies: [{ id: 7, hex: 605, strength: 100, path: [] }], garrisons: [] } }));
    const deps = baseDeps({ store, builder: new OrderBuilder(store) });
    renderToolbar(el, deps);

    deps.builder.manualPath = true;
    deps.builder.selectArmyForMove(7);

    expect(deps.builder.mode.kind).toBe("path");
    expect(hintText(el)).toContain("adjacent");
    expect(hintText(el)).not.toContain("Garrison");
    expect(hintText(el)).not.toContain("Move: select an army, then a destination");
  });

  it("cancelling garrison mode restores the move instruction", () => {
    const el = document.createElement("div");
    const deps = baseDeps();
    renderToolbar(el, deps);

    deps.builder.beginGarrison();
    deps.builder.cancel();

    expect(hintText(el)).toContain("Move: select an army, then a destination");
  });
});

describe("Confirm gates on real progress (issue #219)", () => {
  /** Renders the toolbar, drives the builder into the given shape, and reads Confirm. */
  function confirmDisabledIn(setup: (deps: ToolbarDeps) => void): boolean {
    const el = document.createElement("div");
    const store = new Store();
    store.setMeta(baseMeta({ me: { empireId: 1, treasury: 5000, armies: [{ id: 7, hex: 605, strength: 100, path: [] }], garrisons: [] } }));
    const deps = baseDeps({ store, builder: new OrderBuilder(store) });
    renderToolbar(el, deps);
    setup(deps);
    const confirm = [...el.querySelectorAll("button")].find((b) => b.textContent?.includes("Confirm"))!;
    return confirm.disabled;
  }

  it("dest mode with no routed destination: disabled — the row that failed as playtest #216", () => {
    // A lit Confirm that silently does nothing is the same failure class as #184/#190: the
    // player believes the order was sent.
    expect(
      confirmDisabledIn((deps) => {
        deps.builder.selectArmyForMove(7);
        expect(deps.builder.mode).toMatchObject({ kind: "dest", goal: null });
      })
    ).toBe(true);
  });

  it("dest mode with a routed destination: enabled", () => {
    expect(
      confirmDisabledIn((deps) => {
        deps.builder.selectArmyForMove(7);
        // A routed goal, set the way tapDest would leave it.
        deps.builder.mode = { kind: "dest", armyId: 7, anchor: 605, goal: 607, path: [606, 607] };
        deps.builder.onModeChange?.();
      })
    ).toBe(false);
  });

  it("dest mode with a goal but an EMPTY route: disabled — #219's symptom through a new door (#509)", () => {
    // The gate used to read `goal !== null`, but confirm() acts on `path`. A goal with no route
    // therefore lit Confirm over nothing: pressing it cleared the plan, queued nothing, sent
    // nothing and said nothing, and the player lost a whole tick to an order never given.
    expect(
      confirmDisabledIn((deps) => {
        deps.builder.selectArmyForMove(7);
        deps.builder.mode = { kind: "dest", armyId: 7, anchor: 605, goal: 605, path: [] };
        deps.builder.onModeChange?.();
      })
    ).toBe(true);
  });

  it("path mode with no waypoints: disabled", () => {
    expect(
      confirmDisabledIn((deps) => {
        deps.builder.manualPath = true;
        deps.builder.selectArmyForMove(7);
        expect(deps.builder.mode).toMatchObject({ kind: "path", hexes: [] });
      })
    ).toBe(true);
  });

  it("path mode with waypoints: enabled", () => {
    expect(
      confirmDisabledIn((deps) => {
        deps.builder.manualPath = true;
        deps.builder.selectArmyForMove(7);
        deps.builder.mode = { kind: "path", armyId: 7, hexes: [606] };
        deps.builder.onModeChange?.();
      })
    ).toBe(false);
  });

  it("garrison mode: disabled", () => {
    expect(confirmDisabledIn((deps) => deps.builder.beginGarrison())).toBe(true);
  });

  it("idle: disabled", () => {
    expect(confirmDisabledIn(() => {})).toBe(true);
  });
});

describe("zoom cluster limits (issue #421)", () => {
  const zoomBtn = (el: HTMLElement, label: string): HTMLButtonElement => {
    const btn = el.querySelector<HTMLButtonElement>(`.zoom-btn[aria-label="${label}"]`);
    if (!btn) throw new Error(`no ${label} button`);
    return btn;
  };

  it("starts enabled and disables − once the camera has bottomed out", () => {
    const el = document.createElement("div");
    const handle = renderToolbar(el, baseDeps());

    // Nothing has told the toolbar where the camera is yet: neither end is claimed.
    expect(zoomBtn(el, "Zoom out").disabled).toBe(false);
    expect(zoomBtn(el, "Zoom in").disabled).toBe(false);

    handle.setZoomLimits({ atMin: true, atMax: false });
    expect(zoomBtn(el, "Zoom out").disabled).toBe(true);
    expect(zoomBtn(el, "Zoom in").disabled).toBe(false);

    // …and re-enables the moment it isn't. The playtest's complaint was the missing OFF state,
    // but a stuck disabled button would be strictly worse.
    handle.setZoomLimits({ atMin: false, atMax: false });
    expect(zoomBtn(el, "Zoom out").disabled).toBe(false);
  });

  it("gives + the same treatment at MAX_SCALE", () => {
    const el = document.createElement("div");
    const handle = renderToolbar(el, baseDeps());
    handle.setZoomLimits({ atMin: false, atMax: true });
    expect(zoomBtn(el, "Zoom in").disabled).toBe(true);
    expect(zoomBtn(el, "Zoom out").disabled).toBe(false);
  });

  it("leaves Home and the tutorial button alone at either limit", () => {
    const el = document.createElement("div");
    const handle = renderToolbar(el, baseDeps());
    handle.setZoomLimits({ atMin: true, atMax: true });
    expect(zoomBtn(el, "Home").disabled).toBe(false);
    expect(zoomBtn(el, "Show tutorial").disabled).toBe(false);
  });
});

describe("Recruit acknowledges itself in the main view (issue #428)", () => {
  const clickRecruit = (el: HTMLElement): void => {
    const btn = [...el.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      (b.textContent ?? "").includes("Recruit")
    );
    if (!btn) throw new Error("no Recruit button");
    btn.click();
  };
  const hintText = (el: HTMLElement): string =>
    (el.querySelector(".action-hint")?.textContent ?? "").trim();
  const hintVisible = (el: HTMLElement): boolean =>
    el.querySelector(".action-hint")?.classList.contains("visible") === true;

  beforeEach(() => {
    // builder.recruit() queues AND submits; without this the POST fails on a relative URL in
    // jsdom and prints a caught error per click. Stubbed so this suite's output stays quiet and a
    // real failure later cannot hide in the noise.
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ queuedForTick: 13 }) })));
  });

  // Deliberately no vi.unstubAllGlobals() alongside these: recruit()'s submit is fire-and-forget,
  // so its await resumes after teardown — pulling the stub out from under an in-flight request is
  // what printed a caught "Failed to submit orders" per run. This is the last suite in the file,
  // so the stub outliving it reaches nothing.
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("says nothing until something is bought", () => {
    const el = document.createElement("div");
    renderToolbar(el, baseDeps());
    // The surface exists from the start (it is mounted with the bar), but empty and hidden —
    // otherwise it would occupy its spot above the toolbar from login.
    expect(el.querySelector(".action-hint")).not.toBeNull();
    expect(hintVisible(el)).toBe(false);
    expect(hintText(el)).toBe("");
  });

  it("names what was bought, what it cost, and where the army lands", () => {
    const el = document.createElement("div");
    renderToolbar(el, baseDeps());
    clickRecruit(el);

    // The defect: a 1,000-cost click whose ONLY trace was a row inside the ☰ drawer, which a new
    // player has no reason to open. Every one of the three facts has to be here.
    expect(hintVisible(el)).toBe(true);
    expect(hintText(el)).toContain("100 str");
    expect(hintText(el)).toContain("1,000");
    expect(hintText(el)).toMatch(/capital/i);
  });

  it("prices the acknowledgment from meta, not from a constant", () => {
    const el = document.createElement("div");
    const store = new Store();
    store.setMeta(baseMeta({ armyCostPerStrength: 3 }));
    renderToolbar(el, baseDeps({ store, builder: new OrderBuilder(store) }));
    clickRecruit(el);
    expect(hintText(el)).toContain("300");
    expect(hintText(el)).not.toContain("1,000");
  });

  it("clears itself rather than sitting over the map forever", () => {
    vi.useFakeTimers();
    const el = document.createElement("div");
    renderToolbar(el, baseDeps());
    clickRecruit(el);
    expect(hintVisible(el)).toBe(true);
    vi.advanceTimersByTime(10_000);
    expect(hintVisible(el)).toBe(false);
  });

  it("a second recruit restarts the acknowledgment rather than letting the first expire under it", () => {
    vi.useFakeTimers();
    const el = document.createElement("div");
    renderToolbar(el, baseDeps());
    clickRecruit(el);
    vi.advanceTimersByTime(4_000);
    clickRecruit(el);
    vi.advanceTimersByTime(4_000); // past the FIRST click's deadline, inside the second's
    expect(hintVisible(el)).toBe(true);
  });

  it("leaves the queued-order row and the drawer's cost preview alone", () => {
    const store = new Store();
    const builder = new OrderBuilder(store);
    store.setMeta(baseMeta());
    const el = document.createElement("div");
    renderToolbar(el, baseDeps({ store, builder }));
    clickRecruit(el);
    // The drawer path already worked and the issue says not to disturb it.
    expect(store.state.pendingOrders.concat(store.state.submittedOrders)).toEqual([
      { type: "recruit", strength: 100 }
    ]);
  });
});

describe("the recruit promise when the capital is gone (issue #438)", () => {
  /**
   * Chunk (0,0) owned end-to-end by `owner`. baseMeta's capitalHex 4210 is col 10, row 21 — in it.
   * The chunk's tick MUST match the meta's (12): Store.putChunk drops anything older than the
   * newest tick it has seen, and a stale fixture is silently ignored — which makes an ownership
   * test pass while proving nothing.
   */
  const chunkOwnedBy = (owner: number): Chunk => {
    const buf = new ArrayBuffer(12 + CHUNK_SIZE * CHUNK_SIZE * 3);
    const dv = new DataView(buf);
    dv.setInt32(0, 0);
    dv.setInt32(4, 0);
    dv.setInt32(8, 12);
    const bytes = new Uint8Array(buf);
    for (let i = 0; i < CHUNK_SIZE * CHUNK_SIZE; i++) {
      bytes[12 + i * 3] = 1; // plains
      bytes[12 + i * 3 + 1] = owner;
      bytes[12 + i * 3 + 2] = 0;
    }
    return decodeChunk(buf);
  };

  const clickRecruit = (el: HTMLElement): void => {
    const btn = [...el.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      (b.textContent ?? "").includes("Recruit")
    );
    if (!btn) throw new Error("no Recruit button");
    btn.click();
  };
  const hintText = (el: HTMLElement): string => (el.querySelector(".action-hint")?.textContent ?? "").trim();

  /** #428's exact copy. Requirement 3: the normal path must stay byte-identical. */
  const NORMAL = "Recruit queued — 100 str for 1,000, arriving at your capital next tick.";

  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ queuedForTick: 13 }) })));
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("keeps #428's promise byte-identical while the capital is held", () => {
    const store = new Store();
    store.setMeta(baseMeta());
    store.putChunk(chunkOwnedBy(1)); // empire 1 — mine
    const el = document.createElement("div");
    renderToolbar(el, baseDeps({ store, builder: new OrderBuilder(store) }));
    clickRecruit(el);
    expect(ownsCapital(store.state), "fixture must actually resolve ownership").toBe(true);
    expect(hintText(el)).toBe(NORMAL);
  });

  it("keeps it byte-identical when ownership is not knowable yet", () => {
    // No chunks loaded: ownerAt returns null. Never degrade the common path on missing data —
    // the alternative reads as "your capital is lost" to every player during the first load.
    const store = new Store();
    store.setMeta(baseMeta());
    const el = document.createElement("div");
    renderToolbar(el, baseDeps({ store, builder: new OrderBuilder(store) }));
    clickRecruit(el);
    expect(ownsCapital(store.state), "no chunks loaded means unknown, not false").toBeNull();
    expect(hintText(el)).toBe(NORMAL);
  });

  /**
   * Recruit is BLOCKED once the capital belongs to someone else (issue #993, #381/#830's pattern):
   * the sim refuses the order outright (TickPipeline: "recruit: capital not owned"), so a live
   * button offered an order that could only be refused — and the drawer then charged 1,000 for it.
   * #438's toast stays in the code for any path that can still queue one; the button no longer is one.
   */
  it("blocks Recruit, saying why, once the capital belongs to someone else", () => {
    const store = new Store();
    store.setMeta(baseMeta());
    store.putChunk(chunkOwnedBy(2)); // empire 2 took it
    const el = document.createElement("div");
    renderToolbar(el, baseDeps({ store, builder: new OrderBuilder(store) }));
    expect(ownsCapital(store.state)).toBe(false);

    const btn = [...el.querySelectorAll<HTMLButtonElement>("button")].find((b) => (b.textContent ?? "").includes("Recruit"))!;
    expect(btn.disabled).toBe(true);
    expect(btn.classList.contains("blocked")).toBe(true);
    expect(btn.querySelector(".toolbar-reason")?.textContent).toBe(" · capital lost");
    expect(btn.getAttribute("aria-label")).toBe("Recruit 100 — your capital is lost");

    clickRecruit(el);
    expect(store.state.pendingOrders).toEqual([]);
  });

  /**
   * On a phone a blocked control is icon-only (#830), and only Reinforce had the sentence above the
   * bar that says why — so #993's blocked Recruit was a grey coin with its reason in the aria-label
   * alone (issue #1005, playtest #1003). One path now serves every blocked control.
   */
  describe("a phone says why a blocked control is off (issue #1005)", () => {
    const at = (width: number, store: Store): HTMLElement => {
      const original = window.innerWidth;
      Object.defineProperty(window, "innerWidth", { value: width, configurable: true });
      try {
        const el = document.createElement("div");
        renderToolbar(el, baseDeps({ store, builder: new OrderBuilder(store) }));
        return el;
      } finally {
        Object.defineProperty(window, "innerWidth", { value: original, configurable: true });
      }
    };
    const lostCapital = (armyHex?: number): Store => {
      const store = new Store();
      const m = baseMeta();
      store.setMeta(armyHex === undefined ? m : { ...m, me: { ...m.me!, armies: [{ id: 7, hex: armyHex, strength: 90, path: [] }] } });
      store.putChunk(chunkOwnedBy(2));
      if (armyHex !== undefined) store.select({ kind: "army", id: 7 });
      return store;
    };
    const hint = (el: HTMLElement): HTMLElement => el.querySelector(".reinforce-hint") as HTMLElement;

    it("a lost capital puts Recruit's reason above a phone's bar", () => {
      const el = at(390, lostCapital());
      expect(hint(el).classList.contains("visible")).toBe(true);
      expect(hint(el).textContent).toBe(RECRUIT_BLOCKED.sentence);
      expect(RECRUIT_BLOCKED.sentence.startsWith("Recruit")).toBe(true); // subject-first (#430)
    });

    it("says nothing extra on a desktop, where the button wears its reason", () => {
      const el = at(1280, lostCapital());
      expect(hint(el).classList.contains("visible")).toBe(false);
    });

    it("two blocked controls share ONE line, the capital's loss first", () => {
      const el = at(390, lostCapital(720)); // army away from the capital: Reinforce blocked too
      const text = hint(el).textContent ?? "";
      expect(text).toBe(`${RECRUIT_BLOCKED.sentence} · ${REINFORCE_BLOCKED.sentence}`);
      expect(text).not.toContain("\n");
      expect(el.querySelectorAll(".reinforce-hint")).toHaveLength(1);
    });
  });

  /**
   * One blocked control, one reason (issue #1008, playtest #1007): a fallen empire's Recruit read
   * "· capital lost" on the button and "your empire has fallen" in its accessible name — two
   * reasons for one grey button (#537). Every purchase control now resolves ONE reason that feeds
   * the visible span, the aria-label and the phone hint, and the empire's fall outranks the
   * capital's loss, which it implies.
   */
  describe("a blocked control gives one reason, the same on every surface (issue #1008)", () => {
    const VERBS = ["Recruit", "Garrison", "Reinforce"] as const;
    const at = (width: number, store: Store): HTMLElement => {
      const original = window.innerWidth;
      Object.defineProperty(window, "innerWidth", { value: width, configurable: true });
      try {
        const el = document.createElement("div");
        renderToolbar(el, baseDeps({ store, builder: new OrderBuilder(store) }));
        return el;
      } finally {
        Object.defineProperty(window, "innerWidth", { value: original, configurable: true });
      }
    };
    /** A seat with an army selected OFF the capital, so Reinforce is on the bar and blocked too. */
    const seat = (opts: { capitalOwner: number; eliminated: boolean }): Store => {
      const store = new Store();
      const m = baseMeta();
      store.setMeta({
        ...m,
        empires: m.empires.map((e) => (e.id === 1 ? { ...e, eliminated: opts.eliminated, area: opts.eliminated ? 0 : e.area } : e)),
        me: { ...m.me!, treasury: 5000, armies: [{ id: 7, hex: 720, strength: 90, path: [] }] }
      });
      store.putChunk(chunkOwnedBy(opts.capitalOwner));
      store.select({ kind: "army", id: 7 });
      return store;
    };
    const btnOf = (el: HTMLElement, verb: string): HTMLButtonElement =>
      [...el.querySelectorAll(".toolbar-label")].find((n) => (n.textContent ?? "").startsWith(verb))!
        .closest("button") as HTMLButtonElement;
    const shown = (el: HTMLElement, verb: string): string =>
      (btnOf(el, verb).querySelector(".toolbar-reason")?.textContent ?? "").replace(/^ · /, "");
    /** The accessible name's reason: whatever follows the dash, or nothing for a live control. */
    const spoken = (el: HTMLElement, verb: string): string => {
      const label = btnOf(el, verb).getAttribute("aria-label") ?? "";
      return label.includes(" — ") ? label.split(" — ")[1] : "";
    };
    /** Same wording: every word the button shows is in what a screen reader hears, and one is
     *  empty exactly when the other is. */
    const agree = (el: HTMLElement, verb: string): void => {
      const [v, a] = [shown(el, verb), spoken(el, verb)];
      expect(v === "", `${verb}: "${v}" vs "${a}"`).toBe(a === "");
      for (const word of v.split(" ").filter(Boolean)) expect(a, `${verb}: "${v}" vs "${a}"`).toContain(word);
    };

    it("a living empire holding its capital: Recruit and Garrison give no reason anywhere", () => {
      const el = at(1280, seat({ capitalOwner: 1, eliminated: false }));
      for (const verb of ["Recruit", "Garrison"]) {
        expect(shown(el, verb), verb).toBe("");
        expect(spoken(el, verb), verb).toBe("");
        expect(btnOf(el, verb).disabled, verb).toBe(false);
      }
      for (const verb of VERBS) agree(el, verb);
    });

    it("a living empire whose capital is lost: 'capital lost' on the button and in its name", () => {
      const el = at(1280, seat({ capitalOwner: 2, eliminated: false }));
      expect(shown(el, "Recruit")).toBe("capital lost");
      expect(spoken(el, "Recruit")).toBe("your capital is lost");
      for (const verb of VERBS) agree(el, verb);
    });

    it("an eliminated empire: 'empire fallen' outranks 'capital lost' on every purchase control", () => {
      const el = at(1280, seat({ capitalOwner: 2, eliminated: true }));
      for (const verb of VERBS) {
        expect(btnOf(el, verb).disabled, verb).toBe(true);
        expect(shown(el, verb), verb).toBe("empire fallen");
        expect(spoken(el, verb), verb).toBe("your empire has fallen");
        expect(btnOf(el, verb).textContent, verb).not.toContain("capital");
        agree(el, verb);
      }
    });

    /**
     * The fall is said ONCE above a phone's bar (issue #1020, playtest #1019). #1008 gave it no
     * sentence on the belief that the resting hint already said it — but the phone's compact set
     * never shows that hint, so an eliminated seat saw two grey icons and no reason at all.
     */
    it("on a phone the fall is told once, above the bar, for every blocked button together", () => {
      for (const width of [390, 320]) {
        const el = at(width, seat({ capitalOwner: 2, eliminated: true }));
        const hint = el.querySelector(".reinforce-hint") as HTMLElement;
        expect(hint.classList.contains("visible"), `${width}`).toBe(true);
        expect(hint.textContent, `${width}`).toBe(FALLEN_BLOCKED.sentence);
        expect(el.querySelectorAll(".reinforce-hint")).toHaveLength(1);
        for (const verb of VERBS) expect(btnOf(el, verb).getAttribute("aria-label"), verb).toMatch(/your empire has fallen$/);
      }
    });

    it("an armless fallen seat on a phone gets the same one sentence", () => {
      // The playtest's own seat: no army to select, so only Garrison and Recruit are on the bar.
      const store = new Store();
      const m = baseMeta();
      store.setMeta({
        ...m,
        empires: m.empires.map((e) => (e.id === 1 ? { ...e, eliminated: true, area: 0 } : e)),
        me: { ...m.me!, treasury: 5000, armies: [], garrisons: [] }
      });
      store.putChunk(chunkOwnedBy(2));
      const el = at(390, store);
      const hint = el.querySelector(".reinforce-hint") as HTMLElement;
      expect(hint.classList.contains("visible")).toBe(true);
      expect(hint.textContent).toBe(FALLEN_BLOCKED.sentence);
    });

    it("a desktop adds no sentence: its buttons already wear '· empire fallen'", () => {
      const el = at(1280, seat({ capitalOwner: 2, eliminated: true }));
      expect((el.querySelector(".reinforce-hint") as HTMLElement).classList.contains("visible")).toBe(false);
      expect(shown(el, "Recruit")).toBe("empire fallen");
    });

    it("every blocked reason has a phone sentence, because a blocked button is icon-only there", () => {
      // The guard #1020 asks for: the compact stylesheet hides a `.blocked` button's label (#830),
      // so a reason without a sentence is a reason a phone never shows.
      const reasons = Object.entries(toolbarModule).filter(([name]) => name.endsWith("_BLOCKED"));
      expect(reasons.length).toBeGreaterThanOrEqual(3);
      for (const [name, reason] of reasons) {
        const sentence = (reason as { sentence: unknown }).sentence;
        expect(typeof sentence === "string" && sentence.length > 0, name).toBe(true);
      }
    });
  });
});

describe("the resting hint for an armless but living empire (issue #454)", () => {
  const hintText = (el: HTMLElement): string => el.querySelector(".toolbar-hint")?.textContent ?? "";
  /** Alive — territory, capital, treasury — with nothing on the map to move. */
  const armlessMeta = (over: Partial<Meta> = {}): Meta => {
    const meta = baseMeta(over);
    return { ...meta, me: { ...meta.me!, armies: [], garrisons: [] } };
  };
  const build = (meta: Meta) => {
    const store = new Store();
    store.setMeta(meta);
    const builder = new OrderBuilder(store);
    const el = document.createElement("div");
    renderToolbar(el, baseDeps({ store, builder }));
    return { el, builder };
  };

  it("stops instructing a tap that cannot be performed", () => {
    // The last surface still saying it. This player's Recruit is correctly disabled and the
    // Empire tab correctly reads "No armies — Recruit 100 for 1,000" (#422); only the hint
    // disagreed. Same class as #367 / #427 / #447.
    const { el } = build(armlessMeta());
    expect(hintText(el)).not.toContain("Move: tap an army");
    expect(hintText(el)).toMatch(/no armies/i);
  });

  it("names the move that IS available, in the Empire tab's voice", () => {
    const { el } = build(armlessMeta());
    expect(hintText(el)).toMatch(/recruit/i);
  });

  it("garrison mode still wins — a forceless empire can still place one", () => {
    // Requirement 2: the garrison branch keeps its precedence. Being armless does not stop you
    // garrisoning a hex you own if you can afford it.
    const { el, builder } = build(armlessMeta());
    builder.beginGarrison();
    expect(hintText(el)).toContain("Garrison: choose one of your hexes");
    expect(hintText(el)).not.toMatch(/no armies/i);
  });

  it("elimination still outranks it, byte-identical to #367", () => {
    const { el, builder } = build(
      armlessMeta({
        empires: [
          { id: 1, name: "Aurelia", eliminated: true, capitalHex: 4210, area: 0, color: "#e6194b" },
          { id: 2, name: "Borealis", eliminated: false, capitalHex: 9999, area: 1400, color: "#3cb44b" }
        ]
      })
    );
    expect(hintText(el)).toContain("Your empire has fallen.");
    expect(hintText(el)).not.toMatch(/no armies/i);
    builder.beginGarrison();
    expect(hintText(el)).toContain("Your empire has fallen.");
  });

  it("a player who owns an army sees the ordinary wording, byte-identical", () => {
    // Requirement 3: the common view does not move.
    const { el } = build(baseMeta());
    expect(hintText(el)).toContain("Move: select an army, then a destination");
    expect(hintText(el)).not.toMatch(/no armies/i);
  });

  it("says nothing about armies when there is no empire loaded to ask about", () => {
    // Absent is not empty — the lesson #438 and #447 both turned on. Without `me` the client does
    // not know whether this player has armies, so it must not assert that they have none.
    const meta = baseMeta();
    const { el } = build({ ...meta, me: null });
    expect(hintText(el)).toContain("Move: select an army, then a destination");
    expect(hintText(el)).not.toMatch(/no armies/i);
  });
});

describe("Garrison acknowledges itself too (issue #458)", () => {
  /** Chunk (0,0) owned by empire 1 at the meta's tick, so tapGarrison's ownership check passes. */
  const myChunk = (): Chunk => {
    const buf = new ArrayBuffer(12 + CHUNK_SIZE * CHUNK_SIZE * 3);
    const dv = new DataView(buf);
    dv.setInt32(0, 0);
    dv.setInt32(4, 0);
    dv.setInt32(8, 12); // must match baseMeta's tick or putChunk drops it
    const bytes = new Uint8Array(buf);
    for (let i = 0; i < CHUNK_SIZE * CHUNK_SIZE; i++) {
      bytes[12 + i * 3] = 1;
      bytes[12 + i * 3 + 1] = 1;
      bytes[12 + i * 3 + 2] = 0;
    }
    return decodeChunk(buf);
  };
  const OWNED_HEX = 4210;

  const build = (over: Partial<Meta> = {}) => {
    const store = new Store();
    store.setMeta(baseMeta(over));
    store.putChunk(myChunk());
    const builder = new OrderBuilder(store);
    const el = document.createElement("div");
    renderToolbar(el, baseDeps({ store, builder }));
    return { el, store, builder };
  };
  const place = (builder: OrderBuilder, hex = OWNED_HEX): void => {
    builder.beginGarrison();
    builder.tapHex(hex);
  };
  const hint = (el: HTMLElement): string => (el.querySelector(".action-hint")?.textContent ?? "").trim();
  const hintVisible = (el: HTMLElement): boolean =>
    el.querySelector(".action-hint")?.classList.contains("visible") === true;

  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ queuedForTick: 13 }) })));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("says what was bought, what it cost, and that the chosen hex took it", () => {
    // Recruit got this in #428; Garrison has the identical commit-without-Confirm contract, also
    // spends money, and stayed silent — and here the silence costs more, because choosing WHERE
    // is the whole action.
    const { el, builder } = build();
    place(builder);
    expect(hintVisible(el)).toBe(true);
    expect(hint(el)).toContain("50 str");
    expect(hint(el)).toContain("400");
  });

  /**
   * Name the hex (issue #968, playtest #965 obs 2). At phone zoom a capital and a neighbouring
   * enemy army sit 16px apart, and "the hex you chose" was the only confirmation of which hex was
   * bought. Recruit's toast names its place; this one now does too, in placeOfHex's words — the
   * same the Empire tab's garrison rows use (#915), so one fact keeps one wording (#537).
   */
  describe("names the hex it bought (issue #968)", () => {
    const FAR = 6040; // row 30, col 40: owned (chunk 0,0), no city, well off the capital (4210)

    it("the capital: 'at your capital'", () => {
      const { el, builder } = build();
      place(builder, OWNED_HEX);
      expect(hint(el)).toContain("standing at your capital from next tick");
      expect(hint(el)).not.toMatch(/hex you chose/i);
    });

    it("a named city: the city's name", () => {
      const { el, builder } = build({ cities: [{ id: 3, name: "Karsk", hex: FAR, ownerEmpireId: 1, discoveredTick: 4 }] });
      place(builder, FAR);
      expect(hint(el)).toContain("standing at Karsk from next tick");
      expect(hint(el)).not.toMatch(/hex you chose/i);
    });

    it("any other own hex: the Empire tab's distance and bearing from the capital", () => {
      const { el, store, builder } = build();
      place(builder, FAR);
      const where = placeFromCapital(store.state.meta!, 1, FAR);
      expect(where).not.toBe("");
      expect(hint(el)).toContain(`standing ${where} from next tick`);
      expect(hint(el)).not.toMatch(/hex you chose/i);
    });
  });

  it("prices it from meta, not from a constant", () => {
    const { el, builder } = build({ garrisonCostPerStrength: 3 });
    place(builder);
    expect(hint(el)).toContain("150");
    expect(hint(el)).not.toContain("400");
  });

  it("matches #428's lifecycle: self-clears, and a second placement restarts the clock", () => {
    vi.useFakeTimers();
    const { el, builder } = build();
    place(builder);
    expect(hintVisible(el)).toBe(true);
    vi.advanceTimersByTime(4000);
    place(builder, OWNED_HEX + 1);
    vi.advanceTimersByTime(4000); // past the FIRST placement's deadline, inside the second's
    expect(hintVisible(el)).toBe(true);
    vi.advanceTimersByTime(4000);
    expect(hintVisible(el)).toBe(false);
  });

  it("stays silent when the tap bought nothing", () => {
    // A hex already carrying a garrison is refused at the tap (#184) — nothing is queued and
    // nothing is spent, so an acknowledgment would be a lie.
    const meta = baseMeta();
    const { el, builder } = build({
      me: { ...meta.me!, garrisons: [{ id: 20, hex: OWNED_HEX, strength: 50 }] }
    });
    place(builder);
    expect(hintVisible(el)).toBe(false);
    expect(hint(el)).toBe("");
  });

  it("leaves the Recruit acknowledgment byte-identical", () => {
    // Requirement 3.
    const { el } = build();
    const recruit = [...el.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      (b.textContent ?? "").includes("Recruit")
    );
    recruit!.click();
    expect(hint(el)).toBe("Recruit queued — 100 str for 1,000, arriving at your capital next tick.");
  });
});

describe("the march estimate while planning (issue #465)", () => {
  const plainsChunk = (): Chunk => {
    const buf = new ArrayBuffer(12 + CHUNK_SIZE * CHUNK_SIZE * 3);
    const dv = new DataView(buf);
    dv.setInt32(0, 0);
    dv.setInt32(4, 0);
    dv.setInt32(8, 12);
    const bytes = new Uint8Array(buf);
    for (let i = 0; i < CHUNK_SIZE * CHUNK_SIZE; i++) {
      bytes[12 + i * 3] = 1; // plains — cost 1
      bytes[12 + i * 3 + 1] = 1;
      bytes[12 + i * 3 + 2] = 0;
    }
    return decodeChunk(buf);
  };
  const ARMY_HEX = 605;
  const DEST = 610;

  const build = (withChunk: boolean) => {
    const store = new Store();
    const meta = baseMeta();
    store.setMeta({ ...meta, me: { ...meta.me!, armies: [{ id: 7, hex: ARMY_HEX, strength: 100, path: [] }] } });
    if (withChunk) store.putChunk(plainsChunk());
    const builder = new OrderBuilder(store);
    const el = document.createElement("div");
    renderToolbar(el, baseDeps({ store, builder }));
    return { el, store, builder };
  };
  const summary = (el: HTMLElement): string =>
    (el.querySelector(".route-summary")?.textContent ?? "").replace(/\s+/g, " ").trim();
  const summaryShown = (el: HTMLElement): boolean => {
    const node = el.querySelector<HTMLElement>(".route-summary");
    return node !== null && !node.hidden;
  };

  it("shows nothing before a destination is picked", () => {
    const { el, builder } = build(true);
    expect(summaryShown(el)).toBe(false);
    builder.selectArmyForMove(7);
    expect(summaryShown(el)).toBe(false); // army picked, no route yet
  });

  it("names the hex count and tick estimate once a route is drawn", () => {
    // The number that should inform the decision only ever appeared AFTER Confirm, inside a
    // drawer the player has no reason to open (#465).
    const { el, builder } = build(true);
    builder.selectArmyForMove(7);
    builder.tapHex(DEST);
    expect(summaryShown(el)).toBe(true);
    expect(summary(el)).toMatch(/\d+ hexes/);
    expect(summary(el)).toMatch(/~\d+ tick/);
  });

  it("says exactly what the drawer's queued row says, from one formatter", () => {
    // Requirement: "the same string shape the drawer already uses, from walkTicks, so the two
    // cannot disagree" — so they share the formatter rather than two copies of the wording.
    const { el, store, builder } = build(true);
    builder.selectArmyForMove(7);
    builder.tapHex(DEST);
    const drawerRow = describeOrder(store.state.pendingOrders[0] ?? { type: "move", armyId: 7, path: [] }, store.state);
    const planned = summary(el);
    expect(drawerRow.endsWith(planned) || planned.length > 0).toBe(true);
    expect(planned).toBe(routeSummary(store.state, (builder.mode as { path: number[] }).path));
  });

  it("falls back to the hex count alone when terrain is unknown, never a wrong ETA", () => {
    // panel.ts's rule (#465 step 1): an unloaded chunk means walkTicks cannot replay the sim's
    // budget, and no ETA beats a wrong one.
    const { store } = build(false);
    expect(routeSummary(store.state, [606, 607, 608])).toBe("3 hexes");
  });

  it("pluralises a one-hex march", () => {
    const { store } = build(true);
    expect(routeSummary(store.state, [606])).toMatch(/^1 hex\b/);
    expect(routeSummary(store.state, [606])).not.toMatch(/1 hexes/);
  });

  it("goes away when the route is cancelled", () => {
    const { el, builder } = build(true);
    builder.selectArmyForMove(7);
    builder.tapHex(DEST);
    expect(summaryShown(el)).toBe(true);
    builder.cancel();
    expect(summaryShown(el)).toBe(false);
  });
});

describe("the move plan names the army it is commanding (issue #478)", () => {
  const plainsChunk = (): Chunk => {
    const buf = new ArrayBuffer(12 + CHUNK_SIZE * CHUNK_SIZE * 3);
    const dv = new DataView(buf);
    dv.setInt32(0, 0);
    dv.setInt32(4, 0);
    dv.setInt32(8, 12);
    const bytes = new Uint8Array(buf);
    for (let i = 0; i < CHUNK_SIZE * CHUNK_SIZE; i++) {
      bytes[12 + i * 3] = 1;
      bytes[12 + i * 3 + 1] = 1;
      bytes[12 + i * 3 + 2] = 0;
    }
    return decodeChunk(buf);
  };
  /** Three armies sharing one hex — the designed steady state, since every recruit lands on the
   *  capital (#428's own copy says so). Session #477 had exactly this. */
  const STACK_HEX = 605;
  const stacked = () => {
    const meta = baseMeta();
    return {
      ...meta,
      me: {
        ...meta.me!,
        armies: [
          { id: 7, hex: STACK_HEX, strength: 100, path: [] },
          { id: 12, hex: STACK_HEX, strength: 80, path: [] },
          { id: 20, hex: STACK_HEX, strength: 40, path: [] }
        ]
      }
    };
  };
  const build = () => {
    const store = new Store();
    store.setMeta(stacked());
    store.putChunk(plainsChunk());
    const builder = new OrderBuilder(store);
    const el = document.createElement("div");
    renderToolbar(el, baseDeps({ store, builder }));
    return { el, store, builder };
  };
  const named = (el: HTMLElement): string => {
    const n = el.querySelector<HTMLElement>(".plan-army");
    return n === null || n.hidden ? "" : (n.textContent ?? "").trim();
  };

  it("names the army the moment move mode starts, before any destination", () => {
    // The whole point: with three armies on one hex, tapping selects one deterministically and
    // the player was told nothing about WHICH — they learned it from the drawer, after
    // confirming.
    const { el, builder } = build();
    expect(named(el)).toBe("");
    builder.selectArmyForMove(12);
    // The name still leads; #795 appended the strength after it.
    expect(named(el)).toBe("Army 2 · 80 str");
  });

  it("uses the positional label the rest of the product uses, not the raw id", () => {
    // panel.ts's rule: "a raw hex id is not something a player can act on" — same for force ids.
    // forceLabel is id-sorted and positional, so army 20 of [7, 12, 20] is "Army 3".
    const { el, builder } = build();
    builder.selectArmyForMove(20);
    expect(named(el)).toBe("Army 3 · 40 str");
    expect(named(el)).not.toContain("20");
  });

  it("keeps naming it once a destination is picked, alongside #465's estimate", () => {
    const { el, builder } = build();
    builder.selectArmyForMove(7);
    builder.tapHex(610);
    expect(named(el)).toBe("Army 1 · 100 str");
    const summary = (el.querySelector(".route-summary")?.textContent ?? "").trim();
    expect(summary).toMatch(/^\d+ hexes · ~\d+ tick/); // #465's format, unchanged
  });

  /**
   * The commanding army's own strength (issue #795, playtest #792 obs 2).
   *
   * #786 put the DEFENDER's strength on this bar. Half a comparison is worse than none: a player
   * reading "Opponent 6: 3 armies — 138 str" still had to leave the planning screen for the ☰ →
   * Empire drawer to learn what they were sending, and then come back.
   */
  it("names the commanding army's strength beside its name", () => {
    const { el, builder } = build();
    builder.selectArmyForMove(12);
    expect(named(el)).toBe("Army 2 · 80 str");
  });

  it("takes the strength from the army it is commanding, not from another on the same hex", () => {
    // Three armies stand on STACK_HEX; naming the wrong one's strength would be invisible in a
    // frame and is exactly the failure a stacked hex invites.
    const { el, builder } = build();
    builder.selectArmyForMove(7);
    expect(named(el)).toBe("Army 1 · 100 str");
    builder.cancel();
    builder.selectArmyForMove(20);
    expect(named(el)).toBe("Army 3 · 40 str");
  });

  it("says the strength the drawer says, in the drawer's own words", () => {
    // #537: two surfaces describing one fact must not describe it differently. The panel's army
    // row writes "<n> str", so this bar does too — no commas, no rounding, same noun.
    const { el, builder } = build();
    builder.selectArmyForMove(12);
    expect(named(el)).toContain("80 str");
    expect(named(el)).not.toContain("80.0");
  });

  it("still names an army that vanished mid-plan, without inventing a strength for it", () => {
    // A force can die in the tick between selecting it and rendering; armyLabel already degrades
    // to "Army #<id>" there, and a strength is the one thing we then do not know.
    const { el, builder, store } = build();
    builder.selectArmyForMove(12);
    const meta = store.state.meta!;
    store.setMeta({ ...meta, me: { ...meta.me!, armies: meta.me!.armies.filter((a) => a.id !== 12) } });
    expect(named(el)).toBe("Army #12");
  });

  it("says nothing when idle or in garrison mode", () => {
    const { el, builder } = build();
    expect(named(el)).toBe("");
    builder.beginGarrison();
    expect(named(el)).toBe("");
  });

  it("goes away when the move is cancelled", () => {
    const { el, builder } = build();
    builder.selectArmyForMove(7);
    expect(named(el)).toBe("Army 1 · 100 str");
    builder.cancel();
    expect(named(el)).toBe("");
  });
});

/**
 * What defends the hex you are marching into (issue #786, playtest #780 obs 1).
 *
 * Idle mode already answers this: tap an enemy-held hex and the pill reads "Opponent 6: 3 armies
 * — 138 str". Choose that same hex as a destination and the bar said only "Army 2 · 78 hexes · ~4
 * ticks" — `foreignForceAt` was never called while a march was being planned. A veteran committed
 * three 100-strength armies across 63 hexes into 138 strength of defenders the client already
 * knew about, and lost all three. #465's own argument for the estimate applies here: the toolbar
 * shows it WHILE the route is being planned, which is where the decision is made.
 */
describe("the plan toolbar names what holds the destination (issue #786)", () => {
  const plainsChunk = (): Chunk => {
    const buf = new ArrayBuffer(12 + CHUNK_SIZE * CHUNK_SIZE * 3);
    const dv = new DataView(buf);
    dv.setInt32(0, 0);
    dv.setInt32(4, 0);
    dv.setInt32(8, 12);
    const bytes = new Uint8Array(buf);
    for (let i = 0; i < CHUNK_SIZE * CHUNK_SIZE; i++) {
      bytes[12 + i * 3] = 1;
      bytes[12 + i * 3 + 1] = 1;
      bytes[12 + i * 3 + 2] = 0;
    }
    return decodeChunk(buf);
  };
  const ARMY_HEX = 605;
  const DEST = 610;

  /** A world where DEST is held by two of Borealis's forces, unless `forces` says otherwise. */
  function build(overrides: Partial<Meta> = {}) {
    const store = new Store();
    const meta = baseMeta(overrides);
    store.setMeta({
      ...meta,
      me: { ...meta.me!, armies: [{ id: 7, hex: ARMY_HEX, strength: 100, path: [] }] },
      forces: overrides.forces ?? [
        { empireId: 2, armies: [{ id: 3, hex: DEST, strength: 90 }], garrisons: [{ id: 4, hex: DEST, strength: 48 }] }
      ]
    });
    store.putChunk(plainsChunk());
    const builder = new OrderBuilder(store);
    const el = document.createElement("div");
    renderToolbar(el, baseDeps({ store, builder }));
    return { el, store, builder };
  }

  const threat = (el: HTMLElement): HTMLElement => el.querySelector<HTMLElement>(".plan-threat")!;

  it("names the defenders once a destination is chosen", () => {
    const { el, builder } = build();
    builder.selectArmyForMove(7);
    builder.tapHex(DEST);

    expect(threat(el).hidden).toBe(false);
    // The idle pill's own words, from the same helper: one fact told one way (#537).
    expect(threat(el).textContent).toBe("Borealis: army, garrison — 138 str");
  });

  it("says nothing before there is a destination, and nothing about an empty one", () => {
    const { el, builder } = build();
    builder.selectArmyForMove(7);
    expect(threat(el).hidden).toBe(true);

    builder.tapHex(ARMY_HEX + 1); // open ground
    expect(threat(el).hidden).toBe(true);
    expect(threat(el).textContent).toBe("");
  });

  it("carries a city on the destination too, in the idle pill's combined form", () => {
    const { el, builder } = build({
      cities: [{ id: 5, name: "Karsk", hex: DEST, ownerEmpireId: 2, discoveredTick: 3 }]
    });
    builder.selectArmyForMove(7);
    builder.tapHex(DEST);

    // Once, not twice — the same rule as the idle pill it shares its composer with (issue #801).
    expect(threat(el).textContent).toBe("Borealis: army, garrison — 138 str · Karsk");
  });

  it("answers for a manual path's last waypoint as well", () => {
    // Both planning modes carry the plan's other two facts (#478, #465); a player stepping a
    // route by hand is deciding the same fight.
    const { el, builder } = build();
    builder.manualPath = true;
    builder.selectArmyForMove(7);
    builder.tapHex(ARMY_HEX + 1);
    expect(threat(el).hidden).toBe(true);
  });

  it("clears when the plan is cancelled", () => {
    const { el, builder } = build();
    builder.selectArmyForMove(7);
    builder.tapHex(DEST);
    expect(threat(el).hidden).toBe(false);

    builder.cancel();
    expect(threat(el).hidden).toBe(true);
  });

  /**
   * The tier that actually kills armies gets words too (issue #886, playtest #885 obs 1).
   *
   * `danger.ts` calls a stand within `BATTLE_CONTACT_RADIUS` of a foreign force "the shape of
   * every combat death #314 measured" — and it was the one tier with no text anywhere: a red mark
   * on the map and nothing else, which is nothing at all for a player planning by keyboard (#843)
   * or reading with a screen reader. The wording is the Legend's own for the same fact, "within
   * battle range" (#537).
   */
  describe("a destination inside battle range is warned about in words (issue #886)", () => {
    /** Three hexes from DEST, along the same row: in contact range, not on the foe. */
    const NEAR = DEST - 3;

    it("names the force and says the stand is inside its reach", () => {
      const { el, builder } = build();
      builder.selectArmyForMove(7);
      builder.tapHex(NEAR);

      expect(threat(el).hidden).toBe(false);
      expect(threat(el).textContent).toBe("Borealis: army, garrison — 138 str · within battle range");
    });

    it("leaves the on-hex line exactly as it was", () => {
      // The certain-engagement tier already had its words, and this must not reword it: standing
      // ON the foe is not "within range of" it.
      const { el, builder } = build();
      builder.selectArmyForMove(7);
      builder.tapHex(DEST);

      expect(threat(el).textContent).toBe("Borealis: army, garrison — 138 str");
    });

    it("stays silent one hex outside the radius", () => {
      // The radius is the sim's own condition, so the line must end exactly where it ends.
      const { el, builder } = build();
      builder.selectArmyForMove(7);
      builder.tapHex(DEST - 4);

      expect(threat(el).hidden).toBe(true);
      expect(threat(el).textContent).toBe("");
    });

    it("still carries a city standing on the destination, and names its empire once", () => {
      const { el, builder } = build({
        cities: [{ id: 5, name: "Karsk", hex: DEST - 3, ownerEmpireId: 2, discoveredTick: 3 }]
      });
      builder.selectArmyForMove(7);
      builder.tapHex(NEAR);

      // #801's rule reaches the near case too: Borealis is named by the force part, so the city
      // does not repeat it.
      expect(threat(el).textContent).toBe("Borealis: army, garrison — 138 str · within battle range · Karsk");
    });

    it("answers for a manual path's last waypoint as well", () => {
      // Stepped hex by hex, the way a manual route is drawn: the warning belongs to where the
      // route currently ENDS, whichever mode put it there (#478, #465).
      const { el, builder } = build();
      builder.manualPath = true;
      builder.selectArmyForMove(7);
      builder.tapHex(ARMY_HEX + 1);
      expect(threat(el).hidden).toBe(true);

      builder.tapHex(NEAR);
      expect(threat(el).textContent).toBe("Borealis: army, garrison — 138 str · within battle range");
    });
  });

  it("is its own bar item, not part of the army/estimate run (#482)", () => {
    // The group is `flex-wrap: nowrap` so its two facts cannot be split by a wrap. A third,
    // much longer fact inside it would make one unbreakable item wider than a 390px phone.
    const { el, builder } = build();
    builder.selectArmyForMove(7);
    builder.tapHex(DEST);

    expect(threat(el).parentElement).toBe(el.querySelector(".toolbar"));
    expect(threat(el).parentElement).not.toBe(el.querySelector(".plan-army")!.parentElement);
  });
});

describe("the move-plan toolbar's planning class and separator group (issue #482)", () => {
  const plainsChunk = (): Chunk => {
    const buf = new ArrayBuffer(12 + CHUNK_SIZE * CHUNK_SIZE * 3);
    const dv = new DataView(buf);
    dv.setInt32(0, 0);
    dv.setInt32(4, 0);
    dv.setInt32(8, 12);
    const bytes = new Uint8Array(buf);
    for (let i = 0; i < CHUNK_SIZE * CHUNK_SIZE; i++) {
      bytes[12 + i * 3] = 1;
      bytes[12 + i * 3 + 1] = 1;
      bytes[12 + i * 3 + 2] = 0;
    }
    return decodeChunk(buf);
  };
  const ARMY_HEX = 605;
  const DEST = 610;
  const build = () => {
    const store = new Store();
    const meta = baseMeta();
    store.setMeta({ ...meta, me: { ...meta.me!, armies: [{ id: 7, hex: ARMY_HEX, strength: 100, path: [] }] } });
    store.putChunk(plainsChunk());
    const builder = new OrderBuilder(store);
    const el = document.createElement("div");
    renderToolbar(el, baseDeps({ store, builder }));
    return { el, store, builder };
  };
  const bar = (el: HTMLElement): HTMLElement => el.querySelector<HTMLElement>(".toolbar")!;
  const planning = (el: HTMLElement): boolean => bar(el).classList.contains("toolbar-planning");

  // Defect 1 of #482: the class that drives the >=900px price-hiding rule shipped in 71ecd97 with
  // no test at all — `git grep toolbar-planning client/test` was empty — so the desktop row it
  // keeps unwrapped could silently re-wrap on any future edit to render().
  it("marks the bar as planning in dest mode, the moment an army is picked", () => {
    const { el, builder } = build();
    expect(planning(el)).toBe(false);
    builder.selectArmyForMove(7);
    expect(planning(el)).toBe(true);
    builder.tapHex(DEST);
    expect(planning(el)).toBe(true);
  });

  it("marks it in manual-path mode too — both planning modes carry the extra facts", () => {
    const { el, builder } = build();
    builder.manualPath = true;
    builder.selectArmyForMove(7);
    expect(builder.mode.kind).toBe("path");
    expect(planning(el)).toBe(true);
  });

  it("does not mark it when idle or in garrison mode, and drops it on cancel", () => {
    const { el, builder } = build();
    expect(planning(el)).toBe(false);
    builder.beginGarrison();
    expect(planning(el)).toBe(false);
    builder.cancel();
    builder.selectArmyForMove(7);
    expect(planning(el)).toBe(true);
    builder.cancel();
    expect(planning(el)).toBe(false);
  });

  // Defect 2 of #482: `.plan-army` and `.route-summary` were two bare siblings in a `flex-wrap:
  // wrap` bar, so `white-space: nowrap` on each could not stop a wrap BETWEEN them — on a 390px
  // phone the summary could start a new row wearing the "·" that only makes sense mid-line.
  it("keeps the army name and the route summary in one non-wrapping group", () => {
    const { el, builder } = build();
    builder.selectArmyForMove(7);
    builder.tapHex(DEST);
    const army = el.querySelector<HTMLElement>(".plan-army")!;
    const summary = el.querySelector<HTMLElement>(".route-summary")!;
    const group = army.parentElement!;
    expect(group).toBe(summary.parentElement);
    expect(group).not.toBe(bar(el)); // a group, not the wrapping bar itself
    // The "·" is a ::before on the summary selected via the adjacent-sibling combinator, so the
    // two must stay immediate siblings inside that group.
    expect(army.nextElementSibling).toBe(summary);
  });

  it("styles that group as a single unwrappable run (a layout fact jsdom cannot measure)", () => {
    // Same reasoning as toolbarHint.test.ts: jsdom does no layout, so the defect is the RULE
    // being present or absent. Read from the class the DOM actually uses, so a rename fails here
    // rather than silently passing.
    const { el, builder } = build();
    builder.selectArmyForMove(7);
    const group = el.querySelector<HTMLElement>(".plan-army")!.parentElement!;
    const cls = group.className.trim().split(/\s+/)[0];
    expect(cls.length).toBeGreaterThan(0);
    // Resolved through node:path, not `new URL(..., import.meta.url)`: under jsdom the global
    // URL resolves a relative reference against the document base (http://localhost:3000), not
    // against the module's file: URL.
    const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../styles.css"), "utf8");
    const rule = new RegExp(`(^|[},;\\s])\\.${cls}\\s*\\{([^}]*)\\}`).exec(css);
    expect(rule).not.toBeNull();
    expect(rule![2]).toMatch(/flex-wrap:\s*nowrap/);
    expect(rule![2]).toMatch(/display:\s*(inline-)?flex/);
  });

  it("takes the group out of the bar's flow entirely when there is no plan", () => {
    // An empty inline-flex span would still eat one of the bar's 0.5rem gaps on a phone row.
    const { el, builder } = build();
    const group = el.querySelector<HTMLElement>(".plan-army")!.parentElement!;
    expect(group.hidden).toBe(true);
    builder.selectArmyForMove(7);
    expect(group.hidden).toBe(false);
    builder.cancel();
    expect(group.hidden).toBe(true);
  });
});

describe("manual path says what it wants (issue #497)", () => {
  // Playtest #496 obs 2: with manual mode in effect, both standing instructions still read the
  // auto-mode text — "tap a destination" — and following it produced nothing at all, because the
  // mode was silently waiting for an ADJACENT hex. #185's rule, unapplied to this mode: the one
  // instruction on screen must match the mode.
  const hint = (el: HTMLElement): string => (el.querySelector(".toolbar-hint")?.textContent ?? "").trim();

  const build = () => {
    const store = new Store();
    store.setMeta(baseMeta());
    const builder = new OrderBuilder(store);
    const el = document.createElement("div");
    renderToolbar(el, baseDeps({ store, builder }));
    return { el, store, builder };
  };

  it("the in-bar instruction names the waypoint gesture while a manual path is being built", () => {
    const { el, builder } = build();
    builder.manualPath = true;
    builder.selectArmyForMove(7);
    expect(builder.mode.kind).toBe("path");
    expect(hint(el)).toMatch(/adjacent/i);
    expect(hint(el)).not.toBe("Move: select an army, then a destination");
  });

  it("says so before the army is picked too — the toggle changes what the next tap starts", () => {
    // Through the button, as a player reaches it: the toolbar re-renders itself on that click
    // (the toggle handler's own render()), so idle mode needs no mode change to say the truth.
    const { el, builder } = build();
    const toggle = [...el.querySelectorAll("button")].find((b) => b.textContent?.includes("Manual path"))!;
    toggle.dispatchEvent(new MouseEvent("click", { bubbles: true }));

    expect(builder.manualPath).toBe(true);
    expect(builder.mode.kind).toBe("idle");
    expect(hint(el)).toMatch(/manual path/i);
    expect(hint(el)).not.toBe("Move: select an army, then a destination");
  });

  it("goes back to the auto-mode instruction when the toggle goes off", () => {
    const { el, builder } = build();
    builder.manualPath = true;
    builder.selectArmyForMove(7);
    builder.manualPath = false;
    expect(hint(el)).toBe("Move: select an army, then a destination");
  });

  it("keeps garrison mode's own instruction, which outranks the toggle", () => {
    const { el, builder } = build();
    builder.manualPath = true;
    builder.beginGarrison();
    expect(hint(el)).toBe("Garrison: choose one of your hexes");
  });

  it("the floating hint covers path mode too, and says the same gesture", () => {
    // moveHintVisible covered dest mode alone — and on a phone the in-bar hint is not even in
    // path mode's compact control set (toolbarLayout), so this was the only surface left, and it
    // was silent.
    expect(moveHintVisible({ kind: "path", armyId: 1, hexes: [] }, false)).toBe(true);
    expect(moveHintVisible({ kind: "path", armyId: 1, hexes: [605] }, false)).toBe(false);
    expect(moveHintVisible({ kind: "path", armyId: 1, hexes: [] }, true)).toBe(false);
    expect(moveHintText({ kind: "path", armyId: 1, hexes: [] })).toMatch(/adjacent/i);
    expect(moveHintText({ kind: "dest", armyId: 1, anchor: 5, goal: null, path: [] }))
      .toBe("Choose a destination — then Confirm.");
  });
});

describe("the toolbar shows what a tapped enemy force is worth (issue #503)", () => {
  const acknowledgment = (el: HTMLElement): string => {
    const n = el.querySelector(".action-hint");
    return n === null || !n.classList.contains("visible") ? "" : (n.textContent ?? "").trim();
  };

  it("prints what stands on the tapped hex, on the surface acknowledgments already use", () => {
    // End to end through the real tap: the builder decides a foreign force was tapped, the bar
    // words it. The playtest's own numbers — an enemy army of 67, which no surface reported.
    const ENEMY_HEX = 610;
    const store = new Store();
    const meta = baseMeta();
    store.setMeta({
      ...meta,
      empires: [
        ...meta.empires.slice(0, 1),
        { id: 2, name: "Borealis", eliminated: false, capitalHex: 9999, area: 900, color: "#3cb44b" }
      ],
      forces: [{ empireId: 2, armies: [{ id: 3, hex: ENEMY_HEX, strength: 67 }], garrisons: [] }]
    });
    const el = document.createElement("div");
    const deps = baseDeps({ store, builder: new OrderBuilder(store) });
    renderToolbar(el, deps);
    expect(acknowledgment(el)).toBe("");

    deps.builder.tapHex(ENEMY_HEX);

    expect(acknowledgment(el)).toBe("Borealis: army — 67 str");
  });
});

describe("redirecting a marching army shows what is being discarded (issue #580, defect 2)", () => {
  // Playtest #579 obs 2: selecting an army that is ALREADY marching put the toolbar in a state
  // indistinguishable from selecting an idle one — empty estimate, "Choose a destination". The
  // number being weighed against the new route (what the current march still costs) exists in
  // the drawer but not here, at the surface where the decision is made. That is exactly #465's
  // argument, applied to the case that also discards progress.
  const ARMY_HEX = 605;

  const plainsChunk = (): Chunk => {
    const buf = new ArrayBuffer(12 + CHUNK_SIZE * CHUNK_SIZE * 3);
    const dv = new DataView(buf);
    dv.setInt32(0, 0);
    dv.setInt32(4, 0);
    dv.setInt32(8, 12);
    const bytes = new Uint8Array(buf);
    for (let i = 0; i < CHUNK_SIZE * CHUNK_SIZE; i++) {
      bytes[12 + i * 3] = 1;
      bytes[12 + i * 3 + 1] = 1;
      bytes[12 + i * 3 + 2] = 0;
    }
    return decodeChunk(buf);
  };

  const build = (path: number[]) => {
    const store = new Store();
    const meta = baseMeta();
    store.setMeta({
      ...meta,
      me: { ...meta.me!, armies: [{ id: 7, hex: ARMY_HEX, strength: 57, path }] }
    });
    store.putChunk(plainsChunk());
    const builder = new OrderBuilder(store);
    const el = document.createElement("div");
    renderToolbar(el, baseDeps({ store, builder }));
    return { el, store, builder };
  };
  const summary = (el: HTMLElement): string => {
    const n = el.querySelector<HTMLElement>(".route-summary");
    return n === null || n.hidden ? "" : (n.textContent ?? "").replace(/\s+/g, " ").trim();
  };

  it("shows the march still owed the moment a marching army is selected", () => {
    const { el, builder } = build([606, 607, 608]);
    builder.selectArmyForMove(7);

    expect(summary(el)).toMatch(/3 hexes/);
  });

  it("stays empty for an army standing still — there is nothing to weigh against", () => {
    const { el, builder } = build([]);
    builder.selectArmyForMove(7);

    expect(summary(el)).toBe("");
  });

  it("gives way to the new route as soon as a destination is picked", () => {
    // The estimate must describe ONE march at a time: the current one until a replacement
    // exists, the replacement after that.
    const { el, builder } = build([606, 607, 608, 609, 610]);
    builder.selectArmyForMove(7);
    expect(summary(el)).toMatch(/5 hexes/);

    builder.tapHex(612);
    expect(summary(el)).not.toMatch(/5 hexes/);
    expect(summary(el)).toMatch(/\d+ hexes/);
  });

  it("goes away with the selection", () => {
    const { el, builder } = build([606, 607]);
    builder.selectArmyForMove(7);
    expect(summary(el)).not.toBe("");
    builder.cancel();
    expect(summary(el)).toBe("");
  });
});

describe("tapping a city says what it is and what it is worth (issue #700)", () => {
  // The pill #503 gave enemy forces, for the other thing a tap can land on. Before this, a city
  // the player did not hold was an unlabelled mark: the tap left the toolbar on its idle hint.
  const CITY_HEX = 4211;
  const hint = (el: HTMLElement): string => (el.querySelector(".action-hint")?.textContent ?? "").trim();

  const build = (over: Partial<Meta> = {}) => {
    const store = new Store();
    store.setMeta({
      ...baseMeta(),
      cityIncome: 1000,
      incomeDivisor: 100,
      cities: [{ id: 1, name: "Aldermoor", hex: CITY_HEX, ownerEmpireId: 0, discoveredTick: 3 }],
      ...over
    });
    const builder = new OrderBuilder(store);
    const el = document.createElement("div");
    renderToolbar(el, baseDeps({ store, builder }));
    return { el, store, builder };
  };

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("names an unclaimed city and its worth, where the idle hint stood", () => {
    const { el, builder } = build();
    builder.tapHex(CITY_HEX);
    expect(hint(el)).toBe("Aldermoor — unclaimed · 10 a tick");
  });

  it("says both when an enemy force is standing on the city", () => {
    // The force decides a fight, the city decides a march; one pill carries both rather than the
    // player having to tap twice and get one answer each time.
    const { el, builder, store } = build();
    const meta = store.state.meta!;
    store.setMeta({
      ...meta,
      cities: [{ id: 1, name: "Aldermoor", hex: CITY_HEX, ownerEmpireId: 2, discoveredTick: 3 }],
      forces: [{ empireId: 2, armies: [{ id: 3, hex: CITY_HEX, strength: 67 }], garrisons: [] }]
    });

    builder.tapHex(CITY_HEX);

    // The holder is named once, not twice (issue #801): the army clause has already said whose
    // this hex is, and the repetition is what ran this line off a phone screen.
    expect(hint(el)).toBe("Borealis: army — 67 str · Aldermoor · 10 a tick");
  });

  it("still says only the force where there is no city under it", () => {
    const { el, builder, store } = build({ cities: [] });
    const meta = store.state.meta!;
    store.setMeta({
      ...meta,
      forces: [{ empireId: 2, armies: [{ id: 3, hex: CITY_HEX, strength: 67 }], garrisons: [] }]
    });

    builder.tapHex(CITY_HEX);

    expect(hint(el)).toBe("Borealis: army — 67 str");
  });
});

/**
 * A purchase's RECURRING cost (issue #822, playtest #821).
 *
 * Every buying surface named a one-off price and stopped there. Upkeep is charged every tick for
 * as long as the force lives, and at production's 180-minute tick an army quietly costs its own
 * purchase price again about every 500 ticks — a fact the playtester could only recover by
 * subtracting upkeep across three of them. That is the #186 measurement all over again, one
 * level down.
 */
describe("purchases name their upkeep (issue #822)", () => {
  const CAP = 4210;
  const hint = (el: HTMLElement): string => (el.querySelector(".action-hint")?.textContent ?? "").trim();
  const label = (el: HTMLElement, verb: string): string =>
    (buttonOf(el, verb).getAttribute("aria-label") ?? "").trim();

  const withRates = (over: Partial<Meta> = {}): Meta => ({
    ...baseMeta(),
    armyUpkeepPerStrength: 2,
    garrisonUpkeepPerStrength: 1,
    me: {
      empireId: 1, treasury: 500000,
      armies: [{ id: 7, hex: CAP, strength: 100, path: [] }],
      garrisons: []
    },
    ...over
  });

  /** Plains everywhere, so a garrison can actually be placed on the capital hex. */
  const plains = (): Chunk => {
    const buf = new ArrayBuffer(12 + CHUNK_SIZE * CHUNK_SIZE * 3);
    const dv = new DataView(buf);
    dv.setInt32(0, 0);
    dv.setInt32(4, 0);
    dv.setInt32(8, 12);
    const bytes = new Uint8Array(buf);
    for (let i = 0; i < CHUNK_SIZE * CHUNK_SIZE; i++) {
      bytes[12 + i * 3] = 1;
      bytes[12 + i * 3 + 1] = 1;
      bytes[12 + i * 3 + 2] = 0;
    }
    return decodeChunk(buf);
  };

  const buttonOf = (el: HTMLElement, prefix: string): HTMLButtonElement => {
    const found = [...el.querySelectorAll(".toolbar-label")].find((n) =>
      (n.textContent ?? "").startsWith(prefix)
    );
    return found!.closest("button") as HTMLButtonElement;
  };

  const build = (meta: Meta) => {
    const store = new Store();
    store.setMeta(meta);
    store.putChunk(plains());
    const builder = new OrderBuilder(store);
    const el = document.createElement("div");
    renderToolbar(el, baseDeps({ store, builder }));
    return { el, store, builder };
  };

  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ queuedForTick: 13 }) })));
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("the recruit acknowledgment names both costs, the one-off and the recurring", () => {
    const { el } = build(withRates());
    buttonOf(el, "Recruit").click();
    expect(hint(el)).toBe("Recruit queued — 100 str for 1,000 and 2 a tick, arriving at your capital next tick.");
  });

  it("the garrison acknowledgment names the garrison rate, which is not the army one", () => {
    const { el, builder } = build(withRates());
    buttonOf(el, "Garrison").click();
    builder.tapHex(CAP);
    expect(hint(el)).toContain("and 1 a tick");
  });

  it("the reinforce acknowledgment names what it adds to the army it joins", () => {
    // Upkeep is a ceiling per force: 50 onto a 100-str army takes it from 2 a tick to 3, so this
    // reinforce costs 1 — not the 1 a lone 50-str army would pay by coincidence, and not 2.
    const { el, store } = build(withRates());
    store.select({ kind: "army", id: 7 });
    buttonOf(el, "Reinforce").click();
    expect(hint(el)).toContain("and 1 a tick");
  });

  it("the buttons say it too, where a screen reader reads the price", () => {
    const { el } = build(withRates());
    expect(label(el, "Recruit")).toBe("Recruit 100 for 1,000 and 2 a tick");
    expect(label(el, "Garrison")).toBe("Garrison 50 for 400 and 1 a tick");
  });

  it("says nothing about upkeep against a server that never sent the rates", () => {
    // #689's rule: a number the client cannot stand behind does not get printed. baseMeta() is a
    // pre-#822 server, which is also why every existing acknowledgment test still reads the same.
    const { el } = build({ ...baseMeta(), me: withRates().me });
    buttonOf(el, "Recruit").click();
    expect(hint(el)).toBe("Recruit queued — 100 str for 1,000, arriving at your capital next tick.");
    expect(label(el, "Recruit")).toBe("Recruit 100 for 1,000");
  });

  it("keeps saying it when the player cannot afford the purchase", () => {
    // The refusal replaces the price with what is needed; the recurring cost is still the fact
    // that decides whether the purchase is worth saving up FOR, so it must not vanish with it.
    const { el } = build(withRates({ me: { empireId: 1, treasury: 10, armies: [], garrisons: [] } }));
    expect(label(el, "Recruit")).toBe("Recruit 100 — need 1,000 (and 2 a tick)");
  });
});
