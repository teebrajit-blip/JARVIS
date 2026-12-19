# Phase 10 verification record

- **Date:** 2026-12-19
- **Phase:** 10 (hardening and optimisation)
- **Verdict:** passed for the offline/automated scope, with documented hardware,
  live-service and clean-machine limits. All section 18 test approaches have
  automated coverage; section 19 hardware/GPU/tray budgets and clean-machine
  MSI installation were not genuinely measurable in this environment and are
  listed honestly below rather than claimed as met.

## Environment

| Component | Version |
| --- | --- |
| Windows | 11 (x64) |
| Node.js | 26.13.1 |
| pnpm | 12.29.0 |
| Go | 1.27.4 windows/amd64 |
| Rust | 1.100.1, stable-x86_64-pc-windows-msvc |
| Tauri | 2.13.0 |
| Zod | 4.6.7 (generated validators) |
| KaTeX | 0.19.1 |
| Vitest | 3.2.7 |
| Vite | 6.4.6 |

## 1. Automated verification

`pnpm test` is green:

```
Test Files  34 passed (34)
     Tests  319 passed (319)
Go: all packages ok (ai, ipc, logging, schema, secrets, settings, storage, voice)
```

`pnpm typecheck` exits 0 across all workspace packages and the desktop app.
`pnpm build` (TypeScript + Vite production bundle) succeeds.

`pnpm test:phase10` runs the phase 10 suites plus the phase 9 geometry/command
coverage and the affected Go packages:

| Suite | Checks |
| --- | --- |
| `packages/geometry/src/generators.test.ts`, `measurement.test.ts`, `section.test.ts` | Golden vertex/triangle/Euler/surface-area/volume expectations for all 25 types, measurements, formatting, sections (section 18 geometry row). |
| `packages/commands/src/grammar.test.ts`, `engine.test.ts`, `phase9.acceptance.test.ts` | Existing offline grammar/engine/table coverage and schema-validated catalog acceptance. |
| `packages/commands/src/malformed.test.ts` | 20 malformed envelope/AI-output cases (wrong version/source, missing/empty actions, unknown action, extra action/top-level keys, prototype-pollution payload, unknown object type, out-of-range/unknown params, bad unit, null/NaN transform, invalid opacity, empty target, bad section axis, missing target, oversized text, non-object) rejected without scene/history mutation; 20-case grammar table includes no-code/no-shell/no-network rejections. |
| `packages/commands/src/history.property.test.ts` | 30 seeded random command sequences and 12 coalesced drag sessions: undo all entries restores the initial document byte-for-byte and redo restores the final document. |
| `packages/commands/src/phase10.performance.test.ts` | Offline grammar + Action Engine benchmark in Node: median and p95 each < 100 ms; all 25 types create offline < 100 ms each. |
| `packages/renderer/src/build.test.ts` | Geometry/material/overlay/section builder checks (existing). |
| `packages/renderer/src/sync.test.ts` | Incremental sync keeps unchanged views, transforms without rebuild, rebuilds on params/appearance/resolution/baked mesh/selection changes, plans additions/removals and reports geometry-change signals. |
| `packages/renderer/src/quality.test.ts` | Auto ladder, threshold averaging, ignored background gaps, manual overrides, persistence load/save and non-fatal storage errors. |
| `packages/renderer/src/snapshot.test.ts` | Headless software-raster PNG screenshots of real `buildObjectView` scene graphs for cube, sphere, torus and Möbius band with golden hashes, opaque vs 0.4-opacity blending, transparent-export alpha, and selection colour change. |
| `packages/interaction/src/stream.test.ts` | Scripted multi-source mouse/gesture/voice/touchpad timeline and seeded 600-event streams compared to a lease model across request/renew/release/releaseAll/expiry, also emitting common `InputEvent` objects. |
| `packages/vision/src/index.test.ts` | Existing recorded landmark traces (`relax_and_arm`, `arm_and_orbit`, `vertex_drag`, `fist_stop`, `two_hand`) replayed through the gesture state machine/adapter. |
| `apps/desktop/src/lib/hardening.test.ts` | CSP has no remote/unsafe script sources and denies object/base/frame embedding; capabilities are minimal and wildcard-free; sidecar/HTML have no remote script tags; runtime source has no `eval`, `new Function` or remote imports; MediaPipe assets are local; generated command actions are strict data-only. |
| `apps/desktop/src/state/useSceneStore.test.ts` | Existing store-level command/read-only explanation checks. |
| Go `internal/ai`, `ipc`, `logging`, `schema`, `settings`, `voice`, `storage` | Existing mock Gemini/token IPC/malformed schema/voice privacy tests plus new logging tests: structured JSON lines, odd key/value pairs, size rotation, date rotation, MaxAge pruning, invalid config rejection and concurrent whole-line writes. |

