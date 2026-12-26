#!/usr/bin/env node
/**
 * Agent-orchestration dashboard: a deliberately small Node server with no dependencies.
 *
 * Kept out of the Ktor game server on purpose — the game process stays a game process, and a
 * dashboard bug (or a GitHub outage) cannot take the game down.
 *
 * Env: GITHUB_TOKEN (required, read-only), XR_REPO, XR_POLL_SECONDS, PORT, DASHBOARD_PASSWORD.
 */
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join, normalize, sep } from "node:path";
import { fetchSnapshot } from "./lib/github.js";
import { passwordFromAuthHeader, checkPassword } from "./lib/auth.js";
import { deriveState } from "./lib/derive.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const PUBLIC = join(HERE, "public");

const TOKEN = process.env.GITHUB_TOKEN;
const REPO = process.env.XR_REPO ?? "georglundesgaard/extra-reality";
const POLL_SECONDS = Number(process.env.XR_POLL_SECONDS ?? 60);
const PORT = Number(process.env.PORT ?? 8081);
const PASSWORD = process.env.DASHBOARD_PASSWORD;

if (!TOKEN) {
  console.error("GITHUB_TOKEN is required (a read-only token is enough).");
  process.exit(1);
}

/**
 * Last GOOD state plus when it was taken. A failed poll never replaces it and never throws out
 * of the loop: the page keeps rendering the last good state under a "stale since …" banner,
 * which is the difference between a dashboard that degrades and one that goes blank exactly
 * when you are trying to use it.
 */
let cache = { state: null, fetchedAt: null, error: null };

async function poll() {
  try {
    const snapshot = await fetchSnapshot({ token: TOKEN, repo: REPO });
    cache = { state: deriveState({ ...snapshot, now: new Date() }), fetchedAt: new Date(), error: null };
  } catch (err) {
    cache = { ...cache, error: String(err.message ?? err) };
    console.error(`[poll] ${new Date().toISOString()} ${cache.error}`);
  }
}

const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8" };

function authorized(req) {
  if (!PASSWORD) return true;
  return checkPassword(passwordFromAuthHeader(req.headers.authorization), PASSWORD);
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");

  // Health check sits BEFORE the auth gate on purpose: platform probes send no Authorization
  // header, so gating it means a password-protected deploy never reports healthy and Railway
  // restarts it forever — with a symptom (dashboard won't stay up) that points nowhere near
  // the cause. It leaks nothing: a fixed string, no repository state.
  if (url.pathname === "/healthz") {
    res.writeHead(200, { "content-type": "text/plain" });
    return res.end("ok");
  }

  if (!authorized(req)) {
    res.writeHead(401, { "www-authenticate": 'Basic realm="xr dashboard"' });
    return res.end("unauthorized");
  }

  if (url.pathname === "/api/state") {
    res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    return res.end(JSON.stringify({
      repo: REPO,
      state: cache.state,
      fetchedAt: cache.fetchedAt?.toISOString() ?? null,
      error: cache.error,
      pollSeconds: POLL_SECONDS,
    }));
  }

  // Static files, path-normalised so `..` cannot escape the public directory.
  const rel = url.pathname === "/" ? "index.html" : url.pathname.replace(/^\/+/, "");
  const file = normalize(join(PUBLIC, rel));
  // Trailing separator so a sibling directory sharing the prefix (…/publicXYZ) cannot pass.
  if (file !== PUBLIC && !file.startsWith(PUBLIC + sep)) {
    res.writeHead(403);
    return res.end("forbidden");
  }
  try {
    const body = await readFile(file);
    const ext = file.slice(file.lastIndexOf("."));
    res.writeHead(200, { "content-type": MIME[ext] ?? "application/octet-stream" });
    res.end(body);
  } catch {
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("not found");
  }
});

await poll();
setInterval(poll, Math.max(10, POLL_SECONDS) * 1000);
server.listen(PORT, () => console.log(`xr dashboard on :${PORT} watching ${REPO} every ${POLL_SECONDS}s`));
