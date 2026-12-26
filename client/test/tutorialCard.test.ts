// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import type { TutorialState } from "../src/tutorial";
import { renderTutorialCard } from "../src/ui/tutorialCard";

const NEXT_TICK_AT = "2026-08-18T21:00:00Z";

describe("renderTutorialCard", () => {
  it("renders the step 4 text with tickMinutes interpolated", () => {
    const el = document.createElement("div");
    const state: TutorialState = { step: 3, visible: true, tickSeen: false, dismissedAt: null };

    renderTutorialCard(el, state, { tickMinutes: 45, nextTickAt: NEXT_TICK_AT }, () => {});

    expect(el.textContent).toContain(
      "The world moves every 45 minutes — your color follows your army like a blanket. Come back after the next tick."
    );
  });

  it("says 'every 1 minute' at a one-minute cadence, as the Legend does (issue #713)", () => {
    // tutorialCard's own comment says the two surfaces "must state it the same way, or a player
    // who reads both learns two games" — and only the Legend had the singular branch, so at
    // tickMinutes 1 the tutorial read "every 1 minutes". Unreachable at either live cadence
    // (dev 5, production 180), which is exactly why it survived: no frame ever showed it.
    const el = document.createElement("div");
    const state: TutorialState = { step: 3, visible: true, tickSeen: false, dismissedAt: null };

    renderTutorialCard(el, state, { tickMinutes: 1, nextTickAt: NEXT_TICK_AT }, () => {});

    expect(el.textContent).toContain("The world moves every 1 minute — your color follows");
    expect(el.textContent).not.toContain("every 1 minutes");
  });

  it("says it the same way in the forceless variant (issue #713)", () => {
    // The same sentence, the other half of the branch #427 drew: a player with no armies reads
    // this one, and it must not disagree with the one beside it.
    const el = document.createElement("div");
    const state: TutorialState = { step: 3, visible: true, tickSeen: false, dismissedAt: null };

    renderTutorialCard(el, state, { tickMinutes: 1, nextTickAt: NEXT_TICK_AT, hasArmies: false }, () => {});

    expect(el.textContent).toContain("The world moves every 1 minute — you have no armies");
    expect(el.textContent).not.toContain("every 1 minutes");
  });

  it("keeps the plural everywhere above one (issue #713)", () => {
    const el = document.createElement("div");
    const state: TutorialState = { step: 3, visible: true, tickSeen: false, dismissedAt: null };

    renderTutorialCard(el, state, { tickMinutes: 2, nextTickAt: NEXT_TICK_AT }, () => {});

    expect(el.textContent).toContain("The world moves every 2 minutes");
  });

  it("renders a live 'Next tick: …' line only on the final step", () => {
    const el = document.createElement("div");
    const texts = { tickMinutes: 180, nextTickAt: "2026-08-18T22:30:00Z" };
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-18T21:00:00Z"));

    renderTutorialCard(el, { step: 2, visible: true, tickSeen: false, dismissedAt: null }, texts, () => {});
    expect(el.querySelector(".tutorial-countdown")).toBeNull();

    renderTutorialCard(el, { step: 3, visible: true, tickSeen: false, dismissedAt: null }, texts, () => {});
    const countdown = el.querySelector(".tutorial-countdown");
    expect(countdown).not.toBeNull();
    expect(countdown!.textContent).toBe("Next tick: 1h 30m");

    vi.useRealTimers();
  });

  it("renders 4 progress dots with the current step's dot marked (issue #860)", () => {
    const el = document.createElement("div");
    const state: TutorialState = { step: 2, visible: true, tickSeen: false, dismissedAt: null };

    renderTutorialCard(el, state, { tickMinutes: 180, nextTickAt: NEXT_TICK_AT }, () => {});

    const dots = el.querySelectorAll(".tutorial-dot");
    expect(dots.length).toBe(4);
    const activeDots = el.querySelectorAll(".tutorial-dot.active");
    expect(activeDots.length).toBe(1);
    expect(dots[2].classList.contains("active")).toBe(true);
  });

  it("the dots announce progress to assistive tech instead of reading as empty spans", () => {
    const el = document.createElement("div");
    const state: TutorialState = { step: 2, visible: true, tickSeen: false, dismissedAt: null };

    renderTutorialCard(el, state, { tickMinutes: 180, nextTickAt: NEXT_TICK_AT }, () => {});

    const dots = el.querySelector(".tutorial-dots");
    expect(dots).not.toBeNull();
    expect(dots!.getAttribute("role")).toBe("img");
    expect(dots!.getAttribute("aria-label")).toBe("Step 3 of 4");
  });

  it("the ✕ button calls the dismiss callback", () => {
    const el = document.createElement("div");
    const state: TutorialState = { step: 0, visible: true, tickSeen: false, dismissedAt: null };
    const onDismiss = vi.fn();

    renderTutorialCard(el, state, { tickMinutes: 180, nextTickAt: NEXT_TICK_AT }, onDismiss);

    const closeBtn = el.querySelector<HTMLButtonElement>(".tutorial-close")!;
    expect(closeBtn).not.toBeNull();
    closeBtn.click();

    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("renders nothing when the state is not visible", () => {
    const el = document.createElement("div");
    const state: TutorialState = { step: 4, visible: false, tickSeen: false, dismissedAt: null };

    renderTutorialCard(el, state, { tickMinutes: 180, nextTickAt: NEXT_TICK_AT }, () => {});

    expect(el.querySelector(".tutorial-card")).toBeNull();
  });

  it("renders the correct text for each of the three cards before the last (issue #860)", () => {
    const el = document.createElement("div");
    const texts = { tickMinutes: 180, nextTickAt: NEXT_TICK_AT };

    // One opening card where there were two. The old card 1 — "Select your army — the round
    // marker with your color" — was unreachable for anyone who did not press Home first (its
    // trigger was the selection it asked for), so what it taught moves into the card that IS
    // read, and the ask goes with it.
    renderTutorialCard(el, { step: 0, visible: true, tickSeen: false, dismissedAt: null }, texts, () => {});
    expect(el.textContent).toContain(
      "This colored area is your empire. The round marker in your color is your army — select it."
    );

    renderTutorialCard(el, { step: 1, visible: true, tickSeen: false, dismissedAt: null }, texts, () => {});
    expect(el.textContent).toContain("Choose where it should march. Anywhere on land.");

    renderTutorialCard(el, { step: 2, visible: true, tickSeen: false, dismissedAt: null }, texts, () => {});
    expect(el.textContent).toContain("Confirm sends the order.");
  });

  it("says what the two old cards said between them, and asks for the selection (issue #860)", () => {
    // Both halves have to survive the merge: the colour that means "yours" (card 0's whole job)
    // and what an army looks like plus what to do with it (card 1's, never shown).
    const el = document.createElement("div");
    renderTutorialCard(el, { step: 0, visible: true, tickSeen: false, dismissedAt: null }, { tickMinutes: 180, nextTickAt: NEXT_TICK_AT }, () => {});
    const text = el.querySelector(".tutorial-text")!.textContent!;
    expect(text).toContain("your empire");
    expect(text).toContain("round marker");
    expect(text).toContain("select it");
    // Input-neutral (#433): no "tap", no "click" — the same card is read on both.
    expect(text).not.toMatch(/\btap\b|\bclick\b/i);
  });

  it("the terminal step tells a forceless empire the truth instead of promising an army", () => {
    const el = document.createElement("div");

    renderTutorialCard(
      el,
      { step: 3, visible: true, tickSeen: false, dismissedAt: null },
      { tickMinutes: 45, nextTickAt: NEXT_TICK_AT, hasArmies: false },
      () => {}
    );

    expect(el.textContent).toContain(
      "The world moves every 45 minutes — you have no armies on the map right now. Come back after the next tick."
    );
    expect(el.textContent).not.toContain("follows your army");
  });

  it("an empire that has armies keeps the original terminal text", () => {
    const el = document.createElement("div");

    renderTutorialCard(
      el,
      { step: 3, visible: true, tickSeen: false, dismissedAt: null },
      { tickMinutes: 45, nextTickAt: NEXT_TICK_AT, hasArmies: true },
      () => {}
    );

    expect(el.textContent).toContain(
      "The world moves every 45 minutes — your color follows your army like a blanket. Come back after the next tick."
    );
  });
});

describe("the tutorial's last card states the objective (issue #432)", () => {
  // Playtest #424 obs 4, restated by #471: the UI teaches every mechanic and never the point. A
  // fresh player learns to move an army and still does not know whether more land is the goal,
  // whether the game ends, or what happens if their capital falls — three facts the founding
  // spec's "Winning" paragraph settled on day one. This states the existing rule; it invents
  // none.
  const render = (hasArmies: boolean): HTMLElement => {
    const el = document.createElement("div");
    renderTutorialCard(
      el,
      { step: 3, visible: true, tickSeen: false, dismissedAt: null },
      { tickMinutes: 45, nextTickAt: NEXT_TICK_AT, hasArmies },
      () => {}
    );
    return el;
  };

  it("names the objective first, in both variants — it is the last thing a new player reads", () => {
    for (const hasArmies of [true, false]) {
      const text = (render(hasArmies).querySelector(".tutorial-text")?.textContent ?? "").trim();
      expect(text.startsWith("Hold more land than your rivals, and the cities you find — there is no finish line."), text).toBe(true);
    }
  });

  it("keeps each variant's existing sentence verbatim behind it", () => {
    expect(render(true).textContent).toContain(
      "The world moves every 45 minutes — your color follows your army like a blanket. Come back after the next tick."
    );
    expect(render(false).textContent).toContain(
      "The world moves every 45 minutes — you have no armies on the map right now. Come back after the next tick."
    );
  });

  it("promises nothing the ruling defers — no win, no victory, no seasons", () => {
    for (const hasArmies of [true, false]) {
      expect(render(hasArmies).textContent ?? "").not.toMatch(/\b(win|victory|season)/i);
    }
  });
});

describe("the tutorial card gives its text the phone's width (issue #589)", () => {
  // Playtest #588 obs 1, measured at 390x844: the card's own furniture — five step dots and the
  // ✕ — sit BESIDE the prose and take 103 of the card's 262px, leaving 112px for the only text
  // that explains the game. The last card, the one that teaches the tick, came out 12 lines and
  // 233px tall on an 844px screen.
  //
  // jsdom does no layout, so this asserts the RULE, the way toolbarHint.test.ts does for a
  // clipping it cannot measure. The browser numbers live in the PR's screenshot pass.
  const CSS = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../styles.css"), "utf8");

  /** Every `@media` block whose condition is a compact (max-width) one, as raw bodies. */
  const compactBlocks = (): string[] => {
    const out: string[] = [];
    const re = /@media([^{]+)\{/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(CSS)) !== null) {
      let depth = 1;
      let i = re.lastIndex;
      while (i < CSS.length && depth > 0) {
        if (CSS[i] === "{") depth++;
        else if (CSS[i] === "}") depth--;
        i++;
      }
      const body = CSS.slice(re.lastIndex, i - 1);
      const max = /max-width:\s*(\d+)px/.exec(m[1]);
      if (max !== null && Number(max[1]) < 900) out.push(body);
    }
    return out;
  };

  /** The body of a rule for `selector` inside `block`, or null. */
  const ruleFor = (block: string, selector: string): string | null => {
    const m = new RegExp(`(^|[},;\\s])\\${selector}\\s*\\{([^}]*)\\}`).exec(block);
    return m ? m[2] : null;
  };

  it("has a compact block at all — a rename or restructure must fail loudly", () => {
    expect(compactBlocks().length).toBeGreaterThan(0);
  });

  it("drops the step dots onto their own row, returning their column to the text", () => {
    const dots = compactBlocks().map((b) => ruleFor(b, ".tutorial-dots")).find((r) => r !== null);
    expect(dots, "no compact .tutorial-dots rule").not.toBeNull();
    // A full-width basis is what puts them below rather than beside; the card must be allowed to
    // wrap for that to mean anything.
    expect(dots!).toMatch(/flex-basis:\s*100%/);

    const card = compactBlocks().map((b) => ruleFor(b, ".tutorial-card")).find((r) => r !== null);
    expect(card, "no compact .tutorial-card rule").not.toBeNull();
    expect(card!).toMatch(/flex-wrap:\s*wrap/);
  });

  it("keeps the dots after the text in reading order, not floating above it", () => {
    const dots = compactBlocks().map((b) => ruleFor(b, ".tutorial-dots")).find((r) => r !== null);
    const body = compactBlocks().map((b) => ruleFor(b, ".tutorial-body")).find((r) => r !== null);
    expect(dots!).toMatch(/order:\s*(\d+)/);
    expect(body, "no compact .tutorial-body rule").not.toBeNull();
    const dotsOrder = Number(/order:\s*(\d+)/.exec(dots!)![1]);
    const bodyOrder = Number(/order:\s*(\d+)/.exec(body!)![1]);
    expect(dotsOrder).toBeGreaterThan(bodyOrder);
  });

  it("leaves the ✕ at its 44px touch target — #495's minimum is not the thing being reclaimed", () => {
    // The BASE rule, with every @media block stripped: the compact block also names
    // .tutorial-close (for its order), and matching that one would pass while saying nothing.
    let base = CSS;
    for (;;) {
      const m = /@media[^{]+\{/.exec(base);
      if (m === null) break;
      let depth = 1;
      let i = m.index + m[0].length;
      while (i < base.length && depth > 0) {
        if (base[i] === "{") depth++;
        else if (base[i] === "}") depth--;
        i++;
      }
      base = base.slice(0, m.index) + base.slice(i);
    }
    const close = /(^|[},;\s])\.tutorial-close\s*\{([^}]*)\}/.exec(base);
    expect(close, "no base .tutorial-close rule").not.toBeNull();
    expect(close![2]).toMatch(/min-width:\s*44px/);
    expect(close![2]).toMatch(/min-height:\s*44px/);
  });
});

describe("the terminal card after the tick it pointed at (issue #594)", () => {
  const FINAL_BEFORE: TutorialState = { step: 3, visible: true, tickSeen: false, dismissedAt: null };
  const FINAL_AFTER: TutorialState = { step: 3, visible: true, tickSeen: true, dismissedAt: null };
  const render = (state: TutorialState, hasArmies = true): HTMLElement => {
    const el = document.createElement("div");
    renderTutorialCard(el, state, { tickMinutes: 45, nextTickAt: NEXT_TICK_AT, hasArmies }, () => {});
    return el;
  };

  // The defect exactly as sampled: /world/meta went 3099 -> 3100, the Log gained its row, and the
  // card was byte-identical across the boundary with only "Next tick: …" reset — from the card
  // alone the honest reading is that the thing you were told to wait for has not happened.
  it("does not read byte-identical across the tick", () => {
    const before = render(FINAL_BEFORE).querySelector(".tutorial-text")?.textContent ?? "";
    const after = render(FINAL_AFTER).querySelector(".tutorial-text")?.textContent ?? "";

    expect(before).not.toBe("");
    expect(after).not.toBe(before);
  });

  it("stops telling the player to wait for a tick that already landed", () => {
    const after = render(FINAL_AFTER).textContent ?? "";

    expect(after).not.toContain("Come back after the next tick");
    expect(after).toContain("That was a tick");
  });

  // #476: the tutorial never mentions the Log, the one surface that keeps the ticks it is talking
  // about. The acknowledgment is where that pointer costs nothing.
  it("points at the Log, which the tutorial otherwise never names", () => {
    for (const hasArmies of [true, false]) {
      expect(render(FINAL_AFTER, hasArmies).textContent ?? "").toContain("Log");
    }
  });

  // A forceless empire has no color following an army, so the with-armies sentence would be a
  // plain untruth for them — the same distinction #427 drew for the pre-tick text.
  it("keeps the forceless variant honest — no color spread they did not get", () => {
    const text = render(FINAL_AFTER, false).textContent ?? "";

    expect(text).not.toContain("your color spread");
    expect(text).toContain("the world moved");
  });

  it("still states the objective, in both variants", () => {
    for (const hasArmies of [true, false]) {
      const text = (render(FINAL_AFTER, hasArmies).querySelector(".tutorial-text")?.textContent ?? "").trim();
      expect(text.startsWith("Hold more land than your rivals, and the cities you find — there is no finish line."), text).toBe(true);
    }
  });

  // The countdown line stays: with the text no longer pointing at it as a completion condition it
  // is just the clock, and the card is where a step-4 player is already reading it.
  it("keeps the live countdown line", () => {
    expect(render(FINAL_AFTER).querySelector(".tutorial-countdown")).not.toBeNull();
  });
});

/** Round 7: the tutorial's closing objective names the cities too — one clause, two surfaces. */
describe("the tutorial's objective names the cities (round 7)", () => {
  it("reads the same clause the Legend does", () => {
    const el = document.createElement("div");
    renderTutorialCard(el, { step: 3, visible: true, tickSeen: true, dismissedAt: null }, { tickMinutes: 180, nextTickAt: NEXT_TICK_AT }, () => {});
    const text = (el.textContent ?? "").replace(/\s+/g, " ");

    expect(text).toContain("more land than your rivals, and the cities you find");
    expect(text).not.toMatch(/\bvictory\b|\bwin\b|\bseason\b/i);
  });
});
