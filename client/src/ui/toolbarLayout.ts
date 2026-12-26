/**
 * Which toolbar controls a given viewport and order mode should show.
 *
 * Pure and separate from the DOM because it is the decision this task is actually making (#195):
 * at 390×844 the full control set stacked into a column 276px tall — a third of the viewport —
 * sitting on top of the map, so a destination tap aimed at the lower third hit a button instead
 * and a recall three hexes west could not be issued at all. Asserting on CSS would not have
 * caught that and would not stop it coming back; asserting on this will.
 */

export type ToolbarControl =
  | "zoom"
  | "legend"
  | "hint"
  | "garrison"
  | "recruit"
  | "reinforce"
  | "manualPath"
  | "undo"
  | "confirm"
  | "cancel"
  | "status";

/** Render order, and the desktop set. */
const ALL: ToolbarControl[] = [
  "zoom", "legend", "hint", "garrison", "recruit", "reinforce", "manualPath", "undo", "confirm",
  "cancel", "status"
];

/**
 * The phone/desktop split, matching styles.css's `@media (min-width: 900px)` desktop block.
 * One number in one place: a layout that disagreed with the stylesheet would put the desktop
 * control set into the phone's stacked layout, which is the shape of the defect itself.
 */
export const COMPACT_MAX_WIDTH = 899;

export function isCompact(viewportWidth: number): boolean {
  return viewportWidth <= COMPACT_MAX_WIDTH;
}

/**
 * On a phone, show what the current mode needs and nothing else.
 *
 * Idle drops Confirm/Cancel/Undo — every one of them is disabled while idle, so hiding them
 * costs the player nothing and buys back the rows that were covering the map. Manual path is
 * the exception that used to be lumped in with them (issue #510): it is never disabled, and
 * idle is the only phone state from which the mode it toggles can be entered at all. An
 * order in progress drops the reverse: navigation and the two spend actions, because while a
 * destination is owed the map IS the interface, and pinch, drag and double-tap still pan and zoom
 * without the cluster (see input.ts's tapWaitsForDoubleTap — double-tap was in fact disabled in
 * this mode until #967; in manual-path mode it still is, so there pinch is the zoom). Confirm and Cancel are never dropped — that is the spec's
 * second required property, and the test states it as a law rather than trusting this list.
 *
 * Desktop was returned untouched in every mode when #195 wrote this: #180 had just fixed that
 * layout to one row and this task was the mobile half of the same surface. Two facts have since
 * been measured out of that row — the empty status line (#887) and the two unrelated spend actions
 * while a march is being planned (#894) — so the desktop set is the full list minus those: every
 * control in every mode except the status line while silent, and Garrison and Recruit while a
 * destination or path is owed (Reinforce stays; see the branch below).
 */
