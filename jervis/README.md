# JERVIS

*Just an Extremely Responsive Virtual Intelligent System.*

A local-first desktop creation workspace driven by voice, gestures and typed
commands. This repository implements the v1.1 architecture: a thin Tauri (Rust)
shell, a React/TypeScript frontend, and a Go core sidecar.

> **Phase 11 status.** All earlier phases still work, with the 25-shape library
> and the optional Gemini path. Phase 11 upgrades online AI into a general
> assistant: `ai.chat` returns a short plain-text reply plus optional validated
> command envelopes, the main window and assistant overlay share one bounded
> conversation, and voice replies can open a follow-up listening window without
> asking for the wake phrase again. Local grammar still runs first and online AI
> remains off by default. Live Gemini requires a stored key, `JERVIS_GEMINI_MODEL`
> and the **Online AI assistant (Gemini)** toggle; automated suites use a real
> core with a deterministic mock provider. Live Gemini quality/quota,
> clean-machine MSI installation and physical hand/acoustic budget measurements
> remain unverified here (see the phase verification notes).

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
explain the cube
show equations for a sphere
create a triangle
create a dodecahedron
create a Klein bottle
switch to 2D
set resolution to 32
duplicate the square 5 cm right
measure the rectangle
show cross-section along x at 10 mm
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
listens for one utterance, answers aloud when local TTS is available, then keeps
listening briefly for follow-up turns without repeating “Hey Jervis”. A
follow-up timeout, **Stop**, or a wake/barge-in returns the assistant to idle
while the wake word stays armed. Voice and typed input share the same local
grammar, so “create a Möbius band” and “save this creation” behave identically.

Online AI is off by default. To try live Gemini, store a key in Windows
Credential Manager without putting it in a file, command line or shell history:

```powershell
pnpm build:cred
./core/bin/jervis-cred.exe set
# paste the Gemini API key, press Enter; it is read from stdin and never printed
```

Then enable **Online AI assistant (Gemini)** in Assistant settings. The core reads
the model from `JERVIS_GEMINI_MODEL` (or `-gemini-model`), the temperature from
`JERVIS_GEMINI_TEMPERATURE` (default `0.2`) and the optional custom endpoint from
`JERVIS_GEMINI_ENDPOINT`. Without a key, model, network or enabled toggle the
assistant reports offline/disabled and local commands keep working. With it on,
unmatched text asks Gemini for a general reply and, when the request changes the
scene, optional schema-validated commands; the main-window Assistant panel and
overlay share the conversation and suggestions, with **New chat** to clear it.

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
pnpm test:phase8   # math grammar/engine, AI routing, summaries, KaTeX and Go AI/IPC
pnpm test:phase8:acceptance  # real core + mock Gemini: opt-in, retry, breaker, audit, no key leaks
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
│   ├── geometry/         object registry + 25 shape generators, measurement/sections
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
| `pnpm test:phase8` | Math grammar/engine, AI routing, scene-summary budget, KaTeX and Go AI/IPC/schema/secrets/storage |
| `pnpm test:phase8:acceptance` | Real core + mock Gemini: credential round-trip, opt-in, structured output, retry, breaker, audit and key-leak checks |
| `pnpm test:phase9` | Geometry for all 25 shapes, measurements, sections, grammar/engine, renderer overlays, read-only store paths and Go schema/AI/IPC |
| `pnpm test:phase9:acceptance` | Offline schema-validated catalog: all 25 shapes, 2D mode, sections, resolution, duplication and measurement undo/redo |
| `pnpm test:phase10` | Malformed AI/envelope tables, history property tests, renderer sync/quality/snapshots, multi-source streams, hardening checks, latency benchmark and Go logging/IPC/AI/schema suites |
| `pnpm test:phase10:acceptance` | Real core offline: cold start, token socket rejection, authenticated ping latency and rotated JSONL logs without the launch token |
| `pnpm models` | Download the optional MediaPipe Hand Landmarker model |
| `pnpm models:voice` | Download the optional Vosk model and native runtime for live voice |
| `pnpm test` | All Vitest tests + Go tests |
| `pnpm typecheck` | `tsc --noEmit` for every package and the app |
| `pnpm build` | Type-check and bundle the frontend (`apps/desktop/dist`) |
| `pnpm build:core` | Build `core/bin/jervis-core.exe` |
| `pnpm build:cred` | Build `core/bin/jervis-cred.exe` for Credential Manager setup |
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
  appearance, transform (rotate, scale, move, reset), delete, undo, redo,
  explanations and equations deterministically. Unmatched text returns `null`
  and is logged locally; it is offered to online AI only when the user has
  enabled the Gemini fallback (phase 8).
