import { walkTicks } from "../eta";
import type { OrderDto } from "../net";
import { controlAt, ownerAt, terrainAt } from "../orders";
import type { SendState } from "../orders";
import type { AppState } from "../store";
import { cityIncomePerTick, projectedTreasury, projectedUpkeep, queuedCost } from "../cost";
import { BATTLE_CONTACT_RADIUS } from "../danger";
import { empireLabel, hexDistance, placeOfHex } from "./place";

export interface OrdersCallbacks {
  onCancelOrder(o: OrderDto): void;
  onOrderTap(o: OrderDto): void;
}

/**
 * "Army 2" / "Garrison 1" — the display name for a force, numbered by id-sort.
 *
 * Exported and used by BOTH this section and panel.ts's rows so the two can never drift: an order
 * that says "Disband Army 2" has to mean the row labelled "Army 2", or the queue is worse than
 * useless. Falls back to "Army #99" when the id is unknown rather than silently numbering it
 * something wrong — a force can vanish in the tick between queueing an order and rendering it.
 */
export function forceLabel(kind: "army" | "garrison", sorted: { id: number }[], id: number): string {
  const noun = kind === "army" ? "Army" : "Garrison";
  const index = sorted.findIndex((f) => f.id === id);
  return index === -1 ? `${noun} #${id}` : `${noun} ${index + 1}`;
}

const byId = (fs: { id: number }[]): { id: number }[] => [...fs].sort((a, b) => a.id - b.id);

/**
 * The name the whole product uses for one of my armies — "Army 2", id-sorted and positional.
 *
 * Exported so the toolbar can name the army it is commanding (issue #478) through the same
 * function the drawer's rows and queued orders use, rather than a second copy of the sort. The
 * positional label rather than the id is panel.ts's rule: a raw id is not something a player can
 * act on. Falls back to forceLabel's "Army #<id>" when the army is gone — a force can vanish in
 * the tick between selecting it and rendering.
 */
export function armyLabel(s: AppState, armyId: number): string {
  return forceLabel("army", byId(s.meta?.me?.armies ?? []), armyId);
}

/**
 * "Army 2 · 80 str" — the army the plan toolbar is commanding, with what it is sending.
 *
 * Its own function rather than a change to [armyLabel], which the drawer's rows and the queued
 * orders also use and which already carry the strength in their own words; this is the one surface
 * that named an army without it.
 *
 * The strength matters here because the bar beside it names the DEFENDER's (issue #786): half a
 * comparison sent the player to the ☰ → Empire drawer for the other half, at the moment they were
 * deciding whether to attack (issue #795, playtest #792 obs 2). Written as the panel's army row
 * writes it — "<n> str", no commas — so one fact is not described two ways (#537).
 *
 * An army that vanished in the tick between selection and render keeps armyLabel's bare fallback:
 * its strength is precisely what we no longer know, and a stale number is worse than none.
 */
export function planArmyLabel(s: AppState, armyId: number): string {
  const name = armyLabel(s, armyId);
  const army = (s.meta?.me?.armies ?? []).find((a) => a.id === armyId);
  return army === undefined ? name : `${name} · ${army.strength} str`;
}

/**
 * "Borealis: 2 armies, garrison — 150 str" for the foreign forces standing on `hex`, or null when
 * none do.
 *
 * The number a veteran needs to decide reinforce/hold/withdraw is the other side's strength, and
 * it appeared on no surface at all (issue #503, playtest #499 obs 1) — although this game is
 * explicitly no-fog-of-war (see map.ts's refreshMarkers) and `meta.forces` has carried every
 * empire's armies and garrisons all along. The only way to learn it was to fight and read the
 * next tick's Log: one tick after the decision that needed it.
 *
 * Per empire, not pooled: two enemies meeting on one hex are two decisions, and a single summed
 * number would describe a force that does not exist. Own forces are excluded — the drawer's rows
 * already report those in full, including their last tick's losses.
 */
export function foreignForceAt(s: AppState, hex: number, radius = 0): string | null {
  const meta = s.meta;
  if (!meta) return null;
  const mine = meta.me?.empireId;
  // `radius` 0 is "on this hex" and is what every tap-driven caller wants. The force row asks with
  // the battle contact radius instead (issue #828): a fight engages across up to three hexes, so
  // a same-hex answer would name nothing in most battles — and it is this same set that decides
  // the row says "in battle" at all, so one lookup keeps the two halves of that row agreeing.
  const inRange = (at: number): boolean =>
    radius === 0 ? at === hex : hexDistance(at, hex, meta.width) <= radius;
  const parts: string[] = [];
  for (const f of meta.forces) {
    if (f.empireId === mine) continue;
    const armies = f.armies.filter((a) => inRange(a.hex));
    const garrisons = f.garrisons.filter((g) => inRange(g.hex));
    if (armies.length === 0 && garrisons.length === 0) continue;
    const strength =
      armies.reduce((sum, a) => sum + a.strength, 0) + garrisons.reduce((sum, g) => sum + g.strength, 0);
    // The empire's own name where we have it; "Empire 9" rather than an invented one where we do
    // not — an empire can be on the map a tick before this client has its summary.
    const name = empireLabel(meta, f.empireId);
    parts.push(`${name}: ${countedForces(armies.length, garrisons.length)} — ${strength} str`);
  }
  return parts.length === 0 ? null : parts.join(" · ");
}

