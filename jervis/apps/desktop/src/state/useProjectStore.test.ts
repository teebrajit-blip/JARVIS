import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useCoreStore } from "./useCoreStore";
import { resetProjectStoreForTest, useProjectStore } from "./useProjectStore";
import { resetScene, useSceneStore } from "./useSceneStore";

const projectId = "project-test-1";

function resetStores() {
  resetProjectStoreForTest();
  resetScene();
  useProjectStore.setState({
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
  });
}

function fakeCore() {
  const savedProject = (params: Record<string, unknown> | undefined) => {
    const project = params?.project as Record<string, unknown>;
    return {
      id: project.id,
      name: project.name,
      path: "C:\\Jervis\\projects\\p\\project.jervis",
      createdAt: 1,
      updatedAt: 2,
      savedAt: project.savedAt,
      bytes: 100,
    };
  };

  const call = vi.fn(async (method: string, params?: Record<string, unknown>) => {
    switch (method) {
      case "project.save":
        return savedProject(params);
      case "project.autosave":
        return savedProject(params);
      case "project.list":
        return { projects: [] };
      case "project.recoveries":
        return { recoveries: [] };
      case "project.open": {
        const project = {
          schemaVersion: 1,
          id: projectId,
          name: "Opened",
          appVersion: "0.1.0",
          savedAt: "2026-01-02T03:04:05Z",
          scene: {
            schemaVersion: 1,
            id: "scene-opened",
            name: "Opened",
            unit: "mm",
            objects: [],
            createdAt: "2026-01-02T03:00:00Z",
            updatedAt: "2026-01-02T03:04:05Z",
          },
          camera: { position: [1, 2, 3], target: [0, 0, 0] },
        };
        return {
          id: projectId,
          name: "Opened",
          path: "C:\\Jervis\\projects\\p\\project.jervis",
          savedAt: project.savedAt,
          project,
        };
      }
      case "project.delete":
      case "project.discardRecovery":
        return { ok: true };
      case "export.write":
        return { path: "C:\\Jervis\\exports\\scene.glb", bytes: 3 };
      default:
        throw new Error(`unexpected method ${method}`);
    }
  });

  useCoreStore.setState({ call });
  return call;
}

beforeEach(() => {
  resetStores();
});

afterEach(() => {
  vi.useRealTimers();
  resetStores();
});

