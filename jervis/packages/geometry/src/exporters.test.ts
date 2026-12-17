import { describe, expect, it } from "vitest";

import type { SceneObject } from "@jervis/schemas";

import {
  bakeMesh,
  ExportError,
  exportOBJ,
  exportSTL,
  exportSVG,
  meshFromBaked,
  objectMesh,
  transformPoint,
} from "./index";

const APPEARANCE = {
  opacity: 1,
  wireframe: false,
  showVertices: false,
  showEdges: true,
  showDiagonals: false,
};

const IDENTITY = {
  position: [0, 0, 0] as [number, number, number],
  rotation: [0, 0, 0] as [number, number, number],
  scale: [1, 1, 1] as [number, number, number],
};

function object(type: string, params: Record<string, number>, name = type): SceneObject {
  return {
    id: `obj-${type}`,
    name,
    type,
    params: Object.fromEntries(
      Object.entries(params).map(([key, value]) => [key, { value, unit: "mm" as const }]),
    ),
    appearance: { ...APPEARANCE },
    transform: { ...IDENTITY },
    createdAt: "2026-01-02T03:00:00Z",
  };
}

describe("geometry exporters", () => {
  it("writes one OBJ group per object with transformed vertices", () => {
    const cube = object("cube", { sideLength: 20 }, "Cube");
    cube.transform = { position: [10, 0, 0], rotation: [0, 90, 0], scale: [1, 1, 1] };
    const obj = exportOBJ([cube]);

    expect(obj).toContain("o Cube");
    expect(obj).toContain("# units: millimetres");
    expect(obj.match(/^v /gm)).toHaveLength(8);
    expect(obj.match(/^f /gm)).toHaveLength(12);
    // Rotating a corner (10, 10, 10) by 90° about Y gives (10, 10, -10);
    // translating +10 along X gives (20, 10, -10). This matches Three.js's
    // default XYZ Euler order.
    const [x, y, z] = transformPoint(cube.transform, 10, 10, 10);
    expect(x).toBeCloseTo(20);
    expect(y).toBeCloseTo(10);
    expect(z).toBeCloseTo(-10);
    expect(Number.isFinite(x + y + z)).toBe(true);
  });

  it("exports a closed cube as binary STL with the right triangle count", () => {
    const stl = exportSTL([object("cube", { sideLength: 20 })]);
    const view = new DataView(stl.buffer, stl.byteOffset, stl.byteLength);
    expect(view.getUint32(80, true)).toBe(12);
    expect(stl.byteLength).toBe(84 + 12 * 50);
    expect(new TextDecoder().decode(stl.slice(0, 4))).toBe("Jerv");
  });

  it("refuses to fake a solid STL from an open Möbius band", () => {
    const mobius = object("mobius", { radius: 20, width: 40 }, "Möbius band");
    expect(() => exportSTL([mobius])).toThrow(ExportError);
    expect(() => exportSTL([mobius])).toThrow(/open surface/);
  });

  it("refuses a header-only STL for an empty scene", () => {
    expect(() => exportSTL([])).toThrow(ExportError);
    expect(() => exportSTL([])).toThrow(/scene is empty/);
  });

  it("projects feature edges into an SVG with a viewBox", () => {
    const svg = exportSVG([object("pentagon", { sideLength: 40 }, "Penta <gon>")]);
    expect(svg.startsWith("<svg")).toBe(true);
    expect(svg).toContain("viewBox=");
    expect(svg).toContain("Penta _gon_");
    expect(svg.match(/<line /g)?.length).toBe(5);
  });

  it("round-trips a baked mesh and rejects out-of-range indices", () => {
    const mesh = objectMesh(object("cube", { sideLength: 20 }));
    const baked = bakeMesh(mesh);
    const rebuilt = meshFromBaked(baked);
    expect(Array.from(rebuilt.positions)).toEqual(Array.from(mesh.positions));
    expect(Array.from(rebuilt.indices)).toEqual(Array.from(mesh.indices));
    expect(rebuilt.edges.length).toBe(mesh.edges.length);

    expect(() =>
      meshFromBaked({ positions: [0, 0, 0], indices: [0, 1, 2] }),
    ).toThrow(/out of range/);
    expect(() => meshFromBaked({ positions: [0, 0], indices: [0, 0, 0] })).toThrow(
      /multiple of three/,
    );
  });

  it("prints an empty SVG for an empty scene", () => {
    const svg = exportSVG([]);
    expect(svg).toContain(`width="1"`);
    expect(svg).toContain(`viewBox="0 0 1 1"`);
  });
});
