import { describe, expect, it } from "vitest";
import type { Meta, TickEvent } from "../src/net";
import { Store } from "../src/store";
import { LAST_STEP, Tutorial } from "../src/tutorial";
import { syncTutorialToTicks } from "../src/tutorialTicks";

// Only the tick number matters here; the rest of meta is never read on this path.
function meta(tick: number): Meta {
  return { tick, chunksX: 1, chunksY: 1, empires: [], me: null } as unknown as Meta;
}

const realTick = (tick: number): TickEvent => ({
  type: "tick_completed",
  tick,
  changedChunks: [],
  perEmpire: { "1": { income: 15, upkeep: 5, hexesGained: 2, hexesLost: 0, notes: [], events: [] } }
});

const checkpoint = (tick: number): TickEvent => ({
  type: "tick_completed",
  tick,
  changedChunks: [],
  checkpoint: true,
  perEmpire: {
    "3": { income: 0, upkeep: 0, hexesGained: 0, hexesLost: 0, notes: ["respawn"], events: [{ type: "empire_created", empireId: 3 }] }
  }
});

/** A session parked on the terminal card ("Come back after the next tick"), wired as main.ts wires it. */
function onTerminalCard(startTick: number, lastReport?: TickEvent): { store: Store; tutorial: Tutorial } {
  const store = new Store();
  store.setMeta(meta(startTick));
  if (lastReport) store.seedReport(lastReport);
  const tutorial = new Tutorial(false);
  tutorial.handle("orders-sent");
  // Shape-independent: the tutorial's card count and state fields move (#860, #938).
  expect(tutorial.state).toMatchObject({ step: LAST_STEP, visible: true, tickSeen: false });
  syncTutorialToTicks(store, tutorial);
  return { store, tutorial };
}

describe("the terminal card hears ticks that ran, not checkpoints (#594, #939 review)", () => {
  it("a real tick flips the card, as #594 requires", () => {
    const { store, tutorial } = onTerminalCard(21, realTick(21));

    store.applyTick(realTick(22));

    expect(tutorial.state.tickSeen).toBe(true);
  });

  // The review's defect: anyone's spawn moves meta.tick 21 -> 22, and the card said "That was a
  // tick — your color spread" under a countdown that said the tick had not happened.
  it("someone else's spawn does not claim a tick ran — until the real one does", () => {
    const { store, tutorial } = onTerminalCard(21, realTick(21));

    store.applyTick(checkpoint(22));
    expect(store.state.meta!.tick).toBe(22);
    expect(tutorial.state.tickSeen).toBe(false);

    store.applyTick(realTick(23));
    expect(tutorial.state.tickSeen).toBe(true);
  });

  // The 60s poll fallback carries meta only: a checkpoint's tick number can arrive with no event.
  it("a checkpoint's tick number reaching the client through meta alone does not flip it", () => {
    const { store, tutorial } = onTerminalCard(21, realTick(21));

    store.setMeta(meta(22));

    expect(tutorial.state.tickSeen).toBe(false);
  });

  // Booting while meta.tick is a checkpoint's number: the history seed's newest REAL tick is older
  // than meta.tick, and landing after the wiring it must not read as news.
  it("the startup history seed does not flip it, even under a checkpoint-numbered meta", () => {
    const { store, tutorial } = onTerminalCard(22);

    store.seedReport(realTick(21));

    expect(tutorial.state.tickSeen).toBe(false);
  });

  // A world reset (issue #951) is not a tick that ran either: the row a regenerate or restart
  // writes carries `reset`, and seeding it must not tell the card a tick came.
  it("a world reset's row does not flip it", () => {
    const { store, tutorial } = onTerminalCard(21, realTick(21));

    store.seedReport({ type: "tick_completed", tick: 22, changedChunks: [], perEmpire: {}, reset: "regenerate" });

    expect(tutorial.state.tickSeen).toBe(false);
  });

  it("a fresh world's first spawn, with no real report to fold into, does not flip it", () => {
    const { store, tutorial } = onTerminalCard(0);

    store.applyTick(checkpoint(1));

    expect(tutorial.state.tickSeen).toBe(false);
  });

  // A real tick caught only while disconnected reaches the story through the reconnect's history
  // refresh (seedReport) — that is where the card now hears it.
  it("a real tick that arrives through the history refresh flips it", () => {
    const { store, tutorial } = onTerminalCard(21, realTick(21));

    store.setMeta(meta(22));
    store.seedReport(realTick(22));

    expect(tutorial.state.tickSeen).toBe(true);
  });
});
