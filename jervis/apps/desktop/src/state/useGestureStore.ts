// Gesture UI state: wraps the browser-facing GestureController and exposes the
// camera/gesture lifecycle to React. Camera access and Worker creation only
// happen from actions, never at import time.
import type { RecordedTrace } from "@jervis/vision";
import { createId } from "@jervis/scene";
import { create } from "zustand";

import {
  GestureController,
  idleRuntimeState,
  type GestureControllerDeps,
  type GestureMode,
  type GestureRuntimeState,
  type VideoLike,
  type VisionWorkerLike,
} from "../lib/gesture/controller";
import type { VisionOutbound } from "../lib/gesture/protocol";
import { GestureSession, type GestureRect, type GestureSnapshot } from "../lib/gesture/session";
import { inputLeases } from "../lib/leases";
import { currentViewport } from "../lib/viewportBridge";
import { useSceneStore } from "./useSceneStore";

interface GestureStore extends GestureRuntimeState {
  snapshot: GestureSnapshot | null;
  notice: string | null;
  setEnabled: (enabled: boolean) => void;
  setMode: (mode: GestureMode) => void;
  startCamera: () => void;
  simulate: (trace?: string) => boolean;
  dismissNotice: () => void;
}

class BrowserVisionWorker implements VisionWorkerLike {
  private readonly worker: Worker;
  private messageHandler: ((event: { data: VisionOutbound }) => void) | null = null;
  private errorHandler: ((event: { message?: string }) => void) | null = null;

  constructor() {
    this.worker = new Worker(new URL("../workers/vision.worker.ts", import.meta.url), {
      type: "classic",
    });
    this.worker.onmessage = (event: MessageEvent<VisionOutbound>) => {
      this.messageHandler?.({ data: event.data });
    };
    this.worker.onerror = (event: ErrorEvent) => {
      this.errorHandler?.({ message: event.message });
    };
  }

  set onmessage(handler: ((event: { data: VisionOutbound }) => void) | null) {
    this.messageHandler = handler;
  }

  get onmessage(): ((event: { data: VisionOutbound }) => void) | null {
    return this.messageHandler;
  }

  set onerror(handler: ((event: { message?: string }) => void) | null) {
    this.errorHandler = handler;
  }

  get onerror(): ((event: { message?: string }) => void) | null {
    return this.errorHandler;
  }

  postMessage(message: unknown, transfer?: Transferable[]): void {
    if (transfer && transfer.length > 0) this.worker.postMessage(message, transfer);
    else this.worker.postMessage(message);
  }

  terminate(): void {
    this.worker.onmessage = null;
    this.worker.onerror = null;
    this.worker.terminate();
  }
}

export function viewportRect(): GestureRect | null {
  if (typeof document === "undefined") return null;
  const canvas = document.querySelector<HTMLCanvasElement>('canvas[aria-label="3D viewport"]');
  if (!canvas) return null;
  const rect = canvas.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
}

function shiftTrace(trace: RecordedTrace, dx: number, dy: number): RecordedTrace {
  if (dx === 0 && dy === 0) return trace;
  return {
    ...trace,
    frames: trace.frames.map((frame) => ({
      ...frame,
      hands: frame.hands.map((hand) =>
        hand.map((point) => ({ ...point, x: point.x + dx, y: point.y + dy })),
      ),
    })),
  };
}

/** Aim the recorded vertex pinch at the nearest vertex of the selected object. */
export function prepareSimulationTrace(trace: RecordedTrace, name: string): RecordedTrace {
  if (name !== "vertex_drag" || typeof document === "undefined") return trace;
  const view = currentViewport();
  const rect = viewportRect();
  if (!view || !rect) return trace;
  const scene = useSceneStore.getState();
  const objectId = scene.selection[0] ?? scene.document.objects.at(-1)?.id;
  if (!objectId) return trace;
  const centreX = rect.left + rect.width / 2;
  const centreY = rect.top + rect.height / 2;
  const vertex = view.nearestVertexOfObject(objectId, centreX, centreY);
  if (!vertex) return trace;
  const targetX = (vertex.screenX - rect.left) / rect.width;
  const targetY = (vertex.screenY - rect.top) / rect.height;
  // The recorded trace pinches at (0.5, 0.5); shift everything by the offset.
  return shiftTrace(trace, targetX - 0.5, targetY - 0.5);
}

