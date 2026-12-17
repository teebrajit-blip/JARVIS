// Gesture controller lifecycle tests: camera access is gated by explicit
// enablement and visibility, frames travel one way to the vision worker and
// recorded traces can be replayed without a camera or model.
import type { HandLandmarks, RecordedTrace } from "@jervis/vision";
import { buildRecordedTraces } from "@jervis/vision";
import { describe, expect, it } from "vitest";

import {
  GestureController,
  idleRuntimeState,
  type CameraStreamLike,
  type GestureControllerDeps,
  type GestureMode,
  type GestureRuntimeState,
  type VideoLike,
  type VisionWorkerLike,
} from "./controller";
import type { VisionOutbound } from "./protocol";
import type { GestureSession, GestureSnapshot } from "./session";

class FakeTrack {
  stopCalls = 0;
  readyState = "live";
  stop(): void {
    this.stopCalls += 1;
    this.readyState = "ended";
  }
}

class FakeStream implements CameraStreamLike {
  readonly track = new FakeTrack();
  getTracks(): FakeTrack[] {
    return [this.track];
  }
}

class FakeVideo implements VideoLike {
  srcObject: CameraStreamLike | null = null;
  videoWidth = 640;
  videoHeight = 480;
  readyState = 4;
  muted = false;
  playsInline = false;
  playCalls = 0;
  pauseCalls = 0;
  removeCalls = 0;
  async play(): Promise<void> {
    this.playCalls += 1;
  }
  pause(): void {
    this.pauseCalls += 1;
  }
  remove(): void {
    this.removeCalls += 1;
  }
}

class FakeWorker implements VisionWorkerLike {
  onmessage: ((event: { data: VisionOutbound }) => void) | null = null;
  onerror: ((event: { message?: string }) => void) | null = null;
  posted: Array<{ message: unknown; transfer?: Transferable[] }> = [];
  terminated = false;

  postMessage(message: unknown, transfer?: Transferable[]): void {
    this.posted.push({ message, transfer });
  }

  terminate(): void {
    this.terminated = true;
  }

  emit(message: VisionOutbound): void {
    this.onmessage?.({ data: message });
  }
}

class FakeBitmap {
  closed = 0;
  close(): void {
    this.closed += 1;
  }
}

class FakeSession {
  readonly smoothing: boolean;
  readonly processed: Array<{ hands: readonly HandLandmarks[]; timestamp: number }> = [];
  resets = 0;

  constructor(smoothing: boolean) {
    this.smoothing = smoothing;
  }

  process(hands: readonly HandLandmarks[], timestamp: number): GestureSnapshot {
    this.processed.push({ hands, timestamp });
    return {
      state: "idle",
      handCount: hands.length,
      pointer: null,
      pinching: false,
      pinchRatio: null,
      openPalm: false,
      fist: false,
      target: null,
    };
  }

  reset(): void {
    this.resets += 1;
  }
}

class FakeScheduler {
  time = 0;
  private readonly tasks = new Map<number, { at: number; callback: () => void }>();
  private nextId = 1;

  schedule = (callback: () => void, ms: number): number => {
    const id = this.nextId++;
    this.tasks.set(id, { at: this.time + ms, callback });
    return id;
  };

  cancel = (handle: unknown): void => {
    this.tasks.delete(handle as number);
  };

  get size(): number {
    return this.tasks.size;
  }

  runNext(): boolean {
    let chosenId: number | null = null;
    let chosenAt = Infinity;
    for (const [id, task] of this.tasks) {
      if (task.at < chosenAt) {
        chosenAt = task.at;
        chosenId = id;
      }
    }
    if (chosenId === null) return false;
    const task = this.tasks.get(chosenId);
    this.tasks.delete(chosenId);
    if (!task) return false;
    this.time = task.at;
    task.callback();
    return true;
  }

  runAll(): void {
    let guard = 0;
    while (this.runNext()) {
      guard += 1;
      if (guard > 2_000) throw new Error("Scheduler did not settle.");
    }
  }
}

class FakeRaf {
  private readonly callbacks = new Map<number, () => void>();
  private nextId = 1;
  cancelled = 0;

  request = (callback: () => void): number => {
    const id = this.nextId++;
    this.callbacks.set(id, callback);
    return id;
  };

