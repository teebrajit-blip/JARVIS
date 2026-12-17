# Phase 8 verification record

- **Date:** 2026-12-17
- **Phase:** 8 (online AI fallback, validated AI commands, math explanations)
- **Verdict:** passed with documented external-service limits. The real Go core,
  Windows Credential Manager path, IPC protocol, retry/circuit breaker and local
  audit were driven end to end against a deterministic mock Gemini HTTP server.
  Complex phrasing produced a validated `CommandEnvelope`; invalid model output
  became "I didn't understand that." without exposing raw output, and failures
  degraded automatically to the offline status while local features kept
  working. A live Gemini key, live network quota and model quality were not
  exercised, and no physical microphone or speaker was used.

## Environment

| Component | Version |
| --- | --- |
| Windows | 11 (x64) |
| Node.js | 26.13.1 |
| pnpm | 12.29.0 |
| Go | 1.27.4 windows/amd64 |
| Rust | 1.100.1, stable-x86_64-pc-windows-msvc |
| Tauri | 2.13.0 |
| Zod | 4.6.7 (generated validators) |
| KaTeX | 0.19.1 |
| Vitest | 3.2.7 |
| Vite | 6.4.6 |

## 1. Roadmap acceptance

`pnpm test:phase8` runs the phase 8 Vitest suites and the relevant Go packages:

| Suite | Checks |
| --- | --- |
| `packages/commands/src/grammar.test.ts` | Local math phrases such as "explain the cube", "show equations for a sphere", "what is a pentagon" and "tell me about it" still parse offline. |
| `packages/commands/src/engine.test.ts` | `EXPLAIN_OBJECT` and `SHOW_EQUATIONS` resolve one target, return registry text and LaTeX, and never mutate the document or history. |
| `apps/desktop/src/lib/aiRouter.test.ts` | Frontend validation of `ai.interpret` results and envelopes; short offline/invalid messages; no stack traces or provider output exposed. |
| `apps/desktop/src/lib/sceneSummary.test.ts` | Scene summary stays within 2048 UTF-8 bytes, omits vertex arrays, rounds parameters and trims selection only as a last resort. |
| `apps/desktop/src/lib/math.test.ts` | KaTeX rendering uses `trust: false` and `throwOnError: false`; malformed LaTeX degrades safely. |
| `apps/desktop/src/state/useSceneStore.test.ts` | Local grammar runs first and offline; unmatched text reaches AI only when enabled; invalid/unavailable AI falls back; read-only explanatory commands do not pollute history. |
| `apps/desktop/src/state/useCoreStore.test.ts` | `settings.get/set`, status mirroring and `onlineAI` / `aiStatus` handling, including older-core defaults. |
| `apps/desktop/src/state/useVoiceStore.test.ts` | Voice math explanations return a spoken summary without mutating the scene. |
| `core/internal/ai` | Prompt contents, Gemini request shape, schema validation, timeout, one retry with backoff and circuit breaker. |
| `core/internal/ipc` | `ai.interpret`, `ai.log`, settings opt-in and status broadcasts. |
| `core/internal/schema` | Command/AI schema validation, including rejection of unsupported actions. |
| `core/internal/settings` | `onlineAI` defaults off, validates and persists. |
| `core/internal/secrets` | Windows Credential Manager round-trip without exposing secrets. |
| `core/internal/storage` | SQLite `ai_audit` rows and bounded newest-first log queries. |

The full suite and typecheck are green:

```
pnpm test       Test Files 23 passed, Tests 210 passed; all Go packages ok
pnpm typecheck  exit 0 (all workspace packages and the desktop app)
pnpm build      frontend production build succeeded with KaTeX assets
```

## 2. Real-core acceptance against mock Gemini

`pnpm test:phase8:acceptance` builds `core/bin/jervis-core.exe` and
`core/bin/jervis-cred.exe`, stores an isolated test key in Windows Credential
Manager through stdin, starts the real core with `-dev` and a mock Gemini
endpoint on loopback, then connects over the real WebSocket IPC. It asserts 13
checks:

