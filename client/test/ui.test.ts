// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CHUNK_SIZE, chunkId, decodeChunk } from "../src/chunk";
import type { Chunk } from "../src/chunk";
import type { Meta, TickEvent } from "../src/net";
import { BATTLE_CONTACT_RADIUS } from "../src/danger";
import type { AppState } from "../src/store";
import type { PanelCallbacks } from "../src/ui/panel";
import { renderPanel } from "../src/ui/panel";
import { cityAt, ownCapitalSiege } from "../src/ui/orders";
import {
  formatCountdown,
  MAX_LOG_ENTRIES,
  notableMark,
  refreshReportHistory,
  ReportLog,
  renderReport,
  resetSentence,
  seedReportHistoryInto,
  seedReportInto
} from "../src/ui/report";
import { OrderBuilder } from "../src/orders";
import { Store } from "../src/store";

function noopCallbacks(overrides: Partial<PanelCallbacks> = {}): PanelCallbacks {
  return {
    onChangePassword: async () => {},
    onLogout: async () => {},
    onRespawn: async () => {},
    onArmyTap: () => {},
    onMoveArmy: () => {},
    onDisbandArmy: () => {},
    onDisbandGarrison: () => {},
    onGarrisonTap: () => {},
    onCenterHex: () => {},
    orders: { onCancelOrder: () => {}, onOrderTap: () => {} },
    ...overrides
  };
}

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
    // What a held city pays its owner, at the shipped tuning: 1000 into the sum, divided by 100.
    cityIncome: 1000,
    incomeDivisor: 100,
    empires: [
      { id: 1, name: "Aurelia", eliminated: false, capitalHex: 4210, area: 500, color: "#e6194b" },
      { id: 2, name: "Borealis", eliminated: false, capitalHex: 9999, area: 900, color: "#3cb44b" },
      { id: 3, name: "Caldera", eliminated: true, capitalHex: 1234, area: 100, color: "#4363d8" }
    ],
    me: {
      empireId: 1,
      treasury: 5000,
      armies: [
        { id: 7, hex: 605, strength: 100, path: [] },
        { id: 8, hex: 720, strength: 40, path: [] }
      ],
      garrisons: [{ id: 20, hex: 4210, strength: 50 }]
    },
    forces: [
      {
        empireId: 1,
        armies: [
          { id: 7, hex: 605, strength: 100 },
          { id: 8, hex: 720, strength: 40 }
        ],
        garrisons: [{ id: 20, hex: 4210, strength: 50 }]
      },
      { empireId: 2, armies: [], garrisons: [] },
      { empireId: 3, armies: [], garrisons: [] }
    ],
    ...overrides
  };
}

/**
 * `base` with an enemy army one hex east of `hex` — i.e. still in contact.
 *
 * The #179 cases below are about an ONGOING battle, and since #520 the panel distinguishes that
 * from one that ended last tick by asking whether a foreign force is still within
 * BATTLE_CONTACT_RADIUS. The fixture's foreign empires hold no forces at all, so without this the
 * three cases would silently become tests of the ENDED wording instead of the ongoing one they
 * are named for.
 */
function withEnemyInContact(base: Meta, hex: number): Meta {
  return {
    ...base,
    forces: [
      ...base.forces.filter((f) => f.empireId === 1),
      { empireId: 2, armies: [{ id: 30, hex: hex + 1, strength: 40 }], garrisons: [] }
    ]
  };
}

/** Chunk (0,0), plains everywhere — enough for terrainAt to resolve a short path. */
function plainsChunk(): Chunk {
  const TERRAIN_PLAINS = 1;
  const buf = new ArrayBuffer(12 + CHUNK_SIZE * CHUNK_SIZE * 3);
  const dv = new DataView(buf);
  dv.setInt32(0, 0); // cx
  dv.setInt32(4, 0); // cy
  dv.setInt32(8, 0); // tick
  const bytes = new Uint8Array(buf);
  for (let i = 0; i < CHUNK_SIZE * CHUNK_SIZE; i++) {
    bytes[12 + i * 3] = TERRAIN_PLAINS;
    bytes[12 + i * 3 + 1] = 1; // owner: mine
    bytes[12 + i * 3 + 2] = 0;
  }
  return decodeChunk(buf);
}

function baseState(overrides: Partial<AppState> = {}): AppState {
  return {
    meta: baseMeta(),
    chunks: new Map(),
    selection: null,
    pendingOrders: [],
    submittedOrders: [],
    lastReport: null,
    ...overrides
  };
}

describe("renderPanel", () => {
  it("shows the empire name, color swatch, and treasury", () => {
    const el = document.createElement("div");
    renderPanel(el, baseState(), noopCallbacks());

    expect(el.textContent).toContain("Aurelia");
    expect(el.textContent).toContain("5,000"); // separated since #186 — see the test below
    const swatch = el.querySelector(".color-swatch") as HTMLElement | null;
    expect(swatch).not.toBeNull();
    expect(swatch!.style.backgroundColor).toBeTruthy();
  });

  it("names what the queue adds to upkeep, beside what it takes from the treasury (#822)", () => {
    // #186 put the one-off total here because a playtester recovered it by subtracting treasuries
    // across a tick. The recurring half was recoverable only by subtracting UPKEEP across three
    // (#821), so it belongs on the same line rather than nowhere.
    const el = document.createElement("div");
    const meta = baseMeta();
    meta.armyUpkeepPerStrength = 2;
    meta.garrisonUpkeepPerStrength = 1;
    renderPanel(
      el,
      baseState({ meta, pendingOrders: [{ type: "recruit", strength: 100 }] }),
      noopCallbacks()
    );

    expect(el.querySelector(".orders-total")!.textContent).toContain("upkeep +2 a tick");
  });

  /**
   * What each force costs per tick (issue #982, a production player's report): "Upkeep cost for
   * individual armies and garrisons would be nice to know." Since #822 a PURCHASE quotes its
   * upkeep; a force already owned never did, and the ledger's total was the only upkeep on screen.
   */
  describe("each FORCES row says what that force costs per tick (issue #982)", () => {
    /** Rates 2 and 1 per 100 strength; a mixed roster whose rows round differently. */
    const priced = () => {
      const meta = baseMeta();
      meta.armyUpkeepPerStrength = 2;
      meta.garrisonUpkeepPerStrength = 1;
      meta.me = {
        ...meta.me!,
        armies: [
          { id: 7, hex: 605, strength: 100, path: [] }, // 200/100 = 2
          { id: 8, hex: 720, strength: 91, path: [] } // 182/100 -> 2 (the sim's ceiling)
        ],
        garrisons: [
          { id: 20, hex: 4210, strength: 50 }, // 50/100 -> 1
          { id: 21, hex: 4211, strength: 250 } // 250/100 -> 3
        ]
      };
      return meta;
    };
    const rows = (el: HTMLElement, cls: string): string[] =>
      [...el.querySelectorAll(`.${cls}`)].map((n) => n.textContent ?? "");
    /** The ledger's upkeep as IncomePass computes it: (strength * rate + 99) / 100 per force. */
    const simUpkeep = (m: Meta): number =>
      m.me!.armies.reduce((t, a) => t + Math.floor((a.strength * 2 + 99) / 100), 0) +
      m.me!.garrisons.reduce((t, g) => t + Math.floor((g.strength * 1 + 99) / 100), 0);

    it("an army row and a garrison row each carry their upkeep, in #822's words", () => {
      const el = document.createElement("div");
      renderPanel(el, baseState({ meta: priced() }), noopCallbacks());

      const armies = rows(el, "army-label");
      expect(armies[0]).toContain("100 str · 2 a tick");
      expect(armies[1]).toContain("91 str · 2 a tick");
      const garrisons = rows(el, "garrison-label");
      expect(garrisons[0]).toContain("50 str · 1 a tick");
      expect(garrisons[1]).toContain("250 str · 3 a tick");
    });

    it("the rows add up to the ledger's upkeep", () => {
      const meta = priced();
      const el = document.createElement("div");
      renderPanel(el, baseState({ meta }), noopCallbacks());

      const quoted = [...rows(el, "army-label"), ...rows(el, "garrison-label")]
        .map((t) => Number(/· (\d+) a tick/.exec(t)?.[1]))
        .reduce((a, b) => a + b, 0);
      expect(quoted).toBe(simUpkeep(meta));
      expect(quoted).toBe(8);
    });

    it("says nothing against a server that never sent the rates", () => {
      const el = document.createElement("div");
      renderPanel(el, baseState({ meta: baseMeta() }), noopCallbacks());

      for (const t of [...rows(el, "army-label"), ...rows(el, "garrison-label")]) {
        expect(t).not.toContain("a tick");
      }
    });
  });

  /**
   * The total charged for a recruit the server will refuse (issue #993, playtest #989): with the
   * capital lost, the toast said "it will be refused next tick and nothing spent", while this line
   * said "Total: 1,000 · treasury after: 2,586 · upkeep +2 a tick" — and the tick refused it. The
   * sim refuses a recruit whenever the capital is not owned, so the queue's cost leaves it out.
   */
  describe("a recruit the capital's loss will refuse costs nothing here (issue #993)", () => {
    const lostCapital = (): Chunk => {
      const c = plainsChunk();
      c.owner.fill(2); // the whole chunk — capital 4210 included — belongs to empire 2
      return c;
    };
    const priced = (pending: AppState["pendingOrders"]) => {
      const meta = baseMeta();
      meta.armyUpkeepPerStrength = 2;
      meta.garrisonUpkeepPerStrength = 1;
      return baseState({ meta, pendingOrders: pending, chunks: new Map([[0, lostCapital()]]) });
    };

    it("leaves the total line off when the refused recruit is all that is queued", () => {
      const el = document.createElement("div");
      renderPanel(el, priced([{ type: "recruit", strength: 100 }]), noopCallbacks());
      expect(el.querySelector(".orders-total")).toBeNull();
    });

    it("prices only what will actually execute", () => {
      const el = document.createElement("div");
      renderPanel(el, priced([{ type: "recruit", strength: 100 }, { type: "garrison", hex: 5, strength: 50 }]), noopCallbacks());
      const total = el.querySelector(".orders-total")!.textContent ?? "";
      expect(total).toContain("Total: 400");
      expect(total).toContain("treasury after: 4,600");
      expect(total).toContain("upkeep +1 a tick");
    });

    it("prices a recruit normally while ownership is not knowable (no chunk loaded)", () => {
      const el = document.createElement("div");
      const meta = baseMeta();
      renderPanel(el, baseState({ meta, pendingOrders: [{ type: "recruit", strength: 100 }], chunks: new Map() }), noopCallbacks());
      expect(el.querySelector(".orders-total")!.textContent).toContain("Total: 1,000");
    });
  });

  it("says nothing about upkeep against a server that never sent the rates (#822)", () => {
    const el = document.createElement("div");
    renderPanel(
      el,
      baseState({ meta: baseMeta(), pendingOrders: [{ type: "recruit", strength: 100 }] }),
      noopCallbacks()
    );

    const total = el.querySelector(".orders-total")!.textContent ?? "";
    expect(total).toContain("treasury after");
    expect(total).not.toContain("upkeep");
  });

  it("leaves the upkeep clause off a queue that buys nothing (#822)", () => {
    // A list of moves already suppresses the whole line; this pins that a queue which costs money
    // but adds no force — nothing does today, but disband is free and could — says no "+0".
    const el = document.createElement("div");
    const meta = baseMeta();
    meta.armyUpkeepPerStrength = 2;
    meta.garrisonUpkeepPerStrength = 1;
    renderPanel(
      el,
      baseState({ meta, pendingOrders: [{ type: "move", armyId: 1, path: [1, 2] }] }),
      noopCallbacks()
    );

    expect(el.querySelector(".orders-total")).toBeNull();
  });

  it("writes the treasury with thousands separators, like every other figure it shows", () => {
    // #186 puts "Total: 1,000 · treasury after: 148,303" directly under this line. A raw 149303
    // beside those is harder to read than either alone, and the two are the same quantity.
    const el = document.createElement("div");
    const meta = baseMeta();
    meta.me!.treasury = 149303;
    renderPanel(el, baseState({ meta }), noopCallbacks());

    expect(el.querySelector(".treasury")!.textContent).toBe("Treasury: 149,303");
  });

  it("shows income - upkeep from lastReport for my empire", () => {
    const el = document.createElement("div");
    const lastReport: TickEvent = {
      type: "tick_completed",
      tick: 12,
      changedChunks: [],
      perEmpire: { "1": { income: 15, upkeep: 5, hexesGained: 120, hexesLost: 30, notes: [] } }
    };
    renderPanel(el, baseState({ lastReport }), noopCallbacks());

    expect(el.textContent).toContain("15");
    expect(el.textContent).toContain("5");
    expect(el.textContent).toContain("10"); // net = income - upkeep
  });

  /**
   * The one line that says the empire is shrinking (issue #861, playtest #856 obs 7 and 8).
   *
   * It was styled exactly like a healthy ledger — same colour, same weight — and it mixed two
   * minus glyphs in one sentence: the literal separator is a true minus (U+2212) while the
   * negative total came out of JavaScript's default formatting with an ASCII hyphen (U+002D).
   */
  describe("a ledger that is losing money says so (issue #861)", () => {
    const ledger = (income: number, upkeep: number): HTMLElement => {
      const el = document.createElement("div");
      const lastReport: TickEvent = {
        type: "tick_completed",
        tick: 12,
        changedChunks: [],
        perEmpire: { "1": { income, upkeep, hexesGained: 0, hexesLost: 0, notes: [] } }
      };
      renderPanel(el, baseState({ lastReport }), noopCallbacks());
      return el.querySelector<HTMLElement>(".net-income")!;
    };

    it("marks the element when the empire is spending more than it earns", () => {
      // A class, not an inline colour: the stylesheet owns how this reads, and jsdom applies none.
      expect(ledger(1, 8).classList.contains("net-income-negative")).toBe(true);
    });

    it("leaves a healthy ledger unmarked, and a break-even one too", () => {
      // Zero is not a loss: the empire is holding, and colouring it as a warning would cry wolf.
      expect(ledger(136, 16).classList.contains("net-income-negative")).toBe(false);
      expect(ledger(8, 8).classList.contains("net-income-negative")).toBe(false);
    });

    it("uses one minus glyph for the whole sentence", () => {
      const text = ledger(2, 9).textContent ?? "";

      expect(text).toBe("Income 2 − Upkeep 9 = −7");
      expect(text).not.toContain("-"); // the ASCII hyphen, which is the other half of the defect
    });

    it("still reads exactly as before when the ledger is positive", () => {
      expect(ledger(15, 5).textContent).toBe("Income 15 − Upkeep 5 = 10");
    });
  });

  it("shows income from a report seeded at login, not just one from a live tick", () => {
    // The whole point of the login seed (#177): the report reaches lastReport through
    // Store.seedReport rather than through applyTick, and every consumer must read it the same.
    const el = document.createElement("div");
    const store = new Store();
    store.setMeta(baseMeta());
    store.seedReport({
      type: "tick_completed",
      tick: 12,
      changedChunks: [],
      perEmpire: { "1": { income: 15, upkeep: 5, hexesGained: 120, hexesLost: 30, notes: [] } }
    });

    renderPanel(el, store.state, noopCallbacks());

    expect(el.textContent).toContain("15");
    expect(el.textContent).toContain("10"); // net = income - upkeep
  });

  it("an army with a battle event in the last report reads 'in battle', not idle (issue #179)", () => {
    const el = document.createElement("div");
    const lastReport: TickEvent = {
      type: "tick_completed",
      tick: 12,
      changedChunks: [],
      perEmpire: {
        "1": {
          income: 0, upkeep: 0, hexesGained: 0, hexesLost: 0, notes: [],
          events: [{
            type: "battle", kind: "army", forceId: 7, lossTaken: 12, strengthAfter: 88,
            opponents: [{ empireId: 2, kind: "garrison", forceId: 3, lossInflicted: 9, strengthAfter: 20 }]
          }]
        }
      }
    };
    renderPanel(el, baseState({ meta: withEnemyInContact(baseMeta(), 605), lastReport }), noopCallbacks());

    const rows = [...el.querySelectorAll(".army-row")].map((r) => r.textContent);
    expect(rows[0]).toContain("in battle (\u221212 last tick)");
    expect(rows[0]).not.toContain("idle");
    expect(rows[1]).toContain("idle"); // the uninvolved army keeps its ordinary activity
  });

  it("an engaged army with a queued path reads 'in battle', not 'moving'", () => {
    const el = document.createElement("div");
    const meta = baseMeta();
    meta.me!.armies[0] = { ...meta.me!.armies[0], path: [606, 607] };
    const lastReport: TickEvent = {
      type: "tick_completed",
      tick: 12,
      changedChunks: [],
      perEmpire: {
        "1": {
          income: 0, upkeep: 0, hexesGained: 0, hexesLost: 0, notes: [],
          events: [{ type: "battle", kind: "army", forceId: 7, lossTaken: 3, strengthAfter: 97, opponents: [] }]
        }
      }
    };
    renderPanel(el, baseState({ meta: withEnemyInContact(meta, 605), lastReport }), noopCallbacks());

    const rows = [...el.querySelectorAll(".army-row")].map((r) => r.textContent);
    expect(rows[0]).toContain("in battle (\u22123 last tick)");
    expect(rows[0]).not.toContain("moving");
  });

  it("a garrison with a battle event reads 'in battle' too", () => {
    const el = document.createElement("div");
    const lastReport: TickEvent = {
      type: "tick_completed",
      tick: 12,
      changedChunks: [],
      perEmpire: {
        "1": {
          income: 0, upkeep: 0, hexesGained: 0, hexesLost: 0, notes: [],
          events: [{ type: "battle", kind: "garrison", forceId: 20, lossTaken: 4, strengthAfter: 46, opponents: [] }]
        }
      }
    };
    renderPanel(el, baseState({ meta: withEnemyInContact(baseMeta(), 4210), lastReport }), noopCallbacks());

    const row = el.querySelector(".garrison-row");
    expect(row?.textContent).toContain("in battle (\u22124 last tick)");
  });

  it("a garrison battle does not mark the army sharing its id", () => {
    // Ids are per-kind: army 20 and garrison 20 can both exist. The fixture has garrison 20 and
    // armies 7/8 only, so an army-kind battle for 20 must mark nothing.
    const el = document.createElement("div");
    const lastReport: TickEvent = {
      type: "tick_completed",
      tick: 12,
      changedChunks: [],
      perEmpire: {
        "1": {
          income: 0, upkeep: 0, hexesGained: 0, hexesLost: 0, notes: [],
          events: [{ type: "battle", kind: "army", forceId: 20, lossTaken: 4, strengthAfter: 46, opponents: [] }]
        }
      }
    };
    renderPanel(el, baseState({ lastReport }), noopCallbacks());

    expect(el.querySelector(".garrison-row")?.textContent).not.toContain("in battle");
    for (const row of el.querySelectorAll(".army-row")) {
      expect(row.textContent).not.toContain("in battle");
    }
  });

  it("renders one row per own army", () => {
    const el = document.createElement("div");
    renderPanel(el, baseState(), noopCallbacks());

    // Rows carry the army's number and strength; the hex id it stands on is deliberately not
    // shown any more (see "renderPanel rows (humanized)" below).
    const rows = el.querySelectorAll(".army-row");
    expect(rows.length).toBe(2);
    expect(rows[0].textContent).toContain("Army 1");
    expect(rows[0].textContent).toContain("100");
    expect(rows[1].textContent).toContain("Army 2");
    expect(rows[1].textContent).toContain("40");
  });

  it("clicking an army row calls onArmyTap with its id and hex", () => {
    const el = document.createElement("div");
    const calls: { armyId: number; hex: number }[] = [];
    renderPanel(
      el,
      baseState(),
      noopCallbacks({
        onArmyTap: (armyId, hex) => {
          calls.push({ armyId, hex });
        }
      })
    );

    const rows = el.querySelectorAll<HTMLElement>(".army-row");
    rows[1].dispatchEvent(new MouseEvent("click", { bubbles: true }));

    expect(calls).toEqual([{ armyId: 8, hex: 720 }]);
  });

  it("clicking a garrison row calls onGarrisonTap with its id and hex", () => {
    const el = document.createElement("div");
    const calls: { garrisonId: number; hex: number }[] = [];
    renderPanel(
      el,
      baseState(),
      noopCallbacks({
        onGarrisonTap: (garrisonId, hex) => {
          calls.push({ garrisonId, hex });
        }
      })
    );

    const rows = el.querySelectorAll<HTMLElement>(".garrison-row");
    rows[0].dispatchEvent(new MouseEvent("click", { bubbles: true }));

    expect(calls).toEqual([{ garrisonId: 20, hex: 4210 }]);
  });

  it("marks the selected garrison's row .selected, and no army row", () => {
    const el = document.createElement("div");
    renderPanel(el, baseState({ selection: { kind: "garrison", id: 20 } }), noopCallbacks());

    expect(el.querySelector(".garrison-row")!.classList.contains("selected")).toBe(true);
    expect([...el.querySelectorAll(".army-row")].some((r) => r.classList.contains("selected"))).toBe(false);
  });

  it("marks the selected army's row .selected, and no garrison row", () => {
    const el = document.createElement("div");
    renderPanel(el, baseState({ selection: { kind: "army", id: 8 } }), noopCallbacks());

    const armyRows = el.querySelectorAll<HTMLElement>(".army-row");
    expect(armyRows[1].classList.contains("selected")).toBe(true);
    expect(armyRows[0].classList.contains("selected")).toBe(false);
    expect(el.querySelector(".garrison-row")!.classList.contains("selected")).toBe(false);
  });

  it("an army id and a garrison id that collide do not cross-select", () => {
    // Ids are per-kind, so army 20 and garrison 20 can coexist; `kind` is what disambiguates.
    const el = document.createElement("div");
    renderPanel(el, baseState({ selection: { kind: "army", id: 20 } }), noopCallbacks());

    expect(el.querySelector(".garrison-row")!.classList.contains("selected")).toBe(false);
  });

  it("renders one row per own garrison", () => {
    const el = document.createElement("div");
    renderPanel(el, baseState(), noopCallbacks());

    const rows = el.querySelectorAll(".garrison-row");
    expect(rows.length).toBe(1);
    expect(rows[0].textContent).toContain("Garrison 1");
    expect(rows[0].textContent).toContain("50");
  });

  describe("disbanding", () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it("clicking an army row's disband button confirms then calls onDisbandArmy, without triggering onArmyTap", () => {
      vi.spyOn(window, "confirm").mockReturnValue(true);
      const el = document.createElement("div");
      const armyTapCalls: number[] = [];
      const disbandCalls: number[] = [];
      renderPanel(
        el,
        baseState(),
        noopCallbacks({
          onArmyTap: (armyId) => armyTapCalls.push(armyId),
          onDisbandArmy: (armyId) => disbandCalls.push(armyId)
        })
      );

      const rows = el.querySelectorAll<HTMLElement>(".army-row");
      const disbandBtn = rows[1].querySelector<HTMLElement>(".disband-btn");
      expect(disbandBtn).not.toBeNull();
      disbandBtn!.dispatchEvent(new MouseEvent("click", { bubbles: true }));

      expect(window.confirm).toHaveBeenCalled();
      expect(disbandCalls).toEqual([8]);
      expect(armyTapCalls).toEqual([]);
    });

    it("declining the confirm dialog does not call onDisbandArmy", () => {
      vi.spyOn(window, "confirm").mockReturnValue(false);
      const el = document.createElement("div");
      const disbandCalls: number[] = [];
      renderPanel(el, baseState(), noopCallbacks({ onDisbandArmy: (armyId) => disbandCalls.push(armyId) }));

      const disbandBtn = el.querySelector<HTMLElement>(".army-row .disband-btn");
      disbandBtn!.dispatchEvent(new MouseEvent("click", { bubbles: true }));

      expect(disbandCalls).toEqual([]);
    });

    it("promises what the queue actually does, not permanence it does not have (issue #921)", () => {
      // Playtest #920 obs 1: accepting this dialog does not disband anything — it queues an order
      // that then sits in "Orders this tick" with a ✕ beside it, and pressing that ✕ leaves the
      // army alive. "This cannot be undone" described the tick, up to ER_TICK_MINUTES away, and
      // attached it to the moment of the click.
      //
      // #196 already ruled on exactly this contradiction for the badge three inches below —
      // "a submitted order can be withdrawn right up to the tick... so the badge must not
      // contradict the ✕ beside it". The badge was fixed then; the confirm was not.
      const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(false);
      const el = document.createElement("div");
      renderPanel(el, baseState(), noopCallbacks());

      el.querySelectorAll<HTMLElement>(".army-row")[1]
        .querySelector<HTMLElement>(".disband-btn")!
        .dispatchEvent(new MouseEvent("click", { bubbles: true }));
      el.querySelector<HTMLElement>(".garrison-row .disband-btn")!
        .dispatchEvent(new MouseEvent("click", { bubbles: true }));

      const asked = confirmSpy.mock.calls.map((call) => String(call[0]));
      expect(asked).toHaveLength(2);
      for (const message of asked) {
        expect(message, `"${message}" still claims the click cannot be undone`).not.toMatch(/cannot be undone/i);
        // The two facts that make the claim true instead: the order can be cancelled, and the
        // tick is the moment it stops being cancellable.
        expect(message, `"${message}" does not say the order can be cancelled`).toMatch(/cancel/i);
        expect(message, `"${message}" does not say when it becomes final`).toMatch(/tick/i);
      }
      // …and the force is still named with its strength, which is what the dialog is FOR.
      expect(asked[0]).toContain("Army 2 (strength 40)");
      expect(asked[1]).toContain("Garrison 1 (strength 50)");
    });

    it("clicking a garrison row's disband button confirms then calls onDisbandGarrison", () => {
      vi.spyOn(window, "confirm").mockReturnValue(true);
      const el = document.createElement("div");
      const disbandCalls: number[] = [];
      renderPanel(el, baseState(), noopCallbacks({ onDisbandGarrison: (id) => disbandCalls.push(id) }));

      const disbandBtn = el.querySelector<HTMLElement>(".garrison-row .disband-btn");
      expect(disbandBtn).not.toBeNull();
      disbandBtn!.dispatchEvent(new MouseEvent("click", { bubbles: true }));

      expect(window.confirm).toHaveBeenCalled();
      expect(disbandCalls).toEqual([20]);
    });
  });

  it("scoreboard lists living empires sorted by area descending, then the fallen line", () => {
    const el = document.createElement("div");
    renderPanel(el, baseState(), noopCallbacks());

    const rows = el.querySelectorAll(".scoreboard-row");
    expect(rows.length).toBe(2);
    expect(rows[0].textContent).toContain("Borealis"); // area 900
    expect(rows[1].textContent).toContain("Aurelia"); // area 500
    // Caldera (eliminated, area 100) is counted, not listed (#805).
    expect(el.querySelector(".scoreboard")?.lastElementChild?.textContent).toBe("1 fallen empire");
  });

  it("scoreboard names what it counts, so the Empire tab alone teaches the unit", () => {
    // Three bare integers with the unit named nowhere in the tab (#472): a player could only
    // work it out by switching to the Log and matching a number's behaviour. Per-row, in the
    // voice of the neighbouring "Army 1 — 92 str" rows, so any single row carries the fact.
    const el = document.createElement("div");
    renderPanel(el, baseState(), noopCallbacks());

    const rows = Array.from(el.querySelectorAll(".scoreboard-row")).map((r) => r.textContent ?? "");
    expect(rows[0]).toContain("Borealis — 900 hexes");
    expect(rows[1]).toContain("Aurelia — 500 hexes");
  });

  it("says 1 hex, not 1 hexes", () => {
    const el = document.createElement("div");
    const state = baseState();
    state.meta!.empires = [{ id: 1, name: "Aurelia", eliminated: false, capitalHex: 4210, area: 1, color: "#e6194b" }];
    renderPanel(el, state, noopCallbacks());
    expect(el.querySelector(".scoreboard-row")?.textContent).toContain("Aurelia — 1 hex");
  });

  it("keeps the unit on a living empire holding nothing", () => {
    const el = document.createElement("div");
    const state = baseState();
    state.meta!.empires = [{ id: 1, name: "Aurelia", eliminated: false, capitalHex: 4210, area: 0, color: "#e6194b" }];
    renderPanel(el, state, noopCallbacks());
    expect(el.querySelector(".scoreboard-row")?.textContent).toContain("Aurelia — 0 hexes");
  });

  it("groups thousands like the Treasury line above it", () => {
    // Step 2 asks for the voice of the neighbouring lines, and `Treasury:` is toLocaleString'd.
    // The playtest's own sample read "Georg — 5607" against "Treasury: 5,000" two lines up.
    const el = document.createElement("div");
    const state = baseState();
    state.meta!.empires = [{ id: 1, name: "Aurelia", eliminated: false, capitalHex: 4210, area: 5607, color: "#e6194b" }];
    renderPanel(el, state, noopCallbacks());
    expect(el.querySelector(".scoreboard-row")?.textContent).toContain("Aurelia — 5,607 hexes");
  });

  it("states the unit and nothing about winning — #432's territory stays #432's", () => {
    // The issue carves out the decision-free half deliberately: naming the unit is a fact the Log
    // already states, and implies no end condition. A ranking claim here would pre-empt a ruling
    // only Georg can make.
    const el = document.createElement("div");
    renderPanel(el, baseState(), noopCallbacks());
    const scoreboard = el.querySelector(".scoreboard")?.textContent ?? "";
    for (const claim of ["win", "lead", "best", "ahead", "behind", "rank", "1st", "victor"]) {
      expect(scoreboard.toLowerCase()).not.toContain(claim);
    }
  });

  it("marks which row is mine, in the text as well as the styling (issue #773)", () => {
    // Every living row rendered identically; the only cue was the colour dot, which is
    // aria-hidden and, on a phone, two small circles a thumb from the name. Worst right after a
    // respawn, where four of six rivals share the display name "Opponent" (playtest #771).
    //
    // The text carries it, not just the weight — the same rule #662 applied to this scoreboard
    // when it added the disambiguating number: colour is not information a screen reader can use.
    const el = document.createElement("div");
    renderPanel(el, baseState(), noopCallbacks());

    const rows = Array.from(el.querySelectorAll(".scoreboard-row"));
    const mine = rows.filter((r) => (r.textContent ?? "").includes("(you)"));
    expect(mine).toHaveLength(1);
    expect(mine[0].textContent).toContain("Aurelia — 500 hexes (you)");
    expect(mine[0].classList.contains("mine")).toBe(true);
    for (const other of rows.filter((r) => r !== mine[0])) {
      expect(other.classList.contains("mine")).toBe(false);
    }
  });

  it("marks the empire I am NOW, not the one I used to be (issue #773)", () => {
    // The respawn case the issue calls out: my old empire is eliminated and a different id, and
    // both rows are "me" in different senses. Only the id meta.me names is the one I command.
    const el = document.createElement("div");
    const s = baseState({
      meta: baseMeta({
        me: { ...baseMeta().me!, empireId: 3 },
        empires: [
          { id: 1, name: "Aurelia", eliminated: true, capitalHex: 4210, area: 0, color: "#e6194b" },
          { id: 3, name: "Caldera", eliminated: false, capitalHex: 1234, area: 100, color: "#4363d8" }
        ]
      })
    });
    renderPanel(el, s, noopCallbacks());

    const rows = Array.from(el.querySelectorAll(".scoreboard-row"));
    const marked = rows.filter((r) => r.classList.contains("mine"));
    expect(marked).toHaveLength(1);
    expect(marked[0].textContent).toContain("Caldera");
    // The one I used to be is counted in the fallen line (#805), not listed — and never "(you)".
    expect(el.querySelector(".scoreboard")?.textContent).not.toContain("Aurelia");
    expect(el.querySelector(".scoreboard-fallen")?.textContent).toBe("1 fallen empire");
  });

  it("marks only one row when my old empire shares my display name (issue #773)", () => {
    // The respawn case in full: the account's seeded name comes back with the new empire, so the
    // struck-through row and the live one read alike. Matching on the NAME would mark both, and
    // the player would be told two rows are theirs — worse than the silence this replaces.
    const el = document.createElement("div");
    const s = baseState({
      meta: baseMeta({
        me: { ...baseMeta().me!, empireId: 3 },
        empires: [
          { id: 1, name: "Georg", eliminated: true, capitalHex: 4210, area: 0, color: "#e6194b" },
          { id: 3, name: "Georg", eliminated: false, capitalHex: 1234, area: 100, color: "#4363d8" }
        ]
      })
    });
    renderPanel(el, s, noopCallbacks());

    const rows = Array.from(el.querySelectorAll(".scoreboard-row"));
    const marked = rows.filter((r) => r.classList.contains("mine"));
    expect(marked).toHaveLength(1);
    // #662's number stays as it was: the living row is unchanged, even with its namesake folded away.
    expect(marked[0].textContent).toContain("Georg 2 — 100 hexes");
    expect(rows.filter((r) => (r.textContent ?? "").includes("(you)"))).toHaveLength(1);
  });

  it("leaves the rest of the row exactly as it was", () => {
    // The marker is an addition: the name, the hex count and its unit still read as before, and
    // the cities suffix still sits between them and the marker.
    const el = document.createElement("div");
    const s = baseState({
      meta: baseMeta({ empires: baseMeta().empires.map((e) => (e.id === 1 ? { ...e, cities: 2 } : e)) })
    });
    renderPanel(el, s, noopCallbacks());

    const mine = Array.from(el.querySelectorAll(".scoreboard-row")).find((r) => r.classList.contains("mine"));
    expect(mine!.textContent).toContain("Aurelia — 500 hexes · 2 cities (you)");
  });

  describe("the dead are counted in one line, not listed (issue #805)", () => {
    // Every respawn added a struck-through 0-hex row for good: 10 rows for 6 living empires on
    // dev after one day (#803, #854). Georg's ruling: living empires only, then one dimmed
    // summary line — presentation only, nothing removed from the data.
    const empire = (id: number, eliminated: boolean, area: number) =>
      ({ id, name: `E${id}`, eliminated, capitalHex: id, area, color: "#e6194b" });
    const render = (empires: ReturnType<typeof empire>[], me = 1): HTMLElement => {
      const el = document.createElement("div");
      renderPanel(el, baseState({ meta: baseMeta({ me: { ...baseMeta().me!, empireId: me }, empires }) }), noopCallbacks());
      return el;
    };

    it("with no dead empires there is no line at all", () => {
      const el = render([empire(1, false, 500), empire(2, false, 300)]);
      expect(el.querySelector(".scoreboard-fallen")).toBeNull();
      expect(el.querySelector(".scoreboard")?.children).toHaveLength(2);
    });

    it("says 1 fallen empire, singular", () => {
      const el = render([empire(1, false, 500), empire(2, true, 0)]);
      expect(el.querySelector(".scoreboard-fallen")?.textContent).toBe("1 fallen empire");
    });

    it("counts several in one line, after every living row, and lists none of them", () => {
      const el = render([
        empire(1, false, 500), empire(2, true, 0), empire(3, true, 0), empire(4, false, 900), empire(5, true, 0)
      ]);
      const board = el.querySelector(".scoreboard")!;
      expect([...board.querySelectorAll(".scoreboard-row")].map((r) => r.textContent ?? "")).toEqual([
        "E4 — 900 hexes",
        "E1 — 500 hexes (you)"
      ]);
      expect(board.lastElementChild?.textContent).toBe("3 fallen empires");
      expect(board.querySelectorAll(".scoreboard-fallen")).toHaveLength(1);
    });

    it("counts my own dead empire like any other, before I start again — never as (you)", () => {
      const el = render([empire(1, true, 0), empire(2, false, 300)]);
      expect(el.querySelector(".scoreboard-fallen")?.textContent).toBe("1 fallen empire");
      expect(el.querySelector(".scoreboard")?.textContent).not.toContain("(you)");
    });

    it("dims the line and marks it as no empire's row", () => {
      const el = render([empire(1, false, 500), empire(2, true, 0)]);
      const line = el.querySelector(".scoreboard-fallen")!;
      expect(line.tagName).toBe("LI");
      expect(line.classList.contains("scoreboard-row")).toBe(false);
      expect(line.classList.contains("mine")).toBe(false);
    });
  });

  it("clears previous contents on re-render (no framework, DOM-from-state)", () => {
    const el = document.createElement("div");
    renderPanel(el, baseState(), noopCallbacks());
    const firstRowCount = el.querySelectorAll(".army-row").length;

    const fewerArmies = baseState({
      meta: baseMeta({
        me: {
          empireId: 1,
          treasury: 5000,
          armies: [{ id: 7, hex: 605, strength: 100, path: [] }],
          garrisons: []
        }
      })
    });
    renderPanel(el, fewerArmies, noopCallbacks());

    expect(firstRowCount).toBe(2);
    expect(el.querySelectorAll(".army-row").length).toBe(1);
  });
});

