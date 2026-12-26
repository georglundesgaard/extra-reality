import { myEngagements } from "../battles";
import { appliedOrderCost } from "../cost";
import { BATTLE_CONTACT_RADIUS } from "../danger";
import { walkTicks } from "../eta";
import type { Meta, TickEvent } from "../net";
import { ownerAt, terrainAt } from "../orders";
import { bearing, hexDistance, NEAR_RADIUS, placeFromCapital, placeOfHex } from "./place";
import type { AppState } from "../store";
import {
  capitalSiegePhrase,
  myBesiegersOn,
  empireLabel,
  forceLabel,
  foreignCapitalAt,
  heldCapitalPhrase,
  heldForeignCapitals,
  ownCapitalSiege,
  ownSiegePhrase
} from "./orders";

// Re-exported where they have always lived, so the story's own callers and tests keep one import
// (the implementations moved to ./place in issue #804, to be shared with the Cities list).
export { bearing, NEAR_RADIUS };

/** A validated wire event. Mirrors the server's flat ReportEventDto; see its docstring. */
export interface ReportEventEntry {
  type: string;
  [k: string]: unknown;
}

function isEventEntry(v: unknown): v is ReportEventEntry {
  return typeof v === "object" && v !== null && typeof (v as Record<string, unknown>).type === "string";
}

const num = (o: ReportEventEntry, k: string): number | null =>
  typeof o[k] === "number" ? (o[k] as number) : null;
const str = (o: ReportEventEntry, k: string): string | null =>
  typeof o[k] === "string" ? (o[k] as string) : null;

/**
 * Where something happened, with the story's leading space — or "" when nothing can be said.
 *
 * Delegates to [placeOfHex] (issue #958): the story had its own copy, which lost the distance #862
 * gave the Empire tab and never knew a rival's capital as an anchor, so a fight 3 hexes from
 * Opponent 7's capital read "north of your capital" — one fact told two ways (#537). Era-safe
 * (#684): capitals never move and only discovered cities are on the wire, so nothing here reads
 * live state that a past tick could contradict.
 */
function place(hex: number | null, meta: Meta, myEmpireId: number): string {
  if (hex === null) return "";
  const where = placeOfHex(meta, myEmpireId, hex);
  return where === "" ? "" : ` ${where}`;
}

/** Every empire the story names goes through here (issue #662): when two empires share a display
 *  name, the paragraph has to say WHICH one, or a reader takes three sentences about three rivals
 *  for three sentences about one. empireLabel adds the number only when a name actually collides. */
const empireName = (meta: Meta, id: number): string => empireLabel(meta, id);

/**
 * What the naming helpers need that is fixed for one story: who is reading, which forces this
 * report says died, and which ERA the tick belongs to.
 *
 * `historical` is issue #684's rule in one flag. A positional label ("Army 2") is counted off the
 * roster at RENDER time, so it only names the unit the player watched while the tick being told is
 * the tick the client is living in — the single caller this module was written for. Point it at a
 * tick the player opened out of the Log and every casualty since has renumbered the survivors
 * behind it, so the same words name a different unit. The `#<id>` form is this module's own answer
 * for a force it cannot place, it cannot collide with a positional label, and the id is the one
 * thing about a force that never changes.
 */
interface Naming {
  meta: Meta;
  fell: { empireId: number; kind: string; forceId: number }[];
  myEmpireId: number;
  historical: boolean;
}

/**
 * How [tickStory] should read the tick it is given (issue #684).
 *
 * The module was written for one caller — renderReport narrating the newest tick — and several of
 * its passes quietly rely on that, letting "now" stand in for "this tick": they name forces by
 * their position in the CURRENT roster, place a battle where its force stands CURRENTLY, count the
 * enemies still on a hex, estimate a march from the route an army has queued, and unshift the
 * standing sieges (#629, #637) that no event in the payload reports at all.
 *
 * Setting `historical` tells the story it is narrating a tick the player selected out of the Log,
 * where every one of those reads is a claim about a different moment than the one being told. The
 * rule it turns on is a single sentence: **a historical story tells what this tick's payload says
 * happened, and never what is true at render time.** So forces take their stable `#<id>` names and
 * the five live-state passes emit nothing — which costs a past tick its bearings and its
 * standing-siege lines, and keeps every battle, death, march, capture, discovery, purchase,
 * rejection, elimination and economy sentence the payload itself carries.
 *
 * World geometry and the sim's own constants are NOT live state in this sense and stay in use: the
 * map's width, the terrain under a hex, the cost tables, and a capital hex the sim never
 * reassigns — which is what keeps a payload-carried hex (a death, a discovery, a new garrison)
 * placeable in a past tick when a roster-derived one is not.
 */
export interface StoryOptions {
  /** True when this is a tick out of the Log rather than the newest tick the client holds. */
  historical?: boolean;
}

const sortedById = (fs: { id: number }[]): { id: number }[] => [...fs].sort((a, b) => a.id - b.id);

/**
 * The panel's own name for a force — "Army 2" while it is on the board, "Army #9" once it is not.
 *
 * A force destroyed this tick is already gone from `meta` by the time the story renders, so the
 * lookup misses in exactly the lines that report its death. This used to bail to a bare "army",
 * which lost the identity and read in lower case at the start of a sentence: "your army fought
 * Georg's Army 1, taking 42 losses (now 0)" between correctly-labelled live siblings (#206).
 *
 * The answer was already in the shared `forceLabel`: a positional number for a force in the list,
 * and `#<id>` for one that is not. Reusing it keeps the log and the panel calling a unit the same
 * thing (the issue's own requirement), and the `#` form cannot collide with a positional label —
 * which reconstructing the pre-tick roster would, since removing a low-numbered casualty renumbers
 * every survivor behind it and "Army 2" would then mean two different units in one report.
 */
function forceLabelOf(n: Naming, empireId: number, kind: string, forceId: number | null): string {
  const { meta, fell, myEmpireId } = n;
  const noun = kind === "garrison" ? "garrison" : "army";
  if (forceId === null) return noun;

  // A past tick gets the stable id and nothing else (issue #684) — including for the dead, whose
  // death form below is a PRE-TICK position reconstructed from today's roster, and so is wrong by
  // exactly the forces that have died in the meantime.
  if (n.historical) return `${kind === "garrison" ? "Garrison" : "Army"} #${forceId}`;

  const mine = empireId === myEmpireId;
  const forces = mine
    ? kind === "garrison" ? meta.me?.garrisons ?? [] : meta.me?.armies ?? []
    : (() => {
        const f = meta.forces.find((x) => x.empireId === empireId);
        return kind === "garrison" ? f?.garrisons ?? [] : f?.armies ?? [];
      })();

  // A force this report says died is missing from the roster for a KNOWN reason, so the death
  // label can name it properly instead of falling back to the raw id (issue #528): for every tick
  // a foe survived the fight line called it "Army 3", and on the tick it died the same tick's
  // story called it "Army #13" in one sentence and "Army 3 (#13)" in the next. One unit, one
  // name, in every sentence of the tick that ends it.
  //
  // The death FORM, parenthesised id and all — not a bare "Army 3". #206's rule is that a bare
  // positional label must never be ambiguous inside one report, and a casualty's removal
  // renumbers every survivor behind it; the id is what makes the two sentences safely identical.
  // A force absent from both the roster and this report's deaths still falls back to "#<id>",
  // which is the honest answer for a kill this viewer was never told about.
  if (fell.some((d) => d.empireId === empireId && d.kind === kind && d.forceId === forceId)) {
    return deathLabelOf(n, empireId, kind, forceId);
  }

  return forceLabel(kind === "garrison" ? "garrison" : "army", sortedById(forces), forceId);
}

/**
 * The death-line label (issue #269, Georg's option-2 ruling): the PRE-TICK positional name the
 * player has been tracking, bridged to the id every later reference uses — "Army 1 (#64)". Only
 * destruction sentences take this form; the living keep bare positional labels and any later
 * reference to the dead keeps the bare #id, so #206's no-ambiguity rule survives — even when the
 * casualty's removal renumbers a survivor onto the same words next tick, the parenthesized id
 * says which unit is meant.
 *
 * The pre-tick roster is reconstructed exactly: the post-tick roster plus every force this
 * report says died this tick ([fell]). Recruits take ids above every existing force, so their
 * presence cannot shift a lower id's position. A third empire's kills this report never carries
 * could shift a computed position — the id in parentheses is what keeps even that misnumbering
 * harmless.
 */
function deathLabelOf(n: Naming, empireId: number, kind: string, forceId: number | null): string {
  const { meta, fell, myEmpireId } = n;
  const noun = kind === "garrison" ? "Garrison" : "Army";
  if (forceId === null) return noun.toLowerCase();
  if (n.historical) return `${noun} #${forceId}`;
  const mine = empireId === myEmpireId;
  const survivors = mine
    ? kind === "garrison" ? meta.me?.garrisons ?? [] : meta.me?.armies ?? []
    : (() => {
        const f = meta.forces.find((x) => x.empireId === empireId);
        return kind === "garrison" ? f?.garrisons ?? [] : f?.armies ?? [];
      })();
  const ids = new Set(survivors.map((f) => f.id));
  for (const d of fell) if (d.empireId === empireId && d.kind === kind) ids.add(d.forceId);
  const position = [...ids].sort((a, b) => a - b).indexOf(forceId) + 1;
  if (position === 0) return `${noun} #${forceId}`;
  return `${noun} ${position} (#${forceId})`;
}

