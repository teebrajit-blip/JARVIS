#!/usr/bin/env node
// Dev harness: build and start the Go core, read its ready line, then start
// Vite with the endpoint and token injected as environment variables.
//
// This is the browser-only equivalent of what the Tauri shell does in a
// packaged build. `pnpm dev` is the one command needed to try phase 1.

import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const isWindows = process.platform === "win32";
const coreBin = join(root, "core", "bin", isWindows ? "jervis-core.exe" : "jervis-core");
const port = process.env.JERVIS_DEV_PORT ?? "7900";
const token = process.env.JERVIS_DEV_TOKEN ?? "dev-token";

const children = new Set();
let shuttingDown = false;

function track(child) {
  children.add(child);
  child.on("exit", () => children.delete(child));
  return child;
}

function run(command, args, options) {
  return new Promise((resolve, reject) => {
    const child = track(
      spawn(command, args, { stdio: options?.stdio ?? "inherit", cwd: options?.cwd, env: options?.env }),
    );
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`${command} exited with ${code}`))));
  });
}

function killTree(child) {
  if (!child || child.exitCode !== null) return;
  if (isWindows) {
    spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
  } else {
    child.kill("SIGTERM");
  }
}

function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of children) killTree(child);
  setTimeout(() => process.exit(code), 300);
}

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));

async function main() {
  console.log("[dev] building the Go core…");
  mkdirSync(join(root, "core", "bin"), { recursive: true });
  mkdirSync(join(root, "logs"), { recursive: true });
  await run("go", ["build", "-buildvcs=false", "-o", coreBin, "./cmd/jervis-core"], {
    cwd: join(root, "core"),
  });

  console.log(`[dev] starting core on 127.0.0.1:${port}`);
  const core = track(
    spawn(
      coreBin,
      ["-dev", "-port", port, "-token", token, "-log-dir", join(root, "logs")],
      { cwd: root, stdio: ["ignore", "pipe", "inherit"] },
    ),
  );

  const ready = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("core did not become ready in 10 s")), 10_000);
    const lines = createInterface({ input: core.stdout });
    lines.on("line", (line) => {
      try {
        const message = JSON.parse(line);
        if (message.event === "ready") {
          clearTimeout(timer);
          lines.close();
          resolve(message);
        }
      } catch {
        // ignore non-JSON stdout
      }
    });
    core.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`core exited before becoming ready (code ${code})`));
    });
  });

  console.log(`[dev] core ready at ${ready.url} (token hidden)`);

  const vite = track(
    spawn(isWindows ? "pnpm.cmd" : "pnpm", ["--filter", "@jervis/desktop", "dev"], {
      cwd: root,
      stdio: "inherit",
      shell: isWindows,
      env: {
        ...process.env,
        VITE_JERVIS_CORE_URL: ready.url,
        VITE_JERVIS_CORE_TOKEN: ready.token,
      },
    }),
  );

  core.on("exit", (code) => {
    if (!shuttingDown) {
      console.error(`[dev] core exited unexpectedly (code ${code})`);
      shutdown(1);
    }
  });

  vite.on("exit", (code) => shutdown(code ?? 0));
}

main().catch((error) => {
  console.error("[dev]", error.message);
  shutdown(1);
});
