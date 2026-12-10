// Actus ERP desktop shell (Tauri v2).
//
// Launch model, by design, not by accident:
//   * Actus is a Next.js app. The Tauri shell does NOT embed it as a static
//     export and does NOT reimplement it. It starts the existing production
//     server (`npm run start` -> `next start`, port 3000) with its working
//     directory set to the app folder, waits until the server answers, and
//     opens the Tauri window at http://localhost:3000/erp.
//   * The server MUST run with cwd = the app folder, because the app reads
//     its database from <cwd>/data/actus.db and its seed data from
//     <cwd>/seed-data/*.json (see src/lib/db.ts and src/lib/seed.ts).
//     Running it from anywhere else would silently create a second,
//     empty database somewhere else.
//   * If a server is already answering on port 3000 (for example the user
//     already ran start.bat, or a dev server is up), the shell reuses it
//     and does not start a second one, and does not kill it on exit.
//   * Closing the window hides Actus to the system tray; Quit from the
//     tray menu is what stops the app (and the server it started).
//   * Node.js must be installed on the machine. The installer does not
//     bundle Node yet; that is a documented follow-on, see TAURI.md.

mod whisper;

use std::io::{Read, Write};
use std::net::TcpStream;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::menu::{CheckMenuItemBuilder, MenuBuilder, MenuItemBuilder};
use tauri::tray::TrayIconBuilder;
use tauri::{Manager, RunEvent, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_dialog::DialogExt;

// Set to true by the tray "Quit" item just before asking the app to exit,
// so the window close handler knows this close is a real quit and not a
// hide-to-tray.
static QUITTING: AtomicBool = AtomicBool::new(false);

struct ServerState {
    // The Next.js server child, but only when THIS app started it. None
    // when we reused a server that was already running.
    child: Mutex<Option<Child>>,
}

const ERP_URL: &str = "http://localhost:3000/erp";
const HEALTH_PATH: &str = "/api/state";

fn main() {
    tauri::Builder::default()
        .manage(ServerState {
            child: Mutex::new(None),
        })
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            // A second launch focuses the window that is already running.
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            // 1. Find the app folder and make sure the local server answers.
            let app_dir = match resolve_app_dir(app) {
                Ok(dir) => dir,
                Err(message) => {
                    let _ = app
                        .handle()
                        .dialog()
                        .message(format!("Actus could not find its app files.\n\n{message}"))
                        .title("Actus ERP")
                        .blocking_show();
                    std::process::exit(1);
                }
            };

            if let Err(message) = ensure_server_running(app.handle(), &app_dir) {
                let _ = app
                    .handle()
                    .dialog()
                    .message(format!(
                        "Actus could not start its local server.\n\n{message}\n\nThe server runs on this computer only, on port 3000. If something else is already using port 3000, stop it and open Actus again."
                    ))
                    .title("Actus ERP")
                    .blocking_show();
                std::process::exit(1);
            }

            // 2. First run: say plainly where the data lives.
            show_first_run_note(app.handle());

            // 3. Tray icon: Show / Start on login / Quit.
            build_tray(app.handle())?;

            // 4. Only now, with the server answering, open the window.
            //    Creating it here (instead of in tauri.conf.json) is what
            //    keeps the user from ever seeing a blank window while the
            //    server is still starting up.
            let window = WebviewWindowBuilder::new(
                app,
                "main",
                WebviewUrl::External(ERP_URL.parse().expect("ERP_URL is a valid URL")),
            )
            .title("Actus ERP")
            .inner_size(1440.0, 900.0)
            .min_inner_size(1100.0, 650.0)
            .build()?;
            let _ = window.set_focus();

            Ok(())
        })
        .on_window_event(|window, event| {
            // Closing the window hides Actus to the tray instead of
            // quitting. Quit from the tray menu is the way out.
            if let WindowEvent::CloseRequested { api, .. } = event {
                if !QUITTING.load(Ordering::SeqCst) {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building the Actus app")
        .run(|app: &tauri::AppHandle, event: tauri::RunEvent| {
            if let RunEvent::Exit = event {
                // Stop the server, but only if we started it. A server the
                // user was already running (start.bat, dev server) is
                // left alone.
                if let Some(state) = app.try_state::<ServerState>() {
                    if let Ok(mut guard) = state.child.lock() {
                        if let Some(mut child) = guard.take() {
                            let _ = child.kill();
                            let _ = child.wait();
                        }
                    }
                }
            }
        });
}

/// Find the folder holding the Next.js app: the one with package.json and
/// a built .next directory. Search order:
///   1. ACTUS_APP_DIR, when set (development override).
///   2. The current working directory (running from the repo, `cargo tauri dev`).
///   3. The Tauri resource directory (the installed app: the app files are
///      bundled as resources, see tauri.conf.json `bundle.resources`).
///   4. The folder holding the Actus executable, and its parent.
fn resolve_app_dir(app: &tauri::App) -> Result<PathBuf, String> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(dir) = std::env::var("ACTUS_APP_DIR") {
        candidates.push(PathBuf::from(dir));
    }
    if let Ok(dir) = std::env::current_dir() {
        candidates.push(dir);
    }
    if let Ok(dir) = app.path().resource_dir() {
        candidates.push(dir);
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.to_path_buf());
            if let Some(parent) = dir.parent() {
                candidates.push(parent.to_path_buf());
            }
        }
    }
    for dir in candidates {
        if dir.join("package.json").is_file() && dir.join(".next").is_dir() {
            return Ok(dir);
        }
    }
    Err(
        "Looked for a folder with package.json and a built .next directory, in ACTUS_APP_DIR, the working directory, the app resources, and next to the executable, and found none. Run `npm run build` in the Actus folder first, or set ACTUS_APP_DIR to the Actus folder."
            .to_string(),
    )
}

