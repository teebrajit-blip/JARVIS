import { StatusDataSchema, type PingResult, type ServerEvent } from "@jervis/schemas";
import { create } from "zustand";

import { CoreClient, type ConnectionState, type CoreEndpoint } from "../lib/ipc/client";
import { resolveEndpoint } from "../lib/ipc/endpoint";

export type LogLevel = "info" | "warn" | "error" | "event";
export type AiStatus = "disabled" | "ready" | "offline";

export interface LogLine {
  id: number;
  at: string;
  level: LogLevel;
  text: string;
}

interface CoreStore {
  connection: ConnectionState | "idle";
  endpoint: CoreEndpoint | null;
  version: string | null;
  /** Effective availability: onlineAI enabled, provider configured and circuit closed. */
  online: boolean;
  /** User preference mirror; false means no text ever leaves the machine. */
  aiEnabled: boolean;
  aiStatus: AiStatus;
  latencyMs: number | null;
  lastPong: PingResult | null;
  logs: LogLine[];
  error: string | null;
  start: () => Promise<void>;
  /** Call a core method; callers validate the result with a schema. */
  call: (method: string, params?: Record<string, unknown>) => Promise<unknown>;
  ping: (echo?: string) => Promise<void>;
  reconnect: () => void;
  clearLogs: () => void;
}

let client: CoreClient | null = null;
let startPromise: Promise<void> | null = null;
let logSeq = 0;

type CoreEventListener = (event: ServerEvent) => void;
const coreEventListeners = new Set<CoreEventListener>();

/** Subscribe to every validated core event. Returns an unsubscribe function. */
export function subscribeCoreEvents(listener: CoreEventListener): () => void {
  coreEventListeners.add(listener);
  return () => coreEventListeners.delete(listener);
}

function logLine(level: LogLevel, text: string): LogLine {
  return {
    id: ++logSeq,
    at: new Date().toLocaleTimeString([], { hour12: false }),
    level,
    text,
  };
}

export interface CoreStatusPatch {
  core: string;
  version: string;
  online: boolean;
  aiEnabled: boolean;
  aiStatus: AiStatus;
}

/** Validate a core status event payload, falling back for older cores. */
export function parseCoreStatus(data: unknown): CoreStatusPatch | null {
  const status = StatusDataSchema.safeParse(data);
  if (!status.success) return null;
  const payload = status.data;
  return {
    core: payload.core,
    version: payload.version,
    online: payload.online,
    aiEnabled: payload.aiEnabled ?? false,
    aiStatus: payload.aiStatus ?? (payload.online ? "ready" : "disabled"),
  };
}

/**
 * In the packaged app the embedded frontend can load before the Rust shell has
 * parsed the core's ready line, and `invoke("ipc_endpoint")` then fails with
 * "the core service is still starting". Poll briefly instead of surfacing a
 * startup race as an error.
 */
async function resolveEndpointWhenReady(attempts = 40, delayMs = 150): Promise<CoreEndpoint> {
  let lastError: unknown;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return await resolveEndpoint();
    } catch (error) {
      lastError = error;
      if (attempt < attempts - 1) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

export const useCoreStore = create<CoreStore>((set, get) => {
  const appendLog = (level: LogLevel, text: string) =>
    set((state) => ({ logs: [...state.logs, logLine(level, text)].slice(-200) }));

  return {
    connection: "idle",
    endpoint: null,
    version: null,
    online: false,
    aiEnabled: false,
    aiStatus: "disabled",
    latencyMs: null,
    lastPong: null,
    logs: [],
    error: null,

    start: async () => {
      if (client) {
        client.connect();
        return;
      }
      if (startPromise) return startPromise;

      startPromise = (async () => {
        set({ connection: "connecting", error: null });

        try {
          const endpoint = await resolveEndpointWhenReady();
          set({ endpoint });
          appendLog("info", `Endpoint ${endpoint.url}`);

          client = new CoreClient({
            endpoint,
            endpointProvider: () => resolveEndpointWhenReady(10, 200),
            onEndpoint: (next) => {
              set({ endpoint: next });
              appendLog("info", `Endpoint moved to ${next.url}`);
            },
            onState: (connection) => {
              set({ connection });
              if (connection === "open") appendLog("info", "Connected to core");
              if (connection === "closed") appendLog("warn", "Core connection closed");
            },
            onEvent: (event) => {
              for (const listener of [...coreEventListeners]) listener(event);
              if (event.event === "status") {
                const patch = parseCoreStatus(event.data);
                if (patch) {
                  const { core, ...status } = patch;
                  set(status);
                  appendLog(
                    "event",
                    `event:status core=${core} v${patch.version} ai=${patch.aiStatus}`,
                  );
                  return;
                }
                appendLog("warn", "event:status had an unexpected payload");
                return;
              }
              appendLog("event", `event:${event.event}`);
            },
            onLatency: (latencyMs) => set({ latencyMs }),
            onProtocolError: (message) => appendLog("error", message),
          });

          client.connect();
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          set({ connection: "closed", error: message });
          appendLog("error", message);
        }
      })();

      try {
        await startPromise;
      } finally {
        startPromise = null;
      }
    },

    call: async (method, params) => {
      if (!client) throw new Error("Core client has not started");
      return client.call(method, params);
    },

    ping: async (echo) => {
      if (!client) {
        appendLog("error", "Core client has not started");
        return;
      }
      try {
        const result = await client.ping(echo?.trim() || undefined);
        set({ lastPong: result, error: null });
        appendLog("info", `ping -> pong (${get().latencyMs ?? "?"} ms)`);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        set({ error: message });
        appendLog("error", message);
      }
    },

    reconnect: () => {
      if (client) client.reconnect();
      else void get().start();
    },

    clearLogs: () => set({ logs: [] }),
  };
});
