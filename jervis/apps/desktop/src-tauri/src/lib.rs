//! Thin Tauri shell.
//!
//! Owns exactly: window lifecycle, the compact assistant overlay, tray, global
//! hotkey, autostart, single instance and supervision of the Go core sidecar.
//! No business logic and no scene state live here.
//!
//! The core prints JSON control lines on stdout: one `ready` line with the
//! loopback endpoint, then `wake` lines so the shell can raise the assistant
//! overlay even when no webview is connected. Transcript text never leaves the
//! core over this pipe.

use std::{
    io::{BufRead, BufReader},
    path::PathBuf,
    process::{Child, ChildStdin, ChildStdout, Command, Stdio},
    str::FromStr,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, RunEvent, State};

use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut};

pub const DEFAULT_HOTKEY: &str = "Ctrl+Alt+J";
const ASSISTANT_LABEL: &str = "assistant";
const MAIN_LABEL: &str = "main";

/// What the frontend needs to reach the core. Never persisted, never logged.
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct CoreEndpoint {
    pub url: String,
    pub token: String,
    pub version: String,
    pub port: u16,
}

#[derive(Default)]
struct CoreInner {
    endpoint: Mutex<Option<CoreEndpoint>>,
    shutdown: AtomicBool,
}

#[derive(Clone, Default)]
pub struct CoreState(Arc<CoreInner>);

/// Activation source waiting for the assistant overlay to mount. The overlay
/// consumes it on load so a wake that arrives before the webview is ready is
/// never lost.
#[derive(Default)]
struct AssistantInner {
    activation: Mutex<Option<String>>,
    hotkey: Mutex<Option<Shortcut>>,
}

#[derive(Clone, Default)]
pub struct AssistantState(Arc<AssistantInner>);

/// Tauri command: hand the loopback endpoint and launch token to the frontend.
#[tauri::command]
fn ipc_endpoint(state: State<'_, CoreState>) -> Result<CoreEndpoint, String> {
    state
        .0
        .endpoint
        .lock()
        .map_err(|_| "core state poisoned".to_string())?
        .clone()
        .ok_or_else(|| "the core service is still starting".to_string())
}

/// The overlay asks for the activation it missed while its webview was loading.
#[tauri::command]
fn assistant_take_activation(state: State<'_, AssistantState>) -> Result<Option<String>, String> {
    let mut guard = state
        .0
        .activation
        .lock()
        .map_err(|_| "assistant state poisoned".to_string())?;
    Ok(guard.take())
}

#[tauri::command]
fn assistant_show(app: AppHandle, source: Option<String>) -> Result<(), String> {
    show_assistant(&app, source.as_deref().unwrap_or("hotkey"));
    Ok(())
}

