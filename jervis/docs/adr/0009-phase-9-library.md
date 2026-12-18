# ADR 0009 — Phase 9 shape library, 2D mode, sections and measurement

- **Status:** accepted
- **Date:** 2026-12-18
- **Phase:** 9 (library growth: 2D shapes, polyhedra, parametric editor,
  cross-sections and measurements)
- **Related invariants:** 1 (AI never mutates the scene), 2 (one scene graph,
  units in millimetres, 2D planar objects), 3 (every change is a command and
  undoable), 5 (validate at every trust boundary), 6 (offline-first, pure
  geometry), 8 (measurements and geometry stay local)

## Context

Phase 9's roadmap gate is: "Full v1.0 shape list". The architecture
(sections 6.3–6.8 and 9) requires:

- 2D shapes to be `dimension: 2` planar objects in the XY plane at `z = 0`;
- 2D mode to switch to an orthographic camera locked to that plane and enable
  2D-only tools such as angle/length annotations and snapping to the grid;
- unbounded curves (`parabola`, `hyperbola`) to carry an explicit domain and be
  clipped;
- every built-in type to have a registry entry with stored parameters, ranges,
  defaults, capabilities, explanations, equations and a pure generator;
- tessellation counts to become user-editable (the "parametric editor");
- cross-sections to be computed in pure geometry;
- measurements (lengths, angles, areas, volumes, surface areas) to come from
  topology, never from rendered pixels;
- geometry to remain pure TypeScript (no React, Three.js or DOM) and every
  scene change to pass through a validated, undoable command.

The architecture does not enumerate a concrete v1.0 shape list, so this phase
fixes one in the shared registry and documents it as the working definition.
Choices left open by the architecture:

- which 2D and 3D types make up the 25-type library;
- how 2D mode, the active cross-section and per-object resolution are stored
  so they remain undoable;
- how curves with no surface are represented in `IndexedMesh` and drawn;
- how unbounded curves are clipped;
- how prism/pyramid side counts are driven by resolution;
- how sections and measurements are surfaced without creating a second
  command path or touching history.

## Decision

1. **The registry defines a 25-type v1.0 catalog: 11 planar 2D shapes and 14 3D
   types.** `packages/geometry/src/registry.json` is the single source for
   labels, synonyms, parameter ranges/defaults, capabilities, shading,
   tessellation defaults, explanations, equations and generators.

   | Dimension | Types |
   | --- | --- |
   | 2D (11) | `triangle`, `square`, `rectangle`, `pentagon`, `hexagon`, `octagon`, `circle`, `ellipse`, `star`, `parabola`, `hyperbola` |
   | 3D (14) | `cube`, `sphere`, `cylinder`, `cone`, `torus`, `mobius`, `tetrahedron`, `octahedron`, `icosahedron`, `dodecahedron`, `prism`, `pyramid`, `klein`, `helicoid` |

   Every entry declares `dimension`, `shading`, `tessellation`, `capabilities`,
   `explanation`, `equations` and at least one bounded parameter. `pnpm codegen`
   copies the same registry to `core/internal/ai/registry.generated.json`, so
   the Go Gemini prompt advertises the full catalog and the grammar, properties
   panel, offline explanations and AI validation share one vocabulary.

2. **2D shapes are planar `z = 0` objects; 2D mode is an undoable view state.**
   All 2D generators place vertices in the XY plane and triangulate convex
   faces as fans while preserving `polyFaces` so face diagonals and polygon
   measurements work. `SceneDocument` gains an optional `viewMode` (`"2d"` or
   `"3d"`); `SET_VIEW_MODE` writes it as a normal command with history.
   `createSceneView` switches to a dedicated `OrthographicCamera` at `z = 5000`
   looking straight down the Z axis, disables orbit/rotate while keeping pan and
   zoom, and re-frames when the mode changes. In 2D mode, dragging a selected
   object moves it only in XY with `GRID_SNAP_MM = 10` snapping on a
   camera-plane drag; the object's Z stays fixed. The viewport shows a compact
   read-only annotation for the single selected object (bounds, perimeter or
   boundary length, surface area or volume, and the first polygon corner
   angle). No dedicated annotation placement tool is added; annotations are
   derived from topology and shown for the selection.