- **Units at the boundary.** Commands accept `mm`, `cm`, `m` or `in`; the
  engine converts every parameter to millimetres, and the document stores
  `{ value, unit: "mm" }`.
- **Validated both ways.** The envelope is Zod-validated in `applyCommand`,
  and every resulting document is parsed against the generated scene schema
  before it is published to the UI.
- **Selection is not in history.** Selection lives beside the document and is
  pruned when objects disappear. `$selected`, `$last`, `$all`, ids and names
  are resolved by the engine; names fold case and accents.
- **The registry is the vocabulary.** `packages/geometry/src/registry.json`
  defines object types, defaults, ranges, synonyms, capabilities, explanations
  and equations for the grammar, the properties panel and the AI prompt. Phase
  3 adds shading, internal tessellation and a pure generator to every entry.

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

## Online AI and math explanations (phase 8)

- **Local first, online only on request.** Typed, voice and overlay commands all
  run the local grammar synchronously and deterministically first. Only an
  unmatched phrase, with **Online AI assistant (Gemini)** enabled, reaches the Go
  core: conversation text uses `ai.chat`; the command-only router still uses
  `ai.interpret`. The setting is off by default, and the core enforces it again,
  so a direct loopback client cannot bypass it.
- **General chat plus validated control.** `ai.chat` returns a plain-text
  `reply` (required by the response schema) and optional `commands`. Questions
  get a reply only; scene requests can return both. The system prompt is a
  general-assistant prompt that also carries the command JSON Schema, while the
  user turn is `{"message": ..., "conversation": ...}` data. Conversation history
  is bounded to the last 12 user/assistant turns, each at most 2000 characters;
  system status lines are never sent.
- **One validated envelope.** For both `ai.chat` commands and `ai.interpret`, the
  core asks Gemini for structured JSON using the shared command JSON Schema
  (`responseMimeType: "application/json"` plus `responseJsonSchema`). Go
  validates the output, normalizes `source` to `ai` and `rawText` to the user's
  phrase, and validates it again. The frontend re-validates the IPC result,
  reply and envelope with Zod before the Action Engine is allowed to apply it.
  Unsupported actions such as `RUN_CODE` are rejected at every layer. AI never
  mutates the scene; only the Action Engine does.
- **Prompt contract and privacy.** The system prompt contains the registry
  (types, parameter ranges, synonyms and equation labels), the command schema,
  the rules ("never output code", use `CLARIFY` when unsure) and the scene
  summary. User text is passed separately as JSON data, not interpolated into
  instructions. The summary is at most 2048 UTF-8 bytes and contains only mode,
  selected names, object count, and object names, types, up to 12 rounded key
  parameters and a baked flag — never vertices, indices, transforms or
  appearance.
- **Graceful failure.** One provider attempt has an 8-second timeout; transient
  failures get one retry after 250 ms; three consecutive failures open a 30-second
  circuit breaker. Status carries `aiEnabled` and `aiStatus`
  (`disabled | ready | offline`), and the top bar and settings panel flip to
  Offline automatically. Invalid output says "I didn't understand that."; an
  unreachable Gemini says "I couldn't reach Gemini, using offline commands." for
  commands or "I couldn't reach Gemini right now." for chat; disabled chat says
  "Online AI is off, so I can only run local commands." Raw rejected output stays
  in the local audit log; users never see stack traces.
- **Keys and audit.** The Gemini key lives only in Windows Credential Manager
  (default target `JERVIS:gemini`), read through `core/internal/secrets` and sent
  only in the `x-goog-api-key` header. `jervis-cred set` reads the key from stdin
  so it never appears in argv or shell history. Each provider call writes a
  local SQLite `ai_audit` row (message/command text, scene summary, status, raw
  output, short message); the settings panel shows it newest first. Keys never
  enter files, the database or logs.
- **Math without the network.** `EXPLAIN_OBJECT` and `SHOW_EQUATIONS` return
  text plus LaTeX and never change the scene or history. The local grammar
  recognises "explain the cube", "show equations for a sphere" and "formulas";
  built-in text and equations come from the registry. The `MathExplanation`
  panel above the viewport renders them with KaTeX 0.19.1 using `trust: false`
  and `throwOnError: false`, so model-supplied LaTeX cannot emit links or raw
  HTML and malformed formulas degrade instead of throwing. Voice replies
  summarise the equation labels.

