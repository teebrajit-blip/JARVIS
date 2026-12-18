// IndexedMesh and topology helpers. Pure TypeScript: no DOM, no Three.js, no
// React, so the same code runs in a Web Worker and in Node tests.
//
// A mesh stores unique vertices once. `polyFaces` keeps the original polygon
// loops (the six squares of a cube, a pentagon, ...) because face diagonals are
// defined on those faces, not on the triangle seams introduced by rendering.
// `quads` keeps quad cells for parametric surfaces such as the torus and the
// Möbius band, where "diagonals" means one diagonal per quad cell.

export interface IndexedMesh {
  /** x, y, z per vertex, in millimetres. */
  positions: Float32Array;
  /** Triangle indices into `positions`. */
  indices: Uint32Array;
  /** Optional texture coordinates, two per vertex. */
  uvs?: Float32Array;
  /** Original polygon faces as vertex loops. */
  polyFaces: Uint32Array[];
  /** Quad cells for quad-meshed surfaces, used for mesh diagonals. */
  quads?: Uint32Array[];
  /** Unique undirected edges, pairs of vertex indices. */
  edges: Uint32Array;
  /** Edges a renderer should emphasise (true rims, not triangle seams). */
  featureEdges: Uint32Array;
}

/** JSON-safe mesh, used by the scene document for baked objects. */
export interface BakedMeshData {
  positions: number[];
  indices: number[];
  polyFaces?: number[][];
  quads?: number[][];
  featureEdges?: number[];
  uvs?: number[];
}

export interface MeshBounds {
  min: readonly [number, number, number];
  max: readonly [number, number, number];
  center: readonly [number, number, number];
  size: readonly [number, number, number];
  /** Largest dimension, useful for camera framing and marker sizes. */
  maxDimension: number;
}

const EDGE_STRIDE = 1_048_576;

function pairKey(a: number, b: number): number {
  const lo = Math.min(a, b);
  const hi = Math.max(a, b);
  if (hi >= EDGE_STRIDE) {
    throw new Error(`Vertex index ${hi} is too large for edge packing.`);
  }
  return lo * EDGE_STRIDE + hi;
}

/** Unique undirected edge pairs, sorted by first index. */
export function uniqueEdges(indices: ArrayLike<number>): Uint32Array {
  const seen = new Set<number>();
  const pairs: Array<[number, number]> = [];
  for (let i = 0; i < indices.length; i += 3) {
    add(indices[i], indices[i + 1]);
    add(indices[i + 1], indices[i + 2]);
    add(indices[i + 2], indices[i]);
  }
  pairs.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const out = new Uint32Array(pairs.length * 2);
  pairs.forEach(([a, b], index) => {
    out[index * 2] = a;
    out[index * 2 + 1] = b;
  });
  return out;

  function add(a: number, b: number): void {
    const key = pairKey(a, b);
    if (seen.has(key)) return;
    seen.add(key);
    pairs.push([Math.min(a, b), Math.max(a, b)]);
  }
}

/** Boundary edges of polygon loops (each loop is closed). */
export function loopEdges(loops: ArrayLike<number>[]): Uint32Array {
  const seen = new Set<number>();
  const pairs: Array<[number, number]> = [];
  for (const loop of loops) {
    for (let i = 0; i < loop.length; i += 1) {
      const a = loop[i];
      const b = loop[(i + 1) % loop.length];
      const key = pairKey(a, b);
      if (seen.has(key)) continue;
      seen.add(key);
      pairs.push([Math.min(a, b), Math.max(a, b)]);
    }
  }
  pairs.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const out = new Uint32Array(pairs.length * 2);
  pairs.forEach(([a, b], index) => {
    out[index * 2] = a;
    out[index * 2 + 1] = b;
  });
  return out;
}

export function vertexCount(mesh: IndexedMesh): number {
  return mesh.positions.length / 3;
}

export function triangleCount(mesh: IndexedMesh): number {
  return mesh.indices.length / 3;
}

export function edgeCount(mesh: IndexedMesh): number {
  return mesh.edges.length / 2;
}

/** Convert a mesh to the JSON-safe form stored on a baked SceneObject. */
export function bakeMesh(mesh: IndexedMesh): BakedMeshData {
  const baked: BakedMeshData = {
    positions: Array.from(mesh.positions),
    indices: Array.from(mesh.indices),
    polyFaces: mesh.polyFaces.map((face) => Array.from(face)),
    featureEdges: Array.from(mesh.featureEdges),
  };
  if (mesh.quads) baked.quads = mesh.quads.map((quad) => Array.from(quad));
  if (mesh.uvs) baked.uvs = Array.from(mesh.uvs);
  return baked;
}

