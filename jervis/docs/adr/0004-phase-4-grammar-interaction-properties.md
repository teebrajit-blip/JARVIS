# ADR 0004 — Phase 4 grammar, direct manipulation and the properties panel

- **Status:** accepted
- **Date:** 2026-12-13
- **Phase:** 4 (local grammar, mouse/touchpad, properties panel)
- **Related invariants:** 1 (AI never mutates the scene), 2 (single scene store), 3 (every change is a command and undoable), 4 (renderer is a pure view), 6 (offline-first, local-by-default), 7 (validate at trust boundaries)

## Context

Phase 4's gate is the first-milestone sequence up to step 7, fully offline:
launch, create a Möbius band by command, rotate it, change transparency, show
vertices, show edges, and edit it in the properties panel. The architecture
asks for:

- the local grammar to grow beyond creation and appearance (section 7);
- pointer and touchpad input through the Interaction Manager with one owner per
  resource (section 8);
- a properties panel that shows only the controls defined for the selected
  object and writes commands, never the document (sections 5 and 15);
- every continuous gesture to coalesce into one history entry (section 7.3);
- millimetres at the boundary and validated commands from every source.

Phase 3 already delivered generators and a read-only Three.js view. Two things
were missing: a way to change placement through the command pipeline, and any
input path other than typed text and a click.

## Decision

1. **One `TRANSFORM` action covers placement.** The command schema gains
   `TRANSFORM { target, transform?, translate?, rotate?, scaleBy? }`.
   `transform` sets absolute components (position, rotation, scale);
   `translate`, `rotate` and `scaleBy` are relative to the current transform.
   Relative form is what a drag, a slider and "rotate it 30°" need; absolute
   form is what the properties panel needs. Omitted components keep their
   values. The engine validates finite numbers and positive scale, and wraps
   Euler angles into `(-180, 180]` so repeated drags stay readable.

2. **A drag is one history entry, enforced in the engine.** A command envelope
   with a `sessionId` is committed with `coalesce: true`. The scene store
   already merges same-session commits by appending forward patches and
   prepending inverse patches, so undo rewinds the whole gesture. The engine,
   not each caller, decides this, so pointer, slider and future gesture input
   all behave the same.

3. **The local grammar owns the offline vocabulary.** New deterministic
   phrases: rotate/turn/spin/twist (angle in degrees, spoken axis, direction
   words), scale/enlarge/shrink (factor, percentage, "twice", "half"), move
   (spoken directions with mm/cm/m/in), and reset rotation/position/scale. A
   bare "rotate it" means 45° around Y. Targets resolve in a fixed order: id,
   exact name, then registry vocabulary (`mobius` finds "Möbius band"), with
   ambiguity reported rather than guessed. A trailing number is treated as an
   instance suffix ("cube 2") only when it is not a measurement ("cube 30
   degrees", "cube 5 cm").

4. **Interaction is a pure package.** `@jervis/interaction` normalises mouse,
   touch and touchpad into one `InputEvent` shape and provides a
   `LeaseManager`. Priorities are direct manipulation (mouse, touch, touchpad),
   then gesture, then voice; equal priorities never steal. Leases expire after
   300 ms of silence, renew on movement, and can be released by source. Pointer
   helpers separate clicks (≤5 px) from drags and map screen movement to Euler
   degrees. No DOM and no Three.js imports, so phase 6 can reuse it.

5. **Direct manipulation rotates; OrbitControls keeps the camera.** In the
   viewport, dragging a selected surface rotates it through repeated
   session-scoped `TRANSFORM` commands and temporarily disables
   `OrbitControls`. Dragging empty space leaves `OrbitControls` in charge of
   orbit/pan/zoom. A capture-phase wrapper handler takes the object lease before
   the canvas sees the press, so the camera and an object can never be dragged
   by the same pointer. A press that moves less than the click threshold is
   still a selection; pointer capture is released on up or cancel.

6. **The properties panel is a command emitter.** It renders only registry
   parameters and capabilities for the selected object: type, name, position
   (mm), rotation (degrees), scale, opacity, wireframe, vertices, edges, and
   diagonals only when the type defines them. Numeric fields keep a local draft
   and commit on blur or Enter, so typing is one edit rather than one history
   entry per key. The opacity slider opens a session on focus and closes it on
   blur. Empty and multi-selection states are explicit; the panel never mutates
   the document or the store directly.

7. **Selection stays outside history.** Pointer clicks and the scene list both
   route through `SceneStore.select`. Selecting is not a scene change, is not
   undoable, and is not part of the saved document.

8. **No transform gizmo yet.** Phase 4 direct manipulation is rotation only;
   translation and scale are available by typed command and in the panel. A
   gizmo adds camera-dependent hit targets and belongs with the phase 6
   vertex/gesture handling. The panel and grammar already emit the same action a
   gizmo would.

## Consequences

- Placement is undoable and testable without WebGL: the engine tests cover
  absolute and relative transforms, angle wrapping, validation and
  coalescing.
- The grammar remains deterministic and offline; unmatched text still returns
  no match until the phase 8 AI fallback.
- Dragging a selected object rebuilds all object views per commit (the phase 3
  renderer behaviour). It is smooth at phase 4 scale; per-object diffing stays
  a later optimisation.
- Only one object can be dragged at a time, and only after selection. Group
  transforms remain available via `$all` text commands and multi-object panel
  selection is deliberately read-only for now.
- Touchpad input uses the same pointer and wheel events as the mouse. Gesture
  input will arrive as normalised `InputEvent`s in phase 6 and take a lease
  instead of a new code path.
- The properties panel cannot rename objects yet; renaming is not in the
  command schema and belongs with the phase 5 document editor.

## Alternatives considered

| Alternative | Why not (now) |
| --- | --- |
| One action per component (`MOVE_OBJECT`, `ROTATE_OBJECT`, `SCALE_OBJECT`) | Multiplies schema and engine cases for one concept; the absolute/relative fields of `TRANSFORM` express all three. |
| Store absolute transforms only and compute deltas in UI | Every caller would repeat the same arithmetic and the engine could not validate a gesture as one concept. Relative fields keep intent. |
| Put drag coalescing in the pointer handler | Sliders, gestures and future voice drags need it too; enforcing it in the engine keeps one rule at the trust boundary. |
| Use React Three Fiber and declarative controls | Adds a second reconciler and obscures camera/lease ownership; the imperative view stays small and testable. |
| Let the renderer write transforms during a drag | Violates invariant 4. The view reports input; only the store commits. |
| Use OrbitControls for object rotation | The camera would move while the object appears still. Disabling controls during an object lease is explicit and predictable. |
| Add a full translate/rotate/scale gizmo now | Camera-dependent handles and grab planes are phase 6 work; the panel and grammar already cover all three operations. |
| Commit every keystroke in the panel | Each character would be an undo step and intermediate values would be invalid. Draft-on-blur is one edit and one history entry. |
| Show every appearance toggle for every type | Invariant: only controls defined for the object exist. Diagonals are hidden on types that declare no diagonals. |
