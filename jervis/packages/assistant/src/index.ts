// @jervis/assistant — the assistant state machine, status indicator,
// conversation log, TTS queue and spoken-intent parsing.
//
// This package is pure TypeScript: no DOM, no Tauri, no timers at import time
// and no network. The Go core owns microphone audio, wake-word detection, STT
// and TTS; the frontend mirrors the state reported by Core and routes final
// transcripts through the same local command pipeline as typed input.
import { normalise } from "@jervis/commands";

export const ASSISTANT_STATES = [
  "idle",
  "listening",
  "processing",
  "speaking",
  "error",
] as const;

export type AssistantState = (typeof ASSISTANT_STATES)[number];

export type AssistantEventType =
  | "wake"
  | "listen"
  | "process"
  | "speak"
  | "speech-end"
  | "barge-in"
  | "cancel"
  | "reset"
  | "error"
  | "dismiss";

export interface AssistantEvent {
  type: AssistantEventType;
  /** Optional free-form explanation kept out of transitions but useful in logs. */
  reason?: string;
}

/**
 * The architecture's FSM:
 *
 *   IDLE -> LISTENING -> PROCESSING -> SPEAKING -> IDLE
 *
 * ERROR is reachable from every state; any state can be reset to IDLE.
 * BARGE-IN while speaking returns to LISTENING (wake word or user voice).
 */
type TransitionEvent = AssistantEventType;

const TRANSITIONS: Record<AssistantState, Partial<Record<TransitionEvent, AssistantState>>> = {
  idle: {
    wake: "listening",
    listen: "listening",
    process: "processing",
    speak: "speaking",
    error: "error",
    reset: "idle",
    dismiss: "idle",
  },
  listening: {
    wake: "listening",
    process: "processing",
    speak: "speaking",
    cancel: "idle",
    reset: "idle",
    dismiss: "idle",
    error: "error",
  },
  processing: {
    wake: "listening",
    process: "processing",
    speak: "speaking",
    cancel: "idle",
    reset: "idle",
    dismiss: "idle",
    error: "error",
  },
  speaking: {
    wake: "listening",
    "barge-in": "listening",
    "speech-end": "idle",
    speak: "speaking",
    cancel: "idle",
    reset: "idle",
    dismiss: "idle",
    error: "error",
  },
  error: {
    wake: "listening",
    reset: "idle",
    dismiss: "idle",
    cancel: "idle",
    error: "error",
  },
};

/** Pure transition function. Invalid events keep the current state. */
export function transitionAssistant(
  state: AssistantState,
  event: AssistantEvent | AssistantEventType,
): AssistantState {
  const type = typeof event === "string" ? event : event.type;
  return TRANSITIONS[state][type] ?? state;
}

/** True when the event actually changes the state. */
export function canTransitionAssistant(
  state: AssistantState,
  event: AssistantEvent | AssistantEventType,
): boolean {
  const next = transitionAssistant(state, event);
  return next !== state;
}

export interface AssistantTransition {
  state: AssistantState;
  previous: AssistantState;
  event: AssistantEventType;
  changed: boolean;
  reason?: string;
}

/**
 * Small stateful wrapper around the pure transition function. It never owns
 * timers or I/O; callers feed it Core state events.
 */
export class AssistantMachine {
  private current: AssistantState;
  private readonly listeners = new Set<(transition: AssistantTransition) => void>();

  constructor(initial: AssistantState = "idle") {
    this.current = initial;
  }

  get state(): AssistantState {
    return this.current;
  }

  dispatch(event: AssistantEvent | AssistantEventType): AssistantTransition {
    const type = typeof event === "string" ? event : event.type;
    const reason = typeof event === "string" ? undefined : event.reason;
    const previous = this.current;
    const next = transitionAssistant(previous, type);
    this.current = next;
    const transition: AssistantTransition = {
      state: next,
      previous,
      event: type,
      changed: next !== previous,
      ...(reason ? { reason } : {}),
    };
    if (transition.changed) {
      for (const listener of [...this.listeners]) listener(transition);
    }
    return transition;
  }

  /** Sync with an authoritative state from Core without inventing events. */
  sync(state: AssistantState): void {
    this.current = state;
  }

