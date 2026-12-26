import type { Drawer } from "./drawer";
import { isCompact } from "./toolbarLayout";

/**
 * "Show it on the map": put `hex` in the middle of the view and, on a phone, get out of the way.
 *
 * The drawer covers about 85 % of a phone screen. A city or garrison row exists to answer "where
 * is it" (panel.ts's own words on the garrison row), so recentring the map and then continuing to
 * hide it left the player closing the drawer by hand to see what they had just asked to look at
 * (issue #809, playtest #808 obs 2). `onMoveArmy` had closed it since #613 for the same reason —
 * this is that rule applied to the two rows that need the map most.
 *
 * Only on a compact viewport, and at the width the stylesheet and the toolbar already split at:
 * on a desktop the drawer takes a strip rather than the map, and closing it would throw away the
 * list the player is working through to solve a problem they do not have (#195's rule).
 */
export function showHexOnMap(
  hex: number,
  deps: { center: (hex: number) => void; drawer: Drawer; viewportWidth: number }
): void {
  deps.center(hex);
  if (isCompact(deps.viewportWidth)) deps.drawer.close();
}
