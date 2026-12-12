# Models

Bundled or once-downloaded model files live here at build time:

| File | Used by | Phase |
| --- | --- | --- |
| `hey-jervis.onnx` | openWakeWord | 7 |
| `vosk-model-small-en-us/` | Vosk grammar STT | 7 |
| `ggml-base.en.bin` | whisper.cpp free dictation | 7 |
| `hand_landmarker.task` | MediaPipe Hand Landmarker | 6 |

Nothing in this folder is committed (see `.gitignore`); `tools/download-models.mjs`
will fetch and verify them when the corresponding phase lands.
