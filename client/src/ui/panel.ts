import armyIconSvg from "../assets/army.svg?raw";
import { engagementKey, myEngagements, stillEngagedAt } from "../battles";
import { BATTLE_CONTACT_RADIUS } from "../danger";
import { currentSubscription, disablePush, enablePush, pushErrorHint, pushSupported } from "../push";
import capitalIconSvg from "../assets/capital.svg?raw";
import disbandIconSvg from "../assets/disband.svg?raw";
import garrisonIconSvg from "../assets/garrison.svg?raw";
import moveIconSvg from "../assets/move.svg?raw";
import { walkTicks } from "../eta";
import type { ArmyDto, CityMeta } from "../net";
import { GARRISON_STRENGTH, RECRUIT_STRENGTH, terrainAt } from "../orders";
import { cityIncomePerTick, orderCost, standingUpkeep } from "../cost";
import { placeFromCapital, placeOfHex } from "./place";
import type { AppState } from "../store";
import type { SendState } from "../orders";
import type { OrdersCallbacks } from "./orders";
import {
  capitalSiegePhrase,
  citySiegePhrase,
  myBesiegersOn,
  empireLabel,
  forceLabel,
  foreignCapitalAt,
  foreignCityAt,
  foreignForceAt,
  ownCapitalSiege,
  ownCitySiegePhrase,
  ownCitySieges,
  ownSiegePhrase,
  planThreat,
  renderOrdersSection
} from "./orders";
import { readEmpireReport } from "./report";

/** Icon (from client/src/assets, CC BY 3.0 — see CREDITS.md) tinted via `color`, since the SVG's `fill="currentColor"` inherits it. */
function icon(svg: string, className: string, color: string): HTMLSpanElement {
  const span = document.createElement("span");
  span.className = className;
  span.innerHTML = svg;
  span.style.color = color;
  span.setAttribute("aria-hidden", "true");
  return span;
}

/**
 * Icon-only "Disband" action button (trash-can, CC BY 3.0 — see CREDITS.md).
 * Confirms via window.confirm before calling `onConfirmed` — fine for MVP,
 * since a tick that disbands a unit loses its strength for good. What the dialog SAYS is
 * [disbandConfirm]'s business, and #921 is why the two are not the same sentence: the click only
 * queues.
 * Stops propagation so it doesn't also trigger the row's own click handler
 * (army rows are clickable to select/center on the army).
 */
function disbandButton(ariaLabel: string, confirmMessage: string, onConfirmed: () => void): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "disband-btn";
  btn.setAttribute("aria-label", ariaLabel);
  btn.innerHTML = disbandIconSvg;
  btn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    if (window.confirm(confirmMessage)) {
      onConfirmed();
    }
  });
  return btn;
}

/**
 * What the disband dialog asks, for an army and a garrison alike (issue #921, playtest #920 obs 1).
 *
 * It used to end "This cannot be undone", which is true of the TICK and not of the click: accepting
 * queues an order that then sits in "Orders this tick" with a ✕ beside it, and pressing that ✕
 * leaves the force alive and its strength untouched. #196 ruled on this exact contradiction for the
 * badge three inches below — "a submitted order can be withdrawn right up to the tick... so the
 * badge must not contradict the ✕ beside it" — and the confirm went on contradicting it.
 *
 * So it now says what the click does (queues), how to take it back (the ✕, named where the player
 * will look for it), and when the irreversible part happens (the tick). One function for both call
 * sites: the army's dialog and the garrison's describe one mechanism, and two copies of a sentence
 * drift (#537).
 */
function disbandConfirm(label: string, strength: number): string {
  return `Disband ${label} (strength ${strength})? The order queues for the next tick — cancel it with the ✕ under "Orders this tick" until then. Once the tick runs, the strength is gone for good.`;
}

/**
 * Icon-only "Move" action button (footprints, CC BY 3.0 — see CREDITS.md): starts a move for this
 * army without the player having to find its marker on the map first. Stops propagation like the
 * disband button does, so it doesn't also fire the row's own select-and-center handler.
 */
function moveButton(ariaLabel: string, onMove: () => void): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "move-btn";
  btn.setAttribute("aria-label", ariaLabel);
  btn.innerHTML = moveIconSvg;
  btn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    onMove();
  });
  return btn;
}

/**
 * The row a Forces/Garrisons section shows when it has nothing to list (issue #422). Two bare
 * headings with empty lists under them was the game saying LESS on the one screen that most needs
 * to say something — an empire with no forces got no acknowledgement and no next step.
 *
 * `action` is null for an empire that has fallen: it can neither recruit nor garrison, and
 * printing an affordance it cannot take is #381's failure class in prose. The price, when there
 * is one, is `orderCost` against meta — the strengths are what the actions DO, the rates are the
 * server's, and neither is written down here (#186).
 */
function emptyForceRow(noun: string, action: { verb: string; strength: number; cost: number } | null): HTMLLIElement {
  const row = el("li", "empty-row");
  row.textContent =
    action === null
      ? `No ${noun}`
      : `No ${noun} — ${action.verb} ${action.strength} for ${action.cost.toLocaleString("en-US")}`;
  return row;
}

/**
 * "Start again" for a fallen empire (issue #543): one sentence, one button, one inline status.
 *
 * The refusal is rendered in place rather than as a modal — same shape as the change-password
 * form's status line and the order errors above it. The server owns the wording (the world may
 * have no room, #488), so whatever it says is what the player reads; the button re-enables after
 * a refusal because the answer can change as the war moves.
 */
