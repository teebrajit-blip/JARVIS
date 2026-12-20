import { createConversationLog, type ConversationLog } from "@jervis/assistant";
import type { ServerEvent } from "@jervis/schemas";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { AI_CHAT_DISABLED_MESSAGE } from "../lib/aiRouter";
import { useCoreStore } from "./useCoreStore";
import { resetScene, useSceneStore } from "./useSceneStore";
import {
  DEFAULT_VOICE_SETTINGS,
  resetVoiceStoreForTest,
  useVoiceStore,
} from "./useVoiceStore";

function event(name: string, data: unknown): ServerEvent {
  return { event: name, data } as ServerEvent;
}

function reset() {
  resetScene();
  resetVoiceStoreForTest();
  useVoiceStore.setState({
    state: "idle",
    previous: "idle",
    mode: "wake",
    active: false,
    microphone: false,
    wakeWord: false,
    tts: false,
    overlayOpen: false,
    conversation: createConversationLog(),
    settings: { ...DEFAULT_VOICE_SETTINGS },
    settingsLoaded: false,
    error: null,
    busy: false,
    chatBusy: false,
    controller: true,
  });
}

describe("voice UI store", () => {
  beforeEach(reset);

  it("mirrors capability and assistant state from status events", () => {
    useVoiceStore.getState().handleEvent(
      event("event:status", {
        core: "ready",
        version: "0.1.0",
        online: false,
        startedAt: "2026-01-01T00:00:00Z",
        microphone: true,
        wakeWord: true,
        tts: true,
        voiceState: "listening",
      }),
    );
    const state = useVoiceStore.getState();
    expect(state.microphone).toBe(true);
    expect(state.wakeWord).toBe(true);
    expect(state.tts).toBe(true);
    expect(state.state).toBe("listening");
    expect(state.indicator().label).toBe("Listening");
  });

  it("opens the overlay and switches to listening on a wake event", () => {
    useVoiceStore.getState().handleEvent(
      event("event:wake", {
        source: "wake-word",
        confidence: 0.9,
        at: "2026-01-01T00:00:01Z",
      }),
    );
    const state = useVoiceStore.getState();
    expect(state.overlayOpen).toBe(true);
    expect(state.state).toBe("listening");
  });

  it("routes final transcripts through the local command engine in the controller window", () => {
    const before = useSceneStore.getState().document.objects.length;
    useVoiceStore.getState().handleEvent(
      event("event:transcript", {
        id: "tr-1",
        text: "hey jervis create a mobius band",
        final: true,
        source: "voice",
        confidence: 0,
        at: "2026-01-01T00:00:02Z",
      }),
    );
    const after = useSceneStore.getState().document.objects.length;
    expect(after).toBe(before + 1);
    const entries = useVoiceStore.getState().conversation.entries;
    expect(
      entries.some((entry) => entry.role === "user" && entry.text === "create a mobius band"),
    ).toBe(true);
  });

  it("answers math explanation voice commands without changing history", async () => {
    useSceneStore.getState().run("create a sphere");
    const depth = useSceneStore.getState().undoDepth;
    useVoiceStore.getState().handleEvent(
      event("event:transcript", {
        id: "tr-math",
        text: "hey jervis show equations for the sphere",
        final: true,
        source: "voice",
        confidence: 0,
        at: "2026-01-01T00:00:04Z",
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    const state = useSceneStore.getState();
    expect(state.explanation?.kind).toBe("equations");
    expect(state.explanation?.target).toBe("Sphere");
    expect(state.undoDepth).toBe(depth);
    const last = useVoiceStore.getState().conversation.entries.at(-1);
    expect(last?.role).toBe("assistant");
    expect(last?.text).toContain("Equations for Sphere");
  });

  it("mirrors transcripts in the overlay without executing commands", () => {
    useVoiceStore.getState().attach({ controller: false });
    const before = useSceneStore.getState().document.objects.length;
    useVoiceStore.getState().handleEvent(
      event("event:transcript", {
        id: "tr-2",
        text: "hey jarvis create a cube",
        final: true,
        source: "fixture",
        at: "2026-01-01T00:00:03Z",
      }),
    );
    expect(useSceneStore.getState().document.objects.length).toBe(before);
    const last = useVoiceStore.getState().conversation.entries.at(-1);
    expect(last?.role).toBe("user");
    expect(last?.text).toBe("create a cube");
    expect(useVoiceStore.getState().overlayOpen).toBe(true);
  });

  it("keeps the status indicator a pure function of the mirrored state", () => {
    useVoiceStore.setState({ state: "speaking" });
    expect(useVoiceStore.getState().indicator()).toEqual(
      useVoiceStore.getState().indicator(),
    );
    expect(useVoiceStore.getState().indicator().pulse).toBe(true);
  });

  it("answers general questions through ai.chat and speaks with a follow-up", async () => {
    const original = useCoreStore.getState().call;
    const calls: Array<{ method: string; params?: Record<string, unknown> }> = [];
    const call = vi.fn(async (method: string, params?: Record<string, unknown>) => {
      calls.push({ method, params });
      if (method === "ai.chat") {
        return {
          schemaVersion: 1,
          status: "ok",
          message: "",
          reply: "A torus is a doughnut-shaped surface.",
        };
      }
      if (method === "voice.speak") return { queued: true, state: "speaking" };
      throw new Error(`unexpected ${method}`);
    });
    useCoreStore.setState({ aiEnabled: true, online: true, aiStatus: "ready", call });
    useVoiceStore.setState({
      active: true,
      tts: true,
      state: "processing",
      settings: { ...DEFAULT_VOICE_SETTINGS, voiceEnabled: true },
    });
    try {
      useVoiceStore.getState().handleEvent(
        event("event:transcript", {
          id: "tr-torus",
          text: "hey jervis what is a torus?",
          final: true,
          source: "voice",
          confidence: 0,
          at: "2026-01-01T00:00:05Z",
        }),
      );
      await vi.waitFor(() => {
        expect(useVoiceStore.getState().state).toBe("speaking");
      });
      expect(useSceneStore.getState().document.objects).toHaveLength(0);
      const entries = useVoiceStore.getState().conversation.entries;
      expect(entries.some((entry) => entry.role === "user" && entry.text === "what is a torus?")).toBe(true);
      expect(
        entries.some(
          (entry) => entry.role === "assistant" && entry.text === "A torus is a doughnut-shaped surface.",
        ),
      ).toBe(true);

      const chatCall = calls.find((entry) => entry.method === "ai.chat");
      expect(chatCall?.params?.text).toBe("what is a torus?");
      expect(chatCall?.params?.history).toBeUndefined();
      const summary = JSON.parse(String(chatCall?.params?.sceneSummary));
      expect(summary).toMatchObject({ objectCount: 0, truncated: false });

      const speakCall = calls.find((entry) => entry.method === "voice.speak");
      expect(speakCall?.params).toMatchObject({
        text: "A torus is a doughnut-shaped surface.",
        followUp: true,
      });
      expect(useVoiceStore.getState().state).toBe("speaking");
    } finally {
      useCoreStore.setState({ aiEnabled: false, online: false, aiStatus: "disabled", call: original });
    }
  });

  it("keeps local grammar first and never calls online AI when it matches", async () => {
    const original = useCoreStore.getState().call;
    const call = vi.fn(async () => {
      throw new Error("online AI must not be called for local commands");
    });
    useCoreStore.setState({ aiEnabled: true, online: true, aiStatus: "ready", call });
    try {
      await useVoiceStore.getState().submit("create a cube");
      expect(useSceneStore.getState().document.objects).toHaveLength(1);
      expect(call).not.toHaveBeenCalled();
      const last = useVoiceStore.getState().conversation.entries.at(-1);
      expect(last).toMatchObject({ role: "assistant", text: "Created Cube." });
    } finally {
      useCoreStore.setState({ aiEnabled: false, online: false, aiStatus: "disabled", call: original });
    }
  });

  it("supervises validated chat commands and sends only the last 12 real turns", async () => {
    const original = useCoreStore.getState().call;
    let chatParams: Record<string, unknown> | undefined;
    const call = vi.fn(async (method: string, params?: Record<string, unknown>) => {
      if (method === "ai.chat") {
        chatParams = params;
        return {
          schemaVersion: 1,
          status: "ok",
          message: "",
          reply: "Added the sphere.",
          commands: {
            schemaVersion: 1,
            source: "text",
            actions: [{ type: "CREATE_OBJECT", objectType: "sphere", name: "Ball" }],
          },
        };
      }
      throw new Error(`unexpected ${method}`);
    });
    useCoreStore.setState({ aiEnabled: true, online: true, aiStatus: "ready", call });

    const entries: ConversationLog["entries"] = [
      { id: "sys-1", role: "system", text: "Listening.", at: "2026-01-01T00:00:00Z" },
      { id: "sys-2", role: "system", text: "Idle.", at: "2026-01-01T00:00:01Z" },
    ];
    for (let index = 0; index < 14; index += 1) {
      entries.push({
        id: `turn-${index}`,
        role: index % 2 === 0 ? "user" : "assistant",
        text: `turn ${index}`,
        at: `2026-01-01T00:00:${String(index + 2).padStart(2, "0")}Z`,
      });
    }
    const conversation: ConversationLog = { entries, nextId: 100 };
    useVoiceStore.setState({ conversation });

    try {
      await useVoiceStore.getState().submit("build a snowman");
      const history = chatParams?.history as Array<{ role: string; text: string }> | undefined;
      expect(history).toHaveLength(12);
      expect(history?.some((message) => message.role === "system")).toBe(false);
      expect(history?.some((message) => message.text === "build a snowman")).toBe(false);
      expect(history?.at(-1)?.text).toBe("turn 13");

      const state = useSceneStore.getState();
      expect(state.document.objects).toHaveLength(1);
      expect(state.document.objects[0]).toMatchObject({ name: "Ball", type: "sphere" });
      expect(state.history[0]).toMatchObject({ source: "ai", label: "build a snowman" });
      expect(useVoiceStore.getState().conversation.entries.at(-1)).toMatchObject({
        role: "assistant",
        text: "Added the sphere.",
      });
    } finally {
      useCoreStore.setState({ aiEnabled: false, online: false, aiStatus: "disabled", call: original });
    }
  });

  it("explains that general chat needs online AI when it is off", async () => {
    const original = useCoreStore.getState().call;
    const call = vi.fn();
    useCoreStore.setState({ aiEnabled: false, online: false, aiStatus: "disabled", call });
    try {
      await useVoiceStore.getState().submit("what is a torus?");
      expect(call).not.toHaveBeenCalled();
      expect(useSceneStore.getState().document.objects).toHaveLength(0);
      expect(useVoiceStore.getState().conversation.entries.at(-1)).toMatchObject({
        role: "assistant",
        text: AI_CHAT_DISABLED_MESSAGE,
      });
    } finally {
      useCoreStore.setState({ call: original });
    }
  });

  it("interrupts speech through voice.interrupt and mirrors the idle state", async () => {
    const original = useCoreStore.getState().call;
    const call = vi.fn(async (method: string) => {
      if (method === "voice.interrupt") {
        return { active: true, state: "idle", reason: "interrupted" };
      }
      throw new Error(`unexpected ${method}`);
    });
    useCoreStore.setState({ call });
    useVoiceStore.setState({ state: "speaking", active: true });
    try {
      await useVoiceStore.getState().interrupt();
      expect(call).toHaveBeenCalledWith("voice.interrupt");
      expect(useVoiceStore.getState().state).toBe("idle");
      expect(useVoiceStore.getState().active).toBe(true);
    } finally {
      useCoreStore.setState({ call: original });
    }
  });
});
