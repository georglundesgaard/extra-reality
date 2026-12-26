import type { Meta } from "../net";
import { cubeDistance } from "../pathfind";

/**
 * Where something is, in words a player can act on — shared by every surface that says it.
 *
 * Extracted from story.ts (issue #804): the tick story has placed a city by distance and bearing
 * from the reader's capital since round 7 ("Daupov, 25 hexes south-east of your capital"), and
 * the Empire tab's Cities list — the surface a player actually plans a march from — could not say
 * it at all, because the helper was a closure inside the story renderer. Two surfaces describing
 * one fact must describe it the same way (#537), which is only possible if they share the words.
 */

/**
 * Below this many hexes a compass bearing is noise rather than information — "two hexes
 * north-east of your capital" tells a player nothing they can act on.
 */
export const NEAR_RADIUS = 8;

/**
 * Octant bearing from one hex to another, or "nearby" inside [NEAR_RADIUS].
 *
 * Row 0 is the top of the map, so a smaller row is north. The octant split is at 2.5:1 — a
 * displacement has to be clearly dominant in one axis before the bearing drops the other, or a
 * near-diagonal would flap between "east" and "north-east" on a one-hex change.
 */
export function bearing(fromHex: number, toHex: number, width: number): string {
  const dx = (toHex % width) - (fromHex % width);
  const dy = Math.floor(toHex / width) - Math.floor(fromHex / width);
  if (Math.hypot(dx, dy) < NEAR_RADIUS) return "nearby";

  const ax = Math.abs(dx);
  const ay = Math.abs(dy);
  const ns = dy < 0 ? "north" : "south";
  const ew = dx > 0 ? "east" : "west";
  if (ay > ax * 2.5) return ns;
  if (ax > ay * 2.5) return ew;
  return `${ns}-${ew}`;
}

/**
 * Hex count between two ids, for "marched 6 hexes".
 *
 * cubeDistance, not max(|dx|, |dy|): offset row/column coordinates are not a metric on this grid,
 * and Chebyshev understates every diagonal — 360 of 400 sampled pairs disagreed.
 */
export function hexDistance(a: number, b: number, width: number): number {
  return cubeDistance(a, b, width);
}

/**
 * "at least 43 hexes north-east of your capital" for a fixed place, or "" when there is no capital
 * to measure from.
 *
 * Distance AND bearing: a city is a thing a player navigates to, and both need saying — the
 * bearing alone does not answer "can I get there this tick", and the distance alone does not say
 * which way to look. Era-safe (#684) because the hex comes off the wire and the sim never moves a
 * capital.
 *
 * "At least", because this and a march's route length are two different numbers that were both
 * written "N hexes" (issue #862, playtest #856 obs 9). The playtester read "Daupov — 25 hexes
 * south-east", routed an army there, and the plan said "33 hexes · ~2 ticks": one tick's budget
 * became two, and nothing in either row said which kind of number it was — in the same session
 * another city's two numbers agreed exactly, so there was no pattern to learn from.
 *
 * `hexDistance` is cube distance: the fewest steps the grid allows, ignoring terrain, water and
 * whoever is standing in the way. It is therefore a FLOOR on any route and never an estimate of
 * one. Saying so is both true and the thing a player budgeting ticks needs — and it can never
 * contradict the route length the toolbar quotes, which is the whole point of #537.
 */
/** The reader's own capital hex, or undefined with no empire to read it from — the one lookup every
 *  "your capital" sentence goes through (the toasts, the Empire tab, and since #980 the cursor). */
export function ownCapitalHex(meta: Meta, myEmpireId: number): number | undefined {
  return meta.empires.find((e) => e.id === myEmpireId)?.capitalHex;
}

export function placeFromCapital(meta: Meta, myEmpireId: number, hex: number): string {
  const capital = ownCapitalHex(meta, myEmpireId);
  if (capital === undefined) return "";
  const distance = hexDistance(capital, hex, meta.width);
  // Distance zero is its own answer (#726, arrived here with the garrison rows of #904): a thing
  // standing ON the capital would otherwise read "at least 0 hexes from your capital", which is a
  // bearing of nothing about the one hex the whole game turns on. Every caller of this helper
  // wants the same words for it — a city built on the capital included.
  if (distance === 0) return "at your capital";
  const dir = bearing(capital, hex, meta.width);
  const count = `at least ${distance} ${distance === 1 ? "hex" : "hexes"}`;
  // "nearby" is the bearing helper's answer inside its near radius, and it cannot be glued to a
  // hex count — "5 hexes nearby of your capital" is not a sentence.
  return dir === "nearby" ? `${count} from your capital` : `${count} ${dir} of your capital`;
}