  cancel = (id: number): void => {
    this.cancelled += 1;
    this.callbacks.delete(id);
  };

  get size(): number {
    return this.callbacks.size;
  }

  flush(): void {
    const entries = [...this.callbacks.entries()];
    this.callbacks.clear();
    for (const [, callback] of entries) callback();
  }
}

async function settle(): Promise<void> {
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
}

interface HarnessOptions {
  requestCamera?: () => Promise<CameraStreamLike>;
  prepareTrace?: (trace: RecordedTrace, name: string) => RecordedTrace;
}

interface Harness {
  controller: GestureController;
  deps: GestureControllerDeps;
  streams: FakeStream[];
  videos: FakeVideo[];
  workers: FakeWorker[];
  bitmaps: FakeBitmap[];
  cameraSessions: FakeSession[];
  simulationSessions: FakeSession[];
  requestCameraCalls: number;
  captureCalls: number;
  schedules: FakeScheduler;
  raf: FakeRaf;
  states: GestureRuntimeState[];
  snapshots: Array<GestureSnapshot | null>;
  errors: string[];
  prepared: Array<{ trace: RecordedTrace; name: string }>;
  clock: { now: number };
  setVisible: (visible: boolean) => void;
  triggerVisibility: () => void;
  isVisible: () => boolean;
  lastState: () => GestureRuntimeState;
}

function createHarness(options: HarnessOptions = {}): Harness {
  const streams: FakeStream[] = [];
  const videos: FakeVideo[] = [];
  const workers: FakeWorker[] = [];
  const bitmaps: FakeBitmap[] = [];
  const cameraSessions: FakeSession[] = [];
  const simulationSessions: FakeSession[] = [];
  const schedules = new FakeScheduler();
  const raf = new FakeRaf();
  const states: GestureRuntimeState[] = [];
  const snapshots: Array<GestureSnapshot | null> = [];
  const errors: string[] = [];
  const prepared: Array<{ trace: RecordedTrace; name: string }> = [];
  const clock = { now: 5_000 };

  let visible = true;
  let visibilityCallback: (() => void) | null = null;
  let requestCameraCalls = 0;
  let captureCalls = 0;

  const harness: Harness = {
    controller: null as unknown as GestureController,
    deps: null as unknown as GestureControllerDeps,
    streams,
    videos,
    workers,
    bitmaps,
    cameraSessions,
    simulationSessions,
    requestCameraCalls: 0,
    captureCalls: 0,
    schedules,
    raf,
    states,
    snapshots,
    errors,
    prepared,
    clock,
    setVisible: (next) => {
      visible = next;
    },
    triggerVisibility: () => {
      visibilityCallback?.();
    },
    isVisible: () => visible,
    lastState: () => states.at(-1) ?? harness.controller.state,
  };

  let sessionsCreated = 0;
  const deps: GestureControllerDeps = {
    createSession: (smoothing) => {
      const session = new FakeSession(smoothing);
      if (sessionsCreated === 0) cameraSessions.push(session);
      else simulationSessions.push(session);
      sessionsCreated += 1;
      return session as unknown as GestureSession;
    },
    requestCamera: () => {
      requestCameraCalls += 1;
      harness.requestCameraCalls = requestCameraCalls;
      if (options.requestCamera) return options.requestCamera();
      const stream = new FakeStream();
      streams.push(stream);
      return Promise.resolve(stream);
    },
    createVideo: () => {
      const video = new FakeVideo();
      videos.push(video);
      return video;
    },
    createWorker: () => {
      const worker = new FakeWorker();
      workers.push(worker);
      return worker;
    },
    captureFrame: () => {
      captureCalls += 1;
      harness.captureCalls = captureCalls;
      const bitmap = new FakeBitmap();
      bitmaps.push(bitmap);
      return Promise.resolve(bitmap as unknown as ImageBitmap);
    },
    now: () => clock.now,
    requestAnimationFrame: raf.request,
    cancelAnimationFrame: raf.cancel,
    isVisible: () => visible,
    listenVisibility: (callback) => {
      visibilityCallback = callback;
      return () => {
        if (visibilityCallback === callback) visibilityCallback = null;
      };
    },
    schedule: schedules.schedule,
    cancelSchedule: schedules.cancel,
    modelUrl: "/mediapipe/hand_landmarker.task",
    wasmBase: "/mediapipe/wasm",
    prepareTrace: (trace, name) => {
      prepared.push({ trace, name });
      return options.prepareTrace ? options.prepareTrace(trace, name) : trace;
    },
    onState: (state) => {
      states.push({
        ...state,
        simulation: { ...state.simulation },
      });
    },
    onSnapshot: (snapshot) => {
      snapshots.push(snapshot);
    },
    onError: (message) => {
      errors.push(message);
    },
  };

  harness.deps = deps;
  harness.controller = new GestureController(deps);
  return harness;
}

