import { useEffect } from "react";

import { AssistantChat } from "./components/AssistantChat";
import { AssistantSettings } from "./components/AssistantSettings";
import { CommandBar } from "./components/CommandBar";
import { IpcContract } from "./components/IpcContract";
import { LogConsole } from "./components/LogConsole";
import { MathExplanation } from "./components/MathExplanation";
import { PingPanel } from "./components/PingPanel";
import { ProjectPanel } from "./components/ProjectPanel";
import { PropertiesPanel } from "./components/PropertiesPanel";
import { ScenePanel } from "./components/ScenePanel";
import { StatusBar } from "./components/StatusBar";
import { Viewport } from "./components/Viewport";
import { useCoreStore } from "./state/useCoreStore";
import { useGestureStore } from "./state/useGestureStore";
import { useProjectStore } from "./state/useProjectStore";
import { useSceneStore } from "./state/useSceneStore";
import { takePendingActivation, useVoiceStore } from "./state/useVoiceStore";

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
  const status = useProjectStore((state) => state.status);
  const voiceActive = useVoiceStore((state) => state.active);
  const wakeWord = useVoiceStore((state) => state.wakeWord);
  const tts = useVoiceStore((state) => state.tts);
  const assistantState = useVoiceStore((state) => state.state);
  const conversation = useVoiceStore((state) => state.conversation.entries.length);
  const gestureEnabled = useGestureStore((state) => state.enabled);
  const showOverlay = useVoiceStore((state) => state.showOverlay);

  return (
    <section className="rounded-2xl border border-line bg-panel/80 p-5">
      <p className="text-[11px] uppercase tracking-[0.18em] text-accent">
        Phase 7 · Voice assistant
      </p>
      <h2 className="mt-2 text-lg font-semibold tracking-tight">Say “Hey Jervis”</h2>
      <p className="mt-2 text-xs leading-relaxed text-muted">
        The local core owns the microphone, wake word, speech recognition and spoken
        replies. Idle audio never leaves memory; only a final transcript reaches this
        window and runs through the same deterministic command engine as typed input.
      </p>
      <ul className="mt-4 space-y-2">
        <Check ok={voiceActive}>Voice pipeline started from settings or autostart</Check>
        <Check ok={wakeWord}>Wake word detector armed (models are optional)</Check>
        <Check ok={assistantState === "listening" || assistantState === "processing" || assistantState === "speaking"}>
          Wake Jervis by voice or with the global hotkey
        </Check>
        <Check ok={conversation > 0}>
          Ask “create a Möbius band”, then “save this creation”
        </Check>
        <Check ok={tts}>Local text-to-speech answers short confirmations</Check>
        <Check ok={objects > 0 && status === "clean"}>
          The spoken command produces the same scene and saved project as typing it
        </Check>
        <Check ok={gestureEnabled}>Gesture control and editing remain available</Check>
      </ul>
      <button
        type="button"
        onClick={() => void showOverlay()}
        className="mt-4 rounded-full border border-accent/40 bg-accent/10 px-3 py-1 text-[11px] text-ink transition hover:border-accent/70"
      >
        Open assistant overlay
      </button>
    </section>
  );
}

export default function App() {
  const start = useCoreStore((state) => state.start);
  const connection = useCoreStore((state) => state.connection);
  const startProject = useProjectStore((state) => state.start);
  const attachVoice = useVoiceStore((state) => state.attach);
  const loadSettings = useVoiceStore((state) => state.loadSettings);

  useEffect(() => {
    void start();
  }, [start]);

  useEffect(() => {
    if (connection !== "open") return;
    void startProject();
    attachVoice({ controller: true });
    void loadSettings();
    void takePendingActivation();
  }, [attachVoice, connection, loadSettings, startProject]);

  return (
    <div className="flex h-full flex-col">
      <StatusBar />

      <main className="grid min-h-0 flex-1 auto-rows-max grid-cols-1 content-start gap-4 overflow-y-auto px-6 py-5 lg:grid-cols-3">
        <div className="flex min-h-0 flex-col gap-4 lg:col-span-2">
          <MathExplanation />
          <Viewport />
          <ScenePanel />
          <LogConsole />
        </div>
        <aside className="min-h-0 space-y-4 overflow-y-auto">
          <ProjectPanel />
          <AssistantChat />
          <AssistantSettings />
          <PropertiesPanel />
          <PhaseCard />
          <PingPanel />
          <IpcContract />
        </aside>
      </main>

      <CommandBar />
    </div>
  );
}
