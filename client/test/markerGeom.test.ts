import { describe, expect, it } from "vitest";
import { hexCenter, pixelToHex } from "../src/hexgeo";
import {
  MIN_ARMY_SCREEN_PX,
  MIN_OWN_PICK_SCREEN_PX,
  markerWorldRadius,
  ownForceHexAt,
  OWN_ARMY_WORLD_RADIUS,
  tapTargetHexAt,
  hexagonPoints,
  cityLabelVisible,
  CITY_WORLD_RADIUS,
  capitalRadiusOverStack,
  hexMarkers,
  MIN_ENEMY_SCREEN_PX
} from "../src/markerGeom";
import { fitScale } from "../src/input";
import { GLYPH_MIN_SCREEN_PX, glyphVisible } from "../src/markerGlyphs";

const W = 20, H = 16;
const id = (x: number, y: number) => y * W + x;

/** A zoom where one hex is 3 CSS px across — below the marker floor, which is the whole point. */
const LOW_SCALE = 3;
const LOW_PER_PX = 1 / LOW_SCALE;
/** Near-mode zoom: a hex is 40 CSS px across, so no floor is in play. */
const HIGH_PER_PX = 1 / 40;

const me = (armies: number[], garrisons: number[] = []) => ({
  armies: armies.map((hex, i) => ({ id: i + 1, hex })),
  garrisons: garrisons.map((hex, i) => ({ id: i + 100, hex }))
});

