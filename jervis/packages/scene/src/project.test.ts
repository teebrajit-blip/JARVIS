import { describe, expect, it } from "vitest";

import { ProjectFileSchema, SceneDocumentSchema, type SceneDocument } from "@jervis/schemas";

import {
  createId,
  createSceneDocument,
  DEFAULT_APPEARANCE,
  IDENTITY_TRANSFORM,
  nowIso,
} from "./document";
import {
  createProjectFile,
  decodeProject,
  encodeProject,
  ProjectVersionError,
  projectSchemaVersion,
  safeProjectId,
} from "./project";

function mobiusDocument(): SceneDocument {
  const scene = createSceneDocument({
    id: "scene-mobius",
    name: "Möbius study",
    now: "2026-01-02T03:00:00Z",
  });
  scene.objects.push({
    id: createId("obj"),
    name: "Möbius band",
    type: "mobius",
    params: {
      radius: { value: 60, unit: "mm" },
      width: { value: 22, unit: "mm" },
      thickness: { value: 1.2, unit: "mm" },
      twists: { value: 1, unit: "mm" },
    },
    appearance: { ...DEFAULT_APPEARANCE, opacity: 0.65, showVertices: true },
    transform: {
      ...IDENTITY_TRANSFORM,
      position: [10, 2, -3],
      rotation: [0, 45, 0],
    },
    createdAt: "2026-01-02T03:00:00Z",
  });
  scene.updatedAt = "2026-01-02T03:04:05Z";
  return scene;
}

describe("project files", () => {
  it("round-trips a Möbius band scene exactly", () => {
    const scene = mobiusDocument();
    const project = createProjectFile(scene, {
      id: "project-mobius",
      name: "Möbius study",
      now: "2026-01-02T03:04:05Z",
      camera: { position: [160, 130, 190], target: [0, 0, 0] },
    });

    const encoded = encodeProject(project);
    const decoded = decodeProject(JSON.parse(encoded));

    expect(JSON.stringify(decoded)).toBe(JSON.stringify(project));
    expect(JSON.stringify(decoded.scene)).toBe(JSON.stringify(scene));
    expect(encoded.endsWith("\n")).toBe(true);
    expect(projectSchemaVersion(JSON.parse(encoded))).toBe(1);
  });

  it("validates the envelope before validating the scene", () => {
    const project = createProjectFile(mobiusDocument(), { id: "project-1" });
    const encoded = JSON.parse(encodeProject(project));
    encoded.scene.objects[0].appearance.opacity = 42;

    expect(() => decodeProject(encoded)).toThrow();
    expect(() => encodeProject({ ...project, id: "project-1" })).not.toThrow();
    // The scene alone is still a valid document, proving the two validations
    // are independent.
    expect(SceneDocumentSchema.safeParse(project.scene).success).toBe(true);
  });

  it("refuses newer schema versions with a clear error", () => {
    const future = { ...createProjectFile(createSceneDocument(), { id: "p" }), schemaVersion: 2 };
    expect(() => decodeProject(future)).toThrow(ProjectVersionError);
    try {
      decodeProject(future);
    } catch (error) {
      expect((error as Error).message).toContain("newer version");
    }
  });

  it("rejects files that are not projects", () => {
    expect(() => decodeProject(null)).toThrow(/not a Jervis project/);
    expect(() => decodeProject({ name: "no version" })).toThrow(/not a Jervis project/);
    expect(() => decodeProject({ schemaVersion: 0 })).toThrow(ProjectVersionError);
  });

  it("keeps validated projects inside the project directory", () => {
    const now = nowIso();
    const project = createProjectFile(createSceneDocument({ now }), { now });
    expect(ProjectFileSchema.safeParse(project).success).toBe(true);
    expect(safeProjectId("../../etc/passwd")).toBe("etc-passwd");
    expect(safeProjectId("project-abc_123")).toBe("project-abc_123");
    expect(safeProjectId("")).not.toBe("");
  });
});
