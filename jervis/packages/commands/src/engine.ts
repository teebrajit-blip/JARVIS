import {
  bakeMesh,
  describeMeasurement,
  moveBakedVertices,
  objectMesh,
  objectType,
  defaultParams,
  type BakedMeshData,
  type ObjectTypeSpec,
} from "@jervis/geometry";
import {
  createId,
  DEFAULT_APPEARANCE,
  IDENTITY_TRANSFORM,
  nowIso,
  SceneStore,
  type HistoryEntry,
} from "@jervis/scene";
import {
  CommandEnvelopeSchema,
  type Action,
  type AppearancePatch,
  type CommandEnvelope,
  type ExplainObjectAction,
  type MeasureAction,
  type ParamMap,
  type Resolution,
  type SceneDocument,
  type SceneObject,
  type SectionState,
  type ShowEquationsAction,
  type Transform,
  type TransformAction,
  type Vec3,
} from "@jervis/schemas";

import { toMillimetres } from "./units";

export type CommandErrorCode =
  | "invalid-command"
  | "unknown-type"
  | "unknown-param"
  | "out-of-range"
  | "not-found"
  | "ambiguous"
  | "empty-scene";

/** A rejected command. The scene is left untouched. */
export class CommandError extends Error {
  constructor(
    message: string,
    readonly code: CommandErrorCode = "invalid-command",
  ) {
    super(message);
    this.name = "CommandError";
  }
}

export interface ExplanationEquation {
  /** Optional display label from the registry; AI equations may omit it. */
  label?: string;
  /** LaTeX rendered with KaTeX in the UI. */
  latex: string;
}

/** A read-only explanation, equation list or measurement produced by an action. */
export interface Explanation {
  kind: "explain" | "equations" | "measure";
  /** Name of the object explained. */
  target: string;
  /** Plain-language introduction; also spoken and stored in the command log. */
  text: string;
  equations: ExplanationEquation[];
}

export interface CommandOutcome {
  ok: boolean;
  /** Human-facing label recorded in history. */
  label: string;
  /** The history entry this command created or moved, when any. */
  entry: HistoryEntry | null;
  createdIds: string[];
  questions: string[];
  /** Set for EXPLAIN_OBJECT / SHOW_EQUATIONS; never changes the scene or history. */
  explanation?: Explanation;
  /** One line the UI can show verbatim. */
  message: string;
}

interface TxContext {
  selection: readonly string[];
  createdIds: string[];
  createdNames: string[];
}

/**
 * Apply a command envelope to the scene store.
 *
 * All plain actions in one envelope are applied inside a single Immer
 * transaction, so one sentence is one history entry and "undo" reverses the
 * whole sentence. UNDO/REDO are history operations themselves and CLARIFY asks
 * a question without touching the scene.
 *
 * The envelope is re-validated here: this is a trust boundary whether the
 * command came from the local grammar, the mouse or Gemini.
 */
export function applyCommand(store: SceneStore, input: CommandEnvelope): CommandOutcome {
  const parsed = CommandEnvelopeSchema.safeParse(input);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return failure(
      first ? `Command rejected: ${first.path.join(".") || "root"} ${first.message}` : "Command rejected.",
    );
  }

  const envelope = parsed.data;
  const label = envelope.rawText?.trim() || envelope.actions.map(labelForAction).join(" + ");
  const context: TxContext = {
    selection: store.selection,
    createdIds: [],
    createdNames: [],
  };
  const notes: string[] = [];
  const questions: string[] = [];
  let lastExplanation: Explanation | undefined;
  const pending: Action[] = [];
  let entry: HistoryEntry | null = null;

  const flush = () => {
    if (pending.length === 0) return;
    const batch = pending.splice(0);
    const applied = store.commit(
      (draft) => {
        for (const action of batch) applyAction(draft, action, context);
      },
      {
        label,
        source: envelope.source,
        sessionId: envelope.sessionId,
        // A pointer drag sends many small TRANSFORMs under one sessionId;
        // merge them so undo rewinds the whole drag in one step.
        coalesce: envelope.sessionId !== undefined,
      },
    );
    if (applied) entry = applied;
  };

  try {
    for (const action of envelope.actions) {
      switch (action.type) {
        case "UNDO": {
          flush();
          const undone = store.undo();
          if (undone) {
            entry = undone;
            notes.push(`Undid “${undone.label}”.`);
          } else {
            notes.push("Nothing to undo.");
          }
          break;
        }
        case "REDO": {
          flush();
          const redone = store.redo();
          if (redone) {
            entry = redone;
            notes.push(`Redid “${redone.label}”.`);
          } else {
            notes.push("Nothing to redo.");
          }
          break;
        }
        case "CLARIFY": {
          flush();
          questions.push(action.question);
          notes.push(action.question);
          break;
        }
        case "EXPLAIN_OBJECT":
        case "SHOW_EQUATIONS":
        case "MEASURE": {
          flush();
          const explained = explainAction(store.document, action, context.selection);
          lastExplanation = explained.explanation;
          notes.push(explained.note);
          break;
        }
        default: {
          pending.push(action);
        }
      }
    }
    flush();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return failure(message, label, questions);
  }

  let message: string;
  if (notes.length > 0) message = notes.join(" ");
  else if (context.createdNames.length > 0) message = `Created ${context.createdNames.join(", ")}.`;
  else if (entry) message = entry.label;
  else message = "Nothing changed.";

  return {
    ok: true,
    label,
    entry,
    createdIds: context.createdIds,
    questions,
    ...(lastExplanation ? { explanation: lastExplanation } : {}),
    message,
  };
}