/** [forceLabelOf] with its owner attached, for use at the start of a sentence. */
function forceName(n: Naming, empireId: number, kind: string, forceId: number | null): string {
  const mine = empireId === n.myEmpireId;
  const label = forceLabelOf(n, empireId, kind, forceId);
  if (forceId === null) return mine ? `your ${label}` : `their ${label}`;
  return mine ? `Your ${label}` : `${empireName(n.meta, empireId)}'s ${label}`;
}

const commas = (n: number): string => n.toLocaleString("en-US");

/** "1 hex" / "2 hexes" — the plural is spelled out because none of this module's nouns take a
 *  bare "s" ("hexes", "losses"). Every count-plus-noun sentence goes through this (issue #187:
 *  the Log printed "You took 1 hexes from Georg"). */
const counted = (n: number, singular: string, plural: string): string =>
  `${n} ${n === 1 ? singular : plural}`;
const hexes = (n: number): string => counted(n, "hex", "hexes");
const losses = (n: number): string => counted(n, "loss", "losses");

/** How many surviving enemy forces of one owner, kind and hex pool into one line (issue #1057). */
const POOL_ENEMY_SURVIVORS_AT = 3;

/** Where a surviving foe stands now, from the roster — the "same fight" half of the pooling key
 *  (issue #1057), so two stacks of one owner in two places are never summed into one. */
function foeHex(meta: Meta, o: Opponent): number | null {
  const force = meta.forces.find((f) => f.empireId === o.empireId);
  const list = o.kind === "garrison" ? force?.garrisons : force?.armies;
  return list?.find((x) => x.id === o.forceId)?.hex ?? null;
}

/** Identity of an opponent entry across battle events — ids are per-kind, so kind rides along. */
const opponentKey = (o: Opponent): string => `${o.empireId}:${o.kind}:${o.forceId}`;

/** "3 of Redmark's armies" / "5 enemy forces" — a shared stack named by count, never by singling
 *  one member out (issue #205: one survivor's name and numbers repeated down the log). */
function describeOpposition(opponents: Opponent[], meta: Meta): string {
  const empires = [...new Set(opponents.map((o) => o.empireId))];
  if (empires.length > 1) return `${opponents.length} enemy forces`;
  const kinds = new Set(opponents.map((o) => (o.kind === "garrison" ? "garrison" : "army")));
  const noun = kinds.size > 1 ? "forces" : kinds.has("garrison") ? "garrisons" : "armies";
  return `${opponents.length} of ${empireName(meta, empires[0])}'s ${noun}`;
}

/**
 * Player prose for every (orderType, reason) pair TickPipeline emits for the three order types a
 * player can get wrong from the UI. Anything outside this table goes through the fallback
 * sentence in [tickStory] instead — a new sim rejection must never render as nothing.
 */
const REJECTION_PROSE: Record<string, Record<string, string>> = {
  garrison: {
    "empire not found or eliminated": "Your garrison order failed: your empire is gone.",
    "hex not owned": "Your garrison order failed: you do not own that hex.",
    "hex is water": "Your garrison order failed: you cannot build a garrison on water.",
    "garrison already exists": "Your garrison order failed: that hex already has a garrison.",
    "strength must be positive": "Your garrison order failed: the strength must be positive.",
    "cannot afford": "Your garrison order failed: your treasury cannot afford it."
  },
  recruit: {
    "empire not found or eliminated": "Your recruit order failed: your empire is gone.",
    "strength must be positive": "Your recruit order failed: the strength must be positive.",
    "cannot afford": "Your recruit order failed: your treasury cannot afford it.",
    "capital not owned": "Your recruit order failed: you no longer hold your capital."
  },
  reinforce: {
    "empire not found or eliminated": "Your reinforce order failed: your empire is gone.",
    "army not found or not owned": "Your reinforce order failed: that army is gone or not yours.",
    "army not at capital": "Your reinforce order failed: the army must be at your capital.",
    "amount must be positive": "Your reinforce order failed: the amount must be positive.",
    "cannot afford": "Your reinforce order failed: your treasury cannot afford it."
  }
};

/**
 * Player prose for the two notes `Main.kt`'s spawn path writes (issue #680). Ordered, and matched
 * by exact note, so a future note cannot fall into the wrong sentence.
 */
const SPAWN_PROSE: ReadonlyArray<readonly [string, string]> = [
  ["respawn", "Your empire fell — you have started again, somewhere else on the map."],
  ["spawn", "Your empire begins here."]
];

/**
 * The note TickPipeline records beside an order_rejected event: `<prefix>: <reason>`, where the
 * prefix matches the sim's own wording — "build garrison", not the wire's "garrison". Used to
 * drop exactly that note once the typed event has produced a sentence, so the same failure is
 * not told twice in two dialects. Notes that pair with nothing stay verbatim.
 */
function rejectionNote(orderType: string, reason: string): string {
  const prefix = orderType === "garrison" ? "build garrison" : orderType.replace(/_/g, " ");
  return `${prefix}: ${reason}`;
}

/**
 * The viewing empire's tick as ordered paragraphs.
 *
 * Order tells the tick as a story: battles (the dramatic beat), then deaths, movements,
 * an empire's end, cities, territory, economy, and finally any note no typed event covers — so
 * nothing a pass
 * reported is silently dropped.
 *
 * Never throws. Every field is read through a validator, and anything unrecognised simply does
 * not produce a sentence; a malformed event must not cost the player the rest of their tick.
 *
 * Takes the whole [AppState] rather than just [Meta] because the movement ETA replays the sim's
 * budget walk, which needs per-hex terrain, and terrain lives in the loaded chunks.
 *
 * `previous` is the tick before this one, when the log still holds it — the ONLY thing it is read
 * for is noticing a fight that ended without a kill (issue #504). Optional and tail-position so
 * every existing call site keeps compiling and keeps its exact behaviour (#231's lesson).
 *
 * `opts.historical` says the tick is one the player OPENED out of the Log rather than the one the
 * client is living in — see [StoryOptions].
 */