function createVideoElement(): HTMLVideoElement {
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.autoplay = true;
  video.style.position = "fixed";
  video.style.left = "-10000px";
  video.style.top = "-10000px";
  video.style.width = "1px";
  video.style.height = "1px";
  video.style.opacity = "0";
  video.style.pointerEvents = "none";
  video.setAttribute("aria-hidden", "true");
  document.body.appendChild(video);
  return video;
}

async function requestCamera(): Promise<MediaStream> {
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
    const error = new Error("Camera API unavailable") as Error & { name: string };
    error.name = "NotFoundError";
    throw error;
  }
  return navigator.mediaDevices.getUserMedia({
    audio: false,
    video: {
      width: { ideal: 640 },
      height: { ideal: 480 },
      facingMode: "user",
    },
  });
}

function schedule(callback: () => void, ms: number): number {
  return globalThis.setTimeout(callback, ms) as unknown as number;
}

function cancelSchedule(handle: unknown): void {
  globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>);
}

export const useGestureStore = create<GestureStore>((set, get) => {
  let controller: GestureController | null = null;

  const ensureController = (): GestureController => {
    if (controller) return controller;

    const createSession = (smoothing: boolean): GestureSession =>
      new GestureSession({
        view: () => currentViewport(),
        rect: () => viewportRect(),
        leases: inputLeases,
        smoothing,
        dispatch: (actions, options) => useSceneStore.getState().dispatch(actions, options),
        getSelection: () => useSceneStore.getState().selection,
        getLastObjectId: () => useSceneStore.getState().document.objects.at(-1)?.id,
        getObject: (id) => {
          const object = useSceneStore.getState().document.objects.find((item) => item.id === id);
          return object ? { name: object.name, baked: Boolean(object.mesh) } : undefined;
        },
        select: (id) => useSceneStore.getState().select(id),
        onNotice: (message) => set({ notice: message }),
        onState: (snapshot) => set({ snapshot }),
        createSessionId: (prefix) => createId(prefix),
      });

    const deps: GestureControllerDeps = {
      createSession,
      requestCamera,
      createVideo: () => createVideoElement() as unknown as VideoLike,
      createWorker: () => new BrowserVisionWorker(),
      captureFrame: (video) => createImageBitmap(video as unknown as HTMLVideoElement),
      now: () => performance.now(),
      requestAnimationFrame: (callback) => window.requestAnimationFrame(() => callback()),
      cancelAnimationFrame: (id) => window.cancelAnimationFrame(id),
      isVisible: () => typeof document === "undefined" || document.visibilityState === "visible",
      listenVisibility: (callback) => {
        if (typeof document === "undefined") return () => {};
        document.addEventListener("visibilitychange", callback);
        return () => document.removeEventListener("visibilitychange", callback);
      },
      schedule,
      cancelSchedule,
      modelUrl: "/mediapipe/hand_landmarker.task",
      wasmBase: "/mediapipe/wasm",
      prepareTrace: (trace, name) => prepareSimulationTrace(trace, name),
      onState: (state) => set(state),
      onSnapshot: (snapshot) => set({ snapshot }),
      onError: (message) => console.warn("Gesture control:", message),
    };
    controller = new GestureController(deps);
    disposeController = () => {
      controller?.dispose();
      controller = null;
    };
    return controller;
  };

  return {
    ...idleRuntimeState(),
    snapshot: null,
    notice: null,

    setEnabled: (enabled) => {
      const runtime = ensureController();
      if (enabled) runtime.enable("camera");
      else runtime.disable();
    },

    setMode: (mode) => {
      ensureController().setMode(mode);
    },

    startCamera: () => {
      const runtime = ensureController();
      if (!get().enabled) runtime.enable("camera");
      else runtime.setMode("camera");
    },

    simulate: (trace = "vertex_drag") => {
      const runtime = ensureController();
      if (!get().enabled || get().mode !== "simulation") {
        runtime.enable("simulation");
      }
      set({ notice: null });
      return runtime.runSimulation(trace);
    },

    dismissNotice: () => set({ notice: null }),
  };
});

let disposeController: (() => void) | null = null;

/** Test helper: stop any running camera/simulation and forget the controller. */
export function resetGestureForTest(): void {
  disposeController?.();
  disposeController = null;
  useGestureStore.setState({
    ...idleRuntimeState(),
    snapshot: null,
    notice: null,
  });
}