function failure(message: string, label = "", questions: string[] = []): CommandOutcome {
  return {
    ok: false,
    label,
    entry: null,
    createdIds: [],
    questions,
    message,
  };
}

function labelForAction(action: Action): string {
  switch (action.type) {
    case "CREATE_OBJECT":
      return `Create ${objectType(action.objectType)?.label ?? action.objectType}`;
    case "DUPLICATE_OBJECT":
      return "Duplicate object";
    case "DELETE_OBJECT":
      return "Delete object";
    case "SET_PARAMS":
      return "Change parameters";
    case "SET_RESOLUTION":
      return "Change resolution";
    case "SET_APPEARANCE":
      return "Change appearance";
    case "SET_VIEW_MODE":
      return `Switch to ${action.mode.toUpperCase()} view`;
    case "SET_SECTION_PLANE":
      return "Change cross-section";
    case "TRANSFORM":
      return "Transform object";
    case "BAKE_MESH":
      return "Bake mesh";
    case "MOVE_VERTICES":
      return "Move vertices";
    case "UNDO":
      return "Undo";
    case "REDO":
      return "Redo";
    case "EXPLAIN_OBJECT":
      return "Explain object";
    case "SHOW_EQUATIONS":
      return "Show equations";
    case "MEASURE":
      return "Measure object";
    case "CLARIFY":
      return "Clarify";
  }
}

type ExplanationAction = ExplainObjectAction | ShowEquationsAction | MeasureAction;

/**
 * Explain or show equations for exactly one object. AI-supplied text and
 * LaTeX are honoured when present; missing fields fall back to the built-in
 * registry so common explanations work completely offline.
 */
function explainAction(
  document: SceneDocument,
  action: ExplanationAction,
  selection: readonly string[],
): { explanation: Explanation; note: string } {
  const indexes = resolveIndexes(document, action.target, selection);
  if (indexes.length !== 1) {
    throw new CommandError("Explanations need exactly one target object.", "ambiguous");
  }
  const object = document.objects[indexes[0]];
  const spec = objectType(object.type);

  if (action.type === "MEASURE") {
    const text = describeMeasurement(objectMesh(object));
    return {
      explanation: {
        kind: "measure",
        target: object.name,
        text,
        equations: [],
      },
      note: `${object.name}: ${text}`,
    };
  }

  const providedText = action.text?.trim();
  const providedLatex: ExplanationEquation[] = (action.latex ?? [])
    .map((latex) => latex.trim())
    .filter((latex) => latex.length > 0)
    .map((latex) => ({ latex }));
  const builtIn: ExplanationEquation[] = (spec?.equations ?? []).map((equation) => ({
    label: equation.label,
    latex: equation.latex,
  }));

  if (action.type === "EXPLAIN_OBJECT") {
    const text =
      providedText ||
      spec?.explanation ||
      `No built-in explanation is available for “${object.type}”.`;
    return {
      explanation: {
        kind: "explain",
        target: object.name,
        text,
        equations: providedLatex.length > 0 ? providedLatex : builtIn,
      },
      note: text,
    };
  }

  const text = providedText || `Equations for ${object.name}:`;
  const equations: ExplanationEquation[] =
    providedLatex.length > 0 ? providedLatex : builtIn;
  const labels = equations
    .map((equation) => equation.label)
    .filter((label): label is string => Boolean(label));
  const note = labels.length > 0 ? `${text} ${labels.join(", ")}.` : text;
  return {
    explanation: { kind: "equations", target: object.name, text, equations },
    note,
  };
}

