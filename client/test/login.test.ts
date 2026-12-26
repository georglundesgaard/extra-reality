// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { renderLoginForm, setLoginVersion } from "../src/ui/login";

describe("login-form touch targets (issue #602)", () => {
  // Same shape as ui.test.ts's #494/#566 blocks: jsdom does no layout, so the defect is the RULE
  // being present or absent — read against the DOM renderLoginForm actually builds, so a markup
  // or class rename fails here rather than silently passing.
  const CSS = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../styles.css"), "utf8");

  const ruleFor = (selector: string): string | null => {
    const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const m = new RegExp(`(^|[},;\\s])${esc}\\s*\\{([^}]*)\\}`).exec(CSS);
    return m ? m[2] : null;
  };

  const render = (): HTMLElement => {
    const host = document.createElement("div");
    renderLoginForm(host, () => {});
    return host;
  };

  // The first three controls any new player touches, and the last ones still under the floor
  // every other control in the app holds: 272x36, 272x36 and 272x34 at 390x844 (playtest #600).
  it("the username input, password input and Log in button share one 44px rule", () => {
    const host = render();

    const username = host.querySelector<HTMLInputElement>('.login-form input[name="username"]');
    const password = host.querySelector<HTMLInputElement>('.login-form input[name="password"]');
    const submit = host.querySelector<HTMLButtonElement>('.login-form button[type="submit"]');
    expect(username, "the username input should render").not.toBeNull();
    expect(password, "the password input should render").not.toBeNull();
    expect(submit, "the Log in button should render").not.toBeNull();
    expect(submit!.textContent).toBe("Log in");

    const rule = ruleFor(".login-form input,\n.login-form button");
    expect(rule, ".login-form input, .login-form button should still be the rule that sizes them").not.toBeNull();
    expect(rule!).toMatch(/min-height:\s*44px/);
  });

  // The button carries `border: none` where the inputs carry a 1px border, which is exactly why
  // the two measured differently (34 vs 36). border-box makes 44px the outer height for both, so
  // no separate rule is needed — but if the button ever grows its own sizing block, it has to
  // keep the floor.
  it("no later rule takes the button back under the floor", () => {
    const buttonRule = ruleFor(".login-form button");
    if (buttonRule !== null) expect(buttonRule).not.toMatch(/height:\s*(?:[0-3]?\d)px/);
  });

  it("still submits the typed credentials", () => {
    const host = document.createElement("div");
    const seen: { user: string; pass: string }[] = [];
    renderLoginForm(host, (user, pass) => seen.push({ user, pass }));

    (host.querySelector('input[name="username"]') as HTMLInputElement).value = "georg";
    (host.querySelector('input[name="password"]') as HTMLInputElement).value = "hunter22";
    host.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true, bubbles: true }));

    expect(seen).toEqual([{ user: "georg", pass: "hunter22" }]);
  });
});

/**
 * #636: the login card's credits line is one of the two quiet surfaces that name the running
 * version. It is set AFTER render — the login screen has no session, so the build comes from the
 * unauthenticated /healthz, and re-rendering the form to show it would throw away typed input.
 */
