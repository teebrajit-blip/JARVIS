// Explicit-mode gesture state machine (architecture section 8.3).
//
//   IDLE --open palm held 400 ms--> ARMED
//   ARMED --palm moves--> ROTATE (camera orbit)
//   ARMED --pinch near a vertex--> GRAB_VERTEX
//   ARMED --pinch elsewhere--> GRAB_OBJECT
//   ARMED --two hands visible--> TWO_HAND
//   any state --hand lost 300 ms / fist--> IDLE
//
// The machine only deals in normalised image coordinates and emits movement
// deltas gated by a dead zone. It never touches the DOM, the scene or Three.js.
import {
  HAND_LANDMARK_COUNT,
  LandmarkSmoother,
  PinchDetector,
  isFist,
  isOpenPalm,
  isValidHand,
  palmCenter,
  pinchPoint,
  pinchRatio,
  type HandLandmarks,
  type Landmark,
  type PinchOptions,
  type Vec2,
} from "./landmarks";
import type { OneEuroOptions } from "./oneEuro";

export type GestureState =
  | "idle"
  | "armed"
  | "rotate"
  | "grab-vertex"
  | "grab-object"
  | "two-hand";

export type GestureTarget = "vertex" | "object";

export interface TwoHandMetrics {
  /** Midpoint between the two hands, normalised image coordinates. */
  midpoint: Vec2;
  /** Current distance between palm centres, normalised image units. */
  distance: number;
  /** Current angle of the line from the first hand to the second, radians. */
  angle: number;
  /** Current distance divided by the distance when TWO_HAND began. */
  ratio: number;
  /** Current angle minus the angle when TWO_HAND began, wrapped to [-π, π]. */
  angleDelta: number;
}

export interface GestureOutput {
  timestamp: number;
  state: GestureState;
  previousState: GestureState;
  /** Number of valid hands visible this frame (0, 1 or 2). */
  handCount: number;
  /** Pointer position in normalised image coordinates, when a hand is present. */
  pointer: Vec2 | null;
  /**
   * Dead-zone-gated movement since the last emitted pointer. Null means "do
   * not move anything this frame" — this is what prevents shaky-hand edits.
   */
  delta: Vec2 | null;
  pinching: boolean;
  pinchRatio: number | null;
  openPalm: boolean;
  fist: boolean;
  twoHand: TwoHandMetrics | null;
}

export interface GestureEngineOptions {
  /** Open palm hold before ARMED. Default 400 ms. */
  armHoldMs?: number;
  /** Hand loss grace before IDLE. Default 300 ms. */
  handLostMs?: number;
  /** Minimum normalised movement before a delta is emitted. Default 0.012. */
  deadZone?: number;
  pinch?: PinchOptions;
  /** Set false to disable landmark smoothing (tests / raw recorded traces). */
  smoothing?: boolean | OneEuroOptions;
  /**
   * Classify a pinch point for ARMED -> GRAB_VERTEX vs GRAB_OBJECT. The app
   * supplies a viewport picker; headless tests can inject a simple rule.
   */
  pinchTarget?: (pointer: Vec2) => GestureTarget;
}

interface TwoHandStart {
  distance: number;
  angle: number;
}

const DEFAULT_ARM_HOLD_MS = 400;
const DEFAULT_HAND_LOST_MS = 300;
const DEFAULT_DEAD_ZONE = 0.012;

function distance(a: Vec2, b: Vec2): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function wrapAngle(angle: number): number {
  const twoPi = Math.PI * 2;
  return ((((angle + Math.PI) % twoPi) + twoPi) % twoPi) - Math.PI;
}

export class GestureEngine {
  private readonly armHoldMs: number;
  private readonly handLostMs: number;
  private readonly deadZone: number;
  private readonly pinchTarget: (pointer: Vec2) => GestureTarget;
  private readonly pinch: PinchDetector;
  private readonly smoother: LandmarkSmoother | null;

  private currentState: GestureState = "idle";
  private previousHandCount = 0;
  private openSince: number | null = null;
  private missingSince: number | null = null;
  private lastEmitted: Vec2 | null = null;
  private twoHandStart: TwoHandStart | null = null;

  constructor(options: GestureEngineOptions = {}) {
    this.armHoldMs = options.armHoldMs ?? DEFAULT_ARM_HOLD_MS;
    this.handLostMs = options.handLostMs ?? DEFAULT_HAND_LOST_MS;
    this.deadZone = options.deadZone ?? DEFAULT_DEAD_ZONE;
    this.pinchTarget = options.pinchTarget ?? (() => "object");
    this.pinch = new PinchDetector(options.pinch);
    this.smoother =
      options.smoothing === false
        ? null
        : new LandmarkSmoother(options.smoothing === true ? {} : options.smoothing);
  }