export function tickStory(
  e: TickEvent,
  s: AppState,
  previous: TickEvent | null = null,
  opts: StoryOptions = {}
): string[] {
  const out: string[] = [`Tick ${e.tick}.`];
  const meta = s.meta;
  if (!meta) return [...out, "A quiet tick."];
  const myEmpireId = meta.me?.empireId;
  if (myEmpireId === undefined) return [...out, "A quiet tick."];
  const historical = opts.historical === true;

  const raw = e.perEmpire[String(myEmpireId)] as Record<string, unknown> | undefined;
  const events: ReportEventEntry[] = Array.isArray(raw?.events) ? raw.events.filter(isEventEntry) : [];
  const notes: string[] = Array.isArray(raw?.notes)
    ? (raw.notes as unknown[]).filter((n): n is string => typeof n === "string")
    : [];

  const of = (type: string): ReportEventEntry[] => events.filter((x) => x.type === type);
  const battles = of("battle");
  const body: string[] = [];

  /** How many of our forces were swinging at one enemy force. Kill attribution reads it for the
   *  destruction pass, and the battle pass reads it to decide whether an inline "inflicting" is
   *  honest — the foe's lossInflicted is its TOTAL for the tick, so it may sit beside a name only
   *  when that name's force was its sole engager (issue #205). */
  const engagementCount = (empireId: number, forceId: number | null): number =>
    battles.filter((b) =>
      Array.isArray(b.opponents) &&
      b.opponents.filter(isOpponent).some((o) => o.forceId === forceId && o.empireId === empireId)
    ).length;

  /** The dead this force brought down with nobody else of ours swinging at them. */
  const soleKills = (b: ReportEventEntry): Opponent[] =>
    (Array.isArray(b.opponents) ? b.opponents.filter(isOpponent) : [])
      .filter((o) => o.strengthAfter <= 0 && engagementCount(o.empireId, o.forceId) === 1);

  /**
   * Whether this force's cost is already stated by the battle pass, so the destruction pass must
   * not state it again.
   *
   * `lossTaken` is a force's total for the TICK, across every opponent it met — never a per-kill
   * figure. Exactly one line may carry it, or a reader adds it up: a force credited with two sole
   * kills had it stapled to both destruction sentences, reading as twice what it actually paid.
   *
   * The one case where the battle pass stays silent is a force that met only dead foes and owns
   * exactly one of those kills — then that single destruction sentence carries the cost, which is
   * the detail a one-on-one fight would otherwise lose by having its kill told elsewhere.
   */
  const costStated = (b: ReportEventEntry): boolean => {
    const opponents = Array.isArray(b.opponents) ? b.opponents.filter(isOpponent) : [];
    if (opponents.length === 0) return true;
    if (opponents.some((o) => o.strengthAfter > 0)) return true;
    return soleKills(b).length !== 1;
  };

  /**
   * Every hex where this tick's fighting happened, in first-seen order. The engagement status —
   * all-clear, or the count still standing — is a claim about the HEX, not about any one force's
   * fate, so it is emitted once per hex as its own closing line after the dead are told (issue
   * #207: the count sat only on a dead unit's line, invisible to the units that can act on it).
   */
  const foughtHexes = new Set<number>();
  /** The subset of [foughtHexes] this tick tells a battle or destruction sentence about, so the
   *  status line can tell "already placed above" from "floating on its own" (issue #876). */
  const narratedHexes = new Set<number>();
  /** Surviving foes whose loss/strength an inline battle sentence already carried. */
  const numbersTold = new Set<string>();

  // Every death this report carries, for deathLabelOf's pre-tick roster reconstruction (#269).
  // Computed here rather than beside the destruction pass because the BATTLE lines need it too:
  // a force that dies this tick is named in both, and both must call it the same thing (#528).
  const fell = of("force_destroyed").flatMap((d) => {
    const e = num(d, "empireId");
    const f = num(d, "forceId");
    return e !== null && f !== null ? [{ empireId: e, kind: str(d, "kind") ?? "army", forceId: f }] : [];
  });

  /** Everything the naming helpers need for this story, era included — see [Naming]. */
  const naming: Naming = { meta, fell, myEmpireId, historical };

  /**
   * A bearing this story is entitled to give.
   *
   * `place` itself is era-safe — the capital it measures from is never reassigned by the sim — but
   * its CALLERS are not all alike: a hex that came out of the payload (a death, a discovery, a
   * garrison built) says where the thing was when it happened, while a hex derived from a roster
   * lookup says only where that force stands now. This wraps the second kind (issue #684).
   */
  const placeDerived = (hex: number | null): string => (historical ? "" : place(hex, meta, myEmpireId));

  /**
   * Where the tick's own payload says a fight was, or null when it does not say (issue #870).
   *
   * Since #882 the battle event carries its own force's hex, straight from the sim — the answer
   * for a static siege's middle ticks, which have no march and no death to read one from. Reports
   * stored before that carry none, so [battleHex] derives one from the roster, and for a past tick
   * that derivation is a claim about now, which is why `placeDerived` blanks it. But the report
   * often DOES carry the hex, in another event about the same fight: a foe that died
   * carries the hex it died on, and a force that marched carries where its march ended (the sim
   * resolves combat after movement, so that is where it fought). Both are payload, so both are
   * era-safe, and placing the fight by them makes the battle sentence agree with the destruction
   * sentence for the same fight instead of contradicting it by silence (#537, playtest #868 obs 1).
   */
  const destroyedHex = new Map<string, number>();
  for (const d of of("force_destroyed")) {
    const e = num(d, "empireId");
    const f = num(d, "forceId");
    const h = num(d, "hex");
    if (e !== null && f !== null && h !== null) destroyedHex.set(`${e}/${str(d, "kind") ?? "army"}/${f}`, h);
  }
  const marchedTo = new Map<number, number>();
  for (const m of of("army_moved")) {
    const f = num(m, "forceId");
    const t = num(m, "toHex");
    if (f !== null && t !== null) marchedTo.set(f, t);
  }
  const toldBattleHex = (
    opponents: Opponent[],
    kind: string,
    forceId: number | null,
    eventHex: number | null
  ): number | null => {
    // The dead foe first: it is the more specific fact of the two, and a force can march and then
    // fight somewhere its own `toHex` no longer describes only if the sim moves it again, which
    // it does not within a tick.
    for (const o of opponents) {
      const h = destroyedHex.get(`${o.empireId}/${o.kind}/${o.forceId}`);
      if (h !== undefined) return h;
    }
    // Then the event's own hex (#882) — ahead of everything below, which is only ever the same
    // fact read second-hand (our own force's death hex, or the end of its march, are both where
    // it stood). Behind the dead foe, though: contact reaches three hexes, so the kill can be
    // told somewhere other than where we stood, and the fight line must name the place the kill
    // line names (#537). Old reports have no `hex` here and fall through to the derivation.
    if (eventHex !== null) return eventHex;
    // Our OWN dead say it just as well (issue #880, playtest #879 obs 1). `destroyedHex` is built
    // from every death in the tick, ours included — it is the same event the "You lost your Army
    // #32 at Daupov" sentence places itself by — but reading only the opponents' keys left the
    // loser's copy of a fight unplaced while the winner's copy read correctly. A garrison reaches
    // this too, which is the only hex it will ever have: it does not march.
    if (forceId !== null) {
      const mine = destroyedHex.get(`${myEmpireId}/${kind}/${forceId}`);
      if (mine !== undefined) return mine;
    }
    if (kind !== "army" || forceId === null) return null;
    return marchedTo.get(forceId) ?? null;
  };

  /**
   * "\u002c 43 hexes north-east of your capital" for a city, or "" when there is no capital to
   * measure from.
   *
   * Distance AND bearing, unlike [place]: a city is a fixed thing a player navigates to, and both
   * city passes say where it is the same way — the rule #537 set for two surfaces describing one
   * fact. Era-safe (#684) because the hex comes off the wire and the sim never moves a capital.
   */
  const cityPlace = (hex: number): string => {
    const place = placeFromCapital(meta, myEmpireId, hex);
    return place === "" ? "" : `, ${place}`;
  };

  /**
   * Identical battle lines collapse into one counted sentence (issue #730), the way identical
   * purchases have since #675.
   *
   * On the tick that decided a siege, nine of the defender's armies each printed the same
   * sentence with the same numbers, and 18 of the story's 24 lines were two facts repeated —
   * burying the destruction lines and "The area lies open" that actually mattered (playtest
   * #729). Aggregating is not deduping: the COUNT is a fact the repetition was failing to give,
   * and "each" is what keeps the numbers honest, since they are true of every one of those
   * armies rather than summed across them.
   *
   * Keyed on the kind, the fight and the place (the action) and anything said beyond the cost, so
   * an army that came out of the same fight at a genuinely different strength keeps its own line —
   * that difference is its tick. A difference of ONE point is not (issue #1062, playtest #1060):
   * #981's pro-rata split hands out integer losses, so ten identical armies took 4 or 5 and stood
   * at 89 or 90, and were told as three sentences split only by the rounding. A force joins a line
   * while its loss and its strength stay within one point of every other on it, and the line then
   * gives the range ("each taking 4–5 losses (now 89–90)"); when every value agrees the wording is
   * exactly what it always was.
   */
  type BattleLine = {
    at: number; kind: string; who: string; action: string; extra: string;
    loss: [number, number]; after: [number, number]; count: number;
  };
  const battleLines = new Map<string, BattleLine[]>();
  const span = ([lo, hi]: [number, number]): string => (lo === hi ? `${lo}` : `${lo}–${hi}`);
  const battleSentence = (e: BattleLine): string => {
    const cost = `taking ${span(e.loss)} ${e.loss[1] === 1 ? "loss" : "losses"} (now ${span(e.after)})${e.extra}`;
    return e.count === 1
      ? `${e.who} ${e.action}, ${cost}.`
      : `${e.count} of your ${e.kind === "garrison" ? "garrisons" : "armies"} ${e.action}, each ${cost}.`;
  };
  /** Widens [lo, hi] to take `v`, or null when that would span more than the split's remainder. */
  const widen = ([lo, hi]: [number, number], v: number): [number, number] | null => {
    const next: [number, number] = [Math.min(lo, v), Math.max(hi, v)];
    return next[1] - next[0] <= 1 ? next : null;
  };
  const addBattle = (kind: string, who: string, action: string, lossTaken: number, strengthAfter: number, extra = ""): void => {
    const key = `${kind}\u0000${action}\u0000${extra}`;
    const lines = battleLines.get(key) ?? [];
    battleLines.set(key, lines);
    for (const line of lines) {
      const loss = widen(line.loss, lossTaken);
      const after = widen(line.after, strengthAfter);
      if (loss === null || after === null) continue;
      line.loss = loss;
      line.after = after;
      line.count++;
      body[line.at] = battleSentence(line);
      return;
    }
    const line: BattleLine = {
      at: body.length, kind, who, action, extra,
      loss: [lossTaken, lossTaken], after: [strengthAfter, strengthAfter], count: 1
    };
    lines.push(line);
    body.push(battleSentence(line));
  };

  // --- battles ---------------------------------------------------------------------------
  for (const b of battles) {
    const forceId = num(b, "forceId");
    const lossTaken = num(b, "lossTaken");
    const strengthAfter = num(b, "strengthAfter");
    if (lossTaken === null || strengthAfter === null) continue;
    const kind = str(b, "kind") ?? "army";
    const who = forceName(naming, myEmpireId, kind, forceId);

    const opponents = Array.isArray(b.opponents) ? b.opponents.filter(isOpponent) : [];
    // The SURVIVOR, not opponents[0]. A kill is told once by the destruction pass below, keyed on
    // the enemy that died; describing it here too printed one "destroyed" claim per own swinging
    // force, which is how five of ours reported three kills (#178).
    const first = opponents.find((o) => o.strengthAfter > 0);
    // Two different questions, so two different hexes. WHERE THE FIGHT WAS is answered by the
    // tick's payload when it says (issue #870), and placed in full exactly as the destruction
    // pass places its own; only the roster-derived fallback is era-limited. WHERE THE FORCE
    // STANDS NOW is what `foughtHexes` needs below, because the status line counts the enemies
    // standing on the cluster's hexes (#346) — a render-time question, and the right one for it.
    const toldHex = toldBattleHex(opponents, kind, forceId, num(b, "hex"));
    const atHex = battleHex(meta, forceId, kind, first);
    const where = toldHex !== null ? place(toldHex, meta, myEmpireId) : placeDerived(atHex);

    if (opponents.length === 0) {
      addBattle(kind, who, `fought${where}`, lossTaken, strengthAfter);
      continue;
    }
    if (first === undefined) {
      // Everything this force met is dead. The kill itself is told below — but that sentence only
      // carries THIS force's cost when it was the sole killer. Shared every kill, and what the
      // force paid would go unreported entirely, which is how moving the kill out of this loop
      // quietly dropped information the old renderer gave.
      if (soleKills(b).length === 1) continue;
      // The fought line answers its own question (#270, playtest #268): one dead foe by name,
      // several by the #205 count form — never each by name, since the destruction sentences
      // below already name every one of them and this line must not duplicate them. The name
      // goes through forceName/describeOpposition, so however #269 settles the dead-force label
      // question, this line inherits it.
      const deadOpposition =
        opponents.length === 1
          ? forceName(naming, opponents[0].empireId, opponents[0].kind, opponents[0].forceId)
          : describeOpposition(opponents, meta);
      addBattle(kind, who, `fought ${deadOpposition}${where}`, lossTaken, strengthAfter);
      continue;
    }

    const survivors = opponents.filter((o) => o.strengthAfter > 0);
    if (atHex !== null) {
      foughtHexes.add(atHex);
      narratedHexes.add(atHex); // this tick tells a battle sentence about it, place included
    }

    if (survivors.length === 1 && engagementCount(first.empireId, first.forceId) === 1) {
      // Sole engager of a single survivor: every point of the foe's loss came from this force,
      // so the inline attribution is honest and the sentence stays exactly as it always was.
      const foe = forceName(naming, first.empireId, first.kind, first.forceId);
      const foeNoun = first.kind === "garrison" ? "garrison" : "army";
      numbersTold.add(opponentKey(first));
      addBattle(
        kind,
        who,
        `fought ${foe}${where}`,
        lossTaken,
        strengthAfter,
        ` and inflicting ${first.lossInflicted} (their ${foeNoun} stands at ${first.strengthAfter})`
      );
      continue;
    }

    // Shared stack (issue #205): the foe's numbers are a fact about the FOE — its lossInflicted
    // is its total across every engager — so this line carries only what is genuinely this
    // force's own, its cost. A single shared foe is still named (the name is unambiguous, only
    // the number was not); several get a count. Each survivor's numbers follow once, below.
    const opposition =
      opponents.length === 1
        ? forceName(naming, first.empireId, first.kind, first.forceId)
        : describeOpposition(opponents, meta);
    addBattle(kind, who, `fought ${opposition}${where}`, lossTaken, strengthAfter);
  }

  // --- surviving enemies, told once ------------------------------------------------------
  // One line per surviving foe whose numbers no battle line carried — however many of our
  // forces engaged it, its total loss and standing strength appear exactly once, so the log
  // can be added up (issue #205). The dead are the destruction pass's, immediately below.
  //
  // Three or more of one owner's forces of one kind, standing on one hex, pool into ONE line
  // (issue #1057, playtest #1056): ten of Georg's armies on a capital printed ten lines differing
  // by a digit and pushed the outcome off a phone, while the defender's own forces were already
  // counted into one (#730). Summed, not "each" — unlike our own identical lines, these differ —
  // and the sums are the very numbers the per-force lines carried, so the log still adds up
  // (#205). Named through describeOpposition, the words the battle line above already used for
  // the same stack ("fought 10 of Georg's armies"), so the two lines cannot drift (#537). One or
  // two keep their own named lines: a small fight reads as it always has.
  const summarized = new Set<string>();
  const survivorGroups = new Map<string, Opponent[]>();
  for (const b of battles) {
    for (const o of (Array.isArray(b.opponents) ? b.opponents.filter(isOpponent) : [])) {
      if (o.strengthAfter <= 0) continue;
      const key = opponentKey(o);
      if (numbersTold.has(key) || summarized.has(key)) continue;
      summarized.add(key);
      const groupKey = `${o.empireId}:${o.kind}:${foeHex(meta, o) ?? "?"}`;
      const group = survivorGroups.get(groupKey);
      if (group === undefined) survivorGroups.set(groupKey, [o]);
      else group.push(o);
    }
  }
  for (const group of survivorGroups.values()) {
    if (group.length >= POOL_ENEMY_SURVIVORS_AT) {
      const lost = group.reduce((n, o) => n + o.lossInflicted, 0);
      const stand = group.reduce((n, o) => n + o.strengthAfter, 0);
      body.push(`${describeOpposition(group, meta)} lost ${lost} this tick and stand at ${stand} in all.`);
      continue;
    }
    for (const o of group) {
      const foe = forceName(naming, o.empireId, o.kind, o.forceId);
      body.push(`${foe} lost ${o.lossInflicted} this tick and stands at ${o.strengthAfter}.`);
    }
  }

  // --- destructions ----------------------------------------------------------------------
  //
  // One sentence per force that actually died, keyed on its identity — counting sentences off
  // anything but the dead force is what over-claimed.
  //
  // The dedupe is defence-in-depth, NOT a fix for duplicates that occur today: BattlePass delivers
  // each ForceDestroyed once to the owner and once to each DISTINCT killer empire, and engaged()
  // rejects same-empire pairs, so no viewer's report can hold one kill twice as the sim stands.
  // #178 asks for it by name, it costs a Set, and it is what keeps this pass honest if that
  // delivery ever changes.
  const told = new Set<string>();
  for (const d of of("force_destroyed")) {
    const ownerId = num(d, "empireId");
    const forceId = num(d, "forceId");
    if (ownerId === null) continue;
    const kind = str(d, "kind") ?? "army";
    const hex = num(d, "hex");
    const where = place(hex, meta, myEmpireId);

    const key = `${ownerId}/${kind}/${forceId}`;
    if (told.has(key)) continue;
    told.add(key);

    if (hex !== null) {
      foughtHexes.add(hex);
      narratedHexes.add(hex); // the destruction sentence names the place too
    }
    if (ownerId === myEmpireId) {
      const killers = Array.isArray(d.byEmpireIds)
        ? (d.byEmpireIds as unknown[]).filter((x): x is number => typeof x === "number")
        : [];
      const by = killers.length ? ` to ${killers.map((k) => empireName(meta, k)).join(" and ")}` : "";
      // Named, not just "your army": this is the one line about that unit the player gets, and
      // "You lost your army" beside three surviving "Your Army N" lines says nothing about which.
      body.push(`You lost your ${deathLabelOf(naming, ownerId, kind, forceId)}${where}${by}.`);
      continue;
    }

    // Which of ours were swinging at this one. Their number changes the attribution but never the
    // number of sentences.
    const mine = battles.filter((b) =>
      Array.isArray(b.opponents) &&
      b.opponents.filter(isOpponent).some((o) => o.forceId === forceId && o.empireId === ownerId)
    );
    const foe = `${empireName(meta, ownerId)}'s ${deathLabelOf(naming, ownerId, kind, forceId)}`;

    if (mine.length === 0) {
      body.push(`You destroyed ${foe}${where}.`);
      continue;
    }
    if (mine.length === 1) {
      // One killer can own the sentence, so its losses ride along — the detail a single-force
      // fight would otherwise lose by moving the kill out of the battle pass.
      const b = mine[0];
      const who = forceName(naming, myEmpireId, str(b, "kind") ?? "army", num(b, "forceId"));
      const lossTaken = num(b, "lossTaken");
      const strengthAfter = num(b, "strengthAfter");
      const cost =
        !costStated(b) && lossTaken !== null && strengthAfter !== null
          ? `, taking ${losses(lossTaken)} (now ${strengthAfter})`
          : "";
      body.push(`${who} destroyed ${foe}${where}${cost}.`);
      continue;
    }
    // Several killers: no single force's losses describe the kill, so the sentence names the
    // group and the per-force costs stay in that force's own battle line.
    body.push(`${ourForces(mine)} destroyed ${foe}${where}.`);
  }

  // --- engagement status, once per hex ---------------------------------------------------
  // After the dead are counted, one closing line per battle CLUSTER — not per hex (issue #346,
  // surfaced by the first real multi-hex tick): BattlePass's contact radius means one fight
  // spans a neighborhood. World 2's tick 24 had a force die at 16550 against enemies standing
  // at 16548 and 16554 — three hexes, ONE engagement — and per-hex tails printed two identical
  // 'battle continues' lines plus an all-clear for the dead force's own hex while its killers
  // stood in contact range: false in exactly the way that gets armies killed. Fought hexes
  // within contact radius of each other merge (transitively); the status counts every enemy
  // standing anywhere in the cluster, and the all-clear fires only when the WHOLE cluster is
  // clear. Located only when several clusters fought (#207's rule, at cluster granularity).
  // Distinct clusters can render IDENTICAL lines — bearing() has nine buckets for the whole
  // map, so two separate fights on the same front share a place phrase — and both stay visible
  // on purpose (#347 review): deduping would tell the player one enemy remains where there are
  // two, and the count is the number surviving units act on. Two identical visible lines beat
  // one hidden fight.
  // --- fights that ended because contact broke, not because anything died (issue #504) ----
  // Everything above only sees hexes where THIS tick produced a battle event. When the enemy
  // marches out of contact the tick produces none, so a fight that had been narrated every tick
  // simply stopped being mentioned — no "continues", no all-clear — while the drawer's force row
  // flipped from "in battle" to "idle" on its own. On a slow-tick game armies disengage by
  // walking away far more often than by dying, so this was the COMMON ending going unreported.
  //
  // Folding the hexes into `foughtHexes` rather than emitting a line here is deliberate: the
  // clustering, the enemy count, the place phrase and the collision qualifier below are all rules
  // this case needs too, and a second rendering path would drift from them (#346/#352).
  if (previous !== null) {
    // Our own march is a different story, and the movement pass already tells it. "The area lies
    // open" about a hex we abandoned is a claim we have no standing to make.
    const marchedAway = new Set<number>();
    for (const m of of("army_moved")) {
      const id = num(m, "forceId");
      if (id !== null) marchedAway.add(id);
    }
    const killClosed = killClosedForces(previous, myEmpireId);
    for (const key of myEngagements(previous, myEmpireId).keys()) {
      // Last tick's kill already said "The area lies open." beside the destruction sentence
      // (issue #519). The engagement ended, but it ended announced.
      if (killClosed.has(key)) continue;
      const [kind, rawId] = key.split(":");
      const forceId = Number(rawId);
      if (kind === "army" && marchedAway.has(forceId)) continue;
      const mine = kind === "garrison" ? meta.me?.garrisons ?? [] : meta.me?.armies ?? [];
      const standing = mine.find((f) => f.id === forceId);
      // Absent from meta means it died, and the destruction pass owns that sentence — an
      // all-clear over our own corpse reads as a victory.
      if (standing === undefined) continue;
      foughtHexes.add(standing.hex);
    }
  }

  const clusters = clusterByContact([...foughtHexes], meta.width);
  /**
   * A cluster nothing else in this tick's story places (issue #876, playtest #869's note).
   *
   * #207 left a lone cluster's status line bare because the battle sentence directly above it
   * had already said where the fight was — a second copy would be noise. That holds only while
   * there IS such a sentence. The #504 path above folds in fights that ended because contact
   * broke, and those produce no battle line of their own, so their status line floated:
   *
   *   The area lies open.
   *   Opponent 9 took the city of Thopistold from you, at least 20 hexes north-east of your capital.
   *
   * Both sentences accurate, the pair not — the reader had to work out they were different
   * fights. So the rule is not "one cluster is bare" but "a cluster the tick has already placed
   * is bare", which is what #207 meant and what the single-cluster shorthand stood in for.
   */
  const unnarrated = (cluster: number[]): boolean => !cluster.some((h) => narratedHexes.has(h));
  // bearing() has nine buckets for the whole map, so distinct clusters routinely collapse to
  // the same place phrase — and two true-but-identical tails give the player no way to route
  // reinforcements to the right fight (#352, reversing #351's own call after seeing the render).
  // COLLIDING phrases gain a distance qualifier (", 40 hexes out", measured from the capital
  // like the phrase itself); non-colliding ones keep the clean prose.
  const phrases = clusters.map((c) =>
    clusters.length > 1 || unnarrated(c) ? place(c[0], meta, myEmpireId) : ""
  );
  const phraseUses = new Map<string, number>();
  for (const at of phrases) phraseUses.set(at, (phraseUses.get(at) ?? 0) + 1);
  const capitalHex = meta.empires.find((e) => e.id === myEmpireId)?.capitalHex;
  // Silent for a past tick (issue #684): every word of this line — "the area lies open", "1 enemy
  // force remains" — is counted off who is standing on those hexes at RENDER time, which is the
  // right answer for the tick that just landed and a statement about a different afternoon for any
  // other. The cluster hexes are themselves roster lookups, so there is nothing here to salvage.
  if (!historical) {
    clusters.forEach((cluster, i) => {
      let at = phrases[i];
      if (at !== "" && (phraseUses.get(at) ?? 0) > 1 && capitalHex !== undefined) {
        at += `, ${hexDistance(capitalHex, cluster[0], meta.width)} hexes out`;
      }
      body.push(engagementStatus(cluster, meta, myEmpireId, at));
    });
  }

  // --- movement --------------------------------------------------------------------------
  /** The march half of #730's aggregation — same rule, same reason as the battle lines above. */
  const marchLines = new Map<string, { at: number; count: number; who: string; rest: string }>();
  const marchSentence = (e: { count: number; who: string; rest: string }): string =>
    e.count === 1 ? `${e.who} marched ${e.rest}.` : `${e.count} of your armies marched ${e.rest}.`;
  const addMarch = (who: string, rest: string): void => {
    const seen = marchLines.get(rest);
    if (seen === undefined) {
      const entry = { at: body.length, count: 1, who, rest };
      marchLines.set(rest, entry);
      body.push(marchSentence(entry));
      return;
    }
    seen.count++;
    body[seen.at] = marchSentence(seen);
  };

  for (const m of of("army_moved")) {
    const fromHex = num(m, "fromHex");
    const toHex = num(m, "toHex");
    const remaining = num(m, "hexesRemaining");
    const forceId = num(m, "forceId");
    if (fromHex === null || toHex === null) continue;
    const who = forceName(naming, myEmpireId, "army", forceId);
    // The sim's own count of the steps this tick cost, not the distance between its ends: the
    // sentence sets this number beside `hexesRemaining`, which counts waypoints along the route,
    // and a reader adds the two. On a route that bends they are not the same unit and the sum was
    // not the route (issue #768, playtest #766). Ticks written before the sim sent the count keep
    // the distance they were always told with — a march sentence with no number is worse.
    const marched = num(m, "hexesMoved") ?? hexDistance(fromHex, toHex, meta.width);
    const dir = compass(fromHex, toHex, meta.width);
    // The ETA replays the route the army has queued NOW, so it belongs to the newest tick only
    // (#684). The "N to go" beside it came off this tick's own event and stays.
    const eta = remaining !== null && !historical ? etaSuffix(s, meta, forceId) : "";
    const tail = remaining !== null && remaining > 0 ? ` — ${remaining} to go${eta}` : "";
    addMarch(who, `${hexes(marched)} ${dir}${tail}`);
  }

  // --- enemy capitals taken --------------------------------------------------------------
  // The biggest move on the board, previously acknowledged nowhere (issue #533, playtest #532):
  // nine ticks holding one after a seven-tick assault, and the word "capital" appeared in the Log
  // only as a bearing to the reader's OWN. Keyed on arrival rather than on standing there, so it
  // is said once, on the tick it becomes true — the drawer's force row carries it every tick
  // after. The army count is the question the state poses: how many of theirs are left between
  // here and an elimination. Whether they ARE eliminated stays the sim's ruling to announce.
  //
  // Silent for a past tick (issue #684): the arrival is payload, but everything the sentence says
  // about it — whose capital that hex is, the control still on it, the strength of the army
  // standing there, and the "falls in ~N ticks" all three produce — is read off the live map. The
  // march itself is still told by the movement pass above.
  for (const m of historical ? [] : of("army_moved")) {
    const toHex = num(m, "toHex");
    if (toHex === null) continue;
    const held = foreignCapitalAt(s, toHex);
    if (held === null) continue;
    const forceId = num(m, "forceId");
    const who = forceName(naming, myEmpireId, "army", forceId);
    // Same phrase as the force row, down to the estimate (#559): "holding" read as done while the
    // siege still had ticks to run, and two surfaces describing one fact must not describe it
    // differently — the rule #537 set for this pair.
    // Pooled like the row (issue #1015): every one of my armies on the hex, not this one alone.
    body.push(`${who} is ${capitalSiegePhrase(held, myBesiegersOn(s, toHex))}.`);
  }

  // --- an empire ends ---------------------------------------------------------------------
  // Above the cities, the territory and the economy (issue #737, playtest #735). It used to be the
  // LAST line of the story, filed under "world news" after the economy — so the game's one win
  // condition read as a footnote under the bookkeeping:
  //
  //   You took 12 hexes from Opponent 4 and lost 7. Net: +5 territory.
  //   Income 107 against upkeep 18 left the treasury at 3,718.
  //   Opponent 4 has been eliminated.
  //
  // That contradicted this module's own precedent rather than following it: #629 unshifts the
  // siege warning to the very top, and #693 put the city-capture line above territory because "a
  // city is what the scoreboard counts". An empire ending counts for more than a city, so it goes
  // above that too — which is the order between them, stated rather than left to whichever pass
  // happened to run first.
  //
  // Every variant, not only the two personal ones. A third empire falling is not merely news to a
  // bystander: it removes a rival from the board the reader is playing on, and the scoreboard they
  // are measured against just got shorter. It still sits UNDER #629's siege line, which is about a
  // threat this tick can still be acted on, where an elimination is already over.
  //
  // Who took the capital, when the map can still say (issue #767, playtest #766). The win
  // condition was four words with no captor, while #693 already names the taker when an ordinary
  // CITY changes hands — and a capital is the bigger event. EmpireEliminated carries only the
  // fallen empire's id, so the captor is DERIVED: CapturePass reverts every hex that empire owned
  // to neutral, and the one hex it does not own any more is its capital, which is standing in the
  // captor's colour.
  //
  // Derived means live-map, so it is dropped for a past tick (#684) exactly like the siege
  // sentences: four hours later that hex says who holds it now, not who took it then. And nothing
  // is guessed — an unloaded chunk, neutral ground, or a capital still reading as the fallen
  // empire's own all leave the plain sentence, because none of them is a captor (#736).
  const captorOf = (id: number): string | null => {
    if (historical) return null;
    const capitalHex = meta.empires.find((e) => e.id === id)?.capitalHex;
    // Negative is NO_CAPITAL (#1002): nothing stands there to have taken it.
    if (capitalHex === undefined || capitalHex < 0) return null;
    const standing = ownerAt(s, capitalHex);
    if (standing === null || standing === 0 || standing === id) return null;
    return standing === myEmpireId ? "you" : empireName(meta, standing);
  };
  for (const el of of("empire_eliminated")) {
    const id = num(el, "empireId");
    if (id === null) continue;
    const captor = captorOf(id);
    if (id === myEmpireId) {
      body.push(captor === null ? "Your empire has fallen." : `Your empire has fallen — ${captor} took your capital.`);
      continue;
    }
    const fallen = `${empireName(meta, id)} has been eliminated`;
    body.push(captor === null ? `${fallen}.` : `${fallen} — ${captor} took their capital.`);
  }

  // --- an empire begins -----------------------------------------------------------------------
  // The mirror of the pass above, and #737's own reasoning applied in the other direction (issue
  // #774, playtest #771): a respawn was told to nobody but the player who respawned — not to the
  // neighbour thirty hexes from the new capital, who had a 327-hex empire appear beside them and
  // no word of it anywhere. An empire arriving changes the board the reader plays on exactly as
  // much as one leaving it.
  //
  // Under the elimination, above the cities: an empire is worth more than a city either way, and
  // between the two, an ending outranks a beginning.
  //
  // Silent for the reader's own arrival when the spawn note is telling the same thing — the note's
  // prose already says they started again, and one fact in two dialects is not two facts.
  for (const ec of of("empire_created")) {
    const id = num(ec, "empireId");
    if (id === null) continue;
    if (id === myEmpireId) {
      if (SPAWN_PROSE.some(([note]) => notes.includes(note))) continue;
      body.push("Your empire has taken the field.");
      continue;
    }
    body.push(`${empireName(meta, id)} has taken the field.`);
  }

  // --- cities taken and lost ------------------------------------------------------------------
  // Issue #693 (playtest #691): `city_discovered` used to be the only city event there was, so the
  // game narrated a city its scouts had walked past and said nothing at all when one changed
  // hands. The tick a city was actually taken read as net hexes and income, indistinguishable from
  // any other good tick, while the scoreboard's city count moved with no explanation.
  //
  // ABOVE the territory line on purpose: a city is what the scoreboard counts and what the Legend
  // sends you out for, so it must not sit under the net-hex arithmetic that buried it. Placed and
  // named exactly like a discovery — one city language across both passes.
  //
  // 0 is the wire's "nobody" at either end (ground taken from no one, or decayed back to no one).
  // Neither end is looked up as an empire then: `empireLabel` would answer "Empire 0".
  //
  // The bearing goes LAST, after the "from X" clause: appended to the city instead, the sentence
  // came out as "took the city of Karsk, 70 hexes north-east of your capital from Redmark".
  for (const cc of of("city_captured")) {
    const name = str(cc, "name");
    const hex = num(cc, "hex");
    const to = num(cc, "toEmpireId");
    const from = num(cc, "fromEmpireId");
    if (name === null || hex === null || to === null || from === null) continue;
    const what = `the city of ${name}`;
    const clause = (() => {
      if (to === 0) {
        const holder = from === myEmpireId ? "You" : empireName(meta, from);
        return `${holder} lost ${what}`;
      }
      const taker = to === myEmpireId ? "You" : empireName(meta, to);
      if (from === 0) return `${taker} took ${what}`;
      const loser = from === myEmpireId ? "you" : empireName(meta, from);
      return `${taker} took ${what} from ${loser}`;
    })();
    body.push(`${clause}${cityPlace(hex)}.`);
  }

  // --- territory -------------------------------------------------------------------------
  for (const d of of("territory_delta")) {
    const gained = num(d, "gained");
    const lost = num(d, "lost");
    if (gained === null || lost === null) continue;
    const exchanges = of("territory_exchange");
    const net = gained - lost;
    const sign = net >= 0 ? "+" : "−";

    if (exchanges.length > 0) {
      // EVERY rival gets a clause, not just the first. Net sums all of them plus neutral ground,
      // so naming one rival beside a total-derived net would leave the arithmetic unaccountable
      // the moment a third empire is in the war.
      let took = 0;
      let lostTo = 0;
      const clauses = exchanges.map((ex) => {
        const rivalId = num(ex, "empireId");
        const t = num(ex, "takenFromThem") ?? 0;
        const l = num(ex, "lostToThem") ?? 0;
        took += t;
        lostTo += l;
        const rival = rivalId === null ? "them" : empireName(meta, rivalId);
        // No direction clause (issue #188, Georg's ruling): the old "push in the <dir>" was the
        // bearing between the two CAPITALS — a fiction that could point a defender exactly the
        // wrong way, since the event carries counts and says nothing about where hexes flipped.
        // Rival attribution stays: the exchange counters are built at the flip site from actual
        // old/new owners, so the name is always right even with no army near the flip.
        if (t === 0 && l > 0) return `You lost ${hexes(l)} to ${rival}.`;
        if (l === 0) return `You took ${hexes(t)} from ${rival} and gave none back.`;
        return `You took ${hexes(t)} from ${rival} and lost ${l}.`;
      });

      // Ground claimed from or lost to nobody belongs to no rival's column; stating it is what
      // keeps "took 3 ... lost 0 ... Net: +0" from reading as an arithmetic error.
      const rest: string[] = [];
      if (gained - took > 0) rest.push(`claimed ${gained - took} more from open ground`);
      if (lost - lostTo > 0) rest.push(`lost ${lost - lostTo} to the wilds`);
      const restLine = rest.length > 0 ? ` You ${rest.join(" and ")}.` : "";

      body.push(`${clauses.join(" ")}${restLine} Net: ${sign}${Math.abs(net)} territory.`);
    } else if (gained !== 0 || lost !== 0) {
      body.push(`You gained ${hexes(gained)} and lost ${lost}. Net: ${sign}${Math.abs(net)} territory.`);
    }
  }

  // Whether THIS empire fell this tick — computed once, used twice below (#365): the economy
  // sentence is suppressed (pass ordering makes the income arguably true for the tick, computed
  // while the ground was still held, and still nonsense beside the fall — the tick's story is
  // elimination, not bookkeeping; the structured summary row keeps the closing balance), and
  // the legacy bare "eliminated" note is folded into toldNotes (stored pre-fix reports carry it
  // forever, and the typed event already says it).
  const fallen = of("empire_eliminated").some((el) => num(el, "empireId") === myEmpireId);

  // --- cities found -------------------------------------------------------------------------
  // Round-7 spec §2: a discovery is the whole board's news, so the sentence names the finder for
  // everyone. It also has to PLACE the city — the reader has very likely never looked at that part
  // of the map — which is what the bearing from their own capital is for, the same helper every
  // other located line here uses.
  for (const cd of of("city_discovered")) {
    const name = str(cd, "name");
    const hex = num(cd, "hex");
    const by = num(cd, "byEmpireId");
    if (name === null || hex === null || by === null) continue;
    const who = by === myEmpireId ? "Your scouts" : `${empireName(meta, by)}'s scouts`;
    body.push(`${who} found the city of ${name}${cityPlace(hex)}.`);
  }


  // --- orders that went through -----------------------------------------------------------
  // Before the economy sentence on purpose (issue #617, playtest #616): that sentence names
  // income and upkeep as the causes of the closing balance, and a purchase is neither — so the
  // arithmetic it invites came out over by exactly the cost, with the spend named nowhere in the
  // report. The game already narrates a purchase at length when it FAILS; this is the same event
  // succeeding.
  //
  // `move` is deliberately absent: the army_moved pass tells that story on the same tick, and
  // telling one thing twice in two dialects is what this module refuses to do everywhere else.
  // An order type with no sentence here stays silent rather than getting invented prose — the
  // opposite of the rejection rule above, and for a reason: a rejection the player cannot see is
  // a player repeating a mistake, while an unnamed success is at worst an unremarked one.
  /**
   * Identical purchases in one tick collapse into one counted sentence (issue #675).
   *
   * Four Recruits printed the same line four times and pushed the territory and battle news — the
   * part a player actually has to read — off the top of the story (playtest #668). Aggregating is
   * not deduping: the count and the TOTAL are the facts a repeated line was failing to give.
   *
   * Keyed on kind + strength + place, so two garrisons in different places stay two sentences —
   * the bearing is the information — and recruits of different strengths keep their own lines.
   * The aggregate is rewritten IN PLACE at the first purchase's position, so a tick that also
   * disbanded something still reads in the order things happened.
   */
  interface Purchase {
    at: number;
    count: number;
    /** Per unit for recruit and garrison — the TOTAL added for reinforce; see [addPurchase]. */
    strength: number;
    cost: number;
    place: string;
    kind: string;
  }
  const purchases = new Map<string, Purchase>();
  const purchaseSentence = (p: Purchase): string => {
    const total = commas(p.cost);
    if (p.kind === "recruit") {
      // "an army of", not a bare strength (issue #881, playtest #879 obs 3): the garrison sentence
      // below has always named its own noun and the plural form here does too, so only the
      // singular read as though strength itself were the purchase — beside a garrison line that
      // named one, in the same tick.
      return p.count === 1
        ? `You recruited an army of ${p.strength} strength for ${total} — it musters at your capital.`
        : `You recruited ${p.count} armies of ${p.strength} strength for ${total} total — they muster at your capital.`;
    }
    if (p.kind === "reinforce") {
      // The army's name rides in `place`, which is where the kind-specific tail already lives.
      return p.count === 1
        ? `You reinforced ${p.place} by ${p.strength} strength for ${total}.`
        : `You reinforced ${p.place} by ${p.strength} strength for ${total} total.`;
    }
    return p.count === 1
      ? `You built a garrison of ${p.strength} strength for ${total}${p.place}.`
      : `You built ${p.count} garrisons of ${p.strength} strength for ${total} total${p.place}.`;
  };
  /**
   * `key` is what makes two purchases the same purchase, and it differs by kind on purpose.
   *
   * A recruit or a garrison is keyed by its strength: two recruits of different sizes bought
   * different things, and collapsing them would hide what. A reinforce is keyed by the ARMY
   * instead — 50 and 100 poured into one army are one act of concentration, and the fact is the
   * 150 that arrived, so `sumStrength` totals them rather than counting them (issue #836).
   */
  const addPurchase = (
    kind: string,
    key: string,
    strength: number,
    cost: number,
    where: string,
    sumStrength = false
  ): void => {
    const seen = purchases.get(key);
    if (seen === undefined) {
      const entry: Purchase = { at: body.length, count: 1, strength, cost, place: where, kind };
      purchases.set(key, entry);
      body.push(purchaseSentence(entry));
      return;
    }
    seen.count++;
    seen.cost += cost;
    if (sumStrength) seen.strength += strength;
    body[seen.at] = purchaseSentence(seen);
  };

  for (const oa of of("order_applied")) {
    const orderType = str(oa, "orderType");
    if (orderType === null) continue;
    const strength = num(oa, "strength");
    const hex = num(oa, "hex");
    const forceId = num(oa, "forceId");

    // A force this report says was disbanded is missing from the roster for a KNOWN reason, so it
    // takes the death form (#269/#528) — the positional name the player was tracking, bridged to
    // the id — rather than the bare "#<id>" a genuinely unknown absence gets.
    const goneLabel = (kind: string): string =>
      forceId === null
        ? kind
        : forceLabelOf({ ...naming, fell: [...fell, { empireId: myEmpireId, kind, forceId }] }, myEmpireId, kind, forceId);

    if (orderType === "recruit" && strength !== null) {
      const each = appliedOrderCost(orderType, strength, meta);
      addPurchase("recruit", `recruit:${strength}`, strength, each, "");
    } else if (orderType === "garrison" && strength !== null) {
      const where = place(hex, meta, myEmpireId);
      const each = appliedOrderCost(orderType, strength, meta);
      addPurchase("garrison", `garrison:${strength}:${where}`, strength, each, where);
    } else if (orderType === "reinforce" && strength !== null) {
      const who = forceLabelOf(naming, myEmpireId, "army", forceId);
      // Keyed by the army rather than by the amount, and its strengths summed — see addPurchase.
      addPurchase("reinforce", `reinforce:${forceId ?? "?"}`, strength, appliedOrderCost(orderType, strength, meta), who, true);
    } else if (orderType === "disband_army") {
      body.push(`You disbanded ${goneLabel("army")}.`);
    } else if (orderType === "disband_garrison") {
      body.push(`You disbanded ${goneLabel("garrison")}.`);
    }
  }

  // --- economy ---------------------------------------------------------------------------
  for (const ec of of("economy")) {
    if (fallen) break;
    const income = num(ec, "income");
    const upkeep = num(ec, "upkeep");
    const after = num(ec, "treasuryAfter");
    if (income === null || upkeep === null || after === null) continue;
    body.push(
      ec.bankrupt === true
        ? `Income ${income} could not cover upkeep ${upkeep}: the treasury is empty and your forces went underpaid.`
        : `Income ${income} against upkeep ${upkeep} left the treasury at ${commas(after)}.`
    );
  }

  // --- order rejections ------------------------------------------------------------------
  // Before the notes tail on purpose: a failed order is something the player did and needs to
  // learn from, not an appendix. Every rejection renders SOME sentence — the table for the pairs
  // the sim emits today, the fallback for anything new — so a rejection can never render as
  // nothing (issue #184: a duplicate garrison order died with no visible trace).
  // `toldNotes`, not `told` — #178's kill-dedupe set of the same name lives in this scope too.
  const toldNotes = new Set<string>();
  if (fallen) toldNotes.add("eliminated");
  for (const rj of of("order_rejected")) {
    const orderType = str(rj, "orderType");
    const reason = str(rj, "reason");
    if (orderType !== null && reason !== null) {
      toldNotes.add(rejectionNote(orderType, reason));
      const prose = REJECTION_PROSE[orderType]?.[reason];
      if (prose !== undefined) {
        body.push(prose);
        continue;
      }
    }
    const noun = orderType === null ? "order" : `${orderType.replace(/_/g, " ")} order`;
    body.push(reason === null ? `Your ${noun} failed.` : `Your ${noun} failed (${reason}).`);
  }

  // --- the fall, and the morning after ------------------------------------------------------
  // The server records a respawn as a bare note against the NEW empire (Main.kt's ensureEmpire),
  // and the elimination event belongs to an empire id this account no longer has — so from the
  // losing player's side the most consequential tick of the game arrived as the developer string
  // "respawn" and nothing else (#680, playtest #677). The attacker's Log marked the same tick
  // plainly. This is #365's lesson again, at the moment it matters most.
  //
  // A first spawn writes the same shape of note and must NOT read as a defeat: greeting someone's
  // first ever tick with news of a fall that never happened would be worse than the silence.
  //
  // Unshifted, not pushed: losing everything is the most consequential thing that can happen, and
  // the same reasoning #629 used to put the siege warning first applies more strongly to the
  // siege's end. Reading the tick's income before learning the empire is gone gets the story
  // backwards.
  for (const [note, sentence] of SPAWN_PROSE) {
    if (!notes.includes(note)) continue;
    toldNotes.add(note);
    body.unshift(sentence);
  }

  // Notes last: anything no typed event covers still reaches the player verbatim. A note the
  // rejection sentence above already told is the one exception — same rule as the destructions
  // a battle sentence covered: telling it twice in two dialects is not more information.
  body.push(...notes.filter((n) => !toldNotes.has(n)));

  // A siege on my own capital leads the body, ahead of territory and income (issue #629). The
  // story is what a returning player reads first, and it narrated net-territory arithmetic while
  // the capital was falling (playtest #624). Read from LIVE state rather than the tick payload —
  // the server sends no siege event, and renderReport narrates only the newest tick, so "now" and
  // "this tick" are the same moment here.
  // The same treatment for the other side of a capture (issue #637): #534 announced it once, on
  // the capture tick, and every tick after read like ordinary territory income while the capital
  // was still held — and while the DEFENDER was being warned every tick. One event, two accounts,
  // and only one of them persisted.
  //
  // Unshifted BEFORE the own-capital warning below, which therefore ends up above it: when both
  // are true, losing yours outranks holding theirs.
  //
  // On the capture tick itself this stands beside #534's one-time "Your Army N is holding X's
  // capital" event line — two sentences about one fact, for one tick (review on PR #639). Left
  // as is: they are different statements, the event ("this just happened") and the standing state
  // ("this is true now, and here is what it costs them"), and the state line is the one that
  // repeats. Suppressing either would mean the capture tick reads unlike every tick after it.
  //
  // Both are silent for a past tick (issue #684). They are the two passes that state this
  // explicitly — "now" and "this tick" are the same moment ONLY for the newest tick, which is what
  // the comment above assumed because it was the only tick this function was ever pointed at.
  // Nothing in an old payload says either was true then, and a state line is precisely the kind of
  // sentence that cannot be told about a moment it was not read at.
  for (const held of historical ? [] : heldForeignCapitals(s).reverse()) {
    body.unshift(heldCapitalPhrase(held) + ".");
  }

  const siege = historical ? null : ownCapitalSiege(s);
  if (siege !== null) body.unshift(ownSiegePhrase(siege) + ".");

  return body.length === 0 ? [...out, "A quiet tick."] : [...out, ...body];
}

