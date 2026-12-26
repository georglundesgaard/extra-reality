import { Application } from "pixi.js";
import { bootSequence } from "./boot";
import { hexCenter } from "./hexgeo";
import { animateTo, attachInput, Camera, pointOnScreen, tapWaitsForDoubleTap, ZOOM_STEP, zoomKeepingCursor, zoomLimitsFor } from "./input";
import { MapRenderer } from "./map";
import { buildMotifAtlas } from "./motifAtlas";
import {
  changePassword,
  connectEvents,
  getChunk,
  getMeta,
  getBuildInfo,
  getOrders,
  getReportHistory,
  login,
  logout,
  loginErrorMessage,
  respawn
} from "./net";
import type { EventsHandle } from "./net";
import { OrderBuilder } from "./orders";
import type { PathErrorReason } from "./orders";
import { Store } from "./store";
import { attachIdleFocusHint, describeCursorHex, KeyboardCursor } from "./keyboardCursor";
import { homeTarget, moveHintText, moveHintVisible, openingTarget, overlayTarget, renderToolbar } from "./ui/toolbar";
import type { ToolbarHandle } from "./ui/toolbar";
import type { PanelCallbacks } from "./ui/panel";
import { renderPanel } from "./ui/panel";
import {
  countdownLine,
  refreshReportHistory,
  ReportLog,
  renderReport,
  seedReportHistoryInto,
  TickWatch
} from "./ui/report";
import { Drawer } from "./ui/drawer";
import { showHexOnMap } from "./ui/showOnMap";
import { renderNews } from "./ui/news";
import { newestNoteId, releaseNotes } from "./releaseNotes";
import { markNewsSeen, newsSeenId, unreadNews } from "./session";
import { mountHintAboveToolbar } from "./ui/hints";
import { renderLegendContent } from "./ui/legend";
import { LAST_STEP, shouldSkipArmyWalkthrough, Tutorial } from "./tutorial";
import { syncTutorialToTicks } from "./tutorialTicks";
import { renderLoginForm, setLoginVersion } from "./ui/login";
import { formatVersion, markDocumentVersion } from "./version";
import { renderTutorialCard } from "./ui/tutorialCard";

/**
 * Dev harness for Tasks 24-26: a login form, then the game screen — a
 * full-bleed map with a bottom toolbar and a ☰ drawer (Empire/Log/Legend)
 * — driving OrderBuilder: tap an army to start a move path, tap hexes to
 * add waypoints, then Confirm/Cancel/Undo, or Garrison/Recruit/Submit.
 */

const COUNTDOWN_REFRESH_MS = 30_000;
const PATH_ERROR_HINT_MS = 2500;
/** How long the tapped-but-unreachable hex flashes red (design spec: "target flashes red"). */
const PATH_ERROR_FLASH_MS = 600;
/** Guided first-steps tutorial (Task 7): localStorage flag gating whether it auto-shows on
 *  login. The spec's companion "2s after the login camera settles" advance is gone with issue
 *  #569 — it was the only step a clock could complete, and it completed step 0 before a new
 *  player had read it. */
const TUTORIAL_SEEN_KEY = "er-tutorial-seen";
/** Which card the player was on when they last closed the walkthrough (issue #938), so "?" can
 *  bring them back to it rather than to the opening card. Written beside the seen flag, by the
 *  same dismissal, and read back into the state machine at construction — a tab closed
 *  mid-walkthrough is not a reason to start over. Absent, unparseable or out of range reads as
 *  "nothing remembered", which is the pre-#938 behaviour. */
const TUTORIAL_DISMISSED_AT_KEY = "er-tutorial-dismissed-at";

function rememberedCard(): number | null {
  const raw = localStorage.getItem(TUTORIAL_DISMISSED_AT_KEY);
  if (raw === null) return null;
  const step = Number(raw);
  return Number.isInteger(step) && step >= 0 && step <= LAST_STEP ? step : null;
}

const PATH_ERROR_MESSAGES: Record<PathErrorReason, string> = {
  unreachable: "No land route",
  cap: "No route found",
  unloaded: "Map still loading",
  occupied: "That hex already has a garrison",
  // #285: a disband beside a move for one army is two incompatible intents — the second is
  // refused with the reason, never resolved silently at the tick.
  "move-queued": "That army has a queued move — cancel it first",
  "disband-queued": "That army is set to disband — cancel that order first",
  // Issue #498: the placement-mode refusals that used to be silent.
  "not-yours": "That hex isn't yours",
  "not-adjacent": "Choose a hex next to the last one",
  water: "Armies can't cross water",
  "same-hex": "That army is already there"
};

function requireAppElement(): HTMLElement {
  const el = document.getElementById("app");
  if (!el) {
    throw new Error("#app element not found");
  }
  return el;
}

const appElement = requireAppElement();

interface GameLayout {
  mapHost: HTMLDivElement;
  countdownEl: HTMLDivElement;
}

/**
 * Builds the game screen's DOM shell: a full-bleed map host plus the next-tick countdown pill.
 * Everything else the player can open — the empire panel, the tick log, the legend — lives
 * behind the ☰ drawer that startGame builds on top of this (see ui/drawer.ts), so the layout
 * itself no longer differs between phone and desktop.
 */
function buildLayout(): GameLayout {
  appElement.innerHTML = "";
  appElement.classList.add("game-layout");

  const mapHost = document.createElement("div");
  mapHost.className = "map-host";

  const countdownEl = document.createElement("div");
  countdownEl.className = "countdown";
  countdownEl.textContent = "Next tick: —";

  appElement.append(mapHost, countdownEl);

  return { mapHost, countdownEl };
}

/** Inverse of chunkId(cx, cy, chunksX) from chunk.ts. */
function chunkCoordsFromId(id: number, chunksX: number): { cx: number; cy: number } {
  return { cx: id % chunksX, cy: Math.floor(id / chunksX) };
}