function respawnBlock(cb: PanelCallbacks): HTMLElement {
  const block = el("div", "respawn-block");
  block.appendChild(el("p", "respawn-text", "Start again — a new small empire, placed away from the fronts."));
  const button = el("button", "respawn-btn", "Start again") as HTMLButtonElement;
  button.type = "button";
  const status = el("p", "respawn-status");
  button.addEventListener("click", () => {
    button.disabled = true;
    status.textContent = "";
    status.classList.remove("respawn-error");
    cb.onRespawn()
      .catch((err: unknown) => {
        status.textContent = String(err instanceof Error ? err.message : err);
        status.classList.add("respawn-error");
      })
      // On success the panel is rebuilt from the new meta, so re-enabling matters only on the
      // refusal path — but doing it unconditionally keeps the button from being stuck if a
      // success ever fails to produce a re-render.
      .finally(() => {
        button.disabled = false;
      });
  });
  block.append(button, status);
  return block;
}

export interface PanelCallbacks {
  /** Rotates the player's own password (round-6 Task 5); rejects with request()'s error detail. */
  onChangePassword(current: string, newPassword: string): Promise<void>;
  /** Ends the session and returns to the login form (issue #918). Rejects when the server did not
   *  clear it, so the panel can say so rather than looking logged out. */
  onLogout(): Promise<void>;
  orders: OrdersCallbacks;
  onArmyTap(armyId: number, hex: number): void;
  /** Select this garrison and put it on screen — the garrison mirror of onArmyTap. */
  onGarrisonTap(garrisonId: number, hex: number): void;
  /** Put a hex on screen without selecting anything — the Cities section's row tap (round 7).
   *  Its own callback rather than onGarrisonTap's: a city is not an order target and has no
   *  entity to select, so borrowing a selection callback would put the panel in a state the
   *  player never asked for. */
  onCenterHex(hex: number): void;
  /** Start a move for this army: select it, enter move mode, and get out of the way. */
  onMoveArmy(armyId: number, hex: number): void;
  onDisbandArmy(armyId: number): void;
  onDisbandGarrison(garrisonId: number): void;
  /** Start again after elimination (issue #543); rejects with the server's own refusal text,
   *  which the panel renders inline exactly as it does a failed password change. */
  onRespawn(): Promise<void>;
}

/**
 * "moving (4 hexes · ~2 ticks)" when the terrain under the path is known, else the older
 * "moving (4 hexes left)". The fallback is deliberate: an unloaded chunk means walkTicks cannot
 * replay the sim's budget, and no ETA beats a wrong one.
 */
/**
 * What a force that fought last tick reads as, in the tense that is actually true (issue #520).
 *
 * #179 made a battle outrank idle/moving, and that stands: "idle" on a force that took losses
 * last tick is the panel actively misleading the player. But the engagement itself comes from
 * LAST tick's report, so on the tick a fight ENDED the row said "in battle" while the same tick's
 * Log announced the kill — two surfaces disagreeing about the same moment (playtest #517 obs 2).
 * A veteran reads the present tense as present and leaves the force standing a tick longer.
 *
 * The past-tense line keeps the loss, so #179's property holds either way: a force that took
 * losses last tick never reads as plain "idle". One formatter for the army and garrison rows —
 * the two said the same thing before and must go on saying it.
 */
function battleActivity(s: AppState, hex: number, loss: number): string {
  const tense = stillEngagedAt(s.meta, hex) ? `in battle (−${loss} last tick)` : `fought last tick (−${loss})`;
  // And WHAT it is fighting (issue #828, playtest #826 obs 2). The row said only that a battle was
  // happening, while the enemy's strength is the decision it exists to inform — retreat, reinforce
  // or hold — reachable until now only a tab away in the Log or a map tap away through the idle
  // pill (#503). #661's own argument one fact further.
  //
  // Asked with the battle contact radius, the same set stillEngagedAt uses above: a fight engages
  // across up to three hexes, so a same-hex lookup would name nothing in most battles — and the
  // row must not claim a battle for one reason and name a foe from another. The words are
  // foreignForceAt's own, so this row and the pill say one fact one way (#537). Absent when there
  // is nothing left to name, which is exactly the past-tense branch's case.
  const against = foreignForceAt(s, hex, BATTLE_CONTACT_RADIUS);
  return against === null ? tense : `${tense} against ${against}`;
}

/**
 * What this army is doing to the hex it stands on, or null when the answer is nothing — one
 * lookup for both branches of [armyActivity] (issue #755), so the battle line and the idle line
 * cannot come to describe the same hex differently.
 *
 * A capital outranks a city: it is half the elimination condition, and a hex that somehow carried
 * both would still be named by the bigger fact.
 */
function siegePhraseAt(s: AppState, army: ArmyDto): string | null {
  const capital = foreignCapitalAt(s, army.hex);
  // Every row of an army on the hex gets the same pooled countdown (issue #1015).
  const by = myBesiegersOn(s, army.hex);
  if (capital !== null) return capitalSiegePhrase(capital, by);
  const city = foreignCityAt(s, army.hex);
  return city === null ? null : citySiegePhrase(city, by);
}

/**
 * What this army has waiting on the next tick, or null when it has nothing — pending or submitted
 * alike (#871).
 *
 * The two differ by transport, not by intent (queuedCost's own rule): neither has executed, and
 * both mean this army has its orders.
 *
 * A queued DISBAND counts too (issue #922, playtest #920 obs 2). #871 scoped this to `move` on
 * the grounds that a disband "says something about the army but not about where it is going" —
 * true, and beside the point: the list answers "which of these still need orders this tick?", and
 * a force queued to disband has its orders in. It is also the row where "idle" misleads most,
 * since after the tick that force will not exist. It gets its own words rather than being folded
 * into the move phrasing, because the two answer different questions.
 *
 * Disband outranks move when a player has somehow queued both: the row has one slot, and a force
 * ceasing to exist is the larger fact about it. Ids are per-kind, so a garrison's disband never
 * matches here (#404).
 */
