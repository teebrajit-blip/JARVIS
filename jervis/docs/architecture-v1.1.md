# JERVIS — Technical Architecture v1.1

> Reference copy of the architecture document supplied on 2026-12-12.
> Text extracted from the original PDF; layout artefacts (wrapped tables, II/26 page markers) remain in places.
> The PDF is the authoritative source for visual design. This file is here so the repo is self-contained.
> Decisions that change this document must go through the decision log in section 21 and an ADR in `docs/adr/`.

=== PAGE 1 ===
JERVIS — Technical Architecture v1.1
Just an Extremely Responsive Virtual Intelligent System. Imagine it. Speak it. Shape it.
This document replaces the architecture sections (Parts 10, 11, 12 and 15) of the v1.0
blueprint. The product vision, visual design and feature list of v1.0 stay as they are. What
changes here is how the system is built, because several v1.0 choices would have caused
latency, duplication or an unreachable first milestone.
1. What changed from v1.0 and why
# v1.0 v1.1 Reason
1 Geometry engine in
Go
Geometry engine in TypeScript
(pure package, Web Worker for
heavy work)
Vertex drags and hand
tracking update every
frame. A Go round-trip
adds latency and
creates two sources of
truth
2 Separate 2D (SVG)
and 3D engines
One scene graph; 2D shapes are
planar objects under an
orthographic camera. SVG is
export only
Gestures, undo,
selection and multi-
input then work
identically in 2D and 3D
3 Go backend owns
commands and
geometry
Go "Core Service" owns AI, voice,
storage, secrets. The frontend
owns scene and commands
Keeps each language on
what it does best
4 Ctrl + Space
global hotkey
Configurable, default Ctrl + Alt
+ J
Ctrl + Space  collides
with Windows IME
switching and editor
autocomplete
5 "Tauri avoids
Chromium
overhead"
Tauri uses WebView2
(Chromium/Edge). Benefit is
small installer and low idle
memory, not faster WebGL
Accuracy; affects
performance testing
6 Roadmap ordered
by technology
Roadmap ordered by vertical
slices; the local command
grammar and undo come first
The first milestone was
unreachable in the old
order
1 / 26
=== PAGE 2 ===
2. Architectural invariants
These are rules the code must never break. Any pull request that violates one needs a
decision-log entry first.
1. AI never mutates the scene. AI output is text that is parsed into validated Command
objects. Only the Action Engine changes the scene.
2. Single source of truth. The scene lives in one store in the frontend. Nothing else (Go,
workers, renderer) owns a competing copy.
3. Every scene change is a command and every command is undoable. No direct
mutation from UI code.
4. The renderer is a pure view. It reads the scene and never writes to it. Input handlers
produce commands.
5. Offline first. Every feature in the offline column of the capability table works with no
network and no Go AI module.
6. Local by default. Camera frames and idle microphone audio never leave the machine.
Only command text and a scene summary can be sent to Gemini, and only when
online mode is on.
7. Validate at every trust boundary. Gemini output, IPC messages and project files are
all validated against schemas.
8. Everything is versioned. Project files, command schema and database all carry a
version number with migrations.
# v1.0 v1.1 Reason
7 Project folders
inside the source
tree
User data lives in
%LOCALAPPDATA%\Jervis\
Source and user data
must never be mixed
8 "Diagonals on every
object"
Diagonals defined only for
polygons, polyhedra and quad
meshes
Diagonals are
meaningless on smooth
surfaces
9 Vertex editing on
parametric objects
Two states: Parametric (editable
by parameters) and Baked mesh
(editable by vertices)
Dragging a vertex
destroys the parametric
definition
2 / 26
=== PAGE 3 ===
3. System overview
Jervis is a modular monolith made of three cooperating processes plus workers.
+--------------------------------------------------------------+
| TAURI SHELL (Rust)                                           |
|  window, tray, global hotkey, autostart, sidecar supervisor  |
+----------------------+---------------------------------------+
                       | hosts                      | spawns/monitors
+----------------------v-----------------+   +-----v-------------------------
-+
| FRONTEND (WebView2: React + TypeScript) |   | CORE SERVICE (Go sidecar)      
|
|  UI, Scene Store, Command Router,       |<->|  Gemini client, voice 
pipeline,|
|  Action Engine, Geometry Engine,        |WS |  wake word, storage, secrets,  
|
|  Interaction Manager, Renderer,         |   |  settings, logging             
|
|  Vision (MediaPipe)                     |   +------------------------------
--+
+--+-------------------+------------------+
   |                   |
 Geometry Worker   Vision Worker
 (tessellation)    (hand landmarks)
