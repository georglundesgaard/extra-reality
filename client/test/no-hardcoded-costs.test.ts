import { describe, expect, it } from "vitest";

/**
 * The rates travel on the meta payload (#186) so the client never keeps a second copy of the
 * sim's tuning. A literal price anywhere in the order/cost code would defeat that: it would keep
 * working, agree with the server, and then quietly start lying the day either rate is retuned —
 * a failure mode with no symptom until a player is charged something other than what they were
 * shown.
 *
 * Deliberately a source-text check rather than a behavioural one: the defect it guards against is
 * a constant being introduced, and no amount of behaviour testing at today's tuning can see that.
 * Strengths (100 for a recruit, 50 for a garrison) are NOT prices and stay allowed — they are
 * what the actions do, not what they cost.
 *
 * A hardcoded price has two shapes, and the guard looks for each where it can actually occur
 * (#439):
 *
 * - **In code** — `strength * 8`, `const cost = 1000`. Any of the rates or their products,
 *   written as a numeric literal, is a second copy of the tuning.
 * - **In text** — `` `Recruit 100 for 1,000` ``. A price baked into a user-facing string lies to
 *   the player in exactly the way #186 exists to prevent, and the old matcher missed it entirely:
 *   it scanned the whole file as one blob, so `1,000` read as `1` and `000`.
 *
 * The two are not the same set, which is the narrowing this guard needed. In prose a *price* is
 * price-shaped — three or four digits, optionally comma-grouped — while a bare rate is just a
 * small number, and small numbers are ordinary English: `"New password (min 8 chars)"` in
 * panel.ts is not a garrison rate, and reading it as one is what kept the file that renders
 * prices outside the guard that exists for them.
 */
const SOURCES = import.meta.glob("../src/**/*.ts", { query: "?raw", import: "default", eager: true }) as Record<
  string,
  string
>;

/** The files that price, queue, or print the cost of an action. */
const GUARDED = [
  "/src/cost.ts",
  "/src/orders.ts",
  "/src/ui/orders.ts",
  "/src/ui/toolbar.ts",
  "/src/ui/panel.ts"
];

/** The shipped rates: cost per point of strength, recruit and garrison. */
const RATE_LITERALS = [10, 8];
/** The two prices those rates produce for the toolbar's own actions. */
const PRICE_LITERALS = [1000, 400];
const FORBIDDEN = [...RATE_LITERALS, ...PRICE_LITERALS];

/**
 * Splits `source` into the parts that are code and the parts that are text a player could read.
 *
 * Comments belong to neither: prose may legitimately quote "1,000" or name the rates while
 * explaining why they are not written down here. A template literal's `${…}` holes go back to
 * code, since `` `${strength * 8}` `` is a hardcoded rate however it is spelled.
 *
 * A small scanner rather than a regex: quotes nest inside template holes, and a regex that tried
 * to pair them would either drop those holes (missing a rate) or swallow the whole file.
 *
 * It does not know regex literals from division, which no guarded file currently contains — and
 * if one ever does, the mutation cases below run this scanner over each real file and assert it
 * still finds an injected price, so a mis-scan fails loudly instead of quietly guarding nothing.
 */
function splitCodeAndText(source: string): { code: string; text: string } {
  const code: string[] = [];
  const text: string[] = [];
  // Template-literal depths currently open below us, so `}` knows whether it closes a hole.
  const templates: number[] = [];
  let braces = 0;
  let i = 0;

  const skipQuoted = (quote: string): void => {
    i++; // opening quote
    while (i < source.length && source[i] !== quote) {
      if (source[i] === "\\") i++;
      else if (source[i] === "\n" && quote !== "`") break; // unterminated: bail rather than run on
      text.push(source[i]);
      i++;
    }
    i++; // closing quote
  };

  while (i < source.length) {
    const c = source[i];
    const next = source[i + 1];

    if (c === "/" && next === "*") {
      i = source.indexOf("*/", i + 2);
      i = i === -1 ? source.length : i + 2;
      continue;
    }
    if (c === "/" && next === "/") {
      while (i < source.length && source[i] !== "\n") i++;
      continue;
    }
    if (c === '"' || c === "'") {
      skipQuoted(c);
      code.push(" ");
      continue;
    }
    if (c === "`") {
      i++;
      while (i < source.length && source[i] !== "`") {
        if (source[i] === "\\") { i += 2; continue; }
        if (source[i] === "$" && source[i + 1] === "{") {
          // A hole: back to code until its matching brace.
          templates.push(braces);
          braces++;
          i += 2;
          const start = i;
          while (i < source.length && braces > templates[templates.length - 1]) {
            if (source[i] === "{") braces++;
            else if (source[i] === "}") braces--;
            i++;
          }
          code.push(" ", source.slice(start, Math.max(start, i - 1)), " ");
          templates.pop();
          continue;
        }
        text.push(source[i]);
        i++;
      }
      i++; // closing backtick
      code.push(" ");
      continue;
    }
    code.push(c);
    i++;
  }
  return { code: code.join(""), text: text.join("") };
}

