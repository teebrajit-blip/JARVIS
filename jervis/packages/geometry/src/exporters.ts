// Pure exporters: OBJ, binary STL and SVG. They read the scene document and
// tessellate it, so they work in Node tests and never touch the DOM.
//
// STL requires closed solids; open surfaces (a Möbius band) are rejected with a
// clear message rather than exported as broken geometry.
import type { SceneObject, Transform } from "@jervis/schemas";

import { objectMesh } from "./objects";
import { boundaryEdgeCount, type IndexedMesh } from "./mesh";

export class ExportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ExportError";
  }
}

export type ExportFormat = "obj" | "stl" | "svg" | "glb" | "png";

/** Apply the scene transform with the same Euler order Three.js uses. */
export function transformPoint(
  transform: Transform,
  x: number,
  y: number,
  z: number,
): [number, number, number] {
  const [rx, ry, rz] = transform.rotation.map((value) => (value * Math.PI) / 180);
  const c1 = Math.cos(rx);
  const c2 = Math.cos(ry);
  const c3 = Math.cos(rz);
  const s1 = Math.sin(rx);
  const s2 = Math.sin(ry);
  const s3 = Math.sin(rz);

  const m00 = c2 * c3;
  const m01 = -c2 * s3;
  const m02 = s2;
  const m10 = c1 * s3 + s1 * s2 * c3;
  const m11 = c1 * c3 - s1 * s2 * s3;
  const m12 = -s1 * c2;
  const m20 = s1 * s3 - c1 * s2 * c3;
  const m21 = s1 * c3 + c1 * s2 * s3;
  const m22 = c1 * c2;

  const sx = transform.scale[0];
  const sy = transform.scale[1];
  const sz = transform.scale[2];
  return [
    m00 * x * sx + m01 * y * sy + m02 * z * sz + transform.position[0],
    m10 * x * sx + m11 * y * sy + m12 * z * sz + transform.position[1],
    m20 * x * sx + m21 * y * sy + m22 * z * sz + transform.position[2],
  ];
}

/** Wavefront OBJ with one group per object. */
export function exportOBJ(objects: readonly SceneObject[]): string {
  const lines: string[] = ["# Jervis OBJ export", "# units: millimetres"];
  let base = 1;
  for (const object of objects) {
    const mesh = objectMesh(object);
    lines.push(`o ${safeName(object.name)}`);
    for (let i = 0; i < mesh.positions.length; i += 3) {
      const [x, y, z] = transformPoint(
        object.transform,
        mesh.positions[i],
        mesh.positions[i + 1],
        mesh.positions[i + 2],
      );
      lines.push(`v ${num(x)} ${num(y)} ${num(z)}`);
    }
    for (let i = 0; i < mesh.indices.length; i += 3) {
      lines.push(
        `f ${mesh.indices[i] + base} ${mesh.indices[i + 1] + base} ${mesh.indices[i + 2] + base}`,
      );
    }
    base += mesh.positions.length / 3;
  }
  return `${lines.join("\n")}\n`;
}

/** Binary STL. Rejects open surfaces, because STL means a solid. */
export function exportSTL(objects: readonly SceneObject[]): Uint8Array {
  const meshes: Array<{ object: SceneObject; mesh: IndexedMesh }> = [];
  const open: string[] = [];
  for (const object of objects) {
    const mesh = objectMesh(object);
    if (boundaryEdgeCount(mesh) > 0) open.push(object.name);
    meshes.push({ object, mesh });
  }
  if (open.length > 0) {
    throw new ExportError(
      `STL needs a closed solid. ${open.join(", ")} ${open.length === 1 ? "is an open surface" : "are open surfaces"}; thicken or replace them first.`,
    );
  }

  let triangles = 0;
  for (const { mesh } of meshes) triangles += mesh.indices.length / 3;
  if (triangles === 0) {
    // An 84-byte header-only STL is a valid file that prints nothing; reject it
    // instead of handing the user an empty solid.
    throw new ExportError("STL needs a closed solid. The scene is empty; add a solid first.");
  }
  const buffer = new ArrayBuffer(84 + triangles * 50);
  const view = new DataView(buffer);
  const header = "Jervis binary STL, units: millimetres";
  for (let i = 0; i < Math.min(header.length, 80); i += 1) {
    view.setUint8(i, header.charCodeAt(i));
  }
  view.setUint32(80, triangles, true);

  let offset = 84;
  for (const { object, mesh } of meshes) {
    for (let i = 0; i < mesh.indices.length; i += 3) {
      const a = vertex(object, mesh, mesh.indices[i]);
      const b = vertex(object, mesh, mesh.indices[i + 1]);
      const c = vertex(object, mesh, mesh.indices[i + 2]);
      const normal = normalOf(a, b, c);
      for (const value of normal) {
        view.setFloat32(offset, value, true);
        offset += 4;
      }
      for (const point of [a, b, c]) {
        for (const value of point) {
          view.setFloat32(offset, value, true);
          offset += 4;
        }
      }
      view.setUint16(offset, 0, true);
      offset += 2;
    }
  }
  return new Uint8Array(buffer);
}

