# ADR 0007 — Phase 7 voice pipeline and assistant overlay

- **Status:** accepted
- **Date:** 2026-12-16
- **Phase:** 7 (voice, wake word, assistant overlay, text-to-speech)
- **Related invariants:** 1 (AI never mutates the scene directly), 3 (every
  change is a command and undoable), 5 (validate at every trust boundary),
  6 (offline-first, local-by-default), 7 (idle audio stays in memory), 9 (one
  process owns the microphone)

## Context

Phase 7's gate is the first-milestone voice path: "Hey Jervis, create a Möbius
band", then "save this creation", working end to end. The architecture
(sections 10–15 and 18–21) requires that the Go core own microphone capture, VAD,
wake detection, speech recognition and speech output; that idle audio never be
written to disk or uploaded; that STT run only after a wake phrase; that
transcripts be debug-only in logs; that the assistant follow
`IDLE -> LISTENING -> PROCESSING -> SPEAKING -> IDLE` with `ERROR` reachable from
every state; that a wake word or a configurable global hotkey raise a compact
overlay; and that the shell start hidden in the tray, supervise the sidecar and
shut down cleanly.

Choices left open by the architecture:

- which wake-word and STT engines to use for the first milestone and how to load
  them without making the app depend on large downloads;
- where the frontend/Go boundary sits for transcripts, replies and state;
- how the overlay is created, shown and kept in sync with the main window;
- how "save this creation" enters the deterministic command path;
- how barge-in and TTS cancellation work across processes;
- how the whole path can be verified without a physical microphone.

## Decision

1. **The core owns audio; the frontend never sees samples.** `internal/voice`
   exposes `Capture`, `Recognizer` and `Speaker` interfaces and a `Service` that
   owns the FSM, a fixed-size in-memory pre-roll ring, wake matching, VAD-gated
   grammar recognition, timeouts and barge-in cancellation. Audio frames are read
   into small `[]int16` slices, copied into the pre-roll only while idle, and
   dropped after recognition. Nothing is written to disk, uploaded or logged.
   The only audio-related value that leaves the process is a final transcript,
   through the existing WebSocket IPC.

2. **Recognition is a local grammar, not a cloud model.** A Vosk grammar
   recognizer is loaded from `libvosk.dll` via `syscall` and a small English
   model directory. Dynamic loading keeps cgo and a hard link-time dependency out
   of the build: when the DLL or model is missing, `Start` still succeeds and
   reports `microphone`/`wakeWord` as unavailable with a clear reason. The call
   itself goes through a tiny `amd64` assembly trampoline: Go's
   `syscall.Proc.Call` runs foreign code on the M's system stack without the
   Windows x64 16-byte stack alignment, which makes the MinGW-built library
   fault inside the loader. The trampoline grows the goroutine stack, aligns
   `SP`, provides shadow space and passes the `float` sample rate in `XMM1`. The
   wake phrase is matched against Vosk partial results (the same runtime as
   STT), with spelling variants such as "Hey Jarvis" accepted. The stock
   openWakeWord bundle only ships a "hey jarvis" ONNX model and would add a
   second runtime; the grammar path keeps the phrase configurable and the memory
   budget small. A dedicated openWakeWord adapter can replace it later without
   changing the IPC contract.

3. **The pipeline is a ring buffer with explicit states.** While idle, frames
   are appended to the pre-roll ring and partial recognizer results are checked
   for the configured wake phrase. A match emits `event:wake` (and a `wake`
   control line on stdout for the shell), transitions to `LISTENING` and starts a
   new recognizer with the wake words removed from the pre-roll so the command
   is recognised from its first phoneme. A VAD threshold gates acceptance;
   silence after the configured window returns to `IDLE` without a transcript.
   A final result transitions to `PROCESSING`, emits `event:transcript`, and the
   frontend decides what it means.

4. **The assistant FSM is a pure package.** `@jervis/assistant` contains the
   state machine, the pure `assistantIndicator`, the bounded conversation log,
   the TTS queue reducer, wake-phrase stripping, save-intent detection and
   `parseAssistantIntent`. It has no React, Tauri or Go imports, so every rule is
   tested headlessly. The core mirrors the same states and emits
   `event:voice-state`; the frontend synchronises its store from those events
   rather than inventing a second state machine. `ERROR` is reachable from every
   state; barge-in is only valid while `SPEAKING`.

5. **One controller window, one mirror overlay.** The main window owns the scene,
   the command engine and the save pipeline. The overlay is a separate frameless,
   transparent, always-on-top Tauri webview that loads the same bundle; the
   window label selects `AssistantOverlay` instead of `App`. The overlay attaches
   with `controller: false`, mirrors the FSM and conversation, and forwards typed
   commands as an `assistant:command` shell event; the main window executes them
   and publishes `assistant:reply`. Audio still arrives only from the core. This
   avoids two windows racing to mutate the scene or register the global hotkey.
   The overlay is created lazily on the first wake/hotkey/tray activation, and
   the shell stores a pending activation so a wake that arrives before the
   webview is ready is drained by `assistant_take_activation`.

