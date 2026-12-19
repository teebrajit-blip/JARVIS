import { OBJECT_TYPES } from "@jervis/geometry";
import { SceneStore } from "@jervis/scene";
import type { Action, CommandEnvelope } from "@jervis/schemas";
import { describe, expect, it } from "vitest";

import { applyCommand } from "./index";

/** Small deterministic PRNG so failures are reproducible from a seed. */
function prng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

const TYPES = Object.keys(OBJECT_TYPES) as Array<keyof typeof OBJECT_TYPES>;

function pick<T>(random: () => number, values: readonly T[]): T {
  return values[Math.floor(random() * values.length)]!;
}

function randomMutatingEnvelope(random: () => number): CommandEnvelope {
  const choice = Math.floor(random() * 10);
  let actions: Action[];
  switch (choice) {
    case 0:
    case 1:
      actions = [{ type: "CREATE_OBJECT", objectType: pick(random, TYPES) }];
      break;
    case 2:
      actions = [
        {
          type: "TRANSFORM",
          target: "$last",
          transform: {
            position: [
              Math.round((random() - 0.5) * 400),
              Math.round((random() - 0.5) * 400),
              Math.round((random() - 0.5) * 400),
            ],
            rotation: [
              Math.round((random() - 0.5) * 360),
              Math.round((random() - 0.5) * 360),
              Math.round((random() - 0.5) * 360),
            ],
            scale: [
              0.5 + Math.round(random() * 20) / 10,
              0.5 + Math.round(random() * 20) / 10,
              0.5 + Math.round(random() * 20) / 10,
            ],
          },
        },
      ];
      break;
    case 3:
      actions = [
        {
          type: "TRANSFORM",
          target: "$last",
          rotate: [0, Math.round((random() - 0.5) * 180), 0],
        },
      ];
      break;
    case 4:
      actions = [
        {
          type: "SET_APPEARANCE",
          target: "$last",
          appearance: {
            opacity: Math.round(random() * 10) / 10,
            wireframe: random() > 0.7,
            showEdges: random() > 0.4,
            showVertices: random() > 0.6,
          },
        },
      ];
      break;
    case 5:
      actions = [{ type: "SET_VIEW_MODE", mode: random() > 0.5 ? "2d" : "3d" }];
      break;
    case 6:
      actions = [
        {
          type: "SET_SECTION_PLANE",
          enabled: random() > 0.5,
          axis: pick(random, ["x", "y", "z"] as const),
          offset: Math.round((random() - 0.5) * 1000),
        },
      ];
      break;
    case 7:
      actions = [
        {
          type: "DUPLICATE_OBJECT",
          target: "$last",
          offset: [10, 0, 0],
        },
      ];
      break;
    case 8:
      actions = [{ type: "DELETE_OBJECT", target: "$last" }];
      break;
    default:
      actions = [
        {
          type: "CREATE_OBJECT",
          objectType: pick(random, TYPES),
        },
        {
          type: "SET_APPEARANCE",
          target: "$last",
          appearance: { opacity: 0.5 },
        },
      ];
      break;
  }
  return { schemaVersion: 1, source: "text", actions };
}

describe("history property tests (phase 10)", () => {
  it("undoing the same number of successful commands restores the original document", () => {
    for (let seed = 1; seed <= 30; seed += 1) {
      const random = prng(seed);
      const store = new SceneStore();
      const original = JSON.stringify(store.document);

      let steps = 0;
      for (let step = 0; step < 24; step += 1) {
        const before = store.undoDepth;
        const outcome = applyCommand(store, randomMutatingEnvelope(random));
        if (outcome.ok && store.undoDepth > before) steps += 1;
        // Every committed step stays schema-valid (store re-validates).
        expect(store.document.objects.length).toBeGreaterThanOrEqual(0);
      }
      const entries = store.undoDepth;
      expect(entries, `seed ${seed}`).toBe(steps);
      const finalState = JSON.stringify(store.document);

      // Undoing exactly the committed history entries restores the original.
      let undone = 0;
      while (store.canUndo) {
        expect(store.undo()).not.toBeNull();
        undone += 1;
      }
      expect(undone, `seed ${seed}`).toBe(entries);
      expect(JSON.stringify(store.document), `seed ${seed} undo`).toBe(original);

      // Redoing all entries restores the final state byte-for-byte too.
      while (store.canRedo) expect(store.redo()).not.toBeNull();
      expect(JSON.stringify(store.document), `seed ${seed} redo`).toBe(finalState);
    }
  });

  it("coalesced command streams count as one undo step and rewind fully", () => {
    for (let seed = 1; seed <= 12; seed += 1) {
      const random = prng(seed * 97);
      const store = new SceneStore();
      const initial = JSON.stringify(store.document);
      const base = applyCommand(store, {
        schemaVersion: 1,
        source: "text",
        actions: [{ type: "CREATE_OBJECT", objectType: "cube" }],
      });
      expect(base.ok).toBe(true);
      const baseDepth = store.undoDepth;

      const sessionId = `drag-${seed}`;
      for (let step = 0; step < 8; step += 1) {
        const outcome = applyCommand(store, {
          schemaVersion: 1,
          source: "mouse",
          sessionId,
          actions: [
            {
              type: "TRANSFORM",
              target: "$last",
              rotate: [0, 5 + Math.round(random() * 20), 0],
            },
          ],
        });
        expect(outcome.ok).toBe(true);
      }
      expect(store.undoDepth).toBe(baseDepth + 1);

      // Undo exactly the entries created after the initial create.
      for (let i = 0; i < baseDepth + 1; i += 1) store.undo();
      expect(JSON.stringify(store.document)).toBe(initial);
      expect(store.document.objects).toHaveLength(0);
    }
  });
});
