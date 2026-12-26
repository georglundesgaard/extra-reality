import { describe, expect, it } from "vitest";
import { findPath, cubeDistance } from "../src/pathfind";
import { neighborsOddR } from "../src/chunk";

// Test fixtures: 12x10 grid
const width = 12;
const height = 10;

/** Helper to create a terrain accessor from a flat array of terrain values. */
function terrainOf(map: number[]): (hex: number) => number | null {
  if (map.length !== width * height) {
    throw new Error(`Map must be ${width * height} hexes, got ${map.length}`);
  }
  return (hex: number) => {
    if (hex < 0 || hex >= map.length) return null;
    return map[hex];
  };
}

/**
 * Verify that consecutive hexes in a path are neighbors (adjacent on the grid).
 * Returns false if path is empty or has length 1 (no adjacency to check).
 */
function pathIsContiguous(path: number[], width: number, height: number): boolean {
  if (path.length <= 1) return true;
  for (let i = 0; i < path.length - 1; i++) {
    const neighbors = neighborsOddR(path[i], width, height);
    if (!neighbors.includes(path[i + 1])) {
      return false;
    }
  }
  return true;
}

describe("pathfind", () => {
  it("1. straight open plain: path length = cubeDistance, ends at goal, starts adjacent", () => {
    // Fill entire grid with land (terrain 1)
    const map = Array(width * height).fill(1);
    const terrainAt = terrainOf(map);

    const start = 0; // top-left
    const goal = width * height - 1; // bottom-right

    const result = findPath(terrainAt, width, height, start, goal);

    expect(result.path).not.toBeNull();
    const path = result.path!;

    // Path should be contiguous
    expect(pathIsContiguous(path, width, height)).toBe(true);

    // Path should end at goal
    expect(path[path.length - 1]).toBe(goal);

    // Path should start adjacent to start (first hex is a neighbor of start)
    const startNeighbors = neighborsOddR(start, width, height);
    expect(startNeighbors).toContain(path[0]);

    // Path length should equal cubeDistance (optimal path in open terrain)
    const expectedLength = cubeDistance(start, goal, width);
    expect(path.length).toBe(expectedLength);
  });

  it("2. water wall with one gap: path routes through gap", () => {
    // Create a map with a water wall down the middle (col 6) with a gap at row 5
    const map: number[] = [];
    for (let hex = 0; hex < width * height; hex++) {
      const x = hex % width;
      const y = Math.floor(hex / width);

      // Water wall at x=6, except gap at y=5
      if (x === 6 && y !== 5) {
        map[hex] = 0; // water
      } else {
        map[hex] = 1; // land
      }
    }

    const terrainAt = terrainOf(map);

    // Start on left side, goal on right side
    const start = 1 * width + 1; // (1, 1)
    const goal = 5 * width + 10; // (10, 5)

    const result = findPath(terrainAt, width, height, start, goal);

    expect(result.path).not.toBeNull();
    const path = result.path!;

    // Path should be contiguous
    expect(pathIsContiguous(path, width, height)).toBe(true);

    // Path should end at goal
    expect(path[path.length - 1]).toBe(goal);

    // Gap hex should be in the path (y=5, x=6)
    const gapHex = 5 * width + 6;
    expect(path).toContain(gapHex);

    // All path hexes should be land (non-zero, non-water)
    for (const hex of path) {
      expect(map[hex]).toBe(1);
    }
  });

  it("3. goal enclosed by water: unreachable", () => {
    const map: number[] = [];
    for (let hex = 0; hex < width * height; hex++) {
      const x = hex % width;
      const y = Math.floor(hex / width);

      // Goal at (5, 5) surrounded by water ring
      const goalX = 5;
      const goalY = 5;
      const dx = Math.abs(x - goalX);
      const dy = Math.abs(y - goalY);

      if (x === goalX && y === goalY) {
        map[hex] = 1; // goal is land
      } else if (dx + dy === 1 || (dx === 1 && dy === 1)) {
        // Manhattan + diagonal = immediate neighbors = water
        map[hex] = 0;
      } else {
        map[hex] = 1; // rest is land
      }
    }

    const terrainAt = terrainOf(map);

    const start = 0;
    const goal = 5 * width + 5;

    const result = findPath(terrainAt, width, height, start, goal);

    expect(result.path).toBeNull();
    expect(result.reason).toBe("unreachable");
  });

  it("4. goal in unloaded chunk: reason 'unloaded'", () => {
    const map: number[] = [];
    for (let hex = 0; hex < width * height; hex++) {
      map[hex] = 1; // land
    }

    const terrainAt = (hex: number) => {
      const goal = 5 * width + 5;
      if (hex === goal) return null; // goal chunk not loaded
      return map[hex];
    };

    const start = 0;
    const goal = 5 * width + 5;

    const result = findPath(terrainAt, width, height, start, goal);

    expect(result.path).toBeNull();
    expect(result.reason).toBe("unloaded");
  });

  it("5. nodeCap exceeded: reason 'cap'", () => {
    // Long winding path that requires exploring many nodes
    const map: number[] = [];
    for (let hex = 0; hex < width * height; hex++) {
      map[hex] = 1; // all land
    }

    const terrainAt = terrainOf(map);

    const start = 0;
    const goal = width * height - 1;

    // With nodeCap = 10, we should exceed capacity before finding a path
    const result = findPath(terrainAt, width, height, start, goal, 10);

    expect(result.path).toBeNull();
    expect(result.reason).toBe("cap");
  });

  it("7. terrainMoveCost weights steps: routes around a mountain on the straight line", () => {
    // Matches sim Tuning.terrainMoveCost: water -1, plains 1, forest/hills 2, mountain 4.
    const MOVE_COST = [-1, 1, 2, 2, 4];
    const map = Array(width * height).fill(1);
    const mountain = 1 * width + 3;
    map[mountain] = 4;
    const terrainAt = terrainOf(map);
    const start = 1 * width + 1;
    const goal = 1 * width + 5;

    // Without costs, the unique 4-step geodesic runs straight through the mountain.
    const uniform = findPath(terrainAt, width, height, start, goal);
    expect(uniform.path).toEqual([start + 1, mountain, goal - 1, goal]);

    // Weighted: straight line costs 1+4+1+1 = 7, a 5-step plains detour costs 5.
    const weighted = findPath(terrainAt, width, height, start, goal, undefined, MOVE_COST);
    expect(weighted.path).not.toBeNull();
    expect(weighted.path).not.toContain(mountain);
    expect(weighted.path).toHaveLength(5);
    expect(pathIsContiguous(weighted.path!, width, height)).toBe(true);
    expect(weighted.path![4]).toBe(goal);
  });

  it("8. a non-positive terrainMoveCost entry marks that terrain impassable", () => {
    const map = Array(width * height).fill(1);
    for (let r = 0; r < height; r++) map[r * width + 6] = 2; // full-height forest wall
    const costs = [-1, 1, -1, 2, 4]; // forest impassable under these costs
    const result = findPath(terrainOf(map), width, height, 1 * width + 1, 1 * width + 9, undefined, costs);
    expect(result.path).toBeNull();
    expect(result.reason).toBe("unreachable");
  });

  it("6. start === goal: return empty path", () => {
    const map = Array(width * height).fill(1);
    const terrainAt = terrainOf(map);

    const start = 5 * width + 5;
    const goal = 5 * width + 5;

    const result = findPath(terrainAt, width, height, start, goal);

    expect(result.path).not.toBeNull();
    expect(result.path).toEqual([]);
  });
});

