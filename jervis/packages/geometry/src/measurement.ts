// Object measurement from topology, never from rendered pixels. Areas are
// square millimetres, volumes cubic millimetres. Open surfaces have no volume.
import {
  boundaryEdgeCount,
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
    bounds: meshBounds(mesh),
  };
}

/** Human-readable one-liner used by the command result and the panel. */
export function describeMeasurement(mesh: IndexedMesh): string {
  const m = measureMesh(mesh);
  const size = m.bounds.size.map((value) => value.toFixed(1)).join(" × ");
  const area = formatArea(m.surfaceArea);
  const volumeText =
    m.volume === null ? "open surface (no enclosed volume)" : formatVolume(m.volume);
  return `${m.vertices} vertices, ${m.edges} edges, ${m.triangles} triangles; ${size} mm; ${area}; ${volumeText}.`;
}

export function formatArea(mm2: number, digits = 1): string {
  if (Math.abs(mm2) >= 1_000_000) return `${(mm2 / 1_000_000).toFixed(digits)} m²`;
  if (Math.abs(mm2) >= 10_000) return `${(mm2 / 100).toFixed(digits)} cm²`;
  return `${mm2.toFixed(digits)} mm²`;
}

export function formatVolume(mm3: number, digits = 1): string {
  if (Math.abs(mm3) >= 1_000_000_000) return `${(mm3 / 1_000_000_000).toFixed(digits)} m³`;
  if (Math.abs(mm3) >= 1_000_000) return `${(mm3 / 1_000_000).toFixed(digits)} L`;
  if (Math.abs(mm3) >= 1_000) return `${(mm3 / 1_000).toFixed(digits)} cm³`;
  return `${mm3.toFixed(digits)} mm³`;
}
