# ADR 0003 — Phase 3 geometry generators and a pure Three.js view

- **Status:** accepted
- **Date:** 2026-12-13
- **Phase:** 3 (rendering and first geometry)
- **Related invariants:** 2 (single scene store), 4 (renderer is a pure view), 7 (validate at every trust boundary), 8 (versioned artifacts)

## Context

Phase 3's gate is visual: cube, sphere and Möbius band with transparency,
vertices, edges and diagonals, and no artefacts on the Möbius band. The
architecture requires:

- geometry to be a pure package (`params -> IndexedMesh`) that runs in a Web
  Worker and in Node;
- one object registry that the grammar, the properties panel and the AI prompt
  all read (section 6.8);
- diagonals defined on original polygon faces / quad cells, not triangle
  seams (sections 6.3–6.4);
- a renderer that reads the scene and never writes to it (invariant 4);
- fat lines, instanced vertex markers, double-sided transparency and explicit
  render order (section 9.2);
- millimetres everywhere.

Phase 2 stored parametric objects but no mesh and no renderer. Stored
parameters are length-only (`{ value, unit }`); exposing tessellation counts
as user parameters belongs to the phase 9 parametric editor.

## Decision

1. **Meshes are derived, never stored.** `packages/geometry` exposes
   `objectMesh({ type, params })` and returns an `IndexedMesh` built from the
   document on demand. The document keeps parameters, not vertex arrays, so
   undo/redo stays small and serialisable. Renderer resources are rebuilt from
   the immutable snapshot on each commit, not per frame.

2. **Topology is explicit.** `IndexedMesh` carries `positions`, `indices`,
   `polyFaces` (the six squares of a cube, the pentagon), optional `quads` for
   quad-meshed surfaces, unique `edges`, and `featureEdges` (true rims, not
   triangle seams). Diagonals are computed from that topology:
   face diagonals inside each polygon, body diagonals between vertices sharing
   no face, and one mesh diagonal per quad cell. Sphere, cylinder and cone
   declare no diagonals, so the control is absent rather than inert.

3. **Tessellation counts are registry defaults for now.** The registry gains
   `tessellation` and `shading` plus the pure `generate` function. Counts are
   not stored in the document until the phase 9 parametric editor exposes
   them; this keeps the scene schema stable in phase 3 while still allowing
   tests and future quality settings to change resolution.

4. **The Möbius seam is stitched, not patched.** Vertices are generated for
   `u ∈ [0, 2π)` and `v` across the width. The final column connects to the
   first with reversed width rows, matching the half twist, so there is no
   gap and no doubled vertex at the seam. The two rims join into a single
   closed boundary curve of `2 * uSegments` feature edges. The band declares
   `orientable: false` and is drawn double-sided with flat shading; this
   removes culling holes and normal-interpolation seams.

5. **One imperative view, mounted by React.** `createSceneView({ canvas })`
   owns the `WebGLRenderer`, camera, `OrbitControls`, lights, grid and object
   groups. React only mounts/disposes it and forwards document snapshots.
   Clicks are reported through `onPick(objectId | null, additive)`; the UI
   routes them through `SceneStore.select`, so selection remains an input to
   the store like a typed command. The renderer has no store reference.

6. **Overlays use the techniques the architecture names.** Feature edges and
   diagonals are `LineSegments2` fat lines; vertices are one `InstancedMesh`
   per object. Overlays render after surfaces (`renderOrder` 100–102) with
   `depthTest: false`, so diagonals and vertex handles stay readable through a
   translucent surface.

7. **Transparency is explicit.** `opacity < 1` sets `transparent`,
   `depthWrite: false` and `DoubleSide`; opaque orientable surfaces use
   `FrontSide` with depth writes. Translucent objects are sorted
   back-to-front every frame and assigned increasing `renderOrder`; opaque
   surfaces stay at 0. Non-orientable surfaces are double-sided even when
   opaque.

8. **World units are millimetres.** Positions, radii, grid spacing, camera
   distances and marker sizes are all in millimetres. No scale factor hides
   the stored unit; a 50 mm cube is 50 world units wide.

9. **Plain ray casting picks objects for now.** Picking casts against surface
   meshes; a click is distinguished from an orbit by a 5 px movement
   threshold. `three-mesh-bvh` is deferred until meshes grow large (phase 10),
   because phase 3 meshes are at most a few thousand triangles.

10. **Adaptive quality is measured, not guessed.** The view averages frame
    time over 90 frames and lowers the pixel ratio in 0.5 steps when the
    average exceeds 26 ms, down to 1×. It never raises resolution
    automatically, so a slow machine cannot oscillate.

## Consequences

- Geometry can be unit-tested with exact values (Euler characteristic, area,
  volume) without a DOM or WebGL context.
- Every registry type renders, but only types with capabilities expose
  diagonals; the UI stays honest.
- The scene document remains the only persisted state, so phase 5 save/load
  needs no mesh migration.
- The renderer rebuilds all object views on any commit or selection change.
  That is deliberately simple and fast at phase 3 scale; per-object diffing
  belongs with the geometry worker and large scenes.
- Tessellation is not user-editable yet. Phase 9's parametric editor must
  extend the scene schema (count parameters) before exposing it.
- A Möbius band is flat-shaded; smooth shading with a global normal does not
  exist on a non-orientable surface. The per-triangle normals overlay remains
  a later option.
- `three-mesh-bvh` is not installed yet; picking cost grows linearly with
  triangle count until phase 10.

## Alternatives considered

| Alternative | Why not (now) |
| --- | --- |
| Store generated meshes in the scene document | Duplicates derived data, bloats undo history and needs migration whenever a generator improves. |
| React Three Fiber for the viewport | Convenient for declarative scenes, but adds a second reconciler and makes disposal/camera ownership less explicit. The imperative view is small and directly testable. |
| Put generators in the renderer package | Geometry must run in a Web Worker and in Node measurements/exports; importing Three there would break the dependency direction. |
| Smooth shading on the Möbius band | There is no consistent global normal; interpolation and culling artefacts appear along the seam. Flat shading plus a stitched seam is exact. |
| Store `uSegments`/`vSegments` in `ParamMap` now | The schema is length-only and the properties panel is phase 4/9; adding count parameters now would widen the command boundary without a UI. |
| Depth-tested overlays | Edges and diagonals would z-fight with surfaces and body diagonals would disappear inside solids. Overlays are intentionally drawn on top. |
| Weighted blended OIT immediately | Unnecessary for the phase 3 objects; the transparency ordering plus double-sided shading is artefact-free here. Revisit for intersecting translucent surfaces. |
