/**
 * Client-side replay of the sim's MovementPass budget walk, so routes can carry per-tick notches
 * and the panel can say "~N ticks" instead of a raw hex count.
 *
 * This mirrors `sim/src/main/kotlin/er/sim/pass/MovementPass.kt` deliberately: each tick starts
 * with a full budget, a step is taken only when its FULL cost fits the budget remaining, and a
 * step that doesn't fit waits for the next tick rather than being part-paid. The sim's loop guard
 * is `budget > 0` while this one compares `cost > budget`; those agree at the boundary, including
 * the exact-fit case where a step consumes the last point and the next step opens a new tick.
 *
 * One thing it does NOT replay: MovementPass also checks that each step is adjacent to the last
 * and clears the whole path if it isn't. Paths here come from the client's own pathfinder, which
 * only ever emits adjacent steps, so an ETA is never computed for a path the sim would drop. If a
 * path could ever arrive from elsewhere, that check belongs here too.
 */
export interface TickWalk {
  /** Hexes entered during each tick, in order; segments.length === ticks. */
  segments: number[][];
  ticks: number;
}

/**
 * Returns null when the walk can't be computed — and null means "don't show an ETA", not "zero":
 * an empty path, unknown terrain (the chunk isn't loaded yet), impassable (-1) terrain, or a step
 * costing more than a whole tick's budget, which in the sim means the army is permanently stalled
 * rather than slow.
 */
export function walkTicks(
  path: number[],
  terrain: (hex: number) => number | null,
  moveCost: number[],
  pointsPerTick: number
): TickWalk | null {
  if (path.length === 0) return null;
  const segments: number[][] = [];
  let current: number[] = [];
  let budget = pointsPerTick;
  for (const hex of path) {
    const t = terrain(hex);
    if (t === null) return null;
    const cost = moveCost[t];
    if (cost === undefined || cost === -1 || cost > pointsPerTick) return null;
    if (cost > budget) {
      segments.push(current);
      current = [];
      budget = pointsPerTick;
    }
    current.push(hex);
    budget -= cost;
  }
  segments.push(current);
  return { segments, ticks: segments.length };
}
