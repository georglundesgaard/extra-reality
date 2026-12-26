import cancelIconSvg from "../assets/cancel.svg?raw";
import confirmIconSvg from "../assets/confirm.svg?raw";
import garrisonIconSvg from "../assets/garrison.svg?raw";
import legendIconSvg from "../assets/legend.svg?raw";
import moveIconSvg from "../assets/move.svg?raw";
import recruitIconSvg from "../assets/recruit.svg?raw";
import submitIconSvg from "../assets/submit.svg?raw";
import undoIconSvg from "../assets/undo.svg?raw";
import type { Mode } from "../orders";
import { hexCenter } from "../hexgeo";
import { hexDistance, placeOfHex } from "./place";
import type { Meta } from "../net";
import type { OrderBuilder } from "../orders";
import type { Store } from "../store";
import { canAfford, orderCost, orderUpkeep } from "../cost";
import { isCompact, toolbarControls } from "./toolbarLayout";
import { mountHintAboveToolbar } from "./hints";
import type { ToolbarControl } from "./toolbarLayout";
import armyIconSvg from "../assets/army.svg?raw";
import { GARRISON_STRENGTH, ownsCapital, RECRUIT_STRENGTH, REINFORCE_STRENGTH } from "../orders";
import { armyLabel, cityAt, planArmyLabel, planThreat, routeSummary, whatHoldsHex } from "./orders";
import type { OrderDto } from "../net";

/**
 * How long the recruit acknowledgment stays up. Longer than the path-error hint's 2500ms on
 * purpose: that one flashes to explain why nothing happened, this one is information a player is
 * meant to READ — what was bought, what it cost, and where it lands.
 */
const ACTION_HINT_MS = 5000;

/**
 * How many hexes across Home shows, on every viewport (issue #857).
 *
 * It used to be a fixed 6 px/hex, which is an ABSOLUTE zoom standing in for a relative idea —
 * "you can see your whole starting area". Measured on the shipped world (200 × 150): at 390 px
 * that is 33 % of the world's width, a genuinely local view; at 1280 px it is **107 %**, the whole
 * world and then some. Home on a desktop therefore showed exactly what the login view already
 * showed, and the tutorial's "this coloured area is your empire" had nothing to point at
 * (playtest #856).
 *
 * Past 100 % it is worse than useless: `Camera.clamp` centres the MAP once the viewport is wider
 * than the world, so the requested capital is discarded outright and every empire gets the same
 * picture.
 *
 * 65 is what a 390 px phone showed at the old constant — 390 / 6 exactly. The one viewport where
 * the fixed scale meant what it said becomes the definition, so the phone's Home is unchanged to
 * the pixel and every wider screen is brought into line with it.
 */
export const HOME_HEXES_ACROSS = 65;

/**
 * What manual path mode asks for, in the two states a player can be in when it is on (#497).
 *
 * Manual mode wants adjacent-hex waypoint taps, one at a time, but every standing instruction
 * read "tap a destination" regardless — and following THAT produced nothing at all: no route, no
 * error, Confirm still disabled, because the mode was quietly waiting for a neighbouring hex
 * (playtest #496 obs 2). #185's rule applies here as much as to garrison mode: the one
 * instruction on screen must match the mode.
 */
const MANUAL_PATH_SELECT_HINT = "Manual path: select an army, then step it one adjacent hex at a time";
const MANUAL_PATH_EXTEND_HINT = "Manual path: choose an adjacent hex to extend the route, then Confirm";

/**
 * Narrow slice of MapRenderer's API the toolbar needs (just enough to paint
 * the in-progress move path overlay), kept separate from map.ts so this
 * module — and its tests — never have to pull in Pixi.
 */
export interface OverlayHost {
  setOverlay(hexes: number[], style: "path" | "target"): void;
}

/**
 * What renderToolbar hands back so the app can push in state the toolbar cannot derive for
 * itself. The zoom cluster's enabled state is the only such state: it depends on Camera.scale,
 * which changes on every pan/pinch/animation frame without any store notification, so the
 * store-driven render() below can never see it.
 */
export interface ToolbarHandle {
  /** Enables/disables − and + to match whether the camera has anything left to zoom (issue #421). */
  setZoomLimits(limits: { atMin: boolean; atMax: boolean }): void;
}

export interface ToolbarDeps {
  store: Store;
  builder: OrderBuilder;
  overlay: OverlayHost;
  onZoomIn(): void;
  onZoomOut(): void;
  onHome(): void;
  onToggleLegend(): void;
  /** Re-opens the guided first-steps tutorial (Task 7) — fires Tutorial's "reopened" event. */
  onReopenTutorial(): void;
}

/**
 * Icon (from client/src/assets, CC BY 3.0 — see CREDITS.md) sized 20px via
 * .toolbar-icon, `fill="currentColor"` so it inherits the button's text
 * color, plus a visible text label kept alongside it for accessibility
 * (no icon-only buttons).
 */
function createIcon(svg: string, className: string): HTMLSpanElement {
  const icon = document.createElement("span");
  icon.className = className;
  icon.innerHTML = svg;
  icon.setAttribute("aria-hidden", "true");
  return icon;
}

interface ToolbarButton {
  btn: HTMLButtonElement;
  label: HTMLSpanElement;
}

function createButton(icon: string, label: string, onClick: () => void): ToolbarButton {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "toolbar-btn";
  btn.append(createIcon(icon, "toolbar-icon"));
  const labelEl = document.createElement("span");
  labelEl.className = "toolbar-label";
  labelEl.textContent = label;
  btn.append(labelEl);
  btn.addEventListener("click", onClick);
  return { btn, label: labelEl };
}

/** A 44px, icon-only, aria-labelled button for the zoom cluster (+/−/⌂). */
function createZoomButton(symbol: string, ariaLabel: string, onClick: () => void): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "zoom-btn";
  btn.textContent = symbol;
  btn.setAttribute("aria-label", ariaLabel);
  btn.addEventListener("click", onClick);
  return btn;
}

/** The cluster plus the two buttons whose enabled state the camera drives (see ToolbarHandle). */
function buildZoomCluster(
  deps: Pick<ToolbarDeps, "onZoomIn" | "onZoomOut" | "onHome" | "onReopenTutorial">
): { cluster: HTMLDivElement; zoomInBtn: HTMLButtonElement; zoomOutBtn: HTMLButtonElement } {
  const cluster = document.createElement("div");
  cluster.className = "zoom-cluster";
  const zoomInBtn = createZoomButton("+", "Zoom in", deps.onZoomIn);
  const zoomOutBtn = createZoomButton("−", "Zoom out", deps.onZoomOut);
  cluster.append(
    zoomInBtn,
    zoomOutBtn,
    createZoomButton("⌂", "Home", deps.onHome),
    createZoomButton("?", "Show tutorial", deps.onReopenTutorial)
  );
  return { cluster, zoomInBtn, zoomOutBtn };
}

