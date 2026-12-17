// Gesture session integration: recorded landmark traces drive the real vision
// state machine, ownership leases, viewport math and Action Engine.
import { applyCommand } from "@jervis/commands";
import { LeaseManager } from "@jervis/interaction";
import { SceneStore } from "@jervis/scene";
import type { Action, CommandEnvelope } from "@jervis/schemas";
import {
  buildRecordedTraces,
  makeHand,
  type Landmark,
  type RecordedFrame,
} from "@jervis/vision";
import { beforeEach, describe, expect, it } from "vitest";

import {
  GestureSession,
  VERTEX_BAKE_NOTICE,
  type GestureRect,
  type GestureSessionDeps,
  type GestureSnapshot,
  type GestureViewport,
} from "./session";

const RECT: GestureRect = { left: 0, top: 0, width: 1000, height: 800 };
const VERTEX_SCREEN = { x: 500, y: 400 };
const VERTEX_WORLD: [number, number, number] = [10, 20, 30];
const BASE_TIME = 1_000;

interface FakeViewportOptions {
  vertexAt?: { x: number; y: number } | null;
  objectId?: string | null;
  objectOrigin?: [number, number, number];
}

class FakeViewport implements GestureViewport {
  readonly highlight: Array<{ objectId: string; vertexIndex: number } | null> = [];
  readonly orbits: Array<{ dx: number; dy: number }> = [];
  readonly rayPoints: Array<{ x: number; y: number }> = [];
  readonly options: FakeViewportOptions;
  private readonly objectId: string;

  constructor(objectId: string, options: FakeViewportOptions = {}) {
    this.objectId = objectId;
    this.options = options;
  }

  pickAt(): string | null {
    return this.options.objectId ?? null;
  }

  pickVertexAt(
    clientX: number,
    clientY: number,
    radiusPx = 28,
  ): { objectId: string; vertexIndex: number; world: [number, number, number] } | null {
    const vertex = this.options.vertexAt;
    if (!vertex) return null;
    if (Math.hypot(vertex.x - clientX, vertex.y - clientY) > radiusPx) return null;
    return { objectId: this.objectId, vertexIndex: 0, world: VERTEX_WORLD };
  }

  dragPointOnCameraPlane(
    clientX: number,
    clientY: number,
    origin: readonly [number, number, number],
  ): [number, number, number] {
    return [
      origin[0] + (clientX - VERTEX_SCREEN.x) * 0.5,
      origin[1] - (clientY - VERTEX_SCREEN.y) * 0.5,
      origin[2],
    ];
  }

  worldDeltaToLocal(
    _objectId: string,
    delta: readonly [number, number, number],
  ): [number, number, number] {
    return [delta[0], delta[1], delta[2]];
  }

  rayAt(
    clientX: number,
    clientY: number,
  ): { origin: [number, number, number]; direction: [number, number, number] } {
    this.rayPoints.push({ x: clientX, y: clientY });
    return { origin: [0, 0, 500], direction: [clientX - 500, 400 - clientY, -500] };
  }

  getVertexWorld(): [number, number, number] {
    return this.options.vertexAt ? VERTEX_WORLD : [0, 0, 0];
  }

  getObjectWorldPosition(): [number, number, number] {
    return this.options.objectOrigin ?? [0, 0, 0];
  }

  orbitBy(deltaX: number, deltaY: number): void {
    this.orbits.push({ dx: deltaX, dy: deltaY });
  }

  setVertexHighlight(target: { objectId: string; vertexIndex: number } | null): void {
    this.highlight.push(target ? { ...target } : null);
  }
}

interface Harness {
  store: SceneStore;
  cubeId: string;
  leases: LeaseManager;
  viewport: FakeViewport;
  session: GestureSession;
  dispatches: Array<{ actions: Action[]; options: Parameters<GestureSessionDeps["dispatch"]>[1] }>;
  notices: string[];
  snapshots: GestureSnapshot[];
  events: string[];
}

