import { neighborsOddR } from "./chunk";

export const DEFAULT_NODE_CAP = 50_000;

export interface PathResult {
  path: number[] | null;
  reason?: "unreachable" | "cap" | "unloaded";
}

/**
 * Convert odd-r offset coordinates to cube coordinates.
 * Odd-r hex grid: col (x) and row (y) in offset coordinates.
 * Cube coordinates satisfy x + y + z = 0.
 */
function oddRToCube(hex: number, width: number): [number, number, number] {
  const col = hex % width;
  const row = Math.floor(hex / width);

  // Odd-r to cube conversion formula
  const x = col - (row - (row & 1)) / 2;
  const z = row;
  const y = -x - z;

  return [x, y, z];
}

/**
 * Compute cube distance between two hex IDs on an odd-r grid.
 * Uses the cube coordinate representation and returns Manhattan distance in cube space.
 */
export function cubeDistance(a: number, b: number, width: number): number {
  const [ax, ay, az] = oddRToCube(a, width);
  const [bx, by, bz] = oddRToCube(b, width);

  return (Math.abs(ax - bx) + Math.abs(ay - by) + Math.abs(az - bz)) / 2;
}

/**
 * Hand-rolled binary heap (min-heap) for A* open set.
 * Keyed by f = g + h, with deterministic tie-break by lower hex ID.
 */
class BinaryHeap {
  private heap: Array<{ hex: number; f: number; g: number }> = [];

  push(hex: number, f: number, g: number): void {
    this.heap.push({ hex, f, g });
    this.bubbleUp(this.heap.length - 1);
  }

  pop(): { hex: number; f: number; g: number } | undefined {
    if (this.heap.length === 0) return undefined;
    if (this.heap.length === 1) return this.heap.pop();

    const result = this.heap[0];
    this.heap[0] = this.heap.pop()!;
    this.bubbleDown(0);
    return result;
  }

  isEmpty(): boolean {
    return this.heap.length === 0;
  }

  size(): number {
    return this.heap.length;
  }

  private bubbleUp(idx: number): void {
    if (idx === 0) return;

    const parentIdx = Math.floor((idx - 1) / 2);
    const node = this.heap[idx];
    const parent = this.heap[parentIdx];

    if (this.compare(node, parent) < 0) {
      this.heap[idx] = parent;
      this.heap[parentIdx] = node;
      this.bubbleUp(parentIdx);
    }
  }

  private bubbleDown(idx: number): void {
    const leftIdx = 2 * idx + 1;
    const rightIdx = 2 * idx + 2;
    let smallest = idx;

    if (leftIdx < this.heap.length && this.compare(this.heap[leftIdx], this.heap[smallest]) < 0) {
      smallest = leftIdx;
    }

    if (rightIdx < this.heap.length && this.compare(this.heap[rightIdx], this.heap[smallest]) < 0) {
      smallest = rightIdx;
    }

    if (smallest !== idx) {
      const temp = this.heap[idx];
      this.heap[idx] = this.heap[smallest];
      this.heap[smallest] = temp;
      this.bubbleDown(smallest);
    }
  }

  /**
   * Compare two nodes. Returns negative if a < b, 0 if equal, positive if a > b.
   * Primary: lower f value
   * Tie-break: lower hex ID (deterministic)
   */
  private compare(
    a: { hex: number; f: number },
    b: { hex: number; f: number }
  ): number {
    if (a.f !== b.f) {
      return a.f - b.f;
    }
    return a.hex - b.hex;
  }
}

/**
 * A* pathfinding over a terrain grid with odd-r hex coordinates.
 *
 * @param terrainAt - Accessor function: hex => terrain value (0=water impassable, null=unloaded impassable)
 * @param width - Grid width in hexes
 * @param height - Grid height in hexes
 * @param start - Starting hex ID
 * @param goal - Goal hex ID
 * @param nodeCap - Maximum nodes to explore before stopping (default: DEFAULT_NODE_CAP)
 * @param terrainMoveCost - Optional per-terrain step cost, indexed by terrain id (meta.terrainMoveCost,
 *   mirroring the sim's Tuning): stepping into a hex costs its terrain's entry instead of 1, so the
 *   cheapest path can detour around mountains the way the sim's MovementPass will actually charge
 *   them. Non-positive entries (-1 = impassable, per Tuning's convention) exclude that terrain
 *   entirely. Every passable cost is >= 1, so the cubeDistance heuristic stays admissible (it never
 *   overestimates) and A* still returns a cheapest path. Omitted: uniform cost 1 per step.
 * @returns PathResult with path (hexes AFTER start, ending at goal) or reason for failure
 */
