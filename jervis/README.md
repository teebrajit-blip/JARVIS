# JERVIS

*Just an Extremely Responsive Virtual Intelligent System.*

A local-first desktop creation workspace driven by voice, gestures and typed
commands. This repository implements the v1.1 architecture: a thin Tauri (Rust)
shell, a React/TypeScript frontend, and a Go core sidecar.

> **Phase 7 status.** All ten first-milestone steps now work: launch, create a
> Möbius band by command, rotate it, change transparency, show vertices and
> edges, edit it in the properties panel, save and reopen it identically, export
> GLB/PNG/OBJ/STL/SVG, enable gesture control, manipulate a vertex with a
> pinching hand, and ask for any of it by voice. Say “Hey Jervis, create a
> Möbius band”, then “save this creation”; the Go core owns the microphone,
> wake word, local speech recognition and spoken replies, and the same command
> engine handles voice and typing. Voice models are optional, so text input and
> deterministic fixture verification work without a microphone, model file or
> network.

---

## Prerequisites

| Tool | Needed for | Notes |
| --- | --- | --- |
| Node.js ≥ 22 and pnpm | frontend, tools | `corepack enable` or `npm i -g pnpm` |
| Go ≥ 1.23 | core service | uses `go -C` and `embed` |
| Rust (stable) + MSVC build tools | Tauri shell | install Rust and “Desktop development with C++”; WebView2 ships with Windows 11 |
| WebView2 | Tauri runtime | preinstalled on current Windows |

The browser dev harness (`pnpm dev`) needs only Node and Go. Rust is required
only for the packaged desktop window.

## Quick start (browser harness)

```powershell
pnpm install
pnpm dev
```

`pnpm dev` builds the Go core, starts it on `127.0.0.1:7900` with a dev token,
parses its ready line, then starts Vite with the endpoint injected. Open
<http://127.0.0.1:1420>, press **Send ping**, and check that the round trip,
latency and echo are shown.

The same page carries the scene command bar and the 3D viewport. Try:

```
create a cube
create a cube of side 5 cm
create a Möbius band
rotate it 30 degrees around y
scale it 2x
move it right 5 cm
reset rotation
make it transparent
show vertices
show diagonals on the cube
delete the sphere
undo
redo
```

Drag in the viewport to orbit, scroll to zoom, and click a surface to select
it. Drag a **selected** surface to rotate that object; the camera stays still
until you drag empty space. Select an object to open its properties panel:
parameters in millimetres, position, rotation, scale, opacity, wireframe and
the overlays that type defines. Every panel edit is a command and is undoable.
**Frame all** and **Reset view** are above the canvas.

The **Project** panel saves the scene as a local project, lists recent projects,
restores a crash autosave, and exports GLB, PNG, OBJ, STL or SVG. **Ctrl + S**
saves from anywhere outside a text field. A Möbius band is an open surface, so
STL export explains that it must be thickened first instead of writing invalid
geometry.

Use **Ctrl + Z** / **Ctrl + Shift + Z** outside a text field, or the undo/redo
buttons.

