# Phase 9 verification record

- **Date:** 2026-12-18
- **Phase:** 9 (library growth: 2D shapes, polyhedra, parametric editor,
  cross-sections and measurements)
- **Verdict:** passed with documented scope limits. All 25 v1.0 catalog shapes
  create, validate, render and undo/redo offline through the local grammar and
  Action Engine; 2D mode, resolution edits, duplication, cross-sections and
  topology measurements are covered by automated tests. Live Gemini, physical
  voice/hardware and the packaged Tauri installer were not re-verified in this
  phase and remain limited as recorded in phases 7–8.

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

## 1. Roadmap acceptance

`pnpm test:phase9` runs the phase 9 Vitest suites plus the affected Go packages:

| Suite | Checks |
| --- | --- |
| `packages/geometry/src/generators.test.ts` | Mesh/topology values for all 25 types, analytic volumes for Platonic solids and n-gonal prisms/pyramids, quad cells and Euler characteristics for Klein bottle/helicoid, capability-driven diagonals, registry completeness (25 types, 11 2D / 14 3D), defaults/ranges/equations. |
| `packages/geometry/src/measurement.test.ts` | Cube exact counts/area/volume/Euler, open-surface null volume, boundary length, distance/angle/perimeter helpers, mm→cm→m / mm²→cm²→m² / mm³→cm³→L→m³ formatting, topology-derived description. |
| `packages/geometry/src/section.test.ts` | Centre section of a cube produces a square of the expected perimeter on the plane, axis/offset honouring, grazing/out-of-bounds/degenerate cases, disabled sections empty, tessellated sphere slice stays on the plane with expected length. |
| `packages/commands/src/grammar.test.ts` | Offline phrases for all 25 creation shapes, measurements, 2D/3D switches, cross-section on/off/axis/offset with defaults, resolution counts/presets and guards against creation misparse, duplicate/copy/clone/named/directional offsets. |
| `packages/commands/src/engine.test.ts` | Duplicate copy naming/offsets and independence of params, appearance, resolution and baked mesh; `SET_RESOLUTION` merge/rejection on baked meshes; `SET_VIEW_MODE` and `SET_SECTION_PLANE` partial updates and undo; read-only `MEASURE` explanations without history/doc mutation; explanation preference preserved. |
| `packages/commands/src/phase9.acceptance.test.ts` | Creates all 25 shapes by local phrase, schema-validates each step, checks labels/types and 11 2D / 14 3D counts, unwinds all 25 undo entries and redoes; drives 2D mode, section plane, resolution, duplicate, read-only measurement and mode/section undo through commands. |
| `packages/renderer/src/build.test.ts` | Edge-only curve drawing via feature edges when triangle/edge overlays are hidden, double-sided non-orientable material, section overlay segment generation and null result when disabled/out of bounds. |
| `apps/desktop/src/state/useSceneStore.test.ts` | Measurement explanations are read-only and reachable through the store command path. |
| `core/internal/ai` | Prompt includes the expanded 25-type registry and all phase 9 command actions; schema validation. |
| `core/internal/schema` | Accepts valid `DUPLICATE_OBJECT`, `SET_RESOLUTION`, `SET_VIEW_MODE`, `SET_SECTION_PLANE`, `MEASURE` payloads and rejects malformed ones; `ResolutionPatch`, optional `viewMode`/`section`. |
| `core/internal/ipc` | Existing IPC behaviour still passes with the regenerated schemas/registry. |

The full suite and typecheck are green:

```
pnpm test       Test Files 26 passed, Tests 250 passed; all Go packages ok
pnpm typecheck  exit 0 (all workspace packages and the desktop app)
pnpm build      frontend production build succeeded
```

`pnpm test:phase9:acceptance` runs only the phase 9 schema-validated scenario:

```
vitest run packages/commands/src/phase9.acceptance.test.ts --reporter=verbose
✓ creates all 25 v1.0 shapes offline, schema-valid and undoable
✓ drives 2D mode, sections, resolution, duplication and measurements through commands
```

## 2. Offline evidence