#[tauri::command]
fn assistant_hide(app: AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(ASSISTANT_LABEL) {
        window.hide().map_err(|error| error.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn open_creation_mode(app: AppHandle) -> Result<(), String> {
    if let Some(overlay) = app.get_webview_window(ASSISTANT_LABEL) {
        let _ = overlay.hide();
    }
    show_main(&app);
    Ok(())
}

/// Re-register the assistant hotkey from settings. The old shortcut is
/// restored when the new one is invalid or already taken.
#[tauri::command]
fn set_assistant_hotkey(
    app: AppHandle,
    state: State<'_, AssistantState>,
    hotkey: String,
) -> Result<(), String> {
    let manager = app.global_shortcut();
    let next = Shortcut::from_str(hotkey.trim())
        .map_err(|error| format!("invalid hotkey “{}”: {error}", hotkey.trim()))?;

    let mut current = state
        .0
        .hotkey
        .lock()
        .map_err(|_| "assistant state poisoned".to_string())?;

    if let Some(previous) = *current {
        if previous == next {
            return Ok(());
        }
        let _ = manager.unregister(previous);
    }

    match manager.register(next) {
        Ok(()) => {
            *current = Some(next);
            Ok(())
        }
        Err(error) => {
            if let Some(previous) = *current {
                let _ = manager.register(previous);
            }
            Err(format!("could not register “{}”: {error}", hotkey.trim()))
        }
    }
}

/// Toggle Windows/autostart registration from the assistant settings panel.
/// Development builds leave the startup list alone unless explicitly enabled,
/// so `tauri dev` never registers the debug executable for the user.
#[tauri::command]
fn set_autostart(app: AppHandle, enabled: bool) -> Result<(), String> {
    use tauri_plugin_autostart::ManagerExt;
    #[cfg(debug_assertions)]
    if std::env::var("JERVIS_ENABLE_AUTOSTART").as_deref() != Ok("1") {
        return Ok(());
    }
    let manager = app.autolaunch();
    if enabled {
        manager.enable().map_err(|error| error.to_string())
    } else {
        manager.disable().map_err(|error| error.to_string())
    }
}

#[derive(Deserialize)]
struct ReadyLine {
    event: String,
    url: String,
    token: String,
    version: String,
    port: u16,
}

pub fn run() {
    let core = CoreState::default();
    let assistant = AssistantState::default();
    let managed_assistant = assistant.clone();
    let managed_core = core.clone();

    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            // A second launch acts like a hotkey press: raise the overlay.
            show_assistant(app, "hotkey");
        }))
        .plugin(
            tauri_plugin_autostart::Builder::new()
                .args(["--hidden"])
                .build(),
        )
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _shortcut, event| {
                    if event.state == tauri_plugin_global_shortcut::ShortcutState::Pressed {
                        toggle_assistant(app);
                    }
                })
                .build(),
        )
        .manage(managed_core)
        .manage(managed_assistant)
        .invoke_handler(tauri::generate_handler![
            ipc_endpoint,
            assistant_take_activation,
            assistant_show,
            assistant_hide,
            open_creation_mode,
            set_assistant_hotkey,
            set_autostart,
        ])
        .on_window_event(|window, event| {
            // Closing any window keeps Jervis in the tray; Quit lives in the
            // tray menu. The assistant overlay is hidden, the scene window is
            // preserved so unsaved work survives a close.
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .setup(move |app| {
            // Default hotkey; settings can re-register it later. Ctrl+Space is
            // deliberately avoided (IME and editor conflict).
            let hotkey = Shortcut::from_str(DEFAULT_HOTKEY)
                .expect("the default assistant hotkey must parse");
            match app.global_shortcut().register(hotkey) {
                Ok(()) => {
                    if let Ok(mut guard) = assistant.0.hotkey.lock() {
                        *guard = Some(hotkey);
                    }
                }
                Err(error) => {
                    // A conflicting application must not prevent Jervis starting.
                    eprintln!("[jervis] could not register {DEFAULT_HOTKEY}: {error}");
                }
            }

            // Autostart is part of the product contract: Jervis starts hidden
            // in the tray. The frontend applies the persisted `autostart`
            // setting on load; release builds therefore start hidden without
            // the shell guessing at preferences.
            let hidden = std::env::args().any(|argument| argument == "--hidden");
            if !hidden {
                show_main(app.handle());
            }

            build_tray(app.handle())?;
            supervise(core.clone(), app.handle().clone());
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building the Jervis shell")
        .run(|app, event| {
            if let RunEvent::Exit = event {
                app.state::<CoreState>()
                    .0
                    .shutdown
                    .store(true, Ordering::SeqCst);
            }
        });
}

fn show_main(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(MAIN_LABEL) {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

fn toggle_assistant(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(ASSISTANT_LABEL) {
        if window.is_visible().unwrap_or(false) {
            let _ = window.hide();
            return;
        }
    }
    show_assistant(app, "hotkey");
}

/// Create the overlay lazily, remember why it was opened, show it, then tell
/// the frontend. Webviews that are still loading drain the pending activation
/// through `assistant_take_activation`.
fn show_assistant(app: &AppHandle, source: &str) {
    if let Some(state) = app.try_state::<AssistantState>() {
        if let Ok(mut guard) = state.0.activation.lock() {
            *guard = Some(source.to_string());
        }
    }
    match ensure_assistant_window(app) {
        Ok(window) => {
            let _ = window.show();
            let _ = window.set_focus();
            let _ = app.emit(
                "assistant:wake",
                serde_json::json!({ "source": source }),
            );
        }
        Err(error) => eprintln!("[jervis] could not open the assistant overlay: {error}"),
    }
}

fn ensure_assistant_window(app: &AppHandle) -> Result<tauri::WebviewWindow, String> {
    if let Some(window) = app.get_webview_window(ASSISTANT_LABEL) {
        return Ok(window);
    }
    let build = |transparent: bool| {
        tauri::WebviewWindowBuilder::new(
            app,
            ASSISTANT_LABEL,
            tauri::WebviewUrl::App("index.html".into()),
        )
        .title("Jervis")
        .inner_size(480.0, 340.0)
        .min_inner_size(380.0, 260.0)
        .resizable(false)
        .decorations(false)
        .transparent(transparent)
        .always_on_top(true)
        .skip_taskbar(true)
        .shadow(transparent)
        .visible(false)
        .focused(true)
        .build()
    };
    // Transparency is cosmetic; a driver that rejects it must not disable the
    // assistant, so fall back to an opaque frameless window.
    let window = build(true)
        .or_else(|_| build(false))
        .map_err(|error| error.to_string())?;
    position_bottom_right(&window);
    Ok(window)
}

fn position_bottom_right(window: &tauri::WebviewWindow) {
    let Ok(Some(monitor)) = window.primary_monitor() else {
        return;
    };
    let Ok(size) = window.outer_size() else {
        return;
    };
    let scale = monitor.scale_factor();
    let monitor_size = monitor.size();
    let margin = (24.0 * scale) as i32;
    let bottom = (80.0 * scale) as i32;
    let x = monitor_size.width as i32 - size.width as i32 - margin;
    let y = monitor_size.height as i32 - size.height as i32 - bottom;
    let _ = window.set_position(tauri::PhysicalPosition::new(x.max(0), y.max(0)));
}

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    use tauri::{
        menu::{Menu, MenuItem},
        tray::TrayIconBuilder,
    };

    let ask = MenuItem::with_id(app, "ask", "Ask Jervis", true, None::<&str>)?;
    let open = MenuItem::with_id(app, "open", "Open Jervis", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&ask, &open, &quit])?;

    let mut builder = TrayIconBuilder::new()
        .tooltip("Jervis")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "ask" => show_assistant(app, "hotkey"),
            "open" => show_main(app),
            "quit" => app.exit(0),
            _ => {}
        });

    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }

    builder.build(app)?;
    Ok(())
}

