import { describe, expect, it } from "vitest";

import {
  LeaseManager,
  clampScaleFactor,
  inputEvent,
  isClick,
  pointerDelta,
  rotationFromDrag,
  type PointerSample,
} from "./index";

const at = (x: number, y: number, time = 0): PointerSample => ({ x, y, time });

describe("LeaseManager", () => {
  it("grants one owner per resource", () => {
    const leases = new LeaseManager();
    expect(leases.request("object:cube", "mouse", 0)).toBe(true);
    expect(leases.request("object:cube", "gesture", 10)).toBe(false);
    expect(leases.owner("object:cube", 10)).toBe("mouse");
  });

  it("lets direct manipulation take a gesture lease but not the reverse", () => {
    const leases = new LeaseManager();
    expect(leases.request("camera", "gesture", 0)).toBe(true);
    expect(leases.request("camera", "mouse", 10)).toBe(true);
    expect(leases.owner("camera", 10)).toBe("mouse");
    expect(leases.request("camera", "gesture", 20)).toBe(false);
  });

  it("never lets equal priorities steal from each other", () => {
    const leases = new LeaseManager();
    expect(leases.request("camera", "mouse", 0)).toBe(true);
    expect(leases.request("camera", "touch", 5)).toBe(false);
    expect(leases.owner("camera", 5)).toBe("mouse");
  });

  it("renews only for the same owner", () => {
    const leases = new LeaseManager();
    expect(leases.request("vertex:0", "mouse", 0)).toBe(true);
    expect(leases.renew("vertex:0", "mouse", 100)).toBe(true);
    expect(leases.renew("vertex:0", "gesture", 100)).toBe(false);
    expect(leases.release("vertex:0", "gesture")).toBe(false);
    expect(leases.release("vertex:0", "mouse")).toBe(true);
    expect(leases.owner("vertex:0", 100)).toBeUndefined();
  });

  it("expires a silent lease after the timeout", () => {
    const leases = new LeaseManager({ timeoutMs: 300 });
    expect(leases.request("object:cube", "gesture", 0)).toBe(true);
    expect(leases.owner("object:cube", 299)).toBe("gesture");
    expect(leases.owner("object:cube", 301)).toBeUndefined();
    expect(leases.request("object:cube", "mouse", 302)).toBe(true);
  });

  it("releases every resource owned by a source", () => {
    const leases = new LeaseManager();
    leases.request("camera", "gesture", 0);
    leases.request("object:cube", "gesture", 0);
    leases.request("object:sphere", "mouse", 0);
    leases.releaseAll("gesture");
    expect(leases.size).toBe(1);
    expect(leases.owner("object:sphere", 0)).toBe("mouse");
  });
});

describe("pointer helpers", () => {
  it("measures movement and distinguishes clicks from drags", () => {
    const start = at(100, 100);
    expect(pointerDelta(start, at(103, 104))).toEqual({ dx: 3, dy: 4, distance: 5 });
    expect(isClick(start, at(102, 102))).toBe(true);
    expect(isClick(start, at(130, 100))).toBe(false);
  });

  it("maps a drag to yaw and pitch degrees", () => {
    expect(rotationFromDrag(100, 40)).toEqual([18, 45, 0]);
    expect(rotationFromDrag(-20, 0, 0.5)).toEqual([0, -10, 0]);
  });

  it("clamps scale factors and builds the common event shape", () => {
    expect(clampScaleFactor(0)).toBe(0.01);
    expect(clampScaleFactor(Number.NaN)).toBe(1);
    expect(inputEvent("touch", "grab-start", 42, { target: { objectId: "obj-1" } })).toEqual({
      source: "touch",
      kind: "grab-start",
      timestamp: 42,
      target: { objectId: "obj-1" },
    });
  });
});