function queuedActivity(s: AppState, armyId: number): string | null {
  const mine = [...s.pendingOrders, ...s.submittedOrders].filter(
    (o) => (o.type === "move" || o.type === "disband_army") && o.armyId === armyId
  );
  if (mine.some((o) => o.type === "disband_army")) return "queued to disband";
  return mine.length > 0 ? "queued to move" : null;
}

function armyActivity(s: AppState, army: ArmyDto, engagements: Map<string, number>): string {
  // A battle outranks idle/moving (issue #179): opposing armies coexist on a hex mid-battle, and
  // "idle" on a force that took losses last tick is the panel actively misleading the player.
  const loss = engagements.get(engagementKey("army", army.id));
  if (loss !== undefined) {
    // Both facts, not one (issue #661). The siege phrase used to replace "idle" only, and a
    // capital anyone bothered to defend produces a battle every tick — so the branch carrying the
    // ETA was reachable only on an UNDEFENDED capital, the case where it matters least. Playtest
    // #659 measured the cost: a row reading "in battle (−6 last tick)" on a 17-strength army
    // losing 6 a tick, while the suppressed half said "falls in ~30 ticks". Three ticks of life
    // against a thirty-tick siege is the whole decision, and the row withheld it.
    //
    // Battle first: it is the more urgent fact about the same hex, and #179's rule that a force
    // which took losses never reads as anything softer is unchanged. The siege half reuses
    // capitalSiegePhrase verbatim rather than a shorter phrasing of its own, because the Log says
    // the same sentence about the same fact (#537) and two wordings would drift apart.
    const battle = battleActivity(s, army.hex, loss);
    const siege = army.path.length === 0 ? siegePhraseAt(s, army) : null;
    return siege === null ? battle : `${battle} — ${siege}`;
  }
  if (army.path.length === 0) {
    // Standing on an enemy capital is not idling (issue #533): it is half the elimination
    // condition, under way. Below a battle, which is the more urgent fact about the same hex, and
    // below a queued march, which says this force is leaving — it replaces "idle" only, which is
    // exactly the word the playtest read while besieging one for nine ticks.
    // Standing on an enemy capital or city is not idling (issues #533, #755): it is an objective
    // under way. Below a battle, which is the more urgent fact about the same hex, and below a
    // queued march, which says this force is leaving — it replaces "idle" only, which is exactly
    // the word the playtests read while taking one.
    //
    // The subject is repeated on purpose in the capital's sentence (issue #537): every other
    // clause in this row is about the reader's OWN army, and a bare "(2 armies left)" sits in the
    // exact slot a moving army's own "(3 hexes · ~1 tick)" occupies, so it read as the reader's
    // own count. The Log's sentence for the same fact already repeats the subject.
    //
    // "Besieging", not "holding" (issue #559): playtest #558 read the old word as *done* while
    // the hex had not flipped and the grind still had ticks to run. The estimate is the progress
    // indicator the state was missing; the wording and the number are shared with the Log.
    // …and an army with its orders already in is not idle either (issue #871, playtest #868
    // obs 2). The row reports the last EXECUTED state and the queue is a separate list, so both
    // were locally accurate while the question this list exists to answer — with five armies,
    // which still need orders this tick? — could not be answered from it: "idle" covered both
    // "has no orders" and "has an order queued, hasn't moved yet".
    //
    // Below the siege phrase, which says what this army is doing to the hex it stands on right
    // now; the queue is about the tick after. "queued" is the word the orders list directly above
    // already puts on the same order, so one fact is not named two ways (#537).
    return siegePhraseAt(s, army) ?? queuedActivity(s, army.id) ?? "idle";
  }
  const meta = s.meta!;
  const walk = walkTicks(army.path, (h) => terrainAt(s, h), meta.terrainMoveCost, meta.armyMovePointsPerTick);
  const hexes = `${army.path.length} ${army.path.length === 1 ? "hex" : "hexes"}`;
  const march =
    walk === null
      ? `moving (${hexes} left)`
      : `moving (${hexes} · ~${walk.ticks} ${walk.ticks === 1 ? "tick" : "ticks"})`;
  // And what is waiting where it is going (issue #897, playtest #895 obs 1). The plan toolbar
  // names this while the route is being drawn (#886) and then, the moment the order is confirmed,
  // the fact left the product: this row said "moving (46 hexes · ~2 ticks)" and no other surface
  // carried it, so a march under way was told strictly less about its destination than planning
  // it had been. A multi-tick march is precisely when a player re-checks that the road is still
  // clear, and the Legend's own wording — "judged from enemy positions now; they may move" —
  // describes that re-check as the case the warning is for.
  //
  // planThreat, the plan line's own function, against CURRENT state: same question (what would
  // standing here mean), same words, one fact (#537). Null — a clear destination, the common case
  // — adds nothing at all rather than a dash and an empty clause.
  //
  // Only the moving branch. A force that fought last tick is answered by the battle branch above,
  // which names what it is fighting HERE: the more urgent fact about the hex it is on, and #179's
  // rule that such a row never reads as anything softer.
  const threat = planThreat(s, army.path[army.path.length - 1]);
  return threat === null ? march : `${march} — ${threat}`;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/**
 * Pure DOM-from-state: clears `container` and rebuilds it from `s` every
 * call (no framework, no diffing — cheap enough for panel-sized DOM). Meant
 * to be re-run on every store.subscribe notification.
 */
export function renderPanel(
  container: HTMLElement,
  s: AppState,
  cb: PanelCallbacks,
  sendState?: SendState
): void {
  // Captured BEFORE the wipe: the password form preserves its state across the wholesale
  // rebuild (see renderPasswordSection), and the outgoing DOM is the only place it lives.
  const previousPassword = container.querySelector(".password-section") as HTMLDetailsElement | null;
  container.innerHTML = "";

  const meta = s.meta;
  if (!meta) return;

  const myEmpireId = meta.me?.empireId;
  const myEmpire = meta.empires.find((e) => e.id === myEmpireId) ?? null;

  const empireColor = myEmpire?.color ?? "#888888";

  const header = el("div", "panel-header");
  const swatch = el("span", "color-swatch");
  swatch.style.backgroundColor = empireColor;
  const capitalMark = icon(capitalIconSvg, "capital-icon", empireColor);
  // Through empireLabel like every other surface (issue #859, playtest #856 obs 5): with two
  // empires called "Opponent" this header said "Opponent" while the scoreboard a scroll below
  // said "Opponent 9" and every tick story agreed with the scoreboard. #662 settled that the
  // disambiguating number rides along wherever an empire is named — "a name that changes meaning
  // is worse than one that needs a suffix" — and this was the one place it did not.
  const name = el("span", "empire-name", myEmpire === null ? "Unknown empire" : empireLabel(meta, myEmpire.id));
  header.append(swatch, capitalMark, name);
  container.appendChild(header);

  container.appendChild(
    el("p", "treasury", `Treasury: ${(meta.me?.treasury ?? 0).toLocaleString("en-US")}`)
  );

  const report = readEmpireReport(s.lastReport, myEmpireId);
  // The one line that says the empire is shrinking (issue #861, playtest #856 obs 7 and 8).
  //
  // Two defects, one line. The total was interpolated as a plain number, so a losing empire read
  // `Income 1 − Upkeep 8 = -7` — a true minus for the separator and an ASCII hyphen for the
  // total, in the same sentence. And the line was one fixed colour, so the moment the empire
  // started spending more than it earned it went on looking exactly like a healthy ledger.
  const net = report === null ? 0 : report.income - report.upkeep;
  const incomeText =
    report === null
      ? "Income: —"
      : `Income ${report.income} − Upkeep ${report.upkeep} = ${net < 0 ? `−${-net}` : net}`;
  const ledger = el("p", "net-income", incomeText);
  // Zero is not a loss — the empire is holding, and marking it would cry wolf every quiet tick.
  if (net < 0) ledger.classList.add("net-income-negative");
  container.appendChild(ledger);

  // A siege on my OWN capital, above the routine chrome (issue #629). The game already computed
  // this and showed it only to the attacker: playtest #624 watched a defender's client report
  // their army as plain "idle" while the capital fell. Placed here, not on a force row, because
  // it is a fact about the EMPIRE — the defending army may be nowhere near the capital, and
  // hanging the warning off an unrelated row would say something untrue about that force.
  const siege = ownCapitalSiege(s);
  if (siege !== null) {
    container.appendChild(el("p", "siege-warning", ownSiegePhrase(siege)));
  }

  // The same warning for a city of mine (issue #762). One line per besieged city, under the
  // capital's: the capital is the larger loss, and a defender with both under attack should read
  // them in that order. Same element and same styling, because they are the same kind of news.
  for (const city of ownCitySieges(s)) {
    container.appendChild(el("p", "siege-warning", ownCitySiegePhrase(city)));
  }

  // The send's own state travels as an argument rather than through AppState (issue #851): it
  // belongs to the OrderBuilder, which owns the transport, and the store holds what the WORLD
  // says. main.ts re-renders the drawer when it changes, the same way it does for a store change.
  renderOrdersSection(container, s, cb.orders, sendState);

  // One notion of "engaged" for every row below, straight from the latest report — which, since
  // #177, is seeded at login and not only by an in-session tick.
  const engagements = myEngagements(s.lastReport, myEmpireId);

  // The one thing a fallen empire can still do (issue #543). Above the lists, because a player
  // whose empire has fallen has nothing below to read — the founding spec's "Winning" paragraph
  // has always said an eliminated empire "may respawn as a new small empire elsewhere", and
  // until now that was operator-only, so elimination read as spectator of nothing (#363).
  const fallen = myEmpire?.eliminated === true;
  if (fallen) {
    container.appendChild(respawnBlock(cb));
  }

  // Forces and Garrisons are dropped whole for a fallen empire, headings included. Removing only
  // the rows would leave two bare headings over nothing — which is precisely the defect #422 was
  // filed for ("says so in both sections instead of leaving two bare headings"), reintroduced in
  // a new shape. A fallen empire has no forces and no way to get one except the block above.
  if (!fallen) {
  /**
   * " · 2 a tick" — what this force costs every tick (issue #982, a production player's report),
   * or "" when the server never sent the rates. #822's words for a purchase's recurring cost ("and
   * 2 a tick"), so one fact keeps one phrasing (#537); a clause on the strength it is priced from
   * rather than a line of its own, because a phone's row height is already spent (#833). The
   * sim's per-force ceiling, so the rows add up to the ledger's Upkeep above.
   */
  const upkeepClause = (kind: "army" | "garrison", strength: number): string => {
    const upkeep = standingUpkeep(meta, kind, strength);
    return upkeep === null ? "" : ` · ${upkeep.toLocaleString("en-US")} a tick`;
  };

  container.appendChild(el("h3", "panel-section-title", "Forces"));
  const forcesList = el("ul", "forces-list");
  // Numbered by position in the id-sorted list rather than shown by hex id: a raw hex id is not
  // something a player can act on, while "Army 2" is stable enough to refer to between ticks.
  const armies = [...(meta.me?.armies ?? [])].sort((a, b) => a.id - b.id);
  armies.forEach((army) => {
    const label = forceLabel("army", armies, army.id);
    const row = el("li", "army-row");
    const move = moveButton(`Move ${label}`, () => cb.onMoveArmy(army.id, army.hex));
    const disband = disbandButton(
      `Disband ${label}`,
      disbandConfirm(label, army.strength),
      () => cb.onDisbandArmy(army.id)
    );
    row.append(
      icon(armyIconSvg, "row-icon", empireColor),
      el("span", "army-label", `${label} — ${army.strength} str${upkeepClause("army", army.strength)} — ${armyActivity(s, army, engagements)}`),
      move,
      disband
    );
    // `kind` is what disambiguates, not the id: ids are per-kind, so army 20 and garrison 20
    // can both exist and must not light each other up.
    row.classList.toggle("selected", s.selection?.kind === "army" && s.selection.id === army.id);
    row.addEventListener("click", () => cb.onArmyTap(army.id, army.hex));
    forcesList.appendChild(row);
  });
  if (armies.length === 0) {
    forcesList.appendChild(
      emptyForceRow(
        "armies",
        fallen
          ? null
          : {
              verb: "Recruit",
              strength: RECRUIT_STRENGTH,
              cost: orderCost({ type: "recruit", strength: RECRUIT_STRENGTH }, meta)
            }
      )
    );
  }
  container.appendChild(forcesList);

  container.appendChild(el("h3", "panel-section-title", "Garrisons"));
  const garrisonsList = el("ul", "garrisons-list");
  const garrisons = [...(meta.me?.garrisons ?? [])].sort((a, b) => a.id - b.id);
  garrisons.forEach((garrison) => {
    const label = forceLabel("garrison", garrisons, garrison.id);
    const row = el("li", "garrison-row");
    const disband = disbandButton(
      `Disband ${label}`,
      disbandConfirm(label, garrison.strength),
      () => cb.onDisbandGarrison(garrison.id)
    );
    // Garrisons have no idle/moving text to replace — a battle simply adds the one activity a
    // garrison can have.
    const loss = engagements.get(engagementKey("garrison", garrison.id));
    const activity = loss !== undefined ? ` — ${battleActivity(s, garrison.hex, loss)}` : "";
    // Where it stands (issue #904, playtest #903 obs 1). This was the one force row with no
    // location at all — the tick story places the build, the army row names what it is besieging,
    // the city row gives distance and bearing, and two garrisons read identically with Disband as
    // the only action on the row. A garrison is defined by its position: it never moves, it
    // defends the hex it is on, and it anchors supply around that hex.
    //
    // The Cities list's own words, from the same helper, so one fact is not described two ways
    // (#537) — and before the activity, because the place is what identifies WHICH garrison the
    // row is about while the activity is what is happening to it.
    // `?? 0` matches the Cities list's own call below: no empire id means no capital lookup
    // succeeds and the helper returns "", which is the silence this row wants.
    const where = placeOfHex(meta, myEmpireId ?? 0, garrison.hex);
    const place = where === "" ? "" : ` — ${where}`;
    row.append(
      icon(garrisonIconSvg, "row-icon", empireColor),
      el("span", "garrison-label", `${label} — ${garrison.strength} str${upkeepClause("garrison", garrison.strength)}${place}${activity}`),
      disband
    );
    row.classList.toggle("selected", s.selection?.kind === "garrison" && s.selection.id === garrison.id);
    row.addEventListener("click", () => cb.onGarrisonTap(garrison.id, garrison.hex));
    garrisonsList.appendChild(row);
  });
  if (garrisons.length === 0) {
    garrisonsList.appendChild(
      emptyForceRow(
        "garrisons",
        fallen
          ? null
          : {
              verb: "Garrison",
              strength: GARRISON_STRENGTH,
              cost: orderCost({ type: "garrison", hex: 0, strength: GARRISON_STRENGTH }, meta)
            }
      )
    );
  }
  container.appendChild(garrisonsList);
  }

  // Cities I hold (round-7 spec §2). Only mine, and only when there are any — the section is a
  // list of things to act on, and an empty one would be a heading that says nothing. Tapping a
  // row centres the map, the garrison row's own affordance, because "where is it" is the question
  // a name alone leaves open.
  //
  // The row is a real <button> (issue #688): it shipped as a bare <li> with a click handler, which
  // no Tab stop and no screen reader could reach, and it is the ONLY affordance for finding a city
  // you hold — the list gives no coordinates and the discovery story scrolls out of the Log. A
  // native button gets Enter, Space and the focus ring from the platform, which a role/tabindex
  // pair would each have to re-implement, and it is what every other acting control in this panel
  // already is. The aria-label names the verb, as Move and Disband do; the name alone is a noun.
  // Every DISCOVERED city, not only mine (issue #705, playtest #704). It listed just the player's
  // own, which meant the one player who most needs to know where a city is — the one holding none
  // — got no list at all, and surveying what was out there meant zooming in and panning a 200x140
  // map by hand. The scoreboard says "Opponent 4 — 1,068 hexes · 1 city" and never which.
  //
  // Nothing new reaches the client for this: `meta.cities` has carried every discovered city and
  // its owner since round 7, and only discovered ones are ever on the wire, so none of this is a
  // leak. #689's own comment in legend.ts had already named the hole — "a player weighing a march
  // on a NEUTRAL city holds none and so sees no city row".
  //
  // The tab is about your empire and this list is not, which is the one objection worth answering:
  // the scoreboard directly below is about everyone else too, so a survey of the board is not
  // foreign to this tab. What is deliberately NOT done is duplicating the names into the
  // scoreboard rows — they would repeat this list and grow a row that is read at a glance.
  const cities = meta.cities ?? [];
  if (cities.length > 0) {
    // What every city is worth, stated ONCE (issue #875, playtest #869 obs 2). `cityIncomePerTick`
    // is a world constant, not a per-city figure, so the row-level suffix was the same ~25
    // characters repeated once per city — eight copies on a full list, and at 320px part of what
    // pushes a row onto a third line. Folded into the caption rather than given a line of its own,
    // because the whole point is the vertical space. Still silent when the server did not send the
    // numbers (#231/#689): a caption may no more guess a figure than a row could.
    const cityWorth = cityIncomePerTick(meta);
    container.appendChild(
      el("h3", "panel-section-title", cityWorth === null ? "Cities" : `Cities — ${cityWorth} a tick each`)
    );
    const cityList = el("ul", "cities-list");
    // What a player can act on, first: their own, then the unclaimed — which a march can simply
    // take — then rivals'. Within a group by name, so the order does not move between renders.
    // The ordering IS the answer to "where do I look first", which is what the issue asks for.
    const rank = (c: CityMeta): number =>
      c.ownerEmpireId === meta.me?.empireId ? 0 : c.ownerEmpireId === 0 ? 1 : 2;
    for (const city of [...cities].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))) {
      const row = el("li", "city-row");
      // Whose it is — for EVERY row, mine included (issue #909, playtest #908 obs 1). Ownership
      // used to be signalled by omission: a rival's row named its holder, an unclaimed row said
      // "unclaimed", and my own row said nothing at all, leaving the reader to induce "the ones
      // with nobody's name are mine". That rule is unlearnable for the player who holds no city
      // yet — every row carries a name, so there is no contrast to notice it from — and it
      // becomes legible on the tick they take their first city, which is the moment they least
      // need telling. The panel already marks the reader's own scoreboard row "(you)" rather than
      // trusting an absence.
      //
      // "yours" is the word, not a new one: the idle pill under a tap has read
      // "Aldermoor — yours · 10 a tick" since #700, and two surfaces describing one fact must
      // describe it the same way (#537). It sits in the holder slot beside "unclaimed" — the
      // slot's question is "whose is it", and now every row answers it.
      //
      // 0 is the owner plane's own "nobody" and is never looked up as an empire: `empireLabel`
      // would print "Empire 0". Everyone else goes through empireLabel, so two rivals sharing a
      // display name are told apart here the way they are everywhere else (#662).
      const holder =
        city.ownerEmpireId === meta.me?.empireId
          ? "yours"
          : city.ownerEmpireId === 0
            ? "unclaimed"
            : empireLabel(meta, city.ownerEmpireId);
      // How far away it is, in the Log's own words from the same helper (issue #804, playtest #803
      // obs 1). For a small empire the choice between cities IS the distance, and the list gave
      // holder and income but nothing to plan a march with — a player had to select an army and
      // aim it at a candidate hex just to learn a city was 37 hexes out. Empty when there is no
      // capital to measure from: an invented distance would be worse than the silence.
      const where = placeFromCapital(meta, meta.me?.empireId ?? 0, city.hex);
      // Only what VARIES between rows (issue #875): #689's number is the same on every one of
      // them and now sits in the caption above.
      const suffix = [holder, where === "" ? null : where].filter((x) => x !== null && x !== "").join(" · ");
      const label = suffix === "" ? city.name : `${city.name} — ${suffix}`;
      const button = el("button", "city-btn");
      button.type = "button";
      // The action first, then what the row shows: an aria-label REPLACES the element's text for
      // a screen reader, so anything the label leaves out is hidden from exactly the users #688
      // was filed for — the holder included, not only #689's number.
      const action = `Show ${city.name} on the map`;
      button.setAttribute("aria-label", suffix === "" ? action : `${action} — ${suffix}`);
      button.append(el("span", "city-label", label));
      button.addEventListener("click", () => cb.onCenterHex(city.hex));
      row.append(button);
      cityList.appendChild(row);
    }
    container.appendChild(cityList);
  }

  container.appendChild(el("h3", "panel-section-title", "Scoreboard"));
  const scoreList = el("ul", "scoreboard");
  // The living only, then one line counting the dead (issue #805, Georg's ruling). #773 struck a
  // dead empire through and kept it, and nothing ever retired it: every respawn added a 0-hex row
  // for good, so dev read 10 rows for 6 living empires after a day (#854) — the respawned player's
  // own past lives, on the surface the Legend calls bragging rights. Presentation only: meta still
  // carries every empire, and a living row and its place in the ranking are exactly as before.
  const byAreaDesc = meta.empires.filter((e) => !e.eliminated).sort((a, b) => b.area - a.area);
  const fallenCount = meta.empires.length - byAreaDesc.length;
  for (const empire of byAreaDesc) {
    // Which row is mine (issue #773). Every living row rendered identically, and the only cue was
    // the colour dot — aria-hidden, and on a phone two small circles a thumb from the name. Worst
    // right after a respawn, where several rivals share a display name and the player's own old,
    // struck-through empire is "me" in a different sense (playtest #771).
    //
    // meta.me's id, not a name match: after a respawn the empire I command is a NEW id, and the
    // one I used to be is a different row that is not mine to act with.
    const isMine = empire.id === myEmpireId;
    const row = el("li", "scoreboard-row" + (isMine ? " mine" : ""));
    const dot = el("span", "color-dot");
    dot.style.backgroundColor = empire.color;
    // Decoration, once the label beside it is unambiguous (issue #662): colour is not information
    // a screen reader can use, and announcing a swatch next to the name it duplicates is noise.
    // Hiding it is the accessible answer; the disambiguation lives in the text, where every
    // reader gets it.
    dot.setAttribute("aria-hidden", "true");
    // Name the unit (#472). Three bare integers left the Empire tab with territory denominated
    // nowhere in it — the only place it was spelled out is the Log's "+0 / −0 hexes", so the
    // score's meaning was inferable from a different tab rather than stated here. Per-row rather
    // than a section caption, in the voice of the "Army 1 — 92 str" rows just above, so any
    // single row carries the fact.
    //
    // The unit and nothing more: whether a bigger number is WINNING is #432's question, and it
    // waits on a ruling this task deliberately does not pre-empt.
    // Cities are the round-7 prize, so the row that says how an empire is doing names them
    // beside its ground. Omitted entirely at zero rather than shown as "· 0 cities": a pre-epic
    // world's scoreboard must read exactly as it did, and an empire holding none is told that by
    // the absence, the same way a force-less empire's rows simply are not there.
    const cityCount = empire.cities ?? 0;
    const cities = cityCount > 0 ? ` · ${cityCount} ${cityCount === 1 ? "city" : "cities"}` : "";
    const label = el(
      "span",
      "scoreboard-label",
      // Labelled, not raw (issue #662): three empires called "Opponent" made three rows that
      // read identically, distinguished only by a colour dot that says nothing aloud. The cities
      // suffix rides on the labelled name — both halves of this row answer "how is that empire
      // doing", and #662's disambiguation has to reach the whole answer.
      // The marker is in the TEXT as well as the weight, the rule #662 applied to this same
      // scoreboard: colour is not information a screen reader can use, and a bold row says
      // nothing aloud. Last, after the cities suffix, so the row still reads as one answer to
      // "how is that empire doing" with the identification appended rather than interrupting it.
      `${empireLabel(meta, empire.id)} — ${empire.area.toLocaleString("en-US")} ${empire.area === 1 ? "hex" : "hexes"}${cities}${isMine ? " (you)" : ""}`
    );
    row.append(dot, label);
    scoreList.appendChild(row);
  }
  // No dot, no "(you)": the line is nobody's row. A player's own dead empire — before or after
  // "Start again" — is counted here like any other; the fallen section above is what tells them.
  // Absent entirely when nobody has fallen.
  if (fallenCount > 0) {
    scoreList.appendChild(
      el("li", "scoreboard-fallen", `${fallenCount} fallen ${fallenCount === 1 ? "empire" : "empires"}`)
    );
  }
  container.appendChild(scoreList);

  // Account settings LAST (issue #900, playtest #898 obs 1). They used to sit here-ish at the top,
  // between the ledger and everything a tick changes, and in landscape (844x390) the drawer body
  // has 329px of height: 88px of it — 27% of the viewport — went to two controls a player touches
  // once ever, before the first Forces row appeared. A defender under siege had to scroll past a
  // password form to learn it. Portrait has the height to absorb the ordering and did not show
  // this; a short viewport does not, and the panel runs 3.9 screens there.
  //
  // Below the scoreboard rather than merely below Forces: everything above answers "what happened
  // this tick and what can I do about it", which is what the tab is opened for, and these two
  // answer neither. They stay in the same scroll — a settings sub-view would be a second place to
  // look for something a player already finds by scrolling to the end — and keep their own DOM
  // and wording exactly as they were. Order is the whole change.
  renderPasswordSection(container, cb, previousPassword);
  renderLogoutSection(container, cb);
  renderNotifySection(container, s);
}

