# ADR 0010 — Phase 10 hardening and optimisation

- **Status:** accepted
- **Date:** 2026-12-19
- **Phase:** 10 (hardening and optimisation)
- **Related invariants:** 1 (AI never mutates the scene), 2 (one scene graph,
  millimetres), 3 (every change is a command and undoable), 5 (validate at
  every trust boundary), 6 (offline-first, local media assets), 7 (no secrets
  or transcript text in logs), 8 (measurements/geometry stay local)

## Context

The phase 10 roadmap gate is: "All budgets in section 18 met; installer works
on a clean machine". The relevant architecture requirements are:

- Section 9.2 adaptive quality: measure frame time and lower pixel ratio, then
  antialiasing, then tessellation resolution, then disable the heaviest
  overlays; manual quality overrides automatic quality.
- Section 13.2 hardening: Tauri capabilities only for used plugins, no
  wildcard filesystem/shell from the webview, strict CSP without remote
  scripts, local MediaPipe WASM/models, generated/AI code never executed, API
  keys never logged, transcripts logged only with explicit debug opt-in.
- Section 17 logging: structured JSON lines under `logs`, rotated, with levels
  and module tags.
- Section 18 test approaches: golden geometry, table-driven grammar/schema and
  malformed AI output, history property tests, renderer screenshots for key
  objects/transparency, simulated multi-source interaction streams, recorded
  landmark trace replay, Go unit/mock-Gemini/IPC tests and a scripted
  first-milestone run.
- Section 19 budgets: 60 fps at about 100k triangles on the target laptop,
  local command < 100 ms, hand-to-screen < 80 ms, wake word to listening
  indicator < 500 ms, spoken grammar command to result < 1.5 s after speech,
  cold start to usable window < 3 s, idle CPU with wake word < 5 % of one core
  and idle tray memory < 300 MB.

Some budgets depend on physical hardware, display compositing, a microphone,
GPU drivers or a clean Windows install, none of which a headless CI run can
prove. The decisions below improve what is measurable locally and keep the
verification claims honest.

## Decision

1. **Renderer updates are incremental and pure-testable.** A new pure module
   `packages/renderer/src/sync.ts` classifies every document commit into
   `keep`, `transform` (position/rotation/scale/name only) or `rebuild`
   (parameters, appearance, resolution, baked mesh, selection, addition) plus
   removals and a `hasGeometryChange` flag. `ThreeSceneView.setDocument` keeps
   existing Three.js buffers for `keep`, only updates transforms for
   `transform`, disposes/recreates only `rebuild`/removed objects, and rebuilds
   cross-section overlays only when geometry changed or the section state
   changed. This avoids full-scene re-tessellation during drags and small
   edits while preserving render order, picking, highlighting, selection and
   export behaviour.

2. **Adaptive quality is a pure policy plus a renderer hook.** A new module
   `packages/renderer/src/quality.ts` implements:

   - `auto` (default): averages 45 animation frame deltas, ignores gaps over
     200 ms (hidden window/sleep), and degrades when the average exceeds
     26 ms through the ladder `pixelRatio ×1 → ×0.75 → ×0.55 → overlays off`.
   - `high`: clamped device pixel ratio up to 2, all overlays on.
   - `medium`: pixel ratio capped at 1.25, overlays on.
   - `low`: pixel ratio ×0.75, overlays off, MSAA disabled at renderer creation
     (`antialias: false`).

   The manual tier persists in local storage under `jervis.quality`
   (storage failures are non-fatal) and is exposed as a viewport selector
   (`Auto / High / Medium / Low`). `AdaptiveQuality` and its thresholds are
   unit-tested in Node. Curve objects without triangles keep their feature-edge
   geometry visible even when overlays are disabled.

   **Documented departure from section 9.2:** WebGL MSAA is a context-creation
   attribute, so it cannot be toggled live on an existing renderer; manual
   `low` is created with MSAA off, and automatic degradation lowers pixel ratio
   then disables overlays. Automatic tessellation degradation is not
   implemented because stored resolution drives topology, measurements and
   exports; silently changing it would make rendered topology disagree with
   stored geometry. Resolution stays user-controlled via `SET_RESOLUTION` and
   the quality presets. This is an honest partial implementation of the
   section 9.2 ordering, recorded in the phase 10 verification limits.

3. **Logs rotate by date and size with bounded retention.** `core/internal/logging`
   adds `RotatingFile` (`OpenRotatingFile`), writing
   `<prefix>-YYYY-MM-DD[.N].jsonl` under the configured log directory,
   rotating on UTC date change or before a record would exceed 5 MB, pruning
   files older than 14 days and capping retained files at 30. The writer is
   concurrency-safe, validates its prefix against path separators, and is wired
   into `jervis-core`'s `newLogger`. Existing thank-you filters remain: API keys
   and launch tokens are never passed to the logger, and voice transcript text
   is logged only when the explicit `debugLogTranscripts` setting is enabled
   (otherwise only its character count is logged). Unit tests cover structured
   JSON lines, malformed key/value pairs, size rotation, date rotation, age
   pruning, invalid config and concurrent whole-line writes.