  get state(): GestureState {
    return this.currentState;
  }

  reset(): void {
    this.currentState = "idle";
    this.previousHandCount = 0;
    this.openSince = null;
    this.missingSince = null;
    this.lastEmitted = null;
    this.twoHandStart = null;
    this.pinch.reset();
    this.smoother?.reset();
  }

  /** Consume one video frame's raw landmarks and advance the state machine. */
  process(rawHands: readonly HandLandmarks[], timestamp: number): GestureOutput {
    const previousState = this.currentState;
    const valid = rawHands
      .filter(isValidHand)
      .slice(0, 2)
      .slice()
      .sort((a, b) => palmCenter(a).x - palmCenter(b).x);

    if (valid.length !== this.previousHandCount) {
      // A hand entering or leaving starts a fresh filter; otherwise the old
      // hand's position would drag the new hand's first frames.
      this.smoother?.reset();
      if (valid.length === 0) this.lastEmitted = null;
    }
    this.previousHandCount = valid.length;

    const hands: HandLandmarks[] =
      this.smoother === null
        ? valid
        : valid.map((hand) => this.smoother!.smooth(hand, timestamp) as Landmark[]);
    const handCount = hands.length;

    if (handCount === 0) {
      return this.handleMissingHands(previousState, timestamp, 0, null, false, null, false, false);
    }

    const primary = hands[0];
    const ratio = pinchRatio(primary);
    const closed = this.pinch.update(ratio);
    const open = isOpenPalm(primary);
    const fist = hands.some((hand) => isFist(hand));
    const pinchAt = pinchPoint(primary);
    const palmAt = palmCenter(primary);

    // The safety stop: a fist releases everything immediately.
    if (fist) {
      this.toIdle();
      return this.output(previousState, timestamp, handCount, palmAt, null, closed, ratio, open, true, null);
    }

    // TWO_HAND requires both hands. One hand disappearing gets the same 300 ms
    // grace as a fully lost hand, then releases.
    if (this.currentState === "two-hand") {
      if (handCount < 2) {
        return this.handleMissingHands(
          previousState,
          timestamp,
          handCount,
          palmAt,
          closed,
          ratio,
          open,
          false,
        );
      }
      this.missingSince = null;
      return this.handleTwoHand(previousState, timestamp, hands, closed, ratio, open);
    }

    this.missingSince = null;

    switch (this.currentState) {
      case "idle": {
        if (handCount === 1 && open && !closed) {
          if (this.openSince === null) this.openSince = timestamp;
          if (timestamp - this.openSince >= this.armHoldMs) {
            this.currentState = "armed";
            this.openSince = null;
            this.lastEmitted = palmAt;
          }
        } else {
          this.openSince = null;
        }
        return this.output(
          previousState,
          timestamp,
          handCount,
          palmAt,
          null,
          closed,
          ratio,
          open,
          fist,
          null,
        );
      }

      case "armed": {
        if (handCount >= 2) {
          return this.enterTwoHand(previousState, timestamp, hands, closed, ratio, open);
        }
        if (closed) {
          return this.enterGrab(previousState, timestamp, pinchAt, closed, ratio, open);
        }
        // After a short hand loss the state survives on grace, but the motion
        // origin was cleared; rebase on the returning hand so the next frame
        // can move again without emitting a jump across the dropout.
        if (this.lastEmitted === null) this.lastEmitted = palmAt;
        if (open && distance(palmAt, this.lastEmitted) >= this.deadZone) {
          const delta = this.moved(palmAt);
          this.currentState = "rotate";
          return this.output(previousState, timestamp, handCount, palmAt, delta, closed, ratio, open, false, null);
        }
        return this.output(previousState, timestamp, handCount, palmAt, null, closed, ratio, open, false, null);
      }

      case "rotate": {
        if (handCount >= 2) {
          return this.enterTwoHand(previousState, timestamp, hands, closed, ratio, open);
        }
        if (closed) {
          return this.enterGrab(previousState, timestamp, pinchAt, closed, ratio, open);
        }
        if (this.lastEmitted === null) this.lastEmitted = palmAt;
        if (distance(palmAt, this.lastEmitted) >= this.deadZone) {
          const delta = this.moved(palmAt);
          return this.output(previousState, timestamp, handCount, palmAt, delta, closed, ratio, open, false, null);
        }
        return this.output(previousState, timestamp, handCount, palmAt, null, closed, ratio, open, false, null);
      }

      case "grab-vertex":
      case "grab-object": {
        if (!closed) {
          // Releasing the pinch returns to the already-armed palm, ready for
          // another grab or an orbit without another 400 ms hold.
          this.currentState = "armed";
          this.lastEmitted = palmAt;
          return this.output(previousState, timestamp, handCount, palmAt, null, false, ratio, open, false, null);
        }
        if (this.lastEmitted === null) this.lastEmitted = pinchAt;
        const delta = distance(pinchAt, this.lastEmitted) >= this.deadZone
          ? this.moved(pinchAt)
          : null;
        return this.output(
          previousState,
          timestamp,
          handCount,
          pinchAt,
          delta,
          true,
          ratio,
          open,
          false,
          null,
        );
      }

  }
  }

