# Phase 6 verification record

- **Date:** 2026-12-15
- **Phase:** 6 (gesture control, vertex manipulation)
- **Verdict:** passed. A recorded pinch trace moves a cube vertex on a
  camera-facing plane, bakes the parametric cube exactly once, and undo restores
  the parametric form. Pinch jitter and an unarmed relaxed hand dispatch nothing.
  The packaged app starts and stops the camera with gesture control, loads the
  local MediaPipe model, and keeps the simulated hand path available without a
  webcam. The release build and MSI were produced from the final sources.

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
| MediaPipe Tasks Vision | 1.4.0 |
| Zod | 4.6.7 (generated validators) |
| Immer | 11.2.14 (patches) |
| Vitest | 3.2.7 |
| Vite | 6.4.6 |

## 1. Roadmap acceptance

`pnpm test:phase6` runs the vision, renderer gesture, vertex-command, gesture
session and camera-controller suites:

```
Test Files  5 passed (5)
     Tests  41 passed (41)
```

| Suite | Checks |
| --- | --- |
| `packages/vision/src/index.test.ts` | One Euro smoothing, palm-size pinch ratio, 0.25/0.35 hysteresis, 400 ms arm hold, dead zone, 300 ms hand-loss grace, fist release, two-hand scale/angle, common `InputEvent` shape |
| `packages/renderer/src/gesture.test.ts` | Client-to-NDC projection, camera-facing plane intersection, world-to-local millimetres, orbit/zoom bounds |
| `packages/commands/src/vertex.test.ts` | Bake and undo, lazy bake on first move, zero-move refusal, drag coalescing, free-mesh parameter refusal, schema validation |
| `apps/desktop/src/lib/gesture/session.test.ts` | Vertex drag/bake/undo, jitter with no dispatch, mouse pre-emption and takeover, camera/object leases, two-hand transform, dropout re-acquisition, arm/relax/fist states |
| `apps/desktop/src/lib/gesture/controller.test.ts` | Camera gating, frame-pump lifecycle, hidden-window stop/restart, permission denial, fatal/non-fatal worker errors, CPU fallback warning, simulation replay, mode switching |

The full suite and typecheck are green:

```
pnpm test       Test Files 17 passed, Tests 165 passed; Go packages ok
pnpm typecheck  exit 0 (9 workspace packages)
```

Regression gates:

```
pnpm test:phase1  Phase 1 acceptance PASSED (11 checks)
pnpm test:phase2  scene/history acceptance passed
pnpm test:phase3  geometry/rendering suites passed
pnpm test:phase4  grammar, engine, interaction and panel suites passed
pnpm test:phase5  project/export suites and Go storage/IPC passed
```

## 2. Gesture rules

The pure vision package was exercised with the recorded traces:

| Rule | Evidence |
| --- | --- |
| Arm only after intent | A relaxed, fidgeting hand never leaves `IDLE`; an open palm held 400 ms enters `ARMED`. |
| Pinch hysteresis | Close at ratio < 0.25 and open at ratio > 0.35, normalised by wrist-to-middle-MCP palm size. A ratio between the thresholds keeps the previous state. |
| No false grabs | A pinch that begins in `IDLE` emits no grab. Dead-zone jitter during a held pinch emits no motion and never bakes or dirties the document. |
| Release | Opening the pinch, making a fist, or losing the hand for 300 ms returns to `IDLE` and releases every gesture lease. |
| Two hands | A second hand enters `TWO_HAND`; distance ratio drives scale and the angle between palms drives Z rotation relative to the start pose. |
| One event shape | `GestureInputAdapter` emits `grab-start`, `grab-move`, `grab-end` and `orbit` events with the same fields as mouse/touch input. |

The renderer math is independent of Three.js in tests: screen projection and
camera-plane intersection round-trip, and world deltas convert into an object's
rotated and scaled local millimetres.

## 3. Packaged walkthrough

`pnpm models` downloaded the optional Hand Landmarker model, then
`pnpm tauri:build` rebuilt the sidecar, release binary and MSI from the final
sources:

```
Built application at: apps\desktop\src-tauri\target\release\jervis.exe
  (16,357,376 bytes)
Finished 1 bundle at:
  ...\bundle\msi\Jervis_0.1.0_x64_en-US.msi (24,420,352 bytes)
```

The build bundled the 7.5 MB Hand Landmarker model from `models/` and the
MediaPipe WASM runtime from `node_modules`.

The native window was driven over CDP against `http://tauri.localhost/` with an
empty temporary data directory and a fake camera device:

```
JERVIS_DATA_DIR=%TEMP%\phase6-final-data
WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9333
  --use-fake-device-for-media-stream --use-fake-ui-for-media-stream
```

