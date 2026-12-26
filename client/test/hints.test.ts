// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { mountHintAboveToolbar } from "../src/ui/hints";

describe("mountHintAboveToolbar", () => {
  it("parents the hint to the toolbar, not to whatever container was handy", () => {
    // The mechanism is the whole fix (#213). A hint parented to the app root can only be placed
    // by a fixed offset from the bottom of the screen, and the toolbar's height is not fixed — at
    // 390x844 it is 276px tall, so the 4.5rem offset printed the refusal INSIDE the button stack.
    // Anchored to the bar, "directly above it" holds at every height.
    const app = document.createElement("div");
    const toolbar = document.createElement("div");
    toolbar.className = "toolbar";
    app.appendChild(toolbar);

    const hint = mountHintAboveToolbar(toolbar, "path-error-hint");

    expect(hint.parentElement).toBe(toolbar);
    expect(hint.parentElement).not.toBe(app);
    expect(hint.className).toBe("path-error-hint");
  });

  it("starts empty and hidden — it is shown by adding .visible, not by existing", () => {
    const toolbar = document.createElement("div");
    const hint = mountHintAboveToolbar(toolbar, "move-hint");

    expect(hint.textContent).toBe("");
    expect(hint.classList.contains("visible")).toBe(false);
  });

  it("gives both hints the same anchor, since they share one spot by design", () => {
    // main.ts suppresses the move hint while an error is flashing; that only reads as "the same
    // spot" if the two are actually positioned against the same thing.
    const toolbar = document.createElement("div");
    const error = mountHintAboveToolbar(toolbar, "path-error-hint");
    const move = mountHintAboveToolbar(toolbar, "move-hint");

    expect(error.parentElement).toBe(move.parentElement);
  });
});
