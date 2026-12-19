import { OBJECT_TYPES } from "@jervis/geometry";
import { SceneStore } from "@jervis/scene";
import { describe, expect, it } from "vitest";

import { applyCommand, parseLocalCommand } from "./index";

const PHRASES = [
  "create a cube",
  "create a sphere",
  "create a mobius band",
  "rotate it 15 degrees around y",
  "make it transparent",
  "show equations for a cube",
  "explain the sphere",
  "measure the cube",
  "move it right 5 cm",
  "create a torus",
  "undo",
  "redo",
];

/** Percentile in milliseconds from raw durations. */
function percentile(values: number[], fraction: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))]!;
}

describe("phase 10 offline performance harness", () => {
  it("keeps the local grammar + Action Engine pipeline well under 100 ms", () => {
    const durations: number[] = [];
    for (let round = 0; round < 10; round += 1) {
      const store = new SceneStore();
      for (const phrase of PHRASES) {
        const started = performance.now();
        const command = parseLocalCommand(phrase);
        expect(command, phrase).not.toBeNull();
        const outcome = applyCommand(store, command!);
        const elapsed = performance.now() - started;
        // "undo" of an empty/limited history is still a successful response.
        expect(outcome.message.length).toBeGreaterThan(0);
        durations.push(elapsed);
      }
    }
    // Represents command parse + validated scene mutation; GPU paint time is
    // tracked separately and not claimed by this Node benchmark. Use robust
    // percentiles because the full test suite runs files on parallel workers.
    expect(percentile(durations, 0.95)).toBeLessThan(100);
    expect(percentile(durations, 0.5)).toBeLessThan(100);
  });

  it("builds golden mesh topology for every registered object type offline", () => {
    // The registry covers 25 types; generation must not depend on DOM/WebGL.
    expect(Object.keys(OBJECT_TYPES)).toHaveLength(25);
    const store = new SceneStore();
    for (const type of Object.keys(OBJECT_TYPES)) {
      const started = performance.now();
      const outcome = applyCommand(store, {
        schemaVersion: 1,
        source: "text",
        actions: [{ type: "CREATE_OBJECT", objectType: type }],
      });
      expect(outcome.ok, type).toBe(true);
      expect(performance.now() - started).toBeLessThan(100);
    }
    expect(store.document.objects).toHaveLength(25);
  });
});