export function toolbarControls(opts: {
  compact: boolean;
  mode: "idle" | "dest" | "path" | "garrison";
  hasProgress: boolean;
  sendState: "idle" | "sending" | "failed";
  /**
   * Whether an ARMY is selected at all — the one control here whose place depends on the
   * SELECTION rather than the mode.
   *
   * Presence, not permission. #709 asked the narrower question (is it at the capital?) on #381's
   * rule that a control offered where the order can only be refused is an affordance that lies.
   * Playtest #826 measured what hiding it cost instead: Reinforce became the one action that
   * answered "why can't I do this" by not existing, worst exactly when a player's only army is
   * dying at the front. #716 had already settled the better answer — a disabled control carrying
   * its own reason — so the refusal now shows itself, and toolbar.ts decides the enabled state.
   *
   * With no army selected it stays out: there is no subject to reinforce, so there is nothing to
   * explain, and a disabled button would answer a question nobody asked.
   */
  armySelected?: boolean;
  /**
   * Whether the selected army's Reinforce is BLOCKED — it stands off the capital (#827/#830). A
   * desktop planning bar with a route laid drops a blocked Reinforce (issue #972): it offers no
   * action there, and toolbar.ts moves its reason to the sentence above the bar. Absent means no.
   */
  reinforceBlocked?: boolean;
}): ToolbarControl[] {
  const offered = (controls: ToolbarControl[]): ToolbarControl[] =>
    opts.armySelected === true ? controls : controls.filter((c) => c !== "reinforce");

  // The status line is empty unless a submit is in flight or has failed, but an empty one is
  // still a flex item — enough, at 390px, to push the last control onto a row of its own.
  // Silence should take no space.
  //
  // Desktop needs the same rule (issue #887, playtest #885 obs 2), and did not have it: this
  // branch returned the whole list unconditionally. Measured at 1280x800, planning any real route
  // grows the plan group from 108px to ~246px, the action row runs out, and the item that wraps
  // to a second row is the status line at ZERO pixels wide — 94px of bar becoming 145px, 51px of
  // map traded for an invisible element.
  const withStatus = (controls: ToolbarControl[]): ToolbarControl[] =>
    opts.sendState === "idle" ? controls : [...controls, "status"];

  // The two spend actions that are not about this plan give way while one is being laid (issue
  // #894, playtest #892 obs 1) — #195's rule for the phone, applied to the desktop row that has
  // now run out of width too.
  //
  // Measured at 1280x800 with an army selected on its own capital and an ordinary route
  // (`54 hexes · ~3 ticks`): the action row wants 1,142px of items plus 45px of gaps against
  // 1,261px available, and Reinforce's 135px is what puts Confirm and Cancel on a row of their
  // own — 94px of bar becoming 145px, on the most ordinary march there is, since the capital is
  // where new armies muster. Probed in the live page, one button is never enough (hiding any
  // single one leaves 145px) and these two together are: 94px, the same one row a selection away
  // from the capital already gets.
  //
  // Reinforce is the spend action that STAYS, and not only because it is about the army being
  // commanded: selecting an army is what enters this mode (OrderBuilder.enterMoveMode), and
  // `cancel()` clears the selection, so `idle` with an army selected is a state the client cannot
  // reach. Dropping Reinforce here would delete the control rather than move it.
  //
  // Unless it is BLOCKED and a route is laid (issue #972, playtest #971 obs 1). An army off its
  // capital planning a march with a threat line — any attack planned from the front — wanted
  // ~1,514px against 1,261 at 1280 (the blocked label is 211px, the threat line 321px), and the
  // bar wrapped again. A blocked Reinforce offers no action; its only content is #830's reason,
  // which toolbar.ts moves to the sentence above the bar that the phone already uses, so dropping
  // the button moves the explanation rather than deleting it. Only once a route is laid: before
  // that the move hint owns the spot above the bar, and a bar with no route summary and no threat
  // line has the width for the button.
  //
  // That alone still left 1,298px, so Legend goes too while planning — the control with nothing
  // to do with the plan (#195's rule, the phone already drops it here), one tap away in the
  // drawer's Legend tab. Unconditional within planning rather than keyed on the threat line, so
  // it does not blink in and out as the destination moves near a foe and away.
  if (!opts.compact) {
    const planning = opts.mode === "dest" || opts.mode === "path";
    const dropBlockedReinforce = planning && opts.hasProgress && opts.reinforceBlocked === true;
    const desktop = ALL.filter(
      (c) =>
        c !== "status" &&
        !(planning && (c === "garrison" || c === "recruit" || c === "legend")) &&
        !(dropBlockedReinforce && c === "reinforce")
    );
    return withStatus(offered(desktop));
  }

  switch (opts.mode) {
    case "idle":
      // manualPath is here because idle is the ONLY phone state it can be offered from, and
      // without it the feature has no phone entry point at all (issue #510): `path` mode is
      // entered only by toggling manualPath, and it used to be listed only in `path` — the one
      // control that reaches the mode, shown only to players already in it.
      //
      // It is also the one control #195's rationale below never covered. That argument is
      // "everything hidden here is disabled while idle, so hiding it costs nothing" — true of
      // Confirm/Undo/Cancel, and false of manualPath, which is a live toggle in every mode and
      // is never disabled. Toggling it while idle already has designed behaviour: the hint
      // switches to "Manual path: tap an army, then step it one adjacent hex at a time" (#497),
      // which until now only a desktop player could ever reach.
      //
      // Measured cost at 390x844: the idle bar goes from two rows (110px) to three (160px).
      // Position in this list does NOT move it up — renderToolbar only toggles `hidden`, so the
      // DOM order is fixed where the buttons are built, and reordering here changes nothing
      // (probed). Buying that row back means a narrower control, not a different list.
      //
      // Reinforce joins the two spend actions here and only here, on the same rule: while a
      // destination is owed the map IS the interface, so it goes with them mid-order.
      return withStatus(offered(["zoom", "legend", "garrison", "recruit", "reinforce", "manualPath"]));
    case "garrison":
      // The in-bar hint stays HERE and only here: garrison mode has no floating hint of its own
      // (moveHintVisible covers dest mode alone), so dropping it would leave a phone player in a
      // mode with nothing telling them what it wants. #185 is fixing that text; this keeps
      // whatever it lands on visible on a phone.
      return withStatus(["hint", "cancel"]);
    case "path":
      return withStatus(["manualPath", "undo", "confirm", "cancel"]);
    case "dest":
      // No in-bar hint: it reads "Move: tap an army, then a destination", which is the IDLE
      // instruction and is already done by the time we are here — and the floating hint above the
      // bar says the useful thing ("Tap a destination — then Confirm."). On a phone that line
      // costs a whole row of map.
      //
      // Undo only once there is a route to take back; an always-present disabled button is one
      // more thing between the player and the map.
      return opts.hasProgress
        ? withStatus(["undo", "confirm", "cancel"])
        : withStatus(["confirm", "cancel"]);
  }
}
