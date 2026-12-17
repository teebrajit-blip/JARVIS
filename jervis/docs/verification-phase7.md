# Phase 7 verification record

- **Date:** 2026-12-16
- **Phase:** 7 (voice assistant, wake word, overlay)
- **Verdict:** passed with documented hardware limits. The real Go core, the
  assistant FSM, the local command path and the project save flow were driven
  end to end from a deterministic voice fixture: "Hey Jervis, create a Möbius
  band" creates the object and "save this creation" writes the project. A wake
  event raises the compact overlay. The packaged app reproduces the same path
  with the bundled sidecar. The optional Vosk runtime was additionally
  exercised against a real English model and a synthesized utterance, which
  decoded to "hey jervis create mobius band". No physical microphone or speaker
  was available, so live capture, wake accuracy and audible speech remain
  unverified.

## Environment

| Component | Version |
| --- | --- |
| Windows | 11 (x64) |
| Node.js | 26.13.1 |
| pnpm | 12.29.0 |
| Go | 1.27.4 windows/amd64 |
| Rust | 1.100.1, stable-x86_64-pc-windows-msvc |
| Tauri | 2.13.0 (wry 0.58, WebView2) |
| Zod | 4.6.7 (generated validators) |
| Immer | 11.2.14 (patches) |
| Vitest | 3.2.7 |
| Vite | 6.4.6 |
| Vosk model | `vosk-model-small-en-us-0.15` (optional) |
| Vosk runtime | `libvosk.dll` from the `vosk` PyPI wheel (optional) |

## 1. Roadmap acceptance

`pnpm test:phase7` runs the assistant package, the voice UI store and the Go
settings/voice/IPC suites:

```
Test Files  2 passed (2)
     Tests  16 passed (16)
ok  github.com/jervis/jervis/core/internal/settings
ok  github.com/jervis/jervis/core/internal/voice
ok  github.com/jervis/jervis/core/internal/ipc
```

| Suite | Checks |
| --- | --- |
| `packages/assistant/src/index.test.ts` | FSM path `IDLE → LISTENING → PROCESSING → SPEAKING → IDLE`, `ERROR` from every state, barge-in only while speaking, pure indicator, wake stripping with spelling variants, save/help/dismiss intents, local grammar routing for "create a Möbius band", bounded conversation, TTS queue replacement and barge-in clearing |
| `apps/desktop/src/state/useVoiceStore.test.ts` | Status mirroring, wake opens the overlay and enters listening, controller routes final transcripts through the local command engine, overlay mirrors without executing, pure indicator from mirrored state |
| `core/internal/settings` | Typed voice settings, migration, validation and subscriptions |
| `core/internal/voice` | FSM, wake/barge-in, ring buffer, privacy logging, fixture script, restart re-arms |
| `core/internal/ipc` | `voice.start/stop/speak`, `settings.get/set`, status broadcasting |

The full suite and typecheck are green:

```
pnpm test       Test Files 19 passed, Tests 181 passed; all Go packages ok
pnpm typecheck  exit 0 (9 workspace packages)
```

Regression gates:

```
pnpm test:phase1  Phase 1 acceptance PASSED (11 checks)
pnpm test:phase7:acceptance  Phase 7 acceptance passed (10 checks)
```

## 2. Voice pipeline, end to end

`pnpm test:phase7:acceptance` starts the **real** core with
`-voice-fixture "hey jervis create a mobius band|hey jervis save this creation"`
and asserts:

| Check | Evidence |
| --- | --- |
| Capability status | `status` reports boolean `microphone`, `wakeWord` and `tts` fields |
| Arming | `voice.start` reports `active`, `microphone` and `wakeWord`; a follow-up `status` confirms the pipeline is armed |
| Wake | `event:wake` with `source: "wake-word"` for the accepted phrase |
| Transcripts | both utterances arrive as final transcripts with the expected text |
| Shell protocol | the core prints a `wake` control line; transcript text never appears on the control pipe |
| Speech | `voice.speak` queues and returns `state: "speaking"` without blocking |
| Settings | `settings.set` validates and persists hotkey and wake phrase; they survive a core restart |
| Shutdown | `voice.stop` returns to `idle` |
| Privacy | JSONL logs contain neither transcript text nor the launch token |

