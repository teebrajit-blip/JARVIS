// Object measurement from topology, never from rendered pixels. Areas are
// square millimetres, volumes cubic millimetres. Open surfaces have no volume.
import {
  boundaryEdgeCount,
  boundaryEdges,
  edgeCount,
  eulerCharacteristic,
  meshBounds,
  surfaceArea,
  triangleCount,
  vertexCount,
  volume,
  type IndexedMesh,
  type MeshBounds,
} from "./mesh";

export interface MeshMeasurement {
  vertices: number;
  triangles: number;
  edges: number;
  boundaryEdges: number;
  /** Original polygon faces, when the generator kept them. */
  faces: number;
  eulerCharacteristic: number;
  /** Square millimetres. */
  surfaceArea: number;
  /** Cubic millimetres, or null for an open surface. */
  volume: number | null;
  /** Sum of unique edge lengths in millimetres. */
  totalEdgeLength: number;
  /** Sum of boundary edge lengths in millimetres; zero for closed solids. */
  boundaryLength: number;
  bounds: MeshBounds;
}

export function measureMesh(mesh: IndexedMesh): MeshMeasurement {
  return {
    vertices: vertexCount(mesh),
    triangles: triangleCount(mesh),
    edges: edgeCount(mesh),
    boundaryEdges: boundaryEdgeCount(mesh),
    faces: mesh.polyFaces.length,
    eulerCharacteristic: eulerCharacteristic(mesh),
    surfaceArea: surfaceArea(mesh),
    volume: volume(mesh),
    totalEdgeLength: pairLength(mesh, mesh.edges),
    boundaryLength: pairLength(mesh, boundaryEdges(mesh)),
    bounds: meshBounds(mesh),
  };
}

function pairLength(mesh: IndexedMesh, pairs: Uint32Array): number {
  let total = 0;
  const p = mesh.positions;
  for (let i = 0; i < pairs.length; i += 2) {
    const a = pairs[i] * 3;
    const b = pairs[i + 1] * 3;
    total += Math.hypot(p[a] - p[b], p[a + 1] - p[b + 1], p[a + 2] - p[b + 2]);
  }
  return total;
}

/** Euclidean distance between two points in millimetres. */
export function distance(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

/**
 * Interior angle ABC in degrees, from three points. Returns 0 when either
 * leg has zero length instead of producing NaN.
 */
export function angleDegrees(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
  c: readonly [number, number, number],
): number {
  const u = [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const v = [c[0] - b[0], c[1] - b[1], c[2] - b[2]];
  const lu = Math.hypot(...u);
  const lv = Math.hypot(...v);
  if (lu === 0 || lv === 0) return 0;
  const cos = Math.min(1, Math.max(-1, (u[0] * v[0] + u[1] * v[1] + u[2] * v[2]) / (lu * lv)));
  return (Math.acos(cos) * 180) / Math.PI;
}

/** Perimeter of the first polygon face, or 0 when the mesh has no faces. */
export function polygonPerimeter(mesh: IndexedMesh, faceIndex = 0): number {
  const face = mesh.polyFaces[faceIndex];
  if (!face || face.length === 0) return 0;
  let total = 0;
  const p = mesh.positions;
  for (let i = 0; i < face.length; i += 1) {
    const a = face[i] * 3;
    const b = face[(i + 1) % face.length] * 3;
    total += Math.hypot(p[a] - p[b], p[a + 1] - p[b + 1], p[a + 2] - p[b + 2]);
  }
  return total;
}

/** Human-readable one-liner used by the command result and the panel. */
export function describeMeasurement(mesh: IndexedMesh): string {
  const m = measureMesh(mesh);
  const size = m.bounds.size.map((value) => value.toFixed(1)).join(" × ");
  const area = formatArea(m.surfaceArea);
  const volumeText =
    m.volume === null ? "open surface (no enclosed volume)" : formatVolume(m.volume);
  const boundary =
    m.boundaryEdges > 0 ? `; boundary length ${formatLength(m.boundaryLength)}` : "";
  return `${m.vertices} vertices, ${m.edges} edges, ${m.triangles} triangles; ${size} mm; ${area}; ${volumeText}${boundary}.`;
}

/** Human-readable length in millimetres, switching to larger units. */
export function formatLength(millimetres: number, digits = 1): string {
  if (Math.abs(millimetres) >= 1000) return `${(millimetres / 1000).toFixed(digits)} m`;
  if (Math.abs(millimetres) >= 10) return `${(millimetres / 10).toFixed(digits)} cm`;
  return `${millimetres.toFixed(digits)} mm`;
}

export function formatArea(mm2: number, digits = 1): string {
  if (Math.abs(mm2) >= 1_000_000) return `${(mm2 / 1_000_000).toFixed(digits)} m²`;
  if (Math.abs(mm2) >= 100) return `${(mm2 / 100).toFixed(digits)} cm²`;
  return `${mm2.toFixed(digits)} mm²`;
}

export function formatVolume(mm3: number, digits = 1): string {
  if (Math.abs(mm3) >= 1_000_000_000) return `${(mm3 / 1_000_000_000).toFixed(digits)} m³`;
  if (Math.abs(mm3) >= 1_000_000) return `${(mm3 / 1_000_000).toFixed(digits)} L`;
  if (Math.abs(mm3) >= 1_000) return `${(mm3 / 1_000).toFixed(digits)} cm³`;
  return `${mm3.toFixed(digits)} mm³`;
}
