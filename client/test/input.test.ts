// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  animateTo,
  attachInput,
  Camera,
  FIT_MARGIN,
  fitScale,
  isTap,
  MAX_SCALE,
  MIN_SCALE,
  minScaleFor,
  pinchFactor,
  pointOnScreen,
  tapWaitsForDoubleTap,
  ZOOM_STEP,
  zoomKeepingCursor,
  zoomLimitsFor
} from "../src/input";
import type { TapCallbacks } from "../src/input";

describe("Camera", () => {
  it("zoomAt keeps the world point under the cursor fixed on screen", () => {
    const cam = new Camera(0, 0, 1);
    const worldBefore = { x: cam.x + 100 / cam.scale, y: cam.y + 50 / cam.scale };

    cam.zoomAt(100, 50, 2);

    const worldAfter = { x: cam.x + 100 / cam.scale, y: cam.y + 50 / cam.scale };
    expect(worldAfter.x).toBeCloseTo(worldBefore.x, 9);
    expect(worldAfter.y).toBeCloseTo(worldBefore.y, 9);
    expect(cam.scale).toBeCloseTo(2, 9);
  });

  it("zoomAt anchor preservation holds across repeated zooms", () => {
    const cam = new Camera(12, -4, 1.3);
    const anchor = { sx: 240, sy: 90 };
    const worldBefore = { x: cam.x + anchor.sx / cam.scale, y: cam.y + anchor.sy / cam.scale };

    cam.zoomAt(anchor.sx, anchor.sy, 2);
    cam.zoomAt(anchor.sx, anchor.sy, 0.5);
    cam.zoomAt(anchor.sx, anchor.sy, 3);

    const worldAfter = { x: cam.x + anchor.sx / cam.scale, y: cam.y + anchor.sy / cam.scale };
    expect(worldAfter.x).toBeCloseTo(worldBefore.x, 6);
    expect(worldAfter.y).toBeCloseTo(worldBefore.y, 6);
  });

  it("zoomAt clamps scale to the [0.25, 256] bounds", () => {
    const zoomedOut = new Camera(0, 0, 1);
    zoomedOut.zoomAt(0, 0, 0.0001);
    expect(zoomedOut.scale).toBeCloseTo(MIN_SCALE, 9);
    expect(zoomedOut.scale).toBeCloseTo(0.25, 9);

    const zoomedIn = new Camera(0, 0, 1);
    zoomedIn.zoomAt(0, 0, 100000);
    expect(zoomedIn.scale).toBeCloseTo(MAX_SCALE, 9);
    expect(zoomedIn.scale).toBeCloseTo(256, 9);
  });

  it("zoomAt does not change scale when already at a bound and zooming further out/in", () => {
    const cam = new Camera(0, 0, 0.25);
    cam.zoomAt(10, 10, 0.5);
    expect(cam.scale).toBeCloseTo(0.25, 9);
  });

  it("panBy moves the camera opposite to screen-space drag direction scaled by zoom", () => {
    const cam = new Camera(0, 0, 2);
    cam.panBy(20, -10);
    expect(cam.x).toBeCloseTo(-10, 9); // dragged right -> world scrolls left
    expect(cam.y).toBeCloseTo(5, 9); // dragged up -> world scrolls down
  });

  it("clamp prevents panning past world edges", () => {
    const cam = new Camera(1000, 1000, 1);
    cam.clamp(100, 100, 50, 50); // viewport shows 50 world units at scale 1
    expect(cam.x).toBeCloseTo(50, 9); // 100 - 50
    expect(cam.y).toBeCloseTo(50, 9);

    const cam2 = new Camera(-1000, -1000, 1);
    cam2.clamp(100, 100, 50, 50);
    expect(cam2.x).toBeCloseTo(0, 9);
    expect(cam2.y).toBeCloseTo(0, 9);
  });

  it("clamp centers the camera when the world is smaller than the viewport", () => {
    const cam = new Camera(999, -999, 1);
    cam.clamp(10, 10, 100, 100); // world is 10x10, viewport shows 100x100 at scale 1
    expect(cam.x).toBeCloseTo(-45, 9); // (10 - 100) / 2
    expect(cam.y).toBeCloseTo(-45, 9);
  });

  it("clamp accounts for the current zoom scale when computing the visible world extent", () => {
    const cam = new Camera(1000, 0, 4); // viewport of 400px at scale 4 shows 100 world units
    cam.clamp(100, 100, 400, 400);
    expect(cam.x).toBeCloseTo(0, 9);
  });
});