/**
 * SVG of the scene projected onto XY. 2D objects are filled; every object also
 * gets its feature edges. This is a vector view, not a screenshot.
 */
export function exportSVG(objects: readonly SceneObject[], padding = 20): string {
  if (objects.length === 0) {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1" viewBox="0 0 1 1"><rect width="1" height="1" fill="#0a0e17"/></svg>`;
  }

  const meshes = objects.map((object) => ({ object, mesh: objectMesh(object) }));
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const { object, mesh } of meshes) {
    for (let i = 0; i < mesh.positions.length; i += 3) {
      const [x, y] = transformPoint(
        object.transform,
        mesh.positions[i],
        mesh.positions[i + 1],
        mesh.positions[i + 2],
      );
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
  }
  if (!Number.isFinite(minX)) return emptySVG(padding);

  const width = Math.max(maxX - minX, 1);
  const height = Math.max(maxY - minY, 1);
  const viewBox = `${num(minX - padding)} ${num(-maxY - padding)} ${num(width + padding * 2)} ${num(height + padding * 2)}`;
  const stroke = Math.max(width, height) / 400;
  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" width="${num(width + padding * 2)}" height="${num(height + padding * 2)}">`,
    `<title>Jervis scene</title>`,
    `<rect x="${num(minX - padding)}" y="${num(-maxY - padding)}" width="${num(width + padding * 2)}" height="${num(height + padding * 2)}" fill="#0a0e17"/>`,
  ];

  for (const { object, mesh } of meshes) {
    parts.push(`<g id="${escapeXml(safeName(object.name))}" fill="none" stroke="#7aa2ff" stroke-width="${num(stroke)}" stroke-linejoin="round">`);
    if (object.appearance.opacity < 1) {
      parts[parts.length - 1] = parts[parts.length - 1].replace(
        ">",
        ` opacity="${num(object.appearance.opacity)}">`,
      );
    }
    const pairs = mesh.featureEdges.length > 0 ? mesh.featureEdges : mesh.edges;
    for (let i = 0; i < pairs.length; i += 2) {
      const a = vertex(object, mesh, pairs[i]);
      const b = vertex(object, mesh, pairs[i + 1]);
      parts.push(
        `<line x1="${num(a[0])}" y1="${num(-a[1])}" x2="${num(b[0])}" y2="${num(-b[1])}"/>`,
      );
    }
    parts.push("</g>");
  }
  parts.push("</svg>");
  return `${parts.join("\n")}\n`;
}

function emptySVG(padding: number): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${padding * 2}" height="${padding * 2}" viewBox="0 0 ${padding * 2} ${padding * 2}"><rect width="100%" height="100%" fill="#0a0e17"/></svg>`;
}

function vertex(
  object: SceneObject,
  mesh: IndexedMesh,
  index: number,
): [number, number, number] {
  return transformPoint(
    object.transform,
    mesh.positions[index * 3],
    mesh.positions[index * 3 + 1],
    mesh.positions[index * 3 + 2],
  );
}

function normalOf(
  a: [number, number, number],
  b: [number, number, number],
  c: [number, number, number],
): [number, number, number] {
  const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  const normal: [number, number, number] = [
    ab[1] * ac[2] - ab[2] * ac[1],
    ab[2] * ac[0] - ab[0] * ac[2],
    ab[0] * ac[1] - ab[1] * ac[0],
  ];
  const length = Math.hypot(...normal);
  return length > 0 ? [normal[0] / length, normal[1] / length, normal[2] / length] : [0, 0, 1];
}

function safeName(name: string): string {
  return name.replace(/[^A-Za-z0-9 _.-]/g, "_");
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function num(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(3).replace(/0+$/, "").replace(/\.$/, "");
}