/**
 * The "Change password" details-section (round-6 Task 5): current/new/confirm, inline status.
 * The panel rebuilds wholesale on every store notify, so this section PRESERVES its open state,
 * field values, and status text across re-renders by reading them off the outgoing DOM first —
 * a WS tick landing mid-typing must not eat the form (pinned in ui.test.ts).
 */
function renderPasswordSection(
  container: HTMLElement,
  cb: PanelCallbacks,
  previous: HTMLDetailsElement | null,
): void {
  const keep = {
    open: previous?.open ?? false,
    current: (previous?.querySelector(".pw-current") as HTMLInputElement | null)?.value ?? "",
    next: (previous?.querySelector(".pw-new") as HTMLInputElement | null)?.value ?? "",
    confirm: (previous?.querySelector(".pw-confirm") as HTMLInputElement | null)?.value ?? "",
    status: previous?.querySelector(".pw-status")?.textContent ?? "",
    statusError: previous?.querySelector(".pw-status")?.classList.contains("pw-error") ?? false,
  };

  const section = el("details", "password-section");
  section.open = keep.open;
  const summary = el("summary", "password-summary", "Change password");
  section.appendChild(summary);

  // A visible <label> tied to its field by id, exactly as #812 settled it for the login form —
  // "a placeholder is gone the moment a player types, several readers never announce it at all"
  // (issue #927, playtest #926 obs 1). Three consecutive password boxes is the worst case of it:
  // a reader announced "password, password, password", and a sighted player tabbing back to check
  // one had nothing left to tell them apart. Labelled rather than aria-labelled so the name is on
  // screen too, and so a tap on the word focuses the field it names.
  //
  // The placeholder stays as the supplementary hint it should always have been.
  //
  // `required` and `minlength` carry the constraint into the accessibility tree — a reader now
  // says "required", and the 8-character rule is on the field rather than only in prose that
  // disappears on focus. They do NOT enforce anything here: these inputs are not inside a <form>
  // and the submit is type=button, so no constraint validation ever runs. What enforces it is the
  // empty check on the click below and the server's own answer.
  const fields: HTMLInputElement[] = [];
  const input = (cls: string, labelText: string, placeholder: string, value: string): HTMLInputElement => {
    const label = el("label", "pw-label", labelText);
    label.htmlFor = cls;
    const field = el("input", cls) as HTMLInputElement;
    field.type = "password";
    field.id = cls;
    field.placeholder = placeholder;
    field.autocomplete = cls === "pw-current" ? "current-password" : "new-password";
    field.required = true;
    field.value = value;
    section.append(label, field);
    fields.push(field);
    return field;
  };
  const current = input("pw-current", "Current password", "Current password", keep.current);
  const next = input("pw-new", "New password", "At least 8 characters", keep.next);
  // setAttribute rather than `next.minLength = 8`: a bare 8 in this file's CODE is the garrison
  // rate per point of strength, and no-hardcoded-costs.test.ts rightly refuses it there (#439).
  // This is a character count in an attribute value, which that guard already treats as text —
  // the same way the placeholder beside it has always been allowed to say "8".
  next.setAttribute("minlength", "8");
  const confirm = input("pw-confirm", "Repeat new password", "Repeat new password", keep.confirm);

  const submit = el("button", "pw-submit", "Change password") as HTMLButtonElement;
  submit.type = "button";
  const status = el("p", "pw-status", keep.status);
  status.classList.toggle("pw-error", keep.statusError);

  submit.addEventListener("click", () => {
    // An empty form is empty, not short (issue #927, the playtest's own aside): submitting three
    // blank boxes used to spend a round trip to come back "must be at least 8 characters" — the
    // server's length rule applied to a form nobody had filled in. The mismatch check below
    // already establishes that this form answers what it can answer itself.
    if (fields.some((field) => field.value === "")) {
      status.textContent = "Fill in all three fields.";
      status.classList.add("pw-error");
      return;
    }
    if (next.value !== confirm.value) {
      status.textContent = "New passwords do not match.";
      status.classList.add("pw-error");
      return;
    }
    submit.disabled = true;
    cb.onChangePassword(current.value, next.value)
      .then(() => {
        status.textContent = "Password changed.";
        status.classList.remove("pw-error");
        current.value = "";
        next.value = "";
        confirm.value = "";
      })
      .catch((err: unknown) => {
        status.textContent = String(err instanceof Error ? err.message : err);
        status.classList.add("pw-error");
      })
      .finally(() => {
        submit.disabled = false;
      });
  });

  // The labels are appended by `input` as each field is built, so this only has to place what is
  // left — appending the fields again here would move them below their own labels.
  section.append(submit, status);
  container.appendChild(section);
}