export function findPath(
  terrainAt: (hex: number) => number | null,
  width: number,
  height: number,
  start: number,
  goal: number,
  nodeCap?: number,
  terrainMoveCost?: number[],
  /**
   * The state of the edge between two adjacent hexes — `1` is an unbridged river, which is not a
   * step (round-8 spec §3). Optional so every existing caller keeps the routes it had; a client
   * whose server predates the edge plane simply never passes one.
   */
  edgeBetween?: (a: number, b: number) => number
): PathResult {
  const cap = nodeCap ?? DEFAULT_NODE_CAP;
  /** Cost of stepping INTO a hex of this terrain; <= 0 means impassable. Unknown terrain ids
   *  (beyond the array) default to 1 rather than blocking, matching the uniform-cost fallback. */
  const costOf = (terrain: number): number => terrainMoveCost?.[terrain] ?? 1;

  // Handle same start and goal
  if (start === goal) {
    return { path: [] };
  }

  // Check if goal is passable
  const goalTerrain = terrainAt(goal);
  if (goalTerrain === null) {
    return { path: null, reason: "unloaded" };
  }
  if (goalTerrain === 0 || costOf(goalTerrain) <= 0) {
    // Water (or any terrain the cost table marks impassable) is impassable
    return { path: null, reason: "unreachable" };
  }

  // A* search
  const openSet = new BinaryHeap();
  const closedSet = new Set<number>();
  const gScore = new Map<number, number>(); // g value for each hex
  const cameFrom = new Map<number, number>(); // parent for path reconstruction

  const startH = cubeDistance(start, goal, width);
  const startF = startH;
  openSet.push(start, startF, 0);
  gScore.set(start, 0);

  let expanded = 0;

  while (!openSet.isEmpty()) {
    const current = openSet.pop()!;
    const currentHex = current.hex;
    const currentG = current.g;

    if (closedSet.has(currentHex)) {
      continue; // Already processed (stale duplicate from lazy deletion)
    }

    closedSet.add(currentHex);
    expanded++;

    // Check goal before cap
    if (currentHex === goal) {
      // Reconstruct path (hexes AFTER start, ending at goal)
      const path: number[] = [];
      let hex = goal;
      while (cameFrom.has(hex)) {
        path.unshift(hex);
        hex = cameFrom.get(hex)!;
      }
      return { path };
    }

    // Check node cap (after expansion, so goal within cap always succeeds)
    if (expanded > cap) {
      return { path: null, reason: "cap" };
    }

    // Explore neighbors
    const neighbors = neighborsOddR(currentHex, width, height);
    for (const neighborHex of neighbors) {
      if (closedSet.has(neighborHex)) {
        continue;
      }

      // An unbridged river is not a step. Checked before the terrain, because the far bank is
      // ordinary ground: what is impassable is the crossing, not the hex. Without this the client
      // would draw routes the server refuses at submission — a plan that looks fine, is rejected,
      // and never showed the player the water.
      if (edgeBetween !== undefined && edgeBetween(currentHex, neighborHex) === 1) {
        continue;
      }

      // Check if neighbor is passable
      const neighborTerrain = terrainAt(neighborHex);
      if (neighborTerrain === null || neighborTerrain === 0) {
        continue; // Water or unloaded, impassable
      }
      const stepCost = costOf(neighborTerrain);
      if (stepCost <= 0) {
        continue; // Impassable per the cost table
      }

      const tentativeG = currentG + stepCost;
      const neighborG = gScore.get(neighborHex);

      if (neighborG === undefined || tentativeG < neighborG) {
        cameFrom.set(neighborHex, currentHex);
        gScore.set(neighborHex, tentativeG);

        const h = cubeDistance(neighborHex, goal, width);
        const f = tentativeG + h;
        openSet.push(neighborHex, f, tentativeG);
      }
    }
  }

  // Frontier empty, unreachable
  return { path: null, reason: "unreachable" };
}
