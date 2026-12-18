import {
  angleDegrees,
  formatArea,
  formatLength,
  formatVolume,
  hasDiagonals,
  objectMeasurement,
  objectMesh,
  objectType,
  type ParamSpec,
} from "@jervis/geometry";
import { createId, type SceneObject } from "@jervis/scene";
import type { AppearancePatch, Vec3 } from "@jervis/schemas";
import { useEffect, useRef, useState } from "react";

import { cn } from "../lib/cn";
import { useSceneStore } from "../state/useSceneStore";

function paramLabel(key: string): string {
  return key.replace(/([A-Z])/g, " $1").toLowerCase().trim();
}

function Section({
  title,
  action,
  children,
}: {
  title: string;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="border-t border-line px-5 py-4 first:border-t-0">
      <div className="flex items-center justify-between">
        <h3 className="text-[11px] uppercase tracking-[0.16em] text-dim">{title}</h3>
        {action}
      </div>
      <div className="mt-3 space-y-3">{children}</div>
    </section>
  );
}

interface DraftNumberProps {
  value: number;
  min?: number;
  max?: number;
  step?: number;
  ariaLabel: string;
  className?: string;
  onCommit: (value: number) => void;
}

/**
 * A numeric input that commits on blur or Enter. Keeping a draft locally
 * avoids creating one history entry per keystroke and prevents "5" becoming
 * "50" mid-edit.
 */
function DraftNumber({
  value,
  min = -Infinity,
  max = Infinity,
  step = 1,
  ariaLabel,
  className,
  onCommit,
}: DraftNumberProps) {
  const [draft, setDraft] = useState(String(value));
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    if (!focused) setDraft(String(value));
  }, [focused, value]);

  const commit = () => {
    const parsed = Number(draft);
    if (!Number.isFinite(parsed)) {
      setDraft(String(value));
      return;
    }
    const clamped = Math.min(max, Math.max(min, parsed));
    setDraft(String(clamped));
    if (clamped !== value) onCommit(clamped);
  };

  return (
    <input
      type="number"
      inputMode="decimal"
      aria-label={ariaLabel}
      value={draft}
      min={Number.isFinite(min) ? min : undefined}
      max={Number.isFinite(max) ? max : undefined}
      step={step}
      onFocus={() => setFocused(true)}
      onBlur={() => {
        setFocused(false);
        commit();
      }}
      onChange={(event) => setDraft(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          event.currentTarget.blur();
        } else if (event.key === "Escape") {
          setDraft(String(value));
          event.currentTarget.blur();
        }
      }}
      className={className}
    />
  );
}

interface NumberFieldProps {
  label: string;
  value: number;
  min?: number;
  max?: number;
  step?: number;
  suffix?: string;
  onCommit: (value: number) => void;
}

function NumberField({
  label,
  value,
  min,
  max,
  step,
  suffix,
  onCommit,
}: NumberFieldProps) {
  return (
    <label className="block">
      <span className="text-[11px] text-dim">{label}</span>
      <span className="mt-1 flex items-center gap-1.5">
        <DraftNumber
          value={value}
          min={min}
          max={max}
          step={step}
          ariaLabel={label}
          onCommit={onCommit}
          className="w-full rounded-lg border border-line-2 bg-void/60 px-2 py-1 font-mono text-xs text-ink outline-none focus:border-accent/60"
        />
        {suffix && <span className="shrink-0 text-[10px] text-dim">{suffix}</span>}
      </span>
    </label>
  );
}

function VectorRow({
  label,
  values,
  suffix,
  step,
  min,
  onCommit,
}: {
  label: string;
  values: Vec3;
  suffix: string;
  step: number;
  min?: number;
  onCommit: (index: number, value: number) => void;
}) {
  return (
    <div>
      <span className="text-[11px] text-dim">{label}</span>
      <div className="mt-1 grid grid-cols-3 gap-2">
        {(["x", "y", "z"] as const).map((axis, index) => (
          <label key={axis} className="block">
            <span className="text-[10px] uppercase text-dim">{axis}</span>
            <span className="mt-0.5 flex items-center gap-1">
              <DraftNumber
                value={values[index]}
                step={step}
                min={min}
                ariaLabel={`${label} ${axis.toUpperCase()}`}
                onCommit={(value) => onCommit(index, value)}
                className="w-full rounded-lg border border-line-2 bg-void/60 px-2 py-1 font-mono text-xs text-ink outline-none focus:border-accent/60"
              />
              <span className="shrink-0 text-[10px] text-dim">{suffix}</span>
            </span>
          </label>
        ))}
      </div>
    </div>
  );
}