/**
 * "Log out" (issue #918, playtest #917 obs 1).
 *
 * `POST /auth/logout` has cleared the session cookie since the MVP and nothing in the client ever
 * called it: on a shared or borrowed phone the only way to stop being logged in as one player was
 * to clear site data for the origin. This is a game played among friends on each other's devices,
 * so that is the ordinary case, not an edge one.
 *
 * Beside Change password, in the same family and the same scroll — the two controls about the
 * ACCOUNT rather than the empire, which #900 put below everything the tab is opened for. A real
 * <button> like every other acting control here (#688), with the same inline status the password
 * form uses rather than a modal (round-6 Task 5's pattern).
 *
 * No confirmation step: logging out costs a player nothing but a login, and a confirm dialog on
 * the one control that exists for handing the phone back is friction in exactly the wrong place.
 * The button stays disabled only while the request is in flight; on success the view is replaced
 * by the login form, so there is nothing left to re-enable.
 */
function renderLogoutSection(container: HTMLElement, cb: PanelCallbacks): void {
  const section = el("div", "logout-section");
  const button = el("button", "logout-btn", "Log out") as HTMLButtonElement;
  button.type = "button";
  const status = el("p", "logout-status", "");

  button.addEventListener("click", () => {
    button.disabled = true;
    status.textContent = "";
    cb.onLogout().catch((err: unknown) => {
      // Said, not swallowed: a session the server did not clear is the one outcome this control
      // must never report as success.
      status.textContent = String(err instanceof Error ? err.message : err);
      button.disabled = false;
    });
  });

  section.append(button, status);
  container.appendChild(section);
}

