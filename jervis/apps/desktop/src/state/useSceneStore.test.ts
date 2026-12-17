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

  it("applies properties-panel edits through the command pipeline", () => {
    useSceneStore.getState().run("create a cube");
    const cube = useSceneStore.getState().document.objects[0];

    const params = useSceneStore.getState().dispatch([
      { type: "SET_PARAMS", target: cube.id, params: { sideLength: { value: 20, unit: "mm" } } },
    ]);
    expect(params.ok).toBe(true);
    expect(useSceneStore.getState().document.objects[0].params.sideLength).toEqual({
      value: 20,
      unit: "mm",
    });

    const transform = useSceneStore.getState().dispatch([
      { type: "TRANSFORM", target: cube.id, transform: { rotation: [0, 30, 0] } },
    ]);
    expect(transform.ok).toBe(true);
    expect(useSceneStore.getState().document.objects[0].transform.rotation).toEqual([0, 30, 0]);

    const appearance = useSceneStore.getState().dispatch([
      { type: "SET_APPEARANCE", target: cube.id, appearance: { wireframe: true, showVertices: false } },
    ]);
    expect(appearance.ok).toBe(true);
    expect(useSceneStore.getState().document.objects[0].appearance).toMatchObject({
      wireframe: true,
      showVertices: false,
    });

    useSceneStore.getState().undo();
    expect(useSceneStore.getState().document.objects[0].appearance.wireframe).toBe(false);
  });

  it("merges a pointer drag into one history entry", () => {
    useSceneStore.getState().run("create a cube");
    const cube = useSceneStore.getState().document.objects[0];
    const depth = useSceneStore.getState().undoDepth;

    for (const degrees of [5, 10, 15]) {
      const outcome = useSceneStore.getState().dispatch(
        [{ type: "TRANSFORM", target: cube.id, rotate: [0, degrees, 0] }],
        { source: "mouse", sessionId: "drag-test", label: "Rotate Cube" },
      );
      expect(outcome.ok).toBe(true);
    }

    const state = useSceneStore.getState();
    expect(state.document.objects[0].transform.rotation).toEqual([0, 30, 0]);
    expect(state.undoDepth).toBe(depth + 1);

    state.undo();
    expect(useSceneStore.getState().document.objects[0].transform.rotation).toEqual([0, 0, 0]);
  });
});
