# Phase 2 verification record

- **Date:** 2026-12-13
- **Phase:** 2 (scene, command pipeline, history)
- **Verdict:** passed. The roadmap gate — type “create a cube”, then “undo”,
  then “redo” — works headlessly and in the running UI, and phase 1 remains
  green.

## Environment

| Component | Version |
| --- | --- |
| Windows | 11 (x64) |
| Node.js | 26.13.1 |
| pnpm | 12.29.0 |
| Go | 1.27.4 windows/amd64 |
| Rust | 1.100.1, stable-x86_64-pc-windows-msvc |
| Tauri | 2.13.0 (wry 0.58, WebView2) |
| Zod | 4.6.7 (generated validators) |
| Immer | 11.2.14 (patches) |
| Vitest | 3.2.7 |
| Vite | 6.4.6 |

## 1. Roadmap acceptance

`pnpm test:phase2` runs `packages/commands/src/acceptance.test.ts`:

```
✓ phase 2 acceptance > creates a cube from text, undoes it, and redoes it
✓ phase 2 acceptance > keeps the document schema-valid and every change undoable
Test Files  1 passed (1)
     Tests  2 passed (2)
```

The first test types `create a cube`, asserts one object named `Cube` with
`sideLength = 50 mm`, types `undo` and asserts an empty scene with redo
available, then types `redo` and asserts the cube returns.

The second test runs six commands (create cube, create Möbius band, create a
12 cm sphere, make it transparent, show diagonals on the cube, delete the
sphere), parses the document against the generated scene schema after every
step, undoes all six entries one by one, and redoes them all — checking schema
validity at every hop and that undo depth is restored.

## 2. Unit tests and static checks

| Command | Result |
| --- | --- |
| `pnpm test` | 58 Vitest tests in 6 files pass; Go unit tests pass |
| `pnpm typecheck` | clean across schemas, geometry, scene, commands, renderer, interaction, vision, assistant and the desktop app |
| `pnpm build` | strict `tsc --noEmit` + Vite production bundle build |
| `pnpm test:phase1` | 11/11 checks still pass against the rebuilt core |
| `go vet ./...` / `gofmt -l .` | unchanged from phase 1 (no Go edits this phase) |

The Vitest files are:

- `packages/scene/src/store.test.ts` — 9 tests: commit/undo/redo, exact patch
  replay, no-op commits, redo clearing, drag coalescing, selection pruning,
  load reset, schema rejection.
- `packages/commands/src/grammar.test.ts` — 24 tests: normalisation, create
  phrases, units, number words, multi-parameter and longest-keyword parsing,
  accented names, appearance, deletion, undo/redo, punctuation, no-match.
- `packages/commands/src/engine.test.ts` — 17 tests: unit conversion, unique
  names, atomic rollback, unknown types, range checks, `$selected`/`$last`/
  `$all`, accented name lookup, parameter updates, grouped multi-action
  entries, deletion, envelope rejection, `CLARIFY`, empty scene.
- `packages/commands/src/acceptance.test.ts` — 2 tests (the gate above).
- `apps/desktop/src/state/useSceneStore.test.ts` — 3 tests: command-bar API,
  no-match messaging, selection driving the next appearance command.
- `apps/desktop/src/lib/ipc/client.test.ts` — 3 phase 1 tests, including
  reconnect across a core restart.

## 3. Running UI walkthrough

`pnpm dev` (browser harness: real Go core + Vite), opened at
`http://127.0.0.1:1420`:

1. Fresh load: status bar shows core **Ready**, `CORE v0.1.0`, `OBJECTS 0`,
   `HISTORY 0 / 0`; the scene panel shows “The scene is empty”.
2. Typed `create a cube`:
   - `OBJECTS 1`, `HISTORY 1 / 0`;
   - row `Cube · CUBE · side length 5 cm · edges`;
   - history chip `create a cube`; message `Created Cube.`
3. Typed `create a cube of side 5 cm`:
   - `OBJECTS 2`, `HISTORY 2 / 0`;
   - rows `Cube` and `Cube 2`, both `side length 5 cm`.
4. Clicked the first row (`1 selected · clear`), then typed
   `make it transparent`:
   - the first row gains `50% opaque`; the second row stays opaque;
   - `HISTORY 3 / 0`; history chip `make it transparent`.
5. Pressed **Ctrl+Z** with focus outside a text field: the `50% opaque` tag
   disappears (appearance undone).
6. Pressed **Ctrl+Shift+Z**: the tag returns and the command bar reports
   `Redid “make it transparent”.`
7. Browser console: no errors or unhandled rejections at any point.

The IPC panel continued to show `ws://127.0.0.1:7900/ws` and the activity log
showed `Connected to core`, so the scene UI and the phase 1 transport ran in
the same window.

