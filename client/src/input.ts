/**
 * Pure camera math + Pointer Events wiring for the map view.
 *
 * Coordinate model: the world is measured in hex units (1 world unit == 1
 * hex column/row). `Camera.x`/`Camera.y` is the world coordinate visible at
 * screen-space (0, 0); `Camera.scale` is screen pixels per world unit
 * (== screen pixels per hex). So:
 *
 *   screenX = (worldX - camera.x) * camera.scale
 *   worldX  = camera.x + screenX / camera.scale
 */

/**
 * Absolute fallback floor, used only when the world or viewport has no usable size yet
 * (pre-layout, or a degenerate world). The REAL floor is per-world and per-viewport — see
 * [minScaleFor]. A fixed constant was the whole defect in issue #421: on a 200x140 world in a
 * 390x734 canvas it let the map shrink to 50x35px, under 1% of the canvas, so roughly four and a
 * half of the − button's notches bought nothing but black.
 */
export const MIN_SCALE = 0.25;
export const MAX_SCALE = 256;
/** Multiplier the zoom in/out buttons apply per click (see ui/toolbar.ts). */
export const ZOOM_STEP = 1.6;
/**
 * How far below exact fit-to-screen the floor sits, so the fully-zoomed-out view shows a thin
 * band of background around the world — the visual proof that this IS all of it. Small on
 * purpose: at 0.9 the slack is about half a − notch (ZOOM_STEP is 1.6), far too little to be
 * mistaken for more range.
 */
export const FIT_MARGIN = 0.9;

/**
 * Scale (px per hex) at which the whole world exactly fills the viewport on its binding axis.
 * This is precisely the scale at which [Camera.clamp] flips from edge-clamping to centering, so
 * deriving the zoom floor from it keeps the two rules describing the same picture.
 */
export function fitScale(worldW: number, worldH: number, viewW: number, viewH: number): number {
  return Math.min(viewW / worldW, viewH / worldH);
}

/**
 * The zoom floor for this world in this viewport: fit-to-screen, minus [FIT_MARGIN].
 *
 * Deliberately NOT bounded below by [MIN_SCALE]. A world too big to fit at 0.25 px/hex must still
 * be allowed out to its own fit — pinning the floor at a constant would forbid ever seeing all of
 * it. [MIN_SCALE] survives only as the answer for a viewport or world with no size yet, where the
 * division would otherwise hand back 0, Infinity, or NaN.
 */
export function minScaleFor(worldW: number, worldH: number, viewW: number, viewH: number): number {
  if (worldW <= 0 || worldH <= 0 || viewW <= 0 || viewH <= 0) return MIN_SCALE;
  return fitScale(worldW, worldH, viewW, viewH) * FIT_MARGIN;
}

/**
 * Whether the ± buttons still have anywhere to go, so the toolbar can disable the one that
 * doesn't (issue #421: the floor was enforced but silent — the − button stayed enabled and kept
 * accepting taps that produced pixel-identical frames).
 *
 * The epsilon matters: `scale` arrives from a chain of multiplications by 1/ZOOM_STEP and lands a
 * few ulps off the floor, which would leave the button enabled forever at the very bottom.
 */
export function zoomLimitsFor(scale: number, minScale: number): { atMin: boolean; atMax: boolean } {
  const EPS = 1e-9;
  return { atMin: scale <= minScale * (1 + EPS), atMax: scale >= MAX_SCALE * (1 - EPS) };
}

/** Distance (px) below which a press+release still counts as a tap. */
const TAP_MAX_DISTANCE_PX = 8;
/** Duration (ms) below which a press+release still counts as a tap. */
const TAP_MAX_DURATION_MS = 300;
/** Distance (px) within which a second pointerdown counts as completing a double-tap. */
const DOUBLE_TAP_MAX_DISTANCE_PX = 24;
/** Default window (ms) a completed tap waits for a follow-up tap before firing onTap. */
const DEFAULT_SINGLE_TAP_DELAY_MS = 300;

function clampNum(v: number, lo: number, hi: number): number {
  return Math.min(Math.max(v, lo), hi);
}

