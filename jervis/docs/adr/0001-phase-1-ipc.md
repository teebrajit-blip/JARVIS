# ADR 0001 — Phase 1 IPC: loopback WebSocket with a per-launch token

- **Status:** accepted
- **Date:** 2026-12-12
- **Phase:** 1 (foundation)
- **Related invariants:** 7 (validate at every trust boundary), 8 (versioned artifacts)

## Context

JERVIS is three cooperating processes: the thin Tauri (Rust) shell, the React
frontend inside WebView2, and the Go core sidecar. The frontend must call the
core (`ai.interpret`, persistence, voice control) without exposing a port to
the network, and without letting any other local page talk to it.

The architecture document (section 13) requires:

- the core binds `127.0.0.1` on a random port with a random per-launch token;
- the shell gives both to the frontend;
- transport is a WebSocket carrying JSON-RPC style messages;
- connections without the token, or from an Origin other than the Tauri app,
  are rejected;
- messages are validated against shared schemas on both ends.

## Decision

1. **The core generates the token**, not Rust. On start it prints exactly one
   JSON line on stdout:
   `{"event":"ready","port":…,"url":…,"token":…,"version":…}`.
   The Rust supervisor parses that line. Rust is therefore even thinner: it
   does not need a random number generator or to pass secrets on a command
   line, where they would appear in the process list.

2. **Token transport** is a query parameter (`?token=…`) for browser clients,
   plus `Authorization: Bearer …` for tests and future non-browser clients.
   Browsers cannot set headers on a WebSocket handshake; a query parameter is
   the smallest workable option on loopback. The Go access log is never
   enabled and we never log request URLs, so the token is not written to disk
   by the server. An alternative — passing the token as a WebSocket
   subprotocol — was considered and can be added later without a protocol
   break.

3. **Origin allowlist.** The core compares the `Origin` header against a list:
   `tauri://localhost`, `http://tauri.localhost`, `https://tauri.localhost`
   for packaged builds, and `http://127.0.0.1:1420` / `http://localhost:1420`
   in `-dev` mode. Missing Origin is rejected unless `-dev` is set (the dev
   harness and CLI probes deliberately omit it in some paths).

4. **Token comparison is constant-time** over SHA-256 digests, so timing does
   not reveal prefix or length.

5. **Schema validation happens twice.** Go validates every request envelope
   with the embedded JSON Schema (source of truth in
   `packages/schemas/json`), and the frontend validates every response and
   event with generated Zod schemas. Generated Go and TS types come from the
   same JSON Schema via `tools/codegen`.

6. **Error codes** follow JSON-RPC: `-32700` parse, `-32600` invalid request,
   `-32601` method not found, `-32602` invalid params, `-32603` internal.

7. **The shell owns the core's lifetime.** Rust spawns the sidecar next to its
   own executable, reads the ready line from stdout, and keeps the child's
   stdin open as a liveness pipe. The core runs with `-parent-stdin` and exits
   on EOF, so killing or crashing the shell — even from Task Manager — never
   leaves an orphaned listener. Unexpected exits are restarted with capped
   exponential backoff; a long healthy run resets the failure budget.

## Consequences

- The core can be started standalone (`go run ./cmd/jervis-core -dev`), which
  makes it directly testable and keeps the browser dev harness independent of
  Rust.
- The README documents the ready-line contract; changing it is a protocol
  change and needs a new ADR.
- The token lives in memory in both processes and in the frontend process. It
  is never persisted, never placed in project files, and never logged.
- The query-parameter choice means the token could appear in a local proxy
  log if one were ever inserted. On a loopback socket with no proxy and no
  server access log, the exposure is limited; revisit if remote debugging is
  ever exposed.
- Phase 1 does not yet validate method params beyond Go's typed decode. Phase
  2 adds per-method JSON Schema validation for commands at the same boundary.
- Stdin is the liveness signal, so the core must never be spawned with an
  inherited console stdin by the shell. Standalone runs omit `-parent-stdin`.

## Alternatives considered

| Alternative | Why not now |
| --- | --- |
| Named pipes / stdio JSON-RPC | The doc chose WebSocket for server push (voice/status events) and simpler browser integration. |
| Tauri-only IPC (no socket) | Would prevent starting and testing the core standalone and couples voice/AI to the webview. |
| Token in subprotocol | Viable; query parameter is simpler to debug and equivalent on loopback. Can migrate later. |
| Rust generates the token | More Rust code and a secret on the command line or in an env var visible to other processes. |
