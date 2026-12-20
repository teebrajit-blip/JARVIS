# Verification — phase 11 general assistant and multi-turn voice

Date: 2026-12-20

This note records what was actually exercised for the phase 11 upgrade. It is
intentionally limited to automated, local evidence.

## Automated checks run

| Check | Command | Result |
| --- | --- | --- |
| Schema/codegen consistency | `pnpm codegen` (then typecheck/tests) | Generated Go and TypeScript types updated from JSON schemas; `pnpm typecheck` passed for all packages and the desktop app. |
| Frontend suite | `pnpm test` | 34 test files, 329 tests passed, including `aiRouter`, scene/voice stores, command/AI router, assistant FSM, persistence, renderer and existing phase suites. |
| Go suite | `go -C core test -buildvcs=false ./...` | Passed: `internal/ai`, `internal/ipc`, `internal/schema`, `internal/voice`, `internal/settings`, `internal/storage`, `internal/logging`, `internal/secrets`. |

## What the tests cover

- **`ai.chat` contract and provider path (`internal/ai`, `internal/ipc`):**
  disabled-before-provider short circuit, enabled reply-only result, bounded
  history (13 entries rejected, system role rejected), malformed/empty output
  rejected with the short invalid message, audit rows written without raw stack
  traces, provider fallback for interpreters without `Chat`, and chat prompt /
  response schema shape (`reply` required, optional `commands`, embedded command
  schema).
- **Frontend routing and validation (`aiRouter.test.ts`, `useSceneStore.test.ts`,
  `useVoiceStore.test.ts`):** `requestOnlineChat` returns validated reply and
  optional commands, rejects unknown actions/empty/malformed payloads, maps
  disabled/unavailable/transport errors to short copy; scene store applies only
  validated envelopes and keeps local grammar from touching the core; voice store
  routes general questions to `ai.chat`, supervises commands, sends only the last
  12 real turns (no system lines), stays local-first for matching commands,
  reports online AI off, and mirrors interrupt via `voice.interrupt`.
- **Voice follow-up and interrupt (`internal/voice`, `internal/ipc`):** speaking
  with follow-up enters `listening` without a wake word and returns to `idle` on
  the timeout; interrupt stops speech and pending timeouts while keeping the
  pipeline active; IPC validates follow-up timeout bounds and returns
  `VoiceInterruptResult`.
- **Shared UI state:** `AssistantChat` mounted in the main window, overlay
  conversation mirroring via `assistant:conversation` / request events, **New
  chat**, suggestions and **Stop** controls; settings copy updated to explain
  bounded history and the scene summary.

## Documented limits (not verified here)

- **Live Gemini:** no real API key was provided to this environment, so live
  Gemini connectivity, quota and model quality were not exercised. The mock
  provider exercises the real HTTP request/validation/audit path and the IPC
  contract only. A live check requires the key stored via `jervis-cred.exe set`,
  `JERVIS_GEMINI_MODEL`, network access and enabling **Online AI assistant
  (Gemini)**.
- **Clean-machine MSI installation:** not re-run.
- **Physical microphone/voice timing:** acoustic wake-word reliability, follow-up
  capture timing and hand-to-screen latency remain hardware measurements outside
  the automated suite. In particular the earlier phase 10 hardware caveats
  (startup/warm-command/idle CPU and camera startup) are unchanged.
- **Manual overlay/Tauri window verification:** the shared-state logic is
  unit-tested in the frontend; a physical two-window run with a live wake
  utterance was not performed here.
