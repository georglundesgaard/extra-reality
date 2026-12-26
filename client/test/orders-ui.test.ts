// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { CHUNK_SIZE, decodeChunk } from "../src/chunk";
import type { Chunk } from "../src/chunk";
import type { Meta, OrderDto } from "../src/net";
import type { AppState } from "../src/store";
import { Store } from "../src/store";
import { ownerAt } from "../src/orders";
import type { OrdersCallbacks } from "../src/ui/orders";
import {
  capitalSiegePhrase,
  empireLabel,
  heldForeignCapitals,
  heldCapitalPhrase,
  ownCapitalSiege,
  ownSiegePhrase,
  describeOrder,
  foreignCapitalAt,
  cityAt,
  whatHoldsHex,
  planThreat,
  foreignForceAt,
  forceLabel,
  renderOrdersSection,
  ticksToFall
} from "../src/ui/orders";

/** Chunk (0,0), plains everywhere, so terrainAt resolves and walkTicks can produce an ETA. */
function plainsChunk(): Chunk {
  const buf = new ArrayBuffer(12 + CHUNK_SIZE * CHUNK_SIZE * 3);
  const dv = new DataView(buf);
  dv.setInt32(0, 0);
  dv.setInt32(4, 0);
  dv.setInt32(8, 0);
  const bytes = new Uint8Array(buf);
  for (let i = 0; i < CHUNK_SIZE * CHUNK_SIZE; i++) {
    bytes[12 + i * 3] = 1; // plains, cost 1
    bytes[12 + i * 3 + 1] = 1;
  }
  return decodeChunk(buf);
}

/** Two armies (ids 3 and 9 -> "Army 1"/"Army 2" by id-sort) and two garrisons (4, 8). */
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
    armyMovePointsPerTick: 3,
    supplyFreeRadius: 40,
    decayPerTick: 3,
    armyCostPerStrength: 10,
    garrisonCostPerStrength: 8,
    empires: [{ id: 1, name: "A", eliminated: false, capitalHex: 500, area: 100, color: "#e6194b" }],
    me: {
      empireId: 1,
      treasury: 5000,
      armies: [
        { id: 9, hex: 300, strength: 100, path: [] },
        { id: 3, hex: 100, strength: 80, path: [] }
      ],
      garrisons: [
        { id: 8, hex: 400, strength: 40 },
        { id: 4, hex: 200, strength: 50 }
      ]
    },
    forces: [{ empireId: 1, armies: [], garrisons: [] }],
    ...overrides
  };
}

function state(overrides: Partial<AppState> = {}): AppState {
  return {
    meta: baseMeta(),
    chunks: new Map([[0, plainsChunk()]]),
    selection: null,
    pendingOrders: [],
    submittedOrders: [],
    lastReport: null,
    ...overrides
  };
}

function noopCallbacks(overrides: Partial<OrdersCallbacks> = {}): OrdersCallbacks {
  return { onCancelOrder: () => {}, onOrderTap: () => {}, ...overrides };
}

describe("forceLabel", () => {
  it("numbers by id-sort so the label matches the panel's rows", () => {
    const armies = [{ id: 3 }, { id: 9 }];
    expect(forceLabel("army", armies, 3)).toBe("Army 1");
    expect(forceLabel("army", armies, 9)).toBe("Army 2");
  });

  it("falls back to the raw id when the force is gone, rather than mislabelling", () => {
    expect(forceLabel("army", [{ id: 3 }], 99)).toBe("Army #99");
  });
});

describe("describeOrder", () => {
  const s = state();

  it("describes a move with hexes and an ETA", () => {
    // budget 3, plains cost 1: 5 hexes -> 2 ticks.
    const o: OrderDto = { type: "move", armyId: 9, path: [1, 2, 3, 4, 5] };
    expect(describeOrder(o, s)).toBe("Move Army 2 — 5 hexes · ~2 ticks");
  });

  it("falls back to bare hexes when the terrain under the path is unknown", () => {
    const noChunks = state({ chunks: new Map() });
    const o: OrderDto = { type: "move", armyId: 9, path: [1, 2, 3, 4, 5] };
    expect(describeOrder(o, noChunks)).toBe("Move Army 2 — 5 hexes");
  });

  /**
   * A queued garrison order says where it will be built (issue #912, playtest #911 obs 1).
   *
   * The strength is fixed at 50 and the player never chose it; the hex is the one thing they DID
   * choose, and it sat unused in `o.hex`. Every other order names its subject. Two garrison orders
   * therefore read identically — and the ✕ inherits the description verbatim as its accessible
   * name, so a keyboard or screen-reader player had no way to tell which one it removes.
   */
  describe("a garrison order names its hex (issue #912)", () => {
    it("places it the way the garrison row it will become does", () => {
      // Same helper as the Forces list's garrison rows (#904) and the Cities list: one fact, one
      // wording (#537).
      expect(describeOrder({ type: "garrison", hex: 7, strength: 50 }, s)).toContain("of your capital");
    });

    it("makes two orders on different hexes tell each other apart", () => {
      const a = describeOrder({ type: "garrison", hex: 7, strength: 50 }, s);
      const b = describeOrder({ type: "garrison", hex: 4000, strength: 50 }, s);
      expect(a).not.toBe(b);
    });

    it("says 'at your capital' for one built on it, not a bearing of nothing", () => {
      expect(describeOrder({ type: "garrison", hex: 500, strength: 50 }, s)).toBe(
        "Build garrison — 50 str — at your capital"
      );
    });

    it("names the city the garrison will stand on (issue #915)", () => {
      const onCity = state({
        meta: baseMeta({ cities: [{ id: 1, name: "Tubrytraus", hex: 7, ownerEmpireId: 1, discoveredTick: 2 }] })
      });
      expect(describeOrder({ type: "garrison", hex: 7, strength: 50 }, onCity)).toBe(
        "Build garrison — 50 str — at Tubrytraus"
      );
    });

    it("keeps the bare line when there is no capital to measure from", () => {
      // An eliminated empire's queue still describes its orders; an invented distance would be
      // worse than the silence, which is every other place-carrying row's rule.
      const noCapital = state({ meta: baseMeta({ empires: [] }) });
      expect(describeOrder({ type: "garrison", hex: 7, strength: 50 }, noCapital)).toBe("Build garrison — 50 str");
    });

    it("reaches the ✕ that removes it, which is the half a screen reader hears", () => {
      const el = document.createElement("div");
      const orders: OrderDto[] = [
        { type: "garrison", hex: 7, strength: 50 },
        { type: "garrison", hex: 4000, strength: 50 }
      ];
      renderOrdersSection(el, state({ submittedOrders: orders }), noopCallbacks());
      const labels = [...el.querySelectorAll(".order-cancel")].map((b) => b.getAttribute("aria-label") ?? "");

      expect(labels).toHaveLength(2);
      expect(labels[0]).not.toBe(labels[1]);
      for (const label of labels) expect(label).toContain("capital");
    });
  });

  it("describes garrison, recruit and both disbands", () => {
    expect(describeOrder({ type: "garrison", hex: 7, strength: 50 }, s)).toContain("Build garrison — 50 str");
    expect(describeOrder({ type: "recruit", strength: 100 }, s)).toBe("Recruit — 100 str");
    expect(describeOrder({ type: "disband_army", armyId: 3 }, s)).toBe("Disband Army 1");
    expect(describeOrder({ type: "disband_garrison", garrisonId: 4 }, s)).toBe("Disband Garrison 1");
  });
});

