# ADR 0002 — Phase 2 scene document and command history

- **Status:** accepted
- **Date:** 2026-12-13
- **Phase:** 2 (scene, command pipeline, history)
- **Related invariants:** 2 (single scene store), 3 (every change is a command and undoable), 4 (renderer is a pure view), 7 (validate at every trust boundary), 8 (versioned artifacts)

## Context

Phase 2 must make the roadmap gate work: a typed “create a cube”, then
“undo”, then “redo”. The architecture document (sections 6, 7, 19) requires:

- one scene document, in millimetres, versioned, owned by the scene package;
- commands as a typed envelope with an `actions` array, so one sentence is
  one history entry;
- Immer patches for undo and redo;
- selection and camera changes outside history by default;
- target references `$selected`, `$last`, `$all` or an id/name;
- validation at every trust boundary, including our own output.

## Decision

1. **The document is the store.** `SceneStore` owns one `SceneDocument` and
   exposes `commit(recipe, meta)`. No UI code mutates the document. `commit`
   runs the recipe through `produceWithPatches`, records the forward and
   inverse patches in one `HistoryEntry`, then validates the result with the
   generated Zod schema. A recipe that changes nothing records nothing.

2. **History is a patch stack, not snapshots.** Undo applies
   `inversePatches`; redo applies `patches`. Entries carry
   `{ id, label, patches, inversePatches, source, timestamp, sessionId? }`.
   Continuous input coalesces into the previous entry when it repeats a
   `sessionId` with `coalesce: true`; inverse patches are prepended so undo
   rewinds the whole gesture.

3. **One envelope is one transaction.** `applyCommand` applies all plain
   actions in the envelope inside a single `store.commit`, so “create a cube
   and make it transparent” is one undo step. `UNDO` and `REDO` are history
   operations themselves and flush any pending actions first. A failing action
   throws out of the Immer recipe, which rolls the envelope back atomically.

4. **Selection is not part of the document.** It lives beside the document in
   the store, survives commits, and is pruned when objects disappear. It is
   never recorded in history. `$selected` falls back to `$last` for appearance
   phrases such as “make it transparent”, which is what a user means after
   creating something.

5. **Units are converted at the command boundary.** Commands may use
   `mm`, `cm`, `m` or `in`; the engine converts every parameter to
   millimetres and stores `{ value, unit: "mm" }`. The document unit is the
   constant `"mm"`. A bare number in speech means centimetres.

6. **The object registry lives in `packages/geometry`.** It defines types,
   labels, synonyms, default parameters, parameter ranges and capabilities.
   Phase 2 registers length parameters only; tessellation parameters and
   `generate(params)` arrive with the geometry slice in phase 3. The local
   grammar and the future Gemini prompt both read this registry, so there is
   one vocabulary.

7. **The local grammar is deterministic and offline.** `parseLocalCommand`
   normalises text (case, accents, number words, unit aliases) and returns a
   validated envelope or `null`. It never guesses an object type: a sentence
   without a known type is a no-match, which phase 8 may send to Gemini.
   Unmatched text is logged locally, never spoken to a remote service in
   phase 2.

8. **Names are stable and comparison is folded.** New objects get the
   registry label, then `2`, `3`, … for duplicates. Target matching folds case
   and diacritics so “mobius band” finds “Möbius band”.

## Consequences

- Undo and redo are exact because they replay the same patches the forward
  change used.
- Scene documents are immutable snapshots; the renderer (phase 3) can read a
  document reference without defensive copying.
- History memory grows with the number of edits, not document size. A cap or
  operation log can be added in phase 5 without changing the entry shape.
- The engine must resolve targets inside the Immer draft, so target rules live
  in `packages/commands`, not in the UI.
- Mixing `UNDO` with later invalid actions can leave the earlier history
  operation applied; the local grammar never emits such envelopes, and AI
  output should be normalised to one intent per envelope in phase 8.

## Alternatives considered

| Alternative | Why not (now) |
| --- | --- |
| Snapshot-per-change history | Simple, but duplicates the whole document per edit and makes coalescing a drag expensive. |
| Mutable document with a change event | Fast to write, but violates the single-store and undoable-change invariants; the renderer could observe half-applied state. |
| Selection inside the document | Undo would replay selections, which the architecture explicitly excludes by default. |
| Grammar vocabulary duplicated in the UI | Guarantees drift between what users can type, what the properties panel offers and what the AI is told. |
| Converting units in the grammar | The grammar would become the unit authority; AI and mouse commands would need their own copies. The engine is the single boundary. |
