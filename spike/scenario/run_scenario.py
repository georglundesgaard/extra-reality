#!/usr/bin/env python3
"""The spike's scripted scenario (exit criteria 2, 3, 5, 6 and 8).

Starts the client, drives it through the automation bridge, and writes
  <out>/NN-<name>.png   one frame per step, 1920x1080
  <out>/result.json     what was asked, what came back, every check, a hash per frame

    run_scenario.py --out <dir> [--port 28120] [--world <fixture dir> | --server <url>]
                    [--variant '<engine args>' ...] [--bench-seconds N] -- <client command ...>

The client command is everything after `--`, for example
    godot --path spike/godot
    xvfb-run -a ./xr-spike.x86_64 --rendering-driver opengl3
The script appends `-- --bridge-port=.. --freeze --size=1920x1080 --fixed-viewport
--world-cache=..` itself.

Exit code 0: every check held. 1: a check failed. 2: the client never became ready.
Standard library only.
"""
import argparse
import json
import math
import os
import subprocess
import sys
import threading
import time

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "bridge"))
from xr_bridge import Bridge, BridgeError  # noqa: E402

STRENGTH_PER_FIGURE = 10
MAX_FIGURES = 36
TERRAIN = {"water": 0, "plains": 1, "forest": 2, "hills": 3, "mountain": 4}


def expected_figures(strength):
    return max(1, min(MAX_FIGURES, math.ceil(strength / STRENGTH_PER_FIGURE)))


class Run:
    def __init__(self, bridge, out):
        self.b = bridge
        self.out = out
        self.client = {}
        self.frames = []
        self.checks = []
        self.n = 0

    def check(self, name, ok, detail=None):
        self.checks.append({"name": name, "ok": bool(ok), "detail": detail})
        print(("ok   " if ok else "FAIL ") + name + ("" if ok else f"  {detail}"), flush=True)

    def look(self, col, row, px):
        self.b.call("camera", hex=[col, row], pxPerHex=px)
        return self.b.call("wait_settled", timeoutMs=120000, frames=6)

    def frame(self, name, note):
        self.n += 1
        path = os.path.join(self.out, f"{self.n:02d}-{name}.png")
        r = self.b.call("screenshot", path=path)
        self.frames.append({
            "file": os.path.basename(path), "note": note, "band": r["band"],
            "pxPerHex": round(r["pxPerHex"], 2), "width": r["width"], "height": r["height"],
            "pixelSha256": r["pixelSha256"],
        })
        return r


def find_border(b, col, row, owner, width):
    """Walks east from a hex until the owner changes: a hex on the realm's edge."""
    for step in range(1, 120):
        c = col + step
        if c >= width:
            break
        if b.call("hex", col=c, row=row)["owner"] != owner:
            return c - 1, row
    return col, row


