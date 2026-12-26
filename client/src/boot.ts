import { getMeta } from "./net";
import { clearSessionSeen, hasSessionHint, markSessionSeen } from "./session";
import type { Meta } from "./net";

/**
 * Boot resumes before it asks (issue #336, from Georg's "logged out on the next tick" report —
 * investigation showed the session was never lost: the server keeps sessions across tick
 * boundaries, and any page RELOAD rendered the login form unconditionally. Reload triggers are
 * environmental and unfixable: background-tab discard under memory pressure — iOS Safari
 * discards on nearly every backgrounding — a mid-session deploy, a habitual refresh).
 *
 * The probe is the gated `/world/meta` itself: a 200 proves the cookie is valid AND already
 * carries everything login returns, so the game mounts exactly as the post-login path would. Any
 * failure — 401 or network — falls back to the login form, never a blank page. The placeholder
 * exists so a valid session never flashes the login form while the probe is in flight.
 *
 * `startGame`/`renderLogin` are injected: they carry the Pixi and DOM weight, and this seam is
 * what lets the resume decision be driven under jsdom with only fetch stubbed.
 */
export async function bootSequence(
  host: HTMLElement,
  startGame: (meta: Meta) => Promise<void> | void,
  renderLogin: () => void
): Promise<"resumed" | "login" | "mount-failed"> {
  host.innerHTML = "";

  // No session ever seen from this browser: don't probe — the 401 it would provoke is the
  // cold visitor's console error #342 exists to remove, and script can neither read the
  // HttpOnly cookie nor stop the browser logging a 401 fetch as a failed resource.
  if (!hasSessionHint()) {
    renderLogin();
    return "login";
  }

  const resuming = document.createElement("p");
  resuming.className = "boot-resuming";
  resuming.textContent = "Resuming…";
  host.appendChild(resuming);

  // The try covers ONLY the probe (review on #338): its failure — 401 or network — is the one
  // case where asking for credentials is the right answer.
  let meta: Meta;
  try {
    meta = await getMeta();
  } catch {
    clearSessionSeen(); // the one 401 an expired session pays; the next load is quiet again
    renderLogin();
    return "login";
  }

  // Past this point the cookie is PROVEN valid. startGame can still fail — it awaits every
  // chunk fetch, and one transient rejection on a flaky mobile connection (the iOS-PWA case
  // this feature exists for) takes the whole mount down. Rendering the login form here would be
  // false, and re-logging-in would fail the same way and then blame the player's credentials —
  // so the failure gets an honest, actionable screen instead.
  try {
    await startGame(meta);
    markSessionSeen();
    return "resumed";
  } catch {
    renderMountError(host);
    return "mount-failed";
  }
}

/** Signed in, world didn't load: say exactly that, and offer the one action that helps. */
function renderMountError(host: HTMLElement): void {
  host.innerHTML = "";
  const message = document.createElement("p");
  message.className = "boot-error";
  message.textContent = "Signed in, but the world failed to load — check your connection.";
  const retry = document.createElement("button");
  retry.type = "button";
  retry.className = "boot-retry";
  retry.textContent = "Retry";
  retry.addEventListener("click", () => {
    location.reload();
  });
  host.append(message, retry);
}
