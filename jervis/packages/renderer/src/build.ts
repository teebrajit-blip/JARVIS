// Build a Three.js view of one scene object. The scene document is immutable,
// so this is a pure mapping from stored parameters + appearance to drawable
// resources. It never reads or writes the store.
import {
  objectDiagonals,
  objectMesh,
  objectType,
  sectionSegments,
  type IndexedMesh,
} from "@jervis/geometry";
import type { SceneDocument, SceneObject } from "@jervis/scene";

type SectionState = NonNullable<SceneDocument["section"]>;
import {
  BufferAttribute,
  BufferGeometry,
  DoubleSide,
  FrontSide,
  Group,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  Object3D,
  SphereGeometry,
  Vector3,
} from "three";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import { LineSegments2 } from "three/examples/jsm/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/examples/jsm/lines/LineSegmentsGeometry.js";

import { PALETTE } from "./palette";

export interface ObjectView {
  id: string;
  object: SceneObject;
  group: Group;
  surface: Mesh<BufferGeometry, MeshStandardMaterial>;
  edges?: LineSegments2;
  diagonals?: LineSegments2;
  vertices?: InstancedMesh;
  lineMaterials: LineMaterial[];
}

/** Build the scene graph for one object. Caller owns disposal. */
export function buildObjectView(object: SceneObject, selected: boolean): ObjectView {
  const mesh = objectMesh(object);
  const spec = objectType(object.type);
  const appearance = object.appearance;

  const group = new Group();
  group.name = object.name;
  group.userData.objectId = object.id;
  group.position.set(
    object.transform.position[0],
    object.transform.position[1],
    object.transform.position[2],
  );
  group.rotation.set(
    degToRad(object.transform.rotation[0]),
    degToRad(object.transform.rotation[1]),
    degToRad(object.transform.rotation[2]),
  );
  group.scale.set(
    object.transform.scale[0],
    object.transform.scale[1],
    object.transform.scale[2],
  );

  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(mesh.positions.slice(), 3));
  geometry.setIndex(new BufferAttribute(mesh.indices.slice(), 1));
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();

  const translucent = appearance.opacity < 1;
  const doubleSided = translucent || spec?.capabilities.orientable === false;
  const material = new MeshStandardMaterial({
    color: selected ? PALETTE.surfaceSelected : PALETTE.surface,
    roughness: 0.52,
    metalness: 0.05,
    flatShading: spec?.shading === "flat",
    wireframe: appearance.wireframe,
    transparent: translucent,
    opacity: appearance.opacity,
    depthWrite: !translucent,
    side: doubleSided ? DoubleSide : FrontSide,
  });
  if (selected) {
    material.emissive.setHex(PALETTE.surfaceEmissive);
    material.emissiveIntensity = 0.45;
  }

  const surface = new Mesh(geometry, material);
  surface.userData.objectId = object.id;
  surface.renderOrder = translucent ? 1 : 0;
  group.add(surface);

  const lineMaterials: LineMaterial[] = [];
  const view: ObjectView = { id: object.id, object, group, surface, lineMaterials };

  const curve = mesh.indices.length === 0 && mesh.featureEdges.length > 0;
  if (
    mesh.featureEdges.length > 0 &&
    (curve || (appearance.showEdges && !appearance.wireframe))
  ) {
    const line = segments(mesh, mesh.featureEdges);
    if (line) {
      const lineMaterial = new LineMaterial({
        color: selected ? PALETTE.edgeSelected : PALETTE.edge,
        linewidth: curve ? (selected ? 2.8 : 2.2) : selected ? 2.4 : 1.8,
        transparent: true,
        opacity: 0.98,
        depthTest: false,
        depthWrite: false,
      });
      const lines = new LineSegments2(line.geometry, lineMaterial);
      lines.renderOrder = 100;
      group.add(lines);
      lineMaterials.push(lineMaterial);
      view.edges = lines;
    }
  }

  if (appearance.showDiagonals) {
    const diagonals = objectDiagonals(object);
    const line = segments(mesh, diagonals);
    if (line) {
      const lineMaterial = new LineMaterial({
        color: PALETTE.diagonal,
        linewidth: 1.6,
        transparent: true,
        opacity: 0.95,
        dashed: false,
        depthTest: false,
        depthWrite: false,
      });
      const lines = new LineSegments2(line.geometry, lineMaterial);
      lines.renderOrder = 101;
      group.add(lines);
      lineMaterials.push(lineMaterial);
      view.diagonals = lines;
    }
  }

  if (appearance.showVertices) {
    const points = uniquePoints(mesh);
    if (points.length > 0) {
      const radius = Math.min(6, Math.max(0.8, maxDimension(mesh) * 0.014));
      const marker = new SphereGeometry(radius, 10, 8);
      const markerMaterial = new MeshBasicMaterial({
        color: selected ? PALETTE.vertexSelected : PALETTE.vertex,
        depthTest: false,
        depthWrite: false,
        toneMapped: false,
        // Transparent puts markers in the same post-surface pass as the fat
        // lines; the renderOrder below then keeps them on top of both.
        transparent: true,
        opacity: 1,
      });
      const instances = new InstancedMesh(marker, markerMaterial, points.length);
      instances.renderOrder = 102;
      const matrix = new Matrix4();
      points.forEach((point, index) => {
        matrix.makeTranslation(point[0], point[1], point[2]);
        instances.setMatrixAt(index, matrix);
      });
      instances.instanceMatrix.needsUpdate = true;
      group.add(instances);
      view.vertices = instances;
    }
  }

  return view;
}

