import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Whether the destination line can wrap is a STYLESHEET fact (issue #801, playtest #800 obs 1).
 *
 * `toolbar.test.ts` reads `textContent` and sees a line that fits perfectly at every width. On a
 * 390px phone the composed force-and-city line measured 394px from x=8 — 12px past the screen,
 * with the city's value on the cut-off end and no way to scroll to it. jsdom lays nothing out, so
 * the only thing a test can hold here is the rule itself, which is the same reasoning
 * toolbarHint.test.ts and toolbarAffordStyle.test.ts are built on.
 */
const CSS = readFileSync(fileURLToPath(new URL("../styles.css", import.meta.url)), "utf8");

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

/** The stylesheet with every `@media` block cut out — the rules that apply at any width. */
const outsideMedia = (): string => {
  let out = CSS;
  for (const block of mediaBlocks(CSS)) out = out.replace(block.body, "");
  return out;
};

describe("the plan toolbar's destination line fits the phone it is read on (issue #801)", () => {
  it("stays on one line by default, where the row has the width for it", () => {
    expect(outsideMedia()).toMatch(/\.plan-threat\s*\{[^}]*white-space:\s*nowrap/);
  });

  it("wraps on a phone instead of running off the screen", () => {
    // The compact rule has to do both: allow the break AND take a row of its own, or the line
    // wraps inside a flex item still sized by its siblings and gains nothing.
    const compact = mediaBlocks(CSS).filter((b) => /max-width:\s*899px/.test(b.condition));
    const wrapping = compact.find((b) => /\.plan-threat\s*\{[^}]*white-space:\s*normal/.test(b.body));

    expect(wrapping, "no compact rule lets .plan-threat wrap").toBeDefined();
    expect(wrapping!.body).toMatch(/\.plan-threat\s*\{[^}]*flex-basis:\s*100%/);
  });

  it("is bounded at the phone's own width, not the row's content", () => {
    // Belt and braces for the one-word case a wrap cannot help — a very long city name, or an
    // empire whose display name carries a disambiguating number (#662).
    const compact = mediaBlocks(CSS).filter((b) => /max-width:\s*899px/.test(b.condition));
    expect(compact.some((b) => /\.plan-threat\s*\{[^}]*overflow-wrap:\s*anywhere/.test(b.body))).toBe(true);
  });
});
