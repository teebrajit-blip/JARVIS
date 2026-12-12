//! Thin Tauri shell.
//!
//! Owns exactly: window lifecycle, tray, global hotkey, autostart, single
//! instance and supervision of the Go core sidecar. No business logic and no
//! scene state live here.
//!
//! The core prints one JSON ready line on stdout. We parse that line, keep the
//! endpoint in managed state, and expose it to the frontend through the
//! `ipc_endpoint` command.

use std::{
    io::{BufRead, BufReader},
    path::PathBuf,
    process::{Child, Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, RunEvent, State};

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
    let managed = core.clone();

    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.set_focus();
            }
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
                        toggle_main_window(app);
                    }
                })
                .build(),
        )
        .manage(managed)
        .invoke_handler(tauri::generate_handler![ipc_endpoint])
        .on_window_event(|window, event| {
            // Closing the window keeps Jervis in the tray; Quit lives in the
            // tray menu.
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .setup(move |app| {
            use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut};

            // Default hotkey; configurable through settings in a later phase.
            // Ctrl+Space is deliberately avoided (IME and editor conflict).
            let hotkey = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::ALT), Code::KeyJ);
            if let Err(error) = app.global_shortcut().register(hotkey) {
                // A conflicting application must not prevent Jervis starting.
                eprintln!("[jervis] could not register Ctrl+Alt+J: {error}");
            }

            // Autostart is part of the product contract: Jervis starts hidden
            // in the tray. Only register it in release builds so development
            // runs do not touch the user's startup entries. Settings will let
            // the user disable it later.
            #[cfg(not(debug_assertions))]
            {
                use tauri_plugin_autostart::ManagerExt;
                if let Err(error) = app.handle().autolaunch().enable() {
                    eprintln!("[jervis] could not enable autostart: {error}");
                }
            }

            if std::env::args().any(|argument| argument == "--hidden") {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.hide();
                }
            }

            build_tray(app.handle())?;
            supervise(core.clone());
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

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    use tauri::{
        menu::{Menu, MenuItem},
        tray::TrayIconBuilder,
    };

    let open = MenuItem::with_id(app, "open", "Open Jervis", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &quit])?;

    let mut builder = TrayIconBuilder::new()
        .tooltip("Jervis")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "open" => {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.show();
                    let _ = window.set_focus();
                }
            }
            "quit" => app.exit(0),
            _ => {}
        });

    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }

    builder.build(app)?;
    Ok(())
}

fn toggle_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        match window.is_visible() {
            Ok(true) => {
                let _ = window.hide();
            }
            _ => {
                let _ = window.show();
                let _ = window.set_focus();
            }
        }
    }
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
fn supervise(state: CoreState) {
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

fn monitor(child: &mut Child, stdin: Option<std::process::ChildStdin>, state: &CoreState) {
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
