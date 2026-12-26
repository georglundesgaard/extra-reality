/** The sections the drawer hosts, in tab order. */
export type DrawerTab = "empire" | "log" | "legend" | "news";

/** Tab id → visible label, also the source of the header's tab order. */
const TAB_LABELS: ReadonlyArray<readonly [DrawerTab, string]> = [
  ["empire", "Empire"],
  ["log", "Log"],
  ["legend", "Legend"],
  // Last (issue #627): what changed in the game is the thing a player reaches for least often,
  // and the three before it are the ones a tick sends them to.
  ["news", "News"]
];

/** Tab the drawer opens on before the player has picked one. */
const INITIAL_TAB: DrawerTab = "empire";

/**
 * The ☰ button's accessible name, with and without unread news (issue #431).
 *
 * The badge dot is `aria-hidden`, and the button's name was the constant "Menu" either way, so
 * the only signal that a tick had landed was visual — on a game whose entire loop is "a tick
 * landed, go read what happened". The name carries it now, which is why the dot stays out of the
 * accessibility tree: one signal, not two.
 *
 * A NAME rather than a live region, deliberately. The badge is a standing state, not a toast: it
 * sits there until the Log is opened, so its non-visual equivalent should be readable whenever
 * the user reaches the button, not an announcement that is gone if missed — and on a world with
 * 180-minute ticks, "missed it" is the normal case. It also cannot spam: setBadge(true) runs on
 * every unread tick, and writing the same attribute value is a no-op for assistive tech, where a
 * live region would have needed transition-tracking to avoid firing on each one.
 */
const MENU_NAME = "Menu";
/**
 * What each source contributes to the name when it is unread (issue #627 extends #431's one).
 *
 * Two things can be unread now — a tick report and a release note — and they are cleared by two
 * different tabs, so the button keeps ONE dot and composes the name from whatever is outstanding:
 * "Menu — unread report", "Menu — new release notes", or both. Extending the name rather than
 * adding a second badge keeps #431's reasoning intact: one signal, not two, and the dot stays
 * `aria-hidden`.
 */
const BADGE_NAMES: ReadonlyArray<readonly [BadgeSource, string]> = [
  ["report", "unread report"],
  ["news", "new release notes"]
];

/** What raised the ☰ dot. Defaults to "report", so every pre-#627 call site still means the same. */
export type BadgeSource = "report" | "news";

export interface DrawerCallbacks {
  /** Called to (re)render `tab`'s content into `body` on open, tab switch, and refresh(). */
  renderTab(tab: DrawerTab, body: HTMLElement): void;
  /** Fired after a tab becomes visible (used by main.ts to clear the log badge). */
  onTabShown?(tab: DrawerTab): void;
}

/**
 * The app's only chrome: a fixed ☰ button (top-right) that slides a right-anchored drawer over
 * the map, hosting the Empire panel, the tick Log, and the Legend as three tabs. Replaces
 * round 1's sidebar + mobile slide-up sheets + legend overlay — one control, one surface, the
 * same on every viewport.
 *
 * The open/close mechanics (focus in on open, restore on every close path, document-level
 * Escape listener attached only while open) are the pattern round 1 shipped on the legend
 * dialog, now instance-scoped so several drawers can coexist in tests. Visibility is a `.open`
 * class toggle, never a `display` toggle, so the CSS transform transition actually runs.
 */
export class Drawer {
  private readonly menuBtn: HTMLButtonElement;
  private readonly badge: HTMLSpanElement;
  private readonly scrim: HTMLDivElement;
  private readonly drawer: HTMLElement;
  private readonly body: HTMLDivElement;
  private readonly tabs = new Map<DrawerTab, HTMLButtonElement>();
  private readonly closeBtn: HTMLButtonElement;
  private readonly cb: DrawerCallbacks;

  /** Tab to reopen on — remembered across closes, so the drawer comes back where it was left. */
  private lastTab: DrawerTab = INITIAL_TAB;
  /** Which sources currently have something unread — see BADGE_NAMES. */
  private readonly unread = new Set<BadgeSource>();
  /** Non-null exactly while open: what to focus on close, and the Escape listener to detach. */
  private openState: { restoreFocus: HTMLElement | null; onKeydown: (ev: KeyboardEvent) => void } | null = null;