/**
 * Path hexes (for the "path" overlay style) the current mode implies, per render().
 *
 * Routing IN PROGRESS only. A queued route at rest is drawn by map.ts's route layer, which knows
 * about per-tick notches and the destination marker; the old idle fallback here drew the same
 * route a second time, and two layers drawing one route is how one of them goes stale.
 */
function overlayPath(mode: Mode): number[] {
  if (mode.kind === "dest") return mode.path;
  if (mode.kind === "path") return mode.hexes;
  return [];
}

/** Target hex (for the "target" overlay style) the current mode implies — only set in dest mode
 *  once a route has been found. Exported so main.ts's path-error red flash (see onPathError) can
 *  restore the correct "target" overlay once the flash ends, without duplicating this logic. */
export function overlayTarget(mode: Mode): number[] {
  return mode.kind === "dest" && mode.goal !== null ? [mode.goal] : [];
}

/**
 * Whether the floating move hint should show: the player has picked an army and is being asked
 * for the next thing — a destination in dest mode, the first waypoint in a manual path — and
 * nothing more urgent is already occupying that spot on screen.
 *
 * Suppressed once the plan has started (the hint's job is done — extend or Confirm is the next
 * step), in every other mode, and while a path error is flashing: the hint and the error render
 * in the same place, and "No land route" is the more useful of the two to read.
 *
 * Path mode was left out until #497, and it is the mode that needed it most: on a phone the
 * in-bar hint is not even in path mode's compact control set (toolbarLayout), so this was the
 * only surface left — and it was silent while the mode waited for an adjacent tap the player had
 * never been told about (playtest #496 obs 2).
 */
export function moveHintVisible(mode: Mode, pathErrorShowing: boolean): boolean {
  if (pathErrorShowing) return false;
  if (mode.kind === "dest") return mode.goal === null;
  if (mode.kind === "path") return mode.hexes.length === 0;
  return false;
}

/** What that hint says — the gesture the current mode is actually waiting for. */
export function moveHintText(mode: Mode): string {
  if (mode.kind === "path") return MANUAL_PATH_EXTEND_HINT;
  if (mode.kind === "dest") return "Choose a destination — then Confirm.";
  return "";
}

/**
 * Floating toolbar driving an OrderBuilder: Move is a hint label (actual
 * army selection happens by tapping the army on the map or a panel force
 * row), Garrison/Recruit start their respective actions, Undo/Confirm/
 * Cancel manage an in-progress route (dest mode: tap-to-route via
 * findPath; path mode, behind the Manual path toggle: tap-adjacent-hex
 * waypoints), plus a zoom cluster (+/−/⌂, see buildZoomCluster) driving the
 * camera via deps.onZoomIn/onZoomOut/onHome.
 *
 * There is no manual Submit step: Confirm (and garrison taps, Recruit, and
 * disband) queue their order and immediately submit the full set — see
 * OrderBuilder.confirm/send. The status line reflects the outcome instead:
 * submittedOrders.length while sendState is idle/sending, or a "Not sent"
 * + Retry banner while sendState is "failed" (submit() guarantees a failed
 * send leaves the queue intact, so Retry just re-sends it).
 *
 * Re-renders its enabled/active state from `deps.store`/`deps.builder.mode`
 * /`deps.builder.sendState` whenever any of them changes. Styling lives in
 * styles.css (.toolbar / .toolbar-btn / .zoom-btn / :disabled / .active)
 * rather than inline styles, so it participates in the mobile/desktop
 * layout rules.
 */
/**
 * The reinforce refusal, in its three lengths (issue #827, Georg's #830 ruling).
 *
 * `full` is the SERVER's own sentence, which is what the accessible name says and what the Log
 * prints when the order is refused — one fact, one wording (#537). `short` is what fits on the
 * button beside the verb on a desktop row that #479 fixed at one line. `sentence` is the phone's
 * answer: subject-first per #430, because on a 390px bar the words cannot ride on the button at
 * all without costing a row of map (measured: 110px -> 160px), so they ride above the bar instead
 * and have to name their own subject.
 */
/** The recruit refusal (issue #993): the capital is lost, so the sim refuses the order. `full` is
 *  the accessible name's reason, `short` what fits on the button beside the verb (#830's length),
 *  and `sentence` the phone's words above the bar (issue #1005), subject-first like Reinforce's. */
export const RECRUIT_BLOCKED = {
  full: "your capital is lost",
  short: "capital lost",
  sentence: "Recruit: your capital is lost"
} satisfies BlockedReason;

export const REINFORCE_BLOCKED = {
  full: "the army must be at your capital",
  short: "at capital",
  sentence: "Reinforce: march this army to your capital first"
} satisfies BlockedReason;

/** Why a purchase control is off, told the same way on every surface it reaches (issue #1008). */
export interface BlockedReason {
  full: string;
  short: string;
  /** The phone's sentence above the bar. Never optional: on a phone a blocked button is icon-only
   *  (#830), so without it the reason reaches no one who can see the screen (issue #1020). */
  sentence: string;
}

/** An eliminated empire's refusal (issues #381, #1008), on every purchase control. It outranks
 *  #993's "capital lost" — a fallen empire's capital is lost by definition. `short` is one
 *  character longer than "capital lost", within the desktop row's #972 budget.
 *
 *  Its sentence is the in-bar hint's own words, and it is said ONCE however many buttons it blocks
 *  (the hint dedupes): one fact, one line (#537). #1008 gave it none, believing that hint already
 *  said it on a phone — but the compact control set never shows the in-bar hint, so an eliminated
 *  seat saw two grey icons and no reason anywhere (issue #1020). */
export const FALLEN_BLOCKED = {
  full: "your empire has fallen",
  short: "empire fallen",
  sentence: "Your empire has fallen."
} satisfies BlockedReason;

