# Models

Optional model files live here at runtime. Nothing in this folder is committed
(see `.gitignore`); a missing model only disables the feature that needs it.

| File | Used by | Phase |
| --- | --- | --- |
| `vosk-model-small-en-us-0.15/` | Vosk wake word + grammar STT | 7 |
| `libvosk.dll` | Vosk native runtime (loaded dynamically) | 7 |
| `hand_landmarker.task` | MediaPipe Hand Landmarker | 6 |
| `ggml-base.en.bin` | whisper.cpp free dictation (planned) | 8 |

## MediaPipe Hand Landmarker (phase 6)

Camera gesture control uses `hand_landmarker.task`. Download it once with:

```
pnpm models
```

This writes `models/hand_landmarker.task` (the official float16 task bundle,
~7.8 MB) from the MediaPipe storage bucket. `pnpm dev` and `pnpm build` run
`tools/prepare-vision-assets.mjs`, which copies the task file and the bundled
MediaPipe WASM runtime from `node_modules/@mediapipe/tasks-vision/wasm` into
`apps/desktop/public/mediapipe/`. Nothing from `public/mediapipe/` is committed.

Without the model the app still starts; enabling camera gesture control shows a
clear missing-model error and stops the camera. The **Simulate hand** button
replays recorded landmark traces through the same gesture engine and needs no
camera or model.

## Voice models (phase 7)

The core needs two optional pieces to recognise speech:

- `models/libvosk.dll` — the native Vosk runtime, loaded with `syscall` so a
  missing library never prevents Jervis from starting.
- `models/vosk-model-small-en-us-0.15/` — the small English model directory.

Fetch both once (about 50 MB) with:

```
pnpm models:voice
```

The script downloads the official model zip from `alphacephei.com` and extracts
`libvosk.dll` from the official PyPI wheel for the current platform. It accepts
`JERVIS_VOSK_MODEL_URL`, `JERVIS_VOSK_VERSION` and `JERVIS_HAND_MODEL_URL`
overrides for offline mirrors. The download cache under `models/.cache/` is
removed again afterwards.

Wake phrases are matched by the Vosk grammar recogniser (“Hey Jervis”, with
spelling variants such as “Hey Jarvis” tolerated). The stock openWakeWord ONNX
bundle was evaluated but only ships a “hey jarvis” model; using the grammar
recogniser keeps the wake word configurable and works with the same runtime and
memory budget. A dedicated openWakeWord adapter can be added later without
changing the IPC contract.

`JERVIS_MODELS_DIR` overrides the model directory (the core also checks next to
the executable and the user data directory). `JERVIS_VOSK_LIB` and
`JERVIS_VOSK_MODEL` override the two paths individually.

Without these files the assistant overlay still opens, status shows
`Mic unavailable`/`Wake off`, and the core logs a clear reason. Text commands
and the packaged fixture verification continue to work; only live microphone
recognition is disabled.