describe("GestureController camera lifecycle", () => {
  it("starts idle and never asks for the camera unless enabled", () => {
    const harness = createHarness();
    expect(harness.controller.state).toEqual(idleRuntimeState());
    expect(harness.requestCameraCalls).toBe(0);
    expect(harness.workers).toHaveLength(0);

    harness.setVisible(false);
    harness.triggerVisibility();
    harness.controller.disable();
    expect(harness.requestCameraCalls).toBe(0);
    expect(harness.controller.state.enabled).toBe(false);
  });

  it("enables camera + worker + frame pump, and stops every resource on disable", async () => {
    const harness = createHarness();
    harness.controller.enable("camera");
    await settle();

    expect(harness.requestCameraCalls).toBe(1);
    expect(harness.streams).toHaveLength(1);
    const stream = harness.streams[0];
    expect(stream.track.stopCalls).toBe(0);
    const video = harness.videos[0];
    expect(video.srcObject).toBe(stream);
    expect(video.playCalls).toBe(1);
    expect(video.muted).toBe(true);
    expect(video.playsInline).toBe(true);

    expect(harness.controller.state.enabled).toBe(true);
    expect(harness.controller.state.cameraActive).toBe(true);
    expect(harness.controller.state.phase).toBe("starting");
    expect(harness.controller.state.worker).toBe("loading");

    const worker = harness.workers[0];
    expect(worker.posted).toHaveLength(1);
    expect(worker.posted[0]?.message).toEqual({
      type: "init",
      wasmBase: "/mediapipe/wasm",
      modelUrl: "/mediapipe/hand_landmarker.task",
    });

    worker.emit({ type: "ready", delegate: "GPU" });
    expect(harness.controller.state.phase).toBe("active");
    expect(harness.controller.state.worker).toBe("ready");
    expect(harness.controller.state.delegate).toBe("GPU");
    expect(harness.raf.size).toBe(1);

    // First animation frame captures a bitmap and transfers it to the worker.
    harness.raf.flush();
    await settle();
    expect(harness.captureCalls).toBe(1);
    expect(harness.bitmaps).toHaveLength(1);
    const framePost = worker.posted[1];
    expect(framePost?.message).toMatchObject({ type: "frame" });
    expect(framePost?.transfer).toEqual([harness.bitmaps[0]]);

    // While a frame is in flight the pump does not queue another capture.
    harness.raf.flush();
    await settle();
    expect(harness.captureCalls).toBe(1);

    // Only landmarks come back; the UI session receives no pixels.
    const hands = buildRecordedTraces().relax_and_arm.frames[0]?.hands ?? [];
    worker.emit({ type: "landmarks", hands });
    const cameraSession = harness.cameraSessions[0];
    expect(cameraSession?.smoothing).toBe(true);
    expect(cameraSession?.processed).toHaveLength(1);
    expect(cameraSession?.processed[0]?.hands).toBe(hands);
    expect(cameraSession?.processed[0]?.timestamp).toBe(5_000);

    // Non-fatal worker errors surface as a visible warning without killing the stream.
    worker.emit({ type: "error", fatal: false, message: "frame skipped" });
    expect(harness.controller.state.warning).toBe("frame skipped");
    expect(harness.controller.state.cameraActive).toBe(true);

    harness.raf.flush();
    await settle();
    expect(harness.captureCalls).toBe(2);

    harness.controller.disable();
    expect(stream.track.stopCalls).toBe(1);
    expect(worker.terminated).toBe(true);
    expect(video.pauseCalls).toBeGreaterThan(0);
    expect(video.srcObject).toBeNull();
    expect(video.removeCalls).toBe(1);
    expect(harness.raf.size).toBe(0);
    expect(harness.controller.state.enabled).toBe(false);
    expect(harness.controller.state.phase).toBe("off");
    expect(harness.controller.state.cameraActive).toBe(false);
    expect(harness.controller.state.worker).toBe("idle");
    expect(cameraSession?.resets).toBeGreaterThan(0);
    expect(harness.snapshots.at(-1)).toBeNull();
  });

  it("stops the camera when the window hides and restarts it when visible", async () => {
    const harness = createHarness();
    harness.controller.enable("camera");
    await settle();
    const firstWorker = harness.workers[0];
    firstWorker?.emit({ type: "ready", delegate: "GPU" });
    harness.raf.flush();
    await settle();
    expect(harness.captureCalls).toBe(1);

    harness.setVisible(false);
    harness.triggerVisibility();
    expect(harness.streams[0]?.track.stopCalls).toBe(1);
    expect(firstWorker?.terminated).toBe(true);
    expect(harness.raf.size).toBe(0);
    expect(harness.controller.state.phase).toBe("paused");
    expect(harness.controller.state.cameraActive).toBe(false);
    expect(harness.controller.state.worker).toBe("idle");
    expect(harness.requestCameraCalls).toBe(1);

    // Hidden window: flushing any stale frame callback must not capture.
    harness.raf.flush();
    await settle();
    expect(harness.captureCalls).toBe(1);

    harness.setVisible(true);
    harness.triggerVisibility();
    await settle();
    expect(harness.requestCameraCalls).toBe(2);
    expect(harness.streams).toHaveLength(2);
    expect(harness.controller.state.cameraActive).toBe(true);
    expect(harness.controller.state.phase).toBe("starting");
    expect(harness.workers).toHaveLength(2);

    harness.controller.disable();
    expect(harness.streams[1]?.track.stopCalls).toBe(1);
    expect(harness.workers[1]?.terminated).toBe(true);
  });

  it("reports a denied camera permission without pretending the camera is active", async () => {
    const harness = createHarness({
      requestCamera: () => {
        const error = new Error("Permission denied") as Error & { name: string };
        error.name = "NotAllowedError";
        return Promise.reject(error);
      },
    });
    harness.controller.enable("camera");
    await settle();
    expect(harness.controller.state.phase).toBe("error");
    expect(harness.controller.state.cameraActive).toBe(false);
    expect(harness.controller.state.error).toContain("Camera permission was denied");
    expect(harness.errors).toHaveLength(1);
    expect(harness.workers).toHaveLength(0);

    // The simulated hand remains available after camera failure.
    harness.controller.setMode("simulation");
    expect(harness.controller.state.mode).toBe("simulation");
    expect(harness.controller.state.phase).toBe("active");
    expect(harness.controller.state.cameraActive).toBe(false);
    expect(harness.controller.state.error).toBeNull();
  });

  it("fails closed and stops the stream when the vision worker reports a fatal error", async () => {
    const harness = createHarness();
    harness.controller.enable("camera");
    await settle();
    const worker = harness.workers[0];
    worker?.emit({
      type: "error",
      fatal: true,
      message: "Hand tracking could not start: model missing.",
    });
    expect(harness.streams[0]?.track.stopCalls).toBe(1);
    expect(worker?.terminated).toBe(true);
    expect(harness.controller.state.phase).toBe("error");
    expect(harness.controller.state.cameraActive).toBe(false);
    expect(harness.controller.state.worker).toBe("error");
    expect(harness.controller.state.error).toContain("model missing");
    expect(harness.errors).toEqual(["Hand tracking could not start: model missing."]);
  });

  it("keeps the CPU fallback warning visible when the GPU delegate cannot start", async () => {
    const harness = createHarness();
    harness.controller.enable("camera");
    await settle();
    harness.workers[0]?.emit({
      type: "ready",
      delegate: "CPU",
      warning: "GPU delegate unavailable; using CPU.",
    });
    expect(harness.controller.state.phase).toBe("active");
    expect(harness.controller.state.delegate).toBe("CPU");
    expect(harness.controller.state.warning).toContain("GPU delegate unavailable");
  });
});

