import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Which half of an unaffordable purchase button is on screen is a STYLESHEET fact (issue #716).
 *
 * The button carries both the strength and the reason in the DOM at every width; CSS decides which
 * shows, because the toolbar's width is fought over (#180, #195, #518) and "· need 1,000" only
 * fits where the strength gives up its place. jsdom applies no stylesheet, so `toolbar.test.ts`
 * reads both and cannot see either rule — which is exactly how the first cut of this change
 * shipped a bare "Recruit", naming nothing at all, in the two states that hide the price.
 *
 * Same reasoning as toolbarHint.test.ts: the defect is a RULE being present or absent.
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

/** True when `body` hides `.toolbar-price` and shows `.toolbar-strength` on an unaffordable button. */
const hidesPrice = (body: string): boolean => /\.toolbar-price\s*\{[^}]*display:\s*none/.test(body);
const showsStrength = (body: string): boolean =>
  /\.toolbar-btn\.unaffordable\s+\.toolbar-strength\s*\{[^}]*display:\s*inline/.test(body);

describe("an unaffordable purchase button always names something (issue #716)", () => {
  /** The stylesheet with every `@media` block cut out — the rules that apply at any width. */
  const outsideMedia = (): string => {
    let out = CSS;
    for (const block of mediaBlocks(CSS)) out = out.replace(block.body, "");
    return out;
  };

  it("hides the strength by default, so the reason has room", () => {
    // Outside any media block — "by default" means at every width, not merely before the first
    // @media in the file, which is where a first cut of this test looked and found nothing.
    expect(outsideMedia()).toMatch(/\.toolbar-btn\.unaffordable\s+\.toolbar-strength\s*\{[^}]*display:\s*none/);
  });

  it("puts the strength back in EVERY state that hides the price", () => {
    // The regression the re-review caught: with both hidden the button read a bare "Recruit". Any
    // future rule that hides the price has to bring the strength back with it, and this is what
    // says so — it checks the pairing rather than naming today's two blocks.
    const hiding = mediaBlocks(CSS).filter((b) => hidesPrice(b.body));
    expect(hiding.length, "no media rule hides .toolbar-price any more — has it moved?").toBeGreaterThan(0);
    for (const block of hiding) {
      expect(showsStrength(block.body), `@media ${block.condition} hides the price without restoring the strength`).toBe(true);
    }
  });

  it("covers both the narrow-desktop band and planning mode", () => {
    // Named explicitly because they are the two the frames were shot at, and because planning mode
    // applies at EVERY desktop width — the case the first round of frames missed entirely.
    const hiding = mediaBlocks(CSS).filter((b) => hidesPrice(b.body));
    expect(hiding.some((b) => /max-width:\s*1249px/.test(b.condition))).toBe(true);
    expect(hiding.some((b) => /toolbar-planning/.test(b.body))).toBe(true);
  });

  it("covers the band a third spend action costs the row (issue #709)", () => {
    // Reinforce joins Recruit and Garrison on the bar whenever an army stands selected at the
    // capital, and measured at 1280px that wraps the desktop row #180 unwrapped. Same answer as
    // the other two blocks — prices give way, strength comes back — and named here so a future
    // edit cannot quietly drop it and leave the row wrapping again.
    const hiding = mediaBlocks(CSS).filter((b) => hidesPrice(b.body));
    const band = hiding.find((b) => /toolbar-reinforcing/.test(b.body));

    expect(band, "no rule drops the prices while the reinforce control is on the bar").toBeDefined();
    expect(band!.condition).toMatch(/min-width:\s*900px/);
    expect(showsStrength(band!.body)).toBe(true);
  });

  it("makes an unaffordable phone button pay for its reason out of its own padding (issue #891)", () => {
    // Measured at 390x844 (playtest #889 obs 1): the two purchase buttons come to 343.8px when the
    // treasury covers them and 369.0px when it does not, against 374px of usable row — so a broke
    // seat spent a whole extra toolbar row, 110px of bar becoming 160px, on buttons it cannot even
    // press. The word takes the separator's place in toolbar.ts, which is most of it; the rest
    // comes out of the button's own horizontal padding, which is the lever #195 already used to
    // fit this same row on this same phone. Never out of the map.
    //
    // The rule has to be narrower than the compact default or it buys nothing, so this compares
    // the two numbers rather than naming today's value.
    const paddingX = (selector: string): number => {
      const re = new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{([^}]*)\\}`);
      const body = re.exec(CSS)?.[1];
      expect(body, `no rule for ${selector}`).toBeDefined();
      // Both sides, or the shorthand that sets both — a rule that trims only one edge would leave
      // half the pixels on the table and read as lopsided on the button.
      const left = /padding-left:\s*([\d.]+)rem/.exec(body!);
      const right = /padding-right:\s*([\d.]+)rem/.exec(body!);
      if (left !== null || right !== null) {
        expect(left, `${selector} sets padding-right without padding-left`).not.toBeNull();
        expect(right, `${selector} sets padding-left without padding-right`).not.toBeNull();
        expect(Number(left![1]), `${selector} pads its two sides differently`).toBe(Number(right![1]));
        return Number(left![1]);
      }
      const short = /padding:\s*[\d.]+rem\s+([\d.]+)rem/.exec(body!);
      expect(short, `${selector} sets no horizontal padding in rem`).not.toBeNull();
      return Number(short![1]);
    };

    expect(paddingX(".toolbar.toolbar-compact .toolbar-btn.unaffordable")).toBeLessThan(
      paddingX(".toolbar.toolbar-compact .toolbar-btn")
    );
  });

  it("leaves a fallen empire's button alone — it is disabled, not unaffordable", () => {
    // A fallen empire's button is blocked (#1008), never unaffordable, so the rule must key on
    // `.unaffordable` and never on `:disabled`, which both states share.
    expect(CSS).not.toMatch(/\.toolbar-btn:disabled\s+\.toolbar-strength/);
  });
});

/**
 * A refusal that is not about money must survive the price-hiding rules (issue #827 re-review).
 *
 * #827's whole point is that Reinforce answered "why can't I do this" by not existing. The first
 * cut wrote the reason into `.toolbar-price` — and three rules above hide that span: the
 * 900-1249px band, planning mode at every desktop width, and (since this change) the
 * `toolbar-reinforcing` band, which is now on whenever the button is SHOWN. So between 900 and
 * 1319px a blocked button read a bare "Reinforce 50" and the reason existed only in the
 * `aria-label`: the same defect one step along, at the widths the game is reviewed at.
 *
 * jsdom applies no stylesheet, so toolbar.test.ts reads the text and cannot see this. The rule is
 * the defect, so the rule is the test.
 */
describe("the blocked reason is not a price (issue #827)", () => {
  it("lives in its own span, which no price-hiding rule can reach", () => {
    for (const block of mediaBlocks(CSS).filter((b) => hidesPrice(b.body))) {
      expect(
        /\.toolbar-reason\s*\{[^}]*display:\s*none/.test(block.body),
        `a rule for "${block.condition}" hides the blocked reason along with the prices`
      ).toBe(false);
    }
  });

  it("is never hidden on a desktop width, where the row has the budget for it", () => {
    // Not only inside @media: a top-level `display: none` would be just as invisible. The phone is
    // the single exception and it is scoped to `max-width: 899px` below — everywhere else the
    // words stay on the button, which is where #827 put them.
    const desktopReachable = CSS.split("@media")
      .filter((chunk, i) => i === 0 || !/^[^{]*max-width:\s*899px/.test(chunk))
      .join("\n");
    expect(desktopReachable).not.toMatch(/\.toolbar-reason[^{}]*\{[^}]*display:\s*none/);
  });

  it("gives way on a phone WITH the whole label, and only there (Georg's #830 ruling)", () => {
    // Measured at 390x844: the bar has 374px of usable row, and Garrison + Recruit + a bare
    // Reinforce is 400px — so the words cannot ride on the button without costing a third row,
    // which is the row #518 bought back. The phone hides the label and floats the sentence above
    // the bar instead; `.reinforce-hint` is what carries it, and toolbar.test.ts pins the text.
    const phone = mediaBlocks(CSS).filter((b) => /max-width:\s*899px/.test(b.condition));
    expect(phone.length, "no phone-scoped block in the stylesheet").toBeGreaterThan(0);
    const hidesLabel = phone.some((b) =>
      /\.toolbar-btn\.blocked\s+\.toolbar-label\s*\{[^}]*display:\s*none/.test(b.body)
    );
    expect(hidesLabel, "no phone rule hides a blocked button's label").toBe(true);
    // And the sentence that replaces it exists and is anchored to the bar, not to the viewport
    // bottom — #213's rule, since the bar's height changes with the mode.
    expect(CSS).toMatch(/\.reinforce-hint\s*\{[^}]*bottom:\s*100%/);
  });

  it("is styled at all, so it reads as the button's own text", () => {
    expect(CSS, ".toolbar-reason has no rule of its own").toMatch(/\.toolbar-reason\s*\{/);
  });
});
