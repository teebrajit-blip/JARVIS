// Voice UI state: mirrors the Core assistant FSM, routes final transcripts
// through the same local command engine as typed input, and orchestrates the
// compact assistant overlay. Audio never reaches the frontend.
import {
  appendConversationEntry,
  AssistantMachine,
  assistantIndicator,
  clearConversationLog,
  createConversationLog,
  parseAssistantIntent,
  replyForOutcome,
  stripWakePhrase,
  type AssistantIndicator,
  type AssistantState,
  type ConversationLog,
} from "@jervis/assistant";
import {
  SettingsGetResultSchema,
  SettingsSetResultSchema,
  StatusDataSchema,
  TranscriptEventDataSchema,
  VoiceSpeakResultSchema,
  VoiceStartResultSchema,
  VoiceStateDataSchema,
  VoiceStopResultSchema,
  WakeEventDataSchema,
  type ServerEvent,
  type VoiceSettings,
} from "@jervis/schemas";
import { create } from "zustand";

import {
  hideAssistantWindow,
  emitDesktop,
  listenDesktop,
  openCreationModeWindow,
  setDesktopAutostart,
  setDesktopHotkey,
  showAssistantWindow,
  takeAssistantActivation,
} from "../lib/desktop";
import { subscribeCoreEvents, useCoreStore } from "./useCoreStore";
import { useProjectStore } from "./useProjectStore";
import { useSceneStore } from "./useSceneStore";

export const DEFAULT_VOICE_SETTINGS: VoiceSettings = {
  voiceEnabled: true,
  wakeWordEnabled: true,
  wakePhrase: "Hey Jervis",
  ttsEnabled: true,
  ttsVoice: "",
  debugLogTranscripts: false,
  hotkey: "Ctrl+Alt+J",
  autostart: true,
  onlineAI: false,
};

interface VoiceUiState {
  state: AssistantState;
  previous: AssistantState;
  mode: "wake" | "push-to-talk";
  active: boolean;
  microphone: boolean;
  wakeWord: boolean;
  tts: boolean;
  overlayOpen: boolean;
  conversation: ConversationLog;
  settings: VoiceSettings;
  settingsLoaded: boolean;
  error: string | null;
  busy: boolean;
  /** True in the main window; the overlay only mirrors and forwards. */
  controller: boolean;
  attach: (options?: { controller?: boolean }) => void;
  handleEvent: (event: ServerEvent) => void;
  activate: (source: string) => void;
  start: (mode?: "wake" | "push-to-talk") => Promise<void>;
  stop: () => Promise<void>;
  speak: (text: string) => Promise<void>;
  submit: (text: string) => Promise<void>;
  loadSettings: () => Promise<void>;
  updateSettings: (patch: Partial<VoiceSettings>) => Promise<void>;
  openCreationMode: () => Promise<void>;
  closeOverlay: () => void;
  showOverlay: () => Promise<void>;
  clearConversation: () => void;
  indicator: () => AssistantIndicator;
}

