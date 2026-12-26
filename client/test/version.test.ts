import { describe, expect, it } from "vitest";
import { formatVersion, shortCommit } from "../src/version";

/**
 * #636: nothing in the running game said what it was. Today's promotion was verified by grepping
 * the served bundle for strings that only exist in the new batch, and playtest reports stamp
 * deploys by the Vite hash — opaque, and gone at the next build.
 *
 * One pure function decides the wording, because the three environments want three different
 * facts and every one of them can be missing.
 */
describe("formatVersion", () => {
  const NOTES = ["2026-09-08", "2026-09-02"];

  it("names the prod TAG on production — the release note is named for it (#627)", () => {
    expect(formatVersion({ commit: "6728898abcdef", branch: "production", environment: "production" }, NOTES[0])).toBe(
      "prod-2026-09-08"
    );
  });

  it("names the BRANCH on a PR preview, which is what a preview is for", () => {
    expect(
      formatVersion({ commit: "abc1234def", branch: "r6-task-627-release-notes", environment: "xr-pr-628" }, NOTES[0])
    ).toBe("r6-task-627-release-notes");
  });

  it("names the short COMMIT on dev, where the branch is always main", () => {
    expect(formatVersion({ commit: "6728898abcdef", branch: "main", environment: "dev" }, NOTES[0])).toBe("6728898");
  });

  it("says 'local' when the process knows nothing, and adds the commit when it knows that much", () => {
    expect(formatVersion({ commit: "", branch: "", environment: "" }, NOTES[0])).toBe("local");
    expect(formatVersion(null, NOTES[0])).toBe("local");
    expect(formatVersion({ commit: "6728898abcdef", branch: "", environment: "" }, NOTES[0])).toBe("local · 6728898");
  });

  it("falls back to the commit on production when no note is bundled", () => {
    // The tag is DERIVED from the newest bundled note; with no note there is no tag to claim.
    expect(formatVersion({ commit: "6728898abcdef", branch: "production", environment: "production" }, null)).toBe(
      "6728898"
    );
  });

  it("never displays a tag that has not shipped", () => {
    // A note merged ahead of a promotion is on main, and therefore in this bundle, before the
    // branch is pushed. Claiming its date as the running tag would be a lie in the one place
    // whose whole job is being true.
    const tomorrow = new Date(Date.now() + 36 * 3600 * 1000).toISOString().slice(0, 10);
    expect(
      formatVersion({ commit: "6728898abcdef", branch: "production", environment: "production" }, tomorrow)
    ).toBe("6728898");
  });

  it("falls back to 'production' itself when it has neither note nor commit", () => {
    expect(formatVersion({ commit: "", branch: "production", environment: "production" }, null)).toBe("production");
  });

  it("falls back to the generic for an environment it does not recognise, branch or no branch", () => {
    // The ENVIRONMENT decides the rule, and a branch name alone does not say which of the three
    // deployments this is — so an unrecognised one says "local · <sha>" rather than guessing.
    expect(formatVersion({ commit: "abc1234def", branch: "some-branch", environment: "staging" }, NOTES[0])).toBe(
      "local · abc1234"
    );
  });
});

describe("shortCommit", () => {
  it("takes the first seven characters, the length git itself prints", () => {
    expect(shortCommit("6728898abcdef1234")).toBe("6728898");
  });

  it("passes a short or empty value through rather than padding it", () => {
    expect(shortCommit("abc")).toBe("abc");
    expect(shortCommit("")).toBe("");
  });
});