interface Opponent {
  empireId: number;
  kind: string;
  forceId: number;
  lossInflicted: number;
  strengthAfter: number;
}

function isOpponent(v: unknown): v is Opponent {
  if (typeof v !== "object" || v === null) return false;
  const o = v as Record<string, unknown>;
  return (
    typeof o.empireId === "number" &&
    typeof o.kind === "string" &&
    typeof o.forceId === "number" &&
    typeof o.lossInflicted === "number" &&
    typeof o.strengthAfter === "number"
  );
}

/**
 * How many hostile forces still stand on a hex, per `meta` at render time.
 *
 * The battle model runs across ticks, so "did we win" is a question about who is left — not about
 * whether this tick produced a kill. Reading it off `meta` is what stops the report announcing an
 * all-clear over three enemy armies that are still sitting there (#178).
 */
function enemiesAt(meta: Meta, myEmpireId: number, hex: number): number {
  let n = 0;
  for (const f of meta.forces) {
    if (f.empireId === myEmpireId) continue;
    for (const a of f.armies) if (a.hex === hex) n++;
    for (const g of f.garrisons) if (g.hex === hex) n++;
  }
  return n;
}

/** Transitive grouping of fought hexes within BattlePass's contact radius — hexes that are one
 *  fight in the sim's own terms. First-seen order is preserved so the prose stays stable. */
