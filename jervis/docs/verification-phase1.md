# Phase 1 verification record

- **Date:** 2026-12-12
- **Phase:** 1 (foundation)
- **Verdict:** passed end to end, including the native desktop shell

## Environment

| Component | Version |
| --- | --- |
| Windows | 11 (x64) |
| Node.js | 26.13.1 |
| pnpm | 12.29.0 |
| Go | 1.27.4 windows/amd64 |
| Rust | 1.100.1, stable-x86_64-pc-windows-msvc |
| Tauri | 2.13.0 (wry 0.58, WebView2) |
| Go schema validator | santhosh-tekuri/jsonschema v5 |

## 1. Automated acceptance suite

`pnpm test:phase1` builds the real Go core and probes it over the network:

```
✓ core prints a ready line — ws://127.0.0.1:55617/ws, v0.1.0
✓ missing token rejected — HTTP 401
✓ wrong token rejected — HTTP 401
✓ untrusted origin rejected — HTTP 403
✓ missing origin rejected — HTTP 403
✓ trusted client connects
✓ event:status arrives on connect — core=ready v0.1.0
✓ ping returns pong + echo — time=2026-12-12T17:42:42Z (6 ms)
✓ unknown method returns -32601
✓ schema-invalid request returns -32600
✓ core exits when the shell pipe closes — no orphaned listener

Phase 1 acceptance PASSED (11 checks).
```

## 2. Static checks and unit tests

| Command | Result |
| --- | --- |
| `pnpm typecheck` | clean (strict TS, app + schemas) |
| `pnpm test` | Vitest IPC client tests + Go unit tests pass |
| `pnpm build` | Vite production bundle builds |
| `go vet ./...` | clean |
| `gofmt -l .` | no files listed |
| `cargo check` / `cargo build` | clean, no warnings |
| `tauri info` | parses the config and the MSI bundle target |

## 3. Desktop app, development mode

`pnpm tauri:dev` starts Vite, compiles the shell, and launches
`target\debug\jervis.exe`. The shell located the sidecar next to itself and
spawned it with `-dev -parent-stdin`:

```json
{"dev":true,"level":"info","module":"core","msg":"core listening","pid":30728,"url":"ws://127.0.0.1:65020/ws"}
{"level":"info","module":"core","msg":"client connected","origin":"http://127.0.0.1:1420"}
```

- window title `Jervis`, responsive, WebView2 rendering the real UI;
- `invoke("ipc_endpoint")` resolved and the frontend opened the socket;
- only the Vite origin was accepted, so the `-dev` allowlist works.

### Tray and hotkey

Driven on the release binary with Win32 messages (window handle from
`MainWindowHandle`):

```
start:                visible=True
after WM_CLOSE:       alive=True, visible=False
after Ctrl+Alt+J:     visible=True
after second press:   visible=False
```

So closing the window hides it to the tray, the process (and its core) keep
running, and the global hotkey toggles the window both ways.

## 4. Desktop app, packaged frontend

`pnpm --filter @jervis/desktop tauri build --debug --no-bundle` produced an
executable with the bundled frontend. Running it directly (no Vite) produced:

```json
{"dev":true,"level":"info","module":"core","msg":"core listening","pid":31496,"url":"ws://127.0.0.1:58641/ws"}
{"level":"info","module":"core","msg":"client connected","origin":"http://tauri.localhost"}
```

The connection from `http://tauri.localhost` proves the packaged CSP, the
`tauri://localhost` / `http://tauri.localhost` origin allowlist, and the
`ipc_endpoint` command all work without a dev server.

> Note: that run used a debug binary, which is why the log still says
> `"dev":true`. Release builds pass no `-dev` flag.

## 5. Process lifecycle

Force-killing the shell (the worst case, equivalent to a crash or Task Manager)
must not leave the core listening on the user's loopback interface. Verified by
killing `jervis.exe` with `Stop-Process -Force`:

```
parent shell closed stdin; shutting down
core stopped
```

`jervis-core.exe` disappeared within the same second, because the shell holds
the core's stdin pipe open and the core exits on EOF (`-parent-stdin`). This is
now covered by the acceptance suite (check 11).

## 6. Release build and installer

`pnpm tauri:build` compiled the optimized binary and produced:

```
target\release\bundle\msi\Jervis_0.1.0_x64_en-US.msi (7.77 MiB)
```

The MSI was extracted with `msiexec /a` to inspect its payload:

```
PFiles\Jervis\jervis.exe        3.5 MB
PFiles\Jervis\jervis-core.exe  11.3 MB
```

so the Go sidecar is bundled beside the shell, which is what `sidecar_path()`
expects.

Running the optimized `target\release\jervis.exe` directly (no Vite, no debug
flags) and inspecting the WebView2 page over the DevTools protocol showed:

- URL `http://tauri.localhost/`, title `Jervis`;
- status chips `JERVIS Ready`, `CORE v0.1.0`, `NETWORK Loopback only`;
- `SOCKET OPEN`, endpoint `ws://127.0.0.1:54394/ws`, launch token masked;
- pressing **Send ping** returned **9 ms**, `ECHO VERIFIED exact match`;
- all three acceptance bullets ticked;
- the only console message was Tauri's benign bootstrap warning about its
  custom protocol falling back to `postMessage`.

Core log for the same run:

```json
{"dev":false,"level":"info","module":"core","msg":"core listening","pid":21792,"url":"ws://127.0.0.1:54394/ws"}
{"level":"info","module":"core","msg":"client connected","origin":"http://tauri.localhost"}
```

### Bug found and fixed during packaged verification

The first release run showed `CLOSED — the core service is still starting`.
The embedded frontend loads faster than the shell can parse the core's ready
line, so the first `invoke("ipc_endpoint")` lost the race and the UI never
retried. `resolveEndpointWhenReady()` now polls for up to six seconds before
surfacing an error, and `endpointProvider` does the same on every reconnect.
The rerun above is the result.

## Residual risks / not yet done

- Autostart registration is release-only and was not exercised by installing
  the app; it is a single plugin call, verified to compile.
- Code signing is not configured; Windows SmartScreen will warn on the
  installer until a certificate is added.
- The NSIS target is disabled because Defender flags Tauri's
  `nsis_tauri_utils.zip` as `Trojan:Win32/Suschil!rfn` (false positive). The MSI
  target is used instead; see the README for how to re-enable NSIS.
- The bundler's own WiX download timed out at ~20 s on this connection; the
  WiX tools were seeded manually into `%LOCALAPPDATA%\tauri\WixTools-3.14.1`.
