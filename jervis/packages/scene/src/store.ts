import { SceneDocumentSchema, type SceneDocument } from "@jervis/schemas";
import {
  applyPatches,
  enablePatches,
  produceWithPatches,
  type Draft,
  type Patch,
} from "immer";

import { createId, createSceneDocument, nowIso } from "./document";

enablePatches();

export type CommandSource = "voice" | "text" | "gesture" | "mouse" | "ai";

/** One undoable step. Patches are the only record of what changed. */
export interface HistoryEntry {
  id: string;
  label: string;
  patches: Patch[];
  inversePatches: Patch[];
  source: CommandSource;
  timestamp: string;
  sessionId?: string;
}

export interface CommitMeta {
  label: string;
  source?: CommandSource;
  sessionId?: string;
  /** Merge into the previous entry when it shares a sessionId (a drag). */
  coalesce?: boolean;
}

type Listener = () => void;

/**
 * The single source of truth for the scene document.
 *
 * Every mutation flows through `commit`, which uses Immer patches to make the
 * change undoable. Selection is intentionally outside the document: changing
 * it is not a scene change and never enters history.
 */
export class SceneStore {
  private doc: SceneDocument;
  private selected: string[] = [];
  private undoStack: HistoryEntry[] = [];
  private redoStack: HistoryEntry[] = [];
  private rev = 0;
  private readonly listeners = new Set<Listener>();

  constructor(document: SceneDocument = createSceneDocument()) {
    this.doc = SceneDocumentSchema.parse(document);
  }

  get document(): SceneDocument {
    return this.doc;
  }

  get selection(): readonly string[] {
    return this.selected;
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  get undoDepth(): number {
    return this.undoStack.length;
  }

  get redoDepth(): number {
    return this.redoStack.length;
  }

  /** Monotonic scene revision. Selection and camera changes do not bump it. */
  get revision(): number {
    return this.rev;
  }

  /** Applied entries, oldest first. */
  history(): readonly HistoryEntry[] {
    return this.undoStack;
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  select(ids: readonly string[]): void {
    const existing = new Set(this.doc.objects.map((object) => object.id));
    const next = [...new Set(ids)].filter((id) => existing.has(id));
    if (next.length === this.selected.length && next.every((id, i) => this.selected[i] === id)) {
      return;
    }
    this.selected = next;
    this.emit();
  }

  toggleSelected(id: string): void {
    this.select(
      this.selected.includes(id)
        ? this.selected.filter((current) => current !== id)
        : [...this.selected, id],
    );
  }

  /** Replace the document (open project) and reset history. */
  load(document: SceneDocument): void {
    this.doc = SceneDocumentSchema.parse(document);
    this.selected = [];
    this.undoStack = [];
    this.redoStack = [];
    this.rev = 0;
    this.emit();
  }

  /**
   * Apply a mutation atomically and record it as one history entry.
   * Returns the entry, or null when the recipe changed nothing.
   */
  commit(mutate: (draft: Draft<SceneDocument>) => void, meta: CommitMeta): HistoryEntry | null {
    const [next, patches, inversePatches] = produceWithPatches(this.doc, mutate);

    // A recipe that changed nothing records no history entry, and does not
    // bump updatedAt either.
    if (patches.length === 0) return null;

    // Stamp updatedAt only after we know something changed.
    const [timestamped, timePatches, timeInversePatches] = produceWithPatches(next, (draft) => {
      draft.updatedAt = nowIso();
    });

    const entry: HistoryEntry = {
      id: createId("hist"),
      label: meta.label,
      patches: [...patches, ...timePatches],
      inversePatches: [...timeInversePatches, ...inversePatches],
      source: meta.source ?? "text",
      timestamp: nowIso(),
      sessionId: meta.sessionId,
    };

    const previous = this.undoStack.at(-1);
    if (
      meta.coalesce &&
      meta.sessionId &&
      previous &&
      previous.sessionId === meta.sessionId
    ) {
      // A continuous drag: append forward patches and prepend inverse patches
      // so undoing the merged entry rewinds the whole gesture.
      previous.patches.push(...entry.patches);
      previous.inversePatches.unshift(...entry.inversePatches);
      previous.timestamp = entry.timestamp;
    } else {
      this.undoStack.push(entry);
    }

    this.redoStack = [];
    // Validate our own output: the document is a trust boundary even for
    // locally produced state, and this catches a malformed command mutation
    // before the renderer or a project file sees it.
    this.doc = SceneDocumentSchema.parse(timestamped);
    this.pruneSelection();
    this.rev += 1;
    this.emit();
    return entry;
  }

  undo(): HistoryEntry | null {
    const entry = this.undoStack.pop();
    if (!entry) return null;
    this.doc = SceneDocumentSchema.parse(applyPatches(this.doc, entry.inversePatches));
    this.redoStack.push(entry);
    this.pruneSelection();
    this.rev += 1;
    this.emit();
    return entry;
  }

  redo(): HistoryEntry | null {
    const entry = this.redoStack.pop();
    if (!entry) return null;
    this.doc = SceneDocumentSchema.parse(applyPatches(this.doc, entry.patches));
    this.undoStack.push(entry);
    this.pruneSelection();
    this.rev += 1;
    this.emit();
    return entry;
  }

  private pruneSelection(): void {
    const existing = new Set(this.doc.objects.map((object) => object.id));
    const next = this.selected.filter((id) => existing.has(id));
    if (next.length !== this.selected.length) this.selected = next;
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }
}
