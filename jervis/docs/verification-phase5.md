# Phase 5 verification record

- **Date:** 2026-12-15
- **Phase:** 5 (save, load, autosave, GLB and PNG export)
- **Verdict:** passed. A Möbius band saved from the packaged desktop app
  reopens with identical geometry, appearance and transform; a second OBJ export
  is byte-for-byte identical to the first. Autosave survives a process kill and
  is offered for recovery; saving clears it. GLB, PNG, OBJ, STL and SVG export
  paths are exercised, including the STL refusal for an open surface and a
  transparent PNG with an alpha-zero background.

## Environment

| Component | Version |
| --- | --- |
| Windows | 11 (x64) |
| Node.js | 26.13.1 |
| pnpm | 12.29.0 |
| Go | 1.27.4 windows/amd64 |
| Rust | 1.100.1, stable-x86_64-pc-windows-msvc |
| Tauri | 2.13.0 (wry 0.58, WebView2) |
| Three.js | 0.187.0 |
| Zod | 4.6.7 (generated validators) |
| Immer | 11.2.14 (patches) |
| Vitest | 3.2.7 |
| Vite | 6.4.6 |

## 1. Roadmap acceptance

`pnpm test:phase5` runs the project envelope, pure exporters and project-store
suites, then the Go storage and IPC tests:

```
Test Files  3 passed (3)
     Tests  20 passed (20)
ok  github.com/jervis/jervis/core/internal/storage
ok  github.com/jervis/jervis/core/internal/ipc
```

| Suite | Checks |
| --- | --- |
| `project.test.ts` | Envelope/scene round trip, separate validation, newer-version refusal, non-project rejection, project-directory confinement |
| `exporters.test.ts` | OBJ groups and transformed vertices, closed-cube binary STL, Möbius and empty-scene STL refusal, SVG projection, baked-mesh round trip, empty SVG |
| `useProjectStore.test.ts` | Save and id reuse, open replaces the scene, debounced autosave, an edit-during-save race, export-failure isolation, corrupt-save error, new project, Möbius save/reopen identity |
| Go storage | Save/open byte identity, pretty-printed on-disk JSON, `.bak` backup, invalid project rejection, unsafe id confinement, autosave recovery, export filename sanitising, settings |
| Go IPC | `project.save/open/list` round trip, `export.write` validation and bytes |

The full suite is green:

```
pnpm test      Test Files 12 passed, Tests 124 passed; Go ipc + storage ok
pnpm typecheck exit 0 (9 packages)
```

Regression gates:

```
pnpm test:phase1  Phase 1 acceptance PASSED
pnpm test:phase2  scene/history suites passed
pnpm test:phase3  geometry/rendering suites passed
pnpm test:phase4  grammar, engine, interaction and panel suites passed
```

## 2. Project file and storage

The packaged app was launched against an empty temporary data directory:

```
JERVIS_DATA_DIR=%TEMP%\phase5-final2-data
%TEMP%\phase5-final2-data\
  db\jervis.sqlite
  projects\project-29abc582-...\project.jervis
  projects\project-29abc582-...\project.jervis.bak
  exports\
```

The first saved project was 1,454 bytes of two-space pretty-printed JSON:

```json
{
  "appVersion": "0.1.0",
  "camera": {
    "position": [
      110.25905003954564,
      79.01419106514737,
      101.30024495531714
    ],
    "target": [
      8.958805084228516,
      0,
      0
    ]
  },
  "id": "project-29abc582-7f17-4d7c-ac3d-8d4b49bb1521",
  "name": "Möbius study",
  "savedAt": "2026-12-15T09:35:43.753Z",
  "scene": {
    "createdAt": "2026-12-15T09:35:40.005Z",
    "id": "scene-9015672a-d6bd-4201-a3d8-e09526d02305",
    "name": "Möbius study",
    "objects": [
      {
        "appearance": {
          "opacity": 0.5,
          "showDiagonals": false,
          "showEdges": true,
          "showVertices": true,
          "wireframe": false
        },
        "createdAt": "2026-12-15T09:35:41.127Z",
        "id": "obj-091a675e-0055-496e-b01b-89ee1bb399ab",
        "name": "Möbius band",
        "params": {
          "radius": {
            "unit": "mm",
            "value": 20
          },
          "width": {
            "unit": "mm",
            "value": 40
          }
        },
        "transform": {
          "position": [
            0,
            0,
            0
          ],
          "rotation": [
            0,
            30,
            0
          ],
          "scale": [
            1,
            1,
            1
          ]
        },
        "type": "mobius"
      }
    ],
    "schemaVersion": 1,
    "unit": "mm",
    "updatedAt": "2026-12-15T09:35:43.236Z"
  },
  "schemaVersion": 1
}
```

