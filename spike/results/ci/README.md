# Results copied from CI

Copied by `spike/ci/store_results.py` from the artifacts of the spike workflow; workspace
paths are replaced by `<workspace>` and lines naming the runner are dropped.

| Folder | From run | Commit |
|---|---|---|
| `linux/`, `windows/`, `macos/`, `compare/`, and `spike/frames/ci-{linux,windows,macos}/` | 52139419996 | `8b23f93` |
| `macos-intel/` and `spike/frames/ci-macos-intel/` | 52136147524 (an Intel macOS runner; it had no PostgreSQL, so its standalone check says nothing) | `0da2b2a` |
| `windows-longer-request-limit/` | 52142635352: the Windows runner again, with the client's request limit at 120 s instead of 30 s | `2c11a83` |

Per machine: `scenario-run1.json` and `scenario-run2.json` (checks, a hash per frame, the
client's own description of the machine), `bench.json` (8 s zoom sweep), `notify.json` and
`notify-evidence.txt` (criterion 9), `bundle.txt`, `backend-probe.json` (the bundled backend
timed without the client), `standalone*.json` with the client logs of each variant
(criterion 10), `machine.txt` (signature checks on macOS and Windows), and on macOS `notify-delivery-log.txt`
(what the notification service logged).

The evidence from the M5 laptop for criteria 9 and 10 is in `spike/results/local-macos/exported-app-*`.
`compare/local-macos-opengl-vs-linux.json` was computed on the M5 laptop from the stored frame sets.
The two `compare/*-vs-macos-intel.json` files are from run 52136147524; the Intel runner was not handed out in 52139419996.
In runs 52139419996 and 52142635352 `backend-probe` runs before the standalone check on the same database, so the
client's first start there finds a world the probe's start created.
In run 52136147524 the macOS runner had no PostgreSQL (it is installed by the workflow from the next run on), so its
standalone check failed there with the backend exiting on a refused database connection; that result is not stored.
`all-runs.json` holds the key numbers of every run (start times, checks, benchmark, the standalone check's starts), taken
from the downloaded artifacts; the ranges in the memo that span several runs come from it.