describe("formatCountdown", () => {
  const now = new Date("2026-08-18T20:00:00Z");

  it("formats hours and minutes", () => {
    expect(formatCountdown("2026-08-18T22:14:00Z", now)).toBe("2h 14m");
  });

  it("formats minutes only when under an hour", () => {
    expect(formatCountdown("2026-08-18T20:14:00Z", now)).toBe("14m");
  });

  it("formats under a minute", () => {
    expect(formatCountdown("2026-08-18T20:00:30Z", now)).toBe("under a minute");
  });

  it("formats a past timestamp as any moment now", () => {
    expect(formatCountdown("2026-08-18T19:59:00Z", now)).toBe("any moment now");
  });
});

describe("ReportLog", () => {
  function tick(n: number): TickEvent {
    return {
      type: "tick_completed",
      tick: n,
      changedChunks: [],
      perEmpire: { "1": { income: n, upkeep: 1, hexesGained: n, hexesLost: 0, notes: [] } }
    };
  }

  it("caps at the server's retention and renders newest first", () => {
    // The cap was 20 (issue #577): the server keeps and sends 200, so a player back from an
    // evening away could read the last ~100 minutes of a 16-hour window the client had already
    // downloaded and parsed.
    const log = new ReportLog();
    for (let i = 1; i <= MAX_LOG_ENTRIES + 5; i++) {
      log.push(tick(i));
    }
    const entries = log.entries();
    expect(entries.length).toBe(MAX_LOG_ENTRIES);
    expect(entries[0].tick).toBe(MAX_LOG_ENTRIES + 5);
    expect(entries[entries.length - 1].tick).toBe(6);
  });

  it("keeps every one of the 200 entries a login actually downloads (issue #577)", () => {
    // The exact shape of the defect: GET /world/report/history returns 200 records, merge()
    // dropped 180 of them on the floor.
    const log = new ReportLog();
    const history = Array.from({ length: 200 }, (_, i) => tick(1000 - i)); // newest first, as sent
    log.merge(history);

    const entries = log.entries();
    expect(entries.length).toBe(200);
    expect(entries[0].tick).toBe(1000);
    expect(entries[entries.length - 1].tick).toBe(801);
  });

  it("renders all of them, not just the ones above some fold", () => {
    // The playtest read the DOM, not the buffer: nothing was hidden by scroll, the rows simply
    // were not there.
    const log = new ReportLog();
    log.merge(Array.from({ length: 200 }, (_, i) => tick(1000 - i)));
    const el = document.createElement("div");
    renderReport(el, log, baseState(), new Set());

    expect(el.querySelectorAll(".report-entry").length).toBe(200);
  });

  it("matches what the server retains, so neither side silently outgrows the other", () => {
    // WorldRepo.TICK_HISTORY_LIMIT. Not on the wire, so this is a coupling a comment records and
    // a test states out loud.
    expect(MAX_LOG_ENTRIES).toBe(200);
  });
});

