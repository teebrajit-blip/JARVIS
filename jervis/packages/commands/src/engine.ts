import { objectType, defaultParams, type ObjectTypeSpec } from "@jervis/geometry";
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
  type ParamMap,
  type SceneDocument,
  type SceneObject,
  type Transform,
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

export interface CommandOutcome {
  ok: boolean;
  /** Human-facing label recorded in history. */
  label: string;
  /** The history entry this command created or moved, when any. */
  entry: HistoryEntry | null;
  createdIds: string[];
  questions: string[];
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
  const pending: Action[] = [];
  let entry: HistoryEntry | null = null;

  const flush = () => {
    if (pending.length === 0) return;
    const batch = pending.splice(0);
    const applied = store.commit(
      (draft) => {
        for (const action of batch) applyAction(draft, action, context);
      },
      { label, source: envelope.source, sessionId: envelope.sessionId },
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
    case "DELETE_OBJECT":
      return "Delete object";
    case "SET_PARAMS":
      return "Change parameters";
    case "SET_APPEARANCE":
      return "Change appearance";
    case "UNDO":
      return "Undo";
    case "REDO":
      return "Redo";
    case "CLARIFY":
      return "Clarify";
  }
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
        const spec = objectType(object.type);
        if (!spec) {
          throw new CommandError(`“${object.name}” has an unknown type “${object.type}”.`, "unknown-type");
        }
        object.params = normaliseParams(spec, action.params, object.params);
      }
      return;
    }

    case "SET_APPEARANCE": {
      const patch = cleanAppearance(action.appearance);
      for (const index of resolveIndexes(draft, action.target, context.selection)) {
        Object.assign(draft.objects[index].appearance, patch);
      }
      return;
    }

    case "UNDO":
    case "REDO":
    case "CLARIFY":
      // Handled by applyCommand, which controls history.
      return;
  }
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
