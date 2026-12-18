// The object registry: the single place that defines which object types exist,
// their stored parameters, capabilities, equations and generators.
//
// The metadata lives in registry.json so the TypeScript registry, the Gemini
// prompt and the offline equation explanations all read the same source. The
// codegen script copies it to the Go core; tests keep the two sides aligned.
import type { ParamMap } from "@jervis/schemas";

import registryData from "./registry.json";
import {
  circleMesh,
  coneMesh,
  cubeMesh,
  cylinderMesh,
  dodecahedronMesh,
  ellipseMesh,
  helicoidMesh,
  hexagonMesh,
  hyperbolaMesh,
  icosahedronMesh,
  kleinMesh,
  mobiusMesh,
  octagonMesh,
  octahedronMesh,
  parabolaMesh,
  pentagonMesh,
  prismMesh,
  pyramidMesh,
  rectangleMesh,
  sphereMesh,
  squareMesh,
  starMesh,
  tetrahedronMesh,
  torusMesh,
  triangleMesh,
  type NumericParams,
} from "./generators";
import type { IndexedMesh } from "./mesh";

export interface ParamSpec {
  /** Inclusive lower bound in millimetres. */
  min: number;
  /** Inclusive upper bound in millimetres. */
  max: number;
  /** Default in millimetres. */
  default: number;
  /** Words the local grammar accepts before the value, e.g. "side" or "radius". */
  keywords: readonly string[];
}

export interface ObjectCapabilities {
  /** Diagonals inside each N-gon face are defined. */
  faceDiagonals: boolean;
  /** Segments between vertices that share no face are defined. */
  bodyDiagonals: boolean;
  /** Mesh diagonals across quad cells are defined. */
  quadDiagonals: boolean;
  /** Non-orientable surfaces render double-sided. */
  orientable: boolean;
}

export interface EquationSpec {
  label: string;
  latex: string;
}

export interface ObjectTypeSpec {
  type: string;
  label: string;
  dimension: 2 | 3;
  /** Words the local grammar and the AI prompt may use for this type. */
  synonyms: readonly string[];
  /** Stored parameters, always in millimetres. */
  params: Readonly<Record<string, ParamSpec>>;
  capabilities: ObjectCapabilities;
  /** How the renderer shades the surface. */
  shading: "smooth" | "flat";
  /**
   * Internal tessellation defaults. Phase 9 exposes per-object resolution
   * counts through SET_RESOLUTION; generators also accept the counts.
   */
  tessellation: { uSegments: number; vSegments: number };
  /** Offline explanation returned by EXPLAIN_OBJECT without AI. */
  explanation: string;
  /** Offline LaTeX equations returned by SHOW_EQUATIONS without AI. */
  equations: readonly EquationSpec[];
  /** Pure generator, in millimetres. Every registry type must render. */
  generate: (params: NumericParams) => IndexedMesh;
}

type RegistryEntry = Omit<ObjectTypeSpec, "generate">;

const GENERATORS: Readonly<Record<string, ObjectTypeSpec["generate"]>> = {
  cube: cubeMesh,
  sphere: sphereMesh,
  cylinder: cylinderMesh,
  cone: coneMesh,
  torus: torusMesh,
  mobius: mobiusMesh,
  pentagon: pentagonMesh,
  triangle: triangleMesh,
  square: squareMesh,
  rectangle: rectangleMesh,
  hexagon: hexagonMesh,
  octagon: octagonMesh,
  circle: circleMesh,
  ellipse: ellipseMesh,
  star: starMesh,
  parabola: parabolaMesh,
  hyperbola: hyperbolaMesh,
  tetrahedron: tetrahedronMesh,
  octahedron: octahedronMesh,
  icosahedron: icosahedronMesh,
  dodecahedron: dodecahedronMesh,
  prism: prismMesh,
  pyramid: pyramidMesh,
  klein: kleinMesh,
  helicoid: helicoidMesh,
};

const SPECS: Record<string, ObjectTypeSpec> = {};
for (const [key, entry] of Object.entries(
  registryData as unknown as Record<string, RegistryEntry>,
)) {
  const generate = GENERATORS[entry.type];
  if (!generate) throw new Error(`registry: no generator registered for ${entry.type}`);
  SPECS[key] = { ...entry, generate };
}

export const OBJECT_TYPES: Readonly<Record<string, ObjectTypeSpec>> = SPECS;

export function objectType(type: string): ObjectTypeSpec | undefined {
  return OBJECT_TYPES[type];
}

/**
 * Find the object type named in normalised text. Longest synonym wins so
 * "mobius band" is preferred over "mobius".
 */
export function findObjectType(text: string): ObjectTypeSpec | undefined {
  const haystack = ` ${text} `;
  let best: { spec: ObjectTypeSpec; length: number } | undefined;
  for (const spec of Object.values(OBJECT_TYPES)) {
    for (const synonym of spec.synonyms) {
      if (haystack.includes(` ${synonym} `) && (!best || synonym.length > best.length)) {
        best = { spec, length: synonym.length };
      }
    }
  }
  return best?.spec;
}

/** Default parameters in the stored unit (millimetres). */
export function defaultParams(spec: ObjectTypeSpec): ParamMap {
  const params: ParamMap = {};
  for (const [key, param] of Object.entries(spec.params)) {
    params[key] = { value: param.default, unit: "mm" };
  }
  return params;
}

/** The parameter a bare size ("create a 5 cm cube") applies to. */
export function primaryParam(spec: ObjectTypeSpec): string | undefined {
  return Object.keys(spec.params)[0];
}

/** True when diagonals exist for this object, so the panel can hide the control. */
export function hasDiagonals(spec: ObjectTypeSpec): boolean {
  return (
    spec.capabilities.faceDiagonals ||
    spec.capabilities.bodyDiagonals ||
    spec.capabilities.quadDiagonals
  );
}