describe("ownForceHexAt", () => {
  it("resolves a tap inside the drawn marker to that force, even when hex geometry says otherwise", () => {
    const army = id(8, 6);
    const c = hexCenter(army, W);
    // At LOW_SCALE the own-army marker is floored to MIN_ARMY_SCREEN_PX on screen...
    const drawn = markerWorldRadius(OWN_ARMY_WORLD_RADIUS, MIN_ARMY_SCREEN_PX, LOW_PER_PX);
    expect(drawn).toBeCloseTo(MIN_ARMY_SCREEN_PX * LOW_PER_PX); // 2 world units, i.e. 2 hexes wide
    // ...so a point well inside the visible dot sits over a DIFFERENT hex.
    const inside = { x: c.x + drawn * 0.75, y: c.y };
    expect(pixelToHex(inside.x, inside.y, W, H)).not.toBe(army);

    expect(ownForceHexAt(inside.x, inside.y, LOW_PER_PX, me([army]), W, H)).toBe(army);
  });

  it("hits the marker's exact visual centre", () => {
    const army = id(4, 9);
    const c = hexCenter(army, W);
    expect(ownForceHexAt(c.x, c.y, LOW_PER_PX, me([army]), W, H)).toBe(army);
  });

  it("misses just outside the PICK radius, so taps clear of a marker still pick the hex", () => {
    // The boundary moved from the drawn radius to the 44 px pick target (#445); the property —
    // that a tap clear of the marker falls through to hex geometry — is unchanged.
    const army = id(8, 6);
    const c = hexCenter(army, W);
    const pick = MIN_OWN_PICK_SCREEN_PX * LOW_PER_PX;
    expect(ownForceHexAt(c.x + pick * 1.05, c.y, LOW_PER_PX, me([army]), W, H, MIN_OWN_PICK_SCREEN_PX)).toBeNull();
  });

  it("returns null far from every marker (destination picking is untouched)", () => {
    expect(ownForceHexAt(2.5, 2.5, LOW_PER_PX, me([id(15, 12)]), W, H, MIN_OWN_PICK_SCREEN_PX)).toBeNull();
  });

  it("keeps the 44 px target at near zoom too, where the marker is drawn smaller than a hex", () => {
    // Before #445 this asserted the opposite — that a point outside the small dot fell through.
    // The pick floor is a screen-space promise, so it holds at every zoom the marker is drawn
    // below 22 px, which at a 40 px hex it still is (13.6 px). A tap well clear still falls
    // through, which is the property destination picking actually depends on.
    const army = id(8, 6);
    const c = hexCenter(army, W);
    const drawn = markerWorldRadius(OWN_ARMY_WORLD_RADIUS, MIN_ARMY_SCREEN_PX, HIGH_PER_PX);
    expect(drawn).toBeCloseTo(OWN_ARMY_WORLD_RADIUS);
    expect(drawn).toBeLessThan(MIN_OWN_PICK_SCREEN_PX * HIGH_PER_PX);
    expect(ownForceHexAt(c.x + 0.45, c.y, HIGH_PER_PX, me([army]), W, H, MIN_OWN_PICK_SCREEN_PX)).toBe(army);
    expect(ownForceHexAt(c.x + 0.2, c.y, HIGH_PER_PX, me([army]), W, H, MIN_OWN_PICK_SCREEN_PX)).toBe(army);
    expect(ownForceHexAt(c.x + 1.2, c.y, HIGH_PER_PX, me([army]), W, H, MIN_OWN_PICK_SCREEN_PX)).toBeNull();
  });

  it("hits a garrison anywhere inside its SQUARE, and misses outside it", () => {
    // Still a square rather than a circle — the corner is the point of this test. Its half-side
    // is now the 44 px pick floor (#445) rather than the drawn 4.5 px one.
    const garrison = id(10, 8);
    const c = hexCenter(garrison, W);
    const half = MIN_OWN_PICK_SCREEN_PX * LOW_PER_PX;
    expect(ownForceHexAt(c.x + half * 0.9, c.y + half * 0.9, LOW_PER_PX, me([], [garrison]), W, H, MIN_OWN_PICK_SCREEN_PX)).toBe(garrison);
    expect(ownForceHexAt(c.x + half * 1.1, c.y, LOW_PER_PX, me([], [garrison]), W, H, MIN_OWN_PICK_SCREEN_PX)).toBeNull();
  });

  it("picks the nearest marker when two overlap at low zoom", () => {
    const near = id(8, 6), far = id(9, 6);
    const c = hexCenter(near, W);
    const hit = ownForceHexAt(c.x + 0.2, c.y, LOW_PER_PX, me([near, far]), W, H, MIN_OWN_PICK_SCREEN_PX);
    expect(hit).toBe(near);
    const cFar = hexCenter(far, W);
    expect(ownForceHexAt(cFar.x + 0.2, cFar.y, LOW_PER_PX, me([near, far]), W, H, MIN_OWN_PICK_SCREEN_PX)).toBe(far);
  });

  it("ignores forces that are not the viewer's own — only me.armies/me.garrisons are hit-tested", () => {
    // An enemy army standing on this hex is not in `me`, so the tap falls through to the hex.
    expect(ownForceHexAt(hexCenter(id(3, 3), W).x, hexCenter(id(3, 3), W).y, LOW_PER_PX, me([]), W, H, MIN_OWN_PICK_SCREEN_PX)).toBeNull();
  });

  it("never resolves to a hex outside the world", () => {
    // A marker on the west edge: a tap left of the world is not the marker's, it is nowhere.
    const army = id(0, 6);
    const c = hexCenter(army, W);
    expect(ownForceHexAt(c.x - 1.9, c.y, LOW_PER_PX, me([army]), W, H, MIN_OWN_PICK_SCREEN_PX)).toBeNull();
  });
});

