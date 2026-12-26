import { describe, expect, it } from "vitest";
import { isCompact, toolbarControls } from "../src/ui/toolbarLayout";
import type { ToolbarControl } from "../src/ui/toolbarLayout";

/** Everything the toolbar can show, for "desktop is unchanged" assertions. */
const ALL: ToolbarControl[] = ["zoom", "legend", "hint", "garrison", "recruit", "manualPath", "undo", "confirm", "cancel", "status"];

describe("isCompact", () => {
  it("splits at the same 900px the stylesheet's desktop block starts at", () => {
    // One number, one place. A layout that disagreed with the media query would show desktop
    // controls in the phone's stacked layout — which is the defect this task exists to remove.
    expect(isCompact(390)).toBe(true);
    expect(isCompact(899)).toBe(true);
    expect(isCompact(900)).toBe(false);
    expect(isCompact(1280)).toBe(false);
  });
});

describe("toolbarControls on desktop", () => {
  /** What planning drops since #894 and #972 — measured out of the row, see those blocks below. */
  const SPEND_AWAY = (mode: string): ToolbarControl[] =>
    mode === "dest" || mode === "path"
      ? ALL.filter((c) => c !== "garrison" && c !== "recruit" && c !== "legend")
      : ALL;

  it("shows every control the mode allows — the wide layout is not otherwise changed", () => {
    for (const mode of ["idle", "dest", "path", "garrison"] as const) {
      expect(toolbarControls({ compact: false, mode, hasProgress: false, sendState: "sending" })).toEqual(SPEND_AWAY(mode));
      expect(toolbarControls({ compact: false, mode, hasProgress: true, sendState: "failed" })).toEqual(SPEND_AWAY(mode));
    }
  });

  /**
   * Silence takes no space here either (issue #887, playtest #885 obs 2).
   *
   * The status line is empty unless a submit is in flight or has failed, and an empty flex item
   * still holds a slot. The phone learned that at #518 — `withStatus` adds it only when there is
   * something to say — and the desktop branch returned the whole list unconditionally.
   *
   * Measured at 1280x800: planning any real route grows the plan group from 108px to ~246px, the
   * action row runs out, and the item that wraps to a second row is the status line at ZERO
   * pixels wide. The bar goes 94px -> 145px: 51px of map traded for an invisible element.
   */
  it("leaves the empty status line out while nothing is being sent", () => {
    for (const mode of ["idle", "dest", "path", "garrison"] as const) {
      expect(toolbarControls({ compact: false, mode, hasProgress: true, sendState: "idle" })).toEqual(
        SPEND_AWAY(mode).filter((c) => c !== "status")
      );
    }
  });

  it("brings it back the moment there is something to say", () => {
    for (const sendState of ["sending", "failed"] as const) {
      expect(
        toolbarControls({ compact: false, mode: "dest", hasProgress: true, sendState })
      ).toContain("status");
    }
  });

  it("keeps the phone and the desktop agreeing about it", () => {
    // One rule, both layouts — the shape #518 fixed on one side only.
    for (const compact of [true, false]) {
      expect(
        toolbarControls({ compact, mode: "idle", hasProgress: false, sendState: "idle" })
      ).not.toContain("status");
    }
  });
});

