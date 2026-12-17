// Deterministic 21-landmark hand poses and recorded traces.
//
// The packaged app can run gesture control from a real camera through
// MediaPipe, but tests and the offline "simulated hand" path need landmarks
// that are exact and repeatable. These hand poses satisfy the same geometry
// the detectors expect: thumb/index pinch by palm size, open palm and fist.
import {
  HAND_LANDMARK,
  palmCenter,
  pinchPoint,
  type Landmark,
  type Vec2,
} from "./landmarks";

export type HandPose = "open" | "relaxed" | "pinch" | "fist";

export interface HandOptions {
  pose?: HandPose;
  /** Image-normalised point the anchor lands on. Default centre. */
  at?: Vec2;
  /** Which part of the hand sits at `at`. Default palm centre. */
  anchor?: "palm" | "pinch" | "wrist";
  /** Palm size in normalised image units. Default 0.16. */
  scale?: number;
  /** Rotation in radians around the anchor. */
  rotation?: number;
  /** Thumb/index distance divided by palm size for the pinch pose. */
  pinchRatio?: number;
}

type Point = readonly [number, number];

// Unit-palm hand skeleton: wrist at (0, 0), middle-finger base at (0, -1), so
// one local unit equals the palm size used for pinch normalisation.
const OPEN: readonly Point[] = [
  [0, 0], // 0 wrist
  [-0.3, -0.12], // 1 thumb cmc
  [-0.52, -0.3], // 2 thumb mcp
  [-0.68, -0.48], // 3 thumb ip
  [-0.82, -0.65], // 4 thumb tip
  [-0.35, -0.92], // 5 index mcp
  [-0.43, -1.42], // 6 index pip
  [-0.45, -1.6], // 7 index dip
  [-0.45, -1.72], // 8 index tip
  [0, -1], // 9 middle mcp
  [0, -1.55], // 10 middle pip
  [0, -1.75], // 11 middle dip
  [0, -1.9], // 12 middle tip
  [0.33, -0.92], // 13 ring mcp
  [0.41, -1.45], // 14 ring pip
  [0.43, -1.6], // 15 ring dip
  [0.43, -1.72], // 16 ring tip
  [0.62, -0.78], // 17 pinky mcp
  [0.76, -1.18], // 18 pinky pip
  [0.8, -1.32], // 19 pinky dip
  [0.82, -1.42], // 20 pinky tip
];

const PINCH_ANCHOR: Point = [-0.45, -1.45];

function clonePoints(): Array<[number, number]> {
  return OPEN.map(([x, y]) => [x, y]);
}

function posePoints(pose: HandPose, pinchRatio: number): Array<[number, number]> {
  const points = clonePoints();
  if (pose === "relaxed") {
    // One finger curled: not an open palm, not a fist.
    points[20] = [0.42, -0.84];
    points[19] = [0.46, -0.86];
  } else if (pose === "fist") {
    const tips: Array<[number, number]> = [
      [0, -0.34], // index
      [0.02, -0.35], // middle
      [0.12, -0.34], // ring
      [0.22, -0.32], // pinky
    ];
    const indexes = [8, 12, 16, 20];
    indexes.forEach((index, slot) => {
      points[index] = tips[slot];
    });
    points[7] = [-0.02, -0.72];
    points[11] = [0.01, -0.74];
    points[15] = [0.15, -0.7];
    points[19] = [0.25, -0.66];
  } else if (pose === "pinch") {
    const half = Math.max(0, pinchRatio) / 2;
    points[HAND_LANDMARK.thumbTip] = [PINCH_ANCHOR[0] - half, PINCH_ANCHOR[1]];
    points[HAND_LANDMARK.indexTip] = [PINCH_ANCHOR[0] + half, PINCH_ANCHOR[1]];
    points[HAND_LANDMARK.indexDip] = [PINCH_ANCHOR[0] + half * 0.4, PINCH_ANCHOR[1] - 0.1];
  }
  return points;
}

/** Build one hand as 21 landmarks in normalised image coordinates. */
export function makeHand(options: HandOptions = {}): Landmark[] {
  const pose = options.pose ?? "open";
  const scale = options.scale ?? 0.16;
  const rotation = options.rotation ?? 0;
  const at = options.at ?? { x: 0.5, y: 0.55 };
  const pinchRatio = options.pinchRatio ?? 0.08;
  const points = posePoints(pose, pinchRatio);
  const cos = Math.cos(rotation);
  const sin = Math.sin(rotation);

  const rotated = points.map(([x, y]) => ({
    x: cos * x - sin * y,
    y: sin * x + cos * y,
    z: 0,
  })) as Landmark[];

  let anchor: Vec2;
  if (options.anchor === "wrist") anchor = { x: rotated[0].x, y: rotated[0].y };
  else if (options.anchor === "pinch") anchor = pinchPoint(rotated);
  else anchor = palmCenter(rotated);

  const tx = at.x - anchor.x * scale;
  const ty = at.y - anchor.y * scale;
  return rotated.map((point) => ({
    x: point.x * scale + tx,
    y: point.y * scale + ty,
    z: 0,
  }));
}

export interface RecordedFrame {
  /** Milliseconds from the start of the trace. */
  t: number;
  hands: Landmark[][];
}

export interface RecordedTrace {
  name: string;
  description: string;
  frames: RecordedFrame[];
}

export interface TraceSet {
  [name: string]: RecordedTrace;
}

function frame(t: number, ...hands: Landmark[][]): RecordedFrame {
  return { t, hands };
}

function openAt(x: number, y: number, jitter = 0, scale = 0.16): Landmark[] {
  return makeHand({
    pose: "open",
    at: { x: x + jitter, y: y + jitter * 0.5 },
    anchor: "palm",
    scale,
    rotation: 0,
  });
}