3.1 Process responsibilities
Process Owns Does not own
Tauri shell (Rust) Window lifecycle, system tray,
global hotkey, autostart,
launching and restarting the Go
sidecar, native permissions,
installer
Business logic, scene, AI
Frontend
(TypeScript)
Scene, geometry, commands,
undo/redo, rendering, all input
handling, hand tracking, UI
Disk persistence details, API keys,
microphone capture
3 / 26
=== PAGE 4 ===
The Rust layer is deliberately thin. You write almost no Rust beyond the Tauri
configuration, the global-shortcut plugin, the autostart plugin and sidecar supervision.
4. Data flow: how one instruction becomes a visible object
Every input method ends in the same pipeline. This is the most important flow in the
system.
voice audio -> Core (VAD -> STT) -> transcript event ----+
typed text in command bar -------------------------------+--> COMMAND ROUTER 
(frontend)
gesture / mouse / touch -> Interaction Manager ----------+        |
                                                                   |
                                      1) local grammar parse (TypeScript, 
instant, offline)
                                      2) if unmatched and online -> Core 
`ai.interpret`
                                                -> Gemini -> JSON -> schema 
validation
                                      3) validate again in frontend 
(generated Zod schema)
                                                                   v
                                                          ACTION ENGINE
                                    resolves targets, applies command to 
Scene Store,
                                       records inverse patch in History
                                                                   v
                                    GEOMETRY ENGINE (generate / modify / 
measure)
                                                                   v
                                    RENDERER (reads Scene Store, draws)
                                                                   v
                                    feedback: UI state + spoken response 
(TTS)
Process Owns Does not own
Core Service
(Go)
Microphone capture, VAD, wake
word, speech-to-text, text-to-
speech triggers, Gemini calls,
SQLite, project files, secrets, logs
Scene state, geometry, rendering
4 / 26
=== PAGE 5 ===
Because the local grammar runs in the frontend, "create a cube" works instantly and
offline even if the Go service is down.
5. Frontend architecture
5.1 Technology
React 18 and TypeScript (strict mode), Tailwind CSS, Three.js with React Three Fiber,
Zustand for UI state, Immer for scene patches, Zod for runtime validation, Vite as bundler,
Vitest for tests.
5.2 Modules (packages in a pnpm workspace)
Package Responsibility Depends on
schemas JSON Schemas for commands, scene, project
file, IPC. Source of generated TS and Go types
nothing
geometry Pure geometry: generators, topology,
measurement, cross-sections, modifiers. No
DOM, no Three.js
schemas
scene Scene document model, selectors, Immer
patches, history stack
geometry ,
schemas
commands Command definitions, local grammar parser,
command validation, Action Engine
scene , geometry
interaction Input normalization, ownership leases, gesture
state machine, smoothing
commands
vision MediaPipe wrapper, landmark smoothing,
pinch/palm detection
interaction
renderer Three.js scene builder, materials, overlays,
picking, adaptive quality
scene
assistant Assistant state machine, conversation log, TTS
requests
commands
app  (Tauri
frontend)
Pages, layout, panels, wiring everything
5 / 26
=== PAGE 6 ===
The dependency direction is one-way. geometry  knows nothing about React or Three.js,
so it can be unit-tested in plain Node and reused in a worker.
5.3 State layers
5.4 Threads
Main thread: React, input, rendering, light edits.
Geometry Worker: tessellating parametric surfaces at high resolution, boolean-style
and cross-section computations, export meshing. Results are transferred as typed
arrays (zero-copy).
Vision Worker: MediaPipe Hand Landmarker with GPU delegate, fed with
ImageBitmap  frames. Emits landmarks, never frames.
6. Scene model and geometry engine
6.1 Scene document
interface SceneDocument {
  schemaVersion: number;
  units: 'mm';                 // internal unit, always millimetres
  objects: Record<ObjectId, SceneObject>;
  order: ObjectId[];           // draw / listing order
  selection: ObjectId[];
  camera: CameraState;
}
Layer Contents Tool Persisted
Scene state Objects, transforms,
materials, selection set
Immer-based store in
scene
Yes (project
file)
History Undo/redo stack of patches scene Optional (op
log)
UI state Panels open, active tool,
theme, camera pose
Zustand Settings only
Transient
interaction state
Active drag, gesture mode,
leases
interaction No
6 / 26
=== PAGE 7 ===
interface SceneObject {
  id: ObjectId;
  name: string;                // "Cube 1", used for voice references
  dimension: 2 | 3;
  geometry: PrimitiveGeometry | ParametricGeometry | BakedMesh;
  transform: { position: Vec3; rotation: Quat; scale: Vec3 };
  appearance: Appearance;
  locked: boolean;
  visible: boolean;
}
type GeometryKind =
  | { kind: 'primitive'; type: 'cube' | 'sphere' | 'cylinder' | 'cone' | 
'polygon' | /* ... */ string;
      params: Record<string, number> }
  | { kind: 'parametric'; type: 'mobius' | 'torus' | 'klein' | 'helicoid' | 
'custom';
      params: Record<string, number>; uDomain: [number, number]; vDomain: 
[number, number];
      uSegments: number; vSegments: number; expr?: ParametricExpr }
  | { kind: 'baked'; mesh: IndexedMesh };