describe("renderOrdersSection", () => {
  it("renders one row per pending and submitted order, with a state chip each", () => {
    const pending: OrderDto = { type: "recruit", strength: 100 };
    const submitted: OrderDto = { type: "garrison", hex: 7, strength: 50 };
    const el = document.createElement("div");
    renderOrdersSection(el, state({ pendingOrders: [pending], submittedOrders: [submitted] }), noopCallbacks());

    const rows = el.querySelectorAll<HTMLElement>(".order-row");
    expect(rows.length).toBe(2);
    expect(rows[0].textContent).toContain("Recruit — 100 str");
    expect(rows[0].querySelector(".order-state")!.textContent).toBe("sending…");
    expect(rows[1].textContent).toContain("Build garrison — 50 str");
    // "queued", not "locked in" (issue #196): the badge and the ✕ beside it must agree — a
    // submitted order can be withdrawn right up to the tick, and this row carries both.
    expect(rows[1].querySelector(".order-state")!.textContent).toBe("queued");
    expect(rows[1].querySelector(".order-cancel")).not.toBeNull();
  });

  it("totals what the queue costs and what the treasury will be left at", () => {
    // #186's second half: the playtester could see neither, and derived both by subtracting
    // treasuries across a tick. 100 str × 10 plus 50 str × 8, against a treasury of 5,000.
    const el = document.createElement("div");
    renderOrdersSection(
      el,
      state({ pendingOrders: [{ type: "recruit", strength: 100 }], submittedOrders: [{ type: "garrison", hex: 7, strength: 50 }] }),
      noopCallbacks()
    );

    const total = el.querySelector(".orders-total")!.textContent;
    expect(total).toContain("1,400");
    expect(total).toContain("3,600");
  });

  /**
   * A send that gave up says so on the row (issue #851, playtest #850 obs 2).
   *
   * #847 made a stalled request give up and light the toolbar's Retry, but the row's state came
   * from which array the order sat in, and a failed send deliberately leaves it in `pendingOrders`
   * so Retry can resend it. So the row went on promising delivery — "sending…" — while the only
   * signal that anything was wrong was a button quietly enabling itself in the toolbar.
   */
  describe("a row whose send failed (issue #851)", () => {
    const rowState = (sendState?: "idle" | "sending" | "failed"): string[] => {
      const el = document.createElement("div");
      renderOrdersSection(
        el,
        state({ pendingOrders: [{ type: "recruit", strength: 100 }], submittedOrders: [{ type: "garrison", hex: 7, strength: 50 }] }),
        noopCallbacks(),
        sendState
      );
      return [...el.querySelectorAll(".order-state")].map((n) => (n.textContent ?? "").trim());
    };

    it("says not sent, in the toolbar's own words", () => {
      // The toolbar's banner reads "Not sent —"; one fact told one way (#537).
      expect(rowState("failed")[0]).toBe("not sent");
    });

    it("leaves an order the server already has alone", () => {
      // Only the unsent half failed: a submitted order is on the server and is still queued for
      // the tick, whatever happened to the send after it.
      expect(rowState("failed")[1]).toBe("queued");
    });

    it("still says sending… while a send is in flight, and with no state at all", () => {
      expect(rowState("sending")[0]).toBe("sending…");
      expect(rowState("idle")[0]).toBe("sending…");
      expect(rowState()[0]).toBe("sending…");
    });
  });

  it("omits the total when nothing queued costs anything", () => {
    // A queue of moves and disbands has no price; "Total: 0" would be noise dressed as news.
    const el = document.createElement("div");
    renderOrdersSection(
      el,
      state({ pendingOrders: [{ type: "move", armyId: 1, path: [1, 2] }, { type: "disband_army", armyId: 1 }] }),
      noopCallbacks()
    );

    expect(el.querySelector(".order-row")).not.toBeNull();
    expect(el.querySelector(".orders-total")).toBeNull();
  });

  it("shows the empty state when nothing is queued", () => {
    const el = document.createElement("div");
    renderOrdersSection(el, state(), noopCallbacks());

    expect(el.querySelector(".order-row")).toBeNull();
    expect(el.querySelector(".orders-empty")!.textContent).toBe(
      "No orders queued — they execute at the next tick."
    );
  });

  it("cancel fires with the exact order reference, and does not also fire the row tap", () => {
    const a: OrderDto = { type: "recruit", strength: 100 };
    const b: OrderDto = { type: "recruit", strength: 100 }; // value-equal, different ref
    const cancelled: OrderDto[] = [];
    const tapped: OrderDto[] = [];
    const el = document.createElement("div");
    renderOrdersSection(
      el,
      state({ pendingOrders: [a, b] }),
      noopCallbacks({
        onCancelOrder: (o) => cancelled.push(o),
        onOrderTap: (o) => tapped.push(o)
      })
    );

    el.querySelectorAll<HTMLElement>(".order-cancel")[1].dispatchEvent(
      new MouseEvent("click", { bubbles: true })
    );

    expect(cancelled.length).toBe(1);
    expect(cancelled[0]).toBe(b); // the reference, not merely an equal value
    expect(tapped).toEqual([]); // stopPropagation kept the row tap from also firing
  });

  it("tapping the row itself fires onOrderTap", () => {
    const a: OrderDto = { type: "recruit", strength: 100 };
    const tapped: OrderDto[] = [];
    const el = document.createElement("div");
    renderOrdersSection(el, state({ pendingOrders: [a] }), noopCallbacks({ onOrderTap: (o) => tapped.push(o) }));

    el.querySelector<HTMLElement>(".order-row")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));

    expect(tapped).toEqual([a]);
  });

  it("the cancel button is labelled for screen readers with what it cancels", () => {
    const el = document.createElement("div");
    renderOrdersSection(el, state({ pendingOrders: [{ type: "recruit", strength: 100 }] }), noopCallbacks());

    expect(el.querySelector(".order-cancel")!.getAttribute("aria-label")).toBe("Cancel: Recruit — 100 str");
  });
});