// Issue #509 asked which destination picks make findPath succeed with an EMPTY path — the
// playtester hypothesised a "zero-step route" to some distant hex but could not pin it down.
// The answer is that there is exactly one such case, and it is not a distant hex at all.
describe("an empty path means one thing only (issue #509)", () => {
  const W = 200;
  const plains = (): number => 1;

  it("start === goal is the ONLY success that returns an empty path", () => {
    const here = 50 * W + 50;
    expect(findPath(plains, W, 140, here, here)).toEqual({ path: [] });
  });

  it("any other reachable goal comes back with at least the goal hex on it", () => {
    const from = 50 * W + 50;
    // Every reachable goal is reconstructed from cameFrom, which always holds at least the goal
    // itself when the goal is not the start — so a distant destination cannot yield an empty
    // path, and the "zero-step route to a far hex" hypothesis in #509 has no mechanism behind it.
    for (const to of [from + 1, from - 1, from + W, from - W, 60 * W + 70, 20 * W + 10]) {
      const result = findPath(plains, W, 140, from, to);
      expect(result.path, `route ${from} -> ${to}`).not.toBeNull();
      expect(result.path!.length, `route ${from} -> ${to}`).toBeGreaterThan(0);
      expect(result.path![result.path!.length - 1]).toBe(to);
    }
  });
});

