import { createSceneDocument } from "@jervis/scene";
import { describe, expect, it } from "vitest";

import { buildSceneSummary, MAX_SCENE_SUMMARY_BYTES } from "./sceneSummary";

function byteLength(value: string): number {
  return new TextEncoder().encode(value).length;
}

describe("sceneSummary", () => {
  it("summarises names, types, key params, selection and mode without geometry", () => {
    const document = createSceneDocument();
    document.objects.push({
      id: "obj-1",
      name: "Cube",
      type: "cube",
      params: { sideLength: { value: 50, unit: "mm" } },
      appearance: {
        opacity: 1,
        wireframe: false,
        showVertices: false,
        showEdges: false,
        showDiagonals: false,
      },
      transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    document.objects.push({
      id: "obj-2",
      name: "Möbius band",
      type: "mobius",
      params: {
        width: { value: 40, unit: "mm" },
        radius: { value: 20, unit: "mm" },
      },
      appearance: {
        opacity: 0.5,
        wireframe: false,
        showVertices: false,
        showEdges: false,
        showDiagonals: false,
      },
      transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
      mesh: {
        positions: [1.25, 2.5, 3.75],
        indices: [0, 1, 2],
      },
      createdAt: "2026-01-01T00:00:00.000Z",
    });

    const raw = buildSceneSummary(document, ["obj-1"], "edit");
    const parsed = JSON.parse(raw);
    expect(parsed).toEqual({
      mode: "edit",
      selection: ["Cube"],
      objectCount: 2,
      truncated: false,
      objects: [
        { name: "Cube", type: "cube", params: { sideLength: 50 } },
        {
          name: "Möbius band",
          type: "mobius",
          params: { radius: 20, width: 40 },
          baked: true,
        },
      ],
    });
    expect(raw).not.toContain("1.25");
    expect(raw).not.toContain('"positions"');
    expect(raw).not.toContain('"indices"');
    expect(raw).not.toContain('"appearance"');
    expect(raw).not.toContain('"transform"');
    expect(byteLength(raw)).toBeLessThanOrEqual(MAX_SCENE_SUMMARY_BYTES);
  });

  it("stays within 2 KB when the scene is huge and marks the list truncated", () => {
    const document = createSceneDocument();
    for (let index = 0; index < 200; index += 1) {
      document.objects.push({
        id: `obj-${index}`,
        name: `Very long object name ${index} ${"é".repeat(80)}`,
        type: "cube",
        params: {
          sideLength: { value: index + 0.12345, unit: "mm" },
          [`extra${index}`]: { value: 3, unit: "mm" },
        },
        appearance: {
          opacity: 1,
          wireframe: false,
          showVertices: false,
          showEdges: false,
          showDiagonals: false,
        },
        transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
        mesh: {
          positions: Array.from({ length: 3000 }, (_, i) => i),
          indices: Array.from({ length: 3000 }, (_, i) => i),
        },
        createdAt: "2026-01-01T00:00:00.000Z",
      });
    }
    const selection = document.objects.slice(0, 30).map((object) => object.id);

    const raw = buildSceneSummary(document, selection, "create");
    expect(byteLength(raw)).toBeLessThanOrEqual(MAX_SCENE_SUMMARY_BYTES);
    const parsed = JSON.parse(raw);
    expect(parsed.objectCount).toBe(200);
    expect(parsed.truncated).toBe(true);
    expect(parsed.objects.length).toBeLessThan(200);
    expect(parsed.objects[0].name.length).toBeLessThanOrEqual(64);
    expect(parsed.selection.length).toBeLessThanOrEqual(24);
    expect(raw).not.toContain('"positions"');
    expect(raw).not.toContain('"mesh"');
  });

  it("clips oversized fields and keeps a single huge object in budget", () => {
    const document = createSceneDocument();
    document.objects.push({
      id: "obj-huge",
      name: "😀".repeat(120),
      type: "🦋".repeat(80),
      params: Object.fromEntries(
        Array.from({ length: 30 }, (_, index) => [
          `parameter_${index}_${"😀".repeat(40)}`,
          { value: 12.3456, unit: "mm" as const },
        ]),
      ),
      appearance: {
        opacity: 1,
        wireframe: false,
        showVertices: false,
        showEdges: false,
        showDiagonals: false,
      },
      transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    const raw = buildSceneSummary(document, ["obj-huge"], "create");
    expect(byteLength(raw)).toBeLessThanOrEqual(MAX_SCENE_SUMMARY_BYTES);
    const parsed = JSON.parse(raw);
    expect(parsed.truncated).toBe(false);
    expect(parsed.objectCount).toBe(1);
    expect(parsed.objects).toHaveLength(1);
    expect(Array.from(parsed.objects[0].name as string).length).toBeLessThanOrEqual(64);
    expect(Object.keys(parsed.objects[0].params).length).toBeLessThanOrEqual(12);
  });
});
