import { defaultParams, OBJECT_TYPES } from "@jervis/geometry";
import { DEFAULT_APPEARANCE, IDENTITY_TRANSFORM, type SceneObject } from "@jervis/scene";
import { describe, expect, it } from "vitest";

import { objectSyncAction, planSceneSync, sameGeometryInputs } from "./sync";

function cube(overrides: Partial<SceneObject> = {}): SceneObject {
  return {
    id: "obj-cube",
    name: "Cube",
    type: "cube",
    params: defaultParams(OBJECT_TYPES.cube),
    appearance: { ...DEFAULT_APPEARANCE },
    transform: {
      position: [...IDENTITY_TRANSFORM.position],
      rotation: [...IDENTITY_TRANSFORM.rotation],
      scale: [...IDENTITY_TRANSFORM.scale],
    },
    createdAt: "2026-12-18T00:00:00.000Z",
    ...overrides,
  };
}

function sphere(id = "obj-sphere"): SceneObject {
  return {
    ...cube(),
    id,
    name: "Sphere",
    type: "sphere",
    params: defaultParams(OBJECT_TYPES.sphere),
  };
}

describe("incremental scene sync", () => {
  it("keeps unchanged objects and reports no geometry work", () => {
    const object = cube();
    const plan = planSceneSync(
      [{ id: object.id, object, selected: false }],
      [object],
      new Set(),
    );
    expect(plan.updates).toEqual([{ id: object.id, action: "keep" }]);
    expect(plan.removed).toEqual([]);
    expect(plan.hasGeometryChange).toBe(false);
  });

  it("uses transform-only updates for moving, rotating or scaling", () => {
    const before = cube();
    const moved = cube({
      transform: {
        position: [50, 0, 0],
        rotation: [0, 30, 0],
        scale: [1, 1, 1],
      },
    });
    expect(objectSyncAction(before, moved, false, false)).toBe("transform");
    expect(sameGeometryInputs(before, moved)).toBe(true);

    const plan = planSceneSync(
      [{ id: before.id, object: before, selected: false }],
      [moved],
      new Set(),
    );
    expect(plan.updates[0].action).toBe("transform");
    expect(plan.hasGeometryChange).toBe(true);
  });

  it("rebuilds when parameters, appearance, resolution, mesh or selection change", () => {
    const base = cube();
    const params = cube({
      params: { sideLength: { value: 80, unit: "mm" } },
    });
    const appearance = cube({
      appearance: { ...DEFAULT_APPEARANCE, opacity: 0.4 },
    });
    const resolution = cube({ resolution: { uSegments: 12, vSegments: 2 } });
    const baked = cube({
      mesh: { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 2] },
    });
    expect(objectSyncAction(base, params, false, false)).toBe("rebuild");
    expect(objectSyncAction(base, appearance, false, false)).toBe("rebuild");
    expect(objectSyncAction(base, resolution, false, false)).toBe("rebuild");
    expect(objectSyncAction(base, baked, false, false)).toBe("rebuild");
    expect(objectSyncAction(base, base, false, true)).toBe("rebuild");
  });

  it("plans additions and removals and marks section-affecting work", () => {
    const a = cube();
    const b = sphere();
    const plan = planSceneSync(
      [
        { id: a.id, object: a, selected: false },
        { id: "ghost", object: sphere("ghost"), selected: false },
      ],
      [a, b],
      new Set([b.id]),
    );
    expect(plan.updates).toEqual([
      { id: a.id, action: "keep" },
      { id: b.id, action: "rebuild" },
    ]);
    expect(plan.removed).toEqual(["ghost"]);
    expect(plan.hasGeometryChange).toBe(true);
  });

  it("treats equal new parameter objects as unchanged geometry but new mesh refs as rebuilds", () => {
    const a = cube();
    const equalCopy = { ...a, params: JSON.parse(JSON.stringify(a.params)) as SceneObject["params"] };
    expect(sameGeometryInputs(a, equalCopy)).toBe(true);
    const newMesh = cube({
      mesh: { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 2] },
    });
    const clonedMesh = { ...newMesh, mesh: { ...newMesh.mesh! } };
    expect(objectSyncAction(newMesh, clonedMesh, false, false)).toBe("rebuild");
  });
});