/** Rebuild an IndexedMesh from the stored form. Trust-boundary safe. */
export function meshFromBaked(baked: BakedMeshData): IndexedMesh {
  const positions = new Float32Array(baked.positions);
  const indices = new Uint32Array(baked.indices);
  if (positions.length % 3 !== 0) {
    throw new Error("Baked mesh positions must be a multiple of three.");
  }
  if (indices.length % 3 !== 0) {
    throw new Error("Baked mesh indices must describe whole triangles.");
  }
  const vertexCount = positions.length / 3;
  for (let i = 0; i < indices.length; i += 1) {
    if (indices[i] >= vertexCount) {
      throw new Error(`Baked mesh index ${indices[i]} is out of range.`);
    }
  }
  return {
    positions,
    indices,
    polyFaces: (baked.polyFaces ?? []).map((face) => new Uint32Array(face)),
    quads: baked.quads ? baked.quads.map((quad) => new Uint32Array(quad)) : undefined,
    edges: uniqueEdges(indices),
    featureEdges: new Uint32Array(
      baked.featureEdges && baked.featureEdges.length > 0
        ? baked.featureEdges
        : Array.from(uniqueEdges(indices)),
    ),
    uvs: baked.uvs ? new Float32Array(baked.uvs) : undefined,
  };
}

export interface VertexMoveData {
  index: number;
  delta: readonly [number, number, number];
}

/**
 * Apply vertex deltas to a baked mesh in object-local millimetres. Indexes
 * and values are validated so a malformed command cannot corrupt the mesh.
 */
export function moveBakedVertices(
  baked: BakedMeshData,
  moves: readonly VertexMoveData[],
): BakedMeshData {
  const positions = baked.positions.slice();
  const vertexCount = positions.length / 3;
  if (!Number.isInteger(vertexCount)) {
    throw new Error("Baked mesh positions must be a multiple of three.");
  }
  for (const move of moves) {
    if (!Number.isInteger(move.index) || move.index < 0 || move.index >= vertexCount) {
      throw new Error(`Vertex index ${move.index} is out of range.`);
    }
    if (!move.delta.every((value) => Number.isFinite(value))) {
      throw new Error("Vertex movement must be finite.");
    }
    const offset = move.index * 3;
    positions[offset] += move.delta[0];
    positions[offset + 1] += move.delta[1];
    positions[offset + 2] += move.delta[2];
  }
  return { ...baked, positions };
}

/**
 * Euler characteristic V - E + F of the triangulated surface. Closed genus-0
 * surfaces give 2, a torus and a Möbius band give 0.
 */
export function eulerCharacteristic(mesh: IndexedMesh): number {
  return vertexCount(mesh) - edgeCount(mesh) + triangleCount(mesh);
}

/** Edges used by exactly one triangle (the rims of an open surface). */
export function boundaryEdges(mesh: IndexedMesh): Uint32Array {
  const counts = new Map<number, number>();
  const endpoints = new Map<number, [number, number]>();
  const indices = mesh.indices;
  for (let i = 0; i < indices.length; i += 3) {
    count(indices[i], indices[i + 1]);
    count(indices[i + 1], indices[i + 2]);
    count(indices[i + 2], indices[i]);
  }
  const pairs: Array<[number, number]> = [];
  for (const [key, value] of counts) {
    if (value !== 1) continue;
    const pair = endpoints.get(key);
    if (pair) pairs.push(pair);
  }
  pairs.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const out = new Uint32Array(pairs.length * 2);
  pairs.forEach(([a, b], index) => {
    out[index * 2] = a;
    out[index * 2 + 1] = b;
  });
  return out;

  function count(a: number, b: number): void {
    const key = pairKey(a, b);
    counts.set(key, (counts.get(key) ?? 0) + 1);
    if (!endpoints.has(key)) endpoints.set(key, [Math.min(a, b), Math.max(a, b)]);
  }
}

/** Number of edges used by exactly one triangle (the rims of an open surface). */
export function boundaryEdgeCount(mesh: IndexedMesh): number {
  return boundaryEdges(mesh).length / 2;
}

export function surfaceArea(mesh: IndexedMesh): number {
  let area = 0;
  const p = mesh.positions;
  const indices = mesh.indices;
  for (let i = 0; i < indices.length; i += 3) {
    area += triangleArea(p, indices[i], indices[i + 1], indices[i + 2]);
  }
  return area;
}

/**
 * Signed volume via the divergence theorem. Returns null for open surfaces
 * (the Möbius band and other sheets have no enclosed volume).
 */