describe("toolbarControls and Reinforce (issue #709)", () => {
  it("leaves it out of every mode when NO ARMY is selected", () => {
    // #709 left it out whenever the order could not be taken; #827 narrowed that to "no subject
    // to reinforce". An army standing away from the capital still gets the control, disabled and
    // carrying its reason — toolbar.ts decides that part; presence is decided here.
    for (const compact of [true, false]) {
      for (const mode of ["idle", "dest", "path", "garrison"] as const) {
        const shown = toolbarControls({ compact, mode, hasProgress: false, sendState: "idle" });
        expect(shown).not.toContain("reinforce");
      }
    }
  });

  it("offers it for a selected army that cannot take the order either (#827)", () => {
    for (const compact of [true, false]) {
      const shown = toolbarControls({ compact, mode: "idle", hasProgress: false, sendState: "idle", armySelected: true });
      expect(shown).toContain("reinforce");
    }
  });

  it("offers it on desktop in every mode once an army stands at the capital", () => {
    for (const mode of ["idle", "dest", "path", "garrison"] as const) {
      const shown = toolbarControls({ compact: false, mode, hasProgress: false, sendState: "idle", armySelected: true });
      expect(shown).toContain("reinforce");
    }
  });

  it("keeps it beside the other spend action wherever both are shown", () => {
    const idle = toolbarControls({ compact: false, mode: "idle", hasProgress: false, sendState: "idle", armySelected: true });
    expect(idle.indexOf("reinforce")).toBe(idle.indexOf("recruit") + 1);
  });

  it("offers it on a phone while idle, and not once an order is in progress", () => {
    const idle = toolbarControls({ compact: true, mode: "idle", hasProgress: false, sendState: "idle", armySelected: true });
    expect(idle).toEqual(["zoom", "legend", "garrison", "recruit", "reinforce", "manualPath"]);
    // The same rule #195 applies to the other two spend actions: while a destination is owed,
    // the map is the interface.
    for (const mode of ["dest", "path", "garrison"] as const) {
      expect(toolbarControls({ compact: true, mode, hasProgress: true, sendState: "idle", armySelected: true }))
        .not.toContain("reinforce");
    }
  });
});

/**
 * The desktop action row gives up the spend actions while a march is being planned (issue #894,
 * playtest #892 obs 1).
 *
 * Selecting an army standing on its own capital adds Reinforce, and its 135px is what pushed
 * Confirm and Cancel onto a row of their own — on the most ordinary march there is, since the
 * capital is where new armies muster. Measured at 1280x800 with `54 hexes · ~3 ticks` planned:
 * the row wants 1,142px of items plus 45px of gaps against 1,261px available, and the bar goes
 * 94px -> 145px. Probed in the live page: hiding any ONE button leaves it at 145px; hiding
 * Garrison and Recruit together gives 94px, the same single row a selection away from the capital
 * already gets.
 *
 * Those two are the right pair on their own merits — they are the controls with nothing to do
 * with the plan in progress, which is #195's rule for the phone in this very mode. Reinforce
 * stays: it is about the army being commanded, and it is a control this mode is the only home
 * for, since selecting an army is what enters the mode (`OrderBuilder.enterMoveMode`) and
 * `cancel()` clears the selection again.
 */
describe("toolbarControls while a desktop march is planned (issue #894)", () => {
  const planning = (mode: "dest" | "path"): string[] =>
    toolbarControls({ compact: false, mode, hasProgress: true, sendState: "idle", armySelected: true });

  it("drops the two spend actions that are not about this plan", () => {
    for (const mode of ["dest", "path"] as const) {
      expect(planning(mode), mode).not.toContain("garrison");
      expect(planning(mode), mode).not.toContain("recruit");
    }
  });

  it("keeps everything the plan itself needs, and the one spend action about the army", () => {
    // Legend left in #972 — see the block below.
    for (const mode of ["dest", "path"] as const) {
      for (const kept of ["zoom", "hint", "reinforce", "manualPath", "undo", "confirm", "cancel"]) {
        expect(planning(mode), `${mode}/${kept}`).toContain(kept);
      }
    }
  });

  it("gives them straight back when the plan ends", () => {
    // Idle is one Cancel or Confirm away, and it is where these two belong.
    for (const mode of ["idle", "garrison"] as const) {
      const shown = toolbarControls({ compact: false, mode, hasProgress: false, sendState: "idle" });
      expect(shown, mode).toContain("garrison");
      expect(shown, mode).toContain("recruit");
    }
  });
});

