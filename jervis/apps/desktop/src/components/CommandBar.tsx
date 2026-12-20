import { useEffect, useState } from "react";

import { cn } from "../lib/cn";
import { useCoreStore } from "../state/useCoreStore";
import { useSceneStore } from "../state/useSceneStore";
import { useVoiceStore } from "../state/useVoiceStore";

const SUGGESTIONS = [
  "create a cube",
  "create a Möbius band",
  "make it transparent",
  "show diagonals",
  "undo",
  "redo",
];

export function CommandBar() {
  const runCommand = useSceneStore((state) => state.runCommand);
  const undo = useSceneStore((state) => state.undo);
  const redo = useSceneStore((state) => state.redo);
  const canUndo = useSceneStore((state) => state.canUndo);
  const canRedo = useSceneStore((state) => state.canRedo);
  const lastMessage = useSceneStore((state) => state.lastMessage);
  const lastError = useSceneStore((state) => state.lastError);
  const [text, setText] = useState("");

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;

      const target = event.target as HTMLElement | null;
      const typing = target !== null && /^(?:INPUT|TEXTAREA)$/.test(target.tagName);

      if (event.key.toLowerCase() === "z") {
        // Let the focused text field keep its own undo stack.
        if (typing && !event.shiftKey) return;
        event.preventDefault();
        if (event.shiftKey) redo();
        else undo();
      } else if (event.key.toLowerCase() === "y") {
        if (typing) return;
        event.preventDefault();
        redo();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [redo, undo]);

  function submit() {
    const clean = text.trim();
    if (!clean) return;
    setText("");

    // Deterministic commands stay on the fast local path. Anything else is a
    // question for the assistant when online AI is enabled; otherwise the
    // command router still returns the usual offline no-match message.
    if (useSceneStore.getState().tryLocalCommand(clean, "text")) return;
    if (useCoreStore.getState().aiEnabled) {
      void useVoiceStore.getState().submit(clean);
      return;
    }
    void runCommand(clean, "text");
  }

  return (
    <footer className="border-t border-line px-6 py-3">
      <div className="flex items-center gap-3 rounded-xl border border-line bg-panel/70 px-4 py-2.5">
        <span className="text-dim">›</span>
        <input
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              submit();
            } else if (event.key === "Escape") {
              setText("");
            }
          }}
          placeholder="Type a command or ask Jervis — create a cube, undo, what is a torus?"
          spellCheck={false}
          autoComplete="off"
          className="min-w-0 flex-1 bg-transparent font-mono text-sm text-ink outline-none placeholder:text-dim"
        />
        <button
          type="button"
          onClick={submit}
          disabled={!text.trim()}
          className="rounded-lg bg-accent px-3 py-1 text-xs font-semibold text-void transition hover:bg-accent/90 disabled:cursor-not-allowed disabled:opacity-35"
        >
          Run
        </button>
        <div className="flex items-center gap-1 border-l border-line pl-2">
          <button
            type="button"
            onClick={undo}
            disabled={!canUndo}
            title="Undo (Ctrl+Z)"
            className="rounded-lg px-2 py-1 text-sm text-muted transition hover:bg-panel-2 hover:text-ink disabled:cursor-not-allowed disabled:opacity-30"
          >
            ↶
          </button>
          <button
            type="button"
            onClick={redo}
            disabled={!canRedo}
            title="Redo (Ctrl+Shift+Z)"
            className="rounded-lg px-2 py-1 text-sm text-muted transition hover:bg-panel-2 hover:text-ink disabled:cursor-not-allowed disabled:opacity-30"
          >
            ↷
          </button>
        </div>
        <kbd className="rounded border border-line-2 px-2 py-0.5 text-[10px] text-dim">
          Ctrl + Alt + J
        </kbd>
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 px-1 text-[11px]">
        <span className={cn("truncate", lastError ? "text-bad" : lastMessage ? "text-ok" : "text-dim")}>
          {lastError ?? lastMessage ?? "Local grammar first · online AI fallback only when enabled · every change undoable"}
        </span>
        <span className="text-line-2">·</span>
        {SUGGESTIONS.map((suggestion) => (
          <button
            key={suggestion}
            type="button"
            onClick={() => void runCommand(suggestion, "text")}
            className="rounded-full border border-line px-2 py-0.5 font-mono text-[10px] text-muted transition hover:border-accent/40 hover:text-ink"
          >
            {suggestion}
          </button>
        ))}
      </div>
    </footer>
  );
}
