import { timingSafeEqual } from "node:crypto";

/**
 * The password half of an HTTP Basic `Authorization` header, or null when there isn't one.
 *
 * Splits on the FIRST colon and keeps everything after it. The username half is ignored — this
 * is a single shared password, not per-user auth. Splitting on every colon (`split(":")[1]`)
 * silently truncates any password containing one, and since the truncation doesn't match the
 * configured value either, the result is a service nobody can reach and no error explaining
 * why. Generated passwords contain colons often enough for that to be a real lockout.
 */
export function passwordFromAuthHeader(header) {
  if (typeof header !== "string" || !header.startsWith("Basic ")) return null;
  let decoded;
  try {
    decoded = Buffer.from(header.slice("Basic ".length), "base64").toString("utf8");
  } catch {
    return null;
  }
  const colon = decoded.indexOf(":");
  return colon === -1 ? null : decoded.slice(colon + 1);
}

/** Constant-time comparison, so a wrong password can't be narrowed down by response timing. */
export function checkPassword(supplied, expected) {
  if (typeof supplied !== "string" || typeof expected !== "string") return false;
  const a = Buffer.from(supplied, "utf8");
  const b = Buffer.from(expected, "utf8");
  // timingSafeEqual throws on a length mismatch, and the length itself is not a secret here.
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}
