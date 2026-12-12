import type {
  Appearance,
  ParamMap,
  SceneDocument,
  SceneObject,
  Transform,
} from "@jervis/schemas";

export type { Appearance, ParamMap, SceneDocument, SceneObject, Transform };

/** Defaults every new object starts from. Commands may patch them. */
export const DEFAULT_APPEARANCE: Appearance = {
  opacity: 1,
  wireframe: false,
  showVertices: false,
  showEdges: true,
  showDiagonals: false,
};

export const IDENTITY_TRANSFORM: Transform = {
  position: [0, 0, 0],
  rotation: [0, 0, 0],
  scale: [1, 1, 1],
};

const globalCrypto = globalThis as {
  crypto?: { randomUUID?: () => string };
};

/** Stable ids for documents, objects and history entries. */
export function createId(prefix: string): string {
  const uuid = globalCrypto.crypto?.randomUUID?.();
  if (uuid) return `${prefix}-${uuid}`;
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function nowIso(): string {
  return new Date().toISOString();
}

export interface CreateDocumentOptions {
  id?: string;
  name?: string;
  /** Injectable for deterministic tests. */
  now?: string;
}

export function createSceneDocument(options: CreateDocumentOptions = {}): SceneDocument {
  const now = options.now ?? nowIso();
  return {
    schemaVersion: 1,
    id: options.id ?? createId("scene"),
    name: options.name ?? "Untitled scene",
    unit: "mm",
    objects: [],
    createdAt: now,
    updatedAt: now,
  };
}

/** Identity helpers shared by the store and the action engine. */
export function objectById(document: SceneDocument, id: string): SceneObject | undefined {
  return document.objects.find((object) => object.id === id);
}

export function lastObject(document: SceneDocument): SceneObject | undefined {
  return document.objects.at(-1);
}

export function paramValue(params: ParamMap, key: string): number | undefined {
  return params[key]?.value;
}
