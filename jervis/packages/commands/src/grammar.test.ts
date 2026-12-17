import { CommandEnvelopeSchema } from "@jervis/schemas";
import { describe, expect, it } from "vitest";

import { normalise, parseLocalCommand } from "./index";

function parse(text: string) {
  const command = parseLocalCommand(text);
  expect(command, `expected a match for “${text}”`).not.toBeNull();
  expect(CommandEnvelopeSchema.safeParse(command).success).toBe(true);
  expect(command?.source).toBe("text");
  return command!;
}

describe("normalise", () => {
  it("lowercases, folds accents, and converts number words", () => {
    expect(normalise("Create a Möbius band of side FIVE cm!")).toBe(
      "create a mobius band of side 5 cm",
    );
    expect(normalise("twenty five millimetres")).toBe("25 mm");
  });
});

describe("local grammar: create", () => {
  it("creates a cube from the canonical phrase", () => {
    const command = parse("create a cube");
    expect(command.actions).toEqual([{ type: "CREATE_OBJECT", objectType: "cube" }]);
    expect(command.rawText).toBe("create a cube");
  });

  it("parses a size with an explicit unit", () => {
    const command = parse("create a cube of side 5 cm");
    expect(command.actions[0]).toEqual({
      type: "CREATE_OBJECT",
      objectType: "cube",
      params: { sideLength: { value: 5, unit: "cm" } },
    });
  });

  it("parses a leading size", () => {
    const command = parse("create a 5 cm cube");
    expect(command.actions[0]).toMatchObject({
      type: "CREATE_OBJECT",
      objectType: "cube",
      params: { sideLength: { value: 5, unit: "cm" } },
    });
  });

  it("understands number words", () => {
    const command = parse("create a cube of side five cm");
    expect(command.actions[0]).toMatchObject({
      params: { sideLength: { value: 5, unit: "cm" } },
    });
  });

  it("parses several parameters by keyword", () => {
    const command = parse("create a cylinder radius 5 cm height 10 cm");
    expect(command.actions[0]).toMatchObject({
      type: "CREATE_OBJECT",
      objectType: "cylinder",
      params: {
        radius: { value: 5, unit: "cm" },
        height: { value: 10, unit: "cm" },
      },
    });
  });

  it("prefers the longest keyword (tube radius over radius)", () => {
    const command = parse("create a torus with tube radius 2 cm");
    expect(command.actions[0]).toMatchObject({
      params: { tubeRadius: { value: 2, unit: "cm" } },
    });
  });

  it("finds accented type names", () => {
    const command = parse("create a Möbius band");
    expect(command.actions[0]).toMatchObject({ type: "CREATE_OBJECT", objectType: "mobius" });
  });

  it("ignores sentence punctuation", () => {
    expect(parse("Create a cube.").actions[0]).toMatchObject({
      type: "CREATE_OBJECT",
      objectType: "cube",
    });
    expect(parse("undo!").actions).toEqual([{ type: "UNDO" }]);
  });

  it("accepts a bare object name", () => {
    expect(parse("cube").actions[0]).toMatchObject({
      type: "CREATE_OBJECT",
      objectType: "cube",
    });
  });

  it("carries appearance into creation", () => {
    expect(parse("create a transparent cube").actions[0]).toMatchObject({
      type: "CREATE_OBJECT",
      objectType: "cube",
      appearance: { opacity: 0.5 },
    });
  });
});

describe("local grammar: history and deletion", () => {
  it("maps undo phrases", () => {
    expect(parse("undo").actions).toEqual([{ type: "UNDO" }]);
    expect(parse("undo that").actions).toEqual([{ type: "UNDO" }]);
  });

  it("maps redo phrases", () => {
    expect(parse("redo").actions).toEqual([{ type: "REDO" }]);
  });

  it("deletes a named object", () => {
    expect(parse("delete the cube").actions).toEqual([
      { type: "DELETE_OBJECT", target: "cube" },
    ]);
  });

  it("deletes everything", () => {
    expect(parse("delete everything").actions).toEqual([
      { type: "DELETE_OBJECT", target: "$all" },
    ]);
  });

  it("deletes the current selection", () => {
    expect(parse("delete this").actions).toEqual([
      { type: "DELETE_OBJECT", target: "$selected" },
    ]);
  });
});