const machine = new AssistantMachine("idle");
let attached = false;
let unsubscribeCore: (() => void) | null = null;
let unsubscribeShell: (() => void) | null = null;
let lastActivation = 0;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export const useVoiceStore = create<VoiceUiState>((set, get) => {
  const sync = (next: AssistantState, previous = get().state) => {
    machine.sync(next);
    set({ state: next, previous });
  };

  const append = (
    role: "user" | "assistant" | "system",
    text: string,
    options: { source?: "voice" | "text" | "system"; ok?: boolean } = {},
  ) => {
    set((state) => ({
      conversation: appendConversationEntry(state.conversation, {
        role,
        text,
        source: options.source ?? (role === "user" ? "voice" : "system"),
        ...(options.ok !== undefined ? { ok: options.ok } : {}),
      }),
    }));
  };

  const say = async (text: string) => {
    const clean = replyForOutcome({ ok: true, message: text });
    append("assistant", clean);
    if (get().controller) void emitDesktop("assistant:reply", { text: clean });
    if (!get().tts) {
      sync("idle");
      return;
    }
    try {
      const speakable = clean.length > 600 ? `${clean.slice(0, 599)}…` : clean;
      const raw = await useCoreStore.getState().call("voice.speak", { text: speakable });
      const result = VoiceSpeakResultSchema.parse(raw);
      sync(result.state);
      if (!result.queued && result.reason) set({ error: result.reason });
    } catch (error) {
      // A missing TTS adapter must not swallow the visible reply.
      set({ error: messageOf(error) });
      sync("idle");
    }
  };

  const saveCreation = async (name?: string): Promise<string> => {
    if (name?.trim()) useProjectStore.getState().rename(name.trim());
    await useProjectStore.getState().save();
    const project = useProjectStore.getState();
    if (project.status === "clean") return `Saved “${project.name}”.`;
    if (project.lastError) return `I could not save: ${project.lastError}`;
    return "I could not save this creation.";
  };

  const runIntent = async (input: string, echoUser: boolean) => {
    const settings = get().settings;
    const intent = parseAssistantIntent(input, { wakePhrase: settings.wakePhrase });
    if (intent.type === "empty" || intent.type === "wake-only") return;
    if (echoUser) {
      const spoken = stripWakePhrase(input, settings.wakePhrase).text;
      append("user", spoken || input, { source: "voice" });
    }

    switch (intent.type) {
      case "save-project": {
        const reply = await saveCreation(intent.name);
        await say(reply);
        return;
      }
      case "dismiss":
        append("assistant", "Okay.");
        get().closeOverlay();
        return;
      case "help":
        await say(
          "Try “create a Möbius band”, “make it transparent”, “show diagonals”, “explain the cube”, “show equations for a sphere”, “save this creation”, or “undo”.",
        );
        return;
      case "command": {
        const outcome = await useSceneStore.getState().runCommand(intent.text, "voice");
        await say(outcome.message);
        return;
      }
    }
  };

  const applySettings = async (next: VoiceSettings, patch: Partial<VoiceSettings>) => {
    set({ settings: next, settingsLoaded: true, error: null });
    // Shell settings are owned by the main window. The overlay only mirrors
    // them, so two webviews never race to register the same global hotkey.
    if (get().controller) {
      // The full settings object is always supplied on load, so re-register
      // the persisted hotkey and reconcile autostart with the preference.
      try {
        await setDesktopHotkey(next.hotkey);
      } catch (error) {
        set({ error: `Hotkey not applied: ${messageOf(error)}` });
      }
      try {
        await setDesktopAutostart(next.autostart);
      } catch (error) {
        set({ error: `Autostart not applied: ${messageOf(error)}` });
      }
    }
    if (patch.voiceEnabled !== undefined && get().controller) {
      if (!next.voiceEnabled && get().active) await get().stop();
      if (next.voiceEnabled && !get().active) await get().start("wake");
    }
  };

  return {
    state: "idle",
    previous: "idle",
    mode: "wake",
    active: false,
    microphone: false,
    wakeWord: false,
    tts: false,
    overlayOpen: false,
    conversation: createConversationLog(),
    settings: DEFAULT_VOICE_SETTINGS,
    settingsLoaded: false,
    error: null,
    busy: false,
    controller: true,

    indicator: () => assistantIndicator(get().state, { wakePhrase: get().settings.wakePhrase }),

    attach: (options = {}) => {
      set({ controller: options.controller ?? true });
      if (attached) return;
      attached = true;
      unsubscribeCore = subscribeCoreEvents((event) => get().handleEvent(event));
      void listenDesktop<{ source?: string }>("assistant:wake", (payload) => {
        get().activate(payload?.source ?? "hotkey");
      }).then((off) => {
        unsubscribeShell = off;
      });
      if (get().controller) {
        void listenDesktop<{ text?: string }>("assistant:command", (payload) => {
          if (payload?.text) void runIntent(payload.text, true);
        });
      } else {
        void listenDesktop<{ text?: string }>("assistant:reply", (payload) => {
          if (payload?.text) append("assistant", payload.text);
        });
      }
    },

    handleEvent: (event) => {
      const name = event.event.startsWith("event:") ? event.event.slice(6) : event.event;
      if (name === "status") {
        const parsed = StatusDataSchema.safeParse(event.data);
        if (!parsed.success) return;
        const status = parsed.data;
        set({
          microphone: status.microphone ?? false,
          wakeWord: status.wakeWord ?? false,
          tts: status.tts ?? false,
        });
        if (status.voiceState) sync(status.voiceState);
        return;
      }
      if (name === "wake") {
        const parsed = WakeEventDataSchema.safeParse(event.data);
        if (!parsed.success) return;
        set({ overlayOpen: true });
        sync("listening");
        if (parsed.data.source === "barge-in") append("system", "Speech interrupted.");
        return;
      }
      if (name === "voice-state") {
        const parsed = VoiceStateDataSchema.safeParse(event.data);
        if (!parsed.success) return;
        if (parsed.data.state === "idle" && get().state === "listening") {
          // A timed-out listen should not look like a failure.
          set({ previous: get().state });
        }
        sync(parsed.data.state, parsed.data.previous ?? get().state);
        return;
      }
      if (name === "transcript") {
        const parsed = TranscriptEventDataSchema.safeParse(event.data);
        if (!parsed.success || !parsed.data.final) return;
        set({ overlayOpen: true });
        if (get().controller) {
          void runIntent(parsed.data.text, true);
        } else {
          const spoken = stripWakePhrase(parsed.data.text, get().settings.wakePhrase).text;
          if (spoken) append("user", spoken, { source: "voice" });
        }
      }
    },

    activate: (source) => {
      const now = Date.now();
      if (now - lastActivation < 800) return;
      lastActivation = now;
      set({ overlayOpen: true, error: null });
      append("system", source === "hotkey" ? "Listening (hotkey)." : "Listening.");
      if (source === "hotkey" || source === "push-to-talk") {
        if (get().controller) void get().start("push-to-talk");
      } else {
        sync("listening");
      }
    },

    start: async (mode = "wake") => {
      set({ busy: true, error: null });
      try {
        const raw = await useCoreStore.getState().call("voice.start", { mode });
        const result = VoiceStartResultSchema.parse(raw);
        set({
          active: result.active,
          mode: result.mode,
          microphone: result.microphone,
          wakeWord: result.wakeWord,
          busy: false,
          ...(result.reason ? { error: result.reason } : {}),
        });
        sync(result.state);
      } catch (error) {
        set({ busy: false, error: messageOf(error) });
        sync("error");
      }
    },

    stop: async () => {
      set({ busy: true });
      try {
        const raw = await useCoreStore.getState().call("voice.stop");
        const result = VoiceStopResultSchema.parse(raw);
        set({
          active: result.active,
          microphone: false,
          wakeWord: false,
          busy: false,
          mode: "wake",
        });
        sync(result.state);
      } catch (error) {
        set({ busy: false, error: messageOf(error) });
      }
    },

    speak: async (text) => {
      const clean = text.trim();
      if (!clean) return;
      append("assistant", clean);
      try {
        const raw = await useCoreStore.getState().call("voice.speak", { text: clean });
        const result = VoiceSpeakResultSchema.parse(raw);
        sync(result.state);
      } catch (error) {
        set({ error: messageOf(error) });
      }
    },

    submit: async (text) => {
      const clean = text.trim();
      if (!clean) return;
      set({ overlayOpen: true });
      if (get().controller) {
        await runIntent(clean, true);
        return;
      }
      append("user", clean, { source: "text" });
      await emitDesktop("assistant:command", { text: clean });
    },

    loadSettings: async () => {
      try {
        const raw = await useCoreStore.getState().call("settings.get");
        const result = SettingsGetResultSchema.parse(raw);
        if (result.settings) {
          set({ settings: result.settings, settingsLoaded: true });
          await applySettings(result.settings, {});
        }
      } catch (error) {
        set({ error: `Settings unavailable: ${messageOf(error)}` });
      }
    },

    updateSettings: async (patch) => {
      set({ busy: true, error: null });
      try {
        const raw = await useCoreStore.getState().call("settings.set", patch);
        const result = SettingsSetResultSchema.parse(raw);
        await applySettings(result.settings, patch);
        set({ busy: false });
      } catch (error) {
        set({ busy: false, error: messageOf(error) });
      }
    },

    openCreationMode: async () => {
      try {
        await openCreationModeWindow();
      } catch (error) {
        set({ error: messageOf(error) });
      }
      set({ overlayOpen: false });
    },

    closeOverlay: () => {
      set({ overlayOpen: false });
      void hideAssistantWindow();
    },

    showOverlay: async () => {
      set({ overlayOpen: true });
      try {
        await showAssistantWindow();
      } catch (error) {
        set({ error: messageOf(error) });
      }
    },

    clearConversation: () => set({ conversation: clearConversationLog(get().conversation) }),
  };
});

/** Called by the overlay on mount; also supports a missed Tauri event. */
export async function takePendingActivation(): Promise<void> {
  const source = await takeAssistantActivation();
  if (source) useVoiceStore.getState().activate(source);
}

/** Test helper: drop module-level subscriptions and reset the FSM. */
export function resetVoiceStoreForTest(): void {
  unsubscribeCore?.();
  unsubscribeShell?.();
  unsubscribeCore = null;
  unsubscribeShell = null;
  attached = false;
  lastActivation = 0;
  machine.sync("idle");
}
