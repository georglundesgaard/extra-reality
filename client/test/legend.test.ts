// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import type { Meta } from "../src/net";
import { TERRAIN_COLORS, borderColor, empireRgb, hexFill, FRONT_FILL } from "../src/colors";
import { renderLegendContent } from "../src/ui/legend";

function baseMeta(overrides: Partial<Meta> = {}): Meta {
  return {
    width: 200,
    height: 140,
    chunkSize: 64,
    chunksX: 4,
    chunksY: 3,
    tick: 12,
    nextTickAt: "2026-08-18T21:00:00Z",
    tickMinutes: 180,
    terrainMoveCost: [-1, 1, 2, 2, -1],
    armyMovePointsPerTick: 30,
    supplyFreeRadius: 40,
    decayPerTick: 3,
    // The battle rule the Battles entry reads (#554), at the shipped tuning.
    homeGroundFactor: 125,
    attritionDivisor: 10,
    armyCostPerStrength: 10,
    armyUpkeepPerStrength: 2,
    garrisonUpkeepPerStrength: 1,
    garrisonCostPerStrength: 8,
    // What a held city pays, at the shipped tuning: 1000 into the income sum, divided by 100.
    cityIncome: 1000,
    incomeDivisor: 100,
    empires: [
      { id: 1, name: "Aurelia", eliminated: false, capitalHex: 4210, area: 500, color: "#e6194b" },
      { id: 2, name: "Borealis", eliminated: false, capitalHex: 9999, area: 900, color: "#3cb44b" },
      { id: 3, name: "Caldera", eliminated: true, capitalHex: 1234, area: 100, color: "#4363d8" }
    ],
    me: {
      empireId: 1,
      treasury: 5000,
      armies: [],
      garrisons: []
    },
    forces: [
      { empireId: 1, armies: [], garrisons: [] },
      { empireId: 2, armies: [], garrisons: [] },
      { empireId: 3, armies: [], garrisons: [] }
    ],
    ...overrides
  };
}

/**
 * Parse a hex color string (e.g., "#e6194b" or "e6194b") and return [r, g, b] array.
 */
function parseHexColor(hex: string): [number, number, number] {
  const cleaned = hex.replace("#", "");
  const r = parseInt(cleaned.substring(0, 2), 16);
  const g = parseInt(cleaned.substring(2, 4), 16);
  const b = parseInt(cleaned.substring(4, 6), 16);
  return [r, g, b];
}

/**
 * Convert a 0xRRGGBB number to hex string format.
 */
function rgbToHex(rgb: number): string {
  return `#${rgb.toString(16).padStart(6, "0")}`;
}

/**
 * Reads an element's inline background-color as [r, g, b], accepting either the "#rrggbb" form
 * or the "rgb(r, g, b)" jsdom normalizes to.
 */
function readColor(el: HTMLElement): [number, number, number] {
  const bg = el.style.backgroundColor;
  if (bg.startsWith("#")) return parseHexColor(bg);
  const match = bg.match(/\d+/g);
  return match ? [Number(match[0]), Number(match[1]), Number(match[2])] : [0, 0, 0];
}

