import { SceneStore } from "@jervis/scene";
import type { Action, CommandEnvelope } from "@jervis/schemas";
import { describe, expect, it } from "vitest";

import { applyCommand } from "./engine";

function envelope(actions: Action[], sessionId?: string): CommandEnvelope {
  return { schemaVersion: 1, source: "gesture", sessionId, actions };
}

function createCube(): { store: SceneStore; id: string } {
  const store = new SceneStore();
  const outcome = applyCommand(store, {
    schemaVersion: 1,
    source: "text",
    actions: [{ type: "CREATE_OBJECT", objectType: "cube" }],
  });
  expect(outcome.ok).toBe(true);
  return { store, id: store.document.objects[0].id };
}

describe("bake and vertex commands", () => {
  it("bakes a parametric cube and restores the parametric form on undo", () => {
    const { store, id } = createCube();
    const before = store.document.objects[0];
    expect(before.mesh).toBeUndefined();

    const baked = applyCommand(
      store,
      envelope([{ type: "BAKE_MESH", target: id }]),
    );
    expect(baked.ok).toBe(true);
    const after = store.document.objects[0];
    expect(after.mesh?.positions).toHaveLength(8 * 3);
    expect(after.mesh?.indices).toHaveLength(36);
    expect(after.params).toEqual(before.params);
    expect(store.undoDepth).toBe(2);

    store.undo();
    expect(store.document.objects[0].mesh).toBeUndefined();
    expect(store.document.objects[0].params).toEqual(before.params);

    store.redo();
    expect(store.document.objects[0].mesh?.positions).toHaveLength(24);
  });

  it("bakes on the first vertex move as one undoable step", () => {
    const { store, id } = createCube();
    const outcome = applyCommand(
      store,
      envelope(
        [
          {
            type: "MOVE_VERTICES",
            target: id,
            moves: [{ index: 0, delta: [2, 3, 4] }],
          },
        ],
        "vertex-drag-1",
      ),
    );
    expect(outcome.ok).toBe(true);
    const object = store.document.objects[0];
    expect(object.mesh).toBeDefined();
    expect(object.mesh!.positions.slice(0, 3)).toEqual([-23, -22, -21]);
    expect(store.undoDepth).toBe(2);

    store.undo();
    expect(store.document.objects[0].mesh).toBeUndefined();
    expect(store.document.objects[0].params).toEqual({
      sideLength: { value: 50, unit: "mm" },
    });

    store.redo();
    expect(store.document.objects[0].mesh?.positions.slice(0, 3)).toEqual([-23, -22, -21]);
  });

  it("ignores zero moves without baking and rejects out-of-range vertices", () => {
    const { store, id } = createCube();
    const noop = applyCommand(
      store,
      envelope([
        { type: "MOVE_VERTICES", target: id, moves: [{ index: 0, delta: [0, 0, 0] }] },
      ]),
    );
    expect(noop.ok).toBe(true);
    expect(noop.entry).toBeNull();
    expect(store.document.objects[0].mesh).toBeUndefined();
    expect(store.undoDepth).toBe(1);

    const outOfRange = applyCommand(
      store,
      envelope([
        { type: "MOVE_VERTICES", target: id, moves: [{ index: 999, delta: [1, 0, 0] }] },
      ]),
    );
    expect(outOfRange.ok).toBe(false);
    expect(outOfRange.message).toContain("no vertex 999");
    expect(store.document.objects[0].mesh).toBeUndefined();
    expect(store.undoDepth).toBe(1);
  });

  it("coalesces a continuous gesture vertex drag under one sessionId", () => {
    const { store, id } = createCube();
    for (const x of [1, 2, 3]) {
      const outcome = applyCommand(
        store,
        envelope(
          [
            {
              type: "MOVE_VERTICES",
              target: id,
              moves: [{ index: 4, delta: [x, 0, 0] }],
            },
          ],
          "gesture-drag-7",
        ),
      );
      expect(outcome.ok).toBe(true);
    }
    const afterDrag = store.document.objects[0];
    expect(afterDrag.mesh?.positions.slice(12, 15)).toEqual([-25 + 6, -25, 25]);
    expect(store.undoDepth).toBe(2);

    store.undo();
    expect(store.document.objects[0].mesh).toBeUndefined();
    expect(store.document.objects[0].params.sideLength).toEqual({ value: 50, unit: "mm" });

    store.redo();
    expect(store.document.objects[0].mesh?.positions.slice(12, 15)).toEqual([-19, -25, 25]);
  });

  it("refuses parameter edits on a free mesh with a clear message", () => {
    const { store, id } = createCube();
    applyCommand(
      store,
      envelope([{ type: "MOVE_VERTICES", target: id, moves: [{ index: 0, delta: [1, 0, 0] }] }]),
    );
    const edited = applyCommand(
      store,
      envelope([
        {
          type: "SET_PARAMS",
          target: id,
          params: { sideLength: { value: 20, unit: "mm" } },
        },
      ]),
    );
    expect(edited.ok).toBe(false);
    expect(edited.message).toContain("free mesh");
    expect(store.document.objects[0].params.sideLength.value).toBe(50);
  });

  it("validates malformed vertex actions at the schema boundary", () => {
    const { store, id } = createCube();
    const malformed = [
      envelope([{ type: "MOVE_VERTICES", target: id, moves: [] }]),
      envelope([
        {
          type: "MOVE_VERTICES",
          target: id,
          moves: [{ index: -1, delta: [1, 0, 0] }],
        },
      ]),
      envelope([{ type: "BAKE_MESH" } as Action]),
    ];
    for (const command of malformed) {
      const outcome = applyCommand(store, command);
      expect(outcome.ok).toBe(false);
      expect(outcome.message).toContain("Command rejected");
    }
    expect(store.document.objects[0].mesh).toBeUndefined();
  });
});
