// @jervis/interaction — input normalisation, ownership leases and pointer
// helpers. Phase 4 covers mouse, touchpad and touch; phase 6 feeds gestures
// through the same InputEvent shape.
//
// Every device produces the same event shape, and each controllable resource
// has at most one owner: direct manipulation (mouse/touch/touchpad) > gesture >
// voice. Keeping this logic pure (no DOM, no Three.js) makes it testable and
// lets the renderer, app and gesture worker share it.

export type InputSource = "mouse" | "touchpad" | "touch" | "gesture" | "voice";

export type InputKind =
  | "pointer-move"
  | "grab-start"
  | "grab-move"
  | "grab-end"
  | "orbit"
  | "pan"
  | "zoom"
  | "select";

export type Vec3 = [number, number, number];

/** 2D tools snap positions to a 10 mm grid, matching the viewport grid. */
export const GRID_SNAP_MM = 10;

/** Round a millimetre coordinate to the nearest grid multiple. */
export function snapToGrid(value: number, step = GRID_SNAP_MM): number {
  if (!Number.isFinite(value) || !Number.isFinite(step) || step <= 0) return value;
  return Math.round(value / step) * step;
}

export interface Ray {
  origin: Vec3;
  direction: Vec3;
}

export interface InputTarget {
  objectId: string;
  vertexIndex?: number;
}

/** The common event every input device is normalised to. */
export interface InputEvent {
  source: InputSource;
  kind: InputKind;
  target?: InputTarget;
  delta?: Vec3;
  ray?: Ray;
  timestamp: number;
}

/** Direct manipulation outranks gesture, which outranks voice. */
export const SOURCE_PRIORITY: Readonly<Record<InputSource, number>> = {
  mouse: 4,
  touch: 4,
  touchpad: 3,
  gesture: 2,
  voice: 1,
};

/** A camera lease, an object lease or a specific vertex lease. */
export type Resource = "camera" | `object:${string}` | `vertex:${string}`;

export interface Lease {
  resource: Resource;
  owner: InputSource;
  acquiredAt: number;
  renewedAt: number;
}

export interface LeaseManagerOptions {
  /** A lease expires after this much silence (a lost hand tracker, a stuck pointer). */
  timeoutMs?: number;
}

/**
 * One owner per resource. A higher-priority source may take a lease from a
 * lower-priority one; equal priorities never steal from each other.
 */
export class LeaseManager {
  private readonly leases = new Map<Resource, Lease>();
  private readonly timeoutMs: number;

  constructor(options: LeaseManagerOptions = {}) {
    this.timeoutMs = options.timeoutMs ?? 300;
  }

  /** Try to take or renew a lease. Returns false when another owner holds it. */
  request(resource: Resource, owner: InputSource, now: number): boolean {
    this.sweep(now);
    const current = this.leases.get(resource);

    if (current && current.owner !== owner) {
      if (SOURCE_PRIORITY[owner] <= SOURCE_PRIORITY[current.owner]) return false;
      this.leases.delete(resource);
    }

    const existing = this.leases.get(resource);
    if (existing && existing.owner === owner) {
      existing.renewedAt = now;
      return true;
    }

    this.leases.set(resource, {
      resource,
      owner,
      acquiredAt: now,
      renewedAt: now,
    });
    return true;
  }

  /** Renew a lease only while the same owner still holds it. */
  renew(resource: Resource, owner: InputSource, now: number): boolean {
    const current = this.leases.get(resource);
    if (!current || current.owner !== owner) return false;
    current.renewedAt = now;
    return true;
  }

  release(resource: Resource, owner: InputSource): boolean {
    const current = this.leases.get(resource);
    if (!current || current.owner !== owner) return false;
    this.leases.delete(resource);
    return true;
  }

  /** The current owner, after expiring silent leases. */
  owner(resource: Resource, now = Date.now()): InputSource | undefined {
    this.sweep(now);
    return this.leases.get(resource)?.owner;
  }

  /** Drop every lease the given source owns (a pointer cancel or lost hand). */
  releaseAll(owner: InputSource): void {
    for (const [resource, lease] of this.leases) {
      if (lease.owner === owner) this.leases.delete(resource);
    }
  }

  /** Expire leases that have not been renewed within the timeout. */
  sweep(now: number): void {
    for (const [resource, lease] of this.leases) {
      if (now - lease.renewedAt > this.timeoutMs) this.leases.delete(resource);
    }
  }

  get size(): number {
    return this.leases.size;
  }
}

export interface PointerSample {
  x: number;
  y: number;
  time: number;
}

export interface PointerDelta {
  dx: number;
  dy: number;
  distance: number;
}

/** Screen-space finger/pointer movement. */
export function pointerDelta(from: PointerSample, to: PointerSample): PointerDelta {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  return { dx, dy, distance: Math.hypot(dx, dy) };
}

/**
 * A press/release that barely moved is a click (select); anything larger is a
 * drag (orbit or rotate). Five pixels matches the phase 3 picking threshold.
 */
export function isClick(
  from: PointerSample,
  to: PointerSample,
  threshold = 5,
): boolean {
  return pointerDelta(from, to).distance <= threshold;
}

/**
 * Convert a selected-object drag into relative Euler degrees: horizontal
 * movement yaws around Y, vertical movement pitches around X. Turn sensitivity
 * is deliberately modest so a 300 px drag is roughly a half turn.
 */
export function rotationFromDrag(
  dx: number,
  dy: number,
  degreesPerPixel = 0.45,
): Vec3 {
  return [dy * degreesPerPixel, dx * degreesPerPixel, 0];
}

/** Scale factors below 1 shrink; the engine rejects zero or negative values. */
export function clampScaleFactor(factor: number, min = 0.01, max = 100): number {
  if (!Number.isFinite(factor)) return 1;
  return Math.min(max, Math.max(min, factor));
}

/** Convenience factory for tests and input adapters. */
export function inputEvent(
  source: InputSource,
  kind: InputKind,
  timestamp: number,
  extra: Omit<Partial<InputEvent>, "source" | "kind" | "timestamp"> = {},
): InputEvent {
  return { source, kind, timestamp, ...extra };
}
