// Project persistence UI state: save, open, autosave and export. The scene
// itself lives in useSceneStore; this store only orchestrates core calls and
// project metadata, never mutates the document directly.
import {
  createSceneDocument,
  createId,
  createProjectFile,
  decodeProject,
  type OpenProject,
  type ProjectMeta,
  type Recovery,
  type SavedProject,
} from "@jervis/scene";
import {
  exportOBJ,
  exportSTL,
  exportSVG,
  ExportError,
  type ExportFormat,
} from "@jervis/geometry";
import { create } from "zustand";

import { currentViewport } from "../lib/viewportBridge";
import { useCoreStore } from "./useCoreStore";
import { useSceneStore } from "./useSceneStore";

export type SaveState = "unsaved" | "clean" | "dirty" | "saving" | "error";
export type ImageExportOptions = {
  width: number;
  height: number;
  transparent: boolean;
};

interface ProjectStore {
  id: string | null;
  name: string;
  savedAt: string | null;
  autosavedAt: string | null;
  status: SaveState;
  busy: boolean;
  lastError: string | null;
  lastExport: { path: string; format: ExportFormat } | null;
  projects: ProjectMeta[];
  recoveries: Recovery[];
  start: () => Promise<void>;
  refresh: () => Promise<void>;
  save: () => Promise<void>;
  open: (id: string) => Promise<void>;
  remove: (id: string) => Promise<void>;
  newProject: () => void;
  rename: (name: string) => void;
  restore: (recovery: Recovery) => void;
  discardRecovery: (recovery: Recovery) => Promise<void>;
  exportScene: (
    format: ExportFormat,
    options?: ImageExportOptions,
  ) => Promise<string | null>;
}

const AUTOSAVE_DELAY_MS = 2_500;

let started = false;
let autosaveTimer: ReturnType<typeof setTimeout> | null = null;
let unsubscribeScene: (() => void) | null = null;
let savedRevision = 0;
let applyingProject = false;

function clearAutosaveTimer(): void {
  if (autosaveTimer !== null) {
    clearTimeout(autosaveTimer);
    autosaveTimer = null;
  }
}

function markSaved(revision: number): void {
  savedRevision = revision;
}

function base64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunk));
  }
  return btoa(binary);
}