describe("pinchFactor", () => {
  it("returns the ratio of current to previous distance", () => {
    expect(pinchFactor(100, 150)).toBeCloseTo(1.5, 9);
    expect(pinchFactor(200, 100)).toBeCloseTo(0.5, 9);
  });

  it("guards against a zero previous distance", () => {
    expect(pinchFactor(0, 150)).toBe(1);
  });
});

describe("isTap", () => {
  it("classifies a short, near-stationary press+release as a tap", () => {
    expect(isTap(3, 150)).toBe(true);
  });

  it("rejects presses that moved too far", () => {
    expect(isTap(8, 150)).toBe(false);
    expect(isTap(50, 150)).toBe(false);
  });

  it("rejects presses that took too long", () => {
    expect(isTap(2, 300)).toBe(false);
    expect(isTap(2, 500)).toBe(false);
  });
});

describe("animateTo", () => {
  it("reaches the target exactly at ms elapsed, with a fake now", () => {
    let now = 1000;
    const cam = new Camera(0, 0, 1);
    const anim = animateTo(cam, { x: 10, y: -4, scale: 3 }, 150, () => now);

    const stillGoing = anim.step(now);
    expect(stillGoing).toBe(true);

    now = 1075; // halfway
    anim.step(now);
    expect(cam.x).toBeGreaterThan(0);
    expect(cam.x).toBeLessThan(10);

    now = 1150; // exactly ms elapsed
    const done = anim.step(now);
    expect(done).toBe(false);
    expect(cam.x).toBeCloseTo(10, 9);
    expect(cam.y).toBeCloseTo(-4, 9);
    expect(cam.scale).toBeCloseTo(3, 9);
  });

  it("eases monotonically toward the target (cubic out)", () => {
    let now = 0;
    const cam = new Camera(0, 0, 1);
    const anim = animateTo(cam, { x: 100, y: 0, scale: 1 }, 100, () => now);

    let prevX = cam.x;
    const samples = [0, 10, 25, 40, 60, 80, 100];
    for (const t of samples) {
      now = t;
      anim.step(now);
      expect(cam.x).toBeGreaterThanOrEqual(prevX);
      prevX = cam.x;
    }
    expect(cam.x).toBeCloseTo(100, 9);
  });

  it("does not overshoot past ms elapsed (clamps at the target)", () => {
    let now = 0;
    const cam = new Camera(0, 0, 1);
    const anim = animateTo(cam, { x: 50, y: 0, scale: 1 }, 100, () => now);
    anim.step(now);
    now = 500; // way past ms
    const done = anim.step(now);
    expect(done).toBe(false);
    expect(cam.x).toBeCloseTo(50, 9);
  });

  it("still reaches a (pre-)clamped target exactly at ms, even if something external rewrites cam mid-animation", () => {
    // Simulates the real driving loop: each animation frame calls step() then
    // renderer.syncCamera(), which runs Camera.clamp() and can rewrite cam.x/y again before the
    // next step() call. animateTo must not mistake that for user input and self-cancel — only an
    // explicit cancel() may stop it (see the "cancel()" test below). The target itself is assumed
    // already clamped by the caller (animateCameraTo in main.ts), which is what "clamped target"
    // means here.
    let now = 0;
    const cam = new Camera(0, 0, 1);
    const clampedTarget = { x: 50, y: 0, scale: 1 }; // stands in for an already-clamped target
    const anim = animateTo(cam, clampedTarget, 100, () => now);

    now = 25;
    anim.step(now);
    expect(cam.x).toBeGreaterThan(0);
    expect(cam.x).toBeLessThan(50);

    // A same-frame syncCamera()-style clamp rewrites cam between steps.
    cam.x = 12.5;

    now = 100;
    const done = anim.step(now);
    expect(done).toBe(false);
    expect(cam.x).toBeCloseTo(50, 9);
    expect(cam.scale).toBeCloseTo(1, 9);
  });

  it("cancel() makes subsequent step() calls return false without writing further", () => {
    let now = 0;
    const cam = new Camera(0, 0, 1);
    const anim = animateTo(cam, { x: 100, y: 0, scale: 1 }, 100, () => now);

    now = 25;
    anim.step(now);
    const xAfterFirstStep = cam.x;
    expect(xAfterFirstStep).toBeGreaterThan(0);
    expect(xAfterFirstStep).toBeLessThan(100);

    anim.cancel();

    now = 50;
    const result = anim.step(now);
    expect(result).toBe(false);
    // The cancelled step must not write at all — cam is left exactly where cancel() found it.
    expect(cam.x).toBe(xAfterFirstStep);

    // Cancellation sticks: further step() calls remain no-ops.
    now = 100;
    expect(anim.step(now)).toBe(false);
    expect(cam.x).toBe(xAfterFirstStep);
  });
});