describe("renderLegendContent", () => {
    it("explains battles, since forces now grind each other down", () => {
    const el = document.createElement("div");
    renderLegendContent(el, baseMeta());

    expect(el.textContent).toContain("Battles");
    expect(el.textContent).toContain("grind against each other each tick");
    // Who fights, in the sim's own rule (issue #957): rivals in contact range, unless both are home.
    expect(el.textContent).toContain("rival forces within 3 hexes of each other, unless both stand on their own ground");
    // #315's ruling: the marks' legend entry carries the stationary-target caveat itself.
    expect(el.textContent).toContain("Red route marks");
    expect(el.textContent).toContain("judged from enemy positions now; they may move");
  });

  it("renders 5 terrain swatches with correct names", () => {
    const el = document.createElement("div");
    renderLegendContent(el, baseMeta());

    const terrainSection = el.querySelector(".legend-terrain");
    expect(terrainSection).not.toBeNull();

    const swatches = terrainSection?.querySelectorAll(".terrain-swatch");
    expect(swatches?.length).toBe(6); // five terrains plus round 8's river ink

    expect(terrainSection?.textContent).toContain("Water");
    expect(terrainSection?.textContent).toContain("Plains");
    expect(terrainSection?.textContent).toContain("Forest");
    expect(terrainSection?.textContent).toContain("Hills");
    expect(terrainSection?.textContent).toContain("Mountain");
  });

  describe("terrain teaches the movement rule (issue #453)", () => {
    const rows = (el: HTMLElement): string[] =>
      [...el.querySelectorAll<HTMLElement>(".legend-terrain .legend-row")].map((r) =>
        (r.textContent ?? "").replace(/\s+/g, " ").trim()
      );
    const caption = (el: HTMLElement): string =>
      (el.querySelector(".legend-terrain .terrain-caption")?.textContent ?? "").replace(/\s+/g, " ").trim();

    it("marks the terrain nobody can enter as impassable, not as the first of five peers", () => {
      // Water was listed alongside the others with nothing distinguishing it, which if anything
      // implies it is traversed like them. A player learned otherwise only when an order was
      // refused (#453).
      const el = document.createElement("div");
      renderLegendContent(el, baseMeta());
      expect(rows(el)[0]).toMatch(/^Water\b/);
      expect(rows(el)[0]).toMatch(/impassable/i);
    });

    it("gives every passable terrain its cost, so the 4x spread is visible", () => {
      const el = document.createElement("div");
      renderLegendContent(el, baseMeta()); // terrainMoveCost [-1, 1, 2, 2, -1]
      expect(rows(el)).toEqual([
        "Water — impassable",
        "Plains — 1 point",
        "Forest — 2 points",
        "Hills — 2 points",
        "Mountain — impassable",
        // Round 8: a river is not terrain, but its ink is on the map and this is where a player
        // looks up an unfamiliar colour.
        "River (crossed at bridges)"
      ]);
    });

    it("states the per-tick budget that makes a cost mean something", () => {
      const el = document.createElement("div");
      renderLegendContent(el, baseMeta()); // armyMovePointsPerTick 30
      expect(caption(el)).toContain("30");
      expect(caption(el)).toMatch(/per tick/i);
    });

    it("follows meta when movement is retuned rather than quoting a constant", () => {
      // Requirement 3: a retuning must change the Legend by itself. Numbers here are deliberately
      // unlike the shipped ones, so a hardcoded copy cannot pass by coincidence.
      const el = document.createElement("div");
      renderLegendContent(el, baseMeta({ terrainMoveCost: [-1, 3, 5, 5, 9], armyMovePointsPerTick: 45 }));
      expect(rows(el)).toEqual([
        "Water — impassable",
        "Plains — 3 points",
        "Forest — 5 points",
        "Hills — 5 points",
        "Mountain — 9 points",
        "River (crossed at bridges)"
      ]);
      expect(caption(el)).toContain("45");
    });

    it("a terrain that becomes passable stops being labelled impassable", () => {
      // The rule is "negative cost is impassable", not "row 0 is water" — so it tracks the data.
      const el = document.createElement("div");
      renderLegendContent(el, baseMeta({ terrainMoveCost: [6, 1, 2, 2, -1] }));
      expect(rows(el)[0]).toBe("Water — 6 points");
      expect(rows(el)[4]).toBe("Mountain — impassable");
    });

    it("says nothing it cannot source: no meta, no costs and no rule line", () => {
      // renderLegendContent(el, null) is a real path (see the terrain-only case below). Inventing
      // costs there would be worse than the silence this issue is fixing.
      const el = document.createElement("div");
      renderLegendContent(el, null);
      // The river row states no number, so it stands with no meta — unlike the costs, there is
      // nothing about it this path would have to invent.
      expect(rows(el)).toEqual(["Water", "Plains", "Forest", "Hills", "Mountain", "River (crossed at bridges)"]);
      expect(el.querySelector(".legend-terrain .terrain-caption")).toBeNull();
    });
  });

  it("terrain swatches have inline background colors matching TERRAIN_COLORS", () => {
    const el = document.createElement("div");
    renderLegendContent(el, baseMeta());

    const swatches = el.querySelectorAll<HTMLElement>(".terrain-swatch");
    const terrainIds = [0, 1, 2, 3, 4];

    for (let i = 0; i < 5; i++) {
      const swatch = swatches[i];
      const expectedColor = TERRAIN_COLORS[terrainIds[i]];
      const expectedHex = rgbToHex(expectedColor);
      const bgColor = swatch.style.backgroundColor;

      // Compare as hex strings
      const expectedRgb = parseHexColor(expectedHex);
      // bgColor might be in rgb() or #hex format, so parse it
      let actualRgb: [number, number, number];
      if (bgColor.startsWith("#")) {
        actualRgb = parseHexColor(bgColor);
      } else if (bgColor.startsWith("rgb")) {
        const match = bgColor.match(/\d+/g);
        actualRgb = [parseInt(match![0]), parseInt(match![1]), parseInt(match![2])];
      } else {
        actualRgb = [0, 0, 0];
      }

      expect(actualRgb).toEqual(expectedRgb);
    }
  });

  it("control strip cells are the darkened-terrain fills for control 1..255", () => {
    const el = document.createElement("div");
    renderLegendContent(el, baseMeta());

    const cells = el.querySelectorAll<HTMLElement>(".legend-control .control-cell");
    expect(cells.length).toBe(5);

    const controlValues = [1, 64, 128, 192, 255];
    for (let i = 0; i < 5; i++) {
      expect(readColor(cells[i])).toEqual(parseHexColor(rgbToHex(hexFill(1, true, controlValues[i]))));
    }
  });

  it("control caption reads as darkness, not as tint", () => {
    const el = document.createElement("div");
    renderLegendContent(el, baseMeta());

    expect(el.querySelector(".legend-control")?.textContent).toContain("faint = weakly held, dark = firmly held");
  });

  it("border row swatch is my empire's border color, captioned as the territory edge", () => {
    const el = document.createElement("div");
    const meta = baseMeta();
    renderLegendContent(el, meta);

    const section = el.querySelector(".legend-border");
    expect(section).not.toBeNull();
    expect(section!.textContent).toContain("solid border = territory edge");

    const swatch = section!.querySelector<HTMLElement>(".border-swatch")!;
    expect(readColor(swatch)).toEqual(parseHexColor(rgbToHex(borderColor(empireRgb(meta.empires[0].color)))));
  });

  it("renders marker section text including 'enemy forces'", () => {
    const el = document.createElement("div");
    renderLegendContent(el, baseMeta());

    const markerSection = el.querySelector(".legend-markers");
    expect(markerSection).not.toBeNull();
    expect(markerSection?.textContent).toContain("enemy forces");
  });

  it("teaches the enemy-inspect gesture #506 shipped (issue #515)", () => {
    // #506 made tapping a foreign force report who owns it, what stands there and its strength —
    // the game's most decision-relevant number — and no surface said the gesture existed. The
    // tutorial teaches one verb (tap army, tap destination, Confirm); the Legend said only that
    // enemy forces show in their empire's colour. In most strategy games tapping an enemy either
    // does nothing or attacks it, so an undocumented gesture reads as one to avoid.
    const el = document.createElement("div");
    renderLegendContent(el, baseMeta());

    const markerText = el.querySelector(".legend-markers .marker-text")!.textContent!;
    expect(markerText).toContain("select one");
    // The three facts foreignForceAt actually returns: the owning empire's name, what stands
    // there, and the summed strength.
    expect(markerText).toContain("whose it is");
    expect(markerText).toContain("what stands there");
    expect(markerText).toContain("strength");
  });

  it("says what the stack badge counts, and only that (issue #1033)", () => {
    const el = document.createElement("div");
    renderLegendContent(el, baseMeta());
    const markerText = el.querySelector(".legend-markers .marker-text")!.textContent!;
    expect(markerText).toContain("a number on a marker counts the forces stacked on that hex");
  });

  it("does NOT claim the gesture works on your own forces", () => {
    // foreignForceAt skips own forces on purpose (the drawer's rows already report those in
    // full, losses included), and an idle tap on your own army selects it and enters move mode
    // instead. #515's suggested wording said "any force — friendly or enemy"; that would be
    // documentation of a gesture the client does not have.
    const el = document.createElement("div");
    renderLegendContent(el, baseMeta());

    const markerText = el.querySelector(".legend-markers .marker-text")!.textContent!.toLowerCase();
    for (const overclaim of ["your own", "friendly", "any force"]) {
      expect(markerText).not.toContain(overclaim);
    }
  });

  it("front swatch is FRONT_FILL, captioned 'black seams = contested fronts'", () => {
    const el = document.createElement("div");
    renderLegendContent(el, baseMeta());

    const frontSection = el.querySelector(".legend-front");
    expect(frontSection).not.toBeNull();
    expect(frontSection!.textContent).toContain("black seams = contested fronts");

    const swatch = frontSection!.querySelector<HTMLElement>(".front-swatch")!;
    expect(readColor(swatch)).toEqual(parseHexColor(rgbToHex(FRONT_FILL)));
  });

  it("null meta renders terrain-only (no control strip)", () => {
    const el = document.createElement("div");
    renderLegendContent(el, null);

    const terrainSection = el.querySelector(".legend-terrain");
    expect(terrainSection).not.toBeNull();

    const controlSection = el.querySelector(".legend-control");
    expect(controlSection).toBeNull();
  });

  it("renders a 'How it works' help section with every entry", () => {
    const el = document.createElement("div");
    renderLegendContent(el, baseMeta());

    const help = el.querySelector(".legend-help");
    expect(help).not.toBeNull();
    expect(help!.textContent).toContain("How it works");
    expect(help!.querySelectorAll("p").length).toBe(14); // round 7 adds Cities, round 8 Rivers
  });

  /**
   * The Legend uses the words the game uses (issue #819, playtest #818 obs 2).
   *
   * Nearly every tick report says "You lost 4 to the wilds", the Legend explains that exact
   * mechanic — land beyond every anchor's reach losing control until it goes neutral — and the
   * word "wilds" appeared nowhere in the client outside the Log. A newcomer reading their first
   * report could not look the term up on the one page written to explain things. #537's rule
   * about two surfaces describing one fact, applied to the vocabulary rather than the numbers.
   */
  describe("the Legend names what the Log calls things (issue #819)", () => {
    const help = (meta: Meta | null): string => {
      const el = document.createElement("div");
      renderLegendContent(el, meta);
      return el.querySelector(".legend-help")?.textContent ?? "";
    };

    it("calls decayed ground the wilds, as every tick report does", () => {
      expect(help(baseMeta())).toContain("the wilds");
    });

    it("says it too on a server that sends no supply numbers", () => {
      // The vocabulary gap is the same either way, and this branch is the one a client newer
      // than its server renders.
      const m = baseMeta();
      expect(help({ ...m, supplyFreeRadius: undefined as unknown as number })).toContain("the wilds");
    });

    it("still states the rule and its number — the word is added, nothing is traded for it", () => {
      const text = help(baseMeta());
      expect(text).toContain("loses 3 control a tick until it goes neutral again");
    });

    it("calls what the treasury grows by income, which is the word every other surface uses", () => {
      // The milder half of the same drift: the Empire tab and every Log row say "income", and the
      // Legend's Treasury entry said "grows from your land".
      expect(help(baseMeta())).toMatch(/Treasury[^.]*income/);
    });
  });

  it("names the upkeep rates a purchase will be charged (issue #822)", () => {
    // The rate belongs where every other rate the client knows already lives (#459, #554, #689):
    // the toolbar pills have no room for it at any width, and this is the surface a player reads
    // BEFORE buying rather than after. The concrete number for one purchase rides on the
    // acknowledgment and the queue total.
    const el = document.createElement("div");
    renderLegendContent(el, baseMeta());
    const help = el.querySelector(".legend-help")?.textContent ?? "";

    expect(help).toMatch(/Treasury[^.]*upkeep/);
    expect(help).toContain("2 a tick per 100 strength of army");
    expect(help).toContain("1 per 100 of garrison");
  });

  it("says nothing about upkeep rates a server did not send (issue #822)", () => {
    const m = baseMeta();
    const el = document.createElement("div");
    renderLegendContent(el, { ...m, armyUpkeepPerStrength: undefined, garrisonUpkeepPerStrength: undefined });
    const help = el.querySelector(".legend-help")?.textContent ?? "";

    expect(help).toMatch(/Treasury[^.]*income/);
    expect(help).not.toContain("per 100 strength");
  });

  it("renders each help entry's copy exactly, bold lead-in included", () => {
    const el = document.createElement("div");
    renderLegendContent(el, baseMeta()); // tickMinutes: 180

    const entries = [...el.querySelectorAll(".legend-help p")].map((p) => p.textContent);
    expect(entries).toEqual([
      "The war has no finish line: hold more land than your rivals, and the cities you find. An empire whose capital falls with no armies left is eliminated — and may return, small, somewhere else. The scoreboard is bragging rights.",
      "Cities are found by marching or spreading onto them; once found, everyone sees them; the empire that holds one earns 10 a tick from it and it counts on the scoreboard.",
      "Armies move along routes you confirm; they capture ground and fight enemy forces they meet — mountains and rivers stop them; look for passes and bridges.",
      "Rivers run between hexes and stop armies; cross at a bridge — the short bar across the line.",
      "Manual path is the toolbar toggle that draws a route yourself: with it on, choose an adjacent hex to extend the march one step at a time, then Confirm. With it off, you choose a destination and the route is found for you.",
      "Garrisons stand still, defend the hex they're placed on, and anchor supply: your capital and each garrison hold the land within 40 steps of them, counted through your own territory.",
      "Battles happen between rival forces within 3 hexes of each other, unless both stand on their own ground: they grind against each other each tick, every force losing a tenth of the strength aimed at it. A force standing where its own side holds the ground hits 25% harder, so the defender usually does. A force's blow is shared among the forces it fights, by their strength, so splitting yours into several armies neither helps nor hurts. Losing your forces loses the area.",
      "Your territory is the darkened area — control spreads around your forces, and land beyond every anchor's reach loses 3 control a tick until it goes neutral again. A tick report calls ground lost that way lost to the wilds.",
      "Treasury is your money: it grows each tick by your income from the land you hold, and recruiting costs money while every force drains upkeep — 2 a tick per 100 strength of army, 1 per 100 of garrison.",
      "The world moves every 180 minutes — orders you confirm are queued for the next tick and can be removed until it fires; whatever is queued when the tick lands is what executes.",
      "Route marks dot every hex a march will cross. Once it is under way, a larger notch marks where the army stands at the end of each tick.",
      "Red route marks warn where a march stands at a tick boundary on or within battle range of an enemy force — judged from enemy positions now; they may move.",
      "iPhone users can add this to the Home Screen to receive attack notifications.",
      "Keyboard reaches the map once an order is under way — start a Move from ☰ → Forces, or Garrison from the toolbar — then arrows move the cursor (hold Shift for ten), Enter chooses the hex, and Esc cancels."
    ]);
    // The lead-in of each entry is the bolded span, per the plan's copy.
    expect([...el.querySelectorAll(".legend-help p strong")].map((b) => b.textContent)).toEqual([
      "The war",
      "Cities",
      "Armies",
      "Rivers",
      "Manual path",
      "Garrisons",
      "Battles",
      "Your territory",
      "Treasury",
      "The world moves every 180 minutes",
      "Route marks",
      "Red route marks",
      "iPhone",
      "Keyboard"
    ]);
  });

  it("every help entry reads on from its bold label rather than treating it as a heading (issue #430)", () => {
    // The pattern the panel establishes: the bolded label is the SUBJECT and the text finishes
    // the sentence. "Battles forces that cross into enemy land grind against defenders" broke it
    // by using the label as a heading, and "iPhone add to Home Screen" broke it the same way.
    //
    // Honest about its own reach: grammar is not decidable by a rule, so this cannot judge
    // whether a label is really the subject — the exact-copy assertion above is what pins that,
    // and both defects were found by reading. What this DOES catch mechanically is the
    // neighbouring failure of writing the label as a heading with its own full stop, or starting
    // the continuation as a fresh capitalised sentence — the shape a future edit is most likely
    // to reach for when it hits the same awkwardness.
    const el = document.createElement("div");
    renderLegendContent(el, baseMeta());

    for (const p of [...el.querySelectorAll<HTMLElement>(".legend-help p")]) {
      const lead = p.querySelector("strong")?.textContent ?? "";
      const rest = (p.textContent ?? "").slice(lead.length).trim();
      expect(lead, `${lead}: label must not carry its own terminal punctuation`).not.toMatch(/[.:;]$/);
      expect(rest, `${lead}: continuation must not open a new sentence`).not.toMatch(/^[A-Z]/);
      expect(rest, `${lead}: entry must end as a sentence`).toMatch(/\.$/);
    }
  });

  it("documents the route encoding the map actually draws (issue #465)", () => {
    // Care needed here: the PLANNING overlay (map.ts setOverlay) draws a uniform dot on every hex
    // of the route and nothing tick-related — the per-tick notches are drawn only for armies with
    // a server-set `path`, i.e. a march already under way (map.ts refreshRoutes iterates
    // meta.me.armies). Documenting notches as a planning signal would describe an encoding the
    // planning view does not use, which #465 explicitly warns against.
    const el = document.createElement("div");
    renderLegendContent(el, baseMeta());
    const entries = [...el.querySelectorAll(".legend-help p")].map((p) => p.textContent ?? "");
    const route = entries.find((t) => /^Route marks/.test(t));
    expect(route, "a Route marks entry must exist").toBeDefined();
    expect(route).toMatch(/every hex/i);
    expect(route).toMatch(/under way|marching|moving/i);
    expect(route).toMatch(/tick/i);
  });

  it("leaves the red-route warning copy untouched", () => {
    // #465: "do not touch the red-route warning copy."
    const el = document.createElement("div");
    renderLegendContent(el, baseMeta());
    const entries = [...el.querySelectorAll(".legend-help p")].map((p) => p.textContent ?? "");
    expect(entries).toContain(
      "Red route marks warn where a march stands at a tick boundary on or within battle range of an enemy force — judged from enemy positions now; they may move."
    );
  });

  it("interpolates the world's tick length into the help copy", () => {
    const el = document.createElement("div");
    renderLegendContent(el, baseMeta()); // tickMinutes: 180

    expect(el.querySelector(".legend-help")!.textContent).toContain("moves every 180 minutes");
  });

  it("says 'every 1 minute' at a one-minute cadence (issue #713)", () => {
    // The Legend's branch was there from the start; the tutorial's was not, and nothing pinned
    // either. Both surfaces now have the case covered, so they cannot drift apart again silently.
    const el = document.createElement("div");
    renderLegendContent(el, baseMeta({ tickMinutes: 1 }));

    const help = el.querySelector(".legend-help")!.textContent ?? "";
    expect(help).toContain("moves every 1 minute");
    expect(help).not.toContain("every 1 minutes");
  });

  it("falls back to 'every tick' when there is no meta to read tickMinutes from", () => {
    const el = document.createElement("div");
    renderLegendContent(el, null);

    const help = el.querySelector(".legend-help");
    expect(help).not.toBeNull();
    expect(help!.textContent).toContain("every tick");
    expect(help!.textContent).not.toContain("minutes");
  });

  it("marker SVGs use the player's own empire color", () => {
    const container = document.createElement("div");
    // Test with me.empireId as the second empire (id: 2, color: #3cb44b)
    const meta = baseMeta({
      me: {
        empireId: 2,
        treasury: 5000,
        armies: [],
        garrisons: []
      }
    });
    renderLegendContent(container, meta);

    const markerSvgs = container.querySelectorAll<SVGSVGElement>(".legend-marker-svg");
    expect(markerSvgs.length).toBe(4); // army, garrison, capital, city

    const expectedColor = empireRgb(meta.empires[1].color); // Borealis: #3cb44b
    const expectedHex = `#${expectedColor.toString(16).padStart(6, "0")}`;

    // Check that marker SVGs have circles/rects with the empire color. The city is skipped on
    // purpose: it is drawn in CITY_NEUTRAL, because "nobody holds this" is the state a player
    // meets a city in and the viewer's own colour would say the opposite (round 7 Task 7).
    for (const svg of [...markerSvgs].filter((s) => s.querySelector("polygon") === null)) {
      // Find filled circles or rects (not strokes, not empty fills)
      const filledElements = svg.querySelectorAll<SVGElement>("circle[fill], rect[fill]");

      // At least one filled element should exist
      let foundMatch = false;
      for (const elem of filledElements) {
        const fillColor = elem.getAttribute("fill");
        if (fillColor && fillColor !== "none") {
          foundMatch = true;
          expect(fillColor.toLowerCase()).toBe(expectedHex.toLowerCase());
        }
      }
      expect(foundMatch).toBe(true);
    }
  });

  it("army and garrison markers carry their icon glyph, tinted for the fill", () => {
    const container = document.createElement("div");
    // Second empire (id: 2, color #3cb44b — luminance ~0.58, bright side: dark glyph)
    const meta = baseMeta({
      me: {
        empireId: 2,
        treasury: 5000,
        armies: [],
        garrisons: []
      }
    });
    renderLegendContent(container, meta);

    const rows = container.querySelectorAll<HTMLElement>(".legend-markers .legend-row");
    const armySvg = rows[0].querySelector<SVGSVGElement>(".legend-marker-svg")!;
    const garrisonSvg = rows[1].querySelector<SVGSVGElement>(".legend-marker-svg")!;
    const capitalSvg = rows[2].querySelector<SVGSVGElement>(".legend-marker-svg")!;

    const armyGlyph = armySvg.querySelector<SVGPathElement>("path.legend-marker-glyph");
    const garrisonGlyph = garrisonSvg.querySelector<SVGPathElement>("path.legend-marker-glyph");
    expect(armyGlyph).not.toBeNull();
    expect(garrisonGlyph).not.toBeNull();
    // Same tint rule as the map markers: outline ink on the bright fill under test.
    expect(armyGlyph!.getAttribute("fill")).toBe("#141414");
    expect(garrisonGlyph!.getAttribute("fill")).toBe("#141414");
    // The glyphs differ — the army row shows the army icon, not a shared blob.
    expect(armyGlyph!.getAttribute("d")).not.toBe(garrisonGlyph!.getAttribute("d"));
    // The capital keeps its ring-and-cross construction, no glyph.
    expect(capitalSvg.querySelector("path.legend-marker-glyph")).toBeNull();
  });
});