6.2 Three geometry states
Baking is a command like any other and is undoable. The UI shows a one-time notice:
"Editing vertices converts this to a free mesh; parameters will no longer apply." Undoing
the bake restores the parametric form.
State Editable via Example Vertex editing
Primitive Named parameters (side
length, radius)
Cube, cylinder,
pentagon
Converts to Baked on
first vertex drag
Parametric Parameters and domains Möbius band,
torus, helicoid
Converts to Baked on
first vertex drag
Baked
mesh
Vertices, edges, faces Any edited object Yes
7 / 26
=== PAGE 8 ===
6.3 Mesh and topology
Every 3D object tessellates to an IndexedMesh :
interface IndexedMesh {
  positions: Float32Array;     // x,y,z per vertex
  indices: Uint32Array;        // triangles
  uvs?: Float32Array;
  // Topology for edges, diagonals and measurement:
  polyFaces?: Uint32Array[];   // original N-gon faces for polyhedra (needed 
for face diagonals)
  edges: Uint32Array;          // unique edge pairs
  featureEdges?: Uint32Array;  // edges to emphasise (e.g. cube edges, not 
triangle seams)
}
The important point: a cube keeps its six square faces in polyFaces , so "face diagonals"
are the diagonals of those squares, not arbitrary triangle seams.
6.4 Diagonals defined precisely
The properties panel only shows controls that are defined for the selected object.
6.5 Orientation
Non-orientable surfaces (Möbius band, Klein bottle) have no consistent global normal.
They render double-sided, and the "Normals" overlay displays per-triangle normals with a
note that orientation flips along the surface. This is mathematically correct, not a bug.
Object type Face diagonals Body diagonals
Polygon (2D) Diagonals between non-
adjacent vertices
n/a
Polyhedron (cube, prisms,
Platonic solids)
Diagonals within each N-gon
face
Segments joining vertices
not sharing a face
Quad-meshed surface
(Möbius, torus)
Optional "mesh diagonals"
across each quad cell
Not defined
Sphere, cone, cylinder Not defined (control hidden) Not defined
8 / 26
=== PAGE 9 ===
6.6 2D as planar objects
2D shapes are dimension: 2  objects lying in the XY plane (z = 0). 2D mode switches to
an orthographic camera locked to that plane and enables 2D-only tools (angle and length
annotations, snapping to the grid). Unbounded curves (parabola, hyperbola) have an
explicit domain and are clipped to the visible region. SVG is produced only by the
exporter.
6.7 Units and measurement
All geometry is stored in millimetres. A command containing "5 cm" is converted at the
command boundary, and the display unit is a setting. Measurement functions (lengths,
angles, areas, volumes, surface areas) live in geometry  and are computed from topology,
not from rendered pixels.
6.8 Generators
Each generator is a pure function (params) -> IndexedMesh , registered in a registry:
register('mobius', {
  paramSchema: { width: [0.1, 1000], radius: [0.1, 1000], uSegments: [8, 
512], vSegments: [2, 128] },
  defaults:    { width: 4, radius: 2, uSegments: 64, vSegments: 12 },
  generate:    (p) => mobiusMesh(p),
  capabilities: { quadDiagonals: true, solid: false, orientable: false },
});
The registry doubles as documentation for the command grammar and for the Gemini
prompt (the AI is told which object types and parameter ranges exist). Adding a new
object type means one registry entry plus tests.
9 / 26
=== PAGE 10 ===
7. Command system
7.1 Command envelope
{
  "schemaVersion": 1,
  "source": "voice | text | gesture | mouse | ai",
  "actions": [
    {
      "type": "CREATE_OBJECT",
      "objectType": "cube",
      "params": { "sideLength": { "value": 5, "unit": "cm" } },
      "appearance": { "opacity": 0.6, "showVertices": true, "showEdges": 
true, "showDiagonals": true }
    },
    { "type": "SET_APPEARANCE", "target": "$last", "appearance": { 
"wireframe": true } }
  ]
}
actions  is an array so one sentence can produce several steps.
target  may be an object ID, a name, or a symbolic reference: $selected , $last ,
$all .
A special CLARIFY  action carries a question for the user when the request is
ambiguous ("Which object do you mean?"). The assistant speaks it and waits.
7.2 Command families
Family Examples of type Undoable
Creation CREATE_OBJECT , DUPLICATE_OBJECT Yes
Modification SET_PARAMS , TRANSFORM ,
MOVE_VERTICES , BAKE_MESH
Yes
Visualization SET_APPEARANCE , SET_VIEW_MODE ,
SET_SECTION_PLANE
Yes
Mathematical EXPLAIN_OBJECT , SHOW_EQUATIONS ,
MEASURE
No scene change
10 / 26
=== PAGE 11 ===
7.3 Pipeline stages
1. Normalise: lowercase, number words to digits, unit extraction.
2. Local grammar: a deterministic parser (small hand-written grammar with synonyms)
covers common phrases such as "create a cube of side 5 cm", "make it transparent",
"show diagonals", "undo". It returns commands or NO_MATCH .
3. AI fallback (online only): unmatched text goes to Core ai.interpret  together with a
scene summary (object names, types, key params, selection). It never includes full
vertex arrays.
4. Validation: JSON Schema in Go, Zod in the frontend (both generated from schemas ).
Invalid output is rejected and the user hears "I didn't understand that", with the raw
output logged locally.
5. Target resolution: $selected , $last  and names are resolved against the scene. If
more than one object matches, the router emits CLARIFY .
6. Execution: the Action Engine applies each action and groups them into one history
entry, so "undo" reverses the whole sentence.
7.4 Undo, redo and history
Scene changes use Immer patches: produceWithPatches  returns the forward
patches and the inverse patches automatically.
History entry: { id, label, patches, inversePatches, source, timestamp,
sessionId? } .
Coalescing: a continuous drag (mouse, touch or gesture) emits many small updates
under one sessionId . They are merged into a single history entry when the drag
ends.
Selection and camera changes are not in history by default (a setting can include
camera moves).
Optional operation log in the project file allows restoring a workspace after a crash.
Voice "undo that" and "redo" map to UNDO  and REDO  through the local grammar, so
they work offline.
Family Examples of type Undoable
Application SWITCH_MODE , SAVE_PROJECT ,
OPEN_PROJECT , SET_GESTURE_CONTROL ,
UNDO , REDO
UNDO / REDO  are history
operations themselves
11 / 26
=== PAGE 12 ===
8. Interaction Manager
8.1 Input normalisation
Every device produces the same event shape:
interface InputEvent {
  source: 'mouse' | 'touchpad' | 'touch' | 'gesture';
  kind: 'pointer-move' | 'grab-start' | 'grab-move' | 'grab-end' | 'orbit' | 
'pan' | 'zoom' | 'select';
  target?: { objectId: ObjectId; vertexIndex?: number };
  delta?: Vec3; ray?: Ray; timestamp: number;
}
Mouse, touch and trackpad use Pointer Events. Gestures arrive from the Vision package
already converted to rays and deltas, so downstream code does not care where input
came from.
8.2 Ownership leases (conflict resolution)
The v1.0 requirement is that several inputs work at once without fighting. The rule is that
each controllable resource has at most one owner at a time.
Priority when two sources want the same resource: direct manipulation (mouse, touch) >
gesture > voice. A lease is granted on grab-start , renewed by movement, and released
on grab-end  or after 300 ms of silence (important if the hand tracker loses the hand).
This means touchpad rotation, a hand holding one vertex and a voice command can all run
together, while two inputs can never drag the same vertex.
Resource Examples Rule
Camera Orbit, pan, zoom One owner at a time, but zoom and orbit
can be owned by different sources
Object
transform
Move, rotate, scale a whole
object
One owner per object
Vertex Dragging a specific vertex One owner per vertex
Scene
commands
Voice and text commands Queued; never block on a lease, but a
command touching a leased resource
waits until release (timeout 500 ms)
12 / 26
=== PAGE 13 ===
8.3 Gesture engine
Hand tracking uses MediaPipe Hand Landmarker (21 landmarks per hand) in the Vision
Worker. A single webcam gives accurate x and y but only relative depth, so gestures are
designed around that.
Gesture state machine (explicit modes remove the ambiguity that v1.0 had between
"rotate" and "move vertex"):
IDLE --open palm held 400 ms--> ARMED
ARMED --palm moves--> ROTATE (camera orbit)
ARMED --pinch near a vertex--> GRAB_VERTEX
ARMED --pinch on empty space--> GRAB_OBJECT (move/rotate object)
ARMED --two hands visible--> TWO_HAND (scale by distance, rotate by angle 
between hands)
any state --hand lost 300 ms / fist--> IDLE (all leases released)
Signal processing
Pinch detection: distance between thumb tip and index tip divided by palm size
(wrist to middle-finger base). Normalising by palm size makes it independent of how
far you sit from the camera. Use hysteresis (close below 0.25, open above 0.35) to
prevent flicker.
Smoothing: One Euro filter on each landmark. It removes jitter at low speed and keeps
responsiveness at high speed.
Dead zone: movements under a small threshold are ignored, so a slightly shaky hand
does not edit geometry.
Vertex picking: cast a ray from the camera through the pinch point and pick the
nearest vertex within a screen-space radius. Movement happens on a plane that faces
the camera through the picked vertex, so depth is never guessed from the webcam.
Scale: hand-to-hand distance ratio relative to the moment the second pinch started.
Privacy: only landmarks leave the worker. Frames are discarded, and a visible indicator
is shown whenever the camera is active.
13 / 26
=== PAGE 14 ===
9. Rendering
9.1 Layers
9.2 Techniques that matter
Thick lines: native WebGL lines are 1 px wide. Edges and diagonals use
LineSegments2  (fat lines) so they are clearly visible.
Vertices: one InstancedMesh  (small spheres or sprites) per object, so thousands of
markers cost a single draw call.
Transparency: surfaces use depthWrite: false , side: DoubleSide , and explicit
renderOrder  (opaque, then back-to-front objects). If artefacts remain on
intersecting surfaces (for example, the Klein bottle), switch to weighted blended
order-independent transparency as a quality option.
Picking: a BVH (three-mesh-bvh) for fast ray casts against large meshes.
Adaptive quality: the renderer measures frame time. If it exceeds budget, it first
lowers pixel ratio, then antialiasing, then tessellation resolution, then disables the
heaviest overlays. A manual quality setting overrides it.
Partial updates: a parameter change re-tessellates only that object, in the Geometry
Worker for large meshes, and replaces its buffers without rebuilding the scene.
10. Voice subsystem (Core Service)
Audio is captured in Go so wake word detection works even when the window is hidden in
the tray.
Layer Content
Base Grid, axes, view gizmo
Surfaces Object triangles, translucent by default
Overlays Edges, vertices, diagonals, normals,
measurements, cross-section plane
Selection Highlight, control handles
HUD Gesture indicator, camera status (HTML overlay,
not WebGL)
14 / 26
=== PAGE 15 ===
Mic (miniaudio) -> ring buffer -> Wake word (openWakeWord via ONNX Runtime)
                                      | "Hey Jervis"
                                      v
                          VAD (Silero) -> utterance audio
                                      v
                    STT: Vosk (grammar mode) first, whisper.cpp for free 
