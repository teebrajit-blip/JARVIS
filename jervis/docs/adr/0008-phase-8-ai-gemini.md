# ADR 0008 — Phase 8 Gemini fallback and offline math explanations

- **Status:** accepted; extended by ADR 0011
- **Date:** 2026-12-17
- **Phase:** 8 (online AI fallback, validated AI commands, math explanations)
- **Related invariants:** 1 (AI never mutates the scene), 3 (every change is a
  command and undoable), 5 (validate at every trust boundary), 6
  (offline-first, local-by-default), 8 (only command text and a bounded summary
  leave the machine), 9 (keys live in Windows Credential Manager)

## Context

Phase 8's roadmap gate is: "Complex phrasing turns into valid commands;
graceful offline fallback." The architecture (sections 11, 13, 17 and 18)
requires that the local grammar run first and offline; that unmatched text go
to the Go core's `ai.interpret` only while online AI is enabled; that Gemini use
structured JSON output with the command schema and be validated again in Go and
in the frontend; that the AI never mutate the scene directly; that the prompt
contain the registry, command schema, rules and a scene summary of at most
about 2 KB without vertex arrays; that the provider interface be replaceable;
that timeout, one retry with backoff and a circuit breaker degrade to an
automatic offline status; that API keys live only in Windows Credential Manager
and never in files, the database or logs; that only command text and the
summary be sent, with a local log of what was sent; and that explanations and
equations return text plus LaTeX rendered with KaTeX, with built-in objects
working offline.

Choices left open by the architecture:

- where the online-AI setting is enforced and how effective availability is
  reported to the top bar;
- how large scene summaries stay bounded and which fields they contain;
- how the shared registry and command schema reach both the Go prompt and the
  TypeScript frontend without drifting;
- how Gemini's JSON output is requested, validated and normalized into the same
  `CommandEnvelope` the local grammar produces;
- how retries, timeouts and circuit breaking are configured and tested without a
  live Gemini key;
- how read-only math actions are represented without touching history.

## Decision

1. **Local grammar always wins; online AI is an explicit opt-in.** The
   frontend keeps `useSceneStore.run()` synchronous and local-only. Typed,
   voice and overlay commands use the async `runCommand()`: it parses locally
   first and only calls `ai.interpret` when there is no local match, the
   `onlineAI` setting is on, and the core reports AI ready/configured. The
   setting defaults to `false`, persists in the existing settings table and is
   enforced again inside the core handler, so even a direct loopback client
   cannot call Gemini while it is off. Every non-`ok` result degrades to a
   short offline message with no stack trace. Invalid AI output says
   "I didn't understand that."; unreachable Gemini says "I couldn't reach
   Gemini, using offline commands."

2. **The Go core owns the provider and the trust boundary.** `core/internal/ai`
   defines `Interpreter { Interpret(ctx, text, sceneSummary) -> Commands }`.
   `Gemini` is the first implementation; model name, temperature and endpoint
   come from core flags/environment (`-gemini-model`/`JERVIS_GEMINI_MODEL`,
   `-gemini-temperature`/`JERVIS_GEMINI_TEMPERATURE`,
   `-gemini-endpoint`/`JERVIS_GEMINI_ENDPOINT`), never from hardcoded
   constants. Gemini is called in JSON response-schema mode
   (`responseMimeType: "application/json"` with `responseJsonSchema` set to the
   bundled command JSON Schema). The Go schema validator then validates the
   returned `CommandEnvelope`, and normalization forces `source: "ai"` and
   `rawText` to the user's command. The normalized envelope is validated once
   more before it leaves the core. The frontend re-validates both the
   `ai.interpret` result and the envelope with Zod before the Action Engine is
   allowed to apply it. The AI never receives a scene store and never mutates
   the scene; only the Action Engine can.

3. **The prompt is built from the shared registry and schema.** The object
   registry moved to `packages/geometry/src/registry.json` so TypeScript imports
   it directly and `pnpm codegen` copies it to
   `core/internal/ai/registry.generated.json` for Go's `embed`. The system prompt
   contains the registry (types, labels, synonyms, parameter ranges, defaults,
   keywords and built-in equation labels), the pretty-printed command schema,
   and the rules (return only JSON, never output code, use only registry
   vocabulary and ranges, use `CLARIFY` when unsure, use `EXPLAIN_OBJECT` and
   `SHOW_EQUATIONS` for math). User command text is never interpolated into the
   system prompt: it is sent as data in the user turn as
   `{"commandText":"..."}`. The scene summary is appended to the system prompt as
   data.

4. **Scene summaries are bounded by construction.** `buildSceneSummary` emits at
   most 2048 UTF-8 bytes of JSON containing mode, selected object names, object
   count, a truncation flag and per-object name, type, up to 12 rounded key
   parameters and whether it is a baked mesh. Long names/types/keys are clipped
   by code point, later objects are omitted first, and selection entries are
   trimmed only as a last resort so at least one object can fit. Vertex arrays,
   indices, topology, transforms and appearance never enter the summary.

5. **Resilience is measurable and visible.** `ai.Service` wraps any interpreter
   with an 8-second per-attempt timeout, one retry for transient failures
   (network errors, 429/5xx, timeouts) after a 250 ms backoff, and a circuit
   breaker that opens after 3 consecutive failed calls for 30 seconds. During
   the open circuit the provider is skipped and the result is `unavailable`.
   The core status payload carries `aiEnabled` and `aiStatus`
   (`disabled | ready | offline`), with `online` meaning "effectively available
   right now (enabled, configured and circuit closed)". Status is broadcast
   after every `ai.interpret` attempt and settings change; the top bar and
   assistant settings panel map it to Online/Offline/Off, and the existing
   frontend fallback treats older status payloads without AI fields as
   disabled.