/**
 * The desktop planning bar wrapped again (issue #972, playtest #971 obs 1): an army OFF its capital
 * (#830's blocked "Reinforce 50 · at capital", 211px) planning a march with a threat line (321px)
 * — the ordinary shape of any attack planned from the front — wanted ~1,514px against 1,261 at
 * 1280 and 1,381 at 1400, and Confirm and Cancel dropped to a second row (94px -> 145px).
 *
 * One saving was not enough: dropping the blocked Reinforce alone still leaves 1,298px. So two:
 * - Legend leaves the planning bar, the control with nothing to do with the plan (#195's rule,
 *   #894's pair); the drawer's Legend tab is one tap away, and a phone already drops it here.
 * - A BLOCKED Reinforce leaves it once a route is laid. It offers no action — its only content is
 *   the reason — and the reason moves to the floating sentence above the bar that the phone uses
 *   (#830), which costs the bar nothing. Only once a route is laid, because until then the move
 *   hint owns that spot and the bar (no route summary, no threat line) has the width for the
 *   button anyway. An enabled Reinforce (army on the capital) stays, as #894 ruled.
 */
describe("the desktop planning bar fits one row with a threat line (issue #972)", () => {
  /** The playtest's measured widths at 1400x900; gaps ~5px (#894's 45px across ten items). */
  const WIDTH: Record<string, number> = {
    zoom: 190, legend: 99, reinforce: 211, manualPath: 132, undo: 85, confirm: 103, cancel: 95, hint: 0
  };
  const PLAN = 237;
  const THREAT = 321;
  const GAP = 5;
  const rowWidth = (controls: string[]): number => {
    // The plan group (route summary + threat line) rides in the row beside the controls.
    const items = controls.map((c) => WIDTH[c] ?? 0).filter((w) => w > 0);
    const all = [...items, PLAN, THREAT];
    return all.reduce((a, b) => a + b, 0) + GAP * (all.length - 1);
  };
  const plan = (reinforceBlocked: boolean, hasProgress = true): string[] =>
    toolbarControls({ compact: false, mode: "dest", hasProgress, sendState: "idle", armySelected: true, reinforceBlocked });

  it("fits the 1,261px a 1280 viewport gives, for an army off its capital with a threat line", () => {
    expect(rowWidth(plan(true))).toBeLessThanOrEqual(1261);
  });

  it("drops Legend while planning, and gives it back at idle", () => {
    for (const mode of ["dest", "path"] as const) {
      expect(toolbarControls({ compact: false, mode, hasProgress: true, sendState: "idle", armySelected: true }))
        .not.toContain("legend");
    }
    expect(toolbarControls({ compact: false, mode: "idle", hasProgress: false, sendState: "idle" })).toContain("legend");
  });

  it("drops a blocked Reinforce once a route is laid — and only then", () => {
    expect(plan(true, true)).not.toContain("reinforce");
    // Before a route: the move hint owns the spot above the bar, and the button carries its reason.
    expect(plan(true, false)).toContain("reinforce");
  });

  it("keeps an enabled Reinforce, as #894 ruled", () => {
    expect(plan(false, true)).toContain("reinforce");
  });

  it("leaves the phone exactly as it was", () => {
    for (const mode of ["idle", "dest", "path", "garrison"] as const) {
      for (const hasProgress of [false, true]) {
        const base = { compact: true, mode, hasProgress, sendState: "idle" as const, armySelected: true };
        expect(toolbarControls({ ...base, reinforceBlocked: true }), `${mode}/${hasProgress}`)
          .toEqual(toolbarControls(base));
      }
    }
  });
});