describe("foreignForceAt — the enemy's strength, which the client already has (issue #503)", () => {
  // Playtest #499 obs 1: the one number that decides reinforce/hold/withdraw is the enemy's
  // strength, and it appeared nowhere — although the game is explicitly no-fog-of-war and
  // meta.forces carries every empire's armies and garrisons. The only way to learn it was to
  // fight and read next tick's Log, one tick after the decision that needed it.
  const HEX = 605;

  const stateWith = (forces: Meta["forces"], empires?: Meta["empires"]): AppState => {
    const store = new Store();
    store.setMeta({
      ...baseMeta(),
      empires: empires ?? [
        { id: 1, name: "Aurelia", eliminated: false, capitalHex: 10, area: 500, color: "#e6194b" },
        { id: 2, name: "Borealis", eliminated: false, capitalHex: 20, area: 400, color: "#3cb44b" },
        { id: 3, name: "Cyrene", eliminated: false, capitalHex: 30, area: 300, color: "#4363d8" }
      ],
      me: { empireId: 1, treasury: 5000, armies: [{ id: 7, hex: HEX, strength: 100, path: [] }], garrisons: [] },
      forces
    });
    return store.state;
  };

  it("names the owner and the strength of a foreign army", () => {
    const s = stateWith([
      { empireId: 2, armies: [{ id: 3, hex: HEX, strength: 67 }], garrisons: [] }
    ]);
    expect(foreignForceAt(s, HEX)).toBe("Borealis: army — 67 str");
  });

  it("says garrison when that is what stands there", () => {
    const s = stateWith([
      { empireId: 2, armies: [], garrisons: [{ id: 4, hex: HEX, strength: 50 }] }
    ]);
    expect(foreignForceAt(s, HEX)).toBe("Borealis: garrison — 50 str");
  });

  it("sums a stack and counts it, since one number per empire is what a decision needs", () => {
    const s = stateWith([
      { empireId: 2, armies: [{ id: 3, hex: HEX, strength: 67 }, { id: 5, hex: HEX, strength: 33 }], garrisons: [{ id: 9, hex: HEX, strength: 50 }] }
    ]);
    expect(foreignForceAt(s, HEX)).toBe("Borealis: 2 armies, garrison — 150 str");
  });

  it("keeps two empires on one hex apart rather than pooling them", () => {
    const s = stateWith([
      { empireId: 2, armies: [{ id: 3, hex: HEX, strength: 67 }], garrisons: [] },
      { empireId: 3, armies: [{ id: 8, hex: HEX, strength: 20 }], garrisons: [] }
    ]);
    expect(foreignForceAt(s, HEX)).toBe("Borealis: army — 67 str · Cyrene: army — 20 str");
  });

  it("is silent about my own forces — the drawer already reports those in full", () => {
    const s = stateWith([
      { empireId: 1, armies: [{ id: 7, hex: HEX, strength: 100 }], garrisons: [] }
    ]);
    expect(foreignForceAt(s, HEX)).toBeNull();
  });

  it("reports the enemy standing alongside my own force, which is the battle case", () => {
    const s = stateWith([
      { empireId: 1, armies: [{ id: 7, hex: HEX, strength: 100 }], garrisons: [] },
      { empireId: 2, armies: [{ id: 3, hex: HEX, strength: 67 }], garrisons: [] }
    ]);
    expect(foreignForceAt(s, HEX)).toBe("Borealis: army — 67 str");
  });

  it("is silent on empty ground, and when meta has not arrived", () => {
    expect(foreignForceAt(stateWith([]), HEX)).toBeNull();
    expect(foreignForceAt(new Store().state, HEX)).toBeNull();
  });

  it("falls back to a neutral name rather than inventing one for an unknown empire", () => {
    const s = stateWith([{ empireId: 9, armies: [{ id: 3, hex: HEX, strength: 67 }], garrisons: [] }]);
    expect(foreignForceAt(s, HEX)).toBe("Empire 9: army — 67 str");
  });
});