/** Loads every chunk of the world up front (fine for MVP map sizes). `worldGen` rides into every
 *  chunk URL so a reseeded world can never hit the old world's immutable cache entries (#328). */
async function loadAllChunks(store: Store, chunksX: number, chunksY: number, tick: number, worldGen?: number | null): Promise<void> {
  const loads: Promise<void>[] = [];
  for (let cy = 0; cy < chunksY; cy++) {
    for (let cx = 0; cx < chunksX; cx++) {
      loads.push(getChunk(cx, cy, tick, worldGen).then((chunk) => store.putChunk(chunk)));
    }
  }
  await Promise.all(loads);
}

async function startGame(store: Store): Promise<void> {
  const meta = store.state.meta;
  if (!meta) {
    throw new Error("startGame called before meta was set");
  }

  const layout = buildLayout();

  const app = new Application();
  await app.init({ resizeTo: layout.mapHost, background: 0x0a0a12 });
  layout.mapHost.appendChild(app.canvas);

  // Thirty motifs, drawn once into one texture (round-9 spec §2). Null without a 2D context, and
  // the renderer then draws the map exactly as it did before terrain motifs existed.
  const motifAtlas = buildMotifAtlas();
  const renderer = new MapRenderer(app, store, motifAtlas);
  const builder = new OrderBuilder(store);

  const reportLog = new ReportLog();

  // PWA shell + push delivery (round-6 Task 7): registered after login, as a module so sw.js can
  // also export its pure payload parser to tests. Failure is logged and ignored — the game does
  // not need the worker.
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("/sw.js", { type: "module" }).catch((err: unknown) => {
      console.warn("service worker registration failed", err);
    });
  }

  // Guided first-steps tutorial (Task 7): a fresh device (no "er-tutorial-seen" flag) starts it
  // visible at step 0; a returning one starts it done/hidden. See tutorial.ts for the state
  // machine and the event wiring below (Home press, army selection,
  // dest-path render, and a successful submit).
  const tutorial = new Tutorial(localStorage.getItem(TUTORIAL_SEEN_KEY) === "1", rememberedCard());
  const tutorialEl = document.createElement("div");
  tutorialEl.className = "tutorial-container";
  appElement.appendChild(tutorialEl);
  const tickMinutes = meta.tickMinutes;
  const initialNextTickAt = meta.nextTickAt;
  function renderTutorial(): void {
    // nextTickAt is read live off the store (not the `meta` snapshot captured at login) since it
    // moves forward every tick — the final step's countdown line must track it, not freeze at
    // whatever it was on login. Falls back to the login-time snapshot only in the (practically
    // unreachable) case the store's meta went missing after startup.
    const nextTickAt = store.state.meta?.nextTickAt ?? initialNextTickAt;
    const hasArmies = (store.state.meta?.me?.armies.length ?? 0) > 0;
    renderTutorialCard(tutorialEl, tutorial.state, { tickMinutes, nextTickAt, hasArmies }, () => {
      localStorage.setItem(TUTORIAL_SEEN_KEY, "1");
      // Before the event, which is what moves the step off the card being dismissed (#938).
      localStorage.setItem(TUTORIAL_DISMISSED_AT_KEY, String(tutorial.state.step));
      tutorial.handle("dismissed");
    });
    // Mobile: the countdown pill and the tutorial card both dock at the top edge — hide the pill
    // while the card is showing rather than trying to offset it below a card whose height varies
    // per step's text (see styles.css's .countdown.countdown-hidden, reset to visible on desktop
    // where the two never overlap in the first place). Once the tutorial reaches its final step,
    // the card shows its own live countdown line (see tutorialCard.ts), so the pill no longer
    // needs to stay hidden — only steps 0..LAST_STEP-1 hide it.
    layout.countdownEl.classList.toggle("countdown-hidden", tutorial.state.visible && tutorial.state.step < LAST_STEP);
  }
  /**
   * Steps 0..3 walk the player through tapping an army, routing it and confirming. An empire that
   * owns no armies can do none of that — every marker on screen is someone else's — so the card
   * parked forever with the X as the only way out (#427), and the "?" restart re-parked it at
   * step 0 (#447).
   *
   * The decision itself is shouldSkipArmyWalkthrough, in tutorial.ts: arrival and restart are the
   * same question, and this used to answer it with its own inline rule, which is how the two
   * paths diverged. Re-checked on every tutorial and store change, so a reopen and a mid-session
   * loss of the last army both land here; Tutorial.handle ignores the event once the terminal
   * step is reached, so it can fire as often as it likes.
   */
  function syncArmyless(): void {
    if (shouldSkipArmyWalkthrough(tutorial.state, store.state.meta?.me)) tutorial.handle("no-armies");
  }
  // Skip before painting, so the unsatisfiable step is never the frame the player sees.
  tutorial.onChange = () => {
    syncArmyless();
    renderTutorial();
  };
  renderTutorial();

  // army-selected: fires once per fresh selection (id changes to a non-null value), so re-picking
  // the same army or deselecting never re-fires it.
  // Garrison selections deliberately do NOT fire it: the tutorial step is about armies.
  const selectedArmyId = (): number | null => {
    const sel = store.state.selection;
    return sel !== null && sel.kind === "army" ? sel.id : null;
  };
  let lastSelectedArmyId: number | null = selectedArmyId();
  store.subscribe(() => {
    const id = selectedArmyId();
    if (id !== null && id !== lastSelectedArmyId) {
      tutorial.handle("army-selected");
    }
    lastSelectedArmyId = id;
    syncArmyless();
  });

  /** Centers the camera on `hex`'s world position, keeping the current zoom level. */
  function centerCameraOnHex(hex: number): void {
    const m = store.state.meta;
    if (!m) return;
    // Route through hexgeo's hexCenter (odd-r offset: odd rows are +0.5 right of even rows)
    // rather than reimplementing the col+0.5 square-grid math here, which centered on the wrong
    // point for every hex in an odd row.
    const { x, y } = hexCenter(hex, m.width);
    const cam = renderer.camera;
    cam.x = x - app.screen.width / cam.scale / 2;
    cam.y = y - app.screen.height / cam.scale / 2;
    syncCamera();
  }

  /**
   * Assigned by the renderToolbar call below. Every syncCamera caller runs from an event handler
   * or a later setup step, so it is always set by the time one fires — the null is only for the
   * window between this declaration and that assignment.
   */
  let toolbar: ToolbarHandle | null = null;

  /**
   * renderer.syncCamera() plus the zoom cluster's enabled state. They travel together because the
   * cluster's state is derived from Camera.scale/minScale, which change on every pan, pinch and
   * animation frame WITHOUT a store notification — so the toolbar's own store-driven render()
   * cannot see them, and a silently-bottomed-out − button was exactly the #421 complaint.
   */
  function syncCamera(): void {
    renderer.syncCamera();
    toolbar?.setZoomLimits(zoomLimitsFor(renderer.camera.scale, renderer.camera.minScale));
  }

  /** Converts a homeTarget-style world point + zoom into a camera pose that centers it on the current viewport. */
  function cameraPoseCenteredOn(target: { x: number; y: number; scale: number }): {
    x: number;
    y: number;
    scale: number;
  } {
    const sx = app.screen.width / 2;
    const sy = app.screen.height / 2;
    return { x: target.x - sx / target.scale, y: target.y - sy / target.scale, scale: target.scale };
  }

  /**
   * Clamps a target camera pose the same way Camera.clamp() would (world bounds vs. the current
   * viewport size), by running the real clamp math on a scratch Camera rather than duplicating
   * it. Animating toward an already-clamped target means the final synced frame's syncCamera()
   * call (which also clamps the live camera) lands on the same pose animateTo already wrote,
   * instead of yanking it sideways on the very last frame.
   */
  function clampPose(pose: { x: number; y: number; scale: number }): { x: number; y: number; scale: number } {
    const m = store.state.meta;
    if (!m) return pose;
    const scratch = new Camera(pose.x, pose.y, pose.scale);
    scratch.fitTo(m.width, m.height, app.screen.width, app.screen.height);
    scratch.clamp(m.width, m.height, app.screen.width, app.screen.height);
    return { x: scratch.x, y: scratch.y, scale: scratch.scale };
  }

  /** Camera pose that zooms by `factor` (clamped) while keeping the current screen-center world point fixed. */
  function zoomTarget(factor: number): { x: number; y: number; scale: number } {
    const cam = renderer.camera;
    const sx = app.screen.width / 2;
    const sy = app.screen.height / 2;
    const worldX = cam.x + sx / cam.scale;
    const worldY = cam.y + sy / cam.scale;
    const newScale = cam.clampScale(cam.scale * factor);
    return { x: worldX - sx / newScale, y: worldY - sy / newScale, scale: newScale };
  }

  /** In-flight camera animation's cancel function, if any — starting a new animation (another
   *  zoom click, a double-tap, Home) or any raw user input (drag/pinch/wheel/tap — see
   *  attachInput's callbacks below) cancels whatever was already running so nothing fights over
   *  the camera. */
  let cancelCameraAnimation: (() => void) | null = null;

  /**
   * Drives an animateTo animation off the Pixi ticker (real time via performance.now()),
   * re-syncing the renderer's camera transform every frame and cleaning up once the animation
   * reports done. The target is clamped up front (see clampPose) so the animation's own final
   * write already matches what syncCamera()'s clamp would produce — animateTo itself never
   * inspects `cam` to decide whether to stop; only an explicit cancelCameraAnimation() call (or
   * reaching `ms`) ends it, per input.ts's animateTo contract.
   */
  function animateCameraTo(target: { x: number; y: number; scale: number }, ms: number): void {
    cancelCameraAnimation?.();
    const anim = animateTo(renderer.camera, clampPose(target), ms, () => performance.now());
    const tick = (): void => {
      const continuing = anim.step(performance.now());
      syncCamera();
      if (!continuing) {
        app.ticker.remove(tick);
        cancelCameraAnimation = null;
      }
    };
    cancelCameraAnimation = () => {
      anim.cancel();
      app.ticker.remove(tick);
      cancelCameraAnimation = null;
    };
    app.ticker.add(tick);
  }

  /**
   * The world point the keyboard cursor is on, or null when no cursor is live (idle mode) — the
   * one thing a zoom must not lose (issue #750).
   */
  function cursorPoint(): { x: number; y: number } | null {
    const hex = keyboardCursor?.hex ?? null;
    const m = store.state.meta;
    if (hex === null || !m) return null;
    return hexCenter(hex, m.width);
  }

  /** A zoom that keeps the keyboard cursor in view — see zoomKeepingCursor (issue #750). Applied
   *  to the toolbar's buttons, which are the zoom a keyboard player reaches; a double-tap is a
   *  pointer action anchored where the player is already pointing and stays as it is. */
  function zoomTargetKeepingCursor(factor: number): { x: number; y: number; scale: number } {
    return zoomKeepingCursor(zoomTarget(factor), cursorPoint(), app.screen.width, app.screen.height);
  }

  function onZoomIn(): void {
    animateCameraTo(zoomTargetKeepingCursor(ZOOM_STEP), 150);
  }

  function onZoomOut(): void {
    animateCameraTo(zoomTargetKeepingCursor(1 / ZOOM_STEP), 150);
  }

  function onHome(): void {
    // Home teaches the tutorial nothing (issue #860): it used to be the opening card's only
    // trigger, and a new player has no reason to press it — they are already looking at home — so
    // the card that named their army was shown to nobody who skipped it. The card asks for the
    // selection now, and Home is a camera action again.
    const m = store.state.meta;
    if (!m) return;
    const target = homeTarget(m, app.screen.width);
    if (!target) return;
    animateCameraTo(cameraPoseCenteredOn(target), 150);
  }

  /** Double-tap zooms in 2x (clamped) anchored at the tap point, animated like the zoom buttons. */
  function doubleTapZoom(x: number, y: number): void {
    const cam = renderer.camera;
    const worldX = cam.x + x / cam.scale;
    const worldY = cam.y + y / cam.scale;
    const newScale = cam.clampScale(cam.scale * 2);
    animateCameraTo({ x: worldX - x / newScale, y: worldY - y / newScale, scale: newScale }, 150);
  }


  const panelCallbacks: PanelCallbacks = {
    onChangePassword(current, newPassword) {
      return changePassword(current, newPassword);
    },
    /**
     * Hand the device back (issue #918). The session goes first and the view second: only once
     * the server has answered do we drop the live connection and render the login form, so a
     * refusal leaves the player looking at their own game with the panel's message beside the
     * button, rather than at a login screen over a session that is still open.
     *
     * `disconnect()` rather than a reload: the socket would otherwise keep reconnecting on a
     * cookie that no longer exists, and re-entering the login form is the same path boot() takes
     * for a cold visitor — one place that knows how to render it.
     */
    async onLogout() {
      await logout();
      events?.disconnect();
      showLogin();
    },
    /**
     * Start again after elimination (issue #543). Refetches meta rather than predicting the new
     * empire client-side — the toolbar hint (#367) and the tick story both read from meta, and a
     * predicted-alive client over a server that refused would be the #386 failure class again.
     * Then puts the new capital on screen, because a player who just restarted has no idea where
     * they now are. A refusal rejects, and the panel renders the server's sentence inline.
     */
    async onRespawn() {
      await respawn();
      store.setMeta(await getMeta());
      onHome();
    },
    orders: {
      onCancelOrder(o) {
        void builder.cancelOrder(o);
      },
      // Tapping a queued order puts its subject on screen — the order list is a way of navigating
      // to the thing the order is about, not just a receipt.
      onOrderTap(o) {
        const meta = store.state.meta;
        if (!meta?.me) return;
        if (o.type === "move" || o.type === "disband_army") {
          const army = meta.me.armies.find((a) => a.id === o.armyId);
          if (army) {
            store.select({ kind: "army", id: army.id });
            centerCameraOnHex(army.hex);
          }
        } else if (o.type === "garrison") {
          centerCameraOnHex(o.hex);
        } else if (o.type === "disband_garrison") {
          const g = meta.me.garrisons.find((x) => x.id === o.garrisonId);
          if (g) {
            store.select({ kind: "garrison", id: g.id });
            centerCameraOnHex(g.hex);
          }
        } else {
          const capital = meta.empires.find((e) => e.id === meta.me?.empireId)?.capitalHex;
          if (capital !== undefined) centerCameraOnHex(capital);
        }
      }
    },
    onArmyTap(armyId, hex) {
      store.select({ kind: "army", id: armyId });
      centerCameraOnHex(hex);
    },
    onGarrisonTap(garrisonId, hex) {
      store.select({ kind: "garrison", id: garrisonId });
      showHexOnMap(hex, { center: centerCameraOnHex, drawer, viewportWidth: window.innerWidth });
    },
    // A city has no entity to select — it is not an order target (round-7 spec §2) — so this
    // moves the camera and, on a phone, uncovers it.
    onCenterHex(hex) {
      showHexOnMap(hex, { center: centerCameraOnHex, drawer, viewportWidth: window.innerWidth });
    },
    onMoveArmy(armyId, hex) {
      // Starting a move from the panel: enter move mode, put the army on screen, and close the
      // drawer — the next thing the player does is tap a destination on the map, which the open
      // drawer would be covering.
      builder.selectArmyForMove(armyId);
      centerCameraOnHex(hex);
      drawer.close();
      // Keyboard hand-off (issue #613): the drawer restores focus to the button that opened it,
      // which for a keyboard player is a Move button on a now-closed panel — a dead end, since
      // the next thing to do is choose a hex ON THE MAP. Only for keyboard activations: a pointer
      // user who taps Move gets no focus ring and nothing else changes.
      if (keyboardActivation()) focusMap();
    },
    onDisbandArmy(armyId) {
      builder.disbandArmy(armyId);
    },
    onDisbandGarrison(garrisonId) {
      builder.disbandGarrison(garrisonId);
    }
  };

  // The app's only chrome (see ui/drawer.ts): ☰ opens a right drawer whose three tabs host the
  // renderers that used to live in the desktop sidebar / mobile sheets / legend overlay. It owns
  // no state of its own — every tab re-renders from the store whenever renderUi() runs.
  // Release notes (issue #627): the files bundled at build time, newest first, plus the newest id
  // the ☰ badge and the "New" markers are measured against. Read once — the bundle cannot change
  // under a running page, and a note that fails to parse fails the build, not the session.
  const notes = releaseNotes();
  const newestNote = newestNoteId(notes);
  // In the game, the version rides on meta — already fetched at login and on every tick — so the
  // Legend's footer and the DOM stamp need no request of their own (#636).
  markDocumentVersion(formatVersion(meta.build ?? null, newestNote));
  // What this device had seen BEFORE this load, captured before the first-visit write below: it
  // is what decides which notes wear "New" for the rest of the session.
  const notesSeenAtLoad = newsSeenId();
  // A first visit is never unread: a new player should not arrive to a backlog they never missed.
  // Written now rather than on the first tab open, so the badge starts telling the truth from the
  // NEXT release rather than from this one.
  if (notesSeenAtLoad === null && newestNote !== null) markNewsSeen(newestNote);

  // Which past ticks the player has opened in the Log (issue #684). Held here rather than inside
  // renderReport because that function clears its element on every call and the drawer re-renders
  // the open tab on every store change — expansion in the DOM would close under the reader.
  const expandedTicks = new Set<number>();

  const drawer = new Drawer(appElement, {
    renderTab(tab, body) {
      if (tab === "empire") renderPanel(body, store.state, panelCallbacks, builder.sendState);
      else if (tab === "log") renderReport(body, reportLog, store.state, expandedTicks);
      else if (tab === "news") renderNews(body, notes, notesSeenAtLoad);
      else renderLegendContent(body, store.state.meta, () => drawer.open("news"));
    },
    onTabShown(tab) {
      // Looking at the log IS reading it — drop the unseen-report dot.
      if (tab === "log") drawer.setBadge(false);
      // Same rule for the news (#627), against its own badge source: the two are cleared by two
      // different tabs and the dot stays up while either is outstanding.
      if (tab === "news" && newestNote !== null) {
        markNewsSeen(newestNote);
        drawer.setBadge(false, "news");
      }
      // The Empire tab is where ORDERS THIS TICK is read, so it must not show this client's
      // memory as fact: a second client of the same account (desktop + phone is the normal way a
      // five-minute-tick game gets played) may have queued or replaced orders since. refreshQueue
      // pulls in what the server holds — a read, so a failure is logged, never surfaced as an
      // unsent order (#606).
      // Adopted orders land in the store, and renderUi (store.subscribe, below) re-renders the
      // open tab — no explicit refresh needed here.
      if (tab === "empire") void builder.refreshQueue();
    }
  });

  // A release has landed since this device last looked at the News tab.
  drawer.setBadge(unreadNews(newestNote), "news");

  toolbar = renderToolbar(appElement, {
    store,
    builder,
    overlay: renderer,
    onZoomIn,
    onZoomOut,
    onHome,
    onToggleLegend: () =>
      drawer.isOpen() && drawer.currentTab() === "legend" ? drawer.close() : drawer.open("legend"),
    onReopenTutorial: () => tutorial.handle("reopened")
  });

  // Contextual move hint: shown only while an army is picked and a destination is still owed
  // (see moveHintVisible). It shares the path-error hint's spot on screen, so a flashing error
  // suppresses it — hence the pathErrorShowing flag the onPathError handler below drives.
  // Both hints hang off the toolbar rather than the app root — see mountHintAboveToolbar for why
  // a fixed offset from the bottom of the screen cannot work against a bar whose height changes.
  // This one was already anchored that way; the refusal hint below was not, and printed inside
  // the button stack on a phone until #213.
  const toolbarEl = appElement.querySelector(".toolbar");
  if (!toolbarEl) {
    // renderToolbar ran earlier in startGame, so this cannot happen — but falling back to the
    // app root would position the hint against a container with no height and render it
    // off-screen, i.e. fail silently. Better to say so.
    throw new Error("move hint must be mounted after the toolbar exists");
  }
  // Text is set per mode in updateMoveHint below, not once here: manual path mode asks for a
  // different gesture and used to be told the auto-mode one (#497).
  const moveHintEl = mountHintAboveToolbar(toolbarEl, "move-hint");

  // The map is inset by the toolbar's height rather than sitting under it (#195): on a phone the
  // controls covered the bottom third of the viewport and ate the destination taps aimed at it.
  // Measured, not assumed — the toolbar's height changes with the mode, since an order in
  // progress shows a different, shorter set of controls, and a stale constant would leave either
  // a dead strip or the same overlap back again. The stylesheet ignores this variable at desktop
  // widths, where the toolbar keeps floating over the map as before.
  //
  // `app.resize()` after each change because the renderer sizes itself from .map-host: without it
  // the canvas keeps its old height and the bottom of the map is stretched rather than revealed.
  // (The move hint just parented above is `position: absolute`, so it does not count toward the
  // height — correctly: it floats over the map, but `pointer-events: none` means it takes no
  // taps, which is the property that matters here.)
  const syncToolbarHeight = (): void => {
    const height = Math.ceil(toolbarEl.getBoundingClientRect().height);
    document.documentElement.style.setProperty("--toolbar-h", `${height}px`);
    app.resize();
  };
  new ResizeObserver(syncToolbarHeight).observe(toolbarEl);
  syncToolbarHeight();

  // Login: start the camera at Home (own capital) — no animation on initial load. Or on the army,
  // while the opening card is asking the player to select it and it is not on the capital (#954).
  //
  // Placed after syncToolbarHeight() above (#960): on a phone that shrinks the canvas by the
  // toolbar's height, and a resize keeps the top-left corner, so a pose computed against the whole
  // window sat half a toolbar below the centre of the canvas that stays.
  const initialHome = openingTarget(
    meta,
    app.screen.width,
    app.screen.height,
    tutorial.state.visible && tutorial.state.step === 0
  );
  if (initialHome) {
    const pose = cameraPoseCenteredOn(initialHome);
    renderer.camera.x = pose.x;
    renderer.camera.y = pose.y;
    renderer.camera.scale = pose.scale;
  }
  let pathErrorShowing = false;
  function updateMoveHint(): void {
    const visible = moveHintVisible(builder.mode, pathErrorShowing);
    // Only when it is up: rewriting the text of a hint that is fading out would swap the words
    // mid-transition.
    if (visible) moveHintEl.textContent = moveHintText(builder.mode);
    moveHintEl.classList.toggle("visible", visible);
  }
  updateMoveHint();

  // path-shown / orders-sent: renderToolbar just claimed builder.onModeChange/onSendStateChange
  // for its own re-rendering (see renderToolbar's last lines), so wrap rather than overwrite —
  // both the toolbar's render and the tutorial's event need to run off every change.
  /** Assigned once the map exists (see below); null until then, so an early mode change is safe. */
  let keyboardCursor: KeyboardCursor | null = null;
  /** The map canvas, once Pixi has made one. Focus target for the keyboard hand-off (#613). */
  let mapCanvas: HTMLCanvasElement | null = null;

  /**
   * Whether the gesture that just activated a control came from the keyboard — the same question
   * `:focus-visible` answers, asked in script because the hand-off is a focus MOVE, not a style.
   * Capture phase so it is already true when the control's own click handler runs (a keyboard
   * Enter on a button fires keydown, then a synthetic click).
   */
  let lastGestureWasKey = false;
  document.addEventListener("keydown", () => { lastGestureWasKey = true; }, true);
  document.addEventListener("pointerdown", () => { lastGestureWasKey = false; }, true);
  const keyboardActivation = (): boolean => lastGestureWasKey;
  /** Moves focus to the map so the cursor's keys have somewhere to land. */
  const focusMap = (): void => { mapCanvas?.focus(); };
  const toolbarOnModeChange = builder.onModeChange;
  builder.onModeChange = () => {
    toolbarOnModeChange?.();
    updateMoveHint();
    if (builder.mode.kind === "dest" && builder.mode.path.length > 0) {
      tutorial.handle("path-shown");
    }
    // LAST, deliberately: renderToolbar's own onModeChange (called first, above) repaints the
    // "target" overlay from the mode, which would wipe the cursor highlight if the cursor synced
    // before it (issue #613).
    keyboardCursor?.syncMode();
    // Entering a placement mode from the keyboard hands focus to the map, so the very next key
    // drives the cursor. This covers the toolbar's Garrison button (which calls beginGarrison
    // directly); the drawer's Move button needs its own call as well, because drawer.close()
    // restores focus to itself AFTER this fires — see onMoveArmy.
    if (builder.mode.kind !== "idle" && keyboardActivation()) focusMap();
  };
  let lastSendState = builder.sendState;
  const toolbarOnSendStateChange = builder.onSendStateChange;
  builder.onSendStateChange = () => {
    toolbarOnSendStateChange?.();
    if (lastSendState === "sending" && builder.sendState === "idle") {
      tutorial.handle("orders-sent");
    }
    lastSendState = builder.sendState;
    // The drawer shows the state of each order, and this is the only thing that changes it
    // without the store moving (issue #851) — a send that gives up leaves the order exactly where
    // it was, so nothing else would repaint the row that is now saying the wrong thing.
    drawer.refresh();
  };

  // Transient hint for a dest-mode tap that couldn't route (onPathError): flashed near the
  // toolbar's status line, then auto-hidden — the mode itself is left unchanged by OrderBuilder,
  // so this is purely an explanation for why nothing happened, not a hard error to acknowledge.
  const pathErrorHint = mountHintAboveToolbar(toolbarEl, "path-error-hint");
  let pathErrorTimer: ReturnType<typeof setTimeout> | null = null;
  let pathErrorFlashTimer: ReturnType<typeof setTimeout> | null = null;
  builder.onPathError = (reason, hex) => {
    pathErrorHint.textContent = PATH_ERROR_MESSAGES[reason];
    pathErrorHint.classList.add("visible");
    pathErrorShowing = true;
    updateMoveHint();
    if (pathErrorTimer !== null) clearTimeout(pathErrorTimer);
    pathErrorTimer = setTimeout(() => {
      pathErrorHint.classList.remove("visible");
      pathErrorTimer = null;
      // The failed tap left the mode untouched, so the destination is still owed — bring the
      // hint back now that the error is no longer occupying its spot.
      pathErrorShowing = false;
      updateMoveHint();
    }, PATH_ERROR_HINT_MS);

    // Brief red flash on the hex that couldn't be routed to, alongside the text hint above (per
    // the design spec: "target flashes red"). A style of its own since #973, which took the red
    // off the planning target so that red on a route means danger only: the flash no longer
    // borrows the "target" overlay, so the real routed goal (untouched by a failed tap) stays
    // drawn through it and nothing has to be restored afterwards but the flash's own clearing.
    renderer.setOverlay([hex], "flash");
    if (pathErrorFlashTimer !== null) clearTimeout(pathErrorFlashTimer);
    pathErrorFlashTimer = setTimeout(() => {
      pathErrorFlashTimer = null;
      renderer.setOverlay([], "flash");
    }, PATH_ERROR_FLASH_MS);
  };

  // The rolling promise was the bug (issue #230): the server slides nextTickAt forward whether
  // or not a tick fired, so each render was truthful while the sequence lied through a stall.
  // TickWatch turns the pill honest from evidence the client already holds.
  const tickWatch = new TickWatch();
  // Assigned when connectEvents runs below; updateCountdown fires earlier (renderUi at setup),
  // and a nudge before the connection even exists is meaningless anyway.
  let events: EventsHandle | null = null;
  function updateCountdown(): void {
    const m = store.state.meta;
    if (!m) return;
    const now = new Date();
    const health = tickWatch.observe(m.tick, m.nextTickAt, now, m.tickMinutes);
    // The overdue toast below was truthful but acted on nothing (#337): a half-open socket fires
    // neither onclose nor onerror, so the world froze behind an accurate 'tick is late'. Once
    // per overdue episode, kick the connection — a no-op unless the socket believes it is OPEN.
    if (tickWatch.overdueNudge(now, m.tickMinutes)) events?.nudge();
    layout.countdownEl.textContent = countdownLine(health, m.nextTickAt, now);
    layout.countdownEl.classList.toggle("countdown-stalled", health.state === "stalled");
    // Re-render the tutorial card too: while it's showing its final step's live countdown line
    // (see renderTutorial/tutorialCard.ts), that line needs the same periodic refresh as the
    // pill above. A no-op re-render for every other step/hidden state.
    renderTutorial();
  }

  function renderUi(): void {
    drawer.refresh();
    updateCountdown();
  }

  store.subscribe(renderUi);
  syncTutorialToTicks(store, tutorial);
  renderUi();
  setInterval(updateCountdown, COUNTDOWN_REFRESH_MS);

  await loadAllChunks(store, meta.chunksX, meta.chunksY, meta.tick, meta.worldGen);
  renderer.refreshAll();
  syncCamera();

  attachInput(
    app.canvas,
    renderer.camera,
    {
      onTap(x, y) {
        // A plain tap is deliberate user input: stop any in-flight camera fly-to (Home,
        // zoom-button, or a previous double-tap) rather than let it keep animating underneath
        // whatever the tap just did.
        cancelCameraAnimation?.();
        // Own force markers first, hex geometry second: a marker as DRAWN has a screen-px size
        // floor, so at low zoom it covers several hexes and a tap on the dot you are aiming at
        // must reach the force rather than whatever hex happens to sit under the cursor (#420).
        //
        // The 44 px pick target (#445) is asked for in IDLE mode only. This same line runs in
        // every mode, and in dest/path/garrison the tap names a PLACE: at phone world zoom a
        // 22 px snap is eleven hexes, which would refuse every destination near the selected
        // army as "already there" and redirect one near another own army onto it (review on
        // PR #547).
        const hex = renderer.tapHexAt(x, y, builder.mode.kind === "idle");
        if (hex !== null) {
          builder.tapHex(hex);
        }
      },
      onDoubleTap(x, y) {
        // animateCameraTo (called from doubleTapZoom) already cancels any prior animation
        // itself, but cancel explicitly here too so a double-tap always starts from a
        // fully-stopped camera, never a half-cancelled one.
        cancelCameraAnimation?.();
        doubleTapZoom(x, y);
      },
      onChange() {
        // onChange fires only from direct user input (drag/pinch/wheel — see attachInput):
        // cancel any in-flight animation so the user's own gesture always wins.
        cancelCameraAnimation?.();
        syncCamera();
      }
    },
    { shouldDelayTap: () => tapWaitsForDoubleTap(builder.mode.kind, store.state.selection !== null) }
  );

  /**
   * Keyboard hex cursor (issue #613). Everything else in the UI was already operable without a
   * pointer; choosing a hex — the one action Move, Manual path and Garrison all reduce to — was
   * not, because the canvas could not take focus and no key was bound (playtest #612).
   *
   * The canvas becomes a focusable `role="application"` widget: that role is what tells a screen
   * reader to hand arrow keys through to the page instead of consuming them for its own browse
   * mode, which is exactly the trade this widget wants. The cursor's own state lives in
   * keyboardCursor.ts; this wires it to focus, the overlay, the camera and the live region.
   */
  mapCanvas = app.canvas;
  app.canvas.setAttribute("tabindex", "0");
  app.canvas.setAttribute("role", "application");
  app.canvas.setAttribute("aria-label", "World map");

  // Announces where the cursor is for a player who cannot see the highlight. Polite, so it never
  // interrupts; terrain and owner are the two facts that decide whether a hex is worth choosing.
  const cursorLive = document.createElement("p");
  cursorLive.className = "sr-only";
  cursorLive.setAttribute("aria-live", "polite");
  layout.mapHost.appendChild(cursorLive);

  /** Whether `hex` is currently on screen — an off-screen cursor is flown to, an on-screen one is
   *  not, because moving the camera under a player who just panned there would fight them. */
  function hexOnScreen(hex: number): boolean {
    const m = store.state.meta;
    if (!m) return false;
    const cam = renderer.camera;
    // The arithmetic lives in input.ts now (issue #750): as a closure here it could not be
    // tested, and the behaviour built on it had no coverage at all.
    return pointOnScreen(hexCenter(hex, m.width), cam, app.screen.width, app.screen.height);
  }

  keyboardCursor = new KeyboardCursor(builder, {
    world: () => {
      const m = store.state.meta;
      return m ? { width: m.width, height: m.height } : null;
    },
    armyHex: (id) => store.state.meta?.me?.armies.find((a) => a.id === id)?.hex ?? null,
    capitalHex: () => {
      const m = store.state.meta;
      return m?.empires.find((e) => e.id === m.me?.empireId)?.capitalHex ?? null;
    },
    onCursor(hex) {
      if (hex === null) {
        cursorLive.textContent = "";
        renderer.setOverlay(overlayTarget(builder.mode), "target");
        return;
      }
      renderer.setOverlay([hex], "target");
      // The army the cursor is commanding, so the announcement can say how far it has walked
      // (#843). Only the two modes that HAVE one: garrison mode anchors on the capital and idle
      // on nothing, and neither is an army this sentence can name.
      const mode = builder.mode;
      const commanding =
        mode.kind === "dest" || mode.kind === "path"
          ? store.state.meta?.me?.armies.find((a) => a.id === mode.armyId)
          : undefined;
      cursorLive.textContent = describeCursorHex(
        store.state,
        hex,
        commanding === undefined ? null : { hex: commanding.hex, armyId: commanding.id }
      );
      if (!hexOnScreen(hex)) animateCameraTo(cameraPoseCenteredOn({ ...hexCenter(hex, store.state.meta?.width ?? 0), scale: renderer.camera.scale }), 150);
    }
  });

  app.canvas.addEventListener("keydown", (ev) => {
    if (keyboardCursor.handleKey(ev)) ev.preventDefault();
  });
  // Focus in idle says what to do first (issue #1063): the keys above do nothing until an order is
  // under way, and a player who Tabbed here had no way to know.
  attachIdleFocusHint(app.canvas, keyboardCursor, cursorLive);

  // A resize changes the floor itself (it is derived from the viewport), so this both refits the
  // camera and re-decides whether − still has anywhere to go — see syncCamera.
  app.renderer.on("resize", () => {
    syncCamera();
  });

  /** Refetches `ids` (with `?tick=tick` so the browser cache can't answer with stale bytes),
   *  applies each to the store, and repaints it. */
  const refetchChunks = (ids: Iterable<number>, tick: number): Promise<void> => {
    const chunksX = store.state.meta?.chunksX ?? meta.chunksX;
    return Promise.all(
      [...ids].map(async (id) => {
        const { cx, cy } = chunkCoordsFromId(id, chunksX);
        const chunk = await getChunk(cx, cy, tick, store.state.meta?.worldGen ?? meta.worldGen);
        store.putChunk(chunk);
        renderer.refreshChunk(id);
      })
    ).then(() => undefined);
  };

  events = connectEvents({
    onTick(e) {
      reportLog.push(e);
      const changedIds = store.applyTick(e);
      // A tick just added a log entry the player hasn't seen unless they're looking at the Log
      // tab right now — flag it on ☰ so the news isn't hidden behind closed chrome.
      if (drawer.currentTab() !== "log") drawer.setBadge(true);
      Promise.all([
        // armies/treasury/scoreboard/countdown live on meta, not on tick_completed's payload --
        // without this they'd freeze at their post-login snapshot forever. The store's staleness
        // guard (setMeta) protects against this racing a newer tick/poll response.
        getMeta().then((m) => store.setMeta(m)),
        refetchChunks(changedIds, e.tick)
      ]).catch((err: unknown) => {
        console.error("Failed to refresh after tick", err);
      });
    },
    onMeta(m) {
      store.setMeta(m);
    },
    onReconnect() {
      // Any ticks that landed while disconnected never arrive after the fact (no backlog replay
      // over WS), so treat this like a gapped tick: refetch meta plus every chunk already loaded.
      getMeta()
        .then((m) => {
          store.setMeta(m);
          return refetchChunks(store.state.chunks.keys(), m.tick);
        })
        .catch((err: unknown) => {
          console.error("Failed to refresh after reconnect", err);
        });
      // ...and the Log, which this handler used to forget (issue #775). The history seed below
      // runs once, at startup, so before this every tick that landed during a drop was missing
      // from the session's Log for good — the holes playtest #771 counted, against a server whose
      // rows for the same span are contiguous.
      getReportHistory()
        .then((events) => {
          refreshReportHistory(store, reportLog, events);
          // Repaint explicitly: the filled ticks are usually OLDER than the newest this session
          // has seen, so seedReport refuses and the store never notifies — the Log would keep
          // showing its holes until some unrelated change happened to repaint it.
          drawer.refresh();
          if (drawer.currentTab() !== "log") drawer.setBadge(true);
        })
        .catch((err: unknown) => {
          console.error("Failed to refresh the log after reconnect", err);
        });
    }
  });

  // Seed the Log from the server's stored history — the recent day of reports, not just the
  // newest (#279: one visible tick meant a player away for an evening lost whole campaigns; #177
  // fixed the cold login, this fixes its remaining boundary). Issued after connectEvents on
  // purpose: if a tick lands in the meantime the live event wins — seedReport refuses the older
  // story, and the log merge keeps the live entry while still slotting the missed ticks below it.
  getReportHistory()
    .then((events) => {
      if (!seedReportHistoryInto(store, reportLog, events)) return;
      // Same rule the live tick path uses: unseen news gets the ☰ dot unless the player is
      // already looking at the Log (currentTab() is null while the drawer is closed).
      if (drawer.currentTab() !== "log") drawer.setBadge(true);
    })
    .catch((err: unknown) => {
      console.error("Failed to load the tick report history", err);
    });

  // Seed the order queue from what the server already holds. POST /orders REPLACES the empire's
  // whole set, and a session that never reads it wipes another session's confirmed orders on its
  // first submit (issue #194 — the worst defect a playtest has surfaced). Seeded orders land in
  // submittedOrders, so they render in ORDERS THIS TICK exactly like locally-queued ones and the
  // next submit re-sends them alongside anything new. The store's guard refuses the seed if a
  // local order won the race — see Store.seedSubmittedOrders.
  getOrders()
    .then((orders) => {
      store.seedSubmittedOrders(orders);
    })
    .catch((err: unknown) => {
      console.error("Failed to load queued orders", err);
    });

  // No post-login timer advances the tutorial (issue #569). A flat 2s "the login camera settles"
  // event used to satisfy step 0, so the opening card replaced itself before a new player had
  // read it. The card now waits for the player, like every other step.
}

