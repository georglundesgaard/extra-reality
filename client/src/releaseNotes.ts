/**
 * Release notes, shipped as files in the client build (issue #627).
 *
 * Production deploys used to land silently: a renamed button, a changed rule, a new tutorial line,
 * and the only record was `git log`. The notes live in the repo — `client/release-notes/<date>.md`,
 * named for the `prod-YYYY-MM-DD` tag they ship under — because a repo file travels with the build
 * and needs no token, no proxy and no server change. The Dockerfile's client stage already copies
 * `client/` whole, so nothing in `deploy/` had to move for this.
 *
 * The format is two line shapes and nothing else:
 *
 * ```
 * # 2026-09-08 — A short title
 * - Something a player can see.
 * - Something else.
 * ```
 *
 * Deliberately not markdown: two shapes do not justify a parser dependency in a bundle whose size
 * is watched. What keeps that decision honest is refusal — [parseReleaseNote] throws on anything
 * it does not cover, with the file name and line number attached, and a test parses every shipped
 * file, so a note written in some other shape fails the build rather than rendering as a blank
 * tab in front of a player.
 */
export interface ReleaseNote {
  /** The release date, from the FILE name — the same string as its `prod-` tag's suffix. */
  id: string;
  title: string;
  bullets: string[];
}

const FILE_NAME = /^(\d{4}-\d{2}-\d{2})\.md$/;
/** `# <date> — <title>`. The dash is an em dash: it is what the heading's own format specifies. */
const HEADING = /^#\s+(\d{4}-\d{2}-\d{2})\s+—\s+(\S.*)$/;

/**
 * One note, or a thrown Error naming the file and the offending line.
 *
 * The id comes from the file name, which is what ties a note to its release tag; the date in the
 * heading is a courtesy to whoever reads the raw file, and is checked against it so the two can
 * never disagree about which release is being described.
 */
export function parseReleaseNote(fileName: string, source: string): ReleaseNote {
  const named = FILE_NAME.exec(fileName);
  if (named === null) {
    throw new Error(`Release note ${fileName}: file name must be YYYY-MM-DD.md`);
  }
  const id = named[1];

  const lines = source.split("\n");
  const headingIndex = lines.findIndex((l) => l.trim() !== "");
  const heading = headingIndex === -1 ? null : HEADING.exec(lines[headingIndex].trim());
  if (heading === null) {
    throw new Error(`Release note ${fileName}: first line must be a heading, "# YYYY-MM-DD — Title"`);
  }
  if (heading[1] !== id) {
    throw new Error(`Release note ${fileName}: heading date ${heading[1]} does not match the file name`);
  }

  const bullets: string[] = [];
  for (let i = headingIndex + 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (line === "") continue;
    if (!line.startsWith("- ")) {
      throw new Error(`Release note ${fileName}, line ${i + 1}: expected a "- " bullet or a blank line`);
    }
    const text = line.slice(2).trim();
    if (text === "") throw new Error(`Release note ${fileName}, line ${i + 1}: empty bullet`);
    bullets.push(text);
  }
  if (bullets.length === 0) {
    throw new Error(`Release note ${fileName}: no bullets — a release with nothing to say is not a release`);
  }

  return { id, title: heading[2].trim(), bullets };
}

/**
 * Every shipped note, newest first.
 *
 * Read at BUILD time (`eager`), not fetched: the notes are part of the bundle the player already
 * downloaded, so the tab cannot fail to load, and a malformed note is a failing test rather than
 * an empty panel.
 */
export function releaseNotes(): ReleaseNote[] {
  const files = import.meta.glob("../release-notes/*.md", {
    query: "?raw",
    import: "default",
    eager: true
  }) as Record<string, string>;
  return Object.entries(files)
    .map(([path, source]) => parseReleaseNote(path.slice(path.lastIndexOf("/") + 1), source))
    .sort((a, b) => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
}

/** The newest note's id — what "seen" is measured against — or null when there are no notes. */
export function newestNoteId(notes: ReleaseNote[]): string | null {
  return notes.length === 0 ? null : notes[0].id;
}