function relaxedAt(x: number, y: number, jitter = 0, scale = 0.16): Landmark[] {
  return makeHand({
    pose: "relaxed",
    at: { x: x + jitter, y: y + jitter * 0.5 },
    anchor: "palm",
    scale,
    rotation: 0,
  });
}

function pinchAt(
  x: number,
  y: number,
  ratio = 0.08,
  scale = 0.16,
): Landmark[] {
  return makeHand({
    pose: "pinch",
    at: { x, y },
    anchor: "pinch",
    scale,
    pinchRatio: ratio,
    rotation: 0,
  });
}

/**
 * Recorded landmark traces replayed by the vision tests and usable as demo
 * scripts. Every sequence uses the same frame shape MediaPipe returns.
 */
export function buildRecordedTraces(): TraceSet {
  const step = 20;

  const relaxAndArm: RecordedFrame[] = [];
  // 0-200 ms: relaxed hand drifts slowly. This must never arm or emit motion.
  for (let t = 0; t <= 200; t += step) {
    relaxAndArm.push(frame(t, relaxedAt(0.42 + t * 0.0001, 0.56)));
  }
  // 220-660 ms: open palm held still with tiny jitter (well under dead zone).
  for (let t = 220; t <= 660; t += step) {
    const jitter = Math.sin(t / 40) * 0.002;
    relaxAndArm.push(frame(t, openAt(0.5, 0.55, jitter)));
  }

  const armAndOrbit: RecordedFrame[] = [...relaxAndArm];
  // 680-900 ms: passive open palm drift turns into camera orbit.
  for (let t = 680; t <= 900; t += step) {
    const progress = (t - 680) / 220;
    armAndOrbit.push(frame(t, openAt(0.5 + progress * 0.18, 0.55)));
  }

  const vertexDrag: RecordedFrame[] = [];
  for (let t = 0; t <= 160; t += step) {
    vertexDrag.push(frame(t, relaxedAt(0.48, 0.55)));
  }
  for (let t = 180; t <= 620; t += step) {
    vertexDrag.push(frame(t, openAt(0.5, 0.55, Math.sin(t / 50) * 0.002)));
  }
  const grabX = 0.5;
  const grabY = 0.5;
  // Pinch starts at a vertex and jitters below the dead zone for 200 ms.
  for (let t = 640; t <= 840; t += step) {
    const jitterX = Math.sin(t / 35) * 0.004;
    const jitterY = Math.cos(t / 30) * 0.003;
    vertexDrag.push(frame(t, pinchAt(grabX + jitterX, grabY + jitterY)));
  }
  // Then drag firmly towards a new point.
  const endX = grabX + 0.16;
  const endY = grabY - 0.08;
  for (let t = 860; t <= 1060; t += step) {
    const progress = (t - 840) / 220;
    vertexDrag.push(frame(t, pinchAt(grabX + (endX - grabX) * progress, grabY + (endY - grabY) * progress)));
  }
  // Open the pinch (ratio 0.45 is above the 0.35 open threshold).
  for (let t = 1080; t <= 1120; t += step) {
    vertexDrag.push(frame(t, pinchAt(endX, endY, 0.45)));
  }
  // Hold open palm a little, then lose the hand; 300 ms grace then IDLE.
  for (let t = 1140; t <= 1180; t += step) {
    vertexDrag.push(frame(t, openAt(0.5, 0.55)));
  }
  for (let t = 1200; t <= 1520; t += step) {
    vertexDrag.push(frame(t));
  }

  const fistStop: RecordedFrame[] = [];
  for (let t = 0; t <= 420; t += step) {
    fistStop.push(frame(t, openAt(0.5, 0.55)));
  }
  for (let t = 440; t <= 520; t += step) {
    fistStop.push(frame(t, makeHand({ pose: "fist", at: { x: 0.5, y: 0.55 }, anchor: "palm" })));
  }

  const twoHand: RecordedFrame[] = [];
  for (let t = 0; t <= 420; t += step) {
    twoHand.push(frame(t, openAt(0.5, 0.55)));
  }
  for (let t = 440; t <= 720; t += step) {
    const progress = Math.min(1, (t - 440) / 280);
    const leftX = 0.38 - progress * 0.14;
    const rightX = 0.62 + progress * 0.14;
    const mid = { x: 0.5, y: 0.55 };
    const half = rightX - leftX;
    const angle = progress * 0.5;
    const dx = (Math.cos(angle) * half) / 2;
    const dy = (Math.sin(angle) * half) / 2;
    const a = makeHand({
      pose: "open",
      at: { x: mid.x - dx, y: mid.y - dy },
      anchor: "palm",
      scale: 0.12,
    });
    const b = makeHand({
      pose: "open",
      at: { x: mid.x + dx, y: mid.y + dy },
      anchor: "palm",
      scale: 0.12,
    });
    twoHand.push(frame(t, a, b));
  }

  return {
    relax_and_arm: {
      name: "relax_and_arm",
      description: "Relaxed hand must not arm; open palm held 400 ms arms.",
      frames: relaxAndArm,
    },
    arm_and_orbit: {
      name: "arm_and_orbit",
      description: "Armed open palm moves past the dead zone to orbit.",
      frames: armAndOrbit,
    },
    vertex_drag: {
      name: "vertex_drag",
      description: "Pinch a vertex, jitter below dead zone, drag, release and lose hand.",
      frames: vertexDrag,
    },
    fist_stop: {
      name: "fist_stop",
      description: "A fist releases immediately from any state.",
      frames: fistStop,
    },
    two_hand: {
      name: "two_hand",
      description: "Second hand enters TWO_HAND; distance and angle drive scale/rotation.",
      frames: twoHand,
    },
  };
}
