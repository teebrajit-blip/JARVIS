import type { CommandEnvelope } from "@jervis/schemas";
import { SceneStore } from "@jervis/scene";
import { describe, expect, it } from "vitest";

import { applyCommand, parseLocalCommand } from "./index";

function run(store: SceneStore, text: string) {
  const command = parseLocalCommand(text);
  expect(command, `expected a match for “${text}”`).not.toBeNull();
  return applyCommand(store, command!);
}

function envelope(actions: CommandEnvelope["actions"], source: CommandEnvelope["source"] = "text"): CommandEnvelope {
  return { schemaVersion: 1, source, actions };
}

describe("Action Engine: create", () => {
  it("creates a cube with millimetre defaults in one history entry", () => {
    const store = new SceneStore();
    const outcome = run(store, "create a cube");

    expect(outcome.ok).toBe(true);
    expect(outcome.message).toBe("Created Cube.");
    expect(store.document.objects).toHaveLength(1);
    expect(store.undoDepth).toBe(1);

    const cube = store.document.objects[0];
    expect(cube.name).toBe("Cube");
    expect(cube.type).toBe("cube");
    expect(cube.params.sideLength).toEqual({ value: 50, unit: "mm" });
    expect(cube.appearance.opacity).toBe(1);
    expect(outcome.entry?.label).toBe("create a cube");
    expect(outcome.entry?.source).toBe("text");
  });

  it("converts command units to millimetres", () => {
    const store = new SceneStore();
    run(store, "create a cube of side 5 cm");
    expect(store.document.objects[0].params.sideLength).toEqual({ value: 50, unit: "mm" });
  });

  it("keeps names unique", () => {
    const store = new SceneStore();
    run(store, "create a cube");
    run(store, "create a cube");
    run(store, "create a cube");

    expect(store.document.objects.map((object) => object.name)).toEqual([
      "Cube",
      "Cube 2",
      "Cube 3",
    ]);
  });

  it("rejects an unknown object type without touching the scene", () => {
    const store = new SceneStore();
    const outcome = applyCommand(
      store,
      envelope([{ type: "CREATE_OBJECT", objectType: "banana" }]),
    );

    expect(outcome.ok).toBe(false);
    expect(outcome.message).toContain("banana");
    expect(store.document.objects).toHaveLength(0);
    expect(store.undoDepth).toBe(0);
  });

  it("rejects out-of-range parameters without touching the scene", () => {
    const store = new SceneStore();
    const outcome = applyCommand(
      store,
      envelope([
        {
          type: "CREATE_OBJECT",
          objectType: "cube",
          params: { sideLength: { value: 100, unit: "m" } },
        },
      ]),
    );

    expect(outcome.ok).toBe(false);
    expect(outcome.message).toContain("between");
    expect(store.document.objects).toHaveLength(0);
  });

  it("is atomic: one bad action rolls back the whole envelope", () => {
    const store = new SceneStore();
    const outcome = applyCommand(
      store,
      envelope([
        { type: "CREATE_OBJECT", objectType: "cube" },
        {
          type: "SET_PARAMS",
          target: "$last",
          params: { sideLength: { value: 100, unit: "m" } },
        },
      ]),
    );

    expect(outcome.ok).toBe(false);
    expect(store.document.objects).toHaveLength(0);
    expect(store.undoDepth).toBe(0);
  });
});

