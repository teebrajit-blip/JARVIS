# Phase 4 verification record

- **Date:** 2026-12-13
- **Phase:** 4 (local grammar, mouse/touchpad, properties panel)
- **Verdict:** passed. First-milestone steps 1–7 run fully offline in the browser
  harness and in the packaged desktop app: launch, create a Möbius band by
  command, rotate it, change transparency, show vertices and edges, and edit it
  in the properties panel. A real pointer drag rotates the selected band and
  coalesces into one undoable history entry.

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

`pnpm test:phase4` runs the grammar, engine, interaction and app-store suites:

```
Test Files  4 passed (4)
     Tests  69 passed (69)
```

| Suite | Checks |
| --- | --- |
| `grammar.test.ts` | New transform phrases: rotate/turn/spin, degrees, axes, direction words, scale factor/percent/words, move directions in mm/cm/m, reset rotation, and no collision with appearance verbs |
| `engine.test.ts` | Relative and absolute `TRANSFORM`, angle wrapping, numbered names, ambiguity, validation, and `sessionId` coalescing |
| `index.test.ts` | One owner per resource, priority, equal-priority refusal, renewal, timeout expiry, click vs drag, drag→degrees |
| `useSceneStore.test.ts` | Panel-style `dispatch` for params, transform and appearance; undo; one entry per pointer drag |

The full suite is green:

```
pnpm test      Test Files 9 passed, Tests 104 passed; Go ipc tests ok
pnpm typecheck exit 0
```

Regression gates:

```
pnpm test:phase1  Phase 1 acceptance PASSED (11 checks)
pnpm test:phase2  Test Files 1 passed, Tests 2 passed
pnpm test:phase3  Test Files 2 passed, Tests 21 passed
```

## 2. Offline first-milestone walkthrough (browser harness)

`pnpm dev` started the real Go core on `ws://127.0.0.1:7900/ws` and Vite on
`http://127.0.0.1:1420`. The status bar showed `CORE v0.1.0`, `SOCKET OPEN`,
`NETWORK Loopback only` and `AI Offline` throughout. Steps 1–7:

1. **Launch.** Empty viewport, `OBJECTS 0`, `HISTORY 0 / 0`, no console errors.
2. **Create.** `create a Möbius band` produced one object, framed in the
   viewport, with `HISTORY 1 / 0` and the core still connected.
3. **Rotate.** `rotate the Möbius band 30 degrees around the y axis` added one
   history entry. Selecting the band showed `Rotation Y = 30` in the panel.
4. **Transparency.** `make it transparent` set the row badge to `50% opaque`,
   one history entry, double-sided and depth-write-free as in phase 3.
5. **Vertices and edges.** `show vertices` added handles and one history entry;
   `show edges` was accepted (edges are on by default, so it correctly made no
   new entry). The scene row read `vertices edges`.
6. **Select.** Clicking the band selected it (`1 selected`), opened the
   properties panel, and left `HISTORY 4 / 0` unchanged.
7. **Properties panel.** The panel showed only the Möbius band's controls:
   rotation, position (mm), scale, `width` and `radius` (mm), opacity,
   wireframe, vertices, edges and diagonals. Editing `Rotation Y` to `60`
   created one history entry and rebuilt the view. Editing `width` to `60`
   created one entry and the scene row changed to `width 6 cm`.

No network request was made: the core is loopback-only and the assistant badge
stayed `AI Offline`.

## 3. Direct manipulation and coalescing

The packaged app was driven over CDP with trusted mouse events:

- A press on the selected band, 12 move events (130 px right, 50 px down) and
  a release changed the panel's rotation values and added **exactly one**
  history entry. The camera did not move during the object drag.
- `undo` returned the rotation to its pre-drag value in one step and left
  `HISTORY 6 / 1`; `redo` returned `7 / 0`.
- Dragging empty space still orbited the camera and did not create history.

The same coalescing rule is covered headlessly in `engine.test.ts` (three
session-scoped transforms → one entry, undo restores the original rotation) and
`useSceneStore.test.ts` (three dispatches with one session → one entry).

## 4. Invariants exercised

| Invariant | How phase 4 respects it | Evidence |
| --- | --- | --- |
| 1. AI never mutates the scene | only the local grammar and validated envelopes reach the engine; AI remains offline | status bar `AI Offline`; ADR 0004 |
| 2. One scene store | viewport, panel and scene list read `useSceneStore`; no second document | `Viewport.tsx`, `PropertiesPanel.tsx` |
| 3. Every change is a command and undoable | panel edits and pointer drags call `applyCommand`; no direct document writes | panel/pointer unit tests; packaged drag undo |
| 4. Renderer is a pure view | `@jervis/renderer` receives snapshots and exposes `pickAt`/`setControlsEnabled`; it never imports the store | `view.ts`; typecheck |
| 5. Validate at every trust boundary | `CommandEnvelopeSchema` re-validates pointer/panel envelopes; transform values are finite with positive scale | engine tests |
| 6. Offline-first | grammar, interaction and panel logic are local; no AI or network call in the walkthrough | `AI Offline`, loopback core |
| 7. Versioned artifacts | scene `schemaVersion` 1; `TRANSFORM` is additive and schema-generated TS/Go stay in sync | `command.schema.json`; codegen |
| 8. Properties show only defined controls | `objectType(...).params` and `hasDiagonals(...)` drive the panel; no diagonals switch for sphere/cylinder/cone | panel walkthrough; registry |
| Units | parameters in mm, rotation in degrees, camera in millimetres | panel labels; engine tests |
| Selection outside history | clicks and list selection call `SceneStore.select`; history is unchanged | browser walkthrough |