6. **"Save this creation" is a project intent.** The local scene grammar does not
   cover project lifecycle, so `parseAssistantIntent` classifies save/help/dismiss
   phrases before handing everything else to `useSceneStore.run`. A save intent
   calls the existing `useProjectStore.save()` flow (the same code path as
   **Save** and Ctrl+S), optionally renames, and replies with the resulting
   status. It never writes project files from the frontend directly, and it never
   bypasses the validated storage IPC.

7. **Speech uses the operating system first.** Windows TTS goes through
   PowerShell `System.Speech` with the text passed on stdin, so command lines,
   logs and process listings never contain the reply. A fake speaker keeps tests
   deterministic, and `voice.speak` reports `queued: false` with a reason when TTS
   is disabled or unavailable. Barge-in calls `Speaker.Stop` and returns the FSM
   to `LISTENING`; the TTS queue reducer drops queued utterances that are
   interrupted.

8. **Settings are typed, validated and reloadable.** `internal/settings` stores
   one versioned `VoiceSettings` object under `voice.settings` in the existing
   key/value table, migrates older/partial objects, validates ranges and the
   wake phrase/hotkey shape, and notifies subscribers. `settings.get` and
   `settings.set` accept both the typed object and the phase 1 key/value form.
   The frontend applies the persisted hotkey and autostart preference from the
   main window only.

9. **Verification is deterministic without hardware.** `-voice-fixture` (or
   `JERVIS_VOICE_FIXTURE`) swaps the capture and recognizer for scripted
   utterances while the real `Service`, ring buffer, FSM, IPC and shell protocol
   run unchanged. `tools/verify-phase7.mjs` starts the built core with a fixture,
   proves wake → two final transcripts → `voice.speak` → settings persistence
   across a restart, and asserts that transcript text never appears in logs or on
   the shell control pipe. Real Windows capture uses `winmm` `waveIn*` and
   resamples 48 kHz to 16 kHz; real Vosk/TTS assets are optional and git-ignored.

10. **The viewport renders on demand.** The main window stays alive while
    hidden in the tray, because it is the only controller. A WebGL loop that
    repainted every animation frame kept two WebView2 processes busy (about 45%
    of one core) even with no visible window, breaking the idle-CPU target.
    `SceneView` now schedules an animation frame only when the document, camera,
    highlight or size changes, or while OrbitControls damping is still moving;
    the frame itself stops rescheduling once the scene is idle. An idle or hidden
    window runs no animation callback and issues no draw calls, while drags,
    gestures and exports still repaint immediately.

## Consequences

- The assistant path is fully offline. Failed or missing models degrade to text
  input and a clear status rather than blocking startup.
- The core has no cgo dependency and the release build does not need Vosk or a
  model to compile. `pnpm models:voice` fetches the native library and model for
  live use; `models/` stays out of version control.
- Because the overlay does not execute commands, the main window must remain
  alive while hidden. Closing any window hides it to the tray; Quit is explicit.
  The overlay therefore always has a controller to forward to.
- The stock Vosk model recognises "hey jarvis" better than "hey jervis"; the
  matcher accepts both spellings and the wake phrase is configurable, but live
  recognition quality is bounded by the small model.
- The dynamic binding was exercised on this machine against the Vosk wheel's
  `libvosk.dll` and `vosk-model-small-en-us-0.15`: a synthesized "hey jervis
  create a mobius band" WAV decoded to "hey jervis create mobius band" through
  the grammar recognizer (`go test ./internal/voice -run
  TestVoskRecognizesSampleWAV` with `JERVIS_VOSK_LIB`/`_MODEL`/`_SAMPLE` set).
  The test skips when those optional assets are absent.
- Idle CPU and memory are dominated by the Vosk recognizer and the WinMM capture
  thread. The pipeline runs one frame loop and one recognizer; there is no
  per-frame allocation of documents or IPC traffic while idle.
- Real microphone quality, accented speech, far-field wake detection and TTS
  voice selection cannot be hardware-verified in this environment. The
  verification record documents that limit and uses the fixture path plus unit
  tests for the real orchestration.

## Alternatives considered

| Alternative | Why not (now) |
| --- | --- |
| Capture audio in the frontend with `getUserMedia` | Violates the architecture's core ownership, exposes samples to the webview and duplicates device permissions in two windows. |
| Send audio to a cloud STT service | Breaks offline-first and the privacy invariant that idle audio never leaves the device. |
| Bundle openWakeWord v0.5.1 as the only wake detector | Its stock assets are "hey jarvis" only and add a second inference runtime; Vosk partial matching reuses the STT runtime and keeps the phrase configurable. |
| Run STT continuously | Wastes CPU and violates "STT only after wake"; partial results are used only to detect the wake phrase. |
| Execute voice commands in the overlay window | Two webviews would race on the scene, history and autosave. The main window is the single controller. |
| Create the overlay window at startup | Costs memory while idle and flashes a window the user did not ask for; lazy creation is cheap enough for the <500 ms target. |
| Put TTS text on the PowerShell command line | Leaks replies into process listings and logs; stdin keeps it in memory. |
| Treat "save this creation" as a scene command | The scene grammar has no project lifecycle; routing it through `useProjectStore.save()` reuses atomic saves, backups and the SQLite index. |
| Require a microphone to run the acceptance suite | CI and headless verification need a deterministic path; the fixture exercises the real orchestrator. |