4. **Tauri hardening is minimal and statically checked.** The CSP keeps
   `default-src 'self'`, `script-src 'self' 'wasm-unsafe-eval'` (needed for
   local MediaPipe WASM), no remote script/connect origins, and adds
   `object-src 'none'`, `base-uri 'self'` and `frame-ancestors 'none'`. The
   capability file grants only `core:default`,
   `core:window:allow-start-dragging`, `global-shortcut:default` and
   `autostart:default` to the `main` and `assistant` windows — no wildcard
   filesystem, shell, HTTP, process, dialog, clipboard or path permissions.
   MediaPipe WASM and the hand-landmarker model are referenced only from local
   `/mediapipe/...` paths copied from the installed npm package. Generated
   command schema actions remain a strict discriminated union of data-only
   actions; unknown fields/actions and any would-be code-execution action are
   rejected by Zod and Go schema validation. A static Vitest hardening suite
   (`apps/desktop/src/lib/hardening.test.ts`) checks these invariants and that
   runtime source under `apps/desktop/src` and the TypeScript packages contains
   no `eval`, `new Function` or remote script/import URLs.

5. **Phase 10 fills the section 18 test matrix with offline tests.** Added:
   - `history.property.test.ts`: seeded command sequences (including coalesced
     drag sessions) undo/redo to byte-identical documents.
   - `malformed.test.ts`: 20 table-driven malformed AI/envelope cases (unknown
     actions, extra/prototype-pollution keys, bad types/units/ranges,
     non-finite values, oversized text, non-object input) proving schema or
     engine rejection with no scene/history mutation, plus a grammar table.
   - `stream.test.ts`: scripted mouse/gesture/voice/touchpad conflict timeline
     and seeded 600-event streams compared against a lease model, exercising
     `inputEvent` alongside lease priority, renewal, expiry and release.
   - `snapshot.test.ts`: headless software-rasterised PNG snapshots of real
     `buildObjectView` scene graphs for cube, sphere, torus and Möbius band
     with FNV golden hashes, plus opacity blending over opaque/transparent
     backgrounds and selection colour changes. Because Node has no WebGL, this
     is a deterministic raster proxy rather than a GPU framebuffer capture;
     real GPU screenshots remain a manual/target-hardware check.
   - `phase10.performance.test.ts`: Node benchmark of the offline grammar +
     Action Engine pipeline (median and p95 < 100 ms) and generation of all 25
     object types.
   - `tools/verify-phase10.mjs` (`pnpm test:phase10:acceptance`): builds and
     starts the real Go core offline, checks cold-start time to ready, rejects
     missing/wrong-token sockets, pings through an authenticated packaged
     Tauri origin, measures local IPC round-trip, and verifies JSONL logs parse
     and contain no launch token.

   Existing coverage continues to satisfy the rest of section 18: golden
   geometry values (`generators.test.ts`), grammar/engine tables, table-driven
   Go schema tests and mock Gemini tests, recorded landmark traces replayed
   through the gesture state machine (`packages/vision`), IPC token tests and
   the phase 7/8 scripted first-milestone/real-core acceptance scripts.

## Consequences

- Small edits/drags no longer re-tessellate every object; section overlays
  still refresh when geometry changes. The renderer's draw loop remains
  render-on-dirty (no idle animation frames when nothing moves).
- Users get an explicit quality override with persistence; automatic quality
  degradation covers resolution and overlays, while MSAA/tessellation remain
  creation-time/user-controlled as documented.
- Logs cannot grow without bound and remain local JSONL; transcript debug
  logging stays opt-in.
- The hardening test will fail if someone adds a remote script, broad Tauri
  permission, unsafe dynamic code execution or a non-local MediaPipe asset.
- **Limits that remain:** the real 60 fps / 100k-triangle target-laptop frame
  rate, hand-to-screen latency, physical wake-word latency, tray idle CPU and
  memory, live microphone/camera/Gemini behaviour and clean-machine MSI
  installation were not verified in this environment. Sidecar cold-start
  (~0.3–0.5 s observed) is not the full GUI first-paint measurement. These are
  recorded in `docs/verification-phase10.md` rather than claimed as met.

## Alternatives considered

| Alternative | Why not (now) |
| --- | --- |
| Rebuild the whole Three.js scene on every document commit | Simple, but violates the partial-update intent and makes drags re-tessellate every object; the pure sync planner keeps the hot path incremental and testable. |
| Implement automatic tessellation reduction inside the renderer | Rendered geometry would diverge from stored resolution, measurements and exports; geometry resolution remains a validated, undoable user command. |
| Recreate the WebGL renderer to toggle MSAA live during auto degradation | Context recreation loses GPU resources and can flash; manual low starts with MSAA disabled, and auto uses pixel ratio/overlays. |
| Capture real GPU screenshots in CI via a browser/WebGL dependency | No browser/display/GPU dependency is present in this repository's test environment; the headless PNG raster proxy tests real scene graphs/materials and leaves GPU captures to target hardware. |
| Add a JS log rotation library or write logs to one unbounded file | Avoids a dependency and keeps logs local/bounded with a small concurrency-safe Go writer; unbounded files risk disk growth and harder incident handling. |
| Grant a broad Tauri capability and rely on CSP alone | Defence in depth: capabilities restrict the webview to exactly the plugins used, and static tests make accidental expansion visible in review. |
| Assert hardware performance budgets from unit tests | Results would depend on CI hardware and be misleading; hardware budgets are recorded as unverified limits with the measurable offline components covered separately. |