/** One world-space cross-section overlay, disposed as a unit. */
export interface SectionOverlay {
  object: LineSegments2;
  setResolution: (width: number, height: number) => void;
  dispose: () => void;
}

/**
 * Intersect a mesh (already in world millimetres) with an axis-aligned
 * section plane and wrap the resulting segments for the viewport.
 */
export function buildSectionOverlay(
  mesh: IndexedMesh,
  section: SectionState,
): SectionOverlay | null {
  const positions = sectionSegments(mesh, section);
  if (positions.length === 0) return null;
  const geometry = new LineSegmentsGeometry();
  geometry.setPositions(positions);
  geometry.computeBoundingSphere();
  const material = new LineMaterial({
    color: PALETTE.section,
    linewidth: 2.8,
    transparent: true,
    opacity: 0.98,
    depthTest: false,
    depthWrite: false,
  });
  const object = new LineSegments2(geometry, material);
  object.renderOrder = 150;
  return {
    object,
    setResolution: (width, height) => material.resolution.set(width, height),
    dispose: () => {
      geometry.dispose();
      material.dispose();
    },
  };
}

/** Dispose every resource owned by a view. */
export function disposeObjectView(view: ObjectView): void {
  view.group.removeFromParent();
  view.surface.geometry.dispose();
  view.surface.material.dispose();
  view.edges?.geometry.dispose();
  view.edges?.material.dispose();
  view.diagonals?.geometry.dispose();
  view.diagonals?.material.dispose();
  view.vertices?.geometry.dispose();
  if (view.vertices && !Array.isArray(view.vertices.material)) {
    view.vertices.material.dispose();
  }
}

/** The surface mesh, used for picking. */
export function pickableMesh(view: ObjectView): Mesh {
  return view.surface;
}

/** Update line resolution after a viewport resize. */
export function setLineResolution(view: ObjectView, width: number, height: number): void {
  for (const material of view.lineMaterials) material.resolution.set(width, height);
}

/** Group children that should not receive ray casts. */
export function overlayOf(view: ObjectView): Object3D[] {
  return [view.edges, view.diagonals, view.vertices].filter(
    (value): value is LineSegments2 | InstancedMesh => value !== undefined,
  );
}

function segments(
  mesh: IndexedMesh,
  pairs: Uint32Array,
): { geometry: LineSegmentsGeometry } | null {
  if (pairs.length === 0) return null;
  const positions = new Float32Array((pairs.length / 2) * 6);
  const source = mesh.positions;
  let cursor = 0;
  for (let i = 0; i < pairs.length; i += 2) {
    const a = pairs[i] * 3;
    const b = pairs[i + 1] * 3;
    positions[cursor++] = source[a];
    positions[cursor++] = source[a + 1];
    positions[cursor++] = source[a + 2];
    positions[cursor++] = source[b];
    positions[cursor++] = source[b + 1];
    positions[cursor++] = source[b + 2];
  }
  const geometry = new LineSegmentsGeometry();
  geometry.setPositions(positions);
  geometry.computeBoundingSphere();
  return { geometry };
}

/** Unique positions, so shared / duplicated generator vertices draw once. */
function uniquePoints(mesh: IndexedMesh): Array<[number, number, number]> {
  const seen = new Set<string>();
  const points: Array<[number, number, number]> = [];
  for (let i = 0; i < mesh.positions.length; i += 3) {
    const x = mesh.positions[i];
    const y = mesh.positions[i + 1];
    const z = mesh.positions[i + 2];
    const key = `${x}|${y}|${z}`;
    if (seen.has(key)) continue;
    seen.add(key);
    points.push([x, y, z]);
  }
  return points;
}

function maxDimension(mesh: IndexedMesh): number {
  if (mesh.positions.length === 0) return 1;
  const min = new Vector3(Infinity, Infinity, Infinity);
  const max = new Vector3(-Infinity, -Infinity, -Infinity);
  for (let i = 0; i < mesh.positions.length; i += 3) {
    min.x = Math.min(min.x, mesh.positions[i]);
    min.y = Math.min(min.y, mesh.positions[i + 1]);
    min.z = Math.min(min.z, mesh.positions[i + 2]);
    max.x = Math.max(max.x, mesh.positions[i]);
    max.y = Math.max(max.y, mesh.positions[i + 1]);
    max.z = Math.max(max.z, mesh.positions[i + 2]);
  }
  return Math.max(max.x - min.x, max.y - min.y, max.z - min.z);
}

function degToRad(degrees: number): number {
  return (degrees * Math.PI) / 180;
}
