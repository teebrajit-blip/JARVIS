# ADR 0011 — Phase 11 general assistant and multi-turn voice chat

- **Status:** accepted
- **Date:** 2026-12-20
- **Phase:** 11 (general AI assistant, shared chat and multi-turn voice)
- **Related invariants:** 1 (AI never mutates the scene), 3 (every change is a
  command and undoable), 5 (validate at every trust boundary), 6
  (offline-first, local-by-default), 8 (only message text, bounded history and
  a bounded scene summary leave the machine), 9 (keys live in Windows
  Credential Manager)

## Context

Phases 8 and 10 shipped an opt-in Gemini fallback that turned one unmatched
command into one validated `CommandEnvelope` through `ai.interpret`. That is
enough for command paraphrasing but not for a general assistant: users should be
able to ask questions and get spoken/visible answers, keep a short conversation
across turns, control the scene with validated commands when appropriate, and
continue a voice conversation without repeating the wake phrase.

The constraints do not change:

- The deterministic local grammar runs first, synchronously and offline.
- Online AI stays opt-in and off by default; the core enforces the setting again
  so a direct loopback client cannot bypass it.
- The Gemini API key lives only in Windows Credential Manager and is sent only in
  the `x-goog-api-key` header, never in prompts, files, the database or logs.
- Gemini output is untrusted until Go validates the structured response and the
  frontend re-validates the IPC result and command envelopes with Zod. AI never
  mutates the scene; only the Action Engine does, and unsupported actions such as
  `RUN_CODE` remain rejected.
- Scene data sent to the provider is the existing summary under 2 KB; vertices,
  indices, transforms and appearance never leave the machine.

Where the architecture left choices: how to represent a chat turn alongside
optional commands, how to bound and share conversation state between the main
window and the overlay, and how to model follow-up listening and interruption in
the core voice FSM.

## Decision

1. **Add an explicit `ai.chat` IPC contract.** `packages/schemas/json/ai-chat.schema.json`
   defines `AiChatParams` (`text` 1–2000 chars, `sceneSummary` ≤ 2048 bytes,
   optional `history` of at most 12 `{role, text}` entries with `role` limited to
   `user` or `assistant` and `text` 1–2000 chars) and `AiChatResult`
   (`status: ok | disabled | unavailable | invalid`, optional `reply`, optional
   `commands`, short user-facing `message`). Generated Go and TypeScript types
   come from the same source via `pnpm codegen`. `schema.ValidateAIChatParams`
   validates raw IPC params; `ai.Service.Chat` validates them again.

2. **Extend the Gemini provider with structured chat output.** `ai.ChatInterpreter`
   is an optional provider capability; interpreters that only implement
   `Interpret` are adapted to a reply-less command result. Gemini's
   `responseJsonSchema` requires a plain-text `reply` and allows optional
   `commands`; the chat system prompt is a general-assistant prompt that also
   embeds the registry, command JSON Schema and safety rules. The user message
   and bounded history travel separately as a JSON data turn
   (`{"message": ..., "conversation": ...}`), never interpolated into
   instructions. The core trims/normalizes `reply` and optional commands, reuses
   the strict command validator and normalizer (`source: "ai"`,
   `rawText` from the user phrase), rejects empty or malformed output, and runs
   the same timeout, one transient retry, circuit breaker and local SQLite audit
   as `ai.interpret`.

3. **Keep local-first routing in the frontend.** `requestOnlineChat` in
   `apps/desktop/src/lib/aiRouter.ts` Zod-validates `AiChatResult`, re-validates
   optional commands against `CommandEnvelopeSchema`, enforces `source: "ai"`,
   and maps failures to short user-facing copy without leaking provider errors.
   `useSceneStore.tryLocalCommand` runs deterministic local grammar first and
   never calls the network on a match. A local explanation/equation request that
   cannot run (for example `what is a torus?` on an empty scene) is treated as an
   unmatched general question so the router can ask online chat when enabled, or
   explain that online AI is off; deterministic `run()` behaviour remains
   available and unchanged. The main-window CommandBar uses local grammar first
   and only then forwards unmatched text to the assistant.