/**
 * What city stands on `hex` — its name, who holds it, and what it pays — or null when none does.
 *
 * Every other surface answers this only for cities you already hold: the Empire tab's list
 * filters to your own, and the scoreboard gives counts with no identity ("1 city" — which one,
 * where, worth what?). So once #689 put a price on a city, the question that price invites —
 * which one do I take next? — had nowhere to live, and a tap on a city hex did nothing at all
 * (issue #700, playtest #697).
 *
 * The unclaimed case is the one that matters most: an unowned city is free income for whoever
 * walks onto it, and the client named it nowhere. A player asked to compete for cities was being
 * shown only the ones they had already won.
 *
 * Worth comes off meta like every other price (see cityIncomePerTick); a server that sends no
 * numbers gets the name and the owner, which are worth saying on their own.
 */
export function cityAt(s: AppState, hex: number, alreadyNamed: ReadonlySet<number> = EMPTY_IDS): string | null {
  const meta = s.meta;
  const city = meta?.cities?.find((c) => c.hex === hex);
  if (!meta || !city) return null;

  // `alreadyNamed` is whoever the sentence this joins has just named (issue #801): a hex whose
  // city and whose army belong to one empire said its name twice, and on a phone the repetition
  // ran the line off the screen. The holder is dropped, not the city — the name and the value are
  // what the reader came for, and "who" has already been answered a clause earlier.
  const holder =
    city.ownerEmpireId === 0
      ? "unclaimed"
      : city.ownerEmpireId === meta.me?.empireId
        ? "yours"
        : alreadyNamed.has(city.ownerEmpireId)
          ? null
          : `held by ${empireLabel(meta, city.ownerEmpireId)}`;
  const worth = cityIncomePerTick(meta);
  const named = holder === null ? city.name : `${city.name} — ${holder}`;
  return worth === null ? named : `${named} · ${worth} a tick`;
}

/**
 * "Borealis's capital (Borealis has 2 armies left)" — what a hex being an enemy capital means to
 * someone deciding whether to march there, or null when it is not one (issue #930, playtest #929
 * obs 1).
 *
 * Planning a march onto a capital used to say only who was standing on it — "Georg: garrison — 50
 * str", indistinguishable from any garrisoned hex — while an ordinary CITY got named and valued by
 * [cityAt]. One tick after arrival the force row said the whole thing. The most consequential
 * destination in the game was told less about than a city, and only after committing to it.
 *
 * [capitalSiegePhrase]'s own tail, verbatim, minus the verb and the ETA: "besieging" is not true of
 * a march that has not set out and there is no siege yet to count down, but the stake — how many
 * armies stand between here and an elimination — is exactly the same fact, and #537 says it is not
 * to be worded twice. The subject is repeated inside the parenthesis on purpose, which is #533's
 * ruling: a bare "(2 armies left)" beside the reader's own force reads as the reader's own count.
 *
 * `alreadyNamed` drops only the possessive, the same trim [cityAt] makes for the same reason
 * (#801): a hex whose capital and whose garrison belong to one empire named it three times, and on
 * a phone that runs off the screen.
 *
 * Whether the hex has already flipped is deliberately not part of this: [foreignCapitalAt] tracks
 * it for the row that reports a siege in progress, while a player choosing a destination is asking
 * whose capital it is and what taking it would end — true either way.
 */
export function capitalAt(s: AppState, hex: number, alreadyNamed: ReadonlySet<number> = EMPTY_IDS): string | null {
  const capital = foreignCapitalAt(s, hex);
  if (capital === null) return null;
  const noun = alreadyNamed.has(capital.id) ? "capital" : `${capital.name}'s capital`;
  return `${noun} (${capital.name} has ${armiesLeftPhrase(capital.armiesLeft)})`;
}

/** No empire has been named yet — the default for every caller that composes nothing. */
const EMPTY_IDS: ReadonlySet<number> = new Set<number>();

/** The foreign empires standing on `hex` — or within `radius` of it — in the order
 *  [foreignForceAt] names them. The radius mirrors that helper's own, so the two agree about
 *  which empires a line has already named (#801). */
function foreignEmpiresAt(s: AppState, hex: number, radius = 0): Set<number> {
  const meta = s.meta;
  const mine = meta?.me?.empireId;
  const ids = new Set<number>();
  const inRange = (at: number): boolean =>
    radius === 0 ? at === hex : hexDistance(at, hex, meta?.width ?? 1) <= radius;
  for (const f of meta?.forces ?? []) {
    if (f.empireId === mine) continue;
    if (f.armies.some((a) => inRange(a.hex)) || f.garrisons.some((g) => inRange(g.hex))) ids.add(f.empireId);
  }
  return ids;
}

/**
 * Everything the client knows about who holds `hex` — the foreign forces standing on it and the
 * city built on it — as one line, or null when it is open ground.
 *
 * One function because two surfaces say this: the idle pill under a tap (#700) and the plan
 * toolbar's destination line (#786). They used to compose the two helpers separately and neither
 * knew what the other had said, so a city and an army belonging to one empire named it twice
 * (issue #801) — and two surfaces describing one fact must describe it the same way (#537).
 */
export function whatHoldsHex(s: AppState, hex: number): string | null {
  const force = foreignForceAt(s, hex);
  const named = force === null ? EMPTY_IDS : foreignEmpiresAt(s, hex);
  // A capital outranks a city, panel.ts's rule for the force row applied to the same question one
  // surface over: "it is half the elimination condition, and a hex that somehow carried both would
  // still be named by the bigger fact" (#755, and #930 for this surface).
  const place = capitalAt(s, hex, named) ?? cityAt(s, hex, named);
  const parts = [force, place].filter((part): part is string => part !== null);
  return parts.length === 0 ? null : parts.join(" · ");
}

