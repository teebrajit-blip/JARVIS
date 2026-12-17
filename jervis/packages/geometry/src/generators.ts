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

  const positions: number[] = [];
  for (let i = 0; i < uSegments; i += 1) {
    const u = (Math.PI * 2 * i) / uSegments;
    for (let j = 0; j < vSegments; j += 1) {
      const v = (Math.PI * 2 * j) / vSegments;
      const ring = radius + tubeRadius * Math.cos(v);
      positions.push(ring * Math.cos(u), tubeRadius * Math.sin(v), ring * Math.sin(u));
    }
  }
  const index = (i: number, j: number) =>
    (((i % uSegments) + uSegments) % uSegments) * vSegments +
    (((j % vSegments) + vSegments) % vSegments);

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

/** Regular pentagon in the XY plane (z = 0), like every 2D object. */
export function pentagonMesh(params: NumericParams): IndexedMesh {
  const side = Math.max(0.5, params.sideLength ?? 40);
  const radius = side / (2 * Math.sin(Math.PI / 5));
  const positions: number[] = [];
  for (let i = 0; i < 5; i += 1) {
    const angle = (Math.PI * 2 * i) / 5;
    positions.push(radius * Math.cos(angle), radius * Math.sin(angle), 0);
  }
  const draft: MeshDraft = { positions, indices: [], polyFaces: [[0, 1, 2, 3, 4]] };
  for (let i = 1; i < 4; i += 1) pushTriangle(draft.indices, 0, i, i + 1);
  draft.featureEdges = Array.from(loopEdges(draft.polyFaces!));
  return finish(draft);
}

function pushTriangle(out: number[], a: number, b: number, c: number): void {
  if (a === b || b === c || a === c) return;
  out.push(a, b, c);
}