describe("renderPanel rows (humanized)", () => {
  function metaWithArmies(armies: { id: number; hex: number; strength: number; path: number[] }[]): Meta {
    const base = baseMeta();
    return {
      ...base,
      me: { ...base.me!, armies }
    };
  }

  it("labels a moving army with how many hexes are left", () => {
    const el = document.createElement("div");
    renderPanel(
      el,
      baseState({ meta: metaWithArmies([{ id: 7, hex: 605, strength: 100, path: [1, 2, 3] }]) }),
      noopCallbacks()
    );

    expect(el.querySelector(".army-label")!.textContent).toBe("Army 1 — 100 str — moving (3 hexes left)");
  });

  it("shows an ETA in ticks once the terrain under the path is known", () => {
    // budget 3, plains costing 1 each: 3 hexes fit tick one, the fourth spills into tick two.
    // (The round's default budget of 30 would swallow all four in a single tick, which would
    // make the plural-ticks case untestable.)
    const meta = metaWithArmies([{ id: 7, hex: 605, strength: 100, path: [1, 2, 3, 4] }]);
    const el = document.createElement("div");
    renderPanel(
      el,
      baseState({
        meta: { ...meta, armyMovePointsPerTick: 3 },
        chunks: new Map([[0, plainsChunk()]])
      }),
      noopCallbacks()
    );

    expect(el.querySelector(".army-label")!.textContent).toBe(
      "Army 1 — 100 str — moving (4 hexes · ~2 ticks)"
    );
  });

  it("falls back to the plain hex count when the chunk under the path is not loaded", () => {
    // No ETA is better than a wrong one: unknown terrain means walkTicks returns null.
    const meta = metaWithArmies([{ id: 7, hex: 605, strength: 100, path: [1, 2, 3, 4] }]);
    const el = document.createElement("div");
    renderPanel(el, baseState({ meta: { ...meta, armyMovePointsPerTick: 3 } }), noopCallbacks());

    expect(el.querySelector(".army-label")!.textContent).toBe("Army 1 — 100 str — moving (4 hexes left)");
  });

  it("uses the singular 'tick' when the walk fits in one", () => {
    const meta = metaWithArmies([{ id: 7, hex: 605, strength: 100, path: [1, 2] }]);
    const el = document.createElement("div");
    renderPanel(
      el,
      baseState({ meta: { ...meta, armyMovePointsPerTick: 30 }, chunks: new Map([[0, plainsChunk()]]) }),
      noopCallbacks()
    );

    expect(el.querySelector(".army-label")!.textContent).toBe("Army 1 — 100 str — moving (2 hexes · ~1 tick)");
  });

  it("uses the singular 'hex' when one step is left", () => {
    const el = document.createElement("div");
    renderPanel(
      el,
      baseState({ meta: metaWithArmies([{ id: 7, hex: 605, strength: 100, path: [1] }]) }),
      noopCallbacks()
    );

    expect(el.querySelector(".army-label")!.textContent).toBe("Army 1 — 100 str — moving (1 hex left)");
  });

  /** A foreign army at `hex`, replacing Borealis's (empty) force row. */
  function withForeignArmyAt(meta: Meta, hex: number, strength: number): Meta {
    return {
      ...meta,
      forces: meta.forces.map((f) =>
        f.empireId === 2 ? { ...f, armies: [{ id: 90, hex, strength }] } : f
      )
    };
  }

  it("re-states what waits at the destination while the march is under way (issue #897)", () => {
    // Playtest #895 obs 1: the plan toolbar names what a stand would be walking into (#886), and
    // then the moment the order is confirmed that fact leaves the product entirely — the row read
    // "moving (46 hexes · ~2 ticks)" and nothing anywhere else carried it. A multi-tick march is
    // exactly when a player re-checks whether the road is still clear, and the check returned
    // strictly less than planning the same route had.
    //
    // Same words as the plan line, because it is the same function answering the same question
    // (#537) — see planThreat in ui/orders.ts, whose literals toolbar.test.ts pins.
    const meta = withForeignArmyAt(
      metaWithArmies([{ id: 7, hex: 605, strength: 100, path: [1, 2, 3] }]),
      3,
      120
    );
    const el = document.createElement("div");
    renderPanel(el, baseState({ meta }), noopCallbacks());

    expect(el.querySelector(".army-label")!.textContent).toBe(
      "Army 1 — 100 str — moving (3 hexes left) — Borealis: army — 120 str"
    );
  });

  it("carries the within-battle-range tier too, not only a force on the hex itself", () => {
    // The tier that kills armies without holding the ground (#315, #886): a stand within three
    // hexes fights. Dropping it here would make the row disagree with the plan line about the same
    // destination, which is the whole defect one step along.
    const meta = withForeignArmyAt(
      metaWithArmies([{ id: 7, hex: 605, strength: 100, path: [1, 2, 3] }]),
      5,
      120
    );
    const el = document.createElement("div");
    renderPanel(el, baseState({ meta }), noopCallbacks());

    expect(el.querySelector(".army-label")!.textContent).toBe(
      "Army 1 — 100 str — moving (3 hexes left) — Borealis: army — 120 str · within battle range"
    );
  });

  it("says nothing extra when the destination is clear", () => {
    // The row must not grow a dash and an empty clause on every march: an untroubled destination
    // is the common case, and noise there would cost the one that matters its salience.
    const el = document.createElement("div");
    renderPanel(
      el,
      baseState({ meta: metaWithArmies([{ id: 7, hex: 605, strength: 100, path: [1, 2, 3] }]) }),
      noopCallbacks()
    );

    expect(el.querySelector(".army-label")!.textContent).toBe("Army 1 — 100 str — moving (3 hexes left)");
  });

  it("labels an army with no queued path as idle", () => {
    const el = document.createElement("div");
    renderPanel(
      el,
      baseState({ meta: metaWithArmies([{ id: 7, hex: 605, strength: 100, path: [] }]) }),
      noopCallbacks()
    );

    expect(el.querySelector(".army-label")!.textContent).toBe("Army 1 — 100 str — idle");
  });

  /**
   * "idle" meant two different things (issue #871, playtest #868 obs 2).
   *
   * The row reports the army's LAST-EXECUTED state and the queue is a separate list of what
   * happens next, so both sections were locally accurate and the one question the FORCES list
   * exists to answer — with five armies, which ones still need orders this tick? — could not be
   * answered from it. "idle" covered both "has no orders" and "has an order queued, hasn't moved
   * yet", and telling them apart meant cross-referencing two lists by army id.
   *
   * "queued" is the word the orders list right above already puts on the same order (#537).
   */
  it("says an army is queued to move, rather than idle, once its order is in", () => {
    const el = document.createElement("div");
    renderPanel(
      el,
      baseState({
        meta: metaWithArmies([{ id: 7, hex: 605, strength: 100, path: [] }]),
        pendingOrders: [{ type: "move", armyId: 7, path: [606, 607] }]
      }),
      noopCallbacks()
    );

    expect(el.querySelector(".army-label")!.textContent).toBe("Army 1 — 100 str — queued to move");
  });

  it("counts an order that has already reached the server the same way", () => {
    // Pending and submitted differ by transport, not by intent — queuedCost's own rule. Neither
    // has executed, and both mean this army has its orders.
    const el = document.createElement("div");
    renderPanel(
      el,
      baseState({
        meta: metaWithArmies([{ id: 7, hex: 605, strength: 100, path: [] }]),
        submittedOrders: [{ type: "move", armyId: 7, path: [606] }]
      }),
      noopCallbacks()
    );

    expect(el.querySelector(".army-label")!.textContent).toBe("Army 1 — 100 str — queued to move");
  });

  it("leaves the OTHER armies idle — the whole point is telling them apart", () => {
    const el = document.createElement("div");
    renderPanel(
      el,
      baseState({
        meta: metaWithArmies([
          { id: 7, hex: 605, strength: 100, path: [] },
          { id: 9, hex: 610, strength: 40, path: [] }
        ]),
        pendingOrders: [{ type: "move", armyId: 9, path: [611] }]
      }),
      noopCallbacks()
    );

    const labels = [...el.querySelectorAll(".army-label")].map((n) => n.textContent);
    expect(labels).toEqual(["Army 1 — 100 str — idle", "Army 2 — 40 str — queued to move"]);
  });

  /**
   * And a force queued to disband is not idle either (issue #922, playtest #920 obs 2).
   *
   * #871 scoped its check to `move` on purpose — "a queued reinforce or disband says something
   * about the army but not about where it is going" — but the gap is exactly the one #871 was
   * filed to close: the FORCES list answers "which of these still need orders this tick?", and a
   * force queued to disband has its orders in. It is also the row where "idle" misleads most,
   * since after the tick that force will not exist.
   */
  describe("an army queued to disband says so (issue #922)", () => {
    const label = (state: Parameters<typeof renderPanel>[1]): string => {
      const el = document.createElement("div");
      renderPanel(el, state, noopCallbacks());
      return el.querySelector(".army-label")!.textContent ?? "";
    };

    it("reads 'queued to disband', not 'idle'", () => {
      expect(
        label(
          baseState({
            meta: metaWithArmies([{ id: 7, hex: 605, strength: 100, path: [] }]),
            pendingOrders: [{ type: "disband_army", armyId: 7 }]
          })
        )
      ).toBe("Army 1 — 100 str — queued to disband");
    });

    it("counts an order that has already reached the server the same way", () => {
      expect(
        label(
          baseState({
            meta: metaWithArmies([{ id: 7, hex: 605, strength: 100, path: [] }]),
            submittedOrders: [{ type: "disband_army", armyId: 7 }]
          })
        )
      ).toBe("Army 1 — 100 str — queued to disband");
    });

    it("says disband rather than move when both are queued, since one of them ends the force", () => {
      // Two orders for one army is an odd state a player can still reach, and the row has one
      // slot. The force ceasing to exist is the larger fact about it.
      expect(
        label(
          baseState({
            meta: metaWithArmies([{ id: 7, hex: 605, strength: 100, path: [] }]),
            pendingOrders: [{ type: "move", armyId: 7, path: [606] }, { type: "disband_army", armyId: 7 }]
          })
        )
      ).toBe("Army 1 — 100 str — queued to disband");
    });

    it("does not put another army's disband on this row", () => {
      const el = document.createElement("div");
      renderPanel(
        el,
        baseState({
          meta: metaWithArmies([
            { id: 7, hex: 605, strength: 100, path: [] },
            { id: 9, hex: 610, strength: 40, path: [] }
          ]),
          pendingOrders: [{ type: "disband_army", armyId: 9 }]
        }),
        noopCallbacks()
      );

      const labels = [...el.querySelectorAll(".army-label")].map((n) => n.textContent);
      expect(labels).toEqual(["Army 1 — 100 str — idle", "Army 2 — 40 str — queued to disband"]);
    });

    it("leaves a garrison's disband out of it, which is a different force entirely", () => {
      // Ids are per-kind (#404's rule): garrison 7 and army 7 both exist, and one must not light
      // up the other's row.
      expect(
        label(
          baseState({
            meta: metaWithArmies([{ id: 7, hex: 605, strength: 100, path: [] }]),
            pendingOrders: [{ type: "disband_garrison", garrisonId: 7 }]
          })
        )
      ).toBe("Army 1 — 100 str — idle");
    });
  });

  it("keeps saying what a marching army is doing, which is not a queue state", () => {
    // An army already walking has a committed path; a queued move for it REPLACES that march
    // wholesale (#580). The row keeps naming the march in progress — that is what it is doing
    // now, and the queued row above says what will replace it.
    const el = document.createElement("div");
    renderPanel(
      el,
      baseState({
        meta: metaWithArmies([{ id: 7, hex: 605, strength: 100, path: [606] }]),
        pendingOrders: [{ type: "move", armyId: 7, path: [700, 701] }]
      }),
      noopCallbacks()
    );

    expect(el.querySelector(".army-label")!.textContent).toContain("moving");
  });

  it("numbers armies by their position in the id-sorted list", () => {
    const el = document.createElement("div");
    renderPanel(
      el,
      baseState({
        meta: metaWithArmies([
          { id: 9, hex: 700, strength: 40, path: [] },
          { id: 3, hex: 605, strength: 100, path: [] }
        ])
      }),
      noopCallbacks()
    );

    const labels = [...el.querySelectorAll(".army-label")].map((n) => n.textContent);
    expect(labels).toEqual(["Army 1 — 100 str — idle", "Army 2 — 40 str — idle"]);
  });

  it("labels garrisons without a hex id", () => {
    const el = document.createElement("div");
    renderPanel(el, baseState(), noopCallbacks());

    // The fixture's garrison stands on the capital, so the place clause is #726's phrase.
    expect(el.querySelector(".garrison-label")!.textContent).toBe("Garrison 1 — 50 str — at your capital");
  });

  /**
   * A garrison is defined by where it stands (issue #904, playtest #903 obs 1).
   *
   * It was the one force row with no location at all: the tick story places the build ("...for 400
   * at Tubrytraus"), the army row says what it is besieging or how far it has to march, the city
   * row gives distance and bearing — and two garrisons read `Garrison 1 — 50 str`,
   * `Garrison 2 — 50 str`, identical, with Disband as the only action on the row.
   */
  describe("a garrison row says where it stands (issue #904)", () => {
    /** Two garrisons: one on the capital, one 80 hexes due east of it. */
    const spread = (): Meta => {
      const m = baseMeta();
      return {
        ...m,
        me: { ...m.me!, garrisons: [{ id: 20, hex: 4210, strength: 50 }, { id: 21, hex: 4290, strength: 50 }] },
        forces: [{ empireId: 1, armies: [], garrisons: [{ id: 20, hex: 4210, strength: 50 }, { id: 21, hex: 4290, strength: 50 }] }]
      };
    };
    const labels = (meta: Meta): string[] => {
      const el = document.createElement("div");
      renderPanel(el, baseState({ meta }), noopCallbacks());
      return [...el.querySelectorAll(".garrison-label")].map((n) => (n.textContent ?? "").trim());
    };

    it("gives distance and bearing in the Cities list's own words", () => {
      expect(labels(spread())[1]).toBe("Garrison 2 — 50 str — at least 80 hexes east of your capital");
    });

    it("says 'at your capital' for the one standing on it, not 'at least 0 hexes'", () => {
      // #726's ruling one surface further: distance zero is its own answer, and the hex the whole
      // game turns on is the wrong place to print a bearing of nothing.
      expect(labels(spread())[0]).toBe("Garrison 1 — 50 str — at your capital");
    });

    it("makes two garrisons tell each other apart, which is what Disband needs", () => {
      const [first, second] = labels(spread());
      expect(first).not.toBe(second);
    });

    it("keeps the battle activity, after the place rather than instead of it", () => {
      const m = spread();
      const state = baseState({
        meta: m,
        lastReport: {
          type: "tick_completed",
          tick: 12,
          changedChunks: [],
          perEmpire: {
            "1": {
              income: 0, upkeep: 0, hexesGained: 0, hexesLost: 0, notes: [],
              events: [{ type: "battle", kind: "garrison", forceId: 21, lossTaken: 4, strengthAfter: 46, opponents: [] }]
            }
          }
        }
      });
      const el = document.createElement("div");
      renderPanel(el, state, noopCallbacks());
      const row = [...el.querySelectorAll(".garrison-label")].map((n) => n.textContent ?? "")[1];

      expect(row).toContain("at least 80 hexes east of your capital");
      expect(row).toContain("(−4");
      expect(row.indexOf("capital")).toBeLessThan(row.indexOf("(−4"));
    });

    it("names the city it stands on, the way the build sentence already did (issue #915)", () => {
      // Along one front the bearing form stops distinguishing rows — three garrisons 80, 77 and
      // 75 hexes out on the same bearing read alike — while two of them stand on named cities the
      // player holds, named everywhere else in the client (playtest #914 obs 1).
      const m = baseMeta();
      const onCity: Meta = {
        ...m,
        cities: [{ id: 1, name: "Tubrytraus", hex: 4290, ownerEmpireId: 1, discoveredTick: 4 }],
        me: { ...m.me!, garrisons: [{ id: 21, hex: 4290, strength: 50 }] },
        forces: [{ empireId: 1, armies: [], garrisons: [{ id: 21, hex: 4290, strength: 50 }] }]
      };

      expect(labels(onCity)[0]).toBe("Garrison 1 — 50 str — at Tubrytraus");
    });

    it("keeps the capital's own answer when a city stands on it (issue #915)", () => {
      // #726's phrase is the stronger of the two, the same precedence the tick story's place()
      // has always used.
      const m = baseMeta();
      const cityOnCapital: Meta = {
        ...m,
        cities: [{ id: 1, name: "Tubrytraus", hex: 4210, ownerEmpireId: 1, discoveredTick: 4 }]
      };

      expect(labels(cityOnCapital)[0]).toBe("Garrison 1 — 50 str — at your capital");
    });

    it("names a city even with no capital to measure a bearing from (issue #915)", () => {
      // The name does not depend on the capital, so an eliminated empire's row keeps it where the
      // bearing form has nothing to say.
      const m = baseMeta();
      const noCapital: Meta = {
        ...m,
        empires: m.empires.filter((e) => e.id !== 1),
        cities: [{ id: 1, name: "Tubrytraus", hex: 4290, ownerEmpireId: 1, discoveredTick: 4 }],
        me: { ...m.me!, garrisons: [{ id: 21, hex: 4290, strength: 50 }] },
        forces: [{ empireId: 1, armies: [], garrisons: [{ id: 21, hex: 4290, strength: 50 }] }]
      };

      expect(labels(noCapital)[0]).toBe("Garrison 1 — 50 str — at Tubrytraus");
    });

    it("says nothing about place when there is no capital to measure from", () => {
      // An eliminated empire's rows still name their garrisons; an invented distance would be
      // worse than the silence, which is the Cities list's own rule.
      const m = spread();
      expect(labels({ ...m, empires: m.empires.filter((e) => e.id !== 1) })[0]).toBe("Garrison 1 — 50 str");
    });
  });

  /**
   * Leaving a device (issue #918, playtest #917 obs 1).
   *
   * `POST /auth/logout` has cleared the session cookie since the MVP, and nothing in the client
   * ever called it: on a shared or borrowed phone the only way to stop being logged in as one
   * player was to clear site data for the origin. It sits with Change password — the two controls
   * about the ACCOUNT rather than the empire, which #900 put below everything the tab is opened
   * for.
   */
  describe("the Empire tab can log out (issue #918)", () => {
    const panel = (overrides: Partial<PanelCallbacks> = {}): HTMLElement => {
      const el = document.createElement("div");
      renderPanel(el, baseState(), noopCallbacks(overrides));
      return el;
    };

    it("offers a real button, reachable by keyboard like every other control (#688)", () => {
      const btn = panel().querySelector<HTMLButtonElement>(".logout-btn");

      expect(btn, "no .logout-btn in the panel").not.toBeNull();
      expect(btn!.tagName).toBe("BUTTON");
      expect(btn!.textContent).toBe("Log out");
    });

    it("asks the app to end the session when pressed", () => {
      const onLogout = vi.fn(async () => {});
      panel({ onLogout }).querySelector<HTMLButtonElement>(".logout-btn")!.click();

      expect(onLogout).toHaveBeenCalledTimes(1);
    });

    it("sits beside Change password, below the empire's own facts (#900)", () => {
      const el = panel();
      const text = el.textContent ?? "";

      expect(text.indexOf("Log out")).toBeGreaterThan(text.indexOf("Change password"));
      expect(text.indexOf("Log out")).toBeGreaterThan(text.indexOf("Forces"));
    });

    it("says so when the session could not be ended, instead of looking logged out", async () => {
      // The whole point of this control is a device someone else is about to use. A failure that
      // leaves the cookie alive must not be reported as success, and the button must stay usable.
      const el = panel({ onLogout: async () => { throw new Error("Request to /auth/logout failed with status 500"); } });
      const btn = el.querySelector<HTMLButtonElement>(".logout-btn")!;
      btn.click();
      await Promise.resolve();
      await Promise.resolve();

      expect(el.querySelector(".logout-status")?.textContent ?? "").toContain("500");
      expect(btn.disabled).toBe(false);
    });
  });

  it("shows no hex ids anywhere in the panel, aria-labels included", () => {
    const el = document.createElement("div");
    renderPanel(el, baseState(), noopCallbacks());

    expect(el.textContent).not.toMatch(/@ hex/);
    for (const node of el.querySelectorAll("[aria-label]")) {
      expect(node.getAttribute("aria-label")).not.toMatch(/hex/i);
    }
  });

  it("each army row has a Move button that calls onMoveArmy and not onArmyTap", () => {
    const el = document.createElement("div");
    const moveCalls: [number, number][] = [];
    const tapCalls: number[] = [];
    renderPanel(
      el,
      baseState({ meta: metaWithArmies([{ id: 7, hex: 605, strength: 100, path: [] }]) }),
      noopCallbacks({
        onMoveArmy: (armyId, hex) => moveCalls.push([armyId, hex]),
        onArmyTap: (armyId) => tapCalls.push(armyId)
      })
    );

    const moveBtn = el.querySelector<HTMLButtonElement>('button[aria-label="Move Army 1"]');
    expect(moveBtn).not.toBeNull();
    moveBtn!.click();

    expect(moveCalls).toEqual([[7, 605]]);
    expect(tapCalls).toEqual([]);
  });
});

describe("renderReport", () => {
  it("renders gained/lost/income/upkeep from a fake TickEvent for my empire", () => {
    const el = document.createElement("div");
    const log = new ReportLog();
    log.push({
      type: "tick_completed",
      tick: 13,
      changedChunks: [],
      perEmpire: { "1": { income: 15, upkeep: 5, hexesGained: 120, hexesLost: 30, notes: [] } }
    });

    renderReport(el, log, baseState(), new Set());

    expect(el.textContent).toContain("Tick 13");
    expect(el.textContent).toContain("120");
    expect(el.textContent).toContain("30");
    expect(el.textContent).toContain("15");
    expect(el.textContent).toContain("5");
  });

  it("leads with the story, and keeps the detail list below it", () => {
    // The story is the lead, not a replacement: the structured summary stays as the detail view.
    const el = document.createElement("div");
    const log = new ReportLog();
    const battle = {
      type: "battle", kind: "army", forceId: 7, lossTaken: 9, strengthAfter: 88,
      opponents: [{ empireId: 2, kind: "garrison", forceId: 20, lossInflicted: 14, strengthAfter: 36 }]
    };
    const lastReport: TickEvent = {
      type: "tick_completed",
      tick: 21,
      changedChunks: [],
      perEmpire: { "1": { income: 15, upkeep: 5, hexesGained: 4, hexesLost: 1, notes: [], events: [battle] } }
    };
    log.push(lastReport);

    renderReport(el, log, baseState({ lastReport }), new Set());

    const story = el.querySelector(".tick-story");
    expect(story).not.toBeNull();
    const paragraphs = [...story!.querySelectorAll("p")].map((p) => p.textContent);
    expect(paragraphs[0]).toBe("Tick 21.");
    expect(paragraphs.some((t) => t?.includes("fought"))).toBe(true);

    // Order matters: the story has to come first in the DOM, not merely exist somewhere.
    expect(story!.compareDocumentPosition(el.querySelector(".report-list")!))
      .toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(el.querySelectorAll(".report-entry").length).toBe(1);
  });

  it("hands the story the PREVIOUS tick, so a fight the enemy walked out of is announced (#504)", () => {
    // The wiring a unit test on tickStory alone cannot see: renderReport has to find the tick
    // before this one in the log and pass it down. Drop that argument and every story test stays
    // green while the player is told nothing — which is exactly how #504 shipped.
    const el = document.createElement("div");
    const log = new ReportLog();
    const battle = {
      type: "battle", kind: "army", forceId: 7, lossTaken: 9, strengthAfter: 91,
      opponents: [{ empireId: 2, kind: "garrison", forceId: 20, lossInflicted: 14, strengthAfter: 36 }]
    };
    const withBattle: TickEvent = {
      type: "tick_completed",
      tick: 20,
      changedChunks: [],
      perEmpire: { "1": { income: 15, upkeep: 5, hexesGained: 0, hexesLost: 0, notes: [], events: [battle] } }
    };
    // The next tick: no battle event at all, because the enemy marched out of contact.
    const quiet: TickEvent = {
      type: "tick_completed",
      tick: 21,
      changedChunks: [],
      perEmpire: { "1": { income: 15, upkeep: 5, hexesGained: 0, hexesLost: 0, notes: [], events: [] } }
    };
    log.push(withBattle);
    log.push(quiet);
    // No enemy force stands anywhere any more — the garrison that fought is gone from the hex.
    const meta = baseMeta({ forces: [] });

    renderReport(el, log, baseState({ meta, lastReport: quiet }), new Set());

    const lines = [...el.querySelectorAll(".tick-story-line")].map((p) => p.textContent);
    expect(lines.some((t) => t?.includes("The area lies open"))).toBe(true);
  });

  it("gives the story the terrain, not just the meta, so the march carries an ETA", () => {
    // The ETA replays the sim's budget walk over the army's route, which needs the loaded chunks.
    // Hand the story `s.meta` alone and the clause silently vanishes — the paragraph still reads
    // fine, so nothing but an assertion on the number itself would notice.
    const el = document.createElement("div");
    const log = new ReportLog();
    const route = Array.from({ length: 40 }, (_, i) => 600 + 6 + i); // 40 plains hexes, cost 1 each
    const meta = baseMeta();
    meta.me!.armies[0].path = route;                                  // army 7, at hex 605
    const lastReport: TickEvent = {
      type: "tick_completed",
      tick: 21,
      changedChunks: [],
      perEmpire: {
        "1": {
          income: 15, upkeep: 5, hexesGained: 0, hexesLost: 0, notes: [],
          events: [{ type: "army_moved", forceId: 7, fromHex: 600, toHex: 605, hexesRemaining: 40 }]
        }
      }
    };
    log.push(lastReport);

    renderReport(el, log, baseState({ meta, lastReport, chunks: new Map([[0, plainsChunk()]]) }), new Set());

    // 40 hexes of cost-1 terrain against a 30-point budget is 30 then 10: two ticks.
    const march = [...el.querySelectorAll(".tick-story-line")]
      .map((p) => p.textContent)
      .find((line) => line?.includes("marched"))!;
    expect(march).toContain("40 to go, about 2 more ticks");
  });

  it("a report seeded at login tells the battle story instead of \"No reports yet\"", () => {
    // The repro from playtest #176: attacked while logged out, the player logged back in to an
    // empty Log. Drives main.ts's seed path itself rather than restating it here — seedReportInto
    // is the pairing (lastReport for the story, the same event into the log the detail list reads
    // from), so deleting either half of it reddens this test instead of shipping quietly.
    const el = document.createElement("div");
    const log = new ReportLog();
    const store = new Store();
    store.setMeta(baseMeta());
    const stored: TickEvent = {
      type: "tick_completed",
      tick: 13,
      changedChunks: [],
      perEmpire: {
        "1": {
          income: 15, upkeep: 5, hexesGained: 0, hexesLost: 2, notes: [],
          events: [{
            type: "battle", kind: "army", forceId: 7, lossTaken: 9, strengthAfter: 88,
            opponents: [{ empireId: 2, kind: "garrison", forceId: 20, lossInflicted: 14, strengthAfter: 36 }]
          }]
        }
      }
    };
    seedReportInto(store, log, stored);

    renderReport(el, log, store.state, new Set());

    const paragraphs = [...el.querySelectorAll(".tick-story-line")].map((p) => p.textContent);
    expect(paragraphs.some((t) => t?.includes("fought"))).toBe(true);
    expect(el.querySelector(".report-empty")).toBeNull();
    expect(el.textContent).not.toContain("No reports yet");
  });

  it("the eliminated seat's story is never contradicted by the placeholder (#376)", () => {
    // The death screen: an eliminated empire is absent from perEmpire entirely, so every log
    // entry formats to null, the list comes out empty, and the placeholder fired under a story
    // that disproves it — 'A quiet tick.' over 'No reports yet'. The placeholder means 'we have
    // nothing to show you', which is false the moment the story block exists.
    const el = document.createElement("div");
    const log = new ReportLog();
    const store = new Store();
    store.setMeta(baseMeta());
    const eliminatedTick: TickEvent = {
      type: "tick_completed", tick: 70, changedChunks: [],
      perEmpire: { "2": { income: 61, upkeep: 9, hexesGained: 0, hexesLost: 0, notes: [] } }
    };
    store.seedReport(eliminatedTick);
    log.push(eliminatedTick);

    renderReport(el, log, store.state, new Set());

    expect(el.querySelector(".tick-story")).not.toBeNull();
    expect(el.querySelector(".report-empty")).toBeNull();
    expect(el.textContent).not.toContain("No reports yet");
  });

  it("renders no story node at all when there is no last report", () => {
    const el = document.createElement("div");
    const log = new ReportLog();
    log.push({
      type: "tick_completed", tick: 13, changedChunks: [],
      perEmpire: { "1": { income: 15, upkeep: 5, hexesGained: 120, hexesLost: 30, notes: [] } }
    });

    renderReport(el, log, baseState({ lastReport: null }), new Set());

    expect(el.querySelector(".tick-story")).toBeNull();
    expect(el.querySelectorAll(".report-entry").length).toBe(1);
  });

  it("skips a tick entry when my empire is absent from perEmpire", () => {
    const el = document.createElement("div");
    const log = new ReportLog();
    log.push({ type: "tick_completed", tick: 14, changedChunks: [], perEmpire: {} });

    renderReport(el, log, baseState(), new Set());

    expect(el.querySelectorAll(".report-entry").length).toBe(0);
  });

  /**
   * The row ended with the sim's raw developer note — "recruit: capital not owned" — beside plain
   * tags like "— battle" (issue #994, playtest #989; #365 retired the same leak from the
   * elimination line). A note now becomes a short plain tag in the story's own words, and a note
   * this client does not know is never shown raw.
   */
  describe("notes reach the row as plain words, never raw (issue #994)", () => {
    const row = (notes: string[]): string => {
      const el = document.createElement("div");
      const log = new ReportLog();
      log.push({
        type: "tick_completed", tick: 13, changedChunks: [],
        perEmpire: { "1": { income: 15, upkeep: 5, hexesGained: 120, hexesLost: 30, notes } }
      });
      renderReport(el, log, baseState(), new Set());
      return el.querySelector(".report-entry")?.textContent ?? "";
    };

    it("a refused recruit reads as the story words it, not the sim's note", () => {
      const text = row(["recruit: capital not owned"]);
      expect(text).toContain("— your recruit order failed");
      expect(text).not.toContain("capital not owned");
      expect(text).not.toContain("recruit:");
    });

    it("names each refused order kind once, in the story's nouns", () => {
      const text = row(["build garrison: hex not owned", "recruit: cannot afford", "recruit: capital not owned"]);
      expect(text).toContain("— your garrison order failed; your recruit order failed");
      expect(text.match(/recruit order failed/g)).toHaveLength(1);
    });

    it("an unknown note falls back to a neutral phrase, never the raw string", () => {
      const text = row(["something the client never heard of"]);
      expect(text).toContain("— an order was refused");
      expect(text).not.toContain("never heard of");
    });

    it("the bankruptcy note reads as words too", () => {
      const text = row(["forces underpaid"]);
      expect(text).toContain("— your forces went underpaid");
      expect(text).not.toContain("forces underpaid;");
    });
  });

  it("omits the notes separator entirely when there are no notes", () => {
    const el = document.createElement("div");
    const log = new ReportLog();
    log.push({
      type: "tick_completed",
      tick: 13,
      changedChunks: [],
      perEmpire: { "1": { income: 15, upkeep: 5, hexesGained: 120, hexesLost: 30, notes: [] } }
    });

    renderReport(el, log, baseState(), new Set());

    expect(el.textContent).not.toContain("—");
  });

  it("renderReport shows an empty state with the next-tick countdown when there are no entries", () => {
    const el = document.createElement("div");
    const s = baseState(); // existing helper with meta.nextTickAt set
    renderReport(el, new ReportLog(), s, new Set());
    const empty = el.querySelector(".report-empty");
    expect(empty).not.toBeNull();
    expect(empty!.textContent).toMatch(/^No reports yet — first tick in /);
  });

  it("renders newest-first order matching the log", () => {
    const el = document.createElement("div");
    const log = new ReportLog();
    log.push({
      type: "tick_completed",
      tick: 1,
      changedChunks: [],
      perEmpire: { "1": { income: 1, upkeep: 1, hexesGained: 1, hexesLost: 1, notes: [] } }
    });
    log.push({
      type: "tick_completed",
      tick: 2,
      changedChunks: [],
      perEmpire: { "1": { income: 2, upkeep: 1, hexesGained: 2, hexesLost: 1, notes: [] } }
    });

    renderReport(el, log, baseState(), new Set());

    const entries = el.querySelectorAll(".report-entry");
    expect(entries.length).toBe(2);
    expect(entries[0].textContent).toContain("Tick 2");
    expect(entries[1].textContent).toContain("Tick 1");
  });
});

