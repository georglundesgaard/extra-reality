#!/usr/bin/env python3
"""Section 6 budgets, measured from outside the client: start time and memory.

    measure.py --out <file.json> [--runs 3] [--fresh-user-dir <dir>] (--server <url> | --world <dir>)
               [--variant '<engine args>'] -- <client command ...>

Each run: start the process, wait until the world is on screen (every chunk loaded and drawn),
then walk the camera through all four bands on the strongest army and three other places, and
read the process's memory from the operating system (resident set size from `ps`, and on macOS
the physical footprint from `footprint`). The first run can be made a first-ever start by
naming the client's user data directory: it is deleted before that run only, so shader and
pipeline caches are rebuilt. (The operating system's file cache is not flushed.)

Standard library only.
"""
import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import time

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "bridge"))
from xr_bridge import Bridge  # noqa: E402


def os_memory(pid):
    out = {}
    try:
        rss = subprocess.run(["ps", "-o", "rss=", "-p", str(pid)], capture_output=True, text=True).stdout.strip()
        out["rssMiB"] = round(int(rss) / 1024, 1)
    except (ValueError, OSError):
        pass
    if sys.platform == "darwin":
        try:
            text = subprocess.run(["/usr/bin/footprint", str(pid)], capture_output=True, text=True, timeout=30).stdout
            m = re.search(r"phys_footprint:\s*([\d.]+)\s*(\w+)", text)
            peak = re.search(r"phys_footprint_peak:\s*([\d.]+)\s*(\w+)", text)
            unit = {"KB": 1 / 1024, "MB": 1, "GB": 1024}
            if m:
                out["footprintMiB"] = round(float(m.group(1)) * unit.get(m.group(2), 1), 1)
            if peak:
                out["footprintPeakMiB"] = round(float(peak.group(1)) * unit.get(peak.group(2), 1), 1)
        except (OSError, subprocess.TimeoutExpired):
            pass
    return out


def child_pid(proc):
    """The client's own process id: the wrapper script execs, so it is the one we started."""
    return proc.pid


def one_run(args, client, n):
    cmd = client + args.variant.split() + ["--", f"--bridge-port={args.port + n}", "--size=1920x1080",
                                           "--fixed-viewport", "--quit-on-error"]
    if args.world:
        cmd.append("--world-cache=" + os.path.abspath(args.world))
    else:
        cmd += [f"--server={args.server}", "--user=georg", "--password=seedpw-1"]
    started = time.monotonic()
    proc = subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    run = {"run": n}
    try:
        with Bridge(args.port + n, connect_timeout=120) as b:
            run["wallSecondsToBridge"] = round(time.monotonic() - started, 3)
            state = b.call("wait_ready", timeoutMs=120000)
            run["wallSecondsToWorld"] = round(time.monotonic() - started, 3)
            run["marksMs"] = state["marks"]
            hello = b.call("hello")
            run["renderer"] = f"{hello['renderingDriver']}/{hello['renderingMethod']}"
            run["world"] = state["world"]
            run["memoryAtWorld"] = {**os_memory(child_pid(proc)), "engine": state.get("memory")}
            armies = sorted(b.call("armies")["armies"], key=lambda a: -a["strength"])
            places = [a["hex"] for a in armies[:4]]
            for col, row in places:
                for px in (5, 12, 40, 150, 400):
                    b.call("camera", hex=[col, row], pxPerHex=px)
                    b.call("wait_settled", timeoutMs=120000)
            b.call("fit")
            state = b.call("wait_settled")
            run["memoryAfterTour"] = {**os_memory(child_pid(proc)), "engine": state.get("memory")}
            b.call("quit", check=False)
    finally:
        try:
            proc.wait(timeout=20)
        except subprocess.TimeoutExpired:
            proc.kill()
    return run


def main():
    argv = sys.argv[1:]
    client = []
    if "--" in argv:
        split = argv.index("--")
        argv, client = argv[:split], argv[split + 1:]
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", required=True)
    ap.add_argument("--runs", type=int, default=3)
    ap.add_argument("--port", type=int, default=28160)
    ap.add_argument("--server")
    ap.add_argument("--world")
    ap.add_argument("--variant", default="")
    ap.add_argument("--fresh-user-dir")
    args = ap.parse_args(argv)
    runs = []
    for n in range(args.runs):
        if n == 0 and args.fresh_user_dir and os.path.isdir(args.fresh_user_dir):
            shutil.rmtree(args.fresh_user_dir)
        run = one_run(args, client, n)
        run["firstEverStart"] = bool(n == 0 and args.fresh_user_dir)
        runs.append(run)
        print(json.dumps({k: run[k] for k in ("run", "firstEverStart", "wallSecondsToBridge", "wallSecondsToWorld",
                                               "memoryAtWorld", "memoryAfterTour") if k in run}), flush=True)
    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    with open(args.out, "w") as f:
        # The executable's name only, never the path it had on the measuring machine.
        json.dump({"client": os.path.basename(client[0]), "variant": args.variant, "runs": runs},
                  f, indent=1, sort_keys=True)


if __name__ == "__main__":
    main()
