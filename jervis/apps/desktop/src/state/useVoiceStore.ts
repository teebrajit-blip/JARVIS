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
  VoiceInterruptResultSchema,
  VoiceSpeakResultSchema,
  VoiceStartResultSchema,
  VoiceStateDataSchema,
  VoiceStopResultSchema,
  WakeEventDataSchema,
  type AiChatMessage,
  type ServerEvent,
  type VoiceSettings,
} from "@jervis/schemas";
import { create } from "zustand";

import {
  AI_CHAT_DISABLED_MESSAGE,
  AI_CHAT_UNAVAILABLE_MESSAGE,
  requestOnlineChat,
} from "../lib/aiRouter";
import { buildSceneSummary } from "../lib/sceneSummary";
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
  chatBusy: boolean;
  /** True in the main window; the overlay only mirrors and forwards. */
  controller: boolean;
  attach: (options?: { controller?: boolean }) => void;
  handleEvent: (event: ServerEvent) => void;
  activate: (source: string) => void;
  start: (mode?: "wake" | "push-to-talk") => Promise<void>;
  stop: () => Promise<void>;
  interrupt: () => Promise<void>;
  speak: (text: string, options?: { followUp?: boolean }) => Promise<void>;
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
let unsubscribeShell: Array<() => void> = [];
let lastActivation = 0;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Recent user/assistant turns only; system status lines are never sent. */
export function conversationHistory(log: ConversationLog): AiChatMessage[] {
  return log.entries
    .filter((entry) => entry.role === "user" || entry.role === "assistant")
    .map((entry) => ({ role: entry.role as "user" | "assistant", text: entry.text.trim() }))
    .filter((entry) => entry.text.length > 0)
    .slice(-12);
}

