import { describe, expect, it } from "vitest";

import {
  AdaptiveQuality,
  DEFAULT_DEGRADE_AVERAGE_MS,
  DEFAULT_QUALITY_TIER,
  loadStoredQuality,
  normalizeQualityTier,
  QUALITY_STORAGE_KEY,
  resolveQuality,
  saveStoredQuality,
  type QualityState,
  type QualityStorage,
} from "./quality";

describe("adaptive quality policy", () => {
  it("defaults to auto with the clamped device pixel ratio", () => {
    expect(DEFAULT_QUALITY_TIER).toBe("auto");
    const state = resolveQuality("auto", 3);
    expect(state.label).toBe("high");
    expect(state.pixelRatio).toBe(2);
    expect(state.overlays).toBe(true);
    expect(state.antialias).toBe(true);
    expect(resolveQuality("auto", 0.5).pixelRatio).toBe(1);
  });

  it("steps down from resolution to lower pixel ratio to disabled overlays", () => {
    const controller = new AdaptiveQuality({
      devicePixelRatio: 2,
      windowFrames: 4,
      degradeAverageMs: 26,
    });
    expect(controller.state.label).toBe("high");
    expect(controller.state.pixelRatio).toBe(2);

    const slow = 34;
    // The first three samples do not fill a window yet.
    controller.sample(slow);
    controller.sample(slow);
    controller.sample(slow);
    expect(controller.state.label).toBe("high");
    controller.sample(slow);
    expect(controller.state.autoStep).toBe(1);
    expect(controller.state.pixelRatio).toBe(1.5);
    expect(controller.state.overlays).toBe(true);

    for (let i = 0; i < 8; i += 1) controller.sample(slow);
    expect(controller.state.autoStep).toBe(3);
    expect(controller.state.label).toBe("low");
    expect(controller.state.overlays).toBe(false);
    expect(controller.state.pixelRatio).toBe(1.1);

    // The ladder is bounded and stays at its lowest step.
    for (let i = 0; i < 12; i += 1) controller.sample(slow);
    expect(controller.state.autoStep).toBe(3);
  });

  it("ignores background gaps and normal-speed frames", () => {
    const states: QualityState[] = [];
    const controller = new AdaptiveQuality({
      devicePixelRatio: 2,
      windowFrames: 3,
      onChange: (state) => states.push(state),
    });
    controller.sample(16.7);
    controller.sample(16.7);
    controller.sample(16.7);
    expect(controller.state.autoStep).toBe(0);
    expect(states).toHaveLength(0);

    controller.sample(500); // tab hidden/sleep: ignored rather than counted as slow
    controller.sample(16.7);
    controller.sample(16.7);
    controller.sample(16.7);
    expect(controller.state.autoStep).toBe(0);

    // Sustained slow frames still fill a window and degrade once.
    controller.sample(60);
    controller.sample(60);
    controller.sample(60);
    expect(controller.state.autoStep).toBe(1);
    expect(states).toHaveLength(1);
    expect(DEFAULT_DEGRADE_AVERAGE_MS).toBe(26);
  });

  it("notifies once per effective change and supports manual overrides", () => {
    const states: QualityState[] = [];
    const controller = new AdaptiveQuality({
      devicePixelRatio: 2,
      windowFrames: 2,
      degradeAverageMs: 20,
      onChange: (state) => states.push(state),
    });
    controller.sample(30);
    controller.sample(30);
    controller.sample(30);
    controller.sample(30);
    expect(states.map((state) => state.autoStep)).toEqual([1, 2]);

    // Manual high ignores frame samples and restores full resolution/overlays.
    controller.setManual("high");
    const initial = states.length;
    for (let i = 0; i < 10; i += 1) controller.sample(100);
    expect(controller.state.label).toBe("high");
    expect(controller.state.pixelRatio).toBe(2);
    expect(controller.state.overlays).toBe(true);
    expect(states.length).toBe(initial);

    controller.setManual("low");
    expect(controller.state.label).toBe("low");
    expect(controller.state.overlays).toBe(false);
    expect(controller.state.antialias).toBe(false);
    expect(controller.state.pixelRatio).toBe(1.5);

    controller.setManual("medium");
    expect(controller.state.label).toBe("medium");
    expect(controller.state.pixelRatio).toBe(1.25);
    expect(controller.state.overlays).toBe(true);
  });

  it("normalizes unknown persisted values to auto", () => {
    expect(normalizeQualityTier("ultra")).toBe("auto");
    expect(normalizeQualityTier("low")).toBe("low");
    expect(normalizeQualityTier(undefined)).toBe("auto");
  });

  it("loads and saves a manual tier through a storage-like object", () => {
    const values = new Map<string, string>();
    const storage: QualityStorage = {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => {
        values.set(key, value);
      },
    };
    expect(loadStoredQuality(storage)).toBe("auto");
    saveStoredQuality(storage, "medium");
    expect(values.get(QUALITY_STORAGE_KEY)).toBe("medium");
    expect(loadStoredQuality(storage)).toBe("medium");
    values.set(QUALITY_STORAGE_KEY, "ultra");
    expect(loadStoredQuality(storage)).toBe("auto");
    expect(loadStoredQuality(null)).toBe("auto");
  });

  it("treats storage failures as non-fatal", () => {
    const throwing: QualityStorage = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("quota");
      },
    };
    expect(loadStoredQuality(throwing)).toBe("auto");
    expect(() => saveStoredQuality(throwing, "low")).not.toThrow();
    expect(() => saveStoredQuality(null, "high")).not.toThrow();
  });
});