describe("GestureController simulation and mode switching", () => {
  it("replays recorded traces through a dedicated session without touching the camera", () => {
    const harness = createHarness();
    const trace = buildRecordedTraces().vertex_drag;

    expect(harness.controller.runSimulation("vertex_drag")).toBe(false);
    harness.controller.enable("simulation");
    expect(harness.controller.state.mode).toBe("simulation");
    expect(harness.controller.state.enabled).toBe(true);
    expect(harness.controller.state.phase).toBe("active");
    expect(harness.controller.state.cameraActive).toBe(false);
    expect(harness.requestCameraCalls).toBe(0);
    expect(harness.workers).toHaveLength(0);

    expect(harness.controller.runSimulation("vertex_drag")).toBe(true);
    expect(harness.prepared.at(-1)?.name).toBe("vertex_drag");
    expect(harness.prepared.at(-1)?.trace).toEqual(trace);

    const simulation = harness.simulationSessions[0];
    expect(simulation?.smoothing).toBe(false);
    expect(simulation?.processed).toHaveLength(1);
    expect(harness.controller.state.simulation.running).toBe(true);
    expect(harness.controller.state.simulation.trace).toBe("vertex_drag");
    expect(harness.controller.state.simulation.progress).toBeCloseTo(
      1 / trace.frames.length,
      5,
    );

    harness.schedules.runAll();
    expect(simulation?.processed).toHaveLength(trace.frames.length);
    expect(simulation?.processed[0]?.timestamp).toBe(5_000 + (trace.frames[0]?.t ?? 0));
    expect(simulation?.processed.at(-1)?.timestamp).toBe(
      5_000 + (trace.frames.at(-1)?.t ?? 0),
    );
    expect(simulation?.resets).toBeGreaterThanOrEqual(2);
    expect(harness.controller.state.simulation.running).toBe(false);
    expect(harness.controller.state.simulation.progress).toBe(1);
    expect(harness.controller.state.simulation.trace).toBe("vertex_drag");
    expect(harness.snapshots.at(-1)).toBeNull();
    expect(harness.schedules.size).toBe(0);

    harness.controller.disable();
    expect(harness.controller.state.phase).toBe("off");
    expect(harness.controller.state.simulation.running).toBe(false);
  });

  it("halts a running simulation when the window hides or gesture control is disabled", () => {
    const harness = createHarness();
    harness.controller.enable("simulation");
    expect(harness.controller.runSimulation("arm_and_orbit")).toBe(true);
    const simulation = harness.simulationSessions[0];
    expect(simulation?.processed).toHaveLength(1);

    harness.setVisible(false);
    harness.triggerVisibility();
    expect(harness.controller.state.simulation.running).toBe(false);
    expect(harness.schedules.size).toBe(0);
    expect(simulation?.resets).toBeGreaterThan(0);
    expect(harness.snapshots.at(-1)).toBeNull();
    harness.schedules.runAll();
    expect(simulation?.processed).toHaveLength(1);

    harness.setVisible(true);
    harness.triggerVisibility();
    expect(harness.controller.runSimulation("vertex_drag")).toBe(true);
    expect(harness.controller.state.simulation.running).toBe(true);
    harness.controller.disable();
    expect(harness.controller.state.enabled).toBe(false);
    expect(harness.controller.state.simulation.running).toBe(false);
    expect(harness.schedules.size).toBe(0);
    expect(harness.controller.state.cameraActive).toBe(false);
  });

  it("switches between simulated and camera modes, stopping the old source", async () => {
    const harness = createHarness();
    harness.controller.enable("simulation");
    expect(harness.controller.runSimulation("vertex_drag")).toBe(true);
    expect(harness.controller.state.simulation.running).toBe(true);

    harness.controller.setMode("camera");
    expect(harness.controller.state.simulation.running).toBe(false);
    expect(harness.schedules.size).toBe(0);
    await settle();
    expect(harness.requestCameraCalls).toBe(1);
    expect(harness.controller.state.mode).toBe("camera");
    expect(harness.controller.state.cameraActive).toBe(true);

    const mode: GestureMode = "simulation";
    harness.controller.setMode(mode);
    expect(harness.streams[0]?.track.stopCalls).toBe(1);
    expect(harness.workers[0]?.terminated).toBe(true);
    expect(harness.controller.state.mode).toBe("simulation");
    expect(harness.controller.state.cameraActive).toBe(false);
    expect(harness.controller.state.phase).toBe("active");
  });
});
