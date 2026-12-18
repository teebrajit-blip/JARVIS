import { describe, expect, it } from "vitest";

import {
  angleDegrees,
  boundaryEdges,
  cubeMesh,
  describeMeasurement,
  distance,
  formatArea,
  formatLength,
  formatVolume,
  measureMesh,
  mobiusMesh,
  objectMeasurement,
  parabolaMesh,
  polygonPerimeter,
  squareMesh,
} from "./index";
import { defaultParams, OBJECT_TYPES } from "./registry";

describe("measurement from topology", () => {
  it("measures a cube exactly", () => {
    const mesh = cubeMesh({ sideLength: 50 });
    const measurement = measureMesh(mesh);
    expect(measurement.vertices).toBe(8);
    expect(measurement.triangles).toBe(12);
    expect(measurement.faces).toBe(6);
    expect(measurement.boundaryEdges).toBe(0);
    expect(measurement.eulerCharacteristic).toBe(2);
    expect(measurement.surfaceArea).toBeCloseTo(6 * 50 * 50, 3);
    expect(measurement.volume).toBeCloseTo(50 ** 3, 3);
    expect(measurement.boundaryLength).toBe(0);
    expect(measurement.totalEdgeLength).toBeGreaterThanOrEqual(12 * 50);
    expect(measurement.bounds.size).toEqual([50, 50, 50]);
    expect(describeMeasurement(mesh)).toContain("vertices");
    expect(describeMeasurement(mesh)).toContain("cm³");
  });

  it("reports open surfaces as having no enclosed volume", () => {
    const mesh = mobiusMesh({ radius: 20, width: 40, uSegments: 96, vSegments: 8 });
    const measurement = measureMesh(mesh);
    expect(measurement.volume).toBeNull();
    expect(measurement.boundaryEdges).toBe(2 * 96);
    expect(measurement.boundaryLength).toBeGreaterThan(0);
    expect(describeMeasurement(mesh)).toContain("open surface");
    expect(boundaryEdges(mesh).length).toBe(2 * 96 * 2);
  });

  it("measures flat objects and curves", () => {
    const square = objectMeasurement({
      type: "square",
      params: defaultParams(OBJECT_TYPES.square),
    });
    expect(square.surfaceArea).toBeCloseTo(40 * 40, 3);
    expect(square.volume).toBeNull();
    expect(square.bounds.size).toEqual([40, 40, 0]);

    const parabola = objectMeasurement({
      type: "parabola",
      params: defaultParams(OBJECT_TYPES.parabola),
    });
    expect(parabola.volume).toBeNull();
    expect(parabola.surfaceArea).toBe(0);
    expect(parabola.totalEdgeLength).toBeGreaterThan(160);
    expect(polygonPerimeter(squareMesh({ sideLength: 40 }))).toBeCloseTo(160, 4);
  });

  it("computes lengths and angles in millimetres and degrees", () => {
    expect(distance([0, 0, 0], [3, 4, 0])).toBe(5);
    expect(angleDegrees([1, 0, 0], [0, 0, 0], [0, 1, 0])).toBeCloseTo(90, 6);
    expect(angleDegrees([1, 0, 0], [0, 0, 0], [-1, 0, 0])).toBeCloseTo(180, 6);
    expect(angleDegrees([0, 0, 0], [0, 0, 0], [1, 0, 0])).toBe(0);
  });

  it("formats lengths, areas and volumes in readable units", () => {
    expect(formatLength(4)).toBe("4.0 mm");
    expect(formatLength(40)).toBe("4.0 cm");
    expect(formatLength(250)).toBe("25.0 cm");
    expect(formatLength(2000)).toBe("2.0 m");
    expect(formatArea(15_000)).toBe("150.0 cm²");
    expect(formatArea(1_500_000)).toBe("1.5 m²");
    expect(formatArea(2500)).toBe("25.0 cm²");
    expect(formatVolume(125_000)).toBe("125.0 cm³");
    expect(formatVolume(2_000_000)).toBe("2.0 L");
  });

  it("parabola curve length respects the explicit domain", () => {
    const short = measureMesh(parabolaMesh({ focalLength: 20, domain: 80, uSegments: 64 }));
    const long = measureMesh(parabolaMesh({ focalLength: 20, domain: 160, uSegments: 64 }));
    expect(long.totalEdgeLength).toBeGreaterThan(short.totalEdgeLength);
    expect(long.bounds.size[0]).toBeCloseTo(160, 3);
    expect(short.bounds.size[0]).toBeCloseTo(80, 3);
  });
});