describe("attachInput double-tap", () => {
  let el: HTMLDivElement;
  let cam: Camera;
  let taps: Array<{ x: number; y: number }>;
  let doubleTaps: Array<{ x: number; y: number }>;
  let detach: () => void;

  beforeEach(() => {
    vi.useFakeTimers();
    el = document.createElement("div");
    document.body.appendChild(el);
    cam = new Camera(0, 0, 1);
    taps = [];
    doubleTaps = [];
  });

  afterEach(() => {
    detach?.();
    el.remove();
    vi.useRealTimers();
  });

  function cb(): TapCallbacks {
    return {
      onTap(x, y) {
        taps.push({ x, y });
      },
      onDoubleTap(x, y) {
        doubleTaps.push({ x, y });
      },
      onChange() {}
    };
  }

  function tap(x: number, y: number, pointerId = 1): void {
    el.dispatchEvent(new PointerEvent("pointerdown", { clientX: x, clientY: y, pointerId, bubbles: true }));
    el.dispatchEvent(new PointerEvent("pointerup", { clientX: x, clientY: y, pointerId, bubbles: true }));
  }

  it("two taps 200ms/10px apart fire onDoubleTap once and onTap never", () => {
    detach = attachInput(el, cam, cb(), { shouldDelayTap: () => true });

    tap(100, 100);
    vi.advanceTimersByTime(200);
    tap(110, 108);

    // Let any pending single-tap timers (there should be none left) run out.
    vi.advanceTimersByTime(1000);

    expect(doubleTaps).toEqual([{ x: 110, y: 108 }]);
    expect(taps).toEqual([]);
  });

  it("two taps 400ms apart fire onTap twice, no onDoubleTap", () => {
    detach = attachInput(el, cam, cb(), { shouldDelayTap: () => true });

    tap(50, 50);
    vi.advanceTimersByTime(400);
    tap(50, 50);
    vi.advanceTimersByTime(400);

    expect(taps).toEqual([
      { x: 50, y: 50 },
      { x: 50, y: 50 }
    ]);
    expect(doubleTaps).toEqual([]);
  });

  it("shouldDelayTap()===false fires the single tap immediately with no delay", () => {
    detach = attachInput(el, cam, cb(), { shouldDelayTap: () => false });

    tap(20, 30);

    // No timer advance at all: the tap must already have fired synchronously.
    expect(taps).toEqual([{ x: 20, y: 30 }]);
    expect(doubleTaps).toEqual([]);
  });

  it("a second tap outside the 300ms window does not merge into a double-tap", () => {
    detach = attachInput(el, cam, cb(), { shouldDelayTap: () => true, singleTapDelayMs: 300 });

    tap(0, 0);
    vi.advanceTimersByTime(301);
    tap(0, 0);
    vi.advanceTimersByTime(400);

    expect(doubleTaps).toEqual([]);
    expect(taps).toEqual([
      { x: 0, y: 0 },
      { x: 0, y: 0 }
    ]);
  });

  it("a second pointer joining mid-press (pinch start) near a pending tap does not fire onDoubleTap", () => {
    detach = attachInput(el, cam, cb(), { shouldDelayTap: () => true });

    tap(50, 50); // completes a tap, arms a pendingTap near (50, 50)
    vi.advanceTimersByTime(50);

    // Pointer A goes down right on top of the pending tap's location...
    el.dispatchEvent(new PointerEvent("pointerdown", { clientX: 52, clientY: 52, pointerId: 2, bubbles: true }));
    // ...but pointer B joins before A lifts: two live pointers means this is a pinch, not a
    // second solo tap, and must never be read as completing a double-tap.
    el.dispatchEvent(new PointerEvent("pointerdown", { clientX: 90, clientY: 90, pointerId: 3, bubbles: true }));

    el.dispatchEvent(new PointerEvent("pointerup", { clientX: 52, clientY: 52, pointerId: 2, bubbles: true }));
    el.dispatchEvent(new PointerEvent("pointerup", { clientX: 90, clientY: 90, pointerId: 3, bubbles: true }));

    vi.advanceTimersByTime(1000);

    expect(doubleTaps).toEqual([]);
  });

  it("a second tap far from a pending tap fires the pending tap immediately instead of swallowing it, then the new tap fires on its own timer", () => {
    detach = attachInput(el, cam, cb(), { shouldDelayTap: () => true });

    tap(0, 0); // arms a pendingTap near (0, 0)
    vi.advanceTimersByTime(200);
    tap(200, 200); // > DOUBLE_TAP_MAX_DISTANCE_PX away: can never pair, must not discard the first tap

    // The first tap should have fired synchronously, right when the second pointerdown landed —
    // well before its own singleTapDelayMs timer would have elapsed.
    expect(taps).toEqual([{ x: 0, y: 0 }]);

    vi.advanceTimersByTime(400); // let the second tap's own pending-tap timer run out

    expect(taps).toEqual([
      { x: 0, y: 0 },
      { x: 200, y: 200 }
    ]);
    expect(doubleTaps).toEqual([]);
  });

  it("a stale pendingTap is dropped when shouldDelayTap() flips false before it fires", () => {
    let delay = true;
    detach = attachInput(el, cam, cb(), { shouldDelayTap: () => delay });

    tap(10, 10); // arms a pendingTap while delay is enabled
    delay = false;

    tap(10, 10); // shouldDelayTap() now false: fires immediately and must clear the stale pendingTap

    // Advance past the original pendingTap's timer window — it must not also fire its own onTap.
    vi.advanceTimersByTime(1000);

    expect(taps).toEqual([{ x: 10, y: 10 }]);
    expect(doubleTaps).toEqual([]);
  });
});