describe("project store", () => {
  it("saves the current scene, then reuses the project id", async () => {
    const call = fakeCore();
    await useProjectStore.getState().start();
    useSceneStore.getState().renameScene("Möbius study");

    await useProjectStore.getState().save();

    const state = useProjectStore.getState();
    expect(state.id).toMatch(/^project-/);
    expect(state.status).toBe("clean");
    expect(state.savedAt).not.toBeNull();
    expect(call).toHaveBeenCalledWith(
      "project.save",
      expect.objectContaining({
        project: expect.objectContaining({
          name: "Möbius study",
          scene: expect.objectContaining({ name: "Möbius study" }),
        }),
      }),
    );

    const firstId = state.id;
    await useProjectStore.getState().save();
    const projects = call.mock.calls.filter(([method]) => method === "project.save");
    expect(projects).toHaveLength(2);
    expect(
      (projects[1][1] as { project: { id: string } }).project.id,
    ).toBe(firstId);
  });

  it("opens a project, replaces the scene and marks it clean", async () => {
    fakeCore();
    await useProjectStore.getState().open(projectId);

    const project = useProjectStore.getState();
    const scene = useSceneStore.getState();
    expect(project.id).toBe(projectId);
    expect(project.name).toBe("Opened");
    expect(project.status).toBe("clean");
    expect(scene.document.name).toBe("Opened");
    expect(scene.canUndo).toBe(false);
    expect(scene.version).toBeGreaterThan(0);
  });

  it("autosaves after the debounce and never before a project id exists", async () => {
    const call = fakeCore();
    vi.useFakeTimers();
    await useProjectStore.getState().start();

    useSceneStore.getState().renameScene("Before save");
    await vi.advanceTimersByTimeAsync(3000);
    expect(call.mock.calls.some(([method]) => method === "project.autosave")).toBe(false);

    await useProjectStore.getState().save();
    useSceneStore.getState().renameScene("After save");
    expect(useProjectStore.getState().status).toBe("dirty");

    await vi.advanceTimersByTimeAsync(2600);
    const autosaves = call.mock.calls.filter(([method]) => method === "project.autosave");
    expect(autosaves).toHaveLength(1);
    expect((autosaves[0][1] as { project: { name: string } }).project.name).toBe("After save");
  });

  it("refuses to save a corrupt project and surfaces the error", async () => {
    useCoreStore.setState({
      call: vi.fn(async (method: string) => {
        if (method === "project.save") throw new Error("invalid project");
        return { projects: [], recoveries: [] };
      }),
    });
    await useProjectStore.getState().save();
    expect(useProjectStore.getState().status).toBe("error");
    expect(useProjectStore.getState().lastError).toContain("invalid project");
  });

  it("reopens a saved Möbius band identically", async () => {
    let stored: Record<string, unknown> | null = null;
    useCoreStore.setState({
      call: vi.fn(async (method: string, params?: Record<string, unknown>) => {
        switch (method) {
          case "project.save":
            stored = params?.project as Record<string, unknown>;
            return {
              id: stored.id,
              name: stored.name,
              path: "C:\\Jervis\\projects\\p\\project.jervis",
              createdAt: 1,
              updatedAt: 2,
              savedAt: stored.savedAt,
              bytes: 200,
            };
          case "project.open":
            if (!stored) throw new Error("nothing saved");
            return {
              id: stored.id,
              name: stored.name,
              path: "C:\\Jervis\\projects\\p\\project.jervis",
              savedAt: stored.savedAt,
              project: stored,
            };
          case "project.list":
            return { projects: [] };
          case "project.recoveries":
            return { recoveries: [] };
          default:
            return { ok: true };
        }
      }),
    });

    const scene = useSceneStore.getState();
    scene.renameScene("Möbius study");
    scene.dispatch([
      {
        type: "CREATE_OBJECT",
        objectType: "mobius",
        name: "Möbius band",
        params: {
          width: { value: 22, unit: "mm" },
          radius: { value: 60, unit: "mm" },
        },
        appearance: { opacity: 0.65, showVertices: true },
        transform: { position: [10, 2, -3], rotation: [0, 45, 0], scale: [1, 1, 1] },
      },
    ]);

    const before = JSON.stringify(useSceneStore.getState().document.objects);
    await useProjectStore.getState().start();
    await useProjectStore.getState().save();
    const id = useProjectStore.getState().id;
    expect(id).not.toBeNull();

    useProjectStore.getState().newProject();
    expect(useSceneStore.getState().document.objects).toHaveLength(0);

    await useProjectStore.getState().open(id!);
    expect(JSON.stringify(useSceneStore.getState().document.objects)).toBe(before);
    expect(useProjectStore.getState().status).toBe("clean");
  });

  it("keeps edits made while a save is in flight dirty", async () => {
    let release: ((value: unknown) => void) | null = null;
    let savedProject: Record<string, unknown> | null = null;
    const call = vi.fn((method: string, params?: Record<string, unknown>) => {
      if (method === "project.save") {
        savedProject = params?.project as Record<string, unknown>;
        return new Promise((resolve) => {
          release = resolve;
        });
      }
      if (method === "project.autosave") {
        const project = params?.project as Record<string, unknown>;
        return Promise.resolve({
          id: project.id,
          name: project.name,
          path: "C:\\Jervis\\projects\\p\\project.jervis",
          createdAt: 1,
          updatedAt: 2,
          savedAt: project.savedAt,
          bytes: 100,
        });
      }
      if (method === "project.list") return Promise.resolve({ projects: [] });
      if (method === "project.recoveries") return Promise.resolve({ recoveries: [] });
      return Promise.resolve({ ok: true });
    });
    useCoreStore.setState({ call });
    vi.useFakeTimers();
    await useProjectStore.getState().start();

    const saving = useProjectStore.getState().save();
    await vi.advanceTimersByTimeAsync(10);
    useSceneStore.getState().renameScene("Edited while saving");
    expect(release).not.toBeNull();
    release!({
      id: (savedProject as unknown as { id: string }).id,
      name: (savedProject as unknown as { name: string }).name,
      path: "C:\\Jervis\\projects\\p\\project.jervis",
      createdAt: 1,
      updatedAt: 2,
      savedAt: (savedProject as unknown as { savedAt: string }).savedAt,
      bytes: 100,
    });
    await saving;

    expect(useProjectStore.getState().status).toBe("dirty");
    await vi.advanceTimersByTimeAsync(2600);
    const autosaves = call.mock.calls.filter(([method]) => method === "project.autosave");
    expect(autosaves).toHaveLength(1);
    expect((autosaves[0][1] as { project: { scene: { name: string } } }).project.scene.name).toBe(
      "Edited while saving",
    );
  });

  it("an export failure is reported without marking the save failed", async () => {
    useCoreStore.setState({
      call: vi.fn(async (method: string, params?: Record<string, unknown>) => {
        if (method === "project.save") {
          const project = params?.project as Record<string, unknown>;
          return {
            id: project.id,
            name: project.name,
            path: "C:\\Jervis\\projects\\p\\project.jervis",
            createdAt: 1,
            updatedAt: 2,
            savedAt: project.savedAt,
            bytes: 100,
          };
        }
        if (method === "project.list") return { projects: [] };
        if (method === "project.recoveries") return { recoveries: [] };
        if (method === "export.write") throw new Error("disk is full");
        return { ok: true };
      }),
    });
    await useProjectStore.getState().start();
    await useProjectStore.getState().save();
    expect(useProjectStore.getState().status).toBe("clean");

    const path = await useProjectStore.getState().exportScene("obj");
    expect(path).toBeNull();
    expect(useProjectStore.getState().status).toBe("clean");
    expect(useProjectStore.getState().lastError).toContain("disk is full");
  });

  it("new project clears the id and resets the scene", async () => {
    fakeCore();
    await useProjectStore.getState().save();
    expect(useProjectStore.getState().id).not.toBeNull();

    useProjectStore.getState().newProject();
    const state = useProjectStore.getState();
    expect(state.id).toBeNull();
    expect(state.status).toBe("unsaved");
    expect(useSceneStore.getState().document.objects).toHaveLength(0);
  });
});
