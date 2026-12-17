#!/usr/bin/env node
// Phase 7 packaged acceptance test.
//
// Launches the release desktop binary with a temporary data directory and the
// deterministic voice fixture, then proves the packaged path end to end:
//   1. the bundled Go core starts and the main window loads
//   2. "hey jervis create a mobius band" reaches the controller and creates a
//      Möbius band in the scene, saved as a project file by "save this
//      creation"
//   3. a wake event raises the compact assistant overlay with the conversation
//   4. transcripts never appear in logs and no audio is written to disk
//   5. closing the app leaves no orphaned core process
//
// The fixture replaces only capture and recognition; the real core service,
// ring buffer, FSM, IPC, shell protocol, firmware store and save flow run
// unchanged. Run with `pnpm test:phase7:packaged` after `pnpm tauri:build`.

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const releaseDir = join(root, "apps", "desktop", "src-tauri", "target", "release");
const exe = resolve(
  process.env.JERVIS_EXE ?? join(releaseDir, process.platform === "win32" ? "jervis.exe" : "jervis"),
);
const port = Number(process.env.JERVIS_CDP_PORT ?? 9391);
const WAKE_TRANSCRIPT = "hey jervis create a mobius band";
const SAVE_TRANSCRIPT = "hey jervis save this creation";

const checks = [];
function pass(label, detail) {
  checks.push({ label, detail });
  console.log(`  ✓ ${label}${detail ? ` — ${detail}` : ""}`);
}

function walk(directory, predicate, out = []) {
  if (!existsSync(directory)) return out;
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const full = join(directory, entry.name);
    if (entry.isDirectory()) walk(full, predicate, out);
    else if (predicate(full)) out.push(full);
  }
  return out;
}

async function until(label, probe, timeout = 90_000, interval = 750) {
  const deadline = Date.now() + timeout;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await probe();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await delay(interval);
  }
  throw new Error(`timed out waiting for ${label}${lastError ? `: ${lastError.message}` : ""}`);
}

async function listTargets() {
  const response = await fetch(`http://127.0.0.1:${port}/json/list`);
  if (!response.ok) throw new Error(`CDP returned ${response.status}`);
  return response.json();
}