/**
 * While a destination is owed on a phone, double-tap placed the destination instead of zooming
 * (issue #967, playtest #965): main.ts disabled double-tap detection whenever the order builder
 * was busy, so a double-tap meant as "zoom here" was two taps, and the tap set the destination —
 * while toolbarLayout.ts had dropped the +/− cluster in that very mode on the promise that
 * double-tap still zooms.
 */
describe("tapWaitsForDoubleTap: which modes hold a tap back for a possible second (issue #967)", () => {
  let el: HTMLDivElement;
  let cam: Camera;
  let taps: Array<{ x: number; y: number }>;
  let doubleTaps: Array<{ x: number; y: number }>;
  let detach: () => void;

  beforeEach(() => {
    vi.useFakeTimers();
    el = document.createElement("div");
    document.body.appendChild(el);
    cam = new Camera(0, 0, 1);
    taps = [];
    doubleTaps = [];
  });

  afterEach(() => {
    detach?.();
    el.remove();
    vi.useRealTimers();
  });

  const cb = (): TapCallbacks => ({
    onTap: (x, y) => taps.push({ x, y }),
    onDoubleTap: (x, y) => doubleTaps.push({ x, y }),
    onChange() {}
  });
  const tap = (x: number, y: number): void => {
    el.dispatchEvent(new PointerEvent("pointerdown", { clientX: x, clientY: y, pointerId: 1, bubbles: true }));
    el.dispatchEvent(new PointerEvent("pointerup", { clientX: x, clientY: y, pointerId: 1, bubbles: true }));
  };

  it("a double-tap while a destination is owed zooms, and places no destination", () => {
    detach = attachInput(el, cam, cb(), { shouldDelayTap: () => tapWaitsForDoubleTap("dest", true) });

    tap(100, 100);
    vi.advanceTimersByTime(150);
    tap(104, 102);
    vi.advanceTimersByTime(1000);

    expect(doubleTaps).toEqual([{ x: 104, y: 102 }]);
    expect(taps).toEqual([]);
  });

  it("a single tap while a destination is owed still places it, once the double-tap window closes", () => {
    detach = attachInput(el, cam, cb(), { shouldDelayTap: () => tapWaitsForDoubleTap("dest", true) });

    tap(60, 70);
    expect(taps).toEqual([]);
    vi.advanceTimersByTime(300);

    expect(taps).toEqual([{ x: 60, y: 70 }]);
    expect(doubleTaps).toEqual([]);
  });

  it("idle with nothing selected waits, as before", () => {
    expect(tapWaitsForDoubleTap("idle", false)).toBe(true);
  });

  it("idle with a selection, manual path and garrison placement still fire at once", () => {
    // Manual path steps ONE adjacent hex at a time, and adjacent hexes are ~10px apart on a phone
    // at Home's zoom — well inside the 24px pairing distance — so two quick waypoint taps would
    // pair into a zoom. Pinch stays that mode's zoom.
    expect(tapWaitsForDoubleTap("idle", true)).toBe(false);
    expect(tapWaitsForDoubleTap("path", true)).toBe(false);
    expect(tapWaitsForDoubleTap("garrison", false)).toBe(false);
  });

  it("is what main.ts hands attachInput", () => {
    const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../src/main.ts"), "utf8");
    expect(src).toMatch(/shouldDelayTap: \(\) => tapWaitsForDoubleTap\(builder\.mode\.kind, store\.state\.selection !== null\)/);
  });
});

