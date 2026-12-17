import type { ExportFormat } from "@jervis/geometry";
import { useEffect, useState } from "react";

import { cn } from "../lib/cn";
import { useProjectStore } from "../state/useProjectStore";

const STATUS_LABEL: Record<string, string> = {
  unsaved: "Not saved yet",
  clean: "Saved",
  dirty: "Unsaved changes",
  saving: "Saving…",
  error: "Save failed",
};

const IMAGE_SIZES = [
  { label: "HD 1280 × 720", width: 1280, height: 720 },
  { label: "Full HD 1920 × 1080", width: 1920, height: 1080 },
  { label: "QHD 2560 × 1440", width: 2560, height: 1440 },
  { label: "4K 3840 × 2160", width: 3840, height: 2160 },
];

function when(value: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

function shortPath(path: string): string {
  return path.length > 46 ? `…${path.slice(-44)}` : path;
}

export function ProjectPanel() {
  const id = useProjectStore((state) => state.id);
  const name = useProjectStore((state) => state.name);
  const status = useProjectStore((state) => state.status);
  const savedAt = useProjectStore((state) => state.savedAt);
  const autosavedAt = useProjectStore((state) => state.autosavedAt);
  const busy = useProjectStore((state) => state.busy);
  const lastError = useProjectStore((state) => state.lastError);
  const lastExport = useProjectStore((state) => state.lastExport);
  const projects = useProjectStore((state) => state.projects);
  const recoveries = useProjectStore((state) => state.recoveries);
  const save = useProjectStore((state) => state.save);
  const open = useProjectStore((state) => state.open);
  const remove = useProjectStore((state) => state.remove);
  const newProject = useProjectStore((state) => state.newProject);
  const rename = useProjectStore((state) => state.rename);
  const refresh = useProjectStore((state) => state.refresh);
  const restore = useProjectStore((state) => state.restore);
  const discardRecovery = useProjectStore((state) => state.discardRecovery);
  const exportScene = useProjectStore((state) => state.exportScene);

  const [draftName, setDraftName] = useState(name);
  const [size, setSize] = useState(1);
  const [transparent, setTransparent] = useState(false);

  useEffect(() => setDraftName(name), [name]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      if (event.key.toLowerCase() !== "s") return;
      event.preventDefault();
      void save();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [save]);

  const commitName = () => {
    if (draftName.trim() && draftName.trim() !== name) rename(draftName);
    else setDraftName(name);
  };

  const doExport = (format: ExportFormat) => {
    const chosen = IMAGE_SIZES[size];
    void exportScene(format, {
      width: chosen.width,
      height: chosen.height,
      transparent,
    });
  };

  const tone =
    status === "error"
      ? "text-bad"
      : status === "clean"
        ? "text-ok"
        : status === "dirty"
          ? "text-warn"
          : "text-muted";

  return (
    <section className="rounded-2xl border border-line bg-panel/80">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-5 py-3">
        <div className="flex items-center gap-2">
          <h2 className="text-sm font-semibold tracking-wide">Project</h2>
          <span className={cn("text-[11px]", tone)}>{STATUS_LABEL[status] ?? status}</span>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={newProject}
            disabled={busy}
            className="rounded-lg border border-line-2 px-2.5 py-1.5 text-xs font-medium text-muted transition hover:text-ink disabled:opacity-40"
          >
            New
          </button>
          <button
            type="button"
            onClick={() => void save()}
            disabled={busy}
            title="Save project (Ctrl+S)"
            className="rounded-lg bg-accent px-3 py-1.5 text-xs font-semibold text-void transition hover:bg-accent/90 disabled:cursor-not-allowed disabled:opacity-40"
          >
            Save
          </button>
        </div>
      </div>

      <div className="space-y-3 px-5 py-4">
        <label className="block">
          <span className="text-[10px] uppercase tracking-wider text-dim">Name</span>
          <input
            value={draftName}
            onChange={(event) => setDraftName(event.target.value)}
            onBlur={commitName}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                commitName();
                event.currentTarget.blur();
              } else if (event.key === "Escape") {
                setDraftName(name);
                event.currentTarget.blur();
              }
            }}
            spellCheck={false}
            className="mt-1 w-full rounded-lg border border-line-2 bg-panel-2/60 px-2.5 py-1.5 text-sm text-ink outline-none focus:border-accent/60"
          />
        </label>

        <div className="grid grid-cols-2 gap-2 text-[11px]">
          <div>
            <span className="block text-dim">Saved</span>
            <span className="text-muted">{when(savedAt)}</span>
          </div>
          <div>
            <span className="block text-dim">Autosave</span>
            <span className="text-muted">{when(autosavedAt)}</span>
          </div>
        </div>

        {lastError && <p className="text-[11px] leading-relaxed text-bad">{lastError}</p>}

        {recoveries.length > 0 && (
          <div className="rounded-lg border border-warn/40 bg-warn/10 p-2.5">
            <p className="text-[11px] font-medium text-warn">
              Recovered autosave{recoveries.length > 1 ? "s" : ""} found
            </p>
            <ul className="mt-1.5 space-y-1.5">
              {recoveries.map((recovery) => (
                <li key={recovery.projectId} className="flex items-center gap-2 text-[11px]">
                  <span className="min-w-0 flex-1 truncate text-muted">
                    {recovery.name} · {when(recovery.savedAt)}
                  </span>
                  <button
                    type="button"
                    onClick={() => restore(recovery)}
                    className="rounded border border-warn/50 px-1.5 py-0.5 text-warn transition hover:bg-warn/15"
                  >
                    Restore
                  </button>
                  <button
                    type="button"
                    onClick={() => void discardRecovery(recovery)}
                    className="rounded border border-line-2 px-1.5 py-0.5 text-dim transition hover:text-ink"
                  >
                    Discard
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}

        <div>
          <div className="flex items-center justify-between">
            <h3 className="text-[10px] uppercase tracking-wider text-dim">Recent projects</h3>
            <button
              type="button"
              onClick={() => void refresh()}
              disabled={busy}
              className="text-[10px] text-accent transition hover:text-ink disabled:opacity-40"
            >
              Refresh
            </button>
          </div>
          {projects.length === 0 ? (
            <p className="mt-1 text-[11px] text-dim">
              No saved projects yet. Save to create one in your Jervis data folder.
            </p>
          ) : (
            <ul className="mt-1.5 max-h-36 space-y-1 overflow-y-auto">
              {projects.map((project) => (
                <li
                  key={project.id}
                  className={cn(
                    "flex items-center gap-2 rounded-lg border px-2 py-1.5",
                    project.id === id
                      ? "border-accent/40 bg-accent/10"
                      : "border-line-2 bg-panel-2/40",
                  )}
                >
                  <button
                    type="button"
                    onClick={() => void open(project.id)}
                    disabled={busy}
                    className="min-w-0 flex-1 text-left"
                  >
                    <span className="block truncate text-xs font-medium text-ink">
                      {project.name}
                    </span>
                    <span className="block truncate text-[10px] text-dim">
                      {when(new Date(project.updatedAt).toISOString())}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void remove(project.id)}
                    disabled={busy}
                    title={`Delete ${project.name}`}
                    className="rounded px-1.5 py-0.5 text-[11px] text-dim transition hover:text-bad disabled:opacity-40"
                  >
                    ✕
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="border-t border-line pt-3">
          <h3 className="text-[10px] uppercase tracking-wider text-dim">Export</h3>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {(["glb", "png", "obj", "stl", "svg"] as const).map((format) => (
              <button
                key={format}
                type="button"
                onClick={() => doExport(format)}
                disabled={busy}
                className="rounded-lg border border-line-2 px-2 py-1 font-mono text-[10px] uppercase text-muted transition hover:border-accent/40 hover:text-ink disabled:opacity-40"
              >
                {format}
              </button>
            ))}
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px]">
            <select
              value={size}
              onChange={(event) => setSize(Number(event.target.value))}
              className="rounded border border-line-2 bg-panel-2 px-1.5 py-1 text-[10px] text-muted outline-none"
            >
              {IMAGE_SIZES.map((option, index) => (
                <option key={option.label} value={index}>
                  {option.label}
                </option>
              ))}
            </select>
            <label className="flex items-center gap-1.5 text-muted">
              <input
                type="checkbox"
                checked={transparent}
                onChange={(event) => setTransparent(event.target.checked)}
                className="size-3 accent-[var(--color-accent)]"
              />
              Transparent PNG
            </label>
          </div>
          {lastExport && (
            <p
              className="mt-2 truncate font-mono text-[10px] text-ok"
              title={lastExport.path}
            >
              {lastExport.format.toUpperCase()} → {shortPath(lastExport.path)}
            </p>
          )}
        </div>
      </div>
    </section>
  );
}