## Shape library, 2D mode, sections and measurement (phase 9)

- **25-type catalog in one registry.** `packages/geometry/src/registry.json`
  defines 11 planar 2D shapes (`triangle`, `square`, `rectangle`, `pentagon`,
  `hexagon`, `octagon`, `circle`, `ellipse`, `star`, `parabola`, `hyperbola`)
  and 14 3D types (`cube`, `sphere`, `cylinder`, `cone`, `torus`, `mobius`,
  `tetrahedron`, `octahedron`, `icosahedron`, `dodecahedron`, `prism`,
  `pyramid`, `klein`, `helicoid`). Each entry carries parameter ranges and
  defaults, capabilities, shading, tessellation defaults, explanations,
  equations and a pure generator. The same registry reaches the grammar,
  properties panel, offline explanations and the Go Gemini prompt via
  `pnpm codegen`.
- **2D is planar and orthographic.** 2D shapes are `dimension: 2` objects in the
  XY plane at `z = 0`. `SET_VIEW_MODE` (or “switch to 2D”) is an undoable scene
  command; the viewport swaps to an orthographic camera at `z = 5000` looking
  down Z, locks orbit while keeping pan/zoom, and constrains object drags to XY
  with 10 mm grid snapping. Selecting one object shows a derived annotation
  with bounds, perimeter/area (or boundary length/volume) and a corner angle.
- **Parametric editor and duplication.** `SET_RESOLUTION` stores optional
  per-object `{ uSegments, vSegments }` (2–512 / 1–256), with grammar counts
  (“set resolution to 32”) and high/medium/low presets; sliders in the
  properties panel dispatch the same commands. Baked free meshes reject
  resolution edits until the bake is undone. `DUPLICATE_OBJECT` deep-copies
  parameters, resolution, baked mesh, appearance and rotation/scale with a
  unique name (`"<name> copy"`, `" copy 2"`, …), an optional explicit name and
  an optional offset (“duplicate the cube 5 cm right”).
- **Cross-sections are inspection overlays.** `SET_SECTION_PLANE` stores
  optional `{ enabled, axis, offset }` in millimetres (partial updates keep
  omitted fields; default `{ enabled: true, axis: "x", offset: 0 }`). Pure
  `sectionSegments` intersects the mesh with the axis-aligned plane and the
  renderer draws deduplicated segments as overlay lines, controlled from the
  viewport strip or phrases such as “show cross-section along x at 10 mm” and
  “hide the cross-section”. It does not clip, cap or alter exported geometry.
- **Measurements come from topology.** `measureMesh` derives vertex, edge,
  face, triangle and boundary counts, Euler characteristic, surface area, volume
  (`null` for open surfaces), unique edge length, boundary length and bounds.
  `MEASURE` returns a read-only explanation (no history entry, no document
  change) for phrases such as “measure the rectangle”, “what is the area of the
  rectangle”, “how many edges does the cube have” or “how big is the sphere”.
  The properties panel shows the same topology metrics with unit-aware
  formatting (mm/cm/m, mm²/cm²/m², mm³/cm³/L/m³).
- **Curves stay edge-only.** `parabola` and `hyperbola` generate sampled
  polylines clipped by their explicit positive `domain`, with empty triangle
  indices and null volume. The renderer draws them from feature edges even when
  triangle/edge overlays are off.

## Hardening and optimisation (phase 10)

- **Incremental renderer sync.** `packages/renderer/src/sync.ts` plans each
  document commit as keep, transform-only (position/rotation/scale/name) or
  rebuild (parameters, appearance, resolution, baked mesh, selection, addition),
  plus removals. `ThreeSceneView` reuses existing geometry buffers for
  unchanged/transformed objects and rebuilds section overlays only when geometry
  or section state changes, so drags and small edits do not re-tessellate the
  whole scene.
- **Adaptive and manual quality.** `packages/renderer/src/quality.ts` averages
  frame times over 45 frames (ignoring gaps over 200 ms) and degrades through
  pixel ratio ×0.75 → ×0.55 → overlays off when the average exceeds 26 ms.
  The viewport offers `Auto / High / Medium / Low`; the choice persists in local
  storage (`jervis.quality`), and `Low` creates the renderer with MSAA off,
  caps pixel ratio and hides overlays. Automatic tessellation reduction is
  intentionally not performed because stored resolution drives topology,
  measurements and exports; resolution remains a validated user command.