describe("tick report history (issue #279)", () => {
  const reportAt = (tick: number): TickEvent => ({
    type: "tick_completed",
    tick,
    changedChunks: [],
    perEmpire: { "1": { income: tick, upkeep: 5, hexesGained: 1, hexesLost: 0, notes: [] } }
  });

  it("seeding a multi-tick history fills the Log newest-first and the story with the newest", () => {
    const el = document.createElement("div");
    const log = new ReportLog();
    const store = new Store();
    store.setMeta(baseMeta());

    expect(seedReportHistoryInto(store, log, [reportAt(13), reportAt(12), reportAt(11)])).toBe(true);
    renderReport(el, log, store.state, new Set());

    const entries = [...el.querySelectorAll(".report-entry")].map((li) => li.textContent);
    expect(entries).toHaveLength(3);
    expect(entries[0]).toContain("Tick 13");
    expect(entries[1]).toContain("Tick 12");
    expect(entries[2]).toContain("Tick 11");
    expect(store.state.lastReport?.tick).toBe(13);
  });

  it("a reconnect fills the ticks that landed while the socket was down (issue #775)", () => {
    // The Log skipped ticks that definitely happened — three holes across a 200-tick span, while
    // the server's rows were contiguous (playtest #771 obs 3). No backlog replays over the WS, and
    // the history seed ran once at startup, so every tick that landed during a drop was missing
    // from that session's Log for good. main.ts's onReconnect already refetches meta and chunks
    // for exactly this reason; the Log was the surface it forgot.
    const log = new ReportLog();
    const store = new Store();
    store.setMeta(baseMeta());
    log.push(reportAt(10));
    log.push(reportAt(11));

    // 12 and 13 land while the socket is down: nothing pushes them.
    expect(log.entries().map((e) => e.tick)).toEqual([11, 10]);

    // On reconnect the history is folded back in.
    refreshReportHistory(store, log, [reportAt(13), reportAt(12), reportAt(11), reportAt(10)]);

    expect(log.entries().map((e) => e.tick)).toEqual([13, 12, 11, 10]);
  });

  it("a refill keeps the live entries it already had, and repeats nothing", () => {
    // merge is union-by-tick with the live entry winning, which is what makes calling this on
    // every reconnect safe: the live copy of a tick is at least as fresh as the stored one.
    const log = new ReportLog();
    const store = new Store();
    store.setMeta(baseMeta());
    const live = reportAt(11);
    log.push(live);

    refreshReportHistory(store, log, [reportAt(12), reportAt(11), reportAt(10)]);

    expect(log.entries().map((e) => e.tick)).toEqual([12, 11, 10]);
    expect(log.entries().find((e) => e.tick === 11)).toBe(live);
  });

  it("a reconnect with nothing missed changes nothing", () => {
    const log = new ReportLog();
    const store = new Store();
    store.setMeta(baseMeta());
    log.push(reportAt(10));
    log.push(reportAt(11));

    refreshReportHistory(store, log, [reportAt(11), reportAt(10)]);

    expect(log.entries().map((e) => e.tick)).toEqual([11, 10]);
  });

  it("a live event that arrived first is neither clobbered nor duplicated by the slower seed", () => {
    // The #177 race guard, extended to the history shape: the story keeps the live tick, and the
    // older seeded ticks slot in BELOW it rather than replacing or repeating anything.
    const log = new ReportLog();
    const store = new Store();
    store.setMeta(baseMeta());
    const live = reportAt(14);
    store.applyTick(live);
    log.push(live);

    seedReportHistoryInto(store, log, [reportAt(13), reportAt(12)]);

    expect(store.state.lastReport).toBe(live);
    expect(log.entries().map((e) => e.tick)).toEqual([14, 13, 12]);
  });

  it("a seeded tick already logged live keeps the live entry, never a duplicate row", () => {
    const log = new ReportLog();
    const store = new Store();
    store.setMeta(baseMeta());
    const live = reportAt(13);
    store.applyTick(live);
    log.push(live);

    seedReportHistoryInto(store, log, [reportAt(13), reportAt(12)]);

    expect(log.entries().map((e) => e.tick)).toEqual([13, 12]);
    expect(log.entries()[0]).toBe(live);
  });

  it("an empty history seeds nothing and reports so", () => {
    const log = new ReportLog();
    const store = new Store();
    store.setMeta(baseMeta());

    expect(seedReportHistoryInto(store, log, [])).toBe(false);
    expect(store.state.lastReport).toBeNull();
    expect(log.entries()).toEqual([]);
  });

  it("a seeded history larger than the log's cap is still bounded, newest first", () => {
    // The issue's own constraint: "Do not silently make the Log unbounded." push() adds one tick
    // at a time, but merge() ingests the whole server response at once, so the cap on THIS path
    // is what stands between the response and the log. Still true after #577 — the bound moved
    // from 20 to the 200 the server actually retains, it did not go away.
    const log = new ReportLog();
    const store = new Store();
    store.setMeta(baseMeta());
    const over = MAX_LOG_ENTRIES + 10;
    const history = Array.from({ length: over }, (_, i) => reportAt(1000 - i));

    seedReportHistoryInto(store, log, history);

    const ticks = log.entries().map((e) => e.tick);
    expect(ticks).toHaveLength(MAX_LOG_ENTRIES);
    expect(ticks[0]).toBe(1000);
    expect(ticks).toEqual([...ticks].sort((a, b) => b - a));
    // The NEWEST cap-worth, not an arbitrary slice: ticks 1000 down to 1000-(cap-1).
    expect(ticks[MAX_LOG_ENTRIES - 1]).toBe(1000 - (MAX_LOG_ENTRIES - 1));
  });
});

describe("panel Move carries the army's id, never a label-derived index (#221)", () => {
  it("with three armies whose id order differs from insertion order, Move 'Army 1' selects id 24", () => {
    // The silent-tap investigation's prime suspect was a label-derived index passed where an id
    // is expected. This drives the REAL panel button through the real OrderBuilder, with the
    // report's own ids and hexes, insertion order scrambled so an index bug cannot hide:
    // id-sorted labels are Army 1=24, Army 2=31, Army 3=40.
    const m = baseMeta({
      me: {
        empireId: 1,
        treasury: 5000,
        armies: [
          { id: 31, hex: 19750, strength: 80, path: [] },
          { id: 24, hex: 19758, strength: 100, path: [] },
          { id: 40, hex: 19760, strength: 60, path: [] }
        ],
        garrisons: []
      }
    });
    const store = new Store();
    store.setMeta(m);
    const builder = new OrderBuilder(store);
    const calls: [number, number][] = [];
    const el = document.createElement("div");
    renderPanel(el, store.state, noopCallbacks({
      onMoveArmy: (armyId, hex) => {
        calls.push([armyId, hex]);
        builder.selectArmyForMove(armyId); // exactly main.ts's wiring
      }
    }));

    const firstMove = el.querySelector(".move-btn") as HTMLButtonElement; // rows are id-sorted
    expect(firstMove.getAttribute("aria-label")).toBe("Move Army 1");
    firstMove.click();

    expect(calls).toEqual([[24, 19758]]);
    expect(builder.mode).toMatchObject({ kind: "dest", armyId: 24, anchor: 19758, goal: null });
  });
});

describe("seeded orders in the panel (issue #194)", () => {
  it("orders seeded from an earlier session render in ORDERS THIS TICK like local ones", () => {
    // The UI half of #194: a seeded order is visibly the empire's queue — one row, 'queued'
    // chip, cancel button — not silently adopted state the player can't see or remove.
    const el = document.createElement("div");
    const store = new Store();
    store.setMeta(baseMeta());
    store.seedSubmittedOrders([{ type: "garrison", hex: 4210, strength: 50 }]);

    renderPanel(el, store.state, noopCallbacks());

    const rows = [...el.querySelectorAll(".order-row")];
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toContain("queued");
    expect(rows[0].querySelector(".order-cancel")).not.toBeNull();
  });
});

describe("change-password touch targets (issue #494)", () => {
  // jsdom does no layout, so the defect is the RULE being present or absent — the same reasoning
  // toolbarHint.test.ts and toolbar.test.ts's plan-group test turn on. The class is read off the
  // DOM the panel actually renders, so a rename fails here rather than silently passing.
  // Resolved through node:path, not `new URL(..., import.meta.url)`: under jsdom the global URL
  // resolves a relative reference against the document base, not the module's file: URL.
  const CSS = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../styles.css"), "utf8");

  const ruleFor = (cls: string): string | null => {
    const m = new RegExp(`(^|[},;\\s])\\.${cls}\\s*\\{([^}]*)\\}`).exec(CSS);
    return m ? m[2] : null;
  };

  const classOf = (selector: string): string => {
    const el = document.createElement("div");
    renderPanel(el, baseState(), noopCallbacks());
    const node = el.querySelector<HTMLElement>(selector);
    expect(node, `${selector} should render in the Empire tab`).not.toBeNull();
    return node!.className.trim().split(/\s+/)[0];
  };

  // Every other control in the app is 44px tall at 390x844 (playtest #493's table); this button
  // measured 136x29 — the one clean exception to a convention the UI otherwise holds everywhere.
  it("the submit button declares the same 44px minimum every other control holds", () => {
    const rule = ruleFor(classOf(".pw-submit"));
    expect(rule).not.toBeNull();
    expect(rule!).toMatch(/min-height:\s*44px/);
  });

  // The section is collapsed by default, so on a phone the summary — not the submit — is the
  // control a thumb meets first. It opens the form, which makes it a tap target by any reading.
  it("the summary that opens the form is a 44px target too", () => {
    const rule = ruleFor(classOf(".password-summary"));
    expect(rule).not.toBeNull();
    expect(rule!).toMatch(/min-height:\s*44px/);
  });
});

describe("the account controls #495 did not cover (issue #566)", () => {
  // #495 raised the submit button and left its neighbours: the password fields measured 300x31
  // and the notify row 300x18 at 390x844, on the one screen whose button already holds 44px.
  // Same reasoning as the #494 block above — jsdom does no layout, so the defect is the RULE,
  // read against the DOM the panel actually renders so a rename fails here instead of passing.
  const CSS = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../styles.css"), "utf8");

  const ruleFor = (selector: string): string | null => {
    const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const m = new RegExp(`(^|[},;\\s])${esc}\\s*\\{([^}]*)\\}`).exec(CSS);
    return m ? m[2] : null;
  };

  /** The notify section renders only when the server has a VAPID key AND the browser can push. */
  function installPushMocks(): void {
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: { ready: Promise.resolve({ pushManager: { getSubscription: async () => null } }) }
    });
    (globalThis as Record<string, unknown>).Notification = { requestPermission: async () => "granted" };
  }

  it("the password fields declare the 44px minimum their submit button already has", () => {
    const el = document.createElement("div");
    renderPanel(el, baseState(), noopCallbacks());

    const fields = [...el.querySelectorAll<HTMLInputElement>(".password-section input")];
    expect(fields).toHaveLength(3);
    for (const field of fields) expect(field.type).toBe("password");

    const rule = ruleFor(".password-section input");
    expect(rule, ".password-section input should still be the rule that sizes the fields").not.toBeNull();
    expect(rule!).toMatch(/min-height:\s*44px/);
  });

  it("the notify row is a 44px target, not the 18px its checkbox draws", () => {
    installPushMocks();
    const el = document.createElement("div");
    renderPanel(el, baseState({ meta: baseMeta({ vapidPublicKey: "k" }) }), noopCallbacks());

    // The checkbox is wrapped in its label, so the row IS the tap target — and the row is what
    // has to be 44px tall; sizing the 18px box alone would leave the reachable area unchanged.
    const label = el.querySelector<HTMLElement>(".notify-label");
    expect(label, "the notify row should render when push is available").not.toBeNull();
    expect(label!.querySelector(".notify-toggle")).not.toBeNull();

    const rule = ruleFor(".notify-label");
    expect(rule).not.toBeNull();
    expect(rule!).toMatch(/min-height:\s*44px/);
  });
});

describe("change-password form (round-6 Task 5)", () => {
  const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

  function fill(el: HTMLElement, current: string, next: string, confirm: string): void {
    (el.querySelector(".pw-current") as HTMLInputElement).value = current;
    (el.querySelector(".pw-new") as HTMLInputElement).value = next;
    (el.querySelector(".pw-confirm") as HTMLInputElement).value = confirm;
  }

  it("names each field with a real label, not a placeholder (issue #927)", () => {
    // #812's ruling, on the other form that asks for a password: "A visible <label> tied to its
    // field by id, not a placeholder... a placeholder is gone the moment a player types, several
    // readers never announce it at all". Playtest #926 obs 1 found three consecutive, otherwise
    // indistinguishable password boxes here — the same defect, one drawer away, unfixed.
    const el = document.createElement("div");
    renderPanel(el, baseState(), noopCallbacks());

    for (const cls of ["pw-current", "pw-new", "pw-confirm"]) {
      const field = el.querySelector<HTMLInputElement>(`.${cls}`)!;
      expect(field.id, `.${cls} has no id for a label to point at`).not.toBe("");
      const label = el.querySelector<HTMLLabelElement>(`label[for="${field.id}"]`);
      expect(label, `.${cls} has no <label for>`).not.toBeNull();
      expect(label!.textContent?.trim(), `.${cls}'s label says nothing`).not.toBe("");
      // Programmatically real AND on screen: #812 wanted the name visible too, so a tap on the
      // word focuses the field it names.
      expect(label!.hasAttribute("aria-hidden")).toBe(false);
      expect(field.required, `.${cls} is not marked required`).toBe(true);
    }
    // The one constraint the form has lived only in a placeholder that vanishes on focus.
    expect(el.querySelector<HTMLInputElement>(".pw-new")!.getAttribute("minlength")).toBe("8");
  });

  it("refuses an empty field for being empty, not for being short (issue #927)", async () => {
    // The playtest's own aside: submitting all-empty answered "must be at least 8 characters",
    // which is the server's length rule applied to a form that had not been filled in — and it
    // took a round trip to say it. `required` cannot catch this: these inputs are not in a <form>
    // and the button is type=button, so nothing ever validates them.
    const el = document.createElement("div");
    const calls: unknown[] = [];
    renderPanel(el, baseState(), noopCallbacks({
      onChangePassword: async (c, n) => { calls.push([c, n]); }
    }));

    fill(el, "", "", "");
    (el.querySelector(".pw-submit") as HTMLButtonElement).click();
    await flush();

    expect(calls, "an empty form should never reach the network").toEqual([]);
    expect(el.querySelector(".pw-status")?.textContent).toMatch(/fill in|empty/i);
    expect(el.querySelector(".pw-status")?.textContent).not.toMatch(/8 characters/i);
  });

  it("submits current+new to the callback and reports success inline", async () => {
    const el = document.createElement("div");
    const calls: [string, string][] = [];
    renderPanel(el, baseState(), noopCallbacks({
      onChangePassword: async (c, n) => { calls.push([c, n]); }
    }));

    fill(el, "old-pass", "new-pass-9", "new-pass-9");
    (el.querySelector(".pw-submit") as HTMLButtonElement).click();
    await flush();

    expect(calls).toEqual([["old-pass", "new-pass-9"]]);
    expect(el.querySelector(".pw-status")?.textContent).toContain("Password changed");
  });

  it("a new/confirm mismatch never reaches the network and says so inline", async () => {
    const el = document.createElement("div");
    const calls: unknown[] = [];
    renderPanel(el, baseState(), noopCallbacks({
      onChangePassword: async (c, n) => { calls.push([c, n]); }
    }));

    fill(el, "old-pass", "new-pass-9", "different");
    (el.querySelector(".pw-submit") as HTMLButtonElement).click();
    await flush();

    expect(calls).toEqual([]);
    expect(el.querySelector(".pw-status")?.textContent).toContain("do not match");
  });

  it("a rejected change surfaces the server's prose, never the transport wrapper", async () => {
    // The PR #258 review standard (and #184's before it): a player reads "Current password is
    // wrong.", not "Request to /auth/password failed with status 403". changePassword throws
    // prose; this pins that the form shows it verbatim.
    const el = document.createElement("div");
    renderPanel(el, baseState(), noopCallbacks({
      onChangePassword: async () => { throw new Error("Current password is wrong."); }
    }));

    fill(el, "wrong", "new-pass-9", "new-pass-9");
    (el.querySelector(".pw-submit") as HTMLButtonElement).click();
    await flush();

    const status = el.querySelector(".pw-status")?.textContent ?? "";
    expect(status).toBe("Current password is wrong.");
    expect(status).not.toContain("Request to");
  });

  it("a re-render preserves typed values and the open state — a tick must not eat the form", () => {
    const el = document.createElement("div");
    const state = baseState();
    renderPanel(el, state, noopCallbacks());
    (el.querySelector(".password-section") as HTMLDetailsElement).open = true;
    fill(el, "a", "b", "c");

    renderPanel(el, state, noopCallbacks()); // e.g. a WS tick triggering the store notify

    expect((el.querySelector(".password-section") as HTMLDetailsElement).open).toBe(true);
    expect((el.querySelector(".pw-current") as HTMLInputElement).value).toBe("a");
    expect((el.querySelector(".pw-new") as HTMLInputElement).value).toBe("b");
    expect((el.querySelector(".pw-confirm") as HTMLInputElement).value).toBe("c");
  });
});

describe("Empire tab empty states (issue #422)", () => {
  /** meta.me with no armies and no garrisons, and my own entry in `forces` emptied to match. */
  const forceless = (overrides: Partial<Meta> = {}): Meta => {
    const meta = baseMeta(overrides);
    return {
      ...meta,
      me: { ...meta.me!, armies: [], garrisons: [] },
      forces: meta.forces.map((f) => (f.empireId === meta.me!.empireId ? { ...f, armies: [], garrisons: [] } : f))
    };
  };

  const rowsOf = (el: HTMLElement, cls: string): string[] =>
    [...el.querySelectorAll<HTMLElement>(`.${cls} > li`)].map((li) => (li.textContent ?? "").trim());

  it("says so in both sections instead of leaving two bare headings", () => {
    const el = document.createElement("div");
    renderPanel(el, baseState({ meta: forceless() }), noopCallbacks());

    // The defect was a heading followed by nothing at all — the one screen that most needs to
    // say something saying less than it does when you are winning.
    expect(rowsOf(el, "forces-list")).toHaveLength(1);
    expect(rowsOf(el, "garrisons-list")).toHaveLength(1);
    expect(rowsOf(el, "forces-list")[0]).toMatch(/^No armies\b/);
    expect(rowsOf(el, "garrisons-list")[0]).toMatch(/^No garrisons\b/);
  });

  it("names the price of the one action that ends the empty state, at meta's rates", () => {
    const el = document.createElement("div");
    // 100 str at 10/str and 50 str at 8/str — read off meta, never written down here.
    renderPanel(el, baseState({ meta: forceless() }), noopCallbacks());
    expect(rowsOf(el, "forces-list")[0]).toBe("No armies — Recruit 100 for 1,000");
    expect(rowsOf(el, "garrisons-list")[0]).toBe("No garrisons — Garrison 50 for 400");
  });

  it("follows meta when the rates are retuned rather than quoting a constant", () => {
    const el = document.createElement("div");
    const meta = forceless({ armyCostPerStrength: 3, garrisonCostPerStrength: 2 });
    renderPanel(el, baseState({ meta }), noopCallbacks());
    expect(rowsOf(el, "forces-list")[0]).toBe("No armies — Recruit 100 for 300");
    expect(rowsOf(el, "garrisons-list")[0]).toBe("No garrisons — Garrison 50 for 100");
  });

  it("offers no Recruit or Garrison to an empire that has fallen — it cannot take either one", () => {
    const el = document.createElement("div");
    // #381's failure class: live-styled Recruit/Garrison affordances for an eliminated empire.
    // Nothing on this tab may reintroduce it, in prose or otherwise.
    //
    // The two "No armies" / "No garrisons" rows this test used to assert are GONE since #543 —
    // they were the dead end that issue exists to remove, replaced by the start-again block. The
    // property they were guarding is unchanged and asserted here directly, against the whole
    // rendered tab rather than against those two rows, which is the stronger form anyway.
    const meta = forceless();
    const fallen: Meta = {
      ...meta,
      empires: meta.empires.map((e) => (e.id === meta.me!.empireId ? { ...e, eliminated: true } : e))
    };
    renderPanel(el, baseState({ meta: fallen }), noopCallbacks());

    // Whole sections, headings included — removing only the rows would leave two bare headings
    // over nothing, which is the very thing this describe block is named after.
    expect(el.textContent).not.toContain("Forces");
    expect(el.textContent).not.toContain("Garrisons");
    expect(rowsOf(el, "forces-list")).toEqual([]);
    expect(rowsOf(el, "garrisons-list")).toEqual([]);
    const text = el.textContent ?? "";
    expect(text).not.toMatch(/Recruit/);
    expect(text).not.toMatch(/Garrison \d/);
    expect(el.querySelector(".respawn-block")).not.toBeNull();
  });

  it("adds no placeholder while the sections have real rows", () => {
    const el = document.createElement("div");
    renderPanel(el, baseState(), noopCallbacks()); // two armies, one garrison
    expect(rowsOf(el, "forces-list")).toHaveLength(2);
    expect(rowsOf(el, "garrisons-list")).toHaveLength(1);
    expect(el.querySelectorAll(".empty-row")).toHaveLength(0);
  });

  it("an empire with armies but no garrisons gets the placeholder in only one section", () => {
    const el = document.createElement("div");
    const meta = baseMeta();
    const noGarrisons: Meta = { ...meta, me: { ...meta.me!, garrisons: [] } };
    renderPanel(el, baseState({ meta: noGarrisons }), noopCallbacks());
    expect(rowsOf(el, "forces-list")).toHaveLength(2);
    expect(rowsOf(el, "garrisons-list")).toEqual(["No garrisons — Garrison 50 for 400"]);
  });
});