/** Cost literals `source` names in its own code, or prints in its own text. */
function costLiteralsIn(source: string): number[] {
  const { code, text } = splitCodeAndText(source);

  const inCode = [...code.matchAll(/(?<![\w.])(\d[\d_]*)(?![\w.])/g)].map((m) => Number(m[1].replace(/_/g, "")));
  // In prose a price is price-shaped: the digits, however they are grouped. Rates are excluded
  // here on purpose — a small number in a sentence is a small number, not a garrison rate.
  const inText = [...text.matchAll(/(?<![\d,.])(\d{1,3}(?:,\d{3})+|\d+)(?![\d,.])/g)]
    .map((m) => Number(m[1].replace(/,/g, "")))
    .filter((n) => PRICE_LITERALS.includes(n));

  return FORBIDDEN.filter((n) => inCode.includes(n) || inText.includes(n));
}

describe("no hardcoded cost constants in the client's order code", () => {
  for (const guarded of GUARDED) {
    it(`${guarded} names no price of its own`, () => {
      const entry = Object.entries(SOURCES).find(([path]) => path.endsWith(guarded));
      // A rename that moves one of these files must fail loudly rather than silently guard nothing.
      expect(entry, `${guarded} not found — did it move?`).toBeDefined();

      const found = costLiteralsIn(entry![1]);
      expect(found, `${guarded} contains cost literal(s) ${found.join(", ")} — read them from meta`).toEqual([]);
    });
  }
});

/**
 * The guard checking itself. A source-text guard that stopped matching would keep every file
 * above green while protecting nothing, and narrowing its matcher (#439) is exactly the change
 * that could do that — so each rule it now applies is stated here against a fixture, and the
 * mutation cases prove it still fires on the real file that prompted the narrowing.
 */
describe("the guard's own matcher", () => {
  const real = (path: string): string => {
    const entry = Object.entries(SOURCES).find(([p]) => p.endsWith(path));
    expect(entry, `${path} not found — did it move?`).toBeDefined();
    return entry![1];
  };

  it("flags a rate written into code", () => {
    expect(costLiteralsIn("const cost = strength * 8;")).toEqual([8]);
    expect(costLiteralsIn("const cost = strength * 10;")).toEqual([10]);
  });

  it("flags a price written into code, separators or not", () => {
    expect(costLiteralsIn("const recruit = 1000;")).toEqual([1000]);
    expect(costLiteralsIn("const recruit = 1_000;")).toEqual([1000]);
    expect(costLiteralsIn("const garrison = 400;")).toEqual([400]);
  });

  it("flags a rate hidden in a template hole — a string is not a hiding place for code", () => {
    expect(costLiteralsIn("const line = `costs ${strength * 8} coins`;")).toEqual([8]);
  });

  it("flags a price printed at the player, including comma-grouped", () => {
    expect(costLiteralsIn('const row = "Recruit 100 for 1,000";')).toEqual([1000]);
    expect(costLiteralsIn("const row = `Garrison 50 for 400`;")).toEqual([400]);
  });

  it("ignores a small number in ordinary prose — the false positive that kept panel.ts out", () => {
    // The literal case from panel.ts's change-password field.
    expect(costLiteralsIn('input("pw-new", "New password (min 8 chars)", keep.next);')).toEqual([]);
    expect(costLiteralsIn('const label = "up to 10 per side";')).toEqual([]);
  });

  it("ignores prose in comments, which may name the rates while explaining their absence", () => {
    expect(costLiteralsIn("// the recruit rate is 10, so 100 strength costs 1,000")).toEqual([]);
    expect(costLiteralsIn("/* garrison: 8 per point, i.e. 400 */")).toEqual([]);
  });

  it("leaves strengths alone — they are what the actions do, not what they cost", () => {
    expect(costLiteralsIn("const RECRUIT_STRENGTH = 100;")).toEqual([]);
    expect(costLiteralsIn("const GARRISON_STRENGTH = 50;")).toEqual([]);
  });

  it("still fires on panel.ts itself once a price is hardcoded into it", () => {
    const source = real("/src/ui/panel.ts");
    expect(costLiteralsIn(source)).toEqual([]);

    // Mutation, against the real file: the two shapes #439 asks the guard to cover there.
    expect(costLiteralsIn(source.replace("cost: orderCost(", "cost: 1000 || orderCost("))).toEqual([1000]);
    expect(costLiteralsIn(source.replace("No ${noun} — ", "No ${noun} — 1,000 "))).toEqual([1000]);
  });

  it("still fires on every other guarded file once a price is hardcoded into it", () => {
    for (const guarded of GUARDED) {
      const mutated = `${real(guarded)}\nconst injected = 400;\n`;
      expect(costLiteralsIn(mutated), guarded).toEqual([400]);
    }
  });
});