For voice, press **Ctrl + Alt + J** (or use the tray's **Ask Jervis**) to raise
the compact assistant overlay and speak, or type into it. With the optional Vosk
model installed, say “Hey Jervis” from the main window; the overlay opens,
listens for one command and returns to idle. Voice and typed input share the
same local grammar, so “create a Möbius band” and “save this creation” behave
identically.

Run the automated acceptance suites:

```powershell
pnpm test:phase1   # real Go core: 401/403 rejection, status event, ping, error codes
pnpm test:phase2   # typed create → undo → redo, schema-valid at every step
pnpm test:phase3   # generators, topology, diagonals and Three.js material mapping
pnpm test:phase4   # grammar transforms, coercion, leases, coalescing and panel dispatch
pnpm test:phase5   # project envelope, exporters, save/open/autosave and Go storage/IPC
pnpm test:phase6   # gesture FSM, vertex picking, lease/session wiring and camera lifecycle
pnpm test:phase7   # assistant FSM/intents, voice UI routing and Go settings/voice/IPC
pnpm test:phase7:acceptance  # real core with deterministic voice fixture, end to end
pnpm test          # all Vitest tests + Go unit tests
pnpm typecheck     # strict TypeScript across every workspace package
```

## Full desktop app (Tauri)

```powershell
pnpm tauri:dev
```

This builds the sidecar into `apps/desktop/src-tauri/binaries/`, launches Vite,
then the Rust shell. The shell starts `jervis-core`, reads its ready line and
exposes `ipc_endpoint` to the frontend. The global hotkey is **Ctrl + Alt + J**
(deliberately not Ctrl + Space).

The window is a normal window; closing it hides Jervis to the tray instead of
quitting. The tray menu has **Open Jervis** and **Quit**. Autostart is registered
in release builds only, and the `--hidden` argument starts the app in the tray.

The Rust shell supervises the core: it restarts it with backoff if it exits, and
holds a pipe on the core's stdin so a crashed shell can never leave an orphaned
listener on the loopback interface.

### Release build

```powershell
pnpm tauri:build
```

Produces the MSI installer under
`apps/desktop/src-tauri/target/release/bundle/msi/` with `jervis-core` bundled
as a sidecar. Expect the first build to take several minutes while Cargo
compiles the Tauri dependency tree.

The bundle targets are `["msi"]` because Windows Defender currently flags
Tauri's `nsis_tauri_utils.zip` as `Trojan:Win32/Suschil!rfn` (a known false
positive on the NSIS plug-in). Add `"nsis"` to `bundle.targets` on machines
where that download is allowed. WiX and NSIS are cached under
`%LOCALAPPDATA%\tauri\`; if the bundler's download times out, download and
extract the archives there manually.

## Repository layout

```
jervis/
├── apps/desktop/
│   ├── src-tauri/        thin Rust shell: window, tray, hotkey, autostart, sidecar supervisor
│   └── src/              React app, status bar, IPC client, scene store, viewport
├── packages/
│   ├── schemas/          JSON Schemas (source of truth) + generated TS/Zod
│   ├── geometry/         object registry (phase 2) + generators (phase 3)
│   ├── scene/            scene document + Immer history (phase 2)
│   ├── commands/         grammar, validation, Action Engine (phase 2/4)
│   ├── interaction/      input normalisation + leases (phase 4/6)
│   ├── vision/           MediaPipe wrapper (phase 6)
│   ├── renderer/         Three.js view (phase 3)
│   └── assistant/        assistant state machine (phase 7)
├── core/                 Go sidecar
│   ├── cmd/jervis-core/
│   └── internal/         ipc, schema, logging, ai, voice, storage, secrets, settings
├── models/               bundled/downloaded model files (git-ignored)
├── tools/                codegen, dev harness, sidecar build, acceptance test
└── docs/                 architecture v1.1 + ADRs
```

## Scripts

| Script | What it does |
| --- | --- |
| `pnpm dev` | Core + Vite browser harness |
| `pnpm tauri:dev` | Build sidecar + run the desktop app |
| `pnpm tauri:build` | Build sidecar + release installer (MSI) |
| `pnpm codegen` | Regenerate TS/Zod/Go types and embedded schema copies |
| `pnpm test:phase1` | End-to-end IPC acceptance against the real core |
| `pnpm test:phase2` | Headless scene/command acceptance: create → undo → redo |
| `pnpm test:phase3` | Geometry generators, topology/diagonals and renderer build tests |
| `pnpm test:phase4` | Grammar transforms, leases, drag coalescing and properties-panel dispatch |
| `pnpm test:phase5` | Project files, autosave/recovery, exporters and storage IPC |
| `pnpm test:phase6` | Gesture FSM, vertex editing, session leases and camera lifecycle |
| `pnpm test:phase7` | Assistant FSM/intents, voice UI routing and Go settings/voice/IPC |
| `pnpm test:phase7:acceptance` | Real core with a deterministic voice fixture, wake → transcript → speak → persistence |
| `pnpm test:phase7:packaged` | Release app with the voice fixture: wake → create Möbius → save → overlay → no orphaned core |
| `pnpm models` | Download the optional MediaPipe Hand Landmarker model |
| `pnpm models:voice` | Download the optional Vosk model and native runtime for live voice |
| `pnpm test` | All Vitest tests + Go tests |
| `pnpm typecheck` | `tsc --noEmit` for every package and the app |
| `pnpm build` | Type-check and bundle the frontend (`apps/desktop/dist`) |
| `pnpm build:core` | Build `core/bin/jervis-core.exe` |
| `pnpm sidecar` | Build and copy the sidecar where Tauri expects it |

## IPC protocol (phase 1)

- **Transport:** WebSocket on `127.0.0.1`, random port, `/ws`.
- **Auth:** per-launch random token (`?token=` or `Authorization: Bearer`).
- **Origin:** only the Tauri origins (and Vite dev origins with `-dev`).
- **Requests:** `{ "id": string, "method": string, "params"?: object }`.
- **Responses:** `{ "id": string, "result"?: any, "error"?: { code, message, data? } }`.
- **Events:** `{ "event": string, "data"?: any }`; the core sends
  `event:status` right after a connection opens.
- **Methods:** `ping` → `{ pong: true, time: RFC3339, echo? }`.
- **Validation:** JSON Schema in Go, generated Zod in the frontend.
- **Ready line:** the core prints one JSON object on stdout; the Rust
  supervisor consumes it. See `docs/adr/0001-phase-1-ipc.md`.

## Scene and commands (phase 2)

- **One store.** `packages/scene` owns the `SceneDocument`; nothing else keeps
  a copy. UI code calls `SceneStore.commit(recipe, meta)` and never mutates a
  document directly.
- **Every change is undoable.** Each commit records Immer forward/inverse
  patches in a `HistoryEntry`. Undo and redo replay those patches; a loop of
  change → undo → redo returns the exact same document.
- **One envelope, one history entry.** `packages/commands` applies all actions
  in a `CommandEnvelope` inside one transaction. `UNDO`/`REDO` are history
  operations; `CLARIFY` asks a question without touching the scene.
- **Offline grammar first.** `parseLocalCommand` handles create, size,
  appearance, transform (rotate, scale, move, reset), delete, undo and redo
  deterministically. Unmatched text returns `null` and is logged locally; the
  Gemini fallback arrives in phase 8.
- **Units at the boundary.** Commands accept `mm`, `cm`, `m` or `in`; the
  engine converts every parameter to millimetres, and the document stores
  `{ value, unit: "mm" }`.
- **Validated both ways.** The envelope is Zod-validated in `applyCommand`,
  and every resulting document is parsed against the generated scene schema
  before it is published to the UI.
- **Selection is not in history.** Selection lives beside the document and is
  pruned when objects disappear. `$selected`, `$last`, `$all`, ids and names
  are resolved by the engine; names fold case and accents.
- **The registry is the vocabulary.** `packages/geometry/src/registry.ts`
  defines object types, defaults, ranges, synonyms and capabilities for the
  grammar, the properties panel and (later) the AI prompt. Phase 3 adds
  shading, internal tessellation and a pure generator to every entry.

## Geometry and rendering (phase 3)

- **Meshes are derived, never stored.** `objectMesh({ type, params })` turns
  the stored millimetre parameters into an `IndexedMesh`. The document keeps
  parameters, not vertex arrays, so history stays small and serialisable.
- **Topology is explicit.** A mesh carries `positions`, `indices`, the original
  `polyFaces`, optional `quads`, unique `edges` and `featureEdges` (true rims,
  not triangle seams). Diagonals are computed from that topology: face
  diagonals for polygons, body diagonals for the cube, one diagonal per quad
  cell for the torus and Möbius band, and none for the sphere, cylinder and
  cone.
- **The Möbius seam is stitched.** The final column connects to the first with
  reversed width rows, matching the half twist. The band is double-sided and
  flat-shaded, so there is no gap, no doubled seam vertex and no culling holes
  on either face. Its two rims join into one closed boundary loop.
- **Seven generators.** Cube, sphere, cylinder, cone, torus, pentagon and
  Möbius band. Geometry imports no React, Three.js or DOM, so it can run in a
  Web Worker and in Node tests.
- **The renderer only reads.** `createSceneView({ canvas })` owns the WebGL
  renderer, camera, orbit controls, grid, lights and object groups. React
  forwards document snapshots and routes clicks back through the scene store;
  the renderer has no store reference and never mutates the document.
- **Transparency has an order.** `opacity < 1` switches to a double-sided
  material with `depthWrite: false`; translucent objects are sorted
  back-to-front every frame. Opaque orientable surfaces use back-face culling.
- **Overlays stay readable.** Feature edges and diagonals are fat lines;
  vertices are one instanced mesh per object. Overlays draw after surfaces with
  depth testing off, so handles and body diagonals remain visible through a
  translucent surface.

## Interaction and properties (phase 4)

- **Offline transforms.** `TRANSFORM` carries absolute `transform` components
  (position in mm, rotation in degrees, scale) and relative `translate`,
  `rotate` and `scaleBy`. Rotations wrap into `(-180, 180]`; finite values and
  positive scale are enforced at the engine boundary.
- **One drag, one undo.** Commands with a `sessionId` are committed with
  coalescing. Every pointer move is a small `TRANSFORM`, but undo rewinds the
  whole drag in one step. Sliders use the same mechanism on focus/blur.
- **Direct manipulation.** Dragging a selected surface rotates it (horizontal
  yaw, vertical pitch); dragging empty space orbits with OrbitControls.
  A capture-phase handler takes an object lease before the camera sees the
  press. Clicks stay clicks (≤5 px) and route through `SceneStore.select`.
- **Input normalisation.** `@jervis/interaction` defines one `InputEvent` for
  mouse, touch and touchpad and a `LeaseManager` with direct-manipulation >
  gesture > voice priority and a 300 ms expiry. It imports neither React nor
  Three.js, so phase 6 can feed gestures through the same path.
- **Properties panel.** Shows only what the selected type defines: registry
  parameters in millimetres, position, rotation, scale, opacity, wireframe,
  vertices and edges; diagonals appear only for types that have them. Numeric
  fields commit on blur or Enter, so a typed value is one history entry.
  Empty and multi-selection states explain what to do next.
- **Still selection-neutral.** Selection is not in the document and never
  enters history. The panel and viewport read the selection; only commands
  change the scene.

## Persistence and export (phase 5)

- **Versioned project files.** `projects/<id>/project.jervis` stores an envelope
  (`schemaVersion`, id, name, app version, save time, optional camera pose) and
  the complete `SceneDocument` as pretty, diff-able JSON. Envelope and scene
  validate separately, so the scene can version independently. Newer envelope
  versions are refused with a clear error and never overwritten.
- **Atomic and backed up.** Saves write a temp file, rename it into place, and
  keep the previous version as `project.jervis.bak`. The SQLite index lists
  projects by name and timestamp; the JSON file remains the source of truth.
- **Autosave and recovery.** A 2.5 s debounce after a scene revision writes
  `autosave/autosave.jervis`. On startup, newer autosaves appear as an explicit
  **Restore** or **Discard** choice. Restored work is dirty until saved, and a
  real save removes the recovery copy.
- **One store on open.** Opening a project replaces the scene store document and
  resets history; the saved camera is applied through a viewport bridge. The
  project store holds metadata only and never mutates the document.
- **Five exports.** GLB (Three.js `GLTFExporter`, surfaces only) and PNG (chosen
  resolution, optional transparent background) come from the renderer. OBJ,
  binary STL and SVG are pure functions in `@jervis/geometry`. STL rejects open
  surfaces such as a Möbius band and refuses an empty scene rather than writing
  a header-only file. Files land under `exports/` with sanitised, timestamped
  names.

## Gesture control and vertex editing (phase 6)

- **Enable, arm, act.** Turn on **Gesture control** in the viewport header. An
  open palm held for 400 ms arms the system; a pinch then grabs the nearest
  vertex within 28 px or the object under the pinch. Move the pinch to drag the
  vertex on a camera-facing plane, or move an armed open palm to orbit. A fist,
  a released pinch or 300 ms without a hand releases the lease and returns to
  idle. Pinch hysteresis (close below 0.25, open above 0.35 of palm size) and a
  dead zone keep jitter from triggering commands.
- **Landmarks only leave the worker.** MediaPipe Hand Landmarker runs in a
  dedicated worker with the GPU delegate and a CPU fallback. Camera frames are
  transferred as `ImageBitmap`s, consumed and closed in the worker; only 21
  landmark coordinates return. One Euro smoothing runs on the landmarks, not on
  the scene.
- **One input path.** Gesture grabs request `vertex:<object>:<index>`,
  `object:<object>` or `camera` leases from the same `LeaseManager` as mouse and
  touch. Direct manipulation always outranks gestures, and a continuous drag is
  coalesced into one undo entry.
- **Editing bakes once, undoably.** The first real vertex move converts a
  parametric object into a free `BakedMesh` and shows the notice that parameters
  no longer apply; undo restores the parametric object. Pinch jitter below the
  dead zone never dispatches, so it cannot bake or dirty the document.
- **Offline simulation.** The trace selector and **Simulate hand** replay
  recorded poses through the same FSM, leases and Action Engine, with no camera
  or model. The packaged verification uses this path to prove vertex
  manipulation without false triggers.
- **Camera lifecycle.** The camera starts only when gesture control is enabled
  and the window is visible. Disabling, hiding the window, a fatal worker error
  or switching to simulation stops every track and terminates the worker. The
  camera indicator is shown only while a real stream is live.
- **Local assets.** `pnpm models` downloads the optional Hand Landmarker model
  to `models/hand_landmarker.task`; the build copies it and the MediaPipe WASM
  runtime into `apps/desktop/public/mediapipe/`. Both are git-ignored. Without
  the model, camera mode reports a clear error and simulation still works.

## Voice assistant (phase 7)

- **The core owns audio.** Microphone capture, the pre-roll ring, wake matching,
  VAD, speech recognition and speech output all live in `core/internal/voice`.
  Audio samples are copied into a fixed in-memory ring and dropped; nothing is
  written to disk or uploaded. The frontend receives a final transcript over the
  existing IPC channel, never audio.
- **Wake, then listen.** While idle, only a partial-result check for the
  configured wake phrase runs. A match emits `event:wake` and a `wake` control
  line on stdout, the shell raises the overlay, and STT restarts from the
  beginning of the command so the first word is not lost. Silence after the
  listen window returns to idle without a transcript.
- **One assistant FSM.** `@jervis/assistant` defines
  `IDLE → LISTENING → PROCESSING → SPEAKING → IDLE`, with `ERROR` reachable from
  every state. The core mirrors it in `event:voice-state`; the main window and
  overlay both derive their indicator from those events. Barge-in is accepted
  only while speaking and stops the current utterance.
- **Two surfaces, one controller.** The main window owns the scene, command
  engine and save pipeline. The compact assistant overlay is a separate
  frameless, always-on-top webview that mirrors the conversation and forwards
  typed or spoken commands to the main window. It is created lazily on the first
  wake, hotkey or tray activation, and a pending activation survives the webview
  load. “Open Creation Mode” hides the overlay and raises the main window.
- **Spoken commands are still commands.** A final transcript is stripped of the
  wake phrase and passed through the same local grammar and Action Engine as
  typed input. “Save this creation”, “help” and “dismiss” are classified by
  `@jervis/assistant` first; save calls the existing project save flow, including
  atomic write, backup and autosave cleanup.
- **Local speech, graceful absence.** Windows TTS uses `System.Speech` through
  PowerShell with the text on stdin. Windows capture uses `winmm` and resamples
  to 16 kHz. `libvosk.dll` is loaded dynamically through a small `amd64`
  trampoline that grows the goroutine stack and honours the Windows x64 stack
  alignment, so a missing DLL or model leaves text commands, the overlay and
  fixture verification working while the status bar reports `Mic unavailable`
  and `Wake off`. The optional bindings were exercised locally with the Vosk
  small English model: a synthesized “hey jervis create a mobius band” decoded
  to “hey jervis create mobius band” through the grammar recognizer.
- **Settings and shell.** The assistant settings panel toggles the voice
  pipeline, wake word, spoken replies, autostart and debug transcript logging,
  and edits the wake phrase and global hotkey. The shell starts hidden in the
  tray (`--hidden` for autostart), registers the persisted hotkey from the main
  window, keeps a single instance, and restarts a crashed core with backoff.
- **Privacy.** Idle audio never leaves memory, recordings are never stored,
  transcripts are logged only when debug logging is explicitly enabled, and the
  launch token is never logged. `pnpm models:voice` fetches the optional model
  and native runtime into the git-ignored `models/` directory.

## Data and privacy

- User data lives in `%LOCALAPPDATA%\Jervis\`:
  `projects/` (versioned JSON), `exports/`, `db/jervis.sqlite`, `models/` and
  `logs/`. `JERVIS_DATA_DIR` overrides the root for tests and portable runs.
- The core writes structured JSONL logs to `%LOCALAPPDATA%\Jervis\logs\`; the
  `pnpm dev` harness redirects them to `./logs/`. Tokens are never logged.
- Camera frames, hand landmarks and idle microphone audio never leave the
  machine (sections 8 and 13.3 of the architecture).

## Documentation

- [`docs/architecture-v1.1.md`](docs/architecture-v1.1.md) — reference copy of
  the architecture.
- [`docs/adr/0001-phase-1-ipc.md`](docs/adr/0001-phase-1-ipc.md) — why the IPC
  looks the way it does.
- [`docs/adr/0002-phase-2-scene-history.md`](docs/adr/0002-phase-2-scene-history.md)
  — the scene store, command transactions and patch history.
- [`docs/adr/0003-phase-3-geometry-rendering.md`](docs/adr/0003-phase-3-geometry-rendering.md)
  — pure generators, topology, the Möbius seam and the imperative view.
- [`docs/adr/0004-phase-4-grammar-interaction-properties.md`](docs/adr/0004-phase-4-grammar-interaction-properties.md)
  — the TRANSFORM action, drag coalescing, input leases and command-backed
  property editing.
- [`docs/adr/0005-phase-5-persistence-export.md`](docs/adr/0005-phase-5-persistence-export.md)
  — project files, autosave/recovery, the SQLite index and export split.
- [`docs/adr/0006-phase-6-gesture-control.md`](docs/adr/0006-phase-6-gesture-control.md)
  — the pure vision package, landmark-only worker, leases and undoable baking.
- [`docs/adr/0007-phase-7-voice-assistant.md`](docs/adr/0007-phase-7-voice-assistant.md)
  — core-owned audio, Vosk grammar recognition, the assistant FSM and the
  controller/mirror window split.
- [`docs/verification-phase1.md`](docs/verification-phase1.md) — what was run
  to prove phase 1 works, including the native desktop shell.
- [`docs/verification-phase2.md`](docs/verification-phase2.md) — phase 2
  acceptance results and residual risks.
- [`docs/verification-phase3.md`](docs/verification-phase3.md) — phase 3
  geometry and rendering acceptance results.
- [`docs/verification-phase4.md`](docs/verification-phase4.md) — phase 4
  first-milestone steps 1–7, offline.
- [`docs/verification-phase5.md`](docs/verification-phase5.md) — phase 5
  save/reopen identity, autosave recovery and export evidence.
- [`docs/verification-phase6.md`](docs/verification-phase6.md) — phase 6
  gesture acceptance, camera lifecycle and packaged vertex-drag evidence.
- [`docs/verification-phase7.md`](docs/verification-phase7.md) — phase 7 voice
  acceptance, fixture transcripts, privacy checks and packaged overlay evidence.
- [`docs/adr/template.md`](docs/adr/template.md) — template for future
  decisions.

## Next slice: phase 8

AI fallback and free-form dictation: when the local grammar does not match, a
structured AI proposal still becomes a validated command envelope, with the
same undo, privacy and offline-first rules. [`docs/architecture-v1.1.md`](docs/architecture-v1.1.md)
is the reference for the phase boundaries.
