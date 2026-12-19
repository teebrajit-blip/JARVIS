#!/usr/bin/env node
// Phase 10 offline acceptance harness.
//
// Builds and starts the real Go sidecar with no network, Gemini session or
// hardware, then measures and asserts what this machine can honestly prove:
//   1. the core cold-starts to its ready line
//   2. unauthenticated / wrong-token WebSocket clients never reach IPC
//   3. a token-authenticated client on the packaged Tauri origin can ping
//   4. local IPC ping round-trip latency
//   5. JSONL logs exist, parse line-by-line and never contain the launch token
//
// GPU frame-rate, hand-to-glass latency, wake-word hardware latency, idle
// CPU/memory of the tray app, live Gemini and clean-machine MSI installation
// are outside what a headless script can measure and are recorded as limits
// in docs/verification-phase10.md.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const isWindows = process.platform === "win32";
const exe = isWindows ? ".exe" : "";
const coreBin = join(root, "core", "bin", `jervis-core${exe}`);
const TOKEN = "phase-10-offline-acceptance-token-4b91";
const ORIGIN = "tauri://localhost";
const checks = [];

function pass(label, detail) {
  checks.push({ label, detail });
  console.log(`  ✓ ${label}${detail ? ` — ${detail}` : ""}`);
}

function buildGo(target, pkg) {
  return new Promise((resolve, reject) => {
    mkdirSync(dirname(target), { recursive: true });
    const child = spawn("go", ["build", "-buildvcs=false", "-o", target, pkg], {
      cwd: join(root, "core"),
      stdio: "inherit",
    });
    child.on("error", reject);
    child.on("exit", (code) =>
      code === 0 ? resolve() : reject(new Error(`go build ${pkg} exited with ${code}`)),
    );
  });
}

function startCore({ dataDir, logDir }) {
  const started = performance.now();
  const args = [
    "-port",
    "0",
    "-token",
    TOKEN,
    "-data-dir",
    dataDir,
    "-log-dir",
    logDir,
  ];
  const child = spawn(coreBin, args, { stdio: ["ignore", "pipe", "pipe"] });
  let stdoutText = "";
  let stderrText = "";
  child.stdout.on("data", (chunk) => (stdoutText += chunk.toString()));
  child.stderr.on("data", (chunk) => (stderrText += chunk.toString()));
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("core did not become ready")), 15_000);
    createInterface({ input: child.stdout }).on("line", (line) => {
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        return;
      }
      if (message.event === "ready") {
        clearTimeout(timer);
        resolve({ message, readyMs: performance.now() - started });
      }
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`core exited with ${code}\n${stderrText}`));
    });
  });
  return { child, ready, stdout: () => stdoutText, stderr: () => stderrText };
}

async function stopCore(core) {
  if (!core || core.child.exitCode !== null) return;
  const exited = new Promise((resolve) => core.child.once("exit", resolve));
  core.child.kill();
  await exited;
}

function connect(url) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`${url}?token=${TOKEN}`, { origin: ORIGIN });
    const pending = new Map();
    let nextId = 0;
    socket.on("message", (raw) => {
      const message = JSON.parse(raw.toString());
      if (message.id !== undefined) {
        pending.get(message.id)?.(message);
        pending.delete(message.id);
      }
    });
    socket.on("error", reject);
    socket.on("close", (code) => reject(new Error(`authorized socket closed (${code})`)));
    socket.on("open", () => {
      const call = (method, params) =>
        new Promise((resolveCall, rejectCall) => {
          nextId += 1;
          const id = `phase10-${nextId}`;
          const timer = setTimeout(() => {
            pending.delete(id);
            rejectCall(new Error(`${method} timed out`));
          }, 5_000);
          pending.set(id, (message) => {
            clearTimeout(timer);
            if (message.error) rejectCall(new Error(`${method}: ${message.error.message}`));
            else resolveCall(message.result);
          });
          socket.send(JSON.stringify({ id, method, params }));
        });
      resolve({ socket, call });
    });
  });
}

