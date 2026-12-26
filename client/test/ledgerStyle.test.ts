import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * That a losing ledger LOOKS different is a stylesheet fact (issue #861, playtest #856 obs 7).
 *
 * `ui.test.ts` can hold the class and the text, but jsdom applies no stylesheet, so a rule that
 * never landed would leave those tests green and the player still reading a red ledger in the
 * same calm grey as a healthy one. Same reasoning as planThreatStyle.test.ts.
 */
const CSS = readFileSync(fileURLToPath(new URL("../styles.css", import.meta.url)), "utf8");

describe("the ledger colours a loss (issue #861)", () => {
  it("gives .net-income-negative a colour of its own", () => {
    const rule = /\.net-income-negative\s*\{([^}]*)\}/.exec(CSS);

    expect(rule, "no .net-income-negative rule in styles.css").not.toBeNull();
    expect(rule![1]).toMatch(/color:\s*#f0b0b0/i);
  });

  it("keeps the shared rule's grey ahead of it, so the loss colour wins", () => {
    // Equal specificity: the later rule is the one that applies. If someone moves the shared
    // `.treasury, .net-income` block below this one, every ledger goes grey again in silence.
    expect(CSS.indexOf(".net-income-negative")).toBeGreaterThan(CSS.indexOf(".treasury,"));
  });
});
