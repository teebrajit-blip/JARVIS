# Phase 3 verification record

- **Date:** 2026-12-13
- **Phase:** 3 (rendering and first geometry)
- **Verdict:** passed. The roadmap gate — cube, sphere and Möbius band with
  transparency, vertices, edges and diagonals, and no artefacts on the Möbius
  band — passes in the browser harness and in the packaged desktop app.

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

`pnpm test:phase3` runs the pure generator suite and the renderer build suite:

```
Test Files  2 passed (2)
     Tests  21 passed (21)
```

The geometry suite checks exact topology and measurements:

| Object | Checks |
| --- | --- |
| Cube | 8 corners, 6 quad faces, 12 triangles, 12 feature edges, Euler 2, exact area/volume, 12 face + 4 body diagonals |
| Sphere | closed genus-0 mesh, Euler 2, area/volume within tessellation error, no diagonals |
| Cylinder | closed mesh, Euler 2, analytic side+cap area and volume |
| Cone | closed mesh, Euler 2, analytic lateral+base area and volume |
| Torus | Euler 0, 64 × 24 quads, analytic area/volume, one diagonal per quad |
| Möbius band | one watertight twisted sheet, Euler 0, one closed boundary cycle (192 feature edges), no volume, one diagonal per quad |
| Pentagon | 5 corners in `z = 0`, one polygon face, 5 feature edges, 5 face diagonals |
| Registry | every registered type produces finite positions, valid indices and edges |

The renderer suite checks the Three.js mapping: a cube keeps 8 shared
positions and 12 triangles; translucent objects become transparent,
double-sided and non-depth-writing; feature edges, diagonals and instanced
vertices get the expected counts and draw in the post-surface overlay pass; the
Möbius band stays double-sided with 192 rim edges and 768 mesh diagonals;
disabled overlays are absent; disposal detaches the group.

## 2. Unit tests, static checks and regressions

| Command | Result |
| --- | --- |
| `pnpm test` | 79 Vitest tests in 8 files pass; Go unit tests pass |
| `pnpm test:phase3` | 21 tests in 2 files pass |
| `pnpm typecheck` | clean across schemas, geometry, scene, commands, renderer, interaction, vision, assistant and the desktop app |
| `pnpm build` | strict `tsc --noEmit` + Vite production bundle (Three.js split into its own chunk) |
| `pnpm test:phase1` | 11/11 checks still pass against the rebuilt core |
| `pnpm test:phase2` | 2/2 acceptance tests still pass |

The Vitest files added this phase:

- `packages/geometry/src/generators.test.ts` — 15 tests: cube, sphere,
  cylinder, cone, torus, Möbius, pentagon, registry generation, shading and
  tessellation.
- `packages/renderer/src/build.test.ts` — 6 tests: geometry conversion,
  materials, overlays, Möbius double-sidedness, hidden overlays, disposal.

## 3. Running UI walkthrough

`pnpm dev` (real Go core + Vite), opened at `http://127.0.0.1:1420` in
Chromium with WebGL 2:

1. Fresh load: `OBJECTS 0`, `HISTORY 0 / 0`, viewport empty state “Nothing
   drawn yet”, `WebGL · millimetres` in the header. Phase 1 IPC still shows
   `ws://127.0.0.1:7900/ws`, `Connected to core` and `event:status`.
2. `create a cube`, then `show vertices` and `show diagonals`:
   - 8 white vertex handles, the 12 feature edges and 16 diagonals
     (12 face + 4 body) are drawn over the surface;
   - the cube is flat-shaded; diagonals remain readable through the solid.
3. `make it transparent`: the surface becomes 50 % opaque, double-sided and
   depth-write-free; the grid and the cube's back faces show through in the
   correct back-to-front order. The row badge reads `50% opaque`.
4. `create a sphere` and make both objects transparent: the sphere inside the
   cube is shaded smoothly and both translucent surfaces blend without black
   patches or inverted ordering.
5. `create a Möbius band`: a single continuous band with one half twist, drawn
   double-sided. Orbiting above and below it shows no seam gap, no doubled
   seam vertex and no culling holes on either face. Feature edges trace the
   continuous rim.
6. With all overlays on, the Möbius band shows 768 mesh diagonals (one per
   quad cell) and 864 vertex handles; the rim is 192 feature edges.
7. Clicking the middle of the band selects it (`1 selected`, brighter surface
   and edge colour). The selection does **not** add a history entry. Ctrl-click
   extends the selection; clicking empty space clears it.
8. Undo/redo: the Scene buttons take `HISTORY 8 / 0` → `7 / 1`; with focus
   outside the command input, **Ctrl+Z** takes `7 / 1` → `6 / 2` and
   **Ctrl+Shift+Z** returns `7 / 1`, with objects reappearing and disappearing.
9. `delete` removes the selected object and the empty state returns;
   `HISTORY` still records the deletion.
10. The remaining generators were created and deleted in turn — sphere,
    cylinder, cone, torus, pentagon — each producing one object, a valid
    mesh and no console error. The torus is smooth-shaded and visibly closed.
11. Browser console: no errors or unhandled rejections at any point.

## 4. Invariants exercised

