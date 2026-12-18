import { defaultParams, OBJECT_TYPES, objectMesh } from "@jervis/geometry";
import { DEFAULT_APPEARANCE, IDENTITY_TRANSFORM, type SceneObject } from "@jervis/scene";
import { DoubleSide, FrontSide, MeshBasicMaterial, MeshStandardMaterial } from "three";
import { describe, expect, it } from "vitest";

import { buildObjectView, buildSectionOverlay, disposeObjectView } from "./build";

function makeObject(
  type: keyof typeof OBJECT_TYPES,
  appearance: Partial<SceneObject["appearance"]> = {},
  params = defaultParams(OBJECT_TYPES[type]),
): SceneObject {
  return {
    id: `obj-${type}`,
    name: OBJECT_TYPES[type].label,
    type,
    params,
    appearance: { ...DEFAULT_APPEARANCE, ...appearance },
    transform: {
      position: [...IDENTITY_TRANSFORM.position],
      rotation: [...IDENTITY_TRANSFORM.rotation],
      scale: [...IDENTITY_TRANSFORM.scale],
    },
    createdAt: "2026-12-13T00:00:00.000Z",
  };
}

describe("buildObjectView", () => {
  it("maps a cube to eight shared positions and twelve triangles", () => {
    const view = buildObjectView(makeObject("cube"), false);
    expect(view.surface.geometry.getAttribute("position").count).toBe(8);
    expect(view.surface.geometry.getIndex()?.count).toBe(36);

    const material = view.surface.material as MeshStandardMaterial;
    expect(material).toBeInstanceOf(MeshStandardMaterial);
    expect(material.flatShading).toBe(true);
    expect(material.side).toBe(FrontSide);
    expect(material.transparent).toBe(false);
    expect(material.depthWrite).toBe(true);
  });

  it("switches to a double-sided, non-depth-writing material when translucent", () => {
    const view = buildObjectView(makeObject("cube", { opacity: 0.4 }), false);
    const material = view.surface.material as MeshStandardMaterial;
    expect(material.transparent).toBe(true);
    expect(material.opacity).toBe(0.4);
    expect(material.depthWrite).toBe(false);
    expect(material.side).toBe(DoubleSide);
  });

  it("builds fat-line edges and diagonals plus instanced vertex markers", () => {
    const view = buildObjectView(
      makeObject("cube", { showEdges: true, showDiagonals: true, showVertices: true }),
      true,
    );
    expect(view.edges).toBeDefined();
    expect(view.edges!.geometry.getAttribute("instanceStart").count).toBe(12);
    expect(view.diagonals).toBeDefined();
    expect(view.diagonals!.geometry.getAttribute("instanceStart").count).toBe(16);
    expect(view.vertices).toBeDefined();
    expect(view.vertices!.count).toBe(8);
    const marker = view.vertices!.material as MeshBasicMaterial;
    expect(marker.transparent).toBe(true);
    expect(marker.depthTest).toBe(false);
    expect(view.lineMaterials).toHaveLength(2);
  });

  it("keeps the Möbius band double-sided with closed rims and mesh diagonals", () => {
    const view = buildObjectView(
      makeObject("mobius", { showEdges: true, showDiagonals: true, showVertices: true }),
      false,
    );
    const material = view.surface.material as MeshStandardMaterial;
    expect(material.side).toBe(DoubleSide);
    expect(view.surface.geometry.getAttribute("position").count).toBe(96 * 9);
    expect(view.edges!.geometry.getAttribute("instanceStart").count).toBe(2 * 96);
    expect(view.diagonals!.geometry.getAttribute("instanceStart").count).toBe(96 * 8);
    expect(view.vertices!.count).toBe(96 * 9);
  });

  it("hides overlays the appearance turns off", () => {
    const view = buildObjectView(
      makeObject("cube", { showEdges: false, showDiagonals: false, showVertices: false }),
      false,
    );
    expect(view.edges).toBeUndefined();
    expect(view.diagonals).toBeUndefined();
    expect(view.vertices).toBeUndefined();
  });

  it("draws triangle-less curves through their feature edges even with edges hidden", () => {
    const view = buildObjectView(makeObject("parabola", { showEdges: false }), false);
    expect(view.surface.geometry.getIndex()?.count ?? 0).toBe(0);
    expect(view.edges).toBeDefined();
    expect(view.edges!.geometry.getAttribute("instanceStart").count).toBeGreaterThan(0);
    expect(view.lineMaterials).toHaveLength(1);
  });

  it("wraps cross-section segments in a disposable overlay", () => {
    const cube = makeObject("cube");
    const mesh = objectMesh(cube);
    const overlay = buildSectionOverlay(mesh, { enabled: true, axis: "x", offset: 0 });
    expect(overlay).not.toBeNull();
    expect(overlay!.object.geometry.getAttribute("instanceStart").count).toBeGreaterThan(0);
    overlay!.setResolution(800, 600);
    overlay!.dispose();

    expect(
      buildSectionOverlay(mesh, { enabled: false, axis: "x", offset: 0 }),
    ).toBeNull();
    expect(
      buildSectionOverlay(mesh, { enabled: true, axis: "x", offset: 500 }),
    ).toBeNull();
  });

  it("disposes resources and detaches the group", () => {
    const view = buildObjectView(makeObject("cube", { showVertices: true }), false);
    const parent = view.group;
    expect(parent.parent).toBeNull();
    disposeObjectView(view);
    expect(parent.parent).toBeNull();
  });
});
