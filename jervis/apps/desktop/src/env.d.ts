/// <reference types="vite/client" />

declare global {
  interface Window {
    /** Present only when the page runs inside the Tauri webview. */
    __TAURI_INTERNALS__?: unknown;
  }
}

interface ImportMetaEnv {
  /** Dev fallback: ws://127.0.0.1:7900/ws when not running inside Tauri. */
  readonly VITE_JERVIS_CORE_URL?: string;
  /** Dev fallback token; supplied by tools/dev.mjs. */
  readonly VITE_JERVIS_CORE_TOKEN?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
