import {
  ProjectFileSchema,
  SceneDocumentSchema,
  type CameraState,
  type SceneDocument,
} from "@jervis/schemas";

import { createId, nowIso } from "./document";

export const PROJECT_SCHEMA_VERSION = 1;
export const APP_VERSION = "0.1.0";

/** The in-memory project file. It is versioned JSON, never a binary blob. */
export interface ProjectFileData {
  schemaVersion: number;
  id: string;
  name: string;
  appVersion: string;
  savedAt: string;
  scene: SceneDocument;
  camera?: CameraState;
}

/** Project browser row returned by the core's project.list. */
export interface ProjectMeta {
  id: string;
  name: string;
  path: string;
  createdAt: number;
  updatedAt: number;
  thumbnailPath?: string;
}

export interface SavedProject extends ProjectMeta {
  savedAt: string;
  bytes: number;
}

/** Raw project.open result; `project` is validated with decodeProject. */
export interface OpenProject {
  id: string;
  name: string;
  path: string;
  savedAt: string;
  project: unknown;
}

/** A crash-recovery autosave offered at startup. */
export interface Recovery {
  projectId: string;
  name: string;
  savedAt: string;
  project: unknown;
}

export interface CreateProjectOptions {
  id?: string;
  name?: string;
  camera?: CameraState;
  appVersion?: string;
  now?: string;
}

/** A project is a name, a scene and an optional camera pose. */
export function createProjectFile(
  scene: SceneDocument,
  options: CreateProjectOptions = {},
): ProjectFileData {
  const now = options.now ?? nowIso();
  const project: ProjectFileData = {
    schemaVersion: PROJECT_SCHEMA_VERSION,
    id: options.id ?? createId("project"),
    name: options.name?.trim() || scene.name || "Untitled project",
    appVersion: options.appVersion ?? APP_VERSION,
    savedAt: now,
    scene: { ...scene, name: options.name?.trim() || scene.name },
  };
  if (options.camera) project.camera = options.camera;
  return project;
}

export class ProjectVersionError extends Error {
  constructor(
    readonly version: number,
    message: string,
  ) {
    super(message);
    this.name = "ProjectVersionError";
  }
}

/** Read the envelope version before schema validation so a newer file gets a useful error. */
export function projectSchemaVersion(input: unknown): number | null {
  if (!input || typeof input !== "object") return null;
  const value = (input as Record<string, unknown>).schemaVersion;
  return typeof value === "number" && Number.isInteger(value) ? value : null;
}

/**
 * Validate and migrate a project read from disk. The project envelope and the
 * scene are separate trust boundaries: a newer scene version can be opened
 * read-only while the envelope still parses.
 */
export function decodeProject(input: unknown): ProjectFileData {
  const version = projectSchemaVersion(input);
  if (version === null) throw new Error("This file is not a Jervis project.");
  if (version > PROJECT_SCHEMA_VERSION) {
    throw new ProjectVersionError(
      version,
      `This project was written by a newer version of Jervis (schema ${version}). Open it read-only or upgrade Jervis.`,
    );
  }
  if (version < 1) {
    throw new ProjectVersionError(version, `Unsupported project schema version ${version}.`);
  }

  const parsed = ProjectFileSchema.parse(input);
  const scene = SceneDocumentSchema.parse(parsed.scene);
  return {
    ...parsed,
    scene,
  } as ProjectFileData;
}

/** Serialise a project after validating it. Stable key order is not required. */
export function encodeProject(project: ProjectFileData): string {
  const validated = ProjectFileSchema.parse(project);
  SceneDocumentSchema.parse(validated.scene);
  return `${JSON.stringify(validated, null, 2)}\n`;
}

/** A safe directory name. Project ids are generated, but files are a trust boundary. */
export function safeProjectId(id: string): string {
  const cleaned = id
    .replace(/[^A-Za-z0-9_-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned.slice(0, 80) || createId("project");
}
