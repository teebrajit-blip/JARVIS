import { describe, expect, it } from "vitest";

import {
  boundaryEdgeCount,
  circleMesh,
  coneMesh,
  cubeMesh,
  cylinderMesh,
  dodecahedronMesh,
  ellipseMesh,
  eulerCharacteristic,
  helicoidMesh,
  hexagonMesh,
  hyperbolaMesh,
  icosahedronMesh,
  kleinMesh,
  mobiusMesh,
  objectDiagonals,
  objectMesh,
  octagonMesh,
  octahedronMesh,
  parabolaMesh,
  pentagonMesh,
  prismMesh,
  pyramidMesh,
  rectangleMesh,
  sphereMesh,
  squareMesh,
  starMesh,
  surfaceArea,
  tetrahedronMesh,
  torusMesh,
  triangleMesh,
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

describe("phase 9: 2D shapes", () => {
  it("builds every planar shape in the XY plane", () => {
    for (const type of [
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
    ] as const) {
      const mesh = objectMesh({ type, params: defaultParams(OBJECT_TYPES[type]) });
      for (let i = 2; i < mesh.positions.length; i += 3) {
        expect(mesh.positions[i], type).toBe(0);
      }
      expect(mesh.positions.length, type).toBeGreaterThan(0);
      expect(mesh.edges.length, type).toBeGreaterThan(0);
      const spec = OBJECT_TYPES[type];
      expect(spec.dimension, type).toBe(2);
    }
  });

  it("has exact vertex and diagonal counts for regular polygons", () => {
    expect(triangleMesh({ sideLength: 40 }).positions.length / 3).toBe(3);
    expect(squareMesh({ sideLength: 40 }).positions.length / 3).toBe(4);
    expect(rectangleMesh({ width: 60, height: 40 }).positions.length / 3).toBe(4);
    expect(hexagonMesh({ sideLength: 40 }).positions.length / 3).toBe(6);
    expect(octagonMesh({ sideLength: 40 }).positions.length / 3).toBe(8);
    expect(circleMesh({ radius: 25, uSegments: 32 }).positions.length / 3).toBe(32);
    expect(ellipseMesh({ width: 80, height: 50, uSegments: 32 }).positions.length / 3).toBe(32);
    expect(starMesh({ radius: 30, innerRadius: 12 }).positions.length / 3).toBe(11);

    const diagonalPairs = (type: keyof typeof OBJECT_TYPES) =>
      objectDiagonals({ type, params: defaultParams(OBJECT_TYPES[type]) }).length / 2;
    expect(diagonalPairs("triangle")).toBe(0);
    expect(diagonalPairs("square")).toBe(2);
    expect(diagonalPairs("rectangle")).toBe(2);
    expect(diagonalPairs("hexagon")).toBe(9);
    expect(diagonalPairs("octagon")).toBe(20);
    expect(diagonalPairs("circle")).toBe(0);
    expect(diagonalPairs("ellipse")).toBe(0);
  });

  it("matches analytic areas for polygons, circle and ellipse", () => {
    expect(surfaceArea(squareMesh({ sideLength: 40 }))).toBeCloseTo(1600, 6);
    expect(surfaceArea(triangleMesh({ sideLength: 40 }))).toBeCloseTo(
      (Math.sqrt(3) / 4) * 40 ** 2,
      3,
    );
    expect(surfaceArea(rectangleMesh({ width: 60, height: 40 }))).toBeCloseTo(2400, 6);
    expect(surfaceArea(hexagonMesh({ sideLength: 40 }))).toBeCloseTo(
      (3 * Math.sqrt(3) * 40 ** 2) / 2,
      3,
    );
    expect(surfaceArea(circleMesh({ radius: 25, uSegments: 512 }))).toBeCloseTo(
      Math.PI * 25 ** 2,
      1,
    );
    expect(surfaceArea(ellipseMesh({ width: 80, height: 50, uSegments: 512 }))).toBeCloseTo(
      Math.PI * 40 * 25,
      0,
    );
    expect(surfaceArea(pentagonMesh({ sideLength: 40 }))).toBeGreaterThan(0);
  });

  it("clips unbounded curves to their explicit domains", () => {
    const parabola = parabolaMesh({ focalLength: 20, domain: 160, uSegments: 32 });
    expect(parabola.indices.length).toBe(0);
    expect(parabola.polyFaces).toHaveLength(0);
    expect(parabola.positions.length / 3).toBe(33);
    expect(parabola.edges.length / 2).toBe(32);
    expect(parabola.featureEdges.length / 2).toBe(32);
    for (let i = 0; i < parabola.positions.length; i += 3) {
      const x = parabola.positions[i];
      const y = parabola.positions[i + 1];
      expect(x).toBeGreaterThanOrEqual(-80 - 1e-4);
      expect(x).toBeLessThanOrEqual(80 + 1e-4);
      expect(y).toBeCloseTo((x * x) / 80, 4);
    }
    expect(surfaceArea(parabola)).toBe(0);
    expect(volume(parabola)).toBeNull();

    const hyperbola = hyperbolaMesh({
      semiMajor: 20,
      semiMinor: 20,
      domain: 120,
      uSegments: 32,
    });
    expect(hyperbola.indices.length).toBe(0);
    expect(hyperbola.positions.length / 3).toBe(2 * (2 * 16 + 1));
    expect(hyperbola.edges.length / 2).toBe(2 * 2 * 16);
    for (let i = 0; i < hyperbola.positions.length; i += 3) {
      const x = Math.abs(hyperbola.positions[i]);
      expect(x).toBeGreaterThanOrEqual(20 - 1e-4);
      expect(x).toBeLessThanOrEqual(120 + 1e-4);
    }
    expect(volume(hyperbola)).toBeNull();
  });
});

describe("phase 9: polyhedra", () => {
  it("builds the four Platonic solids with exact topology", () => {
    const cases = [
      { mesh: tetrahedronMesh({ sideLength: 40 }), v: 4, e: 6, t: 4, faces: 4 },
      { mesh: octahedronMesh({ sideLength: 40 }), v: 6, e: 12, t: 8, faces: 8 },
      { mesh: icosahedronMesh({ sideLength: 40 }), v: 12, e: 30, t: 20, faces: 20 },
      { mesh: dodecahedronMesh({ sideLength: 40 }), v: 20, e: 30, t: 36, faces: 12 },
    ];
    for (const item of cases) {
      expect(item.mesh.positions.length / 3).toBe(item.v);
      expect(item.mesh.indices.length / 3).toBe(item.t);
      expect(item.mesh.polyFaces).toHaveLength(item.faces);
      expect(item.mesh.featureEdges.length / 2).toBe(item.e);
      expect(item.mesh.edges.length / 2).toBeGreaterThanOrEqual(item.e);
      expect(boundaryEdgeCount(item.mesh)).toBe(0);
      expect(eulerCharacteristic(item.mesh)).toBe(2);
      expect(volume(item.mesh)).toBeGreaterThan(0);
      for (const value of item.mesh.positions) expect(Number.isFinite(value)).toBe(true);
    }
  });

  it("scales Platonic solids to the requested edge length", () => {
    const edgeLength = (mesh: ReturnType<typeof tetrahedronMesh>) => {
      const edges = mesh.featureEdges;
      return Math.hypot(
        mesh.positions[edges[0] * 3] - mesh.positions[edges[1] * 3],
        mesh.positions[edges[0] * 3 + 1] - mesh.positions[edges[1] * 3 + 1],
        mesh.positions[edges[0] * 3 + 2] - mesh.positions[edges[1] * 3 + 2],
      );
    };
    for (const mesh of [
      tetrahedronMesh({ sideLength: 40 }),
      octahedronMesh({ sideLength: 40 }),
      icosahedronMesh({ sideLength: 40 }),
      dodecahedronMesh({ sideLength: 40 }),
    ]) {
      for (let i = 0; i < mesh.featureEdges.length; i += 2) {
        const a = mesh.featureEdges[i];
        const b = mesh.featureEdges[i + 1];
        expect(
          Math.hypot(
            mesh.positions[a * 3] - mesh.positions[b * 3],
            mesh.positions[a * 3 + 1] - mesh.positions[b * 3 + 1],
            mesh.positions[a * 3 + 2] - mesh.positions[b * 3 + 2],
          ),
        ).toBeCloseTo(40, 3);
      }
    }
    expect(edgeLength(dodecahedronMesh({ sideLength: 40 }))).toBeCloseTo(40, 4);
  });

  it("matches analytic volumes for Platonic solids", () => {
    const a = 40;
    approximately(volume(tetrahedronMesh({ sideLength: a }))!, (a ** 3) / (6 * Math.SQRT2));
    approximately(volume(octahedronMesh({ sideLength: a }))!, (Math.SQRT2 / 3) * a ** 3);
    approximately(
      volume(icosahedronMesh({ sideLength: a }))!,
      (5 * (3 + Math.sqrt(5)) * a ** 3) / 12,
    );
    approximately(
      volume(dodecahedronMesh({ sideLength: a }))!,
      ((15 + 7 * Math.sqrt(5)) * a ** 3) / 4,
    );
  });

  it("defines diagonals by capabilities", () => {
    const dodeca = objectDiagonals({
      type: "dodecahedron",
      params: defaultParams(OBJECT_TYPES.dodecahedron),
    });
    expect(dodeca.length).toBeGreaterThan(0);
    expect(
      objectDiagonals({
        type: "octahedron",
        params: defaultParams(OBJECT_TYPES.octahedron),
      }).length /
        2,
    ).toBe(3);
    expect(
      objectDiagonals({
        type: "tetrahedron",
        params: defaultParams(OBJECT_TYPES.tetrahedron),
      }).length,
    ).toBe(0);
  });

  it("builds n-gonal prisms and pyramids around the Y axis", () => {
    const prism = prismMesh({ radius: 25, height: 60, uSegments: 6 });
    expect(prism.positions.length / 3).toBe(12);
    expect(prism.polyFaces).toHaveLength(8);
    expect(prism.featureEdges.length / 2).toBe(18);
    expect(boundaryEdgeCount(prism)).toBe(0);
    expect(eulerCharacteristic(prism)).toBe(2);
    const baseArea = (6 / 2) * 25 ** 2 * Math.sin((2 * Math.PI) / 6);
    approximately(volume(prism)!, baseArea * 60);

    const pyramid = pyramidMesh({ radius: 25, height: 60, uSegments: 6 });
    expect(pyramid.positions.length / 3).toBe(7);
    expect(pyramid.polyFaces).toHaveLength(7);
    expect(pyramid.featureEdges.length / 2).toBe(12);
    expect(boundaryEdgeCount(pyramid)).toBe(0);
    expect(eulerCharacteristic(pyramid)).toBe(2);
    approximately(volume(pyramid)!, (baseArea * 60) / 3);
    const used = new Set(pyramid.indices);
    expect(used.size).toBe(7);
  });
});

describe("phase 9: parametric surfaces", () => {
  it("builds a closed, non-orientable Klein bottle with quad cells", () => {
    const mesh = kleinMesh({ radius: 30, tubeRadius: 12, uSegments: 48, vSegments: 16 });
    expect(mesh.positions.length / 3).toBe(48 * 16);
    expect(mesh.quads).toHaveLength(48 * 16);
    expect(mesh.indices.length / 3).toBe(2 * 48 * 16);
    expect(boundaryEdgeCount(mesh)).toBe(0);
    expect(eulerCharacteristic(mesh)).toBe(0);
    expect(volume(mesh)).not.toBeNull();
    expect(OBJECT_TYPES.klein.capabilities.orientable).toBe(false);
    for (const value of mesh.positions) expect(Number.isFinite(value)).toBe(true);
  });

  it("builds an open orientable helicoid strip with rims", () => {
    const mesh = helicoidMesh({ radius: 30, height: 60, uSegments: 24, vSegments: 32 });
    expect(mesh.quads).toHaveLength(24 * 32);
    expect(boundaryEdgeCount(mesh)).toBe(2 * 24 + 2 * 32);
    expect(mesh.featureEdges.length / 2).toBe(2 * 24 + 2 * 32);
    expect(volume(mesh)).toBeNull();
    expect(surfaceArea(mesh)).toBeGreaterThan(0);
    expect(OBJECT_TYPES.helicoid.capabilities.orientable).toBe(true);
  });
});

describe("registry", () => {
  it("contains the full 2D and 3D v1.0 shape catalog", () => {
    const types = Object.keys(OBJECT_TYPES);
    expect(types).toHaveLength(25);
    const twoD = Object.values(OBJECT_TYPES).filter((spec) => spec.dimension === 2);
    const threeD = Object.values(OBJECT_TYPES).filter((spec) => spec.dimension === 3);
    expect(twoD).toHaveLength(11);
    expect(threeD).toHaveLength(14);
    expect(new Set(types).size).toBe(25);
  });

  it("generates a usable mesh for every registered type", () => {
    for (const [type, spec] of Object.entries(OBJECT_TYPES)) {
      const params = defaultParams(spec);
      const mesh = objectMesh({ type, params });
      expect(mesh.positions.length, type).toBeGreaterThan(0);
      const curve = type === "parabola" || type === "hyperbola";
      if (!curve) expect(mesh.indices.length, type).toBeGreaterThan(0);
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

  it("declares shading, tessellation, equations and capabilities for every type", () => {
    for (const spec of Object.values(OBJECT_TYPES) as ObjectTypeSpec[]) {
      expect(["smooth", "flat"]).toContain(spec.shading);
      expect(spec.tessellation.uSegments).toBeGreaterThan(0);
      expect(spec.tessellation.vSegments).toBeGreaterThan(0);
      expect(spec.explanation.length).toBeGreaterThan(0);
      expect(spec.equations.length).toBeGreaterThan(0);
      expect(Object.keys(spec.params).length).toBeGreaterThan(0);
      for (const param of Object.values(spec.params)) {
        expect(param.min).toBeGreaterThan(0);
        expect(param.max).toBeGreaterThan(param.min);
        expect(param.default).toBeGreaterThanOrEqual(param.min);
        expect(param.default).toBeLessThanOrEqual(param.max);
        expect(param.keywords.length).toBeGreaterThan(0);
      }
      expect(typeof spec.generate).toBe("function");
    }
  });
});