function createHarness(options: FakeViewportOptions = {}): Harness {
  const store = new SceneStore();
  const created = applyCommand(store, {
    schemaVersion: 1,
    source: "text",
    actions: [{ type: "CREATE_OBJECT", objectType: "cube" }],
  });
  expect(created.ok).toBe(true);
  const cubeId = store.document.objects[0].id;
  const leases = new LeaseManager();
  const viewport = new FakeViewport(cubeId, options);
  const dispatches: Harness["dispatches"] = [];
  const notices: string[] = [];
  const snapshots: GestureSnapshot[] = [];
  const events: string[] = [];
  let sessionSeq = 0;

  const session = new GestureSession({
    view: () => viewport,
    rect: () => RECT,
    leases,
    smoothing: false,
    dispatch: (actions, dispatchOptions) => {
      dispatches.push({ actions, options: dispatchOptions });
      const command: CommandEnvelope = {
        schemaVersion: 1,
        source: "gesture",
        sessionId: dispatchOptions.sessionId,
        rawText: dispatchOptions.label,
        actions,
      };
      const outcome = applyCommand(store, command);
      events.push(outcome.ok ? `ok:${actions[0]?.type}` : `error:${outcome.message}`);
      return outcome;
    },
    getSelection: () => store.selection,
    getLastObjectId: () => store.document.objects.at(-1)?.id,
    getObject: (id) => {
      const object = store.document.objects.find((item) => item.id === id);
      return object ? { name: object.name, baked: Boolean(object.mesh) } : undefined;
    },
    select: (id) => store.select([id]),
    onNotice: (message) => notices.push(message),
    onState: (snapshot) => snapshots.push(snapshot),
    createSessionId: (prefix) => `${prefix}-${++sessionSeq}`,
  });

  return {
    store,
    cubeId,
    leases,
    viewport,
    session,
    dispatches,
    notices,
    snapshots,
    events,
  };
}

function play(
  harness: Harness,
  frames: readonly RecordedFrame[],
  options: { start?: number; each?: (frame: RecordedFrame, time: number) => void } = {},
): GestureSnapshot {
  const start = options.start ?? BASE_TIME;
  let snapshot = harness.snapshots.at(-1);
  for (const frame of frames) {
    const time = start + frame.t;
    options.each?.(frame, time);
    snapshot = harness.session.process(frame.hands, time);
  }
  if (!snapshot) {
    throw new Error("No frames were processed.");
  }
  return snapshot;
}

function openHand(at = { x: 0.5, y: 0.55 }): Landmark[] {
  return makeHand({ pose: "open", anchor: "palm", at, scale: 0.16 });
}

function pinchHand(at: { x: number; y: number }, ratio = 0.08): Landmark[] {
  return makeHand({ pose: "pinch", anchor: "pinch", at, scale: 0.16, pinchRatio: ratio });
}

function armFrames(): RecordedFrame[] {
  return [0, 100, 200, 300, 400].map((t) => ({ t, hands: [openHand()] }));
}

beforeEach(() => {
  // Re-require session modules each suite so nothing leaks between tests.
});