/**
 * What a march ending on `hex` would be standing in — [whatHoldsHex] plus the tier that kills
 * armies without holding the ground (issue #886, playtest #885 obs 1).
 *
 * `danger.ts` calls a tick-boundary stand within [BATTLE_CONTACT_RADIUS] of a foreign force "the
 * shape of every combat death #314 measured": MovementPass finishes before BattlePass, so where an
 * army STANDS at the boundary is where it fights, and it fights across up to three hexes. The map
 * has marked that tier red since #315 — and said it in no words anywhere, which is nothing at all
 * for a player planning by keyboard (#843) or reading with a screen reader.
 *
 * Not folded into [whatHoldsHex], which answers a different question: the idle pill under a tap
 * says what holds THAT hex, and "held by" an army three hexes away is simply untrue. This is the
 * planning question — what happens if I stand here — and the plan toolbar is not the only surface
 * that asks it: since #897 the Empire tab's row for a marching army asks it of the destination
 * every tick, so a confirmed order goes on being told what planning it was told.
 *
 * "Within battle range" is the Legend's own phrase for the same fact (#537), and no distance is
 * given with it: the force part aggregates every foreign force in range, which can be several at
 * several distances, and one number stapled to that claim would be true of only one of them. The
 * tier is what the player acts on — in reach, or not.
 */
export function planThreat(s: AppState, hex: number): string | null {
  const onHex = foreignForceAt(s, hex);
  const near = onHex ?? foreignForceAt(s, hex, BATTLE_CONTACT_RADIUS);
  const named = near === null ? EMPTY_IDS : foreignEmpiresAt(s, hex, onHex === null ? BATTLE_CONTACT_RADIUS : 0);
  // Same order as [whatHoldsHex]: the capital first, and the city only when the hex is not one
  // (#930). This is the surface the playtest actually met the defect on — the plan toolbar reads
  // this function, and since #897 so does the row of an army already marching.
  const place = capitalAt(s, hex, named) ?? cityAt(s, hex, named);
  const threat = near === null ? null : onHex !== null ? near : `${near} · within battle range`;
  const parts = [threat, place].filter((part): part is string => part !== null);
  return parts.length === 0 ? null : parts.join(" · ");
}

/**
 * Whose capital `hex` is, and how many armies that empire has left, when it is a living foreign
 * empire's — else null.
 *
 * Holding an enemy capital is half the elimination condition (the Legend states the other half
 * since #432: capital lost with no armies left → out), and it was acknowledged nowhere. Playtest
 * #532 held one for nine ticks after a seven-tick assault costing 84 strength: the Log said
 * "capital" only as a bearing to the player's own, the Empire tab said "idle", and a tap said
 * nothing. Recruiting gets a full sentence for 1,000.
 *
 * The army count comes with it because that is the question the state actually poses — how many
 * of theirs stand between here and an elimination — and counting force rows by hand is what the
 * reporter had to do. Zero is reported as zero: whether an empire is out is the sim's ruling, and
 * `meta.empires[].eliminated` is where the client reads it.
 */
export interface ForeignCapital {
  /** The owning empire's id — what a composing line checks against the empires it has already
   *  named (#801, and see [capitalAt]). The label is in `name`; this is the identity. */
  id: number;
  name: string;
  armiesLeft: number;
  /** The hex's remaining control, or null when its chunk is not loaded. */
  control: number | null;
  /**
   * Whether the hex has already changed hands — the siege is over and this force is holding what
   * it took. False while the defender still owns it, and false when the chunk is not loaded:
   * not knowing is not a capture (#633).
   */
  held: boolean;
}

export function foreignCapitalAt(s: AppState, hex: number): ForeignCapital | null {
  const meta = s.meta;
  if (!meta) return null;
  const owner = meta.empires.find(
    (e) => e.capitalHex === hex && e.id !== meta.me?.empireId && !e.eliminated
  );
  if (owner === undefined) return null;
  // Whether the hex has actually flipped. #559 returned null here on the premise that CapturePass
  // eliminates the same tick — true only when the defender has no armies left. With armies they
  // play on, and playtest #632 watched the attacker's row drop to plain "idle" on the army that
  // had just taken a capital while nothing anywhere announced the capture (#633). So the state is
  // reported, and the wording changes with it. An unloaded chunk (ownerAt null) is not a capture.
  const standing = ownerAt(s, hex);
  const forces = meta.forces.find((f) => f.empireId === owner.id);
  return {
    id: owner.id,
    // Labelled, not raw: the force row and the Log both print this, and two rivals called
    // "Opponent" made both unreadable (issue #662).
    name: empireLabel(meta, owner.id),
    armiesLeft: forces?.armies.length ?? 0,
    control: controlAt(s, hex),
    // Neutral is not a capture either (issue #736): 0 is "unowned", not "mine", and the two
    // surfaces describe ONE fact — with the defender's warning no longer calling a neutral read
    // a fall, this must not call it a capture, or one siege gets two answers (#537).
    held: standing !== null && standing !== 0 && standing !== owner.id
  };
}