describe("mountains are walls, passes are the way through (round 7 Task 2)", () => {
  // The client learns this from meta, not from a constant: terrainMoveCost arrives from the
  // server, so the route it draws and the route the sim walks cannot disagree.
  const RIDGED = [-1, 1, 2, 2, -1];
  const PLAINS = 1;
  const MOUNTAIN = 4;
  const HILLS = 3;

  /** All plains, with a full-height mountain column at x = 6, minus any `passes` rows. */
  function ridged(passes: number[] = []): number[] {
    const map = new Array(width * height).fill(PLAINS);
    for (let y = 0; y < height; y++) {
      map[y * width + 6] = passes.includes(y) ? HILLS : MOUNTAIN;
    }
    return map;
  }

  it("routes through the one pass rather than over the wall", () => {
    const start = 5 * width + 1;
    const goal = 5 * width + 10;

    const result = findPath(terrainOf(ridged([2])), width, height, start, goal, undefined, RIDGED);

    expect(result.path, `reason=${result.reason}`).not.toBeNull();
    expect(pathIsContiguous(result.path!, width, height)).toBe(true);
    for (const hex of result.path!) {
      expect(ridged([2])[hex], `path entered a mountain at ${hex}`).not.toBe(MOUNTAIN);
    }
    // It had to go up to the pass and back down, so the route is longer than the straight line.
    expect(result.path!.length).toBeGreaterThan(9);
  });

  it("reports no route at all when the wall has no pass", () => {
    const start = 5 * width + 1;
    const goal = 5 * width + 10;

    const result = findPath(terrainOf(ridged()), width, height, start, goal, undefined, RIDGED);

    expect(result.path).toBeNull();
  });

  // The same wall under the old costs is ordinary slow ground — proof the rule follows the
  // server's table rather than a hard-coded terrain id.
  it("walks straight over the same wall when the tuning says mountains cost 4", () => {
    const start = 5 * width + 1;
    const goal = 5 * width + 10;

    const result = findPath(terrainOf(ridged()), width, height, start, goal, undefined, [-1, 1, 2, 2, 4]);

    expect(result.path).not.toBeNull();
    expect(result.path!.some((h) => ridged()[h] === MOUNTAIN)).toBe(true);
  });
});

/**
 * Round-8 spec §3 *Movement*, client half: the pathfinder learns the one rule movement learned.
 *
 * If it did not, the client would happily draw a route the server refuses at submission — the
 * #184 shape twice over: a plan that looks fine, is rejected, and tells the player nothing about
 * the water it never drew.
 */
describe("findPath and rivers (round 8)", () => {
  const W = 12;
  const H = 12;
  const PLAINS = 1;
  const plains = (): number => PLAINS;

  /** A river along every edge between column 5 and column 6, optionally bridged on row `bridgeRow`. */
  const riverWall = (bridgeRow: number | null) => (a: number, b: number): number => {
    const ax = a % W;
    const bx = b % W;
    const crosses = (ax <= 5 && bx >= 6) || (bx <= 5 && ax >= 6);
    if (!crosses) return 0;
    const row = Math.floor(a / W);
    if (bridgeRow !== null && row === bridgeRow && Math.floor(b / W) === bridgeRow) return 2;
    return 1;
  };

  const hex = (x: number, y: number): number => y * W + x;

  it("crosses at the bridge, and only there", () => {
    const start = hex(2, 6);
    const goal = hex(9, 6);
    const result = findPath(plains, W, H, start, goal, undefined, undefined, riverWall(3));

    expect(result.path).not.toBeNull();
    // Every step of the route is a step the server would also allow.
    const steps = [start, ...result.path!];
    for (let i = 0; i < steps.length - 1; i++) {
      expect(riverWall(3)(steps[i], steps[i + 1]), `step ${steps[i]}→${steps[i + 1]}`).not.toBe(1);
    }
    // And it did cross, on the bridged row: a route that never reached the far bank would pass
    // the check above trivially.
    expect(steps.some((h) => h % W >= 6)).toBe(true);
    expect(steps.some((h, i) => i > 0 && riverWall(3)(steps[i - 1], h) === 2)).toBe(true);
  });

  it("refuses when the river has no bridge at all, with the reason the map already shows", () => {
    const result = findPath(plains, W, H, hex(2, 6), hex(9, 6), undefined, undefined, riverWall(null));

    expect(result.path).toBeNull();
    // "unreachable" is what main.ts renders as "No land route" — the existing surface covers this.
    expect(result.reason).toBe("unreachable");
  });

  it("takes the detour rather than the straight line", () => {
    const start = hex(2, 6);
    const goal = hex(9, 6);
    const direct = findPath(plains, W, H, start, goal).path!;
    const around = findPath(plains, W, H, start, goal, undefined, undefined, riverWall(0)).path!;

    expect(around.length).toBeGreaterThan(direct.length);
  });

  it("is unchanged when nothing supplies an edge rule — every existing caller keeps its route", () => {
    const start = hex(2, 6);
    const goal = hex(9, 6);
    expect(findPath(plains, W, H, start, goal, undefined, undefined, () => 0).path).toEqual(
      findPath(plains, W, H, start, goal).path
    );
  });
});
