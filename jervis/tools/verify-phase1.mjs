#!/usr/bin/env node
// Phase 1 acceptance test.
//
// Starts the real Go core and proves, end to end:
//   1. a connection without the token is rejected (401)
//   2. a wrong token is rejected (401)
//   3. a connection from an untrusted Origin is rejected (403)
//   4. a trusted client receives event:status on connect
//   5. ping returns pong + echo, schema-shaped
//   6. unknown methods return -32601
//   7. schema-invalid envelopes return -32600
//   8. the core exits when the shell closes its liveness pipe
//
// Run with: pnpm test:phase1

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import WebSocket from "ws";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const isWindows = process.platform === "win32";
const coreBin = join(root, "core", "bin", isWindows ? "jervis-core.exe" : "jervis-core");
const TOKEN = "phase-1-acceptance-token";
const GOOD_ORIGIN = "http://localhost:1420";
const BAD_ORIGIN = "https://evil.example";

const checks = [];

function pass(label, detail) {
  checks.push({ label, detail });
  console.log(`  ✓ ${label}${detail ? ` — ${detail}` : ""}`);
}

async function buildCore() {
  mkdirSync(join(root, "core", "bin"), { recursive: true });
  await new Promise((resolve, reject) => {
    const child = spawn("go", ["build", "-buildvcs=false", "-o", coreBin, "./cmd/jervis-core"], {
      cwd: join(root, "core"),
      stdio: "inherit",
    });
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`go build exited with ${code}`))));
  });
}

async function startCore() {
  const logDir = mkdtempSync(join(tmpdir(), "jervis-phase1-"));
  const child = spawn(
    coreBin,
    ["-port", "0", "-token", TOKEN, "-allow-origin", GOOD_ORIGIN, "-log-dir", logDir],
    { stdio: ["ignore", "pipe", "pipe"] },
  );

  const ready = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("core did not become ready")), 10_000);
    const lines = createInterface({ input: child.stdout });
    lines.on("line", (line) => {
      try {
        const message = JSON.parse(line);
        if (message.event === "ready") {
          clearTimeout(timer);
          resolve(message);
        }
      } catch {
        // ignore
      }
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`core exited with ${code}`));
    });
  });

  return { child, ready };
}

async function expectParentPipeShutdown() {
  const logDir = mkdtempSync(join(tmpdir(), "jervis-orphan-"));
  const child = spawn(coreBin, ["-port", "0", "-parent-stdin", "-log-dir", logDir], {
    stdio: ["pipe", "pipe", "pipe"],
  });

  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("orphan probe: core did not become ready")), 10_000);
    createInterface({ input: child.stdout }).on("line", (line) => {
      try {
        if (JSON.parse(line).event === "ready") {
          clearTimeout(timer);
          resolve();
        }
      } catch {
        // ignore
      }
    });
  });

  // Closing the pipe is exactly what happens when the shell dies.
  child.stdin.end();
  const code = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("orphan probe: core did not exit after stdin closed"));
    }, 5000);
    child.on("exit", (exitCode) => {
      clearTimeout(timer);
      resolve(exitCode);
    });
  });
  if (code !== 0) throw new Error(`orphan probe: core exited with ${code}`);
}

function expectRejected(url, origin, expectedStatus, label) {
  return new Promise((resolve, reject) => {
    const headers = origin ? { Origin: origin } : {};
    const socket = new WebSocket(url, { headers });
    let settled = false;
    const finish = (error, detail) => {
      if (settled) return;
      settled = true;
      socket.terminate();
      if (error) reject(error);
      else {
        pass(label, `HTTP ${expectedStatus}`);
        resolve();
      }
    };

    socket.on("unexpected-response", (_request, response) => {
      response.resume();
      if (response.statusCode === expectedStatus) finish(null);
      else finish(new Error(`${label}: expected ${expectedStatus}, got ${response.statusCode}`));
    });
    socket.on("open", () => finish(new Error(`${label}: connection was accepted`)));
    socket.on("error", (error) => finish(new Error(`${label}: ${error.message}`)));

    setTimeout(() => finish(new Error(`${label}: timed out`)), 5000).unref();
  });
}

function connect(url, origin) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url, { headers: { Origin: origin } });
    const queue = [];
    const waiters = [];

    socket.on("message", (data) => {
      const message = JSON.parse(String(data));
      const waiter = waiters.shift();
      if (waiter) waiter(message);
      else queue.push(message);
    });

    const next = () => {
      if (queue.length > 0) return Promise.resolve(queue.shift());
      return new Promise((resolveMessage) => waiters.push(resolveMessage));
    };

    socket.once("open", () => resolve({ socket, next }));
    socket.once("error", reject);
  });
}

async function main() {
  console.log("Phase 1 acceptance — token-secured Go ping over WebSocket\n");
  console.log("[1/3] building the core…");
  await buildCore();

  console.log("[2/3] starting the core…");
  const { child, ready } = await startCore();
  assert.equal(ready.event, "ready");
  assert.ok(ready.url.startsWith("ws://127.0.0.1:"), "ready url must be loopback");
  assert.equal(ready.token, TOKEN, "ready line must carry the launch token");
  pass("core prints a ready line", `${ready.url}, v${ready.version}`);

  console.log("[3/3] probing security and protocol…");

  const baseUrl = ready.url;
  await expectRejected(baseUrl, GOOD_ORIGIN, 401, "missing token rejected");
  await expectRejected(`${baseUrl}?token=wrong`, GOOD_ORIGIN, 401, "wrong token rejected");
  await expectRejected(`${baseUrl}?token=${encodeURIComponent(TOKEN)}`, BAD_ORIGIN, 403, "untrusted origin rejected");
  await expectRejected(`${baseUrl}?token=${encodeURIComponent(TOKEN)}`, null, 403, "missing origin rejected");

  const { socket, next } = await connect(
    `${baseUrl}?token=${encodeURIComponent(TOKEN)}`,
    GOOD_ORIGIN,
  );
  pass("trusted client connects");

  const status = await next();
  assert.equal(status.event, "status");
  assert.equal(status.data.version, ready.version);
  pass("event:status arrives on connect", `core=${status.data.core} v${status.data.version}`);

  const startedAt = performance.now();
  socket.send(JSON.stringify({ id: "accept-1", method: "ping", params: { echo: "phase-1" } }));
  const response = await next();
  const latency = Math.round(performance.now() - startedAt);
  assert.equal(response.id, "accept-1");
  assert.equal(response.error, undefined);
  assert.equal(response.result.pong, true);
  assert.equal(response.result.echo, "phase-1");
  assert.ok(!Number.isNaN(new Date(response.result.time).getTime()));
  pass("ping returns pong + echo", `time=${response.result.time} (${latency} ms)`);

  socket.send(JSON.stringify({ id: "accept-2", method: "doesNotExist" }));
  const missing = await next();
  assert.equal(missing.id, "accept-2");
  assert.equal(missing.error.code, -32601);
  pass("unknown method returns -32601");

  socket.send(JSON.stringify({ id: "accept-3" }));
  const invalid = await next();
  assert.equal(invalid.id, "accept-3");
  assert.equal(invalid.error.code, -32600);
  pass("schema-invalid request returns -32600");

  socket.close();
  await delay(100);
  child.kill();

  await expectParentPipeShutdown();
  pass("core exits when the shell pipe closes", "no orphaned listener");

  console.log(`\nPhase 1 acceptance PASSED (${checks.length} checks).`);
}

main().catch((error) => {
  console.error("\nPhase 1 acceptance FAILED:", error.message);
  process.exit(1);
});
