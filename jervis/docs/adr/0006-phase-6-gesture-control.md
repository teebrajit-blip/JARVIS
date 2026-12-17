# ADR 0006 — Phase 6 gesture control and vertex editing

- **Status:** accepted
- **Date:** 2026-12-15
- **Phase:** 6 (gesture control, vertex manipulation)
- **Related invariants:** 1 (AI never mutates the scene directly), 2 (one scene
  store), 3 (every change is a command and undoable), 4 (renderer is a pure
  view), 5 (validate at every trust boundary), 6 (offline-first,
  local-by-default), 8 (camera frames never leave the device)

## Context

Phase 6's gate is milestone steps 8 and 9: "hands manipulate a vertex without
false triggers". The architecture requires MediaPipe Hand Landmarker in the
Vision Worker, landmark-only output, One Euro smoothing, pinch hysteresis (close
below 0.25, open above 0.35 of palm size), a dead zone and the explicit-mode
state machine (section 8.3). It also requires camera/object/vertex leases with
direct-manipulation > gesture > voice priority, a 300 ms lease timeout, and
vertex editing on either a parametric or baked mesh.

Choices left open by the architecture:

- where the boundary between pure gesture logic and browser/Three.js code sits;
- how hand input becomes the same `InputEvent`/lease surface as mouse and touch;
- how a pinch chooses between a vertex and an object;
- how vertex movement maps from a 2D camera image into 3D without guessing depth;
- what happens to a parametric object when a vertex is moved, and how undo
  treats the conversion;
- how camera and worker lifecycles are stopped when disabled or hidden, and how
  the feature can be verified without a webcam or model file.

## Decision

1. **Gesture math is a pure package (`@jervis/vision`).** It contains hand
   landmark geometry, the one-euro filter, pinch hysteresis, the gesture FSM,
   recorded traces and `GestureInputAdapter`. It has no DOM, Three.js or MediaPipe
   imports, so every rule (400 ms arm hold, dead zone, 300 ms hand-loss grace,
   fist stop, two-hand ratio/angle, and the `InputEvent` shape) is tested
   headlessly.

2. **Only landmarks leave the Vision Worker.** MediaPipe Hand Landmarker 1.4.0
   runs in a classic Web Worker with the GPU delegate, falling back to CPU with
   a visible warning. The UI thread captures `ImageBitmap` frames from the
   camera video and transfers them once; the worker closes every bitmap in a
   `finally` block and posts back only 21-point landmark arrays. No pixels are
   stored or leave the device. The WASM runtime is copied from `node_modules`
   and the optional model is copied from `models/hand_landmarker.task` into
   `apps/desktop/public/mediapipe/` at build time; both are gitignored.

3. **The browser runtime is a small, testable controller.** `GestureController`
   owns the camera stream, hidden `<video>`, worker, frame pump and recorded-trace
   simulator behind injectable dependency interfaces. The camera starts only
   when gesture control is explicitly enabled and the document is visible. It
   stops every track and terminates the worker on disable, on window hide, on a
   fatal worker error and on mode switches to simulation. The runtime state
   exposes `cameraActive` separately from `enabled` so the visible camera
   indicator only claims a live stream. No camera permission, worker or model
   load happens at import time or while idle.

4. **The session is the only bridge to the viewport and command engine.**
   `GestureSession` feeds smoothed camera landmarks (or unsmoothed recorded
   traces) into `GestureEngine`, converts pinch points to client coordinates,
   picks the nearest vertex within a 28 px screen radius, or falls back to the
   picked/selected object. A vertex grab requests a `vertex:<object>:<index>`
   lease; an object grab or two-hand transform requests
   `object:<object>`; orbit requests `camera`. Leases are renewed on every held
   frame and released on pinch release, fist, a missing-hand frame, reset or
   disable. The FSM keeps its grab state for the 300 ms grace, so a returning
   hand re-picks the target and rebases its motion origin instead of stalling or
   jumping. Direct mouse/touch ownership pre-empts a gesture; a gesture never
   steals from direct input.

5. **Vertex motion uses a camera-facing plane.** On grab-start the session
   records the picked vertex world position and the initial plane hit. Each
   dead-zone-gated pinch movement is intersected with the camera-facing plane
   through that vertex; the world delta is converted to the object's local
   millimetres and sent as `MOVE_VERTICES` under one session id per grab, so a
   continuous drag coalesces into one undo step. Orbit deltas from an armed palm
   call `SceneView.orbitBy`; two-hand gestures emit coalesced relative scale and
   Z-rotation transforms. The renderer remains a pure view: it owns picking,
   projection, plane intersection, orbit math and the vertex highlight overlay,
   never scene state.

