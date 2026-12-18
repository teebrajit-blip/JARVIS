// Pure mesh generators. Each function takes numeric parameters in millimetres
// (plus internal tessellation counts) and returns an IndexedMesh with topology.
//
// These are deliberately plain functions: no registry, no Three.js. The
// registry wires them to object types and defaults.
import { loopEdges, uniqueEdges, type IndexedMesh } from "./mesh";

export type NumericParams = Record<string, number>;

interface MeshDraft {
  positions: number[];
  indices: number[];
  polyFaces?: number[][];
  quads?: number[][];
  featureEdges?: number[];
  uvs?: number[];
}

function finish(draft: MeshDraft): IndexedMesh {
  const indices = new Uint32Array(draft.indices);
  const mesh: IndexedMesh = {
    positions: new Float32Array(draft.positions),
    indices,
    polyFaces: (draft.polyFaces ?? []).map((face) => new Uint32Array(face)),
    edges: uniqueEdges(indices),
    featureEdges: new Uint32Array(draft.featureEdges ?? []),
  };
  if (draft.quads) mesh.quads = draft.quads.map((quad) => new Uint32Array(quad));
  if (draft.uvs) mesh.uvs = new Float32Array(draft.uvs);
  return mesh;
}

function triangulate(draft: MeshDraft, a: number, b: number, c: number, d: number): void {
  draft.indices.push(a, b, c, a, c, d);
}