/**
 * Where a THING stands: the named city on that hex when there is one, else [placeFromCapital]'s
 * distance and bearing (issue #915, playtest #914 obs 1).
 *
 * The bearing form stops telling rows apart once a campaign's anchor line runs one way — three
 * garrisons 80, 77 and 75 hexes out on the same bearing read alike — while two of them may be
 * standing on named cities the player holds, named everywhere else in the client, including in the
 * very "at Tubrytraus" sentence the tick story printed when that garrison was built (#537).
 *
 * Since #958 this is the ONE answer to "where": the tick story's `place()` delegates here, so the
 * Log, the garrison rows, the order queue and the toasts cannot drift apart again (#537). Precedence:
 * your capital; any other empire's capital ("at Opponent's capital", or "old capital" for a fallen
 * empire); a city; the nearest of those within [NEAR_RADIUS] ("near …", ties to your capital, then
 * other capitals, then cities, then the lowest id); else [placeFromCapital]'s distance and bearing.
 * The capital outranks a city built on it (#726), and only DISCOVERED cities are ever on the wire,
 * so this can never name a place the reader has not been told about. Capitals never move, so every
 * anchor is era-safe for a past tick (#684).
 *
 * Separate from [placeFromCapital] rather than folded into it, because the callers ask different
 * questions. A garrison row asks "where does this stand", and a city name is the best answer. A
 * CITY row asks "how far away is that city" — the row already leads with the name, and naming it
 * again would read "Karsk — yours · at Karsk".
 */
export function placeOfHex(meta: Meta, myEmpireId: number, hex: number): string {
  const own = ownCapitalHex(meta, myEmpireId);
  // 1-3: the hex IS a landmark. Your capital outranks a city built on it (#726), and so does any
  // capital — the stronger of the answers for the hex the whole game turns on.
  if (hex === own) return "at your capital";
  const capitalHere = meta.empires.find((e) => e.id !== myEmpireId && e.capitalHex === hex);
  if (capitalHere !== undefined) return `at ${rivalCapital(meta, capitalHere)}`;
  const city = meta.cities?.find((c) => c.hex === hex);
  if (city !== undefined) return `at ${city.name}`;

  // 4: the nearest landmark within NEAR_RADIUS (issue #958). Ties go to your own capital, then
  // other capitals, then cities, then the lowest id — so the same hex always reads the same way.
  let best: { rank: number; distance: number; id: number; words: string } | null = null;
  const consider = (at: number, rank: number, id: number, words: string): void => {
    const distance = hexDistance(at, hex, meta.width);
    if (distance > NEAR_RADIUS) return;
    const better =
      best === null ||
      distance < best.distance ||
      (distance === best.distance && (rank < best.rank || (rank === best.rank && id < best.id)));
    if (better) best = { rank, distance, id, words };
  };
  if (own !== undefined) consider(own, 0, myEmpireId, "near your capital");
  // A negative capitalHex is the server's NO_CAPITAL (#1002): an orphan a regenerate kept, whose
  // capital never stood on this map — no landmark.
  for (const e of meta.empires) {
    if (e.id !== myEmpireId && e.capitalHex >= 0) consider(e.capitalHex, 1, e.id, `near ${rivalCapital(meta, e)}`);
  }
  for (const c of meta.cities ?? []) consider(c.hex, 2, c.id, `near ${c.name}`);
  if (best !== null) return (best as { words: string }).words;

  // 5: far from everything the reader navigates by — distance and bearing from their capital.
  return placeFromCapital(meta, myEmpireId, hex);
}

/** "Opponent's capital", or "Wraith's old capital" for an empire that has fallen (#958) — its
 *  capital hex never moves, so it stays a place a reader can find (#684). */
function rivalCapital(meta: Meta, e: Meta["empires"][number]): string {
  return `${empireLabel(meta, e.id)}'s ${e.eliminated ? "old capital" : "capital"}`;
}

/** Every empire the client names goes through here (issue #662): the name, numbered only where
 *  another empire shares it. Lives beside the place helpers, which need it, and is re-exported
 *  from ./orders where its other callers have always imported it. */
export function empireLabel(meta: Meta | null | undefined, id: number): string {
  const empires = meta?.empires;
  const self = empires?.find((e) => e.id === id);
  if (self === undefined) return `Empire ${id}`;
  const sharing = empires!.filter((e) => e.name === self.name).sort((a, b) => a.id - b.id);
  if (sharing.length < 2) return self.name;
  return `${self.name} ${sharing.findIndex((e) => e.id === id) + 1}`;
}