def scenario(b, run):
    run.b = b
    hello = b.call("hello")
    run.client = hello
    state = b.call("wait_ready", timeoutMs=120000)
    ready_wall = time.monotonic()
    state = b.call("wait_settled", timeoutMs=120000)
    world = state["world"]
    armies = sorted(b.call("armies")["armies"], key=lambda a: (a["strength"], a["id"]))
    run.check("world has armies", len(armies) >= 3, len(armies))
    weak, mid, strong = armies[0], armies[len(armies) // 2], armies[-1]

    # --- Criterion 1 and 2: the same place from the continent down to one figure -------------
    b.call("fit")
    b.call("wait_settled")
    run.frame("L0-continent", "the whole world; realms as darkened fields with inked borders")

    own = b.call("hex", col=strong["hex"][0], row=strong["hex"][1])
    bc, br = find_border(b, strong["hex"][0], strong["hex"][1], own["owner"], world["width"])
    for px, band in ((5, "L0"), (9, "L1"), (18, "L1"), (40, "L2"), (70, "L2"), (130, "L3")):
        s = run.look(bc, br, px)
        run.check(f"band at {px} px/hex is {band}", s["band"] == band, s["band"])
        run.frame(f"{band}-border-{px:03d}px", f"a realm's edge at {px} px/hex")

    # --- Criterion 3: figures follow strength; a click on a figure selects its army ----------
    for label, a in (("weak", weak), ("mid", mid), ("strong", strong)):
        b.call("deselect")
        run.look(a["hex"][0], a["hex"][1], 240)
        want = expected_figures(a["strength"])
        run.check(f"army {a['id']} (strength {a['strength']}) shows {want} figures",
                  a["figures"] == want, a["figures"])
        run.check(f"army {a['id']} composition adds up",
                  sum(a["composition"].values()) == a["figures"] and len(a["composition"]) == 2,
                  a["composition"])
        run.frame(f"L3-army-{label}", f"army of strength {a['strength']}: {a['figures']} figures")
        pick = a["figures"] // 2
        sel = b.call("click_figure", army=a["id"], figure=pick)["selection"]
        run.check(f"clicking figure {pick} of army {a['id']} selects that army",
                  sel.get("kind") == "army" and sel["army"]["id"] == a["id"] and sel.get("figure") == pick, sel)
    run.frame("L3-army-selected", "the strong army selected by a click on one figure")

    s = run.look(strong["hex"][0], strong["hex"][1], 600)
    run.check("deepest zoom is L3", s["band"] == "L3", s["band"])
    run.frame("L3-figures-close", "figures up close: one figure is most of a hex")

    # --- Criterion 6: click a hex from outside, read the selection back ----------------------
    for terrain in ("plains", "mountain", "forest"):
        h = b.call("find_hex", terrain=TERRAIN[terrain], col=bc, row=br, check=False)
        if not h.get("ok"):
            run.check(f"a {terrain} hex exists", False, h)
            continue
        run.look(h["col"], h["row"], 60)
        r = b.call("click_hex", col=h["col"], row=h["row"])
        back = b.call("selection")["selection"]
        run.check(f"click on {terrain} hex ({h['col']},{h['row']}) reads back as that hex",
                  back.get("kind") == "hex" and back.get("hex") == [h["col"], h["row"]]
                  and back.get("terrain") == terrain, back)
        # The same click again as a bare pixel position: nothing but x and y crosses the bridge.
        b.call("deselect")
        b.call("click_px", x=r["screen"][0], y=r["screen"][1])
        back = b.call("selection")["selection"]
        run.check(f"pixel click at ({r['screen'][0]:.0f},{r['screen'][1]:.0f}) reads back as the same hex",
                  back.get("kind") == "hex" and back.get("hex") == [h["col"], h["row"]], back)
        if terrain == "mountain":
            run.frame("L2-hex-selected", "a mountain hex selected by a click from outside the client")
    run.look(weak["hex"][0], weak["hex"][1], 60)
    back = b.call("click_hex", col=weak["hex"][0], row=weak["hex"][1])["selection"]
    run.check("click on an army's hex at L2 selects the army",
              back.get("kind") == "army" and back["army"]["id"] == weak["id"], back)

    # --- Criterion 8: the three real assets in one scene -------------------------------------
    run.look(weak["hex"][0], weak["hex"][1], 150)
    run.frame("L3-assets", "castle or tower (KayKit Medieval Hexagon), knights and mages "
              "(KayKit Adventurers), trees (KayKit Medieval Hexagon)")

    final = b.call("state")
    return {
        "readyWall": ready_wall,
        "client": hello,
        "world": world,
        "marks": final.get("marks"),
        "memory": final.get("memory"),
        "frames": run.frames,
        "checks": run.checks,
        "failed": [c["name"] for c in run.checks if not c["ok"]],
    }


def launch(client, variant, extra, log_path):
    """Starts the client: `client` + engine arguments of the variant + `--` + our arguments."""
    cmd = client + variant.split() + ["--"] + extra
    log = open(log_path, "wb")
    return subprocess.Popen(cmd, stdout=log, stderr=subprocess.STDOUT), log


def main():
    argv = sys.argv[1:]
    client = []
    if "--" in argv:
        split = argv.index("--")
        argv, client = argv[:split], argv[split + 1:]
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", required=True)
    ap.add_argument("--port", type=int, default=28120)
    ap.add_argument("--world")
    ap.add_argument("--server")
    ap.add_argument("--user", default="georg")
    ap.add_argument("--password", default="seedpw-1")
    ap.add_argument("--ready-timeout", type=float, default=180.0)
    ap.add_argument("--variant", action="append",
                    help="engine arguments to try, in order, until the client becomes ready "
                         "(e.g. '' then '--rendering-driver opengl3'); default: one empty variant")
    ap.add_argument("--deadline", type=float, default=0.0,
                    help="seconds one attempt may take before its client is killed; what was "
                         "captured until then is still written (0: no limit)")
    ap.add_argument("--client-arg", action="append", default=[],
                    help="an extra argument for the client, e.g. --figure-kit=quaternius (repeatable)")
    ap.add_argument("--bench-seconds", type=float, default=0.0,
                    help="after the scenario, run the zoom benchmark this long with the same variant")
    args = ap.parse_args(argv)
    if not client:
        ap.error("the client command goes after --")

    out = os.path.abspath(args.out)
    os.makedirs(out, exist_ok=True)
    common = ["--size=1920x1080", "--fixed-viewport", "--quit-on-error"] + args.client_arg
    if args.world:
        common.append("--world-cache=" + os.path.abspath(args.world))
    else:
        common += [f"--server={args.server}", f"--user={args.user}", f"--password={args.password}"]

    code = 2
    tried = []
    for n, variant in enumerate(args.variant or [""]):
        started = time.monotonic()
        proc, log = launch(client, variant, [f"--bridge-port={args.port + n}", "--freeze"] + common,
                           os.path.join(out, f"client-{n}.log"))
        attempt = {"variant": variant, "ready": False}
        tried.append(attempt)
        run = Run(None, out)
        watchdog = None
        if args.deadline > 0:
            watchdog = threading.Timer(args.deadline, proc.kill)
            watchdog.daemon = True
            watchdog.start()
        try:
            with Bridge(args.port + n, connect_timeout=args.ready_timeout) as b:
                result = scenario(b, run)
                attempt["ready"] = True
                result["variant"] = variant
                result["clientArgs"] = args.client_arg
                result["tried"] = tried
                result["wallSecondsToReady"] = round(result.pop("readyWall") - started, 2)
                result["wallSecondsToEnd"] = round(time.monotonic() - started, 2)
                with open(os.path.join(out, "result.json"), "w") as f:
                    json.dump(result, f, indent=1, sort_keys=True)
                code = 1 if result["failed"] else 0
                print(f"variant '{variant}': {len(result['frames'])} frames, {len(result['checks'])} checks, "
                      f"{len(result['failed'])} failed, ready after {result['wallSecondsToReady']} s", flush=True)
                b.call("quit", check=False)
        except (BridgeError, OSError) as e:
            attempt["error"] = str(e)
            attempt["secondsUntilError"] = round(time.monotonic() - started, 1)
            attempt["framesBeforeError"] = len(run.frames)
            print(f"variant '{variant}': {e} after {attempt['secondsUntilError']} s, "
                  f"{len(run.frames)} frames captured", flush=True)
            if run.frames:
                # The client came up and drew, then was too slow or died: keep what there is.
                with open(os.path.join(out, "result.json"), "w") as f:
                    json.dump({"variant": variant, "tried": tried, "client": run.client,
                               "frames": run.frames, "checks": run.checks,
                               "failed": [c["name"] for c in run.checks if not c["ok"]]
                               + [f"aborted: {e}"]}, f, indent=1, sort_keys=True)
                code = 1
        finally:
            if watchdog is not None:
                watchdog.cancel()
            try:
                proc.wait(timeout=20)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()
            attempt["exitCode"] = proc.returncode
            log.close()
        if not attempt["ready"] and run.frames:
            break
        if attempt["ready"]:
            if args.bench_seconds > 0:
                bench = os.path.join(out, "bench.json")
                proc, log = launch(client, variant, [f"--bench={bench}", f"--bench-seconds={args.bench_seconds}"] + common,
                                   os.path.join(out, "bench.log"))
                try:
                    proc.wait(timeout=600)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait()
                log.close()
                print("bench: " + ("written" if os.path.exists(bench) else "no result"), flush=True)
            break
    if code == 2:
        with open(os.path.join(out, "result.json"), "w") as f:
            json.dump({"tried": tried, "failed": ["the client never became ready"]}, f, indent=1)
    return code


if __name__ == "__main__":
    sys.exit(main())