function applyAction(draft: SceneDocument, action: Action, context: TxContext): void {
  switch (action.type) {
    case "CREATE_OBJECT": {
      const spec = objectType(action.objectType);
      if (!spec) {
        throw new CommandError(`Unknown object type “${action.objectType}”.`, "unknown-type");
      }
      const object: SceneObject = {
        id: createId("obj"),
        name: uniqueName(draft, action.name?.trim() || spec.label),
        type: spec.type,
        params: normaliseParams(spec, action.params),
        appearance: { ...DEFAULT_APPEARANCE, ...cleanAppearance(action.appearance) },
        transform: checkedTransform(action.transform ?? IDENTITY_TRANSFORM),
        createdAt: nowIso(),
      };
      draft.objects.push(object);
      context.createdIds.push(object.id);
      context.createdNames.push(object.name);
      return;
    }

    case "DUPLICATE_OBJECT": {
      const indexes = resolveIndexes(draft, action.target, context.selection);
      if (action.offset && !action.offset.every((value) => Number.isFinite(value))) {
        throw new CommandError("Duplicate offset must be finite numbers.", "invalid-command");
      }
      for (const index of indexes) {
        const source = draft.objects[index];
        const copy: SceneObject = {
          id: createId("obj"),
          name: uniqueName(
            draft,
            action.name?.trim() || copyName(draft, source.name),
          ),
          type: source.type,
          params: cloneParams(source.params),
          appearance: { ...source.appearance },
          transform: {
            position: add(source.transform.position, action.offset ?? [0, 0, 0]),
            rotation: [...source.transform.rotation],
            scale: [...source.transform.scale],
          },
          createdAt: nowIso(),
        };
        if (source.resolution) copy.resolution = { ...source.resolution };
        if (source.mesh) copy.mesh = cloneBaked(source.mesh);
        draft.objects.push(copy);
        context.createdIds.push(copy.id);
        context.createdNames.push(copy.name);
      }
      return;
    }

    case "DELETE_OBJECT": {
      const indexes = resolveIndexes(draft, action.target, context.selection);
      for (const index of [...indexes].sort((a, b) => b - a)) {
        draft.objects.splice(index, 1);
      }
      return;
    }

    case "SET_PARAMS": {
      for (const index of resolveIndexes(draft, action.target, context.selection)) {
        const object = draft.objects[index];
        if (object.mesh) {
          throw new CommandError(
            `“${object.name}” is a free mesh; undo the bake to edit parameters.`,
            "invalid-command",
          );
        }
        const spec = objectType(object.type);
        if (!spec) {
          throw new CommandError(`“${object.name}” has an unknown type “${object.type}”.`, "unknown-type");
        }
        object.params = normaliseParams(spec, action.params, object.params);
      }
      return;
    }

    case "SET_RESOLUTION": {
      const patch = action.resolution;
      if (patch.uSegments === undefined && patch.vSegments === undefined) {
        throw new CommandError("A resolution change needs at least one segment count.", "invalid-command");
      }
      for (const index of resolveIndexes(draft, action.target, context.selection)) {
        const object = draft.objects[index];
        if (object.mesh) {
          throw new CommandError(
            `“${object.name}” is a free mesh; undo the bake to edit resolution.`,
            "invalid-command",
          );
        }
        const spec = objectType(object.type);
        if (!spec) {
          throw new CommandError(`“${object.name}” has an unknown type “${object.type}”.`, "unknown-type");
        }
        const next: Resolution = {
          uSegments: patch.uSegments ?? object.resolution?.uSegments ?? spec.tessellation.uSegments,
          vSegments: patch.vSegments ?? object.resolution?.vSegments ?? spec.tessellation.vSegments,
        };
        object.resolution = next;
      }
      return;
    }

    case "SET_VIEW_MODE": {
      draft.viewMode = action.mode;
      return;
    }

    case "SET_SECTION_PLANE": {
      if (
        action.enabled === undefined &&
        action.axis === undefined &&
        action.offset === undefined
      ) {
        throw new CommandError("A cross-section change needs an axis, offset or enabled state.", "invalid-command");
      }
      if (action.offset !== undefined && !Number.isFinite(action.offset)) {
        throw new CommandError("Section offset must be a finite number.", "invalid-command");
      }
      const base: SectionState = draft.section ?? { enabled: true, axis: "x", offset: 0 };
      const next: SectionState = {
        enabled: action.enabled ?? base.enabled,
        axis: action.axis ?? base.axis,
        offset: action.offset ?? base.offset,
      };
      draft.section = next;
      return;
    }

    case "BAKE_MESH": {
      for (const index of resolveIndexes(draft, action.target, context.selection)) {
        bakeObject(draft.objects[index]);
      }
      return;
    }

    case "MOVE_VERTICES": {
      const indexes = resolveIndexes(draft, action.target, context.selection);
      if (indexes.length !== 1) {
        throw new CommandError(
          "Vertex moves need exactly one target object.",
          "ambiguous",
        );
      }
      const object = draft.objects[indexes[0]];
      // Validate and ignore a no-op before baking: jitter below the dead zone
      // must never turn a parametric object into a free mesh.
      const meaningful = action.moves.filter((move) =>
        move.delta.some((value) => value !== 0),
      );
      if (meaningful.length === 0) return;
      const baked = object.mesh ?? bakeObject(object);
      if (!baked) return;
      const vertexCount = baked.positions.length / 3;
      for (const move of meaningful) {
        if (!Number.isInteger(move.index) || move.index < 0 || move.index >= vertexCount) {
          throw new CommandError(
            `“${object.name}” has no vertex ${move.index}.`,
            "out-of-range",
          );
        }
        if (!move.delta.every((value) => Number.isFinite(value))) {
          throw new CommandError("Vertex movement must be finite numbers.", "invalid-command");
        }
      }
      object.mesh = moveBakedVertices(
        baked,
        meaningful.map((move) => ({
          index: move.index,
          delta: [move.delta[0], move.delta[1], move.delta[2]] as [number, number, number],
        })),
      );
      return;
    }

    case "SET_APPEARANCE": {
      const patch = cleanAppearance(action.appearance);
      for (const index of resolveIndexes(draft, action.target, context.selection)) {
        Object.assign(draft.objects[index].appearance, patch);
      }
      return;
    }

    case "TRANSFORM": {
      for (const index of resolveIndexes(draft, action.target, context.selection)) {
        const object = draft.objects[index];
        object.transform = transformOf(object.transform, action);
      }
      return;
    }

    case "UNDO":
    case "REDO":
    case "CLARIFY":
    case "EXPLAIN_OBJECT":
    case "SHOW_EQUATIONS":
    case "MEASURE":
      // Handled by applyCommand, or impossible for read-only actions.
      return;
  }
}

