// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import type { ReleaseNote } from "../src/releaseNotes";
import { renderNews } from "../src/ui/news";

const NOTES: ReleaseNote[] = [
  { id: "2026-09-08", title: "Sieges and respawn", bullets: ["A capital says how long it has left.", "Respawn from the Empire tab."] },
  { id: "2026-09-02", title: "The first cut", bullets: ["Everything, once."] }
];

const render = (notes: ReleaseNote[], seenId: string | null): HTMLElement => {
  const el = document.createElement("div");
  renderNews(el, notes, seenId);
  return el;
};

describe("renderNews (issue #627)", () => {
  it("lists the releases newest first, each with its date, title and bullets", () => {
    const el = render(NOTES, "2026-09-08");
    const titles = [...el.querySelectorAll(".news-title")].map((n) => (n.textContent ?? "").trim());
    expect(titles).toEqual(["2026-09-08 — Sieges and respawn", "2026-09-02 — The first cut"]);

    const first = el.querySelectorAll(".news-note")[0];
    expect([...first.querySelectorAll("li")].map((n) => n.textContent)).toEqual([
      "A capital says how long it has left.",
      "Respawn from the Empire tab."
    ]);
  });

  it("marks only the notes newer than the one last seen", () => {
    const el = render(NOTES, "2026-09-02");
    const marked = [...el.querySelectorAll(".news-note")].map((n) => n.querySelector(".news-new") !== null);
    expect(marked).toEqual([true, false]);
    expect(el.querySelector(".news-new")!.textContent).toBe("New");
  });

  it("marks nothing when the newest note has been seen", () => {
    expect(render(NOTES, "2026-09-08").querySelector(".news-new")).toBeNull();
  });

  it("marks nothing on a first visit — a new player does not start with homework", () => {
    // Null is "no key yet", which main.ts writes on load precisely so the first session is not
    // greeted with a backlog it never missed.
    expect(render(NOTES, null).querySelector(".news-new")).toBeNull();
  });

  it("says so when there are no notes, rather than rendering an empty tab", () => {
    const el = render([], null);
    expect(el.textContent).toContain("No release notes yet.");
    expect(el.querySelectorAll(".news-note")).toHaveLength(0);
  });

  it("replaces what was there — a re-render must not stack notes", () => {
    const el = document.createElement("div");
    renderNews(el, NOTES, null);
    renderNews(el, NOTES, null);
    expect(el.querySelectorAll(".news-note")).toHaveLength(2);
  });

  it("renders bullets as text, never as markup", () => {
    // The notes are repo files, not user input, but a bullet is still copy: writing it through
    // innerHTML would make a stray `<` in a future note a rendering bug at best.
    const el = render([{ id: "2026-09-08", title: "T", bullets: ["<b>not bold</b>"] }], null);
    expect(el.querySelector("li")!.textContent).toBe("<b>not bold</b>");
    expect(el.querySelector("li b")).toBeNull();
  });
});