function slug(name: string): string {
  const cleaned = name
    .normalize("NFKD")
    .replace(/[^A-Za-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return cleaned || "scene";
}

function exportFilename(name: string, format: ExportFormat): string {
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..*/, "").replace("T", "-");
  return `${slug(name)}-${stamp}.${format}`;
}

function asProjects(value: unknown): ProjectMeta[] {
  if (!value || typeof value !== "object") return [];
  const projects = (value as { projects?: unknown }).projects;
  if (!Array.isArray(projects)) return [];
  return projects.filter(
    (row): row is ProjectMeta =>
      !!row &&
      typeof row === "object" &&
      typeof (row as ProjectMeta).id === "string" &&
      typeof (row as ProjectMeta).name === "string",
  );
}

function asRecoveries(value: unknown): Recovery[] {
  if (!value || typeof value !== "object") return [];
  const recoveries = (value as { recoveries?: unknown }).recoveries;
  if (!Array.isArray(recoveries)) return [];
  return recoveries.filter(
    (row): row is Recovery =>
      !!row &&
      typeof row === "object" &&
      typeof (row as Recovery).projectId === "string" &&
      typeof (row as Recovery).name === "string" &&
      (row as Recovery).project !== undefined,
  );
}

function asSaved(value: unknown): SavedProject | null {
  if (!value || typeof value !== "object") return null;
  const saved = value as SavedProject;
  if (typeof saved.id !== "string" || typeof saved.name !== "string") return null;
  return saved;
}

function asOpened(value: unknown): OpenProject | null {
  if (!value || typeof value !== "object") return null;
  const opened = value as OpenProject;
  if (typeof opened.id !== "string" || opened.project === undefined) return null;
  return opened;
}

export const useProjectStore = create<ProjectStore>((set, get) => {
  const fail = (error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    set({ status: "error", busy: false, lastError: message });
  };

  const failExport = (error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    // An export failure must not claim the project itself failed to save.
    set({ busy: false, lastError: message });
  };

  const autosave = async () => {
    const { id } = get();
    if (!id) return;
    const document = useSceneStore.getState().document;
    const view = currentViewport();
    const project = createProjectFile(document, {
      id,
      name: document.name,
      camera: view?.getCameraState(),
    });
    try {
      const raw = await useCoreStore.getState().call("project.autosave", { project });
      const saved = asSaved(raw);
      if (saved) set({ autosavedAt: saved.savedAt });
    } catch (error) {
      // Autosave failures are reported but never interrupt editing.
      const message = error instanceof Error ? error.message : String(error);
      set({ lastError: `Autosave failed: ${message}` });
    }
  };

  const scheduleAutosave = () => {
    const { id } = get();
    if (!id) return;
    clearAutosaveTimer();
    autosaveTimer = setTimeout(() => {
      autosaveTimer = null;
      void autosave();
    }, AUTOSAVE_DELAY_MS);
  };

  return {
    id: null,
    name: "Untitled scene",
    savedAt: null,
    autosavedAt: null,
    status: "unsaved",
    busy: false,
    lastError: null,
    lastExport: null,
    projects: [],
    recoveries: [],

    start: async () => {
      if (started) {
        await get().refresh();
        return;
      }
      started = true;
      const document = useSceneStore.getState().document;
      markSaved(useSceneStore.getState().revision);
      set({ name: document.name, status: "unsaved" });

      unsubscribeScene = useSceneStore.subscribe((state) => {
        if (applyingProject) return;
        if (state.revision === savedRevision) return;
        if (!get().id) return;
        set({ status: get().busy ? "saving" : "dirty" });
        scheduleAutosave();
      });

      await get().refresh();
    },

    refresh: async () => {
      try {
        const [list, recoveryList] = await Promise.all([
          useCoreStore.getState().call("project.list"),
          useCoreStore.getState().call("project.recoveries"),
        ]);
        set({ projects: asProjects(list), recoveries: asRecoveries(recoveryList) });
      } catch (error) {
        fail(error);
      }
    },

    save: async () => {
      if (get().busy) return;
      clearAutosaveTimer();
      set({ busy: true, status: "saving", lastError: null });
      try {
        const id = get().id ?? createId("project");
        const revision = useSceneStore.getState().revision;
        const document = useSceneStore.getState().document;
        const view = currentViewport();
        const project = createProjectFile(document, {
          id,
          name: document.name,
          camera: view?.getCameraState(),
        });
        const raw = await useCoreStore.getState().call("project.save", { project });
        const saved = asSaved(raw);
        if (!saved) throw new Error("The core returned an unexpected save result.");
        markSaved(revision);
        const currentRevision = useSceneStore.getState().revision;
        const stillClean = currentRevision === revision;
        set({
          id: saved.id,
          name: saved.name,
          savedAt: saved.savedAt,
          status: stillClean ? "clean" : "dirty",
          busy: false,
          lastError: null,
        });
        if (!stillClean) scheduleAutosave();
        await get().refresh();
      } catch (error) {
        fail(error);
      }
    },

    open: async (id) => {
      if (get().busy) return;
      clearAutosaveTimer();
      set({ busy: true, lastError: null });
      try {
        const raw = await useCoreStore.getState().call("project.open", { id });
        const opened = asOpened(raw);
        if (!opened) throw new Error("The core returned an unexpected project.");
        const project = decodeProject(opened.project);
        applyingProject = true;
        useSceneStore.getState().loadDocument(project.scene);
        if (project.camera) currentViewport()?.setCameraState(project.camera);
        markSaved(useSceneStore.getState().revision);
        applyingProject = false;
        set({
          id: project.id,
          name: project.name,
          savedAt: project.savedAt,
          autosavedAt: null,
          status: "clean",
          busy: false,
          lastError: null,
        });
      } catch (error) {
        fail(error);
      }
    },

    remove: async (id) => {
      set({ busy: true, lastError: null });
      try {
        await useCoreStore.getState().call("project.delete", { id });
        if (get().id === id) {
          set({ id: null, savedAt: null, status: "unsaved" });
        }
        set({ busy: false });
        await get().refresh();
      } catch (error) {
        fail(error);
      }
    },

    newProject: () => {
      clearAutosaveTimer();
      const document = createSceneDocument();
      applyingProject = true;
      useSceneStore.getState().loadDocument(document);
      markSaved(useSceneStore.getState().revision);
      applyingProject = false;
      currentViewport()?.resetView();
      set({
        id: null,
        name: document.name,
        savedAt: null,
        autosavedAt: null,
        status: "unsaved",
        busy: false,
        lastError: null,
      });
    },

    rename: (name) => {
      const next = name.trim();
      if (!next) return;
      set({ name: next });
      useSceneStore.getState().renameScene(next);
      if (get().id) set({ status: "dirty" });
    },

    restore: (recovery) => {
      try {
        const project = decodeProject(recovery.project);
        applyingProject = true;
        useSceneStore.getState().loadDocument(project.scene);
        if (project.camera) currentViewport()?.setCameraState(project.camera);
        markSaved(-1); // recovered work is intentionally dirty until saved
        applyingProject = false;
        set({
          id: project.id,
          name: project.name,
          savedAt: project.savedAt,
          status: "dirty",
          lastError: null,
          recoveries: get().recoveries.filter(
            (row) => row.projectId !== recovery.projectId,
          ),
        });
      } catch (error) {
        fail(error);
      }
    },

    discardRecovery: async (recovery) => {
      try {
        await useCoreStore.getState().call("project.discardRecovery", {
          id: recovery.projectId,
        });
        set({
          recoveries: get().recoveries.filter(
            (row) => row.projectId !== recovery.projectId,
          ),
        });
      } catch (error) {
        fail(error);
      }
    },

    exportScene: async (format, options) => {
      set({ busy: true, lastError: null });
      try {
        const document = useSceneStore.getState().document;
        const view = currentViewport();
        let bytes: Uint8Array;

        switch (format) {
          case "obj":
            bytes = new TextEncoder().encode(exportOBJ(document.objects));
            break;
          case "stl":
            bytes = exportSTL(document.objects);
            break;
          case "svg":
            bytes = new TextEncoder().encode(exportSVG(document.objects));
            break;
          case "glb":
            if (!view) throw new ExportError("The viewport is not ready.");
            bytes = await view.exportGLB();
            break;
          case "png":
            if (!view) throw new ExportError("The viewport is not ready.");
            bytes = await view.exportPNG({
              width: options?.width,
              height: options?.height,
              transparent: options?.transparent,
            });
            break;
        }

        const raw = await useCoreStore.getState().call("export.write", {
          filename: exportFilename(get().name, format),
          data: base64(bytes),
        });
        const path =
          raw && typeof raw === "object" && typeof (raw as { path?: unknown }).path === "string"
            ? (raw as { path: string }).path
            : null;
        if (!path) throw new Error("The core did not return an export path.");
        set({ busy: false, lastError: null, lastExport: { path, format } });
        return path;
      } catch (error) {
        failExport(error);
        return null;
      }
    },
  };
});

/** Test helper: forget module-level subscriptions and timers. */
export function resetProjectStoreForTest(): void {
  clearAutosaveTimer();
  unsubscribeScene?.();
  unsubscribeScene = null;
  started = false;
  savedRevision = 0;
  applyingProject = false;
}
