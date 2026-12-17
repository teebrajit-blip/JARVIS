#!/usr/bin/env node
// Phase 8 acceptance test.
//
// Starts the real Go core against a local mock Gemini HTTP server and proves,
// end to end, without touching the real Gemini API or a real API key:
//   1. the Gemini key is stored/read through Windows Credential Manager
//      (via jervis-cred on stdin) and never printed
//   2. online AI is off by default: status says disabled and the provider is
//      never called
//   3. opting in flips the status to ready and unmatched text reaches Gemini
//      with structured-output JSON schema, registry prompt, scene summary and
//      the key only in the x-goog-api-key header
//   4. valid model output is validated, normalized to source "ai" and returned
//      as a validated CommandEnvelope; the core never mutates a scene
//   5. one transient provider failure is retried once with backoff
//   6. invalid model output becomes "I didn't understand that." while the raw
//      output is kept only in the local audit log
//   7. three consecutive failures open the circuit breaker, broadcast an
//      offline status for the top bar, skip the provider and fall back cleanly
//   8. the opt-in setting persists; without a credential the core still starts
//      and reports offline AI while local features keep working
//   9. neither logs, the SQLite data directory nor the AI audit expose the key
//
// Run with: node tools/verify-phase8.mjs (pnpm test:phase8:acceptance)

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const isWindows = process.platform === "win32";
const exe = isWindows ? ".exe" : "";
const coreBin = join(root, "core", "bin", `jervis-core${exe}`);
const credBin = join(root, "core", "bin", `jervis-cred${exe}`);
const TOKEN = "phase-8-acceptance-token";
const GOOD_ORIGIN = "http://localhost:1420";
const API_KEY = "phase8-test-gemini-key-never-log-me-9f3a";
const MODEL = "gemini-phase8-test";
const TEMPERATURE = 0.15;
const ENDPOINT_SUFFIX = "/v1beta";
const SUMMARY = JSON.stringify({
  mode: "edit",
  selection: ["Cube"],
  objectCount: 1,
  truncated: false,
  objects: [{ name: "Cube", type: "cube", params: { sideLength: 50 } }],
});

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

function runCred(args, input) {
  return new Promise((resolve, reject) => {
    const child = spawn(credBin, args, { stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk.toString()));
    child.stderr.on("data", (chunk) => (stderr += chunk.toString()));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
    if (input !== undefined) child.stdin.end(input);
    else child.stdin.end();
  });
}

function startCore({ dataDir, logDir, credentialTarget }) {
  const args = [
    "-port",
    "0",
    "-token",
    TOKEN,
    "-dev",
    "-data-dir",
    dataDir,
    "-log-dir",
    logDir,
    "-gemini-model",
    MODEL,
    "-gemini-endpoint",
    globalThis.mockEndpoint,
    "-gemini-temperature",
    String(TEMPERATURE),
    "-gemini-credential-target",
    credentialTarget,
  ];
  const child = spawn(coreBin, args, { stdio: ["ignore", "pipe", "pipe"] });
  const control = [];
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
      control.push(message);
      if (message.event === "ready") {
        clearTimeout(timer);
        resolve(message);
      }
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`core exited with ${code}\n${stderrText}`));
    });
  });

  return { child, ready, control, stdout: () => stdoutText, stderr: () => stderrText };
}

async function stopCore(core) {
  if (!core || core.child.exitCode !== null) return;
  const exited = new Promise((resolve) => core.child.once("exit", resolve));
  core.child.kill();
  await exited;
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
        const handler = pending.get(message.id);
        pending.delete(message.id);
        handler?.(message);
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
          const id = `p8-${nextId}`;
          const timer = setTimeout(() => {
            pending.delete(id);
            rejectCall(new Error(`${method} timed out`));
          }, 20_000);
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

function readAllFiles(directory) {
  if (!existsSync(directory)) return [];
  const files = [];
  const walk = (path) => {
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      const full = join(path, entry.name);
      if (entry.isDirectory()) walk(full);
      else files.push(full);
    }
  };
  walk(directory);
  return files;
}

function readTextFiles(directory) {
  return readAllFiles(directory)
    .map((file) => readFileSync(file, "utf8"))
    .join("\n");
}

function filesContainingSecret(directory, secret) {
  const needle = Buffer.from(secret);
  return readAllFiles(directory)
    .filter((file) => readFileSync(file).includes(needle))
    .map((file) => file.slice(directory.length + 1));
}