function clusterByContact(hexes: number[], width: number): number[][] {
  const clusters: number[][] = [];
  for (const hex of hexes) {
    const touching = clusters.filter((c) => c.some((h) => hexDistance(h, hex, width) <= BATTLE_CONTACT_RADIUS));
    if (touching.length === 0) {
      clusters.push([hex]);
      continue;
    }
    touching[0].push(hex);
    for (const other of touching.slice(1)) {
      touching[0].push(...other);
      clusters.splice(clusters.indexOf(other), 1);
    }
  }
  return clusters;
}

/**
 * The line that closes an engagement CLUSTER: all-clear, or how much fight is left. `at` is the
 * prepared place phrase — empty for a lone cluster, the bearing when several fought, and
 * bearing-plus-distance when two clusters collide on the same bearing (#352; the caller owns
 * that logic because collisions are a property of the SET of clusters, not of one). Counting
 * across the whole cluster is what stops 'the area lies open' firing for one empty hex while
 * the enemies who fought there stand in contact range on the next (#346).
 */
function engagementStatus(cluster: number[], meta: Meta, myEmpireId: number, at: string): string {
  let left = 0;
  for (const hex of cluster) left += enemiesAt(meta, myEmpireId, hex);
  if (left === 0) {
    // Nobody on the cluster is not nobody in the fight (issue #1077, playtest #1076): a battle can
    // go quiet for a tick with the enemy standing a hex off the hexes we fought on — inside the
    // contact radius, so the next tick it resumes — and "the area lies open" there was the
    // stand-down signal five minutes before five armies hit again. The all-clear is owed only
    // when nothing hostile is within contact range; otherwise say who is still there.
    const near = enemiesNear(cluster, meta, myEmpireId);
    if (near.length === 0) return `The area lies open${at}.`;
    const strength = near.reduce((n, o) => n + o.strengthAfter, 0);
    const distance = Math.min(...near.map((o) => o.distance));
    // Named the way the battle lines name a stack (describeOpposition, #1057/#1059), so a reader
    // who saw "fought 5 of Opponent 14's armies" last tick reads the same five here.
    // A lone force reads as "Redmark's army", not "1 of Redmark's armies".
    const subject =
      near.length === 1
        ? `${empireName(meta, near[0].empireId)}'s ${near[0].kind === "garrison" ? "garrison" : "army"}`
        : describeOpposition(near, meta);
    return `No fighting this tick${at} — ${subject} (${strength} str) ${near.length === 1 ? "stands" : "stand"} ${hexes(distance)} away.`;
  }
  // "The battle continues" is a call to arms, and it was printed to a reader whose last force in
  // this fight had just died — directly under the lines listing those deaths (issue #839,
  // playtest #838 obs 1). That is #519's defect one sentence over: that fix stopped an all-clear
  // reading as a victory over the reader's own dead, and this branch went on inviting them back
  // into a fight they have nobody left to be part of. The enemy holding the ground is the fact
  // that is actually true, and it is already counted.
  //
  // "Anything of mine within contact range", not "on these exact hexes": the cluster is the
  // fight's footprint at that radius (clusterByContact), so a survivor standing a hex off it is
  // still in this fight, and the old wording is the right one for them.
  if (!minePresentNear(cluster, meta)) {
    return `${left} enemy ${left === 1 ? "force holds" : "forces hold"} the ground${at}.`;
  }
  return `The battle continues${at} — ${left} enemy ${left === 1 ? "force remains" : "forces remain"}.`;
}