## 4. Invariants exercised

| Invariant | How phase 2 respects it | Evidence |
| --- | --- | --- |
| 2. One scene store | `SceneStore` owns the document; the UI reads snapshots and calls commands | `store.test.ts`, `useSceneStore.test.ts` |
| 3. Every change is a command and undoable | only `applyCommand` mutates through `commit`; every commit stores patches | `engine.test.ts`, acceptance test |
| 4. Renderer is a pure view | no renderer exists yet; the scene list only reads the document | scene panel takes `document` as input |
| 7. Validate at every trust boundary | envelope Zod-validated in `applyCommand`; document Zod-validated after commit, undo, redo and load | `engine.test.ts` (“rejects a malformed envelope”), `store.test.ts` (“rejects an invalid document”) |
| 8. Versioned artifacts | `schemaVersion: 1` on documents and command envelopes; object registry is the type vocabulary | generated schemas, `scene.schema.json`, `command.schema.json` |
| Units | commands accept mm/cm/m/in; engine stores millimetres | `engine.test.ts` (“converts command units”) |
| Selection excluded from history | selection lives beside the document and is pruned | `store.test.ts` (“keeps selection out of history”) |

## 5. Residual risks and limits

- **History is unbounded.** Every commit adds an entry (with patches). A cap,
  snapshot compaction or operation log belongs with persistence in phase 5.
- **No persistence yet.** Reloading the window resets the scene; project save
  and load are phase 5.
- **No renderer or generators.** Objects are stored and listed but not drawn;
  `packages/geometry` registers defaults, ranges and capabilities only.
  `generate(params)` and tessellation parameters arrive in phase 3.
- **Parameter schema is length-only.** `ParamValue` requires a unit, so counts
  such as `uSegments` cannot be stored yet. Phase 3 must extend the schema
  before generators need them.
- **Grammar coverage is deliberately narrow.** Create, size, appearance
  (opacity, wireframe, vertices, edges, diagonals), delete, undo and redo are
  supported. Anything else is a no-match and changes nothing; the Gemini
  fallback is phase 8.
- **Mixed history envelopes.** An envelope that mixes `UNDO`/`REDO` with later
  invalid actions can leave the earlier history operation applied. The local
  grammar never emits such envelopes; the phase 8 AI adapter must normalise to
  one intent per envelope or validate before executing history actions.
- **No rename or reorder UI.** Names are derived from registry labels with
  numeric suffixes; renaming is a future command, not a direct mutation.
- **Headless tests run in Node, not WebView2.** The browser walkthrough and the
  packaged check in section 6 cover the real Chromium/WebView2 DOM behaviour.

## 6. Packaged desktop app

`pnpm tauri:build` rebuilt the release binary and the MSI from the final
sources (including the trailing-punctuation normalisation):

```
Finished `release` profile [optimized] target(s) in 3m 22s
bundle\msi\Jervis_0.1.0_x64_en-US.msi (7.78 MiB)
```

`target\release\jervis.exe` was launched with WebView2 remote debugging and
driven over CDP against the embedded `http://tauri.localhost/` page:

| Step | Observed |
| --- | --- |
| launch | `Title: Jervis`, URL `http://tauri.localhost/`, core `v0.1.0`, `event:status core=ready v0.1.0` |
| `create a cube` | 1 object, `HISTORY 1 / 0`, row `Cube · CUBE · side length 5 cm · edges`, `Created Cube.` |
| `undo` | 0 objects, `HISTORY 0 / 1`, `Undid “create a cube”.` |
| `redo` | 1 object, `HISTORY 1 / 0`, `Redid “create a cube”.` |
| `create a cube of side 5 cm` | 2 objects, both `side length 5 cm`, `Cube` / `Cube 2` |
| select row 1, `make it transparent` | `1 selected`, only the first row gains `50% opaque`, `HISTORY 3 / 0` |
| `undo` | tag gone, `HISTORY 2 / 1`, `Undid “make it transparent”.` |
| `redo` | tag back, `HISTORY 3 / 0`, `Redid “make it transparent”.` |

There were no uncaught exceptions. The console contained one known benign
warning from Tauri's IPC bootstrap — “IPC custom protocol failed, Tauri will now
use the postMessage interface instead” — and the core socket still connected
normally (`Connected to core`, `event:status`).

## 7. How to reproduce

```powershell
pnpm install
pnpm test:phase2   # roadmap gate, headless
pnpm test          # all Vitest + Go tests
pnpm typecheck     # every workspace package
pnpm test:phase1   # IPC regression
pnpm dev           # then use the command bar in the browser
```

For the native window, `pnpm tauri:dev` or install the MSI from
`apps/desktop/src-tauri/target/release/bundle/msi/`.