| Check | Evidence |
| --- | --- |
| Credential round-trip | `jervis-cred set <test-target>` reads the key from stdin, prints `stored`; `status` prints `present`; neither prints the key. |
| Default-off | Initial status has `online = false`, `aiEnabled` omitted/false and `aiStatus = "disabled"`. `ai.interpret` returns `disabled` without any provider request. |
| Opt-in | `settings.set { onlineAI: true }` persists and broadcasts `online = true`, `aiEnabled = true`, `aiStatus = "ready"`. |
| Structured request | For complex phrasing the mock server receives `POST /v1beta/models/<model>:generateContent` with `x-goog-api-key` matching the stored key; the key is absent from URL and body; model and temperature match configured flags; `responseMimeType` is `application/json` with `responseJsonSchema` and the expected command action definitions. |
| Prompt contract | System instruction includes `OBJECT REGISTRY:`, `COMMAND JSON SCHEMA:`, "Never output code", `CLARIFY` and the bounded scene summary; the user command is absent from the system instruction and arrives as `{"commandText":"..."}` JSON data in the user turn. |
| Validated result | Model output with `CREATE_OBJECT` + `SHOW_EQUATIONS` returns `status = "ok"`, normalized `source = "ai"` and `rawText` equal to the user phrase; actions are schema-validated before returning and the AI path never mutates the scene. |
| Retry with backoff | A transient `503` is retried once; the second attempt succeeds and elapsed time reflects the backoff. |
| Invalid output | A model response containing `RUN_CODE` returns `status = "invalid"` and message "I didn't understand that."; raw output and action type are absent from the result. |
| Circuit breaker | After three consecutive failed calls the breaker opens, status broadcasts `online = false`, `aiEnabled = true`, `aiStatus = "offline"`; the next call returns `unavailable` with "I couldn't reach Gemini, using offline commands." and makes no provider request. |
| Local audit | `ai.log` returns newest-first rows for calls that reached the provider, including command text, bounded scene summary (≤ 2048 UTF-8 bytes), status, raw rejected output and short message; no key is present. `ai.log` rejects an out-of-range limit. |
| No secret persistence | JSONL logs, process output and every file under the temporary data directory are scanned for the test key and launch token; none contain either. |
| Restart without credential | The persisted opt-in survives restart; with a missing credential the core starts normally, reports `online = false`, `aiStatus = "offline"`, returns `unavailable` without contacting the provider, and logs the offline reason without the key. |
| Cleanup | `jervis-cred delete <test-target>` prints `deleted` without the key; a follow-up `status` prints `missing`. The test target is also removed in a `finally` path if an assertion fails. |

Observed result:

```
Phase 8 acceptance passed (13 checks).
```

## 3. Offline and robustness behaviour

- **Grammar first.** Local commands remain synchronous in `runCommand()` and
  never wait on the network. Only an unmatched phrase with online AI enabled
  calls `ai.interpret`.
- **Graceful fallback.** Missing credential, missing model, unreachable
  endpoint, provider error, invalid JSON or schema violation all return a short
  message and leave the scene untouched until the local grammar matches
  something else.
- **No raw exposure.** Rejected raw model output is stored only in the local
  SQLite audit log; results and errors never return stack traces or `RUN_CODE`
  payloads.
- **Math offline.** Built-in explanations and equations come from
  `packages/geometry/src/registry.json` and render with KaTeX using
  `trust: false`, so model-supplied LaTeX cannot create links or raw HTML.
- **Status.** The top bar and Assistant settings map `disabled` to Off and
  `ready`/`offline` to Online/Offline for the effective availability; the
  breaker and opt-in state are reflected after every attempt and setting change.

## 4. Packaged and live-service limits

- `pnpm tauri:build` was not repeated for phase 8; the phase 7 packaged build
  and sidecar flow are unchanged, and the new core binary is built and exercised
  directly by the acceptance script. The new `ai.log`/`ai.interpret` methods and
  settings are covered by real-core WebSocket IPC tests.
- The acceptance server is a loopback mock implementing the Gemini
  `generateContent` contract. It verifies request authentication shape,
  structured-output fields, validation, resilience and key handling, but not
  live Google availability, quota, latency or model output quality. A live check
  requires a real Gemini key in Windows Credential Manager and network access,
  intentionally outside automated verification.
- Physical microphone/speaker and live Vosk audio were not part of phase 8;
  phase 7's hardware limits still apply.

## 5. Invariants exercised

- **AI never mutates the scene.** The model returns only a `CommandEnvelope`;
  both the core and frontend validate it, and only the Action Engine applies it
  as an undoable history entry.
- **Validate at every boundary.** Gemini structured output is checked by Go
  JSON Schema and again by Zod in the frontend; unsupported actions are rejected
  on both sides.
- **Local first, opt-in network.** Online AI is off by default, enforced in the
  core, and only command text plus a ≤ 2 KB scene summary leave the machine.
- **Secret hygiene.** API keys live only in Windows Credential Manager and
  travel only in headers; logs, SQLite, audit rows and process output are
  scanned by the acceptance script.
- **Offline fallback.** Local grammar, voice, math explanations, equations and
  KaTeX rendering work with no network, key or AI module.