/**
 * Ticks until a capital under siege changes hands, or null when it cannot be told.
 *
 * Mirrors `EmissionPass.emit`'s foreign-owner branch exactly (sim, `pass/EmissionPass.kt:34-70`),
 * because anything less is a number the player plans around that the world does not honour:
 *
 * ```kotlin
 * val pressure = (strength * (radius - dist + 1) / (radius + 1)).coerceIn(1, 255)
 * if (pressure > control) { flip } else { control = max(1, control - pressure / 2) }
 * ```
 *
 * Two things that formula says and "grind control down to zero" does not. The hex flips the first
 * tick `pressure > control` — NOT when control reaches zero, so counting to zero reads a tick high
 * whenever the last grind step is unnecessary, which is nearly always. And pressure is capped at
 * 255, so a 300-strength army grinds 127 a tick rather than 150 — reading that as `strength / 2`
 * is an UNDER-estimate, the unsafe direction (#559 review).
 *
 * The occupier stands ON the hex, so the distance falloff `(radius − 0 + 1)/(radius + 1)` is 1 and
 * its pressure is its own strength, capped. Other forces of ours on or beside the hex add pressure
 * this does not count, which keeps the answer an OVER-estimate — the safe direction.
 *
 * Null for a besieger that grinds nothing (`floor(pressure / 2) === 0`, i.e. strength 1) rather
 * than a number that would be an eternity, and never zero: even spent control needs one more
 * emission to take the hex.
 */
export function ticksToFall(control: number | null, strength: number): number | null {
  if (control === null) return null;
  const pressure = Math.min(255, Math.max(1, Math.floor(strength)));
  if (pressure > control) return 1;
  const perTick = Math.floor(pressure / 2);
  if (perTick <= 0) return null;
  // The grind steps needed before `pressure > control` holds, plus the tick that takes the hex.
  return 1 + Math.ceil((control - pressure + 1) / perTick);
}

/** The armies standing ON one hex, pooled — what grinds its control down together. */
export interface Besiegers {
  /** Their combined strength. */
  strength: number;
  /** How many of them there are. */
  armies: number;
}

/**
 * Pools the armies standing on `hex` (issue #1015): SUMMED, because they grind together, and only
 * those ON the hex — an army beside it adds pressure that falls off with distance, which the
 * estimate leaves out to stay an over-estimate (see ticksToFall).
 *
 * The one pooling rule for both seats of a siege. The defender's banner summed its besiegers
 * (#629/#762) while the attacker's row counted each army alone, so three armies on one capital
 * read three different countdowns to their owner and a fourth, smaller one to the defender
 * (playtest #1014). The caller says whose armies count; the sum is the same code either side.
 */
export function besiegersOn(armies: Iterable<{ hex: number; strength: number }>, hex: number): Besiegers {
  let strength = 0;
  let count = 0;
  for (const a of armies) {
    if (a.hex !== hex) continue;
    strength += a.strength;
    count++;
  }
  return { strength, armies: count };
}

/** Every one of MY armies on `hex`, pooled — the attacker's side of [besiegersOn]. */
export function myBesiegersOn(s: AppState, hex: number): Besiegers {
  return besiegersOn(s.meta?.me?.armies ?? [], hex);
}

/** Every army on `hex` that is NOT mine, pooled — the defender's side of [besiegersOn]. */
function foreignBesiegersOn(meta: NonNullable<AppState["meta"]>, myId: number, hex: number): Besiegers {
  return besiegersOn(
    meta.forces.filter((f) => f.empireId !== myId).flatMap((f) => f.armies),
    hex
  );
}

/**
 * " — falls to your 91 str in ~5 ticks", or "" when there is no estimate to give (issue #933,
 * playtest #932 obs 2).
 *
 * The estimate is keyed on the BESIEGER's strength — `ticksToFall` takes no defender number at all
 * — but composed into a force row it landed immediately after the defender's:
 * `… against Georg: garrison — 40 str — besieging Georg's capital — falls in ~5 ticks`. Two ticks
 * later the garrison was down to 23 and the estimate had grown to ~6, because the attacking army
 * had weakened 91 → 79; both numbers were right and the only available reading of them was wrong.
 * Naming the strength the countdown actually counts makes the movement self-explaining, and it is
 * #533's rule for the same row: a bare number beside someone else's reads as theirs.
 *
 * "Falls" stays — the Legend's verb for the ownership flip (#432/#559), and the word the
 * defender's mirrored sentence uses for the same event (#537). Only the agent is new.
 *
 * Shared by the capital and city phrases, which have carried the identical clause since #755: one
 * builder so the pair cannot drift apart on a wording change like this one.
 *
 * Counts every one of my armies on the hex, not the row's own (issue #1015): with several on one
 * capital each row used to give its own countdown, and "~15 ticks" on the weakest read as a
 * stalled siege while the defender was told ~3. Several name the pool — "your 3 armies, 159 str"
 * — so a row whose own strength is 34 is not read as claiming 159; a lone army keeps #933's words.
 */
function fallsIn(control: number | null, by: Besiegers): string {
  const ticks = ticksToFall(control, by.strength);
  if (ticks === null) return "";
  const agent = by.armies > 1 ? `your ${by.armies} armies, ${by.strength} str` : `your ${by.strength} str`;
  return ` — falls to ${agent} in ~${ticks} ${ticks === 1 ? "tick" : "ticks"}`;
}

/**
 * "besieging Borealis's capital — falls to your 57 str in ~3 ticks (Borealis has no armies left)".
 *
 * One phrase for the force row and the Log (#559): playtest #558 read the previous wording,
 * "holding", as *done* — the capital had not fallen and the siege ran three more ticks. "Falls"
 * is the Legend's own verb for the ownership flip (#432), and the estimate is the progress
 * indicator. The armies-left clause keeps naming its subject (#537) and stays last, because it is
 * also the caveat on the estimate: living defenders top the control back up.
 */
