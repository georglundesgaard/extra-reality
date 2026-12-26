import type { RouteDanger } from "./danger";
import { foreignForceHexes, routeDanger } from "./danger";
import type { TickWalk } from "./eta";
import { walkTicks } from "./eta";
import { terrainAt } from "./orders";
import type { AppState } from "./store";

/** What the map draws on a route: where it stands each tick, and which of those stands are in danger. */
export interface RouteMarks {
  /** Per-tick split of the route; null when a chunk on it is unloaded or the route would stall. */
  walk: TickWalk | null;
  danger: RouteDanger;
}

/**
 * The tick-stands of `path` and their danger tiers, for ANY route the map draws (issue #964,
 * playtest #963).
 *
 * routeDanger used to have one caller — the routes of marches already under way — so the route
 * being planned and a confirmed order before its first tick carried no warning at all: the
 * first tick-stand, the one leg the player can still change, could only turn red after it had
 * already fought. One function for the planned route, the queued order and the march under way,
 * so the three cannot drift apart again.
 *
 * `path` excludes the army's own hex, as `army.path`, a move order's path and the planning mode's
 * path all do. Contact is judged as routeDanger judges it today (distance only — #957's question).
 */
export function routeMarks(s: AppState, path: number[]): RouteMarks {
  const meta = s.meta;
  const occupied = meta ? foreignForceHexes(meta) : new Set<number>();
  const walk =
    meta === null
      ? null
      : walkTicks(path, (h) => terrainAt(s, h), meta.terrainMoveCost, meta.armyMovePointsPerTick);
  const danger = routeDanger(path, walk?.segments ?? null, occupied, meta?.width ?? 1);
  return { walk, danger };
}
