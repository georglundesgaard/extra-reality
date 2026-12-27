### Scenario frames compared (14 frames, 1920x1080)

| Pair | Identical frames | Worst frame: pixels that differ | Worst frame: pixels off by more than 8/255 | Largest channel difference |
|---|---|---|---|---|
| linux-editor-run1-vs-run2 | 14 of 14 | 0.000 % | 0.000 % | 0 |
| linux-run1-vs-run2 | 14 of 14 | 0.000 % | 0.000 % | 0 |
| macos-run1-vs-run2 | 14 of 14 | 0.000 % | 0.000 % | 0 |
| macos-intel-run1-vs-run2 | not available | | | |
| windows-run1-vs-run2 | 14 of 14 | 0.000 % | 0.000 % | 0 |
| linux-editor-vs-linux-export | 14 of 14 | 0.000 % | 0.000 % | 0 |
| linux-vs-macos | 0 of 14 | 96.603 % | 1.477 % | 201 |
| linux-vs-macos-intel | 0 of 1 | 15.847 % | 1.604 % | 101 |
| linux-vs-windows | 0 of 14 | 96.496 % | 1.477 % | 201 |
| macos-vs-macos-intel | 0 of 1 | 97.120 % | 1.546 % | 116 |
| macos-vs-windows | 0 of 14 | 27.507 % | 0.431 % | 173 |
| local-macos-metal-vs-linux | 0 of 14 | 96.603 % | 1.477 % | 201 |
| local-macos-metal-vs-macos | 0 of 14 | 0.007 % | 0.001 % | 130 |
| local-macos-metal-vs-windows | 0 of 14 | 27.507 % | 0.431 % | 173 |

### Renderer per machine

| Set | Variant | Driver / method | Adapter | Seconds to world on screen |
|---|---|---|---|---|
| results-linux-editor/frames-1 | `--rendering-driver opengl3 --audio-driver Dummy` | opengl3 / gl_compatibility | llvmpipe (LLVM 20.1.2, 256 bits) | 2.52 |
| results-linux/frames | `--rendering-driver opengl3 --audio-driver Dummy` | opengl3 / gl_compatibility | llvmpipe (LLVM 20.1.2, 256 bits) | 3.6 |
| results-macos/frames | `--audio-driver Dummy` | metal / forward_plus | Apple Paravirtual device (Apple5) | 34.33 |
| results-macos-intel/frames | `--rendering-driver opengl3 --audio-driver Dummy` | opengl3 / gl_compatibility | Apple Software Renderer | None |
| results-windows/frames | `--audio-driver Dummy` | d3d12 / forward_plus | Microsoft Basic Render Driver | 10.25 |