export function renderToolbar(el: HTMLElement, deps: ToolbarDeps): ToolbarHandle {
  const { store, builder, overlay } = deps;

  const bar = document.createElement("div");
  bar.className = "toolbar";

  const moveHint = document.createElement("span");
  moveHint.className = "toolbar-hint";
  const moveHintIcon = createIcon(moveIconSvg, "toolbar-icon");
  moveHint.append(moveHintIcon);
  const moveHintLabel = document.createElement("span");
  moveHint.append(moveHintLabel);

  // The two actions that cost money. Their strength is fixed here; their PRICE is whatever the
  // server's tuning says it is, read off meta on every render (#186) — the player could otherwise
  // only learn it by subtracting treasuries across a tick.
  const recruitOrder: OrderDto = { type: "recruit", strength: RECRUIT_STRENGTH };
  const garrisonOrder = (): OrderDto => ({ type: "garrison", hex: 0, strength: GARRISON_STRENGTH });
  // The third one (issue #709, Georg's ruling on PR #710): reinforce buys strength for an army
  // already standing at the capital. It rides here with Recruit and Garrison rather than on the
  // drawer's army row because that is where this product puts an action that costs money — the
  // pattern already exists and matching it costs the row nothing. `armyId` is filled in per
  // render from the selection; the price does not depend on it.
  const reinforceOrder = (armyId: number): OrderDto =>
    ({ type: "reinforce", armyId, amount: REINFORCE_STRENGTH });

  const garrisonAction = createButton(garrisonIconSvg, "Garrison", () => builder.beginGarrison());
  // Garrison commits inside OrderBuilder (the hex tap), not on a button press, so it reports back
  // through this seam. Assigned like onModeChange/onSendStateChange are, just below.
  builder.onGarrisonPlaced = (hex) => {
    const text = garrisonAcknowledgment(hex);
    if (text !== null) showActionHint(text);
  };

  // What the enemy force under an idle tap is worth (issue #503). Same pill as the purchase
  // acknowledgments: this is information the player is meant to READ, not an error and not a
  // thing they did — and it is the only surface in the client that reports a force that is not
  // theirs. The builder decides that a foreign force was tapped; the wording is here, next to
  // every other string this bar owns.
  builder.onForceInspect = (hex) => {
    // Both facts when the hex carries both (issue #700): what stands there decides a fight, what
    // the city is worth decides a march, and one pill is better than making the player tap twice
    // for one answer each time.
    const text = whatHoldsHex(store.state, hex);
    if (text !== null) showActionHint(text);
  };

  // The same pill for the other thing an idle tap can land on (issue #700). A city the player did
  // not hold was an unlabelled mark: the Empire tab lists only their own and the scoreboard counts
  // without naming, so "which city do I take next" had nowhere to be answered.
  builder.onCityInspect = (hex) => {
    const text = cityAt(store.state, hex);
    if (text !== null) showActionHint(text);
  };

  const recruitAction = createButton(recruitIconSvg, "Recruit", () => {
    builder.recruit(RECRUIT_STRENGTH);
    // After the queue, not before: the acknowledgment reports something that has happened.
    // Transport is the status line's job — "queued" is true the moment the order is in the queue,
    // whether or not the submit that follows lands (see OrderBuilder.send/sendState).
    const text = recruitAcknowledgment();
    if (text !== null) showActionHint(text);
  });
  /**
   * Reinforce acts on the SELECTED army, so unlike Recruit and Garrison it has a subject — and
   * the subject is the same one the plan line names (#478), read from the store on click rather
   * than captured, because the selection moves under this handler between renders.
   */
  const reinforceAction = createButton(armyIconSvg, "Reinforce", () => {
    const armyId = reinforceableArmyId();
    if (armyId === null) return;
    builder.reinforceArmy(armyId, REINFORCE_STRENGTH);
    const text = reinforceAcknowledgment(armyId);
    if (text !== null) showActionHint(text);
  });
  const manualPathAction = createButton(moveIconSvg, "Manual path", () => {
    builder.manualPath = !builder.manualPath;
    render();
  });
  const undoAction = createButton(undoIconSvg, "Undo", () => builder.undoWaypoint());
  /**
   * The march's size, shown WHILE it is being planned (issue #465). The drawer's queued row has
   * always carried "N hexes · ~M ticks", but only after Confirm — so the number that should
   * inform the decision arrived once the decision was made, behind a drawer the player has no
   * reason to open. Same string from the same formatter, so the two cannot disagree.
   *
   * Its own element rather than a toolbarControls entry: it is not a control, it appears and
   * vanishes with the ROUTE rather than with the mode, and adding it to that list would have
   * meant re-deciding the compact control sets #195 tuned. Hidden unless a route exists, so it
   * costs a phone nothing outside the moment it is useful.
   */
  /**
   * Which army the plan is commanding (issue #478). Nothing on the planning surface named it: the
   * hint says "Tap a destination", #465's estimate gives hexes and ticks, and the unit was named
   * only afterwards in the drawer. Harmless until several armies share a hex — which is the
   * DESIGNED steady state, since every recruit lands on the capital (#428's own copy says so), so
   * a tap there selects one of a stack and the player was told nothing about which.
   *
   * Its own element beside the estimate rather than folded into it: #465's string is pinned by
   * tests to "N hexes · ~M ticks", and this has to appear the moment move mode starts — before
   * there is any route to estimate, which is exactly when you want to know you grabbed the right
   * unit.
   */
  const planArmyEl = document.createElement("span");
  planArmyEl.className = "plan-army";
  planArmyEl.hidden = true;

  const routeSummaryEl = document.createElement("span");
  routeSummaryEl.className = "route-summary";
  routeSummaryEl.hidden = true;

  /**
   * One non-wrapping run holding the army name and the estimate (issue #482). The two used to be
   * bare siblings appended straight into a `flex-wrap: wrap` bar, so `white-space: nowrap` on
   * each could stop a wrap INSIDE either but never one BETWEEN them: on a 390px phone the summary
   * could start a new row wearing the "·" that only reads as a separator mid-line. Grouping them
   * makes the pair a single flex item, so the bar wraps around it or not at all.
   *
   * Hidden whenever both children are (idle, garrison): an empty inline-flex span would still
   * consume one of the bar's 0.5rem gaps on the very row a phone has least to spare.
   */
  const planGroup = document.createElement("span");
  planGroup.className = "plan-group";
  planGroup.hidden = true;
  planGroup.append(planArmyEl, routeSummaryEl);

  /**
   * What holds the hex this march ends on (issue #786, playtest #780).
   *
   * Idle mode has always answered this — tap an enemy-held hex and the pill names the empire, its
   * forces and their strength — and planning a march to that same hex answered only with hexes
   * and ticks. A veteran sent three 100-strength armies 63 hexes into 138 strength of defenders
   * the client already knew about. #465's argument for putting the estimate here is the argument
   * for this: the toolbar carries what the decision needs WHILE the decision is being made.
   *
   * Its own bar item rather than a third member of the plan group: that group is `nowrap` so its
   * two short facts cannot be split, and this line is much longer — inside it, one unbreakable
   * item would be wider than a 390px phone (the shape #482 fixed). Outside, the bar wraps around
   * it like any other item.
   */
  const planThreatEl = document.createElement("span");
  planThreatEl.className = "plan-threat";
  planThreatEl.hidden = true;

  const confirmAction = createButton(confirmIconSvg, "Confirm", () => {
    confirmBtn.disabled = true;
    builder.confirm().finally(() => render());
  });
  const cancelAction = createButton(cancelIconSvg, "Cancel", () => builder.cancel());

  const garrisonBtn = garrisonAction.btn;
  const recruitBtn = recruitAction.btn;
  const reinforceBtn = reinforceAction.btn;
  const manualPathBtn = manualPathAction.btn;
  manualPathBtn.setAttribute("aria-pressed", "false");
  // Icon-only on a phone (issue #518): the class is what styles.css's compact block keys off to
  // hide the label and drop the button into row 1's slack, buying back the third row #513 paid
  // for. The name is set HERE, not left to the label span — the span stays in the DOM and is
  // hidden by CSS, so an accessible name that came from it would disappear exactly when the rule
  // worked. Same shape as the zoom cluster and the tutorial `?`, the other icon-only controls.
  manualPathBtn.classList.add("toolbar-btn-manual");
  manualPathBtn.setAttribute("aria-label", "Manual path");
  manualPathBtn.title = "Manual path";
  const undoBtn = undoAction.btn;
  const confirmBtn = confirmAction.btn;
  const cancelBtn = cancelAction.btn;

  const statusLine = document.createElement("div");
  statusLine.className = "toolbar-status";
  const statusText = document.createElement("span");
  statusText.className = "toolbar-status-text";
  const retryAction = createButton(submitIconSvg, "Retry", () => {
    retryBtn.disabled = true;
    builder.retry().finally(() => render());
  });
  const retryBtn = retryAction.btn;
  statusLine.append(statusText, retryBtn);

  // Legend button: icon + label via createButton, same as every other toolbar button.
  const legendAction = createButton(legendIconSvg, "Legend", () => deps.onToggleLegend());
  const legendBtn = legendAction.btn;
  legendBtn.setAttribute("aria-label", "Toggle map legend");
  // Ordered ahead of the manual-path button in the compact block, so the CSS move drops that
  // button after Legend rather than in front of the whole bar (#518). Nothing else about Legend
  // changes: its label and price-free wording are what the tutorial and #476 point players at.
  legendBtn.classList.add("toolbar-btn-legend");

  const { cluster: zoomCluster, zoomInBtn, zoomOutBtn } = buildZoomCluster(deps);

  /**
   * Transient acknowledgment for an action that completes on one click (issue #428).
   *
   * Recruit queued and charged 1,000 with no visible trace outside the ☰ drawer, which a new
   * player has no reason to open — so the reversible action (Move) had a whole confirm ceremony
   * while the expensive irreversible one had silence. Mounted on the bar via the same helper the
   * move and path-error hints use, so it tracks the toolbar's variable height instead of a fixed
   * offset from the bottom of the screen (#213).
   *
   * It sits ABOVE the move hint's spot rather than sharing it. The two can legitimately be up at
   * once, two ways. On desktop, Reinforce stays on the bar while a destination is still owed —
   * the planning row drops Garrison and Recruit (#894), but Reinforce is about the army being
   * commanded, so an army at the capital can be reinforced mid-plan. And on any viewport, a pill
   * raised while idle (a purchase, an inspected force or city) outlives the tap that selects an
   * army, so it is still up when the move hint appears. Stacking them costs one CSS offset, where
   * sharing one spot would need a third suppression flag threaded through main.ts.
   */
  // The phone's half of the #827 refusal (Georg's #830 ruling). Above the bar, not in it: the
  // in-bar hint is a flex item, and at 390px this sentence is a whole row — 50px of map for a
  // line that the desktop already carries on the button itself. Floating, it costs nothing, and
  // `.move-hint` (main.ts) is hidden in every mode this one shows in, so the two never stack.
  const reinforceHint = mountHintAboveToolbar(bar, "reinforce-hint");
  const actionHint = mountHintAboveToolbar(bar, "action-hint");
  let actionHintTimer: ReturnType<typeof setTimeout> | null = null;
  function showActionHint(text: string): void {
    actionHint.textContent = text;
    actionHint.classList.add("visible");
    // Restart the clock: a second purchase must not be cleared by the first one's deadline.
    if (actionHintTimer !== null) clearTimeout(actionHintTimer);
    actionHintTimer = setTimeout(() => {
      actionHint.classList.remove("visible");
      actionHintTimer = null;
    }, ACTION_HINT_MS);
  }

  /**
   * What the garrison acknowledgment says (#458), in the same shape as the recruit one below.
   *
   * It names WHERE (issue #968, playtest #965 obs 2). #458 wrote "the hex you chose" because no
   * surface then gave a hex an identity a player could read back; #915's placeOfHex since has —
   * the capital, a named city, else distance and bearing from the capital — and the Empire tab's
   * garrison rows say it in those words, so the toast now matches the row the garrison will get
   * (#537). At phone zoom a capital and a neighbouring enemy army sit 16px apart, and this toast
   * is the only confirmation of which hex was bought: no Confirm step follows a garrison tap.
   */
  /**
   * " and 2 a tick" — the recurring half of a purchase's cost (#822), or "" against a server that
   * never sent the rates.
   *
   * One helper for every buying surface, so the button, its acknowledgment and the drawer's queue
   * total cannot quote three different recurring costs for one order (#537). Silent rather than
   * zero when the rates are missing: a number the client cannot stand behind does not get printed
   * (#689's rule).
   */
  function upkeepClause(order: OrderDto): string {
    const upkeep = orderUpkeep(order, store.state);
    return upkeep === null || upkeep === 0 ? "" : ` and ${commas(upkeep)} a tick`;
  }

  function garrisonAcknowledgment(hex: number): string | null {
    const meta = store.state.meta;
    if (meta === null) return null;
    const order = garrisonOrder();
    // Empty only with no capital to measure from — then there is no honest place to name.
    const where = placeOfHex(meta, meta.me?.empireId ?? 0, hex);
    const standing = where === "" ? "standing" : `standing ${where}`;
    return `Garrison queued — ${GARRISON_STRENGTH} str for ${commas(orderCost(order, meta))}${upkeepClause(order)}, ${standing} from next tick.`;
  }

  /**
   * What the recruit acknowledgment says. The destination is not a guess: the sim spawns the army
   * at `empire.capitalHex` and REJECTS the order outright when the capital is not owned
   * (TickPipeline.applyRecruitArmy), so "your capital" is the mechanic, not an observation.
   * The price is orderCost against meta like every other price the client prints (#186).
   */
  function recruitAcknowledgment(): string | null {
    const meta = store.state.meta;
    if (meta === null) return null;
    const bought = `Recruit queued — ${RECRUIT_STRENGTH} str for ${commas(orderCost(recruitOrder, meta))}${upkeepClause(recruitOrder)}`;
    // Only when we KNOW the capital is gone (#438). ownsCapital returns null while ownership is
    // unknowable — during the first chunk load, say — and announcing a lost capital to every
    // player on login would be a worse lie than the one this replaces.
    if (ownsCapital(store.state) === false) {
      return `${bought}, but your capital is lost: it will be refused next tick and nothing spent.`;
    }
    return `${bought}, arriving at your capital next tick.`;
  }

  /**
   * The selected army when the server would actually take a reinforce for it — an own army
   * standing on the capital hex — else null.
   *
   * The precondition is the SERVER's, in its own words ("the army must be at your capital"), and
   * this is the client reading the same rule off the map rather than offering a control whose
   * only outcome is that refusal a tick later (#381, and #186's third bullet for the price).
   */
  /** The selected army, wherever it stands — the SUBJECT of a reinforce, which is what decides
   *  whether the control has anything to say (#827). Null for a garrison or an empty selection. */
  function selectedArmyId(): number | null {
    const selection = store.state.selection;
    if (selection === null || selection.kind !== "army") return null;
    return store.state.meta?.me?.armies.some((a) => a.id === selection.id) === true ? selection.id : null;
  }

  function reinforceableArmyId(): number | null {
    const s = store.state;
    const selection = s.selection;
    if (selection === null || selection.kind !== "army") return null;
    const capitalHex = s.meta?.empires.find((e) => e.id === s.meta?.me?.empireId)?.capitalHex;
    if (capitalHex === undefined) return null;
    const army = s.meta?.me?.armies.find((a) => a.id === selection.id);
    return army !== undefined && army.hex === capitalHex ? army.id : null;
  }

  /** Same shape as the recruit one, naming the army the strength joins (#478's rule: the surface
   *  that acts on a unit says which unit). */
  function reinforceAcknowledgment(armyId: number): string | null {
    const meta = store.state.meta;
    if (meta === null) return null;
    const order = reinforceOrder(armyId);
    const cost = commas(orderCost(order, meta));
    // The reinforce clause is a DELTA, not a rate: upkeep is a ceiling per force, so what this
    // strength adds depends on what the army it joins already carries (see cost.ts's orderUpkeep).
    return `Reinforce queued — ${REINFORCE_STRENGTH} str for ${cost}${upkeepClause(order)}, joining ${armyLabel(store.state, armyId)} next tick.`;
  }

  bar.append(
    zoomCluster,
    legendBtn,
    moveHint,
    garrisonBtn,
    recruitAction.btn,
    reinforceBtn,
    manualPathBtn,
    undoBtn,
    planGroup,
    planThreatEl,
    confirmBtn,
    cancelBtn,
    statusLine
  );
  el.appendChild(bar);

  /**
   * Every control by name, so the layout decision (toolbarLayout.ts) can be applied to the DOM
   * without this file re-deciding anything. Hidden rather than removed: the elements keep their
   * listeners and their in-flight disabled state across mode changes, and `hidden` takes them out
   * of the flex flow — which is the whole point, since a control that still occupies a row is
   * still covering the map.
   */
  const controls: Record<ToolbarControl, HTMLElement> = {
    zoom: zoomCluster,
    legend: legendBtn,
    hint: moveHint,
    garrison: garrisonBtn,
    recruit: recruitAction.btn,
    reinforce: reinforceBtn,
    manualPath: manualPathBtn,
    undo: undoBtn,
    confirm: confirmBtn,
    cancel: cancelBtn,
    status: statusLine
  };

  const commas = (n: number): string => n.toLocaleString("en-US");

  /**
   * Labels one costing action `<Verb> <strength> · <price>` and disables it when the treasury
   * will not stretch to it.
   *
   * Disabling rather than letting the tap through is #186's third bullet: an unaffordable order
   * would otherwise be accepted here, submitted, and come back as an `order_rejected` "cannot
   * afford" a whole tick later. The reason goes on `aria-label` because a disabled button's
   * greyness is not a reason, and the label itself has no room for one.
   *
   * `blocked` is the second gate. Elimination is one of its reasons (issue #381): elimination
   * never touches the treasury — CapturePass flips the flag, clears garrisons and reverts hexes —
   * so a fallen empire keeps what it banked and affordability alone left both buttons live and
   * blue on the very toolbar whose hint reads "Your empire has fallen." A click was worse than
   * the mis-styling: /orders queued it and the tick refused it with "empire not found or
   * eliminated", which is precisely the delayed refusal this function was written to prevent.
   * It used to be a separate `fallen` flag that wrote the aria-label while the button showed
   * whatever `blocked` said, so a fallen empire's Recruit read "capital lost" and was named
   * "your empire has fallen" (issue #1008); one reason now feeds both.
   */
  function priceAction(
    action: ToolbarButton,
    btn: HTMLButtonElement,
    verb: string,
    strength: number,
    order: OrderDto,
    /**
     * A refusal that outranks the price: the control shows, disabled, wearing this reason (#827).
     * `full` is the server's own sentence and goes to the accessible name; `short` is what fits on
     * the button beside the verb, and Georg's #830 ruling is what set its length — "· at capital",
     * not "· at your capital", so the desktop planning row keeps its width budget.
     */
    blocked: BlockedReason | null = null
  ): void {
    const meta = store.state.meta;
    if (meta === null) {
      action.label.textContent = verb;
      return;
    }
    const cost = orderCost(order, meta);
    // The price is its own span so CSS can drop it in the narrow-desktop band without touching
    // the verb: between 900 and 1249px the toolbar has no room to spare — that is the width
    // #180 fixed, and ~113px of prices across these two buttons is enough to wrap it again.
    // Below 900px the toolbar wraps by design and the prices stay (mobile is where this game is
    // actually played); the drawer's "Orders this tick" total carries the numbers either way.
    const affordable = canAfford(store.state, order);
    // A blocked control is not an unaffordable one: the strength must not give way to a price the
    // player is not being asked for.
    const short = !affordable && blocked === null;
    action.label.textContent = verb;
    // The strength is ALWAYS in the DOM, in its own span, and CSS decides whether it shows (issue
    // #716 re-review). Dropping it in the markup is what made the button say strictly less than
    // before in the two states that hide the price: the 900-1249px band and planning mode at any
    // desktop width, where "Recruit 100" became a bare "Recruit". The stylesheet brings it back in
    // exactly those states, so the button never names nothing — see .toolbar-strength.
    const strengthSpan = document.createElement("span");
    strengthSpan.className = "toolbar-strength";
    strengthSpan.textContent = ` ${strength}`;
    action.label.append(strengthSpan);
    // Marks the one case the strength gives way for: short of money, not blocked. A fallen empire
    // is blocked, never "unaffordable" — its treasury may be full.
    btn.classList.toggle("unaffordable", short);
    const price = document.createElement("span");
    price.className = "toolbar-price";
    // The REASON where the player can see it, not only in the accessible name (issue #716). This
    // is the mirror of #662/#688, which fixed the opposite asymmetry: there the visual UI carried
    // a fact the accessible name lacked; here the accessible name was the richer surface and a
    // greyed "Recruit 100 · 1,000" left the reason to be inferred from a treasury that lives one
    // tap away behind the Empire tab. The words are the aria-label's own, so one fact is not told
    // two ways (#537).
    //
    // It rides in the price span rather than the verb because that is where the money already is,
    // and because the span's width behaviour is already settled: below 900px the toolbar wraps by
    // design and above 1250px the row has slack — the band between them hides prices outright by
    // #180's measured rule, and putting the reason in the verb would have re-wrapped exactly the
    // row that rule un-wrapped.
    //
    // Only the money case. Elimination is not one: the treasury may be full, so "cannot afford"
    // would be false. A fallen empire is blocked instead and wears its reason like any other
    // (issue #1008, superseding #367's "prices stay").
    //
    // The word takes the SEPARATOR's place rather than standing beside it (issue #891, playtest
    // #889 obs 1). Measured at 390x844: " · need 400"/" · need 1,000" put the two buttons at
    // 369.0px against the 374px a 390 phone has to give, so each took a row of its own and the bar
    // went 110px -> 160px — fifty pixels of map taken from the seat whose only remaining move is
    // to maneuver it. Dropping the "·" gets most of it back ("need" reads as the separator here:
    // "Garrison need 400"), and the compact stylesheet finds the last few pixels in the button's
    // own padding. The words are unchanged, so the aria-label still matches (#537).
    //
    // A blocked button writes nothing here either way: its reason has a span of its own below.
    price.textContent = blocked !== null ? "" : short ? ` need ${commas(cost)}` : ` · ${commas(cost)}`;
    action.label.append(price);
    // The reason gets a span of its OWN, never the price's (#827 re-review). Three rules hide
    // `.toolbar-price` on desktop — the 900-1249px band, planning mode at every desktop width,
    // and the `toolbar-reinforcing` band, which is on whenever this very button is on the bar —
    // so a reason written there was invisible from 900 to 1319px and lived only in the
    // aria-label: #827's own defect, one step along, at the widths the game is reviewed at.
    // toolbarAffordStyle.test.ts holds the rules off it.
    const reason = document.createElement("span");
    reason.className = "toolbar-reason";
    reason.textContent = blocked === null ? "" : ` · ${blocked.short}`;
    action.label.append(reason);
    // Marks the button for the compact rules, which take a different answer to the same question
    // (Georg's #830 ruling): on a phone this span is hidden and the whole label with it — the
    // sentence above the bar says the reason instead, because a 390px bar cannot afford the row
    // the words would cost. Measured: with the reason on the button the idle bar goes 110px ->
    // 160px; icon-only with the prices given way it stays at 110px.
    btn.classList.toggle("blocked", blocked !== null);
    btn.disabled = !affordable || blocked !== null;
    // Same words as the button now shows (#537, and #716's whole point): one fact, one wording,
    // whichever surface a player reads it from. It used to say "cannot afford" here and nothing at
    // all on screen; "need 1,000" is what fits in the button without costing a toolbar row, and a
    // disabled control saying "need 1,000" is not less of a refusal for being shorter.
    // The recurring cost rides in the accessible name in every state, including the refusal: what
    // a purchase costs every tick is exactly the fact that decides whether it is worth SAVING UP
    // for, so it must not vanish with the price it replaces (#822). Parenthesised there because
    // the sentence is already a refusal and the upkeep is a second, subordinate fact.
    const upkeep = upkeepClause(order);
    btn.setAttribute(
      "aria-label",
      blocked !== null
        ? `${verb} ${strength} — ${blocked.full}`
        : affordable
          ? `${verb} ${strength} for ${commas(cost)}${upkeep}`
          : `${verb} ${strength} — need ${commas(cost)}${upkeep === "" ? "" : ` (${upkeep.trim()})`}`
    );
  }

  function render(): void {
    const mode = builder.mode;
    const inMove = mode.kind === "dest" || mode.kind === "path";
    const inGarrison = mode.kind === "garrison";

    // The one instruction on screen must match the mode (issue #185): garrison mode used to keep
    // the move text, so the only guidance visible was actively wrong. Idle/dest/path keep the
    // exact text they always had — the common view does not change. (The dest-mode "Tap a
    // destination" prompt is a SEPARATE element gated by moveHintVisible; do not fold them.)
    // Elimination wins over EVERY mode branch (issue #367): no mode is enterable for an empire
    // that has fallen, so instructing 'tap an army' at a player with zero armies contradicted
    // the one state where every other control was already correct. The wording matches the
    // log's own line.
    const myId = store.state.meta?.me?.empireId;
    const fallen = store.state.meta?.empires.some((e) => e.id === myId && e.eliminated) === true;
    // One step short of that fall, and the last surface still instructing the impossible (#454):
    // an empire with territory, a capital and a treasury but no armies. Its Recruit button is
    // already correctly disabled when it cannot pay, and its Empire tab already reads "No armies
    // — Recruit 100 for 1,000" (#422); only this line still said "tap an army". Named without a
    // price because the Recruit button sits inches away wearing one — the panel names it because
    // nothing beside it does.
    //
    // `me` absent means the client does not yet know whether this player has armies, NOT that it
    // has none (the distinction #438 and #447 both turned on), so it keeps the ordinary wording.
    // Garrison mode still outranks this: a forceless empire can place a garrison it can afford.
    const me = store.state.meta?.me;
    const armless = !fallen && me != null && me.armies.length === 0;
    // Manual path sits below elimination, garrison mode and armlessness — a fallen or forceless
    // empire has no move to make in either gesture — and above the default, which describes the
    // auto-route flow the toggle has just replaced (#497).
    moveHintLabel.textContent = fallen
      ? "Your empire has fallen."
      : inGarrison
        ? "Garrison: choose one of your hexes"
        : armless
          ? "No armies — Recruit to put one on the map."
          : builder.manualPath
            ? mode.kind === "path"
              ? MANUAL_PATH_EXTEND_HINT
              : MANUAL_PATH_SELECT_HINT
            : "Move: select an army, then a destination";
    moveHintIcon.innerHTML = fallen
      ? ""
      : inGarrison
        ? garrisonIconSvg
        : armless
          ? recruitIconSvg
          : moveIconSvg;
    // A ROUTE, not merely a goal (issue #509, reopening #219 through a different door): confirm()
    // acts on `path`, so gating on `goal !== null` lit Confirm over a goal carrying no route —
    // and pressing it cleared the plan, queued nothing, sent nothing and said nothing. Both modes
    // now ask the same question: is there a route to confirm?
    const hasProgress =
      mode.kind === "dest"
        ? mode.goal !== null && mode.path.length > 0
        : mode.kind === "path"
          ? mode.hexes.length > 0
          : false;

    // The very path the overlay is drawing — dest mode's routed path, or the manual waypoints.
    // Named from the mode's own armyId, so it tracks the selection rather than the route: garrison
    // and idle modes have no army to command and stay silent.
    const commandingArmyId = mode.kind === "dest" || mode.kind === "path" ? mode.armyId : null;
    planArmyEl.hidden = commandingArmyId === null;
    planArmyEl.textContent = commandingArmyId === null ? "" : planArmyLabel(store.state, commandingArmyId);

    const plannedPath = mode.kind === "dest" ? mode.path : mode.kind === "path" ? mode.hexes : [];
    // Nothing planned yet, but the selected army is already marching: show what that march still
    // owes (issue #580, playtest #579 obs 2). Selecting a marching army looked exactly like
    // selecting an idle one, so the number the new route is being weighed against — and the
    // progress about to be discarded — was absent from the surface where the choice is made.
    // #465's own argument for putting the estimate here, applied to the case that also has a
    // cost. One march at a time: the moment a destination exists, the estimate describes THAT.
    const marching =
      commandingArmyId === null
        ? []
        : store.state.meta?.me?.armies.find((a) => a.id === commandingArmyId)?.path ?? [];
    const shownPath = plannedPath.length > 0 ? plannedPath : marching;
    routeSummaryEl.hidden = shownPath.length === 0;
    routeSummaryEl.textContent = shownPath.length === 0 ? "" : routeSummary(store.state, shownPath);
    planGroup.hidden = planArmyEl.hidden && routeSummaryEl.hidden;

    // The hex this plan ends on: dest mode's goal, or the last waypoint a manual route has
    // reached. Both are "where this march is going", and both planning modes already carry the
    // plan's other two facts. Told in the idle pill's own words, from the same two helpers, so
    // one fact is not described two ways across the mode change (#537).
    const destinationHex =
      mode.kind === "dest" ? mode.goal : mode.kind === "path" ? mode.hexes[mode.hexes.length - 1] ?? null : null;
    // planThreat, not whatHoldsHex: the plan asks what standing here would mean, which includes a
    // foe close enough to reach the army without holding the ground (issue #886).
    const holding = destinationHex === null ? null : planThreat(store.state, destinationHex);
    planThreatEl.hidden = holding === null;
    planThreatEl.textContent = holding ?? "";

    overlay.setOverlay(overlayPath(mode), "path");
    overlay.setOverlay(overlayTarget(mode), "target");

    // #195: on a phone the full set stacked 276px tall — a third of the viewport — over the map,
    // so destination taps in the lower third hit buttons. Show what this mode needs and nothing
    // else; the stylesheet insets the map by whatever height results, so no control sits on top
    // of the map at all.
    const compact = isCompact(window.innerWidth);
    bar.classList.toggle("toolbar-compact", compact);
    // While a move is being planned the bar carries two extra facts — the army (#478) and the
    // estimate (#465) — and at 1280px that tipped the desktop row #180 unwrapped back into two,
    // which on desktop covers map rather than insetting it. The prices are what this stylesheet
    // already drops when the action row has no slack (see the 900–1249px rule); this is the same
    // trade for the same reason, scoped to the moments the plan is on screen.
    bar.classList.toggle("toolbar-planning", inMove);
    // Reinforce is the one control gated on the SELECTION rather than the mode: an army standing
    // at the capital is the only state the order is taken in, so that is the only state it is
    // offered in (#381).
    const reinforceArmyId = reinforceableArmyId();
    // Presence and permission are two questions (#827). The control is offered for any selected
    // army; only one standing at the capital can act on it, and the other case says so rather
    // than vanishing.
    const armyId = selectedArmyId();
    // A third spend action is ~181px, and at 1280px the desktop action row had 21px of slack — so
    // the row #180 unwrapped wraps again the moment this button appears. The stylesheet answers it
    // the way it already answers a full row: the prices give way in the band that needs it, and
    // #716's rule puts the strength back. Measured in the pass on this PR.
    const wanted = new Set(
      toolbarControls({
        compact,
        mode: mode.kind,
        hasProgress,
        sendState: builder.sendState,
        armySelected: armyId !== null,
        reinforceBlocked: armyId !== null && reinforceArmyId === null
      })
    );
    // Keyed on the button being SHOWN, not merely offerable: since #894 it is an idle control on
    // desktop too, and a class claiming the row is carrying a button it is not would hide the
    // prices of a row that has the width for them.
    bar.classList.toggle("toolbar-reinforcing", wanted.has("reinforce"));
    for (const [name, node] of Object.entries(controls) as [ToolbarControl, HTMLElement][]) {
      node.hidden = !wanted.has(name);
    }

    // Why a blocked control is off, above the bar — one path for every blocked control (issue
    // #1005). A phone hides a blocked button's label (Georg's #830 ruling), so the reason rides in
    // this sentence instead; it was wired for Reinforce alone, and #993's blocked Recruit went back
    // to #716's defect — a grey coin whose reason lived only in the aria-label.
    //
    // Gated on the button being SHOWN and blocked, not merely on the state: in a mode whose compact
    // control set has no such button there is no refusal on screen to explain, and a sentence about
    // a button that is not there would be the mirror of #827's own defect.
    //
    // The desktop's case is the opposite one (issue #972), and Reinforce's alone: its planning bar
    // drops a BLOCKED Reinforce once a route is laid, for width, and the sentence is where the
    // refusal goes — so there it shows exactly when the button is NOT on the bar. The move hint,
    // which shares this spot, is down by then: it shows only until a route exists. A desktop button
    // that is on the bar wears its own reason, so it adds nothing here.
    //
    // Several at once share ONE line, most consequential first — losing the capital outranks where
    // an army stands — so the hint never grows into a second floating row. One reason blocking
    // several buttons (the empire's fall) is said once, not once per button (issue #1020).
    //
    // One reason per purchase control, resolved HERE and nowhere else (issue #1008): the same value
    // feeds this sentence, the button's visible reason and its accessible name, so no surface can
    // tell a different story. The empire's fall outranks everything — it implies the rest.
    // Recruit is blocked once the capital is KNOWN lost (issue #993): the sim refuses a recruit
    // then, and a live button offering it was the affordance #381 names — the drawer went on to
    // charge 1,000 for it. `=== false`, never "not true": unknown ownership (first load) must not
    // read as a lost capital to every player (#438). Reinforce's is the refusal the sim itself
    // would give, in the words #709's own refusal list uses. It outranks an unaffordable price:
    // where the army stands is what the player can act on next — walking home is free — and a
    // price they cannot pay is not why the button is off.
    const blockedBy: Record<"recruit" | "garrison" | "reinforce", BlockedReason | null> = {
      recruit: fallen ? FALLEN_BLOCKED : ownsCapital(store.state) === false ? RECRUIT_BLOCKED : null,
      garrison: fallen ? FALLEN_BLOCKED : null,
      reinforce: fallen ? FALLEN_BLOCKED : armyId !== null && reinforceArmyId === null ? REINFORCE_BLOCKED : null
    };
    const planningDesktop = !compact && (mode.kind === "dest" || mode.kind === "path");
    const explained = (["recruit", "garrison", "reinforce"] as const)
      .filter((control) => {
        if (blockedBy[control] === null) return false;
        return compact ? wanted.has(control) : control === "reinforce" && planningDesktop && !wanted.has(control);
      })
      .map((control) => blockedBy[control]!.sentence);
    reinforceHint.textContent = [...new Set(explained)].join(" · ");
    reinforceHint.classList.toggle("visible", explained.length > 0);

    // Prices and affordability, re-derived every render: both the rates and the treasury live on
    // meta, and the queue moves under us as orders are added and cancelled.
    priceAction(recruitAction, recruitBtn, "Recruit", RECRUIT_STRENGTH, recruitOrder, blockedBy.recruit);
    priceAction(garrisonAction, garrisonBtn, "Garrison", GARRISON_STRENGTH, garrisonOrder(), blockedBy.garrison);
    priceAction(
      reinforceAction, reinforceBtn, "Reinforce", REINFORCE_STRENGTH,
      reinforceOrder(reinforceArmyId ?? armyId ?? 0), blockedBy.reinforce
    );

    undoBtn.disabled = !hasProgress;
    // Progress, not mode (issue #219): gated on inMove alone, Confirm lit up the moment an army
    // was selected — before any destination existed — and clicking it sent nothing and said
    // nothing. The button must reflect whether there is something to confirm.
    confirmBtn.disabled = !hasProgress;
    cancelBtn.disabled = !inMove && !inGarrison;
    garrisonBtn.classList.toggle("active", inGarrison);

    manualPathBtn.setAttribute("aria-pressed", String(builder.manualPath));
    manualPathBtn.classList.toggle("active", builder.manualPath);

    const failed = builder.sendState === "failed";
    if (builder.sendState === "sending") {
      statusText.textContent = "Sending…";
    } else if (failed) {
      statusText.textContent = "Not sent —";
    } else {
      // Idle carries no queue text any more: the drawer's "Orders this tick" section lists the
      // orders themselves. "Sending…" and the failed/Retry banner stay — those are transport
      // state, which the drawer does not show and the player still needs.
      statusText.textContent = "";
    }
    retryBtn.hidden = !failed;
    retryBtn.disabled = !failed;
  }

  builder.onModeChange = render;
  builder.onSendStateChange = render;
  store.subscribe(render);
  // Which controls belong on screen depends on the viewport width, so a rotation or a resized
  // window has to re-decide — otherwise a phone turned landscape keeps the compact set (or a
  // narrowed desktop window keeps the full one, stacked over the map again).
  window.addEventListener("resize", render);
  render();

  return {
    setZoomLimits({ atMin, atMax }) {
      zoomOutBtn.disabled = atMin;
      zoomInBtn.disabled = atMax;
    }
  };
}