| Step | Observed |
| --- | --- |
| launch | `Title: Jervis`, core `v0.1.0`, `OBJECTS 0`, `HISTORY 0 / 0`, `CAMERA Off`, `GESTURE Off`, no `<video>` element |
| `create a cube` | one object, `HISTORY 1 / 0`, `CAMERA Off` |
| simulate vertex drag, first 550 ms | relaxed/open-palm jitter; `HISTORY 1 / 0`, `Gesture · Idle`, no bake notice, no command |
| simulate vertex drag, after pinch movement | `HISTORY 2 / 0`, one `Move vertex of Cube` entry, bake notice shown, `Gesture · Vertex grab` |
| free-mesh state | properties panel reports `Cube · 3D · free mesh`, parametric fields disabled, `Free mesh — parameters no longer apply` |
| save | project JSON contains `mesh.positions` (8 vertices) and `mesh.indices` (36 values); `params` remains for reference but no longer drives geometry |
| undo | `HISTORY 1 / 1`, properties panel returns to `Cube · 3D · parametric`, `side length` control enabled |
| save after undo | current project JSON has no `mesh`; the previous baked file is retained as `project.jervis.bak` with the moved vertex |
| enable camera | `Camera active`, `CAMERA Active`, one hidden `<video>`; worker leaves `loading model` with no fallback warning |
| minimize window | `document.visibilityState` becomes `hidden`; `CAMERA Paused`, `Camera paused — window hidden`, video removed |
| restore window | camera restarts, worker reloads the local model, `CAMERA Active` and the video return |
| disable camera | `CAMERA Off`, `GESTURE Off`, video removed, worker terminated |

The baked file preserved the cube topology: 8 vertices and 36 index values. The
first vertex moved from `(-25, -25, -25)` to
`(-0.65, -15.95, -56.41)` mm, and undo produced a file with no `mesh` key. The
drag coalesced into one history entry even though the trace contains many
movement frames.

## 4. Camera lifecycle and assets

The packaged app loaded `hand_landmarker.task` from the local app origin and the
MediaPipe WASM runtime from `/mediapipe/wasm`; the worker reached `ready` with
no fallback warning. No remote script, model fetch or network connection was
introduced; `script-src 'self' 'wasm-unsafe-eval'` allows the local WebAssembly
module only. Camera frames were transferred to the worker as `ImageBitmap`s and
closed there; the UI thread received landmarks only.

Disabling gesture control stopped every media track, removed the hidden video
element and terminated the worker. The visible camera indicator is tied to
`cameraActive`, not merely to the enabled toggle, so a denied or failed camera
never shows as active. A missing model or denied permission leaves the
simulated hand path usable and reports a clear error.

The model and copied WASM runtime are git-ignored:

```
models/*
!models/README.md
apps/desktop/public/mediapipe/
```

## 5. Invariants exercised

- **AI never mutates the scene.** Gestures become validated `Action` envelopes
  through the same Action Engine as typed commands.
- **Every change is a command and undoable.** Bake and vertex movement form one
  coalesced history entry under a gesture session id; undo restores the
  parametric object.
- **One scene store.** The session reads selection and object state and
  dispatches; the renderer and gesture store hold no scene document.
- **Renderer is a pure view.** Picking, projection, plane intersection, orbit and
  highlight live in `SceneView`; no scene mutation happens there.
- **Validate at trust boundaries.** Landmarks are checked before use and vertex
  moves are schema-validated and range-checked by the engine.
- **Offline-first, local-by-default.** The worker, WASM and model are local; the
  simulated hand path needs no camera, network or model.
- **Leases.** Direct mouse/touch outranks gesture, gesture outranks voice, and a
  silent lease expires after 300 ms.

## 6. Residual risks and limits

- The real webcam path was exercised with a fake media device and the real
  packaged worker/model, not with a physical hand. The same FSM, session,
  viewport and command path is covered by the recorded traces and unit tests.
- Initial model/WASM loading took roughly 12–25 s on this VM with the fake
  camera. The UI reports `loading model` until the worker is ready and does not
  accept landmarks before then; warm starts after a mode switch still reload the
  worker because the worker is terminated on disable/hide.
- A single camera cannot recover absolute depth; vertex movement uses a
  camera-facing plane through the grabbed vertex. This is predictable but not a
  full 3D sculpting tool.
- A short tracker dropout ends the current grab and re-picks on return; the FSM
  keeps its state for the 300 ms grace, but a drag split by a dropout can become
  a second undo entry. Continuous tracking coalesces normally.
- Vertex drags rebuild the object view through `setDocument` on each scene
  revision. This is acceptable at phase 6 scene sizes; phase 10 should add
  buffer-only partial updates for large meshes.
- The GPU delegate falls back to CPU when WebGL is unavailable; the HUD reports
  the delegate and a visible warning.
- Camera-only changes are not part of the document and do not mark a project
  dirty.
- The model is optional and not committed; `pnpm models` is required for real
  camera tracking. Simulation always works.

## 7. How to reproduce

```powershell
pnpm install
pnpm codegen
pnpm models          # optional; needed for real camera tracking
pnpm test:phase6
pnpm test
pnpm typecheck
pnpm tauri:build
```

Then launch the release binary with a temporary data directory, enable
**Gesture control** for the camera path, or press **Simulate hand** with the
default **Vertex drag trace** to exercise the complete vertex path offline.
