// Frontend half of the online command fallback contract. The core has already
// validated Gemini's output against the command JSON Schema; the frontend
// validates the IPC result and the command envelope again with Zod before the
// Action Engine is allowed to apply anything.
import {
  AiInterpretResultSchema,
  CommandEnvelopeSchema,
  type CommandEnvelope,
} from "@jervis/schemas";

export const AI_INVALID_MESSAGE = "I didn't understand that.";
export const AI_UNAVAILABLE_MESSAGE = "I couldn't reach Gemini, using offline commands.";
export const AI_OFFLINE_NO_MATCH_MESSAGE =
  "I didn't understand that. Try “create a cube” or “show equations for a cube”.";

export interface OnlineInterpretation {
  status: "ok" | "disabled" | "unavailable" | "invalid";
  commands?: CommandEnvelope;
  message: string;
}

type CoreCall = (method: string, params?: Record<string, unknown>) => Promise<unknown>;

/**
 * Ask the core to interpret unmatched text online and re-validate the result.
 * Transport failures and invalid payloads become short user-facing messages;
 * raw provider output stays in the core's local audit log.
 */
export async function requestOnlineInterpretation(
  call: CoreCall,
  text: string,
  sceneSummary: string,
): Promise<OnlineInterpretation> {
  let raw: unknown;
  try {
    raw = await call("ai.interpret", { text, sceneSummary });
  } catch {
    return { status: "unavailable", message: AI_UNAVAILABLE_MESSAGE };
  }

  const parsed = AiInterpretResultSchema.safeParse(raw);
  if (!parsed.success) {
    return { status: "invalid", message: AI_INVALID_MESSAGE };
  }
  if (parsed.data.status !== "ok") {
    const fallback =
      parsed.data.status === "invalid" ? AI_INVALID_MESSAGE : AI_UNAVAILABLE_MESSAGE;
    const message = parsed.data.message.trim() || fallback;
    return { status: parsed.data.status, message };
  }
  if (!parsed.data.commands) {
    return { status: "invalid", message: AI_INVALID_MESSAGE };
  }
  const envelope = CommandEnvelopeSchema.safeParse(parsed.data.commands);
  if (!envelope.success) {
    return { status: "invalid", message: AI_INVALID_MESSAGE };
  }
  return {
    status: "ok",
    commands: { ...envelope.data, source: "ai" },
    message: "",
  };
}
