import { describe, expect, it } from "vitest";
// The service worker exports its pure parser and guards its worker-only wiring, so a node
// import is safe — that guard is itself part of the contract. Plain JS, hence the ts-expect-error
// for the missing declaration; the shape is asserted right below.
// @ts-expect-error -- sw.js is deliberately dependency-free plain JS with no .d.ts
import { parsePushPayload } from "../public/sw.js";

describe("sw payload parsing (round-6 Task 7)", () => {
  it("splits the tick prefix into the title and keeps the rest as body", () => {
    expect(parsePushPayload("Tick 2401: a force in battle (−12); you lost 3 hexes to Redmark"))
      .toEqual({ title: "Extra Reality — Tick 2401", body: "a force in battle (−12); you lost 3 hexes to Redmark" });
  });

  it("an unparseable payload still produces a notification, never nothing", () => {
    expect(parsePushPayload("gibberish")).toEqual({ title: "Extra Reality", body: "gibberish" });
    expect(parsePushPayload("")).toEqual({ title: "Extra Reality", body: "Something happened — come look." });
  });
});