describe("renderLegendContent — what a garrison is for", () => {
  const help = (el: HTMLElement): string =>
    [...el.querySelectorAll(".legend-help p")].map((p) => p.textContent ?? "").join("\n");
  const garrisonLine = (el: HTMLElement): string =>
    [...el.querySelectorAll(".legend-help p")]
      .map((p) => p.textContent ?? "")
      .find((t) => t.startsWith("Garrisons")) ?? "";

  it("says a garrison anchors supply, not only that it defends its hex", () => {
    // The whole defect (#459): "stand still and defend the hex they're placed on" is true and is
    // the smaller half. SupplyDecayPass seeds its distance-0 frontier from the capital AND every
    // garrison, so a garrison holds the blanket around it — the reason to buy one at all.
    const el = document.createElement("div");
    renderLegendContent(el, baseMeta());
    const line = garrisonLine(el);

    expect(line).toMatch(/suppl/i);
    expect(line).toContain("40");
    // Every fact the old line stated is kept: they do not move, and they defend where they stand.
    expect(line).toMatch(/stand still|do not move|don't move/i);
    expect(line).toMatch(/defend/i);
  });

  it("names the capital as an anchor too, since the sim seeds from it as well", () => {
    const el = document.createElement("div");
    renderLegendContent(el, baseMeta());
    expect(help(el)).toMatch(/capital/i);
  });

  it("states what happens beyond the radius, which is what makes the anchor matter", () => {
    const el = document.createElement("div");
    renderLegendContent(el, baseMeta());
    const text = help(el);
    expect(text).toContain("3");
    expect(text).toMatch(/fade|decay|lose|slips|drain/i);
  });

  it("follows meta when supply is retuned rather than quoting a constant", () => {
    // Requirement 3, the #453/#439 pattern: numbers deliberately unlike the shipped ones, so a
    // hardcoded copy cannot pass by coincidence.
    const el = document.createElement("div");
    renderLegendContent(el, baseMeta({ supplyFreeRadius: 17, decayPerTick: 9 }));
    const text = help(el);
    expect(text).toContain("17");
    expect(text).toContain("9");
    expect(text).not.toContain("40");
  });

  it("falls back to the pre-supply wording when meta carries no supply numbers", () => {
    // A client talking to a server built before these fields existed. "within undefined steps" is
    // worse copy than the line this replaces, so the old, always-true wording stands in — the
    // same guard terrainCostSuffix applies to a missing move cost.
    const el = document.createElement("div");
    const stale = baseMeta();
    delete (stale as Partial<Meta>).supplyFreeRadius;
    delete (stale as Partial<Meta>).decayPerTick;
    renderLegendContent(el, stale);

    const text = help(el);
    expect(text).not.toContain("undefined");
    expect(text).toContain("Garrisons stand still and defend the hex they're placed on.");
    expect(text).toContain("control spreads around your forces and fades beyond their reach.");
  });
});

describe("the Legend documents Manual path (issue #497)", () => {
  it("names the toolbar word a fresh player cannot find anywhere else", () => {
    // Playtest #496 obs 2: every other toolbar word — Confirm, Recruit, Garrison — is explained
    // in the tutorial or here. `Manual path` was in neither, so the only way to learn what it
    // does was to press it and watch nothing happen.
    const el = document.createElement("div");
    renderLegendContent(el, baseMeta());

    const leads = [...el.querySelectorAll(".legend-help p strong")].map((b) => b.textContent);
    expect(leads).toContain("Manual path");
    const entry = [...el.querySelectorAll(".legend-help p")]
      .map((p) => p.textContent ?? "")
      .find((t) => t.startsWith("Manual path"));
    expect(entry).toMatch(/adjacent/i);
  });
});

describe("the Legend states the objective before the mechanics (issue #432)", () => {
  it("leads with 'The war', which says what the player is trying to do", () => {
    // Every other entry explains a mechanic. This one explains the point, so it goes first:
    // Georg's ruling is that the founding spec's "Winning" paragraph stands, and this states it
    // where a new player will actually read it.
    const el = document.createElement("div");
    renderLegendContent(el, baseMeta());

    const leads = [...el.querySelectorAll(".legend-help p strong")].map((b) => b.textContent);
    expect(leads[0]).toBe("The war");

    const first = el.querySelectorAll(".legend-help p")[0].textContent ?? "";
    expect(first).toContain("no finish line");
    expect(first).toContain("hold more land than your rivals");
    expect(first).toContain("eliminated");
    // Subject-first running text, like its neighbours (#430): "The war has no finish line…"
    expect(first.startsWith("The war has ")).toBe(true);
  });

  it("promises nothing the ruling defers — no win, no victory, no seasons", () => {
    const el = document.createElement("div");
    renderLegendContent(el, baseMeta());
    expect(el.querySelector(".legend-help")?.textContent ?? "").not.toMatch(/\b(win|victory|season)/i);
  });
});

describe("the Battles entry teaches the two rules that decide a fight (issue #554)", () => {
  // Playtest #553 obs 1: this is the one "How it works" line with no arithmetic in it, and its
  // four words — "weaker sides die first" — invite exactly the comparison that loses. Since #506
  // a player can tap both sides and read their strengths; following that invitation with 175 str
  // against 97 cost the reporter 36 and dealt 17, because the defender was on its own ground
  // (×1.25) and each attacking army absorbed that blow separately while their damage pooled.
  const battles = (meta: Meta | null): string => {
    const el = document.createElement("div");
    renderLegendContent(el, meta);
    return [...el.querySelectorAll(".legend-help p")].map((p) => p.textContent ?? "").find((t) => t.startsWith("Battles")) ?? "";
  };

  it("names the home-ground edge with the sim's own factor", () => {
    const text = battles(baseMeta());
    expect(text).toMatch(/25%/);
    expect(text).toMatch(/own ground|its own side holds/i);
  });

  it("says the loss rule in the sim's own divisor, so the numbers can be checked", () => {
    expect(battles(baseMeta())).toMatch(/tenth|\/ ?10|divided by 10/i);
  });

  // Issue #981 (Georg's ruling) made the old warning false: a force's blow is now shared among the
  // forces it fights, so three armies no longer "suffer three times over".
  it("says a force's blow is shared, so splitting neither helps nor hurts (issue #981)", () => {
    const text = battles(baseMeta());
    expect(text).toMatch(/shared among the forces it fights/i);
    expect(text).toMatch(/neither helps nor hurts/i);
    expect(text).not.toMatch(/three times over|in full/i);
  });

  it("follows the retuning, rather than keeping a copy of today's numbers", () => {
    const retuned = { ...baseMeta(), homeGroundFactor: 140, attritionDivisor: 4 };
    const text = battles(retuned);
    expect(text).toMatch(/40%/);
    expect(text).not.toMatch(/25%/);
    expect(text).toMatch(/quarter|\/ ?4|divided by 4/i);
  });

  it("says nothing it cannot source when the numbers are missing", () => {
    // Same rule as the supply line (#459): an older server, or a fixture from before this field,
    // gets the number-free wording rather than an invented figure.
    const { homeGroundFactor: _h, attritionDivisor: _a, ...withoutFactors } = baseMeta();
    const text = battles(withoutFactors as Meta);
    expect(text).toContain("Battles");
    expect(text).not.toMatch(/\d+%/);
    expect(text).not.toMatch(/tenth/i);
  });
});

/**
 * #636: the Legend's last line names what is running — reachable after login, where the
 * playtester already looks, and copyable into a bug report.
 */
describe("the Legend footer names the running version (issue #636)", () => {
  const versionLine = (meta: Meta): string => {
    const el = document.createElement("div");
    renderLegendContent(el, meta);
    return el.querySelector(".legend-version")?.textContent ?? "";
  };

  it("names the prod tag on production", () => {
    expect(
      versionLine(baseMeta({ build: { commit: "6728898abc", branch: "production", environment: "production" } }))
    ).toMatch(/^Version prod-\d{4}-\d{2}-\d{2}$/);
  });

  it("names the branch on a PR preview and the commit on dev", () => {
    expect(versionLine(baseMeta({ build: { commit: "abc1234def", branch: "r6-task-636", environment: "xr-pr-637" } })))
      .toBe("Version r6-task-636");
    expect(versionLine(baseMeta({ build: { commit: "6728898abc", branch: "main", environment: "dev" } })))
      .toBe("Version 6728898");
  });

  it("says 'local' rather than nothing when the server sends no build at all", () => {
    // A client newer than its server, or a laptop: the line is still there and still honest.
    expect(versionLine(baseMeta())).toBe("Version local");
  });

  it("renders it last, after the help section", () => {
    const el = document.createElement("div");
    renderLegendContent(el, baseMeta());
    const children = [...el.querySelector(".legend")!.children];
    expect(children[children.length - 1].className).toBe("legend-version");
  });

  /**
   * #636 §3b (Georg, 2026-09-08): the version names a release and the News tab says what was in
   * it, so the label is the obvious way to reach the notes.
   */
  describe("as a link to the release notes", () => {
    const withCallback = (onOpenNews: () => void): HTMLElement => {
      const el = document.createElement("div");
      renderLegendContent(el, baseMeta({ build: { commit: "abc1234def", branch: "b", environment: "dev" } }), onOpenNews);
      return el;
    };

    it("presses through to the News tab", () => {
      const onOpenNews = vi.fn();
      const el = withCallback(onOpenNews);

      const btn = el.querySelector<HTMLButtonElement>("button.legend-version")!;
      expect(btn).not.toBeNull();
      btn.click();

      expect(onOpenNews).toHaveBeenCalledTimes(1);
    });

    it("says what pressing it does, since the visible text is only a label", () => {
      const btn = withCallback(() => {}).querySelector<HTMLButtonElement>("button.legend-version")!;
      expect(btn.textContent).toBe("Version abc1234");
      expect(btn.getAttribute("aria-label")).toBe("Version abc1234 — open release notes");
      expect(btn.type).toBe("button");
    });

    it("holds the 44px hit area the design system requires", () => {
      // jsdom does no layout, so the rule is what can be checked — the same shape #602's and
      // #566's touch-target tests use.
      const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../styles.css"), "utf8");
      const rule = /button\.legend-version\s*\{([^}]*)\}/.exec(css);
      expect(rule, "button.legend-version must have a rule of its own").not.toBeNull();
      expect(rule![1]).toMatch(/min-height:\s*44px/);
    });

    it("stays plain text when the caller cannot open anything — no button that does nothing", () => {
      const el = document.createElement("div");
      renderLegendContent(el, baseMeta());
      expect(el.querySelector("button.legend-version")).toBeNull();
      expect(el.querySelector("p.legend-version")).not.toBeNull();
    });
  });
});