describe("own forces are pickable at 44 px, whatever size they are drawn (issue #445)", () => {
  // Georg's ruling, option 2: picking may exceed drawing. Playtest #493 measured the real tap
  // band at 14x12 px on a 390x844 phone and got the TUTORIAL stuck on it — step 2 advances only
  // on `army-selected`, and seven scattered taps never landed within ~7 px of the centre. Every
  // DOM control on the page already meets 44 px; the map's own forces now do too.
  //
  // A deliberate, bounded exception to #420's "what you see is what you hit": bounded to the
  // viewer's OWN forces on the idle-tap path, which is exactly what ownForceHexAt covers.
  const pickWorld = (perPx: number): number => MIN_OWN_PICK_SCREEN_PX * perPx;

  it("hits an own army 20 px off centre at world zoom, and misses at 23", () => {
    const army = id(8, 6);
    const c = hexCenter(army, W);
    const px = (n: number): number => n * LOW_PER_PX;
    expect(ownForceHexAt(c.x + px(20), c.y, LOW_PER_PX, me([army]), W, H, MIN_OWN_PICK_SCREEN_PX)).toBe(army);
    expect(ownForceHexAt(c.x + px(23), c.y, LOW_PER_PX, me([army]), W, H, MIN_OWN_PICK_SCREEN_PX)).toBeNull();
    // i.e. a 44 px target: 22 px of radius in every direction.
    expect(pickWorld(LOW_PER_PX)).toBeCloseTo(px(22));
  });

  it("gives an own garrison the same 44 px square", () => {
    // Mid-map: a 20 px diagonal at this zoom is ~6.7 hexes, which off a border hex would land
    // outside the world, where a tap is nowhere by design.
    const garrison = id(10, 8);
    const c = hexCenter(garrison, W);
    const px = (n: number): number => n * LOW_PER_PX;
    expect(ownForceHexAt(c.x + px(20), c.y + px(20), LOW_PER_PX, me([], [garrison]), W, H, MIN_OWN_PICK_SCREEN_PX)).toBe(garrison);
    expect(ownForceHexAt(c.x + px(23), c.y, LOW_PER_PX, me([], [garrison]), W, H, MIN_OWN_PICK_SCREEN_PX)).toBeNull();
  });

  it("is a floor, not a widening: at a zoom where the marker is drawn bigger, nothing changes", () => {
    // Drawn radius at the cap is 28 px, comfortably past the 22 px pick floor.
    const perPx = 1 / 200; // one hex = 200 CSS px
    const army = id(8, 6);
    const c = hexCenter(army, W);
    const drawn = markerWorldRadius(OWN_ARMY_WORLD_RADIUS, MIN_ARMY_SCREEN_PX, perPx);
    expect(drawn).toBeGreaterThan(pickWorld(perPx));
    expect(ownForceHexAt(c.x + drawn * 0.95, c.y, perPx, me([army]), W, H, MIN_OWN_PICK_SCREEN_PX)).toBe(army);
    expect(ownForceHexAt(c.x + drawn * 1.05, c.y, perPx, me([army]), W, H, MIN_OWN_PICK_SCREEN_PX)).toBeNull();
  });

  it("keeps the nearest-centre tie-break under the widened radii", () => {
    // Two own armies 30 px apart, both now reaching well past each other's centre.
    const a = id(8, 6);
    const c = hexCenter(a, W);
    const px = (n: number): number => n * LOW_PER_PX;
    const bx = c.x + px(30);
    const b = pixelToHex(bx, c.y, W, H)!;
    expect(b).not.toBe(a);
    const both = { armies: [{ id: 1, hex: a }, { id: 2, hex: b }], garrisons: [] };
    expect(ownForceHexAt(c.x + px(12), c.y, LOW_PER_PX, both, W, H, MIN_OWN_PICK_SCREEN_PX)).toBe(a);
    expect(ownForceHexAt(c.x + px(18), c.y, LOW_PER_PX, both, W, H, MIN_OWN_PICK_SCREEN_PX)).toBe(b);
  });

  it("wins an exact tie for the army, as it always did", () => {
    const army = id(8, 6);
    const c = hexCenter(army, W);
    // Army and garrison on the SAME hex: identical centres, so the distance tie is exact.
    const both = { armies: [{ id: 1, hex: army }], garrisons: [{ id: 100, hex: army }] };
    expect(ownForceHexAt(c.x, c.y, LOW_PER_PX, both, W, H, MIN_OWN_PICK_SCREEN_PX)).toBe(army);
  });

  it("still picks nothing for an enemy force at the same point", () => {
    const enemy = id(3, 3);
    const c = hexCenter(enemy, W);
    expect(ownForceHexAt(c.x, c.y, LOW_PER_PX, me([]), W, H, MIN_OWN_PICK_SCREEN_PX)).toBeNull();
  });

  it("still resolves to nowhere outside the world, even with the wider target", () => {
    const army = id(0, 6);
    const c = hexCenter(army, W);
    expect(ownForceHexAt(c.x - 5, c.y, LOW_PER_PX, me([army]), W, H, MIN_OWN_PICK_SCREEN_PX)).toBeNull();
  });
});

