import armyIconSvg from "../assets/army.svg?raw";
import { BATTLE_CONTACT_RADIUS } from "../danger";
import garrisonIconSvg from "../assets/garrison.svg?raw";
import type { Meta } from "../net";
import { CITY_NEUTRAL, TERRAIN_COLORS, borderColor, empireRgb, hexFill, FRONT_FILL, RIVER_INK } from "../colors";
import { cityIncomePerTick } from "../cost";
import { cadencePhrase } from "./cadence";
import cityIconSvg from "../assets/city.svg?raw";
import { hexagonPoints } from "../markerGeom";
import { drawMotif } from "../motifs";
import { glyphPathData, glyphTint } from "../markerGlyphs";
import { newestNoteId, releaseNotes } from "../releaseNotes";
import { formatVersion } from "../version";

/** Terrain names in id order, as the Legend words them — shared so the map's keyboard cursor
 *  announces a hex in the same terms the player read here (issue #613). */
export const TERRAIN_NAMES: readonly string[] = ["Water", "Plains", "Forest", "Hills", "Mountain"];

/**
 * Renders the legend's content straight into `el` (the drawer's Legend tab body — the overlay
 * chrome this used to build now lives in ui/drawer.ts):
 * 1. Terrain: 5 swatches with names (Water/Plains/Forest/Hills/Mountain)
 * 2. Control: a 5-step darkening strip (only if meta is not null)
 * 3. Border: one swatch in my empire's border tone (only if meta is not null)
 * 4. Front: one swatch captioned "black seams = contested fronts"
 * 5. Markers: army (circle), garrison (square), capital (ringed circle) + "enemy forces" text
 * 6. How it works: five plain-language rules, with the world's tick length interpolated
 *
 * All colors are computed from colors.ts exports — no re-declared values.
 */
/**
 * " — impassable" / " — 1 point" / " — 2 points" for a terrain row, or "" when there is no meta to
 * read (renderLegendContent's null-meta path).
 *
 * The rule is the DATA's, not this file's: a negative cost is impassable, per the same
 * `terrainMoveCost` the sim charges and pathfind.ts already walks. Nothing here is written down —
 * retune the tuning and the Legend follows, which a test pins with numbers deliberately unlike
 * the shipped ones.
 */
function terrainCostSuffix(meta: Meta | null, terrainId: number): string {
  const cost = meta?.terrainMoveCost[terrainId];
  if (cost === undefined) return "";
  if (cost < 0) return " — impassable";
  return ` — ${cost} ${cost === 1 ? "point" : "points"}`;
}

/**
 * "tenth" / "quarter" / "fifth" for the attrition divisor, falling back to "1/N" for a divisor
 * with no ordinary English word. The sentence reads as prose either way, and the number is still
 * the sim's rather than a rounded description of it.
 */
function fraction(divisor: number): string {
  const words: Record<number, string> = { 2: "half", 3: "third", 4: "quarter", 5: "fifth", 8: "eighth", 10: "tenth" };
  return words[divisor] ?? `1/${divisor}`;
}

/**
 * `onOpenNews` turns the version footer into a button that opens the News tab (issue #636 §3b).
 * Optional so every fixture and test that renders the Legend without a drawer keeps working —
 * and because a button whose press does nothing is worse than a line of text (the #231 lesson
 * applied to behaviour rather than to a wire field).
 */
/**
 * The swatch's own drawing surface, in the hex's aspect (round-9 Task 3): the generator lays a
 * motif out against a hex width, so a square canvas would either clip the points or shrink the
 * symbol. The CSS stretches this to the 1rem chip, so these are drawing units, not layout ones.
 */
const SWATCH_PX = 48;
const SWATCH_HEIGHT_PX = 44;

