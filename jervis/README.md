# JERVIS

*Just an Extremely Responsive Virtual Intelligent System.*

A local-first desktop creation workspace driven by voice, gestures and typed
commands. This repository implements the v1.1 architecture: a thin Tauri (Rust)
shell, a React/TypeScript frontend, and a Go core sidecar.

> **Phase 1 status.** The foundation is implemented and verified end to end:
> workspace, schema codegen, token-secured IPC between the frontend and the Go
> core, the Tauri/Rust shell, and a runnable acceptance suite. There is no
> scene or geometry yet — that starts in phase 2/3.

---

## Prerequisites

| Tool | Needed for | Notes |
| --- | --- | --- |
| Node.js ≥ 22 and pnpm | frontend, tools | `corepack enable` or `npm i -g pnpm` |
| Go ≥ 1.23 | core service | uses `go -C` and `embed` |
| Rust (stable) + MSVC build tools | Tauri shell | install Rust and “Desktop development with C++”; WebView2 ships with Windows 11 |
| WebView2 | Tauri runtime | preinstalled on current Windows |

The browser dev harness (`pnpm dev`) needs only Node and Go. Rust is required
only for the packaged desktop window.

## Quick start (phase 1 acceptance in the browser)

```powershell
pnpm install
pnpm dev
```

`pnpm dev` builds the Go core, starts it on `127.0.0.1:7900` with a dev token,
parses its ready line, then starts Vite with the endpoint injected. Open
<http://127.0.0.1:1420>, press **Send ping**, and check that the round trip,
latency and echo are shown.

Run the automated acceptance suite:

```powershell
pnpm test:phase1   # real Go core: 401/403 rejection, status event, ping, error codes
pnpm test          # Vitest IPC client tests + Go unit tests
pnpm typecheck     # strict TypeScript
```

## Full desktop app (Tauri)

```powershell
pnpm tauri:dev
```

This builds the sidecar into `apps/desktop/src-tauri/binaries/`, launches Vite,
then the Rust shell. The shell starts `jervis-core`, reads its ready line and
exposes `ipc_endpoint` to the frontend. The global hotkey is **Ctrl + Alt + J**
(deliberately not Ctrl + Space).

The window is a normal window; closing it hides Jervis to the tray instead of
quitting. The tray menu has **Open Jervis** and **Quit**. Autostart is registered
in release builds only, and the `--hidden` argument starts the app in the tray.

The Rust shell supervises the core: it restarts it with backoff if it exits, and
holds a pipe on the core's stdin so a crashed shell can never leave an orphaned
listener on the loopback interface.

### Release build

```powershell
pnpm tauri:build
```

Produces the MSI installer under
`apps/desktop/src-tauri/target/release/bundle/msi/` with `jervis-core` bundled
as a sidecar. Expect the first build to take several minutes while Cargo
compiles the Tauri dependency tree.

The bundle targets are `["msi"]` because Windows Defender currently flags
Tauri's `nsis_tauri_utils.zip` as `Trojan:Win32/Suschil!rfn` (a known false
positive on the NSIS plug-in). Add `"nsis"` to `bundle.targets` on machines
where that download is allowed. WiX and NSIS are cached under
`%LOCALAPPDATA%\tauri\`; if the bundler's download times out, download and
extract the archives there manually.

## Repository layout

```
jervis/
├── apps/desktop/
│   ├── src-tauri/        thin Rust shell: window, tray, hotkey, autostart, sidecar supervisor
│   └── src/              React app, status bar, IPC client, store
├── packages/
│   ├── schemas/          JSON Schemas (source of truth) + generated TS/Zod
│   ├── geometry/         pure TS geometry (phase 3)
│   ├── scene/            scene document + Immer history (phase 2)
│   ├── commands/         grammar, validation, Action Engine (phase 2/4)
│   ├── interaction/      input normalisation + leases (phase 4/6)
│   ├── vision/           MediaPipe wrapper (phase 6)
│   ├── renderer/         Three.js view (phase 3)
│   └── assistant/        assistant state machine (phase 7)
├── core/                 Go sidecar
│   ├── cmd/jervis-core/
│   └── internal/         ipc, schema, logging, ai, voice, storage, secrets, settings
├── models/               bundled/downloaded model files (git-ignored)
├── tools/                codegen, dev harness, sidecar build, acceptance test
└── docs/                 architecture v1.1 + ADRs
```

## Scripts

| Script | What it does |
| --- | --- |
| `pnpm dev` | Core + Vite browser harness |
| `pnpm tauri:dev` | Build sidecar + run the desktop app |
| `pnpm tauri:build` | Build sidecar + release installer (MSI) |
| `pnpm codegen` | Regenerate TS/Zod/Go types and embedded schema copies |
| `pnpm test:phase1` | End-to-end IPC acceptance against the real core |
| `pnpm test` | Vitest + Go tests |
| `pnpm typecheck` | `tsc --noEmit` for the app and schemas |
| `pnpm build:core` | Build `core/bin/jervis-core.exe` |
| `pnpm sidecar` | Build and copy the sidecar where Tauri expects it |

## IPC protocol (phase 1)

- **Transport:** WebSocket on `127.0.0.1`, random port, `/ws`.
- **Auth:** per-launch random token (`?token=` or `Authorization: Bearer`).
- **Origin:** only the Tauri origins (and Vite dev origins with `-dev`).
- **Requests:** `{ "id": string, "method": string, "params"?: object }`.
- **Responses:** `{ "id": string, "result"?: any, "error"?: { code, message, data? } }`.
- **Events:** `{ "event": string, "data"?: any }`; the core sends
  `event:status` right after a connection opens.
- **Methods:** `ping` → `{ pong: true, time: RFC3339, echo? }`.
- **Validation:** JSON Schema in Go, generated Zod in the frontend.
- **Ready line:** the core prints one JSON object on stdout; the Rust
  supervisor consumes it. See `docs/adr/0001-phase-1-ipc.md`.

## Data and privacy

- User data goes to `%LOCALAPPDATA%\Jervis\` when persistence lands (phase 5).
- The core writes structured JSONL logs to `%LOCALAPPDATA%\Jervis\logs\`; the
  `pnpm dev` harness redirects them to `./logs/`. Tokens are never logged.
- Camera frames, hand landmarks and idle microphone audio never leave the
  machine (sections 8 and 13.3 of the architecture).

## Documentation

- [`docs/architecture-v1.1.md`](docs/architecture-v1.1.md) — reference copy of
  the architecture.
- [`docs/adr/0001-phase-1-ipc.md`](docs/adr/0001-phase-1-ipc.md) — why the IPC
  looks the way it does.
- [`docs/verification-phase1.md`](docs/verification-phase1.md) — what was run
  to prove phase 1 works, including the native desktop shell.
- [`docs/adr/template.md`](docs/adr/template.md) — template for future
  decisions.

## Next slice: phase 2

Scene store, command envelope, local grammar for *create / undo / redo*, and
the Immer-based history stack — verified by typing “create a cube”, then
“undo”, then “redo”.
