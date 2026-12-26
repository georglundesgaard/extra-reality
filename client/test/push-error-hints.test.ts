import { describe, expect, it } from "vitest";
import { pushErrorHint } from "../src/push";

describe("pushErrorHint (issue #333)", () => {
  const BRAVE_HINT =
    "Your browser can't reach its push service. Brave: enable 'Use Google services for push " +
    "messaging' in Settings → Privacy. Otherwise try Firefox or Chrome.";
  const DENIED_HINT = "Notifications are blocked for this site — re-enable them in your browser's settings.";

  it("maps Chromium's 'push daemon' failure to the actionable service hint", () => {
    // Georg's first live use: server fully working, Brave's Google-services-for-push off by
    // default — the browser cannot reach ITS OWN push service and says so in plumbing.
    expect(pushErrorHint(new Error("Registration failed - no connection to push daemon"))).toBe(BRAVE_HINT);
  });

  it("maps 'push service error' the same way", () => {
    expect(pushErrorHint(new Error("Registration failed - push service error"))).toBe(BRAVE_HINT);
  });

  it("maps the denied sentinel and NotAllowedError to the existing denied hint", () => {
    expect(pushErrorHint(new Error("denied"))).toBe(DENIED_HINT);
    const notAllowed = new Error("User denied permission to use the Push API");
    notAllowed.name = "NotAllowedError";
    expect(pushErrorHint(notAllowed)).toBe(DENIED_HINT);
  });

  it("names the block in the player's words when the browser says 'permission denied' (issue #720)", () => {
    // What playtest #718 obs 2 actually saw in the Empire tab: "Registration failed - permission
    // denied". The sentinel and the NotAllowedError name were both covered; this shape is
    // neither — Chrome reports a denied push subscription as an AbortError, so the message fell
    // through the name check and the PushManager's own word, "Registration", reached the player.
    const chromeShape = new Error("Registration failed - permission denied");
    chromeShape.name = "AbortError";
    expect(pushErrorHint(chromeShape)).toBe(DENIED_HINT);

    // Same message with no useful name at all, which is what a DOMException crossing a boundary
    // can look like: the words are the only thing left to recognise it by.
    expect(pushErrorHint(new Error("Registration failed - permission denied"))).toBe(DENIED_HINT);
  });

  it("says what to do about the block, in words the browser did not choose (issue #720)", () => {
    // The rest of the copy uses an em dash; this sentence had a hyphen because it came from the
    // push API, not from us. And "Registration" is the API's noun — a player has registered
    // nothing.
    expect(DENIED_HINT).toContain("—");
    expect(DENIED_HINT).not.toMatch(/Registration|registration/);
    expect(DENIED_HINT).toMatch(/settings/i);
  });

  it("passes unknown errors through verbatim — never swallow what it cannot name", () => {
    expect(pushErrorHint(new Error("QuotaExceededError: too many subscriptions"))).toBe(
      "QuotaExceededError: too many subscriptions"
    );
    expect(pushErrorHint("plain string failure")).toBe("plain string failure");
  });
});
