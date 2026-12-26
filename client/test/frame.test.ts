import { describe, expect, it } from "vitest";
import { coalesceToFrame } from "../src/frame";

/** Fake requestAnimationFrame: collects callbacks; flush() runs one queued frame. */
function fakeRaf(): { raf: (cb: () => void) => void; flush: () => void; queued: () => number } {
  const callbacks: Array<() => void> = [];
  return {
    raf: (cb) => {
      callbacks.push(cb);
    },
    flush: () => {
      const batch = callbacks.splice(0);
      for (const cb of batch) cb();
    },
    queued: () => callbacks.length
  };
}

describe("coalesceToFrame", () => {
  it("coalesces every schedule() before the frame into a single run", () => {
    const { raf, flush } = fakeRaf();
    let runs = 0;
    const schedule = coalesceToFrame(() => runs++, raf);

    schedule();
    schedule();
    schedule();
    expect(runs).toBe(0); // nothing until the frame fires

    flush();
    expect(runs).toBe(1);
  });

  it("only ever queues one frame callback at a time", () => {
    const { raf, queued } = fakeRaf();
    const schedule = coalesceToFrame(() => {}, raf);

    schedule();
    schedule();
    expect(queued()).toBe(1);
  });

  it("schedules again after the frame has run", () => {
    const { raf, flush } = fakeRaf();
    let runs = 0;
    const schedule = coalesceToFrame(() => runs++, raf);

    schedule();
    flush();
    schedule();
    flush();
    expect(runs).toBe(2);
  });

  it("a schedule() from inside run() queues a fresh frame (flag clears before run)", () => {
    const { raf, flush, queued } = fakeRaf();
    let runs = 0;
    const schedule = coalesceToFrame(() => {
      runs++;
      if (runs === 1) schedule();
    }, raf);

    schedule();
    flush();
    expect(runs).toBe(1);
    expect(queued()).toBe(1);

    flush();
    expect(runs).toBe(2);
  });
});
