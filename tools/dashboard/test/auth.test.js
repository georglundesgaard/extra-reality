import test from "node:test";
import assert from "node:assert/strict";
import { passwordFromAuthHeader, checkPassword } from "../lib/auth.js";

test("extracts the password from a Basic header", () => {
  const header = "Basic " + Buffer.from("dash:hunter2").toString("base64");
  assert.equal(passwordFromAuthHeader(header), "hunter2");
});

test("a password containing colons survives intact", () => {
  // split(':')[1] takes only the segment between the FIRST and SECOND colon, so a generated
  // password containing ':' could never authenticate — and neither could its truncation, so the
  // service was simply unreachable with no diagnostic. Generated passwords contain colons often.
  const header = "Basic " + Buffer.from("dash:pa:ss:word").toString("base64");
  assert.equal(passwordFromAuthHeader(header), "pa:ss:word");
});

test("an empty password is preserved rather than becoming undefined", () => {
  const header = "Basic " + Buffer.from("dash:").toString("base64");
  assert.equal(passwordFromAuthHeader(header), "");
});

test("a missing or non-Basic header yields null, not a throw", () => {
  assert.equal(passwordFromAuthHeader(undefined), null);
  assert.equal(passwordFromAuthHeader(""), null);
  assert.equal(passwordFromAuthHeader("Bearer abc"), null);
});

test("checkPassword accepts the exact password and rejects near misses", () => {
  assert.equal(checkPassword("pa:ss", "pa:ss"), true);
  assert.equal(checkPassword("pa", "pa:ss"), false);
  assert.equal(checkPassword("pa:ss ", "pa:ss"), false);
  assert.equal(checkPassword(null, "pa:ss"), false);
});

test("checkPassword handles differing lengths without throwing", () => {
  // timingSafeEqual requires equal-length buffers; a length mismatch must be a clean false.
  assert.equal(checkPassword("short", "a-much-longer-password"), false);
});

import { nextPageUrl } from "../lib/github.js";

test("nextPageUrl reads rel=next and returns null on the last page", () => {
  const link = '<https://api.github.com/x?page=2>; rel="next", <https://api.github.com/x?page=9>; rel="last"';
  assert.equal(nextPageUrl(link), "https://api.github.com/x?page=2");
  assert.equal(nextPageUrl('<https://api.github.com/x?page=8>; rel="prev"'), null);
  assert.equal(nextPageUrl(null), null);
  assert.equal(nextPageUrl(""), null);
});