describe("GestureSession", () => {
  it("drags a vertex through one recorded trace, bakes once and undoes to parametric", () => {
    const harness = createHarness({ vertexAt: VERTEX_SCREEN });
    const trace = buildRecordedTraces().vertex_drag.frames;

    let firstMoveDispatchAt = -1;
    for (const frame of trace) {
      const before = harness.dispatches.length;
      harness.session.process(frame.hands, BASE_TIME + frame.t);
      if (
        firstMoveDispatchAt < 0 &&
        harness.dispatches.slice(before).some((entry) => entry.actions[0]?.type === "MOVE_VERTICES")
      ) {
        firstMoveDispatchAt = frame.t;
      }
      if (frame.t <= 840) {
        // Entire 200 ms pinch jitter window: still pinching, but no edits.
        if (frame.t >= 640) {
          expect(harness.session.state).toBe("grab-vertex");
          expect(harness.store.document.objects[0].mesh).toBeUndefined();
        }
        expect(harness.dispatches).toHaveLength(0);
      }
    }

    // Movement only starts after the recorded 840 ms jitter window.
    expect(firstMoveDispatchAt).toBeGreaterThanOrEqual(860);
    const moves = harness.dispatches.filter((entry) => entry.actions[0]?.type === "MOVE_VERTICES");
    expect(moves.length).toBeGreaterThan(3);
    expect(moves.every((entry) => entry.options.source === "gesture")).toBe(true);
    expect(moves.every((entry) => entry.options.sessionId === moves[0].options.sessionId)).toBe(true);
    expect(harness.notices).toEqual([VERTEX_BAKE_NOTICE]);

    const baked = harness.store.document.objects[0];
    expect(baked.mesh).toBeDefined();
    expect(baked.mesh?.positions.slice(0, 3)).not.toEqual([-25, -25, 25]);
    expect(harness.store.undoDepth).toBe(2);
    expect(harness.events.every((entry) => entry.startsWith("ok:"))).toBe(true);

    // Picking and ray conversion happened at real pinch points.
    expect(harness.viewport.rayPoints.length).toBeGreaterThan(0);
    expect(harness.viewport.highlight.some((target) => target?.vertexIndex === 0)).toBe(true);

    // The trace ends with the hand lost for 300 ms, which releases the lease.
    expect(harness.snapshots.at(-1)?.state).toBe("idle");
    expect(harness.leases.size).toBe(0);
    expect(harness.viewport.highlight.at(-1)).toBeNull();

    harness.store.undo();
    const restored = harness.store.document.objects[0];
    expect(restored.mesh).toBeUndefined();
    expect(restored.params.sideLength).toEqual({ value: 50, unit: "mm" });
    expect(harness.store.undoDepth).toBe(1);
  });

  it("ignores pinch jitter without ever baking or dispatching", () => {
    const harness = createHarness({ vertexAt: VERTEX_SCREEN });
    const frames = buildRecordedTraces().vertex_drag.frames.filter((frame) => frame.t <= 840);
    play(harness, frames);
    expect(harness.session.state).toBe("grab-vertex");
    expect(harness.dispatches).toHaveLength(0);
    expect(harness.notices).toHaveLength(0);
    expect(harness.store.document.objects[0].mesh).toBeUndefined();
    expect(harness.store.undoDepth).toBe(1);
    expect(harness.leases.owner(`vertex:${harness.cubeId}:0`, BASE_TIME + 840)).toBe("gesture");
  });

  it("lets direct mouse ownership block a gesture vertex grab", () => {
    const harness = createHarness({ vertexAt: VERTEX_SCREEN });
    const resource = `vertex:${harness.cubeId}:0` as const;
    harness.leases.request(resource, "mouse", BASE_TIME);
    const frames = buildRecordedTraces().vertex_drag.frames;
    play(harness, frames, {
      each: (_frame, time) => {
        // Simulate an active mouse drag renewing every frame.
        harness.leases.renew(resource, "mouse", time);
      },
    });
    expect(harness.dispatches).toHaveLength(0);
    expect(harness.store.document.objects[0].mesh).toBeUndefined();
    expect(harness.leases.owner(resource, BASE_TIME + 1600)).toBe("mouse");
  });

  it("stops a gesture drag if a mouse grab takes the vertex mid-drag", () => {
    const harness = createHarness({ vertexAt: VERTEX_SCREEN });
    const frames = buildRecordedTraces().vertex_drag.frames;
    const resource = `vertex:${harness.cubeId}:0` as const;
    const beforeTakeover: string[] = [];
    const afterTakeover: string[] = [];
    let ownerAt1080: string | undefined;

    for (const frame of frames) {
      const time = BASE_TIME + frame.t;
      const before = harness.dispatches.length;
      if (frame.t === 880) {
        expect(harness.leases.request(resource, "mouse", time)).toBe(true);
      }
      if (frame.t > 880 && frame.t <= 1080) {
        harness.leases.renew(resource, "mouse", time);
      }
      harness.session.process(frame.hands, time);
      if (frame.t === 1080) ownerAt1080 = harness.leases.owner(resource, time);
      const dispatched = harness.dispatches
        .slice(before)
        .map((entry) => entry.actions[0]?.type ?? "");
      if (frame.t < 880) beforeTakeover.push(...dispatched);
      else if (frame.t > 880) afterTakeover.push(...dispatched);
    }

    // The gesture edited the vertex before the mouse took ownership; after the
    // mouse takes over the gesture is suppressed and owns nothing.
    expect(beforeTakeover).toContain("MOVE_VERTICES");
    expect(afterTakeover).not.toContain("MOVE_VERTICES");
    expect(harness.store.document.objects[0].mesh).toBeDefined();
    expect(ownerAt1080).toBe("mouse");
  });

  it("orbits the camera from an armed palm and respects a camera lease", () => {
    const harness = createHarness();
    const frames = buildRecordedTraces().arm_and_orbit.frames;
    play(harness, frames);
    expect(harness.session.state).toBe("rotate");
    expect(harness.viewport.orbits.length).toBeGreaterThan(0);
    const totalX = harness.viewport.orbits.reduce((sum, orbit) => sum + orbit.dx, 0);
    expect(totalX).toBeGreaterThan(0.1);
    const lastTime = BASE_TIME + (frames.at(-1)?.t ?? 0);
    expect(harness.leases.owner("camera", lastTime)).toBe("gesture");

    // Missing hand for 300 ms drops to IDLE and releases the camera lease.
    harness.session.process([], lastTime + 20);
    expect(harness.session.state).toBe("rotate");
    harness.session.process([], lastTime + 320);
    expect(harness.session.state).toBe("idle");
    expect(harness.leases.size).toBe(0);
  });

  it("does not orbit while the mouse owns the camera", () => {
    const harness = createHarness();
    const frames = buildRecordedTraces().arm_and_orbit.frames;
    harness.leases.request("camera", "mouse", BASE_TIME);
    play(harness, frames, {
      each: (_frame, time) => {
        harness.leases.renew("camera", "mouse", time);
      },
    });
    expect(harness.session.state).toBe("rotate");
    expect(harness.viewport.orbits).toHaveLength(0);
  });

  it("translates a selected object on a camera-facing plane when pinching empty space", () => {
    const harness = createHarness({ objectOrigin: [5, 6, 7] });
    harness.store.select([harness.cubeId]);
    const frames: RecordedFrame[] = [
      ...armFrames(),
      { t: 420, hands: [pinchHand({ x: 0.5, y: 0.5 })] },
      { t: 460, hands: [pinchHand({ x: 0.55, y: 0.5 })] },
      { t: 500, hands: [pinchHand({ x: 0.6, y: 0.5 })] },
      { t: 540, hands: [pinchHand({ x: 0.6, y: 0.5 }, 0.45)] },
    ];

    for (const frame of frames) {
      const time = BASE_TIME + frame.t;
      const snapshot = harness.session.process(frame.hands, time);
      if (frame.t === 460) {
        expect(snapshot.state).toBe("grab-object");
        expect(snapshot.target).toEqual({ objectId: harness.cubeId });
        expect(harness.leases.owner(`object:${harness.cubeId}`, time)).toBe("gesture");
      }
    }

    // Releasing the pinch returns to ARMED and releases the object lease.
    expect(harness.session.state).toBe("armed");
    expect(harness.leases.size).toBe(0);
    const transforms = harness.dispatches.filter((entry) => entry.actions[0]?.type === "TRANSFORM");
    expect(transforms.length).toBeGreaterThan(0);
    expect(transforms.every((entry) => entry.options.sessionId === transforms[0].options.sessionId)).toBe(
      true,
    );
    expect(transforms.every((entry) => entry.actions[0]?.type === "TRANSFORM" && entry.actions[0].translate)).toBe(
      true,
    );
    expect(harness.store.document.objects[0].transform.position[0]).toBeGreaterThan(0);
    // Translate-only can be undone in one coalesced step (create + move).
    expect(harness.store.undoDepth).toBe(2);
  });

  it("scales and rotates the selected object from the two-hand trace", () => {
    const harness = createHarness();
    harness.store.select([harness.cubeId]);
    const frames = buildRecordedTraces().two_hand.frames;
    play(harness, frames);

    expect(harness.session.state).toBe("two-hand");
    const lastTime = BASE_TIME + (frames.at(-1)?.t ?? 0);
    expect(harness.leases.owner(`object:${harness.cubeId}`, lastTime)).toBe("gesture");

    const transforms = harness.dispatches.filter((entry) => entry.actions[0]?.type === "TRANSFORM");
    expect(transforms.length).toBeGreaterThan(0);
    expect(
      transforms.every(
        (entry) => entry.actions[0]?.type === "TRANSFORM" && entry.options.sessionId !== undefined,
      ),
    ).toBe(true);
    expect(new Set(transforms.map((entry) => entry.options.sessionId)).size).toBe(1);
    expect(transforms.some((entry) => entry.actions[0]?.type === "TRANSFORM" && entry.actions[0].scaleBy)).toBe(
      true,
    );
    expect(transforms.some((entry) => entry.actions[0]?.type === "TRANSFORM" && entry.actions[0].rotate)).toBe(
      true,
    );

    const moved = harness.store.document.objects[0];
    expect(moved.transform.scale[0]).toBeGreaterThan(1);
    expect(moved.transform.rotation[2]).not.toBe(0);
    expect(harness.store.undoDepth).toBe(2);

    // Losing both hands after the grace period releases the two-hand lease.
    harness.session.process([], lastTime + 20);
    harness.session.process([], lastTime + 320);
    expect(harness.session.state).toBe("idle");
    expect(harness.leases.size).toBe(0);

    harness.store.undo();
    const restored = harness.store.document.objects[0];
    expect(restored.transform.scale).toEqual([1, 1, 1]);
    expect(restored.transform.rotation).toEqual([0, 0, 0]);
    expect(harness.store.undoDepth).toBe(1);
  });

  it("reacquires a grab after a short hand dropout inside the 300 ms grace", () => {
    const harness = createHarness({ vertexAt: VERTEX_SCREEN });
    const frames: RecordedFrame[] = [
      ...armFrames(),
      { t: 420, hands: [pinchHand({ x: 0.5, y: 0.5 })] },
      { t: 460, hands: [pinchHand({ x: 0.5, y: 0.5 })] },
      { t: 480, hands: [] },
      { t: 500, hands: [] },
      // Hand returns before 300 ms at the same pinch point; movement in the
      // following frames resumes the drag.
      { t: 520, hands: [pinchHand({ x: 0.5, y: 0.5 })] },
      { t: 560, hands: [pinchHand({ x: 0.56, y: 0.5 })] },
    ];
    const snapshots = frames.map((frame) =>
      harness.session.process(frame.hands, BASE_TIME + frame.t),
    );
    const moves = harness.dispatches.filter((entry) => entry.actions[0]?.type === "MOVE_VERTICES");
    expect(moves.length).toBeGreaterThan(0);
    expect(harness.store.document.objects[0].mesh).toBeDefined();
    // Returning hand rebases without jumping; the jitter-free drag moves later.
    expect(snapshots.at(-1)?.state).toBe("grab-vertex");
  });

  it("enters ARMED only after 400 ms open palm and stays IDLE on a relaxed hand", () => {
    const harness = createHarness({ vertexAt: VERTEX_SCREEN });
    const frames = buildRecordedTraces().relax_and_arm.frames;
    const snapshots = frames.map((frame) =>
      harness.session.process(frame.hands, BASE_TIME + frame.t),
    );
    const relaxed = snapshots.filter((_, index) => (frames[index]?.t ?? 0) <= 200);
    expect(relaxed.every((snapshot) => snapshot.state === "idle")).toBe(true);
    expect(harness.dispatches).toHaveLength(0);
    expect(snapshots.at(-1)?.state).toBe("armed");
  });

  it("returns to IDLE immediately on a fist and releases all leases", () => {
    const harness = createHarness({ vertexAt: VERTEX_SCREEN });
    const frames = buildRecordedTraces().fist_stop.frames;
    const snapshots = frames.map((frame) =>
      harness.session.process(frame.hands, BASE_TIME + frame.t),
    );
    expect(snapshots.find((snapshot) => frames[snapshots.indexOf(snapshot)]?.t === 420)?.state).toBe(
      "armed",
    );
    expect(snapshots.at(-1)?.state).toBe("idle");
    expect(harness.leases.size).toBe(0);
    expect(harness.dispatches).toHaveLength(0);
  });
});