export function renderLegendContent(el: HTMLElement, meta: Meta | null, onOpenNews?: () => void): void {
  el.innerHTML = "";

  const legend = document.createElement("div");
  legend.className = "legend";

  // Terrain section
  const terrainSection = document.createElement("div");
  terrainSection.className = "legend-terrain";

  const terrainTitle = document.createElement("h4");
  terrainTitle.textContent = "Terrain";
  terrainSection.appendChild(terrainTitle);

  const terrainNames = TERRAIN_NAMES;
  const terrainIds = [0, 1, 2, 3, 4];

  for (let i = 0; i < 5; i++) {
    const row = document.createElement("div");
    row.className = "legend-row";

    const swatch = document.createElement("div");
    swatch.className = "terrain-swatch";
    const color = TERRAIN_COLORS[terrainIds[i]];
    swatch.style.backgroundColor = rgbToHex(color);
    // The same symbol the map draws on that terrain (round-9 Task 3). A flat colour chip stopped
    // answering the Legend's question the moment near mode started drawing motifs: a player who
    // sees an arc on a hill has to find that arc here. Variant 0 always, so the chip is one fixed
    // picture rather than one of six, and the swatch's background stays the terrain's own fill —
    // a motif is ink ON that fill, not a picture floating on the drawer.
    //
    // Nothing is appended without a 2D context: jsdom has none, and neither does a browser with
    // canvas unavailable, and there the Legend must read exactly as it did before this round.
    const motif = document.createElement("canvas");
    motif.width = SWATCH_PX;
    motif.height = SWATCH_HEIGHT_PX;
    const motifCtx = motif.getContext("2d");
    if (motifCtx !== null) {
      motif.dataset.terrain = String(terrainIds[i]);
      motif.dataset.variant = "0";
      drawMotif(motifCtx, terrainIds[i], 0, SWATCH_PX / 2, SWATCH_HEIGHT_PX / 2, SWATCH_PX);
      swatch.appendChild(motif);
    }

    const label = document.createElement("span");
    label.textContent = terrainNames[i] + terrainCostSuffix(meta, terrainIds[i]);

    row.appendChild(swatch);
    row.appendChild(label);
    terrainSection.appendChild(row);
  }

  // Round 8: a river is not terrain — it runs BETWEEN hexes — but the swatch list is where a
  // player looks to learn what an unfamiliar colour on the map means, and its ink is unfamiliar.
  {
    const row = document.createElement("div");
    row.className = "legend-row";
    const swatch = document.createElement("div");
    swatch.className = "terrain-swatch";
    swatch.style.backgroundColor = rgbToHex(RIVER_INK);
    const label = document.createElement("span");
    label.textContent = "River (crossed at bridges)";
    row.appendChild(swatch);
    row.appendChild(label);
    terrainSection.appendChild(row);
  }

  // The rule behind the per-case verdicts. Without it the map published a 4x cost spread and a
  // hard block, and taught neither — a player learned water was impassable only when an order was
  // refused (#453). Omitted with no meta: there is no honest number to state, and inventing one
  // would be worse than the silence this replaces.
  if (meta !== null) {
    const caption = document.createElement("p");
    caption.className = "terrain-caption";
    caption.textContent =
      `Entering a hex costs its points; an army has ${meta.armyMovePointsPerTick} move points per tick.`;
    terrainSection.appendChild(caption);
  }

  legend.appendChild(terrainSection);

  // Control section (only if meta is not null)
  if (meta !== null) {
    const controlSection = document.createElement("div");
    controlSection.className = "legend-control";

    const controlTitle = document.createElement("h4");
    controlTitle.textContent = "Control";
    controlSection.appendChild(controlTitle);

    // Plains stands in for "terrain" across the strip, so the only thing changing cell to cell is
    // how hard the hex is held — which is the whole point now that control darkens rather than
    // tints (see colors.ts's ownedDarken).
    const plainsTerrainId = 1;
    const controlValues = [1, 64, 128, 192, 255];

    for (const control of controlValues) {
      const cell = document.createElement("div");
      cell.className = "control-cell";
      cell.style.backgroundColor = rgbToHex(hexFill(plainsTerrainId, true, control));
      controlSection.appendChild(cell);
    }

    const controlCaption = document.createElement("p");
    controlCaption.className = "control-caption";
    controlCaption.textContent = "faint = weakly held, dark = firmly held";
    controlSection.appendChild(controlCaption);

    legend.appendChild(controlSection);

    // Border section: what actually carries empire identity on the map now.
    const borderSection = document.createElement("div");
    borderSection.className = "legend-border";

    const borderTitle = document.createElement("h4");
    borderTitle.textContent = "Border";
    borderSection.appendChild(borderTitle);

    const borderRow = document.createElement("div");
    borderRow.className = "legend-row";

    const borderSwatch = document.createElement("div");
    borderSwatch.className = "border-swatch";
    borderSwatch.style.backgroundColor = rgbToHex(borderColor(ownEmpireColor(meta)));

    const borderCaption = document.createElement("span");
    borderCaption.textContent = "solid border = territory edge";

    borderRow.append(borderSwatch, borderCaption);
    borderSection.appendChild(borderRow);

    legend.appendChild(borderSection);
  }

  // Front section
  const frontSection = document.createElement("div");
  frontSection.className = "legend-front";

  const frontTitle = document.createElement("h4");
  frontTitle.textContent = "Front";
  frontSection.appendChild(frontTitle);

  const frontRow = document.createElement("div");
  frontRow.className = "legend-row";

  const frontSwatch = document.createElement("div");
  frontSwatch.className = "front-swatch";

  // A front paints the same near-black seam whoever owns it, so the swatch is just FRONT_FILL —
  // no terrain or empire color enters into it any more.
  frontSwatch.style.backgroundColor = rgbToHex(FRONT_FILL);

  const frontCaption = document.createElement("span");
  frontCaption.textContent = "black seams = contested fronts";

  frontRow.appendChild(frontSwatch);
  frontRow.appendChild(frontCaption);
  frontSection.appendChild(frontRow);

  legend.appendChild(frontSection);

  // Markers section
  const markerSection = document.createElement("div");
  markerSection.className = "legend-markers";

  const markerTitle = document.createElement("h4");
  markerTitle.textContent = "Markers";
  markerSection.appendChild(markerTitle);

  const ownMarkerColor = meta !== null ? ownEmpireColor(meta) : 0xffffff;

  // Army marker (circle)
  const armyRow = document.createElement("div");
  armyRow.className = "legend-row";
  const armySvg = createMarkerSvg("circle", ownMarkerColor);
  armyRow.appendChild(armySvg);
  const armyLabel = document.createElement("span");
  armyLabel.textContent = "Army";
  armyRow.appendChild(armyLabel);
  markerSection.appendChild(armyRow);

  // Garrison marker (square)
  const garrisonRow = document.createElement("div");
  garrisonRow.className = "legend-row";
  const garrisonSvg = createMarkerSvg("square", ownMarkerColor);
  garrisonRow.appendChild(garrisonSvg);
  const garrisonLabel = document.createElement("span");
  garrisonLabel.textContent = "Garrison";
  garrisonRow.appendChild(garrisonLabel);
  markerSection.appendChild(garrisonRow);

  // Capital marker (ringed circle)
  const capitalRow = document.createElement("div");
  capitalRow.className = "legend-row";
  const capitalSvg = createMarkerSvg("capital", ownMarkerColor);
  capitalRow.appendChild(capitalSvg);
  const capitalLabel = document.createElement("span");
  capitalLabel.textContent = "Capital";
  capitalRow.appendChild(capitalLabel);
  markerSection.appendChild(capitalRow);

  // City marker (hexagon). Drawn in the NEUTRAL ink, not the viewer's colour, because that is the
  // state a player meets a city in — held cities wear their owner's border ink, which the row's
  // own words explain rather than the swatch.
  const cityRow = document.createElement("div");
  cityRow.className = "legend-row";
  cityRow.appendChild(createMarkerSvg("city", CITY_NEUTRAL));
  const cityLabel = document.createElement("span");
  cityLabel.textContent = "City — neutral until held";
  cityRow.appendChild(cityLabel);
  markerSection.appendChild(cityRow);

  // The gesture #506 shipped, which nothing taught (issue #515): tapping a foreign force reports
  // who owns it, what stands there and its total strength — the number a veteran needs to decide
  // reinforce/hold/withdraw. In most strategy games tapping an enemy either does nothing or
  // attacks it, so left undocumented it reads as a gesture to avoid rather than the game's most
  // decision-relevant readout.
  //
  // Deliberately says ENEMY, not "any force": foreignForceAt skips own forces (the drawer's rows
  // already report those in full, last tick's losses included), and an idle tap on your own army
  // selects it and enters move mode instead. Documenting a friendly-tap readout would describe
  // something the client does not do.
  const markerText = document.createElement("p");
  markerText.className = "marker-text";
  // The badge's clause (issue #1033): a count, never a strength — the readout above owns that.
  markerText.textContent =
    "enemy forces show in their empire's color — select one to see whose it is, what stands there, " +
    "and its total strength; a number on a marker counts the forces stacked on that hex";
  markerSection.appendChild(markerText);

  legend.appendChild(markerSection);

  // "How it works" — the rules a first-time player otherwise has to infer from watching ticks go
  // by. Lives at the end of the legend because that is the one surface already dedicated to
  // "what am I looking at"; the drawer's Legend tab is where a confused player goes.
  const helpSection = document.createElement("div");
  helpSection.className = "legend-help";

  const helpTitle = document.createElement("h4");
  helpTitle.textContent = "How it works";
  helpSection.appendChild(helpTitle);

  // Tick length is the one number here that varies per world (ER_TICK_MINUTES), so it is read
  // from meta; without meta there is nothing truthful to interpolate, hence the vaguer wording.
  const tickPhrase = meta !== null ? cadencePhrase(meta.tickMinutes) : "The world moves every tick";

  // Null with no meta, and null just as firmly when meta carries no supply numbers: a client
  // talking to a server built before these fields existed gets `undefined`, and "within undefined
  // steps" is worse copy than the line this replaces. terrainCostSuffix above guards the same way
  // for the same reason. Falls back to the pre-#459 wording, which is true at any tuning.
  // The battle arithmetic, when this server sends it (#554) — same shape as supplyRule below, and
  // the same rule: no number, no claim about a number.
  const battleRule =
    meta !== null &&
    Number.isFinite(meta.homeGroundFactor) &&
    Number.isFinite(meta.attritionDivisor) &&
    (meta.attritionDivisor as number) > 0
      ? { homeGroundBonus: (meta.homeGroundFactor as number) - 100, divisor: meta.attritionDivisor as number }
      : null;

  // What a force costs to keep (issue #822), from meta like every other rate here — null on a
  // server that does not send them, which is the same guard supplyRule and battleRule use.
  const upkeepRule =
    meta !== null &&
    Number.isFinite(meta.armyUpkeepPerStrength) &&
    Number.isFinite(meta.garrisonUpkeepPerStrength)
      ? { army: meta.armyUpkeepPerStrength as number, garrison: meta.garrisonUpkeepPerStrength as number }
      : null;

  const supplyRule =
    meta !== null && Number.isFinite(meta.supplyFreeRadius) && Number.isFinite(meta.decayPerTick)
      ? { radius: meta.supplyFreeRadius, decay: meta.decayPerTick }
      : null;

  // What holding a city pays (#689). The entry stated the incentive and named no number, and the
  // number is not derivable by watching: playtest #687 found five empires on exactly 631 hexes
  // whose income did not order by city count. This is the ONLY place the value can reach the
  // decision it exists for, since a player weighing a march on a NEUTRAL city holds none and so
  // sees no city row. Null on a server that does not send it — the old wording, not a guess.
  const cityWorth = meta === null ? null : cityIncomePerTick(meta);

  const helpEntries: [string, string][] = [
    // The point, before the mechanics (issue #432, playtest #424 obs 4): every other entry here
    // explains a rule and none of them said what the player is trying to DO — a fresh player
    // learned to move an army without learning whether more land is the goal, whether the game
    // ends, or what happens if their capital falls. Straight from the founding spec's "Winning"
    // paragraph, which Georg's ruling keeps in force: no formal victory in v1, elimination is
    // real and survivable, the scoreboard is bragging rights. It states that; it invents nothing,
    // and says nothing about seasons or victory rules that the same ruling defers.
    [
      "The war",
      "has no finish line: hold more land than your rivals, and the cities you find. An empire whose capital falls with " +
        "no armies left is eliminated — and may return, small, somewhere else. The scoreboard is " +
        "bragging rights."
    ],
    // Round 7: what a city is, and what holding one is worth. Three facts because three things are
    // true at once and a player who knows only one of them plans wrongly — that finding is an act
    // (march or spread), that a find is everyone's (so a discovery is not a secret advantage), and
    // that holding pays twice, in income and on the scoreboard.
    [
      "Cities",
      "are found by marching or spreading onto them; once found, everyone sees them; the empire " +
        (cityWorth === null
          ? "that holds one earns its income and it counts on the scoreboard."
          : `that holds one earns ${cityWorth} a tick from it and it counts on the scoreboard.`)
    ],
    // Round 7: ranges are walls, so the entry that explains armies has to say what stops one.
    // "Look for passes" is the actionable half — a wall the player cannot cross anywhere would be
    // a different game, and the map always leaves a gap (MapGen's traversability invariant).
    [
      "Armies",
      "move along routes you confirm; they capture ground and fight enemy forces they meet — " +
        "mountains and rivers stop them; look for passes and bridges."
    ],
    // Round 8: the other wall. Bridges are folded into this entry rather than given one of their
    // own — a bridge is only meaningful as the answer to a river, and two entries would send a
    // reader looking for two rules (Georg's ruling carried from PR #658).
    [
      "Rivers",
      "run between hexes and stop armies; cross at a bridge — the short bar across the line."
    ],
    // The one toolbar word with no explanation anywhere (issue #497, playtest #496 obs 2):
    // Confirm, Recruit and Garrison are taught by the tutorial or named above, so the only way
    // to learn what this button did was to press it and watch a far tap do nothing. Placed under
    // Armies because it is the other way to draw the route that entry describes.
    [
      "Manual path",
      "is the toolbar toggle that draws a route yourself: with it on, choose an adjacent hex to " +
        "extend the march one step at a time, then Confirm. With it off, you choose a destination " +
        "and the route is found for you."
    ],
    // "defend the hex they're placed on" was true and was the smaller half (#459). In the sim a
    // garrison is a supply ANCHOR: SupplyDecayPass seeds its distance-0 frontier from the capital
    // and from every garrison, and territory further than supplyFreeRadius steps from the nearest
    // anchor decays. That is why you would buy one — the old line read as poor value against an
    // army, because it described the defending and not the holding.
    //
    // "through your own land" is not decoration: the BFS only walks hexes the empire already
    // owns, so an anchor holds nothing it is not connected to. Numbers come from meta, so a
    // retuning moves this text with it.
    [
      "Garrisons",
      supplyRule === null
        ? "stand still and defend the hex they're placed on."
        : `stand still, defend the hex they're placed on, and anchor supply: your capital and ` +
          `each garrison hold the land within ${supplyRule.radius} steps of them, counted ` +
          `through your own territory.`
    ],
    // The label is the SUBJECT of every entry here, not a heading over it: read as running text
    // — which is how it renders — "Battles forces that cross into enemy land grind against
    // defenders" does not parse (#430). Same facts, same shape as its neighbours.
    //
    // The two rules after the dash are #554. "Weaker sides die first" was the whole of it, and it
    // is the one entry here with no arithmetic — while #506 now hands the player both strengths
    // to compare, so the sentence actively invites the attack that loses. Playtest #553 brought
    // 175 strength against 97 and lost 36 to deal 17, because the defender stood on its own
    // ground and each attacking army absorbed that blow separately. Both numbers come off meta
    // like the supply rule's do (#459), so a retuning moves this text with it.
    //
    // #554 TAUGHT the old split penalty ("three armies suffer three times over"); #981 (Georg's
    // ruling) removed it — a force's blow is now shared among the forces it fights — so the
    // sentence now says the rule that replaced it.
    //
    // Who fights is the sim's rule in words (issue #957, Georg's ruling): rivals within contact
    // range fight unless BOTH stand on their own ground. "When forces cross into enemy land" never
    // said that a third empire's land is no one's home — two rivals stood a hex apart in its core
    // and never fought, and the sentence could not tell the player why.
    [
      "Battles",
      battleRule === null
        ? `happen between rival forces within ${BATTLE_CONTACT_RADIUS} hexes of each other, unless both stand on ` +
          "their own ground: they grind against each other each tick — weaker sides die first, and " +
          "losing your forces loses the area."
        : `happen between rival forces within ${BATTLE_CONTACT_RADIUS} hexes of each other, unless both stand on ` +
          `their own ground: they grind against each other each tick, ` +
          `every force losing a ${fraction(battleRule.divisor)} of the strength aimed at it. A ` +
          `force standing where its own side holds the ground hits ` +
          `${battleRule.homeGroundBonus}% harder, so the defender usually does. A force's blow is ` +
          `shared among the forces it fights, by their strength, so splitting yours into several ` +
          `armies neither helps nor hurts. Losing your forces loses the area.`
    ],
    // The other half of the same rule, so the two entries connect: the Garrisons line says what
    // holds ground, this one says what happens where nothing does.
    // Named in the words a tick report uses (issue #819, playtest #818 obs 2). Nearly every report
    // a player reads says "You lost 4 to the wilds", this entry explains that exact mechanic, and
    // the word appeared nowhere outside the Log — so the one page written to explain things could
    // not be searched for the term the player had just met. #537's rule about two surfaces
    // describing one fact, applied to the vocabulary rather than to the numbers.
    [
      "Your territory",
      supplyRule === null
        ? "is the darkened area — control spreads around your forces and fades beyond their reach. " +
          "A tick report calls ground lost that way lost to the wilds."
        : `is the darkened area — control spreads around your forces, and land beyond every ` +
          `anchor's reach loses ${supplyRule.decay} control a tick until it goes neutral again. ` +
          `A tick report calls ground lost that way lost to the wilds.`
    ],
    // The milder half of the same drift: every Log row and the Empire tab say "income", and this
    // entry said only "grows from your land".
    //
    // The upkeep RATES belong here for the reason the supply, battle and city numbers do (#459,
    // #554, #689): a purchase named its one-off price on every surface and its recurring cost on
    // none, so the only way to learn it was to subtract upkeep lines across ticks (issue #822).
    // This is the surface read BEFORE buying — the toolbar pills have no room for it at any
    // desktop width, and the acknowledgment and the queue total carry the concrete number for a
    // purchase already made. Null rates say nothing, like every other number here.
    [
      "Treasury",
      upkeepRule === null
        ? "is your money: it grows each tick by your income from the land you hold, and recruiting costs money while every force drains upkeep."
        : `is your money: it grows each tick by your income from the land you hold, and recruiting ` +
          `costs money while every force drains upkeep — ${upkeepRule.army} a tick per 100 strength ` +
          `of army, ${upkeepRule.garrison} per 100 of garrison.`
    ],
    // Agrees with the panel's "queued" badge (issue #196): what is fixed at the tick is the set
    // as it then stands, not each order at the moment you confirm it.
    [tickPhrase, "— orders you confirm are queued for the next tick and can be removed until it fires; whatever is queued when the tick lands is what executes."],
    // What the map ACTUALLY draws, checked against the code rather than assumed (#465): the
    // planning overlay (map.ts setOverlay) puts a uniform dot on every hex of the route and
    // encodes nothing about ticks, while the per-tick notches belong to refreshRoutes, which
    // iterates armies whose `path` the server has set — a march already under way. Documenting
    // notches as a planning signal would describe an encoding the planning view does not use.
    [
      "Route marks",
      "dot every hex a march will cross. Once it is under way, a larger notch marks where the " +
        "army stands at the end of each tick."
    ],
    // The stationary-target caveat is part of the ruling (#315): the marks judge enemy
    // positions as they stand when the order is drawn — the map cannot promise they stay put.
    [
      "Red route marks",
      "warn where a march stands at a tick boundary on or within battle range of an enemy " +
        "force — judged from enemy positions now; they may move."
    ],
    // Broke the same way as Battles above, and turned up while covering every entry per #430's
    // step 2: "iPhone add to Home Screen" used the label as a heading too.
    ["iPhone", "users can add this to the Home Screen to receive attack notifications."],
    // The map's keys are the one part of the UI a player cannot discover by looking at it
    // (issue #613): the cursor only exists once a mode is active, and nothing on screen says
    // which keys drive it. Same running-text shape as its neighbours (#430). It used to say "Tab
    // to it, then arrows move the cursor", which in idle does nothing at all (issue #1063,
    // playtest #1061): the first step — starting an order — is now part of the sentence.
    [
      "Keyboard",
      "reaches the map once an order is under way — start a Move from ☰ → Forces, or Garrison " +
        "from the toolbar — then arrows move the cursor (hold Shift for ten), Enter chooses the " +
        "hex, and Esc cancels."
    ]
  ];

  for (const [lead, rest] of helpEntries) {
    const p = document.createElement("p");
    const strong = document.createElement("strong");
    strong.textContent = lead;
    p.append(strong, document.createTextNode(` ${rest}`));
    helpSection.appendChild(p);
  }

  legend.appendChild(helpSection);

  // Last line, faint (issue #636): what is running, where the playtester already looks and where
  // a bug report can copy it from. Not the toolbar and not the drawer header — the map stays the
  // loudest thing on screen.
  //
  // A button when the caller can open the News tab (§3b): the version names a release, and the
  // release notes say what was in it, so the label is the obvious place to reach them. Plain text
  // otherwise — a button whose press does nothing would be worse than the line it replaced. The
  // login card keeps its text either way: it is the one surface the design system holds to a
  // single action.
  const label = `Version ${formatVersion(meta?.build ?? null, newestNoteId(releaseNotes()))}`;
  if (onOpenNews === undefined) {
    const version = document.createElement("p");
    version.className = "legend-version";
    version.textContent = label;
    legend.appendChild(version);
  } else {
    const version = document.createElement("button");
    version.type = "button";
    version.className = "legend-version";
    version.textContent = label;
    // The visible text names the version; the accessible name has to carry what pressing it does,
    // since "Version prod-2026-09-08" alone reads as a label, not a control.
    version.setAttribute("aria-label", `${label} — open release notes`);
    version.addEventListener("click", onOpenNews);
    legend.appendChild(version);
  }

  el.appendChild(legend);
}