describe("a battle the panel reports in the right tense (issue #520)", () => {
  // Playtest #517 obs 2: at the tick a battle ended in a kill the drawer read
  // "Army 1 — 64 str — in battle (−1 last tick)" while the SAME tick's Log read "Your Army 1
  // destroyed Opponent's Army 1 … The area lies open." A veteran deciding whether that army is
  // free to redeploy reads "in battle" as present tense and leaves it standing a tick longer.
  // #179's property is kept: a force that took losses last tick never reads plain "idle".
  const MY_ARMY_HEX = 605;
  const MY_GARRISON_HEX = 4210;

  const fought = (kind: string, forceId: number, lossTaken: number): TickEvent => ({
    type: "tick_completed",
    tick: 12,
    changedChunks: [],
    perEmpire: {
      "1": {
        income: 0, upkeep: 0, hexesGained: 0, hexesLost: 0, notes: [],
        events: [{ type: "battle", kind, forceId, lossTaken, strengthAfter: 88, opponents: [] }]
      }
    }
  });

  /** meta with an enemy army standing `distance` hexes east of `hex` (same row). */
  const withEnemyNear = (hex: number, distance: number): Meta => {
    const m = baseMeta();
    return {
      ...m,
      forces: [
        ...m.forces.filter((f) => f.empireId === 1),
        { empireId: 2, armies: [{ id: 30, hex: hex + distance, strength: 40 }], garrisons: [] }
      ]
    };
  };

  const armyRow = (el: HTMLElement): string => el.querySelectorAll(".army-row")[0].textContent ?? "";

  it("reads 'in battle' while the enemy is still in contact", () => {
    const el = document.createElement("div");
    renderPanel(el, baseState({ meta: withEnemyNear(MY_ARMY_HEX, 1), lastReport: fought("army", 7, 12) }), noopCallbacks());

    expect(armyRow(el)).toContain("in battle (−12 last tick)");
  });

  /**
   * What it is fighting, not merely that it is (issue #828, playtest #826 obs 2).
   *
   * The row said "in battle (−11 last tick)" and stopped. The enemy's strength IS the decision —
   * retreat, reinforce or hold — and it was reachable only a tab away in the Log or a map tap
   * away through the idle pill. #661's own argument one fact further: that fix put the siege
   * phrase on the row because "three ticks of life against a thirty-tick siege is the whole
   * decision, and the row withheld it".
   */
  it("names what the army is fighting, in the idle pill's own words (issue #828)", () => {
    const el = document.createElement("div");
    renderPanel(
      el,
      baseState({ meta: withEnemyNear(MY_ARMY_HEX, 1), lastReport: fought("army", 7, 12) }),
      noopCallbacks()
    );

    expect(armyRow(el)).toContain("in battle (−12 last tick) against Borealis: army — 40 str");
  });

  it("names a foe up to the contact radius, which is why the row says 'in battle' at all", () => {
    // Battles engage within battleContactRadius (3), not on one hex: a same-hex-only lookup would
    // name nothing in most fights, and "in battle" is decided by exactly this set — so the row
    // cannot claim a battle for one reason and name a different foe.
    const el = document.createElement("div");
    renderPanel(
      el,
      baseState({ meta: withEnemyNear(MY_ARMY_HEX, 3), lastReport: fought("army", 7, 12) }),
      noopCallbacks()
    );

    expect(armyRow(el)).toContain("against Borealis: army — 40 str");
  });

  it("sums a stack the way the pill does, rather than naming one of them", () => {
    const m = baseMeta();
    const meta: Meta = {
      ...m,
      forces: [
        ...m.forces.filter((f) => f.empireId === 1),
        {
          empireId: 2,
          armies: [{ id: 30, hex: MY_ARMY_HEX + 1, strength: 40 }, { id: 31, hex: MY_ARMY_HEX + 2, strength: 25 }],
          garrisons: [{ id: 32, hex: MY_ARMY_HEX + 1, strength: 10 }]
        }
      ]
    };
    const el = document.createElement("div");
    renderPanel(el, baseState({ meta, lastReport: fought("army", 7, 12) }), noopCallbacks());

    expect(armyRow(el)).toContain("against Borealis: 2 armies, garrison — 75 str");
  });

  it("says nothing about a foe when there is none left to name", () => {
    // The past-tense branch: the fight is over, and an "against …" clause there would describe a
    // force that is not on the board.
    const el = document.createElement("div");
    renderPanel(el, baseState({ lastReport: fought("army", 7, 12) }), noopCallbacks());

    expect(armyRow(el)).toContain("fought last tick (−12)");
    expect(armyRow(el)).not.toContain("against");
  });

  it("reads in the past tense once the enemy is gone — the kill case", () => {
    // baseMeta's foreign empires hold no forces at all: the fight this report describes is over.
    const el = document.createElement("div");
    renderPanel(el, baseState({ lastReport: fought("army", 7, 12) }), noopCallbacks());

    expect(armyRow(el)).toContain("fought last tick (−12)");
    expect(armyRow(el)).not.toContain("in battle");
    expect(armyRow(el)).not.toContain("idle"); // #179's property survives
  });

  it("reads in the past tense once the enemy has withdrawn out of contact", () => {
    const el = document.createElement("div");
    const meta = withEnemyNear(MY_ARMY_HEX, BATTLE_CONTACT_RADIUS + 1);
    renderPanel(el, baseState({ meta, lastReport: fought("army", 7, 12) }), noopCallbacks());

    expect(armyRow(el)).toContain("fought last tick (−12)");
    expect(armyRow(el)).not.toContain("in battle");
  });

  it("outranks a queued path in both tenses — the row must not read 'moving' either way", () => {
    const marching = (): Meta => {
      const m = baseMeta();
      return { ...m, me: { ...m.me!, armies: [{ ...m.me!.armies[0], path: [606, 607] }, m.me!.armies[1]] } };
    };
    const over = document.createElement("div");
    renderPanel(over, baseState({ meta: marching(), lastReport: fought("army", 7, 3) }), noopCallbacks());
    expect(over.querySelectorAll(".army-row")[0].textContent).toContain("fought last tick (−3)");
    expect(over.querySelectorAll(".army-row")[0].textContent).not.toContain("moving");
  });

  it("applies the same tense to a garrison, from the same formatter", () => {
    const el = document.createElement("div");
    renderPanel(el, baseState({ lastReport: fought("garrison", 20, 4) }), noopCallbacks());
    expect(el.querySelector(".garrison-row")?.textContent).toContain("fought last tick (−4)");

    const still = document.createElement("div");
    const meta = withEnemyNear(MY_GARRISON_HEX, 1);
    renderPanel(still, baseState({ meta, lastReport: fought("garrison", 20, 4) }), noopCallbacks());
    expect(still.querySelector(".garrison-row")?.textContent).toContain("in battle (−4 last tick)");
  });
});

describe("the force row says when it is besieging an enemy capital (issues #533, #559)", () => {
  // Playtest #532: nine ticks standing on the opponent's capital, and the Empire tab said
  // "Army 1 — 100 str — idle". A veteran plans around exactly this state — half the elimination
  // condition met, hunt the last armies — and the row named neither half.
  //
  // #533's answer said "holding", which playtest #558 read as *done* and #560 corrected: the
  // capital had not fallen, the siege was still grinding, and it fell three ticks later. The hex
  // flips only when the occupier's pressure exceeds its control (EmissionPass), and a capital
  // starts at 200 (Spawn.CAPITAL_CONTROL) — so "holding" was the wrong tense for a state that
  // still has ticks to run, and the ticks themselves were nowhere.
  const ENEMY_CAPITAL = 9999;
  /** ENEMY_CAPITAL is (199, 49) at width 200, i.e. chunk (3, 0) at chunkSize 64. */
  const CAPITAL_CX = 3;
  const CAPITAL_CY = 0;

  /**
   * The besieged capital's chunk: the defender still owns the hex, with `control` left on it.
   * The occupying army stands on that hex, so in the running client this chunk is always loaded —
   * which is why the estimate can be computed at all without a new wire field.
   */
  const siegeChunk = (control: number, owner = 2): Chunk => {
    const buf = new ArrayBuffer(12 + CHUNK_SIZE * CHUNK_SIZE * 3);
    const dv = new DataView(buf);
    dv.setInt32(0, CAPITAL_CX);
    dv.setInt32(4, CAPITAL_CY);
    dv.setInt32(8, 0);
    const bytes = new Uint8Array(buf);
    const local = (49 % CHUNK_SIZE) * CHUNK_SIZE + (199 % CHUNK_SIZE);
    for (let i = 0; i < CHUNK_SIZE * CHUNK_SIZE; i++) {
      bytes[12 + i * 3] = 1; // plains
      bytes[12 + i * 3 + 1] = i === local ? owner : 0;
      bytes[12 + i * 3 + 2] = i === local ? control : 0;
    }
    return decodeChunk(buf);
  };

  const chunksWith = (chunk: Chunk | null): Map<number, Chunk> => {
    const map = new Map<number, Chunk>();
    if (chunk !== null) map.set(chunkId(CAPITAL_CX, CAPITAL_CY, 4), chunk);
    return map;
  };

  // Strength 57 against control 84: one grind step (84 → 56) and then 57 > 56 takes the hex, so
  // two ticks. The numbers are chosen so the arithmetic is checkable at a glance rather than
  // trusted — see ticksToFall, which is pinned against a step-by-step run of the sim's own rule.
  const BESIEGER_STRENGTH = 57;
  const CONTROL = 84;

  const holding = (overrides: Partial<Meta> = {}): Meta => {
    const m = baseMeta();
    return {
      ...m,
      me: {
        ...m.me!,
        armies: [{ id: 7, hex: ENEMY_CAPITAL, strength: BESIEGER_STRENGTH, path: [] }, m.me!.armies[1]]
      },
      forces: [
        { empireId: 1, armies: [{ id: 7, hex: ENEMY_CAPITAL, strength: BESIEGER_STRENGTH }], garrisons: [] },
        { empireId: 2, armies: [{ id: 30, hex: 500, strength: 40 }, { id: 31, hex: 501, strength: 30 }], garrisons: [] },
        { empireId: 3, armies: [], garrisons: [] }
      ],
      ...overrides
    };
  };
  const row = (m: Meta, lastReport: TickEvent | null = null, chunk: Chunk | null = siegeChunk(CONTROL)): string => {
    const el = document.createElement("div");
    renderPanel(el, baseState({ meta: m, lastReport, chunks: chunksWith(chunk) }), noopCallbacks());
    return el.querySelectorAll(".army-row")[0].textContent ?? "";
  };

  // Issue #537: the count is the ENEMY's, and the bare "(2 armies left)" sat in the exact slot a
  // moving army's own "(3 hexes · ~1 tick)" occupies — every other clause in the row is about the
  // reader's own army, so the parenthetical switched subject with nothing marking the switch.
  // The Log sentence already repeats the subject ("Borealis has 2 armies left"); the row now says
  // the same thing in the same words, because two surfaces describing one fact should agree.
  const withoutDefenders = (m: Meta): Meta => ({
    ...m,
    forces: m.forces.map((f) => (f.empireId === 2 ? { ...f, armies: [] } : f))
  });

  it("names the siege, how long it has to run, and WHOSE armies stand between it and elimination", () => {
    expect(row(holding())).toContain(
      "besieging Borealis's capital — falls to your 57 str in ~2 ticks (Borealis has 2 armies left)"
    );
    expect(row(holding())).not.toContain("idle");
  });

  it("keeps naming the siege when a move is already queued for the besieger (#871)", () => {
    // The precedence #871 chose, pinned rather than left to a comment: the siege says what this
    // army is doing to the hex it stands on RIGHT NOW, and the queue is about the tick after. A
    // besieger reading "queued to move" would have lost the fact that decides whether to cancel.
    const el = document.createElement("div");
    renderPanel(
      el,
      baseState({
        meta: holding(),
        chunks: chunksWith(siegeChunk(CONTROL)),
        pendingOrders: [{ type: "move", armyId: 7, path: [500] }]
      }),
      noopCallbacks()
    );
    const text = el.querySelectorAll(".army-row")[0].textContent ?? "";

    expect(text).toContain("besieging Borealis's capital");
    expect(text).not.toContain("queued to move");
  });

  it("says 'falls in ~1 tick' in the singular on the last tick of the grind", () => {
    // 57 > 20 already: the very next emission takes the hex.
    expect(row(holding(), null, siegeChunk(20))).toContain("in ~1 tick (");
    expect(row(holding(), null, siegeChunk(20))).not.toContain("~1 ticks");
  });

  it("still says no armies left rather than announcing an elimination the sim owns", () => {
    expect(row(withoutDefenders(holding()))).toContain(
      "besieging Borealis's capital — falls to your 57 str in ~2 ticks (Borealis has no armies left)"
    );
    expect(row(withoutDefenders(holding()))).not.toMatch(/eliminat/i);
  });

  it("never says 'holding' — the word playtest #558 read as done while the siege ran", () => {
    for (const m of [holding(), withoutDefenders(holding())]) {
      for (const chunk of [siegeChunk(CONTROL), siegeChunk(20), siegeChunk(0), null]) {
        expect(row(m, null, chunk), `${JSON.stringify(chunk === null)}`).not.toContain("holding");
      }
    }
  });

  it("drops the estimate, not the sentence, when the chunk is not loaded", () => {
    // Defensive: the occupier stands on the hex, so its chunk is loaded in the running client.
    // If that ever stops being true the row must lose the number, never invent one.
    const text = row(holding(), null, null);
    expect(text).toContain("besieging Borealis's capital (Borealis has 2 armies left)");
    expect(text).not.toContain("falls in");
  });

  it("switches to 'holding' once the capital has actually fallen (#633)", () => {
    // #559 asserted silence here, on the premise that CapturePass eliminates the same tick the
    // hex flips. It does not: elimination needs the capital lost AND no armies, so a defender
    // with armies plays on — and playtest #632 watched this row drop to plain "idle" on the army
    // that had just taken a capital, with nothing anywhere announcing the capture.
    const text = row(holding(), null, siegeChunk(CONTROL, 1));
    expect(text).toContain("holding Borealis's capital (Borealis has 2 armies left)");
    expect(text).not.toContain("besieging");
    expect(text).not.toContain("falls in");
    expect(text).not.toContain("idle");
  });

  it("says nothing once the owner is eliminated — then there really is nothing left to hold", () => {
    const gone: Meta = {
      ...holding(),
      empires: holding().empires.map((e) => (e.id === 2 ? { ...e, eliminated: true } : e))
    };
    const text = row(gone, null, siegeChunk(CONTROL, 1));
    expect(text).toContain("idle");
    expect(text).not.toMatch(/besieging|holding/);
  });

  it("never leaves a bare count that could read as the reader's own armies", () => {
    // The defect stated as a law: whatever the wording, the armies-left clause must not appear
    // without the empire it belongs to somewhere in it.
    for (const m of [holding(), { ...holding(), forces: holding().forces.map((f) => (f.empireId === 2 ? { ...f, armies: [] } : f)) }]) {
      const text = row(m as Meta);
      const clause = /\(([^)]*armies? left[^)]*)\)/.exec(text)?.[1] ?? "";
      expect(clause, text).not.toBe("");
      expect(clause, `the armies-left clause must name whose: ${text}`).toContain("Borealis");
    }
  });

  it("yields to a march — an army leaving next tick is not holding anything", () => {
    const m = holding();
    const marching: Meta = {
      ...m,
      me: { ...m.me!, armies: [{ ...m.me!.armies[0], path: [606, 607] }, m.me!.armies[1]] }
    };
    expect(row(marching)).toContain("moving");
    expect(row(marching)).not.toContain("besieging");
  });

  // Was "yields to a battle": the siege phrase used to be suppressed entirely while a battle ran.
  // Issue #661 showed that made the ETA unreachable in its own target case — a defended capital
  // fights every tick, so the estimate appeared only where the capital was undefended and the
  // number mattered least. The battle still LEADS, which is what this test was really protecting;
  // the siege now follows it instead of being dropped.
  it("leads with a battle, the more urgent fact about the same hex, and keeps the siege after it", () => {
    const lastReport: TickEvent = {
      type: "tick_completed",
      tick: 12,
      changedChunks: [],
      perEmpire: {
        "1": {
          income: 0, upkeep: 0, hexesGained: 0, hexesLost: 0, notes: [],
          events: [{ type: "battle", kind: "army", forceId: 7, lossTaken: 12, strengthAfter: 88, opponents: [] }]
        }
      }
    };
    // Not withEnemyInContact: ENEMY_CAPITAL sits in the last column, so its +1 wraps to the next
    // row and is nowhere near it. One column west is one hex away.
    const base = holding();
    const m: Meta = {
      ...base,
      forces: base.forces.map((f) =>
        f.empireId === 2 ? { ...f, armies: [{ id: 30, hex: ENEMY_CAPITAL - 1, strength: 40 }] } : f
      )
    };
    const text = row(m, lastReport);
    expect(text).toContain("in battle");
    expect(text).toContain("besieging");
    expect(text.indexOf("in battle")).toBeLessThan(text.indexOf("besieging"));
  });

  it("says nothing for an army standing on my OWN capital", () => {
    const m = baseMeta();
    const home: Meta = {
      ...m,
      me: { ...m.me!, armies: [{ id: 7, hex: m.empires[0].capitalHex, strength: 100, path: [] }, m.me!.armies[1]] }
    };
    expect(row(home)).toContain("idle");
    expect(row(home)).not.toContain("besieging");
  });

  /**
   * One siege, one countdown (issue #1015, playtest #1014). Three of my armies on one capital each
   * read their OWN "falls to your N str in ~K ticks" — three different numbers, none the one that
   * matters — while the defender's banner pooled them into a fourth. Every row of an army on the
   * hex now says the same pooled sentence, with the defender's own sum.
   */
  describe("my armies on one capital share one countdown (issue #1015)", () => {
    // 20 + 30 + 25 = 75 str against 200 control: 75 grinds 37 a tick, so ~5 ticks pooled, where
    // the 20-str army alone would have said ~20.
    const POOLED_CONTROL = 200;
    const three = (): Meta => {
      const m = baseMeta();
      const mine = [
        { id: 7, hex: ENEMY_CAPITAL, strength: 20 },
        { id: 8, hex: ENEMY_CAPITAL, strength: 30 },
        { id: 9, hex: ENEMY_CAPITAL, strength: 25 },
        // Beside, not on: its pressure is real but falls off with distance, and the estimate stays
        // an over-estimate by leaving it out (ticksToFall's doc).
        { id: 10, hex: ENEMY_CAPITAL - 1, strength: 90 }
      ];
      return {
        ...m,
        me: { ...m.me!, armies: mine.map((a) => ({ ...a, path: [] })) },
        forces: [
          { empireId: 1, armies: mine, garrisons: [] },
          { empireId: 2, armies: [{ id: 30, hex: 500, strength: 40 }], garrisons: [] },
          { empireId: 3, armies: [], garrisons: [] }
        ]
      };
    };
    const rows = (m: Meta): string[] => {
      const el = document.createElement("div");
      renderPanel(el, baseState({ meta: m, chunks: chunksWith(siegeChunk(POOLED_CONTROL)) }), noopCallbacks());
      return [...el.querySelectorAll(".army-row")].map((r) => r.textContent ?? "");
    };
    const clause = (text: string): string => text.slice(text.indexOf("besieging")).trim();

    it("gives every besieging row the same pooled clause", () => {
      const besieging = rows(three()).filter((t) => t.includes("besieging"));
      expect(besieging).toHaveLength(3);
      const expected =
        "besieging Borealis's capital — falls to your 3 armies, 75 str in ~5 ticks (Borealis has 1 army left)";
      for (const t of besieging) expect(clause(t)).toBe(expected);
    });

    it("counts the same armies and gives the same K as the defender's banner", () => {
      const m = three();
      const defender = ownCapitalSiege(
        baseState({ meta: { ...m, me: { ...m.me!, empireId: 2, armies: [] } }, chunks: chunksWith(siegeChunk(POOLED_CONTROL)) })
      );
      expect(defender).not.toBeNull();
      expect(defender!.armies).toBe(3);
      expect(defender!.strength).toBe(75);
      const t = rows(m).find((r) => r.includes("besieging"))!;
      expect(t).toContain(`your ${defender!.armies} armies, ${defender!.strength} str in ~${defender!.ticks} ticks`);
    });

    it("leaves the army BESIDE the capital out of the pool, and its own row says no siege", () => {
      const all = rows(three());
      expect(all.filter((t) => t.includes("besieging"))).toHaveLength(3);
      expect(all.some((t) => t.includes("90 str") && t.includes("besieging"))).toBe(false);
    });

    it("a lone besieger keeps #933's sentence unchanged", () => {
      expect(clause(row(holding()))).toBe(
        "besieging Borealis's capital — falls to your 57 str in ~2 ticks (Borealis has 2 armies left)"
      );
    });
  });
});