  private enterGrab(

    previousState: GestureState,
    timestamp: number,
    point: Vec2,
    closed: boolean,
    ratio: number,
    open: boolean,
  ): GestureOutput {
    const target = this.pinchTarget(point);
    this.currentState = target === "vertex" ? "grab-vertex" : "grab-object";
    this.lastEmitted = point;
    this.twoHandStart = null;
    return this.output(previousState, timestamp, 1, point, null, closed, ratio, open, false, null);
  }

  private enterTwoHand(
    previousState: GestureState,
    timestamp: number,
    hands: readonly HandLandmarks[],
    closed: boolean,
    ratio: number,
    open: boolean,
  ): GestureOutput {
    const start = this.twoHandMetrics(hands, null);
    this.twoHandStart = { distance: Math.max(1e-6, start.distance), angle: start.angle };
    this.currentState = "two-hand";
    this.lastEmitted = start.midpoint;
    return this.output(previousState, timestamp, hands.length, start.midpoint, null, closed, ratio, open, false, start);
  }

  private handleTwoHand(
    previousState: GestureState,
    timestamp: number,
    hands: readonly HandLandmarks[],
    closed: boolean,
    ratio: number,
    open: boolean,
  ): GestureOutput {
    const metrics = this.twoHandMetrics(hands, this.twoHandStart);
    return this.output(previousState, timestamp, hands.length, metrics.midpoint, null, closed, ratio, open, false, metrics);
  }

  private twoHandMetrics(hands: readonly HandLandmarks[], start: TwoHandStart | null): TwoHandMetrics {
    const first = palmCenter(hands[0]);
    const second = palmCenter(hands[1]);
    const midpoint = { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 };
    const distanceNow = Math.max(1e-6, distance(first, second));
    const angle = Math.atan2(second.y - first.y, second.x - first.x);
    return {
      midpoint,
      distance: distanceNow,
      angle,
      ratio: start ? distanceNow / Math.max(1e-6, start.distance) : 1,
      angleDelta: start ? wrapAngle(angle - start.angle) : 0,
    };
  }

  private handleMissingHands(
    previousState: GestureState,
    timestamp: number,
    handCount: number,
    pointer: Vec2 | null,
    closed: boolean,
    ratio: number | null,
    open: boolean,
    fist: boolean,
  ): GestureOutput {
    if (this.currentState === "idle") {
      this.openSince = null;
      return this.output(previousState, timestamp, handCount, pointer, null, closed, ratio, open, fist, null);
    }
    if (this.missingSince === null) this.missingSince = timestamp;
    if (timestamp - this.missingSince >= this.handLostMs) {
      this.toIdle();
      return this.output(previousState, timestamp, handCount, pointer, null, false, ratio, open, false, null);
    }
    return this.output(previousState, timestamp, handCount, pointer, null, closed, ratio, open, fist, null);
  }

  private moved(point: Vec2): Vec2 | null {
    const previous = this.lastEmitted ?? point;
    const dx = point.x - previous.x;
    const dy = point.y - previous.y;
    this.lastEmitted = point;
    if (Math.hypot(dx, dy) < this.deadZone) return null;
    return { x: dx, y: dy };
  }

  private toIdle(): void {
    this.currentState = "idle";
    this.openSince = null;
    this.missingSince = null;
    this.lastEmitted = null;
    this.twoHandStart = null;
    this.pinch.reset();
  }

  private output(
    previousState: GestureState,
    timestamp: number,
    handCount: number,
    pointer: Vec2 | null,
    delta: Vec2 | null,
    pinching: boolean,
    ratio: number | null,
    openPalm: boolean,
    fist: boolean,
    twoHand: TwoHandMetrics | null,
  ): GestureOutput {
    return {
      timestamp,
      state: this.currentState,
      previousState,
      handCount,
      pointer,
      delta,
      pinching,
      pinchRatio: ratio,
      openPalm,
      fist,
      twoHand,
    };
  }
}

export { HAND_LANDMARK_COUNT };