/** Convert a parametric object to a baked mesh in place; already-baked is a no-op. */
function bakeObject(object: SceneObject): BakedMeshData | undefined {
  if (object.mesh) return object.mesh;
  if (!objectType(object.type)) {
    throw new CommandError(`Unknown object type “${object.type}”.`, "unknown-type");
  }
  const baked = bakeMesh(objectMesh(object));
  object.mesh = baked;
  delete object.resolution;
  return baked;
}

/** Resolve an object id, a name or $selected / $last / $all to indexes. */
export function resolveIndexes(
  draft: SceneDocument,
  target: string,
  selection: readonly string[],
): number[] {
  const objects = draft.objects;
  if (objects.length === 0) {
    throw new CommandError("There is nothing in the scene yet.", "empty-scene");
  }

  if (target === "$all") return objects.map((_, index) => index);
  if (target === "$last") return [objects.length - 1];
  if (target === "$selected") {
    const selected = new Set(selection);
    const indexes = objects.flatMap((object, index) => (selected.has(object.id) ? [index] : []));
    // "make it transparent" with nothing selected means the object you just
    // made; fall back to $last rather than asking a pointless question.
    return indexes.length > 0 ? indexes : [objects.length - 1];
  }

  const byId = objects.findIndex((object) => object.id === target);
  if (byId >= 0) return [byId];

  const wanted = fold(target);
  const byName = objects.flatMap((object, index) =>
    fold(object.name) === wanted ? [index] : [],
  );
  if (byName.length === 1) return byName;
  if (byName.length > 1) {
    throw new CommandError(`“${target}” matches more than one object.`, "ambiguous");
  }

  // Fall back to the registry vocabulary: "rotate the mobius" should find the
  // object named "Möbius band" even when the user did not say the full name.
  const byType = objects.flatMap((object, index) => {
    const spec = objectType(object.type);
    const words = [object.type, spec?.label ?? "", ...(spec?.synonyms ?? [])].map(fold);
    return words.includes(wanted) ? [index] : [];
  });
  if (byType.length === 1) return byType;
  if (byType.length > 1) {
    throw new CommandError(`“${target}” matches more than one object.`, "ambiguous");
  }
  throw new CommandError(`No object called “${target}”.`, "not-found");
}