4. **Share one conversation between windows.** `useVoiceStore` owns the existing
   bounded conversation log (max 50 entries). The main window is the controller:
   it appends user/assistant/system entries and mirrors them to the overlay with
   `assistant:conversation` Tauri events; the overlay requests the current log on
   attach and forwards typed submissions with `assistant:command`. The overlay
   never applies commands itself. `AssistantChat` in the main window and
   `AssistantOverlay` both expose conversation history, suggestions, **New chat**
   and **Stop**; the overlay mirrors the assistant state. Outgoing history is
   derived from the last 12 user/assistant turns only — system status/event lines
   are never sent. The Assistant settings toggle is labelled **Online AI
   assistant (Gemini)** and keeps the existing off-by-default, key/model/audit
   behaviour.

5. **Model multi-turn voice in the core FSM.** `voice.speak` accepts optional
   `followUp: true` and `followUpTimeoutMs` (default 10 s, accepted range up to
   30 s in IPC validation and capped in the core). After speech finishes (or
   immediately when TTS is unavailable), `SpeakWithOptions` enters `listening`
   without requiring the wake phrase when the pipeline is active, and schedules
   a sequence-guarded timeout that returns to `idle`. A newer speech request,
   interrupt, stop or wake cancels/ignores stale timeouts. `voice.interrupt`
   stops speech and listening, returns the assistant to `idle`, resets push-to-talk
   mode to wake, and keeps the microphone pipeline active. Frontend voice
   replies pass `followUp` only for active voice input, so typed chat does not
   unexpectedly open the microphone. A follow-up transcript routes through the
   same deterministic local grammar/AI chat path as the first turn.

## Consequences

- General questions can be answered in the main panel or overlay and spoken in
  voice; scene-changing answers still pass through two schema validation layers
  and the single Action Engine, preserving undo/redo and history invariants.
- Multi-turn voice works without repeating the wake word, with a bounded window
  and an explicit **Stop**/interrupt path that leaves the wake pipeline armed.
- Conversation text and up to 12 recent turns are now included in what the user
  opted into sending to Gemini. The settings copy, README and privacy notes state
  this explicitly; transcripts remain opt-in for debug logs and keys never enter
  logs/audit/prompts.
- `ai.interpret` remains for the command-only router and backward compatibility;
  adding a future local model only needs `Interpreter`/`ChatInterpreter`, not
  IPC or Action Engine changes.
- Live Gemini behaviour, quota/model quality, clean-machine MSI installation and
  physical acoustic wake/follow-up latency are not proven by the automated
  suites. Those suites run the real Go core against a deterministic mock
  provider; verifying live Gemini requires a stored key, `JERVIS_GEMINI_MODEL`,
  network access and the enabled toggle.

## Alternatives considered

| Alternative | Why not (now) |
| --- | --- |
| Reuse `ai.interpret` for replies by adding a `reply` field only | Blurs command-only routing with general conversation and makes it easy to send scene history to the wrong path; a separate `ai.chat` contract keeps validation and fallback copy explicit. |
| Let the frontend call Gemini directly for chat | Puts the API key in the webview, bypasses core validation/audit/circuit breaker and makes the provider harder to replace. |
| Let Gemini return free-form prose and parse commands from it | Fragile and weakens the trust boundary; structured `responseJsonSchema` with required `reply` plus optional schema-validated `commands` keeps control data typed. |
| Send the whole conversation forever | Increases leakage/cost and exceeds model context; last 12 turns bounded per line matches the existing summary philosophy. |
| Run AI before local grammar or on every utterance | Breaks offline-first behaviour, adds latency to deterministic commands and sends unnecessary text; local results must still win. |
| Open the microphone after every typed chat reply | Not requested and surprising in text use; follow-up listening is tied to active voice input. |
| Stop the whole voice pipeline on interrupt | Makes the next wake phrase require restarting the mic; interrupt stops current speech/listening while keeping wake armed. |
| Have the overlay execute commands independently | Two windows mutating/validating the scene creates races and duplicates authority; the main window remains controller and overlay mirrors. |
