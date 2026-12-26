import type { BuildInfo } from "./net";

/**
 * What version is running, in the words each environment deserves (issue #636).
 *
 * Nothing in the game said what it was: the 2026-09-08 promotion was verified by grepping the
 * served bundle for strings that only exist in the new batch, playtest reports stamp deploys by
 * the Vite hash (opaque, and gone at the next build), and the watchdog could not name the commit
 * it was probing.
 *
 * One pure function, because the three environments want three different facts:
 *
 * | environment       | shows            | why                                                  |
 * |-------------------|------------------|------------------------------------------------------|
 * | `production`      | `prod-<date>`    | what Georg tagged, and what a bug report should cite |
 * | `xr-pr-*`         | the branch       | a preview exists to try one branch                   |
 * | `dev`             | short commit     | dev is always `main`; the commit is the news         |
 * | anything else     | `local`(` · sha`)| a laptop, compose, or an environment we do not know  |
 *
 * The production tag is DERIVED, not stored: #627 names every release note for the `prod-` tag it
 * ships under, and the note is bundled into the same image, so the newest bundled note's date IS
 * the tag. Two guards keep that derivation honest — no note, or a note dated in the future
 * (merged ahead of its promotion, which is the order #627 requires), fall back to the commit.
 * Displaying a tag that has not shipped would be a lie in the one place whose job is being true.
 */
export function formatVersion(build: BuildInfo | null, newestNoteId: string | null): string {
  const commit = shortCommit(build?.commit ?? "");
  const environment = build?.environment ?? "";
  const branch = build?.branch ?? "";

  if (environment === "production") {
    const today = new Date().toISOString().slice(0, 10);
    if (newestNoteId !== null && newestNoteId <= today) return `prod-${newestNoteId}`;
    return commit !== "" ? commit : "production";
  }
  if (environment.startsWith("xr-pr-")) {
    return branch !== "" ? branch : commit !== "" ? commit : "preview";
  }
  if (environment === "dev") {
    return commit !== "" ? commit : "dev";
  }
  return commit !== "" ? `local · ${commit}` : "local";
}

/** The first seven characters — the length git itself prints, and enough to find a commit. */
export function shortCommit(commit: string): string {
  return commit.slice(0, 7);
}

/**
 * Stamps the running version onto `<html data-version>`, so a playtest or a screenshot pass can
 * read it out of the DOM instead of the Vite bundle hash — which is opaque and gone at the next
 * build (issue #636). Safe to call repeatedly and safe with no document (the node-env tests).
 */
export function markDocumentVersion(version: string): void {
  if (typeof document === "undefined") return;
  document.documentElement.dataset.version = version;
}
