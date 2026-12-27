# Results copied from CI

Copied by `spike/ci/store_results.py` from the artifacts of the spike workflow; workspace
paths are replaced by `<workspace>` and lines naming the runner are dropped.

| Folder | From run | Commit |
|---|---|---|
| `linux/`, `windows/`, `macos/`, `compare/`, and `spike/frames/ci-{linux,windows,macos}/` | 52139419996 | `8b23f93` |
| `macos-intel/` and `spike/frames/ci-macos-intel/` | 52136147524 (the last run in which GitHub handed out an Intel macOS runner) | `0da2b2a` |

Per machine: `scenario-run1.json` and `scenario-run2.json` (checks, a hash per frame, the
client's own description of the machine), `bench.json` (8 s zoom sweep), `notify.json` and
`notify-evidence.txt` (criterion 9), `bundle.txt`, `backend-probe.json` (the bundled backend
timed without the client), `standalone*.json` with the client logs of each variant
(criterion 10), `machine.txt` (signature checks on macOS and Windows).
