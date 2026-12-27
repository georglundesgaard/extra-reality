# Measurements from the M5 laptop

Apple M5, 10 cores, 24 GB, macOS 27.2.1, built-in 120 Hz display. Exported release build unless
a file says otherwise.

| Files | What |
|---|---|
| `bench-175k-*`, `bench-1m-*` | the 16 s zoom benchmark per renderer, world and resolution (final build) |
| `bench-l3-*` | the same sweep ending on an army of 10 or 36 figures, animated or with `--freeze` |
| `earlier-build-bench-*` | sweeps of an earlier build of the same day: Compatibility, and Forward+ on Vulkan through MoltenVK |
| `start-*.json` | process start to world on screen, and memory read from the operating system; `new-build-*` are first launches of fresh exports |
| `compare-*.json` | frame comparisons: two runs on Metal, and Metal against OpenGL |
| `gatekeeper.txt` | `codesign` and `spctl` on the exported app, with and without the quarantine attribute |
| `exported-app-standalone*`, `exported-app-notify*` | criteria 10 and 9 with the exported app (the backend bundle inside the `.app`) |
| `standalone-without-launcher.json` | criterion 10 with a bundle that lacks the launcher: the killed client leaves the backend running |
| `standalone-classpath-wildcard.txt` | what the server logs when started with `-cp 'lib/*'` |
