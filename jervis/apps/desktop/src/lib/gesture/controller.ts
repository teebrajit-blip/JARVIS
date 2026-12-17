// Gesture runtime: owns the camera stream, Vision Worker lifecycle and the
// recorded-trace simulator. The camera starts only while gesture control is
// enabled and the window is visible; disabling or hiding stops every track.
import { buildRecordedTraces, type RecordedTrace } from "@jervis/vision";

import type { GestureSession, GestureSnapshot } from "./session";
import type { VisionInbound, VisionOutbound } from "./protocol";

export interface CameraTrackLike {
  stop(): void;
  readyState?: string;
}

export interface CameraStreamLike {
  getTracks(): CameraTrackLike[];
}

export interface VideoLike {
  srcObject: CameraStreamLike | null;
  videoWidth: number;
  videoHeight: number;
  readyState: number;
  muted: boolean;
  playsInline: boolean;
  play(): Promise<void>;
  pause(): void;
  remove?: () => void;
}

export interface VisionWorkerLike {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  terminate(): void;
  onmessage: ((event: { data: VisionOutbound }) => void) | null;
  onerror: ((event: { message?: string }) => void) | null;
}

export interface GestureSimulationState {
  running: boolean;
  trace: string | null;
  progress: number;
}

export type GesturePhase = "off" | "starting" | "active" | "paused" | "error";
export type GestureWorkerState = "idle" | "loading" | "ready" | "error";
export type GestureMode = "camera" | "simulation";

export interface GestureRuntimeState {
  enabled: boolean;
  mode: GestureMode;
  phase: GesturePhase;
  cameraActive: boolean;
  worker: GestureWorkerState;
  delegate: "GPU" | "CPU" | null;
  error: string | null;
  warning: string | null;
  simulation: GestureSimulationState;
}

export interface GestureControllerDeps {
  /** Build a session; camera uses One Euro smoothing, simulation raw frames. */
  createSession: (smoothing: boolean) => GestureSession;
  requestCamera: () => Promise<CameraStreamLike>;
  createVideo: () => VideoLike;
  createWorker: () => VisionWorkerLike;
  captureFrame: (video: VideoLike) => Promise<ImageBitmap>;
  now: () => number;
  requestAnimationFrame: (callback: () => void) => number;
  cancelAnimationFrame: (id: number) => void;
  isVisible: () => boolean;
  listenVisibility: (callback: () => void) => () => void;
  schedule: (callback: () => void, ms: number) => unknown;
  cancelSchedule: (handle: unknown) => void;
  modelUrl: string;
  wasmBase: string;
  /** Optional trace remapping (for example to aim a simulated pinch at a vertex). */
  prepareTrace?: (trace: RecordedTrace, name: string) => RecordedTrace;
  onState: (state: GestureRuntimeState) => void;
  onSnapshot: (snapshot: GestureSnapshot | null) => void;
  onError?: (message: string) => void;
}

function describeCameraError(error: unknown): string {
  const name =
    error && typeof error === "object" && "name" in error
      ? String((error as { name?: unknown }).name)
      : "";
  const detail = error instanceof Error ? error.message : String(error);
  if (name === "NotAllowedError" || name === "SecurityError") {
    return "Camera permission was denied. Allow camera access in Windows privacy settings, or try the simulated hand.";
  }
  if (name === "NotFoundError" || name === "OverconstrainedError") {
    return "No camera was found. You can still try gesture control with the simulated hand.";
  }
  if (name === "NotReadableError") {
    return "The camera is busy in another application. Close it and retry, or try the simulated hand.";
  }
  return `Camera could not start: ${detail}`;
}

interface SimulationRun {
  token: number;
  name: string;
  frames: RecordedTrace["frames"];
  start: number;
  index: number;
}

export class GestureController {
  private readonly deps: GestureControllerDeps;
  private readonly cameraSession: GestureSession;
  private readonly simulationSession: GestureSession;
  private unlistenVisibility: (() => void) | null = null;

  private rt: GestureRuntimeState = {
    enabled: false,
    mode: "camera",
    phase: "off",
    cameraActive: false,
    worker: "idle",
    delegate: null,
    error: null,
    warning: null,
    simulation: { running: false, trace: null, progress: 0 },
  };