describe("an own army is drawn big enough to wear its glyph (issue #445)", () => {
  it("clears GLYPH_MIN_SCREEN_PX at the drawn floor, so it stops reading as a second capital", () => {
    // Playtest #493: at world zoom the army and the capital were both plain coloured discs with
    // the same white halo — markerGlyphs suppresses the glyph below 8 px, and the floor was 6.
    expect(MIN_ARMY_SCREEN_PX).toBeGreaterThanOrEqual(GLYPH_MIN_SCREEN_PX);
    expect(glyphVisible(MIN_ARMY_SCREEN_PX)).toBe(true);
  });
});

describe("the 44 px target belongs to the idle tap only (review on PR #547)", () => {
  // The first cut of #445 floored the pick radius inside ownForceHexAt, on the premise that only
  // idle taps reach it. They do not: main.ts resolves EVERY tap, in every mode, through the same
  // line. At phone world zoom 22 px is eleven hexes — so a destination tap near the selected army
  // came back as the army's own hex ("That army is already there"), and one near a second own
  // army was silently redirected onto it. The floor is now the caller's to ask for, and
  // tapTargetHexAt is where that decision lives.
  const WORLD_W = 200, WORLD_H = 140;
  /** The zoom a 390x844 phone actually opens the world at. */
  const PHONE_PER_PX = 1 / fitScale(WORLD_W, WORLD_H, 390, 844);
  const army = 60 * WORLD_W + 100;
  const mine = { armies: [{ hex: army }], garrisons: [] };

  it("a destination tap 20 px off the army resolves to the hex under the finger, not the army", () => {
    const c = hexCenter(army, WORLD_W);
    const x = c.x + 20 * PHONE_PER_PX;
    const under = pixelToHex(x, c.y, WORLD_W, WORLD_H);
    expect(under).not.toBe(army); // 20 px is many hexes at this zoom — that is the whole problem

    expect(tapTargetHexAt(x, c.y, PHONE_PER_PX, mine, WORLD_W, WORLD_H, false)).toBe(under);
    // ...while the idle tap that #445 exists for still snaps to the army.
    expect(tapTargetHexAt(x, c.y, PHONE_PER_PX, mine, WORLD_W, WORLD_H, true)).toBe(army);
  });

  it("a destination tap near ANOTHER own army is not redirected onto it", () => {
    const other = 60 * WORLD_W + 130;
    const two = { armies: [{ hex: army }, { hex: other }], garrisons: [] };
    const c = hexCenter(other, WORLD_W);
    const x = c.x - 18 * PHONE_PER_PX;
    const under = pixelToHex(x, c.y, WORLD_W, WORLD_H);
    expect(under).not.toBe(other);

    expect(tapTargetHexAt(x, c.y, PHONE_PER_PX, two, WORLD_W, WORLD_H, false)).toBe(under);
  });

  it("still snaps an ungated tap to the marker as DRAWN, exactly as before #445", () => {
    // The un-widened path is not "no snap": #420's rule stands, so a tap inside the drawn dot is
    // still the force's.
    const c = hexCenter(army, WORLD_W);
    const drawn = markerWorldRadius(OWN_ARMY_WORLD_RADIUS, MIN_ARMY_SCREEN_PX, PHONE_PER_PX);
    expect(tapTargetHexAt(c.x + drawn * 0.5, c.y, PHONE_PER_PX, mine, WORLD_W, WORLD_H, false)).toBe(army);
  });

  it("hands back the hex under the finger when there is nothing of mine anywhere near", () => {
    const far = 20 * WORLD_W + 20;
    const c = hexCenter(far, WORLD_W);
    expect(tapTargetHexAt(c.x, c.y, PHONE_PER_PX, mine, WORLD_W, WORLD_H, true)).toBe(far);
    expect(tapTargetHexAt(c.x, c.y, PHONE_PER_PX, mine, WORLD_W, WORLD_H, false)).toBe(far);
  });

  it("is null outside the world in either mode", () => {
    expect(tapTargetHexAt(-5, -5, PHONE_PER_PX, mine, WORLD_W, WORLD_H, true)).toBeNull();
    expect(tapTargetHexAt(-5, -5, PHONE_PER_PX, mine, WORLD_W, WORLD_H, false)).toBeNull();
  });

  it("ownForceHexAt itself defaults to no pick floor, so no caller gets it by accident", () => {
    const c = hexCenter(army, WORLD_W);
    const x = c.x + 20 * PHONE_PER_PX;
    expect(ownForceHexAt(x, c.y, PHONE_PER_PX, mine, WORLD_W, WORLD_H)).toBeNull();
    expect(ownForceHexAt(x, c.y, PHONE_PER_PX, mine, WORLD_W, WORLD_H, MIN_OWN_PICK_SCREEN_PX)).toBe(army);
  });
});

