// The viewport owns the live Three.js camera and canvas, but persistence and
// export live outside React components. This tiny bridge hands the current view
// to those callers without putting renderer objects in the scene store.
import type { SceneView } from "@jervis/renderer";

let current: SceneView | null = null;

export function registerViewport(view: SceneView | null): void {
  current = view;
}

export function currentViewport(): SceneView | null {
  return current;
}
