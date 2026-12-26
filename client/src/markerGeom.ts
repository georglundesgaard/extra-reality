/**
 * Force-marker geometry: the sizes markers are DRAWN at, and the hit test that agrees with
 * them. Pure helpers only — the Pixi drawing that consumes these lives in map.ts, which is not
 * under jsdom test; this is, so everything decidable stays here (same split as markerGlyphs.ts).
 *
 * The sizes live here rather than in map.ts because drawing and hit-testing must not drift:
 * issue #420 was exactly that drift — markers had a screen-px floor so they stay findable when
 * zoomed out, while the tap path was pure hex geometry, so at low zoom a visible 12 px dot
 * covered a tap target of about 2x4 px. One set of numbers, two consumers.
 */

import { hexCenter, pixelToHex } from "./hexgeo";
import { glyphVisible } from "./markerGlyphs";

/** Cap on a world-anchored marker's on-screen radius, in CSS px. Markers (capitals/armies/
 *  garrisons) are drawn in world units inside `worldContainer`, which is uniformly scaled by
 *  `Camera.scale` (see syncCamera) — without a cap their apparent size grows linearly with zoom,
 *  ballooning into screen-filling circles at high zoom. See refreshMarkers. */
export const MAX_MARKER_SCREEN_PX = 28;

/**
 * Floor on the viewer's OWN army/garrison/capital radius, in CSS px: the cap above keeps markers
 * from ballooning at high zoom, but nothing stopped them shrinking into invisible specks at low
 * zoom, where finding your own forces matters most.
 *
 * 6 -> 8 in issue #445: at 6 the dot is 12 px across and sits below [GLYPH_MIN_SCREEN_PX], so the
 * army's glyph is suppressed and it renders as a plain coloured disc with a white halo — the same
 * picture as the capital, which playtest #493 could not tell apart at world zoom. 8 crosses that
 * threshold. The own capital and its halo grow by the same 2 px, since they share this constant.
 */
export const MIN_ARMY_SCREEN_PX = 8;

/**
 * Floor on the PICK radius for the viewer's own forces, in CSS px — a 44 px target (issue #445).
 * Applied only where a caller asks for it, which is the idle tap alone — see [tapTargetHexAt].
 *
 * Georg's ruling, option 2: picking may exceed drawing. Drawing at 44 px was rejected — it would
 * pin markers near [MAX_MARKER_SCREEN_PX] at every zoom, grow the capital and its label with
 * them, and merge clustered armies into one blob on a phone.
 *
 * This is a deliberate, bounded exception to #420's "what you see is what you hit". The bound is
 * NOT structural — `main.ts` resolves every tap in every mode through [ownForceHexAt] — so it is
 * enforced by the caller: [tapTargetHexAt]'s `widen` flag, true only in idle mode. Assuming the
 * wiring bounded it is exactly the error PR #547's review caught. Every DOM control on the page already makes the same
 * exception — `min-height: 44px` around a smaller glyph — and the measured alternative was a
 * 14x12 px band that got playtest #493's tutorial stuck: step 2 advances only on `army-selected`,
 * and seven taps never landed inside it.
 */
export const MIN_OWN_PICK_SCREEN_PX = 22;

/** The "proportionally less" floor of spec §4: everyone else's forces, and EVERY garrison
 *  including the viewer's own. Garrisons are drawn as squares, so pinning one at the army's
 *  floor would make it out-read the army it is meant to sit below — a 12x12 px square is ~27%
 *  more ink than a 12 px-diameter circle, inverting the hierarchy at exactly the zoom this
 *  floor exists to fix. */
export const MIN_ENEMY_SCREEN_PX = 4.5;

/** Unclamped world radius of an own army's filled circle (refreshMarkers draws it at this). */
export const OWN_ARMY_WORLD_RADIUS = 0.34;
/** Unclamped world HALF-side of an own garrison's filled square. */
export const OWN_GARRISON_WORLD_HALF = 0.28;

/**
 * A marker's world radius at the current zoom: the requested world size, capped so it never grows
 * past MAX_MARKER_SCREEN_PX on screen, and floored so it never shrinks below `minPx`.
 *
 * Shared rather than defined inside refreshMarkers, because refreshRoutes needs the SAME number
 * to place labels clear of the markers they annotate — and, since #420, so does the hit test.
 * Copies of this formula would drift the moment marker sizing changed, and the drift would show
 * up as text creeping over a marker, or a marker you can see but cannot tap.
 */
export function markerWorldRadius(worldRadius: number, minPx: number, perPx: number): number {
  return Math.max(Math.min(worldRadius, MAX_MARKER_SCREEN_PX * perPx), minPx * perPx);
}

/**
 * The hex a tap at (`worldX`,`worldY`) means: an own force's marker if the tap is on one, else the
 * hex under the finger. This is the composition `main.ts` performs on every tap, exported so the
 * RULE is testable rather than only its halves.
 *
 * `widen` is the whole of #445's exception, and it is gated deliberately (review on PR #547): the
 * 44 px pick target belongs to the IDLE tap, whose job is selecting a force. In dest, path and
 * garrison mode the same tap names a PLACE, and a 22 px snap would be 11 hexes at phone world
 * zoom — refusing every destination near the selected army with "That army is already there" and
 * silently redirecting one near another own army onto it. Those modes keep the drawn-radius snap
 * they had before #445.
 */
