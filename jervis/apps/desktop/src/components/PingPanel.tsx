import { useState } from "react";

import { cn } from "../lib/cn";
import { useCoreStore } from "../state/useCoreStore";

function Check({ ok, children }: { ok: boolean; children: React.ReactNode }) {
  return (
    <li className="flex items-start gap-2 text-sm">
      <span
        className={cn(
          "mt-0.5 grid size-4 place-items-center rounded-full border text-[10px]",
          ok ? "border-ok/40 bg-ok/15 text-ok" : "border-line-2 bg-panel-2 text-dim",
        )}
      >
        {ok ? "✓" : "·"}
      </span>
      <span className={ok ? "text-ink" : "text-muted"}>{children}</span>
    </li>
  );
}

export function PingPanel() {
  const connection = useCoreStore((state) => state.connection);
  const latencyMs = useCoreStore((state) => state.latencyMs);
  const lastPong = useCoreStore((state) => state.lastPong);
  const error = useCoreStore((state) => state.error);
  const ping = useCoreStore((state) => state.ping);
  const reconnect = useCoreStore((state) => state.reconnect);
  const [echo, setEcho] = useState("hello from the frontend");
  const [busy, setBusy] = useState(false);

  const connected = connection === "open";
  const roundTripped = lastPong?.pong === true && lastPong.echo === echo.trim();

  async function sendPing() {
    setBusy(true);
    try {
      await ping(echo);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="shrink-0 rounded-2xl border border-line bg-panel/80 p-6 shadow-[0_24px_80px_-48px_rgb(124_156_255/0.55)]">
      <div className="flex items-start justify-between gap-4">
        <div>
          <p className="text-[11px] uppercase tracking-[0.18em] text-accent">Phase 1 · Foundation</p>
          <h1 className="mt-2 text-2xl font-semibold tracking-tight">Token-secured IPC is live</h1>
          <p className="mt-2 max-w-xl text-sm leading-relaxed text-muted">
            The React frontend talks to the Go core over a loopback WebSocket. The Rust shell
            normally supplies the random port and token; in the browser dev harness they come from
            the dev script. Every envelope is validated against the shared schemas.
          </p>
        </div>
        <span
          className={cn(
            "rounded-full border px-3 py-1 text-[11px] font-medium uppercase tracking-wider",
            connected
              ? "border-ok/40 bg-ok/10 text-ok"
              : "border-warn/40 bg-warn/10 text-warn",
          )}
        >
          {connected ? "Socket open" : connection}
        </span>
      </div>

      <div className="mt-6 flex flex-col gap-3 sm:flex-row">
        <input
          value={echo}
          onChange={(event) => setEcho(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && connected && !busy) void sendPing();
          }}
          placeholder="Echo payload"
          spellCheck={false}
          className="min-w-0 flex-1 rounded-xl border border-line bg-void/60 px-4 py-2.5 font-mono text-sm text-ink outline-none transition placeholder:text-dim focus:border-accent/60"
        />
        <button
          type="button"
          onClick={() => void sendPing()}
          disabled={!connected || busy}
          className="rounded-xl bg-accent px-5 py-2.5 text-sm font-semibold text-void transition hover:bg-accent/90 disabled:cursor-not-allowed disabled:opacity-40"
        >
          {busy ? "Pinging…" : "Send ping"}
        </button>
        {!connected && (
          <button
            type="button"
            onClick={reconnect}
            className="rounded-xl border border-line-2 px-5 py-2.5 text-sm font-medium text-muted transition hover:text-ink"
          >
            Reconnect
          </button>
        )}
      </div>

      <div className="mt-6 grid gap-4 sm:grid-cols-3">
        <div className="rounded-xl border border-line bg-panel-2/50 p-4">
          <div className="text-[11px] uppercase tracking-wider text-dim">Round trip</div>
          <div className="mt-1 font-mono text-lg text-ink">
            {latencyMs === null ? "—" : `${latencyMs} ms`}
          </div>
        </div>
        <div className="rounded-xl border border-line bg-panel-2/50 p-4">
          <div className="text-[11px] uppercase tracking-wider text-dim">Last pong</div>
          <div className="mt-1 truncate font-mono text-sm text-ink" title={lastPong?.time}>
            {lastPong ? lastPong.time.replace("T", " ").slice(0, 19) : "—"}
          </div>
        </div>
        <div className="rounded-xl border border-line bg-panel-2/50 p-4">
          <div className="text-[11px] uppercase tracking-wider text-dim">Echo verified</div>
          <div className={cn("mt-1 font-mono text-sm", roundTripped ? "text-ok" : "text-muted")}>
            {roundTripped ? "exact match" : "—"}
          </div>
        </div>
      </div>

      {error && (
        <p className="mt-4 rounded-xl border border-bad/30 bg-bad/10 px-4 py-3 text-sm text-bad">
          {error}
        </p>
      )}

      <ul className="mt-6 space-y-2">
        <Check ok={connected}>Frontend connects to the core socket</Check>
        <Check ok={lastPong?.pong === true}>
          <code className="font-mono text-xs">ping</code> returns a valid <code className="font-mono text-xs">PingResult</code>{" "}
          (Zod-checked)
        </Check>
        <Check ok={roundTripped}>Echo payload survives the full round trip unchanged</Check>
      </ul>
    </section>
  );
}
