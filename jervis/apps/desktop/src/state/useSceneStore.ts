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
import { create } from "zustand";

export interface CommandLogEntry {
  id: number;
  at: string;
  text: string;
  ok: boolean;
  message: string;
}

interface SceneUiState {
  /** Bumped on every scene change so selectors re-run. */
  version: number;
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
  undo: () => void;
  redo: () => void;
  select: (id: string, additive?: boolean) => void;
  clearSelection: () => void;
}

/** The one scene store the whole app shares. */
const scene = new SceneStore();

let logSeq = 0;

function snapshot() {
  return {
    document: scene.document,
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
  };
});

/** Test helper: replace the scene with an empty document. */
export function resetScene(): void {
  scene.load(createSceneDocument());
}