export function volume(mesh: IndexedMesh): number | null {
  if (mesh.indices.length === 0 || boundaryEdgeCount(mesh) > 0) return null;
  let total = 0;
  const p = mesh.positions;
  const indices = mesh.indices;
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i] * 3;
    const b = indices[i + 1] * 3;
    const c = indices[i + 2] * 3;
    total +=
      p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) -
      p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]) +
      p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c]);
  }
  return Math.abs(total) / 6;
}

export function meshBounds(mesh: IndexedMesh): MeshBounds {
  const p = mesh.positions;
  if (p.length === 0) {
    return { min: [0, 0, 0], max: [0, 0, 0], center: [0, 0, 0], size: [0, 0, 0], maxDimension: 0 };
  }
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < p.length; i += 3) {
    minX = Math.min(minX, p[i]);
    minY = Math.min(minY, p[i + 1]);
    minZ = Math.min(minZ, p[i + 2]);
    maxX = Math.max(maxX, p[i]);
    maxY = Math.max(maxY, p[i + 1]);
    maxZ = Math.max(maxZ, p[i + 2]);
  }
  const size: [number, number, number] = [maxX - minX, maxY - minY, maxZ - minZ];
  return {
    min: [minX, minY, minZ],
    max: [maxX, maxY, maxZ],
    center: [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2],
    size,
    maxDimension: Math.max(...size),
  };
}

export interface DiagonalsCapabilities {
  faceDiagonals: boolean;
  bodyDiagonals: boolean;
  quadDiagonals: boolean;
}

/**
 * Diagonals for the overlays, defined precisely:
 * - face diagonals are non-adjacent vertex pairs inside each original polygon;
 * - body diagonals join vertices that share no polygon face;
 * - mesh diagonals join opposite corners of each quad cell.
 *
 * Sphere/cylinder/cone capabilities are all false, so the control is hidden.
 */
export function diagonals(mesh: IndexedMesh, capabilities: DiagonalsCapabilities): Uint32Array {
  const seen = new Set<number>();
  const pairs: Array<[number, number]> = [];

  if (capabilities.faceDiagonals) {
    for (const face of mesh.polyFaces) {
      for (let i = 0; i < face.length; i += 1) {
        for (let j = i + 2; j < face.length; j += 1) {
          if (i === 0 && j === face.length - 1) continue;
          addDiagonal(face[i], face[j]);
        }
      }
    }
  }

  if (capabilities.bodyDiagonals && mesh.polyFaces.length > 0) {
    const corners = new Set<number>();
    const neighbours = new Map<number, Set<number>>();
    for (const face of mesh.polyFaces) {
      for (const vertex of face) {
        corners.add(vertex);
        let set = neighbours.get(vertex);
        if (!set) {
          set = new Set<number>();
          neighbours.set(vertex, set);
        }
        for (const other of face) if (other !== vertex) set.add(other);
      }
    }
    const list = [...corners].sort((a, b) => a - b);
    for (let i = 0; i < list.length; i += 1) {
      for (let j = i + 1; j < list.length; j += 1) {
        if (!neighbours.get(list[i])?.has(list[j])) addDiagonal(list[i], list[j]);
      }
    }
  }

  if (capabilities.quadDiagonals && mesh.quads) {
    // One diagonal per quad cell keeps the overlay readable.
    for (const quad of mesh.quads) addDiagonal(quad[0], quad[2]);
  }

  pairs.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const out = new Uint32Array(pairs.length * 2);
  pairs.forEach(([a, b], index) => {
    out[index * 2] = a;
    out[index * 2 + 1] = b;
  });
  return out;

  function addDiagonal(a: number, b: number): void {
    const key = pairKey(a, b);
    if (seen.has(key)) return;
    seen.add(key);
    pairs.push([Math.min(a, b), Math.max(a, b)]);
  }
}

function triangleArea(p: Float32Array, a: number, b: number, c: number): number {
  const ax = p[a * 3];
  const ay = p[a * 3 + 1];
  const az = p[a * 3 + 2];
  const abx = p[b * 3] - ax;
  const aby = p[b * 3 + 1] - ay;
  const abz = p[b * 3 + 2] - az;
  const acx = p[c * 3] - ax;
  const acy = p[c * 3 + 1] - ay;
  const acz = p[c * 3 + 2] - az;
  const crossX = aby * acz - abz * acy;
  const crossY = abz * acx - abx * acz;
  const crossZ = abx * acy - aby * acx;
  return Math.hypot(crossX, crossY, crossZ) / 2;
}
