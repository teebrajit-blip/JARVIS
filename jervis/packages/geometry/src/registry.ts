// The object registry: the single place that defines which object types exist,
// their stored parameters and their capabilities.
//
// Phase 2 stores parametric definitions only. Phase 3 adds `generate(params)`
// and tessellation parameters (`uSegments`, ...) to this same registry, so the
// grammar, the properties panel and the Gemini prompt keep one source of truth.
import type { ParamMap } from "@jervis/schemas";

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

export interface ObjectTypeSpec {
  type: string;
  label: string;
  dimension: 2 | 3;
  /** Words the local grammar and the AI prompt may use for this type. */
  synonyms: readonly string[];
  /** Stored parameters, always in millimetres. */
  params: Readonly<Record<string, ParamSpec>>;
  capabilities: ObjectCapabilities;
}

const NO_DIAGONALS: ObjectCapabilities = {
  faceDiagonals: false,
  bodyDiagonals: false,
  quadDiagonals: false,
  orientable: true,
};

function length(min: number, max: number, value: number, keywords: readonly string[]): ParamSpec {
  return { min, max, default: value, keywords };
}

export const OBJECT_TYPES: Readonly<Record<string, ObjectTypeSpec>> = {
  cube: {
    type: "cube",
    label: "Cube",
    dimension: 3,
    synonyms: ["cube", "box", "square box"],
    params: {
      sideLength: length(1, 10_000, 50, ["side length", "side", "edge length", "edge"]),
    },
    capabilities: { ...NO_DIAGONALS, faceDiagonals: true, bodyDiagonals: true },
  },
  sphere: {
    type: "sphere",
    label: "Sphere",
    dimension: 3,
    synonyms: ["sphere", "ball", "globe"],
    params: {
      radius: length(1, 5_000, 30, ["radius"]),
    },
    capabilities: { ...NO_DIAGONALS },
  },
  cylinder: {
    type: "cylinder",
    label: "Cylinder",
    dimension: 3,
    synonyms: ["cylinder"],
    params: {
      radius: length(1, 5_000, 25, ["radius"]),
      height: length(1, 10_000, 60, ["height", "tall"]),
    },
    capabilities: { ...NO_DIAGONALS },
  },
  cone: {
    type: "cone",
    label: "Cone",
    dimension: 3,
    synonyms: ["cone"],
    params: {
      radius: length(1, 5_000, 25, ["radius"]),
      height: length(1, 10_000, 60, ["height", "tall"]),
    },
    capabilities: { ...NO_DIAGONALS },
  },
  torus: {
    type: "torus",
    label: "Torus",
    dimension: 3,
    synonyms: ["torus", "donut", "doughnut", "ring"],
    params: {
      radius: length(5, 5_000, 40, ["radius"]),
      tubeRadius: length(1, 2_500, 12, ["tube radius", "tube", "thickness"]),
    },
    capabilities: { ...NO_DIAGONALS, quadDiagonals: true },
  },
  mobius: {
    type: "mobius",
    label: "Möbius band",
    dimension: 3,
    synonyms: ["mobius band", "mobius strip", "mobius", "moebius"],
    params: {
      width: length(1, 5_000, 40, ["width", "wide"]),
      radius: length(1, 5_000, 20, ["radius"]),
    },
    capabilities: { ...NO_DIAGONALS, quadDiagonals: true, orientable: false },
  },
  pentagon: {
    type: "pentagon",
    label: "Pentagon",
    dimension: 2,
    synonyms: ["pentagon"],
    params: {
      sideLength: length(1, 10_000, 40, ["side length", "side", "edge length", "edge"]),
    },
    capabilities: { ...NO_DIAGONALS, faceDiagonals: true },
  },
};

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