  subscribe(listener: (transition: AssistantTransition) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

export type IndicatorTone = "idle" | "ok" | "warn" | "accent" | "bad";
export type IndicatorAnimation = "none" | "listening" | "processing" | "speaking" | "error";

export interface AssistantIndicator {
  state: AssistantState;
  label: string;
  /** Short description shown beneath the animated dot. */
  hint: string;
  tone: IndicatorTone;
  animation: IndicatorAnimation;
  /** Whether the indicator should pulse continuously. */
  pulse: boolean;
}

const INDICATORS: Record<AssistantState, AssistantIndicator> = {
  idle: {
    state: "idle",
    label: "Idle",
    hint: "Say “Hey Jervis” or press Ctrl+Alt+J",
    tone: "idle",
    animation: "none",
    pulse: false,
  },
  listening: {
    state: "listening",
    label: "Listening",
    hint: "Speak your command",
    tone: "ok",
    animation: "listening",
    pulse: true,
  },
  processing: {
    state: "processing",
    label: "Thinking",
    hint: "Running the local command engine",
    tone: "warn",
    animation: "processing",
    pulse: true,
  },
  speaking: {
    state: "speaking",
    label: "Speaking",
    hint: "Jervis is answering — speak to interrupt",
    tone: "accent",
    animation: "speaking",
    pulse: true,
  },
  error: {
    state: "error",
    label: "Error",
    hint: "Something went wrong — try again",
    tone: "bad",
    animation: "error",
    pulse: false,
  },
};

/**
 * The status indicator is a pure function of the state (section 10). A
 * caller can pass an optional wake phrase for the idle hint.
 */
export function assistantIndicator(
  state: AssistantState,
  options: { wakePhrase?: string } = {},
): AssistantIndicator {
  const base = INDICATORS[state] ?? INDICATORS.idle;
  if (state === "idle" && options.wakePhrase?.trim()) {
    return {
      ...base,
      hint: `Say “${options.wakePhrase.trim()}” or press Ctrl+Alt+J`,
    };
  }
  return { ...base };
}

export type ConversationRole = "user" | "assistant" | "system";

export interface ConversationEntry {
  id: string;
  role: ConversationRole;
  text: string;
  at: string;
  source?: "voice" | "text" | "system";
  ok?: boolean;
}

export interface ConversationLog {
  entries: ConversationEntry[];
  nextId: number;
}

export const MAX_CONVERSATION_ENTRIES = 50;

export function createConversationLog(): ConversationLog {
  return { entries: [], nextId: 1 };
}

/**
 * Append one line to the in-memory conversation. Audio is never stored here;
 * only the recognised text and the assistant's short reply are kept.
 */
export function appendConversationEntry(
  log: ConversationLog,
  entry: Omit<ConversationEntry, "id" | "at"> & { at?: string },
  options: { now?: () => string; maxEntries?: number } = {},
): ConversationLog {
  const at = entry.at ?? (options.now ? options.now() : new Date().toISOString());
  const next: ConversationEntry = {
    id: `msg-${log.nextId}`,
    role: entry.role,
    text: entry.text.trim(),
    at,
    ...(entry.source ? { source: entry.source } : {}),
    ...(entry.ok !== undefined ? { ok: entry.ok } : {}),
  };
  const max = options.maxEntries ?? MAX_CONVERSATION_ENTRIES;
  const entries = [...log.entries, next].slice(-max);
  return { entries, nextId: log.nextId + 1 };
}

export function clearConversationLog(log: ConversationLog): ConversationLog {
  return { entries: [], nextId: log.nextId };
}

export interface TtsRequest {
  id: string;
  text: string;
  createdAt: string;
}

export interface TtsQueueState {
  current: TtsRequest | null;
  pending: TtsRequest[];
  /** Most recent assistant line sent to TTS. */
  lastSpoken: string | null;
  /** Incremented whenever a newer request replaces or cancels speech. */
  generation: number;
}

export type TtsQueueAction =
  | { type: "enqueue"; request: TtsRequest }
  | { type: "started"; id: string }
  | { type: "finished"; id?: string }
  | { type: "cancel" }
  | { type: "barge-in" }
  | { type: "clear" };

export function createTtsQueue(): TtsQueueState {
  return { current: null, pending: [], lastSpoken: null, generation: 0 };
}

/**
 * Pure TTS queue reduction. Replies are short; a new request replaces any
 * pending line and cancels the current line rather than speaking stale text.
 * Barge-in clears everything immediately.
 */
export function reduceTtsQueue(
  state: TtsQueueState,
  action: TtsQueueAction,
): TtsQueueState {
  switch (action.type) {
    case "enqueue": {
      const text = action.request.text.trim();
      if (!text) return state;
      return {
        current: null,
        pending: [{ ...action.request, text }],
        lastSpoken: state.lastSpoken,
        generation: state.generation + 1,
      };
    }
    case "started": {
      const index = state.pending.findIndex((request) => request.id === action.id);
      if (index === -1) return state;
      const [request] = state.pending.slice(index, index + 1);
      return {
        ...state,
        current: request,
        pending: state.pending.slice(index + 1),
        lastSpoken: request.text,
      };
    }
    case "finished": {
      if (action.id && state.current && state.current.id !== action.id) return state;
      if (state.pending.length === 0) return { ...state, current: null };
      const [next, ...rest] = state.pending;
      return {
        ...state,
        current: next,
        pending: rest,
        lastSpoken: next.text,
      };
    }
    case "cancel":
    case "barge-in":
    case "clear":
      return {
        current: null,
        pending: [],
        lastSpoken: state.lastSpoken,
        generation: state.generation + 1,
      };
  }
}

export type AssistantIntent =
  | { type: "empty" }
  | { type: "wake-only" }
  | { type: "save-project"; name?: string; text: string }
  | { type: "dismiss"; text: string }
  | { type: "help"; text: string }
  | { type: "command"; text: string; raw: string };

/** Remove a leading "Hey Jervis" wake phrase, tolerating STT spelling variants. */
export function stripWakePhrase(
  input: string,
  wakePhrase = "Hey Jervis",
): { text: string; woke: boolean } {
  let text = input.trim();
  if (!text) return { text: "", woke: false };

  // Match the configured phrase first, then the common STT spelling variants.
  const phrases = [wakePhrase.trim(), "Hey Jervis", "Hey Jarvis"].filter(Boolean);
  let woke = false;
  for (const phrase of phrases) {
    const folded = normalise(phrase).replace(/[^a-z0-9]+/g, " ").trim();
    if (!folded) continue;
    const pattern = new RegExp(
      `^${folded
        .split(" ")
        .map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
        .join("[^a-z0-9]+")}(?:'s|s)?\\b[^a-z0-9]*`,
      "i",
    );
    // Compare on an accent-folded leading slice while preserving the user's
    // original casing/accents in the remainder.
    const foldedInput = text
      .normalize("NFD")
      .replace(/\p{Diacritic}/gu, "")
      .toLowerCase();
    const match = pattern.exec(foldedInput);
    if (match) {
      text = text.slice(match[0].length).trim();
      woke = true;
      break;
    }
  }

  // A leading standalone "Jervis" also counts as a wake word after STT drops "Hey".
  if (!woke) {
    const foldedInput = text
      .normalize("NFD")
      .replace(/\p{Diacritic}/gu, "")
      .toLowerCase();
    const match = /^(?:jervis|jarvis)\b[^a-z0-9]*/.exec(foldedInput);
    if (match) {
      text = text.slice(match[0].length).trim();
      woke = true;
    }
  }
  return { text, woke };
}

const SAVE_PHRASE =
  /^(?:please\s+)?(?:save|store|keep|preserve)\b[\s\S]*\b(?:creation|project|scene|work|everything|this|it)\b|^(?:please\s+)?(?:save|store)\s*$|^(?:please\s+)?save\s+as\b/i;

/** True for phrases such as "save this creation", "save the project", "save it". */
export function isSaveCreationPhrase(input: string): boolean {
  const text = normalise(input);
  if (!text) return false;
  return SAVE_PHRASE.test(text);
}

const DISMISS_PHRASE = /^(?:stop|cancel|never\s?mind|dismiss|quiet|be quiet|shut up|close)\b/i;
const HELP_PHRASE = /^(?:help|what can i say|what can you do|commands)\b/i;
const SAVE_AS = /\bas\s+(.+)$/i;

/**
 * Parse a final transcript or typed assistant line into an assistant intent.
 * The wake phrase is accepted at the start of the utterance and stripped
 * before command parsing; "save this creation" becomes an explicit save intent
 * rather than a scene command.
 */
export function parseAssistantIntent(
  input: string,
  options: { wakePhrase?: string } = {},
): AssistantIntent {
  const raw = input.trim();
  if (!raw) return { type: "empty" };

  const { text: stripped, woke } = stripWakePhrase(raw, options.wakePhrase);
  if (!stripped) return woke ? { type: "wake-only" } : { type: "empty" };

  const normalized = normalise(stripped);
  if (!normalized) return woke ? { type: "wake-only" } : { type: "empty" };

  if (isSaveCreationPhrase(stripped)) {
    const saveAs = SAVE_AS.exec(stripped);
    const name = saveAs?.[1]?.trim().replace(/[.?!]+$/, "");
    return {
      type: "save-project",
      ...(name ? { name } : {}),
      text: stripped,
    };
  }

  if (DISMISS_PHRASE.test(normalized)) {
    return { type: "dismiss", text: stripped };
  }

  if (HELP_PHRASE.test(normalized)) {
    return { type: "help", text: stripped };
  }

  return { type: "command", text: normalized, raw: stripped };
}

/** Short deterministic reply for a voice-originated command outcome. */
export function replyForOutcome(outcome: {
  ok: boolean;
  message: string;
}): string {
  const message = outcome.message.trim();
  if (!message) return outcome.ok ? "Done." : "Sorry, I could not do that.";
  // Commands already produce short sentences with a final period. Keep them
  // verbatim so the command bar and the spoken reply stay consistent.
  return message;
}
