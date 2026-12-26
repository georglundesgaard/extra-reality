// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Meta } from "../src/net";
import { OrderBuilder } from "../src/orders";
import { Store } from "../src/store";
import type { OverlayHost, ToolbarDeps } from "../src/ui/toolbar";
import { moveHintText, renderToolbar } from "../src/ui/toolbar";
import { renderLegendContent } from "../src/ui/legend";
import { renderTutorialCard } from "../src/ui/tutorialCard";
import { LAST_STEP } from "../src/tutorial";

/**
 * The instruction copy names no input device (issue #433).
 *
 * Playtest #424 obs 7, at 1280×800 with a mouse: every instruction in the product said "tap",
 * including on a desktop. The client has no pointer detection (`matchMedia` appears nowhere in
 * `client/src`) and gets none here — Georg's ruling is input-neutral wording, not two variants
 * per string, since a hybrid laptop with a touchscreen reports a fine pointer and would read
 * "click" while the player taps.
 *
 * A guard rather than another copy pin: the individual strings are pinned in their own suites,
 * and what those cannot catch is a NEW instruction arriving with the old habit. Three of the
 * strings this fails on today arrived exactly that way, after #433 was filed and audited (#497's
 * manual-path hints, #498's refusal, #515's Legend line).
 */
const TAP = /\btap/i;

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
    empires: [{ id: 1, name: "Aurelia", eliminated: false, capitalHex: 4210, area: 500, color: "#e6194b" }],
    me: {
      empireId: 1,
      treasury: 5000,
      armies: [{ id: 7, hex: 605, strength: 100, path: [] }],
      garrisons: []
    },
    forces: [],
    ...overrides
  };
}

function toolbarDeps(store: Store, builder: OrderBuilder): ToolbarDeps {
  const overlay: OverlayHost = { setOverlay: () => {} };
  return {
    store,
    builder,
    overlay,
    onZoomIn: () => {},
    onZoomOut: () => {},
    onHome: () => {},
    onToggleLegend: () => {},
    onReopenTutorial: () => {}
  };
}

describe("no instruction names the input device (issue #433)", () => {
  it("the tutorial card says nothing about tapping, at any step, with or without armies", () => {
    for (const hasArmies of [true, false]) {
      const meta = hasArmies
        ? baseMeta()
        : baseMeta({ me: { empireId: 1, treasury: 5000, armies: [], garrisons: [] } });
      // Every card there is: four since #860 merged the two opening ones.
      for (let step = 0; step <= LAST_STEP; step++) {
        const el = document.createElement("div");
        renderTutorialCard(
          el,
          { step, visible: true, tickSeen: false, dismissedAt: null },
          { tickMinutes: meta.tickMinutes, nextTickAt: meta.nextTickAt, hasArmies },
          () => {}
        );
        expect(el.textContent ?? "").not.toMatch(TAP);
      }
    }
  });

  it("the toolbar says nothing about tapping, in any mode the player can reach", () => {
    const modes: [string, (b: OrderBuilder) => void][] = [
      ["idle", () => {}],
      ["dest", (b) => b.selectArmyForMove(7)],
      ["path", (b) => {
        b.manualPath = true;
        b.selectArmyForMove(7);
      }],
      ["manual armed, idle", (b) => {
        b.manualPath = true;
      }],
      ["garrison", (b) => b.beginGarrison()]
    ];
    for (const [name, enter] of modes) {
      const store = new Store();
      store.setMeta(baseMeta());
      const builder = new OrderBuilder(store);
      const el = document.createElement("div");
      renderToolbar(el, toolbarDeps(store, builder));
      enter(builder);
      expect(el.textContent ?? "", `toolbar in ${name} mode`).not.toMatch(TAP);
    }
  });

  it("the floating prompt says nothing about tapping, in either planning mode", () => {
    expect(moveHintText({ kind: "dest", armyId: 7, anchor: 605, goal: null, path: [] })).not.toMatch(TAP);
    expect(moveHintText({ kind: "path", armyId: 7, hexes: [] })).not.toMatch(TAP);
  });

  it("the Legend says nothing about tapping", () => {
    const el = document.createElement("div");
    renderLegendContent(el, baseMeta());
    expect(el.textContent ?? "").not.toMatch(TAP);
  });

  it("no refusal message says it either — every one of them is an instruction", () => {
    // PATH_ERROR_MESSAGES lives in main.ts, which mounts the whole app on import, so this reads
    // the source rather than importing it: the map is a literal, and a literal is greppable.
    const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../src/main.ts"), "utf8");
    const table = /const PATH_ERROR_MESSAGES[^=]*=\s*\{([\s\S]*?)\n\};/.exec(src);
    expect(table, "PATH_ERROR_MESSAGES table not found — has it been renamed?").not.toBeNull();
    for (const [, message] of table![1].matchAll(/:\s*"([^"]+)"/g)) {
      expect(message).not.toMatch(TAP);
    }
  });
});