`pnpm test:phase10:acceptance` (`node tools/verify-phase10.mjs`) builds and
starts the real Go core offline with no dev flag, mock Gemini server or
network:

```
Building jervis-core…
  ✓ core cold-starts to a ready line offline — 294 ms on this machine
  ✓ sidecar startup within the 3 s budget on this machine — 294 ms
  ✓ sockets without the per-launch token are rejected before IPC — missing and wrong token
  ✓ token-authenticated ping from the packaged Tauri origin succeeds — round-trip 5.4 ms
  ✓ structured JSONL logs are written without the launch token — 1 file(s)

Phase 10 offline acceptance passed (5 checks).
```

(The README/verification wording records these observed numbers; re-running on
another machine will print that machine's timings.)

## 2. Hardening evidence

- **Strict CSP.** `tauri.conf.json` keeps `default-src 'self'`,
  `script-src 'self' 'wasm-unsafe-eval'` (local MediaPipe WASM), scoped
  `connect-src` to self/local dev websockets, and adds `object-src 'none'`,
  `base-uri 'self'`, `frame-ancestors 'none'`. No remote scripts, `unsafe-eval`
  or `unsafe-inline` scripts.
- **Minimal capabilities.** `capabilities/default.json` applies only to
  `main` and `assistant` and grants exactly `core:default`,
  `core:window:allow-start-dragging`, `global-shortcut:default` and
  `autostart:default`. No filesystem/shell/http/process/dialog/clipboard/path
  permissions or wildcards.
- **Local media assets.** `useGestureStore` uses `/mediapipe/wasm` and
  `/mediapipe/hand_landmarker.task`; `tools/prepare-vision-assets.mjs` copies
  WASM from the installed `@mediapipe/tasks-vision` package into
  `apps/desktop/public/mediapipe` and contains no URLs.
- **AI/generated code is data.** Command schema validation is strict
  (`additionalProperties: false`), generated Zod uses strict objects and a
  discriminated union of data-only actions (no `RUN_CODE`/`EVAL`/`EXEC`), and
  the Action Engine re-validates every envelope before applying. Malformed AI
  output tests prove rejection without mutation.
- **Logging privacy and rotation.** JSON lines with time/level/module/msg and
  module tags; `RotatingFile` rotates on UTC day change or 5 MB record limit and
  prunes at 14 days / 30 files. API keys/launch tokens never reach the logger
  (phase 8 acceptance scans logs/files); voice transcripts are logged only when
  `debugLogTranscripts` is explicitly enabled, otherwise only character counts.
- **No telemetry.** No remote logging/analytics paths were added; all tests
  and the acceptance script run offline.

## 3. Renderer/quality evidence and departure from 9.2

Implemented and unit-tested:

- Incremental `planSceneSync`: unchanged objects keep buffers, transforms only
  update position/rotation/scale/name, changed geometry/selection rebuilds only
  that object, removals dispose resources, section overlays rebuild only on
  geometry/removal or section-state change.
- `AdaptiveQuality`: auto averages 45 frames, ignores >200 ms gaps, degrades
  when average >26 ms through pixel ratio ×1 → ×0.75 → ×0.55 → overlays off;
  manual tiers `auto/high/medium/low`; `low` starts the renderer with
  `antialias: false`, caps pixel ratio and hides overlays; `medium` caps ratio
  at 1.25. Selection persists in `jervis.quality`; viewport shows a quality
  selector and resolved label.
- Curve meshes with no triangles keep feature edges visible when overlays are
  hidden.

Documented gap: section 9.2 lists pixel ratio → antialiasing → tessellation →
overlays. WebGL MSAA is fixed at context creation, so live auto-toggle of AA
was not implemented (manual `low` disables it at startup), and automatic
tessellation reduction was deliberately not added because stored resolution
drives topology, measurements and exports (resolution remains a user command).
The auto ladder therefore covers pixel ratio and overlays only.

## 4. Section 19 performance budgets — status

| Budget | Status in this environment | Evidence / limit |
| --- | --- | --- |
| 60 fps with ~100k triangles on target laptop | **Not verified** | No target GPU/display session here. Incremental sync/adaptive quality implemented and unit-tested; no real WebGL frame timing was captured. Needs a target-laptop GPU profile/manual session. |
| Local command text → visible result < 100 ms | **Partially verified** | Offline grammar + schema validation + Action Engine pipeline benchmark median/p95 < 100 ms in Node (`phase10.performance.test.ts`); visible GPU paint is not included and was not measured on target hardware. |
| Hand movement → screen update < 80 ms | **Not verified** | No camera/MediaPipe hardware or display latency measurement; recorded traces and incremental transform sync are tested offline only. |
| Wake word → listening indicator < 500 ms | **Not verified** | No physical microphone/wake-word model run in this phase; phase 7 fixture/voice tests cover state transitions, not hardware latency. |
| Spoken grammar command → result < 1.5 s after speech | **Partially verified offline** | Local grammar/Action Engine pipeline benchmark is far under budget in Node; live Vosk/whisper STT timing and audio end-pointing were not measured. |
| Cold start → usable window < 3 s | **Partially verified** | Go sidecar ready line observed in ~294–476 ms across runs on this machine via `verify-phase10.mjs`; full Tauri/WebView first usable paint was not measured. |
| Idle CPU with wake word active < 5 % of one core | **Not verified** | No tray/wake-word runtime CPU measurement here. Renderer remains render-on-dirty (no idle animation frame loop); this does not prove wake-word CPU. |
| Memory idle in tray < 300 MB | **Not verified** | No tray app process memory measurement in this headless environment. |
| Installer works on a clean machine | **Not verified in phase 10** | `pnpm build` succeeded; `pnpm tauri:build`/MSI and a clean-machine install were not repeated. Phase 7 packaged evidence remains the latest for the installer path. |

## 5. Offline invariants rechecked

- No network or Go AI module is needed for all phase 10 tests and the offline
  readiness/logging acceptance script.
- Every scene change remains a schema-validated, undoable command through the
  Action Engine; malformed AI/envelope inputs cannot mutate scene/history.
- Geometry remains pure TypeScript and topology-derived; renderer sync/quality
  policies are pure TypeScript modules tested without WebGL.
- Millimetre storage/conversion and registry TS/Go alignment are unchanged;
  `pnpm codegen` was not needed for phase 10 and generated schema files remain
  aligned.
- Logs never contain API keys or launch tokens; transcript text stays behind
  explicit debug opt-in.

## 6. Remaining limits

- Live Gemini, physical microphone/speaker/camera, Windows Credential Manager
  live key usage, target-laptop GPU/CPU/memory budgets and clean-machine MSI
  installation remain unverified as recorded above and in phases 7–9.
- Headless renderer snapshots are a deterministic software raster of the real
  Three.js scene graphs/materials, not GPU framebuffer captures.
- Adaptive quality is intentionally partial versus section 9.2 (no live MSAA
  toggle/automatic tessellation); see ADR 0010 and section 3 above.