/// Make sure a Next.js server is answering on port 3000. Reuse one that is
/// already there; otherwise start `npm run start` (production) or
/// `npm run dev` (a debug build, so a developer gets hot reload) with the
/// app folder as its working directory, then wait for it to answer.
fn ensure_server_running(app: &tauri::AppHandle, app_dir: &PathBuf) -> Result<(), String> {
    if server_ready() {
        return Ok(());
    }

    let (program, args): (&str, Vec<&str>) = if cfg!(debug_assertions) {
        // `cargo tauri dev`: the developer already runs the app with
        // start.bat most days, so the reuse path above usually wins and
        // this is rarely reached. When it is, start the dev server.
        if cfg!(windows) {
            ("cmd", vec!["/C", "npm", "run", "dev"])
        } else {
            ("sh", vec!["-c", "npm run dev"])
        }
    } else if cfg!(windows) {
        ("cmd", vec!["/C", "npm", "run", "start"])
    } else {
        ("sh", vec!["-c", "npm run start"])
    };

    let child = Command::new(program)
        .args(&args)
        .current_dir(app_dir)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("Could not run `{program} {}`: {e}. Is Node.js installed and on the PATH? (https://nodejs.org)", args.join(" ")))?;

    if let Some(state) = app.try_state::<ServerState>() {
        if let Ok(mut guard) = state.child.lock() {
            *guard = Some(child);
        }
    }

    // `next start` takes a few seconds on a cold start (longer on the
    // first run, when the database is seeded). Poll the real health
    // endpoint, not just the port: a listening port is not a ready app.
    let deadline = Instant::now() + Duration::from_secs(90);
    while Instant::now() < deadline {
        if server_ready() {
            return Ok(());
        }
        std::thread::sleep(Duration::from_millis(500));
    }
    Err("Started the local server but it did not answer at http://localhost:3000/api/state within 90 seconds.".to_string())
}

/// True when the Next.js server answers GET /api/state with a 2xx status.
/// Plain std only, no HTTP client dependency: open a TCP connection, send
/// a minimal GET, read the status line.
fn server_ready() -> bool {
    let mut stream = match TcpStream::connect("127.0.0.1:3000") {
        Ok(stream) => stream,
        Err(_) => return false,
    };
    let _ = stream.set_read_timeout(Some(Duration::from_secs(3)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(3)));
    let request =
        format!("GET {HEALTH_PATH} HTTP/1.1\r\nHost: 127.0.0.1:3000\r\nConnection: close\r\n\r\n");
    if stream.write_all(request.as_bytes()).is_err() {
        return false;
    }
    let mut buf = [0u8; 128];
    let read = match stream.read(&mut buf) {
        Ok(n) => n,
        Err(_) => return false,
    };
    let status_line = String::from_utf8_lossy(&buf[..read]);
    status_line.starts_with("HTTP/1.1 2") || status_line.starts_with("HTTP/1.0 2")
}

/// First run only: a plain-language note about where the data lives, shown
/// once and remembered with a marker file in the app data directory.
fn show_first_run_note(app: &tauri::AppHandle) {
    let marker = match app.path().app_data_dir() {
        Ok(dir) => dir.join("first-run-done"),
        Err(_) => return,
    };
    if marker.exists() {
        return;
    }
    let _ = app
        .dialog()
        .message(
            "Actus runs entirely on this computer.\n\nOpening Actus starts a small local web server (http://localhost:3000) and your data lives in the data folder next to the app. Nothing is sent to a server we run.\n\nClosing the window keeps Actus running in the taskbar tray. To stop it fully, right-click the Actus tray icon and choose Quit.",
        )
        .title("Actus ERP")
        .blocking_show();
    if let Some(parent) = marker.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let _ = std::fs::write(&marker, "1");
}

/// System tray icon: Show, a checkable "Start on login", Quit.
/// Start on login is off by default and only changes when the user
/// ticks it here.
fn build_tray(app: &tauri::AppHandle) -> tauri::Result<()> {
    let autostart_on = app.autolaunch().is_enabled().unwrap_or(false);
    let show = MenuItemBuilder::with_id("show", "Show Actus").build(app)?;
    let start_on_login = CheckMenuItemBuilder::with_id("start_on_login", "Start on login")
        .checked(autostart_on)
        .build(app)?;
    let quit = MenuItemBuilder::with_id("quit", "Quit").build(app)?;
    let menu = MenuBuilder::new(app)
        .item(&show)
        .separator()
        .item(&start_on_login)
        .separator()
        .item(&quit)
        .build()?;

    let icon = app
        .default_window_icon()
        .cloned()
        .expect("Tauri app icon is set in tauri.conf.json");

    TrayIconBuilder::new()
        .icon(icon)
        .tooltip("Actus ERP")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "show" => {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.show();
                    let _ = window.unminimize();
                    let _ = window.set_focus();
                }
            }
            "start_on_login" => {
                let enabled = app.autolaunch().is_enabled().unwrap_or(false);
                if enabled {
                    let _ = app.autolaunch().disable();
                } else {
                    let _ = app.autolaunch().enable();
                }
            }
            "quit" => {
                QUITTING.store(true, Ordering::SeqCst);
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            // A single left click on the tray icon shows the window again.
            if let tauri::tray::TrayIconEvent::Click { button, .. } = event {
                if button == tauri::tray::MouseButton::Left {
                    if let Some(window) = tray.app_handle().get_webview_window("main") {
                        let _ = window.show();
                        let _ = window.unminimize();
                        let _ = window.set_focus();
                    }
                }
            }
        })
        .build(app)?;
    Ok(())
}
