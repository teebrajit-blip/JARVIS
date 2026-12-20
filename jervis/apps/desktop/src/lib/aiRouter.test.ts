import { describe, expect, it, vi } from "vitest";

import {
  AI_CHAT_DISABLED_MESSAGE,
  AI_CHAT_UNAVAILABLE_MESSAGE,
  AI_INVALID_MESSAGE,
  AI_OFFLINE_NO_MATCH_MESSAGE,
  AI_UNAVAILABLE_MESSAGE,
  requestOnlineChat,
  requestOnlineInterpretation,
} from "./aiRouter";

const validEnvelope = {
  schemaVersion: 1,
  source: "text",
  rawText: "make it glass",
  actions: [{ type: "SET_APPEARANCE", target: "$selected", appearance: { opacity: 0.4 } }],
};

describe("aiRouter", () => {
  it("returns a validated envelope with the AI source enforced", async () => {
    const call = vi.fn(async () => ({
      schemaVersion: 1,
      status: "ok",
      message: "",
      commands: validEnvelope,
    }));
    const result = await requestOnlineInterpretation(call, "make it glass", `{"objects":[]}`);
    expect(call).toHaveBeenCalledWith("ai.interpret", {
      text: "make it glass",
      sceneSummary: `{"objects":[]}`,
    });
    expect(result.status).toBe("ok");
    expect(result.message).toBe("");
    expect(result.commands).toMatchObject({
      source: "ai",
      rawText: "make it glass",
      actions: validEnvelope.actions,
    });
  });

  it("rejects schema-valid JSON carrying an unknown action", async () => {
    const result = await requestOnlineInterpretation(
      async () => ({
        schemaVersion: 1,
        status: "ok",
        message: "",
        commands: {
          schemaVersion: 1,
          source: "ai",
          actions: [{ type: "RUN_CODE", code: "alert(1)" }],
        },
      }),
      "run this",
      `{"objects":[]}`,
    );
    expect(result).toEqual({ status: "invalid", message: AI_INVALID_MESSAGE });
    expect(result.commands).toBeUndefined();
  });

  it("rejects a malformed IPC result payload", async () => {
    const result = await requestOnlineInterpretation(
      async () => ({ schemaVersion: 1, status: "ok" }),
      "hello",
      `{"objects":[]}`,
    );
    expect(result).toEqual({ status: "invalid", message: AI_INVALID_MESSAGE });
  });

  it("accepts an ok status only when commands validate", async () => {
    const missing = await requestOnlineInterpretation(
      async () => ({ schemaVersion: 1, status: "ok", message: "" }),
      "hello",
      `{"objects":[]}`,
    );
    expect(missing).toEqual({ status: "invalid", message: AI_INVALID_MESSAGE });

    const disabled = await requestOnlineInterpretation(
      async () => ({
        schemaVersion: 1,
        status: "disabled",
        message: "Online AI is disabled; using offline commands.",
      }),
      "hello",
      `{"objects":[]}`,
    );
    expect(disabled).toEqual({
      status: "disabled",
      message: "Online AI is disabled; using offline commands.",
    });

    const invalid = await requestOnlineInterpretation(
      async () => ({ schemaVersion: 1, status: "invalid", message: "" }),
      "hello",
      `{"objects":[]}`,
    );
    expect(invalid).toEqual({ status: "invalid", message: AI_INVALID_MESSAGE });

    const unavailable = await requestOnlineInterpretation(
      async () => ({ schemaVersion: 1, status: "unavailable", message: "" }),
      "hello",
      `{"objects":[]}`,
    );
    expect(unavailable).toEqual({ status: "unavailable", message: AI_UNAVAILABLE_MESSAGE });
  });

  it("turns transport errors into the friendly offline message", async () => {
    const result = await requestOnlineInterpretation(
      async () => {
        throw new Error("ECONNREFUSED at hidden stack");
      },
      "hello",
      `{"objects":[]}`,
    );
    expect(result).toEqual({ status: "unavailable", message: AI_UNAVAILABLE_MESSAGE });
    expect(result.message).not.toContain("ECONNREFUSED");
  });

  it("uses short offline-first user-facing copy", () => {
    expect(AI_INVALID_MESSAGE).toBe("I didn't understand that.");
    expect(AI_UNAVAILABLE_MESSAGE).toContain("couldn't reach Gemini");
    expect(AI_OFFLINE_NO_MATCH_MESSAGE).toContain(AI_INVALID_MESSAGE);
  });
});

