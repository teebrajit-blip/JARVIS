import { useCoreStore } from "../state/useCoreStore";

function mask(token: string | undefined): string {
  if (!token) return "—";
  if (token.length <= 8) return "•".repeat(token.length);
  return `${token.slice(0, 4)}…${token.slice(-4)}`;
}

export function IpcContract() {
  const endpoint = useCoreStore((state) => state.endpoint);
  const connection = useCoreStore((state) => state.connection);

  return (
    <section className="rounded-2xl border border-line bg-panel/80 p-5">
      <h2 className="text-sm font-semibold tracking-wide text-ink">IPC contract</h2>
      <p className="mt-1 text-xs leading-relaxed text-muted">
        JSON-RPC style envelopes over a loopback WebSocket, generated from{" "}
        <code className="font-mono">packages/schemas</code>.
      </p>

      <dl className="mt-4 space-y-3 text-xs">
        <div>
          <dt className="text-dim">Endpoint</dt>
          <dd className="mt-0.5 truncate font-mono text-ink" title={endpoint?.url}>
            {endpoint?.url ?? "not resolved"}
          </dd>
        </div>
        <div>
          <dt className="text-dim">Connection state</dt>
          <dd className="mt-0.5 font-mono text-ink">{connection}</dd>
        </div>
        <div>
          <dt className="text-dim">Launch token</dt>
          <dd className="mt-0.5 font-mono text-ink">{mask(endpoint?.token)}</dd>
        </div>
        <div>
          <dt className="text-dim">Methods</dt>
          <dd className="mt-0.5 font-mono text-ink">ping</dd>
        </div>
      </dl>

      <ul className="mt-4 space-y-2 border-t border-line pt-4 text-xs leading-relaxed text-muted">
        <li>Binds 127.0.0.1 only, on a random port.</li>
        <li>Rejects connections without the per-launch token.</li>
        <li>Rejects Origins other than the Tauri app.</li>
        <li>Validates every request against the JSON Schema in Go.</li>
        <li>Validates every response and event with Zod in the frontend.</li>
      </ul>
    </section>
  );
}