describe("Action Engine: appearance and parameters", () => {
  it("applies appearance to the last object when nothing is selected", () => {
    const store = new SceneStore();
    run(store, "create a cube");
    const outcome = run(store, "make it transparent");

    expect(outcome.ok).toBe(true);
    expect(store.document.objects[0].appearance.opacity).toBe(0.5);
    expect(store.undoDepth).toBe(2);

    store.undo();
    expect(store.document.objects[0].appearance.opacity).toBe(1);
  });

  it("targets a named object, including accented names", () => {
    const store = new SceneStore();
    run(store, "create a Möbius band");
    expect(store.document.objects[0].name).toBe("Möbius band");

    const outcome = applyCommand(
      store,
      envelope([
        {
          type: "SET_APPEARANCE",
          target: "mobius band",
          appearance: { wireframe: true, showDiagonals: true },
        },
      ]),
    );

    expect(outcome.ok).toBe(true);
    expect(store.document.objects[0].appearance).toMatchObject({
      wireframe: true,
      showDiagonals: true,
    });
  });

  it("updates parameters in millimetres and validates ranges", () => {
    const store = new SceneStore();
    run(store, "create a cube");

    const updated = applyCommand(
      store,
      envelope([
        {
          type: "SET_PARAMS",
          target: "cube",
          params: { sideLength: { value: 10, unit: "cm" } },
        },
      ]),
    );
    expect(updated.ok).toBe(true);
    expect(store.document.objects[0].params.sideLength).toEqual({ value: 100, unit: "mm" });

    store.undo();
    expect(store.document.objects[0].params.sideLength).toEqual({ value: 50, unit: "mm" });
  });
});

describe("Action Engine: history operations", () => {
  it("undoes and redoes through the command pipeline", () => {
    const store = new SceneStore();
    run(store, "create a cube");

    const undone = run(store, "undo");
    expect(undone.ok).toBe(true);
    expect(undone.message).toContain("Undid");
    expect(store.document.objects).toHaveLength(0);

    const redone = run(store, "redo");
    expect(redone.ok).toBe(true);
    expect(redone.message).toContain("Redid");
    expect(store.document.objects).toHaveLength(1);
  });

  it("reports an empty history without failing", () => {
    const store = new SceneStore();
    const outcome = run(store, "undo");
    expect(outcome.ok).toBe(true);
    expect(outcome.message).toBe("Nothing to undo.");
    expect(outcome.entry).toBeNull();
  });

  it("groups a multi-action sentence into one undoable entry", () => {
    const store = new SceneStore();
    const outcome = applyCommand(
      store,
      envelope([
        { type: "CREATE_OBJECT", objectType: "cube" },
        { type: "SET_APPEARANCE", target: "$last", appearance: { opacity: 0.25 } },
      ]),
    );

    expect(outcome.ok).toBe(true);
    expect(store.undoDepth).toBe(1);
    expect(store.document.objects[0].appearance.opacity).toBe(0.25);

    store.undo();
    expect(store.document.objects).toHaveLength(0);
  });

  it("deletes the selection and restores it on undo", () => {
    const store = new SceneStore();
    run(store, "create a cube");
    run(store, "create a cube");
    const first = store.document.objects[0].id;
    store.select([first]);

    const outcome = run(store, "delete this");
    expect(outcome.ok).toBe(true);
    expect(store.document.objects.map((object) => object.name)).toEqual(["Cube 2"]);

    store.undo();
    expect(store.document.objects.map((object) => object.name)).toEqual(["Cube", "Cube 2"]);
  });

  it("deletes every object with $all", () => {
    const store = new SceneStore();
    run(store, "create a cube");
    run(store, "create a sphere");

    const outcome = run(store, "delete everything");
    expect(outcome.ok).toBe(true);
    expect(store.document.objects).toHaveLength(0);

    store.undo();
    expect(store.document.objects).toHaveLength(2);
  });
});

describe("Action Engine: trust boundary", () => {
  it("rejects a malformed envelope", () => {
    const store = new SceneStore();
    const outcome = applyCommand(store, {
      schemaVersion: 2,
      source: "text",
      actions: [{ type: "UNDO" }],
    } as never);

    expect(outcome.ok).toBe(false);
    expect(outcome.message).toContain("Command rejected");
  });

  it("returns CLARIFY questions without mutating the scene", () => {
    const store = new SceneStore();
    const outcome = applyCommand(
      store,
      envelope([{ type: "CLARIFY", question: "Which cube do you mean?" }]),
    );

    expect(outcome.ok).toBe(true);
    expect(outcome.questions).toEqual(["Which cube do you mean?"]);
    expect(outcome.entry).toBeNull();
    expect(store.document.objects).toHaveLength(0);
  });

  it("fails on an empty scene when a target is required", () => {
    const store = new SceneStore();
    const outcome = run(store, "make it transparent");
    expect(outcome.ok).toBe(false);
    expect(outcome.message).toContain("nothing in the scene");
  });
});