describe("zoom floor derived from world + viewport (issue #421)", () => {
  // World 2 on the phone the playtest used: 200x140 hexes, 390x734 canvas.
  const W = 200;
  const H = 140;
  const VW = 390;
  const VH = 734;

  /** Exactly what syncCamera does on every camera change: refit the floor, then pan-clamp. */
  const settle = (cam: Camera, w = W, h = H, vw = VW, vh = VH): void => {
    cam.fitTo(w, h, vw, vh);
    cam.clamp(w, h, vw, vh);
  };

  it("fit-to-screen is the binding axis, and the floor sits a stated margin below it", () => {
    expect(fitScale(W, H, VW, VH)).toBeCloseTo(390 / 200, 9); // width binds; 734/140 is far coarser
    expect(minScaleFor(W, H, VW, VH)).toBeCloseTo((390 / 200) * FIT_MARGIN, 9);
    // The whole point: nowhere near the old module constant.
    expect(minScaleFor(W, H, VW, VH)).toBeGreaterThan(MIN_SCALE * 6);
  });

  it("repeated zoom-out cannot shrink the world below the viewport", () => {
    const cam = new Camera(0, 0, 6);
    settle(cam);
    // Twelve taps of the − button: the playtest found frames 8 and 12 pixel-identical at a
    // thumbnail 50x35px inside a 390x734 canvas.
    for (let i = 0; i < 12; i++) {
      cam.zoomAt(VW / 2, VH / 2, 1 / ZOOM_STEP);
      settle(cam);
    }
    expect(cam.scale).toBeCloseTo(minScaleFor(W, H, VW, VH), 9);
    // The world still covers the viewport bar the stated margin — never a speck in black.
    expect(W * cam.scale).toBeGreaterThanOrEqual(VW * FIT_MARGIN - 1e-9);
  });

  it("fitTo lifts a camera already below the floor — a resize cannot strand it there", () => {
    const cam = new Camera(0, 0, MIN_SCALE);
    cam.fitTo(W, H, VW, VH);
    expect(cam.scale).toBeCloseTo(minScaleFor(W, H, VW, VH), 9);
    expect(cam.minScale).toBeCloseTo(minScaleFor(W, H, VW, VH), 9);
  });

  it("fitTo leaves clamp's pan-only contract intact — it never touches scale itself", () => {
    const cam = new Camera(999, -999, 1);
    cam.clamp(10, 10, 100, 100);
    expect(cam.scale).toBe(1); // clamp centers x/y and nothing else
  });

  it("a world whose own fit is coarse may still zoom out to it, past the old constant", () => {
    // 4000x3000 hexes: fit is 0.0975 px/hex, well under MIN_SCALE. Pinning the floor at 0.25
    // would forbid ever seeing the whole world.
    const floor = minScaleFor(4000, 3000, VW, VH);
    expect(floor).toBeLessThan(MIN_SCALE);
    const cam = new Camera(0, 0, 6);
    settle(cam, 4000, 3000);
    for (let i = 0; i < 30; i++) {
      cam.zoomAt(VW / 2, VH / 2, 1 / ZOOM_STEP);
      settle(cam, 4000, 3000);
    }
    expect(cam.scale).toBeCloseTo(floor, 9);
  });

  it("a small world in a big viewport gets a correspondingly high floor", () => {
    // 40x30 in 1280x800: fit is 26.7 px/hex. The floor follows the world, not a constant.
    expect(minScaleFor(40, 30, 1280, 800)).toBeCloseTo(Math.min(1280 / 40, 800 / 30) * FIT_MARGIN, 9);
  });

  it("a viewport with no size yet falls back to the module constant, never a zero floor", () => {
    // Pre-layout (and any degenerate world), so that scale can never be driven to 0 or NaN.
    expect(minScaleFor(W, H, 0, 0)).toBe(MIN_SCALE);
    expect(minScaleFor(0, 0, VW, VH)).toBe(MIN_SCALE);
  });

  it("zoomLimitsFor reports what the ± buttons still have left to do", () => {
    const floor = minScaleFor(W, H, VW, VH);
    expect(zoomLimitsFor(floor, floor)).toEqual({ atMin: true, atMax: false });
    expect(zoomLimitsFor(floor * 1.6, floor)).toEqual({ atMin: false, atMax: false });
    expect(zoomLimitsFor(MAX_SCALE, floor)).toEqual({ atMin: false, atMax: true });
    // Floating-point drift from a chain of multiplications must still read as "bottomed out".
    expect(zoomLimitsFor(floor * (1 - 1e-12), floor).atMin).toBe(true);
  });
});