6. **Editing vertices converts a parametric object to a free mesh, once,
   undoably.** `BAKE_MESH` snapshots the tessellated `BakedMesh` into the
   object; `MOVE_VERTICES` applies edits to that mesh and refuses parameter
   edits on a baked object. The first meaningful drag dispatches `MOVE_VERTICES`
   directly; the Action Engine bakes lazily as part of the same coalesced undo
   entry when the target is still parametric. Undo of the drag restores the
   parametric object with its parameters. Before the first edit the UI shows
   the notice "Editing vertices converts this to a free mesh; parameters will
   no longer apply.", and the properties panel labels the object as a free mesh
   and disables parametric controls. Pinch jitter under the dead zone never
   dispatches a command, so it can never bake or dirty the document.

7. **Simulation is always available and deterministic.** The same controller
   replays recorded landmark traces through the same `GestureSession` and
   Action Engine, without a camera or model. A `prepareSimulationTrace` hook
   shifts the recorded vertex-drag pinch to the nearest vertex of the selected
   object in the live viewport, so the packaged app can exercise the complete
   vertex drag, bake notice, coalescing and undo path offline. Missing camera
   permission, unavailable camera and missing model each produce a clear error
   while leaving simulation usable.

8. **CSP allows local WebAssembly only.** `script-src` adds
   `'wasm-unsafe-eval'` so the locally served MediaPipe runtime can instantiate
   its WASM module; no remote script, network model fetch or remote connection is
   introduced. The worker is bundled by Vite and loaded from the app origin.

## Consequences

- Gesture rules and their failure modes are covered by fast pure tests; the
  desktop session and controller are covered with fake viewport/worker/camera
  dependencies, including camera gating, hidden-window stop, worker fatal error,
  GPU-to-CPU fallback, lease pre-emption, dropout re-acquisition, two-hand
  transform and undo back to parametric.
- Without `models/hand_landmarker.task`, the release build still succeeds and
  camera mode reports the missing model; the simulated hand path remains
  available. The real webcam path cannot be hardware-verified in an environment
  without a camera or model, so the verification record uses recorded landmarks
  through the same state machine and documents that limit.
- Gestures produce `grab-start`/`grab-move`/`grab-end`/`orbit` `InputEvent`
  objects through `GestureInputAdapter`; existing mouse/touch pointer code keeps
  its phase 4 path and shares the same `LeaseManager`, so priority and the
  300 ms timeout apply uniformly.
- Every committed vertex drag currently passes through `SceneView.setDocument`,
  which rebuilds the object views on each scene revision. This is acceptable at
  phase 6 scene sizes and keeps the renderer stateless, but phase 10 should
  replace it with buffer-only partial updates if large-mesh drag latency becomes
  visible.
- The gesture FSM keeps a grab/armed/rotate state for up to 300 ms of hand loss;
  the returning hand re-picks its target and rebases its motion origin so it
  resumes without emitting a jump across the dropout. Because the missing-hand
  frame emits a grab-end, a drag interrupted by a dropout may become a second
  undo entry; coalescing across a tracker miss is a phase 10 refinement.
- Camera mode requires WebView2 with WebGL for the GPU delegate and falls back to
  CPU when the GPU delegate fails. The visible indicator reports the active
  stream, the HUD reports the delegate, and the model/WASM assets stay out of
  version control.
- Future phase 10 work can move model lookup to `%LOCALAPPDATA%\Jervis\models`
  and add buffer-only vertex updates without changing the pure gesture/session
  interfaces.

## Alternatives considered

| Alternative | Why not (now) |
| --- | --- |
| Put MediaPipe calls directly in React components | Couples camera lifecycle to renders and makes the FSM untestable without a browser. |
| Send camera frames to the UI thread or main thread for detection | Violates the privacy/worker contract and increases main-thread work; worker consumes and closes bitmaps. |
| Reconstruct 3D depth from a single webcam | A single camera only gives relative z; moving on a camera-facing plane through the picked vertex is predictable and matches section 8.3. |
| Map pinch deltas directly to world x/y screen axes | Breaks under camera orbit and object rotation; ray/plane intersection plus local delta conversion stays consistent. |
| Move vertices on a parametric object and re-derive parameters | There is no meaningful parametric form after arbitrary vertex edits; baking makes the transition explicit and undoable. |
| Bake on pinch contact before movement | A shaky hand could convert a parametric object with no edit; baking on the first dead-zone-gated move avoids false triggers. |
| Keep camera running while the window is hidden | Wastes power and keeps the camera light on without user visibility; hidden-window stop follows the architecture. |
| Require a downloaded model to build or start the app | Blocks development and verification without credentials/network; assets are copied when present and the missing-model state is explicit. |
| Add a remote CDN for MediaPipe WASM/model | Breaks offline-first and privacy; assets are bundled locally. |
| Ignore short hand dropouts immediately | A one-frame tracker miss would abort a careful vertex drag; the 300 ms grace preserves FSM state and the returning hand re-picks and rebases, while the lease itself ends on the missing-hand frame. |