export function capitalSiegePhrase(held: ForeignCapital, by: Besiegers): string {
  // Taken, not being taken (#633): no estimate, because there is nothing left to count down to,
  // and the verb is #533's original "holding" — which is finally true now that it is.
  if (held.held) {
    return `holding ${held.name}'s capital (${held.name} has ${armiesLeftPhrase(held.armiesLeft)})`;
  }
  const eta = fallsIn(held.control, by);
  return `besieging ${held.name}'s capital${eta} (${held.name} has ${armiesLeftPhrase(held.armiesLeft)})`;
}

/**
 * A city on `hex` that is not mine, when one stands there — the city half of [foreignCapitalAt]
 * (issue #755).
 *
 * #533 gave the capital case its sentence and cities did not exist yet. They are now a scored
 * objective the scoreboard counts and #689 prices, and taking one is the same multi-tick grind —
 * yet the force row read plain "idle" for every tick of it (playtest #754).
 */
export interface ForeignCity {
  name: string;
  /** The hex's remaining control, or null when its chunk is not loaded. */
  control: number | null;
  /** Whether the hex is already MINE — the grind is over and this force holds what it took. */
  held: boolean;
}

/**
 * Asked positively — "is the hex mine yet" — rather than "has it stopped being theirs". A stale or
 * unloaded chunk then reads as not-yet-taken, which is the safe direction and the trap #736 fixed
 * on the capital side, where a neutral read was mistaken for a captor.
 *
 * Unclaimed cities count: an unowned city is free income for whoever walks onto it (#700), and a
 * force standing on one is doing the same thing to it as to an enemy's.
 */
export function foreignCityAt(s: AppState, hex: number): ForeignCity | null {
  const meta = s.meta;
  const city = meta?.cities?.find((c) => c.hex === hex);
  if (!meta || !city || city.ownerEmpireId === meta.me?.empireId) return null;
  const standing = ownerAt(s, hex);
  return {
    name: city.name,
    control: controlAt(s, hex),
    held: standing !== null && standing === meta.me?.empireId
  };
}

/**
 * "besieging Aldermoor — falls in ~2 ticks" / "holding Aldermoor".
 *
 * The capital phrase's shape, minus its armies-left clause: that clause is there because a capital
 * is half the elimination condition and the defender's remaining armies are the other half. A city
 * carries no such stake — it is income and a scoreboard point — so the sentence says what is
 * happening and when it ends, and invents nothing beyond that.
 *
 * Same verbs as the capital, deliberately: "falls" is the Legend's word for the ownership flip
 * (#432), and "besieging" versus "holding" is the tense distinction #559 had to correct once
 * already. One vocabulary for one kind of event.
 */
export function citySiegePhrase(city: ForeignCity, by: Besiegers): string {
  if (city.held) return `holding ${city.name}`;
  // The city half of the same sentence, and the same fix: this row composes the defender's
  // strength ahead of the estimate exactly as the capital's does (#933).
  return `besieging ${city.name}${fallsIn(city.control, by)}`;
}

/**
 * The name to call empire `id` by — with a number appended when another empire shares that name
 * (issue #662).
 *
 * Playtest #659 read a tick story naming "Opponent" three times as being about ONE opponent; it
 * was three, and the reporter misjudged their own position from it. #537 settled that these
 * sentences must name their subject unambiguously, and when two subjects share a literal name,
 * naming alone cannot do it — the scoreboard's colour dot is the only other handle, and it says
 * nothing at all to a screen reader.
 *
 * Numbered by id-sort, the convention `forceLabel` already uses for "Army 1" / "Army 2": the same
 * empire keeps the same number across every surface and every reload. Eliminated empires still
 * count, because dropping one would renumber the survivors mid-game, and a name that changes
 * meaning is worse than one that needs a suffix.
 *
 * A unique name is returned untouched. A suffix nobody needs is clutter, and most worlds never
 * collide.
 */
export { empireLabel };

/** A siege in progress on MY OWN capital — the defender's side of ForeignCapital (issue #629). */
export interface OwnCapitalSiege {
  /** Combined strength of the enemy armies standing on it. */
  strength: number;
  /** How many of them there are. */
  armies: number;
  /** Ticks until it changes hands, or null when it cannot be told (see ticksToFall). */
  ticks: number | null;
  /** My own remaining armies — what decides whether losing the capital ends me. */
  armiesLeft: number;
  /** Whether the capital is already lost rather than merely under threat (#633). */
  fallen: boolean;
  /** Who holds it, when the chunk says — null while it is still mine, or when it cannot be told. */
  by: string | null;
}

/**
 * The siege on my own capital, or null when there is none (issue #629).
 *
 * The mirror of foreignCapitalAt, and it exists because the game already computed all of this and
 * showed it only to the attacker: playtest #624 watched a defender's client report their army as
 * plain "idle" while their capital fell, with nothing in the panel, the story or the Log.
 *
 * Armies only, matching the attacker's row, which reads the besieging ARMY's strength. Their
 * strengths are SUMMED rather than taking the largest: they grind together, and naming only the
 * biggest would promise the defender more time than they have — the unsafe direction.
 *
 * Null once the hex has flipped, the same rule foreignCapitalAt follows: an already-taken capital
 * has no siege left to warn about, and the claim must not outlive its truth. An unloaded chunk is
 * NOT that case — it keeps the warning and loses only the estimate.
 */
