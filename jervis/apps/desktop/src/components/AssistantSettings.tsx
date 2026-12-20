import { useEffect, useState } from "react";

import { AiLogResultSchema, type AiLogEntry } from "@jervis/schemas";

import { cn } from "../lib/cn";
import { useCoreStore } from "../state/useCoreStore";
import { useVoiceStore } from "../state/useVoiceStore";

function Toggle({
  label,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <label
      className={cn(
        "flex items-center justify-between gap-3 text-xs",
        disabled ? "opacity-50" : "cursor-pointer",
      )}
    >
      <span className="text-muted">{label}</span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={cn(
          "relative h-4 w-7 rounded-full border transition",
          checked ? "border-accent/60 bg-accent/40" : "border-line-2 bg-panel-2",
        )}
      >
        <span
          className={cn(
            "absolute top-0.5 size-2.5 rounded-full bg-ink transition",
            checked ? "left-3.5" : "left-0.5",
          )}
        />
      </button>
    </label>
  );
}

function AiLogPanel() {
  const [entries, setEntries] = useState<AiLogEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const raw = await useCoreStore.getState().call("ai.log", { limit: 10 });
      const result = AiLogResultSchema.parse(raw);
      setEntries(result.entries);
    } catch {
      setError("Could not read the local AI log.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  return (
    <div className="mt-2 rounded-xl border border-line bg-void/40 p-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[10px] uppercase tracking-wider text-dim">
          Local AI log · newest first
        </span>
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          className="rounded-full border border-line px-2 py-0.5 text-[10px] text-muted transition hover:border-line-2 hover:text-ink disabled:opacity-50"
        >
          Refresh
        </button>
      </div>
      {loading ? (
        <p className="mt-2 text-[11px] text-muted">Reading local log…</p>
      ) : error ? (
        <p className="mt-2 text-[11px] text-bad">{error}</p>
      ) : entries.length === 0 ? (
        <p className="mt-2 text-[11px] text-muted">Nothing has been sent to Gemini yet.</p>
      ) : (
        <ul className="mt-2 max-h-64 space-y-2 overflow-y-auto">
          {entries.map((entry) => (
            <li key={entry.id} className="rounded-lg border border-line bg-panel/60 p-2">
              <div className="flex items-center justify-between gap-2 text-[10px] uppercase tracking-wider">
                <span
                  className={cn(
                    entry.status === "ok"
                      ? "text-ok"
                      : entry.status === "invalid"
                        ? "text-bad"
                        : "text-warn",
                  )}
                >
                  {entry.status}
                </span>
                <span className="text-dim">{entry.at.replace("T", " ").slice(0, 19)}</span>
              </div>
              <div className="mt-1 break-words text-[11px] text-ink">{entry.text}</div>
              <details className="mt-1 text-[10px] text-muted">
                <summary className="cursor-pointer text-dim">Sent scene summary</summary>
                <pre className="mt-1 max-h-28 overflow-auto whitespace-pre-wrap break-all font-mono text-[10px] text-muted">
                  {entry.sceneSummary}
                </pre>
              </details>
              {entry.rawOutput ? (
                <details className="mt-1 text-[10px] text-muted">
                  <summary className="cursor-pointer text-dim">Raw output (local only)</summary>
                  <pre className="mt-1 max-h-28 overflow-auto whitespace-pre-wrap break-all font-mono text-[10px] text-muted">
                    {entry.rawOutput}
                  </pre>
                </details>
              ) : null}
              {entry.message ? (
                <div className="mt-1 text-[10px] text-dim">{entry.message}</div>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function AssistantSettings() {
  const settings = useVoiceStore((state) => state.settings);
  const loaded = useVoiceStore((state) => state.settingsLoaded);
  const busy = useVoiceStore((state) => state.busy);
  const error = useVoiceStore((state) => state.error);
  const active = useVoiceStore((state) => state.active);
  const microphone = useVoiceStore((state) => state.microphone);
  const wakeWord = useVoiceStore((state) => state.wakeWord);
  const tts = useVoiceStore((state) => state.tts);
  const updateSettings = useVoiceStore((state) => state.updateSettings);
  const start = useVoiceStore((state) => state.start);
  const stop = useVoiceStore((state) => state.stop);
  const showOverlay = useVoiceStore((state) => state.showOverlay);
  const online = useCoreStore((state) => state.online);
  const aiStatus = useCoreStore((state) => state.aiStatus);

  const [phrase, setPhrase] = useState(settings.wakePhrase);
  const [hotkey, setHotkey] = useState(settings.hotkey);
  const [logOpen, setLogOpen] = useState(false);

  useEffect(() => setPhrase(settings.wakePhrase), [settings.wakePhrase]);
  useEffect(() => setHotkey(settings.hotkey), [settings.hotkey]);

  const commitPhrase = () => {
    const next = phrase.trim();
    if (next && next !== settings.wakePhrase) void updateSettings({ wakePhrase: next });
    else setPhrase(settings.wakePhrase);
  };

  const commitHotkey = () => {
    const next = hotkey.trim();
    if (next && next !== settings.hotkey) void updateSettings({ hotkey: next });
    else setHotkey(settings.hotkey);
  };

  const aiStateLabel = online
    ? "Online"
    : settings.onlineAI
      ? aiStatus === "offline"
        ? "Enabled · offline"
        : "Enabled"
      : "Off";

  return (
    <section className="rounded-2xl border border-line bg-panel/80 p-4">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold tracking-tight">Assistant</h2>
        <span
          className={cn(
            "rounded-full border px-2 py-0.5 text-[10px] uppercase tracking-wider",
            active ? "border-ok/40 bg-ok/10 text-ok" : "border-line text-dim",
          )}
        >
          {active ? (microphone ? "Listening pipeline" : "Voice unavailable") : "Off"}
        </span>
      </div>

      <p className="mt-1.5 text-[11px] leading-relaxed text-muted">
        Audio is captured and recognised by the local core. Idle audio stays in memory,
        transcripts are never stored, and only a final command transcript reaches this
        window.
      </p>

      <div className="mt-3 space-y-2">
        <Toggle
          label="Voice pipeline"
          checked={settings.voiceEnabled}
          disabled={busy || !loaded}
          onChange={(voiceEnabled) => void updateSettings({ voiceEnabled })}
        />
        <Toggle
          label="Wake word"
          checked={settings.wakeWordEnabled}
          disabled={busy || !loaded}
          onChange={(wakeWordEnabled) => void updateSettings({ wakeWordEnabled })}
        />
        <Toggle
          label="Spoken replies"
          checked={settings.ttsEnabled}
          disabled={busy || !loaded}
          onChange={(ttsEnabled) => void updateSettings({ ttsEnabled })}
        />
        <Toggle
          label="Autostart in tray"
          checked={settings.autostart}
          disabled={busy || !loaded}
          onChange={(autostart) => void updateSettings({ autostart })}
        />
        <Toggle
          label="Log transcripts (debug)"
          checked={settings.debugLogTranscripts}
          disabled={busy || !loaded}
          onChange={(debugLogTranscripts) => void updateSettings({ debugLogTranscripts })}
        />
        <Toggle
          label="Online AI assistant (Gemini)"
          checked={settings.onlineAI}
          disabled={busy || !loaded}
          onChange={(onlineAI) => void updateSettings({ onlineAI })}
        />
      </div>

      <p className="mt-2 text-[10px] leading-relaxed text-dim">
        Online AI is off by default. When enabled, unmatched text, up to 12 recent
        conversation turns and a scene summary under 2 KB (object names, types, key
        parameters, selection and mode — never vertices) are sent to Gemini for a chat
        reply and, when you ask for a change, one validated command envelope. Local
        commands always run first and nothing is sent while offline. The API key stays
        in Windows Credential Manager.
      </p>
      <div className="mt-2 flex items-center justify-between gap-2 text-[10px] uppercase tracking-wider text-dim">
        <span>
          AI ·{" "}
          <span className={online ? "text-ok" : settings.onlineAI ? "text-warn" : ""}>
            {aiStateLabel}
          </span>
        </span>
        <button
          type="button"
          onClick={() => setLogOpen((open) => !open)}
          className="rounded-full border border-line px-2 py-0.5 normal-case tracking-normal text-muted transition hover:border-line-2 hover:text-ink"
        >
          {logOpen ? "Hide AI log" : "Show AI log"}
        </button>
      </div>
      {logOpen ? <AiLogPanel /> : null}

      <div className="mt-3 grid gap-2">
        <label className="grid gap-1 text-[11px] text-muted">
          Wake phrase
          <input
            value={phrase}
            onChange={(event) => setPhrase(event.target.value)}
            onBlur={commitPhrase}
            onKeyDown={(event) => {
              if (event.key === "Enter") event.currentTarget.blur();
            }}
            className="rounded-lg border border-line bg-void/60 px-2 py-1 text-xs text-ink outline-none focus:border-accent/60"
          />
        </label>
        <label className="grid gap-1 text-[11px] text-muted">
          Global hotkey
          <input
            value={hotkey}
            onChange={(event) => setHotkey(event.target.value)}
            onBlur={commitHotkey}
            onKeyDown={(event) => {
              if (event.key === "Enter") event.currentTarget.blur();
            }}
            spellCheck={false}
            className="rounded-lg border border-line bg-void/60 px-2 py-1 font-mono text-xs text-ink outline-none focus:border-accent/60"
          />
        </label>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => (active ? void stop() : void start("wake"))}
          disabled={busy || !settings.voiceEnabled}
          className="rounded-full border border-line px-3 py-1 text-[11px] text-ink transition hover:border-accent/50 disabled:opacity-50"
        >
          {active ? "Stop voice" : "Start voice"}
        </button>
        <button
          type="button"
          onClick={() => void start("push-to-talk")}
          disabled={busy || !settings.voiceEnabled || !microphone}
          className="rounded-full border border-accent/40 bg-accent/10 px-3 py-1 text-[11px] text-ink transition hover:border-accent/70 disabled:opacity-50"
        >
          Talk now
        </button>
        <button
          type="button"
          onClick={() => void showOverlay()}
          className="rounded-full border border-line px-3 py-1 text-[11px] text-muted transition hover:border-line-2 hover:text-ink"
        >
          Show overlay
        </button>
      </div>

      <div className="mt-2 flex flex-wrap gap-2 text-[10px] uppercase tracking-wider text-dim">
        <span className={microphone ? "text-ok" : ""}>Mic {microphone ? "ready" : "off"}</span>
        <span className={wakeWord ? "text-ok" : ""}>Wake {wakeWord ? "ready" : "off"}</span>
        <span className={tts ? "text-ok" : ""}>TTS {tts ? "ready" : "off"}</span>
      </div>

      {error ? (
        <p className="mt-2 rounded-lg border border-bad/30 bg-bad/10 px-2 py-1 text-[11px] text-bad">
          {error}
        </p>
      ) : null}
    </section>
  );
}
