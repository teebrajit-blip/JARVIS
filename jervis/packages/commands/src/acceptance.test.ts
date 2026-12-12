// Phase 2 acceptance: typed "create a cube", then "undo", then "redo".
//
// This is the roadmap gate for phase 2 and runs headless in CI:
//   pnpm test:phase2
import { SceneDocumentSchema } from "@jervis/schemas";
import { SceneStore } from "@jervis/scene";
import { describe, expect, it } from "vitest";

import { applyCommand, parseLocalCommand } from "./index";

function type(store: SceneStore, text: string) {
  const command = parseLocalCommand(text);
  if (!command) throw new Error(`No local match for “${text}”`);
  return applyCommand(store, command);
}

describe("phase 2 acceptance", () => {
  it("creates a cube from text, undoes it, and redoes it", () => {
    const store = new SceneStore();

    const created = type(store, "create a cube");
    expect(created.ok).toBe(true);
    expect(store.document.objects).toHaveLength(1);
    expect(store.document.objects[0]).toMatchObject({
      name: "Cube",
      type: "cube",
      params: { sideLength: { value: 50, unit: "mm" } },
    });

    const undone = type(store, "undo");
    expect(undone.ok).toBe(true);
    expect(store.document.objects).toHaveLength(0);
    expect(store.canRedo).toBe(true);

    const redone = type(store, "redo");
    expect(redone.ok).toBe(true);
    expect(store.document.objects).toHaveLength(1);
    expect(store.canUndo).toBe(true);
    expect(store.canRedo).toBe(false);
  });

  it("keeps the document schema-valid and every change undoable", () => {
    const store = new SceneStore();
    const texts = [
      "create a cube",
      "create a Möbius band",
      "create a sphere of radius 12 cm",
      "make it transparent",
      "show diagonals on the cube",
      "delete the sphere",
    ];

    for (const text of texts) {
      const outcome = type(store, text);
      expect(outcome.ok, `${text}: ${outcome.message}`).toBe(true);
      expect(SceneDocumentSchema.safeParse(store.document).success).toBe(true);
    }

    const depth = store.undoDepth;
    expect(depth).toBe(texts.length);

    while (store.canUndo) {
      expect(SceneDocumentSchema.safeParse(store.document).success).toBe(true);
      store.undo();
    }
    expect(store.document.objects).toHaveLength(0);

    while (store.canRedo) {
      store.redo();
      expect(SceneDocumentSchema.safeParse(store.document).success).toBe(true);
    }
    expect(store.document.objects.length).toBeGreaterThan(0);
    expect(store.undoDepth).toBe(depth);
  });
});
