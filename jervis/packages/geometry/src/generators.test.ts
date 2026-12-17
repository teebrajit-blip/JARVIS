import { describe, expect, it } from "vitest";

import {
  coneMesh,
  cubeMesh,
  cylinderMesh,
  eulerCharacteristic,
  mobiusMesh,
  objectDiagonals,
  objectMesh,
  pentagonMesh,
  sphereMesh,
  torusMesh,
  boundaryEdgeCount,
  surfaceArea,
  volume,
} from "./index";
import { OBJECT_TYPES, defaultParams, type ObjectTypeSpec } from "./registry";

function approximately(value: number, expected: number, tolerance = 0.01): void {
  expect(Math.abs(value - expected) / Math.abs(expected)).toBeLessThanOrEqual(tolerance);
}

describe("cube", () => {
  it("has eight corners, six quad faces and twelve feature edges", () => {
    const mesh = cubeMesh({ sideLength: 50 });
    expect(mesh.positions.length / 3).toBe(8);
    expect(mesh.indices.length / 3).toBe(12);
    expect(mesh.polyFaces).toHaveLength(6);
    expect(mesh.featureEdges.length / 2).toBe(12);
    expect(eulerCharacteristic(mesh)).toBe(2);
  });

  it("measures area and volume exactly for a known side", () => {
    const mesh = cubeMesh({ sideLength: 50 });
    expect(surfaceArea(mesh)).toBeCloseTo(6 * 50 * 50, 6);
    expect(volume(mesh)).toBeCloseTo(50 ** 3, 6);
    expect(boundaryEdgeCount(mesh)).toBe(0);
  });

  it("defines twelve face diagonals and four body diagonals", () => {
    const mesh = cubeMesh({ sideLength: 50 });
    const diagonals = objectDiagonals({
      type: "cube",
      params: defaultParams(OBJECT_TYPES.cube),
    });
    expect(diagonals.length / 2).toBe(16);
    expect(mesh.quads).toBeUndefined();
  });
});

describe("sphere", () => {
  it("is a closed genus-0 surface", () => {
    const mesh = sphereMesh({ radius: 30, uSegments: 48, vSegments: 24 });
    expect(mesh.positions.length / 3).toBe(2 + 23 * 48);
    expect(mesh.indices.length / 3).toBe(2 * 48 * 23);
    expect(boundaryEdgeCount(mesh)).toBe(0);
    expect(eulerCharacteristic(mesh)).toBe(2);
  });

  it("matches the analytic area and volume within tessellation error", () => {
    const radius = 30;
    const mesh = sphereMesh({ radius, uSegments: 48, vSegments: 24 });
    approximately(surfaceArea(mesh), 4 * Math.PI * radius ** 2);
    approximately(volume(mesh)!, (4 / 3) * Math.PI * radius ** 3);
  });

  it("has no diagonals", () => {
    expect(objectDiagonals({ type: "sphere", params: defaultParams(OBJECT_TYPES.sphere) })).toHaveLength(0);
  });
});

describe("cylinder and cone", () => {
  it("builds closed surfaces with analytic volume", () => {
    const cylinder = cylinderMesh({ radius: 25, height: 60, uSegments: 64 });
    expect(eulerCharacteristic(cylinder)).toBe(2);
    expect(boundaryEdgeCount(cylinder)).toBe(0);
    approximately(volume(cylinder)!, Math.PI * 25 ** 2 * 60);
    approximately(
      surfaceArea(cylinder),
      2 * Math.PI * 25 * 60 + 2 * Math.PI * 25 ** 2,
    );

    const cone = coneMesh({ radius: 25, height: 60, uSegments: 64 });
    expect(eulerCharacteristic(cone)).toBe(2);
    expect(boundaryEdgeCount(cone)).toBe(0);
    approximately(volume(cone)!, (Math.PI * 25 ** 2 * 60) / 3);
    approximately(
      surfaceArea(cone),
      Math.PI * 25 * Math.hypot(25, 60) + Math.PI * 25 ** 2,
    );
  });
});

