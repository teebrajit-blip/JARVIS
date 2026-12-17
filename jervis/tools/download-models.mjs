#!/usr/bin/env node
// Fetch optional local models. Phase 6 needs the MediaPipe Hand Landmarker;
// phase 7 voice models (Vosk grammar STT + libvosk) are large and optional.
// Files are stored under models/ and never committed.
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const modelsDir = join(root, "models");
mkdirSync(modelsDir, { recursive: true });

const args = new Set(process.argv.slice(2));
const withVoice = args.has("--voice") || process.env.JERVIS_VOICE_MODELS === "1";

const HAND_URL =
  process.env.JERVIS_HAND_MODEL_URL ??
  "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task";
const VOSK_MODEL_URL =
  process.env.JERVIS_VOSK_MODEL_URL ??
  "https://alphacephei.com/vosk/models/vosk-model-small-en-us-0.15.zip";
const VOSK_VERSION = process.env.JERVIS_VOSK_VERSION ?? "0.3.45";

async function download(url, target) {
  const response = await fetch(url);
  if (!response.ok || !response.body) {
    throw new Error(`Download failed: HTTP ${response.status} from ${url}`);
  }
  await pipeline(response.body, createWriteStream(target));
}

function run(command, commandArgs) {
  const result = spawnSync(command, commandArgs, { stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} exited with ${result.status}`);
}

function extract(zip, destination) {
  mkdirSync(destination, { recursive: true });
  if (process.platform === "win32") {
    // Expand-Archive only accepts a .zip suffix, so stage a copy when the
    // source is a .whl (which is just a zip archive).
    const source = zip.toLowerCase().endsWith(".zip")
      ? zip
      : join(dirname(zip), `${Date.now()}-${zip.split(/[\\/]/).at(-1)}.zip`);
    if (source !== zip) copyFileSync(zip, source);
    try {
      run("powershell.exe", [
        "-NoProfile",
        "-Command",
        `Expand-Archive -LiteralPath '${source.replaceAll("'", "''")}' -DestinationPath '${destination.replaceAll("'", "''")}' -Force`,
      ]);
    } finally {
      if (source !== zip) rmSync(source, { force: true });
    }
    return;
  }
  run("unzip", ["-o", zip, "-d", destination]);
}

function findFile(directory, name) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      const found = findFile(path, name);
      if (found) return found;
    } else if (entry.name.toLowerCase() === name.toLowerCase()) {
      return path;
    }
  }
  return null;
}

const handTarget = join(modelsDir, "hand_landmarker.task");
if (existsSync(handTarget) && statSync(handTarget).size > 0) {
  console.log(`models/hand_landmarker.task already present (${statSync(handTarget).size} bytes).`);
} else {
  console.log("Downloading MediaPipe Hand Landmarker model…");
  await download(HAND_URL, handTarget);
  console.log(`Saved models/hand_landmarker.task (${statSync(handTarget).size} bytes).`);
}

if (!withVoice) {
  console.log(
    "Voice models are optional and large. Run `pnpm models:voice` to fetch Vosk + libvosk for phase 7.",
  );
} else {
  const cache = join(modelsDir, ".cache");
  mkdirSync(cache, { recursive: true });

  const modelDir = join(modelsDir, "vosk-model-small-en-us-0.15");
  if (existsSync(modelDir)) {
    console.log("models/vosk-model-small-en-us-0.15 already present.");
  } else {
    const zip = join(cache, "vosk-model-small-en-us-0.15.zip");
    console.log("Downloading Vosk small English model (~40 MB)…");
    await download(VOSK_MODEL_URL, zip);
    extract(zip, modelsDir);
    rmSync(zip, { force: true });
    console.log(`Saved models/vosk-model-small-en-us-0.15 (${statSync(modelDir).size} bytes).`);
  }

  const libraryTarget = join(modelsDir, "libvosk.dll");
  if (existsSync(libraryTarget)) {
    console.log(`models/libvosk.dll already present (${statSync(libraryTarget).size} bytes).`);
  } else {
    console.log(`Resolving vosk ${VOSK_VERSION} Windows wheel from PyPI…`);
    const response = await fetch(`https://pypi.org/pypi/vosk/${VOSK_VERSION}/json`);
    if (!response.ok) throw new Error(`PyPI lookup failed: HTTP ${response.status}`);
    const metadata = await response.json();
    const wheel = (metadata.urls ?? []).find(
      (entry) => entry.filename?.includes("win_amd64") && entry.filename?.endsWith(".whl"),
    );
    if (!wheel) throw new Error(`No Windows wheel found for vosk ${VOSK_VERSION}`);
    const wheelPath = join(cache, wheel.filename);
    console.log(`Downloading ${wheel.filename}…`);
    await download(wheel.url, wheelPath);
    const extracted = join(cache, "vosk-wheel");
    extract(wheelPath, extracted);
    const dll = findFile(extracted, "libvosk.dll");
    if (!dll) throw new Error("libvosk.dll was not found inside the Vosk wheel");
    copyFileSync(dll, libraryTarget);
    // libvosk is linked against the MinGW runtime that ships in the same wheel.
    // The core loads the library with LOAD_WITH_ALTERED_SEARCH_PATH, so these
    // siblings are found when they sit next to libvosk.dll.
    const runtimes = ["libgcc_s_seh-1.dll", "libstdc++-6.dll", "libwinpthread-1.dll"];
    const copied = [];
    for (const name of runtimes) {
      const source = findFile(extracted, name);
      if (!source) continue;
      copyFileSync(source, join(modelsDir, name));
      copied.push(name);
    }
    rmSync(wheelPath, { force: true });
    rmSync(extracted, { recursive: true, force: true });
    rmSync(cache, { recursive: true, force: true });
    console.log(
      `Saved models/libvosk.dll (${statSync(libraryTarget).size} bytes)` +
        (copied.length ? ` with ${copied.join(", ")}` : "") +
        ".",
    );
  }

  console.log(
    "Optional: set JERVIS_VOSK_LIB or JERVIS_VOSK_MODEL to override the paths, then restart Jervis.",
  );
}