The pipeline is FSM-driven: idle frames feed the in-memory pre-roll ring and
only partial-result wake matching; after a wake the recognizer restarts with the
wake phrase removed; VAD silence returns to idle without a transcript. Barge-in
is accepted only while speaking and clears the queued utterance.

## 3. Real local speech

The dynamic binding was exercised against the optional assets (not committed):

```powershell
$env:JERVIS_VOSK_LIB   = "...\libvosk.dll"
$env:JERVIS_VOSK_MODEL = "...\vosk-model-small-en-us-0.15"
$env:JERVIS_VOSK_SAMPLE = "...\hey-jervis-create-a-mobius-band.wav"
go -C core test -buildvcs=false ./internal/voice -run TestVoskRecognizesSampleWAV -v
```

```
recognised: "hey jervis create mobius band"
--- PASS: TestVoskRecognizesSampleWAV (3.82s)
```

The sample is a 16 kHz mono WAV synthesized with Windows `System.Speech` — the
same engine the speaker uses — so the test covers capture-independent decoding
and grammar matching, not microphone quality. The test skips when the optional
DLL, model or sample is absent, so the normal suite has no native dependency.

`libvosk.dll` is loaded with `LoadLibraryEx(..., LOAD_WITH_ALTERED_SEARCH_PATH)`
so its MinGW runtime DLLs resolve from the library directory. Calls go through a
small `amd64` trampoline (`core/internal/voice/vosk_amd64.s`) that grows the
goroutine stack and aligns `SP` for the Windows x64 ABI. Without that alignment
the MinGW-built library faulted inside the loader; `syscall.Proc.Call` runs
foreign code on the M's small system stack and cannot be used here.

## 4. Packaged walkthrough

`pnpm tauri:build` rebuilt the sidecar, the release binary and the MSI from the
final sources:

```
Built application at: apps\desktop\src-tauri\target\release\jervis.exe
Finished 1 bundle at: ...\bundle\msi\Jervis_0.1.0_x64_en-US.msi
```

| Artifact | Size |
| --- | --- |
| `jervis.exe` | 16,399,872 bytes (23.50 MiB bundle) |
| `Jervis_0.1.0_x64_en-US.msi` | 24,641,536 bytes |
| bundled `jervis-core.exe` | 17,408,512 bytes (hash `ECE49E6B…`, byte-identical in `core/bin`, `src-tauri/binaries` and the release directory) |

`pnpm test:phase7:packaged` launches the release binary with a temporary data
directory, no models, the voice fixture and WebView2 remote debugging:

```
JERVIS_DATA_DIR=%TEMP%\jervis-phase7-packaged-...\data
JERVIS_LOG_DIR=%TEMP%\jervis-phase7-packaged-...\logs
JERVIS_VOICE_FIXTURE="hey jervis create a mobius band|hey jervis save this creation"
WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9391 --remote-allow-origins=*
```

| Step | Observed |
| --- | --- |
| launch | the packaged app starts hidden and loads the main window; the bundled core spawns |
| create | the fixture transcript creates exactly one `Möbius band` in `projects/project-<id>/project.jervis` |
| save | the second transcript carries a `Saved “…”` reply; the project file on disk contains the Möbius object |
| overlay | the wake event creates the compact overlay; its body carries `jv-assistant` and renders the saved reply |
| privacy | the JSONL logs contain neither transcript text; no `.wav`/`.pcm`/other audio file exists under the data directory |
| shutdown | killing the shell terminates the bundled core; no `jervis-core.exe` from the release directory survives |

