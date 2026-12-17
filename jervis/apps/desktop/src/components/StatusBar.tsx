import { cn } from "../lib/cn";
import { useCoreStore } from "../state/useCoreStore";
import { useGestureStore } from "../state/useGestureStore";
import { useProjectStore } from "../state/useProjectStore";
import { useSceneStore } from "../state/useSceneStore";
import { useVoiceStore } from "../state/useVoiceStore";

const STATE_LABEL: Record<string, string> = {
  idle: "Starting",
  connecting: "Connecting",
  open: "Ready",
  reconnecting: "Reconnecting",
  closed: "Offline",
};

const ASSISTANT_STATE_LABEL: Record<string, string> = {
  idle: "Idle",
  listening: "Listening",
  processing: "Thinking",
  speaking: "Speaking",
  error: "Error",
};

const GESTURE_STATE_LABEL: Record<string, string> = {
  idle: "Idle",
  armed: "Armed",
  rotate: "Orbit",
  "grab-vertex": "Vertex",
  "grab-object": "Object",
  "two-hand": "Two-hand",
};

function Pill({
  label,
  value,
  tone = "idle",
}: {
  label: string;
  value: string;
  tone?: "ok" | "warn" | "bad" | "idle";
}) {
  const dot = {
    ok: "bg-ok",
    warn: "bg-warn",
    bad: "bg-bad",
    idle: "bg-dim",
  }[tone];

  return (
    <div className="flex items-center gap-2 rounded-full border border-line bg-panel-2/60 px-3 py-1">
      <span className={cn("size-1.5 rounded-full", dot)} />
      <span className="text-[11px] uppercase tracking-wider text-muted">{label}</span>
      <span className="text-xs font-medium text-ink">{value}</span>
    </div>
  );
}

export function StatusBar() {
  const connection = useCoreStore((state) => state.connection);
  const online = useCoreStore((state) => state.online);
  const aiEnabled = useCoreStore((state) => state.aiEnabled);
  const version = useCoreStore((state) => state.version);
  const objects = useSceneStore((state) => state.document.objects.length);
  const undoDepth = useSceneStore((state) => state.undoDepth);
  const redoDepth = useSceneStore((state) => state.redoDepth);
  const projectName = useProjectStore((state) => state.name);
  const saveStatus = useProjectStore((state) => state.status);
  const gestureEnabled = useGestureStore((state) => state.enabled);
  const gestureMode = useGestureStore((state) => state.mode);
  const gesturePhase = useGestureStore((state) => state.phase);
  const cameraActive = useGestureStore((state) => state.cameraActive);
  const gestureSnapshot = useGestureStore((state) => state.snapshot);
  const simulationRunning = useGestureStore((state) => state.simulation.running);
  const voiceState = useVoiceStore((state) => state.state);
  const voiceActive = useVoiceStore((state) => state.active);
  const microphone = useVoiceStore((state) => state.microphone);
  const wakeWord = useVoiceStore((state) => state.wakeWord);

  const cameraValue = cameraActive
    ? "Active"
    : !gestureEnabled
      ? "Off"
      : gesturePhase === "paused"
        ? "Paused"
        : gesturePhase === "starting"
          ? "Starting"
          : gesturePhase === "error"
            ? "Error"
            : "Off";
  const cameraTone: "ok" | "warn" | "bad" | "idle" = cameraActive
    ? "ok"
    : gesturePhase === "error" && gestureEnabled
      ? "bad"
      : gestureEnabled && (gesturePhase === "starting" || gesturePhase === "paused")
        ? "warn"
        : "idle";
  const gestureValue = !gestureEnabled
    ? "Off"
    : gesturePhase === "error"
      ? "Error"
      : gesturePhase === "paused"
        ? "Paused"
        : gestureMode === "simulation"
          ? simulationRunning
            ? "Simulated"
            : "Sim ready"
          : gesturePhase === "starting"
            ? "Starting"
            : gestureSnapshot
              ? (GESTURE_STATE_LABEL[gestureSnapshot.state] ?? gestureSnapshot.state)
              : "Idle";
  const gestureTone: "ok" | "warn" | "bad" | "idle" = !gestureEnabled
    ? "idle"
    : gesturePhase === "error"
      ? "bad"
      : gesturePhase === "starting" || gesturePhase === "paused"
        ? "warn"
        : simulationRunning || (gestureSnapshot?.handCount ?? 0) > 0
          ? "ok"
          : gesturePhase === "active"
            ? "warn"
            : "idle";

  const tone = connection === "open" ? "ok" : connection === "closed" ? "bad" : "warn";
  const voiceTone: "ok" | "warn" | "bad" | "idle" =
    voiceState === "error"
      ? "bad"
      : voiceState === "listening" || voiceState === "speaking"
        ? "ok"
        : voiceState === "processing"
          ? "warn"
          : "idle";
  const micValue = microphone ? "On" : voiceActive ? "Unavailable" : "Off";
  const micTone: "ok" | "warn" | "bad" | "idle" = microphone ? "ok" : voiceActive ? "warn" : "idle";
  const saveTone: "ok" | "warn" | "bad" | "idle" =
    saveStatus === "clean" ? "ok" : saveStatus === "error" ? "bad" : saveStatus === "dirty" ? "warn" : "idle";
  const saveLabel =
    saveStatus === "clean"
      ? "Saved"
      : saveStatus === "saving"
        ? "Saving"
        : saveStatus === "dirty"
          ? "Unsaved"
          : saveStatus === "error"
            ? "Failed"
            : "Unsaved";

  return (
    <header className="flex items-center justify-between border-b border-line px-6 py-3">
      <div className="flex items-center gap-3">
        <div className="grid size-8 place-items-center rounded-lg bg-gradient-to-br from-accent to-accent-2 text-sm font-bold text-void">
          J
        </div>
        <div>
          <div className="text-sm font-semibold tracking-wide">JERVIS</div>
          <div className="text-[11px] text-dim">
            {projectName} · Just an Extremely Responsive Virtual Intelligent System
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Pill label="Jervis" value={STATE_LABEL[connection] ?? connection} tone={tone} />
        <Pill label="Assistant" value={ASSISTANT_STATE_LABEL[voiceState] ?? voiceState} tone={voiceTone} />
        <Pill label="Core" value={version ? `v${version}` : "—"} tone={connection === "open" ? "ok" : "idle"} />
        <Pill label="Objects" value={String(objects)} tone={objects > 0 ? "ok" : "idle"} />
        <Pill label="History" value={`${undoDepth} / ${redoDepth}`} tone={undoDepth > 0 ? "ok" : "idle"} />
        <Pill label="Network" value="Loopback only" tone="ok" />
        <Pill
          label="AI"
          value={online ? "Online" : "Offline"}
          tone={online ? "ok" : aiEnabled ? "warn" : "idle"}
        />
        <Pill label="Mic" value={micValue} tone={micTone} />
        <Pill label="Wake" value={wakeWord ? "Ready" : "Off"} tone={wakeWord ? "ok" : "idle"} />
        <Pill label="Camera" value={cameraValue} tone={cameraTone} />
        <Pill label="Gesture" value={gestureValue} tone={gestureTone} />
        <Pill label="Save" value={saveLabel} tone={saveTone} />
      </div>
    </header>
  );
}
