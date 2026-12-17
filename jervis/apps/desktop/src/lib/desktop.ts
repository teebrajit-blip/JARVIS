// Thin wrappers around the Tauri shell. Everything degrades to a normal
// browser no-op so the same build runs under Vite and in package tests.
import { getCurrentWindow } from "@tauri-apps/api/window";

export function isTauriApp(): boolean {
  return typeof window !== "undefined" && Boolean(window.__TAURI_INTERNALS__);
}

export function currentWindowLabel(): string {
  if (!isTauriApp()) return "main";
  try {
    return getCurrentWindow().label;
  } catch {
    return "main";
  }
}

export async function invokeDesktop<T>(
  command: string,
  args?: Record<string, unknown>,
): Promise<T> {
  if (!isTauriApp()) throw new Error("The desktop shell is not available.");
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(command, args);
}

export async function listenDesktop<T>(
  event: string,
  handler: (payload: T) => void,
): Promise<() => void> {
  if (!isTauriApp()) return () => {};
  const { listen } = await import("@tauri-apps/api/event");
  return listen<T>(event, (message) => handler(message.payload));
}

/** Broadcast one shell event to every Jervis window. */
export async function emitDesktop(event: string, payload?: unknown): Promise<void> {
  if (!isTauriApp()) return;
  const { emit } = await import("@tauri-apps/api/event");
  await emit(event, payload);
}

export async function takeAssistantActivation(): Promise<string | null> {
  if (!isTauriApp()) return null;
  try {
    return await invokeDesktop<string | null>("assistant_take_activation");
  } catch {
    return null;
  }
}

export async function showAssistantWindow(): Promise<void> {
  if (!isTauriApp()) return;
  await invokeDesktop("assistant_show");
}

export async function hideAssistantWindow(): Promise<void> {
  if (!isTauriApp()) return;
  await invokeDesktop("assistant_hide");
}

export async function openCreationModeWindow(): Promise<void> {
  if (!isTauriApp()) return;
  await invokeDesktop("open_creation_mode");
}

export async function setDesktopHotkey(hotkey: string): Promise<void> {
  if (!isTauriApp()) return;
  await invokeDesktop("set_assistant_hotkey", { hotkey });
}

export async function setDesktopAutostart(enabled: boolean): Promise<void> {
  if (!isTauriApp()) return;
  await invokeDesktop("set_autostart", { enabled });
}
