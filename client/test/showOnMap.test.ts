// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { showHexOnMap } from "../src/ui/showOnMap";
import { Drawer } from "../src/ui/drawer";
import { COMPACT_MAX_WIDTH } from "../src/ui/toolbarLayout";

const PHONE = 390;
const DESKTOP = 1280;

function openDrawer(): Drawer {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const drawer = new Drawer(host, { renderTab: () => {} });
  drawer.open("empire");
  return drawer;
}

/**
 * "Show it on the map" has to leave the map showing (issue #809, playtest #808 obs 2).
 *
 * The drawer covers 85 % of a phone, so a row whose whole purpose is answering "where is it"
 * recentred the map and then went on hiding it — the player had to close the drawer themselves to
 * see what they had asked to look at. `onMoveArmy` already closed it, for the same reason in its
 * own words; the two rows that need the map more did not.
 */
describe("showHexOnMap (issue #809)", () => {
  it("centres the map and closes the drawer on a phone", () => {
    const drawer = openDrawer();
    const centred: number[] = [];
    showHexOnMap(605, { center: (h) => centred.push(h), drawer, viewportWidth: PHONE });
    expect(centred).toEqual([605]);
    expect(drawer.isOpen()).toBe(false);
  });

  it("leaves the drawer open on a desktop, where it covers a strip and not the map", () => {
    // #195's rule: mode-dependent chrome branches on the viewport rather than behaving one way
    // everywhere. Closing the drawer on a wide screen would throw away the list the player is
    // working through to solve a problem they do not have.
    const drawer = openDrawer();
    const centred: number[] = [];
    showHexOnMap(605, { center: (h) => centred.push(h), drawer, viewportWidth: DESKTOP });
    expect(centred).toEqual([605]);
    expect(drawer.isOpen()).toBe(true);
  });

  it("splits at the same width the stylesheet and the toolbar split at", () => {
    // One number in one place: a second copy of the phone/desktop boundary is a copy that drifts.
    const atBoundary = openDrawer();
    showHexOnMap(1, { center: () => {}, drawer: atBoundary, viewportWidth: COMPACT_MAX_WIDTH });
    expect(atBoundary.isOpen()).toBe(false);

    const justOver = openDrawer();
    showHexOnMap(1, { center: () => {}, drawer: justOver, viewportWidth: COMPACT_MAX_WIDTH + 1 });
    expect(justOver.isOpen()).toBe(true);
  });

  it("still centres when the drawer was never open", () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const drawer = new Drawer(host, { renderTab: () => {} });
    const centred: number[] = [];
    showHexOnMap(42, { center: (h) => centred.push(h), drawer, viewportWidth: PHONE });
    expect(centred).toEqual([42]);
    expect(drawer.isOpen()).toBe(false);
  });

  it("is what the city and garrison rows actually call", () => {
    // main.ts mounts the whole app on import, so this reads the source — copy.test.ts's own
    // reason for doing the same. Without it the behaviour above could be perfect and unreachable,
    // which is exactly the shape of this defect: the helper existed for Move and was not used.
    const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../src/main.ts"), "utf8");
    for (const handler of ["onCenterHex", "onGarrisonTap"]) {
      const body = new RegExp(`${handler}\\(([^)]*)\\)\\s*\\{([\\s\\S]*?)\\n    \\},`).exec(src);
      expect(body, `${handler} not found in main.ts — has it been renamed?`).not.toBeNull();
      expect(body![2], `${handler} does not go through showHexOnMap`).toMatch(/showHexOnMap\(/);
    }
  });
});