/// Locate the sidecar next to the running executable. `tauri dev` and the
/// bundler both place it there, with an optional target-triple suffix.
fn sidecar_path() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let dir = exe.parent()?;

    let mut candidates: Vec<PathBuf> = std::fs::read_dir(dir)
        .ok()?
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .filter(|path| {
            let name = path
                .file_name()
                .and_then(|name| name.to_str())
                .unwrap_or_default();
            if !name.starts_with("jervis-core") {
                return false;
            }
            let extension = path
                .extension()
                .and_then(|extension| extension.to_str())
                .unwrap_or_default();
            if cfg!(windows) {
                extension.eq_ignore_ascii_case("exe")
            } else {
                extension.is_empty()
            }
        })
        .collect();

    candidates.sort();
    candidates.into_iter().next()
}

/// Start the core, hand its endpoint to the frontend, and restart it with
/// backoff if it exits unexpectedly. Retries are limited so a broken install
/// does not spin forever.
fn supervise(state: CoreState, app: AppHandle) {
    thread::spawn(move || {
        let mut failures: u32 = 0;

        while !state.0.shutdown.load(Ordering::SeqCst) {
            let Some(path) = sidecar_path() else {
                eprintln!("[jervis] jervis-core sidecar not found next to the executable");
                return;
            };

            let started = Instant::now();
            let mut command = Command::new(&path);
            command
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::inherit());
            // The core watches this pipe and exits when it closes, so a crash
            // here never leaves an orphaned listener behind.
            command.arg("-parent-stdin");
            // In a dev build the frontend origin is the Vite server, not the
            // packaged tauri.localhost origin.
            if cfg!(debug_assertions) {
                command.arg("-dev");
            }

            match command.spawn() {
                Ok(mut child) => {
                    let stdin_guard = child.stdin.take();
                    if let Some(stdout) = child.stdout.take() {
                        let mut reader = BufReader::new(stdout);
                        let mut line = String::new();
                        if reader.read_line(&mut line).is_ok() {
                            match serde_json::from_str::<ReadyLine>(&line) {
                                Ok(ready) if ready.event == "ready" => {
                                    let endpoint = CoreEndpoint {
                                        url: ready.url,
                                        token: ready.token,
                                        version: ready.version,
                                        port: ready.port,
                                    };
                                    if let Ok(mut guard) = state.0.endpoint.lock() {
                                        *guard = Some(endpoint);
                                    }
                                    failures = 0;
                                }
                                Ok(_) => eprintln!("[jervis] core sent an unexpected ready event"),
                                Err(error) => {
                                    eprintln!("[jervis] could not parse the core ready line: {error}")
                                }
                            }
                        }
                        forward_control_lines(app.clone(), reader);
                    }

                    monitor(&mut child, stdin_guard, &state);

                    // A long healthy run should not count towards the failure
                    // budget.
                    if started.elapsed() > Duration::from_secs(30) {
                        failures = 0;
                    }
                    failures += 1;
                }
                Err(error) => {
                    eprintln!("[jervis] failed to spawn the core: {error}");
                    failures += 1;
                }
            }

            if let Ok(mut guard) = state.0.endpoint.lock() {
                *guard = None;
            }

            if failures >= 6 {
                eprintln!("[jervis] the core failed repeatedly; giving up");
                return;
            }

            let backoff = Duration::from_millis(500 * 2u64.pow(failures.min(4)));
            let deadline = Instant::now() + backoff;
            while Instant::now() < deadline && !state.0.shutdown.load(Ordering::SeqCst) {
                thread::sleep(Duration::from_millis(100));
            }
        }
    });
}