describe("foreignCapitalAt — the biggest hex on the board says so (issue #533)", () => {
  // Playtest #532: the reporter held an enemy capital with two armies for nine ticks, after a
  // seven-tick assault costing 84 strength, and nothing in the product acknowledged it once —
  // not the Log, not the Empire tab, not a tap. Recruiting gets a full sentence; taking the
  // opponent's supply anchor got nothing.
  const CAPITAL = 4210;

  const stateWith = (armies: { id: number; hex: number; strength: number }[]): AppState => {
    const store = new Store();
    const base = baseMeta();
    store.setMeta({
      ...base,
      empires: [
        { id: 1, name: "Aurelia", eliminated: false, capitalHex: 10, area: 500, color: "#e6194b" },
        { id: 2, name: "Borealis", eliminated: false, capitalHex: CAPITAL, area: 400, color: "#3cb44b" }
      ],
      me: { empireId: 1, treasury: 5000, armies: [{ id: 7, hex: CAPITAL, strength: 58, path: [] }], garrisons: [] },
      forces: [{ empireId: 2, armies, garrisons: [] }]
    });
    return store.state;
  };

  it("names the owner and how many armies stand between them and elimination", () => {
    const s = stateWith([{ id: 3, hex: 900, strength: 40 }, { id: 4, hex: 901, strength: 20 }]);
    expect(foreignCapitalAt(s, CAPITAL)).toEqual({ id: 2, name: "Borealis", armiesLeft: 2, control: null, held: false });
  });

  it("counts down to the last one, singular", () => {
    const s = stateWith([{ id: 3, hex: 900, strength: 40 }]);
    expect(foreignCapitalAt(s, CAPITAL)).toEqual({ id: 2, name: "Borealis", armiesLeft: 1, control: null, held: false });
  });

  it("reports zero rather than claiming the elimination the sim decides", () => {
    const s = stateWith([]);
    expect(foreignCapitalAt(s, CAPITAL)).toEqual({ id: 2, name: "Borealis", armiesLeft: 0, control: null, held: false });
  });

  it("does not read neutral ground as a capture (issue #736's mirror)", () => {
    // The attacker's side of the same rule: 0 is "unowned", not "mine", so a stale or
    // not-yet-repainted chunk must not turn a siege in progress into a capture. The two surfaces
    // describe ONE fact and must not disagree about it (#537) — the defender's warning stops
    // saying "fallen" on a neutral read, so this must stop saying "held".
    // Their capital at col 10, row 2 — inside chunk (0,0), so the owner byte below is really read.
    const THEIRS = 2 * 200 + 10;
    const store = new Store();
    const base = baseMeta();
    store.setMeta({
      ...base,
      empires: [
        { id: 1, name: "Aurelia", eliminated: false, capitalHex: 10, area: 500, color: "#e6194b" },
        { id: 2, name: "Borealis", eliminated: false, capitalHex: THEIRS, area: 400, color: "#3cb44b" }
      ],
      me: { empireId: 1, treasury: 5000, armies: [{ id: 7, hex: THEIRS, strength: 58, path: [] }], garrisons: [] },
      forces: [{ empireId: 2, armies: [{ id: 3, hex: 900, strength: 40 }], garrisons: [] }]
    });
    const c = plainsChunk();
    c.owner[2 * CHUNK_SIZE + 10] = 0; // the neutral sentinel, as a stale read gives
    // Placed in the state directly rather than through putChunk, which drops a chunk older than
    // the newest tick seen — the fixture's chunk carries tick 0 and its meta tick 12.
    const s: AppState = { ...store.state, chunks: new Map([[0, c]]) };

    // Guard against a vacuous test: the chunk must actually be read, or this asserts nothing.
    expect(ownerAt(s, THEIRS)).toBe(0);
    expect(foreignCapitalAt(s, THEIRS)!.held).toBe(false);
  });

  /**
   * #559: the siege estimate. Control is what the occupier grinds down before the hex changes
   * hands; standing ON the hex its pressure is simply its strength, and each tick removes half.
   */
  describe("ticksToFall", () => {
    /**
     * The sim's own rule, run step by step — the oracle these expectations come from rather than
     * a second copy of the closed form. Mirrors EmissionPass.emit's foreign-owner branch.
     */
    const simulate = (control: number, strength: number): number | null => {
      const pressure = Math.min(255, Math.max(1, strength));
      let c = control;
      for (let tick = 1; tick <= 400; tick++) {
        if (pressure > c) return tick;
        c = Math.max(1, c - Math.floor(pressure / 2));
      }
      return null;
    };

    it("agrees with the sim's grind, tick for tick", () => {
      const cases: [number, number][] = [
        [84, 57], [56, 57], [100, 57], [57, 57], [28, 57], [20, 57], [0, 57],
        [200, 100], [255, 3], [200, 2]
      ];
      for (const [control, strength] of cases) {
        expect(ticksToFall(control, strength), `control ${control}, strength ${strength}`).toBe(
          simulate(control, strength)
        );
      }
    });

    it("flips on the first tick pressure exceeds control, not when control hits zero", () => {
      // #559 review: counting down to zero read a tick high whenever the last grind step was
      // unnecessary, which is nearly always. 57 > 56 takes the hex immediately.
      expect(ticksToFall(56, 57)).toBe(1);
      expect(ticksToFall(84, 57)).toBe(2);
      expect(ticksToFall(100, 57)).toBe(3);
    });

    it("honours the 255 pressure cap, so a huge army is not credited with more grind than it has", () => {
      // A 300-strength army presses 255, not 300 — reading strength/2 here would UNDER-estimate,
      // the unsafe direction.
      expect(ticksToFall(200, 300)).toBe(1);
      expect(ticksToFall(300, 300)).toBe(simulate(300, 300));
    });

    it("never answers zero — control already spent still needs the next emission to flip the hex", () => {
      expect(ticksToFall(0, 57)).toBe(1);
    });

    it("declines to answer what it cannot know or a besieger that grinds nothing", () => {
      expect(ticksToFall(null, 57)).toBeNull();
      // Pressure 1 grinds floor(1/2) = 0 a tick and never exceeds a defended capital: a strength-1
      // raider is not a kingslayer, and "in ~Infinity ticks" is not an answer.
      expect(ticksToFall(84, 1)).toBeNull();
      expect(ticksToFall(84, 0)).toBeNull();
    });
  });

  describe("capitalSiegePhrase", () => {
    it("switches from besieging to holding once the hex has actually flipped (#633)", () => {
      expect(capitalSiegePhrase({ id: 2, name: "Borealis", armiesLeft: 1, control: 84, held: true }, { strength: 57, armies: 1 })).toBe(
        "holding Borealis's capital (Borealis has 1 army left)"
      );
      // No estimate on a capital already taken: there is nothing left to count down to.
      expect(capitalSiegePhrase({ id: 2, name: "Borealis", armiesLeft: 1, control: 84, held: true }, { strength: 57, armies: 1 })).not.toContain(
        "falls in"
      );
    });

    it("names the siege, the estimate and whose armies are left, in that order", () => {
      expect(capitalSiegePhrase({ id: 2, name: "Borealis", armiesLeft: 0, control: 84, held: false }, { strength: 57, armies: 1 })).toBe(
        "besieging Borealis's capital — falls to your 57 str in ~2 ticks (Borealis has no armies left)"
      );
    });

    it("uses the singular for the last tick", () => {
      expect(capitalSiegePhrase({ id: 2, name: "Borealis", armiesLeft: 2, control: 20, held: false }, { strength: 57, armies: 1 })).toBe(
        "besieging Borealis's capital — falls to your 57 str in ~1 tick (Borealis has 2 armies left)"
      );
    });

    it("drops the estimate, not the sentence, when control is unknown", () => {
      expect(capitalSiegePhrase({ id: 2, name: "Borealis", armiesLeft: 1, control: null, held: false }, { strength: 57, armies: 1 })).toBe(
        "besieging Borealis's capital (Borealis has 1 army left)"
      );
    });

    /**
     * The estimate says whose strength it is counting (issue #933, playtest #932 obs 2).
     *
     * Composed into a force row the sentence read:
     * `Army 2 — 91 str — in battle (−9 last tick) against Georg: garrison — 40 str — besieging
     * Georg's capital — falls in ~5 ticks` — and two ticks later the garrison was down to 23 while
     * the estimate had grown to ~6. Both numbers were right: `ticksToFall` keys the estimate on
     * the BESIEGER's strength, and that army had weakened 91 → 79 over the same two ticks. But the
     * ETA sat immediately after the defender's number with nothing between them, so the one
     * reading a player could take was the wrong one.
     */
    describe("the estimate names the strength it is counting (issue #933)", () => {
      const besieging = (strength: number, control: number): string =>
        capitalSiegePhrase({ id: 2, name: "Borealis", armiesLeft: 2, control, held: false }, { strength, armies: 1 });

      it("attributes the countdown to the reader's own force", () => {
        expect(besieging(57, 84)).toBe(
          "besieging Borealis's capital — falls to your 57 str in ~2 ticks (Borealis has 2 armies left)"
        );
      });

      it("moves with the besieger's strength, which is what the words now show", () => {
        // The playtest's own pair, in miniature: the defender is untouched between these two and
        // the estimate still changes, because the number the sentence now names is what changed.
        const strong = besieging(91, 84);
        const weakened = besieging(40, 84);

        expect(strong).toContain("your 91 str");
        expect(weakened).toContain("your 40 str");
        expect(strong).not.toBe(weakened);
      });

      it("keeps the Legend's verb, the singular, and the armies-left caveat last", () => {
        // "falls" is the Legend's word for the ownership flip (#432/#559) and the defender's own
        // mirrored sentence uses it too, so it stays; only the agent of the fall is new.
        expect(besieging(57, 20)).toBe(
          "besieging Borealis's capital — falls to your 57 str in ~1 tick (Borealis has 2 armies left)"
        );
      });
    });
  });

  /**
   * #633 (playtest #632): the attacker's row went silent the moment the capital actually fell —
   * back to plain "idle" on the army that had just taken it. #559's guard was written on the
   * premise that CapturePass eliminates the same tick, which holds only when the defender has no
   * armies left; with armies, they play on and the capture is announced by nobody.
   */
  it("keeps reporting a capital this force has TAKEN, while its owner is still alive", () => {
    const s = stateWith([{ id: 3, hex: 900, strength: 40 }]);
    s.chunks.set(0, plainsChunk()); // plainsChunk is owned by empire 1 — the hex has flipped to me

    const held = foreignCapitalAt(s, CAPITAL);
    expect(held).not.toBeNull();
    expect(held!.held).toBe(true);
    expect(held!.armiesLeft).toBe(1);
  });

  it("marks a capital still in its owner's hands as not held, so one flag decides the wording", () => {
    // No chunk loaded here, which is the "cannot tell" case — and not knowing is not a capture.
    expect(foreignCapitalAt(stateWith([{ id: 3, hex: 900, strength: 40 }]), CAPITAL)!.held).toBe(false);
  });

  it("says nothing about my own capital, or any other hex", () => {
    const s = stateWith([]);
    expect(foreignCapitalAt(s, 10)).toBeNull();
    expect(foreignCapitalAt(s, 999)).toBeNull();
    expect(foreignCapitalAt(new Store().state, CAPITAL)).toBeNull();
  });

  it("says nothing about an empire already eliminated — there is nothing left to take", () => {
    const store = new Store();
    const base = baseMeta();
    store.setMeta({
      ...base,
      empires: [
        { id: 1, name: "Aurelia", eliminated: false, capitalHex: 10, area: 500, color: "#e6194b" },
        { id: 2, name: "Borealis", eliminated: true, capitalHex: CAPITAL, area: 0, color: "#3cb44b" }
      ],
      me: { empireId: 1, treasury: 5000, armies: [], garrisons: [] },
      forces: []
    });
    expect(foreignCapitalAt(store.state, CAPITAL)).toBeNull();
  });
});

