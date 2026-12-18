import { CommandEnvelope, SceneDocumentSchema } from "@jervis/schemas";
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

describe("Action Engine: transforms", () => {
  it("rotates a named object relative to its current rotation", () => {
    const store = new SceneStore();
    run(store, "create a cube");

    const outcome = run(store, "rotate the cube 30 degrees around the y axis");
    expect(outcome.ok).toBe(true);
    expect(store.document.objects[0].transform.rotation).toEqual([0, 30, 0]);
    expect(store.undoDepth).toBe(2);

    store.undo();
    expect(store.document.objects[0].transform.rotation).toEqual([0, 0, 0]);
  });

  it("sets absolute components, translates and scales", () => {
    const store = new SceneStore();
    run(store, "create a cube");

    const absolute = applyCommand(
      store,
      envelope([
        {
          type: "TRANSFORM",
          target: "cube",
          transform: { position: [10, 20, 30], rotation: [45, 0, 0], scale: [2, 2, 2] },
        },
      ]),
    );
    expect(absolute.ok).toBe(true);
    expect(store.document.objects[0].transform).toEqual({
      position: [10, 20, 30],
      rotation: [45, 0, 0],
      scale: [2, 2, 2],
    });

    const relative = applyCommand(
      store,
      envelope([
        {
          type: "TRANSFORM",
          target: "cube",
          translate: [5, 0, 0],
          rotate: [0, 30, 0],
          scaleBy: [0.5, 0.5, 0.5],
        },
      ]),
    );
    expect(relative.ok).toBe(true);
    expect(store.document.objects[0].transform).toEqual({
      position: [15, 20, 30],
      rotation: [45, 30, 0],
      scale: [1, 1, 1],
    });
  });

  it("wraps Euler angles into (-180, 180]", () => {
    const store = new SceneStore();
    run(store, "create a cube");
    run(store, "rotate it 200 degrees around y");
    expect(store.document.objects[0].transform.rotation).toEqual([0, -160, 0]);
  });

  it("resolves a numbered name and reports an ambiguous type", () => {
    const store = new SceneStore();
    run(store, "create a cube");
    run(store, "create a cube");
    expect(store.document.objects.map((object) => object.name)).toEqual(["Cube", "Cube 2"]);

    // An exact name wins over the type fallback: "the cube" is Cube.
    const exact = run(store, "rotate the cube 15 degrees");
    expect(exact.ok).toBe(true);
    expect(store.document.objects[0].transform.rotation).toEqual([0, 15, 0]);

    // The numbered name picks one of them and the angle ignores that suffix.
    const numbered = run(store, "rotate the cube 2 30 degrees");
    expect(numbered.ok).toBe(true);
    expect(store.document.objects[1].transform.rotation).toEqual([0, 30, 0]);

    // A bare type with two instances and no exact-name match is ambiguous.
    run(store, "create a Möbius band");
    run(store, "create a Möbius band");
    const ambiguous = run(store, "rotate the mobius 10 degrees");
    expect(ambiguous.ok).toBe(false);
    expect(ambiguous.message).toContain("more than one");
    expect(store.document.objects[3].transform.rotation).toEqual([0, 0, 0]);
  });

  it("coalesces a pointer drag into one undoable entry", () => {
    const store = new SceneStore();
    run(store, "create a cube");
    const id = store.document.objects[0].id;
    const depth = store.undoDepth;

    for (const dx of [10, 12, 14]) {
      const outcome = applyCommand(store, {
        schemaVersion: 1,
        source: "mouse",
        sessionId: "drag-1",
        actions: [{ type: "TRANSFORM", target: id, rotate: [0, dx, 0] }],
      });
      expect(outcome.ok).toBe(true);
    }

    expect(store.undoDepth).toBe(depth + 1);
    expect(store.document.objects[0].transform.rotation).toEqual([0, 36, 0]);
    store.undo();
    expect(store.document.objects[0].transform.rotation).toEqual([0, 0, 0]);
  });

  it("rejects an empty or invalid transform without touching the scene", () => {
    const store = new SceneStore();
    run(store, "create a cube");

    const empty = applyCommand(
      store,
      envelope([{ type: "TRANSFORM", target: "cube" }]),
    );
    expect(empty.ok).toBe(false);
    expect(store.document.objects[0].transform.rotation).toEqual([0, 0, 0]);

    const negative = applyCommand(
      store,
      envelope([{ type: "TRANSFORM", target: "cube", scaleBy: [-1, 1, 1] }]),
    );
    expect(negative.ok).toBe(false);
    expect(store.document.objects[0].transform.scale).toEqual([1, 1, 1]);
  });
});

