#!/usr/bin/env python3
"""Exit criterion 9, driven from outside: the running client raises an OS notification.

    run_notify.py --out <dir> --world <fixture dir> [--methods a,b] [--variant '<engine args>']
                  -- <client command ...>

Starts the client on the recorded world, and asks it over the bridge to notify — once per
method, or once with the client's own choice for this operating system when no method is
named. Methods: displayserver_toast, osascript, notify-send, gdbus, powershell_toast.

Writes <out>/notify.json. Exit code 0 when every hand-off to the operating system succeeded.
That is all a process can know from the inside; whether a banner was drawn is evidence the
calling script collects from the system (see ci/).
"""
import argparse
import json
import os
import subprocess
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "bridge"))
from xr_bridge import Bridge, BridgeError  # noqa: E402


def main():
    argv = sys.argv[1:]
    client = []
    if "--" in argv:
        split = argv.index("--")
        argv, client = argv[:split], argv[split + 1:]
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", required=True)
    ap.add_argument("--world", required=True)
    ap.add_argument("--port", type=int, default=28140)
    ap.add_argument("--methods", default="")
    ap.add_argument("--variant", default="")
    ap.add_argument("--title", default="Extra Reality spike: notification test")
    args = ap.parse_args(argv)
    os.makedirs(args.out, exist_ok=True)

    cmd = client + args.variant.split() + [
        "--", f"--bridge-port={args.port}", "--freeze", "--size=1280x720", "--quit-on-error",
        "--world-cache=" + os.path.abspath(args.world)]
    log = open(os.path.join(args.out, "notify-client.log"), "wb")
    proc = subprocess.Popen(cmd, stdout=log, stderr=subprocess.STDOUT)
    results = []
    hello = {}
    try:
        with Bridge(args.port, connect_timeout=180) as b:
            hello = b.call("hello")
            b.call("wait_ready", timeoutMs=180000)
            for method in [m for m in args.methods.split(",") if m] or [""]:
                title = args.title + (f" ({method})" if method else "")
                r = b.call("notify", title=title, body="The tick has run.", method=method)["result"]
                r["asked"] = method or "auto"
                r["title"] = title
                results.append(r)
                print(json.dumps(r), flush=True)
            b.call("quit", check=False)
    except (BridgeError, OSError) as e:
        results.append({"ok": False, "asked": "bridge", "output": str(e)})
        print(f"bridge: {e}", flush=True)
    finally:
        try:
            proc.wait(timeout=20)
        except subprocess.TimeoutExpired:
            proc.kill()
        log.close()
    with open(os.path.join(args.out, "notify.json"), "w") as f:
        json.dump({"os": hello.get("os"), "results": results}, f, indent=1)
    return 0 if results and all(r.get("ok") for r in results) else 1


if __name__ == "__main__":
    sys.exit(main())
