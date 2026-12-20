// Frontend half of the online assistant contract. The core has already
// validated Gemini's output against the command JSON Schema; the frontend
// validates the IPC result and every command envelope again with Zod before
// the Action Engine is allowed to apply anything.
import {
  AiChatResultSchema,
  AiInterpretResultSchema,
  CommandEnvelopeSchema,
  type AiChatMessage,
  type CommandEnvelope,
} from "@jervis/schemas";

export const AI_INVALID_MESSAGE = "I didn't understand that.";
export const AI_UNAVAILABLE_MESSAGE = "I couldn't reach Gemini, using offline commands.";
export const AI_CHAT_DISABLED_MESSAGE = "Online AI is off, so I can only run local commands.";
export const AI_CHAT_UNAVAILABLE_MESSAGE = "I couldn't reach Gemini right now.";
export const AI_OFFLINE_NO_MATCH_MESSAGE =
  "I didn't understand that. Try “create a cube” or “show equations for a cube”.";

export type AiStatus = "ok" | "disabled" | "unavailable" | "invalid";

export interface OnlineInterpretation {
  status: AiStatus;
  commands?: CommandEnvelope;
  message: string;
}

export interface OnlineChat {
  status: AiStatus;
  reply?: string;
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

/**
 * Ask the core assistant for a plain-text reply, optional validated commands,
 * or both. Recent history is bounded by the schema and is only sent while the
 * user has enabled online AI. Invalid output never reaches the Action Engine.
 */
export async function requestOnlineChat(
  call: CoreCall,
  text: string,
  sceneSummary: string,
  history: AiChatMessage[] = [],
): Promise<OnlineChat> {
  let raw: unknown;
  try {
    raw = await call("ai.chat", {
      text,
      sceneSummary,
      ...(history.length > 0 ? { history } : {}),
    });
  } catch {
    return { status: "unavailable", message: AI_CHAT_UNAVAILABLE_MESSAGE };
  }

  const parsed = AiChatResultSchema.safeParse(raw);
  if (!parsed.success) {
    return { status: "invalid", message: AI_INVALID_MESSAGE };
  }
  if (parsed.data.status !== "ok") {
    const fallback =
      parsed.data.status === "invalid"
        ? AI_INVALID_MESSAGE
        : parsed.data.status === "disabled"
          ? AI_CHAT_DISABLED_MESSAGE
          : AI_CHAT_UNAVAILABLE_MESSAGE;
    const message = parsed.data.message.trim() || fallback;
    return { status: parsed.data.status, message };
  }

  const reply = parsed.data.reply?.trim() ?? "";
  let commands: CommandEnvelope | undefined;
  if (parsed.data.commands) {
    const envelope = CommandEnvelopeSchema.safeParse(parsed.data.commands);
    if (!envelope.success) {
      return { status: "invalid", message: AI_INVALID_MESSAGE };
    }
    commands = { ...envelope.data, source: "ai" };
  }
  if (!reply && !commands) {
    return { status: "invalid", message: AI_INVALID_MESSAGE };
  }
  return {
    status: "ok",
    ...(reply ? { reply } : {}),
    ...(commands ? { commands } : {}),
    message: "",
  };
}