describe("Action Engine: math explanations", () => {
  it("explains a cube from the offline registry without history", () => {
    const store = new SceneStore();
    run(store, "create a cube");
    const before = JSON.stringify(store.document);
    const depth = store.undoDepth;

    const outcome = run(store, "explain the cube");
    expect(outcome.ok).toBe(true);
    expect(outcome.entry).toBeNull();
    expect(outcome.explanation).toMatchObject({
      kind: "explain",
      target: "Cube",
    });
    expect(outcome.explanation?.text).toContain("regular hexahedron");
    expect(outcome.explanation?.equations.map((equation) => equation.label)).toEqual([
      "Volume",
      "Surface area",
      "Space diagonal",
    ]);
    expect(outcome.explanation?.equations[0].latex).toBe("V = s^{3}");
    expect(outcome.message).toBe(outcome.explanation?.text);
    expect(store.undoDepth).toBe(depth);
    expect(JSON.stringify(store.document)).toBe(before);
  });

  it("shows built-in equations for a named or selected object", () => {
    const store = new SceneStore();
    run(store, "create a sphere");
    const depth = store.undoDepth;
    const before = JSON.stringify(store.document);

    const named = run(store, "show equations for the sphere");
    expect(named.ok).toBe(true);
    expect(named.explanation).toMatchObject({
      kind: "equations",
      target: "Sphere",
      text: "Equations for Sphere:",
    });
    expect(named.explanation?.equations.map((equation) => equation.latex)).toEqual([
      "V = \\frac{4}{3}\\pi r^{3}",
      "A = 4\\pi r^{2}",
    ]);
    expect(named.message).toBe("Equations for Sphere: Volume, Surface area.");

    const implicit = run(store, "show equations");
    expect(implicit.ok).toBe(true);
    expect(implicit.explanation?.target).toBe("Sphere");
    expect(store.undoDepth).toBe(depth);
    expect(JSON.stringify(store.document)).toBe(before);
  });

  it("uses AI-supplied explanation text and LaTeX when present", () => {
    const store = new SceneStore();
    run(store, "create a cube");
    const depth = store.undoDepth;

    const explained = applyCommand(
      store,
      envelope(
        [{ type: "EXPLAIN_OBJECT", target: "cube", text: "A cube has six faces." }],
        "ai",
      ),
    );
    expect(explained.ok).toBe(true);
    expect(explained.explanation).toMatchObject({
      kind: "explain",
      target: "Cube",
      text: "A cube has six faces.",
    });
    // Missing AI equations fall back to the offline registry.
    expect(explained.explanation?.equations).toHaveLength(3);

    const equations = applyCommand(
      store,
      envelope(
        [
          {
            type: "SHOW_EQUATIONS",
            target: "cube",
            text: "Cube formulas:",
            latex: ["  V = a^{3}  "],
          },
        ],
        "ai",
      ),
    );
    expect(equations.ok).toBe(true);
    expect(equations.explanation).toEqual({
      kind: "equations",
      target: "Cube",
      text: "Cube formulas:",
      equations: [{ latex: "V = a^{3}" }],
    });
    expect(equations.message).toBe("Cube formulas:");
    expect(store.undoDepth).toBe(depth);
  });

  it("rejects explanations without exactly one target and leaves the scene untouched", () => {
    const store = new SceneStore();
    const empty = run(store, "explain the cube");
    expect(empty.ok).toBe(false);
    expect(empty.message).toContain("nothing in the scene");

    run(store, "create a cube");
    run(store, "create a sphere");
    const ambiguous = applyCommand(
      store,
      envelope([{ type: "SHOW_EQUATIONS", target: "$all" }]),
    );
    expect(ambiguous.ok).toBe(false);
    expect(ambiguous.message).toContain("exactly one");
    expect(store.document.objects).toHaveLength(2);
  });
});

