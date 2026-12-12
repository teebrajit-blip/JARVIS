import { useEffect } from "react";

import { CommandBar } from "./components/CommandBar";
import { IpcContract } from "./components/IpcContract";
import { LogConsole } from "./components/LogConsole";
import { PingPanel } from "./components/PingPanel";
import { ScenePanel } from "./components/ScenePanel";
import { StatusBar } from "./components/StatusBar";
import { useCoreStore } from "./state/useCoreStore";
import { useSceneStore } from "./state/useSceneStore";

function Check({ ok, children }: { ok: boolean; children: React.ReactNode }) {
  return (
    <li className="flex items-start gap-2 text-xs">
      <span
        className={
          ok
            ? "mt-0.5 grid size-4 shrink-0 place-items-center rounded-full border border-ok/40 bg-ok/15 text-[10px] text-ok"
            : "mt-0.5 grid size-4 shrink-0 place-items-center rounded-full border border-line-2 bg-panel-2 text-[10px] text-dim"
        }
      >
        {ok ? "✓" : "·"}
      </span>
      <span className={ok ? "text-ink" : "text-muted"}>{children}</span>
    </li>
  );
}

function PhaseCard() {
  const objects = useSceneStore((state) => state.document.objects.length);
  const undoDepth = useSceneStore((state) => state.undoDepth);
  const redoDepth = useSceneStore((state) => state.redoDepth);

  return (
    <section className="rounded-2xl border border-line bg-panel/80 p-5">
      <p className="text-[11px] uppercase tracking-[0.18em] text-accent">Phase 2 · Scene pipeline</p>
      <h2 className="mt-2 text-lg font-semibold tracking-tight">Every change is a command</h2>
      <p className="mt-2 text-xs leading-relaxed text-muted">
        The scene is a single document. Commands are validated against shared schemas and
        applied through one engine, which records Immer patches for undo and redo.
      </p>
      <ul className="mt-4 space-y-2">
        <Check ok>One scene store; Immer patches for history</Check>
        <Check ok>Typed command envelope, Zod-validated at the boundary</Check>
        <Check ok>Offline grammar: create, appearance, delete, undo, redo</Check>
        <Check ok>Selection lives outside the document</Check>
        <Check ok={objects > 0}>Create something from the command bar</Check>
        <Check ok={undoDepth > 0}>
          Change history ({undoDepth} undo{redoDepth > 0 ? `, ${redoDepth} redo` : ""})
        </Check>
      </ul>
    </section>
  );
}

export default function App() {
  const start = useCoreStore((state) => state.start);

  useEffect(() => {
    void start();
  }, [start]);

  return (
    <div className="flex h-full flex-col">
      <StatusBar />

      <main className="grid min-h-0 flex-1 auto-rows-max grid-cols-1 content-start gap-4 overflow-y-auto px-6 py-5 lg:grid-cols-3">
        <div className="flex min-h-0 flex-col gap-4 lg:col-span-2">
          <ScenePanel />
          <LogConsole />
        </div>
        <aside className="min-h-0 space-y-4 overflow-y-auto">
          <PhaseCard />
          <PingPanel />
          <IpcContract />
        </aside>
      </main>

      <CommandBar />
    </div>
  );
}