  private cameraToken = 0;
  private simulationToken = 0;
  private worker: VisionWorkerLike | null = null;
  private video: VideoLike | null = null;
  private stream: CameraStreamLike | null = null;
  private rafId: number | null = null;
  private framePending = false;
  private simulation: SimulationRun | null = null;
  private simulationTimer: unknown = null;

  constructor(deps: GestureControllerDeps) {
    this.deps = deps;
    this.cameraSession = deps.createSession(true);
    this.simulationSession = deps.createSession(false);
  }

  get state(): GestureRuntimeState {
    return {
      ...this.rt,
      simulation: { ...this.rt.simulation },
    };
  }

  private emit(): void {
    this.deps.onState(this.state);
  }

  private patch(state: Partial<Omit<GestureRuntimeState, "simulation">> & {
    simulation?: Partial<GestureSimulationState>;
  }): void {
    const { simulation, ...rest } = state;
    Object.assign(this.rt, rest);
    if (simulation) Object.assign(this.rt.simulation, simulation);
    this.emit();
  }

  private ensureVisibilityListener(): void {
    if (this.unlistenVisibility) return;
    this.unlistenVisibility = this.deps.listenVisibility(() => this.onVisibilityChange());
  }

  private onVisibilityChange(): void {
    const visible = this.deps.isVisible();
    if (!this.rt.enabled) return;
    if (!visible) {
      if (this.rt.mode === "camera") {
        if (this.rt.phase === "starting" || this.rt.phase === "active") {
          this.stopCameraResources();
          this.patch({
            phase: "paused",
            cameraActive: false,
            worker: "idle",
            delegate: null,
          });
        }
      } else if (this.rt.simulation.running) {
        this.haltSimulation();
      }
      return;
    }
    if (this.rt.mode === "camera" && this.rt.phase === "paused") {
      void this.startCamera();
    }
  }

  /** Turn gesture control on. Enabling with the camera starts the stream. */
  enable(mode: GestureMode = "camera"): void {
    this.ensureVisibilityListener();
    this.haltSimulation();
    this.rt.enabled = true;
    this.rt.mode = mode;
    this.rt.error = null;
    this.rt.warning = null;

    if (mode === "camera") {
      if (this.deps.isVisible()) {
        void this.startCamera();
      } else {
        this.stopCameraResources();
        this.patch({
          phase: "paused",
          cameraActive: false,
          worker: "idle",
          delegate: null,
        });
      }
      return;
    }

    this.stopCameraResources();
    this.simulationSession.reset();
    this.deps.onSnapshot(null);
    this.patch({
      phase: "active",
      cameraActive: false,
      worker: "idle",
      delegate: null,
      simulation: { running: false, trace: null, progress: 0 },
    });
  }

  /** Stop camera, worker and any running simulation; release every gesture lease. */
  disable(): void {
    this.haltSimulation();
    this.stopCameraResources();
    this.simulationSession.reset();
    this.cameraSession.reset();
    this.deps.onSnapshot(null);
    this.patch({
      enabled: false,
      phase: "off",
      cameraActive: false,
      worker: "idle",
      delegate: null,
      error: null,
      warning: null,
      simulation: { running: false, trace: null, progress: 0 },
    });
  }

  /** Switch between camera tracking and the offline simulated hand. */
  setMode(mode: GestureMode): void {
    if (mode === this.rt.mode) {
      if (mode === "camera" && this.rt.enabled && this.rt.phase === "error") {
        void this.startCamera();
      }
      return;
    }
    this.rt.mode = mode;
    if (!this.rt.enabled) {
      this.stopCameraResources();
      this.haltSimulation();
      this.patch({
        phase: "off",
        cameraActive: false,
        worker: "idle",
        delegate: null,
        error: null,
        warning: null,
        simulation: { running: false, trace: null, progress: 0 },
      });
      return;
    }
    this.enable(mode);
  }

