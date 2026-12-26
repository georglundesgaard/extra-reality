// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { markNewsSeen, newsSeenId, unreadNews } from "../src/session";

/** jsdom 30 ships no localStorage at all, so the backing store is stubbed explicitly. */
function makeFakeStorage(): Storage {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
    clear: () => map.clear(),
    key: (i: number) => [...map.keys()][i] ?? null,
    get length() { return map.size; }
  } as Storage;
}

/**
 * #627: which release the player has read, per device. localStorage is the right home — it is
 * where the resume hint and the tutorial's own seen-flag already live — but it is also the store
 * that throws outright in Safari private mode, so every path here has to survive not having one.
 */
describe("the news-seen flag", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  beforeEach(() => {
    vi.stubGlobal("localStorage", makeFakeStorage());
  });

  it("round-trips the newest id the player has looked at", () => {
    expect(newsSeenId()).toBeNull();
    markNewsSeen("2026-09-08");
    expect(newsSeenId()).toBe("2026-09-08");
  });

  it("badges when a newer note has landed since the last look", () => {
    markNewsSeen("2026-09-02");
    expect(unreadNews("2026-09-08")).toBe(true);
    expect(unreadNews("2026-09-02")).toBe(false);
    // A note OLDER than what was seen is not news; nothing about this is a "differs" check.
    expect(unreadNews("2026-08-30")).toBe(false);
  });

  it("never badges a first visit — a new player does not start with homework", () => {
    expect(newsSeenId()).toBeNull();
    expect(unreadNews("2026-09-08")).toBe(false);
  });

  it("never badges when there are no notes at all", () => {
    markNewsSeen("2026-09-02");
    expect(unreadNews(null)).toBe(false);
  });

  it("survives a storage that is missing or throws, without badging and without throwing", () => {
    // Safari private mode throws on access rather than returning null, which is why session.ts
    // reads it behind a guarded accessor. A player who cannot store the flag sees no badge —
    // wrong-but-quiet beats a broken drawer.
    vi.stubGlobal("localStorage", {
      get getItem(): never { throw new Error("SecurityError"); },
      setItem(): never { throw new Error("SecurityError"); },
      removeItem(): never { throw new Error("SecurityError"); }
    });
    expect(() => markNewsSeen("2026-09-08")).not.toThrow();
    expect(newsSeenId()).toBeNull();
    expect(unreadNews("2026-09-08")).toBe(false);
  });
});