function Toggle({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className={cn(
        "flex w-full items-center gap-2.5 rounded-lg border px-3 py-2 text-left text-xs transition",
        checked
          ? "border-accent/40 bg-accent/10 text-ink"
          : "border-line-2 bg-void/40 text-muted hover:text-ink",
      )}
    >
      <span
        className={cn(
          "grid size-4 shrink-0 place-items-center rounded border",
          checked ? "border-accent/60 bg-accent/20 text-accent" : "border-line-2 text-transparent",
        )}
      >
        ✓
      </span>
      <span className="flex-1">{label}</span>
    </button>
  );
}

function OpacitySlider({ object }: { object: SceneObject }) {
  const dispatch = useSceneStore((state) => state.dispatch);
  const session = useRef<string | null>(null);
  const percent = Math.round(object.appearance.opacity * 100);

  const begin = () => {
    session.current = createId("opacity");
  };
  const end = () => {
    session.current = null;
  };

  return (
    <div>
      <div className="flex items-center justify-between">
        <span className="text-[11px] text-dim">Opacity</span>
        <span className="font-mono text-[11px] text-muted">{percent}%</span>
      </div>
      <input
        type="range"
        min={0}
        max={100}
        step={1}
        value={percent}
        onFocus={begin}
        onBlur={end}
        onChange={(event) => {
          const value = Number(event.target.value) / 100;
          session.current ??= createId("opacity");
          dispatch(
            [
              {
                type: "SET_APPEARANCE",
                target: object.id,
                appearance: { opacity: value },
              },
            ],
            {
              source: "mouse",
              sessionId: session.current,
              label: `Opacity of ${object.name}`,
            },
          );
        }}
        className="mt-2 w-full accent-[#7c9cff]"
      />
    </div>
  );
}

function pointAt(mesh: ReturnType<typeof objectMesh>, index: number): [number, number, number] {
  return [mesh.positions[index * 3], mesh.positions[index * 3 + 1], mesh.positions[index * 3 + 2]];
}

function cornerAngleFor(object: SceneObject): number | null {
  const spec = objectType(object.type);
  if (!spec || spec.dimension !== 2) return null;
  const mesh = objectMesh(object);
  const face = mesh.polyFaces[0];
  if (!face || face.length < 3) return null;
  return angleDegrees(
    pointAt(mesh, face[face.length - 1]),
    pointAt(mesh, face[0]),
    pointAt(mesh, face[1]),
  );
}