export function tapTargetHexAt(
  worldX: number,
  worldY: number,
  perPx: number,
  me: OwnForces,
  width: number,
  height: number,
  widen: boolean
): number | null {
  const onForce = ownForceHexAt(worldX, worldY, perPx, me, width, height, widen ? MIN_OWN_PICK_SCREEN_PX : 0);
  return onForce ?? pixelToHex(worldX, worldY, width, height);
}

/** The viewer's own forces, as much of MeDto as the hit test needs. */
export interface OwnForces {
  readonly armies: readonly { readonly hex: number }[];
  readonly garrisons: readonly { readonly hex: number }[];
}

/**
 * Hex of the viewer's own force marker drawn under the world point (`worldX`,`worldY`), or null
 * when the point is clear of every own marker.
 *
 * The target is the marker as drawn, or `pickFloorPx` on screen, whichever is larger (#445) — so
 * what you see is what you hit, plus whatever margin the caller asks for around the viewer's own
 * forces. `pickFloorPx` defaults to 0 (drawn radius only); [tapTargetHexAt] is what decides when
 * the 44 px target applies, and it is idle taps only.
 *
 * This is a MARKER-space test, deliberately not a widened `hexAt`: a point inside a marker as it
 * is actually drawn (or inside its pick margin) resolves to that marker's hex, and everything
 * else falls through to hex geometry untouched — so destination picking on empty ground, enemy markers and capitals all
 * behave exactly as before. Own forces only, because they are the only markers whose radius is
 * floored above hex size (MIN_ARMY_SCREEN_PX), i.e. the only ones that can be visible without
 * being tappable.
 *
 * Shapes match refreshMarkers: armies are circles, garrisons are squares, and each is tested
 * against its own filled shape — not the wider white halo, which is a ring around the marker
 * rather than part of it. Overlapping markers at low zoom resolve to the nearest centre, with
 * armies winning an exact tie (they are the mobile thing you are reaching for, and tapIdle
 * already checks armies before garrisons).
 */
export function ownForceHexAt(
  worldX: number,
  worldY: number,
  perPx: number,
  me: OwnForces,
  width: number,
  height: number,
  pickFloorPx = 0
): number | null {
  // A tap outside the world is nowhere, even when a marker's floored radius spills past the edge.
  if (pixelToHex(worldX, worldY, width, height) === null) return null;

  // The DRAWN size, floored by whatever pick target the CALLER asks for (#445): a floor, not a
  // widening — at zooms where the marker is already drawn larger, this changes nothing at all.
  // Defaults to none, so a caller that has not opted in gets exactly the pre-#445 behaviour.
  const pickFloor = pickFloorPx * perPx;
  const armyRadius = Math.max(markerWorldRadius(OWN_ARMY_WORLD_RADIUS, MIN_ARMY_SCREEN_PX, perPx), pickFloor);
  // Own garrisons floor at MIN_ENEMY_SCREEN_PX when DRAWN — see that constant's docstring — and
  // at the same 44 px as an army when picked: a square, so the target is 44 px on the axes.
  const garrisonHalf = Math.max(
    markerWorldRadius(OWN_GARRISON_WORLD_HALF, MIN_ENEMY_SCREEN_PX, perPx),
    pickFloor
  );

  let bestHex: number | null = null;
  let bestDistance = Infinity;

  const consider = (hex: number, inside: (dx: number, dy: number) => boolean): void => {
    const c = hexCenter(hex, width);
    const dx = worldX - c.x;
    const dy = worldY - c.y;
    if (!inside(dx, dy)) return;
    const distance = Math.hypot(dx, dy);
    if (distance < bestDistance) {
      bestDistance = distance;
      bestHex = hex;
    }
  };

  for (const army of me.armies) {
    consider(army.hex, (dx, dy) => Math.hypot(dx, dy) <= armyRadius);
  }
  for (const garrison of me.garrisons) {
    consider(garrison.hex, (dx, dy) => Math.abs(dx) <= garrisonHalf && Math.abs(dy) <= garrisonHalf);
  }
  return bestHex;
}

/** World radius of a city marker (round-7 spec §2). Between the army dot (0.34) and the capital
 *  (0.45): a city is a place, larger than a force standing on it, smaller than a capital. */
export const CITY_WORLD_RADIUS = 0.4;

/**
 * The six vertices of a pointy-top hexagon of radius `r` around (cx, cy), flattened as
 * [x1,y1,…,x6,y6] for Pixi's `poly`.
 *
 * A third marker SHAPE, so kind reads before colour does — circle is an army, square a garrison,
 * hexagon a city. Pointy-top like the map's own hexes: a flat-top marker on a pointy-top grid
 * reads as a different kind of object, not as the same object smaller.
 *
 * First vertex straight up (screen y grows downward, hence -r), then clockwise every 60°.
 */
