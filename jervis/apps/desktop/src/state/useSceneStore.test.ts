import { beforeEach, describe, expect, it } from "vitest";

import { resetScene, useSceneStore } from "./useSceneStore";

beforeEach(() => resetScene());

describe("useSceneStore", () => {
  it("runs create, undo and redo through the command bar API", () => {
    const created = useSceneStore.getState().run("create a cube");
    expect(created.ok).toBe(true);

    let state = useSceneStore.getState();
    expect(state.document.objects).toHaveLength(1);
    expect(state.canUndo).toBe(true);
    expect(state.lastMessage).toBe("Created Cube.");
    expect(state.commandLog.at(-1)?.text).toBe("create a cube");

    state.undo();
    state = useSceneStore.getState();
    expect(state.document.objects).toHaveLength(0);
    expect(state.canRedo).toBe(true);

    state.redo();
    state = useSceneStore.getState();
    expect(state.document.objects).toHaveLength(1);
    expect(state.version).toBeGreaterThan(2);
  });

  it("surfaces a no-match message without changing the scene", () => {
    const outcome = useSceneStore.getState().run("hello world");
    expect(outcome.ok).toBe(false);

    const state = useSceneStore.getState();
    expect(state.lastError).toContain("No local match");
    expect(state.document.objects).toHaveLength(0);
    expect(state.undoDepth).toBe(0);
  });

  it("selects objects for the next appearance command", () => {
    useSceneStore.getState().run("create a cube");
    useSceneStore.getState().run("create a sphere");
    const sphere = useSceneStore.getState().document.objects[1];

    useSceneStore.getState().select(sphere.id);
    useSceneStore.getState().run("make it transparent");

    const objects = useSceneStore.getState().document.objects;
    expect(objects[0].appearance.opacity).toBe(1);
    expect(objects[1].appearance.opacity).toBe(0.5);
  });
});