/// Drain wake control lines from the core and raise the overlay. Only the wake
/// source and timestamp are forwarded; transcript text never reaches stdout.
fn forward_control_lines(app: AppHandle, reader: BufReader<ChildStdout>) {
    thread::spawn(move || {
        for line in reader.lines() {
            let Ok(line) = line else { return };
            let Ok(value) = serde_json::from_str::<serde_json::Value>(&line) else {
                continue;
            };
            if value.get("event").and_then(|value| value.as_str()) != Some("wake") {
                continue;
            }
            let source = value
                .get("source")
                .and_then(|value| value.as_str())
                .unwrap_or("wake-word");
            show_assistant(&app, source);
        }
    });
}

fn monitor(child: &mut Child, stdin: Option<ChildStdin>, state: &CoreState) {
    // Holding the stdin handle open is what tells the core we are alive; it
    // exits on EOF. Drop happens when the child exits.
    let _stdin = stdin;

    loop {
        if state.0.shutdown.load(Ordering::SeqCst) {
            let _ = child.kill();
            let _ = child.wait();
            return;
        }

        match child.try_wait() {
            Ok(Some(_)) => return,
            Ok(None) => thread::sleep(Duration::from_millis(200)),
            Err(error) => {
                eprintln!("[jervis] lost track of the core process: {error}");
                return;
            }
        }
    }
}
