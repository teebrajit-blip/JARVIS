#!/usr/bin/env node
// Phase 7 acceptance test.
//
// Starts the real Go core with a deterministic fixture audio source and
// proves, end to end:
//   1. status reports microphone, wake word and TTS capability fields
//   2. voice.start resets and arms the pipeline
//   3. a wake event is emitted for the accepted "Hey Jervis" phrase
//   4. final transcripts arrive with the expected text
//   5. the shell control pipe receives wake lines (never transcript text)
//   6. voice.speak enters the speaking state and returns asynchronously
//   7. typed voice settings persist across a core restart
//   8. transcripts never appear in logs unless debug logging is enabled
//   9. voice.stop returns the assistant to idle
//
// Run with: pnpm test:phase1-style command `node tools/verify-phase7.mjs`
// (also wired as `pnpm test:phase7:acceptance`).

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const isWindows = process.platform === "win32";
const coreBin = join(root, "core", "bin", isWindows ? "jervis-core.exe" : "jervis-core");
const TOKEN = "phase-7-acceptance-token";
const GOOD_ORIGIN = "http://localhost:1420";
const WAKE_TRANSCRIPT = "hey jervis create a mobius band";
const SAVE_TRANSCRIPT = "hey jervis save this creation";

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

function startCore({ dataDir, logDir, fixture, token = TOKEN }) {
  const args = ["-port", "0", "-token", token, "-dev", "-data-dir", dataDir, "-log-dir", logDir];
  if (fixture) args.push("-voice-fixture", fixture);
  const child = spawn(coreBin, args, { stdio: ["ignore", "pipe", "pipe"] });
  const control = [];
  let stderr = "";
  child.stderr.on("data", (chunk) => (stderr += chunk.toString()));

  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("core did not become ready")), 15_000);
    createInterface({ input: child.stdout }).on("line", (line) => {
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        return;
      }
      control.push(message);
      if (message.event === "ready") {
        clearTimeout(timer);
        resolve(message);
      }
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`core exited with ${code}\n${stderr}`));
    });
  });

  return { child, ready, control, stderr: () => stderr };
}

async function stopCore(core) {
  if (!core || core.child.exitCode !== null) return;
  core.child.kill();
  await new Promise((resolve) => core.child.once("exit", resolve));
}

function connect(url) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`${url}?token=${TOKEN}`, { origin: GOOD_ORIGIN });
    const events = [];
    const waiters = new Set();
    const pending = new Map();
    let nextId = 0;

    const flush = () => {
      for (const waiter of [...waiters]) {
        const index = events.findIndex((event) => event.event === waiter.name);
        if (index === -1) continue;
        const [event] = events.splice(index, 1);
        waiters.delete(waiter);
        waiter.resolve(event);
      }
    };

    socket.on("message", (raw) => {
      const message = JSON.parse(raw.toString());
      if (message.id !== undefined) {
        pending.get(message.id)?.(message);
        pending.delete(message.id);
        return;
      }
      events.push(message);
      flush();
    });
    socket.on("error", reject);
    socket.on("open", () => {
      const call = (method, params) =>
        new Promise((resolveCall, rejectCall) => {
          nextId += 1;
          const id = `p7-${nextId}`;
          const timer = setTimeout(() => {
            pending.delete(id);
            rejectCall(new Error(`${method} timed out`));
          }, 15_000);
          pending.set(id, (message) => {
            clearTimeout(timer);
            if (message.error) rejectCall(new Error(`${method}: ${message.error.message}`));
            else resolveCall(message.result);
          });
          socket.send(JSON.stringify({ id, method, ...(params === undefined ? {} : { params }) }));
        });

      const waitEvent = (name, timeout = 20_000) => {
        const index = events.findIndex((event) => event.event === name);
        if (index !== -1) return Promise.resolve(events.splice(index, 1)[0]);
        return new Promise((resolveEvent, rejectEvent) => {
          const waiter = {
            name,
            resolve: (event) => {
              clearTimeout(timer);
              resolveEvent(event);
            },
          };
          const timer = setTimeout(() => {
            waiters.delete(waiter);
            rejectEvent(new Error(`timed out waiting for ${name}`));
          }, timeout);
          waiters.add(waiter);
        });
      };

      resolve({ socket, call, waitEvent });
    });
  });
}

