import {
  applyCommand,
  parseLocalCommand,
  type CommandOutcome,
  type Explanation,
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

import {
  AI_INVALID_MESSAGE,
  AI_OFFLINE_NO_MATCH_MESSAGE,
  AI_UNAVAILABLE_MESSAGE,
  requestOnlineInterpretation,
} from "../lib/aiRouter";
import { buildSceneSummary } from "../lib/sceneSummary";
import { useCoreStore } from "./useCoreStore";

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
  /** Last EXPLAIN_OBJECT / SHOW_EQUATIONS / MEASURE result. */
  explanation: Explanation | null;
  lastMessage: string | null;
  lastError: string | null;
  /** Deterministic local grammar only; fast and offline. */
  run: (text: string, source?: CommandSource) => CommandOutcome;
  /** Local grammar only; null when the text is not a local command. */
  tryLocalCommand: (text: string, source?: CommandSource) => CommandOutcome | null;
  /** Full router: local grammar first, then online AI when enabled. */
  runCommand: (text: string, source?: CommandSource) => Promise<CommandOutcome>;
  /** Apply one already-validated assistant envelope through the Action Engine. */
  applyAssistantCommands: (text: string, command: CommandEnvelope) => CommandOutcome;
  /** UI editors (properties panel, pointer drags) go through the same engine. */
  dispatch: (actions: Action[], options?: DispatchOptions) => CommandOutcome;
  undo: () => void;
  redo: () => void;
  select: (id: string, additive?: boolean) => void;
  clearSelection: () => void;
  clearExplanation: () => void;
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
      ...(outcome.explanation ? { explanation: outcome.explanation } : {}),
    }));
  };

  const emptyOutcome = (): CommandOutcome => {
    const outcome: CommandOutcome = {
      ok: false,
      label: "",
      entry: null,
      createdIds: [],
      questions: [],
      message: "Type a command first.",
    };
    record("", outcome);
    return outcome;
  };

  const applyLocal = (
    trimmed: string,
    source: CommandSource,
    options: { fallbackOnFailedExplanation?: boolean } = {},
  ): CommandOutcome | null => {
    const command = parseLocalCommand(trimmed);
    if (!command) return null;
    // Explanations and equations are the only local commands that can
    // plausibly also be a general question ("what is a torus?"). When the
    // scene cannot answer one, leave the text unmatched instead of logging a
    // pointless scene error first; the router can ask online chat or report
    // that online AI is off.
    const explanatory = isExplanatoryActions(command.actions);
    const outcome = applyCommand(scene, source === "text" ? command : { ...command, source });
    if (options.fallbackOnFailedExplanation && explanatory && !outcome.ok) return null;
    record(trimmed, outcome);
    return outcome;
  };

  const noMatch = (trimmed: string): CommandOutcome => {
    const outcome: CommandOutcome = {
      ok: false,
      label: trimmed,
      entry: null,
      createdIds: [],
      questions: [],
      message: AI_OFFLINE_NO_MATCH_MESSAGE,
    };
    record(trimmed, outcome);
    return outcome;
  };

  return {
    ...snapshot(),
    version: 0,
    commandLog: [],
    explanation: null,
    lastMessage: null,
    lastError: null,

    run: (text, source = "text") => {
      const trimmed = text.trim();
      if (!trimmed) return emptyOutcome();
      return applyLocal(trimmed, source) ?? noMatch(trimmed);
    },

    tryLocalCommand: (text, source = "text") => {
      const trimmed = text.trim();
      if (!trimmed) return null;
      // A scene explanation that cannot run is left unmatched so the router
      // can treat it as a general question (or report that online AI is off).
      return applyLocal(trimmed, source, { fallbackOnFailedExplanation: true });
    },

    runCommand: async (text, source = "text") => {
      const trimmed = text.trim();
      if (!trimmed) return emptyOutcome();

      // Local grammar always wins and never touches the network.
      const local = applyLocal(trimmed, source);
      if (local) return local;

      if (!useCoreStore.getState().aiEnabled) return noMatch(trimmed);

      // Online fallback: send only the command text and a bounded summary.
      set({ lastError: null, lastMessage: "Asking online AI…" });
      const summary = buildSceneSummary(scene.document, scene.selection, "create");
      const interpreted = await requestOnlineInterpretation(
        (method, params) => useCoreStore.getState().call(method, params),
        trimmed,
        summary,
      );

      if (interpreted.status === "ok" && interpreted.commands) {
        return get().applyAssistantCommands(trimmed, interpreted.commands);
      }

      const outcome: CommandOutcome = {
        ok: false,
        label: trimmed,
        entry: null,
        createdIds: [],
        questions: [],
        message: interpreted.message || AI_UNAVAILABLE_MESSAGE,
      };
      record(trimmed, outcome);
      return outcome;
    },

    applyAssistantCommands: (text, command) => {
      const trimmed = text.trim();
      const normalized: CommandEnvelope = {
        ...command,
        source: "ai",
        rawText: command.rawText?.trim() || trimmed,
      };
      const outcome = applyCommand(scene, normalized);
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
          ...(outcome.explanation ? { explanation: outcome.explanation } : {}),
        });
      }
      return outcome;
    },

    undo: () => {
      void get().runCommand("undo");
    },

    redo: () => {
      void get().runCommand("redo");
    },

    select: (id, additive = false) => {
      if (additive) scene.toggleSelected(id);
      else scene.select([id]);
    },

    clearSelection: () => scene.select([]),

    clearExplanation: () => set({ explanation: null }),

    loadDocument: (document) => {
      scene.load(document);
      set((state) => ({
        ...snapshot(),
        version: state.version + 1,
        explanation: null,
        lastMessage: null,
        lastError: null,
      }));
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
  useSceneStore.setState({
    explanation: null,
    commandLog: [],
    lastMessage: null,
    lastError: null,
  });
}

function isExplanatoryActions(actions: Action[]): boolean {
  return (
    actions.length > 0 &&
    actions.every((action) => action.type === "EXPLAIN_OBJECT" || action.type === "SHOW_EQUATIONS")
  );
}

function labelForActions(actions: Action[]): string {
  if (actions.length !== 1) return "Edit scene";
  const action = actions[0];
  switch (action.type) {
    case "CREATE_OBJECT":
      return `Create ${action.objectType}`;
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

// Keep the constant referenced in one place for tests and future callers.
export { AI_INVALID_MESSAGE };