- **No network or AI module is needed.** Every phase 9 test creates, edits,
  duplicates, measures and undoes through `parseLocalCommand` +
  `applyCommand`; measurements and explanations come from topology and the
  local registry. Neither the phase 9 suites nor `pnpm test` call the Gemini
  provider.
- **One command path.** 2D mode, section plane, resolution, duplication and
  measurement all pass through schema-validated actions and the Action Engine;
  undo/redo is asserted for each scene-mutating action. Measurements return an
  `Explanation` and leave document and undo depth byte-identical.
- **Topology-derived results.** The acceptance test checks a 4 cm × 2 cm
  rectangle reports 8.0 cm² and open-surface status; geometry tests compare
  generator volumes/areas against analytic formulas or exact expected counts.
- **Registry alignment.** `pnpm codegen` reports 10 schemas, 53 defs and 8
  roots regenerated into TS/Zod, Go schema and JSON copies, plus
  `core/internal/ai/registry.generated.json`; the Go AI prompt test asserts the
  registry and new action vocabulary are present.
- **Curves and sections render without surfaces.** Renderer tests confirm a
  triangle-less parabola/hyperbola still emits feature-edge geometry, and a
  section overlay is built from world-space triangle intersection segments
  (and omitted when disabled or outside the mesh bounds).

## 3. Invariants exercised

- **Offline-first.** All 25 catalog shapes and every phase 9 command are
  resolved locally with no network, key or Gemini module; local grammar runs
  before any AI path.
- **Commands and undo.** 2D view mode, cross-sections, resolution edits and
  duplication are undoable `SceneDocument` changes; every resulting document
  validates against the generated scene schema.
- **Pure geometry.** `@jervis/geometry` generators, measurements and sections
  import no React, Three.js or DOM code and are tested in Node/Vitest.
- **Millimetre storage.** Commands accept mm/cm/m/in and store millimetres; the
  rectangle command `width 4 cm height 2 cm` stores `{ value: 40, unit: "mm" }`
  and `{ value: 20, unit: "mm" }`.
- **Read-only AI/measure boundary.** Measurements and explanations never mutate
  the scene or history; AI still only returns validated envelopes applied by the
  Action Engine.
- **Registry single source.** TS registry, Go schema and embedded Go registry
  are generated from shared sources and kept aligned by tests/codegen.

## 4. Scope and environment limits

- **Catalog definition.** The architecture says "Full v1.0 shape list" but does
  not enumerate shapes; the verified catalog is the documented 25-type working
  definition (11 2D + 14 3D). Adding more is a registry entry plus generator and
  tests, not an architectural change.
- **Cross-sections are inspection overlays.** They intersect triangles and draw
  segments; they do not clip/cap solids or alter exports/measurements. CSG
  sectioning is out of scope for this phase.
- **2D tools.** 2D mode provides the locked orthographic camera, XY-only
  grid-snapped dragging and topology-derived selection annotations (bounds,
  perimeter/area/volume, corner angle). There is no standalone annotation
  placement/editing tool, freehand sketch tool or adaptive viewport-based curve
  clipping; curves use their explicit `domain`.
- **Resolution presets and curves.** Prism/pyramid side count is driven by
  `uSegments`. Curves are sampled polylines with zero surface area and null
  volume, rendered from feature edges.
- **No real-core phase 9 acceptance script.** Phase 9 changes schema, registry
  and prompt data only in Go; a dedicated `verify-phase9.mjs` against a built
  core binary was not added. Go schema/AI/IPC unit tests and the offline Vitest
  acceptance test cover the changes. Existing `verify-phase8.mjs` was not
  re-run in this phase.
- **No packaged rebuild.** `pnpm build` (TypeScript + Vite production bundle)
  passed; `pnpm tauri:build`, the MSI installer and an on-device UI session were
  not repeated for phase 9. Phase 7 packaged evidence and phase 8 live-service
  limits remain the latest for those paths.
- **External services/hardware.** Live Gemini quota/network/model quality, real
  Windows Credential Manager keys, physical microphone/speaker, live Vosk and
  MediaPipe camera hardware were not exercised here; all phase 9 features work
  without them.