/** Pack feature edge pairs, removing duplicates and ordering each pair. */
function packPairs(pairs: Array<[number, number]>): number[] {
  const seen = new Set<string>();
  const out: number[] = [];
  for (const [a, b] of pairs) {
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    const key = `${lo}:${hi}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(lo, hi);
  }
  return out;
}

function clampCount(value: number | undefined, fallback: number, min: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.round(value));
}

/** A cube: eight shared corners, six quad faces, twelve feature edges. */
export function cubeMesh(params: NumericParams): IndexedMesh {
  const side = Math.max(1, params.sideLength ?? 50);
  const h = side / 2;
  const positions = [
    -h, -h, -h,
    h, -h, -h,
    h, h, -h,
    -h, h, -h,
    -h, -h, h,
    h, -h, h,
    h, h, h,
    -h, h, h,
  ];
  const faces = [
    [0, 3, 2, 1], // -z
    [0, 1, 5, 4], // -y
    [1, 2, 6, 5], // +x
    [2, 3, 7, 6], // +y
    [3, 0, 4, 7], // -x
    [4, 5, 6, 7], // +z
  ];
  const draft: MeshDraft = { positions, indices: [], polyFaces: faces };
  for (const [a, b, c, d] of faces) triangulate(draft, a, b, c, d);
  draft.featureEdges = Array.from(loopEdges(faces));
  return finish(draft);
}

/** UV sphere with single pole vertices and a closed equator. */
export function sphereMesh(params: NumericParams): IndexedMesh {
  const radius = Math.max(0.5, params.radius ?? 30);
  const uSegments = clampCount(params.uSegments, 48, 3);
  const vSegments = clampCount(params.vSegments, 24, 2);

  const positions: number[] = [0, radius, 0];
  for (let j = 1; j < vSegments; j += 1) {
    const theta = (Math.PI * j) / vSegments;
    for (let i = 0; i < uSegments; i += 1) {
      const phi = (Math.PI * 2 * i) / uSegments;
      positions.push(
        radius * Math.sin(theta) * Math.cos(phi),
        radius * Math.cos(theta),
        radius * Math.sin(theta) * Math.sin(phi),
      );
    }
  }
  const bottom = 1 + (vSegments - 1) * uSegments;
  positions.push(0, -radius, 0);

  const ring = (j: number, i: number) =>
    1 + (j - 1) * uSegments + ((i % uSegments) + uSegments) % uSegments;

  const draft: MeshDraft = { positions, indices: [] };
  for (let j = 0; j < vSegments; j += 1) {
    for (let i = 0; i < uSegments; i += 1) {
      const a = j === 0 ? 0 : ring(j, i);
      const b = j === 0 ? 0 : ring(j, i + 1);
      const c = j + 1 === vSegments ? bottom : ring(j + 1, i + 1);
      const d = j + 1 === vSegments ? bottom : ring(j + 1, i);
      pushTriangle(draft.indices, a, b, c);
      pushTriangle(draft.indices, a, c, d);
    }
  }
  return finish(draft);
}

/** Cylinder around the Y axis with flat-shaded sides and caps. */
export function cylinderMesh(params: NumericParams): IndexedMesh {
  const radius = Math.max(0.5, params.radius ?? 25);
  const height = Math.max(0.5, params.height ?? 60);
  const uSegments = clampCount(params.uSegments, 64, 3);
  const half = height / 2;

  const positions: number[] = [];
  const sideBottom: number[] = [];
  const sideTop: number[] = [];
  for (let i = 0; i < uSegments; i += 1) {
    const phi = (Math.PI * 2 * i) / uSegments;
    const x = radius * Math.cos(phi);
    const z = radius * Math.sin(phi);
    sideBottom.push(positions.length / 3);
    positions.push(x, -half, z);
  }
  for (let i = 0; i < uSegments; i += 1) {
    const phi = (Math.PI * 2 * i) / uSegments;
    sideTop.push(positions.length / 3);
    positions.push(radius * Math.cos(phi), half, radius * Math.sin(phi));
  }
  const topCenter = positions.length / 3;
  positions.push(0, half, 0);
  const bottomCenter = positions.length / 3;
  positions.push(0, -half, 0);

  const draft: MeshDraft = { positions, indices: [] };
  for (let i = 0; i < uSegments; i += 1) {
    const next = (i + 1) % uSegments;
    triangulate(draft, sideBottom[i], sideTop[i], sideTop[next], sideBottom[next]);
    pushTriangle(draft.indices, topCenter, sideTop[next], sideTop[i]);
    pushTriangle(draft.indices, bottomCenter, sideBottom[i], sideBottom[next]);
  }
  draft.featureEdges = packPairs([
    ...sideTop.map((value, i): [number, number] => [value, sideTop[(i + 1) % uSegments]]),
    ...sideBottom.map((value, i): [number, number] => [value, sideBottom[(i + 1) % uSegments]]),
  ]);
  return finish(draft);
}

/** Cone around the Y axis with a flat-shaded side and base. */
export function coneMesh(params: NumericParams): IndexedMesh {
  const radius = Math.max(0.5, params.radius ?? 25);
  const height = Math.max(0.5, params.height ?? 60);
  const uSegments = clampCount(params.uSegments, 64, 3);
  const half = height / 2;

  const positions: number[] = [0, half, 0];
  const baseRing: number[] = [];
  for (let i = 0; i < uSegments; i += 1) {
    const phi = (Math.PI * 2 * i) / uSegments;
    baseRing.push(positions.length / 3);
    positions.push(radius * Math.cos(phi), -half, radius * Math.sin(phi));
  }
  const baseCenter = positions.length / 3;
  positions.push(0, -half, 0);

  const draft: MeshDraft = { positions, indices: [] };
  for (let i = 0; i < uSegments; i += 1) {
    const next = (i + 1) % uSegments;
    pushTriangle(draft.indices, baseRing[i], 0, baseRing[next]);
    pushTriangle(draft.indices, baseCenter, baseRing[i], baseRing[next]);
  }
  draft.featureEdges = packPairs(
    baseRing.map((value, i): [number, number] => [value, baseRing[(i + 1) % uSegments]]),
  );
  return finish(draft);
}

/** Torus around the Y axis: a closed quad mesh in both directions. */
export function torusMesh(params: NumericParams): IndexedMesh {
  const radius = Math.max(1, params.radius ?? 40);
  const tubeRadius = Math.max(0.5, params.tubeRadius ?? 12);
  const uSegments = clampCount(params.uSegments, 64, 3);
  const vSegments = clampCount(params.vSegments, 24, 3);
  const uMin = params.uMin ?? 0;
  const uMax = params.uMax ?? Math.PI * 2;
  const vMin = params.vMin ?? 0;
  const vMax = params.vMax ?? Math.PI * 2;
  const spanU = uMax - uMin;
  const spanV = vMax - vMin;
  const closedU = Math.abs(spanU - Math.PI * 2) < 1e-4;
  const closedV = Math.abs(spanV - Math.PI * 2) < 1e-4;
  const uCols = closedU ? uSegments : uSegments + 1;
  const vRows = closedV ? vSegments : vSegments + 1;

  const positions: number[] = [];
  for (let i = 0; i < uCols; i += 1) {
    const u = uMin + (spanU * i) / uSegments;
    for (let j = 0; j < vRows; j += 1) {
      const v = vMin + (spanV * j) / vSegments;
      const ring = radius + tubeRadius * Math.cos(v);
      positions.push(ring * Math.cos(u), tubeRadius * Math.sin(v), ring * Math.sin(u));
    }
  }
  const index = (i: number, j: number) =>
    (closedU ? ((i % uSegments) + uSegments) % uSegments : i) * vRows +
    (closedV ? ((j % vSegments) + vSegments) % vSegments : j);

  const draft: MeshDraft = { positions, indices: [], quads: [] };
  for (let i = 0; i < uSegments; i += 1) {
    for (let j = 0; j < vSegments; j += 1) {
      const a = index(i, j);
      const b = index(i + 1, j);
      const c = index(i + 1, j + 1);
      const d = index(i, j + 1);
      draft.quads!.push([a, d, c, b]);
      triangulate(draft, a, d, c, b);
    }
  }
  return finish(draft);
}

/** Regular polygon helper: vertices on a circle in the XY plane. */
function regularPolygonPoints(sides: number, side: number, startAngle = 0): number[] {
  const radius = side / (2 * Math.sin(Math.PI / sides));
  const positions: number[] = [];
  for (let i = 0; i < sides; i += 1) {
    const angle = startAngle + (Math.PI * 2 * i) / sides;
    positions.push(radius * Math.cos(angle), radius * Math.sin(angle), 0);
  }
  return positions;
}

/** A flat convex polygon in the XY plane, triangulated as a fan. */
function polygonMesh(positions: number[], face: number[]): IndexedMesh {
  const draft: MeshDraft = { positions, indices: [], polyFaces: [face] };
  for (let i = 1; i < face.length - 1; i += 1) {
    pushTriangle(draft.indices, face[0], face[i], face[i + 1]);
  }
  draft.featureEdges = Array.from(loopEdges(draft.polyFaces!));
  return finish(draft);
}

function regularPolygonMesh(params: NumericParams, sides: number, startAngle = 0): IndexedMesh {
  const side = Math.max(0.5, params.sideLength ?? 40);
  const positions = regularPolygonPoints(sides, side, startAngle);
  return polygonMesh(
    positions,
    Array.from({ length: sides }, (_, index) => index),
  );
}

/** Equilateral triangle in the XY plane. */
export function triangleMesh(params: NumericParams): IndexedMesh {
  return regularPolygonMesh(params, 3, Math.PI / 2);
}

/** Axis-aligned square in the XY plane. */
export function squareMesh(params: NumericParams): IndexedMesh {
  const side = Math.max(0.5, params.sideLength ?? 40);
  const h = side / 2;
  return polygonMesh([-h, -h, 0, h, -h, 0, h, h, 0, -h, h, 0], [0, 1, 2, 3]);
}

/** Axis-aligned rectangle in the XY plane. */
export function rectangleMesh(params: NumericParams): IndexedMesh {
  const width = Math.max(0.5, params.width ?? 60);
  const height = Math.max(0.5, params.height ?? 40);
  const w = width / 2;
  const h = height / 2;
  return polygonMesh([-w, -h, 0, w, -h, 0, w, h, 0, -w, h, 0], [0, 1, 2, 3]);
}

/** Regular hexagon in the XY plane. */
export function hexagonMesh(params: NumericParams): IndexedMesh {
  return regularPolygonMesh(params, 6, 0);
}

/** Regular octagon in the XY plane. */
export function octagonMesh(params: NumericParams): IndexedMesh {
  return regularPolygonMesh(params, 8, Math.PI / 8);
}

/** Regular pentagon in the XY plane (z = 0), like every 2D object. */
export function pentagonMesh(params: NumericParams): IndexedMesh {
  return regularPolygonMesh(params, 5, 0);
}

/** Circle approximated by a regular polygon in the XY plane. */
export function circleMesh(params: NumericParams): IndexedMesh {
  const radius = Math.max(0.5, params.radius ?? 25);
  const segments = clampCount(params.uSegments, 64, 3);
  const positions: number[] = [];
  for (let i = 0; i < segments; i += 1) {
    const angle = (Math.PI * 2 * i) / segments;
    positions.push(radius * Math.cos(angle), radius * Math.sin(angle), 0);
  }
  return polygonMesh(
    positions,
    Array.from({ length: segments }, (_, index) => index),
  );
}

/** Ellipse in the XY plane. Width and height are the full axes. */
export function ellipseMesh(params: NumericParams): IndexedMesh {
  const width = Math.max(0.5, params.width ?? 80);
  const height = Math.max(0.5, params.height ?? 50);
  const segments = clampCount(params.uSegments, 64, 3);
  const a = width / 2;
  const b = height / 2;
  const positions: number[] = [];
  for (let i = 0; i < segments; i += 1) {
    const angle = (Math.PI * 2 * i) / segments;
    positions.push(a * Math.cos(angle), b * Math.sin(angle), 0);
  }
  return polygonMesh(
    positions,
    Array.from({ length: segments }, (_, index) => index),
  );
}

/** Five-pointed star in the XY plane, triangulated from its centre. */
export function starMesh(params: NumericParams): IndexedMesh {
  const points = 5;
  const outer = Math.max(1, params.radius ?? 30);
  const inner = Math.min(outer - 0.25, Math.max(0.25, params.innerRadius ?? 12));
  const positions: number[] = [];
  for (let i = 0; i < points * 2; i += 1) {
    const angle = Math.PI / 2 + (Math.PI * i) / points;
    const radius = i % 2 === 0 ? outer : inner;
    positions.push(radius * Math.cos(angle), radius * Math.sin(angle), 0);
  }
  const center = positions.length / 3;
  positions.push(0, 0, 0);
  const ring = Array.from({ length: points * 2 }, (_, index) => index);
  const draft: MeshDraft = { positions, indices: [], polyFaces: [ring] };
  for (let i = 0; i < ring.length; i += 1) {
    pushTriangle(draft.indices, center, ring[i], ring[(i + 1) % ring.length]);
  }
  draft.featureEdges = Array.from(loopEdges(draft.polyFaces!));
  return finish(draft);
}

/** A sampled curve in the XY plane: vertices plus feature-edge segments. */
function curveMesh(positions: number[], branches: number[][]): IndexedMesh {
  const draft: MeshDraft = { positions, indices: [], polyFaces: [] };
  const pairs: Array<[number, number]> = [];
  for (const branch of branches) {
    for (let i = 0; i + 1 < branch.length; i += 1) {
      pairs.push([branch[i], branch[i + 1]]);
    }
  }
  const packed = packPairs(pairs);
  draft.featureEdges = packed;
  const mesh = finish(draft);
  // Curves have no triangles; edges are the curve segments themselves.
  mesh.edges = new Uint32Array(packed);
  return mesh;
}

/**
 * Parabola y = x² / (4f) in the XY plane. The stored domain is the full
 * horizontal extent in millimetres; it makes the unbounded curve finite and
 * clips it to the requested region.
 */
export function parabolaMesh(params: NumericParams): IndexedMesh {
  const focal = Math.max(0.25, params.focalLength ?? 20);
  const domain = Math.max(1, params.domain ?? 160);
  const segments = clampCount(params.uSegments, 64, 8);
  const positions: number[] = [];
  const branch: number[] = [];
  for (let i = 0; i <= segments; i += 1) {
    const x = -domain / 2 + (domain * i) / segments;
    positions.push(x, (x * x) / (4 * focal), 0);
    branch.push(i);
  }
  return curveMesh(positions, [branch]);
}

/**
 * Hyperbola x²/a² − y²/b² = 1 in the XY plane, both branches, clipped to the
 * explicit horizontal domain |x| ≤ domain.
 */
export function hyperbolaMesh(params: NumericParams): IndexedMesh {
  const a = Math.max(0.5, params.semiMajor ?? 20);
  const b = Math.max(0.5, params.semiMinor ?? 20);
  const domain = Math.max(a + 0.5, params.domain ?? 120);
  const segments = clampCount(params.uSegments, 64, 8);
  const half = Math.max(4, Math.floor(segments / 2));
  const positions: number[] = [];
  const branches: number[][] = [];

  for (const side of [1, -1]) {
    const branch: number[] = [];
    // Upper half from the outer end down to the vertex.
    for (let i = 0; i < half; i += 1) {
      const x = domain - ((domain - a) * i) / half;
      branch.push(positions.length / 3);
      positions.push(side * x, b * Math.sqrt((x * x) / (a * a) - 1), 0);
    }
    // Vertex, then the lower half out to the outer end.
    branch.push(positions.length / 3);
    positions.push(side * a, 0, 0);
    for (let i = 1; i <= half; i += 1) {
      const x = a + ((domain - a) * i) / half;
      branch.push(positions.length / 3);
      positions.push(side * x, -b * Math.sqrt((x * x) / (a * a) - 1), 0);
    }
    branches.push(branch);
  }
  return curveMesh(positions, branches);
}

/**
 * Möbius band around the Y axis, one half twist over the loop.
 *
 * The seam is stitched with reversed width rows, so the surface is continuous
 * (no gap and no doubled vertices at u = 2π). The two rims join into one closed
 * boundary curve; the renderer draws it as feature edges and uses double-sided
 * materials, which is why the band has no culling artefacts.
 */
export function mobiusMesh(params: NumericParams): IndexedMesh {
  const radius = Math.max(0.5, params.radius ?? 20);
  const width = Math.max(0.5, params.width ?? 40);
  const uSegments = clampCount(params.uSegments, 96, 8);
  const vSegments = clampCount(params.vSegments, 8, 2);
  const halfWidth = width / 2;

  const positions: number[] = [];
  const uvs: number[] = [];
  for (let i = 0; i < uSegments; i += 1) {
    const u = (Math.PI * 2 * i) / uSegments;
    const cu = Math.cos(u);
    const su = Math.sin(u);
    const half = u / 2;
    for (let j = 0; j <= vSegments; j += 1) {
      const v = -halfWidth + (width * j) / vSegments;
      const offset = v * Math.cos(half);
      positions.push(
        (radius + offset) * cu,
        v * Math.sin(half),
        (radius + offset) * su,
      );
      uvs.push(i / uSegments, j / vSegments);
    }
  }
  const index = (i: number, j: number) => i * (vSegments + 1) + j;

  const draft: MeshDraft = { positions, indices: [], quads: [], uvs };
  for (let i = 0; i < uSegments - 1; i += 1) {
    for (let j = 0; j < vSegments; j += 1) {
      const a = index(i, j);
      const b = index(i + 1, j);
      const c = index(i + 1, j + 1);
      const d = index(i, j + 1);
      draft.quads!.push([a, b, c, d]);
      triangulate(draft, a, b, c, d);
    }
  }
  for (let j = 0; j < vSegments; j += 1) {
    const a = index(uSegments - 1, j);
    const b = index(0, vSegments - j);
    const c = index(0, vSegments - j - 1);
    const d = index(uSegments - 1, j + 1);
    draft.quads!.push([a, b, c, d]);
    triangulate(draft, a, b, c, d);
  }

  const rim: Array<[number, number]> = [];
  for (let i = 0; i < uSegments - 1; i += 1) {
    rim.push([index(i, 0), index(i + 1, 0)]);
    rim.push([index(i, vSegments), index(i + 1, vSegments)]);
  }
  // The half twist swaps the rims at the seam.
  rim.push([index(uSegments - 1, 0), index(0, vSegments)]);
  rim.push([index(uSegments - 1, vSegments), index(0, 0)]);
  draft.featureEdges = packPairs(rim);
  return finish(draft);
}

function faceNormal(positions: number[], face: readonly number[]): [number, number, number] {
  // Newell's method is stable for convex N-gons and works for triangles too.
  const normal: [number, number, number] = [0, 0, 0];
  for (let i = 0; i < face.length; i += 1) {
    const a = face[i] * 3;
    const b = face[(i + 1) % face.length] * 3;
    const ax = positions[a];
    const ay = positions[a + 1];
    const az = positions[a + 2];
    const bx = positions[b];
    const by = positions[b + 1];
    const bz = positions[b + 2];
    normal[0] += (ay - by) * (az + bz);
    normal[1] += (az - bz) * (ax + bx);
    normal[2] += (ax - bx) * (ay + by);
  }
  return normal;
}

function finishPolyhedron(positions: number[], faces: number[][]): IndexedMesh {
  const center: [number, number, number] = [0, 0, 0];
  const vertices = positions.length / 3;
  for (let i = 0; i < positions.length; i += 3) {
    center[0] += positions[i] / vertices;
    center[1] += positions[i + 1] / vertices;
    center[2] += positions[i + 2] / vertices;
  }
  const oriented: number[][] = [];
  const seen = new Set<string>();
  for (const face of faces) {
    const cx = face.reduce((sum, index) => sum + positions[index * 3], 0) / face.length;
    const cy = face.reduce((sum, index) => sum + positions[index * 3 + 1], 0) / face.length;
    const cz = face.reduce((sum, index) => sum + positions[index * 3 + 2], 0) / face.length;
    const normal = faceNormal(positions, face);
    const outward =
      normal[0] * (cx - center[0]) +
      normal[1] * (cy - center[1]) +
      normal[2] * (cz - center[2]);
    const loop = outward < 0 ? [...face].reverse() : [...face];
    const key = [...loop].sort((a, b) => a - b).join(",");
    if (seen.has(key)) continue;
    seen.add(key);
    oriented.push(loop);
  }
  const draft: MeshDraft = { positions, indices: [], polyFaces: oriented };
  for (const face of oriented) {
    for (let i = 1; i < face.length - 1; i += 1) {
      pushTriangle(draft.indices, face[0], face[i], face[i + 1]);
    }
  }
  draft.featureEdges = Array.from(loopEdges(oriented));
  return finish(draft);
}

function minPairDistance(positions: number[]): number {
  let min = Infinity;
  const count = positions.length / 3;
  for (let i = 0; i < count; i += 1) {
    for (let j = i + 1; j < count; j += 1) {
      const dx = positions[i * 3] - positions[j * 3];
      const dy = positions[i * 3 + 1] - positions[j * 3 + 1];
      const dz = positions[i * 3 + 2] - positions[j * 3 + 2];
      min = Math.min(min, Math.hypot(dx, dy, dz));
    }
  }
  return min;
}

function fitEdgeLength(positions: number[], side: number): number[] {
  const min = minPairDistance(positions);
  const scale = side / min;
  return positions.map((value) => value * scale);
}

/** Triangular faces of a convex deltahedron: every triple of mutually shortest edges. */
function convexTriangularFaces(positions: number[]): number[][] {
  const count = positions.length / 3;
  const min = minPairDistance(positions);
  const tolerance = Math.max(1e-6, min * 1e-4);
  const connected = new Map<string, boolean>();
  for (let i = 0; i < count; i += 1) {
    for (let j = i + 1; j < count; j += 1) {
      const dx = positions[i * 3] - positions[j * 3];
      const dy = positions[i * 3 + 1] - positions[j * 3 + 1];
      const dz = positions[i * 3 + 2] - positions[j * 3 + 2];
      if (Math.hypot(dx, dy, dz) <= min + tolerance) {
        connected.set(`${i}:${j}`, true);
        connected.set(`${j}:${i}`, true);
      }
    }
  }
  const faces: number[][] = [];
  for (let i = 0; i < count; i += 1) {
    for (let j = i + 1; j < count; j += 1) {
      if (!connected.has(`${i}:${j}`)) continue;
      for (let k = j + 1; k < count; k += 1) {
        if (!connected.has(`${i}:${k}`) || !connected.has(`${j}:${k}`)) continue;
        if (Math.hypot(...faceNormal(positions, [i, j, k])) < tolerance) continue;
        faces.push([i, j, k]);
      }
    }
  }
  return faces;
}

/** Regular tetrahedron with the requested edge length. */
export function tetrahedronMesh(params: NumericParams): IndexedMesh {
  const side = Math.max(0.5, params.sideLength ?? 40);
  const positions = fitEdgeLength(
    [1, 1, 1, -1, -1, 1, -1, 1, -1, 1, -1, -1],
    side,
  );
  return finishPolyhedron(positions, convexTriangularFaces(positions));
}

/** Regular octahedron with the requested edge length. */
export function octahedronMesh(params: NumericParams): IndexedMesh {
  const side = Math.max(0.5, params.sideLength ?? 40);
  const positions = fitEdgeLength(
    [1, 0, 0, -1, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 1, 0, 0, -1],
    side,
  );
  return finishPolyhedron(positions, convexTriangularFaces(positions));
}

/** Regular icosahedron with the requested edge length. */
export function icosahedronMesh(params: NumericParams): IndexedMesh {
  const side = Math.max(0.5, params.sideLength ?? 40);
  const phi = (1 + Math.sqrt(5)) / 2;
  const positions: number[] = [];
  for (const x of [-1, 1]) {
    for (const y of [-phi, phi]) {
      positions.push(0, x, y);
    }
  }
  for (const x of [-1, 1]) {
    for (const z of [-phi, phi]) {
      positions.push(x, z, 0);
    }
  }
  for (const y of [-phi, phi]) {
    for (const z of [-1, 1]) {
      positions.push(y, 0, z);
    }
  }
  const fitted = fitEdgeLength(positions, side);
  return finishPolyhedron(fitted, convexTriangularFaces(fitted));
}

/** Regular dodecahedron with the requested edge length. */
export function dodecahedronMesh(params: NumericParams): IndexedMesh {
  const side = Math.max(0.5, params.sideLength ?? 40);
  const phi = (1 + Math.sqrt(5)) / 2;
  const inv = 1 / phi;
  const positions: number[] = [];
  for (const x of [-1, 1]) {
    for (const y of [-1, 1]) {
      for (const z of [-1, 1]) positions.push(x, y, z);
    }
  }
  for (const y of [-inv, inv]) {
    for (const z of [-phi, phi]) positions.push(0, y, z);
  }
  for (const x of [-inv, inv]) {
    for (const y of [-phi, phi]) positions.push(x, y, 0);
  }
  for (const x of [-phi, phi]) {
    for (const z of [-inv, inv]) positions.push(x, 0, z);
  }
  const fitted = fitEdgeLength(positions, side);
  const count = fitted.length / 3;
  const min = minPairDistance(fitted);
  const tolerance = Math.max(1e-6, min * 1e-4);
  const neighbours: number[][] = Array.from({ length: count }, () => []);
  for (let i = 0; i < count; i += 1) {
    for (let j = i + 1; j < count; j += 1) {
      const dx = fitted[i * 3] - fitted[j * 3];
      const dy = fitted[i * 3 + 1] - fitted[j * 3 + 1];
      const dz = fitted[i * 3 + 2] - fitted[j * 3 + 2];
      if (Math.hypot(dx, dy, dz) <= min + tolerance) {
        neighbours[i].push(j);
        neighbours[j].push(i);
      }
    }
  }

  // Dodecahedron faces are its planar 5-cycles. Find them by a small DFS.
  const faces: number[][] = [];
  const seen = new Set<string>();
  for (let start = 0; start < count; start += 1) {
    const path = [start];
    const visited = new Set([start]);
    const walk = (current: number) => {
      if (path.length === 5) {
        if (!neighbours[current].includes(start)) return;
        const normal = faceNormal(fitted, path);
        const size = Math.hypot(...normal);
        if (size < tolerance) return;
        const origin = path[0] * 3;
        for (const vertex of path.slice(1)) {
          const offset = vertex * 3;
          const dot =
            (fitted[offset] - fitted[origin]) * normal[0] +
            (fitted[offset + 1] - fitted[origin + 1]) * normal[1] +
            (fitted[offset + 2] - fitted[origin + 2]) * normal[2];
          if (Math.abs(dot) / size > tolerance) return;
        }
        const key = [...path].sort((a, b) => a - b).join(",");
        if (!seen.has(key)) {
          seen.add(key);
          faces.push([...path]);
        }
        return;
      }
      for (const next of neighbours[current]) {
        if (next <= start || visited.has(next)) continue;
        visited.add(next);
        path.push(next);
        walk(next);
        path.pop();
        visited.delete(next);
      }
    };
    walk(start);
  }
  return finishPolyhedron(fitted, faces);
}

/** Regular n-gonal prism around the Y axis; n comes from uSegments. */
export function prismMesh(params: NumericParams): IndexedMesh {
  const radius = Math.max(0.5, params.radius ?? 25);
  const height = Math.max(0.5, params.height ?? 60);
  const sides = clampCount(params.uSegments, 6, 3);
  const half = height / 2;
  const positions: number[] = [];
  for (let i = 0; i < sides; i += 1) {
    const angle = (Math.PI * 2 * i) / sides;
    positions.push(radius * Math.cos(angle), -half, radius * Math.sin(angle));
  }
  for (let i = 0; i < sides; i += 1) {
    const angle = (Math.PI * 2 * i) / sides;
    positions.push(radius * Math.cos(angle), half, radius * Math.sin(angle));
  }
  const faces: number[][] = [];
  faces.push(Array.from({ length: sides }, (_, i) => i));
  faces.push(Array.from({ length: sides }, (_, i) => sides + i));
  for (let i = 0; i < sides; i += 1) {
    const next = (i + 1) % sides;
    faces.push([i, next, sides + next, sides + i]);
  }
  return finishPolyhedron(positions, faces);
}

/** Regular n-gonal pyramid around the Y axis; n comes from uSegments. */
export function pyramidMesh(params: NumericParams): IndexedMesh {
  const radius = Math.max(0.5, params.radius ?? 25);
  const height = Math.max(0.5, params.height ?? 60);
  const sides = clampCount(params.uSegments, 4, 3);
  const half = height / 2;
  const positions: number[] = [];
  const base: number[] = [];
  for (let i = 0; i < sides; i += 1) {
    const angle = (Math.PI * 2 * i) / sides;
    base.push(positions.length / 3);
    positions.push(radius * Math.cos(angle), -half, radius * Math.sin(angle));
  }
  const apex = positions.length / 3;
  positions.push(0, half, 0);
  const faces: number[][] = [base];
  for (let i = 0; i < sides; i += 1) {
    faces.push([base[i], base[(i + 1) % sides], apex]);
  }
  return finishPolyhedron(positions, faces);
}

/** Figure-8 immersion of the Klein bottle around the Y axis. */
export function kleinMesh(params: NumericParams): IndexedMesh {
  const radius = Math.max(1, params.radius ?? 30);
  const tubeRadius = Math.max(0.5, params.tubeRadius ?? 12);
  const uSegments = clampCount(params.uSegments, 96, 8);
  const vSegments = clampCount(params.vSegments, 32, 6);
  const uMin = params.uMin ?? 0;
  const uMax = params.uMax ?? Math.PI * 2;
  const vMin = params.vMin ?? 0;
  const vMax = params.vMax ?? Math.PI * 2;
  const spanU = uMax - uMin;
  const spanV = vMax - vMin;
  const closed =
    Math.abs(spanU - Math.PI * 2) < 1e-4 && Math.abs(spanV - Math.PI * 2) < 1e-4;

  const point = (u: number, v: number): [number, number, number] => {
    const radial =
      radius +
      tubeRadius * (Math.cos(u / 2) * Math.sin(v) - Math.sin(u / 2) * Math.sin(2 * v));
    return [
      radial * Math.cos(u),
      tubeRadius * (Math.sin(u / 2) * Math.sin(v) + Math.cos(u / 2) * Math.sin(2 * v)),
      radial * Math.sin(u),
    ];
  };

  const positions: number[] = [];
  const draft: MeshDraft = { positions, indices: [], quads: [] };
  if (closed) {
    for (let i = 0; i < uSegments; i += 1) {
      const u = uMin + (spanU * i) / uSegments;
      for (let j = 0; j < vSegments; j += 1) {
        const v = vMin + (spanV * j) / vSegments;
        positions.push(...point(u, v));
      }
    }
    const index = (i: number, j: number) => i * vSegments + (j % vSegments);
    for (let i = 0; i < uSegments - 1; i += 1) {
      for (let j = 0; j < vSegments; j += 1) {
        const a = index(i, j);
        const b = index(i + 1, j);
        const c = index(i + 1, j + 1);
        const d = index(i, j + 1);
        draft.quads!.push([a, d, c, b]);
        triangulate(draft, a, d, c, b);
      }
    }
    // The u = 2π seam closes onto u = 0 with v reversed (Klein bottle twist).
    for (let j = 0; j < vSegments; j += 1) {
      const seam = (value: number) => index(0, (vSegments - value) % vSegments);
      const a = index(uSegments - 1, j);
      const b = seam(j);
      const c = seam(j + 1);
      const d = index(uSegments - 1, j + 1);
      draft.quads!.push([a, d, c, b]);
      triangulate(draft, a, d, c, b);
    }
  } else {
    const uCols = uSegments + 1;
    const vRows = vSegments + 1;
    for (let i = 0; i < uCols; i += 1) {
      const u = uMin + (spanU * i) / uSegments;
      for (let j = 0; j < vRows; j += 1) {
        const v = vMin + (spanV * j) / vSegments;
        positions.push(...point(u, v));
      }
    }
    const index = (i: number, j: number) => i * vRows + j;
    for (let i = 0; i < uSegments; i += 1) {
      for (let j = 0; j < vSegments; j += 1) {
        const a = index(i, j);
        const b = index(i + 1, j);
        const c = index(i + 1, j + 1);
        const d = index(i, j + 1);
        draft.quads!.push([a, d, c, b]);
        triangulate(draft, a, d, c, b);
      }
    }
  }
  return finish(draft);
}

/** Helicoid strip around the Y axis: two turns over the stored height. */
export function helicoidMesh(params: NumericParams): IndexedMesh {
  const radius = Math.max(1, params.radius ?? 30);
  const height = Math.max(1, params.height ?? 60);
  const uSegments = clampCount(params.uSegments, 48, 3);
  const vSegments = clampCount(params.vSegments, 64, 4);
  const uMin = params.uMin ?? 0;
  const uMax = params.uMax ?? 1;
  const vMin = params.vMin ?? 0;
  const vMax = params.vMax ?? Math.PI * 4;
  const spanU = uMax - uMin;
  const spanV = vMax - vMin;
  const uCols = uSegments + 1;
  const vRows = vSegments + 1;
  const positions: number[] = [];
  for (let i = 0; i < uCols; i += 1) {
    const u = uMin + (spanU * i) / uSegments;
    const radial = radius * (2 * u - 1);
    for (let j = 0; j < vRows; j += 1) {
      const v = vMin + (spanV * j) / vSegments;
      const y = -height / 2 + (height * j) / vSegments;
      positions.push(radial * Math.cos(v), y, radial * Math.sin(v));
    }
  }
  const index = (i: number, j: number) => i * vRows + j;
  const draft: MeshDraft = { positions, indices: [], quads: [] };
  for (let i = 0; i < uSegments; i += 1) {
    for (let j = 0; j < vSegments; j += 1) {
      const a = index(i, j);
      const b = index(i + 1, j);
      const c = index(i + 1, j + 1);
      const d = index(i, j + 1);
      draft.quads!.push([a, d, c, b]);
      triangulate(draft, a, d, c, b);
    }
  }
  const pairs: Array<[number, number]> = [];
  for (let i = 0; i < uSegments; i += 1) {
    pairs.push([index(i, 0), index(i + 1, 0)]);
    pairs.push([index(i, vSegments), index(i + 1, vSegments)]);
  }
  for (let j = 0; j < vSegments; j += 1) {
    pairs.push([index(0, j), index(0, j + 1)]);
    pairs.push([index(uSegments, j), index(uSegments, j + 1)]);
  }
  draft.featureEdges = packPairs(pairs);
  return finish(draft);
}

function pushTriangle(out: number[], a: number, b: number, c: number): void {
  if (a === b || b === c || a === c) return;
  out.push(a, b, c);
}