describe("a redirect says it replaces the march (issue #580, defect 1)", () => {
  // Playtest #579 obs 1: redirecting Army 2 mid-march left the Empire panel asserting two ETAs
  // at once — "Move Army 2 — 25 hexes · ~2 ticks" queued, above "Army 2 — 57 str — moving
  // (136 hexes · ~6 ticks)". Both true at that instant, and nothing said which one survives the
  // tick. The three readings a player could take (appends, replaces, refused) differ by up to
  // 34 minutes of arrival time. The behaviour is correct — a redirect replaces the remaining
  // march, re-planned from the army's current hex — so this is what the row has to say.
  const MARCHING = 605;

  const stateWith = (path: number[]): AppState => {
    const store = new Store();
    const base = baseMeta();
    store.setMeta({
      ...base,
      me: { empireId: 1, treasury: 5000, armies: [{ id: 7, hex: MARCHING, strength: 57, path }], garrisons: [] }
    });
    store.putChunk(plainsChunk());
    return store.state;
  };

  it("names the march it supersedes when the army is already moving", () => {
    const s = stateWith([606, 607, 608]);
    const line = describeOrder({ type: "move", armyId: 7, path: [610, 611] }, s);

    expect(line).toContain("Move Army 1");
    expect(line).toMatch(/replaces/i);
  });

  it("says nothing extra for an army that is standing still", () => {
    const s = stateWith([]);
    const line = describeOrder({ type: "move", armyId: 7, path: [610, 611] }, s);

    expect(line).not.toMatch(/replaces/i);
  });

  it("keeps #465's estimate exactly as it was — the clause is added, not substituted", () => {
    const idle = describeOrder({ type: "move", armyId: 7, path: [610, 611] }, stateWith([]));
    const redirect = describeOrder({ type: "move", armyId: 7, path: [610, 611] }, stateWith([606, 607]));

    expect(idle).toMatch(/^Move Army 1 — 2 hexes/);
    expect(redirect.startsWith(idle)).toBe(true);
  });

  it("says nothing about an army meta no longer has", () => {
    // A force can vanish between queueing an order and rendering it; forceLabel already handles
    // the name, and there is no march left to claim we are replacing.
    const s = stateWith([606]);
    const line = describeOrder({ type: "move", armyId: 99, path: [610] }, s);
    expect(line).not.toMatch(/replaces/i);
  });
});