export class Camera {
  x: number;
  y: number;
  /** Screen pixels per world unit (per hex). */
  scale: number;
  /**
   * The zoom floor currently in force, maintained by [fitTo] from world + viewport size. Held as
   * state rather than recomputed per call site because [zoomAt] and [clampScale] must agree on it
   * by construction — the free `clampScale(s)` this replaced read module constants, which is how
   * the bound and the button state drifted apart (#421). Starts at the fallback so a camera that
   * has never been fitted still behaves.
   */
  minScale: number = MIN_SCALE;

  constructor(x = 0, y = 0, scale = 1) {
    this.x = x;
    this.y = y;
    this.scale = scale;
  }

  /**
   * Recomputes [minScale] for this world and viewport and lifts `scale` up to it if it now sits
   * below — which a resize can cause without the user touching the zoom at all.
   *
   * Deliberately separate from [clamp]: clamp is pure pan-clamping, and its callers (animation
   * targets, scratch poses) depend on it leaving scale alone. Anything that clamps a LIVE camera
   * calls both, in this order — see MapRenderer.syncCamera.
   */
  fitTo(worldW: number, worldH: number, viewW: number, viewH: number): void {
    this.minScale = minScaleFor(worldW, worldH, viewW, viewH);
    this.scale = this.clampScale(this.scale);
  }

  /**
   * Clamps `s` to [[minScale], MAX_SCALE] — the same bound [zoomAt] enforces, as a method so
   * callers computing a target scale up front (the zoom buttons, double-tap) read this camera's
   * live floor instead of a module constant.
   */
  clampScale(s: number): number {
    return clampNum(s, this.minScale, MAX_SCALE);
  }

  /** Pans by a screen-space pixel delta (e.g. a pointer drag delta). */
  panBy(dx: number, dy: number): void {
    this.x -= dx / this.scale;
    this.y -= dy / this.scale;
  }

  /**
   * Multiplies scale by `factor` (clamped to [[minScale], MAX_SCALE]) while
   * keeping the world point currently under screen point (screenX, screenY)
   * fixed on screen.
   */
  zoomAt(screenX: number, screenY: number, factor: number): void {
    const worldX = this.x + screenX / this.scale;
    const worldY = this.y + screenY / this.scale;

    const newScale = this.clampScale(this.scale * factor);
    this.scale = newScale;

    this.x = worldX - screenX / newScale;
    this.y = worldY - screenY / newScale;
  }

  /**
   * Clamps the camera so the viewport (viewW x viewH screen px, at the
   * current scale) cannot pan past the world edges (worldW x worldH world
   * units). If the visible world extent is larger than the world itself
   * (zoomed out past the whole map, or a tiny map), centers the camera on
   * that axis instead of clamping to an empty range.
   */
  clamp(worldW: number, worldH: number, viewW: number, viewH: number): void {
    const viewWorldW = viewW / this.scale;
    const viewWorldH = viewH / this.scale;

    this.x = viewWorldW >= worldW ? (worldW - viewWorldW) / 2 : clampNum(this.x, 0, worldW - viewWorldW);
    this.y = viewWorldH >= worldH ? (worldH - viewWorldH) / 2 : clampNum(this.y, 0, worldH - viewWorldH);
  }
}

/** Cubic ease-out: fast start, slow finish. Monotonically increasing on t in [0, 1]. */
function easeOutCubic(t: number): number {
  const inv = 1 - t;
  return 1 - inv * inv * inv;
}

/** A camera pose: the world point at the viewport's top-left corner, and px per world unit. */
export interface CameraPose {
  x: number;
  y: number;
  scale: number;
}

/**
 * Whether a world point falls inside the viewport for a camera pose (issue #750).
 *
 * Extracted from main.ts, where it was a closure and therefore untestable — which is why the
 * behaviour around it had no coverage at all. Edges count as on screen: a point exactly at the
 * corner is visible, and treating it otherwise would fly the camera for a hex the player can see.
 */
export function pointOnScreen(
  point: { x: number; y: number },
  pose: CameraPose,
  viewW: number,
  viewH: number
): boolean {
  const sx = (point.x - pose.x) * pose.scale;
  const sy = (point.y - pose.y) * pose.scale;
  return sx >= 0 && sy >= 0 && sx <= viewW && sy <= viewH;
}

