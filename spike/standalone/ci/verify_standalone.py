#!/usr/bin/env python3
"""Exit criterion 10, driven from outside: the client starts its bundled backend, plays on it
over the loopback address, and the backend is gone when the client is.

    verify_standalone.py --bundle <bundle dir> --db-url jdbc:postgresql://127.0.0.1:28101/er
                         --out <dir> [--variant '<engine args>'] -- <client command ...>

Run 1 (first boot: the server creates its world): start, wait until the client shows the world,
ask the bridge for the backend's process id and port, GET /healthz, ask the client to quit,
check that the backend process and its port are gone.
Run 2 (restart on the same database): the same start, then the client is killed outright, and
the backend must leave by itself (the stdin lifeline of launcher/StandaloneLauncher.java).

Writes <out>/standalone.json. Exit code 0 when every check held. Standard library only.
"""
import argparse
import json
import os
import socket
import subprocess
import sys
import time
import urllib.request

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "bridge"))
from xr_bridge import Bridge, BridgeError  # noqa: E402


def pid_alive(pid):
    if os.name == "nt":
        out = subprocess.run(["tasklist", "/FI", f"PID eq {pid}", "/NH"], capture_output=True, text=True).stdout
        return str(pid) in out
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True


def port_open(host, port):
    try:
        with socket.create_connection((host, port), timeout=1.0):
            return True
    except OSError:
        return False


def outward_address():
    """This machine's address on its default route; no packet is sent."""
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("192.0.2.1", 9))
        return s.getsockname()[0]
    except OSError:
        return None
    finally:
        s.close()


def wait_gone(pid, port, seconds):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        if not pid_alive(pid) and not port_open("127.0.0.1", port):
            return round(seconds - (deadline - time.monotonic()), 2)
        time.sleep(0.1)
    return None


def one_run(args, client, n, hard_kill):
    out = {"run": n, "hardKill": hard_kill}
    cmd = client + args.variant.split() + [
        "--", f"--standalone-bundle={os.path.abspath(args.bundle)}", f"--db-url={args.db_url}",
        f"--db-user={args.db_user}", f"--db-password={args.db_password}",
        f"--backend-port={args.backend_port}", f"--bridge-port={args.port + n}",
        "--size=1280x720", "--freeze", "--quit-on-error", "--net-log"] + args.client_arg
    log = open(os.path.join(args.out, f"standalone-client-{n}.log"), "wb")
    started = time.monotonic()
    proc = subprocess.Popen(cmd, stdout=log, stderr=subprocess.STDOUT)
    try:
        with Bridge(args.port + n, connect_timeout=120) as b:
            state = b.call("wait_ready", timeoutMs=300000, check=False)
            out["wallSecondsToWorld"] = round(time.monotonic() - started, 2)
            out["ready"] = bool(state.get("ready"))
            out["error"] = state.get("error")
            out["marks"] = state.get("marks")
            out["world"] = state.get("world")
            backend = state.get("backend") or {}
            out["backend"] = backend
            pid, port = int(backend.get("pid", -1)), int(backend.get("port", 0))
            if pid > 0:
                out["backendAliveWhilePlaying"] = pid_alive(pid)
                try:
                    with urllib.request.urlopen(f"http://127.0.0.1:{port}/healthz", timeout=5) as r:
                        out["healthz"] = r.status
                except OSError as e:
                    out["healthz"] = str(e)
                addr = outward_address()
                out["reachableBeyondLoopback"] = None if addr in (None, "127.0.0.1") else port_open(addr, port)
            if hard_kill:
                proc.kill()
            else:
                out["quitReply"] = b.call("quit", check=False)
        proc.wait(timeout=30)
        out["clientExitCode"] = proc.returncode
        if pid > 0:
            out["backendGoneAfterSeconds"] = wait_gone(pid, port, 20)
            out["backendGone"] = out["backendGoneAfterSeconds"] is not None
            if not out["backendGone"] and os.name != "nt":
                os.kill(pid, 9)  # ours: this script's client started it
                out["cleanedUpOrphan"] = True
            elif not out["backendGone"]:
                subprocess.run(["taskkill", "/F", "/PID", str(pid)], capture_output=True)
                out["cleanedUpOrphan"] = True
    except (BridgeError, OSError, subprocess.TimeoutExpired) as e:
        out["exception"] = str(e)
        proc.kill()
    finally:
        log.close()
    return out


def main():
    argv = sys.argv[1:]
    client = []
    if "--" in argv:
        split = argv.index("--")
        argv, client = argv[:split], argv[split + 1:]
    ap = argparse.ArgumentParser()
    ap.add_argument("--bundle", required=True)
    ap.add_argument("--db-url", required=True)
    ap.add_argument("--db-user", default="er")
    ap.add_argument("--db-password", default="er")
    ap.add_argument("--out", required=True)
    ap.add_argument("--port", type=int, default=28130)
    ap.add_argument("--backend-port", type=int, default=28150)
    ap.add_argument("--variant", default="")
    ap.add_argument("--client-arg", action="append", default=[],
                    help="one more argument for the client's own command line (repeatable)")
    args = ap.parse_args(argv)
    os.makedirs(args.out, exist_ok=True)

    runs = [one_run(args, client, 0, hard_kill=False), one_run(args, client, 1, hard_kill=True)]
    checks = {
        "first boot: world on screen": runs[0].get("ready") is True,
        "first boot: healthz 200 on loopback": runs[0].get("healthz") == 200,
        "quit: backend gone": runs[0].get("backendGone") is True,
        "restart: world on screen": runs[1].get("ready") is True,
        "client killed: backend left by itself": runs[1].get("backendGone") is True,
    }
    result = {"runs": runs, "checks": checks, "failed": [k for k, v in checks.items() if not v],
              "variant": args.variant, "clientArgs": args.client_arg}
    with open(os.path.join(args.out, "standalone.json"), "w") as f:
        json.dump(result, f, indent=1, sort_keys=True)
    print(json.dumps(result, indent=1, sort_keys=True))
    return 1 if result["failed"] else 0


if __name__ == "__main__":
    sys.exit(main())
