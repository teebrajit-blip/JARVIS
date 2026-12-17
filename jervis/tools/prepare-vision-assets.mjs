#!/usr/bin/env node
// Copy the MediaPipe WASM runtime and, when present, the Hand Landmarker model
// into apps/desktop/public/mediapipe so Vite bundles them locally. Nothing here
// is committed: wasm comes from node_modules and the model is downloaded once.
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const desktop = join(root, "apps", "desktop");
const sourceWasm = join(desktop, "node_modules", "@mediapipe", "tasks-vision", "wasm");
const publicDir = join(desktop, "public", "mediapipe");
const targetWasm = join(publicDir, "wasm");
const modelSource = join(root, "models", "hand_landmarker.task");
const modelTarget = join(publicDir, "hand_landmarker.task");

if (!existsSync(sourceWasm)) {
  console.error("MediaPipe WASM files were not found. Run pnpm install first.");
  process.exit(1);
}

mkdirSync(targetWasm, { recursive: true });
for (const entry of readdirSync(sourceWasm)) {
  if (!/\.(js|wasm)$/.test(entry)) continue;
  const from = join(sourceWasm, entry);
  const to = join(targetWasm, entry);
  if (!existsSync(to) || statSync(from).mtimeMs > statSync(to).mtimeMs) {
    copyFileSync(from, to);
  }
}
console.log("Prepared MediaPipe WASM runtime in apps/desktop/public/mediapipe/wasm");

if (existsSync(modelSource) && statSync(modelSource).size > 0) {
  if (!existsSync(modelTarget) || statSync(modelSource).mtimeMs > statSync(modelTarget).mtimeMs) {
    copyFileSync(modelSource, modelTarget);
  }
  console.log(
    `Bundled Hand Landmarker model (${(statSync(modelTarget).size / 1024 / 1024).toFixed(1)} MB)`,
  );
} else {
  if (existsSync(modelTarget)) rmSync(modelTarget);
  console.log(
    'Hand Landmarker model not found in models/hand_landmarker.task — camera gesture control ' +
      'will report a missing-model error until you run "pnpm models". Simulated hand traces work without it.',
  );
}