function Editor({ object }: { object: SceneObject }) {
  const dispatch = useSceneStore((state) => state.dispatch);
  const spec = objectType(object.type);
  const measurement = spec ? objectMeasurement(object) : null;
  const cornerAngle = cornerAngleFor(object);

  const setTransform = (patch: Partial<Record<"position" | "rotation" | "scale", Vec3>>, label: string) => {
    dispatch([{ type: "TRANSFORM", target: object.id, transform: patch }], {
      source: "mouse",
      label,
    });
  };

  const setAppearance = (patch: AppearancePatch) => {
    dispatch([{ type: "SET_APPEARANCE", target: object.id, appearance: patch }], {
      source: "mouse",
      label: `Change ${object.name}`,
    });
  };

  return (
    <div>
      <div className="px-5 py-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="truncate text-sm font-semibold text-ink">{object.name}</h2>
            <p className="mt-0.5 text-[11px] text-dim">
              {spec?.label ?? object.type} · {spec?.dimension === 2 ? "2D" : "3D"} ·{" "}
              {object.mesh ? "free mesh" : "parametric"} · stored in mm
            </p>
          </div>
          <span className="rounded border border-line px-1.5 py-0.5 text-[10px] uppercase tracking-wider text-dim">
            {object.id.slice(-4)}
          </span>
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() =>
              dispatch([{ type: "DUPLICATE_OBJECT", target: object.id }], {
                source: "mouse",
                label: `Duplicate ${object.name}`,
              })
            }
            className="rounded-lg border border-line-2 px-2.5 py-1 text-[11px] font-medium text-muted transition hover:text-ink"
          >
            Duplicate
          </button>
          <button
            type="button"
            onClick={() =>
              dispatch([{ type: "MEASURE", target: object.id }], { source: "mouse" })
            }
            className="rounded-lg border border-line-2 px-2.5 py-1 text-[11px] font-medium text-muted transition hover:text-ink"
          >
            Measure
          </button>
          <button
            type="button"
            onClick={() =>
              dispatch([{ type: "DELETE_OBJECT", target: object.id }], {
                source: "mouse",
                label: `Delete ${object.name}`,
              })
            }
            className="rounded-lg border border-line-2 px-2.5 py-1 text-[11px] font-medium text-muted transition hover:text-bad"
          >
            Delete
          </button>
        </div>
      </div>

      <Section
        title="Transform"
        action={
          <button
            type="button"
            onClick={() =>
              setTransform(
                { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
                `Reset transform of ${object.name}`,
              )
            }
            className="text-[10px] text-accent transition hover:text-ink"
          >
            reset
          </button>
        }
      >
        <VectorRow
          label="Rotation"
          values={object.transform.rotation}
          suffix="°"
          step={1}
          onCommit={(index, value) => {
            const next: Vec3 = [...object.transform.rotation];
            next[index] = value;
            setTransform({ rotation: next }, `Rotate ${object.name}`);
          }}
        />
        <VectorRow
          label="Position"
          values={object.transform.position}
          suffix="mm"
          step={1}
          onCommit={(index, value) => {
            const next: Vec3 = [...object.transform.position];
            next[index] = value;
            setTransform({ position: next }, `Move ${object.name}`);
          }}
        />
        <VectorRow
          label="Scale"
          values={object.transform.scale}
          suffix="×"
          step={0.01}
          min={0.01}
          onCommit={(index, value) => {
            const next: Vec3 = [...object.transform.scale];
            next[index] = Math.max(0.01, value);
            setTransform({ scale: next }, `Scale ${object.name}`);
          }}
        />
      </Section>

      <Section title="Measurement">
        {measurement ? (
          <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-[11px]">
            <Metric label="Vertices" value={String(measurement.vertices)} />
            <Metric label="Edges" value={String(measurement.edges)} />
            <Metric label="Triangles" value={String(measurement.triangles)} />
            <Metric label="Polygon faces" value={String(measurement.faces)} />
            <Metric
              label="Bounds"
              value={measurement.bounds.size.map((value) => formatLength(value)).join(" × ")}
            />
            <Metric label="Surface area" value={formatArea(measurement.surfaceArea)} />
            <Metric
              label="Volume"
              value={
                measurement.volume === null
                  ? "open surface"
                  : formatVolume(measurement.volume)
              }
            />
            <Metric label="Edge length" value={formatLength(measurement.totalEdgeLength)} />
            {measurement.boundaryEdges > 0 && (
              <Metric
                label={spec?.dimension === 2 ? "Perimeter" : "Boundary length"}
                value={formatLength(measurement.boundaryLength)}
              />
            )}
            {cornerAngle !== null && (
              <Metric label="Corner angle" value={`${cornerAngle.toFixed(1)}°`} />
            )}
          </dl>
        ) : (
          <p className="text-xs text-dim">No measurement is available for an unknown type.</p>
        )}
      </Section>

      <Section title="Parameters">
        {object.mesh ? (
          <div
            role="note"
            className="rounded-lg border border-warn/30 bg-warn/10 px-3 py-2 text-[11px] leading-relaxed text-warn"
          >
            Free mesh — parameters no longer apply. Undo the bake to restore the parametric
            form.
          </div>
        ) : (
          <>
            {Object.entries(spec?.params ?? {}).map(([key, param]) => (
              <ParameterField
                key={`${object.id}:${key}`}
                object={object}
                paramKey={key}
                param={param}
                onCommit={(value) =>
                  dispatch(
                    [
                      {
                        type: "SET_PARAMS",
                        target: object.id,
                        params: { [key]: { value, unit: "mm" } },
                      },
                    ],
                    { source: "mouse", label: `Set ${object.name} ${paramLabel(key)}` },
                  )
                }
              />
            ))}
            {spec && (
              <div className="border-t border-line pt-3">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] text-dim">Resolution</span>
                  <span className="text-[10px] text-dim">segments</span>
                </div>
                <div className="mt-2 grid grid-cols-2 gap-2">
                  <NumberField
                    label="U segments"
                    value={object.resolution?.uSegments ?? spec.tessellation.uSegments}
                    min={2}
                    max={512}
                    step={1}
                    onCommit={(value) =>
                      dispatch(
                        [
                          {
                            type: "SET_RESOLUTION",
                            target: object.id,
                            resolution: { uSegments: Math.round(value) },
                          },
                        ],
                        { source: "mouse", label: `Set ${object.name} resolution` },
                      )
                    }
                  />
                  <NumberField
                    label="V segments"
                    value={object.resolution?.vSegments ?? spec.tessellation.vSegments}
                    min={1}
                    max={256}
                    step={1}
                    onCommit={(value) =>
                      dispatch(
                        [
                          {
                            type: "SET_RESOLUTION",
                            target: object.id,
                            resolution: { vSegments: Math.round(value) },
                          },
                        ],
                        { source: "mouse", label: `Set ${object.name} resolution` },
                      )
                    }
                  />
                </div>
                <p className="mt-2 text-[11px] leading-relaxed text-dim">
                  Tessellation counts are saved per object. Generators that do not use a
                  direction ignore that count.
                </p>
              </div>
            )}
            {spec && (
              <p className="text-[11px] leading-relaxed text-dim">
                Editing vertices converts this to a free mesh; parameters will no longer apply.
              </p>
            )}
          </>
        )}
        {!spec && <p className="text-xs text-dim">This object type is no longer registered.</p>}
      </Section>

      <Section title="Appearance">
        <OpacitySlider object={object} />

        <Toggle
          label="Wireframe"
          checked={object.appearance.wireframe}
          onChange={(value) => setAppearance({ wireframe: value })}
        />

        <div className="grid grid-cols-2 gap-2">
          <Toggle
            label="Vertices"
            checked={object.appearance.showVertices}
            onChange={(value) => setAppearance({ showVertices: value })}
          />
          <Toggle
            label="Edges"
            checked={object.appearance.showEdges}
            onChange={(value) => setAppearance({ showEdges: value })}
          />
        </div>

        {spec && hasDiagonals(spec) && (
          <Toggle
            label="Diagonals"
            checked={object.appearance.showDiagonals}
            onChange={(value) => setAppearance({ showDiagonals: value })}
          />
        )}

        {spec && !hasDiagonals(spec) && (
          <p className="text-[11px] leading-relaxed text-dim">
            Diagonals are not defined on a {spec.label.toLowerCase()}, so that control is hidden.
          </p>
        )}
      </Section>

      {Object.keys(object.params).length > 0 && (
        <Section title="Stored parameters">
          <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-[11px]">
            {Object.entries(object.params).map(([key, value]) => (
              <div key={key} className="flex items-center justify-between gap-2">
                <dt className="truncate text-dim">{paramLabel(key)}</dt>
                <dd className="font-mono text-muted">{formatLength(value.value)}</dd>
              </div>
            ))}
          </dl>
        </Section>
      )}
    </div>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <dt className="truncate text-dim">{label}</dt>
      <dd className="truncate text-right font-mono text-muted">{value}</dd>
    </div>
  );
}