/**
 * The login screen, from a cold visit or from Log out (issue #918).
 *
 * One function because there is one login form: boot() renders it when there is no session to
 * resume, and the Log out control renders it again when the player has just ended one. A second
 * copy would be a second place for the credits line, the throttle message (#601) and the form
 * itself to drift.
 */
function showLogin(): void {
  // What is running, in the credits line (#636). Best-effort and after the form: the login
  // screen has no session, so this is the one place the unauthenticated /healthz earns its
  // keep — and a version that never arrives must cost the player nothing.
  void getBuildInfo().then((build) => {
    const version = formatVersion(build, newestNoteId(releaseNotes()));
    markDocumentVersion(version);
    setLoginVersion(appElement, version);
  });

  const showError = renderLoginForm(appElement, (username, password) => {
    login(username, password)
      .then((meta) => {
        const store = new Store();
        store.setMeta(meta);
        return startGame(store);
      })
      .catch((err: unknown) => {
        // #601: the message has to name what actually happened — while the login throttle is
        // holding the account, re-checking the password is the one thing that cannot help.
        showError.textContent = loginErrorMessage(err);
      });
  });
}

function boot(): void {
  // Resume before asking (issue #336): a page reload used to render the login form
  // unconditionally even though the session cookie was still valid — see boot.ts. On resume the
  // game mounts from the probed meta exactly as the post-login path would; on 401 or network
  // failure the login form renders exactly as before.
  void bootSequence(
    appElement,
    async (meta) => {
      const store = new Store();
      store.setMeta(meta);
      await startGame(store);
    },
    showLogin
  );
}

boot();