export function ownCapitalSiege(s: AppState): OwnCapitalSiege | null {
  const meta = s.meta;
  const myId = meta?.me?.empireId;
  if (!meta || myId === undefined) return null;
  const capitalHex = meta.empires.find((e) => e.id === myId)?.capitalHex;
  if (capitalHex === undefined) return null;

  // An empire already out has nothing to be warned about: the panel says it has fallen, and the
  // fall is behind it.
  if (meta.empires.find((e) => e.id === myId)?.eliminated === true) return null;

  // Neutral is not a captor (issue #736). 0 is the wire's "unowned" sentinel, not an empire, so a
  // hex reading 0 says nobody holds it — and a capital cannot fall TO nobody. The `!== null`
  // guard beside it covers an UNLOADED chunk; 0 is what a STALE one gives, which is exactly what
  // respawn produces: the client still holds the chunk from before the new capital was painted,
  // so the first screen after "Start again" told the player "Your capital has fallen to Empire 0"
  // — a false alarm naming a non-empire, the leak class #662 fixed elsewhere.
  const standing = ownerAt(s, capitalHex);
  const fallen = standing !== null && standing !== 0 && standing !== myId;

  const { strength, armies } = foreignBesiegersOn(meta, myId, capitalHex);
  // No besiegers and the hex still mine: nothing is happening. Once it has FALLEN the warning
  // stands whether or not anyone is still on the hex — ownership is the fact, and a defender whose
  // capital is held is one dead army from elimination either way (#633).
  if (armies === 0 && !fallen) return null;

  const mine = meta.forces.find((f) => f.empireId === myId);
  return {
    strength,
    armies,
    // A taken capital has no countdown left; the estimate belongs to the siege, not its outcome.
    ticks: fallen ? null : ticksToFall(controlAt(s, capitalHex), strength),
    armiesLeft: mine?.armies.length ?? meta.me?.armies.length ?? 0,
    fallen,
    by: fallen && standing !== null ? empireLabel(meta, standing) : null
  };
}

/**
 * "Your capital is under siege by a 100-str army — falls in ~3 ticks (you have 1 army left)".
 *
 * Deliberately the same shape as capitalSiegePhrase: the same verb ("falls", the Legend's word
 * for the ownership flip, #432/#559), the same estimate, and the armies-left clause last, where
 * it doubles as the caveat on the estimate. Read from the two sides of one siege the sentences
 * should agree, because they describe one event.
 */
export function ownSiegePhrase(siege: OwnCapitalSiege): string {
  // The capital is gone, and the only thing standing between this empire and elimination is its
  // remaining armies (CapturePass: capital lost AND no armies). That is more urgent news than the
  // siege that preceded it, so it must not be the state that says nothing (#633).
  if (siege.fallen) {
    const to = siege.by === null ? "" : ` to ${siege.by}`;
    return `Your capital has fallen${to} — you are out the moment your last army is gone (you have ${armiesLeftPhrase(siege.armiesLeft)})`;
  }
  const by =
    siege.armies === 1
      ? `a ${siege.strength}-str army`
      : `${siege.armies} armies, ${siege.strength} str in all`;
  const eta =
    siege.ticks === null ? "" : ` — falls in ~${siege.ticks} ${siege.ticks === 1 ? "tick" : "ticks"}`;
  return `Your capital is under siege by ${by}${eta} (you have ${armiesLeftPhrase(siege.armiesLeft)})`;
}

/** One of my own cities with foreign armies standing on it (issue #762). */
export interface OwnCitySiege {
  name: string;
  /** Combined strength of every foreign army on the hex — what grinds the control down. */
  strength: number;
  armies: number;
  /** Ticks until it changes hands, or null when the estimate cannot be told. */
  ticks: number | null;
}

/**
 * Every city of mine a foreign army is standing on, in the order meta lists them.
 *
 * The attacker's row has carried this since #755 — "besieging Kvaudrom — falls in ~5 ticks" —
 * while every defender-facing surface said nothing about the city at all: the garrison row
 * reported a battle with no name and no estimate, and the banner covered only the capital
 * (playtest #761). Relieving a city or letting it go is the one decision the defender gets, and
 * the game already computed the answer for the other side.
 *
 * Ownership comes from the CITY record rather than the hex's owner byte: that record is the
 * server's answer to whose city it is, and it is what the Cities list already reads. A city that
 * has actually changed hands stops being mine there, and #693 narrates the loss — so there is no
 * "fallen" branch here, unlike the capital, which an empire keeps warning about because losing it
 * is half an elimination rather than the end of a siege.
 *
 * Strengths are SUMMED, like the capital's: they grind together, and naming only the largest
 * would promise the defender more time than they have.
 */
export function ownCitySieges(s: AppState): OwnCitySiege[] {
  const meta = s.meta;
  const myId = meta?.me?.empireId;
  if (!meta || myId === undefined) return [];

  const out: OwnCitySiege[] = [];
  for (const city of meta.cities ?? []) {
    if (city.ownerEmpireId !== myId) continue;
    const { strength, armies } = foreignBesiegersOn(meta, myId, city.hex);
    if (armies === 0) continue;
    out.push({ name: city.name, strength, armies, ticks: ticksToFall(controlAt(s, city.hex), strength) });
  }
  return out;
}

/**
 * "Kvaudrom is under siege by a 100-str army — falls in ~3 ticks".
 *
 * ownSiegePhrase's shape without its armies-left clause: that clause is there because losing a
 * capital is half an elimination and the defender's remaining armies are the other half. A city
 * costs income and a scoreboard point, so the sentence stops at what is happening and when it
 * ends. Same verb as both siege sentences already in the product — "falls" is the Legend's word
 * for the ownership flip (#432) — because a defender reading their capital's warning and their
 * city's should not have to learn two vocabularies for one kind of event.
 */
