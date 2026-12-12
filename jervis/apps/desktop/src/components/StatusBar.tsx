import { cn } from "../lib/cn";
import { useCoreStore } from "../state/useCoreStore";
import { useSceneStore } from "../state/useSceneStore";

const STATE_LABEL: Record<string, string> = {
  idle: "Starting",
  connecting: "Connecting",
  open: "Ready",
  reconnecting: "Reconnecting",
  closed: "Offline",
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
  const version = useCoreStore((state) => state.version);
  const objects = useSceneStore((state) => state.document.objects.length);
  const undoDepth = useSceneStore((state) => state.undoDepth);
  const redoDepth = useSceneStore((state) => state.redoDepth);

  const tone = connection === "open" ? "ok" : connection === "closed" ? "bad" : "warn";

  return (
    <header className="flex items-center justify-between border-b border-line px-6 py-3">
      <div className="flex items-center gap-3">
        <div className="grid size-8 place-items-center rounded-lg bg-gradient-to-br from-accent to-accent-2 text-sm font-bold text-void">
          J
        </div>
        <div>
          <div className="text-sm font-semibold tracking-wide">JERVIS</div>
          <div className="text-[11px] text-dim">Just an Extremely Responsive Virtual Intelligent System</div>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Pill label="Jervis" value={STATE_LABEL[connection] ?? connection} tone={tone} />
        <Pill label="Core" value={version ? `v${version}` : "—"} tone={connection === "open" ? "ok" : "idle"} />
        <Pill label="Objects" value={String(objects)} tone={objects > 0 ? "ok" : "idle"} />
        <Pill label="History" value={`${undoDepth} / ${redoDepth}`} tone={undoDepth > 0 ? "ok" : "idle"} />
        <Pill label="Network" value="Loopback only" tone="ok" />
        <Pill label="AI" value={online ? "Online" : "Offline"} tone={online ? "ok" : "idle"} />
        <Pill label="Mic" value="Off" tone="idle" />
        <Pill label="Camera" value="Off" tone="idle" />
        <Pill label="Save" value="Ready" tone="ok" />
      </div>
    </header>
  );
}
