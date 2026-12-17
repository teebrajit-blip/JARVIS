import { useEffect, useRef, useState } from "react";

import { cn } from "../lib/cn";
import { useCoreStore } from "../state/useCoreStore";
import { takePendingActivation, useVoiceStore } from "../state/useVoiceStore";

const ROLE_STYLE: Record<string, string> = {
  user: "ml-auto border-accent/30 bg-accent/10 text-ink",
  assistant: "mr-auto border-line bg-panel-2/80 text-ink",
  system: "mx-auto border-transparent bg-transparent text-dim",
};

/**
 * Compact always-on-top assistant. It mirrors the Core assistant FSM, shows a
 * short in-memory conversation and accepts typed or spoken input. Commands are
 * executed in the main window, which owns the scene and the save pipeline.
 */
export function AssistantOverlay() {
  const startCore = useCoreStore((state) => state.start);
  const connection = useCoreStore((state) => state.connection);
  const attach = useVoiceStore((state) => state.attach);
  const loadSettings = useVoiceStore((state) => state.loadSettings);
  const state = useVoiceStore((store) => store.state);
  const active = useVoiceStore((store) => store.active);
  const mode = useVoiceStore((store) => store.mode);
  const microphone = useVoiceStore((store) => store.microphone);
  const wakeWord = useVoiceStore((store) => store.wakeWord);
  const tts = useVoiceStore((store) => store.tts);
  const error = useVoiceStore((store) => store.error);
  const conversation = useVoiceStore((store) => store.conversation);
  const submit = useVoiceStore((store) => store.submit);
  const startVoice = useVoiceStore((store) => store.start);
  const stopVoice = useVoiceStore((store) => store.stop);
  const closeOverlay = useVoiceStore((store) => store.closeOverlay);
  const openCreationMode = useVoiceStore((store) => store.openCreationMode);
  const indicator = useVoiceStore((store) => store.indicator)();

  const [text, setText] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    void startCore();
  }, [startCore]);

  useEffect(() => {
    if (connection !== "open") return;
    attach({ controller: false });
    void loadSettings();
    void takePendingActivation();
  }, [attach, connection, loadSettings]);

  useEffect(() => {
    if (state === "listening") inputRef.current?.focus();
  }, [state]);

  useEffect(() => {
    const node = scrollRef.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [conversation.entries.length]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closeOverlay();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [closeOverlay]);

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    const value = text.trim();
    if (!value) return;
    setText("");
    void submit(value);
  };

  const toggleMic = () => {
    if (active && mode === "push-to-talk") void stopVoice();
    else void startVoice("push-to-talk");
  };

  const visible = conversation.entries.slice(-5);

  return (
    <div className="assistant-shell flex h-full flex-col overflow-hidden rounded-[20px] border border-line-2/80 bg-panel/95 text-ink shadow-2xl backdrop-blur-xl">
      <header
        data-tauri-drag-region
        className="flex items-center gap-3 border-b border-line/80 px-4 py-3"
      >
        <span
          className={cn(
            "assistant-orb",
            `assistant-orb--${indicator.tone}`,
            `assistant-orb--${indicator.animation}`,
          )}
          aria-hidden
        />
        <div className="min-w-0 flex-1" data-tauri-drag-region>
          <div className="flex items-baseline gap-2">
            <span className="text-sm font-semibold tracking-wide">JERVIS</span>
            <span className="text-[11px] uppercase tracking-[0.16em] text-muted">
              {indicator.label}
            </span>
          </div>
          <p className="truncate text-[11px] text-dim">{indicator.hint}</p>
        </div>
        <button
          type="button"
          onClick={() => void openCreationMode()}
          className="rounded-full border border-line px-2.5 py-1 text-[10px] uppercase tracking-wider text-muted transition hover:border-accent/50 hover:text-ink"
        >
          Creation mode
        </button>
        <button
          type="button"
          onClick={closeOverlay}
          aria-label="Close assistant"
          className="grid size-6 place-items-center rounded-full border border-line text-xs text-muted transition hover:border-line-2 hover:text-ink"
        >
          ×
        </button>
      </header>

      <div
        ref={scrollRef}
        className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-4 py-3"
      >
        {visible.length === 0 ? (
          <div className="m-auto max-w-[260px] text-center text-[11px] leading-relaxed text-dim">
            Say “Hey Jervis, create a Möbius band”, type a command, or press Ctrl+Alt+J
            anywhere.
          </div>
        ) : (
          visible.map((entry) => (
            <div
              key={entry.id}
              className={cn(
                "max-w-[85%] whitespace-pre-wrap rounded-xl border px-3 py-1.5 text-[12px] leading-relaxed",
                ROLE_STYLE[entry.role] ?? ROLE_STYLE.system,
              )}
            >
              {entry.role === "user" && entry.source === "voice" ? (
                <span className="mr-1 text-[9px] uppercase tracking-wider text-dim">voice</span>
              ) : null}
              {entry.text}
            </div>
          ))
        )}
      </div>

      {error ? (
        <p className="mx-4 mb-2 rounded-lg border border-bad/30 bg-bad/10 px-2.5 py-1.5 text-[11px] text-bad">
          {error}
        </p>
      ) : null}

      <form onSubmit={handleSubmit} className="flex items-center gap-2 border-t border-line/80 px-3 py-2.5">
        <button
          type="button"
          onClick={toggleMic}
          className={cn(
            "grid size-8 shrink-0 place-items-center rounded-full border text-sm transition",
            active && mode === "push-to-talk"
              ? "border-ok/50 bg-ok/15 text-ok"
              : "border-line text-muted hover:border-accent/50 hover:text-ink",
          )}
          title={active && mode === "push-to-talk" ? "Stop listening" : "Talk now"}
          aria-label={active && mode === "push-to-talk" ? "Stop listening" : "Talk now"}
        >
          {active && mode === "push-to-talk" ? "■" : "●"}
        </button>
        <input
          ref={inputRef}
          value={text}
          onChange={(event) => setText(event.target.value)}
          placeholder="Ask Jervis…"
          className="min-w-0 flex-1 rounded-full border border-line bg-void/60 px-3 py-1.5 text-[12px] text-ink outline-none placeholder:text-dim focus:border-accent/60"
        />
        <button
          type="submit"
          disabled={!text.trim()}
          className="rounded-full border border-accent/40 bg-accent/15 px-3 py-1.5 text-[11px] font-medium text-ink transition disabled:border-line disabled:bg-transparent disabled:text-dim"
        >
          Send
        </button>
      </form>

      <div className="flex items-center gap-3 border-t border-line/60 px-4 py-1.5 text-[9px] uppercase tracking-[0.14em] text-dim">
        <span className={microphone ? "text-ok" : ""}>Mic {microphone ? "on" : "off"}</span>
        <span className={wakeWord ? "text-ok" : ""}>Wake {wakeWord ? "ready" : "off"}</span>
        <span className={tts ? "text-ok" : ""}>TTS {tts ? "ready" : "off"}</span>
        <span className="ml-auto normal-case tracking-normal">Esc to close</span>
      </div>
    </div>
  );
}
