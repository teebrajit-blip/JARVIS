// Hand landmark geometry. MediaPipe gives 21 landmarks in image space:
// x and y are normalised to [0, 1], z is relative depth. Only x/y are used for
// pinch and pointing because a single camera cannot measure absolute depth.
import { OneEuroFilter, type OneEuroOptions } from "./oneEuro";

export interface Vec2 {
  x: number;
  y: number;
}

export interface Landmark {
  x: number;
  y: number;
  z: number;
  visibility?: number;
}

export type HandLandmarks = readonly Landmark[];

/** Standard MediaPipe hand landmark indexes. */
export const HAND_LANDMARK = {
  wrist: 0,
  thumbCmc: 1,
  thumbMcp: 2,
  thumbIp: 3,
  thumbTip: 4,
  indexMcp: 5,
  indexPip: 6,
  indexDip: 7,
  indexTip: 8,
  middleMcp: 9,
  middlePip: 10,
  middleDip: 11,
  middleTip: 12,
  ringMcp: 13,
  ringPip: 14,
  ringDip: 15,
  ringTip: 16,
  pinkyMcp: 17,
  pinkyPip: 18,
  pinkyDip: 19,
  pinkyTip: 20,
} as const;

export const HAND_LANDMARK_COUNT = 21;

/** True when a value is a complete, finite 21-landmark hand. */
export function isValidHand(hand: unknown): hand is HandLandmarks {
  if (!Array.isArray(hand) || hand.length !== HAND_LANDMARK_COUNT) return false;
  return hand.every(
    (point) =>
      point !== null &&
      typeof point === "object" &&
      Number.isFinite((point as Landmark).x) &&
      Number.isFinite((point as Landmark).y) &&
      Number.isFinite((point as Landmark).z),
  );
}

function distance2(a: Vec2, b: Vec2): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** Palm size: wrist (0) to middle-finger base (9), in image-normalised units. */
export function palmSize(hand: HandLandmarks): number {
  return Math.max(1e-6, distance2(hand[0], hand[9]));
}

/** Distance between thumb tip and index tip, divided by palm size. */
export function pinchRatio(hand: HandLandmarks): number {
  return distance2(hand[4], hand[8]) / palmSize(hand);
}

/** Midpoint between thumb and index tips: the natural pinch pointer. */
export function pinchPoint(hand: HandLandmarks): Vec2 {
  return {
    x: (hand[4].x + hand[8].x) / 2,
    y: (hand[4].y + hand[8].y) / 2,
  };
}

/** Stable pointer while the open palm is used to orbit the camera. */
export function palmCenter(hand: HandLandmarks): Vec2 {
  const indexes = [0, 5, 9, 13, 17] as const;
  let x = 0;
  let y = 0;
  for (const index of indexes) {
    x += hand[index].x;
    y += hand[index].y;
  }
  return { x: x / indexes.length, y: y / indexes.length };
}

/**
 * A finger is extended when its tip is clearly farther from the wrist than its
 * middle joint and its base. This is orientation- and scale-independent.
 */
export function fingerExtended(
  hand: HandLandmarks,
  mcp: number,
  pip: number,
  tip: number,
): boolean {
  const wrist = hand[0];
  const base = distance2(wrist, hand[mcp]);
  const middle = distance2(wrist, hand[pip]);
  const end = distance2(wrist, hand[tip]);
  return end > base * 1.2 && end > middle * 1.12;
}

export function isOpenPalm(hand: HandLandmarks): boolean {
  const index = fingerExtended(hand, 5, 6, 8);
  const middle = fingerExtended(hand, 9, 10, 12);
  const ring = fingerExtended(hand, 13, 14, 16);
  const pinky = fingerExtended(hand, 17, 18, 20);
  return index && middle && ring && pinky;
}

/** All four fingers curled towards the palm; the safety "stop" gesture. */
export function isFist(hand: HandLandmarks): boolean {
  const fingers: Array<[number, number]> = [
    [5, 8],
    [9, 12],
    [13, 16],
    [17, 20],
  ];
  return fingers.every(([mcp, tip]) => {
    const base = distance2(hand[0], hand[mcp]);
    const end = distance2(hand[0], hand[tip]);
    return end < base * 1.08;
  });
}

export interface PinchOptions {
  /** Close hysteresis threshold (strictly below). Default 0.25. */
  close?: number;
  /** Open hysteresis threshold (strictly above). Default 0.35. */
  open?: number;
}

/**
 * Pinch detection with hysteresis: once closed it stays closed until the ratio
 * rises above the open threshold, so a noisy boundary never flickers.
 */
export class PinchDetector {
  private readonly closeThreshold: number;
  private readonly openThreshold: number;
  private closed = false;

  constructor(options: PinchOptions = {}) {
    this.closeThreshold = options.close ?? 0.25;
    this.openThreshold = options.open ?? 0.35;
  }

  update(ratio: number): boolean {
    if (!this.closed && ratio < this.closeThreshold) this.closed = true;
    else if (this.closed && ratio > this.openThreshold) this.closed = false;
    return this.closed;
  }

  reset(): void {
    this.closed = false;
  }

  get isClosed(): boolean {
    return this.closed;
  }
}

/** One Euro filter applied to every landmark coordinate. */
export class LandmarkSmoother {
  private readonly x: OneEuroFilter[] = [];
  private readonly y: OneEuroFilter[] = [];
  private readonly z: OneEuroFilter[] = [];

  constructor(options: OneEuroOptions = {}) {
    for (let index = 0; index < HAND_LANDMARK_COUNT; index += 1) {
      this.x.push(new OneEuroFilter(options));
      this.y.push(new OneEuroFilter(options));
      this.z.push(new OneEuroFilter(options));
    }
  }

  smooth(hand: HandLandmarks, timestampMs: number): Landmark[] {
    const out: Landmark[] = [];
    for (let index = 0; index < HAND_LANDMARK_COUNT; index += 1) {
      const point = hand[index];
      const filtered: Landmark = {
        x: this.x[index].filter(point.x, timestampMs),
        y: this.y[index].filter(point.y, timestampMs),
        z: this.z[index].filter(point.z, timestampMs),
      };
      if (point.visibility !== undefined) filtered.visibility = point.visibility;
      out.push(filtered);
    }
    return out;
  }

  reset(): void {
    for (let index = 0; index < HAND_LANDMARK_COUNT; index += 1) {
      this.x[index].reset();
      this.y[index].reset();
      this.z[index].reset();
    }
  }
}

export { OneEuroFilter, type OneEuroOptions };