function invalidEnvelope(marker) {
  return JSON.stringify({
    schemaVersion: 1,
    source: "ai",
    rawText: marker,
    actions: [{ type: "RUN_CODE", code: marker }],
  });
}

function validEnvelopeFor(text) {
  if (text === "retry this once") {
    return {
      schemaVersion: 1,
      source: "text",
      rawText: "model text should be replaced",
      actions: [{ type: "TRANSFORM", target: "$selected", rotate: [0, 10, 0] }],
    };
  }
  return {
    schemaVersion: 1,
    source: "text",
    rawText: "model text should be replaced",
    actions: [
      {
        type: "CREATE_OBJECT",
        objectType: "sphere",
        name: "Glass Orb",
        appearance: { opacity: 0.35 },
      },
      { type: "SHOW_EQUATIONS", target: "$last" },
    ],
  };
}

async function createMockGemini() {
  const state = {
    requests: [],
    retryCount: 0,
    endpoint: "",
    server: null,
  };

  const respond = (res, code, payload) => {
    const body = JSON.stringify(payload);
    res.writeHead(code, {
      "Content-Type": "application/json",
      "Content-Length": Buffer.byteLength(body),
    });
    res.end(body);
  };

  const geminiOutput = (text) => ({
    candidates: [{ content: { role: "model", parts: [{ text }] } }],
  });

  state.server = createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      let body = null;
      try {
        body = JSON.parse(raw);
      } catch {
        body = null;
      }
      state.requests.push({
        method: req.method,
        url: req.url,
        headers: req.headers,
        body,
        raw,
      });

      if (req.method !== "POST" || req.url !== `${ENDPOINT_SUFFIX}/models/${MODEL}:generateContent`) {
        respond(res, 404, { error: { code: 404, message: "unexpected path" } });
        return;
      }
      if (req.headers["x-goog-api-key"] !== API_KEY) {
        respond(res, 401, { error: { code: 401, message: "missing or wrong api key header" } });
        return;
      }

      let text = "";
      try {
        const userData = JSON.parse(body.contents[0].parts[0].text);
        text = String(userData.commandText ?? "");
      } catch {
        respond(res, 400, { error: { code: 400, message: "missing commandText data" } });
        return;
      }

      if (text === "retry this once") {
        state.retryCount += 1;
        if (state.retryCount === 1) {
          respond(res, 503, { error: { code: 503, message: "backend busy" } });
          return;
        }
        respond(res, 200, geminiOutput(JSON.stringify(validEnvelopeFor(text))));
        return;
      }
      if (text.startsWith("reject ")) {
        const marker = `RAW_INVALID_${text.replace(/\s+/g, "_")}`;
        respond(res, 200, geminiOutput(invalidEnvelope(marker)));
        return;
      }
      respond(res, 200, geminiOutput(JSON.stringify(validEnvelopeFor(text))));
    });
  });

  await new Promise((resolve, reject) => {
    state.server.once("error", reject);
    state.server.listen(0, "127.0.0.1", resolve);
  });
  const address = state.server.address();
  state.endpoint = `http://127.0.0.1:${address.port}${ENDPOINT_SUFFIX}`;
  return state;
}