/**
 * Enemy forces standing within BattlePass's contact radius of `cluster` but on none of its hexes
 * (issue #1077) — the ones a pause leaves in reach. Shaped as Opponents (no loss this tick, their
 * current strength) so describeOpposition names them exactly as a battle line would.
 */
function enemiesNear(cluster: number[], meta: Meta, myEmpireId: number): Array<Opponent & { distance: number }> {
  const out: Array<Opponent & { distance: number }> = [];
  for (const f of meta.forces) {
    if (f.empireId === myEmpireId) continue;
    const kinds: Array<[string, Array<{ id: number; hex: number; strength: number }>]> = [["army", f.armies], ["garrison", f.garrisons]];
    for (const [kind, list] of kinds) {
      for (const x of list) {
        if (cluster.includes(x.hex)) continue;
        const distance = Math.min(...cluster.map((h) => hexDistance(h, x.hex, meta.width)));
        if (distance > BATTLE_CONTACT_RADIUS) continue;
        out.push({ empireId: f.empireId, kind, forceId: x.id, lossInflicted: 0, strengthAfter: x.strength, distance });
      }
    }
  }
  return out;
}

/**
 * Whether the reader still has a force in this fight — read from `meta.me`, which is where this
 * module reads its OWN forces (`meta.forces` is how it counts everybody else's).
 */
