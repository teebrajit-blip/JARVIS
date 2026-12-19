import {
  angleDegrees,
  formatArea,
  formatLength,
  formatVolume,
  objectMeasurement,
  objectMesh,
} from "@jervis/geometry";
import {
  GRID_SNAP_MM,
  isClick,
  pointerDelta,
  rotationFromDrag,
  snapToGrid,
  type PointerSample,
} from "@jervis/interaction";
import {
  createSceneView,
  loadStoredQuality,
  saveStoredQuality,
  type QualityState,
  type QualityTier,
  type SceneView,
} from "@jervis/renderer";
import { createId, type SceneObject } from "@jervis/scene";
import { useEffect, useRef, useState } from "react";

import { inputLeases } from "../lib/leases";
import { registerViewport } from "../lib/viewportBridge";
import { useGestureStore } from "../state/useGestureStore";
import { useSceneStore } from "../state/useSceneStore";

interface DragState {
  pointerId: number;
  /** Set while dragging a selected object; null while orbiting the camera. */
  objectId: string | null;
  start: PointerSample;
  last: PointerSample;
  sessionId: string;
  source: "mouse" | "touch";
  moved: boolean;
  /** 2D mode: object position at grab start, in millimetres. */
  basePosition?: [number, number, number];
  /** 2D mode: grabbed point on the object's XY plane. */
  startWorld?: [number, number, number];
}

const GESTURE_STATE_LABEL: Record<string, string> = {
  idle: "Idle",
  armed: "Armed",
  rotate: "Orbit",
  "grab-vertex": "Vertex grab",
  "grab-object": "Object grab",
  "two-hand": "Two-hand",
};

const SIMULATION_TRACES: Array<{ name: string; label: string }> = [
  { name: "vertex_drag", label: "Vertex drag trace" },
  { name: "arm_and_orbit", label: "Arm and orbit trace" },
  { name: "relax_and_arm", label: "Relax then arm trace" },
  { name: "fist_stop", label: "Fist stop trace" },
  { name: "two_hand", label: "Two-hand scale trace" },
];

function browserStorage(): Storage | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

function SectionControls() {
  const section = useSceneStore((state) => state.document.section);
  const dispatch = useSceneStore((state) => state.dispatch);
  const active = section ?? { enabled: false, axis: "x" as const, offset: 0 };
  const [draft, setDraft] = useState(String(active.offset));

  useEffect(() => {
    setDraft(String(active.offset));
  }, [active.offset]);

  const update = (patch: {
    enabled?: boolean;
    axis?: "x" | "y" | "z";
    offset?: number;
  }) => {
    dispatch([{ type: "SET_SECTION_PLANE", ...patch }], {
      source: "mouse",
      label: "Change cross-section",
    });
  };

  const commitOffset = () => {
    const parsed = Number(draft);
    if (!Number.isFinite(parsed)) {
      setDraft(String(active.offset));
      return;
    }
    if (parsed !== active.offset) update({ offset: parsed });
  };

  return (
    <div className="flex items-center gap-1.5 rounded-lg border border-line-2 px-2 py-1 text-[11px]">
      <button
        type="button"
        aria-pressed={active.enabled}
        onClick={() => update({ enabled: !active.enabled })}
        className={
          active.enabled
            ? "font-medium text-accent transition hover:text-ink"
            : "font-medium text-muted transition hover:text-ink"
        }
      >
        Section · {active.enabled ? "On" : "Off"}
      </button>
      <select
        aria-label="Section axis"
        value={active.axis}
        onChange={(event) => update({ axis: event.target.value as "x" | "y" | "z" })}
        className="rounded border border-line-2 bg-void px-1 py-0.5 text-[11px] text-muted outline-none"
      >
        <option value="x">X</option>
        <option value="y">Y</option>
        <option value="z">Z</option>
      </select>
      <input
        aria-label="Section offset"
        type="number"
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commitOffset}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            event.currentTarget.blur();
          } else if (event.key === "Escape") {
            setDraft(String(active.offset));
            event.currentTarget.blur();
          }
        }}
        className="w-16 rounded border border-line-2 bg-void px-1.5 py-0.5 font-mono text-[11px] text-muted outline-none focus:border-accent/60"
      />
      <span className="text-dim">mm</span>
    </div>
  );
}

