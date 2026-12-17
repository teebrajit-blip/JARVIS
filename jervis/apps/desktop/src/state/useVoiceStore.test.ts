import { createConversationLog } from "@jervis/assistant";
import type { ServerEvent } from "@jervis/schemas";
import { beforeEach, describe, expect, it } from "vitest";

import { useSceneStore } from "./useSceneStore";
import {
  DEFAULT_VOICE_SETTINGS,
  resetVoiceStoreForTest,
  useVoiceStore,
} from "./useVoiceStore";

function event(name: string, data: unknown): ServerEvent {
  return { event: name, data } as ServerEvent;
}

function reset() {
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
});
