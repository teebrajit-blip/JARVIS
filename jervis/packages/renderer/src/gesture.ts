// Camera and vertex math shared by pointer/gesture manipulation. Pure
// Three.js math only: no DOM, no scene store, so it is unit-testable in Node.
import {
  Plane,
  Quaternion,
  Raycaster,
  Spherical,
  Vector2,
  Vector3,
  type Camera,
} from "three";

export interface ScreenRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface ScreenPoint {
  x: number;
  y: number;
}

export interface VertexPick {
  objectId: string;
  vertexIndex: number;
  world: [number, number, number];
  screenX: number;
  screenY: number;
  distance: number;
}

/** Convert client-space pointer coordinates to normalised device coordinates. */
export function screenToNdc(clientX: number, clientY: number, rect: ScreenRect): Vector2 {
  return new Vector2(
    ((clientX - rect.left) / rect.width) * 2 - 1,
    -((clientY - rect.top) / rect.height) * 2 + 1,
  );
}

/** Project a world-space point to client-space pixels, or null if behind the camera. */
export function worldToClient(
  world: Vector3,
  camera: Camera,
  rect: ScreenRect,
): ScreenPoint | null {
  const direction = camera.getWorldDirection(new Vector3());
  const toPoint = world.clone().sub(camera.position);
  const near = (camera as Camera & { near?: number }).near ?? 0.01;
  if (toPoint.dot(direction) <= near) return null;

  const projected = world.clone().project(camera);
  if (projected.z < -1 || projected.z > 1) return null;
  return {
    x: rect.left + (projected.x * 0.5 + 0.5) * rect.width,
    y: rect.top + (-projected.y * 0.5 + 0.5) * rect.height,
  };
}

/**
 * Intersect the camera ray through a client-space point with a plane facing
 * the camera at `origin`. This is how a hand drag gets depth without guessing
 * from a single webcam frame.
 */
export function intersectCameraFacingPlane(
  clientX: number,
  clientY: number,
  rect: ScreenRect,
  camera: Camera,
  origin: readonly [number, number, number],
): [number, number, number] | null {
  const raycaster = new Raycaster();
  raycaster.setFromCamera(screenToNdc(clientX, clientY, rect), camera);
  const normal = camera.getWorldDirection(new Vector3());
  const plane = new Plane().setFromNormalAndCoplanarPoint(
    normal,
    new Vector3(origin[0], origin[1], origin[2]),
  );
  const point = new Vector3();
  if (!raycaster.ray.intersectPlane(plane, point)) return null;
  return [point.x, point.y, point.z];
}

/** Convert a world-space offset into the object's local millimetre space. */
export function worldDeltaToLocalDelta(
  delta: readonly [number, number, number],
  rotation: Quaternion,
  scale: Vector3,
): [number, number, number] {
  const local = new Vector3(delta[0], delta[1], delta[2]);
  local.applyQuaternion(rotation.clone().invert());
  local.set(
    local.x / (Math.abs(scale.x) < 1e-9 ? 1 : scale.x),
    local.y / (Math.abs(scale.y) < 1e-9 ? 1 : scale.y),
    local.z / (Math.abs(scale.z) < 1e-9 ? 1 : scale.z),
  );
  return [local.x, local.y, local.z];
}

/**
 * Orbit the camera around a target by screen-normalised hand motion. Positive
 * dx moves the view to the right, positive dy moves it down.
 */
export function orbitCameraAround(
  camera: Camera,
  target: Vector3,
  deltaX: number,
  deltaY: number,
  radiansPerUnit = Math.PI * 1.5,
): void {
  const offset = camera.position.clone().sub(target);
  const spherical = new Spherical().setFromVector3(offset);
  spherical.theta -= deltaX * radiansPerUnit;
  spherical.phi = Math.min(
    Math.PI - 0.05,
    Math.max(0.05, spherical.phi - deltaY * radiansPerUnit),
  );
  offset.setFromSpherical(spherical);
  camera.position.copy(target).add(offset);
  camera.lookAt(target);
  camera.updateMatrixWorld();
}

/** Dolly the camera towards or away from its target. */
export function zoomCameraAround(
  camera: Camera,
  target: Vector3,
  factor: number,
  minDistance = 10,
  maxDistance = 8000,
): void {
  if (!Number.isFinite(factor) || factor <= 0) return;
  const offset = camera.position.clone().sub(target);
  const distance = Math.min(maxDistance, Math.max(minDistance, offset.length() * factor));
  offset.setLength(distance);
  camera.position.copy(target).add(offset);
  camera.lookAt(target);
  camera.updateMatrixWorld();
}
