/**
 * The floating hints that sit directly above the toolbar: the contextual move hint, and the red
 * refusal hint that explains a tap the game declined.
 */

/**
 * Creates a hint element anchored to the toolbar.
 *
 * Parented to the TOOLBAR rather than the app root, which is the whole point. The bar's height is
 * not fixed — it wraps with the viewport and with the mode — so a hint placed by a fixed offset
 * from the bottom of the screen lands somewhere different on every layout. `.path-error-hint` used
 * a 4.5rem offset written when the bar was short; at 390x844, where the bar is 276px tall, the
 * refusal printed INSIDE the button stack, over "Manual path" and "Undo", ~150px from the map
 * where the tap happened. Playtest #209 reported that as no hint at all, which is a fair reading
 * of a red pill sitting among the buttons (#213).
 *
 * Anchored to the bar with `bottom: 100%`, "directly above the toolbar" holds at every height, on
 * every viewport, in every mode — including the layouts this file has not seen yet.
 *
 * The element starts empty and hidden; callers set the text and add `.visible`.
 */
export function mountHintAboveToolbar(toolbar: Element, className: string): HTMLDivElement {
  const hint = document.createElement("div");
  hint.className = className;
  toolbar.appendChild(hint);
  return hint;
}
