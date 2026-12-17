import { describe, expect, it } from "vitest";

import {
  GestureEngine,
  GestureInputAdapter,
  OneEuroFilter,
  PinchDetector,
  buildRecordedTraces,
  isFist,
  isOpenPalm,
  makeHand,
  palmSize,
  pinchPoint,
  pinchRatio,
  type GestureOutput,
} from "./index";

function replay(
  frames: ReturnType<typeof buildRecordedTraces>["vertex_drag"]["frames"],
  options: ConstructorParameters<typeof GestureEngine>[0] = {},
) {
  const engine = new GestureEngine({ smoothing: false, ...options });
  const outputs: GestureOutput[] = [];
  for (const frame of frames) {
    outputs.push(engine.process(frame.hands, frame.t));
  }
  return outputs;
}

describe("One Euro filter", () => {
  it("smooths small jitter at low speed but follows a fast movement", () => {
    const still = new OneEuroFilter();
    const values: number[] = [];
    for (let index = 0; index < 20; index += 1) {
      values.push(still.filter(index % 2 === 0 ? 0.001 : -0.001, index * 16));
    }
    expect(Math.abs(values.at(-1) ?? 0)).toBeLessThan(0.001);

    const fast = new OneEuroFilter();
    let filtered = 0;
    for (let index = 0; index < 8; index += 1) {
      filtered = fast.filter(index * 0.1, index * 16);
    }
    expect(filtered).toBeGreaterThan(0.4);
  });
});

describe("hand landmark signals", () => {
  it("recognises open palm, fist, relaxed hand and pinch ratio by palm size", () => {
    const open = makeHand({ pose: "open" });
    const relaxed = makeHand({ pose: "relaxed" });
    const fist = makeHand({ pose: "fist" });
    const pinch = makeHand({ pose: "pinch", pinchRatio: 0.08, anchor: "pinch" });

    expect(isOpenPalm(open)).toBe(true);
    expect(isFist(open)).toBe(false);
    expect(isOpenPalm(relaxed)).toBe(false);
    expect(isFist(relaxed)).toBe(false);
    expect(isFist(fist)).toBe(true);
    expect(isOpenPalm(fist)).toBe(false);

    // Pinch distance is independent of where the hand is and how big it is.
    const near = makeHand({ pose: "pinch", pinchRatio: 0.2, scale: 0.12, at: { x: 0.2, y: 0.3 } });
    const far = makeHand({ pose: "pinch", pinchRatio: 0.2, scale: 0.24, at: { x: 0.8, y: 0.7 } });
    expect(pinchRatio(near)).toBeCloseTo(0.2, 5);
    expect(pinchRatio(far)).toBeCloseTo(0.2, 5);
    expect(palmSize(far)).toBeCloseTo(palmSize(near) * 2, 5);
    expect(pinchPoint(pinch).x).toBeCloseTo(0.5, 6);
    expect(pinchPoint(pinch).y).toBeCloseTo(0.55, 6);
  });

  it("applies 0.25 close / 0.35 open hysteresis", () => {
    const pinch = new PinchDetector();
    expect(pinch.update(0.4)).toBe(false);
    expect(pinch.update(0.3)).toBe(false); // between thresholds: still open
    expect(pinch.update(0.24)).toBe(true); // closed below 0.25
    expect(pinch.update(0.3)).toBe(true); // stays closed until above 0.35
    expect(pinch.update(0.36)).toBe(false); // open above 0.35
    expect(pinch.update(0.26)).toBe(false); // not closed again between thresholds
  });
});

