// Phase 9 acceptance: the v1.0 shape library, 2D shapes, polyhedra,
// parametric tools, cross-sections and topology measurements work fully
// offline and every scene change goes through the validated Action Engine.
//
// Run with: pnpm test:phase9:acceptance
import { objectType } from "@jervis/geometry";
import { SceneDocumentSchema } from "@jervis/schemas";
import { SceneStore } from "@jervis/scene";
import { describe, expect, it } from "vitest";

import { applyCommand, parseLocalCommand } from "./index";

function type(store: SceneStore, text: string) {
  const command = parseLocalCommand(text);
  if (!command) throw new Error(`No local match for “${text}”`);
  return applyCommand(store, command);
}

const V1_SHAPES: Array<[string, string, string]> = [
  ["triangle", "triangle", "Triangle"],
  ["square", "square", "Square"],
  ["rectangle", "rectangle", "Rectangle"],
  ["pentagon", "pentagon", "Pentagon"],
  ["hexagon", "hexagon", "Hexagon"],
  ["octagon", "octagon", "Octagon"],
  ["circle", "circle", "Circle"],
  ["ellipse", "ellipse", "Ellipse"],
  ["star", "star", "Star"],
  ["parabola", "parabola", "Parabola"],
  ["hyperbola", "hyperbola", "Hyperbola"],
  ["cube", "cube", "Cube"],
  ["sphere", "sphere", "Sphere"],
  ["cylinder", "cylinder", "Cylinder"],
  ["cone", "cone", "Cone"],
  ["torus", "torus", "Torus"],
  ["mobius band", "mobius", "Möbius band"],
  ["tetrahedron", "tetrahedron", "Tetrahedron"],
  ["octahedron", "octahedron", "Octahedron"],
  ["icosahedron", "icosahedron", "Icosahedron"],
  ["dodecahedron", "dodecahedron", "Dodecahedron"],
  ["prism", "prism", "Prism"],
  ["pyramid", "pyramid", "Pyramid"],
  ["klein bottle", "klein", "Klein bottle"],
  ["helicoid", "helicoid", "Helicoid"],
];

describe("phase 9 acceptance", () => {
  it("creates all 25 v1.0 shapes offline, schema-valid and undoable", () => {
    const store = new SceneStore();
    for (const [phrase, typeId, label] of V1_SHAPES) {
      const outcome = type(store, `create a ${phrase}`);
      expect(outcome.ok, `${phrase}: ${outcome.message}`).toBe(true);
      expect(SceneDocumentSchema.safeParse(store.document).success).toBe(true);
      expect(store.document.objects.at(-1)).toMatchObject({ name: label, type: typeId });
    }
    expect(store.document.objects).toHaveLength(25);
    const dimensions = store.document.objects.map((object) => objectType(object.type)?.dimension);
    expect(dimensions.filter((dimension) => dimension === 2)).toHaveLength(11);
    expect(dimensions.filter((dimension) => dimension === 3)).toHaveLength(14);
    const depth = store.undoDepth;
    expect(depth).toBe(25);

    while (store.canUndo) {
      store.undo();
      expect(SceneDocumentSchema.safeParse(store.document).success).toBe(true);
    }
    expect(store.document.objects).toHaveLength(0);
    while (store.canRedo) {
      store.redo();
      expect(SceneDocumentSchema.safeParse(store.document).success).toBe(true);
    }
    expect(store.document.objects).toHaveLength(25);
  });

  it("drives 2D mode, sections, resolution, duplication and measurements through commands", () => {
    const store = new SceneStore();
    expect(type(store, "create a rectangle width 4 cm height 2 cm").ok).toBe(true);
    const rectangle = store.document.objects[0];
    expect(rectangle.params).toEqual({
      width: { value: 40, unit: "mm" },
      height: { value: 20, unit: "mm" },
    });

    expect(type(store, "switch to 2D").ok).toBe(true);
    expect(store.document.viewMode).toBe("2d");
    expect(type(store, "show cross-section along x at 10 mm").ok).toBe(true);
    expect(store.document.section).toEqual({ enabled: true, axis: "x", offset: 10 });

    expect(type(store, "set resolution to 32").ok).toBe(true);
    expect(store.document.objects[0].resolution).toEqual({ uSegments: 32, vSegments: 1 });

    expect(type(store, "duplicate the rectangle 5 cm right").ok).toBe(true);
    expect(store.document.objects.map((object) => object.name)).toEqual([
      "Rectangle",
      "Rectangle copy",
    ]);
    expect(store.document.objects[1].transform.position).toEqual([50, 0, 0]);

    const depth = store.undoDepth;
    const before = JSON.stringify(store.document);
    const measured = type(store, "what is the area of the rectangle");
    expect(measured.ok).toBe(true);
    expect(measured.entry).toBeNull();
    expect(measured.explanation).toMatchObject({ kind: "measure", target: "Rectangle" });
    expect(measured.explanation?.text).toContain("8.0 cm²");
    expect(measured.explanation?.text).toContain("open surface");
    expect(store.undoDepth).toBe(depth);
    expect(JSON.stringify(store.document)).toBe(before);

    expect(type(store, "hide the cross-section").ok).toBe(true);
    expect(store.document.section?.enabled).toBe(false);
    expect(type(store, "switch to 3D").ok).toBe(true);
    expect(store.document.viewMode).toBe("3d");

    // Undo walks back through mode, section, duplicate, resolution and section.
    store.undo();
    expect(store.document.viewMode).toBe("2d");
    store.undo();
    expect(store.document.section?.enabled).toBe(true);
    store.undo();
    expect(store.document.objects).toHaveLength(1);
    store.undo();
    expect(store.document.objects[0].resolution).toBeUndefined();
    store.undo();
    expect(store.document.section).toBeUndefined();
    store.undo();
    expect(store.document.viewMode).toBeUndefined();
    expect(SceneDocumentSchema.safeParse(store.document).success).toBe(true);
  });
});