describe("hexagonPoints — the city marker's shape (round 7 Task 7)", () => {
  // A third shape, so kind reads before colour does: circle = army, square = garrison, hexagon =
  // city. Pointy-top, matching the map's own hexes — a city marker that sat flat-top on a
  // pointy-top grid would read as a different kind of thing.
  it("returns six vertices as twelve numbers", () => {
    expect(hexagonPoints(0, 0, 1)).toHaveLength(12);
  });

  it("puts every vertex on the circle of radius r around the centre", () => {
    const [cx, cy, r] = [3, -2, 0.4];
    const pts = hexagonPoints(cx, cy, r);

    for (let i = 0; i < pts.length; i += 2) {
      const d = Math.hypot(pts[i] - cx, pts[i + 1] - cy);
      expect(d, `vertex ${i / 2} at distance ${d}`).toBeCloseTo(r, 10);
    }
  });

  it("starts straight up, so the marker is pointy-top like the grid", () => {
    const pts = hexagonPoints(0, 0, 1);

    expect(pts[0]).toBeCloseTo(0, 10);
    expect(pts[1]).toBeCloseTo(-1, 10); // screen y grows downward
  });

  it("walks the six vertices 60 degrees apart", () => {
    const pts = hexagonPoints(0, 0, 1);
    const angles: number[] = [];
    for (let i = 0; i < pts.length; i += 2) angles.push(Math.atan2(pts[i + 1], pts[i]));

    for (let i = 1; i < angles.length; i++) {
      let step = angles[i] - angles[i - 1];
      while (step <= -Math.PI) step += 2 * Math.PI;
      while (step > Math.PI) step -= 2 * Math.PI;
      expect(Math.abs(step)).toBeCloseTo(Math.PI / 3, 10);
    }
  });
});

describe("cityLabelVisible — the name appears past a zoom threshold (round 7 Task 7)", () => {
  // Spec §2 says the name shows "past a zoom threshold". The first cut gated it on the CLAMPED
  // marker size, and once the floor became MIN_ARMY_SCREEN_PX (8) — the same number as
  // GLYPH_MIN_SCREEN_PX, compared with >= — the gate could never be false, so every discovered
  // city drew its name at world zoom. On a production map that is ~65 names stacked on one view
  // (review on PR #669). The predicate reads the marker's NATURAL size, so the floor propping the
  // marker up cannot prop the label up too.
  const at = (scale: number): boolean => cityLabelVisible(1 / scale);

  it("hides the name at world zoom, where the floor is what is holding the marker up", () => {
    expect(at(6)).toBe(false);   // Home opens near here: 0.4 world radius is 2.4 px
    expect(at(10)).toBe(false);
  });

  it("shows the name once the marker is naturally big enough to hang it on", () => {
    expect(at(30)).toBe(true);
    expect(at(64)).toBe(true);
  });

  // The boundary itself, stated: 0.4 world radius clears the 8 px readability floor at 20 px/hex.
  it("turns on exactly where the natural radius clears the readability floor", () => {
    expect(at(GLYPH_MIN_SCREEN_PX / CITY_WORLD_RADIUS)).toBe(true);
    expect(at(GLYPH_MIN_SCREEN_PX / CITY_WORLD_RADIUS - 1)).toBe(false);
  });
});

