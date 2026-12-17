import { describe, expect, it, vi } from "vitest";

import {
  AI_INVALID_MESSAGE,
  AI_OFFLINE_NO_MATCH_MESSAGE,
  AI_UNAVAILABLE_MESSAGE,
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