describe("the defender's own view of a siege (issue #629)", () => {
  // Playtest #624 read a live siege from the DEFENDER's account: the attacker's row said
  // "besieging Opponent's capital — falls in ~3 ticks", and the defender's own client said
  // nothing anywhere — their force row read plain "idle" while the capital fell. The game had
  // already computed the countdown; it just showed it only to the player who did not need it.
  // Inside chunk (0,0) — meta.width is 200 and CHUNK_SIZE 64, so anything past column 63 lands in
  // an unloaded chunk and the control read (hence the estimate) comes back null.
  const CAPITAL = 2 * 200 + 10; // col 10, row 2
  const CAPITAL_LOCAL = 2 * CHUNK_SIZE + 10;
  const CAPITAL_CONTROL = 255;

  /** plainsChunk with the capital hex at full control, so the countdown has something to read. */
  function chunkWithCapital(owner = 1): Chunk {
    const c = plainsChunk();
    c.control[CAPITAL_LOCAL] = CAPITAL_CONTROL;
    c.owner[CAPITAL_LOCAL] = owner;
    return c;
  }

  /** My capital at hex 500, with `enemies` standing on it. Chunk 0 is mine and plains. */
  function besieged(enemies: { empireId: number; hex: number; strength: number }[]): AppState {
    const meta = baseMeta({
      empires: [
        { id: 1, name: "A", eliminated: false, capitalHex: CAPITAL, area: 100, color: "#e6194b" },
        { id: 2, name: "Borealis", eliminated: false, capitalHex: 9999, area: 100, color: "#3cb44b" }
      ],
      forces: [
        { empireId: 1, armies: [{ id: 9, hex: 300, strength: 100 }], garrisons: [] },
        {
          empireId: 2,
          armies: enemies.map((e, i) => ({ id: 100 + i, hex: e.hex, strength: e.strength })),
          garrisons: []
        }
      ]
    });
    return { ...state(), meta, chunks: new Map([[0, chunkWithCapital()]]) };
  }

  it("reports an enemy army standing on my capital, with the countdown the attacker already sees", () => {
    const siege = ownCapitalSiege(besieged([{ empireId: 2, hex: CAPITAL, strength: 100 }]));

    expect(siege).not.toBeNull();
    expect(siege!.strength).toBe(100);
    expect(siege!.armies).toBe(1);
    // Same computation as the attacker's row: control 255 (own capital, plainsChunk) vs 100.
    expect(siege!.ticks).toBe(ticksToFall(CAPITAL_CONTROL, 100));
  });

  it("is null when no enemy stands on the capital — silence is right when nothing is happening", () => {
    expect(ownCapitalSiege(besieged([{ empireId: 2, hex: 501, strength: 100 }]))).toBeNull();
    expect(ownCapitalSiege(state())).toBeNull();
  });

  // My own army sitting on my own capital is a garrisoning force, not a siege.
  it("does not mistake my own army on my own capital for a siege", () => {
    const s = besieged([]);
    const mine = s.meta!.forces.find((f) => f.empireId === 1)!;
    mine.armies = [{ id: 9, hex: CAPITAL, strength: 100 }];

    expect(ownCapitalSiege(s)).toBeNull();
  });

  // Several besiegers grind together, so the countdown has to read their combined strength —
  // reading only the biggest would promise more time than the player has.
  it("adds up every enemy army on the hex", () => {
    const siege = ownCapitalSiege(
      besieged([
        { empireId: 2, hex: CAPITAL, strength: 100 },
        { empireId: 2, hex: CAPITAL, strength: 50 }
      ])
    );

    expect(siege!.strength).toBe(150);
    expect(siege!.armies).toBe(2);
  });

  /**
   * #633 (playtest #632): the state both sides went silent in. Elimination needs the capital lost
   * AND no armies (CapturePass), so a defender who still has forces keeps playing with their
   * capital in enemy hands — and #629's guard, written on the assumption that elimination follows
   * the flip immediately, dropped the warning exactly then. Losing the capital is MORE urgent
   * news than the siege that preceded it, not less.
   */
  it("keeps warning once the capital has fallen, while the empire is still alive", () => {
    const s = besieged([{ empireId: 2, hex: CAPITAL, strength: 100 }]);
    s.chunks.set(0, chunkWithCapital(2)); // the hex flipped

    const siege = ownCapitalSiege(s);
    expect(siege).not.toBeNull();
    expect(siege!.fallen).toBe(true);
    expect(siege!.by).toBe("Borealis");
    // No estimate: there is nothing left to count down to.
    expect(siege!.ticks).toBeNull();
    expect(siege!.armiesLeft).toBe(1);
  });

  it("warns about a fallen capital even after the besiegers have marched on", () => {
    // The occupier does not have to stand there to keep it: ownership is the fact, and a defender
    // whose capital is held is one dead army from elimination whether or not anyone is on the hex.
    const s = besieged([]);
    s.chunks.set(0, chunkWithCapital(2));

    const siege = ownCapitalSiege(s);
    expect(siege!.fallen).toBe(true);
    expect(siege!.armies).toBe(0);
  });

  it("says nothing to an empire that is already out — the fall is behind it", () => {
    const s = besieged([{ empireId: 2, hex: CAPITAL, strength: 100 }]);
    s.chunks.set(0, chunkWithCapital(2));
    s.meta = {
      ...s.meta!,
      empires: s.meta!.empires.map((e) => (e.id === 1 ? { ...e, eliminated: true } : e))
    };

    expect(ownCapitalSiege(s)).toBeNull();
  });

  it("does not call neutral ground a captor (issue #736)", () => {
    // A just-respawned player was told "Your capital has fallen to Empire 0" on the first screen
    // after choosing to come back: the client still held the pre-respawn chunk, so ownerAt
    // returned 0 — the NEUTRAL sentinel, not an empire — and 0 !== myId made the alarm fire.
    // The existing `!== null` guard covers an unloaded chunk; a stale one is the case respawn
    // actually produces, and neutral is not someone the capital can fall TO.
    const s = besieged([]);
    s.chunks.set(0, chunkWithCapital(0)); // stale read: the hex looks unowned

    expect(ownCapitalSiege(s)).toBeNull();
  });

  it("still says nothing about a captor when besiegers stand on neutral-reading ground (issue #736)", () => {
    // Enemies on the hex is a live siege, which the player should be told about — but the hex
    // reading neutral is not evidence it has fallen, and no sentence may name "Empire 0".
    const s = besieged([{ empireId: 2, hex: CAPITAL, strength: 100 }]);
    s.chunks.set(0, chunkWithCapital(0));

    const siege = ownCapitalSiege(s);
    expect(siege).not.toBeNull();
    expect(siege!.fallen).toBe(false);
    expect(siege!.by).toBeNull();
  });

  it("marks a live siege as not fallen, so one flag decides the wording", () => {
    expect(ownCapitalSiege(besieged([{ empireId: 2, hex: CAPITAL, strength: 100 }]))!.fallen).toBe(false);
  });
});

describe("ownSiegePhrase (issue #629)", () => {
  // Mirrors capitalSiegePhrase, from the other side: same verb ("falls", the Legend's word for
  // the ownership flip), same estimate, and the armies-left caveat last — here it is the
  // defender's OWN count, which is what decides whether losing the capital ends them.
  it("names the besieger, the estimate and what elimination would take", () => {
    expect(ownSiegePhrase({ strength: 100, armies: 1, ticks: 3, armiesLeft: 1, fallen: false, by: null })).toBe(
      "Your capital is under siege by a 100-str army — falls in ~3 ticks (you have 1 army left)"
    );
  });

  it("counts several besiegers and their combined strength", () => {
    expect(ownSiegePhrase({ strength: 150, armies: 2, ticks: 2, armiesLeft: 0, fallen: false, by: null })).toBe(
      "Your capital is under siege by 2 armies, 150 str in all — falls in ~2 ticks (you have no armies left)"
    );
  });

  it("keeps the sentence when the estimate cannot be told, rather than inventing one", () => {
    expect(ownSiegePhrase({ strength: 1, armies: 1, ticks: null, armiesLeft: 2, fallen: false, by: null })).toBe(
      "Your capital is under siege by a 1-str army (you have 2 armies left)"
    );
  });

  it("says one tick in the singular", () => {
    expect(ownSiegePhrase({ strength: 300, armies: 1, ticks: 1, armiesLeft: 1, fallen: false, by: null })).toContain(
      "falls in ~1 tick ("
    );
  });

  it("says the capital has FALLEN once it has, and what that now costs (issue #633)", () => {
    expect(
      ownSiegePhrase({ strength: 100, armies: 1, ticks: null, armiesLeft: 1, fallen: true, by: "Borealis" })
    ).toBe("Your capital has fallen to Borealis — you are out the moment your last army is gone (you have 1 army left)");
  });

  it("names an unknown holder without inventing one", () => {
    expect(
      ownSiegePhrase({ strength: 0, armies: 0, ticks: null, armiesLeft: 2, fallen: true, by: null })
    ).toBe("Your capital has fallen — you are out the moment your last army is gone (you have 2 armies left)");
  });
});