function minePresentNear(cluster: number[], meta: Meta): boolean {
  const mine = [...(meta.me?.armies ?? []), ...(meta.me?.garrisons ?? [])];
  return mine.some((f) => cluster.some((hex) => hexDistance(f.hex, hex, meta.width) <= BATTLE_CONTACT_RADIUS));
}

/**
 * Force keys ("army:7") whose battle LAST tick ended with EVERY opponent dead.
 *
 * That tick's own kill narration already closed the engagement — the dead foe produced a battle
 * event, so its hex was in `foughtHexes` and the status line rendered "The area lies open." right
 * beside the destruction sentence. Folding the same hex in again a tick later says it twice, with
 * no battle, no march and no context around the second one (issue #519, a regression in #505 and
 * the same repeating-all-clear shape as #346).
 *
 * ALL of them, not any: one dead foe beside a surviving one means last tick said "the battle
 * continues", and when that survivor later leaves contact the all-clear is genuinely owed.
 * Opponents are pooled across the force's events first, so two battle entries for one force
 * cannot half-answer the question.
 */
function killClosedForces(previous: TickEvent, myEmpireId: number): Set<string> {
  const raw = previous.perEmpire[String(myEmpireId)] as Record<string, unknown> | undefined;
  const events: ReportEventEntry[] = Array.isArray(raw?.events) ? raw.events.filter(isEventEntry) : [];
  const byForce = new Map<string, Opponent[]>();
  for (const b of events) {
    if (b.type !== "battle") continue;
    const forceId = num(b, "forceId");
    if (forceId === null) continue;
    const key = `${str(b, "kind") === "garrison" ? "garrison" : "army"}:${forceId}`;
    const opponents = Array.isArray(b.opponents) ? b.opponents.filter(isOpponent) : [];
    byForce.set(key, [...(byForce.get(key) ?? []), ...opponents]);
  }
  const closed = new Set<string>();
  for (const [key, opponents] of byForce) {
    // No opponents recorded is no evidence either way — leave the engagement announceable rather
    // than swallowing a line on the strength of a malformed event.
    if (opponents.length > 0 && opponents.every((o) => o.strengthAfter <= 0)) closed.add(key);
  }
  return closed;
}

