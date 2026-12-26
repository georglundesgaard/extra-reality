import type { Meta, OrderDto } from "./net";
import { ownsCapital } from "./orders";
import type { AppState } from "./store";

/**
 * What orders cost, derived entirely from `meta` — never from a constant kept here.
 *
 * The rates live in the sim's `Tuning` and are charged server-side by `OrderRoutes.orderCost`.
 * They travel on the meta payload (#186) precisely so the client can name a price without
 * keeping a second copy of the tuning that would drift silently the first time either rate is
 * retuned. A literal 10, 8, 1000 or 400 anywhere in this file would defeat the point of the
 * wire fields; `no-hardcoded-costs.test.ts` holds that line.
 */

/** Treasury cost of one order at the rates meta carries. Free orders (move, disband) cost 0. */
export function orderCost(o: OrderDto, meta: Meta): number {
  switch (o.type) {
    case "recruit":
      return o.strength * meta.armyCostPerStrength;
    case "reinforce":
      return o.amount * meta.armyCostPerStrength;
    case "garrison":
      return o.strength * meta.garrisonCostPerStrength;
    default:
      return 0;
  }
}

/**
 * Treasury cost of an order the SIM reported as applied (issue #617's story line), keyed by the
 * wire `orderType` the report carries rather than by a queued [OrderDto].
 *
 * Routed through [orderCost] rather than re-reading the rates, so the story and the toolbar can
 * never quote two different prices for the same action. The stand-in `armyId`/`hex` are what the
 * shared switch ignores; only the strength and the rate decide the number. Free orders (move,
 * disband) and a report missing its strength both cost 0 — the caller decides whether a
 * zero-cost sentence should mention money at all.
 */
export function appliedOrderCost(orderType: string, strength: number | null, meta: Meta): number {
  if (strength === null) return 0;
  switch (orderType) {
    case "recruit":
      return orderCost({ type: "recruit", strength }, meta);
    case "reinforce":
      return orderCost({ type: "reinforce", armyId: 0, amount: strength }, meta);
    case "garrison":
      return orderCost({ type: "garrison", hex: 0, strength }, meta);
    default:
      return 0;
  }
}

/**
 * What the whole queue will cost at the next tick.
 *
 * Pending and submitted both count: the distinction between them is transport, not intent, and
 * neither has been charged yet — the treasury on `meta` is pre-tick, so an order that has reached
 * the server is still money the player has not spent but no longer has to spend on anything else.
 */
export function queuedCost(s: AppState): number {
  const meta = s.meta;
  if (meta === null) return 0;
  return [...s.pendingOrders, ...s.submittedOrders]
    .filter((o) => !willBeRefused(o, s))
    .reduce((sum, o) => sum + orderCost(o, meta), 0);
}

/**
 * Whether the client already KNOWS the sim will refuse `o` — and so charge nothing and add no
 * upkeep for it (issue #993). Today that is one rule: a recruit while the capital is not owned
 * (TickPipeline: "recruit: capital not owned"). Only a KNOWN loss counts: while ownership is not
 * yet knowable (no chunk loaded) the order is priced as usual, the same line #438 drew for the
 * toast, so the common path never degrades on missing data.
 */
export function willBeRefused(o: OrderDto, s: AppState): boolean {
  return o.type === "recruit" && ownsCapital(s) === false;
}

/** The treasury the player will be left with once the queue executes, or null with no empire. */
export function projectedTreasury(s: AppState): number | null {
  const treasury = s.meta?.me?.treasury;
  if (treasury === undefined) return null;
  return treasury - queuedCost(s);
}

/**
 * Whether `o` can still be paid for on top of everything already queued.
 *
 * Against the PROJECTED treasury, not the raw one, because the server validates a submission as a
 * running total: three affordable recruits and a fourth that overruns flags the fourth. Answering
 * from the raw treasury would let the client wave through a queue the server then rejects, which
 * is the round trip #186 exists to avoid. `<=` matches the server's `cost > treasury` — spending
 * down to exactly zero is the player's to do.
 */
export function canAfford(s: AppState, o: OrderDto): boolean {
  const left = projectedTreasury(s);
  if (left === null || s.meta === null) return true;
  return orderCost(o, s.meta) <= left;
}

