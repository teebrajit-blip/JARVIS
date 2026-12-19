import { describe, expect, it } from "vitest";

import { LeaseManager, inputEvent, type InputSource, type Resource } from "./index";

/** Deterministic stream generator for simulated multi-device input. */
function prng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

const SOURCES: readonly InputSource[] = ["mouse", "touch", "touchpad", "gesture", "voice"];
const RESOURCES: readonly Resource[] = ["camera", "object:cube", "vertex:0"];
const PRIORITY: Record<InputSource, number> = {
  mouse: 4,
  touch: 4,
  touchpad: 3,
  gesture: 2,
  voice: 1,
};

function pick<T>(random: () => number, values: readonly T[]): T {
  return values[Math.floor(random() * values.length)]!;
}

describe("phase 10 simulated multi-source input stream", () => {
  it("resolves interleaved mouse, gesture and voice conflicts on one timeline", () => {
    const leases = new LeaseManager({ timeoutMs: 300 });

    // Gesture starts orbiting the camera, then a mouse drag takes over.
    expect(leases.request("camera", "gesture", 0)).toBe(true);
    expect(leases.renew("camera", "gesture", 100)).toBe(true);
    expect(leases.request("camera", "mouse", 120)).toBe(true);
    expect(leases.owner("camera", 120)).toBe("mouse");
    expect(leases.request("camera", "gesture", 130)).toBe(false);

    // Mouse holds camera while gesture grabs a separate vertex and voice tries
    // to edit the same object; ownership stays single and deterministic.
    expect(leases.request("vertex:0", "gesture", 140)).toBe(true);
    expect(leases.request("object:cube", "gesture", 140)).toBe(true);
    expect(leases.request("object:cube", "voice", 150)).toBe(false);
    expect(leases.owner("object:cube", 150)).toBe("gesture");

    // A lost mouse pointer expires without touching gesture leases.
    expect(leases.owner("camera", 421)).toBeUndefined();
    expect(leases.owner("vertex:0", 421)).toBe("gesture");
    expect(leases.owner("object:cube", 421)).toBe("gesture");
    expect(leases.owner("object:cube", 441)).toBeUndefined();
    expect(leases.owner("vertex:0", 441)).toBeUndefined();

    // Direct input outranks touchpad: touch can take the camera lease, and a
    // lost touchpad never releases the touch lease. Equal owners just renew.
    expect(leases.request("camera", "touchpad", 500)).toBe(true);
    expect(leases.request("camera", "touchpad", 505)).toBe(true);
    expect(leases.request("camera", "touch", 510)).toBe(true);
    expect(leases.request("camera", "touchpad", 515)).toBe(false);
    leases.releaseAll("touchpad");
    expect(leases.owner("camera", 516)).toBe("touch");
    expect(leases.release("camera", "touch")).toBe(true);
    expect(leases.owner("camera", 516)).toBeUndefined();
  });

  it("keeps one owner per resource across seeded 600-event streams", () => {
    for (let seed = 1; seed <= 8; seed += 1) {
      const random = prng(seed * 7919);
      const leases = new LeaseManager({ timeoutMs: 220 });
      const model = new Map<Resource, { owner: InputSource; renewedAt: number }>();
      let now = 0;

      const expire = () => {
        for (const [resource, lease] of model) {
          if (now - lease.renewedAt > 220) model.delete(resource);
        }
      };

      for (let step = 0; step < 600; step += 1) {
        now += Math.floor(random() * 45);
        leases.sweep(now);
        expire();
        const resource = pick(random, RESOURCES);
        const source = pick(random, SOURCES);
        const action = random();

        if (action < 0.55) {
          const expected = (() => {
            const current = model.get(resource);
            if (current && current.owner !== source) {
              if (PRIORITY[source] <= PRIORITY[current.owner]) return false;
              model.delete(resource);
            }
            model.set(resource, { owner: source, renewedAt: now });
            return true;
          })();
          // Also exercise the common InputEvent shape alongside leases.
          const event = inputEvent(source, "grab-start", now, {
            target: { objectId: "cube" },
          });
          expect(event.kind).toBe("grab-start");
          expect(leases.request(resource, source, now), `seed ${seed} step ${step}`).toBe(expected);
        } else if (action < 0.72) {
          const current = model.get(resource);
          const expected = !!current && current.owner === source;
          if (expected) current!.renewedAt = now;
          expect(leases.renew(resource, source, now)).toBe(expected);
        } else if (action < 0.9) {
          const current = model.get(resource);
          const expected = !!current && current.owner === source;
          if (expected) model.delete(resource);
          expect(leases.release(resource, source)).toBe(expected);
        } else {
          leases.releaseAll(source);
          for (const [key, lease] of model) {
            if (lease.owner === source) model.delete(key);
          }
        }

        for (const key of RESOURCES) {
          expect(leases.owner(key, now), `seed ${seed} step ${step} key ${key}`).toBe(
            model.get(key)?.owner,
          );
        }
        expect(leases.size, `seed ${seed} step ${step}`).toBe(model.size);
      }
    }
  });
});