3. **Generators cover polygons, Platonic solids, prisms/pyramids and parametric
   surfaces with explicit capabilities.** `prism` and `pyramid` use
   `uSegments` as the number of sides around the Y axis, so resolution changes
   their polygon count as well as smoothness. `klein` is a closed non-orientable
   quad surface (`orientable: false`, rendered double-sided); `helicoid` is an
   open orientable quad strip with two boundary rims and null volume. Platonic
   solids keep polygon faces and analytic volumes; octahedron, dodecahedron and
   prism expose body diagonals; rectangle, pentagon, star etc. expose face
   diagonals. Capabilities decide which diagonal overlays exist, so unsupported
   controls stay hidden.

4. **Curves are edge-only meshes clipped by an explicit positive domain.**
   `parabola` and `hyperbola` generate sampled polylines with `indices` and
   `polyFaces` empty and non-empty `edges`/`featureEdges`. Their surface area is
   zero and `volume()` returns `null` (open surface / no enclosed volume).
   The renderer draws any mesh with no triangles but non-empty feature edges from
   those edges regardless of the edge overlay toggle; double-sided for
   non-orientable types. The `domain` parameter bounds both curves explicitly, so
   they are clipped by parameter rather than by viewport pixels.

5. **Resolution is per-object and rejected for baked meshes.** `SceneObject`
   gains optional `resolution: { uSegments, vSegments }`; schema patches allow
   `uSegments` 2–512 and `vSegments` 1–256. `SET_RESOLUTION` merges the patch
   over the object's current resolution or the registry defaults and is
   undoable; it throws a clear error on a baked `mesh` object (bake must be
   undone first). The local grammar accepts explicit counts ("set resolution to
   32", "u segments 48 v segments 16") and presets: high `128×32`, medium
   `64×16`, low `24×8`. Creation phrases mentioning resolution/segments are
   guarded so they still create objects. The properties panel exposes both
   sliders only for parametric objects.

6. **Cross-sections are pure geometry overlays driven by an undoable scene
   state.** `SceneDocument` gains optional `section: { enabled, axis, offset }`
   (axis `x | y | z`, offset in millimetres). `SET_SECTION_PLANE` accepts a
   partial update; omitted fields keep the current value, defaulting to
   `{ enabled: true, axis: "x", offset: 0 }` when no section exists yet. The
   engine rejects a no-op payload with no field and non-finite offsets.
   `sectionSegments(mesh, section)` intersects every triangle with the
   axis-aligned plane and returns deduplicated world/local line segments in
   millimetres. The renderer transforms each object's mesh into world space and
   draws the segments as overlay lines, plus an axis/offset control strip. The
   section is an inspection overlay: it does **not** clip, cap or modify object
   geometry or measurements.

7. **Measurements are computed from topology and read-only.** `measureMesh`
   reports vertex, triangle, edge, boundary-edge and polygon-face counts, Euler
   characteristic, surface area, volume (`null` for open surfaces), total unique
   edge length, boundary length and bounds. `distance`, `angleDegrees` and
   `polygonPerimeter` cover length, angle and perimeter queries; `formatLength`,
   `formatArea` and `formatVolume` switch mm → cm → m, mm² → cm² → m² and
   mm³ → cm³ → L → m³ at documented thresholds. The `MEASURE` action resolves
   one target through the normal target rules, returns a `measure` explanation
   with the formatted description and never commits history or mutates the
   document. Local grammar recognises "measure the …", "what is the area/volume
   of …", "how many vertices…", "how big is…", "show measurements…" and similar
   offline phrases; "what is the …" measurement phrasing is checked before
   generic explanations. The properties panel shows the same topology metrics
   and the geometry package exports them for other callers.

8. **Duplication is a first-class validated command.** `DUPLICATE_OBJECT` copies
   parameters, resolution, baked mesh arrays, appearance and rotation/scale,
   assigns a unique derived name (`"<name> copy"`, then `" copy 2"`, …) or an
   explicit name, and optionally offsets the copy in millimetres. The local
   grammar handles "duplicate/copy/clone/make a copy of …", optional
   "named/called …" and directional offsets ("5 cm right"). Copies are
   independent deep copies committed in one undoable transaction. This covers
   the "parametric editor" workflow of adjusting a copy without touching the
   source.

9. **Verification is offline through Vitest and Go unit tests.** Geometry tests
   cover every generator and analytic values, registry invariants, measurements,
   formatting and sections; grammar/engine tests cover all new phrases and
   validation paths; renderer tests cover curve and section overlays; desktop
   store tests cover read-only measurement explanations; Go schema tests cover
   acceptance and rejection of the new actions and fields; Go AI prompt tests
   cover the 25-type registry. `packages/commands/src/phase9.acceptance.test.ts`
   creates all 25 shapes offline, schema-validates every step and exercises
   undo/redo, 2D mode, sections, resolution, duplication and measurement
   end-to-end through `parseLocalCommand` + `applyCommand`. No dedicated
   real-core `verify-phase9` script was added; this phase changes no IPC
   transport or Go service logic beyond schema/registry/prompt updates.

## Consequences

- Every phase 9 feature works with no network, no Gemini module and no key;
  the local grammar resolves all new commands and measurements are rendered
  from topology.
- Adding or changing a shape is one registry entry plus a generator and tests;
  forgetting `pnpm codegen` leaves the Go prompt/schema stale, so generated
  files are committed.
- Existing scenes without `viewMode`, `section` or `resolution` remain valid;
  omitted fields preserve previous defaults (`3d`, no section, registry
  tessellation).
- Because sections are overlays rather than a CSG cut, users cannot export a
  sectioned solid, and translucent/sectioned geometry is not capped. This is
  documented as an inspection feature, not a modelling boolean.
- 2D mode constrains drag to XY with grid snapping and shows selection
  annotations; it does not yet add a free-hand sketch or standalone dimension
  placement tool. Unbounded curves depend on their explicit `domain` parameter
  rather than adaptive viewport clipping.
- `MEASURE` and explanations extend the read-only `Explanation` union
  (`kind: "measure"`), so voice and UI consumers can render/read them without
  history pollution.
- Live Gemini, physical voice/hardware paths and the packaged Tauri build are
  unchanged from phases 7–8 and remain verified only to their documented extent.

## Alternatives considered

| Alternative | Why not (now) |
| --- | --- |
| Store view mode and section state only in the viewport/store UI | Would make mode/section changes non-undoable and leave project reload without the active inspection state; storing them optionally in `SceneDocument` keeps one validated history. |
| Implement sections as CSG mesh clipping | Requires robust boolean geometry/capping and changes exported geometry; the architecture asks for cross-section computation, and a pure overlay is deterministic and testable. |
| Derive measurements from the Three.js geometry buffers | Measurements must come from topology in `@jervis/geometry`, not rendered pixels; doing it there keeps them pure, worker-safe and testable in Node. |
| Give every 2D shape its own bespoke mesh representation | One `IndexedMesh` topology with explicit `polyFaces` lets diagonals, sections, measurements and exports share one pipeline; curves use empty indices plus feature edges. |
| Make prism/pyramid side count a separate parameter | Reusing `uSegments` makes the parametric resolution control select polygon count consistently, as the registry already models tessellation; a separate parameter would duplicate intent. |
| Allow resolution edits on baked meshes | Baked meshes have lost their parameters and generators; silently ignoring or regenerating would destroy edits, so the engine rejects with guidance to undo the bake. |
| Persist measurements in the scene or history | Measurements are read-only queries; committing them would pollute undo/redo and could go stale after edits. Returning an `Explanation` matches phase 8. |
| Require online AI for section/measurement phrasing | Phase 9's acceptance is offline-first; the local grammar must parse the deterministic phrases without network or model. |
| Treat curves as degenerate triangles | Zero-area triangles would inflate counts, break Euler/measurement semantics and show up in exports; empty indices with feature edges keeps topology honest. |