interface Annotation {
  measurement: ReturnType<typeof objectMeasurement>;
  cornerAngle: number | null;
}

function annotationFor(object: SceneObject | undefined): Annotation | null {
  if (!object) return null;
  try {
    const measurement = objectMeasurement(object);
    const mesh = objectMesh(object);
    const face = mesh.polyFaces[0];
    let cornerAngle: number | null = null;
    if (face && face.length >= 3) {
      const point = (index: number): [number, number, number] => [
        mesh.positions[index * 3],
        mesh.positions[index * 3 + 1],
        mesh.positions[index * 3 + 2],
      ];
      cornerAngle = angleDegrees(point(face[face.length - 1]), point(face[0]), point(face[1]));
    }
    return { measurement, cornerAngle };
  } catch {
    return null;
  }
}

export function Viewport() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<SceneView | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const activePointers = useRef(0);
  const previousCount = useRef(0);
  const [failed, setFailed] = useState(false);
  const [simulationTrace, setSimulationTrace] = useState("vertex_drag");
  const [quality, setQuality] = useState<QualityTier>(() => loadStoredQuality(browserStorage()));
  const [qualityState, setQualityState] = useState<QualityState | null>(null);

  const document = useSceneStore((state) => state.document);
  const selection = useSceneStore((state) => state.selection);
  const previousMode = useRef(document.viewMode ?? "3d");
  const select = useSceneStore((state) => state.select);
  const clearSelection = useSceneStore((state) => state.clearSelection);
  const dispatch = useSceneStore((state) => state.dispatch);

  // Native handlers read current data without rebuilding the WebGL view.
  const documentRef = useRef(document);
  const selectionRef = useRef(selection);
  documentRef.current = document;
  selectionRef.current = selection;

  useEffect(() => {
    const canvas = canvasRef.current;
    const wrapper = wrapperRef.current;
    if (!canvas || !wrapper) return;

    let view: SceneView;
    const storage = browserStorage();
    const initialQuality = loadStoredQuality(storage);
    try {
      view = createSceneView({
        canvas,
        quality: initialQuality,
        qualityStorage: storage,
      });
    } catch (error) {
      console.error("Could not start the WebGL viewport.", error);
      setFailed(true);
      return;
    }
    setQuality(initialQuality);
    setQualityState(view.getQuality());
    const unsubscribeQuality = view.subscribeQuality(setQualityState);

    const leases = inputLeases;
    const objectLease = (id: string) => `object:${id}` as const;

    const finishDrag = (event: PointerEvent, cancelled: boolean) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      dragRef.current = null;
      canvas.style.cursor = "";

      if (drag.objectId) {
        leases.release(objectLease(drag.objectId), drag.source);
        view.setControlsEnabled(true);
        if (canvas.hasPointerCapture(event.pointerId)) {
          canvas.releasePointerCapture(event.pointerId);
        }
        return;
      }

      leases.release("camera", drag.source);
      const end: PointerSample = { x: event.clientX, y: event.clientY, time: performance.now() };
      if (!cancelled && !drag.moved && activePointers.current <= 1 && isClick(drag.start, end)) {
        const id = view.pickAt(event.clientX, event.clientY);
        if (id) select(id, event.ctrlKey || event.metaKey || event.shiftKey);
        else clearSelection();
      }
    };

    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0) return;
      activePointers.current += 1;

      if (activePointers.current > 1) {
        // A second finger is a pinch; never treat the first lift as a click.
        if (dragRef.current) dragRef.current.moved = true;
        return;
      }

      const source = event.pointerType === "touch" ? "touch" : "mouse";
      const now = performance.now();
      const start: PointerSample = { x: event.clientX, y: event.clientY, time: now };
      const id = view.pickAt(event.clientX, event.clientY);
      const isSelected = id !== null && selectionRef.current.includes(id);

      if (id && isSelected) {
        if (!leases.request(objectLease(id), source, now)) return;
        view.setControlsEnabled(false);
        canvas.style.cursor = "grabbing";
        canvas.setPointerCapture(event.pointerId);
        const object = documentRef.current.objects.find((item) => item.id === id);
        let basePosition: [number, number, number] | undefined;
        let startWorld: [number, number, number] | undefined;
        if (documentRef.current.viewMode === "2d" && object) {
          basePosition = [...object.transform.position] as [number, number, number];
          startWorld =
            view.dragPointOnCameraPlane(event.clientX, event.clientY, basePosition) ??
            undefined;
        }
        dragRef.current = {
          pointerId: event.pointerId,
          objectId: id,
          start,
          last: start,
          sessionId: createId("drag"),
          source,
          moved: false,
          basePosition,
          startWorld,
        };
        // Keep OrbitControls from starting an orbit on the same press. Capture
        // listeners on the wrapper run before the canvas target listener.
        event.preventDefault();
        event.stopPropagation();
        return;
      }

      if (!leases.request("camera", source, now)) return;
      dragRef.current = {
        pointerId: event.pointerId,
        objectId: null,
        start,
        last: start,
        sessionId: createId("camera"),
        source,
        moved: false,
      };
    };

    const onPointerMove = (event: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;

      const now = performance.now();
      const sample: PointerSample = { x: event.clientX, y: event.clientY, time: now };
      const delta = pointerDelta(drag.last, sample);
      drag.last = sample;
      if (pointerDelta(drag.start, sample).distance > 2) drag.moved = true;

      if (!drag.objectId) {
        leases.renew("camera", drag.source, now);
        return;
      }

      leases.renew(objectLease(drag.objectId), drag.source, now);
      if (Math.abs(delta.dx) < 0.05 && Math.abs(delta.dy) < 0.05) return;

      const object = documentRef.current.objects.find((item) => item.id === drag.objectId);
      if (documentRef.current.viewMode === "2d") {
        const base = drag.basePosition;
        if (!object || !base) return;
        const startPoint =
          drag.startWorld ??
          view.dragPointOnCameraPlane(drag.start.x, drag.start.y, base);
        const endPoint = view.dragPointOnCameraPlane(event.clientX, event.clientY, base);
        if (!startPoint || !endPoint) return;
        const position: [number, number, number] = [
          snapToGrid(base[0] + endPoint[0] - startPoint[0], GRID_SNAP_MM),
          snapToGrid(base[1] + endPoint[1] - startPoint[1], GRID_SNAP_MM),
          base[2],
        ];
        dispatch(
          [{ type: "TRANSFORM", target: drag.objectId, transform: { position } }],
          {
            source: "mouse",
            sessionId: drag.sessionId,
            label: `Move ${object.name}`,
          },
        );
        return;
      }

      dispatch(
        [
          {
            type: "TRANSFORM",
            target: drag.objectId,
            rotate: rotationFromDrag(delta.dx, delta.dy),
          },
        ],
        {
          source: "mouse",
          sessionId: drag.sessionId,
          label: `Rotate ${object?.name ?? "object"}`,
        },
      );
    };

    const onPointerUp = (event: PointerEvent) => {
      activePointers.current = Math.max(0, activePointers.current - 1);
      finishDrag(event, false);
    };

    const onPointerCancel = (event: PointerEvent) => {
      activePointers.current = Math.max(0, activePointers.current - 1);
      finishDrag(event, true);
    };

    const options = { capture: true } as const;
    wrapper.addEventListener("pointerdown", onPointerDown, options);
    wrapper.addEventListener("pointermove", onPointerMove, options);
    wrapper.addEventListener("pointerup", onPointerUp, options);
    wrapper.addEventListener("pointercancel", onPointerCancel, options);

    viewRef.current = view;
    registerViewport(view);

    // The renderer only paints when something changes. Showing the window again
    // must not wait for the first interaction, so repaint on focus and when the
    // document becomes visible.
    const repaint = () => view.requestRender();
    const repaintWhenVisible = () => {
      if (window.document.visibilityState === "visible") view.requestRender();
    };
    window.addEventListener("focus", repaint);
    window.document.addEventListener("visibilitychange", repaintWhenVisible);

    return () => {
      registerViewport(null);
      unsubscribeQuality();
      window.removeEventListener("focus", repaint);
      window.document.removeEventListener("visibilitychange", repaintWhenVisible);
      wrapper.removeEventListener("pointerdown", onPointerDown, options);
      wrapper.removeEventListener("pointermove", onPointerMove, options);
      wrapper.removeEventListener("pointerup", onPointerUp, options);
      wrapper.removeEventListener("pointercancel", onPointerCancel, options);
      leases.releaseAll("mouse");
      leases.releaseAll("touch");
      dragRef.current = null;
      activePointers.current = 0;
      view.dispose();
      viewRef.current = null;
    };
  }, [clearSelection, dispatch, select]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.setDocument(document, selection);
    const mode = document.viewMode ?? "3d";
    if (previousCount.current === 0 && document.objects.length > 0) view.frameAll();
    else if (previousMode.current !== mode) view.frameAll();
    previousCount.current = document.objects.length;
    previousMode.current = mode;
  }, [document, selection]);

  const viewMode = document.viewMode ?? "3d";
  const section = document.section;
  const selectedObject =
    selection.length === 1
      ? document.objects.find((object) => object.id === selection[0])
      : undefined;
  const annotation = viewMode === "2d" ? annotationFor(selectedObject) : null;
  const setViewMode = (mode: "2d" | "3d") => {
    dispatch([{ type: "SET_VIEW_MODE", mode }], {
      source: "mouse",
      label: `Switch to ${mode.toUpperCase()} view`,
    });
  };
  const changeQuality = (tier: QualityTier) => {
    setQuality(tier);
    saveStoredQuality(browserStorage(), tier);
    viewRef.current?.setQuality(tier);
  };

  const count = document.objects.length;
  const selected = selection.length;

  const gestureEnabled = useGestureStore((state) => state.enabled);
  const gestureMode = useGestureStore((state) => state.mode);
  const gesturePhase = useGestureStore((state) => state.phase);
  const cameraActive = useGestureStore((state) => state.cameraActive);
  const gestureWorker = useGestureStore((state) => state.worker);
  const gestureDelegate = useGestureStore((state) => state.delegate);
  const gestureError = useGestureStore((state) => state.error);
  const gestureWarning = useGestureStore((state) => state.warning);
  const gestureSnapshot = useGestureStore((state) => state.snapshot);
  const gestureNotice = useGestureStore((state) => state.notice);
  const simulation = useGestureStore((state) => state.simulation);
  const setGestureEnabled = useGestureStore((state) => state.setEnabled);
  const simulateHand = useGestureStore((state) => state.simulate);
  const startCamera = useGestureStore((state) => state.startCamera);
  const dismissNotice = useGestureStore((state) => state.dismissNotice);

  const gestureStateLabel = gestureSnapshot ? GESTURE_STATE_LABEL[gestureSnapshot.state] : "Idle";
  const cameraStatusText = cameraActive
    ? "Camera active"
    : gesturePhase === "paused"
      ? "Camera paused — window hidden"
      : gesturePhase === "starting"
        ? "Starting camera…"
        : gesturePhase === "error"
          ? "Camera unavailable"
          : "Camera off";

  return (
    <section className="overflow-hidden rounded-2xl border border-line bg-panel/80">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-3">
        <div className="flex items-center gap-3">
          <h2 className="text-sm font-semibold tracking-wide">Viewport</h2>
          <span className="rounded-full border border-line-2 px-2 py-0.5 text-[11px] text-muted">
            {count} object{count === 1 ? "" : "s"}
          </span>
          {selected > 0 && (
            <span className="rounded-full border border-accent/40 bg-accent/10 px-2 py-0.5 text-[11px] text-accent">
              {selected} selected
            </span>
          )}
          <span className="hidden text-[11px] text-dim sm:inline">WebGL · millimetres</span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex overflow-hidden rounded-lg border border-line-2 text-xs font-medium">
            <button
              type="button"
              aria-pressed={viewMode === "2d"}
              onClick={() => setViewMode("2d")}
              className={
                viewMode === "2d"
                  ? "bg-accent/15 px-2.5 py-1.5 text-accent"
                  : "px-2.5 py-1.5 text-muted transition hover:text-ink"
              }
            >
              2D
            </button>
            <button
              type="button"
              aria-pressed={viewMode === "3d"}
              onClick={() => setViewMode("3d")}
              className={
                viewMode === "3d"
                  ? "bg-accent/15 px-2.5 py-1.5 text-accent"
                  : "px-2.5 py-1.5 text-muted transition hover:text-ink"
              }
            >
              3D
            </button>
          </div>
          <SectionControls />
          <select
            aria-label="Render quality"
            value={quality}
            onChange={(event) => changeQuality(event.target.value as QualityTier)}
            title={`Current render quality: ${qualityState?.label ?? quality}`}
            className="rounded-lg border border-line-2 bg-void px-2 py-1.5 text-xs text-muted outline-none transition hover:text-ink"
          >
            <option value="auto">
              Quality · Auto{qualityState && quality === "auto" ? ` (${qualityState.label})` : ""}
            </option>
            <option value="high">Quality · High</option>
            <option value="medium">Quality · Medium</option>
            <option value="low">Quality · Low</option>
          </select>
          <button
            type="button"
            aria-pressed={gestureEnabled}
            onClick={() => setGestureEnabled(!gestureEnabled)}
            className={
              gestureEnabled
                ? "rounded-lg border border-accent/50 bg-accent/15 px-2.5 py-1.5 text-xs font-medium text-accent transition hover:bg-accent/20"
                : "rounded-lg border border-line-2 px-2.5 py-1.5 text-xs font-medium text-muted transition hover:text-ink"
            }
          >
            Gesture control · {gestureEnabled ? "On" : "Off"}
          </button>
          <select
            aria-label="Simulated hand trace"
            value={simulationTrace}
            onChange={(event) => setSimulationTrace(event.target.value)}
            disabled={simulation.running}
            className="rounded-lg border border-line-2 bg-void px-2 py-1.5 text-xs text-muted outline-none transition hover:text-ink disabled:cursor-wait disabled:opacity-60"
          >
            {SIMULATION_TRACES.map((trace) => (
              <option key={trace.name} value={trace.name}>
                {trace.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => simulateHand(simulationTrace)}
            disabled={simulation.running}
            title="Replay a recorded hand trace without using the webcam"
            className="rounded-lg border border-line-2 px-2.5 py-1.5 text-xs font-medium text-muted transition hover:text-ink disabled:cursor-wait disabled:opacity-60"
          >
            {simulation.running ? "Simulating…" : "Simulate hand"}
          </button>
          {gestureEnabled && (gestureMode === "simulation" || gesturePhase === "error") && (
            <button
              type="button"
              onClick={() => startCamera()}
              className="rounded-lg border border-line-2 px-2.5 py-1.5 text-xs font-medium text-muted transition hover:text-ink"
            >
              Use camera
            </button>
          )}
          <button
            type="button"
            onClick={() => viewRef.current?.frameAll()}
            className="rounded-lg border border-line-2 px-2.5 py-1.5 text-xs font-medium text-muted transition hover:text-ink"
          >
            Frame all
          </button>
          <button
            type="button"
            onClick={() => viewRef.current?.resetView()}
            className="rounded-lg border border-line-2 px-2.5 py-1.5 text-xs font-medium text-muted transition hover:text-ink"
          >
            Reset view
          </button>
        </div>
      </div>

      <div ref={wrapperRef} className="relative h-[360px] w-full bg-void md:h-[440px]">
        <canvas
          ref={canvasRef}
          aria-label={viewMode === "2d" ? "2D orthographic viewport" : "3D viewport"}
          tabIndex={0}
          className="block size-full touch-none outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
        />

        {viewMode === "2d" && (
          <div className="pointer-events-none absolute left-3 top-3 z-10 flex max-w-[280px] flex-col items-start gap-1.5 text-[11px]">
            <span className="rounded-full border border-accent/40 bg-accent/15 px-2.5 py-1 font-medium text-accent">
              2D · XY plane · orthographic (orbit locked)
            </span>
            {annotation && selectedObject && (
              <span className="rounded-xl border border-line-2 bg-void/85 px-3 py-2 font-mono text-[10px] leading-relaxed text-muted">
                {selectedObject.name} ·{" "}
                {annotation.measurement.bounds.size
                  .slice(0, 2)
                  .map((value) => formatLength(value))
                  .join(" × ")}
                {annotation.measurement.boundaryEdges > 0
                  ? ` · perimeter ${formatLength(annotation.measurement.boundaryLength)}`
                  : ""}
                {" · "}
                {annotation.measurement.volume === null
                  ? `area ${formatArea(annotation.measurement.surfaceArea)}`
                  : `volume ${formatVolume(annotation.measurement.volume)}`}
                {annotation.cornerAngle !== null
                  ? ` · angle ${annotation.cornerAngle.toFixed(1)}°`
                  : ""}
              </span>
            )}
          </div>
        )}

        {gestureEnabled && (
          <div className="pointer-events-none absolute right-3 top-3 z-10 flex max-w-[250px] flex-col items-end gap-1.5 text-[11px]">
            <div
              className={
                cameraActive
                  ? "flex items-center gap-1.5 rounded-full border border-bad/50 bg-bad/15 px-2.5 py-1 font-medium text-bad"
                  : "flex items-center gap-1.5 rounded-full border border-line-2 bg-void/80 px-2.5 py-1 text-muted"
              }
              role="status"
              aria-live="polite"
            >
              <span
                className={
                  cameraActive
                    ? "size-1.5 animate-pulse rounded-full bg-bad"
                    : "size-1.5 rounded-full bg-dim"
                }
              />
              {cameraStatusText}
            </div>
            {cameraActive && (
              <span className="rounded-full border border-line-2 bg-void/80 px-2 py-0.5 text-dim">
                Frames stay on this device
              </span>
            )}
            {gestureMode === "simulation" && (
              <span className="rounded-full border border-accent/40 bg-accent/15 px-2.5 py-1 font-medium text-accent">
                Simulated hand{simulation.running ? " · running" : ""}
              </span>
            )}
            <span className="rounded-full border border-line-2 bg-void/80 px-2.5 py-1 text-muted">
              Gesture · <span className="font-medium text-ink">{gestureStateLabel}</span>
              {gestureWorker === "loading" ? " · loading model" : ""}
            </span>
            {gestureSnapshot && gestureSnapshot.handCount > 0 && (
              <span className="rounded-full border border-line-2 bg-void/80 px-2 py-0.5 text-dim">
                {gestureSnapshot.handCount} hand{gestureSnapshot.handCount === 1 ? "" : "s"}
                {gestureSnapshot.pinchRatio !== null
                  ? ` · pinch ${gestureSnapshot.pinchRatio.toFixed(2)}`
                  : ""}
                {gestureDelegate ? ` · ${gestureDelegate}` : ""}
              </span>
            )}
          </div>
        )}

        {(gestureNotice || gestureError || gestureWarning) && (
          <div className="absolute left-3 top-3 z-20 flex max-w-sm flex-col gap-2">
            {gestureNotice && (
              <div
                role="status"
                aria-live="polite"
                className="flex items-start gap-2 rounded-xl border border-warn/40 bg-panel/95 px-3 py-2 text-xs leading-relaxed text-ink shadow-lg"
              >
                <span className="mt-0.5 size-1.5 shrink-0 rounded-full bg-warn" />
                <span className="flex-1">{gestureNotice}</span>
                <button
                  type="button"
                  onClick={dismissNotice}
                  className="pointer-events-auto shrink-0 text-[11px] text-accent transition hover:text-ink"
                >
                  Dismiss
                </button>
              </div>
            )}
            {gestureError && (
              <div
                role="alert"
                className="rounded-xl border border-bad/40 bg-panel/95 px-3 py-2 text-xs leading-relaxed text-bad shadow-lg"
              >
                {gestureError}
              </div>
            )}
            {gestureWarning && !gestureError && (
              <div className="rounded-xl border border-warn/40 bg-panel/95 px-3 py-2 text-xs leading-relaxed text-warn shadow-lg">
                {gestureWarning}
              </div>
            )}
          </div>
        )}

        {count === 0 && !failed && (
          <div className="pointer-events-none absolute inset-0 grid place-items-center px-6 text-center">
            <div>
              <p className="text-sm font-medium text-muted">Nothing drawn yet</p>
              <p className="mt-1 max-w-xs text-xs leading-relaxed text-dim">
                Type <code className="font-mono text-accent">create a cube</code> or{" "}
                <code className="font-mono text-accent">create a pentagon</code> to see it
                here. Drag empty space to orbit; drag a selected object to rotate it.
              </p>
            </div>
          </div>
        )}

        {failed && (
          <div className="absolute inset-0 grid place-items-center px-6 text-center">
            <p className="max-w-sm text-xs leading-relaxed text-bad">
              WebGL is unavailable in this window, so the 3D view cannot start. Commands and
              history still work in the panels below.
            </p>
          </div>
        )}

        <div className="pointer-events-none absolute inset-x-3 bottom-3 flex flex-wrap items-center gap-1.5 text-[10px] text-dim">
          {viewMode === "2d" ? (
            <>
              <span className="rounded-full border border-line-2 bg-void/70 px-2 py-0.5">
                drag · pan
              </span>
              <span className="rounded-full border border-line-2 bg-void/70 px-2 py-0.5">
                drag selected · move · 10 mm snap
              </span>
              <span className="rounded-full border border-line-2 bg-void/70 px-2 py-0.5">
                scroll · zoom
              </span>
            </>
          ) : (
            <>
              <span className="rounded-full border border-line-2 bg-void/70 px-2 py-0.5">
                drag · orbit
              </span>
              <span className="rounded-full border border-line-2 bg-void/70 px-2 py-0.5">
                drag selected · rotate
              </span>
              <span className="rounded-full border border-line-2 bg-void/70 px-2 py-0.5">
                scroll · zoom
              </span>
            </>
          )}
          <span className="rounded-full border border-line-2 bg-void/70 px-2 py-0.5">
            click · select
          </span>
          <span className="rounded-full border border-line-2 bg-void/70 px-2 py-0.5">
            Ctrl · add
          </span>
          <span className="rounded-full border border-line-2 bg-void/70 px-2 py-0.5">
            pinch vertex · edit
          </span>
          {section?.enabled && (
            <span className="rounded-full border border-warn/40 bg-warn/10 px-2 py-0.5 text-warn">
              Section {section.axis.toUpperCase()} = {section.offset.toFixed(1)} mm
            </span>
          )}
        </div>
      </div>
    </section>
  );
}
