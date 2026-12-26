import type { Meta } from "./net";

/**
 * Which hexes on a route deserve a danger mark (issue #307, playtest #306: three armies were
 * routed straight through an 848-strength stack and annihilated, with nothing on the overlay
 * saying so).
 *
 * Two tiers, because the sim's rules make them genuinely different:
 * - `boundaryHexes` — a tick-boundary position (a notch, or the final destination) lands ON a
 *   hex holding a foreign force. MovementPass runs before BattlePass, so where an army STANDS at
 *   the boundary is where fights happen; this tier is a certain engagement.
 * - `transitHexes` — the route crosses a foreign-force hex mid-tick. Not itself a fight (the
 *   move completes before battle resolves), but one budget hiccup — a terrain misestimate, the
 *   enemy moving, an order landing a tick late — turns it into the boundary case, so it is
 *   shown, dimmer.
 *
 * Deliberately hex-exact: BattlePass's contact radius (3, with a trespassing condition) means
 * adjacency CAN fight too, but flagging a 3-hex halo would light the whole overlay near any
 * front. The flagged cases are the ones the pathfinder itself creates — which is exactly what
 * killed #306's armies. Refusing or re-routing stays out of scope: the mark tells the player
 * what they ordered, it does not second-guess it.
 */
export interface RouteDanger {
  boundaryHexes: Set<number>;
  transitHexes: Set<number>;
  /** Tick-boundary stands (notches/destination) within [BATTLE_CONTACT_RADIUS] of a foreign
   *  force without standing on it — the #315 tier, and the shape of every combat death #314
   *  measured: the army will END a tick in battle range, which is when fights happen. */
  contactStands: Set<number>;
}

/** Client copy of Tuning.battleContactRadius (sim/src/main/kotlin/er/sim/Tuning.kt) — forces
 *  this close to a trespassing enemy fight. Georg's #315 ruling: the client does NOT model the
 *  trespass condition — any within-radius stand flags, over-flagging near fronts accepted,
 *  because a false "you would stand in danger" is nearly free and the measured alternative was
 *  400 strength dead with no warning at all. */
export const BATTLE_CONTACT_RADIUS = 3;

/** Odd-r offset hex distance, mirroring the sim's Hexes.distance exactly (cube conversion,
 *  (|dq|+|dr|+|dq+dr|)/2). */
export function hexDistance(a: number, b: number, width: number): number {
  const ax = a % width, ay = Math.floor(a / width);
  const bx = b % width, by = Math.floor(b / width);
  const aq = ax - (ay - (ay & 1)) / 2;
  const bq = bx - (by - (by & 1)) / 2;
  const dq = aq - bq, dr = ay - by;
  return (Math.abs(dq) + Math.abs(dr) + Math.abs(dq + dr)) / 2;
}

/** Every hex holding another empire's army or garrison, from meta.forces — no wire change. */
export function foreignForceHexes(meta: Meta): Set<number> {
  const mine = meta.me?.empireId;
  const hexes = new Set<number>();
  for (const f of meta.forces) {
    if (f.empireId === mine) continue;
    for (const a of f.armies) hexes.add(a.hex);
    for (const g of f.garrisons) hexes.add(g.hex);
  }
  return hexes;
}

/**
 * Classifies the occupied hexes on `path`. `segments` is walkTicks' per-tick split (each
 * segment's last hex is where the army stands at that boundary); null — an unloaded chunk or a
 * stalling route — degrades honestly: the destination is still boundary-tier (the army will
 * stand there every tick after arrival, no budget replay needed) and other occupied path hexes
 * still show as transit rather than silently vanishing.
 */
export function routeDanger(
  path: number[],
  segments: number[][] | null,
  occupied: Set<number>,
  width: number
): RouteDanger {
  const boundaryHexes = new Set<number>();
  const transitHexes = new Set<number>();
  const contactStands = new Set<number>();
  if (path.length === 0) return { boundaryHexes, transitHexes, contactStands };

  const boundaries = new Set<number>(segments ? segments.map((s) => s[s.length - 1]) : []);
  boundaries.add(path[path.length - 1]);

  for (const hex of path) {
    if (!occupied.has(hex)) continue;
    if (boundaries.has(hex)) boundaryHexes.add(hex);
    else transitHexes.add(hex);
  }
  // The #315 tier, judged at the STANDS and only the stands: #314 proved mid-tick transits never
  // fight (movement completes before BattlePass), while every measured combat death was a stand
  // that ended a tick within contact range of a force its route never touched.
  for (const stand of boundaries) {
    if (boundaryHexes.has(stand)) continue; // on the foe itself — already the boundary tier
    for (const foe of occupied) {
      if (hexDistance(stand, foe, width) <= BATTLE_CONTACT_RADIUS) {
        contactStands.add(stand);
        break;
      }
    }
  }
  return { boundaryHexes, transitHexes, contactStands };
}