describe("local grammar: appearance", () => {
  it("makes the selection (or last object) transparent", () => {
    expect(parse("make it transparent").actions).toEqual([
      { type: "SET_APPEARANCE", target: "$selected", appearance: { opacity: 0.5 } },
    ]);
  });

  it("reads a percentage", () => {
    expect(parse("make it 30% transparent").actions[0]).toMatchObject({
      appearance: { opacity: 0.3 },
    });
    expect(parse("set opacity 0.4").actions[0]).toMatchObject({
      appearance: { opacity: 0.4 },
    });
  });

  it("combines several toggles into one action", () => {
    expect(parse("show vertices and edges").actions[0]).toMatchObject({
      appearance: { showVertices: true, showEdges: true },
    });
  });

  it("understands hide", () => {
    expect(parse("hide diagonals").actions[0]).toMatchObject({
      appearance: { showDiagonals: false },
    });
  });

  it("targets a named object", () => {
    expect(parse("show diagonals on the cube").actions[0]).toMatchObject({
      target: "cube",
      appearance: { showDiagonals: true },
    });
  });

  it("toggles wireframe", () => {
    expect(parse("turn on wireframe").actions[0]).toMatchObject({
      appearance: { wireframe: true },
    });
    expect(parse("turn off wireframe").actions[0]).toMatchObject({
      appearance: { wireframe: false },
    });
  });

  it("does not turn an appearance edit into a new object", () => {
    const command = parse("add wireframe to the cube");
    expect(command.actions[0]).toMatchObject({
      type: "SET_APPEARANCE",
      target: "cube",
      appearance: { wireframe: true },
    });
  });
});

describe("local grammar: transforms", () => {
  it("rotates the selection 45 degrees around Y by default", () => {
    expect(parse("rotate it").actions).toEqual([
      { type: "TRANSFORM", target: "$selected", rotate: [0, 45, 0] },
    ]);
  });

  it("reads an angle and an explicit axis", () => {
    expect(parse("rotate it 90 degrees around the x axis").actions[0]).toMatchObject({
      rotate: [90, 0, 0],
    });
    expect(parse("rotate it around z by 30 degrees").actions[0]).toMatchObject({
      rotate: [0, 0, 30],
    });
  });

  it("understands direction words", () => {
    expect(parse("turn it left 30 degrees").actions[0]).toMatchObject({ rotate: [0, -30, 0] });
    expect(parse("spin it clockwise").actions[0]).toMatchObject({ rotate: [0, 0, -45] });
    expect(parse("rotate it down 15 degrees").actions[0]).toMatchObject({ rotate: [-15, 0, 0] });
  });

  it("targets a named object by registry vocabulary", () => {
    expect(parse("rotate the Möbius band 30 degrees").actions[0]).toMatchObject({
      type: "TRANSFORM",
      target: "mobius band",
      rotate: [0, 30, 0],
    });
  });

  it("scales by a factor, a percentage and words", () => {
    expect(parse("scale it 2x").actions[0]).toMatchObject({ scaleBy: [2, 2, 2] });
    expect(parse("make it twice as big").actions[0]).toMatchObject({ scaleBy: [2, 2, 2] });
    expect(parse("shrink it by 25%").actions[0]).toMatchObject({ scaleBy: [0.75, 0.75, 0.75] });
    expect(parse("make it 20% smaller").actions[0]).toMatchObject({
      scaleBy: [0.8, 0.8, 0.8],
    });
  });

  it("moves in millimetres along spoken directions", () => {
    expect(parse("move it right 5 cm").actions[0]).toMatchObject({ translate: [50, 0, 0] });
    expect(parse("move it up 2 cm").actions[0]).toMatchObject({ translate: [0, 20, 0] });
    expect(parse("move it forward 1 m").actions[0]).toMatchObject({ translate: [0, 0, -1000] });
  });

  it("resets rotation without touching the other components", () => {
    expect(parse("reset rotation").actions[0]).toEqual({
      type: "TRANSFORM",
      target: "$selected",
      transform: { rotation: [0, 0, 0] },
    });
  });

  it("does not mistake appearance verbs for transforms", () => {
    expect(parse("turn on wireframe").actions[0]).toMatchObject({
      type: "SET_APPEARANCE",
      appearance: { wireframe: true },
    });
    expect(parse("make it transparent").actions[0]).toMatchObject({
      type: "SET_APPEARANCE",
      appearance: { opacity: 0.5 },
    });
  });
});

describe("local grammar: explanations and equations", () => {
  it("recognises equations phrases with an explicit or implicit target", () => {
    expect(parse("show equations for a cube").actions).toEqual([
      { type: "SHOW_EQUATIONS", target: "cube" },
    ]);
    expect(parse("show equations for the sphere").actions).toEqual([
      { type: "SHOW_EQUATIONS", target: "sphere" },
    ]);
    expect(parse("what are the equations for a torus").actions).toEqual([
      { type: "SHOW_EQUATIONS", target: "torus" },
    ]);
    expect(parse("formulas").actions).toEqual([{ type: "SHOW_EQUATIONS", target: "$selected" }]);
  });

  it("recognises explanation phrases without requiring online AI", () => {
    expect(parse("explain the mobius band").actions).toEqual([
      { type: "EXPLAIN_OBJECT", target: "mobius band" },
    ]);
    expect(parse("what is a pentagon").actions).toEqual([
      { type: "EXPLAIN_OBJECT", target: "pentagon" },
    ]);
    expect(parse("tell me about it").actions).toEqual([
      { type: "EXPLAIN_OBJECT", target: "$selected" },
    ]);
  });
});

describe("local grammar: no match", () => {
  it("returns null for unknown phrases", () => {
    expect(parseLocalCommand("hello world")).toBeNull();
    expect(parseLocalCommand("")).toBeNull();
    expect(parseLocalCommand("   ")).toBeNull();
  });
});