/** The logged-in empire's packed color, or white when `meta` names no (or an unknown) empire. */
function ownEmpireColor(meta: Meta): number {
  const myEmpire = meta.empires.find((e) => e.id === meta.me?.empireId);
  return myEmpire ? empireRgb(myEmpire.color) : 0xffffff;
}

/**
 * Convert a 0xRRGGBB number to hex string "#rrggbb".
 */
function rgbToHex(rgb: number): string {
  return `#${rgb.toString(16).padStart(6, "0")}`;
}

/**
 * Create an inline SVG marker (circle, square, or capital).
 */
function createMarkerSvg(type: "circle" | "square" | "capital" | "city", color: number): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("width", "24");
  svg.setAttribute("height", "24");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("class", "legend-marker-svg");

  const colorHex = rgbToHex(color);

  // The map markers carry the army/garrison icon glyphs (see refreshMarkers), so the
  // legend's miniatures do too — same source svgs, same tint rule, or the legend
  // teaches a marker that no longer exists.
  const glyphHex = rgbToHex(glyphTint(color));
  const appendGlyph = (iconSvgRaw: string, sidePx: number): void => {
    const glyph = document.createElementNS("http://www.w3.org/2000/svg", "path");
    glyph.setAttribute("class", "legend-marker-glyph");
    glyph.setAttribute("d", glyphPathData(iconSvgRaw));
    glyph.setAttribute("fill", glyphHex);
    // The icons live on a 512 grid; center a sidePx-wide copy in the 24-box.
    const scale = sidePx / 512;
    const offset = 12 - sidePx / 2;
    glyph.setAttribute("transform", `translate(${offset} ${offset}) scale(${scale})`);
    svg.appendChild(glyph);
  };

  if (type === "circle") {
    // Army marker: filled circle
    const circle = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    circle.setAttribute("cx", "12");
    circle.setAttribute("cy", "12");
    circle.setAttribute("r", "6");
    circle.setAttribute("fill", colorHex);
    circle.setAttribute("stroke", "#ffffff");
    circle.setAttribute("stroke-width", "1.2");
    svg.appendChild(circle);
    appendGlyph(armyIconSvg, 8.4);
  } else if (type === "square") {
    // Garrison marker: filled square
    const rect = document.createElementNS("http://www.w3.org/2000/svg", "rect");
    rect.setAttribute("x", "6");
    rect.setAttribute("y", "6");
    rect.setAttribute("width", "12");
    rect.setAttribute("height", "12");
    rect.setAttribute("fill", colorHex);
    rect.setAttribute("stroke", "#ffffff");
    rect.setAttribute("stroke-width", "1.2");
    svg.appendChild(rect);
    appendGlyph(garrisonIconSvg, 9);
  } else if (type === "city") {
    // City marker: a hexagon, the third SHAPE — kind reads before colour does, and a city drawn
    // as another circle would be one more force to a player scanning the map. Same geometry the
    // map draws (markerGeom's hexagonPoints), so the legend teaches the marker that exists.
    const poly = document.createElementNS("http://www.w3.org/2000/svg", "polygon");
    poly.setAttribute("points", hexagonPoints(12, 12, 7).join(" "));
    poly.setAttribute("fill", colorHex);
    poly.setAttribute("stroke", "#ffffff");
    poly.setAttribute("stroke-width", "1.2");
    svg.appendChild(poly);
    appendGlyph(cityIconSvg, 8);
  } else if (type === "capital") {
    // Capital marker: white ring + filled circle + cross
    const ring = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    ring.setAttribute("cx", "12");
    ring.setAttribute("cy", "12");
    ring.setAttribute("r", "7");
    ring.setAttribute("fill", "none");
    ring.setAttribute("stroke", "#ffffff");
    ring.setAttribute("stroke-width", "1.5");
    svg.appendChild(ring);

    const circle = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    circle.setAttribute("cx", "12");
    circle.setAttribute("cy", "12");
    circle.setAttribute("r", "5");
    circle.setAttribute("fill", colorHex);
    circle.setAttribute("stroke", "#ffffff");
    circle.setAttribute("stroke-width", "1.2");
    svg.appendChild(circle);

    // Horizontal line
    const hline = document.createElementNS("http://www.w3.org/2000/svg", "line");
    hline.setAttribute("x1", "8");
    hline.setAttribute("y1", "12");
    hline.setAttribute("x2", "16");
    hline.setAttribute("y2", "12");
    hline.setAttribute("stroke", "#ffffff");
    hline.setAttribute("stroke-width", "1.2");
    svg.appendChild(hline);

    // Vertical line
    const vline = document.createElementNS("http://www.w3.org/2000/svg", "line");
    vline.setAttribute("x1", "12");
    vline.setAttribute("y1", "8");
    vline.setAttribute("x2", "12");
    vline.setAttribute("y2", "16");
    vline.setAttribute("stroke", "#ffffff");
    vline.setAttribute("stroke-width", "1.2");
    svg.appendChild(vline);
  }

  return svg;
}