/**
 * World-space target (own capital's hex center, at a fixed "you can see
 * your whole starting area" zoom) for the Home button and the initial
 * login camera. Null when there's no logged-in empire (`meta.me`) or its
 * empire record is missing from `meta.empires` — both defensive, since
 * getMeta()'s contract guarantees `me.empireId` names a real empire.
 */
export function homeTarget(
  meta: Meta,
  /** Viewport width in px — the zoom is a world FRACTION now, so it cannot be decided without it. */
  viewportWidth: number
): { x: number; y: number; scale: number } | null {
  if (!meta.me) return null;
  const myEmpire = meta.empires.find((e) => e.id === meta.me!.empireId);
  if (!myEmpire) return null;

  const center = hexCenter(myEmpire.capitalHex, meta.width);
  return { x: center.x, y: center.y, scale: viewportWidth / HOME_HEXES_ACROSS };
}

/**
 * The tightest the tutorial's opening view zooms (issue #960): this many hexes across, whatever
 * the viewport. Exact centring on an army one row from the world's edge would need ~1.5 hexes
 * across — too little map for "this colored area is your empire", or to pick a destination next.
 * The cost, on a 390x734 canvas (32.5 px/hex at this ceiling): an army within ~11 rows of the top
 * or bottom edge sits off-centre toward it, and one within 4 rows of the top sits under the ~130px
 * tutorial card.
 */
