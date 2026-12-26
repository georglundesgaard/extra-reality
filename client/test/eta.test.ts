import { describe, expect, it } from "vitest";
import { walkTicks } from "../src/eta";

// Terrain ids are indexes into moveCost: cost[0] = 10, cost[1] = 25, cost[2] = -1.
const cost = [10, 25, -1];

describe("walkTicks", () => {
  it("packs steps into ticks exactly like MovementPass's budget", () => {
    // budget 30: tick 1 fits 10+10+10; tick 2 fits 25 (10 would not fit after);
    // mirrors the sim: a step is taken only when its full cost fits the remaining budget.
    const terrain = (h: number) => (h === 4 ? 1 : 0);
    const walk = walkTicks([1, 2, 3, 4], terrain, cost, 30);
    expect(walk).toEqual({ segments: [[1, 2, 3], [4]], ticks: 2 });
  });

  it("a step that doesn't fit the remaining budget waits for the next tick", () => {
    const terrain = (_h: number) => 1; // every step costs 25 against budget 30
    const walk = walkTicks([1, 2, 3], terrain, cost, 30);
    expect(walk).toEqual({ segments: [[1], [2], [3]], ticks: 3 });
  });

  it("returns null on unknown terrain, impassable terrain, over-budget steps, and empty paths", () => {
    expect(walkTicks([], (_h) => 0, cost, 30)).toBeNull();
    expect(walkTicks([1], (_h) => null, cost, 30)).toBeNull();
    expect(walkTicks([1], (_h) => 2, cost, 30)).toBeNull(); // -1 = water
    expect(walkTicks([1], (_h) => 1, cost, 20)).toBeNull(); // 25 > 20: sim would stall forever
  });
});