## 5. Packaged desktop app

`pnpm tauri:build` rebuilt the sidecar, the release binary and the MSI from the
final sources:

```
Finished `release` profile [optimized] target(s) in 3m 39s
Built application at: apps\desktop\src-tauri\target\release\jervis.exe
Finished 1 bundle at:
  ...\bundle\msi\Jervis_0.1.0_x64_en-US.msi (7.91 MiB)
```

`target\release\jervis.exe` (3.50 MiB / 3,665,920 bytes, built 09:22:18) was
launched with `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9333`
and driven over CDP against the embedded `http://tauri.localhost/` page. The
canvas reported **WebGL 2.0 (OpenGL ES 3.0 Chromium)** at 804 × 440 CSS pixels.

| Step | Observed |
| --- | --- |
| launch | `Title: Jervis`, core `v0.1.0`, `SOCKET OPEN`, `OBJECTS 0`, `HISTORY 0 / 0` |
| `create a Möbius band` | `OBJECTS 1`, `HISTORY 1 / 0`, band framed |
| `rotate the Möbius band 30 degrees around the y axis` | `HISTORY 2 / 0`; panel later shows `Rotation Y = 30` |
| `make it transparent` | `HISTORY 3 / 0`; `50% opaque` |
| `show vertices`, `show edges` | handles appear; row reads `vertices edges`; `HISTORY 4 / 0` |
| click the band | `1 selected`; `HISTORY 4 / 0` unchanged; panel opens |
| panel `Rotation Y` → 60 | `HISTORY 5 / 0`; surface rotates |
| panel `width` → 60 | `HISTORY 6 / 0`; row reads `width 6 cm` |
| drag selected band | rotation moved from `0 / 60 / 0` to `22.5 / 118.5 / 0`; `HISTORY 7 / 0` (one entry for the whole drag) |
| `undo` / `redo` | `HISTORY 6 / 1` then `7 / 0`; panel rotation returns to `60` then the dragged value |
| orbit empty space | camera moves; history unchanged |
| `delete all` | empty state returns |

PNG frames were captured over CDP (`phase4-created`, `-transparent`,
`-overlays`, `-properties`, `-panel-edited`, `-dragged`, `-orbit`, `-empty`)
and inspected. They show the single-band geometry after creation, the overlaid
vertices and rim on the translucent band, the command-backed panel values
(`Rotation Y 30`, `width 40`), the panel edited to `60` / `60`, and the band at
`22.5 / 118.5 / 0` after the pointer drag. The empty state returns after
`delete all`.

There were no uncaught exceptions and no rendering errors. The console carried
only the known Tauri IPC bootstrap noise (two CSP log entries and the
`postMessage` fallback warning); the Go core stayed connected (`SOCKET OPEN`,
`CORE v0.1.0`).

## 6. Residual risks and limits

- **Direct manipulation rotates only.** Translation and scale are available by
  typed command and in the panel; a transform gizmo belongs with phase 6.
- **One object at a time.** Only a selected surface can be dragged. `$all`
  commands and the panel can still edit the multi-selection read-only state.
- **Views rebuild per commit.** Pointer moves rebuild all object views. It is
  smooth at phase 4 scale; per-object diffing follows with the geometry worker.
- **No rename in the panel.** The command schema has no rename action; naming is
  phase 5 work.
- **Keyboard undo needs focus outside a text input.** Draft numeric fields
  intentionally keep native text undo; the Scene buttons always work.
- **No persistence.** Reloading resets the scene; save/load is phase 5.
- **The viewport needs WebGL.** If it cannot start, commands, history and the
  properties panel keep working.

## 7. How to reproduce

```powershell
pnpm install
pnpm test:phase4   # grammar, engine, leases and panel dispatch
pnpm test          # all Vitest + Go tests
pnpm typecheck     # every workspace package
pnpm test:phase1   # IPC regression
pnpm test:phase2   # scene/history regression
pnpm test:phase3   # geometry/rendering regression
pnpm dev           # create, rotate, drag and edit in the browser
```

For the native window, `pnpm tauri:dev` or install the MSI from
`apps/desktop/src-tauri/target/release/bundle/msi/`.
