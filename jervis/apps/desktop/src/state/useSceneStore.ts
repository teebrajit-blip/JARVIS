import {
  applyCommand,
  parseLocalCommand,
  type CommandOutcome,
} from "@jervis/commands";
import {
  createSceneDocument,
  SceneStore,
  type CommandSource,
  type HistoryEntry,
  type SceneDocument,
} from "@jervis/scene";
import type { Action, CommandEnvelope } from "@jervis/schemas";
import { create } from "zustand";

export interface CommandLogEntry {
  id: number;
  at: string;
  text: string;
  ok: boolean;
  message: string;
}

export interface DispatchOptions {
  source?: CommandSource;
  /** Groups a slider or pointer drag into one history entry. */
  sessionId?: string;
  /** Human-facing history label. */
  label?: string;
  /** Add the edit to the visible command log (typed commands only by default). */
  log?: boolean;
}

interface SceneUiState {
  /** Bumped on every scene change so selectors re-run. */
  version: number;
  /** Monotonic store revision, used by autosave to ignore selection changes. */
  revision: number;
  document: SceneDocument;
  selection: string[];
  canUndo: boolean;
  canRedo: boolean;
  undoDepth: number;
  redoDepth: number;
  /** Newest first. */
  history: HistoryEntry[];
  commandLog: CommandLogEntry[];
  lastMessage: string | null;
  lastError: string | null;
  run: (text: string, source?: CommandSource) => CommandOutcome;
  /** UI editors (properties panel, pointer drags) go through the same engine. */
  dispatch: (actions: Action[], options?: DispatchOptions) => CommandOutcome;
  undo: () => void;
  redo: () => void;
  select: (id: string, additive?: boolean) => void;
  clearSelection: () => void;
  /** Open a project: replaces the document and resets history. */
  loadDocument: (document: SceneDocument) => void;
  /** Rename the scene through the command store so it stays undoable. */
  renameScene: (name: string) => void;
}

/** The one scene store the whole app shares. */
const scene = new SceneStore();

let logSeq = 0;

function snapshot() {
  return {
    document: scene.document,
    revision: scene.revision,
    selection: [...scene.selection],
    canUndo: scene.canUndo,
    canRedo: scene.canRedo,
    undoDepth: scene.undoDepth,
    redoDepth: scene.redoDepth,
    history: [...scene.history()].reverse(),
  };
}

function noMatch(text: string): CommandOutcome {
  return {
    ok: false,
    label: text,
    entry: null,
    createdIds: [],
    questions: [],
    message: `No local match for “${text}”. Online AI fallback arrives in phase 8.`,
  };
}

export const useSceneStore = create<SceneUiState>((set, get) => {
  scene.subscribe(() => {
    set((state) => ({ ...snapshot(), version: state.version + 1 }));
  });

  const record = (text: string, outcome: CommandOutcome) => {
    set((state) => ({
      commandLog: [
        ...state.commandLog,
        {
          id: ++logSeq,
          at: new Date().toLocaleTimeString([], { hour12: false }),
          text,
          ok: outcome.ok,
          message: outcome.message,
        },
      ].slice(-50),
      lastMessage: outcome.ok ? outcome.message : null,
      lastError: outcome.ok ? null : outcome.message,
    }));
  };

  return {
    ...snapshot(),
    version: 0,
    commandLog: [],
    lastMessage: null,
    lastError: null,

    run: (text, source = "text") => {
      const trimmed = text.trim();
      if (!trimmed) {
        const outcome: CommandOutcome = {
          ok: false,
          label: "",
          entry: null,
          createdIds: [],
          questions: [],
          message: "Type a command first.",
        };
        record(trimmed, outcome);
        return outcome;
      }

      const command = parseLocalCommand(trimmed);
      if (!command) {
        const outcome = noMatch(trimmed);
        record(trimmed, outcome);
        return outcome;
      }

      // The grammar labels everything "text"; the source only changes for
      // pointer/gesture/AI callers, which arrive in later phases.
      const outcome = applyCommand(
        scene,
        source === "text" ? command : { ...command, source },
      );
      record(trimmed, outcome);
      return outcome;
    },

    dispatch: (actions, options = {}) => {
      const label = options.label?.trim() || labelForActions(actions);
      const command: CommandEnvelope = {
        schemaVersion: 1,
        source: options.source ?? "mouse",
        sessionId: options.sessionId,
        rawText: label,
        actions,
      };
      const outcome = applyCommand(scene, command);
      if (options.log) record(label, outcome);
      else {
        set({
          lastMessage: outcome.ok ? outcome.message : null,
          lastError: outcome.ok ? null : outcome.message,
        });
      }
      return outcome;
    },

    undo: () => {
      get().run("undo");
    },

    redo: () => {
      get().run("redo");
    },

    select: (id, additive = false) => {
      if (additive) scene.toggleSelected(id);
      else scene.select([id]);
    },

    clearSelection: () => scene.select([]),

    loadDocument: (document) => {
      scene.load(document);
      set((state) => ({ ...snapshot(), version: state.version + 1 }));
    },

    renameScene: (name) => {
      const next = name.trim();
      if (!next || next === scene.document.name) return;
      scene.commit(
        (draft) => {
          draft.name = next;
        },
        { label: "Rename project", source: "mouse" },
      );
    },
  };
});

/** Test helper: replace the scene with an empty document. */
export function resetScene(): void {
  scene.load(createSceneDocument());
}

function labelForActions(actions: Action[]): string {
  if (actions.length !== 1) return "Edit scene";
  const action = actions[0];
  switch (action.type) {
    case "CREATE_OBJECT":
      return `Create ${action.objectType}`;
    case "DELETE_OBJECT":
      return "Delete object";
    case "SET_PARAMS":
      return "Change parameters";
    case "SET_APPEARANCE":
      return "Change appearance";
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
    case "CLARIFY":
      return "Clarify";
  }
}
