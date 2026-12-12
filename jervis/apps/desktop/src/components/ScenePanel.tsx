import { formatLength } from "@jervis/commands";
import { objectType } from "@jervis/geometry";

import { cn } from "../lib/cn";
import { useSceneStore } from "../state/useSceneStore";
import type { SceneObject } from "@jervis/scene";

function paramLabel(key: string): string {
  return key
    .replace(/([A-Z])/g, " $1")
    .replace(/^./, (character) => character.toLowerCase())
    .trim();
}

function tagsFor(object: SceneObject): string[] {
  const appearance = object.appearance;
  const tags: string[] = [];
  if (appearance.opacity < 1) tags.push(`${Math.round(appearance.opacity * 100)}% opaque`);
  if (appearance.wireframe) tags.push("wireframe");
  if (appearance.showVertices) tags.push("vertices");
  if (appearance.showEdges) tags.push("edges");
  if (appearance.showDiagonals) tags.push("diagonals");
  return tags;
}

function ObjectRow({
  object,
  selected,
  onSelect,
}: {
  object: SceneObject;
  selected: boolean;
  onSelect: (additive: boolean) => void;
}) {
  const spec = objectType(object.type);
  const params = Object.entries(object.params)
    .map(([key, value]) => `${paramLabel(key)} ${formatLength(value.value)}`)
    .join(" · ");

  return (
    <li>
      <button
        type="button"
        onClick={(event) => onSelect(event.ctrlKey || event.metaKey || event.shiftKey)}
        aria-pressed={selected}
        className={cn(
          "flex w-full items-center gap-3 px-5 py-3 text-left transition",
          selected ? "bg-accent/10" : "hover:bg-panel-2/60",
        )}
      >
        <span
          className={cn(
            "grid size-9 shrink-0 place-items-center rounded-lg border text-[11px] font-semibold uppercase",
            selected
              ? "border-accent/50 bg-accent/15 text-accent"
              : "border-line-2 bg-panel-2 text-muted",
          )}
        >
          {(spec?.label ?? object.type).slice(0, 2)}
        </span>

        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2">
            <span className="truncate text-sm font-medium text-ink">{object.name}</span>
            <span className="rounded border border-line px-1.5 py-0.5 text-[10px] uppercase tracking-wider text-dim">
              {spec?.label ?? object.type}
            </span>
          </span>
          <span className="mt-0.5 block truncate font-mono text-[11px] text-dim">
            {params || "default parameters"}
          </span>
        </span>

        <span className="flex max-w-[45%] shrink-0 flex-wrap justify-end gap-1">
          {tagsFor(object).map((tag) => (
            <span
              key={tag}
              className="rounded-full border border-line-2 bg-panel-2/70 px-2 py-0.5 text-[10px] text-muted"
            >
              {tag}
            </span>
          ))}
        </span>
      </button>
    </li>
  );
}

function HistoryButton({
  label,
  disabled,
  onClick,
  depth,
}: {
  label: string;
  disabled: boolean;
  onClick: () => void;
  depth: number;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="flex items-center gap-1.5 rounded-lg border border-line-2 px-2.5 py-1.5 text-xs font-medium text-muted transition hover:text-ink disabled:cursor-not-allowed disabled:opacity-35"
    >
      {label}
      <span className="rounded bg-panel-2 px-1.5 py-0.5 font-mono text-[10px] text-dim">{depth}</span>
    </button>
  );
}

export function ScenePanel() {
  const document = useSceneStore((state) => state.document);
  const selection = useSceneStore((state) => state.selection);
  const canUndo = useSceneStore((state) => state.canUndo);
  const canRedo = useSceneStore((state) => state.canRedo);
  const undoDepth = useSceneStore((state) => state.undoDepth);
  const redoDepth = useSceneStore((state) => state.redoDepth);
  const history = useSceneStore((state) => state.history);
  const select = useSceneStore((state) => state.select);
  const clearSelection = useSceneStore((state) => state.clearSelection);
  const undo = useSceneStore((state) => state.undo);
  const redo = useSceneStore((state) => state.redo);

  const selected = new Set(selection);
  const count = document.objects.length;

  return (
    <section className="rounded-2xl border border-line bg-panel/80">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-3">
        <div className="flex items-center gap-3">
          <h2 className="text-sm font-semibold tracking-wide">Scene</h2>
          <span className="rounded-full border border-line-2 px-2 py-0.5 text-[11px] text-muted">
            {count} object{count === 1 ? "" : "s"}
          </span>
          <span className="hidden text-[11px] text-dim sm:inline">{document.name}</span>
          {selection.length > 0 && (
            <button
              type="button"
              onClick={clearSelection}
              className="text-[11px] text-accent transition hover:text-ink"
            >
              {selection.length} selected · clear
            </button>
          )}
        </div>

        <div className="flex items-center gap-2">
          <HistoryButton label="↶ Undo" disabled={!canUndo} onClick={undo} depth={undoDepth} />
          <HistoryButton label="↷ Redo" disabled={!canRedo} onClick={redo} depth={redoDepth} />
        </div>
      </div>

      {count === 0 ? (
        <div className="grid place-items-center px-5 py-10 text-center">
          <p className="text-sm font-medium text-muted">The scene is empty</p>
          <p className="mt-1 max-w-sm text-xs leading-relaxed text-dim">
            Type <code className="font-mono text-accent">create a cube</code> in the command bar,
            then try <code className="font-mono text-accent">undo</code> and{" "}
            <code className="font-mono text-accent">redo</code>.
          </p>
        </div>
      ) : (
        <ul className="max-h-72 divide-y divide-line overflow-y-auto">
          {document.objects.map((object) => (
            <ObjectRow
              key={object.id}
              object={object}
              selected={selected.has(object.id)}
              onSelect={(additive) => select(object.id, additive)}
            />
          ))}
        </ul>
      )}

      {history.length > 0 && (
        <div className="border-t border-line px-5 py-3">
          <div className="flex items-center justify-between">
            <h3 className="text-[11px] uppercase tracking-wider text-dim">History</h3>
            <span className="text-[11px] text-dim">
              {undoDepth} undo · {redoDepth} redo
            </span>
          </div>
          <ol className="mt-2 flex flex-wrap gap-2">
            {history.slice(0, 8).map((entry, index) => (
              <li
                key={entry.id}
                title={`${entry.source} · ${entry.timestamp}`}
                className={cn(
                  "max-w-full truncate rounded-full border px-2.5 py-0.5 text-[11px]",
                  index === 0
                    ? "border-accent/40 bg-accent/10 text-accent"
                    : "border-line-2 bg-panel-2/60 text-muted",
                )}
              >
                {entry.label}
              </li>
            ))}
          </ol>
        </div>
      )}
    </section>
  );
}