/** "Your armies" / "Your garrisons", or "Your forces" when the group is mixed. */
function ourForces(battles: ReportEventEntry[]): string {
  const kinds = new Set(battles.map((b) => (str(b, "kind") === "garrison" ? "garrison" : "army")));
  if (kinds.size !== 1) return "Your forces";
  return kinds.has("garrison") ? "Your garrisons" : "Your armies";
}

/**
 * Where the fight was: the named opponent's hex if we still know it, else our own force's.
 *
 * Derived rather than read, because the battle DTO carries no hex of its own.
 */
function battleHex(
  meta: Meta,
  myForceId: number | null,
  myKind: string,
  first: Opponent | undefined
): number | null {
  if (first !== undefined) {
    const f = meta.forces.find((x) => x.empireId === first.empireId);
    const list = first.kind === "garrison" ? f?.garrisons ?? [] : f?.armies ?? [];
    const found = list.find((x) => x.id === first.forceId);
    if (found) return found.hex;
  }
  if (myForceId === null) return null;
  const mine = myKind === "garrison" ? meta.me?.garrisons ?? [] : meta.me?.armies ?? [];
  return mine.find((x) => x.id === myForceId)?.hex ?? null;
}

/** Direction of travel — like [bearing] but never "nearby": a march always went somewhere. */
function compass(fromHex: number, toHex: number, width: number): string {
  const dx = (toHex % width) - (fromHex % width);
  const dy = Math.floor(toHex / width) - Math.floor(fromHex / width);
  const ax = Math.abs(dx);
  const ay = Math.abs(dy);
  if (ax === 0 && ay === 0) return "on the spot";
  const ns = dy < 0 ? "north" : "south";
  const ew = dx > 0 ? "east" : "west";
  if (ax === 0) return ns;
  if (ay === 0) return ew;
  if (ay > ax * 2.5) return ns;
  if (ax > ay * 2.5) return ew;
  return `${ns}-${ew}`;
}

/**
 * ", about 2 more ticks" — walkTicks over the route the army still has queued, which replays the
 * sim's own budget walk against the terrain it will actually cross.
 *
 * Returns "" rather than a guess whenever the walk can't be computed: the army is gone from
 * `meta`, or a chunk under its route isn't loaded so the terrain is unknown. Same rule as the
 * army rows and the order list — no ETA beats a wrong one, and here the alternative was a
 * projection of this tick's pace that could be out by a factor of three the moment the ground
 * ahead differed from the ground behind.
 */
function etaSuffix(s: AppState, meta: Meta, forceId: number | null): string {
  if (forceId === null) return "";
  const army = meta.me?.armies.find((a) => a.id === forceId);
  if (army === undefined) return "";
  const walk = walkTicks(army.path, (h) => terrainAt(s, h), meta.terrainMoveCost, meta.armyMovePointsPerTick);
  if (walk === null) return "";
  return `, about ${walk.ticks} more ${walk.ticks === 1 ? "tick" : "ticks"}`;
}

