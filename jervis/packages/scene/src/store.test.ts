import { describe, expect, it } from "vitest";

import {
  createId,
  createSceneDocument,
  DEFAULT_APPEARANCE,
  IDENTITY_TRANSFORM,
  SceneStore,
} from "./index";

function addCube(store: SceneStore, name = "Cube"): string {
  const id = createId("obj");
  store.commit(
    (draft) => {
      draft.objects.push({
        id,
        name,
        type: "cube",
        params: { sideLength: { value: 50, unit: "mm" } },
        appearance: { ...DEFAULT_APPEARANCE },
        transform: { ...IDENTITY_TRANSFORM },
        createdAt: new Date().toISOString(),
      });
    },
    { label: `Create ${name}` },
  );
  return id;
}

describe("SceneStore", () => {
  it("starts with a valid, empty document", () => {
    const store = new SceneStore();
    expect(store.document.objects).toEqual([]);
    expect(store.undoDepth).toBe(0);
    expect(store.redoDepth).toBe(0);
  });

  it("records one history entry per commit and leaves earlier documents untouched", () => {
    const store = new SceneStore();
    const before = store.document;
    addCube(store);

    expect(store.document.objects).toHaveLength(1);
    expect(store.undoDepth).toBe(1);
    expect(before.objects).toHaveLength(0);
    expect(store.document.updatedAt).not.toBe(before.updatedAt);
    expect(store.history()[0].label).toBe("Create Cube");
  });

  it("undoes and redoes the exact document", () => {
    const store = new SceneStore();
    addCube(store);
    const created = JSON.stringify(store.document);

    const undone = store.undo();
    expect(undone?.label).toBe("Create Cube");
    expect(store.document.objects).toHaveLength(0);
    expect(store.canUndo).toBe(false);
    expect(store.canRedo).toBe(true);

    store.redo();
    expect(JSON.stringify(store.document)).toBe(created);
    expect(store.canUndo).toBe(true);
    expect(store.canRedo).toBe(false);
  });

  it("records nothing for a commit that changes nothing", () => {
    const store = new SceneStore();
    addCube(store);
    const entry = store.commit(() => undefined, { label: "No-op" });

    expect(entry).toBeNull();
    expect(store.undoDepth).toBe(1);
    expect(store.document.objects).toHaveLength(1);
  });

  it("clears redo history when a new change lands", () => {
    const store = new SceneStore();
    addCube(store);
    store.undo();
    expect(store.canRedo).toBe(true);

    addCube(store, "Sphere");
    expect(store.canRedo).toBe(false);
    expect(store.document.objects).toHaveLength(1);
  });

  it("coalesces a drag session into one undoable entry", () => {
    const store = new SceneStore();
    addCube(store);

    store.commit(
      (draft) => {
        draft.objects[0].appearance.opacity = 0.8;
      },
      { label: "Drag opacity", sessionId: "drag-1", coalesce: true },
    );
    store.commit(
      (draft) => {
        draft.objects[0].appearance.opacity = 0.6;
      },
      { label: "Drag opacity", sessionId: "drag-1", coalesce: true },
    );

    expect(store.undoDepth).toBe(2);
    store.undo();
    expect(store.document.objects[0].appearance.opacity).toBe(1);
  });

  it("keeps selection out of history and prunes it when objects disappear", () => {
    const store = new SceneStore();
    const id = addCube(store);

    store.select([id]);
    expect(store.selection).toEqual([id]);
    expect(store.undoDepth).toBe(1);

    store.commit(
      (draft) => {
        draft.objects.splice(0, 1);
      },
      { label: "Delete Cube" },
    );
    expect(store.selection).toEqual([]);
    expect(store.undoDepth).toBe(2);

    store.undo();
    expect(store.document.objects).toHaveLength(1);
    expect(store.selection).toEqual([]);
  });

  it("loads a document and resets history", () => {
    const store = new SceneStore();
    addCube(store);

    store.load(createSceneDocument({ id: "scene-other", name: "Other", now: "2026-01-01T00:00:00.000Z" }));
    expect(store.document.id).toBe("scene-other");
    expect(store.document.objects).toHaveLength(0);
    expect(store.undoDepth).toBe(0);
    expect(store.redoDepth).toBe(0);
  });

  it("rejects an invalid document at the trust boundary", () => {
    const invalid = { ...createSceneDocument(), unit: "cm" };
    expect(() => new SceneStore(invalid as never)).toThrow();
    expect(() => new SceneStore().load(invalid as never)).toThrow();
  });
});