- **Bounded local logs.** The Go core rotates JSONL logs by UTC day or 5 MB,
  retains 14 days and at most 30 files, and writes whole records safely under
  concurrency. API keys and launch tokens are never logged; transcript text is
  logged only with the explicit `debugLogTranscripts` opt-in.
- **Tauri and CSP hardening.** Capabilities grant only `core:default`,
  window dragging, global shortcuts and autostart to the two app windows — no
  wildcard filesystem, shell, HTTP or process permissions. The CSP denies
  remote scripts, objects, framing and base-URL changes while allowing local
  MediaPipe WASM; MediaPipe models/WASM are local files. Generated AI actions
  remain a strict data-only union and are re-validated before the Action Engine
  runs. A static hardening test guards these invariants.
- **Verify locally.** `pnpm test:phase10` runs the new offline matrix, and
  `pnpm test:phase10:acceptance` builds the real Go core and checks cold start,
  socket token rejection, authenticated ping round-trip and token-free JSONL
  logs offline. See `docs/verification-phase10.md` for measured numbers and the
  hardware/clean-machine budgets that remain unverified here.

## Data and privacy

- User data lives in `%LOCALAPPDATA%\Jervis\`:
  `projects/` (versioned JSON), `exports/`, `db/jervis.sqlite`, `models/` and
  `logs/`. `JERVIS_DATA_DIR` overrides the root for tests and portable runs.
- The core writes structured JSONL logs to `%LOCALAPPDATA%\Jervis\logs\`; the
  `pnpm dev` harness redirects them to `./logs/`. Tokens are never logged.
- Camera frames, hand landmarks and idle microphone audio never leave the
  machine (sections 8 and 13.3 of the architecture).
- Online AI is off by default. When enabled, an unmatched message, up to 12
  recent user/assistant turns and the bounded scene summary are sent to Gemini
  for a chat reply and optional validated commands; each call is audited locally
  and visible in Assistant settings. System status lines are never sent. The API
  key is stored only in Windows Credential Manager, never in a file, the database
  or logs.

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
- [`docs/adr/0008-phase-8-ai-gemini.md`](docs/adr/0008-phase-8-ai-gemini.md)
  — local-first Gemini fallback, structured-output validation, resilience,
  Credential Manager keys, local audit and offline KaTeX explanations.
- [`docs/adr/0009-phase-9-library.md`](docs/adr/0009-phase-9-library.md) — the
  25-shape catalog, planar 2D mode, curve topology, resolution editing,
  duplication, section overlays and topology measurements.
- [`docs/adr/0010-phase-10-hardening.md`](docs/adr/0010-phase-10-hardening.md)
  — incremental sync, adaptive quality and its documented departures, log
  rotation, CSP/capability hardening and the phase 10 test matrix.
- [`docs/adr/0011-phase-11-general-assistant.md`](docs/adr/0011-phase-11-general-assistant.md)
  — `ai.chat`, shared chat state across windows, multi-turn voice follow-up and
  interrupt while preserving local-first validation.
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
- [`docs/verification-phase8.md`](docs/verification-phase8.md) — phase 8 online
  fallback, mock Gemini request shape, resilience, audit and math acceptance.
- [`docs/verification-phase9.md`](docs/verification-phase9.md) — phase 9 shape
  catalog, measurements, sections, 2D mode, resolution/duplication and offline
  acceptance, with documented scope limits.
- [`docs/verification-phase10.md`](docs/verification-phase10.md) — phase 10
  offline acceptance evidence, hardening checks, section 19 budget status and
  documented hardware/clean-machine limits.
- [`docs/verification-phase11.md`](docs/verification-phase11.md) — phase 11
  automated evidence for chat routing, shared conversation, follow-up voice and
  interrupt, plus the unverified live-Gemini/hardware limits.
- [`docs/adr/template.md`](docs/adr/template.md) — template for future
  decisions.

## Phase 10 verification and remaining limits

Phase 10 is complete for its offline/automated scope: all section 18 test
approaches are implemented and `pnpm test`, `pnpm typecheck`, `pnpm build`,
`pnpm test:phase10` and `pnpm test:phase10:acceptance` pass on this machine.
Section 19 budgets that depend on target hardware (60 fps at ~100k triangles,
hand-to-screen and wake-word/voice latency, idle tray CPU and memory),
live Gemini/microphone/camera behaviour and clean-machine MSI installation were
not measurable in this headless environment and are recorded as unverified
limits in `docs/verification-phase10.md` and ADR 0010 rather than claimed as
met. [`docs/architecture-v1.1.md`](docs/architecture-v1.1.md) remains the
reference for phase boundaries.