describe("toolbarControls on a phone", () => {
  it("idle: navigation, the two actions, and the one toggle that is live while idle", () => {
    const shown = toolbarControls({ compact: true, mode: "idle", hasProgress: false, sendState: "idle" });
    expect(shown).toEqual(["zoom", "legend", "garrison", "recruit", "manualPath"]);
    // Confirm/Cancel/Undo really are disabled while idle, so hiding them costs the player
    // nothing and buys back the rows that were covering the map — #195's rationale, unchanged.
    for (const dead of ["confirm", "cancel", "undo"]) expect(shown).not.toContain(dead);
  });

  it("idle is the ONLY phone entry point Manual path can have (issue #510)", () => {
    // `path` mode is entered only by toggling manualPath, and manualPath was listed only in
    // `path` — a closed loop: the one control that reaches the mode was shown only to players
    // already in it, so the feature was unreachable on a phone in all four of its states.
    // Landscape does not rescue it either; COMPACT_MAX_WIDTH is 899 and a phone's long edge is
    // at most 844, so it stays compact in both orientations.
    const reachableFrom = (["idle", "dest", "garrison"] as const).filter((mode) =>
      toolbarControls({ compact: true, mode, hasProgress: false, sendState: "idle" }).includes("manualPath")
    );
    expect(reachableFrom).toEqual(["idle"]);
    // And it is never disabled (unlike Confirm/Undo/Cancel), which is exactly why #195's
    // "hidden because it would be disabled anyway" argument never covered this one control.
  });

  it("dest: the order's own controls and nothing else", () => {
    // The playtest's headline: a destination tap in the lower third hit a button instead of the
    // map. While a destination is owed, the map IS the interface — pinch, drag and double-tap
    // still pan and zoom, so the zoom cluster is a convenience the phone can spare here.
    const shown = toolbarControls({ compact: true, mode: "dest", hasProgress: false, sendState: "idle" });
    expect(shown).toEqual(["confirm", "cancel"]);
    for (const gone of ["zoom", "legend", "garrison", "recruit"]) expect(shown).not.toContain(gone);
    // Not the in-bar hint either: it reads "Move: select an army, then a destination", which is the
    // idle instruction. The floating hint above the bar carries the one that applies here.
    expect(shown).not.toContain("hint");
  });

  it("dest with a route laid: Undo appears, because now it does something", () => {
    expect(toolbarControls({ compact: true, mode: "dest", hasProgress: true, sendState: "idle" })).toEqual([
      "undo", "confirm", "cancel"
    ]);
  });

  it("path: keeps the waypoint controls, since that mode is built out of them", () => {
    expect(toolbarControls({ compact: true, mode: "path", hasProgress: true, sendState: "idle" })).toEqual([
      "manualPath", "undo", "confirm", "cancel"
    ]);
  });

  it("garrison keeps the in-bar hint — it is the one mode with no floating hint of its own", () => {
    expect(toolbarControls({ compact: true, mode: "garrison", hasProgress: false, sendState: "idle" })).toEqual([
      "hint", "cancel"
    ]);
  });

  it("keeps the status line out of the flow until a submit has something to say", () => {
    // An empty status line is still a flex item ~16px wide — at 390px that was enough to push
    // Recruit onto a row of its own, so silence must take no space.
    const idle = toolbarControls({ compact: true, mode: "idle", hasProgress: false, sendState: "idle" });
    expect(idle).not.toContain("status");
    for (const sendState of ["sending", "failed"] as const) {
      expect(toolbarControls({ compact: true, mode: "idle", hasProgress: false, sendState })).toContain("status");
    }
  });

  it("always offers a way out, and offers Confirm wherever there is anything to confirm", () => {
    // The spec's second required property, stated as a law rather than left to the case list
    // above — but stated at its true strength, which is not "Confirm and Cancel are never
    // dropped". Cancel is unconditional. Confirm belongs to the modes that have something
    // pending: dest and path build an order that Confirm submits, while a garrison tap queues
    // immediately and returns to idle, leaving nothing to confirm. `toolbar.ts` agrees
    // independently — `confirmBtn.disabled = !inMove` with `inMove = dest || path`, so Confirm is
    // inert in garrison mode whether or not it is on screen. Hiding an inert control is the same
    // reasoning the idle case uses.
    for (const mode of ["dest", "path", "garrison"] as const) {
      for (const hasProgress of [false, true]) {
        for (const sendState of ["idle", "sending", "failed"] as const) {
          const where = `${mode}/${hasProgress}/${sendState}`;
          const shown = toolbarControls({ compact: true, mode, hasProgress, sendState });
          expect(shown, where).toContain("cancel");
          // A biconditional, not a guarded `toContain`. The guarded form caught a Confirm
          // MISSING from dest or path perfectly well — the guard is true in those modes, so the
          // assertion ran. What it could not say is "and not otherwise": a Confirm ADDED to
          // garrison skipped the assertion entirely and left this law green, so the one test
          // stating the property did not state half of it. Verified both ways before writing
          // this down — under the old form that mutation fails 1 test, under this one it fails 2.
          expect(shown.includes("confirm"), where).toBe(mode !== "garrison");
        }
      }
    }
  });
});