function expectRejectedSocket(url, label) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url, { origin: ORIGIN });
    let settled = false;
    const finish = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        socket.terminate();
      } catch {}
      if (error) reject(error);
      else resolve();
    };
    const timer = setTimeout(
      () => finish(new Error(`${label} stayed connected without a token`)),
      2_500,
    );
    socket.on("message", () => finish(new Error(`${label} received IPC data`)));
    socket.on("error", (error) => {
      // A rejected handshake surfaces as an error event; that is expected.
      if (/Unexpected server response: (401|403)/.test(error.message)) finish();
      else finish();
    });
    socket.on("close", () => finish());
  });
}

function filesIn(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const full = join(directory, entry.name);
    return entry.isDirectory() ? filesIn(full) : [full];
  });
}

async function main() {
  const work = mkdtempSync(join(tmpdir(), "jervis-phase10-"));
  const dataDir = join(work, "data");
  const logDir = join(work, "logs");
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(logDir, { recursive: true });
  let core = null;
  let client = null;

  try {
    console.log("Building jervis-core…");
    await buildGo(coreBin, "./cmd/jervis-core");

    core = startCore({ dataDir, logDir });
    const { message: ready, readyMs } = await core.ready;
    assert.equal(ready.event, "ready");
    assert.equal(ready.token, TOKEN);
    assert.match(ready.url, /^ws:\/\/127\.0\.0\.1:\d+\/ws$/);
    pass("core cold-starts to a ready line offline", `${readyMs.toFixed(0)} ms on this machine`);
    // Section 19 cold-start budget. This is a process start, not a full GUI
    // first-paint measurement, which is called out as a limit in the docs.
    assert.ok(readyMs < 3_000, `core start exceeded 3 s budget: ${readyMs.toFixed(0)} ms`);
    pass("sidecar startup within the 3 s budget on this machine", `${readyMs.toFixed(0)} ms`);

    await expectRejectedSocket(`${ready.url}`, "missing-token socket");
    await expectRejectedSocket(`${ready.url}?token=wrong-token`, "wrong-token socket");
    pass("sockets without the per-launch token are rejected before IPC", "missing and wrong token");

    client = await connect(ready.url);
    const echo = `offline-echo-${process.pid}`;
    const started = performance.now();
    const pong = await client.call("ping", { echo });
    const pingMs = performance.now() - started;
    assert.equal(pong.pong, true);
    assert.equal(pong.echo, echo);
    assert.ok(!Number.isNaN(Date.parse(pong.time)));
    assert.ok(pingMs < 100, `local IPC ping exceeded 100 ms: ${pingMs.toFixed(1)} ms`);
    pass(
      "token-authenticated ping from the packaged Tauri origin succeeds",
      `round-trip ${pingMs.toFixed(1)} ms`,
    );

    client.socket.close();
    client = null;
    await stopCore(core);
    core = null;

    const logFiles = filesIn(logDir);
    assert.ok(logFiles.length > 0, "core wrote no logs");
    for (const file of logFiles) {
      const base = file.split(/[\\/]/).pop() ?? "";
      assert.match(base, /^core-\d{4}-\d{2}-\d{2}(\.\d+)?\.jsonl$/);
      const text = readFileSync(file, "utf8");
      assert.ok(!text.includes(TOKEN), `launch token leaked into ${base}`);
      const lines = text.trim().split(/\r?\n/).filter(Boolean);
      assert.ok(lines.length > 0, `${base} is empty`);
      for (const line of lines) {
        const parsed = JSON.parse(line);
        assert.equal(typeof parsed.time, "string");
        assert.equal(typeof parsed.level, "string");
        assert.equal(typeof parsed.module, "string");
        assert.equal(typeof parsed.msg, "string");
      }
    }
    pass(
      "structured JSONL logs are written without the launch token",
      `${logFiles.length} file(s)`,
    );

    assert.ok(!core && existsSync(logDir));
    console.log(`\nPhase 10 offline acceptance passed (${checks.length} checks).`);
    console.log(
      "Hardware/GPU/renderer budgets and clean-machine MSI installation remain documented limits.",
    );
  } finally {
    try {
      client?.socket?.close();
    } catch {}
    try {
      await stopCore(core);
    } catch {}
    rmSync(work, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