Later saves produced 1,472-byte files and kept the previous saved version as
`project.jervis.bak`. The core re-indents the validated project at the write
boundary, so files stay readable and diffable even though the IPC payload is
compact. The SQLite index listed the project by name and timestamp; the project
file remained the source of truth. Saves are written to a temp file and renamed
atomically. The core rejects unsafe ids such as `../x` and validates the envelope
and scene separately before writing.

## 3. Packaged walkthrough

`pnpm tauri:build` rebuilt the sidecar, the release binary and the MSI from the
final sources:

```
Built application at: apps\desktop\src-tauri\target\release\jervis.exe
  (3,682,816 bytes)
Finished 1 bundle at:
  ...\bundle\msi\Jervis_0.1.0_x64_en-US.msi (11,730,944 bytes)
```

The native window was driven over CDP against `http://tauri.localhost/`:

| Step | Observed |
| --- | --- |
| launch | `Title: Jervis`, `Ready`, core `v0.1.0`, `OBJECTS 0`, `HISTORY 0 / 0`, `SAVE Unsaved` |
| `create a Möbius band` | one object, framed; `HISTORY 1 / 0` |
| `rotate the Möbius band 30 degrees around the y axis` | rotation Y = 30; `HISTORY 2 / 0` |
| `make it transparent` | `50% opaque`; `HISTORY 3 / 0` |
| `show vertices` | vertex handles; `HISTORY 4 / 0` |
| rename to `Möbius study`, **Save** | `SAVE Saved`; project folder and index row appear |
| **New** | empty scene; `OBJECTS 0`; project id cleared |
| click `Möbius study` in Recent projects | one object returns; `SAVE Saved`; `HISTORY 0 / 0` |
| export OBJ again | byte-identical to the first OBJ |

Reopening restored the object id, type, name, width 40 mm, radius 20 mm, 50 %
opacity, visible vertices/edges, rotation `[0, 30, 0]`, and the camera pose.
The scene name and project name both read `Möbius study`. History intentionally
resets on open; new edits are undoable from that point.

Screenshots (`phase5-created`, `-saved`, `-exported`, `-reopened`, `-final`)
were captured and inspected. The project panel shows the save state, name,
saved/autosave times, the recent-project row, the export buttons, the resolution
selector and the last export path.

## 4. Export checks

| Format | Result |
| --- | --- |
| OBJ | 39,708 bytes; one group per object with transformed vertices; first and reopened exports identical |
| GLB | 40,508 bytes; binary header starts `glTF`; surfaces only, helpers excluded |
| PNG | 368,082 bytes at 1920 × 1080; RGBA colour type 6; rendered scene visible |
| SVG | 10,960 bytes; feature edges projected with a viewBox |
| STL | refused for the open Möbius band with "STL needs a closed solid…"; refused for an empty scene (after **New**) with "The scene is empty; add a solid first."; no `.stl` file written in either case |

The transparent PNG option was verified separately: a 1920 × 1080 capture
(379,368 bytes) had alpha 0 in the background and opaque rendered geometry —
2,023 of 20,736 sampled pixels had alpha > 0 and 18,713 had alpha 0 — and its
opaque companion (373,772 bytes) had all 20,736 sampled pixels alpha > 0, so it
can be composited over another background. PNG capture now uses a synchronous
canvas snapshot; the earlier `toBlob` path could read a cleared WebGL buffer
when the window was occluded and produce an empty image. A closed cube is
covered by the STL unit test with the expected triangle count, and the
empty-scene refusal has its own unit test. The STL refusal screenshots show the
error above a project that is still `SAVE Saved`, because an export failure does
not mark the saved project as failed.

## 5. Autosave and crash recovery

With the project saved, a further command
(`rotate the Möbius band 20 degrees around the y axis`) changed rotation from 30°
to 50°. After the 2.5 s debounce the core wrote
`projects/<id>/autosave/autosave.jervis` (pretty JSON, about 1.5 KB) containing
rotation 50°.