/**
 * What one force of `strength` costs its owner each tick at `rate` per 100 strength.
 *
 * A CEILING, because IncomePass's is: `(strength * rate + 99) / 100` in integers, so no force
 * with any strength at all escapes upkeep. Mirroring the sim's rounding rather than dividing
 * cleanly is the whole point — a client that rounded the other way would quote a number the
 * server then contradicts on the next tick.
 */
function forceUpkeep(strength: number, rate: number): number {
  return Math.ceil((strength * rate) / 100);
}

/**
 * What a force the player already OWNS costs each tick (issue #982), or null when the server never
 * sent the rates — the same silence as [orderUpkeep]. The sim's own per-force ceiling, so the FORCES
 * rows add up to the ledger's `Upkeep` exactly: IncomePass sums precisely these, one per force.
 */
export function standingUpkeep(meta: Meta, kind: "army" | "garrison", strength: number): number | null {
  const rate = kind === "army" ? meta.armyUpkeepPerStrength : meta.garrisonUpkeepPerStrength;
  return rate === undefined ? null : forceUpkeep(strength, rate);
}

/**
 * What order `o` will cost its owner EVERY tick once it lands, or null when the server never sent
 * the upkeep rates (a pre-#822 server — the callers then say nothing rather than guess).
 *
 * #186 exists because a playtester recovered a purchase's price by subtracting treasuries across
 * a tick; this is the same shape one level down (#822, playtest #821), where the recurring cost
 * was recoverable only by subtracting upkeep across three of them. At production's 180-minute
 * tick an army quietly costs its own purchase price again about every 500 ticks.
 *
 * A reinforce is the difference it makes to the army it JOINS, not what its strength would cost
 * standing alone: upkeep is a ceiling per force, so 50 strength added to a 100-str army costs 1 a
 * tick, and the same 50 added to a 150-str one costs 1 as well — but 100 added to that army costs
 * 2. An army this client cannot see (dead in the tick between queueing and rendering, or a stale
 * meta) falls back to the new strength standing alone, which is the honest floor.
 */
export function orderUpkeep(o: OrderDto, s: AppState): number | null {
  const meta = s.meta;
  if (meta === null) return null;
  const army = meta.armyUpkeepPerStrength;
  const garrison = meta.garrisonUpkeepPerStrength;
  if (army === undefined || garrison === undefined) return null;

  switch (o.type) {
    case "recruit":
      return forceUpkeep(o.strength, army);
    case "garrison":
      return forceUpkeep(o.strength, garrison);
    case "reinforce": {
      const standing = meta.me?.armies.find((a) => a.id === o.armyId)?.strength ?? 0;
      return forceUpkeep(standing + o.amount, army) - forceUpkeep(standing, army);
    }
    default:
      return 0;
  }
}

/**
 * What the whole queue will add to upkeep every tick once it executes, or null when the rates
 * never arrived. Pending and submitted both count, for [queuedCost]'s own reason.
 */
export function projectedUpkeep(s: AppState): number | null {
  if (s.meta === null) return null;
  let total = 0;
  for (const o of [...s.pendingOrders, ...s.submittedOrders]) {
    // A refused order adds no force, so no upkeep either (#993).
    if (willBeRefused(o, s)) continue;
    const upkeep = orderUpkeep(o, s);
    if (upkeep === null) return null;
    total += upkeep;
  }
  return total;
}

/**
 * What one held, discovered city pays its owner each tick, or null when the server did not send
 * the numbers (a pre-#689 server) or they cannot be divided.
 *
 * The Legend named the incentive — "the empire that holds one earns its income" — and no number,
 * and playtest #687 established the value is not derivable by watching either: five empires on
 * exactly 631 hexes each did not order by city count, because terrain under those hexes swamps
 * the difference. So the decision the mechanic exists to create, *is this city worth marching
 * for*, had nothing to reason from.
 *
 * Floored, because the sum it belongs to is: IncomePass adds `cityIncome` to the empire's income
 * sum and divides the whole sum by `incomeDivisor`, in integers. At a `cityIncome` that is a
 * multiple of the divisor — the shipped tuning — this is exactly what one more city adds to the
 * reported income; at one that is not, it is that within a point, which is the honest answer to
 * give for a number that is summed before it is divided.
 */
export function cityIncomePerTick(meta: Meta): number | null {
  const income = meta.cityIncome;
  const divisor = meta.incomeDivisor;
  if (income === undefined || divisor === undefined) return null;
  if (!Number.isFinite(income) || !Number.isFinite(divisor) || divisor <= 0) return null;
  return Math.floor(income / divisor);
}