  /** Builds ☰ button (fixed top-right, aria-label "Menu", 44px) + scrim + drawer DOM into `host`. */
  constructor(host: HTMLElement, cb: DrawerCallbacks) {
    this.cb = cb;

    this.menuBtn = document.createElement("button");
    this.menuBtn.type = "button";
    this.menuBtn.className = "menu-btn";
    this.menuBtn.setAttribute("aria-label", MENU_NAME);
    this.menuBtn.textContent = "☰";

    this.badge = document.createElement("span");
    this.badge.className = "menu-badge";
    this.badge.hidden = true;
    this.badge.setAttribute("aria-hidden", "true");
    this.menuBtn.appendChild(this.badge);

    this.menuBtn.addEventListener("click", () => {
      if (this.isOpen()) this.close();
      else this.open();
    });

    this.scrim = document.createElement("div");
    this.scrim.className = "drawer-scrim";
    this.scrim.hidden = true;
    this.scrim.addEventListener("click", () => this.close());

    this.drawer = document.createElement("aside");
    this.drawer.className = "drawer";
    this.drawer.setAttribute("role", "dialog");
    this.drawer.setAttribute("aria-label", "Menu");

    const header = document.createElement("div");
    header.className = "drawer-header";
    for (const [tab, label] of TAB_LABELS) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "drawer-tab";
      btn.setAttribute("role", "tab");
      btn.setAttribute("aria-selected", "false");
      btn.textContent = label;
      btn.addEventListener("click", () => this.showTab(tab));
      this.tabs.set(tab, btn);
      header.appendChild(btn);
    }

    this.closeBtn = document.createElement("button");
    this.closeBtn.type = "button";
    this.closeBtn.className = "drawer-close";
    this.closeBtn.setAttribute("aria-label", "Close menu");
    this.closeBtn.textContent = "✕";
    this.closeBtn.addEventListener("click", () => this.close());
    header.appendChild(this.closeBtn);

    this.body = document.createElement("div");
    this.body.className = "drawer-body";

    this.drawer.append(header, this.body);
    host.append(this.menuBtn, this.scrim, this.drawer);
  }

  /** True while the drawer is showing. */
  isOpen(): boolean {
    return this.openState !== null;
  }

  /** The visible tab, or null when closed. */
  currentTab(): DrawerTab | null {
    return this.isOpen() ? this.lastTab : null;
  }

  /**
   * Slides the drawer in on `tab` (default: the last-used tab, initially "empire"), remembers
   * what was focused so close() can restore it, moves focus to ✕ so keyboard/screen-reader users
   * land inside the dialog, and starts listening document-wide for Escape. No-op when open.
   */
  open(tab?: DrawerTab): void {
    if (this.isOpen()) {
      if (tab) this.showTab(tab);
      return;
    }

    const active = document.activeElement;
    const onKeydown = (ev: KeyboardEvent): void => {
      if (ev.key === "Escape") this.close();
    };
    this.openState = { restoreFocus: active instanceof HTMLElement ? active : null, onKeydown };
    document.addEventListener("keydown", onKeydown);

    this.drawer.classList.add("open");
    this.scrim.hidden = false;
    this.menuBtn.setAttribute("aria-expanded", "true");

    this.showTab(tab ?? this.lastTab);
    this.closeBtn.focus();
  }

  /** Hides the drawer, detaches the Escape listener and restores focus. No-op when closed. */
  close(): void {
    const state = this.openState;
    if (!state) return;

    this.openState = null;
    document.removeEventListener("keydown", state.onKeydown);

    this.drawer.classList.remove("open");
    this.scrim.hidden = true;
    this.menuBtn.setAttribute("aria-expanded", "false");
    this.body.innerHTML = "";

    state.restoreFocus?.focus();
  }

  /** Re-renders the visible tab's body; no-op when closed. */
  refresh(): void {
    if (!this.isOpen()) return;
    this.cb.renderTab(this.lastTab, this.body);
  }

  /**
   * Raises or clears the ☰ dot for one source, and rewrites the button's name to match.
   *
   * The dot is up while ANY source is unread: reading the Log must not clear a badge the News tab
   * raised. Same call site for both halves, so the visual dot and its non-visual name can never
   * disagree about what is outstanding.
   */
  setBadge(visible: boolean, source: BadgeSource = "report"): void {
    if (visible) this.unread.add(source);
    else this.unread.delete(source);

    this.badge.hidden = this.unread.size === 0;
    const parts = BADGE_NAMES.filter(([id]) => this.unread.has(id)).map(([, text]) => text);
    this.menuBtn.setAttribute("aria-label", parts.length === 0 ? MENU_NAME : `${MENU_NAME} — ${parts.join(", ")}`);
  }

  /** Marks `tab` selected, renders it into the body, and announces it via onTabShown. */
  private showTab(tab: DrawerTab): void {
    this.lastTab = tab;
    for (const [id, btn] of this.tabs) {
      btn.setAttribute("aria-selected", String(id === tab));
      btn.classList.toggle("active", id === tab);
    }
    this.body.innerHTML = "";
    this.cb.renderTab(tab, this.body);
    this.cb.onTabShown?.(tab);
  }
}
