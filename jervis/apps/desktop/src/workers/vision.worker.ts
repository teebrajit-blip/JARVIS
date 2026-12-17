// Vision Worker. MediaPipe Hand Landmarker runs here with the GPU delegate.
//
// Privacy contract: camera frames arrive as transferable ImageBitmaps, are
// consumed synchronously and closed immediately. Only landmark coordinates are
// posted back to the UI thread. No pixels leave this worker.
import { FilesetResolver, HandLandmarker } from "@mediapipe/tasks-vision";
import type { Landmark } from "@jervis/vision";

import type { VisionDelegate, VisionInbound, VisionOutbound } from "../lib/gesture/protocol";

interface WorkerScope {
  postMessage(message: VisionOutbound): void;
  onmessage: ((event: MessageEvent<VisionInbound>) => void) | null;
}

const scope = self as unknown as WorkerScope;

let landmarker: HandLandmarker | null = null;
let loading = false;
let disposed = false;
let lastTimestamp = 0;

function asLandmark(point: {
  x: number;
  y: number;
  z: number;
  visibility?: number;
}): Landmark {
  return {
    x: point.x,
    y: point.y,
    z: point.z,
    ...(point.visibility !== undefined ? { visibility: point.visibility } : {}),
  };
}

async function initialise(wasmBase: string, modelUrl: string): Promise<void> {
  if (landmarker || loading) return;
  loading = true;
  try {
    const vision = await FilesetResolver.forVisionTasks(wasmBase);
    const baseOptions = {
      modelAssetPath: modelUrl,
      delegate: "GPU" as const,
    };
    const options = {
      baseOptions,
      runningMode: "VIDEO" as const,
      numHands: 2,
      minHandDetectionConfidence: 0.5,
      minHandPresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
    };

    let delegate: VisionDelegate = "GPU";
    let warning: string | undefined;
    try {
      landmarker = await HandLandmarker.createFromOptions(vision, options);
    } catch (gpuError) {
      // Some VMs and remote desktops have no usable WebGL context. Keep
      // gesture control usable by falling back, but make the downgrade visible.
      console.warn("MediaPipe GPU delegate failed; falling back to CPU.", gpuError);
      landmarker = await HandLandmarker.createFromOptions(vision, {
        ...options,
        baseOptions: { ...baseOptions, delegate: "CPU" },
      });
      delegate = "CPU";
      warning = "GPU delegate unavailable; hand tracking is using the CPU.";
    }

    if (disposed) {
      landmarker.close();
      landmarker = null;
      return;
    }
    scope.postMessage({ type: "ready", delegate, ...(warning ? { warning } : {}) });
  } catch (error) {
    loading = false;
    const detail = error instanceof Error ? error.message : String(error);
    scope.postMessage({
      type: "error",
      fatal: true,
      message:
        `Hand tracking could not start (${detail}). ` +
        `The Hand Landmarker model must be placed at ${modelUrl} — run "pnpm models" to download it.`,
    });
  }
}

function detect(bitmap: ImageBitmap): void {
  if (!landmarker) {
    bitmap.close();
    return;
  }
  try {
    const timestamp = Math.max(performance.now(), lastTimestamp + 1);
    lastTimestamp = timestamp;
    const result = landmarker.detectForVideo(bitmap, timestamp);
    const hands = result.landmarks.map((hand) => hand.map(asLandmark));
    scope.postMessage({ type: "landmarks", hands });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    scope.postMessage({ type: "error", fatal: false, message: `Hand detection failed: ${detail}` });
  } finally {
    bitmap.close();
  }
}

scope.onmessage = (event) => {
  const message = event.data;
  if (!message || typeof message !== "object") return;

  if (message.type === "init") {
    void initialise(message.wasmBase, message.modelUrl);
    return;
  }
  if (message.type === "frame") {
    if (landmarker && !disposed) detect(message.bitmap);
    else message.bitmap.close();
    return;
  }
  if (message.type === "dispose") {
    disposed = true;
    landmarker?.close();
    landmarker = null;
  }
};