function isConversationLog(value: unknown): value is ConversationLog {
  if (!value || typeof value !== "object") return false;
  const candidate = value as { entries?: unknown; nextId?: unknown };
  return Array.isArray(candidate.entries) && typeof candidate.nextId === "number";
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
    const next = appendConversationEntry(get().conversation, {
      role,
      text,
      source: options.source ?? (role === "user" ? "voice" : "system"),
      ...(options.ok !== undefined ? { ok: options.ok } : {}),
    });
    set({ conversation: next });
    // The main window owns the conversation; the overlay mirrors this event.
    if (get().controller) void emitDesktop("assistant:conversation", next);
  };

  const speakReply = async (text: string, options: { followUp?: boolean } = {}) => {
    const clean = text.trim();
    if (!clean || !get().controller) return;
    // Follow-up listening only makes sense while the local pipeline is armed.
    const followUp = Boolean(options.followUp && get().active && get().settings.voiceEnabled);
    if (!get().tts && !followUp) {
      // Nothing to speak and no follow-up to arm; a typed chat stays silent.
      return;
    }
    try {
      const speakable = clean.length > 600 ? `${clean.slice(0, 599)}…` : clean;
      const raw = await useCoreStore.getState().call("voice.speak", {
        text: speakable,
        ...(followUp ? { followUp: true } : {}),
      });
      const result = VoiceSpeakResultSchema.parse(raw);
      sync(result.state);
      if (result.state === "error" && result.reason) set({ error: result.reason });
    } catch (error) {
      // A missing TTS adapter must not swallow the visible reply.
      set({ error: messageOf(error) });
      sync("idle");
    }
  };

  const say = async (text: string, options: { followUp?: boolean } = {}) => {
    const clean = replyForOutcome({ ok: true, message: text });
    append("assistant", clean);
    await speakReply(clean, options);
  };

  const saveCreation = async (name?: string): Promise<string> => {
    if (name?.trim()) useProjectStore.getState().rename(name.trim());
    await useProjectStore.getState().save();
    const project = useProjectStore.getState();
    if (project.status === "clean") return `Saved “${project.name}”.`;
    if (project.lastError) return `I could not save: ${project.lastError}`;
    return "I could not save this creation.";
  };

  const chatWithAI = async (
    text: string,
    history: AiChatMessage[],
    options: { followUp?: boolean } = {},
  ) => {
    set({ chatBusy: true, error: null, overlayOpen: true });
    const summary = buildSceneSummary(
      useSceneStore.getState().document,
      useSceneStore.getState().selection,
      "create",
    );
    const result = await requestOnlineChat(
      (method, params) => useCoreStore.getState().call(method, params),
      text,
      summary,
      history,
    );
    set({ chatBusy: false });

    if (result.status !== "ok") {
      const message = result.message.trim() || AI_CHAT_UNAVAILABLE_MESSAGE;
      append("assistant", message);
      await speakReply(message, { followUp: options.followUp });
      return;
    }

    const outcome = result.commands
      ? useSceneStore.getState().applyAssistantCommands(text, result.commands)
      : null;
    const reply = result.reply?.trim() ?? "";
    const spoken =
      outcome && !outcome.ok ? outcome.message : reply || outcome?.message || "Done.";
    if (spoken) append("assistant", spoken);
    if (outcome && !outcome.ok) set({ error: outcome.message });
    if (spoken) await speakReply(spoken, { followUp: options.followUp });
  };

  const runIntent = async (
    input: string,
    options: { echo?: boolean; source?: "voice" | "text" } = {},
  ) => {
    const settings = get().settings;
    const source = options.source ?? "voice";
    const intent = parseAssistantIntent(input, { wakePhrase: settings.wakePhrase });
    if (intent.type === "empty" || intent.type === "wake-only") return;

    // Capture history before echoing the current line so it is not duplicated
    // in the provider prompt.
    const history = conversationHistory(get().conversation);
    if (options.echo) {
      const spoken = stripWakePhrase(input, settings.wakePhrase).text;
      append("user", spoken || input, { source });
    }

    const followUp = source === "voice" && get().active;
    switch (intent.type) {
      case "save-project": {
        const reply = await saveCreation(intent.name);
        await say(reply, { followUp });
        return;
      }
      case "dismiss":
        await get().interrupt();
        append("assistant", "Okay.");
        get().closeOverlay();
        return;
      case "help":
        await say(
          "Try “create a Möbius band”, “make it transparent”, “show diagonals”, “explain the cube”, “show equations for a sphere”, “save this creation”, “undo”, or just ask me a question.",
          { followUp },
        );
        return;
      case "command": {
        // Deterministic local grammar always wins, even with online AI on.
        const local = useSceneStore.getState().tryLocalCommand(intent.text, source);
        if (local) {
          await say(local.message, { followUp });
          return;
        }
        if (!useCoreStore.getState().aiEnabled) {
          await say(AI_CHAT_DISABLED_MESSAGE);
          return;
        }
        await chatWithAI(intent.raw, history, { followUp });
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
    chatBusy: false,
    controller: true,

    indicator: () => assistantIndicator(get().state, { wakePhrase: get().settings.wakePhrase }),

    attach: (options = {}) => {
      set({ controller: options.controller ?? true });
      if (attached) return;
      attached = true;
      unsubscribeCore = subscribeCoreEvents((event) => get().handleEvent(event));
      void listenDesktop<{ source?: string }>("assistant:wake", (payload) => {
        get().activate(payload?.source ?? "hotkey");
      }).then((off) => unsubscribeShell.push(off));
      if (get().controller) {
        void listenDesktop<{ text?: string; source?: "voice" | "text" }>(
          "assistant:command",
          (payload) => {
            if (payload?.text) {
              void runIntent(payload.text, {
                echo: true,
                source: payload.source === "voice" ? "voice" : "text",
              });
            }
          },
        ).then((off) => unsubscribeShell.push(off));
        void listenDesktop("assistant:conversation:request", () => {
          void emitDesktop("assistant:conversation", get().conversation);
        }).then((off) => unsubscribeShell.push(off));
      } else {
        void listenDesktop<ConversationLog>("assistant:conversation", (payload) => {
          if (isConversationLog(payload)) set({ conversation: payload });
        }).then((off) => unsubscribeShell.push(off));
        void emitDesktop("assistant:conversation:request");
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
          void runIntent(parsed.data.text, { echo: true, source: "voice" });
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

    interrupt: async () => {
      set({ error: null });
      try {
        const raw = await useCoreStore.getState().call("voice.interrupt");
        const result = VoiceInterruptResultSchema.parse(raw);
        set({ active: result.active });
        sync(result.state);
      } catch (error) {
        set({ error: messageOf(error) });
      }
    },

    speak: async (text, options = {}) => {
      const clean = text.trim();
      if (!clean) return;
      append("assistant", clean);
      await speakReply(clean, options);
    },

    submit: async (text) => {
      const clean = text.trim();
      if (!clean) return;
      set({ overlayOpen: true });
      if (get().controller) {
        await runIntent(clean, { echo: true, source: "text" });
        return;
      }
      append("user", clean, { source: "text" });
      await emitDesktop("assistant:command", { text: clean, source: "text" });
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

    clearConversation: () => {
      const next = clearConversationLog(get().conversation);
      set({ conversation: next, error: null });
      if (get().controller) void emitDesktop("assistant:conversation", next);
    },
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
  for (const off of unsubscribeShell) off();
  unsubscribeCore = null;
  unsubscribeShell = [];
  attached = false;
  lastActivation = 0;
  machine.sync("idle");
}