function ParameterField({
  object,
  paramKey,
  param,
  onCommit,
}: {
  object: SceneObject;
  paramKey: string;
  param: ParamSpec;
  onCommit: (value: number) => void;
}) {
  return (
    <div className="flex items-end justify-between gap-3">
      <div className="min-w-0 flex-1">
        <NumberField
          label={paramLabel(paramKey)}
          value={object.params[paramKey]?.value ?? param.default}
          min={param.min}
          max={param.max}
          step={1}
          suffix="mm"
          onCommit={onCommit}
        />
      </div>
      <span className="pb-1.5 text-right text-[10px] text-dim">
        {formatLength(param.min)}–{formatLength(param.max)}
      </span>
    </div>
  );
}

export function PropertiesPanel() {
  const document = useSceneStore((state) => state.document);
  const selection = useSceneStore((state) => state.selection);
  const clearSelection = useSceneStore((state) => state.clearSelection);

  const selected = selection
    .map((id) => document.objects.find((object) => object.id === id))
    .filter((object): object is SceneObject => object !== undefined);

  return (
    <section className="overflow-hidden rounded-2xl border border-line bg-panel/80">
      <div className="flex items-center justify-between border-b border-line px-5 py-3">
        <div className="flex items-center gap-3">
          <h2 className="text-sm font-semibold tracking-wide">Properties</h2>
          <span className="rounded-full border border-line-2 px-2 py-0.5 text-[11px] text-muted">
            {selection.length === 0
              ? "none selected"
              : `${selection.length} of ${document.objects.length}`}
          </span>
        </div>
        {selection.length > 1 && (
          <button
            type="button"
            onClick={clearSelection}
            className="text-[11px] text-accent transition hover:text-ink"
          >
            clear
          </button>
        )}
      </div>

      {selected.length === 1 ? (
        <Editor object={selected[0]} />
      ) : selected.length === 0 ? (
        <div className="px-5 py-8 text-center">
          <p className="text-sm font-medium text-muted">Nothing selected</p>
          <p className="mx-auto mt-1 max-w-xs text-xs leading-relaxed text-dim">
            Click a surface in the viewport or an object in the scene list to edit its
            parameters, transform and appearance.
          </p>
        </div>
      ) : (
        <div className="px-5 py-8">
          <p className="text-sm font-medium text-muted">
            {selected.length} objects selected
          </p>
          <p className="mt-1 text-xs leading-relaxed text-dim">
            Select one object to edit it. Ctrl-click in the viewport or the scene list to
            narrow the selection.
          </p>
          <ul className="mt-3 flex flex-wrap gap-1.5">
            {selected.map((object) => (
              <li
                key={object.id}
                className="rounded-full border border-line-2 bg-panel-2/60 px-2 py-0.5 text-[11px] text-muted"
              >
                {object.name}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
