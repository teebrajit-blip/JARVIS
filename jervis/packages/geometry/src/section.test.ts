import { describe, expect, it } from "vitest";

import { cubeMesh, sectionSegments, sphereMesh } from "./index";

function totalLength(segments: Float32Array): number {
  let total = 0;
  for (let i = 0; i < segments.length; i += 6) {
    total += Math.hypot(
      segments[i + 3] - segments[i],
      segments[i + 4] - segments[i + 1],
      segments[i + 5] - segments[i + 2],
    );
  }
  return total;
}

describe("axis-aligned cross sections", () => {
  it("slices a cube through its centre into a square", () => {
    const cube = cubeMesh({ sideLength: 50 });
    const segments = sectionSegments(cube, { enabled: true, axis: "x", offset: 0 });
    expect(segments.length).toBeGreaterThan(0);
    for (let i = 0; i < segments.length; i += 3) {
      expect(segments[i]).toBeCloseTo(0, 4);
      expect(Math.abs(segments[i + 1])).toBeLessThanOrEqual(25 + 1e-4);
      expect(Math.abs(segments[i + 2])).toBeLessThanOrEqual(25 + 1e-4);
    }
    expect(totalLength(segments)).toBeCloseTo(4 * 50, 3);
  });

  it("honours the axis and offset", () => {
    const cube = cubeMesh({ sideLength: 50 });
    const ySlice = sectionSegments(cube, { enabled: true, axis: "y", offset: 10 });
    expect(ySlice.length).toBeGreaterThan(0);
    for (let i = 0; i < ySlice.length; i += 3) {
      expect(ySlice[i + 1]).toBeCloseTo(10, 4);
    }
    expect(totalLength(ySlice)).toBeCloseTo(4 * 50, 3);

    const zSlice = sectionSegments(cube, { enabled: true, axis: "z", offset: -25 });
    // A plane on a face is a degenerate grazing plane; it must not crash.
    expect(zSlice).toBeInstanceOf(Float32Array);
    expect(sectionSegments(cube, { enabled: true, axis: "z", offset: 100 }).length).toBe(0);
  });

  it("returns nothing when disabled and handles tessellated surfaces", () => {
    const sphere = sphereMesh({ radius: 30, uSegments: 24, vSegments: 12 });
    expect(
      sectionSegments(sphere, { enabled: false, axis: "x", offset: 0 }).length,
    ).toBe(0);
    const slice = sectionSegments(sphere, { enabled: true, axis: "y", offset: 0 });
    expect(slice.length).toBeGreaterThan(0);
    for (let i = 0; i < slice.length; i += 3) {
      expect(slice[i + 1]).toBeCloseTo(0, 4);
    }
    expect(totalLength(slice)).toBeGreaterThan(150);
    expect(totalLength(slice)).toBeLessThan(210);
  });
});
