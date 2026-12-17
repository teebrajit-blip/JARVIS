import { PerspectiveCamera, Quaternion, Vector3 } from "three";
import { describe, expect, it } from "vitest";

import {
  intersectCameraFacingPlane,
  orbitCameraAround,
  screenToNdc,
  worldDeltaToLocalDelta,
  worldToClient,
  zoomCameraAround,
} from "./gesture";

const rect = { left: 10, top: 20, width: 800, height: 600 };

function cameraAt(position: [number, number, number], target: [number, number, number]) {
  const camera = new PerspectiveCamera(45, rect.width / rect.height, 1, 5000);
  camera.position.set(...position);
  camera.lookAt(new Vector3(...target));
  camera.updateMatrixWorld(true);
  camera.updateProjectionMatrix();
  return camera;
}

describe("gesture camera math", () => {
  it("converts client coordinates to NDC and projects the centre back", () => {
    expect(screenToNdc(410, 320, rect).toArray()).toEqual([0, 0]);
    expect(screenToNdc(810, 20, rect).toArray()).toEqual([1, 1]);

    const camera = cameraAt([0, 0, 300], [0, 0, 0]);
    const centre = worldToClient(new Vector3(0, 0, 0), camera, rect);
    expect(centre?.x).toBeCloseTo(410, 1);
    expect(centre?.y).toBeCloseTo(320, 1);

    const behind = worldToClient(new Vector3(0, 0, 400), camera, rect);
    expect(behind).toBeNull();
  });

  it("intersects a pointer ray with a camera-facing plane through a point", () => {
    const camera = cameraAt([0, 0, 300], [0, 0, 0]);
    const origin = new Vector3(20, 30, 40);
    const client = worldToClient(origin, camera, rect)!;
    const hit = intersectCameraFacingPlane(client.x, client.y, rect, camera, [20, 30, 40]);
    expect(hit).not.toBeNull();
    expect(hit![0]).toBeCloseTo(20, 2);
    expect(hit![1]).toBeCloseTo(30, 2);
    expect(hit![2]).toBeCloseTo(40, 2);
  });

  it("converts world deltas into rotated and scaled local millimetres", () => {
    const rotation = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI / 2);
    const scale = new Vector3(2, 1, 0.5);
    // local (1, 0, 0) rotated 90° about Y becomes world (0, 0, -1) times scale x=2.
    const world: [number, number, number] = [0, 0, -2];
    const local = worldDeltaToLocalDelta(world, rotation, scale);
    expect(local[0]).toBeCloseTo(1, 5);
    expect(local[1]).toBeCloseTo(0, 5);
    expect(local[2]).toBeCloseTo(0, 5);
  });

  it("orbits and zooms while keeping the target and valid polar angle", () => {
    const camera = cameraAt([0, 0, 300], [0, 0, 0]);
    const target = new Vector3(0, 0, 0);
    const before = camera.position.distanceTo(target);
    orbitCameraAround(camera, target, 0.2, 10);
    expect(camera.position.distanceTo(target)).toBeCloseTo(before, 3);
    expect(camera.position.y).toBeGreaterThan(0); // clamped short of the pole
    expect(camera.position.z).toBeGreaterThan(0);

    zoomCameraAround(camera, target, 0.5);
    expect(camera.position.distanceTo(target)).toBeCloseTo(before * 0.5, 3);
  });
});