The packaged app was then killed (both `jervis.exe` and `jervis-core.exe`) and
relaunched against the same data directory. The project panel showed
**Recovered autosave found** with the project name and timestamp. **Restore**
loaded the 50° scene, marked it **Unsaved changes**, and **Save** wrote the real
project file and removed the autosave copy. **Discard** uses the same explicit
path through `project.discardRecovery`; the UI keeps the two choices separate so
startup never silently replaces work.

The autosave write is atomic (temp file + rename), and a successful save clears
the recovery copy. Recovery is offered only when the autosave is newer than the
saved project.

## 6. Invariants exercised

| Invariant | How phase 5 respects it | Evidence |
| --- | --- | --- |
| 1. AI never mutates the scene | persistence and export read the document; AI remains offline | `AI Offline`; project store calls only core file methods |
| 2. One scene store | open replaces `useSceneStore`; the project store holds metadata only | `useProjectStore.open`; `SceneStore.load` |
| 3. Every change is a command and undoable | loading resets history; edits after load still go through the engine | `HISTORY 0 / 0` after open; new command adds one entry |
| 4. Renderer is a pure view | GLB/PNG are produced from the view; the view never imports the store or writes files | `SceneView.exportGLB/exportPNG`; viewport bridge |
| 5. Validate at every trust boundary | frontend encodes with Zod, Go re-validates project and scene, export names are sanitised | `decodeProject`, `ValidateProject`, storage tests |
| 6. Offline-first | save/open/autosave/export are local; no network request in the walkthrough | loopback core; `AI Offline` |
| 7. Versioned artifacts | project and scene carry `schemaVersion`; newer versions are refused with a clear message | `project.schema.json`; `ProjectVersionError` |
| Units | scene parameters in mm, camera in mm, PNG in pixels | file contents; panel labels |
| Atomicity | temp file + rename, `.bak` of the previous save, autosave separate from the saved file | Go storage tests; packaged save |

## 7. Residual risks and limits

- **Autosave starts after the first save.** A never-saved scene has no project
  id yet, so a crash before the first Save loses it. Creating an id at startup
  is the next reliability improvement.
- **Newer project versions are refused, not opened read-only.** There is no
  schema 2 yet, so a read-only viewer would have to render an unvalidated future
  scene. The error is explicit and the file is never overwritten.
- **No thumbnail generation.** The index and panel use name and timestamp; the
  `thumbnail.png` slot remains for a later phase.
- **Camera-only changes are not dirty.** The current pose is stored with the next
  save or autosave, not on every orbit.
- **GLB contains surfaces, not helpers.** Grid, axes and selection outlines are
  intentionally excluded, so the exported model differs from the viewport
  chrome.
- **STL requires a closed solid.** A Möbius band or other open surface must be
  thickened first, and an empty scene is refused as well; the exporter explains
  this instead of writing broken or empty data.
- **PNG capture is synchronous and CPU-bound.** 4K export blocks briefly while
  the data URL is encoded; it is acceptable at this scale and is a phase 10
  optimisation candidate.
- **No export progress or cancel UI.** Exports are short; a large scene would
  benefit from a job indicator.
- **Autosave is scene-level.** Selection and camera are saved with the project
  but do not trigger autosave by themselves.

## 8. How to reproduce

```powershell
pnpm install
pnpm test:phase5   # project, exporters, project store, Go storage/IPC
pnpm test          # all Vitest + Go tests
pnpm typecheck     # every workspace package
pnpm test:phase1   # IPC regression
pnpm test:phase2   # scene/history regression
pnpm test:phase3   # geometry/rendering regression
pnpm test:phase4   # grammar/interaction regression
pnpm tauri:build   # sidecar, release binary and MSI
```

For the packaged walkthrough, launch the release binary with a temporary data
directory and WebView2 remote debugging:

```powershell
$env:JERVIS_DATA_DIR="$env:TEMP\phase5-data"
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS="--remote-debugging-port=9333"
& apps\desktop\src-tauri\target\release\jervis.exe
```

Then drive `http://127.0.0.1:9333` with the CDP scripts used for this record:
create the band, save, export every format, change it, kill and relaunch, restore
the autosave, reopen from Recent projects, and compare OBJ exports byte for
byte.
