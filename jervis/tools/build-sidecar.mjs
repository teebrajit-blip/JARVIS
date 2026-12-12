#!/usr/bin/env node
// Build the Go core for the host target and copy it where Tauri expects an
// external binary: apps/desktop/src-tauri/binaries/jervis-core-<triple><ext>.
//
// Run before `pnpm tauri build`, or once after checkout for `pnpm tauri dev`.

import { spawn } from "node:child_process";
import { copyFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const isWindows = process.platform === "win32";

function hostTriple() {
  if (process.env.TAURI_ENV_TARGET_TRIPLE) return process.env.TAURI_ENV_TARGET_TRIPLE;
  const arch = process.arch === "arm64" ? "aarch64" : process.arch === "ia32" ? "i686" : "x86_64";
  if (process.platform === "win32") return `${arch}-pc-windows-msvc`;
  if (process.platform === "darwin") return `${arch}-apple-darwin`;
  return `${arch}-unknown-linux-gnu`;
}

const triple = hostTriple();
const source = join(root, "core", "bin", isWindows ? "jervis-core.exe" : "jervis-core");
const targetDir = join(root, "apps", "desktop", "src-tauri", "binaries");
const target = join(targetDir, `jervis-core-${triple}${isWindows ? ".exe" : ""}`);

mkdirSync(targetDir, { recursive: true });

console.log(`[sidecar] building Go core for ${triple}…`);
await new Promise((resolve, reject) => {
  const child = spawn(
    "go",
    ["build", "-buildvcs=false", "-o", join(root, "core", "bin", isWindows ? "jervis-core.exe" : "jervis-core"), "./cmd/jervis-core"],
    { cwd: join(root, "core"), stdio: "inherit" },
  );
  child.on("error", reject);
  child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`go build exited with ${code}`))));
});

copyFileSync(source, target);
console.log(`[sidecar] copied to ${target.slice(root.length + 1)}`);