// Issue #543: the founding spec's "Winning" paragraph already promised that an eliminated empire
// "may respawn as a new small empire elsewhere", but the mechanic existed only behind the admin
// bearer — so a fallen player logged in to "Your empire has fallen." over an Empire tab that
// offered nothing (#363: spectator of nothing) and had to message Georg to keep playing.
describe("the force row says when it is taking an enemy city (issue #755)", () => {
  // #533 gave capitals this and cities did not exist yet. They are now a scored objective the
  // scoreboard counts and #689 prices at 10 a tick, and taking one is the same multi-tick grind —
  // yet the row read "Army 1 — 100 str — idle" for every tick of it (playtest #754).
  const CITY_HEX = 2 * 200 + 10; // col 10, row 2 -> chunk (0, 0)
  const CITY_LOCAL = 2 * CHUNK_SIZE + 10;
  const BESIEGER_STRENGTH = 57;
  const CONTROL = 84; // 84 -> 56, then 57 > 56 takes it: two ticks, checkable at a glance.

  /** Chunk (0,0) with the city hex owned by `owner` and holding `control`. */
  const cityChunk = (control: number, owner = 2): Chunk => {
    const buf = new ArrayBuffer(12 + CHUNK_SIZE * CHUNK_SIZE * 3);
    const dv = new DataView(buf);
    dv.setInt32(0, 0);
    dv.setInt32(4, 0);
    dv.setInt32(8, 0);
    const bytes = new Uint8Array(buf);
    for (let i = 0; i < CHUNK_SIZE * CHUNK_SIZE; i++) {
      bytes[12 + i * 3] = 1;
      bytes[12 + i * 3 + 1] = i === CITY_LOCAL ? owner : 0;
      bytes[12 + i * 3 + 2] = i === CITY_LOCAL ? control : 0;
    }
    return decodeChunk(buf);
  };

  const taking = (cityOwner = 2, overrides: Partial<Meta> = {}): Meta => {
    const m = baseMeta();
    return {
      ...m,
      me: {
        ...m.me!,
        armies: [{ id: 7, hex: CITY_HEX, strength: BESIEGER_STRENGTH, path: [] }, m.me!.armies[1]]
      },
      forces: [
        { empireId: 1, armies: [{ id: 7, hex: CITY_HEX, strength: BESIEGER_STRENGTH }], garrisons: [] },
        { empireId: 2, armies: [], garrisons: [] },
        { empireId: 3, armies: [], garrisons: [] }
      ],
      cities: [{ id: 1, name: "Aldermoor", hex: CITY_HEX, ownerEmpireId: cityOwner, discoveredTick: 3 }],
      ...overrides
    };
  };

  const row = (m: Meta, lastReport: TickEvent | null = null, chunk: Chunk | null = cityChunk(CONTROL)): string => {
    const el = document.createElement("div");
    const chunks = new Map<number, Chunk>();
    if (chunk !== null) chunks.set(chunkId(0, 0, 4), chunk);
    renderPanel(el, baseState({ meta: m, lastReport, chunks }), noopCallbacks());
    return el.querySelectorAll(".army-row")[0].textContent ?? "";
  };

  it("names the city and how long the grind has to run", () => {
    expect(row(taking())).toContain("besieging Aldermoor — falls to your 57 str in ~2 ticks");
    expect(row(taking())).not.toContain("idle");
  });

  it("says one tick in the singular", () => {
    expect(row(taking(), null, cityChunk(20))).toContain("in ~1 tick");
    expect(row(taking(), null, cityChunk(20))).not.toContain("~1 ticks");
  });

  it("switches to 'holding' once the hex has actually flipped to me", () => {
    const text = row(taking(), null, cityChunk(CONTROL, 1));
    expect(text).toContain("holding Aldermoor");
    expect(text).not.toContain("besieging");
    expect(text).not.toContain("falls in");
    expect(text).not.toContain("idle");
  });

  it("drops the estimate, not the sentence, when the chunk is not loaded", () => {
    const text = row(taking(), null, null);
    expect(text).toContain("besieging Aldermoor");
    expect(text).not.toContain("falls in");
  });

  it("says nothing about a city that is already mine", () => {
    expect(row(taking(1), null, cityChunk(CONTROL, 1))).toContain("idle");
    expect(row(taking(1), null, cityChunk(CONTROL, 1))).not.toMatch(/besieging|holding/);
  });

  it("yields to a march — an army leaving next tick is not taking anything", () => {
    const m = taking();
    const marching: Meta = {
      ...m,
      me: { ...m.me!, armies: [{ ...m.me!.armies[0], path: [606, 607] }, m.me!.armies[1]] }
    };
    expect(row(marching)).toContain("moving");
    expect(row(marching)).not.toContain("besieging");
  });

  it("does not read a neutral hex as a capture (the #736 trap, on this side)", () => {
    // The owner byte reading 0 means nobody holds it — not that I do. Asking "is it mine yet"
    // rather than "has it stopped being theirs" is what keeps a stale or not-yet-repainted chunk
    // from turning a grind in progress into a claimed capture.
    const text = row(taking(), null, cityChunk(0, 0));
    expect(text).toContain("besieging Aldermoor");
    expect(text).not.toContain("holding");
  });

  it("names the capital when a hex is somehow both, because that is the bigger fact", () => {
    // A capital is half the elimination condition; a city is income and a scoreboard point.
    const base = taking();
    const both: Meta = {
      ...base,
      empires: base.empires.map((e) => (e.id === 2 ? { ...e, capitalHex: CITY_HEX } : e)),
      forces: base.forces.map((f) =>
        f.empireId === 2 ? { ...f, armies: [{ id: 30, hex: 900, strength: 40 }] } : f
      )
    };
    const text = row(both);
    expect(text).toContain("capital");
    expect(text).not.toContain("Aldermoor");
  });

  it("leads with a battle and keeps the city siege after it, as the capital row does (#661)", () => {
    const lastReport: TickEvent = {
      type: "tick_completed",
      tick: 12,
      changedChunks: [],
      perEmpire: {
        "1": {
          income: 0, upkeep: 0, hexesGained: 0, hexesLost: 0, notes: [],
          events: [{ type: "battle", kind: "army", forceId: 7, lossTaken: 12, strengthAfter: 88, opponents: [] }]
        }
      }
    };
    const base = taking();
    const m: Meta = {
      ...base,
      forces: base.forces.map((f) =>
        f.empireId === 2 ? { ...f, armies: [{ id: 30, hex: CITY_HEX - 1, strength: 40 }] } : f
      )
    };
    const text = row(m, lastReport);
    expect(text).toContain("in battle");
    expect(text).toContain("besieging Aldermoor");
    expect(text.indexOf("in battle")).toBeLessThan(text.indexOf("besieging"));
  });

  it("pools my armies on one city, and never across two cities (issue #1015)", () => {
    const OTHER_HEX = CITY_HEX + 5;
    const base = taking();
    const mine = [
      { id: 7, hex: CITY_HEX, strength: 30 },
      { id: 8, hex: CITY_HEX, strength: 27 },
      { id: 9, hex: OTHER_HEX, strength: 40 }
    ];
    const m: Meta = {
      ...base,
      me: { ...base.me!, armies: mine.map((a) => ({ ...a, path: [] })) },
      forces: base.forces.map((f) => (f.empireId === 1 ? { ...f, armies: mine } : f)),
      cities: [
        ...base.cities!,
        { id: 2, name: "Brightwater", hex: OTHER_HEX, ownerEmpireId: 2, discoveredTick: 3 }
      ]
    };
    const el = document.createElement("div");
    const chunks = new Map<number, Chunk>([[chunkId(0, 0, 4), cityChunk(CONTROL)]]);
    renderPanel(el, baseState({ meta: m, chunks }), noopCallbacks());
    const all = [...el.querySelectorAll(".army-row")].map((r) => r.textContent ?? "");

    // 30 + 27 = 57 on Aldermoor: the same two ticks a single 57-str army gets.
    expect(all.filter((t) => t.includes("besieging Aldermoor — falls to your 2 armies, 57 str in ~2 ticks"))).toHaveLength(2);
    // Brightwater's lone army is not pooled with Aldermoor's.
    const other = all.find((t) => t.includes("Brightwater"))!;
    expect(other).toContain("falls to your 40 str");
    expect(other).not.toContain("armies,");
  });
});

describe("a fallen empire is offered a way back (issue #543)", () => {
  const fallenMeta = (eliminated: boolean): Meta => {
    const m = baseMeta();
    return {
      ...m,
      empires: [
        { id: 1, name: "Aurelia", eliminated, capitalHex: 4210, area: eliminated ? 0 : 500, color: "#e6194b" },
        { id: 2, name: "Borealis", eliminated: false, capitalHex: 9999, area: 900, color: "#3cb44b" }
      ],
      me: { ...m.me!, armies: [], garrisons: [] }
    };
  };
  const render = (eliminated: boolean, cb: Partial<PanelCallbacks> = {}): HTMLElement => {
    const el = document.createElement("div");
    renderPanel(el, baseState({ meta: fallenMeta(eliminated) }), noopCallbacks(cb));
    return el;
  };

  it("renders the start-again block, and drops the two empty force rows it replaces", () => {
    const el = render(true);

    const block = el.querySelector(".respawn-block");
    expect(block).not.toBeNull();
    expect(block!.textContent).toContain("a new small empire");
    expect(el.querySelector<HTMLButtonElement>(".respawn-btn")?.textContent).toBe("Start again");
    // The empty rows said "No armies" / "No garrisons" with nothing offered — that dead end is
    // exactly what this block replaces.
    expect(el.querySelectorAll(".empty-row")).toHaveLength(0);
  });

  it("offers nothing of the sort while the empire still stands", () => {
    const el = render(false);

    expect(el.querySelector(".respawn-block")).toBeNull();
    // …and the ordinary empty rows are back, with their Recruit/Garrison prompts.
    expect(el.querySelectorAll(".empty-row").length).toBeGreaterThan(0);
  });

  it("calls the callback once when tapped", async () => {
    const calls: number[] = [];
    const el = render(true, { onRespawn: async () => { calls.push(1); } });

    el.querySelector<HTMLButtonElement>(".respawn-btn")!.click();
    await new Promise((r) => setTimeout(r, 0));

    expect(calls).toHaveLength(1);
  });

  it("shows a refusal inline — never a modal, like every other order error", async () => {
    const el = render(true, {
      onRespawn: async () => { throw new Error("The world has no room for another empire."); }
    });

    el.querySelector<HTMLButtonElement>(".respawn-btn")!.click();
    await new Promise((r) => setTimeout(r, 0));

    expect(el.querySelector(".respawn-status")?.textContent).toContain("no room");
  });
});

describe("the Log marks the ticks that mattered (issue #583)", () => {
  // Playtest #582, once #577 widened the window to all 200 ticks the server sends: every one of
  // those rows has the same shape, "Tick N: +A / −B hexes, income X, upkeep Y", because only the
  // NEWEST tick gets prose. The events are already in hand — that 200-tick payload carried 140
  // battle, 18 force_destroyed and 5 empire_eliminated events — and the row renderer read only
  // territory and economy. The tick that ended the war rendered smaller than a quiet tick where
  // one army walked.
  const withEvents = (tickNo: number, events: unknown[]): TickEvent => ({
    type: "tick_completed",
    tick: tickNo,
    changedChunks: [],
    perEmpire: {
      "1": { income: 5, upkeep: 1, hexesGained: 3, hexesLost: 0, notes: [], events }
    }
  });
  const rows = (log: ReportLog): HTMLElement[] => {
    const el = document.createElement("div");
    renderReport(el, log, baseState(), new Set());
    return [...el.querySelectorAll<HTMLElement>(".report-entry")];
  };
  const single = (events: unknown[]): HTMLElement => {
    const log = new ReportLog();
    log.push(withEvents(50, events));
    return rows(log)[0];
  };

  it("marks a tick that carried a battle", () => {
    const row = single([{ type: "battle", kind: "army", forceId: 7, lossTaken: 4, strengthAfter: 90, opponents: [] }]);
    expect(row.classList.contains("report-entry-notable")).toBe(true);
  });

  it("marks a tick that destroyed a force", () => {
    const row = single([{ type: "force_destroyed", empireId: 2, kind: "army", forceId: 3, hex: 605, byEmpireIds: [1] }]);
    expect(row.classList.contains("report-entry-notable")).toBe(true);
  });

  it("marks the tick that ended an empire", () => {
    const row = single([{ type: "empire_eliminated", empireId: 2 }]);
    expect(row.classList.contains("report-entry-notable")).toBe(true);
  });

  /**
   * #680: the attacker's Log already marks the tick an empire died. The player it happened to had
   * a bare `— respawn` tag on a tick with no story behind it — the same fact, one side of it
   * shouted and the other whispered.
   */
  it("marks the tick this player's own empire fell and began again", () => {
    const log = new ReportLog();
    const e = withEvents(50, []);
    (e.perEmpire["1"] as { notes: string[] }).notes = ["respawn"];
    log.push(e);
    const row = rows(log)[0];

    expect(row.classList.contains("report-entry-notable")).toBe(true);
    expect(row.textContent).toContain("your empire fell");
    // Not the developer string, which is what shipped: the row already carries the mark, and
    // "respawn" beside it would say one thing twice, once badly (#365).
    expect(row.textContent).not.toContain("respawn");
  });

  it("does not mark a brand-new player's first tick as a loss", () => {
    const log = new ReportLog();
    const e = withEvents(50, []);
    (e.perEmpire["1"] as { notes: string[] }).notes = ["spawn"];
    log.push(e);

    expect(rows(log)[0].textContent).not.toContain("fell");
  });

  it("leaves an ordinary movement or economy tick unmarked", () => {
    expect(single([]).classList.contains("report-entry-notable")).toBe(false);
    expect(
      single([{ type: "army_moved", forceId: 7, fromHex: 605, toHex: 610, hexesRemaining: 0 }])
        .classList.contains("report-entry-notable")
    ).toBe(false);
    expect(
      single([{ type: "territory_delta", gained: 223, lost: 0 }]).classList.contains("report-entry-notable")
    ).toBe(false);
  });

  it("says WHAT happened, so a 200-row scan can be read and not just seen", () => {
    // The report's own repro searched all 200 rows for "eliminat", "battle", "captur" and found
    // none. A class alone would still leave that search empty.
    const row = single([{ type: "empire_eliminated", empireId: 2 }]);
    expect(row.textContent ?? "").toMatch(/eliminat/i);

    const fought = single([{ type: "battle", kind: "army", forceId: 7, lossTaken: 4, strengthAfter: 90, opponents: [] }]);
    expect(fought.textContent ?? "").toMatch(/battle/i);
  });

  it("keeps the numbers the row already carried", () => {
    const row = single([{ type: "empire_eliminated", empireId: 2 }]);
    // The tick number now carries its age beside it (#719); everything after the colon is what
    // this test is about and is unchanged.
    expect(row.textContent ?? "").toMatch(/^Tick 50\b[^:]*: \+3 \/ −0 hexes, income 5, upkeep 1/);
  });

  it("marks only the ticks that hold one, across a long history", () => {
    const log = new ReportLog();
    for (let i = 0; i < 40; i++) {
      log.push(withEvents(100 + i, i === 7 ? [{ type: "empire_eliminated", empireId: 2 }] : []));
    }
    const marked = rows(log).filter((r) => r.classList.contains("report-entry-notable"));
    expect(marked).toHaveLength(1);
    expect(marked[0].textContent).toContain("Tick 107");
  });

  it("ignores another empire's events — the Log is mine", () => {
    const e: TickEvent = {
      type: "tick_completed",
      tick: 60,
      changedChunks: [],
      perEmpire: {
        "1": { income: 5, upkeep: 1, hexesGained: 3, hexesLost: 0, notes: [], events: [] },
        "2": { income: 9, upkeep: 2, hexesGained: 0, hexesLost: 9, notes: [], events: [{ type: "empire_eliminated", empireId: 2 }] }
      }
    };
    const log = new ReportLog();
    log.push(e);
    expect(rows(log)[0].classList.contains("report-entry-notable")).toBe(false);
  });
});

describe("the panel warns the defender that their capital is under siege (issue #629)", () => {
  // Playtest #624: with an enemy army standing on the defender's capital, the defender's own
  // client said nothing — panel, story and Log all silent — while the attacker's row carried the
  // full countdown. A player could lose the game with no surface telling them it was happening.
  const CAPITAL = 2 * 200 + 10; // col 10, row 2 — inside the loaded chunk (0,0)

  function underSiege(): AppState {
    const base = baseMeta();
    const meta: Meta = {
      ...base,
      empires: base.empires.map((e) => (e.id === 1 ? { ...e, capitalHex: CAPITAL } : e)),
      forces: [
        ...base.forces.filter((f) => f.empireId === 1),
        { empireId: 2, armies: [{ id: 30, hex: CAPITAL, strength: 100 }], garrisons: [] }
      ]
    };
    return baseState({ meta, chunks: new Map([[0, plainsChunk()]]) });
  }

  it("names the siege, the estimate and how close elimination is", () => {
    const el = document.createElement("div");

    renderPanel(el, underSiege(), noopCallbacks());

    const warning = el.querySelector(".siege-warning");
    expect(warning, "a besieged capital should be announced in the Empire tab").not.toBeNull();
    expect(warning!.textContent).toContain("Your capital is under siege by a 100-str army");
    // The DEFENDER's own sentence, which names the besieger's strength in its subject clause and
    // so never had #933's ambiguity — it keeps the plain estimate.
    expect(warning!.textContent).toMatch(/falls in ~\d+ ticks?/);
    expect(warning!.textContent).toContain("armies left)");
  });

  // It has to be readable BEFORE the routine chrome — a warning buried under the password form is
  // one the player finds after the capital has fallen.
  it("sits above the change-password block, not below it", () => {
    const el = document.createElement("div");
    renderPanel(el, underSiege(), noopCallbacks());

    const kids = [...el.children];
    const warning = kids.findIndex((c) => c.classList.contains("siege-warning"));
    const password = kids.findIndex((c) => c.classList.contains("password-section"));
    expect(warning).toBeGreaterThanOrEqual(0);
    expect(password).toBeGreaterThanOrEqual(0);
    expect(warning).toBeLessThan(password);
  });

  it("says nothing when no one is standing on the capital", () => {
    const el = document.createElement("div");

    renderPanel(el, baseState(), noopCallbacks());

    expect(el.querySelector(".siege-warning")).toBeNull();
  });
});

/**
 * Round-7 spec §2, client half: cities are the prize hexes, so the two places that already say
 * how an empire is doing — the scoreboard and the Empire tab's own sections — have to say how
 * many it holds.
 */
describe("the panel warns the defender that a city of theirs is besieged (issue #762)", () => {
  // The attacker's row has carried the full picture since #755 — "besieging Kvaudrom — falls in
  // ~5 ticks" — while every defender-facing surface said nothing about the city: the garrison row
  // reported a battle with no name and no ETA, the CITIES list read as usual, and the banner
  // covered only the capital. This is the one decision a defender gets to make, and the game
  // already computed the answer for the other side (playtest #761).
  const CITY_HEX = 2 * 200 + 10; // col 10, row 2 — inside the loaded chunk (0,0)

  const besiegedCity = (besiegers: { id: number; strength: number }[] = [{ id: 30, strength: 100 }]): AppState => {
    const base = baseMeta();
    const meta: Meta = {
      ...base,
      cities: [{ id: 1, name: "Kvaudrom", hex: CITY_HEX, ownerEmpireId: 1, discoveredTick: 3 }],
      forces: [
        ...base.forces.filter((f) => f.empireId === 1),
        { empireId: 2, armies: besiegers.map((b) => ({ id: b.id, hex: CITY_HEX, strength: b.strength })), garrisons: [] }
      ]
    };
    return baseState({ meta, chunks: new Map([[0, plainsChunk()]]) });
  };

  const warnings = (s: AppState): string[] => {
    const el = document.createElement("div");
    renderPanel(el, s, noopCallbacks());
    return [...el.querySelectorAll(".siege-warning")].map((n) => (n.textContent ?? "").trim());
  };

  it("names the city, who is on it and how long it has", () => {
    const lines = warnings(besiegedCity());
    expect(lines.some((l) => l.includes("Kvaudrom is under siege by a 100-str army"))).toBe(true);
    expect(lines.some((l) => /Kvaudrom.*falls in ~\d+ ticks?/.test(l))).toBe(true);
  });

  it("adds up several besiegers, as the capital warning does", () => {
    const lines = warnings(besiegedCity([{ id: 30, strength: 60 }, { id: 31, strength: 40 }]));
    expect(lines.some((l) => l.includes("Kvaudrom is under siege by 2 armies, 100 str in all"))).toBe(true);
  });

  it("says nothing about a city nobody is standing on", () => {
    const s = besiegedCity([]);
    expect(warnings(s)).toEqual([]);
  });

  it("does not mistake my own army defending the city for a besieger", () => {
    // A force garrisoning my own city is the opposite of a siege, and counting it would raise a
    // false alarm on exactly the action the warning is meant to prompt.
    const s = besiegedCity([]);
    const meta = s.meta!;
    const defended: AppState = {
      ...s,
      meta: {
        ...meta,
        me: { ...meta.me!, armies: [{ id: 7, hex: CITY_HEX, strength: 100, path: [] }] },
        forces: [
          { empireId: 1, armies: [{ id: 7, hex: CITY_HEX, strength: 100 }], garrisons: [] },
          { empireId: 2, armies: [], garrisons: [] }
        ]
      }
    };
    expect(warnings(defended)).toEqual([]);
  });

  it("says nothing about a city that is not mine", () => {
    const s = besiegedCity();
    const meta = s.meta!;
    const theirs: AppState = {
      ...s,
      meta: { ...meta, cities: meta.cities!.map((c) => ({ ...c, ownerEmpireId: 2 })) }
    };
    expect(warnings(theirs)).toEqual([]);
  });

  it("keeps the sentence when the estimate cannot be told, rather than inventing one", () => {
    const s = besiegedCity();
    const unloaded: AppState = { ...s, chunks: new Map() };
    const lines = warnings(unloaded);
    expect(lines.some((l) => l.includes("Kvaudrom is under siege"))).toBe(true);
    expect(lines.some((l) => l.includes("falls in"))).toBe(false);
  });

  it("sits above the change-password block, where a warning can be read in time", () => {
    const el = document.createElement("div");
    renderPanel(el, besiegedCity(), noopCallbacks());
    const kids = [...el.children];
    const warning = kids.findIndex((c) => c.classList.contains("siege-warning"));
    const password = kids.findIndex((c) => c.classList.contains("password-section"));
    expect(warning).toBeGreaterThanOrEqual(0);
    expect(warning).toBeLessThan(password);
  });
});