describe("Action Engine: v1.0 library and phase 9 tools", () => {
  it("creates every registered 2D and 3D shape with millimetre defaults", () => {
    const phrases = [
      "triangle",
      "square",
      "rectangle",
      "pentagon",
      "hexagon",
      "octagon",
      "circle",
      "ellipse",
      "star",
      "parabola",
      "hyperbola",
      "cube",
      "sphere",
      "cylinder",
      "cone",
      "torus",
      "mobius band",
      "tetrahedron",
      "octahedron",
      "icosahedron",
      "dodecahedron",
      "prism",
      "pyramid",
      "klein bottle",
      "helicoid",
    ];
    const store = new SceneStore();
    for (const phrase of phrases) {
      const outcome = run(store, `create a ${phrase}`);
      expect(outcome.ok, `${phrase}: ${outcome.message}`).toBe(true);
    }
    expect(store.document.objects).toHaveLength(25);
    expect(new Set(store.document.objects.map((object) => object.type)).size).toBe(25);
    expect(
      store.document.objects.every((object) =>
        Object.values(object.params).every((value) => value.unit === "mm"),
      ),
    ).toBe(true);
    expect(SceneDocumentSchema.safeParse(store.document).success).toBe(true);
  });

  it("keeps 2D shapes planar at z = 0 and converts their units", () => {
    const store = new SceneStore();
    const created = run(store, "create a rectangle width 4 cm height 2 cm");
    expect(created.ok).toBe(true);
    const rectangle = store.document.objects[0];
    expect(rectangle.type).toBe("rectangle");
    expect(rectangle.params).toEqual({
      width: { value: 40, unit: "mm" },
      height: { value: 20, unit: "mm" },
    });
    expect(rectangle.transform.position).toEqual([0, 0, 0]);

    const measured = run(store, "measure the rectangle");
    expect(measured.ok).toBe(true);
    expect(measured.entry).toBeNull();
    expect(measured.explanation).toMatchObject({ kind: "measure", target: "Rectangle" });
    expect(measured.explanation?.text).toContain("8.0 cm²");
    expect(measured.explanation?.text).toContain("open surface");
  });

  it("duplicates objects with independent parameters, appearance, resolution and baked meshes", () => {
    const store = new SceneStore();
    run(store, "create a cube");
    run(store, "make it transparent");
    run(store, "set resolution to 4");

    const duplicated = run(store, "duplicate the cube 2 cm right");
    expect(duplicated.ok).toBe(true);
    expect(store.document.objects.map((object) => object.name)).toEqual(["Cube", "Cube copy"]);
    const [source, copy] = store.document.objects;
    expect(copy.transform.position).toEqual([20, 0, 0]);
    expect(copy.appearance.opacity).toBe(0.5);
    expect(copy.resolution).toEqual({ uSegments: 4, vSegments: 1 });
    expect(copy.params).not.toBe(source.params);

    run(store, "duplicate the cube");
    expect(store.document.objects.map((object) => object.name)).toEqual([
      "Cube",
      "Cube copy",
      "Cube copy 2",
    ]);

    store.undo();
    expect(store.document.objects).toHaveLength(2);

    // A baked mesh is cloned deeply, not shared.
    const bake = applyCommand(
      store,
      envelope([{ type: "BAKE_MESH", target: "cube" }]),
    );
    expect(bake.ok).toBe(true);
    const bakedCopy = run(store, "duplicate the cube");
    expect(bakedCopy.ok).toBe(true);
    const baked = store.document.objects.find((object) => object.name === "Cube");
    const clone = store.document.objects.find((object) => object.name === "Cube copy 2");
    expect(baked?.mesh).toBeDefined();
    expect(clone?.mesh).toBeDefined();
    expect(clone?.mesh?.positions).toEqual(baked?.mesh?.positions);
    expect(clone?.mesh?.positions).not.toBe(baked?.mesh?.positions);
  });

  it("sets per-object resolution presets and rejects edits on free meshes", () => {
    const store = new SceneStore();
    run(store, "create a sphere");
    const defaulted = run(store, "set resolution to 64");
    expect(defaulted.ok).toBe(true);
    expect(store.document.objects[0].resolution).toEqual({ uSegments: 64, vSegments: 24 });

    const patched = applyCommand(
      store,
      envelope([{ type: "SET_RESOLUTION", target: "sphere", resolution: { vSegments: 12 } }]),
    );
    expect(patched.ok).toBe(true);
    expect(store.document.objects[0].resolution).toEqual({ uSegments: 64, vSegments: 12 });

    store.undo();
    expect(store.document.objects[0].resolution).toEqual({ uSegments: 64, vSegments: 24 });

    const baked = applyCommand(store, envelope([{ type: "BAKE_MESH", target: "sphere" }]));
    expect(baked.ok).toBe(true);
    expect(store.document.objects[0].resolution).toBeUndefined();
    const rejected = applyCommand(
      store,
      envelope([{ type: "SET_RESOLUTION", target: "sphere", resolution: { uSegments: 32 } }]),
    );
    expect(rejected.ok).toBe(false);
    expect(rejected.message).toContain("free mesh");
  });

  it("stores view mode and cross-section state as undoable document state", () => {
    const store = new SceneStore();
    const switched = run(store, "switch to 2D");
    expect(switched.ok).toBe(true);
    expect(store.document.viewMode).toBe("2d");

    const section = run(store, "show cross-section along x at 10 mm");
    expect(section.ok).toBe(true);
    expect(store.document.section).toEqual({ enabled: true, axis: "x", offset: 10 });
    expect(SceneDocumentSchema.safeParse(store.document).success).toBe(true);

    const moved = run(store, "show cross-section along z at 2 cm");
    expect(moved.ok).toBe(true);
    expect(store.document.section).toEqual({ enabled: true, axis: "z", offset: 20 });

    const hidden = run(store, "hide the cross-section");
    expect(hidden.ok).toBe(true);
    expect(store.document.section?.enabled).toBe(false);

    const back = run(store, "switch to 3D");
    expect(back.ok).toBe(true);
    expect(store.document.viewMode).toBe("3d");

    store.undo();
    store.undo();
    store.undo();
    store.undo();
    store.undo();
    expect(store.document.viewMode).toBeUndefined();
    expect(store.document.section).toBeUndefined();

    const rejected = applyCommand(
      store,
      envelope([{ type: "SET_SECTION_PLANE", offset: Number.NaN }]),
    );
    expect(rejected.ok).toBe(false);
  });

  it("measures objects read-only from topology and never pollutes history", () => {
    const store = new SceneStore();
    run(store, "create a cube");
    const depth = store.undoDepth;
    const before = JSON.stringify(store.document);

    const measured = run(store, "measure the cube");
    expect(measured.ok).toBe(true);
    expect(measured.entry).toBeNull();
    expect(measured.explanation).toMatchObject({ kind: "measure", target: "Cube" });
    expect(measured.explanation?.text).toContain("8 vertices");
    // Mesh topology counts the 12 cube edges plus the 6 face diagonals that
    // split each square into two triangles.
    expect(measured.explanation?.text).toContain("18 edges");
    expect(measured.explanation?.text).toContain("12 triangles");
    expect(measured.explanation?.text).toContain("125.0 cm³");
    expect(store.undoDepth).toBe(depth);
    expect(JSON.stringify(store.document)).toBe(before);

    const ambiguous = run(store, "create a cube");
    expect(ambiguous.ok).toBe(true);
    const wrong = run(store, "measure everything");
    expect(wrong.ok).toBe(false);
    expect(wrong.message).toContain("exactly one");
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