function normaliseParams(
  spec: ObjectTypeSpec,
  incoming: ParamMap | undefined,
  base: ParamMap = defaultParams(spec),
): ParamMap {
  const params: ParamMap = { ...base };
  if (!incoming) return params;

  for (const [key, raw] of Object.entries(incoming)) {
    const param = spec.params[key];
    if (!param) {
      throw new CommandError(`A ${spec.label.toLowerCase()} has no parameter “${key}”.`, "unknown-param");
    }
    const millimetres = raw.unit === "mm" ? raw.value : toMillimetres(raw.value, raw.unit);
    if (!Number.isFinite(millimetres) || millimetres < param.min || millimetres > param.max) {
      throw new CommandError(
        `${spec.label} ${key} must be between ${param.min} and ${param.max} mm.`,
        "out-of-range",
      );
    }
    params[key] = { value: millimetres, unit: "mm" };
  }
  return params;
}

function cleanAppearance(patch: AppearancePatch | undefined): AppearancePatch {
  if (!patch) return {};
  const clean: AppearancePatch = {};
  for (const [key, value] of Object.entries(patch)) {
    if (value !== undefined) (clean as Record<string, unknown>)[key] = value;
  }
  return clean;
}

/**
 * Apply a TRANSFORM action. `transform` sets absolute components; `translate`,
 * `rotate` and `scaleBy` are relative, which is what pointer drags and "rotate
 * it 45 degrees" need.
 */
function transformOf(current: Transform, action: TransformAction): Transform {
  if (!action.transform && !action.translate && !action.rotate && !action.scaleBy) {
    throw new CommandError("A transform needs at least one change.", "invalid-command");
  }

  const next: Transform = {
    position: [...current.position],
    rotation: [...current.rotation],
    scale: [...current.scale],
  };

  if (action.transform?.position) next.position = [...action.transform.position];
  if (action.transform?.rotation) next.rotation = [...action.transform.rotation];
  if (action.transform?.scale) next.scale = [...action.transform.scale];

  if (action.translate) {
    next.position = add(next.position, action.translate);
  }
  if (action.rotate) {
    next.rotation = add(next.rotation, action.rotate).map(wrapDegrees) as Vec3;
  }
  if (action.scaleBy) {
    next.scale = multiply(next.scale, action.scaleBy);
  }

  return checkedTransform(next);
}

function add(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

function multiply(a: Vec3, b: Vec3): Vec3 {
  return [a[0] * b[0], a[1] * b[1], a[2] * b[2]];
}

/** Keep Euler angles in (-180, 180] so repeated drags stay readable. */
function wrapDegrees(value: number): number {
  const wrapped = ((value % 360) + 360) % 360;
  return wrapped > 180 ? wrapped - 360 : wrapped;
}

function checkedTransform(transform: Transform): Transform {
  const clone: Transform = {
    position: [...transform.position],
    rotation: [...transform.rotation],
    scale: [...transform.scale],
  };
  const values = [...clone.position, ...clone.rotation, ...clone.scale];
  if (!values.every((value) => Number.isFinite(value))) {
    throw new CommandError("Transform values must be finite numbers.");
  }
  if (clone.scale.some((value) => value <= 0)) {
    throw new CommandError("Scale values must be greater than zero.");
  }
  return clone;
}

function copyName(draft: SceneDocument, sourceName: string): string {
  const base = `${sourceName} copy`;
  const taken = new Set(draft.objects.map((object) => fold(object.name)));
  if (!taken.has(fold(base))) return base;
  let suffix = 2;
  while (taken.has(fold(`${base} ${suffix}`))) suffix += 1;
  return `${base} ${suffix}`;
}

function cloneParams(params: ParamMap): ParamMap {
  return JSON.parse(JSON.stringify(params)) as ParamMap;
}

function cloneBaked(mesh: BakedMeshData): BakedMeshData {
  const copy: BakedMeshData = {
    positions: [...mesh.positions],
    indices: [...mesh.indices],
  };
  if (mesh.polyFaces) copy.polyFaces = mesh.polyFaces.map((face) => [...face]);
  if (mesh.quads) copy.quads = mesh.quads.map((quad) => [...quad]);
  if (mesh.featureEdges) copy.featureEdges = [...mesh.featureEdges];
  if (mesh.uvs) copy.uvs = [...mesh.uvs];
  return copy;
}

function uniqueName(draft: SceneDocument, requested: string): string {
  const base = requested.trim() || "Object";
  const taken = new Set(draft.objects.map((object) => fold(object.name)));
  if (!taken.has(fold(base))) return base;
  let suffix = 2;
  while (taken.has(fold(`${base} ${suffix}`))) suffix += 1;
  return `${base} ${suffix}`;
}

/** Names compare case- and accent-insensitively: "mobius" finds "Möbius band". */
function fold(value: string): string {
  return value.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
}
