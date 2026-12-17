// Convert the vision state machine's output into the same InputEvent shape
// used by mouse, touch and touchpad. Downstream code never needs to know which
// device produced an event.
import {
  inputEvent,
  type InputEvent,
  type InputTarget,
  type Ray,
} from "@jervis/interaction";

import type { GestureOutput, GestureState } from "./gesture";
import type { Vec2 } from "./landmarks";

export interface GestureInputContext {
  /** Target picked when a grab starts this frame. */
  target?: InputTarget | null;
  /** Camera ray through a normalised pointer, in world space. */
  rayFor?: (pointer: Vec2) => Ray | undefined;
  /** Multiplier applied to normalised deltas (default 1). */
  deltaScale?: number;
}

function isGrab(state: GestureState): boolean {
  return state === "grab-vertex" || state === "grab-object";
}

/**
 * Stateful adapter that remembers the active grab target between frames so
 * grab-move and grab-end events always carry the target from grab-start.
 */
export class GestureInputAdapter {
  private previousOutput: GestureOutput | null = null;
  private activeTarget: InputTarget | null = null;

  reset(): void {
    this.previousOutput = null;
    this.activeTarget = null;
  }

  update(output: GestureOutput, context: GestureInputContext = {}): InputEvent[] {
    const previous = this.previousOutput;
    const events: InputEvent[] = [];
    const scale = context.deltaScale ?? 1;
    const timestamp = output.timestamp;
    const ray = output.pointer && context.rayFor ? context.rayFor(output.pointer) : undefined;
    const grabNow = isGrab(output.state) && output.pinching;

    const wasGrabbing = previous !== null && isGrab(previous.state) && previous.pinching;
    const previousState = previous?.state ?? "idle";
    const grabStartedNow =
      grabNow &&
      (!wasGrabbing || previousState !== output.state || this.activeTarget === null);

    if (grabStartedNow) {
      this.activeTarget = context.target ?? null;
      if (this.activeTarget) {
        events.push(
          inputEvent("gesture", "grab-start", timestamp, {
            target: this.activeTarget,
            ray,
          }),
        );
      }
    }

    if (grabNow && wasGrabbing && !grabStartedNow && output.delta && this.activeTarget) {
      events.push(
        inputEvent("gesture", "grab-move", timestamp, {
          target: this.activeTarget,
          delta: [output.delta.x * scale, output.delta.y * scale, 0],
          ray,
        }),
      );
    }

    if (!grabNow && wasGrabbing && this.activeTarget) {
      events.push(
        inputEvent("gesture", "grab-end", timestamp, {
          target: this.activeTarget,
          ray,
        }),
      );
      this.activeTarget = null;
    }

    if (output.state === "rotate" && output.delta) {
      events.push(
        inputEvent("gesture", "orbit", timestamp, {
          delta: [output.delta.x * scale, output.delta.y * scale, 0],
          ray,
        }),
      );
    }

    // Any transition away from grab while a target is still held must not
    // leave a stale target for the next grab.
    if (!grabNow && this.activeTarget && !wasGrabbing) this.activeTarget = null;

    this.previousOutput = output;
    return events;
  }
}
