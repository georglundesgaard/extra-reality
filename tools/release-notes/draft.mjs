#!/usr/bin/env node
/**
 * Drafts a release note from the PRs merged since the last `prod-*` tag (issue #627).
 *
 * A STARTING POINT, never the note. It prints PR titles, which are written for reviewers —
 * "Task 559: Force row says holding an enemy capital…" is not a sentence a player should read.
 * The job the note does is telling a player what changed for them, and that is a human edit of
 * this output.
 *
 *   node tools/release-notes/draft.mjs [--since prod-2026-09-02] [--date 2026-09-08]
 *
 * Writes to stdout; redirect it into `client/release-notes/<date>.md` and then rewrite every
 * bullet. The draft deliberately does NOT parse until its instruction comment is deleted —
 * `client/test/releaseNotes.test.ts` parses every shipped note, so an untouched draft fails the
 * client gate rather than reaching a player as a list of PR titles.
 */
import { execFileSync } from "node:child_process";

const run = (cmd, args) => execFileSync(cmd, args, { encoding: "utf8" }).trim();

const arg = (name) => {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? null : process.argv[i + 1];
};

const since =
  arg("since") ??
  (() => {
    const tags = run("git", ["tag", "--list", "prod-*", "--sort=-creatordate"]).split("\n").filter(Boolean);
    if (tags.length === 0) {
      console.error("No prod-* tag found — pass --since <ref>.");
      process.exit(1);
    }
    return tags[0];
  })();

const date = arg("date") ?? new Date().toISOString().slice(0, 10);

// Merge commits carry the PR number; that is the only thing git knows about a PR.
const merges = run("git", ["log", "--merges", "--format=%s", `${since}..HEAD`])
  .split("\n")
  .filter(Boolean);
const numbers = merges.map((s) => /#(\d+)/.exec(s)?.[1]).filter((n) => n !== undefined);

/** PR number → title, in one call. Falls back to the merge subjects when gh is unavailable. */
function titles() {
  try {
    const json = run("gh", ["pr", "list", "--state", "merged", "--limit", "200", "--json", "number,title"]);
    const byNumber = new Map(JSON.parse(json).map((pr) => [String(pr.number), pr.title]));
    return numbers.map((n) => byNumber.get(n) ?? `#${n}`);
  } catch {
    console.error("(gh unavailable — falling back to merge-commit subjects)");
    return merges;
  }
}

console.log(`# ${date} — TITLE ME`);
console.log("");
console.log(`<!-- ${numbers.length} PRs merged since ${since}. Rewrite each line in player voice,`);
console.log("     drop anything a player cannot see, and delete this comment. -->");
for (const title of titles()) console.log(`- ${title}`);
