/**
 * The resume hint (issue #342): whether a session has ever been seen from this browser. The
 * session cookie itself is HttpOnly — script cannot check it — and a fetch that comes back 401
 * is logged red by the BROWSER as a failed resource no matter how cleanly the code catches it,
 * so the only client-side way to keep a cold visitor's console clean is to not provoke the 401
 * at all. Set inside net.ts's login() (the one place a session can come into existence — the
 * resume-path mark needs the hint already present to run at all, so losing the login-path mark
 * would silently revert #336; the #343 review is why it lives behind that tested seam) and
 * cleared when a probe fails, so an expired session pays its one 401 and then goes quiet.
 *
 * Lives in its own module because boot.ts imports net.ts (getMeta) and net.ts marks the hint —
 * either of those files owning the helpers would be an import cycle.
 */
const RESUME_HINT_KEY = "er-had-session";

/** localStorage, or null where it does not exist or throws (Safari private mode; the jsdom the
 *  tests run under ships none at all). Null degrades to the cold path — no probe, login form —
 *  which is exactly the pre-resume behavior and the design's stated fallback. */
function storage(): Storage | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

export function markSessionSeen(): void {
  storage()?.setItem(RESUME_HINT_KEY, "1");
}

export function clearSessionSeen(): void {
  storage()?.removeItem(RESUME_HINT_KEY);
}

/** Whether a session has ever been seen here — absent storage reads as "never". */
export function hasSessionHint(): boolean {
  return storage()?.getItem(RESUME_HINT_KEY) != null;
}

/**
 * The newest release note the player has opened the News tab on, per device (issue #627).
 *
 * localStorage, like the resume hint above and the tutorial's own seen-flag — and through the
 * same guarded accessor, because Safari private mode throws on access rather than returning null.
 * A device that cannot store the flag simply never badges: wrong-but-quiet beats a drawer that
 * throws on open.
 *
 * Per-device on purpose (the issue's own scope note): a cross-device read state needs an account
 * field and a server change, and "you have already read this on your phone" is not worth either.
 */
const NEWS_SEEN_KEY = "er-news-seen";

/** Records that the player has seen everything up to and including `id`. */
export function markNewsSeen(id: string): void {
  try {
    storage()?.setItem(NEWS_SEEN_KEY, id);
  } catch {
    // A store that refuses to write is the same as not having one — see storage().
  }
}

/** The newest note seen here, or null when this device has never looked. */
export function newsSeenId(): string | null {
  try {
    return storage()?.getItem(NEWS_SEEN_KEY) ?? null;
  } catch {
    return null;
  }
}

/**
 * Whether `newestId` is news to this device.
 *
 * False on a first visit (no key yet): the badge means "something landed since you last looked",
 * and a player who has never looked has missed nothing. main.ts writes the key on load so the
 * first session starts even, and the badge starts telling the truth from the next release.
 */
export function unreadNews(newestId: string | null): boolean {
  if (newestId === null) return false;
  const seen = newsSeenId();
  return seen !== null && newestId > seen;
}
