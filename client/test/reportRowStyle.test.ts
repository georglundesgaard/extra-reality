import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * The Log's rows became real `<button>`s in #684 so a player can open any tick's story from the
 * keyboard as well as the pointer. A button carries the browser's own chrome — a grey fill, a
 * border, centred 13px text — and there are up to 200 of these rows, so getting the reset wrong
 * turns the tab a player scans for the tick that lost them 227 hexes into a wall of grey boxes.
 *
 * jsdom does no layout and applies no stylesheet, so `renderReport`'s tests cannot see any of
 * that: they read `textContent` and would stay green through the whole failure. The defect is a
 * RULE being present or absent, which is the same reasoning toolbarHint.test.ts and
 * no-hardcoded-costs.test.ts use, so it is asserted here against the shipped file.
 */
// Read the shipped file from disk: vitest stubs CSS imports (`?raw`, `?inline`, `?url` all come
// back empty under the runner), which would make every assertion below vacuously pass.
const CSS = readFileSync(fileURLToPath(new URL("../styles.css", import.meta.url)), "utf8");

/** The body of the LAST `<selector> { … }` rule at top level, or null when there is none. */
function rule(css: string, selector: string): string | null {
  const re = new RegExp(`(^|[},;\\s])${selector.replace(/[.[\]="]/g, "\\$&")}\\s*\\{([^}]*)\\}`, "g");
  let last: string | null = null;
  let m: RegExpExecArray | null;
  while ((m = re.exec(css)) !== null) last = m[2];
  return last;
}

describe("the Log's expandable row (issue #684)", () => {
  const toggle = rule(CSS, ".report-entry-toggle");

  it("has a rule at all — a rename must fail loudly here, not ship silently", () => {
    expect(toggle).not.toBeNull();
  });

  it("strips the button chrome, so 200 rows still read as the terse list they were", () => {
    expect(toggle!).toMatch(/border:\s*none|border:\s*0/);
    expect(toggle!).toMatch(/background:\s*transparent|background:\s*none/);
    expect(toggle!).toMatch(/font:\s*inherit/);
    expect(toggle!).toMatch(/color:\s*inherit/);
  });

  it("keeps the row's text left-aligned and the whole width tappable", () => {
    // A button centres its label and shrinks to it: the row would read as a centred fragment with
    // dead space either side of a target the finger expects to be the line.
    expect(toggle!).toMatch(/text-align:\s*left/);
    expect(toggle!).toMatch(/width:\s*100%/);
  });

  it("says it is a control, by cursor and by a marker that survives the notable row's own ink", () => {
    // #583 gives a notable row its own colour, so an affordance carried only by colour would
    // disappear on exactly the rows a player most wants to open.
    expect(toggle!).toMatch(/cursor:\s*pointer/);
    expect(rule(CSS, ".report-entry-toggle::before")).not.toBeNull();
    expect(rule(CSS, '.report-entry-toggle[aria-expanded="true"]::before')).not.toBeNull();
  });

  it("indents an opened story under its row, after .tick-story so the override actually wins", () => {
    // Same specificity as .tick-story, so source order is the whole mechanism: declared first, the
    // lead story's `margin` shorthand silently wins and the nested block loses its indent.
    const past = CSS.indexOf(".tick-story-past");
    const lead = CSS.indexOf(".tick-story {");
    expect(past).toBeGreaterThan(-1);
    expect(lead).toBeGreaterThan(-1);
    expect(past).toBeGreaterThan(lead);
    expect(rule(CSS, ".tick-story-past")!).toMatch(/margin:/);
  });
});

/**
 * The row's TAP target, which is not its visual height (issue #816, playtest #815 obs 2).
 *
 * The row measures 300x32 on a 390px phone against the 44px every other control in the app meets,
 * and rows sit 49px apart — so a near-miss lands in 17px of dead space and does nothing at all.
 * The obvious fix is the wrong one: 200 rows grown to 44px each is ~2,400px of extra scroll on
 * the one surface whose job is fast scanning, and it re-creates the wall of grey boxes the reset
 * above exists to prevent. The target has to grow where the finger is, not where the ink is.
 */
describe("the Log row is tappable where a finger lands (issue #816)", () => {
  /** Every `@media` block, as { condition, body }. */
  function mediaBlocks(css: string): { condition: string; body: string }[] {
    const blocks: { condition: string; body: string }[] = [];
    const re = /@media([^{]+)\{/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(css)) !== null) {
      let depth = 1;
      let i = re.lastIndex;
      while (i < css.length && depth > 0) {
        if (css[i] === "{") depth++;
        else if (css[i] === "}") depth--;
        i++;
      }
      blocks.push({ condition: m[1].trim(), body: css.slice(re.lastIndex, i - 1) });
    }
    return blocks;
  }

  const coarse = (): { condition: string; body: string } | undefined =>
    mediaBlocks(CSS).find((b) => /pointer:\s*coarse/.test(b.condition) && /\.report-entry-toggle/.test(b.body));

  it("grows the target to 44px on a touch pointer", () => {
    const block = coarse();
    expect(block, "no coarse-pointer rule touches the Log row").toBeDefined();
    // An overlay box, not a taller row: absolutely positioned so it takes no layout space, and
    // 44px is the floor the rest of the app holds.
    expect(block!.body).toMatch(/\.report-entry-toggle::after\s*\{[^}]*position:\s*absolute/);
    expect(block!.body).toMatch(/\.report-entry-toggle::after\s*\{[^}]*height:\s*44px/);
    // It has to be the row's own width and centred on it, or the target grows off one edge.
    expect(block!.body).toMatch(/\.report-entry-toggle::after\s*\{[^}]*left:\s*0/);
    expect(block!.body).toMatch(/\.report-entry-toggle::after\s*\{[^}]*right:\s*0/);
    // A positioned child needs a positioned parent, or the overlay is placed against the drawer.
    // It lives on the base rule, so this file keeps one rule per selector (see the comment there).
    expect(rule(CSS, ".report-entry-toggle")!).toMatch(/position:\s*relative/);
  });

  it("leaves the row's own size alone, so 200 of them scan exactly as before", () => {
    // The naive fix is a min-height on the row itself. On 200 rows that is ~2,400px of scroll
    // added to the surface this reset exists to keep terse.
    const block = coarse()!;
    const row = /\.report-entry-toggle\s*\{([^}]*)\}/.exec(block.body)?.[1] ?? "";
    expect(row).not.toMatch(/min-height|height:|line-height|font-size|padding-top|padding-bottom/);
  });

  it("keeps the marker: the overlay must not take ::before's place", () => {
    // ::before carries the ▸/▾ that says the row opens. An overlay written there instead would
    // silently drop it, and no behaviour test would see the difference.
    const block = coarse()!;
    expect(block.body).not.toMatch(/\.report-entry-toggle::before/);
    expect(CSS).toMatch(/\.report-entry-toggle::before\s*\{[^}]*content:\s*"▸/);
  });
});
