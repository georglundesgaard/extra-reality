import type { Meta, OrderDto } from "./net";

/**
 * A preview of an order that has been queued but has not yet been through a tick.
 *
 * Ghosts are deliberately a separate shape from executing routes: a queued move is "ordered,
 * starts next tick", which is a different fact from "moving now", and the map draws them
 * differently (dashed vs solid) for exactly that reason. Both can be on screen at once — an army
 * finishing one path with another queued behind it — and that is correct, not a duplicate.
 */
export type Ghost =
  | { kind: "route"; armyId: number; startHex: number; path: number[] }
  | { kind: "garrison"; hex: number; strength: number }
  | { kind: "recruit"; hex: number; strength: number };

/**
 * Derives map previews from not-yet-ticked orders — pass pending ++ submitted, since both are
 * "ordered but not yet real" from the map's point of view.
 *
 * Move orders need the army's current hex as the route start. Recruits land at the own capital.
 * Disbands produce no ghost: there is nothing to preview about a thing ceasing to exist, and a
 * marker for it would read as "something will appear here".
 *
 * Orders naming an army that no longer exists are skipped rather than drawn at a guessed
 * position — the army may have died in the tick that landed between queueing and rendering.
 */
export function ghostsFromOrders(orders: OrderDto[], meta: Meta): Ghost[] {
  const me = meta.me;
  if (!me) return [];
  // No capital entry means no defensible place to put a recruit: hex 0 is a real hex in the
  // top-left corner, so falling back to it would draw a confident lie.
  const capitalHex = meta.empires.find((e) => e.id === me.empireId)?.capitalHex ?? null;

  return orders.flatMap((order): Ghost[] => {
    switch (order.type) {
      case "move": {
        const army = me.armies.find((a) => a.id === order.armyId);
        if (!army) return [];
        return [{ kind: "route", armyId: order.armyId, startHex: army.hex, path: order.path }];
      }
      case "garrison":
        return [{ kind: "garrison", hex: order.hex, strength: order.strength }];
      case "recruit":
        return capitalHex === null ? [] : [{ kind: "recruit", hex: capitalHex, strength: order.strength }];
      case "reinforce":
      case "disband_army":
      case "disband_garrison":
        return [];
    }
  });
}