/**
 * A zoom that does not lose the keyboard cursor (issue #750).
 *
 * The camera followed a cursor that MOVED — `onCursor` recentres whenever the new hex is off
 * screen — but nothing brought it back when a ZOOM left the cursor behind, because zooming never
 * consults the cursor at all. Playtest #749 walked the cursor to two hexes 27 apart, zoomed to
 * maximum after each, and got byte-identical frames: the zoom centres on the viewport, so the
 * view is the same wherever the cursor is.
 *
 * Only when the zoom would actually lose it. A cursor that survives the zoom on screen is left
 * where it is, for the reason the follow rule itself gives: moving the camera under a player who
 * can already see what they are pointing at fights them.
 */
export function zoomKeepingCursor(
  zoomed: CameraPose,
  cursor: { x: number; y: number } | null,
  viewW: number,
  viewH: number
): CameraPose {
  if (cursor === null || pointOnScreen(cursor, zoomed, viewW, viewH)) return zoomed;
  return {
    x: cursor.x - viewW / 2 / zoomed.scale,
    y: cursor.y - viewH / 2 / zoomed.scale,
    scale: zoomed.scale
  };
}

/** A running (or finished/cancelled) animateTo animation. */
export interface CameraAnimation {
  /**
   * Call on every animation frame with the current timestamp (same units as
   * the `now()` passed to animateTo). Writes `cam.x`/`cam.y`/`cam.scale` and
   * returns `true` while the animation should keep being stepped, `false`
   * once it's done (target reached, written exactly) or cancelled. A step
   * called after `cancel()` is a no-op that returns `false` without writing.
   */
  step(t: number): boolean;
  /**
   * Marks the animation cancelled: every subsequent `step()` call becomes a
   * no-op returning `false`. Cancellation is always explicit — the caller
   * (typically whatever's driving the ticker) decides when user input or a
   * newer animation should take over; animateTo itself never infers
   * cancellation from `cam`'s state (an incidental external write to `cam`
   * between steps — e.g. Camera.clamp() run from the same frame's
   * syncCamera() — is not cancellation and must not stop the animation).
   */
  cancel(): void;
}

/**
 * Builds a `CameraAnimation` that eases `cam` from its current pose toward
 * `target` over `ms` milliseconds, using `now()` as the clock (so callers —
 * and tests — control time).
 */
export function animateTo(
  cam: Camera,
  target: { x: number; y: number; scale: number },
  ms: number,
  now: () => number
): CameraAnimation {
  const start = { x: cam.x, y: cam.y, scale: cam.scale };
  const startTime = now();
  let cancelled = false;

  function step(t: number): boolean {
    if (cancelled) return false;

    const elapsed = t - startTime;
    const rawT = ms <= 0 ? 1 : clampNum(elapsed / ms, 0, 1);
    const eased = easeOutCubic(rawT);

    cam.x = start.x + (target.x - start.x) * eased;
    cam.y = start.y + (target.y - start.y) * eased;
    cam.scale = start.scale + (target.scale - start.scale) * eased;

    return rawT < 1;
  }

  function cancel(): void {
    cancelled = true;
  }

  return { step, cancel };
}

/** Ratio of current to previous pinch distance; guards a zero previous distance. */
export function pinchFactor(prevDist: number, currDist: number): number {
  if (prevDist === 0) return 1;
  return currDist / prevDist;
}

/** True when a press+release with the given total movement and duration counts as a tap. */
export function isTap(distancePx: number, durationMs: number): boolean {
  return distancePx < TAP_MAX_DISTANCE_PX && durationMs < TAP_MAX_DURATION_MS;
}

/**
 * Tap callbacks for attachInput. `onDoubleTap` fires instead of two
 * `onTap`s when a second completed tap (a full solo press+release, same
 * <8px/<300ms gate as isTap) lands within
 * `AttachInputOptions.singleTapDelayMs` and `DOUBLE_TAP_MAX_DISTANCE_PX` of
 * a still-pending single tap (see attachInput's doc comment).
 */
export interface TapCallbacks {
  onTap(screenX: number, screenY: number): void;
  onDoubleTap(screenX: number, screenY: number): void;
  onChange(): void;
}

/** @deprecated Use TapCallbacks — kept as an alias so older imports keep compiling. */
export type InputCallbacks = TapCallbacks;