/**
 * The "Notify me about attacks" toggle (round-6 Task 7). Renders NOTHING when the server has no
 * VAPID key (push not configured) or the browser cannot do push — an inert toggle would be a
 * promise the stack cannot keep. Checked state is restored from the live PushManager
 * subscription, not from local storage: the subscription IS the state.
 */
function renderNotifySection(container: HTMLElement, s: AppState): void {
  const vapidKey = s.meta?.vapidPublicKey;
  if (!vapidKey || !pushSupported()) return;

  const section = el("div", "notify-section");
  const label = el("label", "notify-label");
  const toggle = el("input", "notify-toggle") as HTMLInputElement;
  toggle.type = "checkbox";
  toggle.disabled = true; // until the restore below answers
  const text = el("span", "notify-text", "Notify me about attacks");
  const status = el("p", "notify-status", "");
  label.append(toggle, text);
  section.append(label, status);
  container.appendChild(section);

  void currentSubscription().then((sub) => {
    toggle.checked = sub !== null;
    toggle.disabled = false;
  });

  toggle.addEventListener("change", () => {
    status.textContent = "";
    status.classList.remove("notify-error");
    toggle.disabled = true;
    const done = (): void => {
      toggle.disabled = false;
    };
    if (toggle.checked) {
      enablePush(vapidKey)
        .then(() => {
          // Device-neutral on purpose: under #259's current one-send-per-account rule the buzz
          // lands on the account's OLDEST subscription, which may not be this device. Whichever
          // way Georg rules on multi-device fan-out, this sentence stays true.
          status.textContent = "Notifications on — attacks will buzz you.";
        })
        .catch((err: unknown) => {
          // The player said no (or the browser did): revert and say why, never pretend. Known
          // browser-side failures become actionable hints, unknown ones pass through (#333).
          toggle.checked = false;
          status.textContent = pushErrorHint(err);
          status.classList.add("notify-error");
        })
        .finally(done);
    } else {
      disablePush()
        .then(() => {
          status.textContent = "Notifications off.";
        })
        .catch((err: unknown) => {
          status.textContent = String(err instanceof Error ? err.message : err);
          status.classList.add("notify-error");
        })
        .finally(done);
    }
  });
}