describe("torus", () => {
  it("has Euler characteristic zero and quad cells for diagonals", () => {
    const mesh = torusMesh({ radius: 40, tubeRadius: 12, uSegments: 64, vSegments: 24 });
    expect(mesh.positions.length / 3).toBe(64 * 24);
    expect(mesh.indices.length / 3).toBe(2 * 64 * 24);
    expect(mesh.quads).toHaveLength(64 * 24);
    expect(eulerCharacteristic(mesh)).toBe(0);
    expect(boundaryEdgeCount(mesh)).toBe(0);
  });

  it("matches the analytic area and volume", () => {
    const radius = 40;
    const tube = 12;
    const mesh = torusMesh({ radius, tubeRadius: tube, uSegments: 64, vSegments: 24 });
    approximately(volume(mesh)!, 2 * Math.PI ** 2 * radius * tube ** 2, 0.02);
    approximately(surfaceArea(mesh), 4 * Math.PI ** 2 * radius * tube, 0.02);
    expect(objectDiagonals({ type: "torus", params: defaultParams(OBJECT_TYPES.torus) })).toHaveLength(
      64 * 24 * 2,
    );
  });
});

describe("Möbius band", () => {
  it("is one watertight twisted sheet with two boundary rims", () => {
    const mesh = mobiusMesh({ radius: 20, width: 40, uSegments: 96, vSegments: 8 });
    expect(mesh.positions.length / 3).toBe(96 * 9);
    expect(mesh.indices.length / 3).toBe(2 * 96 * 8);
    expect(mesh.quads).toHaveLength(96 * 8);
    expect(boundaryEdgeCount(mesh)).toBe(2 * 96);
    expect(mesh.featureEdges.length / 2).toBe(2 * 96);
    expect(eulerCharacteristic(mesh)).toBe(0);
  });

  it("has no enclosed volume and no gaps along the seam", () => {
    const mesh = mobiusMesh({ radius: 20, width: 40, uSegments: 96, vSegments: 8 });
    expect(volume(mesh)).toBeNull();
    expect(surfaceArea(mesh)).toBeGreaterThan(0);
  });

  it("defines one mesh diagonal per quad cell", () => {
    const diagonals = objectDiagonals({
      type: "mobius",
      params: defaultParams(OBJECT_TYPES.mobius),
    });
    expect(diagonals.length / 2).toBe(96 * 8);
  });
});

describe("pentagon", () => {
  it("is a flat polygon with five corners and five diagonals", () => {
    const mesh = pentagonMesh({ sideLength: 40 });
    expect(mesh.positions.length / 3).toBe(5);
    expect(mesh.polyFaces).toHaveLength(1);
    expect(mesh.featureEdges.length / 2).toBe(5);
    for (let i = 0; i < mesh.positions.length; i += 3) {
      expect(mesh.positions[i + 2]).toBe(0);
    }
    expect(objectDiagonals({ type: "pentagon", params: defaultParams(OBJECT_TYPES.pentagon) })).toHaveLength(
      5 * 2,
    );
  });
});

describe("registry", () => {
  it("generates a usable mesh for every registered type", () => {
    for (const [type, spec] of Object.entries(OBJECT_TYPES)) {
      const params = defaultParams(spec);
      const mesh = objectMesh({ type, params });
      expect(mesh.positions.length, type).toBeGreaterThan(0);
      expect(mesh.indices.length, type).toBeGreaterThan(0);
      expect(mesh.indices.length % 3, type).toBe(0);
      expect(mesh.edges.length, type).toBeGreaterThan(0);
      expect(mesh.edges.length % 2, type).toBe(0);
      for (const value of mesh.positions) expect(Number.isFinite(value), type).toBe(true);
      for (const index of mesh.indices) {
        expect(index, type).toBeGreaterThanOrEqual(0);
        expect(index, type).toBeLessThan(mesh.positions.length / 3);
      }
    }
  }, 60_000);

  it("declares shading and tessellation for every type", () => {
    for (const spec of Object.values(OBJECT_TYPES) as ObjectTypeSpec[]) {
      expect(["smooth", "flat"]).toContain(spec.shading);
      expect(spec.tessellation.uSegments).toBeGreaterThan(0);
      expect(spec.tessellation.vSegments).toBeGreaterThan(0);
      expect(typeof spec.generate).toBe("function");
    }
  });
});
