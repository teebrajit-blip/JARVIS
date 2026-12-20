import { beforeEach, describe, expect, it, vi } from "vitest";

import { AI_INVALID_MESSAGE, AI_OFFLINE_NO_MATCH_MESSAGE, AI_UNAVAILABLE_MESSAGE } from "../lib/aiRouter";
import { useCoreStore } from "./useCoreStore";
import { resetScene, useSceneStore } from "./useSceneStore";

beforeEach(() => {
  resetScene();
  useCoreStore.setState({
    online: false,
    aiEnabled: false,
    aiStatus: "disabled",
  });
});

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
    expect(state.lastError).toBe(AI_OFFLINE_NO_MATCH_MESSAGE);
    expect(state.lastError).not.toContain("stack");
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

  it("keeps local grammar offline and never calls the core when it matches", async () => {
    const original = useCoreStore.getState().call;
    const call = vi.fn();
    useCoreStore.setState({ aiEnabled: true, online: true, aiStatus: "ready", call });
    try {
      const outcome = await useSceneStore.getState().runCommand("create a cube", "text");
      expect(outcome.ok).toBe(true);
      expect(useSceneStore.getState().document.objects).toHaveLength(1);
      expect(call).not.toHaveBeenCalled();
    } finally {
      useCoreStore.setState({
        aiEnabled: false,
        online: false,
        aiStatus: "disabled",
        call: original,
      });
    }
  });

  it("does not call the core for unmatched text while online AI is disabled", async () => {
    const original = useCoreStore.getState().call;
    const call = vi.fn();
    useCoreStore.setState({ aiEnabled: false, call });
    try {
      const outcome = await useSceneStore.getState().runCommand("make something fancy");
      expect(outcome.ok).toBe(false);
      expect(outcome.message).toBe(AI_OFFLINE_NO_MATCH_MESSAGE);
      expect(call).not.toHaveBeenCalled();
      expect(useSceneStore.getState().document.objects).toHaveLength(0);
    } finally {
      useCoreStore.setState({ call: original });
    }
  });

  it("applies a validated online AI command through the Action Engine", async () => {
    const original = useCoreStore.getState().call;
    useSceneStore.getState().run("create a cube");
    const call = vi.fn(async (method: string, params?: Record<string, unknown>) => {
      expect(method).toBe("ai.interpret");
      expect(params?.text).toBe("frobnicate the cube");
      const summary = JSON.parse(String(params?.sceneSummary));
      expect(summary.mode).toBe("create");
      expect(summary.objectCount).toBe(1);
      expect(summary.objects[0]).toMatchObject({ name: "Cube", type: "cube" });
      expect(String(params?.sceneSummary)).not.toContain("positions");
      expect(String(params?.sceneSummary)).not.toContain("mesh");
      return {
        schemaVersion: 1,
        status: "ok",
        message: "",
        commands: {
          schemaVersion: 1,
          source: "text",
          actions: [
            { type: "CREATE_OBJECT", objectType: "sphere", name: "Ball" },
            { type: "SET_APPEARANCE", target: "$last", appearance: { opacity: 0.5 } },
          ],
        },
      };
    });
    useCoreStore.setState({ aiEnabled: true, online: true, aiStatus: "ready", call });
    try {
      const outcome = await useSceneStore.getState().runCommand("frobnicate the cube", "text");
      expect(outcome.ok).toBe(true);
      expect(call).toHaveBeenCalledTimes(1);

      const state = useSceneStore.getState();
      expect(state.document.objects).toHaveLength(2);
      expect(state.document.objects[1]).toMatchObject({
        name: "Ball",
        type: "sphere",
        appearance: { opacity: 0.5 },
      });
      expect(state.history[0]).toMatchObject({ source: "ai", label: "frobnicate the cube" });
      expect(state.commandLog.at(-1)).toMatchObject({
        text: "frobnicate the cube",
        ok: true,
      });
      expect(state.lastError).toBeNull();
    } finally {
      useCoreStore.setState({
        aiEnabled: false,
        online: false,
        aiStatus: "disabled",
        call: original,
      });
    }
  });

  it("rejects an invalid online AI envelope without touching the scene", async () => {
    const original = useCoreStore.getState().call;
    useSceneStore.getState().run("create a cube");
    const depth = useSceneStore.getState().undoDepth;
    const call = vi.fn(async () => ({
      schemaVersion: 1,
      status: "ok",
      message: "",
      commands: {
        schemaVersion: 1,
        source: "ai",
        actions: [{ type: "RUN_CODE", code: "alert(1)" }],
      },
    }));
    useCoreStore.setState({ aiEnabled: true, online: true, aiStatus: "ready", call });
    try {
      const outcome = await useSceneStore.getState().runCommand("do something odd");
      expect(outcome.ok).toBe(false);
      expect(outcome.message).toBe(AI_INVALID_MESSAGE);
      const state = useSceneStore.getState();
      expect(state.lastError).toBe(AI_INVALID_MESSAGE);
      expect(state.document.objects).toHaveLength(1);
      expect(state.undoDepth).toBe(depth);
    } finally {
      useCoreStore.setState({
        aiEnabled: false,
        online: false,
        aiStatus: "disabled",
        call: original,
      });
    }
  });

  it("maps an invalid AI result and transport failure to short offline messages", async () => {
    const original = useCoreStore.getState().call;
    useCoreStore.setState({
      aiEnabled: true,
      online: true,
      aiStatus: "ready",
      call: vi.fn(async () => ({
        schemaVersion: 1,
        status: "invalid",
        message: AI_INVALID_MESSAGE,
      })),
    });
    try {
      const invalid = await useSceneStore.getState().runCommand("hmm");
      expect(invalid.ok).toBe(false);
      expect(invalid.message).toBe(AI_INVALID_MESSAGE);
    } finally {
      useCoreStore.setState({ call: original, aiEnabled: false, online: false, aiStatus: "disabled" });
    }

    useCoreStore.setState({
      aiEnabled: true,
      online: true,
      aiStatus: "ready",
      call: vi.fn(async () => {
        throw new Error("socket exploded\n    at secretStack");
      }),
    });
    try {
      const unavailable = await useSceneStore.getState().runCommand("hmm");
      expect(unavailable.ok).toBe(false);
      expect(unavailable.message).toBe(AI_UNAVAILABLE_MESSAGE);
      expect(unavailable.message).not.toContain("secretStack");
      expect(useSceneStore.getState().lastError).toBe(AI_UNAVAILABLE_MESSAGE);
      expect(useSceneStore.getState().document.objects).toHaveLength(0);
    } finally {
      useCoreStore.setState({
        aiEnabled: false,
        online: false,
        aiStatus: "disabled",
        call: original,
      });
    }
  });

  it("stores measurement explanations without touching history", async () => {
    useSceneStore.getState().run("create a cube");
    const depth = useSceneStore.getState().undoDepth;

    const outcome = await useSceneStore.getState().runCommand("what is the volume of the cube");
    expect(outcome.ok).toBe(true);
    expect(useSceneStore.getState().undoDepth).toBe(depth);
    expect(useSceneStore.getState().document.objects).toHaveLength(1);
    expect(useSceneStore.getState().explanation).toMatchObject({
      kind: "measure",
      target: "Cube",
    });
    expect(useSceneStore.getState().explanation?.text).toContain("125.0 cm³");
  });

  it("stores and clears offline math explanations without touching history", async () => {
    useSceneStore.getState().run("create a cube");
    const depth = useSceneStore.getState().undoDepth;

    const outcome = await useSceneStore.getState().runCommand("show equations for the cube");
    expect(outcome.ok).toBe(true);
    expect(useSceneStore.getState().undoDepth).toBe(depth);
    expect(useSceneStore.getState().document.objects).toHaveLength(1);
    const explanation = useSceneStore.getState().explanation;
    expect(explanation?.kind).toBe("equations");
    expect(explanation?.target).toBe("Cube");
    expect(explanation?.equations.length).toBeGreaterThan(0);

    const explained = await useSceneStore.getState().runCommand("explain the cube");
    expect(explained.ok).toBe(true);
    expect(useSceneStore.getState().explanation?.kind).toBe("explain");
    expect(useSceneStore.getState().explanation?.text).toContain("regular hexahedron");

    useSceneStore.getState().clearExplanation();
    expect(useSceneStore.getState().explanation).toBeNull();
  });

  it("exposes local-only matching and applies validated assistant envelopes", () => {
    const local = useSceneStore.getState().tryLocalCommand("create a cube");
    expect(local?.ok).toBe(true);
    expect(useSceneStore.getState().document.objects).toHaveLength(1);

    const logLength = useSceneStore.getState().commandLog.length;
    const missed = useSceneStore.getState().tryLocalCommand("what is a torus?");
    expect(missed).toBeNull();
    expect(useSceneStore.getState().commandLog).toHaveLength(logLength);
    expect(useSceneStore.getState().lastError).toBeNull();

    const outcome = useSceneStore.getState().applyAssistantCommands("add a sphere", {
      schemaVersion: 1,
      source: "ai",
      rawText: "add a sphere",
      actions: [{ type: "CREATE_OBJECT", objectType: "sphere", name: "Ball" }],
    });
    expect(outcome.ok).toBe(true);
    expect(useSceneStore.getState().document.objects).toHaveLength(2);
    expect(useSceneStore.getState().document.objects[1].name).toBe("Ball");
    expect(useSceneStore.getState().history[0]).toMatchObject({ source: "ai", label: "add a sphere" });
  });
});