  private async startCamera(): Promise<void> {
    if (!this.rt.enabled || this.rt.mode !== "camera") return;
    this.stopCameraResources();
    const token = ++this.cameraToken;
    this.patch({
      phase: "starting",
      cameraActive: false,
      worker: "loading",
      delegate: null,
      error: null,
      warning: null,
    });

    let stream: CameraStreamLike;
    try {
      stream = await this.deps.requestCamera();
    } catch (error) {
      if (token !== this.cameraToken) return;
      const message = describeCameraError(error);
      this.patch({
        phase: "error",
        cameraActive: false,
        worker: "idle",
        error: message,
      });
      this.deps.onError?.(message);
      return;
    }

    if (token !== this.cameraToken || !this.rt.enabled || this.rt.mode !== "camera") {
      for (const track of stream.getTracks()) track.stop();
      return;
    }

    this.stream = stream;
    const video = this.deps.createVideo();
    this.video = video;
    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;

    try {
      await video.play();
    } catch (error) {
      if (token !== this.cameraToken) return;
      this.stopCameraResources();
      const message = describeCameraError(error);
      this.patch({ phase: "error", cameraActive: false, worker: "idle", error: message });
      this.deps.onError?.(message);
      return;
    }

    if (token !== this.cameraToken || !this.rt.enabled || this.rt.mode !== "camera") {
      this.stopCameraResources();
      return;
    }

    // The camera is live from here on, and the visible indicator reflects that
    // even while the WASM/model are still loading.
    this.patch({ cameraActive: true, phase: "starting", worker: "loading" });
    this.cameraSession.reset();

    let worker: VisionWorkerLike;
    try {
      worker = this.deps.createWorker();
    } catch (error) {
      this.failCamera(error instanceof Error ? error.message : String(error));
      return;
    }
    this.worker = worker;
    worker.onmessage = (event) => {
      if (worker === this.worker) this.handleWorkerMessage(event.data);
    };
    worker.onerror = (event) => {
      if (worker !== this.worker) return;
      this.failCamera(event.message || "The Vision Worker stopped unexpectedly.");
    };

    const init: VisionInbound = {
      type: "init",
      wasmBase: this.deps.wasmBase,
      modelUrl: this.deps.modelUrl,
    };
    worker.postMessage(init);
  }

  private handleWorkerMessage(message: VisionOutbound): void {
    if (!message || typeof message !== "object") return;
    if (message.type === "ready") {
      this.patch({
        worker: "ready",
        delegate: message.delegate,
        phase: "active",
        warning: message.warning ?? null,
      });
      this.startFrameLoop();
      return;
    }
    if (message.type === "landmarks") {
      this.framePending = false;
      if (this.rt.enabled && this.rt.mode === "camera") {
        this.cameraSession.process(message.hands, this.deps.now());
      }
      return;
    }
    if (message.type === "error") {
      this.framePending = false;
      if (message.fatal) {
        this.failCamera(message.message);
      } else {
        this.patch({ warning: message.message });
      }
    }
  }

  private startFrameLoop(): void {
    if (this.rafId !== null) return;
    const pump = () => {
      this.rafId = this.deps.requestAnimationFrame(pump);
      const video = this.video;
      const worker = this.worker;
      if (!video || !worker || this.rt.worker !== "ready") return;
      if (this.framePending) return;
      if (video.videoWidth <= 0 || video.videoHeight <= 0) return;

      const token = this.cameraToken;
      this.framePending = true;
      this.deps
        .captureFrame(video)
        .then((bitmap) => {
          if (token !== this.cameraToken || !this.worker) {
            bitmap.close();
            this.framePending = false;
            return;
          }
          try {
            this.worker.postMessage({ type: "frame", bitmap } satisfies VisionInbound, [bitmap]);
          } catch {
            bitmap.close();
            this.framePending = false;
          }
        })
        .catch(() => {
          this.framePending = false;
        });
    };
    this.rafId = this.deps.requestAnimationFrame(pump);
  }

  private failCamera(message: string): void {
    this.stopCameraResources();
    this.patch({
      phase: "error",
      cameraActive: false,
      worker: "error",
      delegate: null,
      error: message,
    });
    this.deps.onError?.(message);
  }