export interface AttachInputOptions {
  /**
   * How long (ms) a completed single tap waits for a follow-up tap before
   * firing `onTap`. Also the window a second pointerdown has to land in to
   * count as completing a double-tap. Defaults to 300.
   */
  singleTapDelayMs?: number;
  /**
   * Whether a completed tap should be held back at all to wait for a
   * possible second tap. When this returns false, `onTap` fires immediately
   * on press+release and double-tap detection is disabled — for contexts
   * where a delayed tap would feel laggy and a double-tap would misfire (e.g.
   * manual-path waypoints, see [tapWaitsForDoubleTap]). Defaults to always
   * delaying (double-tap enabled).
   */
  shouldDelayTap?: () => boolean;
}

interface Point {
  x: number;
  y: number;
}

function distance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function midpoint(a: Point, b: Point): Point {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

/**
 * Wires Pointer Events (mouse + touch, unified) on `el` to `cam`:
 * single-pointer drag pans, wheel zooms at the cursor, two-pointer pinch
 * zooms at the midpoint, and a short/near-stationary press+release fires
 * `onTap` — or, if a matching tap follows quickly enough (see
 * AttachInputOptions), `onDoubleTap` instead of either tap's `onTap`.
 * Returns a detach function.
 */
export function attachInput(el: HTMLElement, cam: Camera, cb: TapCallbacks, opts: AttachInputOptions = {}): () => void {
  const singleTapDelayMs = opts.singleTapDelayMs ?? DEFAULT_SINGLE_TAP_DELAY_MS;
  const shouldDelayTap = opts.shouldDelayTap ?? (() => true);

  const pointers = new Map<number, Point>();
  let pressStart: { x: number; y: number; time: number } | null = null;
  let pressTraveled = 0;
  let pinchDist = 0;

  /** A completed tap waiting out singleTapDelayMs in case a second tap arrives to pair with it. */
  let pendingTap: { x: number; y: number; timer: ReturnType<typeof setTimeout> } | null = null;

  function clearPendingTap(): void {
    if (pendingTap) {
      clearTimeout(pendingTap.timer);
      pendingTap = null;
    }
  }

  function pointFromEvent(ev: PointerEvent): Point {
    const rect = el.getBoundingClientRect();
    return { x: ev.clientX - rect.left, y: ev.clientY - rect.top };
  }

  function onPointerDown(ev: PointerEvent): void {
    el.setPointerCapture?.(ev.pointerId);
    const p = pointFromEvent(ev);
    pointers.set(ev.pointerId, p);

    if (pointers.size === 1) {
      // A pending tap is waiting out singleTapDelayMs in case this new press pairs with it into a
      // double-tap. If this press lands beyond DOUBLE_TAP_MAX_DISTANCE_PX, it can never pair (see
      // endPointer's matching distance check), so let the pending tap resolve as a normal single
      // tap right now rather than silently discarding it when a later distance check fails —
      // otherwise a second, distant quick tap would swallow the first tap's onTap entirely.
      if (pendingTap && distance(p, pendingTap) >= DOUBLE_TAP_MAX_DISTANCE_PX) {
        const { x, y } = pendingTap;
        clearPendingTap();
        cb.onTap(x, y);
      }
      pressStart = { x: p.x, y: p.y, time: performance.now() };
      pressTraveled = 0;
    } else {
      // A second (or later) pointer joined mid-gesture: this is no longer a tap (and, per
      // endPointer's wasSinglePress check below, can't pair into a double-tap either — a second
      // finger joining while another is already down is a pinch, not a second tap).
      pressStart = null;
      if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        pinchDist = distance(a, b);
      }
    }
  }

  function onPointerMove(ev: PointerEvent): void {
    if (!pointers.has(ev.pointerId)) return;
    const prev = pointers.get(ev.pointerId) as Point;
    const p = pointFromEvent(ev);
    pointers.set(ev.pointerId, p);

    if (pointers.size === 1) {
      const dx = p.x - prev.x;
      const dy = p.y - prev.y;
      pressTraveled += Math.hypot(dx, dy);
      cam.panBy(dx, dy);
      cb.onChange();
    } else if (pointers.size >= 2) {
      const [a, b] = [...pointers.values()];
      const currDist = distance(a, b);
      const mid = midpoint(a, b);
      cam.zoomAt(mid.x, mid.y, pinchFactor(pinchDist, currDist));
      pinchDist = currDist;
      cb.onChange();
    }
  }

  function endPointer(ev: PointerEvent): void {
    const wasSinglePress = pointers.size === 1 && pressStart !== null;
    const p = pointers.get(ev.pointerId) ?? pointFromEvent(ev);
    pointers.delete(ev.pointerId);
    el.releasePointerCapture?.(ev.pointerId);

    if (wasSinglePress && pressStart) {
      const duration = performance.now() - pressStart.time;
      // isTap's <8px/<300ms gate mirrors what a double-tap's *second* half must also satisfy —
      // a pinch (a second pointer joining mid-press) already fails wasSinglePress above, so it
      // can never reach here, and a slow/dragged press can't pair either.
      if (isTap(pressTraveled, duration)) {
        if (!shouldDelayTap()) {
          // Delay disabled (e.g. mid order-building): fire immediately, and drop any pendingTap
          // left over from before shouldDelayTap() flipped false — it's stale and must not pair
          // with, or block, this or a future tap.
          clearPendingTap();
          cb.onTap(p.x, p.y);
        } else if (pendingTap && distance(p, pendingTap) < DOUBLE_TAP_MAX_DISTANCE_PX) {
          clearPendingTap();
          cb.onDoubleTap(p.x, p.y);
        } else {
          clearPendingTap();
          const { x, y } = p;
          pendingTap = {
            x,
            y,
            timer: setTimeout(() => {
              pendingTap = null;
              cb.onTap(x, y);
            }, singleTapDelayMs)
          };
        }
      }
    }

    if (pointers.size < 2) {
      pinchDist = 0;
    }
    if (pointers.size === 0) {
      pressStart = null;
      pressTraveled = 0;
    }
  }

  function onPointerCancel(ev: PointerEvent): void {
    pointers.delete(ev.pointerId);
    pressStart = null;
    pressTraveled = 0;
    pinchDist = 0;
  }

  function onWheel(ev: WheelEvent): void {
    ev.preventDefault();
    const rect = el.getBoundingClientRect();
    const x = ev.clientX - rect.left;
    const y = ev.clientY - rect.top;
    const factor = Math.pow(1.1, -ev.deltaY / 100);
    cam.zoomAt(x, y, factor);
    cb.onChange();
  }

  el.addEventListener("pointerdown", onPointerDown);
  el.addEventListener("pointermove", onPointerMove);
  el.addEventListener("pointerup", endPointer);
  el.addEventListener("pointercancel", onPointerCancel);
  el.addEventListener("wheel", onWheel, { passive: false });

  return () => {
    clearPendingTap();
    el.removeEventListener("pointerdown", onPointerDown);
    el.removeEventListener("pointermove", onPointerMove);
    el.removeEventListener("pointerup", endPointer);
    el.removeEventListener("pointercancel", onPointerCancel);
    el.removeEventListener("wheel", onWheel);
  };
}

/**
 * Whether a tap in this order-builder mode is held back for a possible second tap — i.e. whether
 * double-tap zooms here (main.ts's `shouldDelayTap`).
 *
 * Idle with nothing selected, as it always was. And `dest` — a destination is owed — since issue
 * #967 (playtest #965): toolbarLayout.ts drops the +/− cluster on a phone in that mode on the
 * promise that double-tap still zooms, and it did not — detection was off whenever the builder was
 * busy, so a double-tap meant as "zoom here" was two taps and the tap set the destination one or
 * two hexes off. The price is the double-tap window on a single tap: the destination lands 300ms
 * after the tap rather than on it, the same wait an idle tap has always had.
 *
 * Still immediate: `path` (manual waypoints), because it steps ONE adjacent hex at a time and
 * adjacent hexes are ~10px apart on a phone at Home's zoom — inside the 24px pairing distance —
 * so two quick waypoint taps would pair into a zoom; `garrison`, a single placement tap; and idle
 * with a selection, as before. Pinch zooms everywhere.
 */
export function tapWaitsForDoubleTap(mode: "idle" | "dest" | "path" | "garrison", hasSelection: boolean): boolean {
  return (mode === "idle" && !hasSelection) || mode === "dest";
}