function evaluate(webSocketDebuggerUrl, expression) {
  return new Promise((resolvePromise, reject) => {
    const socket = new WebSocket(webSocketDebuggerUrl);
    const timer = setTimeout(() => {
      socket.terminate();
      reject(new Error("CDP evaluate timed out"));
    }, 15_000);
    socket.on("open", () => {
      socket.send(
        JSON.stringify({
          id: 1,
          method: "Runtime.evaluate",
          params: { expression, returnByValue: true, awaitPromise: true },
        }),
      );
    });
    socket.on("message", (raw) => {
      const message = JSON.parse(raw.toString());
      if (message.id !== 1) return;
      clearTimeout(timer);
      socket.close();
      if (message.error) reject(new Error(message.error.message));
      else resolvePromise(message.result?.result?.value ?? null);
    });
    socket.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

function pageTargets(targets) {
  return targets.filter(
    (target) =>
      target.type === "page" &&
      typeof target.webSocketDebuggerUrl === "string" &&
      (target.url.includes("tauri.localhost") || target.url.endsWith("index.html")),
  );
}

async function bodyClass(target) {
  return (await evaluate(target.webSocketDebuggerUrl, "document.body.className")) ?? "";
}

async function waitForMainWindow(trace) {
  return until("the main window", async () => {
    const targets = pageTargets(await listTargets());
    for (const target of targets) {
      const value = await evaluate(
        target.webSocketDebuggerUrl,
        "document.querySelector('#root')?.childElementCount ?? 0",
      );
      if (typeof value === "number" && value > 0) {
        const className = await bodyClass(target);
        if (!className.includes("jv-assistant")) return target;
      }
    }
    trace.targets = targets.map((target) => `${target.type} ${target.url}`);
    return null;
  });
}

async function waitForAssistantWindow() {
  return until("the assistant overlay", async () => {
    for (const target of pageTargets(await listTargets())) {
      const className = await bodyClass(target);
      if (className.includes("jv-assistant")) return target;
    }
    return null;
  });
}

async function waitForMobiusProject(dataDir) {
  return until("a saved Möbius project", () => {
    for (const file of walk(dataDir, (path) => path.endsWith("project.jervis"))) {
      try {
        const project = JSON.parse(readFileSync(file, "utf8"));
        const objects = project?.scene?.objects;
        if (Array.isArray(objects) && objects.some((object) => object?.type === "mobius")) {
          return { file, project };
        }
      } catch {
        // A rewrite can be observed mid-write; retry.
      }
    }
    return null;
  });
}

function bundledCoreProcesses() {
  const script =
    "Get-CimInstance Win32_Process -Filter \"Name='jervis-core.exe'\" | " +
    "Select-Object -ExpandProperty ExecutablePath";
  const output = execFileSync("powershell", ["-NoProfile", "-Command", script], {
    encoding: "utf8",
    timeout: 20_000,
  });
  return output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .filter((path) => path.toLowerCase().startsWith(releaseDir.toLowerCase()));
}

async function main() {
  if (!existsSync(exe)) {
    throw new Error(`release binary not found at ${exe}; run pnpm tauri:build first`);
  }

  const work = mkdtempSync(join(tmpdir(), "jervis-phase7-packaged-"));
  const dataDir = join(work, "data");
  const logDir = join(work, "logs");
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(logDir, { recursive: true });

  const trace = {};
  const args = process.env.JERVIS_SHOW_WINDOW === "1" ? [] : ["--hidden"];
  const child = spawn(exe, args, {
    env: {
      ...process.env,
      JERVIS_DATA_DIR: dataDir,
      JERVIS_LOG_DIR: logDir,
      JERVIS_VOICE_FIXTURE: `${WAKE_TRANSCRIPT}|${SAVE_TRANSCRIPT}`,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --remote-allow-origins=*`,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  const stdout = [];
  child.stdout.on("data", (chunk) => stdout.push(chunk.toString()));
  child.stderr.on("data", (chunk) => (stderr += chunk.toString()));

  try {
    await waitForMainWindow(trace);
    pass("packaged app starts and loads the main window");

    const saved = await waitForMobiusProject(dataDir);
    const objects = saved.project.scene.objects;
    const mobius = objects.find((object) => object.type === "mobius");
    assert.ok(
      objects.every((object) => object.type === "mobius"),
      "the saved scene should only contain Möbius bands",
    );
    assert.ok(mobius.name, "the Möbius object should have a name");
    pass(
      "voice transcription created and saved a Möbius band",
      `${objects.length} × ${mobius.name} in ${saved.file.slice(dataDir.length + 1)}`,
    );

    const overlay = await waitForAssistantWindow();
    const overlayText = await evaluate(overlay.webSocketDebuggerUrl, "document.body.innerText");
    assert.match(overlayText ?? "", /JERVIS/);
    assert.match(overlayText ?? "", /Saved/i);
    pass("wake raised the assistant overlay with the saved reply");

    const logText = walk(logDir, () => true)
      .map((file) => readFileSync(file, "utf8"))
      .join("\n")
      .toLowerCase();
    assert.ok(!logText.includes("mobius"), "transcript text leaked into logs");
    assert.ok(!logText.includes("save this creation"), "transcript text leaked into logs");
    pass("logs contain no transcript text");

    const audioFiles = walk(dataDir, (path) => /\.(wav|pcm|flac|ogg|mp3)$/i.test(path));
    assert.deepEqual(audioFiles, [], `audio was written to disk: ${audioFiles.join(", ")}`);
    pass("no audio was written to the data directory");

    child.kill();
    await new Promise((done) => child.once("exit", done));
    await delay(4_000);
    const leftover = bundledCoreProcesses();
    assert.deepEqual(leftover, [], `orphaned core processes: ${leftover.join(", ")}`);
    pass("closing the app stops the bundled core");
  } catch (error) {
    console.error("\nPackaged phase 7 verification failed.");
    if (trace.targets) console.error(`CDP targets: ${trace.targets.join(" | ")}`);
    if (stderr.trim()) console.error(`app stderr:\n${stderr.trim().slice(-4000)}`);
    throw error;
  } finally {
    if (child.exitCode === null) child.kill();
    await delay(2_000);
    rmSync(work, { recursive: true, force: true });
  }

  console.log(`\nPhase 7 packaged acceptance passed (${checks.length} checks).`);
}

main().catch((error) => {
  console.error(`\nPhase 7 packaged acceptance failed: ${error.message}`);
  process.exitCode = 1;
});
