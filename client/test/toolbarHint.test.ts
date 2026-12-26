import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * The move hint is the only how-to-play text permanently on screen, and at 1280x800 it rendered
 * as "Move: tap an…" — `clientWidth` 108 against `scrollWidth` 271, the only truncated element in
 * the whole chrome (#429). The half that survived taught nothing; the half that was cut was the
 * instruction.
 *
 * Clipping is a layout fact, and jsdom does no layout, so this asserts the stylesheet rule that
 * makes clipping impossible instead — the same reasoning no-hardcoded-costs.test.ts uses: the
 * defect is a RULE being present or absent, and no amount of behaviour testing at today's widths
 * can see that. The rule: on desktop the hint owns its own full-width row rather than competing
 * with the actions for the slack they leave, so its width is the bar (>= 900px) against a longest
 * string of 271px — it cannot be ellipsed at any desktop width, and there is no width band where
 * the instruction has to disappear to keep the actions on one row.
 *
 * Measured in the browser at the toolbar's own font, 1280x800:
 *   "Move: select an army, then a destination"  271px   (idle — the widest)
 *   "Garrison: choose one of your hexes"        227px
 *   "Your empire has fallen."                165px
 * and the slack the action row could ever spare: viewport - 1172 (108px at 1280, 268px at 1440).
 */
// Read the shipped file from disk. Vitest stubs CSS imports (`?raw`, `?inline` and `?url` all
// come back empty under the runner), which would make every assertion below vacuously pass — so
// the "has a desktop rule at all" case exists to catch exactly that, whatever the cause.
const CSS = readFileSync(fileURLToPath(new URL("../styles.css", import.meta.url)), "utf8");

/** The longest string the hint ever holds, in CSS px at the toolbar's font. */
const LONGEST_HINT_PX = 271;
/** Narrowest viewport the desktop rules apply to (styles.css's `min-width: 900px` block). */
const NARROWEST_DESKTOP_PX = 900;

/** Every `@media` block in the stylesheet, as { conditions, body }. */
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

/** The body of the `.toolbar-hint` rule inside `body`, or null when it declares none. */
function hintRule(body: string): string | null {
  const m = /(^|[},;\s])\.toolbar-hint\s*\{([^}]*)\}/.exec(body);
  return m ? m[2] : null;
}

const desktopBlocks = mediaBlocks(CSS).filter((b) => {
  const min = /min-width:\s*(\d+)px/.exec(b.condition);
  return min !== null && Number(min[1]) >= NARROWEST_DESKTOP_PX;
});

describe("the toolbar's move hint on desktop", () => {
  it("has a desktop rule at all (a rename or a restructure must fail loudly, not silently pass)", () => {
    expect(desktopBlocks.length).toBeGreaterThan(0);
    expect(desktopBlocks.some((b) => hintRule(b.body) !== null)).toBe(true);
  });

  it("owns a full-width row, so its width is the bar and never the actions' leftover slack", () => {
    for (const block of desktopBlocks) {
      const rule = hintRule(block.body);
      if (rule === null) continue;
      expect(rule, `@media ${block.condition}`).toMatch(/flex(-basis)?:[^;]*\b100%/);
    }
    // A full-width row at the narrowest desktop still clears the longest string with room over.
    expect(LONGEST_HINT_PX).toBeLessThan(NARROWEST_DESKTOP_PX);
  });

  it("is never hidden on desktop — the instruction does not buy the action row its space", () => {
    for (const block of desktopBlocks) {
      const rule = hintRule(block.body);
      if (rule === null) continue;
      expect(rule, `@media ${block.condition}`).not.toMatch(/display:\s*none/);
    }
  });
});
