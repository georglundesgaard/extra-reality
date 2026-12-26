import { describe, expect, it } from "vitest";
import { newestNoteId, parseReleaseNote, releaseNotes } from "../src/releaseNotes";

/**
 * #627: release notes ship as files in the client build, one per production release, in a format
 * with exactly two line shapes. The format is deliberately tiny so no markdown library joins a
 * bundle that is watched for size — and a tiny format only stays trustworthy if something refuses
 * the shapes it does not cover, loudly and with the file name attached. That is this file.
 */
describe("parseReleaseNote", () => {
  const NOTE = [
    "# 2026-09-08 — Sieges, respawn, and a keyboard-friendly toolbar",
    "",
    "- Standing on an enemy capital now says how many ticks until it falls.",
    "- If your empire is eliminated you can start again from the Empire tab.",
    ""
  ].join("\n");

  it("reads the heading and the bullets, ignoring blank lines", () => {
    expect(parseReleaseNote("2026-09-08.md", NOTE)).toEqual({
      id: "2026-09-08",
      title: "Sieges, respawn, and a keyboard-friendly toolbar",
      bullets: [
        "Standing on an enemy capital now says how many ticks until it falls.",
        "If your empire is eliminated you can start again from the Empire tab."
      ]
    });
  });

  it("takes the id from the FILE, which is what names the release tag", () => {
    // The file is `prod-YYYY-MM-DD`'s note; the heading repeating the date is a courtesy to the
    // reader of the raw file, so the two must agree or one of them is lying about which release
    // this is.
    expect(() => parseReleaseNote("2026-09-08.md", NOTE.replace("2026-09-08 —", "2026-09-07 —"))).toThrow(
      /2026-09-08\.md.*heading/i
    );
  });

  it("refuses a file whose name is not a release date", () => {
    expect(() => parseReleaseNote("notes.md", NOTE)).toThrow(/notes\.md/);
    expect(() => parseReleaseNote("2026-9-8.md", NOTE)).toThrow(/2026-9-8\.md/);
  });

  it("refuses a missing or malformed heading, naming the file", () => {
    expect(() => parseReleaseNote("2026-09-08.md", "- just a bullet")).toThrow(/2026-09-08\.md/);
    expect(() => parseReleaseNote("2026-09-08.md", "# 2026-09-08 no separator")).toThrow(/2026-09-08\.md/);
    expect(() => parseReleaseNote("2026-09-08.md", "")).toThrow(/2026-09-08\.md/);
  });

  it("refuses a line that is neither blank nor a bullet — a paragraph is not this format", () => {
    const stray = NOTE.replace("- If your", "Also worth knowing: if your");
    expect(() => parseReleaseNote("2026-09-08.md", stray)).toThrow(/2026-09-08\.md.*line 4/i);
  });

  it("refuses a note with no bullets — an empty release is not a release", () => {
    expect(() => parseReleaseNote("2026-09-08.md", "# 2026-09-08 — Nothing happened")).toThrow(
      /2026-09-08\.md/
    );
  });

  it("refuses an empty bullet", () => {
    expect(() => parseReleaseNote("2026-09-08.md", `${NOTE}\n-   `)).toThrow(/2026-09-08\.md/);
  });
});

describe("the notes this client ships", () => {
  it("parses every file in client/release-notes/, newest first", () => {
    const notes = releaseNotes();
    // Not a vacuous pass: an empty glob (or a `?raw` import that came back empty under the
    // runner) would leave nothing to check, so the content is asserted to be real — the same
    // reasoning toolbarHint.test.ts uses for its stylesheet read.
    expect(notes.length).toBeGreaterThan(0);
    for (const note of notes) {
      expect(note.id).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(note.title.length).toBeGreaterThan(0);
      expect(note.bullets.length).toBeGreaterThan(0);
      for (const bullet of note.bullets) expect(bullet.length).toBeGreaterThan(0);
    }
    const ids = notes.map((n) => n.id);
    expect(ids).toEqual([...ids].sort().reverse());
  });

  it("newestNoteId names the release the player is looking at, or null with no notes", () => {
    expect(newestNoteId(releaseNotes())).toBe(releaseNotes()[0].id);
    expect(newestNoteId([])).toBeNull();
  });
});