/**
 * A stacked hex must be legible without a selection (issue #1033, playtest #1032): a capital holding
 * four armies and a garrison drew as ONE garrison square, the capital's own marker hidden under it
 * — the strongest point in an empire drawn as its weakest piece.
 */
describe("what a hex's markers say about the forces on it (issue #1033)", () => {
  const CAP = id(5, 5);
  const metaWith = (forces: Array<{ empireId: number; armies: number[]; garrisons: number[] }>) => ({
    empires: [
      { id: 1, capitalHex: id(1, 1), eliminated: false },
      { id: 2, capitalHex: CAP, eliminated: false }
    ],
    forces: forces.map((f) => ({
      empireId: f.empireId,
      armies: f.armies.map((hex, i) => ({ id: f.empireId * 100 + i, hex })),
      garrisons: f.garrisons.map((hex, i) => ({ id: f.empireId * 100 + 50 + i, hex }))
    }))
  });

  it("4 armies + a garrison on a capital: a badge of 5, and the capital is still named", () => {
    const m = hexMarkers(metaWith([{ empireId: 2, armies: [CAP, CAP, CAP, CAP], garrisons: [CAP] }])).get(CAP)!;
    expect(m.capitalOf).toBe(2);
    expect(m.stacks).toEqual([{ empireId: 2, armies: 4, garrisons: 1, count: 5, badge: 5 }]);
  });

  it("a lone garrison and a lone army get no badge", () => {
    const markers = hexMarkers(metaWith([{ empireId: 2, armies: [id(8, 8)], garrisons: [id(9, 9)] }]));
    expect(markers.get(id(8, 8))!.stacks[0].badge).toBeNull();
    expect(markers.get(id(9, 9))!.stacks[0].badge).toBeNull();
    expect(markers.get(id(8, 8))!.capitalOf).toBeNull();
  });

  it("two armies get a badge of 2", () => {
    const m = hexMarkers(metaWith([{ empireId: 1, armies: [id(8, 8), id(8, 8)], garrisons: [] }])).get(id(8, 8))!;
    expect(m.stacks[0].badge).toBe(2);
  });

  it("two empires sharing a hex mid-battle are counted apart, never pooled", () => {
    const hex = id(8, 8);
    const m = hexMarkers(
      metaWith([
        { empireId: 1, armies: [hex, hex], garrisons: [] },
        { empireId: 2, armies: [hex], garrisons: [] }
      ])
    ).get(hex)!;
    expect(m.stacks.map((s) => [s.empireId, s.badge])).toEqual([[1, 2], [2, null]]);
  });

  it("an eliminated empire's old capital names no capital", () => {
    const meta = metaWith([{ empireId: 1, armies: [CAP], garrisons: [] }]);
    meta.empires[1].eliminated = true;
    expect(hexMarkers(meta).get(CAP)!.capitalOf).toBeNull();
  });

  it("the capital marker stays larger than a stack on it at every zoom, so it is never hidden", () => {
    // The playtest's case: an enemy capital and an enemy garrison both floor at
    // MIN_ENEMY_SCREEN_PX, so at a low zoom the square covered the circle exactly.
    for (const perPx of [LOW_PER_PX, HIGH_PER_PX, 1 / 12]) {
      const capital = markerWorldRadius(0.45, MIN_ENEMY_SCREEN_PX, perPx);
      const garrisonHalf = markerWorldRadius(0.22, MIN_ENEMY_SCREEN_PX, perPx);
      expect(capitalRadiusOverStack(capital, garrisonHalf), `${perPx}`).toBeGreaterThan(garrisonHalf * 1.2);
      // A capital with nothing on it, or already bigger than the stack, is unchanged.
      expect(capitalRadiusOverStack(capital, 0)).toBe(capital);
      expect(capitalRadiusOverStack(capital * 10, garrisonHalf)).toBe(capital * 10);
    }
  });
});