describe("pointOnScreen (issue #750)", () => {
  // The predicate main.ts's camera-follow has always used, extracted so it can be tested at all:
  // it lived as a closure inside main.ts, which is why nothing could pin the behaviour around it.
  const pose = { x: 100, y: 50, scale: 10 }; // 10 px/hex, viewport 800x600 -> 80x60 hexes of world

  it("is true for a point inside the viewport and false past each edge", () => {
    expect(pointOnScreen({ x: 140, y: 80 }, pose, 800, 600)).toBe(true);
    expect(pointOnScreen({ x: 99, y: 80 }, pose, 800, 600)).toBe(false);   // left
    expect(pointOnScreen({ x: 181, y: 80 }, pose, 800, 600)).toBe(false);  // right
    expect(pointOnScreen({ x: 140, y: 49 }, pose, 800, 600)).toBe(false);  // above
    expect(pointOnScreen({ x: 140, y: 111 }, pose, 800, 600)).toBe(false); // below
  });

  it("counts the exact edges as on screen", () => {
    expect(pointOnScreen({ x: 100, y: 50 }, pose, 800, 600)).toBe(true);
    expect(pointOnScreen({ x: 180, y: 110 }, pose, 800, 600)).toBe(true);
  });

  it("shrinks the window as the scale grows — the case #750 is about", () => {
    // The same point, 40 hexes east: on screen at 10 px/hex, off it at 96.
    const far = { x: 140, y: 55 };
    expect(pointOnScreen(far, { x: 100, y: 50, scale: 10 }, 800, 600)).toBe(true);
    expect(pointOnScreen(far, { x: 100, y: 50, scale: 96 }, 800, 600)).toBe(false);
  });
});

describe("zoomKeepingCursor (issue #750)", () => {
  // The camera followed a cursor that MOVED and nothing brought it back when a ZOOM left it
  // behind: onCursor is the only path that recentres, and zooming never calls it. Two runs that
  // walked the cursor 27 hexes apart and then zoomed to maximum produced byte-identical frames,
  // because the zoom centred on the viewport, not on the cursor.
  const zoomed = { x: 100, y: 50, scale: 96 };

  it("leaves the zoom alone when no cursor is live", () => {
    expect(zoomKeepingCursor(zoomed, null, 800, 600)).toEqual(zoomed);
  });

  it("leaves the zoom alone when the cursor survives it on screen", () => {
    expect(zoomKeepingCursor(zoomed, { x: 103, y: 52 }, 800, 600)).toEqual(zoomed);
  });

  it("centres on the cursor when the zoom would lose it", () => {
    const kept = zoomKeepingCursor(zoomed, { x: 172.5, y: 46.5 }, 800, 600);

    expect(kept.scale).toBe(zoomed.scale);
    expect(pointOnScreen({ x: 172.5, y: 46.5 }, kept, 800, 600)).toBe(true);
    // Centred, not merely nudged into view: the cursor is the thing the player is looking for.
    expect(kept.x).toBeCloseTo(172.5 - 800 / 2 / 96, 6);
    expect(kept.y).toBeCloseTo(46.5 - 600 / 2 / 96, 6);
  });

  it("keeps the zoom's own scale, whatever it does with the position", () => {
    for (const scale of [0.25, 6, 96, 256]) {
      expect(zoomKeepingCursor({ x: 0, y: 0, scale }, { x: 900, y: 900 }, 800, 600).scale).toBe(scale);
    }
  });
});
