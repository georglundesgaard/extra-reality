# Client Technology Spike — Decision Memo (Phase 1 of the Isometric Rewrite)

**Date:** 2026-12-27
**Status:** findings and a recommendation. **D3 was confirmed by Georg on
2026-12-27**, after reading this memo, and he ruled the same day that
players get the Forward+ renderer and CI renders with Compatibility. He
also confirmed D4's direction (procedural terrain, CC0 kits) and asked for
one more kit to be tried before the figures are settled; that trial is the
addendum to criterion 8, and from its frames he chose the first kit,
KayKit, for the figures. The machine the budgets are measured on and
signing (D9) are still his to rule on (section 8).
**Belongs to:** the isometric rewrite master plan
(`docs/superpowers/plans/2026-12-26-isometric-rewrite.md`), "Phase 1 —
Client technology spike". It answers the ten exit criteria there, reports
the section 6 budgets as measured, and says whether D3 (client
technology) and D4 (where the art comes from) stand.
**Candidate tried:** A, Godot 4. Candidate B was not started; that choice
is Georg's.

Everything in this memo was measured by running it. Where a number comes
from one machine, the machine is named; where something was not tried, it
says so. Sub-agents did bounded research for criteria 9 and 10 and for the
art sources; what they reported was re-run or re-read before it went in
here, with one exception that is marked where it stands (the search for a
mounted figure, criterion 8).

## 1. Summary

