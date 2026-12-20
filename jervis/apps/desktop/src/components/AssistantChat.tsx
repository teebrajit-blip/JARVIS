import { useEffect, useRef, useState } from "react";

import { cn } from "../lib/cn";
import { useCoreStore } from "../state/useCoreStore";
import { useVoiceStore } from "../state/useVoiceStore";

const SUGGESTIONS = [
  "What can you do?",
  "Explain a Möbius band",
  "Create a torus",
  "Make it glass",
  "Save this creation",
];

const ROLE_STYLE: Record<string, string> = {
  user: "ml-auto border-accent/30 bg-accent/10 text-ink",
  assistant: "mr-auto border-line bg-panel-2/80 text-ink",
  system: "mx-auto border-transparent bg-transparent text-dim",
};

const STATE_LABEL: Record<string, string> = {
  idle: "Ready",
  listening: "Listening",
  processing: "Thinking",
  speaking: "Speaking",
  error: "Error",
};

/**
 * Main-window assistant chat. The main window owns the scene, so it applies
 * validated assistant commands and mirrors the conversation to the overlay.
 * Local grammar always runs before any online request.
 */
export function AssistantChat() {
  const conversation = useVoiceStore((state) => state.conversation);
  const state = useVoiceStore((state) => state.state);
  const chatBusy = useVoiceStore((state) => state.chatBusy);
  const submit = useVoiceStore((state) => state.submit);
  const interrupt = useVoiceStore((state) => state.interrupt);
  const clearConversation = useVoiceStore((state) => state.clearConversation);
  const online = useCoreStore((store) => store.online);
  const aiEnabled = useCoreStore((store) => store.aiEnabled);
  const aiStatus = useCoreStore((store) => store.aiStatus);
  const [text, setText] = useState("");
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const node = scrollRef.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [conversation.entries.length, chatBusy]);

  const send = (value: string) => {
    const clean = value.trim();
    if (!clean) return;
    setText("");
    void submit(clean);
  };

  const busyState = state === "listening" || state === "processing" || state === "speaking";
  const aiLabel = online
    ? "Online"
    : aiEnabled
      ? aiStatus === "offline"
        ? "Enabled · offline"
        : "Enabled"
      : "Local only";

  return (
    <section className="rounded-2xl border border-line bg-panel/80 p-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold tracking-tight">Assistant</h2>
        <div className="flex items-center gap-1.5">
          <span
            className={cn(
              "rounded-full border px-2 py-0.5 text-[10px] uppercase tracking-wider",
              online
                ? "border-ok/40 bg-ok/10 text-ok"
                : aiEnabled
                  ? "border-warn/40 bg-warn/10 text-warn"
                  : "border-line text-dim",
            )}
          >
            {aiLabel}
          </span>
          <span className="rounded-full border border-line px-2 py-0.5 text-[10px] uppercase tracking-wider text-muted">
            {STATE_LABEL[state] ?? state}
          </span>
        </div>
      </div>

      <div
        ref={scrollRef}
        className="mt-3 flex max-h-72 min-h-32 flex-col gap-2 overflow-y-auto rounded-xl border border-line/70 bg-void/30 p-2.5"
      >
        {conversation.entries.length === 0 ? (
          <div className="m-auto max-w-[280px] text-center text-[11px] leading-relaxed text-dim">
            Ask a question, describe a change, or type a command. Local commands run
            offline first; general answers need online AI.
          </div>
        ) : (
          conversation.entries.map((entry) => (
            <div
              key={entry.id}
              className={cn(
                "max-w-[88%] whitespace-pre-wrap rounded-xl border px-3 py-1.5 text-[12px] leading-relaxed",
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
        {chatBusy ? (
          <div className="mr-auto rounded-xl border border-line bg-panel-2/60 px-3 py-1.5 text-[11px] text-muted">
            Asking Gemini…
          </div>
        ) : null}
      </div>

      <div className="mt-2 flex flex-wrap gap-1.5">
        {SUGGESTIONS.map((suggestion) => (
          <button
            key={suggestion}
            type="button"
            onClick={() => send(suggestion)}
            className="rounded-full border border-line px-2 py-0.5 text-[10px] text-muted transition hover:border-accent/40 hover:text-ink"
          >
            {suggestion}
          </button>
        ))}
      </div>

      <form
        onSubmit={(event) => {
          event.preventDefault();
          send(text);
        }}
        className="mt-2 flex items-center gap-2"
      >
        <input
          value={text}
          onChange={(event) => setText(event.target.value)}
          placeholder={aiEnabled ? "Ask Jervis anything…" : "Type a local command…"}
          className="min-w-0 flex-1 rounded-full border border-line bg-void/60 px-3 py-1.5 text-xs text-ink outline-none placeholder:text-dim focus:border-accent/60"
        />
        {busyState ? (
          <button
            type="button"
            onClick={() => void interrupt()}
            className="rounded-full border border-bad/40 bg-bad/10 px-3 py-1.5 text-[11px] text-bad transition hover:border-bad/70"
          >
            Stop
          </button>
        ) : null}
        <button
          type="button"
          onClick={clearConversation}
          className="rounded-full border border-line px-3 py-1.5 text-[11px] text-muted transition hover:border-line-2 hover:text-ink"
        >
          New chat
        </button>
        <button
          type="submit"
          disabled={!text.trim()}
          className="rounded-full border border-accent/40 bg-accent/15 px-3 py-1.5 text-[11px] font-medium text-ink transition disabled:border-line disabled:bg-transparent disabled:text-dim"
        >
          Send
        </button>
      </form>

      <p className="mt-2 text-[10px] leading-relaxed text-dim">
        {aiEnabled
          ? "When online AI is enabled, your message, up to 12 recent turns and a scene summary under 2 KB are sent to Gemini. The API key stays in Windows Credential Manager."
          : "Online AI is off. Nothing leaves this machine; only the local command grammar runs."}
      </p>
    </section>
  );
}