describe("the Legend says mountains are walls (round 7 Task 2)", () => {
  it("tells armies what stops them and what to look for", () => {
    const el = document.createElement("div");

    renderLegendContent(el, baseMeta());

    const armies = [...el.querySelectorAll(".legend-help p")]
      .map((p) => p.textContent ?? "")
      .find((t) => t.startsWith("Armies"));
    expect(armies, "the Armies entry should exist").toBeDefined();
    expect(armies!).toContain("mountains and rivers stop them; look for passes and bridges");
  });

  // The terrain table already derives this from meta, so the row is the proof that the client
  // reads the server's table rather than carrying its own idea of what a mountain costs.
  it("marks Mountain impassable in the terrain table, from meta", () => {
    const el = document.createElement("div");

    renderLegendContent(el, baseMeta());

    const terrain = [...el.querySelectorAll(".legend-terrain span")].map((n) => n.textContent);
    expect(terrain).toContain("Mountain — impassable");
  });
});

/** Round-7 spec §2: the Legend teaches what a city is and what holding one is worth. */
describe("the Legend explains cities (round 7)", () => {
  const legendText = (): string => {
    const el = document.createElement("div");
    renderLegendContent(el, baseMeta());
    return (el.textContent ?? "").replace(/\s+/g, " ");
  };

  it("says how a city is found, that everyone then sees it, and what holding one earns", () => {
    const text = legendText();
    expect(text).toContain("Cities");
    expect(text).toContain("found by marching or spreading onto them");
    expect(text).toContain("everyone sees them");
    // Since #689 the earning is a number, not the word "income" — see the #689 block below for
    // where the number comes from and what is said when the server has none.
    expect(text).toContain("earns 10 a tick from it");
    expect(text).toContain("counts on the scoreboard");
  });

  it("the objective now names the cities as well as the ground (#432 + round 7)", () => {
    const text = legendText();
    expect(text).toContain("hold more land than your rivals, and the cities you find");
    // #432's negative pin stands: no formal victory language, which Georg's ruling defers.
    expect(text).not.toMatch(/\bvictory\b|\bwin\b|\bseason\b/i);
  });
});

