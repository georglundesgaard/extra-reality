# Client-technology spike (Phase 1) — candidate A: Godot 4

Throwaway code. This branch (`spike/client`) is never merged; everything it adds lives under
`spike/`, plus one workflow file that exists only here. The findings are written up in the
decision memo `docs/superpowers/specs/2026-12-27-client-technology-spike.md` (its own pull
request against `main`). The questions it answers are the ten exit criteria of "Phase 1" in
`docs/superpowers/plans/2026-12-26-isometric-rewrite.md`.

## Pinned versions

| What | Version | How it is pinned |
|---|---|---|
| Godot | 4.8-stable (`4.8.stable.official.6b1d9928d`) | `ci/fetch_godot.sh`: release URL + SHA-512 of the editor and of the export templates, copied from the release's `SHA512-SUMS.txt` |
| Language | GDScript only; no add-ons, no GDExtension | — |
| Java for the bundled backend | Temurin 21 (`actions/setup-java`), jlinked to six modules | `standalone/make_bundle.sh` |
| Backend | the repository's own `:server:installDist`, unchanged | — |

## Layout

| Path | What |
|---|---|
| `godot/` | the client project: `src/` (world source, world view, camera, entities, bridge, bench, backend process, notifier), `shaders/`, `tests/`, `tools/`, `assets/` |
| `bridge/xr_bridge.py` | the automation bridge's client: JSON lines over TCP on 127.0.0.1 |
| `scenario/run_scenario.py` | the scripted scenario: 14 frames in four bands, 24 checks |
| `scenario/measure.py` | start time and memory, measured from outside the process |
| `fixtures/world-175k/` | a recorded 500×350 world (chunks + `/world/meta`), so CI needs no server |
| `stack/` | the local stack: `deploy/docker-compose.yml` unchanged + an override, project `er-spike`, ports 28100–28102 |
| `standalone/` | the backend bundle (jlinked runtime + server jars + stdin-lifeline launcher) and its check |
| `notify/` | OS-notification checks per operating system |
| `ci/` | pinned Godot download, frame comparison, copying CI results into the branch |
| `frames/` | the frames: local and from CI, with `result.json` (checks, hashes) per set |
| `results/` | measurements: `local-macos/` (bench, start time, memory, frame comparison) and `ci/` (per runner: scenario, bench, notifications, backend probe, standalone check) |

## Running it

```sh
spike/stack/stack.sh up            # db + 1200×840 world on :28100 + 500×350 world on :28102
python3 spike/stack/play.py http://127.0.0.1:28102 12     # queue orders so the world is not uniform

godot --path spike/godot -- --server=http://127.0.0.1:28102          # look at it (georg / seedpw-1)
godot --path spike/godot -- --world-cache=$PWD/spike/fixtures/world-175k   # the same, no server

godot --headless --path spike/godot -s res://tests/run_tests.gd      # criterion 4
python3 spike/scenario/run_scenario.py --out /tmp/frames --world spike/fixtures/world-175k \
    -- godot --path spike/godot                                       # criteria 2, 3, 5, 6, 8
godot --path spike/godot -- --world-cache=$PWD/spike/fixtures/world-175k \
    --bench=/tmp/bench.json                                           # criterion 1 / section 6

spike/stack/stack.sh down          # removes only the er-spike project and its volume
```

The benchmark on another machine, from an exported build (the CI artifacts `build-linux`,
`build-windows`, `build-macos`) and this folder's recorded world; it writes one JSON file with
frames per second per band and the worst frame near each band threshold:

```sh
./xr-spike.x86_64 -- --world-cache=/path/to/spike/fixtures/world-175k \
    --size=1920x1080 --fixed-viewport --bench=/tmp/bench.json --bench-seconds=16
```

(`xr-spike.exe` on Windows; on macOS the binary inside `Extra Reality client spike.app/Contents/MacOS/`.
Add `--rendering-driver opengl3` before the `--` for the Compatibility renderer.)

Mouse: wheel zooms at the cursor, right or middle drag pans, left click selects a figure, an
army or a hex. The automation bridge opens with `--bridge-port=<n>`; `python3
spike/bridge/xr_bridge.py <n> state` talks to it.

