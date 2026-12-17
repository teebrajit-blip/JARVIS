// Bridge between the stored scene object (parametric definition or baked mesh)
// and the pure mesh generators. The command engine stores millimetres; this is
// where those values and the registry's tessellation counts become a mesh.
import type { SceneObject } from "@jervis/schemas";

import { diagonals, meshFromBaked, type IndexedMesh } from "./mesh";
import { measureMesh, type MeshMeasurement } from "./measurement";
import { objectType } from "./registry";

export type ParametricObject = Pick<SceneObject, "type" | "params" | "mesh" | "resolution">;

/** Numeric generator inputs: stored parameters plus resolution or defaults. */
export function numericParams(object: ParametricObject): Record<string, number> {
  const spec = objectType(object.type);
  if (!spec) throw new Error(`Unknown object type “${object.type}”.`);
  const values: Record<string, number> = {
    uSegments: object.resolution?.uSegments ?? spec.tessellation.uSegments,
    vSegments: object.resolution?.vSegments ?? spec.tessellation.vSegments,
  };
  for (const [key, param] of Object.entries(spec.params)) {
    values[key] = object.params[key]?.value ?? param.default;
  }
  return values;
}

/** Generate the mesh for an object. Baked meshes are returned unchanged. */
export function objectMesh(object: ParametricObject): IndexedMesh {
  if (object.mesh) return meshFromBaked(object.mesh);
  const spec = objectType(object.type);
  if (!spec) throw new Error(`Unknown object type “${object.type}”.`);
  return spec.generate(numericParams(object));
}

/** Diagonals defined for this object's type, as vertex-index pairs. */
export function objectDiagonals(object: ParametricObject): Uint32Array {
  const spec = objectType(object.type);
  if (!spec) return new Uint32Array(0);
  return diagonals(objectMesh(object), spec.capabilities);
}

/** Measurements from topology for the selected object. */
export function objectMeasurement(object: ParametricObject): MeshMeasurement {
  return measureMesh(objectMesh(object));
}