describe("the Legend teaches the city marker (round 7 Task 7)", () => {
  it("has a City row, after Capital", () => {
    const el = document.createElement("div");

    renderLegendContent(el, baseMeta());

    const markers = [...el.querySelectorAll(".legend-markers .legend-row")].map(
      (r) => r.querySelector("span")?.textContent ?? ""
    );
    expect(markers).toContain("City — neutral until held");
    expect(markers.indexOf("City — neutral until held")).toBe(markers.indexOf("Capital") + 1);
  });

  // The shape is what tells a city from a force before colour does, so the miniature has to be
  // the same hexagon the map draws — a circle here would teach a marker that does not exist.
  it("draws the row's miniature as a polygon, not a circle or a square", () => {
    const el = document.createElement("div");

    renderLegendContent(el, baseMeta());

    const cityRow = [...el.querySelectorAll(".legend-markers .legend-row")].find(
      (r) => (r.querySelector("span")?.textContent ?? "").startsWith("City")
    );
    expect(cityRow, "the City row should exist").toBeDefined();
    expect(cityRow!.querySelector("svg polygon")).not.toBeNull();
  });
});

/** Round-8 Task 6: the Legend teaches the other wall, and shows the ink it is drawn in. */
describe("the Legend explains rivers (round 8)", () => {
  const legendText = (): string => {
    const el = document.createElement("div");
    renderLegendContent(el, baseMeta());
    return (el.textContent ?? "").replace(/\s+/g, " ");
  };

  it("says what a river does and where it can be crossed", () => {
    const text = legendText();
    expect(text).toContain("Rivers");
    expect(text).toContain("run between hexes and stop armies");
    expect(text).toContain("cross at a bridge");
    expect(text).toContain("the short bar across the line");
  });

  it("the Armies clause names both walls, per the ruling carried from PR #658", () => {
    expect(legendText()).toContain("mountains and rivers stop them; look for passes and bridges");
  });

  /**
   * The swatch draws the motif it is a legend FOR (round-9 Task 3).
   *
   * A flat colour chip stopped answering the question the moment the map started drawing symbols:
   * a player looking at a hill arc on the map has to find the same arc here, or the Legend teaches
   * a map that no longer exists. Variant 0 for every terrain, so the swatch is one fixed picture
   * rather than a lottery among six.
   */
  describe("terrain swatches carry the motif (round-9 Task 3)", () => {
    /** A recording 2D context: jsdom has none, so this is what "a context is available" means here. */
    function recorder(): { ctx: Record<string, unknown>; strokes: number } {
      const state = { strokes: 0 };
      const noop = (): void => {};
      const ctx = {
        beginPath: noop, moveTo: noop, lineTo: noop, arc: noop, closePath: noop,
        stroke: () => { state.strokes++; },
        fill: noop, save: noop, restore: noop, clip: noop,
        lineWidth: 1, strokeStyle: "", fillStyle: "", lineCap: "butt" as CanvasLineCap
      };
      return { ctx, get strokes() { return state.strokes; } };
    }

    it("draws no canvas where there is no 2d context, and keeps the colour chip", () => {
      // jsdom's own path, and the browser's when canvas is unavailable: the Legend must render
      // exactly as it did before this round rather than showing five empty boxes.
      const el = document.createElement("div");
      renderLegendContent(el, baseMeta());

      const swatches = [...el.querySelectorAll<HTMLElement>(".terrain-swatch")];
      expect(swatches[0].querySelector("canvas")).toBeNull();
      expect(swatches[0].style.backgroundColor).toBeTruthy();
    });

    it("gives every terrain swatch a canvas naming its terrain and variant 0", () => {
      const rec = recorder();
      // Cast through unknown: getContext is overloaded per context id, so TypeScript resolves the
      // spy against the LAST overload (WebGPU) and no 2D-ish stub can satisfy that signature.
      const spy = vi.spyOn(HTMLCanvasElement.prototype, "getContext");
      (spy as unknown as { mockReturnValue(v: unknown): void }).mockReturnValue(rec.ctx);
      try {
        const el = document.createElement("div");
        renderLegendContent(el, baseMeta());

        const canvases = [...el.querySelectorAll<HTMLCanvasElement>(".terrain-swatch canvas")];
        expect(canvases).toHaveLength(5); // the five terrains; the river swatch is not terrain
        expect(canvases.map((c) => c.dataset.terrain)).toEqual(["0", "1", "2", "3", "4"]);
        expect(canvases.every((c) => c.dataset.variant === "0")).toBe(true);
        // The generator actually painted, rather than a canvas being appended empty.
        expect(rec.strokes).toBeGreaterThan(0);
      } finally {
        spy.mockRestore();
      }
    });

    it("keeps the colour chip under the motif", () => {
      // The motif is ink on the terrain's own fill — the swatch's background IS the fill, so
      // dropping it would leave the symbol floating on the drawer's ground.
      const rec = recorder();
      // Cast through unknown: getContext is overloaded per context id, so TypeScript resolves the
      // spy against the LAST overload (WebGPU) and no 2D-ish stub can satisfy that signature.
      const spy = vi.spyOn(HTMLCanvasElement.prototype, "getContext");
      (spy as unknown as { mockReturnValue(v: unknown): void }).mockReturnValue(rec.ctx);
      try {
        const el = document.createElement("div");
        renderLegendContent(el, baseMeta());
        const swatch = el.querySelector<HTMLElement>(".terrain-swatch")!;

        expect(swatch.style.backgroundColor).toBeTruthy();
        expect(swatch.querySelector("canvas")).not.toBeNull();
      } finally {
        spy.mockRestore();
      }
    });
  });

  it("shows the river ink beside the terrain swatches", () => {
    const el = document.createElement("div");
    renderLegendContent(el, baseMeta());
    const row = [...el.querySelectorAll(".legend-row")].find((n) => (n.textContent ?? "").includes("River"));
    expect(row, "a River swatch row must exist").toBeDefined();
    const swatch = row!.querySelector<HTMLElement>(".terrain-swatch");
    expect(swatch).not.toBeNull();
    expect(swatch!.style.backgroundColor).toBeTruthy();
  });
});