describe("GestureEngine recorded traces", () => {
  it("does not arm a relaxed, fidgeting hand; arms only after 400 ms open palm", () => {
    const trace = buildRecordedTraces().relax_and_arm;
    const outputs = replay(trace.frames);
    for (const output of outputs) {
      if (output.timestamp < 620) {
        expect(output.state).toBe("idle");
        expect(output.delta).toBeNull();
      }
    }
    const armed = outputs.find((output) => output.timestamp >= 620);
    expect(armed?.state).toBe("armed");
    expect(outputs.some((output) => output.pointer !== null)).toBe(true);
  });

  it("orbits only after an armed palm moves beyond the dead zone", () => {
    const trace = buildRecordedTraces().arm_and_orbit;
    const outputs = replay(trace.frames);
    const rotating = outputs.filter((output) => output.state === "rotate");
    const moved = rotating.filter((output) => output.delta !== null);
    expect(rotating.length).toBeGreaterThan(0);
    expect(moved.length).toBeGreaterThan(0);
    const sumX = moved.reduce((total, output) => total + (output.delta?.x ?? 0), 0);
    expect(sumX).toBeGreaterThan(0.14);
  });

  it("pinches a vertex, ignores dead-zone jitter, drags, releases and times out", () => {
    const trace = buildRecordedTraces().vertex_drag;
    const picks: string[] = [];
    const engine = new GestureEngine({
      smoothing: false,
      pinchTarget: (pointer) => {
        const near = Math.hypot(pointer.x - 0.5, pointer.y - 0.5) < 0.17;
        picks.push(near ? "vertex" : "object");
        return near ? "vertex" : "object";
      },
    });
    const outputs: GestureOutput[] = [];
    for (const frame of trace.frames) {
      outputs.push(engine.process(frame.hands, frame.t));
    }

    // Nothing before arming and pinching can emit a grab.
    expect(outputs.filter((output) => output.timestamp < 640).every((output) => output.state !== "grab-vertex")).toBe(true);

    const grabOutputs = outputs.filter(
      (output) => output.timestamp >= 640 && output.timestamp <= 1060,
    );
    expect(grabOutputs.every((output) => output.state === "grab-vertex")).toBe(true);

    // During the 200 ms jitter window the pointer moves less than the dead zone,
    // so no vertex movement is emitted — the core "no false triggers" rule.
    const jitterWindow = outputs.filter(
      (output) => output.timestamp >= 640 && output.timestamp <= 840,
    );
    expect(jitterWindow.every((output) => output.delta === null)).toBe(true);

    // The deliberate drag emits only dead-zone-gated movement.
    const moves = outputs.filter(
      (output) => output.timestamp >= 860 && output.timestamp <= 1060 && output.delta !== null,
    );
    expect(moves.length).toBeGreaterThan(0);
    const totalX = moves.reduce((total, output) => total + (output.delta?.x ?? 0), 0);
    const totalY = moves.reduce((total, output) => total + (output.delta?.y ?? 0), 0);
    expect(totalX).toBeGreaterThan(0.14);
    expect(totalY).toBeLessThan(-0.06);

    // Releasing returns to ARMED; after 300 ms with no hand it drops to IDLE.
    const released = outputs.find((output) => output.timestamp === 1080);
    expect(released?.state).toBe("armed");
    expect(released?.pinching).toBe(false);
    const grace = outputs.find((output) => output.timestamp === 1480);
    expect(grace?.state).not.toBe("idle");
    const timedOut = outputs.find((output) => output.timestamp === 1520);
    expect(timedOut?.state).toBe("idle");
  });

  it("releases immediately on fist and after 300 ms hand loss", () => {
    const fist = replay(buildRecordedTraces().fist_stop.frames);
    expect(fist.find((output) => output.timestamp === 400)?.state).toBe("armed");
    expect(fist.find((output) => output.timestamp === 420)?.state).not.toBe("idle");
    expect(fist.find((output) => output.timestamp === 440)?.state).toBe("idle");

    const lost = buildRecordedTraces().vertex_drag.frames;
    const outputs = replay(lost);
    const atLossStart = outputs.find((output) => output.timestamp === 1200);
    const beforeTimeout = outputs.find((output) => output.timestamp === 1480);
    const afterTimeout = outputs.find((output) => output.timestamp === 1520);
    expect(atLossStart?.state).not.toBe("idle");
    expect(beforeTimeout?.state).not.toBe("idle");
    expect(afterTimeout?.state).toBe("idle");
  });

  it("computes two-hand scale ratio and angle delta from the start pose", () => {
    const trace = buildRecordedTraces().two_hand;
    const outputs = replay(trace.frames);
    const entered = outputs.find((output) => output.timestamp === 440);
    expect(entered?.state).toBe("two-hand");
    expect(entered?.twoHand?.ratio).toBeCloseTo(1, 5);
    const end = outputs.find((output) => output.timestamp === 720);
    expect(end?.state).toBe("two-hand");
    expect(end?.twoHand?.ratio).toBeGreaterThan(1.8);
    expect(end?.twoHand?.angleDelta).toBeCloseTo(0.5, 4);
  });

  it("does not turn a pinch in IDLE into a grab", () => {
    const engine = new GestureEngine({ smoothing: false, pinchTarget: () => "vertex" });
    const output = engine.process([makeHand({ pose: "pinch" })], 16);
    expect(output.state).toBe("idle");
    expect(output.pinching).toBe(true);
  });
});

describe("GestureInputAdapter", () => {
  it("emits grab-start/move/end in the common InputEvent shape with one target", () => {
    const frames = buildRecordedTraces().vertex_drag.frames;
    const engine = new GestureEngine({ smoothing: false, pinchTarget: () => "vertex" });
    const adapter = new GestureInputAdapter();
    const events = [];
    for (const frame of frames) {
      const output = engine.process(frame.hands, frame.t);
      const target = output.state === "grab-vertex" ? { objectId: "cube", vertexIndex: 3 } : null;
      events.push(
        ...adapter.update(output, {
          target,
          rayFor: (pointer) => ({
            origin: [0, 0, 100],
            direction: [pointer.x - 0.5, 0.5 - pointer.y, -1],
          }),
        }),
      );
    }

    const start = events.find((event) => event.kind === "grab-start");
    expect(start).toMatchObject({
      source: "gesture",
      kind: "grab-start",
      target: { objectId: "cube", vertexIndex: 3 },
    });
    expect(start?.ray).toBeDefined();

    const moves = events.filter((event) => event.kind === "grab-move");
    expect(moves.length).toBeGreaterThan(0);
    expect(moves.every((event) => event.target?.vertexIndex === 3)).toBe(true);
    expect(moves.every((event) => event.source === "gesture")).toBe(true);
    expect(moves.every((event) => event.ray !== undefined && event.delta !== undefined)).toBe(true);

    const end = events.find((event) => event.kind === "grab-end");
    expect(end?.target).toEqual({ objectId: "cube", vertexIndex: 3 });
    expect(end?.timestamp).toBe(1080);
  });

  it("emits orbit events for camera rotation and keeps target only within its grab", () => {
    const engine = new GestureEngine({ smoothing: false });
    const adapter = new GestureInputAdapter();
    const events = [];
    for (const frame of buildRecordedTraces().arm_and_orbit.frames) {
      const output = engine.process(frame.hands, frame.t);
      events.push(...adapter.update(output, { deltaScale: 2 }));
    }
    const orbits = events.filter((event) => event.kind === "orbit");
    expect(orbits.length).toBeGreaterThan(0);
    expect(orbits.every((event) => event.source === "gesture")).toBe(true);
    expect(orbits.some((event) => (event.delta?.[0] ?? 0) > 0.01)).toBe(true);
  });
});
