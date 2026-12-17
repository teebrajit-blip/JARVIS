// Message protocol between the UI thread and the Vision Worker. Only the
// init messages carry configuration; frames travel one way as ImageBitmaps and
// only landmarks travel back. Frames are closed inside the worker.
import type { HandLandmarks } from "@jervis/vision";

export interface VisionInitMessage {
  type: "init";
  wasmBase: string;
  modelUrl: string;
}

export interface VisionFrameMessage {
  type: "frame";
  bitmap: ImageBitmap;
}

export interface VisionDisposeMessage {
  type: "dispose";
}

export type VisionInbound = VisionInitMessage | VisionFrameMessage | VisionDisposeMessage;

export type VisionDelegate = "GPU" | "CPU";

export interface VisionReadyMessage {
  type: "ready";
  delegate: VisionDelegate;
  /** Set when the GPU delegate could not start and the worker fell back. */
  warning?: string;
}

export interface VisionLandmarksMessage {
  type: "landmarks";
  /** Zero, one or two 21-point hands. Empty means "no hand this frame". */
  hands: HandLandmarks[];
}

export interface VisionErrorMessage {
  type: "error";
  message: string;
  fatal: boolean;
}

export type VisionOutbound =
  | VisionReadyMessage
  | VisionLandmarksMessage
  | VisionErrorMessage;