describe("cities on the Empire tab (round 7)", () => {
  const CITY_HEX = 4300;
  const OTHER_HEX = 4400;

  const withCities = (): Meta => {
    const m = baseMeta();
    return {
      ...m,
      cities: [
        { id: 1, name: "Karsk", hex: CITY_HEX, ownerEmpireId: 1, discoveredTick: 4 },
        { id: 2, name: "Beloven", hex: OTHER_HEX, ownerEmpireId: 2, discoveredTick: 6 },
        { id: 3, name: "Threnn", hex: OTHER_HEX + 10, ownerEmpireId: 0, discoveredTick: 7 }
      ],
      empires: m.empires.map((e) => (e.id === 1 ? { ...e, cities: 1 } : e.id === 2 ? { ...e, cities: 1 } : e))
    };
  };

  const scoreboardRows = (m: Meta): string[] => {
    const el = document.createElement("div");
    renderPanel(el, baseState({ meta: m }), noopCallbacks());
    return [...el.querySelectorAll(".scoreboard-label")].map((n) => (n.textContent ?? "").trim());
  };

  it("names the cities an empire holds beside its hexes", () => {
    const rows = scoreboardRows(withCities()).join("|");
    expect(rows).toMatch(/Aurelia — [\d,]+ hexes · 1 city\b/);
    expect(rows).toMatch(/Borealis — [\d,]+ hexes · 1 city\b/);
  });

  it("counts them in the plural, and says nothing for an empire holding none", () => {
    const m = withCities();
    // Caldera alive here: baseMeta's Caldera is eliminated, and the dead are no longer listed (#805).
    const three: Meta = {
      ...m,
      empires: m.empires.map((e) =>
        e.id === 1 ? { ...e, cities: 3 } : e.name === "Caldera" ? { ...e, eliminated: false } : e
      )
    };
    expect(scoreboardRows(three).join("|")).toContain("· 3 cities");
    // Caldera holds none: its row is the plain one, with no trailing "· 0 cities".
    expect(scoreboardRows(three).find((r) => r.startsWith("Caldera"))).not.toContain("cities");
  });

  it("leaves a pre-epic world's scoreboard exactly as it was", () => {
    // No cities anywhere: the row must read exactly as it did before this round — a "· 0 cities"
    // on every row would be a change to a surface this round has no business touching. The "·"
    // is what this pins; the optional "(you)" is #773's own-row marker, which the tests for it
    // assert directly.
    for (const row of scoreboardRows(baseMeta())) {
      expect(row).toMatch(/^[^·]+ — [\d,]+ hexes?( \(you\))?$/);
    }
  });

  it("lists the cities I hold first, and centres the map on one when it is tapped", () => {
    const el = document.createElement("div");
    const onCenterHex = vi.fn();
    renderPanel(el, baseState({ meta: withCities() }), { ...noopCallbacks(), onCenterHex });

    const rows = [...el.querySelectorAll<HTMLElement>(".city-row")];
    // The row carries its worth since #689 and the list covers the whole map since #705; what this
    // test is about is that MY city leads it, and what tapping one does.
    expect((rows[0].textContent ?? "").trim()).toBe("Karsk — yours · at least 90 hexes east of your capital");

    // The row's control, not the <li>: since #688 the clickable element is the button inside it,
    // which is what a pointer actually hits and what a keyboard can reach.
    rows[0].querySelector("button")!.click();
    expect(onCenterHex).toHaveBeenCalledWith(CITY_HEX);
  });

  it("puts the city row in the keyboard's path, as a real button (issue #688)", () => {
    // A plain <li> with a click handler is inert to Tab and to a screen reader, and the row is the
    // only affordance in the product for locating a city you hold — the Cities list gives no
    // coordinates and the discovery story scrolls away. Asserting the element is a native <button>
    // rather than firing a synthetic keydown is deliberate: Enter and Space activating a button is
    // the platform's job, not ours, and a test that stubs it would pass on a <div role="button">
    // with no key handling at all.
    const el = document.createElement("div");
    const onCenterHex = vi.fn();
    renderPanel(el, baseState({ meta: withCities() }), { ...noopCallbacks(), onCenterHex });

    const focusable = [
      ...el.querySelectorAll<HTMLElement>(
        'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
      )
    ];
    const cityControl = focusable.find((n) => (n.textContent ?? "").includes("Karsk"));
    expect(cityControl, "no focusable control carries the city's name").toBeDefined();
    expect(cityControl!.tagName).toBe("BUTTON");
    expect(cityControl!.getAttribute("disabled")).toBeNull();

    cityControl!.click();
    expect(onCenterHex).toHaveBeenCalledWith(CITY_HEX);
  });

  it("says what the city button does, not just the city's name (issue #688)", () => {
    // "Karsk" alone announces a noun; the surrounding Move/Disband buttons all name their verb.
    const el = document.createElement("div");
    renderPanel(el, baseState({ meta: withCities() }), noopCallbacks());

    // The label names the verb AND carries what the row shows: an aria-label replaces the
    // element's text for a screen reader, so a name-only label would hide #689's number from the
    // users #688 was filed for.
    const btn = el.querySelector<HTMLElement>(".city-row button");
    expect(btn?.getAttribute("aria-label")).toBe("Show Karsk on the map — yours · at least 90 hexes east of your capital");
  });

  /**
   * How far away a city is (issue #804, playtest #803 obs 1).
   *
   * The list named every city, its holder and its worth — and for a small empire the choice
   * between cities IS the distance. A player had to select an army, choose a candidate hex as its
   * destination and read the plan toolbar just to learn a city was 37 hexes out. The Log's own
   * city sentences have said distance and bearing since round 7; the list said nothing.
   */
  describe("a city row says how far away it is (issue #804)", () => {
    const rowText = (meta = withCities()): string[] => {
      const el = document.createElement("div");
      renderPanel(el, baseState({ meta }), noopCallbacks());
      return [...el.querySelectorAll<HTMLElement>(".city-row")].map((r) => (r.textContent ?? "").trim());
    };

    it("gives distance and bearing from the capital, in the Log's own words", () => {
      // The same phrasing the tick story uses for the same fact, from the same helper — two
      // surfaces describing one fact must describe it the same way (#537).
      expect(rowText()[0]).toBe("Karsk — yours · at least 90 hexes east of your capital");
    });

    it("carries it in the accessible name too, which replaces the row's text (#688)", () => {
      const el = document.createElement("div");
      renderPanel(el, baseState({ meta: withCities() }), noopCallbacks());
      expect(el.querySelector(".city-row button")?.getAttribute("aria-label")).toBe(
        "Show Karsk on the map — yours · at least 90 hexes east of your capital"
      );
    });

    it("does not name the city it IS, which the row already leads with (issue #915)", () => {
      // The garrison rows name a city they stand on; a CITY row must not, or it reads
      // "Karsk — yours · at Karsk". The row's subject is the city, so the place clause answers
      // the other question: how far away is it.
      expect(rowText()[0]).toContain("hexes east of your capital");
      expect(rowText()[0]).not.toContain("at Karsk");
    });

    it("calls the capital the capital for a city built on it (issue #726 via #904)", () => {
      // The place helper is shared, so the phrase this row gets for distance zero is the one the
      // garrison rows get — one fact, one wording (#537).
      const m = withCities();
      const onCapital = { ...m, cities: [{ ...m.cities![0], hex: 4210 }] };
      expect(rowText(onCapital)[0]).toContain("at your capital");
      expect(rowText(onCapital)[0]).not.toContain("at least 0");
    });

    it("says nothing about distance when there is no capital to measure from", () => {
      // An eliminated empire's rows still name their cities; inventing a distance from nowhere
      // would be worse than the silence.
      const m = withCities();
      expect(rowText({ ...m, empires: m.empires.filter((e) => e.id !== 1) })[0]).not.toContain("capital");
    });
  });

  /** The Cities caption and its rows together — what the section as a whole tells the player. */
  const citiesSectionText = (el: HTMLElement): string => {
    const titles = [...el.querySelectorAll<HTMLElement>(".panel-section-title")];
    const caption = titles.find((t) => (t.textContent ?? "").startsWith("Cities"))?.textContent ?? "";
    const rows = [...el.querySelectorAll<HTMLElement>(".city-row")].map((r) => r.textContent ?? "");
    return [caption, ...rows].join(" | ");
  };

  /**
   * Every row says whose city it is, mine included (issue #909, playtest #908 obs 1).
   *
   * Ownership was signalled by omission: a rival's row named its holder, an unclaimed row said
   * "unclaimed", and my own said nothing — so the rule was "the ones with nobody's name are
   * mine", which the player holding no city yet cannot induce, because every row they can see
   * carries a name. It becomes legible on the tick they take their first city, which is the
   * moment they least need telling.
   */
  describe("a city I hold says so (issue #909)", () => {
    const rows = (meta = withCities()): string[] => {
      const el = document.createElement("div");
      renderPanel(el, baseState({ meta }), noopCallbacks());
      return [...el.querySelectorAll<HTMLElement>(".city-row")].map((r) => (r.textContent ?? "").trim());
    };
    const labels = (meta = withCities()): string[] => {
      const el = document.createElement("div");
      renderPanel(el, baseState({ meta }), noopCallbacks());
      return [...el.querySelectorAll(".city-row button")].map((b) => b.getAttribute("aria-label") ?? "");
    };

    it("marks it positively rather than by the absence of a holder", () => {
      expect(rows().find((r) => r.startsWith("Karsk"))).toContain("yours");
    });

    it("says it in the accessible name too, which replaces the row's text (#688)", () => {
      // The asymmetry reached the screen reader the same way it reached the screen.
      expect(labels().find((l) => l.includes("Karsk"))).toContain("yours");
    });

    it("uses the idle pill's own word for the same fact (#537)", () => {
      // `cityAt` has answered "Aldermoor — yours · 10 a tick" for a tap since #700. One fact, one
      // wording — a row saying "(mine)" while a tap says "yours" would be two answers.
      const m = withCities();
      const mine = m.cities!.find((c) => c.ownerEmpireId === m.me!.empireId)!;
      const pill = cityAt(baseState({ meta: m }), mine.hex) ?? "";

      expect(pill).toContain("yours");
      expect(rows().find((r) => r.startsWith(mine.name))).toContain("yours");
    });

    it("leaves the rows that already named a holder exactly as they were", () => {
      const all = rows();
      expect(all.find((r) => r.startsWith("Threnn"))).toContain("unclaimed");
      expect(all.find((r) => r.startsWith("Beloven"))).toContain("Borealis");
      for (const row of all) expect(row).not.toContain("yours · yours");
    });
  });

  /**
   * The worth is a world constant, so it is stated once (issue #875, playtest #869 obs 2).
   *
   * Every row carried the same "· 10 a tick" — `cityIncomePerTick` returns one world-wide value,
   * not a per-city one — so eight cities meant eight copies of ~25 identical characters, and at
   * 320px that repetition is part of what pushes a row onto a third line. What varies stays on
   * the row; what does not moves to the caption above them.
   */
  describe("the Cities caption states the per-tick worth once (issue #875)", () => {
    const citiesTitle = (meta = withCities()): string => {
      const el = document.createElement("div");
      renderPanel(el, baseState({ meta }), noopCallbacks());
      const titles = [...el.querySelectorAll<HTMLElement>(".panel-section-title")];
      return (titles.find((t) => (t.textContent ?? "").startsWith("Cities"))?.textContent ?? "").trim();
    };
    const cityRows = (meta = withCities()): string[] => {
      const el = document.createElement("div");
      renderPanel(el, baseState({ meta }), noopCallbacks());
      return [...el.querySelectorAll<HTMLElement>(".city-row")].map((r) => (r.textContent ?? "").trim());
    };

    it("says it in the section caption", () => {
      expect(citiesTitle()).toBe("Cities — 10 a tick each");
    });

    it("takes it off meta, like the row always did", () => {
      const m = withCities();
      expect(citiesTitle({ ...m, cityIncome: 2500 })).toBe("Cities — 25 a tick each");
    });

    it("says the bare word when the server did not send the numbers", () => {
      // A client newer than its server says less; the caption may never guess (#231, #689).
      const m = withCities();
      expect(citiesTitle({ ...m, cityIncome: undefined, incomeDivisor: undefined })).toBe("Cities");
    });

    it("drops the repeated suffix from every row", () => {
      const rows = cityRows();
      expect(rows.length).toBeGreaterThan(1);
      for (const row of rows) expect(row).not.toContain("a tick");
    });

    it("drops it from the accessible name too, which the caption still precedes", () => {
      // #688's rule is that the aria-label carries what the ROW shows, since it replaces the
      // row's text — not what the section around it shows, which a reader reaches on its own.
      const el = document.createElement("div");
      renderPanel(el, baseState({ meta: withCities() }), noopCallbacks());
      const label = el.querySelector(".city-row button")?.getAttribute("aria-label") ?? "";

      expect(label).toBe("Show Karsk on the map — yours · at least 90 hexes east of your capital");
      expect(label).not.toContain("a tick");
    });

    it("keeps everything that varies between rows", () => {
      // Dropping the constant must not drop the holder or the distance with it.
      const m = withCities();
      const theirs: Meta = { ...m, cities: m.cities!.map((c) => ({ ...c, ownerEmpireId: 2 })) };
      const row = cityRows(theirs).find((r) => r.startsWith("Karsk")) ?? "";

      expect(row).toContain("Borealis");
      expect(row).toContain("hexes east of your capital");
    });
  });

  it("says what a city is worth (issue #689, in the caption since #875)", () => {
    // The name alone gave the veteran decision — is this worth marching for? — nothing to reason
    // from, and playtest #687 showed the value is not derivable by watching income either. #875
    // moved the figure off the rows, which all carried the same one, and into the caption above
    // them; what #689 filed for is that the Cities section states it at all.
    const el = document.createElement("div");
    renderPanel(el, baseState({ meta: withCities() }), noopCallbacks());

    expect(citiesSectionText(el)).toContain("10 a tick");
  });

  it("takes the city's worth off meta, not from a copy of the tuning (issue #689)", () => {
    const m = withCities();
    const el = document.createElement("div");
    renderPanel(el, baseState({ meta: { ...m, cityIncome: 2500 } }), noopCallbacks());

    expect(citiesSectionText(el)).toContain("25 a tick");
    expect(citiesSectionText(el)).not.toContain("10 a tick");
  });

  it("prints the bare name when the server did not send the numbers (issue #689)", () => {
    // A client newer than its server must say less, never guess a number.
    const m = withCities();
    const el = document.createElement("div");
    renderPanel(el, baseState({ meta: { ...m, cityIncome: undefined, incomeDivisor: undefined } }), noopCallbacks());

    expect(citiesSectionText(el)).not.toContain("a tick");
    expect((el.querySelector(".city-row")?.textContent ?? "").trim()).toBe("Karsk — yours · at least 90 hexes east of your capital");
  });

  it("still lists the world's cities when I hold none — that is when the list is worth most", () => {
    // This used to assert the opposite, and the opposite was the defect (issue #705, playtest
    // #704): a player with no cities got no list at all, which is exactly the player who needs to
    // know where one is. Only DISCOVERED cities are ever on the wire, so nothing here is a leak.
    const m = withCities();
    const theirs: Meta = { ...m, cities: m.cities!.map((c) => ({ ...c, ownerEmpireId: 2 })) };
    const el = document.createElement("div");
    renderPanel(el, baseState({ meta: theirs }), noopCallbacks());

    expect(el.querySelectorAll(".city-row")).toHaveLength(3);
    expect(el.textContent).toContain("Cities");
  });

  it("shows no Cities section when the world has none — an empty heading says nothing", () => {
    const el = document.createElement("div");
    renderPanel(el, baseState({ meta: { ...withCities(), cities: [] } }), noopCallbacks());

    expect(el.querySelectorAll(".city-row")).toHaveLength(0);
    expect(el.textContent).not.toContain("Cities");
  });
});

/**
 * Finding a city you do not hold (issue #705, playtest #704).
 *
 * #700 made a city identifiable once you tap it, and #689 put a number on one you hold — but the
 * list showed only your own, so surveying what is out there still meant zooming in and panning a
 * 200x140 map by hand. The scoreboard says "Opponent 4 — 1,068 hexes · 1 city" and never which.
 *
 * Everything needed was already on the wire: `meta.cities` carries every DISCOVERED city with its
 * owner, and #689's own comment in legend.ts had already noticed the hole — "a player weighing a
 * march on a NEUTRAL city holds none and so sees no city row".
 */
describe("the Cities list covers the whole map (issue #705)", () => {
  const world = (): Meta => {
    const m = baseMeta();
    return {
      ...m,
      cities: [
        { id: 1, name: "Zelenka", hex: 4300, ownerEmpireId: 1, discoveredTick: 4 },
        { id: 2, name: "Beloven", hex: 4400, ownerEmpireId: 2, discoveredTick: 6 },
        { id: 3, name: "Threnn", hex: 4410, ownerEmpireId: 0, discoveredTick: 7 },
        { id: 4, name: "Aldis", hex: 4420, ownerEmpireId: 1, discoveredTick: 8 }
      ]
    };
  };

  const rows = (m: Meta = world()): string[] => {
    const el = document.createElement("div");
    renderPanel(el, baseState({ meta: m }), noopCallbacks());
    return [...el.querySelectorAll<HTMLElement>(".city-row")].map((r) => (r.textContent ?? "").trim());
  };

  it("names who holds each one, so a count on the scoreboard stops being the only clue", () => {
    expect(rows()).toContain("Beloven — Borealis · at least 11 hexes west of your capital");
  });

  it("says 'unclaimed' rather than naming an empire that does not exist", () => {
    // ownerEmpireId 0 is the owner plane's own "nobody"; an empire lookup on it prints "Empire 0".
    expect(rows()).toContain("Threnn — unclaimed · at least 1 hex from your capital");
  });

  it("leaves a city of mine reading exactly as it did", () => {
    // #689's row is the one a player already knows; widening the list must not reword it.
    expect(rows()).toContain("Aldis — yours · at least 10 hexes east of your capital");
  });

  it("puts what you can act on first: yours, then unclaimed, then rivals'", () => {
    // The issue's actual ask is help deciding WHERE TO LOOK FIRST. An unclaimed city is the one a
    // march can simply take, so it outranks a rival's; within a group, by name, so the order is
    // stable between renders.
    expect(rows()).toEqual([
      "Aldis — yours · at least 10 hexes east of your capital",
      "Zelenka — yours · at least 90 hexes east of your capital",
      "Threnn — unclaimed · at least 1 hex from your capital",
      "Beloven — Borealis · at least 11 hexes west of your capital"
    ]);
  });

  it("still centres the map on a city I do not hold", () => {
    // The whole point: the row is the affordance for finding it. A rival's row that did not move
    // the camera would list the city and leave the player panning for it anyway.
    const onCenterHex = vi.fn();
    const el = document.createElement("div");
    renderPanel(el, baseState({ meta: world() }), { ...noopCallbacks(), onCenterHex });

    const beloven = [...el.querySelectorAll<HTMLElement>(".city-row")]
      .find((r) => (r.textContent ?? "").includes("Beloven"))!;
    beloven.querySelector("button")!.click();

    expect(onCenterHex).toHaveBeenCalledWith(4400);
  });

  it("tells a screen reader the same three things the row shows", () => {
    // An aria-label REPLACES the element's text, so anything the label omits is hidden from
    // exactly the readers #688 was filed for — the holder included.
    const el = document.createElement("div");
    renderPanel(el, baseState({ meta: world() }), noopCallbacks());

    const labels = [...el.querySelectorAll<HTMLElement>(".city-btn")].map((b) => b.getAttribute("aria-label"));
    expect(labels).toContain("Show Beloven on the map — Borealis · at least 11 hexes west of your capital");
    expect(labels).toContain("Show Threnn on the map — unclaimed · at least 1 hex from your capital");
  });

  it("drops the figure, never the holder, when the server did not send the numbers", () => {
    const m = { ...world(), cityIncome: undefined, incomeDivisor: undefined };
    expect(rows(m)).toEqual([
      "Aldis — yours · at least 10 hexes east of your capital",
      "Zelenka — yours · at least 90 hexes east of your capital",
      "Threnn — unclaimed · at least 1 hex from your capital",
      "Beloven — Borealis · at least 11 hexes west of your capital"
    ]);
  });

  it("tells two same-named empires apart, like every other empire label does (#662)", () => {
    const m = world();
    const collided: Meta = {
      ...m,
      empires: m.empires.map((e) => (e.id === 2 || e.id === 3 ? { ...e, name: "Rival" } : e)),
      cities: [
        { id: 2, name: "Beloven", hex: 4400, ownerEmpireId: 2, discoveredTick: 6 },
        { id: 5, name: "Corvane", hex: 4500, ownerEmpireId: 3, discoveredTick: 9 }
      ]
    };
    const listed = rows(collided).join("|");
    expect(listed).toContain("Beloven — Rival 1");
    expect(listed).toContain("Corvane — Rival 2");
  });
});

describe("the scoreboard tells same-named empires apart (issue #662)", () => {
  // With three empires called "Opponent", a screen reader heard three identical rows: the colour
  // dot was the only difference and it carries nothing readable. Playtest #659, observation 3.
  function sameNamed(): AppState {
    const base = baseMeta();
    return baseState({
      meta: {
        ...base,
        empires: [
          { id: 1, name: "Aurelia", eliminated: false, capitalHex: 4210, area: 500, color: "#e6194b" },
          { id: 2, name: "Opponent", eliminated: false, capitalHex: 9999, area: 900, color: "#3cb44b" },
          { id: 4, name: "Opponent", eliminated: false, capitalHex: 1234, area: 300, color: "#4363d8" }
        ]
      }
    });
  }

  it("numbers the rows that share a name, so no two read alike", () => {
    const el = document.createElement("div");

    renderPanel(el, sameNamed(), noopCallbacks());

    const labels = [...el.querySelectorAll(".scoreboard-label")].map((n) => n.textContent ?? "");
    expect(labels).toContain("Opponent 1 — 900 hexes");
    expect(labels).toContain("Opponent 2 — 300 hexes");
    expect(new Set(labels).size, `duplicate rows: ${JSON.stringify(labels)}`).toBe(labels.length);
  });

  /**
   * The tab's own header, which was the one surface still reading the raw name (issue #859,
   * playtest #856 obs 5). In a world with two "Opponent"s the header said "Opponent" while the
   * scoreboard a scroll below said "Opponent 9 — 251 hexes (you)" and every tick story said
   * "Opponent 9" — #662's own ruling, unapplied in exactly one place.
   */
  it("numbers the tab's own header too, like the rows below it (issue #859)", () => {
    const el = document.createElement("div");
    const me = sameNamed();
    // Make MY empire one of the pair, which is the case the header is about.
    const meta = me.meta!;
    const state = baseState({
      meta: { ...meta, empires: meta.empires.map((e) => (e.id === 1 ? { ...e, name: "Opponent" } : e)) }
    });

    renderPanel(el, state, noopCallbacks());

    expect(el.querySelector(".empire-name")?.textContent).toBe("Opponent 1");
  });

  it("leaves the header unnumbered when the name is the player's alone", () => {
    const el = document.createElement("div");

    renderPanel(el, sameNamed(), noopCallbacks());

    expect(el.querySelector(".empire-name")?.textContent).toBe("Aurelia");
  });

  it("leaves a unique name unnumbered", () => {
    const el = document.createElement("div");

    renderPanel(el, sameNamed(), noopCallbacks());

    const labels = [...el.querySelectorAll(".scoreboard-label")].map((n) => n.textContent ?? "");
    // Aurelia is empire 1, which is me in this fixture, so the row also carries #773's own-row
    // marker. What this test pins is the absence of a disambiguating NUMBER on a unique name.
    expect(labels).toContain("Aurelia — 500 hexes (you)");
    expect(labels.some((l) => /^Aurelia \d/.test(l))).toBe(false);
  });

  // The dot is decoration once the text is unambiguous: a screen reader reading "colour swatch"
  // beside a name it already heard is noise, and colour is not information it can use. Hidden
  // rather than labelled, which is the accessible answer to a duplicate of the text beside it.
  it("hides the colour dot from assistive tech instead of labelling it", () => {
    const el = document.createElement("div");

    renderPanel(el, sameNamed(), noopCallbacks());

    const dots = [...el.querySelectorAll(".color-dot")];
    expect(dots.length).toBeGreaterThan(0);
    for (const dot of dots) expect(dot.getAttribute("aria-hidden")).toBe("true");
  });
});

describe("a besieging army in a battle keeps its ETA (issue #661)", () => {
  // The case #629/#630/#559 were built for, and the one where the ETA never rendered: a capital
  // anyone bothered to defend produces a battle every tick, and the battle branch returned before
  // the siege branch could run. So the estimate appeared only on an UNDEFENDED capital — the case
  // where it matters least. Playtest #659 measured the cost: a row reading only
  // "in battle (−6 last tick)" while the suppressed number said "falls in ~30 ticks", against an
  // army that would die in 3. That one number is the whole decision.
  const CAPITAL = 2 * 200 + 10; // col 10, row 2 — inside the loaded chunk (0,0)

  /** My army 7 standing on Borealis's capital, with an enemy army beside it and a battle event. */
  function besieging(): AppState {
    const base = baseMeta();
    const meta: Meta = {
      ...base,
      empires: base.empires.map((e) => (e.id === 2 ? { ...e, capitalHex: CAPITAL } : e)),
      me: {
        ...base.me!,
        armies: [{ id: 7, hex: CAPITAL, strength: 17, path: [] }, ...base.me!.armies.slice(1)]
      },
      forces: [
        { empireId: 1, armies: [{ id: 7, hex: CAPITAL, strength: 17 }], garrisons: [] },
        { empireId: 2, armies: [{ id: 30, hex: CAPITAL + 1, strength: 40 }], garrisons: [] }
      ]
    };
    const lastReport: TickEvent = {
      type: "tick_completed",
      tick: 12,
      changedChunks: [],
      perEmpire: {
        "1": {
          income: 0, upkeep: 0, hexesGained: 0, hexesLost: 0, notes: [],
          events: [{
            type: "battle", kind: "army", forceId: 7, lossTaken: 6, strengthAfter: 17,
            opponents: [{ empireId: 2, kind: "army", forceId: 30, lossInflicted: 4, strengthAfter: 36 }]
          }]
        }
      }
    };
    // The capital hex still belongs to Borealis — that IS the siege. plainsChunk paints every hex
    // as mine, and foreignCapitalAt reads an already-flipped hex as "no siege left to describe".
    const chunk = plainsChunk();
    chunk.owner[2 * CHUNK_SIZE + 10] = 2;
    chunk.control[2 * CHUNK_SIZE + 10] = 255;
    return baseState({ meta, lastReport, chunks: new Map([[0, chunk]]) });
  }

  it("says both: the battle it is in and the capital it is taking", () => {
    const el = document.createElement("div");

    renderPanel(el, besieging(), noopCallbacks());

    const row = [...el.querySelectorAll(".army-row")].map((r) => r.textContent ?? "")[0];
    expect(row, `row=${row}`).toContain("in battle (\u22126 last tick)");
    expect(row).toContain("besieging Borealis's capital");
    expect(row).toMatch(/falls to your \d+ str in ~\d+ ticks?/);
  });

  // The battle stays first: it is the more urgent fact about the same hex, and #179's rule that a
  // force which took losses never reads as anything softer still holds.
  it("leads with the battle, not the siege", () => {
    const el = document.createElement("div");

    renderPanel(el, besieging(), noopCallbacks());

    const row = [...el.querySelectorAll(".army-row")].map((r) => r.textContent ?? "")[0];
    expect(row.indexOf("in battle")).toBeLessThan(row.indexOf("besieging"));
  });

  it("an army in a battle somewhere ordinary still says only that", () => {
    const el = document.createElement("div");
    const s = besieging();
    // Same battle, still in contact, but the army is not on anyone's capital — the enemy moves
    // with it, or `stillEngagedAt` would report the past tense and the test would pass for the
    // wrong reason.
    s.meta!.me!.armies[0] = { ...s.meta!.me!.armies[0], hex: CAPITAL + 5 };
    s.meta!.forces[0].armies[0] = { ...s.meta!.forces[0].armies[0], hex: CAPITAL + 5 };
    s.meta!.forces[1].armies[0] = { ...s.meta!.forces[1].armies[0], hex: CAPITAL + 6 };

    renderPanel(el, s, noopCallbacks());

    const row = [...el.querySelectorAll(".army-row")].map((r) => r.textContent ?? "")[0];
    expect(row).toContain("in battle");
    expect(row).not.toContain("besieging");
  });
});

