# ADR 0005 — Phase 5 project files, autosave and export

- **Status:** accepted
- **Date:** 2026-12-15
- **Phase:** 5 (save, load, autosave, GLB and PNG export)
- **Related invariants:** 2 (single scene store), 3 (every change is a command and
  undoable), 4 (renderer is a pure view), 5 (validate at trust boundaries),
  6 (offline-first, local-by-default), 7 (versioned artifacts)

## Context

Phase 5's gate is "reopen a saved Möbius band identically". The architecture
requires a versioned project file per project, a SQLite index, debounced
autosave with crash recovery, a backup of the previous save, and five export
formats (section 12). It also leaves choices open:

- what exactly belongs in a project file, and how the scene is versioned
  separately from the envelope;
- where autosave lives and when a recovery copy is offered;
- how the renderer and the pure geometry package divide export work;
- how newer project versions are handled before migrations exist.

The scene store is the only document. Persistence therefore cannot be a second
copy of scene state in a project store: it must read the existing document,
serialise it, and replace it on open through the same store that owns history.

## Decision

1. **A project is versioned JSON, not a database blob.**
   `project.jervis` contains `schemaVersion`, `id`, `name`, `appVersion`,
   `savedAt`, the complete `SceneDocument`, and an optional camera pose. The
   envelope and the scene are validated separately (`ProjectFileSchema`, then
   `SceneDocumentSchema`) so the scene can gain its own version without
   redefining the envelope. The camera is a view preference, not a scene
   object, and is not a history entry.

2. **The core owns file layout and durability.** Projects live under
   `<data-dir>/projects/<id>/project.jervis`, with `autosave/autosave.jervis`
   beside them and exports under `<data-dir>/exports/`. The validated project is
   re-indented as two-space JSON at the write boundary, so files stay readable
   and diffable even though the IPC payload is compact. Saves write a temp file,
   fsync and rename, and keep the previous file as `project.jervis.bak`. A
   successful save removes the autosave copy. The Go core re-validates every
   project against the shared schema before writing and rejects unsafe ids
   (`[A-Za-z0-9_-]` only) instead of silently redirecting a path.

3. **SQLite is an index, never the source of truth.** The `projects` table
   stores id, name, path and timestamps for listing and sorting; the project
   file remains portable, diffable and recoverable without the database.
   Existing project directories are indexed on startup.

4. **Autosave is debounced in the frontend and atomic in the core.** After a
   scene revision and a 2.5 s quiet period, the project store serialises the
   current document and calls `project.autosave`. Autosave failures are shown
   but never interrupt editing. At startup the core lists autosaves newer than
   the saved file; the UI offers **Restore** or **Discard** explicitly. Restored
   work is marked dirty until the user saves it, and saving clears the recovery
   copy.

5. **Opening a project goes through `SceneStore.load`.** The decoded document
   replaces the single scene store and resets undo/redo; the saved camera is
   applied through a small viewport bridge, not by putting Three.js objects in
   the store. Selection is cleared. A project store orchestrates save/open/list/
   delete/export and save status, but never mutates the document directly.

6. **Exports split by what already knows the data.** GLB and PNG come from the
   renderer: GLB uses `GLTFExporter` over surface meshes (helpers excluded), and
   PNG renders one frame at the chosen resolution with an optional transparent
   background. OBJ, binary STL and SVG are pure functions in
   `@jervis/geometry`, so they are testable without WebGL and can run while the
   viewport is unavailable. STL refuses open surfaces such as a Möbius band,
   and refuses an empty scene instead of emitting a header-only file, with an
   explicit message rather than writing broken geometry. Export bytes
   are sent to the core as base64 and written under `exports/` with a sanitised,
   timestamped filename.

7. **PNG capture is synchronous.** `canvas.toBlob` resolves on a later task;
   an unpreserved WebGL drawing buffer can be cleared by then (notably when the
   window is occluded), yielding an empty image. The renderer calls
   `canvas.toDataURL("image/png")` immediately after its render and decodes the
   base64, which keeps capture in the same task as the draw.

8. **Newer project versions are refused with a clear error.** With only schema
   version 1 defined, there is nothing to migrate and no safe read-only editor
   yet. The decoder checks the envelope version before schema validation and
   reports "written by a newer version" instead of partially loading or
   overwriting the file. The version seam and migration point are explicit so a
   later phase can add ordered migrations or a read-only viewer.

## Consequences

- A saved Möbius band reopens with identical object ids, parameters, appearance,
  transform, scene name and camera; the packaged test compares a second OBJ
  export byte for byte with the first.
- Project files are small (1,454 bytes of pretty JSON for the verified band),
  human-readable and diffable; the SQLite index can be rebuilt from the
  directories.
- Autosave currently starts after the first explicit save, because the project
  id and index row are created there. Crash recovery for a never-saved scene is
  therefore not offered yet; creating an id at startup is the next improvement.
- Camera movement alone does not mark a project dirty; the current pose is
  stored with the next save or autosave.
- The renderer remains a pure view: it receives documents and returns bytes. It
  never imports the scene store or writes project files.
- The transparent PNG path is verified to produce alpha-zero background pixels
  while keeping the rendered object opaque.
- Newer-version files are protected but not viewable. A read-only mode would
  require a renderer path that accepts an unvalidated future scene, which is
  deliberately deferred until a schema-2 migration exists.
- Thumbnails are in the index schema but not generated yet; the project browser
  uses names and timestamps.
- Exporting a Möbius band as STL surfaces the refusal in the project panel and
  writes no file; OBJ, GLB, PNG and SVG remain available.

## Alternatives considered

| Alternative | Why not (now) |
| --- | --- |
| One SQLite row holding the whole scene | Loses portability and easy backup; the architecture explicitly keeps the scene in a versioned file. |
| Binary project format | Harder to inspect, diff and recover; JSON is sufficient at this scene size. |
| Autosave every keystroke | Writes too often and turns one edit into many files; a debounce matches the "every few seconds after a change" requirement. |
| Silently overwrite an autosave on startup | Could destroy unsaved work; recovery is an explicit user choice. |
| Put project state in the scene store | Would create a second document owner; the project store only orchestrates and reads the scene store. |
| Let the renderer serialise OBJ/STL/SVG | Couples formats to WebGL and makes them untestable headlessly; the pure geometry exporters already own the math. |
| Use `toBlob` for PNG | Asynchronous capture can read a cleared drawing buffer; synchronous `toDataURL` is deterministic. |
| Export the STL of a Möbius band anyway | STL implies a closed solid; silently writing an open surface produces invalid prints. |
| Sanitise unsafe project ids on save | A caller asking for `../x` is a bug or an attack; rejecting it is clearer than writing somewhere unexpected. |
| Open newer files with the current schema | Unknown fields could be dropped and the next save would corrupt the file; refusing is safer until migrations exist. |