speech
                                      v
                         transcript event -> frontend Command Router
Assistant state machine: IDLE -> LISTENING -> PROCESSING -> SPEAKING -> IDLE ,
with ERROR  reachable from any state. The status indicator in the UI is a pure function of
this state.
Privacy rules: idle audio stays in a short in-memory ring buffer and is never written or
uploaded. Audio is only processed for STT after the wake word, and recordings are not
stored.
Component Choice Notes
Wake word openWakeWord, custom "Hey
Jervis" model
Needs a training pipeline; plan
Picovoice Porcupine as a fallback
(check its licensing and key
requirements before relying on it)
VAD Silero VAD Detects end of speech so latency
is low
Offline
commands
Vosk with a restricted vocabulary
matching the local grammar
Fast and accurate for a small
command set
Free dictation whisper.cpp (base or small), run as a
managed child process
Used when the grammar does not
match
Online STT Optional cloud service Off by default
TTS Windows speech (OneCore voices)
first, Piper later
Barge-in: speaking stops when the
wake word or the user's voice is
detected
15 / 26
=== PAGE 16 ===
11. AI subsystem (Core Service)
Provider interface: Interpreter { Interpret(ctx, text, sceneSummary) ->
Commands } . Gemini is one implementation. A future local model (for example, a small
model run through llama.cpp) can be another, which gives the "Limited" offline AI in
the capability table.
Structured output: use Gemini's JSON response-schema mode with the command
JSON Schema, then validate again. Model name and temperature are configuration,
never hardcoded.
Prompt contract: the system prompt contains the object registry (types, parameter
ranges), the command schema, the rules ("never output code", "use CLARIFY  when
unsure") and the scene summary. User text is passed as data.
Scene summary budget: at most about 2 KB: object names, types, key parameters,
selection, current mode. No vertex arrays.
Math explanations: EXPLAIN_OBJECT  and SHOW_EQUATIONS  return text plus LaTeX;
the frontend renders it with KaTeX. For built-in objects the equations come from the
registry, so common explanations work offline without AI.
Resilience: timeout, one retry with backoff, circuit breaker after repeated failures,
and an automatic switch to offline status in the top bar.
Cost and privacy controls: a setting to disable online AI entirely, and a log of what
was sent (stored locally).
12. Persistence
12.1 Locations (user data, never in the source tree)
%LOCALAPPDATA%\Jervis\
  db\jervis.sqlite
  projects\<project-id>\project.jervis   (versioned JSON)
  projects\<project-id>\thumbnail.png
  projects\<project-id>\autosave\
  exports\
  models\       (wake word, Vosk, whisper, MediaPipe files, bundled or 
downloaded once)
  logs\
16 / 26
=== PAGE 17 ===
12.2 What goes where
CREATE TABLE projects (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, path TEXT NOT NULL,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, thumbnail_path 
TEXT
);
CREATE TABLE command_history (
  id INTEGER PRIMARY KEY, project_id TEXT, text TEXT NOT NULL,
  source TEXT NOT NULL, result TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE TABLE settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL);
CREATE TABLE assistant_prefs (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, 
updated_at INTEGER NOT NULL);
CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at 
INTEGER NOT NULL);
12.3 Reliability
Autosave every few seconds after a change (debounced), written to a temp file and
atomically renamed, so a crash never leaves a half-written project.
Crash recovery: on start, if an autosave is newer than the saved file, offer to restore it.
Migrations: each project file and the database have a schemaVersion . Loading an
older version runs migration functions in order. Newer-than-known versions open
read-only with a warning.
Backups: the previous saved version is kept as project.jervis.bak .
Data Store Reason
Scene and history of one project project.jervis  file Portable, diff-able, easy
to back up
Project index, recent commands,
settings, assistant preferences
SQLite Querying and sorting
API keys Windows Credential
Manager
Never in files or the
database
17 / 26
=== PAGE 18 ===
12.4 Export
13. IPC and security
13.1 Frontend and Core communication
The Rust shell starts the Go sidecar on 127.0.0.1  with a random port and a random
per-launch token, then gives both to the frontend through a Tauri command.
Transport is a WebSocket carrying JSON-RPC style messages: { id, method,
params } , responses { id, result | error } , and server events { event, data
} .
Core rejects any connection without the token and any WebSocket whose Origin  is
not the Tauri app origin.
Messages are validated against the shared schemas on both ends.
Format Source Notes
GLB Three.js GLTFExporter Primary 3D format
OBJ Mesh exporter Geometry only
STL Mesh exporter Requires a closed, thickened solid. Surfaces
such as a Möbius band must be given
thickness first, and the exporter warns
otherwise
PNG Canvas capture at chosen
resolution
Transparent background option
SVG 2D exporter from scene
geometry
Vector output
Method / event Direction Purpose
ai.interpret Frontend to
Core
Text and scene summary to
commands
project.save , project.open ,
project.list
Frontend to
Core
Persistence
18 / 26
=== PAGE 19 ===
13.2 Hardening
Tauri capabilities allow only the plugins in use (global shortcut, autostart, shell for the
sidecar). No wildcard filesystem or shell access from the webview.
Strict Content Security Policy; no remote scripts. MediaPipe WASM and models are
bundled locally.
No generated code is ever executed. AI output is data validated against a schema.
Logs never contain API keys, and transcripts are logged only if the user enables
debug logging.
13.3 What leaves the machine
Method / event Direction Purpose
voice.start , voice.stop ,
voice.speak
Frontend to
Core
Control voice pipeline
settings.get , settings.set Frontend to
Core
Settings
event:transcript , event:wake ,
event:voice-state
Core to
Frontend
Voice events
event:status Core to
Frontend
Online/AI/mic availability
Data Leaves
device?
When
Camera frames Never n/a
Hand landmarks Never n/a
Idle microphone audio Never n/a
Command text and scene
summary
Yes, to
Gemini
Only for unmatched commands while AI
online mode is enabled
Projects Never Unless you export them
19 / 26
=== PAGE 20 ===
14. Process lifecycle and background behaviour
Startup: autostart launches Jervis hidden in the system tray. The shell starts Core,
Core starts the voice pipeline, and the window is created lazily when first needed.
Activation: wake word (from Core) or global hotkey (from Rust) both raise the
Assistant overlay, a small floating window. "Open Creation Mode" expands to the main
window.
Supervision: the shell restarts Core if it exits unexpectedly (limited retries with
backoff) and shows an error state in the status bar.
Shutdown: Core flushes the autosave and closes SQLite cleanly before exit.
Single instance: a second launch focuses the existing window.
Camera lifecycle: the camera starts only when gesture control is enabled and stops
completely when disabled or when the window is hidden.
15. UI structure (consistent with the v1.0 visual design)
Assistant overlay: compact, summoned by wake word or hotkey; animated state
indicator, short conversation, text and mic input. It is not a separate full mode.
Creation workspace (main window): left navigation, central viewport, right
properties panel, bottom command bar, top status bar. The properties panel shows
only controls valid for the selected object (see 6.4).
Status bar: Jervis state, network, AI availability, microphone, camera and gesture
tracking, save status.
The design tokens (colours, typography, motion) from v1.0 are kept and live in one
Tailwind theme file.
16. Repository structure
jervis/
├── apps/
│   └── desktop/
│       ├── src-tauri/          # Rust shell (thin)
│       └── src/                # React app, pages, panels
├── packages/
│   ├── schemas/                # JSON Schemas + generated TS/Go types
│   ├── geometry/               # generators, topology, measurement (pure TS)
│   ├── scene/                  # document model, patches, history
20 / 26
=== PAGE 21 ===
│   ├── commands/               # grammar, validation, action engine
│   ├── interaction/            # input normalisation, leases, gesture FSM
│   ├── vision/                 # MediaPipe wrapper, landmark filters
│   ├── renderer/               # Three.js builders, overlays, picking
│   └── assistant/              # assistant state machine, TTS requests
├── core/                       # Go sidecar (go.mod here)
│   ├── cmd/jervis-core/
│   └── internal/
│       ├── ipc/  ai/  voice/  storage/  secrets/  settings/  logging/
├── models/                     # wake word, Vosk, whisper, MediaPipe (git-
ignored, fetched by script)
├── tools/                      # codegen, model download, packaging scripts
└── docs/                       # this document, ADRs, design assets
21 / 26
=== PAGE 22 ===
17. Quality: testing, errors and observability
Errors: every failure has a user-facing state and a local log entry. The user never sees a
raw stack trace, and Jervis says something short and useful ("I couldn't reach Gemini,
using offline commands").
Logging: structured logs (JSON lines) in %LOCALAPPDATA%\Jervis\logs , rotated, with
levels and per-module tags. No telemetry leaves the machine.
18. Performance budgets
These are acceptance criteria, not wishes.
Area Approach
Geometry Unit tests with golden values (vertex counts, Euler
characteristic, surface area, volume of known
shapes)
Commands Table-driven tests for the grammar (hundreds of
phrases) and schema validation, including
malformed AI output
History Property tests: any sequence of commands
followed by the same number of undos returns the
original scene
Renderer Screenshot tests for key objects and transparency
cases
Interaction Simulated multi-source event streams for lease and
conflict tests
Vision Recorded landmark traces replayed through the
gesture state machine
Core (Go) Unit tests plus a mock Gemini server; IPC tests
with and without the token
End to end A scripted first-milestone run
22 / 26
=== PAGE 23 ===
19. Roadmap: vertical slices
Each phase ends with something you can run and test.
Metric Target
Viewport frame rate 60 fps with objects up to about 100k triangles on
the target laptop
Local command, from text to visible
result
under 100 ms
Hand movement to screen update under 80 ms
Wake word to listening indicator under 500 ms
Spoken command (grammar) to result under 1.5 s after end of speech
Cold start to usable window under 3 s
Idle CPU with wake word active under 5 % of one core
Memory, idle in tray under 300 MB
Phase Goal Acceptance test
0 Visual identity and main-screen high-
fidelity design
Approved mockup
1 Foundation: Tauri + React + TypeScript +
Go sidecar, schema codegen, secure
IPC
Frontend calls a Go ping  over the
token-secured socket
2 Scene, command pipeline, history Typed "create a cube" then "undo" and
"redo" work
3 Rendering and first geometry: cube,
sphere, Möbius band
Transparency, vertices, edges,
diagonals; no artefacts on the Möbius
band
4 Local grammar, mouse and touchpad,
properties panel
First-milestone steps 1 to 7, fully offline
23 / 26
=== PAGE 24 ===
First milestone (unchanged from v1.0): launch, create a Möbius band by command, rotate
it, change transparency, show vertices and edges, enable gesture control, manipulate it
with your hands, and say "save this creation". After phase 7 you can run all ten steps.
20. Risks and mitigations
Phase Goal Acceptance test
5 Save, load, autosave, GLB and PNG
export
Reopen a saved Möbius band identically
6 Gesture control Milestone steps 8 and 9: hands
manipulate a vertex without false
triggers
7 Voice, hotkey, wake word, TTS "Hey Jervis, create a Möbius band" end
to end; "save this creation"
8 Gemini integration Complex phrasing turns into valid
commands; graceful offline fallback
9 Library growth: 2D shapes, polyhedra,
parametric editor, cross-sections,
measurements
Full v1.0 shape list
10 Hardening and optimisation All budgets in section 18 met; installer
works on a clean machine
Risk Impact Mitigation
Custom "Hey Jervis" wake word
is inaccurate or hard to train
Activation feels
unreliable
Prototype early (phase 1
spike); keep Porcupine and a
push-to-talk hotkey as
fallbacks
cgo dependencies on Windows
(audio, ONNX Runtime)
Build complexity Isolate them in the voice
module; run whisper.cpp as a
separate process; document
the toolchain
24 / 26
=== PAGE 25 ===
21. Decision log
Risk Impact Mitigation
Single-camera hand tracking is
imprecise for 3D edits
Frustrating vertex
editing
Plane-constrained movement,
smoothing, dead zones, snap-
to-grid option
Transparency artefacts on self-
intersecting surfaces
Looks broken OIT option; test cases from
phase 3
Large meshes slow the UI Stutters Worker tessellation, BVH,
adaptive quality, resolution
caps
Scope creep Project never reaches
usable state
Vertical slices; features
outside the current phase go
to a backlog
Gemini API changes or quota
limits
Online features break Provider interface, config-
driven model name, offline
fallback
ID Decision Alternatives
considered
Rationale
D1 Geometry in TypeScript Go, Rust Per-frame editing without
IPC latency; one source of
truth
D2 Go kept as sidecar for AI,
voice, storage
Rust only Plays to Go strengths and
existing skills; keeps Rust
thin
D3 Unified 2D/3D scene Separate SVG engine One interaction and undo
model
D4 Immer patches for history Hand-written inverse
commands
Automatic inverses, fewer
bugs
D5 Local grammar in the
frontend
In Go Works instantly and with the
Core service down
25 / 26
=== PAGE 26 ===
22. Open questions for you
These do not block phases 0 to 3, but should be decided before phase 7.
1. Do you want an optional local language model for offline conversation, or is the local
command grammar enough?
2. Should hand gestures also work while another application is in front, or only inside
Jervis?
3. Is a push-to-talk key acceptable as the backup if the custom wake word is not reliable
enough?
4. Which target laptop (CPU, GPU, RAM) should the performance budgets be measured
on?
This is the master architecture for JERVIS. Revise it only through a new decision-log entry.
ID Decision Alternatives
considered
Rationale
D6 Audio capture in Go Webview microphone Wake word works with the
window hidden
D7 Project file plus SQLite
index
SQLite only Portable, diff-able projects
D8 Loopback WebSocket with
token
Named pipes, Tauri-
only IPC
Simple, supports server push
events, secured by token and
origin check
D9 Configurable hotkey,
default Ctrl + Alt + J
Ctrl + Space Avoids IME and editor
conflicts
26 / 26
