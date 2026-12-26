/**
 * Returns a schedule() that coalesces any number of calls made before the
 * next animation frame into a single run() on that frame — the
 * once-per-frame rebuild throttle MapRenderer uses for its far-mode texture
 * flushes, near-mode rebuilds, and marker refreshes. The scheduled flag
 * clears before run() executes, so run() may itself schedule() a follow-up
 * frame. `raf` is injectable for tests; defaults to requestAnimationFrame.
 */
export function coalesceToFrame(
  run: () => void,
  raf: (cb: () => void) => unknown = (cb) => requestAnimationFrame(cb)
): () => void {
  let scheduled = false;
  return () => {
    if (scheduled) return;
    scheduled = true;
    raf(() => {
      scheduled = false;
      run();
    });
  };
}
