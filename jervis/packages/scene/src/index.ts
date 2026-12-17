// @jervis/scene — the single source of truth for the scene document.
//
// Invariants it enforces:
//   * the document is only mutated through `SceneStore.commit`, which records
//     Immer forward/inverse patches for undo/redo;
//   * selection is not part of the document and is never recorded in history;
//   * the document is validated against the JSON Schema-derived Zod schema on
//     every commit, undo, redo and load.
export * from "./document";
export * from "./project";
export * from "./store";