export const OPENING_MIN_HEXES_ACROSS = 12;

/**
 * Where the camera opens (issue #954, playtest #953): [homeTarget], unless the opening tutorial
 * card is up and no army of ours stands on the capital — then centred on the army nearest the
 * capital, zoomed in only as far as it takes for the camera's world-bounds clamp to leave it there.
 *
 * The opening card says "The round marker in your color is your army — select it", and the capital
 * is ALSO a round marker in that color, the same size, that ignores a click. Opened on the capital,
 * a player whose army had marched off it — or who logged in on a new device, where the tutorial
 * starts over — read the card as pointing at the capital and clicked it to no effect. Opening on the
 * army puts the marker the copy means under the eye. Nearest the capital so the card's "this
 * colored area is your empire" still has the empire around it; lowest id breaks a tie.
 *
 * The zoom (issue #960, playtest #959): Home's zoom alone was not enough on a phone. It shows 65
 * hexes across, so a 390x734 canvas sees ~122 of a 140-row world's rows, and Camera.clamp — run on
 * every synced frame — leaves an 18-row band of vertical play. An army 32 rows north of the
 * capital was pulled to the top of the screen, under the card, while the capital sat 50px from the
 * centre. So the scale is raised to the least one at which the view, centred on the army, fits
 * inside the world on both axes (half the view no wider than the army's distance to the nearer
 * edge), which the clamp then leaves alone. Never below Home's zoom, so a desktop — where the band
 * is wide — opens exactly as before; and never tighter than [OPENING_MIN_HEXES_ACROSS], for an army
 * on the world's edge, where the clamp then wins and the army sits as near the centre as the edge
 * allows.
 *
 * Only the OPENING: Home (⌂) still means the capital, and nothing re-aims a camera the player has
 * already moved.
 */