export function hexagonPoints(cx: number, cy: number, r: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < 6; i++) {
    const angle = (Math.PI / 3) * i - Math.PI / 2;
    out.push(cx + r * Math.cos(angle), cy + r * Math.sin(angle));
  }
  return out;
}


/**
 * Whether a city's name label should be drawn at `perPx` world-units-per-CSS-pixel.
 *
 * Reads the marker's NATURAL size (`CITY_WORLD_RADIUS / perPx`), never the clamped one. The
 * clamped size cannot fall below `MIN_ARMY_SCREEN_PX`, which is the same number as
 * `GLYPH_MIN_SCREEN_PX` and compared with `>=` — so gating on it made the label unconditional,
 * and every discovered city drew its name at world zoom. On a production map that is dozens of
 * names stacked on one view (review on PR #669).
 *
 * The floor exists so a marker stays FINDABLE when it would otherwise be a speck; it must not
 * also prop up a label the player cannot use. Spec §2: "name label above the marker past a zoom
 * threshold". The glyph keeps using the clamped size, as own-army markers do.
 */
export function cityLabelVisible(perPx: number): boolean {
  return glyphVisible(CITY_WORLD_RADIUS / perPx);
}

/** One empire's forces on one hex (issue #1033). */
export interface HexStack {
  empireId: number;
  armies: number;
  garrisons: number;
  /** armies + garrisons. */
  count: number;
  /** The count badge's number — null for a lone force, whose marker already says everything. */
  badge: number | null;
}

/** What one hex holding forces carries on the map (issue #1033). */
export interface HexMarkers {
  hex: number;
  /** The living empire whose capital this hex is, or null. */
  capitalOf: number | null;
  /** One entry per empire with forces here, in `meta.forces` order. */
  stacks: HexStack[];
}

/**
 * Every hex holding forces, with what its markers must say (issue #1033, playtest #1032).
 *
 * The map drew one marker per force at the hex centre, so a stack drew as whichever glyph came last
 * — a capital holding four 100-str armies and a 50-str garrison read as one lone garrison square,
 * the strongest point in an empire drawn as its weakest piece, and nothing invited the tap that
 * would have said otherwise. The badge is a COUNT only: exact strength is the plan bar's and the
 * tap readout's (#506), and a count is the one fact a player could not scan for at all.
 *
 * Counted per empire, never pooled across empires: mid-battle two empires share a hex (#179), and
 * one number for both would credit the attacker's armies to the defender.
 */
export function hexMarkers(meta: {
  empires: ReadonlyArray<{ id: number; capitalHex: number; eliminated: boolean }>;
  forces: ReadonlyArray<{
    empireId: number;
    armies: ReadonlyArray<{ hex: number }>;
    garrisons: ReadonlyArray<{ hex: number }>;
  }>;
}): Map<number, HexMarkers> {
  const capitals = new Map<number, number>();
  for (const e of meta.empires) if (!e.eliminated) capitals.set(e.capitalHex, e.id);

  const out = new Map<number, HexMarkers>();
  const stackAt = (hex: number, empireId: number): HexStack => {
    let markers = out.get(hex);
    if (markers === undefined) {
      markers = { hex, capitalOf: capitals.get(hex) ?? null, stacks: [] };
      out.set(hex, markers);
    }
    let stack = markers.stacks.find((s) => s.empireId === empireId);
    if (stack === undefined) {
      stack = { empireId, armies: 0, garrisons: 0, count: 0, badge: null };
      markers.stacks.push(stack);
    }
    return stack;
  };
  for (const force of meta.forces) {
    for (const a of force.armies) stackAt(a.hex, force.empireId).armies++;
    for (const g of force.garrisons) stackAt(g.hex, force.empireId).garrisons++;
  }
  for (const markers of out.values()) {
    for (const s of markers.stacks) {
      s.count = s.armies + s.garrisons;
      s.badge = s.count >= 2 ? s.count : null;
    }
  }
  return out;
}

/** How much larger than the stack on it a capital marker is drawn (issue #1033). */
export const CAPITAL_OVER_STACK = 1.5;

/**
 * The capital marker's radius with forces standing on it: never smaller than CAPITAL_OVER_STACK
 * times the stack's extent (`stackExtent`, how far its markers reach along an axis — a circle's
 * radius, a square's half-side), so the capital's circle shows as a ring around whatever stands on
 * it.
 *
 * Without it the screen-px floors decided: an enemy capital and an enemy garrison both floor at
 * MIN_ENEMY_SCREEN_PX, so below the zoom where the floors bite the square covered the circle
 * exactly and "capital + stack" drew identically to "lone garrison" (playtest #1032). A capital
 * with nothing on it (`stackExtent` 0), or already larger than its stack, keeps its own radius.
 */
export function capitalRadiusOverStack(capitalRadius: number, stackExtent: number): number {
  return Math.max(capitalRadius, stackExtent * CAPITAL_OVER_STACK);
}
