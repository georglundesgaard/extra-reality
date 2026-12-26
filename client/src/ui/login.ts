/**
 * The login screen's form. Lifted out of main.ts (issue #602) so it can be rendered in a test:
 * main.ts resolves #app at module scope, so importing it from jsdom throws before any test runs,
 * and the three controls here were the last ones in the app under the 44px touch floor with no
 * coverage to hold them there.
 *
 * Renders into `host` (clearing it first), same as the original did into #app, and returns the
 * error paragraph the caller writes failures into.
 */
export function renderLoginForm(
  host: HTMLElement,
  onSubmit: (username: string, password: string) => void
): HTMLParagraphElement {
  host.innerHTML = "";
  host.classList.remove("game-layout");

  const form = document.createElement("form");
  form.className = "login-form";

  const title = document.createElement("h1");
  title.textContent = "Extra Reality";

  // A visible <label> tied to its field by id, not a placeholder (issue #812, playtest #811 obs
  // 1): a placeholder is gone the moment a player types, several readers never announce it at
  // all, and this is the one screen everybody has to get past. Labelled rather than aria-labelled
  // so the name is on screen too — and so a tap on the word focuses the field it names.
  const usernameLabel = document.createElement("label");
  usernameLabel.className = "login-label";
  usernameLabel.htmlFor = "login-username";
  usernameLabel.textContent = "Username";

  const username = document.createElement("input");
  username.type = "text";
  username.id = "login-username";
  username.name = "username";
  username.placeholder = "Username";
  username.autocomplete = "username";
  username.required = true;

  const passwordLabel = document.createElement("label");
  passwordLabel.className = "login-label";
  passwordLabel.htmlFor = "login-password";
  passwordLabel.textContent = "Password";

  const password = document.createElement("input");
  password.type = "password";
  password.id = "login-password";
  password.name = "password";
  password.placeholder = "Password";
  password.autocomplete = "current-password";
  password.required = true;

  const submit = document.createElement("button");
  submit.type = "submit";
  submit.textContent = "Log in";

  const error = document.createElement("p");
  error.className = "login-error";
  // An assertive live region, empty and already in the DOM: the caller writes a refusal into it
  // (wrong credentials, the rate limit) and that write is what a reader announces — without
  // moving focus off the field the player is about to correct. A region created at the same
  // moment as its text is a race several readers lose, which is why this element always exists.
  error.setAttribute("role", "alert");

  const credits = document.createElement("p");
  credits.className = "login-credits";
  credits.innerHTML =
    'Icons from <a href="https://game-icons.net" target="_blank" rel="noopener">game-icons.net</a> ' +
    '(CC BY 3.0) — <a href="/CREDITS.md" target="_blank" rel="noopener">credits</a>';

  const version = document.createElement("span");
  version.className = "login-version";
  credits.appendChild(version);

  form.append(title, usernameLabel, username, passwordLabel, password, submit, error, credits);
  host.appendChild(form);

  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    error.textContent = "";
    onSubmit(username.value, password.value);
  });

  return error;
}

/**
 * Writes the running version into the login card's credits line (issue #636).
 *
 * Separate from the render because the facts arrive later: the login screen has no session, so
 * the build comes from the unauthenticated `/healthz`, and re-rendering the form to show it would
 * throw away whatever the player had already typed.
 *
 * No-op when the element is not there (a caller that rendered something else) and when `version`
 * is empty — the credits line has a job of its own, and an empty separator hanging off it is
 * worse than saying nothing.
 */
export function setLoginVersion(host: HTMLElement, version: string): void {
  const el = host.querySelector<HTMLElement>(".login-version");
  if (el === null) return;
  el.textContent = version === "" ? "" : ` · ${version}`;
}