export function ownCitySiegePhrase(siege: OwnCitySiege): string {
  const by =
    siege.armies === 1
      ? `a ${siege.strength}-str army`
      : `${siege.armies} armies, ${siege.strength} str in all`;
  const eta =
    siege.ticks === null ? "" : ` — falls in ~${siege.ticks} ${siege.ticks === 1 ? "tick" : "ticks"}`;
  return `${siege.name} is under siege by ${by}${eta}`;
}

/** A foreign capital whose hex I now own (issue #637) — the attacker's mirror of OwnCapitalSiege. */
export interface HeldCapital {
  /** The empire whose capital it is. */
  name: string;
  /** How many armies they have left — what stands between them and elimination. */
  armiesLeft: number;
}

/**
 * The foreign capitals I currently hold, or an empty list (issue #637).
 *
 * The defender gets a warning every tick their capital is held (#633). The attacker got a single
 * Log line on the capture tick (#534) and then nothing, while the state — I hold their capital,
 * they are out when their last army dies — is exactly as ongoing and as consequential. Playtest
 * #635 read several ticks of plain territory arithmetic over a capital that was still held,
 * confirmed by decoding the chunk's ownership byte rather than trusting the UI.
 *
 * Ownership of the HEX is the whole test, which is what separates this from foreignCapitalAt:
 * that one describes a siege and goes null the moment the hex flips, exactly where this one
 * starts. An eliminated empire is skipped — there is no elimination left to be close to.
 */
export function heldForeignCapitals(s: AppState): HeldCapital[] {
  const meta = s.meta;
  const myId = meta?.me?.empireId;
  if (!meta || myId === undefined) return [];

  const out: HeldCapital[] = [];
  for (const e of meta.empires) {
    if (e.id === myId || e.eliminated) continue;
    if (ownerAt(s, e.capitalHex) !== myId) continue;
    const theirs = meta.forces.find((f) => f.empireId === e.id);
    out.push({ name: empireLabel(meta, e.id), armiesLeft: theirs?.armies.length ?? 0 });
  }
  return out;
}

/**
 * "You hold Borealis's capital — they are out the moment their last army is gone (Borealis has 1
 * army left)".
 *
 * ownSiegePhrase's fallen branch read from the other side: the same elimination condition in the
 * same words, and the armies-left clause last, naming its subject (#537). Two accounts of one
 * capture that disagreed would be worse than one account missing.
 */
export function heldCapitalPhrase(held: HeldCapital): string {
  return (
    `You hold ${held.name}'s capital — they are out the moment their last army is gone ` +
    `(${held.name} has ${armiesLeftPhrase(held.armiesLeft)})`
  );
}

/** "2 armies left" / "1 army left" / "no armies left" — the distance to an elimination. */
export function armiesLeftPhrase(count: number): string {
  if (count === 0) return "no armies left";
  return `${count} ${count === 1 ? "army" : "armies"} left`;
}

/** "army", "2 armies, garrison" — what stands there, counted only when there is more than one. */
function countedForces(armies: number, garrisons: number): string {
  const noun = (n: number, one: string, many: string): string =>
    n === 1 ? one : `${n} ${many}`;
  const bits: string[] = [];
  if (armies > 0) bits.push(noun(armies, "army", "armies"));
  if (garrisons > 0) bits.push(noun(garrisons, "garrison", "garrisons"));
  return bits.join(", ");
}

/**
 * "45 hexes · ~2 ticks" for a route, or "45 hexes" when the ETA cannot be trusted.
 *
 * One formatter for two surfaces (issue #465): the drawer's queued row has always said this, and
 * the toolbar now says it WHILE the route is being planned — which is where the decision is
 * actually made, and where no number appeared at all until now. Sharing the function is the point:
 * the same march must not be described two different ways depending on which side of Confirm the
 * player is on.
 *
 * The fallback is panel.ts's rule: an unloaded chunk means walkTicks cannot replay the sim's
 * movement budget, and no ETA beats a wrong one. Costs come from meta (#186), never from here.
 */
export function routeSummary(s: AppState, path: number[]): string {
  const hexes = `${path.length} ${path.length === 1 ? "hex" : "hexes"}`;
  const meta = s.meta;
  const walk = meta
    ? walkTicks(path, (h) => terrainAt(s, h), meta.terrainMoveCost, meta.armyMovePointsPerTick)
    : null;
  return walk === null ? hexes : `${hexes} · ~${walk.ticks} ${walk.ticks === 1 ? "tick" : "ticks"}`;
}

/**
 * One line describing a queued order, in the same vocabulary the panel rows use.
 *
 * Move orders carry the ETA when the terrain under the path is known, and degrade to a bare hex
 * count when it isn't — same rule, and same reasoning, as the army rows: no ETA beats a wrong one.
 */