6. **Keys live in Windows Credential Manager and never in logs.** `internal/ai`
   receives only an API key loaded at startup by `internal/secrets`, which uses
   `CredReadW`/`CredWriteW`/`CredDeleteW` for a generic credential (default
   target `JERVIS:gemini`). `cmd/jervis-cred` sets, deletes or checks the
   credential using a secret read from stdin, never from argv, and never prints
   the secret. The Gemini request sends the key only in the `x-goog-api-key`
   header, never in the URL or body. Errors and logs omit the key; missing
   credentials, models or invalid temperature leave the provider nil and online
   AI offline while every local feature keeps working.

7. **Local audit is explicit and bounded to user data.** Every call that reaches
   the provider writes one row to SQLite `ai_audit` (migration added to the
   existing database): command text, scene summary, status, raw provider output
   and the short user message. Rows never contain API keys. `ai.log` returns
   the newest rows (limit 1–50, default 20) and the assistant settings panel
   shows exactly what was sent and any raw rejected output, newest first. Raw
   invalid output is returned only to the local audit — never to the user-facing
   result or IPC error message. Calls skipped while disabled or while the
   circuit is open are not logged because nothing was sent.

8. **Math explanations are read-only and offline-first.** The command schema
   adds `EXPLAIN_OBJECT` and `SHOW_EQUATIONS` with a target, optional `text` and
   optional LaTeX array (plus `CLARIFY` already used for ambiguity). The Action
   Engine resolves exactly one target, uses AI-supplied text/LaTeX when present
   and otherwise fills text and equations from the registry, returns an
   `Explanation` in the command outcome, and does not commit history or mutate
   the document. The local grammar recognises phrases such as "explain the
   cube", "show equations for a sphere" and "formulas" offline. The frontend
   renders the current explanation with KaTeX 0.19.1 using `trust: false`,
   `throwOnError: false` and HTML output, so LaTeX cannot emit links or raw HTML
   and malformed input degrades instead of throwing. The `MathExplanation`
   panel sits above the viewport and is echoed in the command log; voice replies
   summarise equation labels.

9. **Verification uses a real core and a mock Gemini server.** Go unit tests
   cover the AI service, retry/breaker with an injected clock, prompt contents,
   Gemini request shape and schema failure paths, credential store round-trips,
   audit storage and IPC opt-in/status transitions. Vitest covers grammar math
   phrases, Action Engine explanations, AI routing/fallback, bounded scene
   summaries, KaTeX rendering and core/voice/settings status handling.
   `tools/verify-phase8.mjs` builds the real core and `jervis-cred`, stores an
   isolated test key in Windows Credential Manager through stdin, starts the
   core against a local mock Gemini HTTP server and drives the live WebSocket
   IPC through default-off, opt-in, success, retry, invalid output, circuit
   breaking, audit checks, restart-without-key persistence and credential
   deletion. It scans logs, process output and the SQLite data directory for the
   key. No live Gemini API call or real key is needed.

## Consequences

- Users get complex-phrasing fallback and KaTeX explanations only when they opt
  in and configure a key; without either, local commands and built-in equations
  still work fully offline, and the UI states which mode is active.
- Gemini output remains untrusted text until it passes Go and Zod schema
  validation; unsupported actions such as `RUN_CODE` are rejected on both sides.
- The registry is now a single JSON source of truth; adding a shape updates the
  TS grammar/panel, the Go prompt and the embedded schema together. Forgetting
  `pnpm codegen` would leave the Go registry copy stale, so the generated copy
  is committed.
- The provider interface is isolated in Go; a future local model (for example
  llama.cpp) can implement `Interpreter` without changing IPC, schemas or the
  Action Engine.
- Online behaviour is subject to Gemini API availability, quota and policy
  changes. The circuit breaker and offline status keep the rest of the app
  usable when the provider fails.
- The acceptance suite verifies request shape and graceful fallback against a
  deterministic mock; it does not prove live Gemini model quality or current API
  quota. A live check requires a real key in Credential Manager and network
  access, both intentionally outside CI.
- Credential storage is Windows-specific (`wincred`); other platforms return a
  missing-credential error and leave online AI offline.

## Alternatives considered

| Alternative | Why not (now) |
| --- | --- |
| Call Gemini directly from the frontend | Puts the API key in the webview, bypasses the core's validation/audit boundary and makes the provider harder to replace; the architecture assigns AI integration to the Go core. |
| Parse free-form model prose in the frontend | Requires permissive, fragile parsing and weakens the trust boundary; Gemini's `responseJsonSchema` plus Go and Zod validation keeps the envelope typed. |
| Hardcode model name or temperature in the request | The architecture requires configuration-driven model and temperature so quotas/provider changes do not require code changes. |
| Put the user command inside the system prompt | Blurs data and instructions and invites prompt injection; the user turn carries `{"commandText": ...}` as data. |
| Send the whole scene document or mesh vertices | Violates the 2 KB summary rule and leaks geometry; names, types, key params, selection and mode are enough for the Action Engine's targets. |
| Retry every failure indefinitely | Hides outages and cost spikes; one retry for transient errors plus a breaker gives graceful degradation. |
| Store the API key in SQLite or a local config file | Violates the privacy invariant; Windows Credential Manager is the required store. |
| Render LaTeX with `trust: true` or unsanitized HTML | Model-supplied LaTeX could inject links/HTML; `trust: false` with KaTeX's default escaping keeps output inert. |
| Make math explanations scene edits | Explanations are read-only and must not pollute undo history; returning an `Explanation` in the outcome keeps history clean. |
| Require a live Gemini key for acceptance | CI and offline verification cannot depend on external quota/network; the mock server exercises the real HTTP request and credential path deterministically. |