  /** Stop every camera resource without changing the user's enabled/mode choice. */
  private stopCameraResources(): void {
    this.cameraToken += 1;
    if (this.rafId !== null) {
      this.deps.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.framePending = false;

    if (this.worker) {
      const worker = this.worker;
      this.worker = null;
      worker.onmessage = null;
      worker.onerror = null;
      try {
        worker.postMessage({ type: "dispose" } satisfies VisionInbound);
      } catch {
        // Worker may already be gone; terminate is still safe.
      }
      worker.terminate();
    }

    if (this.video) {
      const video = this.video;
      this.video = null;
      try {
        video.pause();
      } catch {
        // A detached video element has nothing to pause.
      }
      video.srcObject = null;
      video.remove?.();
    }

    if (this.stream) {
      const stream = this.stream;
      this.stream = null;
      for (const track of stream.getTracks()) {
        try {
          track.stop();
        } catch {
          // Stopping an already-ended track is harmless.
        }
      }
    }

    const wasCamera = this.rt.cameraActive || this.rt.worker !== "idle";
    this.cameraSession.reset();
    if (wasCamera) this.deps.onSnapshot(null);
  }

  /** Run one recorded landmark trace through the simulation session. */
  runSimulation(name = "vertex_drag"): boolean {
    if (!this.rt.enabled || this.rt.mode !== "simulation") return false;
    this.haltSimulation();
    this.simulationSession.reset();

    const traces = buildRecordedTraces();
    const raw = traces[name] ?? traces.vertex_drag;
    const trace = this.deps.prepareTrace ? this.deps.prepareTrace(raw, name) : raw;
    if (trace.frames.length === 0) return false;

    const token = ++this.simulationToken;
    const run: SimulationRun = {
      token,
      name,
      frames: trace.frames,
      start: this.deps.now(),
      index: 0,
    };
    this.simulation = run;
    this.deps.onSnapshot(null);
    this.patch({
      phase: "active",
      error: null,
      warning: null,
      simulation: { running: true, trace: name, progress: 0 },
    });

    const step = () => {
      if (token !== this.simulationToken || !this.rt.enabled || this.rt.mode !== "simulation") {
        return;
      }
      if (!this.deps.isVisible()) {
        this.haltSimulation();
        return;
      }
      const frame = run.frames[run.index];
      if (!frame) {
        this.finishSimulation(run);
        return;
      }
      run.index += 1;
      this.simulationSession.process(frame.hands, run.start + frame.t);
      const progress = Math.min(1, run.index / run.frames.length);
      this.patch({ simulation: { running: true, trace: name, progress } });
      if (run.index >= run.frames.length) {
        this.simulationTimer = this.deps.schedule(() => {
          if (token === this.simulationToken) this.finishSimulation(run);
        }, 0);
        return;
      }
      const delay = Math.max(0, run.frames[run.index].t - frame.t);
      this.simulationTimer = this.deps.schedule(step, delay);
    };

    step();
    return true;
  }

  private finishSimulation(run: SimulationRun): void {
    if (this.simulation !== run) return;
    this.simulation = null;
    this.simulationTimer = null;
    this.simulationSession.reset();
    this.deps.onSnapshot(null);
    this.patch({
      phase: this.rt.enabled ? "active" : "off",
      simulation: { running: false, trace: run.name, progress: 1 },
    });
  }

  private haltSimulation(): void {
    this.simulationToken += 1;
    if (this.simulationTimer !== null) {
      this.deps.cancelSchedule(this.simulationTimer);
      this.simulationTimer = null;
    }
    const hadRun = this.simulation !== null || this.rt.simulation.running;
    this.simulation = null;
    this.simulationSession.reset();
    if (hadRun) {
      this.deps.onSnapshot(null);
      this.patch({ simulation: { running: false, trace: null, progress: 0 } });
    }
  }

  dispose(): void {
    this.disable();
    this.unlistenVisibility?.();
    this.unlistenVisibility = null;
  }
}

export function idleRuntimeState(): GestureRuntimeState {
  return {
    enabled: false,
    mode: "camera",
    phase: "off",
    cameraActive: false,
    worker: "idle",
    delegate: null,
    error: null,
    warning: null,
    simulation: { running: false, trace: null, progress: 0 },
  };
}