| | |
|---|---|
| **D3 — Godot 4** | **Confirmed by Georg on 2026-12-27.** The recommendation was to confirm, pinned to 4.8-stable, GDScript, no add-ons. No criterion failed outright, and one is open on one system. Criteria 3, 4, 5 and 6 are met; 1 is met on the one machine with a real GPU, with the Forward+ renderer, the first start aside; 7 and 10 end in "works, and this is what the real thing takes" (10 on the Windows runner only without rendering, or with the world fetched one chunk at a time); for 9 the call goes through and the system logs it on macOS and Linux, though nobody saw a banner, and it is **open on Windows**: nothing confirms a banner there and what it takes is not yet known; 2 and 8 are Georg's to judge from the frames. |
| **D4 — procedural terrain + CC0 kits** | **Confirmed by Georg on 2026-12-27, with KayKit as the figure kit** (chosen from two kits side by side, in the addendum to criterion 8). The recommendation was to confirm, with one gap. Terrain, control field, borders and rivers are drawn from the chunk data by one shader; the CC0 kit models import and animate as they are. The kits tried have no mounted figure, so "one figure per unit type" (D1) is not covered for cavalry. |
| **Budgets (section 6)** | Met on the one machine with a real GPU (an Apple M5 laptop) with the Forward+ renderer, on every start but the first, with wide margin for frame rate and memory. Not met there with the Compatibility renderer (on Apple's OpenGL, the only GPU driver it ran on): one animated army of 36 figures brings L3 down to 22 fps. **Not tested on a weak integrated GPU** — the budget's own target. The weakest GPU that ran it, a virtual one on a CI runner, kept the median frame within budget but stalled for 0.4–0.5 s at band crossings. Section 4 has the numbers and three soft spots. |
| **What Georg must look at** | The frames for criteria 2 and 8 (section 6), and the four decisions in section 8. |

The evidence is on the branch `spike/client` (never merged): code under
`spike/`, frames under `spike/frames/`, measurements under
`spike/results/`, and the runs of a workflow that exists only on that
branch. Section 9 lists commits, runs and checksums.

## 2. What was built

A Godot 4.8 project of about 2,800 lines of GDScript (3,100 with its
tests and tools) and one 250-line ground shader (with an 18-line one for props), plus
Python scripts that drive it from outside:

- **World.** Logs in to the unchanged backend, reads `/world/meta` and
  every chunk through today's chunk endpoint, and copies the chunk
  payloads unchanged into one RGBA8 data texture. One spatial shader draws
  terrain, the control field (territory darkens terrain), border ink,
  rivers, bridges, coast, the hex grid and the selection ring from that
  texture. Relief is a stand-in computed from terrain class, as the plan
  allows.
- **Bands.** An orthographic camera at a fixed pitch; zoom changes its
  size only. L0 is one quad; from 4.5 px/hex the chunks on screen get a
  displaced mesh; trees are one MultiMesh per chunk from 16 px/hex; armies
  are a banner, then a banner over a block, then a formation of posed
  figures (one MultiMesh per army and figure type), then individually
  animated figures.
  The thresholds are the plan's: 6, 24 and 96 px/hex.
- **Verification.** A 70-line headless test runner (no add-on); an
  automation bridge (JSON lines over TCP on 127.0.0.1, opened by a
  command-line flag); a scripted scenario that drives the bridge and
  writes 14 frames and 24 checks; a recorded world so CI needs no server;
  a pixel-by-pixel frame comparison; a zoom benchmark.
- **Standalone and notifications.** The client can start a bundled backend
  (a jlinked Java runtime plus the server's jars) as a child process, play
  on it and stop it; and it can raise an OS notification.

Two worlds were served by the local stack (`deploy/docker-compose.yml`
unchanged, with an override file, project `er-spike`, ports 28100–28102):
500×350 = **175,000 hexes** with 12 realms, and 1200×840 = **1,008,000
hexes** with 24 realms. Orders were queued for every realm and five ticks
run, so armies differ in strength (100–420) and there are garrisons and
cities to draw.

## 3. Machines

| Name used below | What it is |
|---|---|
| **M5 laptop** | Apple M5 laptop, 10 cores, 24 GB, macOS 27.2.1, built-in 120 Hz display. The GPU is integrated, but it is a strong one: this is not the "laptop with integrated graphics" the budgets have in mind. Godot's Forward+ renderer on Metal, and its Compatibility renderer on OpenGL (Forward+ on Vulkan through MoltenVK was tried once and set aside, see section 4). **The only machine with a real GPU.** |
| **Linux runner** | GitHub-hosted `ubuntu-24.04`: 4 virtual cores (Xeon or EPYC, it varies from job to job), 16 GB, no GPU. Xvfb and Mesa llvmpipe (software rendering), Compatibility renderer. |
| **Windows runner** | GitHub-hosted `windows-2025` (Windows Server 2025): 4 virtual cores, 16 GB, no GPU. Godot found no Vulkan and fell back to Direct3D 12 on Microsoft's software adapter ("Microsoft Basic Render Driver"), Forward+ renderer. |
| **macOS runner** | GitHub-hosted `macos-15` (macOS 15.8.3): "Apple M1 (Virtual)", 3 cores, 7 GB, a paravirtual GPU that does Metal; Forward+ renderer. GitHub had one free for two of the day's five runs. |
| **Intel macOS runner** | GitHub-hosted `macos-15-intel`: Core i7-8700B, 4 cores, 14 GB, paravirtual graphics without usable Metal. Handed out for three of the five runs; the first of them was cancelled before its results were kept. |

No machine with a weak integrated GPU, no Windows or Linux machine with a
real GPU, and no machine belonging to a player was used.

## 4. The budgets of section 6, as measured

Frame times come from the client's own benchmark: an exponential zoom from
the whole world to 200 px/hex on an army and back, every frame timed (16
seconds on the M5 laptop, 8 on the runners). Viewport 1920×1080 unless
stated. Exported release build.

**Frame rate on the M5 laptop.** With Forward+ on Metal the frame rate
could not be uncapped: macOS presents at the display's 120 Hz whatever the
vsync mode, so every band reads 120 fps and the useful numbers are the
GPU time per frame and a run at four times the pixels. The Compatibility
renderer is not capped and shows the real ceiling.

| Renderer, world | L0 | L1 | L2 | L3 | Worst frame near a band threshold |
|---|---|---|---|---|---|
| Forward+ (Metal), 175k, 1080p | 120 fps (GPU 5.7 ms) | 120 (5.2 ms) | 120 (5.2 ms) | 120 (5.2 ms) | 17 ms |
| Forward+ (Metal), 1M, 1080p | 120 (5.5 ms) | 120 (4.8 ms) | 120 (5.2 ms) | 120 (5.1 ms) | 21 ms |
| Forward+ (Metal), 175k, 3840×2160 | — (the 4K view starts in L1) | 78 fps (12.2 ms) | 112 (7.7 ms) | 120 (6.4 ms) | 20 ms |
| Forward+ (Metal), 1M, 3840×2160 | 75 fps | 75 (12.0 ms) | 116 (7.5 ms) | 120 (6.1 ms) | 36 ms |
| Compatibility (OpenGL), 175k, 1080p | 266 fps | 301 | 442 | **74** (ten figures, see below) | **105 ms** (98 ms in a second sweep) |
| Compatibility (OpenGL), 1M, 1080p | 203 fps | 301 | 441 | **70** (ten figures) | **92 ms** |

The sweep ends on an army of strength 100, which is ten figures (the
benchmark does not record whether a second army stood inside the view).
The same sweep ending on the strongest army (36 figures), and both with
the animation switched off, from a later export of the same code with one
benchmark option added. Ten figures read 83 fps in that sweep and 74 in
the one above; whether the export or the run made the difference is not
known. The Forward+ ten-figure cell is the sweep of the table above:

| L3 on the M5 laptop, 175k, 1080p | 10 figures | 36 figures |
|---|---|---|
| Compatibility, animated | 83 fps (render CPU 7.9 ms a frame) | **22 fps (43 ms)** |
| Compatibility, animation off | 478 fps (0.3 ms) | 337 fps (0.5 ms) |
| Forward+, animated | 120 fps, capped (0.1 ms) | 120 fps, capped (0.2 ms) |

Over the seven Compatibility sweeps of the final code the worst frame
near a threshold was 91–105 ms, above 100 ms in one; in three sweeps of an
earlier build of the same day it was 101–141 ms.

One sweep with Forward+ on Vulkan through MoltenVK (that earlier build)
ran at 98–120 fps but had frames of 1,072 ms and 251 ms and took 20 s to
the first view of the world. Metal is the driver to use on macOS.

**The same benchmark on the runners** (175k, 1080p, one 8-second sweep
a run, straight after the build's first scenario run; the ranges are over
the runs of the day — five on Linux, four on Windows, two on macOS):

| Machine | L0 | L1 | L2 | L3 | Worst frame near a band threshold |
|---|---|---|---|---|---|
| macOS runner, virtual M1 GPU, Forward+ (Metal) | 31–33 fps (median frame 13.5–14.5 ms) | 52–53 (10.8–11.0 ms) | 66–95 (7.1–8.2 ms) | 90–117 (6.8–7.5 ms) | **380–540 ms** |
| Linux runner, no GPU, Compatibility (llvmpipe) | 2.3–6.2 fps | 1.6–3.0 | 3.3–5.1 | 4.0–5.9 | 200–1,320 ms |
| Windows runner, no GPU, Forward+ (software Direct3D 12) | 0.4 fps | 0.9–1.0 | 0.9–1.6 | 0.5–0.8 | 640–1,760 ms |

The two software rasterisers say nothing about a player's machine. The
virtual M1 is the weakest real GPU path that ran: its median frame is
inside the 60 fps budget in every band, and its average in L0 and L1 is
not, because it stalls for 0.4–0.5 s several times during the sweep,
at the band thresholds among other places. Which part of a stall is the
first compilation of a shader and which is the spike building chunk
meshes was not separated.

| Budget (section 6) | Measured | Verdict |
|---|---|---|
| 60 fps at 1080p on a laptop with integrated graphics, 175,000 hexes | M5 laptop, Forward+: 120 fps capped in every band, 78 fps or more at four times the pixels. M5 laptop, Compatibility: 266–513 fps in L0–L2; in L3 74–83 fps with ten animated figures in view and 22 fps with 36. Virtual M1 runner: median frame 6.8–14.5 ms, average 31–117 fps by band. | **Met on the M5 laptop with Forward+. Not met there with Compatibility at L3. Not known for a weak integrated GPU.** |
| 30 fps at 1,000,000 hexes | M5 laptop: 120 fps capped on Forward+; 70–441 fps on Compatibility with ten figures in view (the 36-figure army was not run on this world). World size barely moves the numbers: the cost is per pixel and per visible chunk, not per hex. | **Met on the M5 laptop with Forward+.** Same caveats. Not run on a runner. |
| No frame over 100 ms when crossing a band | M5 laptop, Forward+: 17–22 ms at 1080p, 20–36 ms at 4K. M5 laptop, Compatibility: 91–105 ms over seven sweeps, above 100 ms in one (101–141 ms in three sweeps of an earlier build). Virtual M1 runner: 380–540 ms. | **Met on the M5 laptop with Forward+. Not reliably met there with Compatibility. Not met on the virtual M1.** |
| Cold start under 5 s | M5 laptop, process start to world on screen against the local server: 0.8–1.1 s (175k) and 1.6–2.6 s (1M) on later starts; 1.4 s and 2.1 s with the client's caches deleted. The first start of a freshly exported build took 1.9, 2.8, 11.1 and 12.6 s in the four stored tries (the last with the bundled backend to start as well; two more tries, noted during the session only, took 2.6 and 12.2 s); in the 11.1 s one the engine's own clock shows 5.5 s before the client's start-up script had run. Runners, recorded world: first start 3.6–6.9 s (Linux), 10.3–12.0 s (Windows), 34–40 s (macOS, of which 24–29 s passed inside the engine before the client's start-up script had run); second start 0.8–1.1 s, 5.2–7.6 s and 6.4–7.1 s. | **Met on later starts on the M5 laptop. The first start after install is over budget** on the Mac in two stored tries of four, on the Linux runner in three runs of five, and on the Windows and macOS runners every time; there the second start is over budget too. On the macOS runner most of the wait, and on the M5 laptop about half of it, is inside the engine before the client's start-up script has run; what it does in that time was not found out. |
| Under 1.5 GB of memory | M5 laptop, physical footprint read from the operating system after touring all four bands at four places: 634–637 MiB (175k; 673 MiB on the start with the caches deleted) and 692–716 MiB (1M), peak 748 MiB; resident set 315 and 349–447 MiB. | **Met**, at about half the budget. |

Three soft spots, all measured:

1. **Band crossings.** The spike builds the chunk meshes of the view at
   the moment the L0|L1 threshold is crossed (trees are spread, one chunk
   a frame). On the M5 laptop a crossing costs up to 22 ms on Forward+ and
   about 100 ms on Compatibility; on the virtual M1 it is part of a
   0.4–0.5 s stall. The real client has to spread that work
   over frames (or do it off the main thread) and warm its shaders before
   the budget can be called met on a modest machine.
2. **Animated figures are expensive on the Compatibility renderer.** At
   L3 every figure of an army in view is a skinned, animated model. On
   Forward+ one army of 36 costs 0.2 ms of CPU a frame. On Compatibility
   ten figures cost 8–12 ms (four sweeps) and 36 cost 43 ms: 22 fps on
   the fastest machine in the test, from one army. With the animation off
   the same view runs at 337 fps, so the cost lies in the animated
   skeletons; which part of that work it is was not separated. This was
   measured on Apple's OpenGL, the only GPU driver the Compatibility
   renderer ran on here; another vendor's driver may behave differently.
   More than one animated army in view was not measured on either
   renderer. As measured, Compatibility cannot be the renderer a player
   gets at L3 without a cheaper path for crowds (baked poses or
   vertex-animation textures), which Forward+ will want too once many
   armies meet.
3. **The first start is slow everywhere, and the cause was not found.**
   On the M5 laptop it is not the client's own caches: with those deleted
   a start takes 1.4 s (not tried on the runners). On the Macs much of the
   time goes inside the engine before the client's start-up script has run
   (5.5 s of 11.1 s on the M5 laptop, 24–29 s of 34–40 s on the macOS
   runner), on a build that machine has not run before, and not every
   time (1.9 and 2.8 s in two tries). First
   compilation of shaders by the system and its checks of a new
   application are both candidates; they were not told apart. On the
   Windows and macOS runners the second start misses 5 s as well (5.2–7.6
   and 6.4–7.1 s).

Not tried: a frame-rate run on Windows or Linux with a GPU; battery power;
an external 4K display; more than one army in view at L3; the 1M world on
anything but the M5 laptop.

## 5. The ten exit criteria

### 1. Continuous zoom from the whole continent to one figure, within the budgets

**Finding: met on the M5 laptop with the Forward+ renderer, the first
start aside; the budgets' target machine was not tested.** The view zooms
without a break from 3.7 px/hex (all of the 175k world on screen; 1.6
px/hex for the 1M world) up to the camera's limit of 640 px/hex, through
all four bands, with neighbouring bands cross-faded. The benchmark sweeps
to 200 px/hex and the closest frame is taken at 600, where one figure is
about 90 pixels wide. The numbers are section 4's. Measured on the M5 laptop with
both renderers and both world sizes, and with the 175k world on the three
runners.

### 2. The control field is readable in every band

**Finding: for Georg to judge from the frames** (section 6, frames 01–07
and 13). What the frames contain, without a verdict: a realm's territory
is the terrain darkened in proportion to control, and its border is inked
in the realm's colour, in every band. At L0 the realms are darker fields
on the continent inside a thin coloured outline; at L3 a border is a
thick coloured line along hex edges and the field is a difference in the
ground's tone. Two things to know when looking: the world on the frames
is five ticks old, so every realm is still its starting hexagon and no
two realms have fought over a border; and the ink also runs round lakes
inside a realm, because water has no owner in the chunk data.

### 3. An army shows as figures at L3, the count follows strength, a click on a figure selects the army

**Finding: met.** Figures per army are `clamp(ceil(strength / 10), 1, 36)`.
The scenario checks three armies on every machine: strength 100 shows 10
figures, 230 shows 23, 420 shows 36; and a click on one figure (a pixel
position, picked in screen space) selects that figure's army and names the
figure and its type. Two figure types stand in for composition (a knight
and a mage, split by a function of the army id), each on a base disc in
the realm's colour, under the realm's banner. Frames 08–12 and 14. All 24
checks hold on the M5 laptop (both renderers) and on the Linux, Windows
and macOS runners.

Observed and worth knowing: at 23 and 36 figures the formation is a dense
block in which figures overlap and the banner is half hidden, so the army
reads as "large", not as a number you can count (frames 09 and 10). Trees
are not planted on a hex that holds an army or a place when the world
loads; an army that walks into a forest will need that done as it moves.
Not tried: more than two types, heraldry beyond a coloured base and
banner, per-type animation sets, formations that turn to face a direction
of march.

### 4. One unit test runs in CI without a display

**Finding: met.** `godot --headless --path spike/godot -s
res://tests/run_tests.gd` runs 7 tests (1,049 checks) of the hex
geometry and the chunk decoding, with `DISPLAY` unset, on the Linux
runner, in every run of the workflow. The runner is 70 lines of GDScript
written for the spike; no add-on is needed. The tests were written first
and seen to fail (exit code 1) before the code existed. One trap: a test
script that does not compile makes a naive runner hang instead of fail;
the runner checks for that and has a watchdog.

### 5. One scripted scenario produces frames in CI; how stable are they

**Finding: met, and the stability is known.** The scenario
(`spike/scenario/run_scenario.py`) starts the client on a recorded world,
moves the camera through the four bands, clicks, and saves 14 frames of
1920×1080. With animation frozen (`--freeze`) and the viewport fixed
(`--fixed-viewport`, so the size of the desktop does not matter):

| Comparison | Identical frames | Worst frame |
|---|---|---|
| Same machine, two runs — M5 laptop (Forward+, Metal) | 14 of 14 | — |
| Same machine, two runs — Linux runner (llvmpipe); Windows runner (software Direct3D 12); macOS runner (Metal) | 14 of 14 on each | — |
| Linux: the editor binary on one runner against the exported build on another (an AMD and an Intel CPU in one run, two Intel models in another) | 14 of 14 | — |
| Same renderer and graphics API, different machine — M5 laptop against the macOS runner (both Forward+ on Metal) | 0 of 14 | 0.007 % of the pixels differ at all |
| Same renderer, different API and vendor — macOS runner (Metal) against Windows runner (software Direct3D 12), both Forward+ | 0 of 14 | 27.5 % differ at all; 0.43 % by more than 8 of 255 |
| Same renderer, different API and vendor — Compatibility on the M5 laptop (Apple's OpenGL) against the Linux runner (llvmpipe) | 0 of 14 | 54 % differ at all; 1.18 % by more than 8 |
| Different renderer, same machine — Forward+ against Compatibility on the M5 laptop | 0 of 14 | 97.6 % differ at all; 0.98 % by more than 8; mean channel difference 0.5–2.2 of 255 |
| Different renderer, different machine — Forward+ (M5 laptop, macOS runner or Windows runner) against Compatibility on the Linux runner | 0 of 14 | 96.5–96.6 % differ at all; 1.48 % by more than 8 |

So a frame is reproducible bit for bit on the same kind of machine with
the same renderer, including software rendering across CPU vendors, and
never across machines with different graphics stacks. A screenshot gate
for the real client should render with llvmpipe on Linux and compare
exactly, and treat frames from other machines as pictures for people, or
compare them with a tolerance (a few per cent of the pixels, by more than
8).

Two bugs were found only because the frames were compared across
renderers, and both would have reached players: the ground was lit from
the wrong side on OpenGL (the sign of a screen-space derivative differs
between graphics APIs), and it was far too dark on the Compatibility
renderer (which expects colours from a shader in sRGB where Forward+
expects linear; `OUTPUT_IS_SRGB` tells them apart).

### 6. A script outside the client can click a hex and read back the selection

**Finding: met.** The bridge takes `click_px` (a pixel position and
nothing else), `click_hex`, `click_figure`, `camera`, `wait_settled`,
`selection`, `state`, `screenshot` and a few more; clicks are injected as
ordinary input events. The scenario clicks a plains, a mountain and a
forest hex, each by hex and again by bare pixel position, and an army's
hex, and reads the selection back as JSON (hex coordinates, terrain, owner,
control; or the army). All checks hold on every machine that completed
the scenario.

One finding on the way: a click on the exact centre of a mountain hex
selected the hex behind it, because the centre is the apex of the relief
and the ray grazes it. The bridge now aims at a point of the hex that
faces the camera, and the pick refines its hit. The real client's picking
has to be tested on relief, not on a flat map.

Not tried: keyboard input, dragging, text fields and menus (the spike has
no UI beyond one label); any protection of the bridge beyond "loopback
only, and only when asked for on the command line".

### 7. CI produces a runnable build for each of three operating systems, each started once on a clean machine

**Finding: met on GitHub's runners; three things remain before "runnable"
means "a friend can run it".** One Linux job exports all three builds from
the pinned editor and export templates; no Mac or Windows machine is
needed to build.

| Build | Size | Started on a clean machine |
|---|---|---|
| Linux x86_64, one file | 78.8 MB (34.1 MB as a zipped artifact) | Linux runner: yes; ran the whole scenario, 24 of 24 checks. |
| Windows x86_64, one `.exe` | 107.5 MB (41.4 MB zipped) | Windows runner: yes; 24 of 24 checks, on software Direct3D 12. |
| macOS universal `.app` in a zip | 61.5 MB (152 MB unpacked) | macOS runner (Apple silicon): yes; 24 of 24 checks, on Metal. Intel macOS runner: the Intel half of the build starts, but the machine has no usable GPU — with Metal the process aborted before drawing, with OpenGL it ran on Apple's software renderer and produced one frame in seven minutes (the same in both runs). |

What remains:

- **The runners are clean but not typical.** Two of the three have no GPU
  and one has a virtual one. A first start on a real player's machine with
  a real GPU and driver is still untried for Windows and Linux, and for an
  Intel Mac.
- **Gatekeeper rejects the Mac build.** The exported app is signed ad hoc
  by Godot's built-in signer; `codesign --verify` accepts it, and
  Gatekeeper's `spctl --assess` answers "rejected", on the M5 laptop (with
  and without the quarantine mark a browser sets) and on the runner. It
  starts when started from a terminal, which is how every run here did
  it. What a friend sees who downloads it and double-clicks was **not
  tried**; by D9's own account it is a detour through System Settings →
  Privacy & Security → "Open Anyway", unless the build gets a Developer ID
  signature and notarization. D9's question is sharpened, not closed.
- **Windows SmartScreen** was not exercised: a runner does not download
  through a browser. The `.exe` is unsigned (`Get-AuthenticodeSignature`:
  NotSigned) and is expected to be stopped by it.

Smaller: GitHub's artifact store drops the executable bit, so a Linux
build downloaded from CI needs `chmod +x` (a release should be a
`.tar.gz`); and GitHub's Apple-silicon macOS runners were short of
capacity for part of the day, so a workflow that needs one can wait or be
cancelled.

### 8. Three real assets from the proposed art sources are in the scene

**Finding: in the scene; the look is for Georg to judge** (frames 08–12
and 14; trees in 03–07). Five models from two CC0 kits by Kay Lousberg:
the Knight and the Mage from *KayKit Character Pack: Adventurers* (rigged,
76 animations each), and a tree, a castle and a tower from *KayKit
Medieval Hexagon Pack*. They are glTF files; Godot imports them as they
are, textures and animations included, and the kit's shared colour atlas
works as one material. The one adjustment in code: the character files
carry spare accessory meshes, which the client hides. Source, commit and licence per file are in the
spike's `README.md`; the SHA-256 sums are in section 9. Nothing is CC BY,
NC or ND.

The gap: **neither kit has a mounted figure**. A sub-agent's search of
the usual CC0 sources found none either; that search was not repeated, so
"none exists" is not established. A CC0 horse exists (Quaternius), but a rider on it is modelling and
rigging work, not a download. D4 asks that the kits cover one figure per
unit type.

**Addendum, after Georg's ruling: a second kit.** Georg confirmed D4's
direction and asked for one more CC0 kit before the figures are settled.
The Warrior and the Ranger of Quaternius' *RPG Characters (Nov 2020)*
(CC0 1.0; source, licence file and checksums in the spike's `README.md`)
were put in place of the knight and the mage behind a command-line
switch, and the same scenario run on the M5 laptop with Forward+: 24 of
24 checks, and the first kit's 14 frames unchanged bit for bit after the
change. Frames: [`local-macos-metal-quaternius`](https://github.com/georglundesgaard/extra-reality/tree/1fb6ab812cb6a9f98d87d044c74b0ae5bf2b360c/spike/frames/local-macos-metal-quaternius),
and both kits side by side, the first kit on the left, in
[`compare-figure-kits`](https://github.com/georglundesgaard/extra-reality/tree/1fb6ab812cb6a9f98d87d044c74b0ae5bf2b360c/spike/frames/compare-figure-kits).

What the frames contain, without a verdict. The second kit's figures
have ordinary proportions and are slimmer, so in a block of 36 each
figure and its base in the realm's colour stays apart from its
neighbours, where the first kit's figures merge. Their colours are dark
and muted: at 240 px/hex the block is hard to tell from the ground and
the two types (brown hair, green hood) are hard to tell from each other,
where the first kit's grey helmets and purple hats separate at a glance.
The buildings are still the first kit's, so frame 14 mixes two styles.

What it took: Godot imports the FBX files as they are, animations
included, but the materials arrive without their textures, the idle
animation has another name, and the armature carries a scale of 100. All
three are per-kit data in the client now, a few lines each. Not tried: a
second kit's buildings and trees, brighter figures by any means, the
kit's other characters, and a mounted figure (this kit has none either).

**Georg's ruling on the kit (2026-12-27): the figures come from KayKit**,
the first kit. What the frames show of that kit stays true after the
choice: 36 of its figures in a block merge at the spacing and scale the
spike used, and it has no mounted figure. Both are left to Phase 5.

### 9. The client raises an OS notification on each of three operating systems, or it is known what that takes

**Finding: the call goes through on all three. The system's own log
shows the banner presented on the M5 laptop and delivery scheduled on the
macOS runner; on Linux the notification daemon logged it; on Windows
nothing confirms a banner. What a shippable version takes is known for
macOS and Linux and open for Windows.** Nobody sat at any of these
screens: "presented" is the operating system's word, not a sighting.

| System | How | Evidence | What the real client needs |
|---|---|---|---|
| macOS | `osascript` → `display notification` | M5 laptop: the running client raised it, and the system log shows the notification service presenting the banner. macOS runner: the same call succeeded and the notification service logged the request as "scheduled for delivery" to alert, lock screen and notification centre (no "presenting" line, which is what the check itself looks for, so it reports delivery as not confirmed). | The notification is attributed to Script Editor, not to the game, and a click opens Script Editor. A notification that belongs to the game needs `UNUserNotificationCenter`: a small native extension in a signed app, and the user's permission. |
| Linux | `notify-send`, and `gdbus` straight to `org.freedesktop.Notifications` | Linux runner: both paths succeeded against a private session bus with `dunst` as the daemon; the calls were seen on the bus and logged by the daemon. | The D-Bus path needs no helper program and is enough. Not seen: a real desktop shell drawing it. |
| Windows | Godot 4.8's own `DisplayServer.send_toast_notification` (implemented for Windows only), and a PowerShell toast as a second path | Windows runner: both calls reported success (the engine returned a notification id; the PowerShell toast was counted in the system's toast history). A screenshot taken two seconds later (in the run's `results-windows` artifact) shows no banner. | Whether the engine's call draws a banner for an unpackaged, unsigned `.exe` has to be seen on a real Windows desktop; a server image with nobody at the screen does not settle it. If it does not, the app needs an AppUserModelID with a Start-menu shortcut. |

Godot has no cross-platform notification call: 4.8 added one, and it is
implemented on Windows only. So D17's "in the desktop client with an OS
notification" is three small pieces of platform code, one of which
(macOS) needs native code and signing to be done properly.

### 10. The client starts a bundled backend with its own Java runtime, connects on loopback, stops it on exit, on three systems from an unsigned build — or it is known what that takes

**Finding: works as built on the M5 laptop, on the Linux runner (five
runs of five) and on the macOS runner (the one run of two in which it had
a PostgreSQL to use); on the Windows runner every part works, and the
whole check passes once the client is not starved by software rendering.
Four things have to change before it ships.**

The bundle is the repository's own `:server:installDist` output plus a
Java 21 runtime cut down with `jlink` (six modules named, ten with what
they pull in). The client finds a
free port, starts `java` from the bundle as a child process with the
server's settings in its environment, polls `/healthz` on 127.0.0.1, logs
in and plays, and stops the child when it exits. The database is the
compose stack's PostgreSQL on the M5 laptop and a throwaway PostgreSQL on
the runners, as the criterion allows. The check starts the exported,
unsigned (on macOS: ad-hoc-signed) build twice: once ended by a quit, once
by killing the client.

| | macOS (M5 laptop) | macOS runner | Linux runner | Windows runner |
|---|---|---|---|---|
| Bundle: runtime + 85 jars; zipped | 37.5 + 35.1 MB; 54.0 MB | 54.1 MB zipped | about 47 + 35 MB; 57.8 MB | about 38 + 35 MB; 55.4 MB |
| Whole standalone download | 114.6 MB (universal client with the bundle inside the `.app`) | — | about 92 MB (34.1 + 57.8) | about 97 MB (41.4 + 55.4) |
| Backend start → `/healthz` answers, first boot (creates a 200×140 world) / later boots | 1.8–2.6 s / 0.7–0.8 s | 3.7 s (the probe, see below) / 2.3–2.9 s | 3.2–4.2 s / 2.3–2.8 s | 4.3–5.3 s / 2.8–4.1 s |
| Client start → world on screen, first / later | 2.7–4.0 s run from the project, 12.6 s on the first launch of a new `.app` / 1.5–1.7 s | 12.3 s / 11.7 s (both on a world that existed) | 5.1–6.9 s / 3.5–5.6 s | 4.1 s without rendering; 26–130 s on software Direct3D (see below) |
| Client quits → backend gone | yes, at once | yes, at once | yes, at once | yes, within 1.1 s |
| Client killed → backend gone | yes, after 1.2 s | yes, after 1.2 s | yes, after 1.1–1.2 s | yes, after 2.1–2.2 s |
| All five checks | pass | pass in the second of two runs; the first had no PostgreSQL on the image and the backend exited | pass in all five runs | pass without rendering, and with rendering when chunks are fetched one at a time; as built, no start of six with a 30 s request limit and one of two with 120 s (see below) |

On the M5 laptop the check was run with the client started from the
project and the bundle in a directory of its own, and with the exported
app and the bundle inside it (`Contents/Resources/backend`, the app then
signed ad hoc again); both pass.

In the last two runs a probe script starts the bundled backend by itself
before the check, on the same database. So where the table says "first"
for those runs, the world was already there. A first start through the
client that also creates the world passed on the M5 laptop and in the
first three Linux runs; on the macOS and Windows runners the backend's
world-creating first boot was only seen from the probe, and (on Windows,
second and third runs) from client starts that then failed on loading the
world.

**What happened on Windows.** The Windows runner draws with a software
Direct3D adapter, and that starves the whole machine while the first view
of the world is drawn: judging by the timestamps of its requests the
client went 40–80 s without finishing a frame, and the server's own
connection pool logged "thread starvation or clock
leap detected" with a gap of 65 s. The check as built — eight chunk
requests at once, a 1280×720 window — hung in the first run (on a pipe
handle the database had inherited from the script, since fixed) and
failed both starts in the second, third and fourth. The fourth and fifth
runs took it apart:

- The bundled backend by itself, started and timed by a script without the
  client: up in 5 s, the twelve chunk requests answered in 47–63 ms, gone
  1.1 s after its standard input was closed.
- The client with the bundled backend and no rendering (`--headless`): all
  five checks pass in both runs; the world is loaded after 4.1 s.
- With rendering, fetching chunks one at a time and without request
  threads (two changes at once): all five checks pass in both runs; the
  world is on screen after 79 s. In a 320×180 window: one start of two in
  the fourth run (26 s), both in the fifth (51 and 65 s).
- As built, the failures were the client's 30-second request limit, which
  the frame loop counts and which ran out while no frame finished. With
  the limit at 120 s (fifth run) the restart passed, narrowly (four
  requests took 119.6 s; world on screen after 130 s, backend gone 2.2 s
  after the kill), and the first boot
  failed on one chunk that the starved server answered with HTTP 500: its
  database connection had been closed during the stall.

So starting, using and stopping the bundled backend from an unsigned
Windows build works. What did not hold up is the spike's loading of a
world on a machine without a GPU, and the spike has no retry for a failed
chunk. None of this has been run on a Windows machine with a GPU.

What it takes, each point seen in a run:

1. **The class path order is part of the bundle.** The distribution holds
   two generations of Netty that define the same classes. Started with
   `-cp 'server/lib/*'` the server boots and the first request to it fails with
   `NoSuchMethodError`. It must be started with the jar order of the
   generated start script; the bundle records that order in a file.
2. **The server listens on every interface.** The child's port was
   reachable from the machine's own network address on all three systems.
   "Connects on the loopback address" holds for the client, but a
   standalone game must not be reachable from the network: the server
   needs a bind-address setting. That is a change in `server/`, outside
   the spike.
3. **A killed client leaves the Java process running** unless the backend
   watches for it. Godot can only kill a child outright, and cannot at all
   if it has itself been killed. A 30-line launcher class in front of the
   server's `main` treats end-of-file on standard input as "stop": with it
   the backend left by itself one to two seconds after the client was
   killed, on all three systems, and a clean quit became a graceful stop;
   without it (tried on the M5 laptop) the Java process was still there
   twenty seconds later, when the check removed it. The real server should
   have this built in.
4. **PostgreSQL is still outside the bundle**, by the criterion's own
   allowance. Standalone play needs a store that ships in the download.

Smaller points: Godot has no per-child environment, so the client sets the
variables in its own environment for the moment of the spawn and restores
them; the child's output has to be read on a thread of its own, not once a
frame; a request time limit counted by the frame loop must outlast the
longest frame; `jdeps` asks for `java.desktop` and three more modules
that the server booted and served without; the Java launcher inside a
jlinked runtime keeps its vendor's signature on macOS, and an ad-hoc
re-signed app with the runtime in its resources verifies. Not tried: a
notarized build (the Java runtime needs entitlements for its JIT under the
hardened runtime), a websocket session through the bundled backend, two
clients on one machine, an Intel Mac (its runner spent the step's 25
minutes installing PostgreSQL), a build started by hand by a person
(every start here was scripted).

## 6. Frames for Georg to judge

On the branch `spike/client`, under `spike/frames/`. Each set holds the
same 14 frames of 1920×1080 and a `result.json` with the checks and a
hash per frame.

| Set | Machine and renderer |
|---|---|
| [`local-macos-metal`](https://github.com/georglundesgaard/extra-reality/tree/8da7de9c2c66339c88322fe21d03d78a15e1fe4f/spike/frames/local-macos-metal) | M5 laptop, Forward+ on Metal — **the reference look** |
| [`local-macos-opengl`](https://github.com/georglundesgaard/extra-reality/tree/8da7de9c2c66339c88322fe21d03d78a15e1fe4f/spike/frames/local-macos-opengl) | M5 laptop, Compatibility on OpenGL |
| [`ci-macos`](https://github.com/georglundesgaard/extra-reality/tree/8da7de9c2c66339c88322fe21d03d78a15e1fe4f/spike/frames/ci-macos) | macOS runner, Forward+ on Metal |
| [`ci-windows`](https://github.com/georglundesgaard/extra-reality/tree/8da7de9c2c66339c88322fe21d03d78a15e1fe4f/spike/frames/ci-windows) | Windows runner, Forward+ on software Direct3D 12 |
| [`ci-linux`](https://github.com/georglundesgaard/extra-reality/tree/8da7de9c2c66339c88322fe21d03d78a15e1fe4f/spike/frames/ci-linux) | Linux runner, Compatibility on llvmpipe — what a CI screenshot gate would see |

| Frames | What they show | For |
|---|---|---|
| `01-L0-continent` | the whole 175k world | criterion 2 |
| `02-L0-border-005px`, `03-L1-border-009px`, `04-L1-border-018px`, `05-L2-border-040px`, `06-L2-border-070px`, `07-L3-border-130px` | one realm's edge in every band | criterion 2 |
| `08-L3-army-weak`, `09-L3-army-mid`, `10-L3-army-strong`, `11-L3-army-selected` | armies of strength 100, 230 and 420 at 240 px/hex; the last with one figure clicked | criteria 3 and 8 |
| `12-L3-figures-close` | figures at 600 px/hex | criterion 8 |
| `13-L2-hex-selected` | a mountain hex selected from outside the client | criteria 2 and 6 |
| `14-L3-assets` | castle, tower, knights and mages in one view | criterion 8 |

Start with [`01`](https://github.com/georglundesgaard/extra-reality/blob/8da7de9c2c66339c88322fe21d03d78a15e1fe4f/spike/frames/local-macos-metal/01-L0-continent.png),
[`04`](https://github.com/georglundesgaard/extra-reality/blob/8da7de9c2c66339c88322fe21d03d78a15e1fe4f/spike/frames/local-macos-metal/04-L1-border-018px.png),
[`05`](https://github.com/georglundesgaard/extra-reality/blob/8da7de9c2c66339c88322fe21d03d78a15e1fe4f/spike/frames/local-macos-metal/05-L2-border-040px.png) and
[`07`](https://github.com/georglundesgaard/extra-reality/blob/8da7de9c2c66339c88322fe21d03d78a15e1fe4f/spike/frames/local-macos-metal/07-L3-border-130px.png) for
criterion 2, and
[`10`](https://github.com/georglundesgaard/extra-reality/blob/8da7de9c2c66339c88322fe21d03d78a15e1fe4f/spike/frames/local-macos-metal/10-L3-army-strong.png),
[`12`](https://github.com/georglundesgaard/extra-reality/blob/8da7de9c2c66339c88322fe21d03d78a15e1fe4f/spike/frames/local-macos-metal/12-L3-figures-close.png) and
[`14`](https://github.com/georglundesgaard/extra-reality/blob/8da7de9c2c66339c88322fe21d03d78a15e1fe4f/spike/frames/local-macos-metal/14-L3-assets.png) for
criterion 8.

## 7. The automation approach

What the spike used, and what the rewrite can take over as its way of
working:

- **Unit tests:** GDScript test files run by a small headless runner; no
  display, no add-on, exit code for CI.
- **Hands and eyes:** the bridge. An outside script moves the camera,
  waits until the view has settled, clicks pixels, reads the selection and
  the client's state as JSON, and saves frames. The playtester and the
  screenshot pass both stand on it.
- **Worlds for tests:** the client can record what a server sent and play
  from the recording, so scenario runs need neither a server nor a
  database.
- **Frames in CI:** the Compatibility renderer on Xvfb and llvmpipe, which
  is bit-stable; compared with a tool that reports how many pixels differ
  and by how much.
- **Builds:** one Linux job; Godot and its export templates downloaded
  from the release page at a pinned version and checked against SHA-512
  sums kept in the repository; only GitHub's own actions.

What the engine cost during the spike, as a measure of D3's "new language
and toolchain for every agent": about a dozen stumbles, each a few
minutes to an hour, none of them a wall — GDScript's type inference
refusing some `:=` declarations; a shader uniform's default matching a
real hex; the test runner hanging on a compile error; the two renderer
differences of criterion 5; a frame rate that cannot be uncapped on
macOS; `--import` having to run before anything headless; a click that
grazed a mountain; a child process's pipe that has to be drained. The
frames caught the visible ones. This supports the plan's assumption that
the verification habits can be rebuilt, and its warning that green tests
will miss what a frame shows.

## 8. Decisions for Georg

1. **D3. Decided 2026-12-27: Georg confirmed Godot 4**, and ruled that
   players get the Forward+ renderer and CI renders with Compatibility.
   Candidate B is not started. Left to the Phase 3 spec: pinning the
   engine version in the repository as the spike did; where Forward+
   frames for the screenshot pass come from, since a fault that shows on
   Forward+ only passes a CI gate that renders with Compatibility
   (criterion 5 found two faults of the opposite kind); and what a machine
   that cannot run Forward+ is given. Compatibility is not shown to be a
   fallback for old hardware: on the one GPU driver it ran on (Apple's
   OpenGL) one animated army brings it to 22 fps at L3 (section 4).
2. **D4. Direction decided 2026-12-27: procedural terrain and CC0 kits
   stand.** Georg asked for another kit to be tried first; it was (the
   addendum to criterion 8), and from the side-by-side frames he chose
   **KayKit** for the figures the same day. Still open: cavalry needs a
   figure that the kit does not provide, and a block of 36 of its figures
   merges at the spike's spacing and scale. Both go to Phase 5.
3. **The budgets' target machine.** Nobody has run this on a weak
   integrated GPU or on a Windows machine with any GPU. Either a named
   machine is found for one benchmark run (the exported builds and the
   benchmark are ready; `spike/README.md` has the command), or the budgets
   are accepted as "met on a 2026 laptop" until a player reports
   otherwise. A Windows machine with a GPU would answer three open points
   in one sitting: the frame rate on a Windows driver (the budgets proper
   only if its GPU is a weak integrated one), whether the notification
   banner shows (criterion 9), and the standalone start as built
   (criterion 10; it needs a PostgreSQL at hand).
4. **Signing (D9).** Gatekeeper's own assessment rejects the ad-hoc-signed
   Mac build; opening a downloaded copy was not tried. Somebody has to
   download a build on a Mac and write down what it takes before "install
   notes for invited friends" can be written — or signing moves earlier.

Carried into later phases whatever is decided: a bind-address setting and
a stop-with-the-parent behaviour in the server (Phase 2 or 7b), a store
for standalone play (D31), native notification code for macOS (Phase 2c
or 4), work at band crossings spread over frames, and a cheaper path
for crowd animation if many armies in one view prove to need it
(Phase 5; with Forward+ for players the Compatibility cost stays in CI).

## 9. Evidence

| What | Where |
|---|---|
| Spike code, frames, results | branch `spike/client`, commit `8da7de9` (`8da7de9c2c66339c88322fe21d03d78a15e1fe4f`); the second figure kit of the addendum to criterion 8 is commit `1fb6ab8` (`1fb6ab812cb6a9f98d87d044c74b0ae5bf2b360c`), which CI did not run: the code as CI last ran it at `2c11a83`, plus the stored results and one benchmark option |
| CI workflow | `.github/workflows/spike-client.yml` on that branch only; triggers on pushes to `spike/**` |
| CI runs | `github.com/georglundesgaard/extra-reality/actions/runs/` + 52128709004 (`ea57f77`: Linux complete; Windows hung on an inherited pipe handle, since fixed), 52132549895 (`06649ff`: Linux, Windows scenario), 52136147524 (`0da2b2a`: first run with both macOS runners), 52139419996 (`8b23f93`: the run whose frames and results are stored on the branch; criterion 10 taken apart), 52142635352 (`2c11a83`: criterion 10 on Windows with the longer request limit). Two more runs were superseded before any job started. Artifacts are kept 30 days. The last three runs end red because of the Intel macOS job: in two it cannot draw, in one GitHub cancelled it for want of a runner. The Linux, Windows and Apple-silicon jobs are green where they ran (their criterion 9 and 10 steps report into the results instead of failing the job). |
| CI results kept on the branch | `spike/results/ci/` (`all-runs.json`: the key numbers of all five runs, which the ranges in this memo span; per machine, from the fourth run: scenario checks and frame hashes, benchmark, notification evidence, bundle sizes, the backend probe, the standalone check and its client logs; `compare/` for the frame comparisons) |
| Local measurements | `spike/results/local-macos/`: `bench-*.json` (`bench-l3-*` for the animation cost, `earlier-build-*` for the earlier build and MoltenVK), `start-*.json`, `compare-*.json`, `gatekeeper.txt`, `sizes.txt`, and for criteria 9 and 10 `exported-app-*`, `standalone-from-project.json`, `standalone-without-launcher.json`, `standalone-classpath-wildcard.txt` and `bundle-runtime.txt` |
| Godot | 4.8-stable; editor `Godot_v4.8-stable_linux.x86_64.zip` and `Godot_v4.8-stable_export_templates.tpz`, SHA-512 sums in `spike/ci/fetch_godot.sh` |
| How to run any of it | `spike/README.md` |

Art files, SHA-256 as downloaded (all CC0 1.0, author Kay Lousberg):

| File | SHA-256 |
|---|---|
| `Knight.glb` | `60428e3abc09ba83e595d256e3af8c5c976b46cdae599f0802fc82b4a3445168` |
| `Mage.glb` | `cf898585da33fab50c724d31605fb931eb2912e6d2280092141e98ca81ad507d` |
| `tree_single_A.gltf` | `ac913af6eaed6f15d26a2b75a877aa8dd10de90f26298f3f953abad86a4b4606` |
| `tree_single_A.bin` | `437deac68f35338bb309b01e4d346dd4be37557d7a2f033d04765f63e1b88825` |
| `building_castle_blue.gltf` | `f23ede8641122d2226f02a5fdb4957dfedec99accf27240f07ef7fb312696759` |
| `building_castle_blue.bin` | `519004b02fe38eeadecf1f12722e47e40c342fa4bb01ade370734c63936d66a5` |
| `building_tower_A_blue.gltf` | `792eee30a2c4524a1c26eace28cd7b324ef86a72120766399e695923ea06058c` |
| `building_tower_A_blue.bin` | `5feb3e59e0a48d3bfaf852374c870b28452526c795ac54c344a23e57f4e5211d` |
| `hexagons_medieval.png` | `5301a06866ba3be68dcc14cc429bd6d0f69004b72884283715d7e233f2e9782e` |

Sources: `github.com/KayKit-Game-Assets/KayKit-Character-Pack-Adventures-1.0`
at commit `672074b`, and
`github.com/KayKit-Game-Assets/KayKit-Medieval-Hexagon-Pack-1.0` at commit
`84fa4e9`.

## 10. Limits kept, and what they cost

The spike changed nothing in `sim/`, `server/`, `client/`, `deploy/` or the
workflows on `main`; it used its own compose project and ports and left
the other session's rounds alone. No criterion needed a limit broken.
Two findings point at server changes that the spike was not allowed to
make and did not need to: the bind address and the stop-with-the-parent
behaviour (criterion 10).
