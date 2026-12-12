import type { CoreEndpoint } from "./client";

declare global {
  interface Window {
    /**
     * In a packaged Tauri build the Rust shell stores the endpoint and the
     * frontend asks for it with invoke("ipc_endpoint"). This global is an
     * escape hatch used by tests and the browser-only dev harness.
     */
    __JERVIS_CORE__?: CoreEndpoint;
    __TAURI_INTERNALS__?: unknown;
  }
}

function devFallback(): CoreEndpoint | null {
  const url = import.meta.env.VITE_JERVIS_CORE_URL;
  const token = import.meta.env.VITE_JERVIS_CORE_TOKEN;
  return url && token ? { url, token } : null;
}

/**
 * Finds the core endpoint in this order:
 *   1. an injected global (tests / harness)
 *   2. the Tauri shell command ipc_endpoint
 *   3. Vite dev environment variables, set by tools/dev.mjs
 */
export async function resolveEndpoint(): Promise<CoreEndpoint> {
  if (typeof window !== "undefined" && window.__JERVIS_CORE__) {
    return window.__JERVIS_CORE__;
  }

  if (typeof window !== "undefined" && window.__TAURI_INTERNALS__) {
    const { invoke } = await import("@tauri-apps/api/core");
    return invoke<CoreEndpoint>("ipc_endpoint");
  }

  const fallback = devFallback();
  if (fallback) return fallback;

  throw new Error(
    "No core endpoint. Run `pnpm dev` (it starts the Go core) or set VITE_JERVIS_CORE_URL and VITE_JERVIS_CORE_TOKEN.",
  );
}