export function openingTarget(
  meta: Meta,
  viewportWidth: number,
  /** Canvas height in px — the vertical clamp band depends on it (#960). */
  viewportHeight: number,
  openingCardShowing: boolean
): { x: number; y: number; scale: number } | null {
  const home = homeTarget(meta, viewportWidth);
  if (home === null || !openingCardShowing) return home;
  const capital = meta.empires.find((e) => e.id === meta.me!.empireId)!.capitalHex;
  const armies = meta.me!.armies;
  if (armies.length === 0 || armies.some((a) => a.hex === capital)) return home;
  const nearest = [...armies].sort(
    (a, b) => hexDistance(capital, a.hex, meta.width) - hexDistance(capital, b.hex, meta.width) || a.id - b.id
  )[0];
  const center = hexCenter(nearest.hex, meta.width);
  // The least scale at which half the view reaches no further than the nearer world edge.
  const toEdgeX = Math.min(center.x, meta.width - center.x);
  const toEdgeY = Math.min(center.y, meta.height - center.y);
  const fits = Math.max(viewportWidth / (2 * toEdgeX), viewportHeight / (2 * toEdgeY));
  const ceiling = viewportWidth / OPENING_MIN_HEXES_ACROSS;
  return { x: center.x, y: center.y, scale: Math.min(ceiling, Math.max(home.scale, fits)) };
}