## Art (D4) — every file, its source and its licence

All art in the scene is CC0 1.0 (public domain dedication). Nothing here is CC BY, NC or ND.
The licence texts as shipped in the packs are next to the files (`LICENSE.txt`).

| File in `godot/assets/` | What | Pack and author | Source (commit) | Licence |
|---|---|---|---|---|
| `kaykit_adventurers/Knight.glb` | infantry figure, rigged, 76 animations | KayKit Character Pack: Adventurers 1.0, Kay Lousberg | github.com/KayKit-Game-Assets/KayKit-Character-Pack-Adventures-1.0 (`672074b`) | CC0 1.0 |
| `kaykit_adventurers/Mage.glb` | second figure type (stand-in for cavalry: no CC0 mounted figure was found) | same | same | CC0 1.0 |
| `kaykit_hexagon/tree_single_A.gltf` + `.bin` | tree | KayKit Medieval Hexagon Pack 1.0, Kay Lousberg | github.com/KayKit-Game-Assets/KayKit-Medieval-Hexagon-Pack-1.0 (`84fa4e9`) | CC0 1.0 |
| `kaykit_hexagon/building_castle_blue.gltf` + `.bin` | capital | same | same | CC0 1.0 |
| `kaykit_hexagon/building_tower_A_blue.gltf` + `.bin` | garrison and city | same | same | CC0 1.0 |
| `kaykit_hexagon/hexagons_medieval.png` | the pack's shared colour atlas | same | same | CC0 1.0 |
| `quaternius_rpg/Warrior.fbx` + `Warrior_Texture.png`, `Warrior_Sword_Texture.png` | infantry figure of the second kit (`--figure-kit=quaternius`), rigged, animated | RPG Characters (Nov 2020), Quaternius | opengameart.org/content/lowpoly-rpg-characters (`rpg_characters_-_nov_2020.zip`, SHA-256 `5399e0cf…a15fd7`) | CC0 1.0 |
| `quaternius_rpg/Ranger.fbx` + `Ranger_Texture.png`, `Ranger_Bow_Texture.png` | second figure type of the second kit (stand-in for cavalry) | same | same | CC0 1.0 |

`Knight_knight_texture.png` and `Mage_mage_texture.png` are the textures Godot extracted from
the two `.glb` files on import; they are part of those files. SHA-256 sums of the files as
downloaded are in the decision memo.

The second kit was added after the memo, to compare figures before a kit is settled on
(`frames/local-macos-metal-quaternius/`, and `frames/compare-figure-kits/` with the first kit on
the left and the second on the right). Its licence file is `quaternius_rpg/LICENSE.txt`; the page
it was downloaded from states CC0 too. SHA-256 of its files as taken from the archive:

| File | SHA-256 |
|---|---|
| `Warrior.fbx` | `5840e821aba0f4cfbc7316db456dd28042d35fcd1173f8809e22d25d040b265f` |
| `Ranger.fbx` | `f1547ebf853bd2f7849642d7a5d98b7dfa0619bba7a2aa37d43dcaedc49eb6d2` |
| `Warrior_Texture.png` | `5d016c19db78e8b6077eead3e1086a3bb3453cfaa8adb5e583b08dc39869ff17` |
| `Ranger_Texture.png` | `21679f0faf9c5243a58fdc952a5427e2bbb0ea29a00b117308e6fb5fd6d94588` |
| `Warrior_Sword_Texture.png` | `ae902ecaba0eb6d15d47ef428e81d63f9ca2d8a266aad7dae393a8363ea9344a` |
| `Ranger_Bow_Texture.png` | `36f9ff48610b97c0f599c133d95de62c6678b29c4ec1a54e03c1aee838b9ba3d` |

What it took to bring in: Godot imports the FBX files as they are, animations included, but the
materials arrive without their textures, so the client binds them by material name; the idle
animation has another name; and the armature carries a scale of 100, which the posed meshes for
L2 have to take into account. All of that is per-kit data in `godot/src/entities.gd` (`KITS`).

Terrain, borders, rivers, banners, tokens and the relief are drawn by the spike's own shader and
code; the relief is a stand-in derived from the terrain class, as the plan allows for Phase 1.
