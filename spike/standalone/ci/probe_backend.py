#!/usr/bin/env python3
"""Start the bundled backend without the client and time what the client asks of it.

Tells a slow server from a slow client: the same Java runtime, class path, launcher and
environment as the client uses, driven by plain HTTP from this script.

  probe_backend.py --bundle <dir> --db-url jdbc:postgresql://127.0.0.1:28101/er --out <file.json>
"""
import argparse
import concurrent.futures
import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request


def get(url, cookie=None, data=None, timeout=30):
    req = urllib.request.Request(url, data=data)
    if cookie:
        req.add_header("cookie", cookie)
    if data is not None:
        req.add_header("content-type", "application/json")
    started = time.monotonic()
    with urllib.request.urlopen(req, timeout=timeout) as r:
        body = r.read()
        return {"status": r.status, "bytes": len(body), "ms": round((time.monotonic() - started) * 1000),
                "cookie": (r.headers.get("set-cookie") or "").split(";")[0], "body": body}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--bundle", required=True)
    ap.add_argument("--db-url", required=True)
    ap.add_argument("--db-user", default="er")
    ap.add_argument("--db-password", default="er")
    ap.add_argument("--port", type=int, default=28160)
    ap.add_argument("--out", required=True)
    args = ap.parse_args()

    bundle = os.path.abspath(args.bundle)
    java = os.path.join(bundle, "runtime", "bin", "java.exe" if os.name == "nt" else "java")
    lib = os.path.join(bundle, "server", "lib")
    with open(os.path.join(bundle, "server", "classpath.txt")) as f:
        jars = [os.path.join(lib, line.strip()) for line in f if line.strip()]
    classpath = os.pathsep.join([os.path.join(bundle, "server", "launcher")] + jars)
    env = dict(os.environ, ER_DB_URL=args.db_url, ER_DB_USER=args.db_user, ER_DB_PASSWORD=args.db_password,
               ER_WORLD_WIDTH="200", ER_WORLD_HEIGHT="140", ER_WORLD_SEED="1", ER_TICK_MINUTES="180",
               ER_SEED_TEST_USERS="georg:seedpw-1:Georg,opponent:seedpw-2222:Opponent", ER_PORT=str(args.port))
    log_path = args.out + ".server.log"
    result = {"port": args.port}
    base = f"http://127.0.0.1:{args.port}"
    with open(log_path, "wb") as log:
        started = time.monotonic()
        proc = subprocess.Popen([java, "-cp", classpath, "StandaloneLauncher", "serve"], env=env,
                                stdin=subprocess.PIPE, stdout=log, stderr=subprocess.STDOUT)
        try:
            while time.monotonic() - started < 90:
                try:
                    if get(base + "/healthz", timeout=1)["status"] == 200:
                        result["healthzAfterMs"] = round((time.monotonic() - started) * 1000)
                        break
                except (OSError, urllib.error.URLError):
                    time.sleep(0.1)
            if "healthzAfterMs" in result:
                login = get(base + "/auth/login", data=json.dumps({"username": "georg", "password": "seedpw-1"}).encode())
                result["loginMs"] = login["ms"]
                cookie = login["cookie"]
                meta = get(base + "/world/meta", cookie=cookie)
                result["metaMs"] = meta["ms"]
                m = json.loads(meta["body"])
                chunks = [(cx, cy) for cy in range(int(m["chunksY"])) for cx in range(int(m["chunksX"]))]
                one = lambda c: get(base + f"/world/chunks/{c[0]}/{c[1]}", cookie=cookie)
                t = time.monotonic()
                seq = [one(c) for c in chunks]
                result["sequential"] = {"chunks": len(seq), "totalMs": round((time.monotonic() - t) * 1000),
                                        "slowestMs": max(r["ms"] for r in seq), "bytes": sum(r["bytes"] for r in seq)}
                t = time.monotonic()
                with concurrent.futures.ThreadPoolExecutor(8) as pool:
                    par = list(pool.map(one, chunks))
                result["eightAtOnce"] = {"chunks": len(par), "totalMs": round((time.monotonic() - t) * 1000),
                                         "slowestMs": max(r["ms"] for r in par)}
        except (OSError, urllib.error.URLError, ValueError, KeyError) as e:
            result["error"] = f"{type(e).__name__}: {e}"
        finally:
            t = time.monotonic()
            try:
                proc.stdin.close()  # the lifeline: end-of-file on standard input stops the backend
                proc.wait(timeout=15)
                result["stoppedByClosingStdinAfterMs"] = round((time.monotonic() - t) * 1000)
            except (OSError, subprocess.TimeoutExpired):
                proc.kill()
                result["stoppedByClosingStdinAfterMs"] = None
    with open(log_path, "rb") as f:
        result["serverLogTail"] = f.read().decode("utf-8", "replace").splitlines()[-25:]
    with open(args.out, "w") as f:
        json.dump(result, f, indent=1, sort_keys=True)
    print(json.dumps({k: v for k, v in result.items() if k != "serverLogTail"}, indent=1, sort_keys=True))
    return 1 if "error" in result or "eightAtOnce" not in result else 0


if __name__ == "__main__":
    sys.exit(main())