async function main() {
  const work = mkdtempSync(join(tmpdir(), "jervis-phase8-"));
  const dataDir = join(work, "data");
  const logDir = join(work, "logs");
  const missingDir = join(work, "missing");
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(logDir, { recursive: true });
  mkdirSync(join(missingDir, "data"), { recursive: true });
  mkdirSync(join(missingDir, "logs"), { recursive: true });

  const credentialTarget = `JERVIS:phase8-acceptance-${process.pid}-${Date.now()}`;
  const mock = await createMockGemini();
  globalThis.mockEndpoint = mock.endpoint;
  let core = null;
  let client = null;
  let credentialStored = false;

  try {
    console.log("Building jervis-core and jervis-cred…");
    await buildGo(coreBin, "./cmd/jervis-core");
    await buildGo(credBin, "./cmd/jervis-cred");

    // 1. Windows Credential Manager round-trip via stdin only.
    const missingCred = await runCred(["status", credentialTarget]);
    assert.equal(missingCred.code, 0, missingCred.stderr);
    assert.equal(missingCred.stdout.trim(), "missing");
    const setCred = await runCred(["set", credentialTarget], `${API_KEY}\n`);
    assert.equal(setCred.code, 0, setCred.stderr);
    assert.equal(setCred.stdout.trim(), "stored");
    assert.ok(!setCred.stdout.includes(API_KEY) && !setCred.stderr.includes(API_KEY));
    credentialStored = true;
    const presentCred = await runCred(["status", credentialTarget]);
    assert.equal(presentCred.stdout.trim(), "present");
    assert.ok(!presentCred.stdout.includes(API_KEY));
    pass("credential stored through stdin in Windows Credential Manager", "secret never printed");

    // 2. Real core with mock Gemini endpoint and patched provider config.
    core = startCore({ dataDir, logDir, credentialTarget });
    let ready = await core.ready;
    client = await connect(ready.url);
    let status = (await client.waitEvent("status")).data;
    assert.equal(status.online, false);
    // aiEnabled is optional on the wire for older-core compatibility; false is
    // the documented fallback when omitted.
    assert.ok(!status.aiEnabled);
    assert.equal(status.aiStatus, "disabled");
    pass("online AI is disabled by default in status", "aiStatus=disabled");

    const beforeDisabled = mock.requests.length;
    let disabled = await client.call("ai.interpret", { text: "frobnicate before enabling", sceneSummary: SUMMARY });
    assert.equal(disabled.status, "disabled");
    assert.ok(disabled.message.toLowerCase().includes("disabled"));
    assert.equal(disabled.commands, undefined);
    assert.equal(mock.requests.length, beforeDisabled);
    pass("disabled ai.interpret returns offline without calling Gemini");

    const initialSettings = await client.call("settings.get");
    assert.equal(initialSettings.settings.onlineAI, false);

    // 3. Opt in at runtime; the core broadcasts the new status for the top bar.
    const enabled = await client.call("settings.set", { onlineAI: true });
    assert.equal(enabled.settings.onlineAI, true);
    status = (await client.waitEvent("status")).data;
    assert.equal(status.aiEnabled, true);
    assert.equal(status.online, true);
    assert.equal(status.aiStatus, "ready");
    pass("opting in broadcasts ready online-AI status", "online=true aiStatus=ready");

    // 4. Complex phrasing -> real Gemini request shape -> validated envelope.
    const complexText = "frobnicate the cube into a glass ornament";
    const complexResult = await client.call("ai.interpret", {
      text: complexText,
      sceneSummary: SUMMARY,
    });
    assert.equal(complexResult.status, "ok");
    assert.equal(complexResult.message, "");
    assert.equal(complexResult.commands.source, "ai");
    assert.equal(complexResult.commands.rawText, complexText);
    assert.equal(complexResult.commands.actions[0].type, "CREATE_OBJECT");
    assert.equal(complexResult.commands.actions[0].objectType, "sphere");
    assert.equal(complexResult.commands.actions[1].type, "SHOW_EQUATIONS");
    assert.equal(mock.requests.length, beforeDisabled + 1);

    const geminiReq = mock.requests.at(-1);
    assert.equal(geminiReq.headers["x-goog-api-key"], API_KEY);
    assert.ok(!geminiReq.url.includes(API_KEY), "API key leaked into URL");
    assert.ok(!geminiReq.raw.includes(API_KEY), "API key leaked into request body");
    const config = geminiReq.body.generationConfig;
    assert.equal(config.temperature, TEMPERATURE);
    assert.equal(config.responseMimeType, "application/json");
    assert.equal(typeof config.responseJsonSchema, "object");
    assert.ok(config.responseJsonSchema.properties.actions.items.$ref);
    assert.ok(config.responseJsonSchema.$defs.CreateObjectAction);
    assert.ok(config.responseJsonSchema.$defs.ExplainObjectAction);
    assert.ok(config.responseJsonSchema.$defs.ShowEquationsAction);
    const systemPrompt = geminiReq.body.systemInstruction.parts[0].text;
    assert.ok(systemPrompt.includes("OBJECT REGISTRY:"));
    assert.ok(systemPrompt.includes("COMMAND JSON SCHEMA:"));
    assert.ok(systemPrompt.includes("Never output code"));
    assert.ok(systemPrompt.includes("CLARIFY"));
    assert.ok(systemPrompt.includes(SUMMARY));
    assert.ok(!systemPrompt.includes("frobnicate"), "user command text leaked into system prompt");
    assert.equal(
      geminiReq.body.contents[0].parts[0].text,
      JSON.stringify({ commandText: complexText }),
    );
    const afterComplex = (await client.waitEvent("status")).data;
    assert.equal(afterComplex.aiStatus, "ready");
    pass(
      "complex phrasing returns a normalized validated CommandEnvelope",
      `${complexResult.commands.actions.length} actions; schema+registry prompt verified`,
    );
    pass(
      "Gemini request uses responseJsonSchema, configured model/temperature and header auth",
      `model=${MODEL} temperature=${TEMPERATURE}`,
    );

    // 5. One transient failure is retried once with backoff, then succeeds.
    const retryStarted = Date.now();
    const retryResult = await client.call("ai.interpret", {
      text: "retry this once",
      sceneSummary: SUMMARY,
    });
    const retryElapsed = Date.now() - retryStarted;
    assert.equal(retryResult.status, "ok");
    assert.equal(retryResult.commands.actions[0].type, "TRANSFORM");
    assert.equal(mock.retryCount, 2);
    assert.ok(retryElapsed >= 200, `retry backoff too short: ${retryElapsed}ms`);
    await client.waitEvent("status");
    pass("transient Gemini failure retried once with backoff", `elapsed=${retryElapsed}ms`);

    // 6. Invalid output is rejected with the friendly message; raw output stays local.
    const invalidTexts = ["reject one", "reject two", "reject three"];
    for (let index = 0; index < invalidTexts.length; index += 1) {
      const text = invalidTexts[index];
      const result = await client.call("ai.interpret", { text, sceneSummary: SUMMARY });
      assert.equal(result.status, "invalid");
      assert.equal(result.message, "I didn't understand that.");
      assert.equal(result.commands, undefined);
      assert.ok(!JSON.stringify(result).includes("RAW_INVALID_"), "raw output leaked to caller");
      assert.ok(!JSON.stringify(result).includes("RUN_CODE"));
      const broadcast = (await client.waitEvent("status")).data;
      if (index < invalidTexts.length - 1) {
        assert.equal(broadcast.online, true);
        assert.equal(broadcast.aiStatus, "ready");
      } else {
        assert.equal(broadcast.online, false);
        assert.equal(broadcast.aiEnabled, true);
        assert.equal(broadcast.aiStatus, "offline");
      }
    }
    pass(
      "invalid Gemini output is rejected with a short message",
      "raw RUN_CODE output not exposed",
    );

    // 7. Circuit breaker: status broadcast offline, provider skipped, fallback message.
    const afterRejects = mock.requests.length;
    const blocked = await client.call("ai.interpret", {
      text: "blocked by breaker",
      sceneSummary: SUMMARY,
    });
    assert.equal(blocked.status, "unavailable");
    assert.equal(blocked.message, "I couldn't reach Gemini, using offline commands.");
    assert.ok(!/stack|at\s+\w+\.go|RAW_INVALID_/.test(blocked.message));
    assert.equal(mock.requests.length, afterRejects, "circuit breaker still called Gemini");
    const offlineStatus = (await client.waitEvent("status")).data;
    assert.equal(offlineStatus.online, false);
    assert.equal(offlineStatus.aiEnabled, true);
    assert.equal(offlineStatus.aiStatus, "offline");
    pass("circuit breaker opens after repeated failures and broadcasts offline", "provider skipped");

    // 8. Local audit log mirrors what was sent and came back, without the key.
    const logResult = await client.call("ai.log", { limit: 10 });
    assert.equal(logResult.entries.length, 5);
    const [newest, secondNewest, thirdNewest, retryEntry, firstEntry] = logResult.entries;
    assert.equal(newest.text, "reject three");
    assert.equal(newest.status, "invalid");
    assert.equal(newest.message, "I didn't understand that.");
    assert.equal(newest.rawOutput, invalidEnvelope("RAW_INVALID_reject_three"));
    assert.equal(secondNewest.text, "reject two");
    assert.equal(thirdNewest.text, "reject one");
    assert.equal(retryEntry.text, "retry this once");
    assert.equal(retryEntry.status, "ok");
    assert.equal(firstEntry.text, complexText);
    assert.equal(firstEntry.status, "ok");
    assert.equal(firstEntry.sceneSummary, SUMMARY);
    assert.ok(firstEntry.rawOutput.includes("Glass Orb"));
    for (const entry of logResult.entries) {
      assert.ok(entry.id > 0);
      assert.ok(!Number.isNaN(Date.parse(entry.at)));
      assert.equal(entry.sceneSummary, SUMMARY);
      assert.ok(Buffer.byteLength(entry.sceneSummary, "utf8") <= 2048);
      assert.ok(!JSON.stringify(entry).includes(API_KEY), "API key leaked into audit log");
    }
    const invalidLimit = await client
      .call("ai.log", { limit: 51 })
      .then(() => null)
      .catch((error) => error);
    assert.ok(invalidLimit, "ai.log accepted an out-of-range limit");
    pass("local ai.log shows what was sent and raw rejected output", "newest first; no key");

    // 9. Stop and inspect files/logs for key leaks.
    client.socket.close();
    const firstCoreOutput = `${core.stdout()}\n${core.stderr()}`;
    await stopCore(core);
    core = null;

    const logText = readTextFiles(logDir);
    assert.ok(logText.length > 0, "core wrote no logs");
    assert.ok(!firstCoreOutput.includes(API_KEY), "API key leaked into core process output");
    assert.ok(!logText.includes(API_KEY), "API key leaked into logs");
    assert.ok(!logText.includes(TOKEN), "launch token leaked into logs");
    const leakedFiles = filesContainingSecret(work, API_KEY);
    assert.deepEqual(leakedFiles, [], `API key found in files: ${leakedFiles.join(", ")}`);
    pass("logs and SQLite data contain neither the key nor the token");

    // 10. Restart with the persisted opt-in but no credential: graceful offline.
    const beforeUnconfigured = mock.requests.length;
    core = startCore({ dataDir, logDir, credentialTarget: `JERVIS:phase8-missing-${process.pid}` });
    ready = await core.ready;
    client = await connect(ready.url);
    status = (await client.waitEvent("status")).data;
    assert.equal(status.aiEnabled, true, "onlineAI opt-in did not persist");
    assert.equal(status.online, false);
    assert.equal(status.aiStatus, "offline");
    const unconfigured = await client.call("ai.interpret", {
      text: "explain the cube",
      sceneSummary: SUMMARY,
    });
    assert.equal(unconfigured.status, "unavailable");
    assert.equal(unconfigured.message, "I couldn't reach Gemini, using offline commands.");
    assert.equal(mock.requests.length, beforeUnconfigured, "unconfigured core called Gemini");
    const persisted = await client.call("settings.get");
    assert.equal(persisted.settings.onlineAI, true);
    pass("restart keeps the opt-in and degrades to offline without a key");

    client.socket.close();
    await stopCore(core);
    core = null;
    const logsAfter = readTextFiles(logDir);
    assert.ok(!logsAfter.includes(API_KEY), "API key leaked into logs after restart");
    assert.ok(
      logsAfter.includes("online AI provider offline") || logsAfter.includes("online AI provider not configured"),
      "missing-key offline reason was not logged",
    );
    const restartLeaks = filesContainingSecret(work, API_KEY);
    assert.deepEqual(restartLeaks, [], `API key found in files: ${restartLeaks.join(", ")}`);

    // 11. Remove the test credential and confirm it is gone.
    const deleted = await runCred(["delete", credentialTarget]);
    assert.equal(deleted.code, 0, deleted.stderr);
    assert.equal(deleted.stdout.trim(), "deleted");
    credentialStored = false;
    const afterDelete = await runCred(["status", credentialTarget]);
    assert.equal(afterDelete.code, 0, afterDelete.stderr);
    assert.equal(afterDelete.stdout.trim(), "missing");
    assert.ok(!deleted.stdout.includes(API_KEY));
    pass("test credential deleted from Windows Credential Manager");

    console.log(`\nPhase 8 acceptance passed (${checks.length} checks).`);
  } finally {
    try {
      client?.socket?.close();
    } catch {}
    try {
      await stopCore(core);
    } catch {}
    if (credentialStored) {
      try {
        await runCred(["delete", credentialTarget]);
      } catch {}
    }
    await new Promise((resolve) => mock.server.close(resolve));
    rmSync(work, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(`\nPhase 8 acceptance failed: ${error.stack ?? error.message}`);
  process.exitCode = 1;
});