function readLogs(directory) {
  if (!existsSync(directory)) return "";
  const files = [];
  const walk = (path) => {
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      const full = join(path, entry.name);
      if (entry.isDirectory()) walk(full);
      else files.push(full);
    }
  };
  walk(directory);
  return files.map((file) => readFileSync(file, "utf8")).join("\n");
}

async function main() {
  const work = mkdtempSync(join(tmpdir(), "jervis-phase7-"));
  const dataDir = join(work, "data");
  const logDir = join(work, "logs");
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(logDir, { recursive: true });

  console.log("Building the core…");
  await buildCore();

  let core = startCore({
    dataDir,
    logDir,
    fixture: `${WAKE_TRANSCRIPT}|${SAVE_TRANSCRIPT}`,
  });
  let ready = await core.ready;
  let client = await connect(ready.url);

  const status = await client.waitEvent("status");
  assert.equal(typeof status.data.microphone, "boolean");
  assert.equal(typeof status.data.wakeWord, "boolean");
  assert.equal(typeof status.data.tts, "boolean");
  pass("status exposes microphone, wake word and TTS", `state=${status.data.voiceState}`);

  const stopped = await client.call("voice.stop");
  assert.equal(stopped.active, false);
  const started = await client.call("voice.start", { mode: "wake" });
  assert.equal(started.active, true);
  assert.equal(started.microphone, true);
  assert.equal(started.wakeWord, true);
  let armed = await client.waitEvent("status");
  for (let attempt = 0; attempt < 4 && !armed.data.microphone; attempt += 1) {
    armed = await client.waitEvent("status");
  }
  assert.equal(armed.data.microphone, true);
  assert.equal(armed.data.wakeWord, true);
  pass("voice.start arms the wake pipeline");

  const wake = await client.waitEvent("wake");
  assert.equal(wake.data.source, "wake-word");
  pass("wake event emitted for the accepted phrase", `source=${wake.data.source}`);

  const first = await client.waitEvent("transcript");
  assert.equal(first.data.text.toLowerCase(), WAKE_TRANSCRIPT);
  assert.equal(first.data.final, true);
  const second = await client.waitEvent("transcript");
  assert.equal(second.data.text.toLowerCase(), SAVE_TRANSCRIPT);
  pass("both fixture utterances arrive as final transcripts");

  // The shell reads wake control lines from stdout; transcript text is never
  // part of the shell protocol.
  const wakeLine = core.control.find((line) => line.event === "wake");
  assert.ok(wakeLine, "core never printed a wake control line");
  assert.equal(wakeLine.source, "wake-word");
  const controlText = JSON.stringify(core.control);
  assert.ok(!controlText.includes("mobius"), "transcript text leaked onto the control pipe");
  pass("shell control pipe forwards wake only", "no transcript text");

  const spoken = await client.call("voice.speak", { text: "Saved this creation." });
  assert.equal(spoken.queued, true);
  assert.equal(spoken.state, "speaking");
  pass("voice.speak starts local speech state");

  const persisted = await client.call("settings.set", {
    hotkey: "Ctrl+Shift+K",
    wakePhrase: "Hey Jarvis",
  });
  assert.equal(persisted.settings.hotkey, "Ctrl+Shift+K");
  assert.equal(persisted.settings.wakePhrase, "Hey Jarvis");
  pass("voice settings validate and persist");

  const idled = await client.call("voice.stop");
  assert.equal(idled.active, false);
  assert.equal(idled.state, "idle");
  pass("voice.stop returns to idle");

  client.socket.close();
  await stopCore(core);

  const logText = readLogs(logDir);
  assert.ok(!logText.toLowerCase().includes("mobius"), "transcript text leaked into logs");
  assert.ok(!logText.includes(TOKEN), "launch token leaked into logs");
  pass("logs contain no transcript text or token");

  // Restart with the same data directory and verify the typed settings.
  client = null;
  core = startCore({ dataDir, logDir });
  ready = await core.ready;
  client = await connect(ready.url);
  await client.waitEvent("status");
  const reloaded = await client.call("settings.get");
  assert.equal(reloaded.settings.hotkey, "Ctrl+Shift+K");
  assert.equal(reloaded.settings.wakePhrase, "Hey Jarvis");
  pass("settings survive a core restart");
  client.socket.close();
  await stopCore(core);

  rmSync(work, { recursive: true, force: true });
  console.log(`\nPhase 7 acceptance passed (${checks.length} checks).`);
}

main().catch((error) => {
  console.error(`\nPhase 7 acceptance failed: ${error.message}`);
  process.exitCode = 1;
});
