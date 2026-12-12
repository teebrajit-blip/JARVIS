import { useEffect, useRef } from "react";

import { cn } from "../lib/cn";
import { useCoreStore } from "../state/useCoreStore";

const LEVEL_COLOR = {
  info: "text-muted",
  warn: "text-warn",
  error: "text-bad",
  event: "text-accent",
} as const;

export function LogConsole() {
  const logs = useCoreStore((state) => state.logs);
  const clearLogs = useCoreStore((state) => state.clearLogs);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [logs]);

  return (
    <section className="flex min-h-0 flex-1 flex-col rounded-2xl border border-line bg-panel/80">
      <div className="flex items-center justify-between border-b border-line px-5 py-3">
        <h2 className="text-sm font-semibold tracking-wide">Activity</h2>
        <button
          type="button"
          onClick={clearLogs}
          className="text-[11px] uppercase tracking-wider text-dim transition hover:text-ink"
        >
          Clear
        </button>
      </div>

      <div className="min-h-[9rem] flex-1 overflow-y-auto px-5 py-3 font-mono text-xs leading-relaxed">
        {logs.length === 0 ? (
          <p className="text-dim">Waiting for the core service…</p>
        ) : (
          logs.map((line) => (
            <div key={line.id} className="flex gap-3 py-0.5">
              <span className="shrink-0 text-dim">{line.at}</span>
              <span className={cn("shrink-0 uppercase", LEVEL_COLOR[line.level])}>
                {line.level}
              </span>
              <span className="min-w-0 break-words text-ink/80">{line.text}</span>
            </div>
          ))
        )}
        <div ref={endRef} />
      </div>
    </section>
  );
}