| Invariant | How phase 3 respects it | Evidence |
| --- | --- | --- |
| 2. One scene store | `Viewport` reads `document`/`selection` from `useSceneStore`; picking calls `select`, never mutates a document | `Viewport.tsx`; picking a band left `HISTORY` unchanged |
| 3. Every change is a command and undoable | meshes are derived; appearance changes still flow through the command engine and patch history | `pnpm test:phase2`; button and keyboard undo/redo walkthrough |
| 4. Renderer is a pure view | `packages/renderer` imports no store; it receives a `SceneDocument` snapshot and reports clicks through a callback | `view.ts`, `build.ts`, code review |
| 7. Validate at every trust boundary | the scene schema is unchanged; the renderer treats documents as read-only; commands remain Zod-validated | `pnpm test`; schema files untouched |
| 8. Versioned artifacts | `schemaVersion: 1`; tessellation counts are internal registry defaults, so no scene migration | `scene.schema.json`; ADR 0003 |
| Units | parameters, positions, camera, grid and marker sizes are millimetres; the viewport is labelled `millimetres` | generator tests, UI |
| Selection outside history | selecting a surface updates UI state only | `store.test.ts`; picking walkthrough |

## 5. Residual risks and limits

- **Tessellation is internal.** `uSegments`/`vSegments` are registry defaults,
  not stored parameters, because `ParamValue` is length-only. The phase 9
  parametric editor must extend the scene schema before exposing resolution.
- **No BVH yet.** Picking ray-casts every surface; meshes are a few thousand
  triangles in phase 3, but `three-mesh-bvh` belongs with large scenes.
- **Views rebuild on every commit or selection change.** This is simple and
  fast at phase 3 scale; per-object diffing belongs with the geometry worker.
- **Transparency is object-sorted, not per-triangle.** Nested and intersecting
  translucent surfaces blend acceptably here; weighted blended order-independent
  transparency is the fallback if scenes grow complex.
- **The viewport needs WebGL.** If the renderer cannot start, the UI shows a
  message and the scene/history panels keep working.
- **No transforms yet.** Objects are created at the origin, so multi-object
  walkthroughs overlap; move/rotate/scale commands arrive with phase 4.
- **Keyboard undo requires focus outside a text input.** This is intentional
  so text editing keeps its native undo; the Scene buttons always work.
- **No persistence.** Reloading resets the scene; save/load is phase 5.
- **Tauri's IPC custom protocol is blocked by the current CSP.** The shell
  falls back to `postMessage` and logs the known warning plus two CSP entries;
  the Go WebSocket is unaffected. Allow `ipc: http://ipc.localhost` in
  `connect-src` if the custom protocol path is preferred.

## 6. Packaged desktop app

`pnpm tauri:build` rebuilt the sidecar, the release binary and the MSI from the
final sources:

```
Finished `release` profile [optimized] target(s) in 3m 35s
Built application at: apps\desktop\src-tauri\target\release\jervis.exe
Finished 1 bundle at:
  ...\bundle\msi\Jervis_0.1.0_x64_en-US.msi (7.91 MiB)
```

`target\release\jervis.exe` (3.49 MiB, built 08:55:54) was launched with
`WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9333` and driven
over CDP against the embedded `http://tauri.localhost/` page. The canvas
reported **WebGL 2.0 (OpenGL ES 3.0 Chromium)** at 804 × 440 CSS pixels.

| Step | Observed |
| --- | --- |
| launch | `Title: Jervis`, core `v0.1.0`, `SOCKET OPEN`, `OBJECTS 0`, `HISTORY 0 / 0`, empty viewport |
| `create a cube` | 1 object, `HISTORY 1 / 0`, framed in the viewport |
| `show vertices`, `show diagonals` | `HISTORY 3 / 0`; 8 handles, 12 feature edges and 16 diagonals visible |
| click the cube | `1 selected`; `HISTORY 3 / 0` unchanged |
| `make it transparent` | `HISTORY 4 / 0`; 50 % opaque, double-sided, sorted behind the overlays |
| orbit drag | camera rotates through a real pointer drag without selecting or changing history |
| `delete all` + `create a Möbius band` | empty state then 1 band, `HISTORY 6 / 0` |
| `show vertices`, `show diagonals` | `HISTORY 8 / 0`; continuous band, 864 handles, 192 rim edges and 768 diagonals |
| `make it transparent` | `HISTORY 9 / 0`; translucent band, no seam gap or culling holes from above or below |
| `undo` / `redo` | `HISTORY 8 / 1` then `9 / 0`; the transparency badge disappears and returns |
| `delete` | empty state returns; the deletion is recorded in history |

Nine PNG frames were captured over CDP (`phase3-cube`, `-cube-overlays`,
`-cube-transparent`, `-cube-orbit`, `-mobius`, `-mobius-overlays`,
`-mobius-transparent`, `-mobius-orbit`, `-empty`) and inspected. They show the
same rendering as the browser harness, including the stitched Möbius seam and
the overlay pass on top of translucent surfaces.

There were no uncaught exceptions and no rendering errors. The console carried
the known Tauri IPC bootstrap noise: the explicit CSP blocks
`http://ipc.localhost/ipc_endpoint`, so Tauri falls back to `postMessage`
(one warning and two CSP log entries). The Go core was unaffected and stayed
connected (`SOCKET OPEN`, `CORE v0.1.0`), exactly as in phase 2.

## 7. How to reproduce

```powershell
pnpm install
pnpm test:phase3   # geometry generators + renderer build mapping
pnpm test          # all Vitest + Go tests
pnpm typecheck     # every workspace package
pnpm test:phase1   # IPC regression
pnpm test:phase2   # scene/history regression
pnpm dev           # then create, orbit and pick objects in the browser
```

For the native window, `pnpm tauri:dev` or install the MSI from
`apps/desktop/src-tauri/target/release/bundle/msi/`.