/**
 * Any tick in the Log can be read as prose, not just whichever one was newest when the app opened
 * (issue #684, playtest #682).
 *
 * The Log has held 200 complete reports since #577 and this module has imported `tickStory` since
 * #176 — and ran it on exactly one of them. Every other row reduced to
 * "Tick 3271: +42 / −227 hexes, income 38, upkeep 11", including the tick that cost the reporter
 * 227 hexes, the largest event of their session. Production ticks every 180 minutes, so a player
 * who sleeps misses several by design and could never read any of them: which tick you get the
 * story of was an accident of when you happened to open the app.
 */
describe("opening a past tick in the Log (issue #684)", () => {
  const battle = {
    type: "battle",
    kind: "army",
    forceId: 7,
    lossTaken: 9,
    strengthAfter: 91,
    opponents: [{ empireId: 2, kind: "army", forceId: 50, lossInflicted: 14, strengthAfter: 36 }]
  };
  const past: TickEvent = {
    type: "tick_completed",
    tick: 11,
    changedChunks: [],
    perEmpire: { "1": { income: 38, upkeep: 11, hexesGained: 42, hexesLost: 227, notes: [], events: [battle] } }
  };
  const newest: TickEvent = {
    type: "tick_completed",
    tick: 12,
    changedChunks: [],
    perEmpire: {
      "1": {
        income: 15, upkeep: 5, hexesGained: 1, hexesLost: 0, notes: [],
        events: [{ type: "economy", income: 15, upkeep: 5, treasuryAfter: 900 }]
      }
    }
  };

  /** The Log as a returning player finds it: an older tick they missed, under the newest one. */
  function logged(): ReportLog {
    const log = new ReportLog();
    log.push(past);
    log.push(newest);
    return log;
  }

  /** The row for `tick`, and the toggle inside it (null when the row is not expandable). */
  function row(el: HTMLElement, tick: number): { li: HTMLLIElement; toggle: HTMLButtonElement | null } {
    const li = [...el.querySelectorAll<HTMLLIElement>(".report-entry")]
      // `Tick 11:` or `Tick 11 (3h ago):` — the row dates its tick since #719, so the finder
      // matches the number and not what follows it.
      .find((x) => new RegExp(`^Tick ${tick}\\b`).test((x.textContent ?? "").trim()))!;
    expect(li, `no row for tick ${tick}`).toBeDefined();
    return { li, toggle: li.querySelector<HTMLButtonElement>(".report-entry-toggle") };
  }

  it("turns a bare hex-and-economy row into the tick's own story", () => {
    const el = document.createElement("div");
    const expanded = new Set<number>();
    renderReport(el, logged(), baseState({ lastReport: newest }), expanded);

    // The defect, first: the row is arithmetic and nothing else, even though the events are here.
    expect(row(el, 11).li.querySelector(".tick-story")).toBeNull();
    expect(row(el, 11).li.textContent).toContain("−227 hexes");

    row(el, 11).toggle!.click();

    const story = row(el, 11).li.querySelector(".tick-story");
    expect(story, "clicking the row rendered no story").not.toBeNull();
    expect([...story!.querySelectorAll("p")].map((p) => p.textContent)[0]).toBe("Tick 11.");
    expect(story!.textContent).toContain("fought");
  });

  it("tells it as the tick it was, not as the tick it would be if it happened now", () => {
    // The wiring #684's own body warns about, and the one a test on tickStory alone cannot see:
    // hand the past tick to the story WITHOUT the historical flag and every assertion in the test
    // above still passes, while the prose names forces by their position in today's roster. Army 7
    // is "Army 1" today; it was not necessarily called that at tick 11, and after the next
    // casualty renumbers the survivors it will not be called that tomorrow either.
    const el = document.createElement("div");
    renderReport(el, logged(), baseState({ lastReport: newest }), new Set([11]));

    const story = row(el, 11).li.querySelector(".tick-story")!.textContent!;
    expect(story).toContain("Your Army #7 fought");
    expect(story).not.toContain("Your Army 1 ");
  });

  it("closes again on a second activation, and says which it is while shut", () => {
    const el = document.createElement("div");
    const expanded = new Set<number>();
    renderReport(el, logged(), baseState({ lastReport: newest }), expanded);

    expect(row(el, 11).toggle!.getAttribute("aria-expanded")).toBe("false");
    row(el, 11).toggle!.click();
    expect(row(el, 11).toggle!.getAttribute("aria-expanded")).toBe("true");
    row(el, 11).toggle!.click();
    expect(row(el, 11).toggle!.getAttribute("aria-expanded")).toBe("false");
    expect(row(el, 11).li.querySelector(".tick-story")).toBeNull();
  });

  it("is a button, so it opens from the keyboard as well as the pointer", () => {
    // The Log is one of three drawer tabs and every other control in the drawer is reachable by
    // tab key; a click handler on the <li> would have made this the only one that is not.
    const el = document.createElement("div");
    renderReport(el, logged(), baseState({ lastReport: newest }), new Set());

    const toggle = row(el, 11).toggle!;
    expect(toggle.tagName).toBe("BUTTON");
    expect(toggle.textContent).toContain("Tick 11");
  });

  it("stays open across a re-render, which the drawer does on every store change", () => {
    // renderTab runs from renderUi, and renderUi runs on every store.subscribe fire — a chunk
    // arriving, an order queued, the next tick landing. Expansion state kept in the DOM would be
    // wiped by the innerHTML clear at the top of renderReport, closing what the player is reading
    // under them.
    const el = document.createElement("div");
    const expanded = new Set<number>();
    renderReport(el, logged(), baseState({ lastReport: newest }), expanded);
    row(el, 11).toggle!.click();

    renderReport(el, logged(), baseState({ lastReport: newest }), expanded);

    expect(row(el, 11).li.querySelector(".tick-story")).not.toBeNull();
    expect(row(el, 11).toggle!.getAttribute("aria-expanded")).toBe("true");
  });

  it("leaves the tick the pane already narrates as a plain row", () => {
    // The newest tick's story leads the Log above the list. A toggle on its row would open a
    // second copy of the same paragraphs a few centimetres below the first.
    const el = document.createElement("div");
    renderReport(el, logged(), baseState({ lastReport: newest }), new Set());

    expect(row(el, 12).toggle).toBeNull();
    expect(row(el, 11).toggle).not.toBeNull();
  });

  it("keeps the notable mark on the row, where a 200-row scan can still find it", () => {
    // #583's mark is what makes the war-ending tick findable in the first place; wrapping the row
    // text in a button must not move it out of the row's own text.
    const el = document.createElement("div");
    const withKill: TickEvent = {
      ...past,
      perEmpire: {
        "1": {
          income: 38, upkeep: 11, hexesGained: 42, hexesLost: 227, notes: [],
          events: [battle, { type: "force_destroyed", empireId: 2, kind: "army", forceId: 50, hex: 605, byEmpireIds: [1] }]
        }
      }
    };
    const log = new ReportLog();
    log.push(withKill);
    log.push(newest);

    renderReport(el, log, baseState({ lastReport: newest }), new Set());

    const { li } = row(el, 11);
    expect(li.classList.contains("report-entry-notable")).toBe(true);
    expect(li.textContent).toContain("a force was destroyed");
  });
});

/**
 * The Log row for the tick a city changed hands (issue #693).
 *
 * #583's mark is what makes a war-turning tick findable in a 200-row scroll, and the repro is
 * exactly that scan coming up empty: the tick a city was taken read
 * `Tick 3285: +133 / −16 hexes, income 52, upkeep 8`, unmarked and indistinguishable from any
 * other good tick.
 */
describe("notableMark on a city changing hands (issue #693)", () => {
  const withEvents = (events: unknown[]): TickEvent => ({
    type: "tick_completed",
    tick: 3285,
    changedChunks: [],
    perEmpire: { "1": { income: 52, upkeep: 8, hexesGained: 133, hexesLost: 16, notes: [], events } }
  });
  const capture = (toEmpireId: number, fromEmpireId: number) => ({
    type: "city_captured", cityId: 1, name: "Karsk", hex: 605, toEmpireId, fromEmpireId
  });

  it("marks the row when you took one", () => {
    expect(notableMark(withEvents([capture(1, 2)]), 1)).toBe("a city changed hands");
  });

  it("marks the row when you lost one", () => {
    expect(notableMark(withEvents([capture(2, 1)]), 1)).toBe("a city changed hands");
  });

  it("leaves a capture between two other empires unmarked", () => {
    // The event is global news and the story tells every one of them — but the MARK exists to make
    // a 200-row scan land on the ticks that turned this player's war. Marking every row on which
    // any empire anywhere swapped a city is how a mark stops meaning anything (#583's own rule).
    expect(notableMark(withEvents([capture(2, 3)]), 1)).toBeNull();
  });

  it("still yields to an elimination, which is the bigger news on the same tick", () => {
    expect(notableMark(withEvents([capture(1, 2), { type: "empire_eliminated", empireId: 2 }]), 1))
      .toBe("an empire was eliminated");
  });

  it("outranks a battle, which is the more ordinary event of the two", () => {
    expect(notableMark(withEvents([{ type: "battle", kind: "army", forceId: 7 }, capture(1, 2)]), 1))
      .toBe("a city changed hands");
  });

  it("is the word a text search for a city would use, and reaches the rendered row", () => {
    // #583's repro was a text search across all 200 rows that found nothing, so the mark has to be
    // in the row's own text and not only in a class.
    const el = document.createElement("div");
    const log = new ReportLog();
    log.push(withEvents([capture(1, 2)]));

    renderReport(el, log, baseState(), new Set());

    const row = el.querySelector(".report-entry")!;
    expect(row.textContent).toContain("a city changed hands");
    expect(row.classList.contains("report-entry-notable")).toBe(true);
  });
});

/**
 * Dating a tick number (issue #719, playtest #718).
 *
 * The Log lists up to 200 ticks addressed only by number, and since #684 made it the only surviving
 * record of a tick nobody watched live, it IS the history — indexed by a number a player has no way
 * to date. At production's 180-minute tick the window spans about 25 days.
 *
 * Nothing new is fetched for it: `meta.nextTickAt` says when the next tick fires and
 * `meta.tickMinutes` how far apart they are, so tick N fired `(current − N + 1)` intervals before
 * that — exact, rather than the "(current − N) × tickMinutes" approximation, which dates the
 * newest tick as though it had only just landed however long ago it actually did.
 */
describe("the Log dates its ticks (issue #719)", () => {
  // baseMeta: tick 12, tickMinutes 180, nextTickAt 2026-08-18T21:00:00Z. So tick 12 fired at 18:00,
  // tick 11 at 15:00, tick 8 at 06:00, tick 4 on the 17th at 06:00.
  const at = (iso: string): Date => new Date(iso);

  const rowFor = (tick: number, now: Date, meta = baseMeta()): string => {
    const el = document.createElement("div");
    const log = new ReportLog();
    log.push({
      type: "tick_completed",
      tick,
      changedChunks: [],
      perEmpire: { "1": { income: 15, upkeep: 5, hexesGained: 1, hexesLost: 0, notes: [] } }
    });
    renderReport(el, log, baseState({ meta }), new Set(), now);
    return (el.querySelector(".report-entry")?.textContent ?? "").trim();
  };

  it("says how long ago the newest tick fired, not that it just did", () => {
    // 18:00 + two hours: the tick landed, then time passed. The approximation the issue offers
    // would call this "just now" for the whole three-hour interval.
    expect(rowFor(12, at("2026-08-18T20:00:00Z"))).toContain("2h ago");
  });

  it("counts in minutes inside the first hour", () => {
    expect(rowFor(12, at("2026-08-18T18:25:00Z"))).toContain("25m ago");
  });

  it("counts in hours up to a day", () => {
    // Tick 8 fired at 06:00; at 20:00 that is fourteen hours.
    expect(rowFor(8, at("2026-08-18T20:00:00Z"))).toContain("14h ago");
  });

  it("counts in days beyond that, which is where a 200-row window lives", () => {
    // Tick 4 fired on the 17th at 06:00; at 20:00 on the 18th that is a day and a half.
    expect(rowFor(4, at("2026-08-18T20:00:00Z"))).toContain("1d ago");
  });

  it("says 'just now' only when the tick has actually just landed", () => {
    expect(rowFor(12, at("2026-08-18T18:00:30Z"))).toContain("just now");
  });

  it("keeps the tick number, which is what the story and the server both speak", () => {
    // The number is the identity — the expanded story says "Tick 12." and reports are stored under
    // it. The time is an anchor beside it, never a replacement.
    const row = rowFor(8, at("2026-08-18T20:00:00Z"));
    expect(row).toMatch(/^Tick 8 \(14h ago\):/);
    expect(row).toContain("income 15");
  });

  it("says nothing about time when the server sent no cadence", () => {
    // A client newer than its server must say less, never guess — the #689/#636 rule. Without
    // tickMinutes there is no interval to count in, so the row reads exactly as it did before.
    const meta = { ...baseMeta(), tickMinutes: undefined } as unknown as Meta;
    const row = rowFor(8, at("2026-08-18T20:00:00Z"), meta);
    expect(row).toMatch(/^Tick 8:/);
    expect(row).not.toMatch(/ago/);
  });

  it("does not date a tick from the future, which a clock skew could produce", () => {
    // A device whose clock is behind the server's would otherwise render "-2h ago".
    const row = rowFor(12, at("2026-08-18T12:00:00Z"));
    expect(row).not.toMatch(/-/);
    expect(row).toContain("just now");
  });
});

describe("a spawn's checkpoint reaches the Log without replacing a tick (#935, #939 review)", () => {
  // The four surfaces the review named: the ledger, the force rows' battles, the story's all-clear
  // and the order queue. The store half is pinned in store.test.ts; this is the Log and the story,
  // driven the way main.ts's onTick drives them (log.push, then store.applyTick).
  const battle = {
    type: "battle", kind: "army", forceId: 7, lossTaken: 9, strengthAfter: 91,
    opponents: [{ empireId: 2, kind: "garrison", forceId: 20, lossInflicted: 14, strengthAfter: 36 }]
  };
  const at = (tick: number): TickEvent => ({
    type: "tick_completed",
    tick,
    changedChunks: [],
    perEmpire: { "1": { income: 15, upkeep: 5, hexesGained: 0, hexesLost: 0, notes: [], events: [battle] } }
  });
  const checkpoint = (tick: number): TickEvent => ({
    type: "tick_completed",
    tick,
    changedChunks: [],
    checkpoint: true,
    perEmpire: { "1": { income: 0, upkeep: 0, hexesGained: 0, hexesLost: 0, notes: [], events: [{ type: "empire_created", empireId: 2 }] } }
  });
  const lines = (el: HTMLElement): string[] =>
    [...el.querySelectorAll(".tick-story > .tick-story-line")].map((p) => p.textContent ?? "");

  function live(store: Store, log: ReportLog, e: TickEvent): void {
    log.push(e);
    store.applyTick(e);
  }

  it("adds the birth to the story and changes nothing else it said", () => {
    const store = new Store();
    store.setMeta(baseMeta({ tick: 19 }));
    const log = new ReportLog();
    live(store, log, at(20));
    live(store, log, at(21));
    const el = document.createElement("div");
    renderReport(el, log, store.state, new Set());
    const before = lines(el);

    live(store, log, checkpoint(22));
    renderReport(el, log, store.state, new Set());
    const after = lines(el);

    expect(after).toContain("Borealis has taken the field.");
    // Every sentence the real tick told is still told — no false "The area lies open", no lost
    // battle — and the birth is the only new one.
    expect(after.filter((l) => !before.includes(l))).toEqual(["Borealis has taken the field."]);
    for (const l of before) expect(after).toContain(l);
  });

  it("folds into the Log's newest row instead of adding a row of zeros", () => {
    const store = new Store();
    store.setMeta(baseMeta({ tick: 20 }));
    const log = new ReportLog();
    live(store, log, at(21));

    live(store, log, checkpoint(22));
    const el = document.createElement("div");
    renderReport(el, log, store.state, new Set());

    const rows = [...el.querySelectorAll(".report-entry")].map((li) => li.textContent ?? "");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toContain("Tick 21");
    expect(rows[0]).toContain("income 15, upkeep 5");
    expect(rows[0]).not.toContain("income 0");
  });

  it("folds a checkpoint in a seeded history into the tick before it, story included", () => {
    const store = new Store();
    store.setMeta(baseMeta({ tick: 22 }));
    const log = new ReportLog();

    seedReportHistoryInto(store, log, [checkpoint(22), at(21), at(20)]);
    const el = document.createElement("div");
    renderReport(el, log, store.state, new Set());

    const rows = [...el.querySelectorAll(".report-entry")].map((li) => li.textContent ?? "");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toContain("Tick 21");
    expect(rows[0]).toContain("income 15, upkeep 5");
    expect(store.state.lastReport?.tick).toBe(21);
    expect(lines(el)).toContain("Borealis has taken the field.");
  });

  it("does the same on a reconnect's history refresh", () => {
    const store = new Store();
    store.setMeta(baseMeta({ tick: 22 }));
    const log = new ReportLog();

    refreshReportHistory(store, log, [checkpoint(22), at(21)]);

    expect(log.entries().map((e) => e.tick)).toEqual([21]);
    expect(store.state.lastReport?.perEmpire["1"]).toMatchObject({ income: 15 });
  });

  // An admin rename between a spawn and the next tick stores the newest row again verbatim (#255's
  // carry-forward) — a second copy of the checkpoint at the same tick. Told once, not twice.
  it("tells a checkpoint the history holds twice (an admin rename's copy) once", () => {
    const store = new Store();
    store.setMeta(baseMeta({ tick: 23 }));
    const log = new ReportLog();

    seedReportHistoryInto(store, log, [checkpoint(22), checkpoint(22), at(21)]);
    const el = document.createElement("div");
    renderReport(el, log, store.state, new Set());

    const events = (store.state.lastReport?.perEmpire["1"] as { events: unknown[] }).events;
    expect(events.filter((e) => (e as { type: string }).type === "empire_created")).toHaveLength(1);
    expect(lines(el).filter((l) => l === "Borealis has taken the field.")).toHaveLength(1);
  });

  /**
   * After a regenerate or restart, the replaced world's war sat directly under the reset in the
   * Log, told as this empire's recent past, and the reset itself read as a missing tick (issue
   * #951). The server now marks the row (`reset`) and stops history there; the Log draws the mark
   * as a divider that says what happened, and nothing treats it as a tick that ran.
   */
  describe("a world reset is a divider, not a tick (issue #951)", () => {
    const reset = (tick: number, kind: "regenerate" | "restart"): TickEvent =>
      ({ type: "tick_completed", tick, changedChunks: [], perEmpire: {}, reset: kind }) as TickEvent;
    const rows = (el: HTMLElement): HTMLElement[] => [...el.querySelectorAll<HTMLElement>(".report-entry")];

    it("draws a regenerate as a divider that says what happened", () => {
      const store = new Store();
      store.setMeta(baseMeta({ tick: 22 }));
      const log = new ReportLog();
      seedReportHistoryInto(store, log, [reset(22, "regenerate")]);
      const el = document.createElement("div");
      renderReport(el, log, store.state, new Set());

      const divider = el.querySelector(".report-reset");
      expect(divider?.textContent).toBe(resetSentence("regenerate"));
      expect(divider?.textContent).toContain("new map");
      // A divider, not a row to open: there is no tick in it to narrate.
      expect(divider?.querySelector("button")).toBeNull();
    });

    it("draws a restart in its own words", () => {
      const store = new Store();
      store.setMeta(baseMeta({ tick: 22 }));
      const log = new ReportLog();
      seedReportHistoryInto(store, log, [reset(22, "restart")]);
      const el = document.createElement("div");
      renderReport(el, log, store.state, new Set());

      expect(el.querySelector(".report-reset")?.textContent).toBe(resetSentence("restart"));
      expect(resetSentence("restart")).toContain("same map");
    });

    it("tells no story of the reset row as though a tick ran", () => {
      const store = new Store();
      store.setMeta(baseMeta({ tick: 22 }));
      const log = new ReportLog();
      seedReportHistoryInto(store, log, [reset(22, "regenerate")]);
      const el = document.createElement("div");
      renderReport(el, log, store.state, new Set());

      expect(el.querySelector(".tick-story")).toBeNull();
      expect(el.querySelector(".report-empty")).toBeNull();
    });

    it("keeps the divider when the next tick lands above it, and tells that tick normally", () => {
      const store = new Store();
      store.setMeta(baseMeta({ tick: 21 }));
      const log = new ReportLog();
      seedReportHistoryInto(store, log, [reset(22, "regenerate")]);
      live(store, log, at(23));
      const el = document.createElement("div");
      renderReport(el, log, store.state, new Set());

      expect(rows(el)[0].textContent).toContain("Tick 23");
      expect(rows(el)[1].classList.contains("report-reset")).toBe(true);
      expect(el.querySelector(".tick-story")).not.toBeNull();
    });

    it("never folds a checkpoint into the reset row — seeded or live", () => {
      // #939's fold adds a birth to the newest REAL tick; a reset is not one, and folding into it
      // would hide the divider under a row of zeros.
      const seeded = new ReportLog();
      const s1 = new Store();
      s1.setMeta(baseMeta({ tick: 23 }));
      seedReportHistoryInto(s1, seeded, [checkpoint(23), reset(22, "regenerate")]);
      expect(seeded.entries().map((e) => e.tick)).toEqual([23, 22]);
      expect(seeded.entries()[1].reset).toBe("regenerate");

      const liveLog = new ReportLog();
      const s2 = new Store();
      s2.setMeta(baseMeta({ tick: 21 }));
      seedReportHistoryInto(s2, liveLog, [reset(22, "regenerate")]);
      live(s2, liveLog, checkpoint(23));
      expect(liveLog.entries().map((e) => e.tick)).toEqual([23, 22]);
      expect(liveLog.entries()[1].reset).toBe("regenerate");
      expect(s2.state.lastReport?.reset).toBeUndefined();
    });

    it("still folds a checkpoint into the real tick after a reset", () => {
      const store = new Store();
      store.setMeta(baseMeta({ tick: 24 }));
      const log = new ReportLog();
      seedReportHistoryInto(store, log, [checkpoint(24), at(23), reset(22, "restart")]);
      expect(log.entries().map((e) => e.tick)).toEqual([23, 22]);
      expect(store.state.lastReport?.tick).toBe(23);
    });
  });
});
