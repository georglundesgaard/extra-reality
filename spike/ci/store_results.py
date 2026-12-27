#!/usr/bin/env python3
"""Copy what a CI run produced into the branch: frames under spike/frames/ci-<os>/, results
under spike/results/ci/<os>/. Text is copied without the runner's workspace path and without
lines that name the machine.

  store_results.py <downloaded artifacts dir> <spike dir> <os> [<os> ...]
"""
import glob
import json
import os
import re
import shutil
import sys

WORKSPACES = [
    r"/home/runner/work/extra-reality/extra-reality",
    r"/Users/runner/work/extra-reality/extra-reality",
    r"D:\\\\a\\\\extra-reality\\\\extra-reality", r"D:\\a\\extra-reality\\extra-reality",
    r"/d/a/extra-reality/extra-reality", r"D:/a/extra-reality/extra-reality",
]
DROP = re.compile(r"host ?name|product id|runnervm|registered owner|domain:|logon server", re.I)


def clean(text):
    for w in WORKSPACES:
        text = text.replace(w, "<workspace>")
    return "\n".join(line for line in text.splitlines() if not DROP.search(line)) + "\n"


def copy_text(src, dst):
    if not os.path.exists(src):
        return
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    with open(src, encoding="utf-8", errors="replace") as f:
        text = clean(f.read())
    with open(dst, "w", encoding="utf-8") as f:
        f.write(text)


def main():
    src, spike, names = sys.argv[1], sys.argv[2], sys.argv[3:]
    for name in names:
        r = os.path.join(src, "results-" + name)
        frames = os.path.join(spike, "frames", "ci-" + name)
        out = os.path.join(spike, "results", "ci", name)
        pngs = sorted(glob.glob(os.path.join(r, "frames", "*.png")))
        if pngs:
            shutil.rmtree(frames, ignore_errors=True)
            os.makedirs(frames)
            for p in pngs:
                shutil.copy(p, frames)
            copy_text(os.path.join(r, "frames", "result.json"), os.path.join(frames, "result.json"))
        shutil.rmtree(out, ignore_errors=True)
        copy_text(os.path.join(r, "frames", "result.json"), os.path.join(out, "scenario-run1.json"))
        copy_text(os.path.join(r, "frames-2", "result.json"), os.path.join(out, "scenario-run2.json"))
        copy_text(os.path.join(r, "frames", "bench.json"), os.path.join(out, "bench.json"))
        copy_text(os.path.join(r, "notify", "notify.json"), os.path.join(out, "notify.json"))
        copy_text(os.path.join(r, "notify-evidence.txt"), os.path.join(out, "notify-evidence.txt"))
        delivery = os.path.join(r, "notify", "delivery.ndjson")
        if os.path.exists(delivery):  # macOS: what the notification service logged, message text only
            lines = []
            with open(delivery, encoding="utf-8", errors="replace") as f:
                for line in f:
                    try:
                        event = json.loads(line)
                    except ValueError:
                        continue
                    if isinstance(event, dict) and event.get("eventMessage"):
                        lines.append(os.path.basename(event.get("processImagePath", "")) + ": " + event["eventMessage"])
            with open(os.path.join(out, "notify-delivery-log.txt"), "w", encoding="utf-8") as f:
                f.write(clean("\n".join(lines)))
        copy_text(os.path.join(r, "bundle.txt"), os.path.join(out, "bundle.txt"))
        copy_text(os.path.join(r, "postgres.txt"), os.path.join(out, "postgres.txt"))
        copy_text(os.path.join(r, "backend-probe.json"), os.path.join(out, "backend-probe.json"))
        copy_text(os.path.join(r, "machine.txt"), os.path.join(out, "machine.txt"))
        for d in sorted(glob.glob(os.path.join(r, "standalone*"))):
            if os.path.isdir(d):
                tag = os.path.basename(d)
                copy_text(os.path.join(d, "standalone.json"), os.path.join(out, tag + ".json"))
                for log in sorted(glob.glob(os.path.join(d, "standalone-client-*.log"))):
                    copy_text(log, os.path.join(out, tag + "-" + os.path.basename(log)[len("standalone-"):]))
    cmp_dir = os.path.join(src, "compare")
    if os.path.isdir(cmp_dir):
        out = os.path.join(spike, "results", "ci", "compare")
        shutil.rmtree(out, ignore_errors=True)
        for p in sorted(glob.glob(os.path.join(cmp_dir, "*.json")) + glob.glob(os.path.join(cmp_dir, "summary.md"))):
            copy_text(p, os.path.join(out, os.path.basename(p)))


if __name__ == "__main__":
    main()
