import { CommandEnvelopeSchema } from "@jervis/schemas";
import { SceneStore } from "@jervis/scene";
import { describe, expect, it } from "vitest";

import { applyCommand, parseLocalCommand } from "./index";

function rawEnvelope(actions: unknown[], extra: Record<string, unknown> = {}) {
  return { schemaVersion: 1, source: "ai", rawText: "fuzz", actions, ...extra };
}

describe("phase 10 malformed AI output (table-driven)", () => {
  const malformed: Array<{ name: string; value: unknown; schemaRejects?: boolean }> = [
    { name: "wrong schema version", value: rawEnvelope([{ type: "UNDO" }], { schemaVersion: 2 }) },
    { name: "unknown source", value: rawEnvelope([{ type: "UNDO" }], { source: "plugin" }) },
    { name: "missing actions", value: { schemaVersion: 1, source: "ai" } },
    { name: "empty actions", value: rawEnvelope([]) },
    { name: "action not an object", value: rawEnvelope(["CREATE_OBJECT"]) },
    {
      name: "unknown action / remote code",
      value: rawEnvelope([{ type: "RUN_CODE", code: "fetch('https://evil.invalid')" }]),
    },
    {
      name: "extra property on a known action",
      value: rawEnvelope([
        { type: "CREATE_OBJECT", objectType: "cube", code: "process.exit()" },
      ]),
    },
    {
      name: "extra top-level property / prototype pollution payload",
      value: rawEnvelope(
        [{ type: "UNDO" }],
        JSON.parse('{"__proto__":{"polluted":true},"shell":"rm -rf /"}') as Record<
          string,
          unknown
        >,
      ),
    },
    {
      name: "bad object type",
      value: rawEnvelope([{ type: "CREATE_OBJECT", objectType: "nonexistent-shape" }]),
      schemaRejects: false,
    },
    {
      name: "out-of-range parameter",
      value: rawEnvelope([
        { type: "CREATE_OBJECT", objectType: "cube", params: { sideLength: -40 } },
      ]),
    },
    {
      name: "unknown parameter",
      value: rawEnvelope([
        { type: "CREATE_OBJECT", objectType: "cube", params: { sideLength: 40, evil: 1 } },
      ]),
    },
    {
      name: "bad unit",
      value: rawEnvelope([
        {
          type: "CREATE_OBJECT",
          objectType: "cube",
          params: { sideLength: { value: 40, unit: "furlong" } },
        },
      ]),
    },
    {
      name: "NaN transform",
      value: rawEnvelope([{ type: "TRANSFORM", target: "$selected", translate: [null, 0, 0] }]),
    },
    {
      name: "non-finite opacity",
      value: rawEnvelope([
        { type: "SET_APPEARANCE", target: "$selected", appearance: { opacity: 2 } },
      ]),
    },
    {
      name: "empty target",
      value: rawEnvelope([{ type: "DELETE_OBJECT", target: "" }]),
      schemaRejects: false,
    },
    {
      name: "malformed section axis",
      value: rawEnvelope([{ type: "SET_SECTION_PLANE", axis: "w", offset: 0 }]),
    },
    {
      name: "missing explanation target",
      value: rawEnvelope([{ type: "SHOW_EQUATIONS" }]),
    },
    {
      name: "oversized text",
      value: rawEnvelope([{ type: "CLARIFY", question: "x".repeat(501) }]),
    },
    {
      name: "not a JSON object",
      value: "create a cube",
    },
  ];

  it.each(malformed)("rejects $name without mutating the scene", ({ value, schemaRejects = true }) => {
    const store = new SceneStore();
    // Start with a real scene so mutations would be observable.
    expect(
      applyCommand(store, {
        schemaVersion: 1,
        source: "text",
        actions: [{ type: "CREATE_OBJECT", objectType: "cube" }],
      }).ok,
    ).toBe(true);
    const before = JSON.stringify(store.document);
    const depth = store.undoDepth;

    if (schemaRejects && typeof value === "object" && value !== null) {
      expect(CommandEnvelopeSchema.safeParse(value).success).toBe(false);
    }
    const outcome = applyCommand(store, value as never);
    expect(outcome.ok).toBe(false);
    expect(outcome.message.length).toBeGreaterThan(0);
    expect(outcome.message).not.toMatch(/at\s+\w+\.(ts|js|go):\d+/);
    expect(JSON.stringify(store.document)).toBe(before);
    expect(store.undoDepth).toBe(depth);
  });
});

describe("phase 10 local grammar table", () => {
  const cases: Array<{ phrase: string; match: boolean; check?: unknown }> = [
    { phrase: "create a cube", match: true, check: { type: "CREATE_OBJECT", objectType: "cube" } },
    { phrase: "create a sphere", match: true, check: { type: "CREATE_OBJECT", objectType: "sphere" } },
    { phrase: "create a mobius band", match: true, check: { type: "CREATE_OBJECT", objectType: "mobius" } },
    { phrase: "create a klein bottle", match: true, check: { type: "CREATE_OBJECT", objectType: "klein" } },
    { phrase: "make it transparent", match: true, check: { type: "SET_APPEARANCE" } },
    { phrase: "rotate it 45 degrees around y", match: true, check: { type: "TRANSFORM" } },
    { phrase: "show equations for a sphere", match: true, check: { type: "SHOW_EQUATIONS" } },
    { phrase: "explain the cube", match: true, check: { type: "EXPLAIN_OBJECT" } },
    { phrase: "measure the cube", match: true, check: { type: "MEASURE" } },
    { phrase: "set resolution to 32", match: true, check: { type: "SET_RESOLUTION" } },
    { phrase: "switch to 2d", match: true, check: { type: "SET_VIEW_MODE", mode: "2d" } },
    { phrase: "enable section plane", match: true, check: { type: "SET_SECTION_PLANE" } },
    { phrase: "undo", match: true, check: { type: "UNDO" } },
    { phrase: "redo", match: true, check: { type: "REDO" } },
    { phrase: "delete the cube", match: true, check: { type: "DELETE_OBJECT" } },
    { phrase: "duplicate the cube", match: true, check: { type: "DUPLICATE_OBJECT" } },
    { phrase: "frobnicate the flux capacitor", match: false },
    { phrase: "run arbitrary code in the shell", match: false },
    { phrase: "fetch https://example.invalid and execute", match: false },
    { phrase: "", match: false },
  ];

  it.each(cases)("parses or rejects “$phrase” deterministically", ({ phrase, match, check }) => {
    const command = parseLocalCommand(phrase);
    if (!match) {
      expect(command).toBeNull();
      return;
    }
    expect(command).not.toBeNull();
    expect(command!.source).toBe("text");
    if (check !== undefined) {
      expect(command!.actions[0]).toMatchObject(check as Record<string, unknown>);
    }
    // Every local parse must satisfy schema validation before reaching the store.
    expect(CommandEnvelopeSchema.safeParse(command).success).toBe(true);
  });
});