describe("the attacker's side of a held capital (issue #637)", () => {
  // The defender gets a persistent warning every tick their capital is held (#633/#634). The
  // attacker got one Log line on the capture tick (#534) and then silence, while the state — "I
  // hold their capital, they are out when their last army dies" — is exactly as ongoing.
  const THEIR_CAPITAL = 2 * 200 + 20; // col 20, row 2 — inside the loaded chunk (0,0)
  const THEIR_CAPITAL_LOCAL = 2 * CHUNK_SIZE + 20;

  /** Their capital at THEIR_CAPITAL, owned by `owner`, and `theirArmies` armies left to them. */
  function afterCapture(owner: number, theirArmies: number, theirsEliminated = false): AppState {
    const meta = baseMeta({
      empires: [
        { id: 1, name: "A", eliminated: false, capitalHex: 4210, area: 100, color: "#e6194b" },
        {
          id: 2,
          name: "Borealis",
          eliminated: theirsEliminated,
          capitalHex: THEIR_CAPITAL,
          area: 100,
          color: "#3cb44b"
        }
      ],
      forces: [
        { empireId: 1, armies: [{ id: 9, hex: THEIR_CAPITAL, strength: 100 }], garrisons: [] },
        {
          empireId: 2,
          armies: Array.from({ length: theirArmies }, (_, i) => ({ id: 50 + i, hex: 900 + i, strength: 30 })),
          garrisons: []
        }
      ]
    });
    const chunk = plainsChunk();
    chunk.owner[THEIR_CAPITAL_LOCAL] = owner;
    return { ...state(), meta, chunks: new Map([[0, chunk]]) };
  }

  it("reports a foreign capital whose hex I now own, with how close they are to elimination", () => {
    const held = heldForeignCapitals(afterCapture(1, 1));

    expect(held).toHaveLength(1);
    expect(held[0].name).toBe("Borealis");
    expect(held[0].armiesLeft).toBe(1);
  });

  // The besieging case is the OTHER side of this: while the hex is still theirs the force row
  // already narrates it (capitalSiegePhrase), and claiming to hold it would be a lie.
  it("says nothing while the hex is still theirs — that is a siege, not a holding", () => {
    expect(heldForeignCapitals(afterCapture(2, 1))).toEqual([]);
  });

  // Once they are out there is no elimination left to be close to, and the panel says so.
  it("says nothing about an empire already eliminated", () => {
    expect(heldForeignCapitals(afterCapture(1, 0, true))).toEqual([]);
  });

  it("says nothing about my own capital", () => {
    expect(heldForeignCapitals(state())).toEqual([]);
  });
});

describe("heldCapitalPhrase (issue #637)", () => {
  // The mirror of ownSiegePhrase's fallen branch, read from the other side: same elimination
  // condition, same armies-left clause last, so the two accounts of one capture agree.
  it("names the capital and the elimination condition", () => {
    expect(heldCapitalPhrase({ name: "Borealis", armiesLeft: 1 })).toBe(
      "You hold Borealis's capital — they are out the moment their last army is gone (Borealis has 1 army left)"
    );
  });

  it("counts no armies left, which is the tick before elimination", () => {
    expect(heldCapitalPhrase({ name: "Borealis", armiesLeft: 0 })).toContain(
      "(Borealis has no armies left)"
    );
  });
});

describe("empireLabel — telling two empires with one name apart (issue #662)", () => {
  // Playtest #659 read a story naming "Opponent" three times as being about ONE opponent; it was
  // three. #537 settled that these sentences must name their subject — but when two subjects
  // share a literal name, naming alone cannot do it, and the scoreboard's colour dot (the only
  // other handle) says nothing to a screen reader.
  function withEmpires(names: [number, string][]): AppState {
    const meta = baseMeta({
      empires: names.map(([id, name]) => ({
        id, name, eliminated: false, capitalHex: 0, area: 100, color: "#e6194b"
      }))
    });
    return { ...state(), meta };
  }

  it("leaves a unique name alone — a suffix nobody needs is clutter", () => {
    const s = withEmpires([[1, "Aurelia"], [2, "Borealis"]]);

    expect(empireLabel(s.meta, 1)).toBe("Aurelia");
    expect(empireLabel(s.meta, 2)).toBe("Borealis");
  });

  // Numbered by id-sort, the convention forceLabel already uses for "Army 1" / "Army 2", so the
  // same empire is the same number everywhere and across reloads.
  it("numbers the empires that share one, lowest id first", () => {
    const s = withEmpires([[7, "Opponent"], [3, "Opponent"], [5, "Aurelia"]]);

    expect(empireLabel(s.meta, 3)).toBe("Opponent 1");
    expect(empireLabel(s.meta, 7)).toBe("Opponent 2");
    expect(empireLabel(s.meta, 5)).toBe("Aurelia");
  });

  it("is stable when the empire list arrives in a different order", () => {
    const a = withEmpires([[3, "Opponent"], [7, "Opponent"]]);
    const b = withEmpires([[7, "Opponent"], [3, "Opponent"]]);

    expect(empireLabel(a.meta, 7)).toBe(empireLabel(b.meta, 7));
    expect(empireLabel(a.meta, 3)).toBe("Opponent 1");
  });

  it("falls back to the id for an empire meta does not carry", () => {
    expect(empireLabel(withEmpires([[1, "Aurelia"]]).meta, 99)).toBe("Empire 99");
    expect(empireLabel(null, 4)).toBe("Empire 4");
  });

  // An eliminated empire still counts for numbering: dropping it would renumber the survivors
  // mid-game, and a name that changes meaning is worse than one that needs a suffix.
  it("keeps numbering stable when one of the pair is eliminated", () => {
    const meta = baseMeta({
      empires: [
        { id: 3, name: "Opponent", eliminated: true, capitalHex: 0, area: 0, color: "#e6194b" },
        { id: 7, name: "Opponent", eliminated: false, capitalHex: 0, area: 100, color: "#3cb44b" }
      ]
    });

    expect(empireLabel(meta, 7)).toBe("Opponent 2");
  });
});

/**
 * The one line two surfaces compose about a hex (issue #801, playtest #800 obs 2).
 *
 * The idle pill and the plan toolbar both said "what stands here" and "what city this is" by
 * joining two independent helpers, neither aware of the other — so a hex whose city and whose
 * army belong to one empire named that empire twice:
 *
 *   Georg: army — 77 str · Kvaudrom — held by Georg · 10 a tick
 *
 * On a 390px phone that line ran 12px off the screen with the city's value on the cut-off end.
 */
describe("whatHoldsHex — the force and the city, said once each (issue #801)", () => {
  const HEX = 605;

  const world = (opts: { force?: number; cityOwner?: number }): AppState => {
    const store = new Store();
    store.setMeta({
      ...baseMeta(),
      empires: [
        { id: 1, name: "Aurelia", eliminated: false, capitalHex: 10, area: 500, color: "#e6194b" },
        { id: 2, name: "Borealis", eliminated: false, capitalHex: 20, area: 400, color: "#3cb44b" },
        { id: 3, name: "Cyrene", eliminated: false, capitalHex: 30, area: 300, color: "#4363d8" }
      ],
      me: { empireId: 1, treasury: 5000, armies: [], garrisons: [] },
      cityIncome: 1000,
      incomeDivisor: 100,
      cities: opts.cityOwner === undefined ? [] : [{ id: 1, name: "Aldermoor", hex: HEX, ownerEmpireId: opts.cityOwner, discoveredTick: 3 }],
      forces: opts.force === undefined ? [] : [{ empireId: opts.force, armies: [{ id: 3, hex: HEX, strength: 77 }], garrisons: [] }]
    });
    return store.state;
  };

  it("names the holder once when the force and the city are the same empire's", () => {
    expect(whatHoldsHex(world({ force: 2, cityOwner: 2 }), HEX)).toBe(
      "Borealis: army — 77 str · Aldermoor · 10 a tick"
    );
  });

  it("still names a different holder, which is the fact that changes the decision", () => {
    expect(whatHoldsHex(world({ force: 2, cityOwner: 3 }), HEX)).toBe(
      "Borealis: army — 77 str · Aldermoor — held by Cyrene · 10 a tick"
    );
  });

  it("leaves an unclaimed city unclaimed, and one of mine mine", () => {
    expect(whatHoldsHex(world({ force: 2, cityOwner: 0 }), HEX)).toContain("Aldermoor — unclaimed");
    expect(whatHoldsHex(world({ force: 2, cityOwner: 1 }), HEX)).toContain("Aldermoor — yours");
  });

  it("says whichever half the hex has, and nothing at all when it has neither", () => {
    expect(whatHoldsHex(world({ force: 2 }), HEX)).toBe("Borealis: army — 77 str");
    expect(whatHoldsHex(world({ cityOwner: 2 }), HEX)).toBe("Aldermoor — held by Borealis · 10 a tick");
    expect(whatHoldsHex(world({}), HEX)).toBeNull();
  });
});