## 5. Invariants exercised

- **The core owns audio.** Samples live in a fixed in-memory ring and are
  dropped after recognition; the frontend only receives a final transcript.
- **One assistant FSM.** Core `event:voice-state`, the main window and the
  overlay all derive from the same states; the indicator is a pure function.
- **One controller.** The overlay mirrors and forwards; the hidden main window
  executes commands and saves. Wake, hotkey and tray all raise the same overlay.
- **Voice is still a command.** Transcripts are stripped of the wake phrase and
  pass through the same local grammar and Action Engine as typed input, so every
  change is undoable and validated.
- **Privacy by construction.** Transcripts and tokens never reach logs or the
  shell control pipe; no audio is written to disk.
- **Offline-first.** The fixture and the local grammar need no network or AI;
  missing models degrade voice to text input with a clear status.

## 6. Performance targets

Measured on this machine with the release binary running `--hidden`, no voice
models and no fixture, 30 s after launch over a 20 s sample:

| Target | Observation |
| --- | --- |
| Wake to listening indicator < 500 ms | The fixture transition and `event:wake` → `voice-state` dispatch are immediate over local IPC; the acoustic wake latency could not be measured without a microphone. |
| Spoken command to result < 1.5 s | Local grammar and Action Engine dispatch is sub-second in the store tests; recognition latency with a real microphone is unmeasured. |
| Idle CPU < 5% of one core | **1.02%** of one core (0.20 CPU-seconds over 20 s across the shell, core and all WebView2 processes). The first phase 7 build repainted the scene every animation frame and measured 47.5%; `SceneView` now schedules a frame only when the document, camera, highlight or size changes, or while OrbitControls damping is moving. WebGL instrumentation confirmed an idle hidden window issues zero draw calls. The loop with a live Vosk wake detector installed remains unmeasured. |
| Idle tray memory < 300 MB | **153.3 MB private** across the same nine processes, below the 300 MB target. The summed working set is 465.9 MB because the WebView2 processes map the same runtime pages; that sum counts shared memory once per process. |

Repainting resumes on window focus and on `visibilitychange`, so reopening the
main window from the tray never waits for the first pointer event.

## 7. Residual risks and limits

- **No physical microphone or speaker.** Live capture, wake-word accuracy,
  accents, far-field speech and audible TTS were not exercised. The fixture
  drives the real service, ring buffer, FSM, IPC and save flow; the recognition
  step itself is covered by the real-model WAV test.
- **Stock model spelling.** The small model prefers "hey jarvis"; the matcher
  accepts both spellings and the wake phrase is configurable. Accuracy is
  bounded by the small model and the hand-written grammar vocabulary.
- **openWakeWord is not bundled.** Wake detection reuses Vosk partial results;
  the stock openWakeWord assets only ship "hey jarvis". A dedicated adapter can
  replace the matcher without changing the IPC contract.
- **Windows x64 only.** The Vosk trampoline is `amd64` assembly. Other
  architectures would need a cgo build or a different binding.
- **Model-dependent startup.** Loading the model takes a few seconds; the
  pipeline reports unavailable until it is ready and never blocks startup.
- **TTS engine.** `System.Speech` voices vary by Windows installation; the
  configured voice is not verified on other machines.
- **Hidden-window behaviour.** The packaged smoke runs with the main window
  hidden and relies on its webview continuing to process IPC while not visible.
  WebView2 background throttling may delay UI timers, though command dispatch is
  event-driven.

## 8. How to reproduce

```powershell
pnpm install
pnpm codegen
pnpm test:phase7
pnpm test:phase7:acceptance
pnpm test
pnpm typecheck
pnpm tauri:build
pnpm test:phase7:packaged
# optional real speech assets
pnpm models:voice
```

Live voice additionally needs a microphone and, for the real recognizer, the
downloaded model and `libvosk.dll` under `models/`. Both stay git-ignored.