export function describeOrder(o: OrderDto, s: AppState): string {
  const me = s.meta?.me;
  const armies = byId(me?.armies ?? []);
  const garrisons = byId(me?.garrisons ?? []);

  switch (o.type) {
    case "move": {
      // A move ordered for an army that is ALREADY marching wholesale replaces the remaining
      // march, re-planned from where it stands — correct behaviour that the panel described
      // nowhere (issue #580, playtest #579 obs 1). The queued row and the Forces row sat one
      // above the other asserting two different ETAs for one army, and the three readings a
      // player could take of that — appends, replaces, refused — differ by half an hour of
      // arrival time. The clause is added after #465's estimate, never in place of it.
      const marching = (me?.armies ?? []).find((a) => a.id === o.armyId)?.path.length ?? 0;
      const line = `Move ${forceLabel("army", armies, o.armyId)} — ${routeSummary(s, o.path)}`;
      return marching > 0 ? `${line} — replaces the current march` : line;
    }
    case "garrison": {
      // WHERE it will be built (issue #912, playtest #911 obs 1). The strength is fixed at 50 and
      // the player never chose it; the hex is the one thing they did choose, and it sat unused in
      // the order — so two garrison orders read identically, and the ✕ beside each takes this
      // sentence verbatim as its accessible name, leaving a keyboard or screen-reader player no
      // way to tell which one it removes. Every other order names its subject; a garrison order's
      // subject is a hex.
      //
      // Same helper as the garrison row this order becomes (#904) and the Cities list, so one
      // fact is told one way (#537) — including #726's answer for a garrison on the capital.
      // Silent when there is no capital to measure from, like every other row that places itself.
      const where = s.meta === null ? "" : placeOfHex(s.meta, me?.empireId ?? 0, o.hex);
      const line = `Build garrison — ${o.strength} str`;
      return where === "" ? line : `${line} — ${where}`;
    }
    case "recruit":
      return `Recruit — ${o.strength} str`;
    case "reinforce":
      return `Reinforce ${forceLabel("army", armies, o.armyId)} — ${o.amount} str`;
    case "disband_army":
      return `Disband ${forceLabel("army", armies, o.armyId)}`;
    case "disband_garrison":
      return `Disband ${forceLabel("garrison", garrisons, o.garrisonId)}`;
  }
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text?: string
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/**
 * The "Orders this tick" section: what you have queued, and a way to take any of it back.
 *
 * Pending and submitted are listed together because the distinction is transport, not intent —
 * both execute at the next tick and both can still be cancelled. The chip carries the difference
 * for anyone who cares.
 *
 * No confirm dialog on cancel: per the spec cancelling is harmless (the order hasn't happened),
 * and a modal on a harmless action trains people to dismiss modals.
 */
export function renderOrdersSection(
  container: HTMLElement,
  s: AppState,
  cb: OrdersCallbacks,
  sendState?: SendState
): void {
  container.appendChild(el("h3", "panel-section-title", "Orders this tick"));

  // "queued" (issue #196; the old badge claimed the order was final): a submitted order can be
  // withdrawn right up to the tick — cancelling re-POSTs what's left and the server replaces the
  // set — so the badge must not contradict the ✕ beside it. What is fixed at the tick is the set
  // as it then stands.
  //
  // "not sent" for the unsent half once a send has failed (issue #851, playtest #850 obs 2). The
  // array an order sits in is not the whole story: a failed send deliberately LEAVES it pending
  // so Retry can resend it (OrderBuilder's own rule), so the row went on saying "sending…" for as
  // long as the player looked at it, while the only sign of trouble was a button quietly
  // enabling itself in the toolbar. The words are that button's banner — "Not sent —" — so one
  // fact is not told two ways (#537). Only the pending half: a submitted order is on the server
  // and still queued for the tick, whatever became of the send after it.
  const pendingState = sendState === "failed" ? "not sent" : "sending…";
  const entries: { order: OrderDto; state: "sending…" | "not sent" | "queued" }[] = [
    ...s.pendingOrders.map((order) => ({ order, state: pendingState as "sending…" | "not sent" })),
    ...s.submittedOrders.map((order) => ({ order, state: "queued" as const }))
  ];

  if (entries.length === 0) {
    container.appendChild(
      el("p", "orders-empty", "No orders queued — they execute at the next tick.")
    );
    return;
  }

  const list = el("ul", "orders-list");
  for (const { order, state } of entries) {
    const description = describeOrder(order, s);
    const row = el("li", "order-row");
    const cancel = el("button", "order-cancel", "✕");
    cancel.setAttribute("aria-label", `Cancel: ${description}`);
    cancel.addEventListener("click", (e) => {
      e.stopPropagation(); // the row is tappable too; a cancel must not also recentre the camera
      cb.onCancelOrder(order);
    });
    row.append(el("span", "order-label", description), el("span", "order-state", state), cancel);
    row.addEventListener("click", () => cb.onOrderTap(order));
    list.appendChild(row);
  }
  container.appendChild(list);

  // What the queue costs, and what it leaves. Both were invisible before #186 — the playtester
  // recovered them by subtracting treasuries across a tick. Only shown when something in the
  // queue actually costs money: a list of moves and disbands would otherwise carry a "Total: 0"
  // that reads as news and is not.
  const total = queuedCost(s);
  const left = projectedTreasury(s);
  if (total > 0 && left !== null) {
    // …and what it will cost EVERY tick after that (#822, playtest #821). The one-off total was
    // recoverable by subtracting treasuries across one tick, which is why #186 put it here; the
    // recurring half was recoverable only by subtracting upkeep across three, which is why it
    // belongs on the same line rather than nowhere. A delta rather than a projected total: the
    // empire's current upkeep comes from the last tick report, which a fresh session has not
    // received, and "+2 a tick" is true whether or not that number is known.
    //
    // Silent when the server never sent the rates, and when the queue adds no force at all — a
    // "+0 a tick" would read as news and is not.
    const upkeep = projectedUpkeep(s);
    const recurring = upkeep === null || upkeep === 0 ? "" : ` · upkeep +${commas(upkeep)} a tick`;
    container.appendChild(
      el("p", "orders-total", `Total: ${commas(total)} · treasury after: ${commas(left)}${recurring}`)
    );
  }
}

const commas = (n: number): string => n.toLocaleString("en-US");