describe("a capital is named as one before the march, not a tick after it (issue #930)", () => {
  // Playtest #929 obs 1: planning a march onto an enemy capital said only who was standing there
  // ("Georg: garrison — 50 str"), identical to any garrisoned hex — while an ordinary CITY got
  // named and valued. One tick after arrival the force row said the whole thing, capital and
  // armies-left and ETA. The single most consequential destination in the game was told less
  // about than a city, and only after committing to it.
  const HEX = 605;

  /** Borealis's capital is HEX; it keeps two armies elsewhere. `garrison` puts one on the hex. */
  const world = (opts: { garrison?: boolean; city?: boolean; eliminated?: boolean } = {}): AppState => {
    const store = new Store();
    store.setMeta({
      ...baseMeta(),
      empires: [
        { id: 1, name: "Aurelia", eliminated: false, capitalHex: 10, area: 500, color: "#e6194b" },
        { id: 2, name: "Borealis", eliminated: opts.eliminated === true, capitalHex: HEX, area: 400, color: "#3cb44b" }
      ],
      me: { empireId: 1, treasury: 5000, armies: [], garrisons: [] },
      cityIncome: 1000,
      incomeDivisor: 100,
      cities: opts.city === true ? [{ id: 1, name: "Aldermoor", hex: HEX, ownerEmpireId: 2, discoveredTick: 3 }] : [],
      forces: [
        {
          empireId: 2,
          armies: [{ id: 3, hex: 900, strength: 60 }, { id: 4, hex: 901, strength: 60 }],
          garrisons: opts.garrison === true ? [{ id: 5, hex: HEX, strength: 50 }] : []
        }
      ]
    });
    return store.state;
  };

  it("names the capital and the stake on an undefended one", () => {
    // capitalSiegePhrase's own tail, minus the verb and the ETA — neither is true of a march that
    // has not set out, and #537 says the fact is not to be worded twice.
    expect(whatHoldsHex(world(), HEX)).toBe("Borealis's capital (Borealis has 2 armies left)");
  });

  it("names the holder once when a force of theirs stands on it (#801's rule)", () => {
    expect(whatHoldsHex(world({ garrison: true }), HEX)).toBe(
      "Borealis: garrison — 50 str · capital (Borealis has 2 armies left)"
    );
  });

  it("reaches the plan toolbar, which is where the playtest met the defect", () => {
    // planThreat, not whatHoldsHex, is what the plan line calls (#886) — and since #897 the
    // marching row asks it too. Fixing only the tap pill would leave the reported defect standing.
    expect(planThreat(world({ garrison: true }), HEX)).toBe(
      "Borealis: garrison — 50 str · capital (Borealis has 2 armies left)"
    );
  });

  it("outranks a city on the same hex — the bigger fact wins", () => {
    // panel.ts's rule for the force row, applied to the same question one surface over: "A capital
    // outranks a city: it is half the elimination condition."
    const line = whatHoldsHex(world({ city: true }), HEX)!;
    expect(line).toContain("capital");
    expect(line).not.toContain("Aldermoor");
  });

  it("says nothing of the kind for a fallen empire's old capital", () => {
    // foreignCapitalAt's own rule: an empire already out has no capital left to take, and the
    // hex goes back to reading as whatever stands on it.
    expect(whatHoldsHex(world({ eliminated: true, garrison: true }), HEX)).toBe("Borealis: garrison — 50 str");
  });
});

describe("cityAt — what a city on the map is, whoever holds it (issue #700)", () => {
  // #689 gave every city a stated price, and the question that invites — which city do I take
  // next? — had nowhere to be answered: the Empire tab lists only your own, the scoreboard gives
  // counts without identity, and a tap on a city hex did nothing at all. A NEUTRAL city is the
  // sharpest case: free income for whoever walks onto it, named on no surface in the client.
  const HEX = 605;

  const withCity = (
    city: Partial<{ id: number; name: string; hex: number; ownerEmpireId: number; discoveredTick: number }>,
    metaOverrides: Partial<Meta> = {}
  ): AppState => {
    const store = new Store();
    store.setMeta({
      ...baseMeta(),
      empires: [
        { id: 1, name: "Aurelia", eliminated: false, capitalHex: 10, area: 500, color: "#e6194b" },
        { id: 2, name: "Borealis", eliminated: false, capitalHex: 20, area: 400, color: "#3cb44b" }
      ],
      me: { empireId: 1, treasury: 5000, armies: [], garrisons: [] },
      cityIncome: 1000,
      incomeDivisor: 100,
      cities: [{ id: 1, name: "Aldermoor", hex: HEX, ownerEmpireId: 0, discoveredTick: 3, ...city }],
      ...metaOverrides
    });
    return store.state;
  };

  it("says an unclaimed city is unclaimed, and what it would pay", () => {
    expect(cityAt(withCity({ ownerEmpireId: 0 }), HEX)).toBe("Aldermoor — unclaimed · 10 a tick");
  });

  it("names the empire holding one, so the prize has an owner", () => {
    expect(cityAt(withCity({ ownerEmpireId: 2 }), HEX)).toBe("Aldermoor — held by Borealis · 10 a tick");
  });

  it("says a city of mine is mine rather than naming me back to myself", () => {
    expect(cityAt(withCity({ ownerEmpireId: 1 }), HEX)).toBe("Aldermoor — yours · 10 a tick");
  });

  it("still names the city when the server sends no income numbers", () => {
    // A client newer than its server: the name and the owner are worth saying on their own.
    const s = withCity({ ownerEmpireId: 0 }, { cityIncome: undefined, incomeDivisor: undefined });
    expect(cityAt(s, HEX)).toBe("Aldermoor — unclaimed");
  });

  it("is null where no city stands, and on a world with none", () => {
    expect(cityAt(withCity({}), HEX + 1)).toBeNull();
    expect(cityAt(withCity({}, { cities: [] }), HEX)).toBeNull();
    expect(cityAt(new Store().state, HEX)).toBeNull();
  });
});
