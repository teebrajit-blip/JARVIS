import { describe, expect, it } from "vitest";

import {
  AssistantMachine,
  appendConversationEntry,
  assistantIndicator,
  canTransitionAssistant,
  clearConversationLog,
  createConversationLog,
  createTtsQueue,
  isSaveCreationPhrase,
  MAX_CONVERSATION_ENTRIES,
  parseAssistantIntent,
  reduceTtsQueue,
  stripWakePhrase,
  transitionAssistant,
  type AssistantState,
  type TtsRequest,
} from "./index";

describe("assistant state machine", () => {
  it("walks the documented idle -> listening -> processing -> speaking -> idle path", () => {
    let state: AssistantState = "idle";
    for (const event of ["wake", "process", "speak", "speech-end"] as const) {
      state = transitionAssistant(state, event);
    }
    expect(state).toBe("idle");
    expect(transitionAssistant("idle", "wake")).toBe("listening");
    expect(transitionAssistant("listening", "process")).toBe("processing");
    expect(transitionAssistant("processing", "speak")).toBe("speaking");
  });

  it("allows error from every state and barge-in only while speaking", () => {
    for (const state of ["idle", "listening", "processing", "speaking"] as const) {
      expect(transitionAssistant(state, "error")).toBe("error");
      expect(transitionAssistant(state, "reset")).toBe("idle");
    }
    expect(transitionAssistant("speaking", "barge-in")).toBe("listening");
    expect(canTransitionAssistant("speaking", "barge-in")).toBe(true);
    expect(canTransitionAssistant("idle", "speech-end")).toBe(false);
    expect(transitionAssistant("idle", "speech-end")).toBe("idle");
  });

  it("notifies listeners only for real transitions", () => {
    const machine = new AssistantMachine();
    const seen: string[] = [];
    const unsubscribe = machine.subscribe((transition) => seen.push(`${transition.previous}->${transition.state}`));
    machine.dispatch("wake");
    machine.dispatch("wake");
    machine.dispatch("process");
    unsubscribe();
    machine.dispatch("speak");
    expect(seen).toEqual(["idle->listening", "listening->processing"]);
    expect(machine.state).toBe("speaking");
  });
});

describe("status indicator", () => {
  it("is a pure function of state", () => {
    expect(assistantIndicator("listening")).toEqual(assistantIndicator("listening"));
    expect(assistantIndicator("listening").animation).toBe("listening");
    expect(assistantIndicator("processing").tone).toBe("warn");
    expect(assistantIndicator("speaking").pulse).toBe(true);
    expect(assistantIndicator("error").tone).toBe("bad");
    expect(assistantIndicator("idle", { wakePhrase: "Hey Jervis" }).hint).toContain("Hey Jervis");
  });
});

describe("wake phrase and intent parsing", () => {
  it("strips the wake phrase and tolerates STT spelling variants", () => {
    expect(stripWakePhrase("Hey Jervis, create a Möbius band")).toEqual({
      text: "create a Möbius band",
      woke: true,
    });
    expect(stripWakePhrase("hey jarvis create a cube").text).toBe("create a cube");
    expect(stripWakePhrase("Jervis, save this creation").text).toBe("save this creation");
    expect(stripWakePhrase("create a cube")).toEqual({ text: "create a cube", woke: false });
    expect(stripWakePhrase("Hey Jervis!")).toEqual({ text: "", woke: true });
  });

  it("recognises save phrases", () => {
    for (const phrase of [
      "save this creation",
      "please save the project",
      "save it",
      "save everything",
      "store this",
      "save",
    ]) {
      expect(isSaveCreationPhrase(phrase)).toBe(true);
    }
    expect(isSaveCreationPhrase("create a cube")).toBe(false);
    expect(isSaveCreationPhrase("rotate the cube")).toBe(false);
  });

  it("routes the acceptance phrase to the local command grammar", () => {
    const intent = parseAssistantIntent("Hey Jervis, create a Möbius band");
    expect(intent.type).toBe("command");
    if (intent.type === "command") {
      expect(intent.text).toBe("create a mobius band");
      expect(intent.raw).toContain("Möbius");
    }
  });

  it("routes save requests to an explicit save intent", () => {
    expect(parseAssistantIntent("save this creation")).toMatchObject({ type: "save-project" });
    expect(parseAssistantIntent("Hey Jervis, save this creation")).toMatchObject({
      type: "save-project",
      text: "save this creation",
    });
    expect(parseAssistantIntent("save this creation as Möbius study")).toMatchObject({
      type: "save-project",
      name: "Möbius study",
    });
  });

  it("handles wake-only, dismiss, help and empty utterances", () => {
    expect(parseAssistantIntent("Hey Jervis")).toEqual({ type: "wake-only" });
    expect(parseAssistantIntent("   ")).toEqual({ type: "empty" });
    expect(parseAssistantIntent("never mind").type).toBe("dismiss");
    expect(parseAssistantIntent("what can I say?").type).toBe("help");
  });
});

describe("conversation and TTS queue", () => {
  const request = (id: string, text: string): TtsRequest => ({ id, text, createdAt: "2026-01-02T03:04:05Z" });

  it("keeps a bounded in-memory conversation", () => {
    let log = createConversationLog();
    for (let index = 0; index < MAX_CONVERSATION_ENTRIES + 5; index += 1) {
      log = appendConversationEntry(log, { role: "user", text: `line ${index}`, source: "voice" });
    }
    expect(log.entries).toHaveLength(MAX_CONVERSATION_ENTRIES);
    expect(log.entries.at(-1)?.text).toBe(`line ${MAX_CONVERSATION_ENTRIES + 4}`);
    expect(clearConversationLog(log).entries).toHaveLength(0);
  });

  it("replaces pending speech and clears it on barge-in", () => {
    let queue = createTtsQueue();
    queue = reduceTtsQueue(queue, { type: "enqueue", request: request("1", "First") });
    queue = reduceTtsQueue(queue, { type: "started", id: "1" });
    expect(queue.current?.text).toBe("First");
    expect(queue.lastSpoken).toBe("First");

    queue = reduceTtsQueue(queue, { type: "enqueue", request: request("2", "Second") });
    expect(queue.pending).toHaveLength(1);
    expect(queue.current).toBeNull();

    queue = reduceTtsQueue(queue, { type: "barge-in" });
    expect(queue.current).toBeNull();
    expect(queue.pending).toHaveLength(0);
    expect(queue.lastSpoken).toBe("First");
    expect(queue.generation).toBeGreaterThan(0);
  });
});
