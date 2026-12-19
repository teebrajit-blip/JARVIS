// Pure diffing for the imperative viewport. A document commit commonly changes
// one object (a drag, a parameter edit), so unchanged objects must keep their
// GPU buffers. This module has no Three.js imports so the policy is testable in
// Node.
import type { SceneObject } from "@jervis/scene";

export type ObjectSyncAction = "keep" | "transform" | "rebuild";

export interface SyncEntry {
  id: string;
  object: SceneObject;
  selected: boolean;
}

export interface ObjectSync {
  id: string;
  action: ObjectSyncAction;
}

export interface SceneSyncPlan {
  updates: ObjectSync[];
  removed: string[];
  /** True when any mesh or section overlay must be rebuilt. */
  hasGeometryChange: boolean;
}

function sameNumbers(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function sameTransform(a: SceneObject["transform"], b: SceneObject["transform"]): boolean {
  return (
    sameNumbers(a.position, b.position) &&
    sameNumbers(a.rotation, b.rotation) &&
    sameNumbers(a.scale, b.scale)
  );
}

function sameJSON(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Whether two objects produce the same mesh, material and overlays. Baked mesh
 * arrays are compared by reference: any vertex edit creates a new mesh object,
 * while unchanged baked meshes retain their identity through Immer patches.
 */
export function sameGeometryInputs(a: SceneObject, b: SceneObject): boolean {
  if (a === b) return true;
  if (a.type !== b.type) return false;
  if (a.mesh !== b.mesh) return false;
  return (
    sameJSON(a.params, b.params) &&
    sameJSON(a.resolution, b.resolution) &&
    sameJSON(a.appearance, b.appearance)
  );
}

/**
 * Classify the least expensive way to bring one object view up to date.
 * Transform-only changes (dragging, rotating, scaling) avoid re-tessellation.
 */
export function objectSyncAction(
  previous: Pick<SceneObject, "type" | "params" | "resolution" | "mesh" | "appearance" | "transform" | "name">,
  next: Pick<SceneObject, "type" | "params" | "resolution" | "mesh" | "appearance" | "transform" | "name">,
  previousSelected: boolean,
  nextSelected: boolean,
): ObjectSyncAction {
  if (previousSelected !== nextSelected) return "rebuild";
  if (!sameGeometryInputs(previous as SceneObject, next as SceneObject)) return "rebuild";
  if (
    previous.name !== next.name ||
    !sameTransform(previous.transform, next.transform)
  ) {
    return "transform";
  }
  return "keep";
}

/** Plan removals, in-place transform updates and full rebuilds for one commit. */
export function planSceneSync(
  previous: readonly SyncEntry[],
  nextObjects: readonly SceneObject[],
  nextSelection: ReadonlySet<string>,
): SceneSyncPlan {
  const previousById = new Map(previous.map((entry) => [entry.id, entry]));
  const nextIds = new Set(nextObjects.map((object) => object.id));
  const updates: ObjectSync[] = [];
  let hasGeometryChange = false;

  for (const object of nextObjects) {
    const nextSelected = nextSelection.has(object.id);
    const old = previousById.get(object.id);
    const action = old
      ? objectSyncAction(old.object, object, old.selected, nextSelected)
      : "rebuild";
    updates.push({ id: object.id, action });
    if (action !== "keep") hasGeometryChange = true;
  }

  const removed: string[] = [];
  for (const entry of previous) {
    if (nextIds.has(entry.id)) continue;
    removed.push(entry.id);
    hasGeometryChange = true;
  }

  return { updates, removed, hasGeometryChange };
}