describe("the Legend says what a city is worth (issue #689)", () => {
  // "earns its income" named no number, and playtest #687 showed the number is not derivable by
  // watching: five empires on exactly 631 hexes each did not order by city count. A player
  // deciding whether to march on a NEUTRAL city holds none, so the Empire tab's own city rows
  // cannot answer it — this entry is the only place the value can reach that decision.
  const citiesEntry = (meta: Meta | null): string => {
    const el = document.createElement("div");
    renderLegendContent(el, meta);
    const found = [...el.querySelectorAll(".legend-help p")].map((n) => n.textContent ?? "");
    return found.find((s) => s.startsWith("Cities")) ?? "";
  };

  it("names the per-tick income, off meta rather than a copy of the tuning", () => {
    expect(citiesEntry(baseMeta())).toContain("earns 10 a tick from it");
    expect(citiesEntry(baseMeta({ cityIncome: 2500 }))).toContain("earns 25 a tick from it");
  });

  it("falls back to the old wording when the server did not send the numbers", () => {
    const entry = citiesEntry(baseMeta({ cityIncome: undefined, incomeDivisor: undefined }));
    expect(entry).toContain("earns its income");
    expect(entry).not.toMatch(/a tick/);
  });
});

describe("the Legend's keyboard sentence is true in idle (issue #1063)", () => {
  it("names the first step instead of promising idle arrows", () => {
    // Playtest #1061 Tabbed to the map and pressed arrows exactly as told: nothing happened,
    // because the cursor exists only once an order is under way.
    const el = document.createElement("div");
    renderLegendContent(el, baseMeta());
    const entry = [...el.querySelectorAll(".legend-help p")].map((p) => p.textContent ?? "").find((t) => t.startsWith("Keyboard"))!;
    expect(entry).not.toContain("Tab to it");
    expect(entry).toContain("once an order is under way");
    expect(entry).toContain("☰ → Forces");
  });
});