describe("the login card names the running version (issue #636)", () => {
  const render = (): HTMLElement => {
    const host = document.createElement("div");
    renderLoginForm(host, () => {});
    return host;
  };

  it("appends the version to the credits line without disturbing the credits", () => {
    const host = render();
    setLoginVersion(host, "prod-2026-09-08");

    const credits = host.querySelector(".login-credits")!;
    expect(credits.textContent).toContain("prod-2026-09-08");
    expect(credits.textContent).toContain("game-icons.net");
    expect(credits.querySelector("a")).not.toBeNull();
  });

  it("says nothing at all before the version arrives, or when there is none", () => {
    // The credits line has a job of its own; a separator hanging off it with nothing after it is
    // worse than silence.
    const host = render();
    expect(host.querySelector(".login-credits")!.textContent).not.toContain("·");
    setLoginVersion(host, "");
    expect(host.querySelector(".login-credits")!.textContent).not.toContain("·");
  });

  it("replaces an earlier version rather than stacking them", () => {
    const host = render();
    setLoginVersion(host, "6728898");
    setLoginVersion(host, "prod-2026-09-08");
    expect(host.querySelector(".login-credits")!.textContent).toContain("prod-2026-09-08");
    expect(host.querySelector(".login-credits")!.textContent).not.toContain("6728898");
  });

  it("is a no-op on a host that never rendered the form", () => {
    expect(() => setLoginVersion(document.createElement("div"), "prod-2026-09-08")).not.toThrow();
  });

  it("keeps the credits line's faint styling — an operator fact, quietly placed", () => {
    expect(ruleForCss(".login-version")).toMatch(/color:\s*#888/);
  });
});

/** The stylesheet rule for `selector`, read from disk — jsdom applies no stylesheet. */
function ruleForCss(selector: string): string {
  const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../styles.css"), "utf8");
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = new RegExp(`(^|[},;\\s])${esc}\\s*[^{]*\\{([^}]*)\\}`).exec(css);
  return m ? m[2] : "";
}

// #636 §3b: the login card keeps its version as plain text — it is the one surface the design
// system holds to a single action, and there is no drawer to open before login anyway.
describe("the login card's version is not a control (issue #636 §3b)", () => {
  it("renders no button and no handler around the version", () => {
    const host = document.createElement("div");
    renderLoginForm(host, () => {});
    setLoginVersion(host, "prod-2026-09-08");

    expect(host.querySelector("button.login-version")).toBeNull();
    expect(host.querySelectorAll("button")).toHaveLength(1); // the submit, and only the submit
    expect(host.querySelector(".login-version")!.tagName).toBe("SPAN");
  });
});

/**
 * The one screen every player must get past, and the only major surface in the client with no
 * announcement story (issue #812, playtest #811 obs 1).
 *
 * The field names lived in `placeholder` alone — which disappears the moment you type and was
 * never a label — and a failed login wrote red text into a paragraph no screen reader was told
 * about. `main.ts`'s keyboard cursor has had a live region since #613 "for a player who cannot
 * see the highlight"; this brings the front door into the same discipline.
 */
describe("the login form announces itself (issue #812)", () => {
  const render = (): HTMLElement => {
    const host = document.createElement("div");
    renderLoginForm(host, () => {});
    return host;
  };

  /** The accessible name of `input`, by the rules a screen reader applies, in order. */
  function accessibleName(host: HTMLElement, input: HTMLInputElement): string {
    const aria = input.getAttribute("aria-label");
    if (aria !== null && aria !== "") return aria;
    const by = input.getAttribute("aria-labelledby");
    if (by !== null) return by.split(/\s+/).map((id) => host.querySelector(`#${id}`)?.textContent ?? "").join(" ").trim();
    if (input.id !== "") {
      const label = host.querySelector<HTMLLabelElement>(`label[for="${input.id}"]`);
      if (label !== null) return (label.textContent ?? "").trim();
    }
    const wrapping = input.closest("label");
    return wrapping === null ? "" : (wrapping.textContent ?? "").trim();
  }

  it("gives both fields a name that survives typing", () => {
    // A placeholder is not a label: it is gone by the time a reader could ask what this field is,
    // and several readers never announce it at all.
    const host = render();
    const username = host.querySelector<HTMLInputElement>('input[name="username"]')!;
    const password = host.querySelector<HTMLInputElement>('input[name="password"]')!;

    expect(accessibleName(host, username)).toBe("Username");
    expect(accessibleName(host, password)).toBe("Password");
  });

  it("announces a failure the moment it is written", () => {
    // role="alert" is an assertive live region: the text is read when it appears, without moving
    // focus away from the field the player is about to correct.
    const host = render();
    const error = host.querySelector<HTMLElement>(".login-error")!;

    expect(error.getAttribute("role")).toBe("alert");
  });

  it("keeps the region in the DOM while it is empty, so writing into it is what speaks", () => {
    // A live region added at the same moment as its text is a race: several readers announce
    // nothing when the container itself is new. The paragraph is always there and always empty
    // until something goes wrong.
    const host = render();
    const error = host.querySelector<HTMLElement>(".login-error")!;

    expect(error.textContent).toBe("");
    expect(error.hidden).toBe(false);
  });
});
