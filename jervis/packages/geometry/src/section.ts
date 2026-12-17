// Cross-section geometry. A section plane is axis aligned; the result is a set
// of line segments in object-local millimetres that the renderer draws as an
// overlay. This is pure geometry, so it is testable in Node.
import type { SectionState } from "@jervis/schemas";

import type { IndexedMesh } from "./mesh";

const EPSILON = 1e-7;

type Point = [number, number, number];

/** Intersect a mesh with the plane `axis = offset`. */
export function sectionSegments(mesh: IndexedMesh, section: SectionState): Float32Array {
  if (!section.enabled) return new Float32Array(0);
  const axis = section.axis === "x" ? 0 : section.axis === "y" ? 1 : 2;
  const p = mesh.positions;
  const indices = mesh.indices;
  const out: number[] = [];
  const seen = new Set<string>();

  for (let i = 0; i < indices.length; i += 3) {
    const tri = [indices[i], indices[i + 1], indices[i + 2]];
    const points: Point[] = [];
    for (let e = 0; e < 3; e += 1) {
      const a = tri[e];
      const b = tri[(e + 1) % 3];
      const da = p[a * 3 + axis] - section.offset;
      const db = p[b * 3 + axis] - section.offset;
      if (Math.abs(da) < EPSILON) points.push([p[a * 3], p[a * 3 + 1], p[a * 3 + 2]]);
      if (Math.abs(db) < EPSILON) points.push([p[b * 3], p[b * 3 + 1], p[b * 3 + 2]]);
      if ((da > 0 && db < 0) || (da < 0 && db > 0)) {
        const t = da / (da - db);
        const point: [number, number, number] = [0, 0, 0];
        for (let c = 0; c < 3; c += 1) {
          point[c] = p[a * 3 + c] + (p[b * 3 + c] - p[a * 3 + c]) * t;
        }
        points.push(point);
      }
    }

    // Two distinct crossings form one segment. A triangle touching the plane
    // at a single vertex contributes nothing.
    if (points.length < 2) continue;
    const [first, second] = distinctPair(points);
    if (!first || !second) continue;
    const key = segmentKey(first, second);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(first[0], first[1], first[2], second[0], second[1], second[2]);
  }

  return new Float32Array(out);
}

function distinctPair(
  points: Point[],
): [Point | null, Point | null] {
  for (let i = 0; i < points.length; i += 1) {
    for (let j = i + 1; j < points.length; j += 1) {
      if (distance(points[i], points[j]) > 1e-5) return [points[i], points[j]];
    }
  }
  return [null, null];
}

function distance(a: Point, b: Point): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function segmentKey(a: Point, b: Point): string {
  const one = pointKey(a);
  const two = pointKey(b);
  return one < two ? `${one}|${two}` : `${two}|${one}`;
}

function pointKey(point: Point): string {
  return point.map((value) => Math.round(value * 10_000) / 10_000).join(",");
}