describe("requestOnlineChat", () => {
  it("returns a plain reply and sends bounded history as data", async () => {
    const call = vi.fn(async () => ({
      schemaVersion: 1,
      status: "ok",
      message: "",
      reply: "  A torus is a doughnut-shaped surface.  ",
    }));
    const history = [
      { role: "user" as const, text: "hello" },
      { role: "assistant" as const, text: "Hi!" },
    ];
    const result = await requestOnlineChat(call, "what is a torus?", `{"objects":[]}`, history);
    expect(call).toHaveBeenCalledWith("ai.chat", {
      text: "what is a torus?",
      sceneSummary: `{"objects":[]}`,
      history,
    });
    expect(result).toEqual({
      status: "ok",
      reply: "A torus is a doughnut-shaped surface.",
      message: "",
    });
  });

  it("validates optional commands and enforces the AI source", async () => {
    const result = await requestOnlineChat(
      async () => ({
        schemaVersion: 1,
        status: "ok",
        message: "",
        reply: "Made it glass.",
        commands: validEnvelope,
      }),
      "make it glass",
      `{"objects":[]}`,
    );
    expect(result.status).toBe("ok");
    expect(result.reply).toBe("Made it glass.");
    expect(result.commands).toMatchObject({ source: "ai", rawText: "make it glass" });
  });

  it("rejects unknown actions, empty replies and malformed payloads", async () => {
    const unknown = await requestOnlineChat(
      async () => ({
        schemaVersion: 1,
        status: "ok",
        message: "",
        reply: "Running code.",
        commands: { schemaVersion: 1, source: "ai", actions: [{ type: "RUN_CODE" }] },
      }),
      "run this",
      `{"objects":[]}`,
    );
    expect(unknown).toEqual({ status: "invalid", message: AI_INVALID_MESSAGE });

    const empty = await requestOnlineChat(
      async () => ({ schemaVersion: 1, status: "ok", message: "", reply: "   " }),
      "hello",
      `{"objects":[]}`,
    );
    expect(empty).toEqual({ status: "invalid", message: AI_INVALID_MESSAGE });

    const malformed = await requestOnlineChat(
      async () => ({ schemaVersion: 1, status: "ok" }),
      "hello",
      `{"objects":[]}`,
    );
    expect(malformed).toEqual({ status: "invalid", message: AI_INVALID_MESSAGE });
  });

  it("keeps short user-facing copy for disabled and unavailable states", async () => {
    const disabled = await requestOnlineChat(
      async () => ({
        schemaVersion: 1,
        status: "disabled",
        message: AI_CHAT_DISABLED_MESSAGE,
      }),
      "hello",
      `{"objects":[]}`,
    );
    expect(disabled).toEqual({ status: "disabled", message: AI_CHAT_DISABLED_MESSAGE });

    const unavailable = await requestOnlineChat(
      async () => ({ schemaVersion: 1, status: "unavailable", message: "" }),
      "hello",
      `{"objects":[]}`,
    );
    expect(unavailable).toEqual({
      status: "unavailable",
      message: AI_CHAT_UNAVAILABLE_MESSAGE,
    });

    const transport = await requestOnlineChat(
      async () => {
        throw new Error("ECONNREFUSED at hidden stack");
      },
      "hello",
      `{"objects":[]}`,
    );
    expect(transport).toEqual({
      status: "unavailable",
      message: AI_CHAT_UNAVAILABLE_MESSAGE,
    });
    expect(transport.message).not.toContain("ECONNREFUSED");
  });
});