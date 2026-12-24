#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::{
    collections::HashMap,
    fs::{self, File, OpenOptions},
    io::{Read, Seek, SeekFrom},
    net::TcpListener,
    os::unix::process::CommandExt,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{
        atomic::{AtomicUsize, Ordering},
        Mutex,
    },
    thread,
    time::Duration,
};

use serde::{Deserialize, Serialize};
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::TrayIconBuilder,
    webview::{DownloadEvent, NewWindowFeatures, NewWindowResponse},
    AppHandle, Emitter, Manager, RunEvent, State, Url, Webview, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, WindowEvent, Wry,
};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt};

mod outside;
mod sign_in;
mod update;

const AT_LOGIN: &str = "--at-login";

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Connection {
    id: String,
    name: String,
    #[serde(flatten)]
    place: Place,
    #[serde(default)]
    at_login: bool,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum Place {
    ThisMac {
        folders: Vec<String>,
        // Other than its usual one, which another program had.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        port: Option<u16>,
    },
    Ssh {
        host: String,
        local_port: u16,
    },
    Server {
        url: Url,
    },
}

// A connection whose server was already running has no child of the app's.
struct Running {
    pid: Option<u32>,
    origin: Option<Url>,
}

struct Desktop {
    file: PathBuf,
    logs: PathBuf,
    connections: Mutex<Vec<Connection>>,
    running: Mutex<HashMap<String, Running>>,
    launcher: Mutex<Option<Url>>,
    path: Option<String>,
    signing_in: Mutex<HashMap<String, sign_in::Pending>>,
    first: Mutex<Option<String>>,
    // The servers that stopped by themselves, until each starts again.
    stopped: Mutex<HashMap<String, Stopped>>,
    // Where a connections file it couldn't read was put.
    unread: Option<PathBuf>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Listing {
    connections: Vec<Connection>,
    running: Vec<String>,
    // Those of the running ones that the app didn't start, so can't stop.
    outside: Vec<String>,
    signing_in: Vec<String>,
    home: String,
    update: Option<String>,
    // What to open without asking, once per launch.
    first: Option<String>,
    stopped: Vec<Stopped>,
    unread: Option<PathBuf>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Stopped {
    id: String,
    error: String,
    log: PathBuf,
}

#[tauri::command]
fn list(app: AppHandle, desktop: State<Desktop>) -> Listing {
    let (running, outside) = {
        let running = desktop.running.lock().unwrap();
        let outside = running
            .iter()
            .filter(|(_, server)| server.pid.is_none())
            .map(|(id, _)| id.clone())
            .collect();

        (running.keys().cloned().collect(), outside)
    };

    Listing {
        connections: desktop.connections.lock().unwrap().clone(),
        running,
        outside,
        signing_in: desktop
            .signing_in
            .lock()
            .unwrap()
            .values()
            .map(|pending| pending.id.clone())
            .collect(),
        home: home(),
        update: update::available(&app),
        first: desktop.first.lock().unwrap().take(),
        stopped: desktop.stopped.lock().unwrap().values().cloned().collect(),
        unread: desktop.unread.clone(),
    }
}

#[tauri::command]
fn save(app: AppHandle, connections: Vec<Connection>) -> Result<(), String> {
    let desktop = app.state::<Desktop>();
    let json = serde_json::to_vec_pretty(&connections).map_err(|e| e.to_string())?;

    if let Some(dir) = desktop.file.parent() {
        fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }

    fs::write(&desktop.file, json).map_err(|e| e.to_string())?;

    let autostart = app.autolaunch();
    let wanted = connections.iter().any(|c| c.at_login);

    if wanted != autostart.is_enabled().unwrap_or(false) {
        let changed = if wanted {
            autostart.enable()
        } else {
            autostart.disable()
        };
        changed.map_err(|e| e.to_string())?;
    }

    *desktop.connections.lock().unwrap() = connections;
    refresh_tray(&app);

    Ok(())
}

#[tauri::command]
fn open(app: AppHandle, id: String) -> Result<(), String> {
    start(&app, &id, true)
}

#[tauri::command]
fn stop(app: AppHandle, id: String) {
    let desktop = app.state::<Desktop>();
    let running = desktop.running.lock().unwrap().remove(&id);

    if let Some(Running { pid: Some(pid), .. }) = running {
        terminate(pid);
    }

    refresh_tray(&app);
}

#[tauri::command]
fn show_log(desktop: State<Desktop>, id: String) -> Result<(), String> {
    outside::open(log_path(&desktop, &id)).map_err(|e| e.to_string())
}

// SSH connections tunnel to the ports right after 7420.
#[tauri::command]
fn free_port() -> Option<u16> {
    (7520..7620).find(|port| TcpListener::bind(("127.0.0.1", *port)).is_ok())
}

// The code `pipoca up` exits with to be started again, when
// PIPOCA_SUPERVISED told it that something would.
const RESTART: i32 = 75;

fn start(app: &AppHandle, id: &str, show: bool) -> Result<(), String> {
    let desktop = app.state::<Desktop>();

    let started = {
        let mut running = desktop.running.lock().unwrap();

        match running.get(id) {
            Some(Running {
                pid: Some(_),
                origin,
            }) => Some(origin.clone()),
            // A server it handed over to may have stopped since, so it asks
            // `pipoca up` again, which signs in to whichever one runs now.
            Some(Running { pid: None, .. }) => {
                running.remove(id);
                None
            }
            None => None,
        }
    };

    if let Some(origin) = started {
        if let (true, Some(origin)) = (show, origin) {
            navigate(app, origin);
        }

        return Ok(());
    }

    let connection = desktop
        .connections
        .lock()
        .unwrap()
        .iter()
        .find(|c| c.id == id)
        .cloned()
        .ok_or("no such connection")?;

    let Some(args) = arguments(&connection.place) else {
        // Its sign-in page asks the app to sign in through the browser.
        if let (true, Place::Server { url }) = (show, connection.place) {
            navigate(app, url);
        }

        return Ok(());
    };

    desktop.stopped.lock().unwrap().remove(&connection.id);

    let (child, log) = spawn(&desktop, &connection.id, args).map_err(|e| e.to_string())?;

    desktop.running.lock().unwrap().insert(
        connection.id.clone(),
        Running {
            pid: Some(child.id()),
            origin: None,
        },
    );

    refresh_tray(app);

    let app = app.clone();
    let id = connection.id;

    thread::spawn(move || watch(&app, &id, child, log, show));

    Ok(())
}

// The server writes to a log file, not to a pipe of the app's, so it keeps
// serving when the app quits unexpectedly, and its own process group keeps it
// out of a Ctrl-C meant for the app.
fn spawn(
    desktop: &Desktop,
    id: &str,
    args: Vec<String>,
) -> std::io::Result<(std::process::Child, File)> {
    fs::create_dir_all(&desktop.logs)?;

    let path = log_path(desktop, id);
    let log = OpenOptions::new().create(true).append(true).open(&path)?;

    // Every writer appends, so a server still running from before keeps
    // writing at the end after the file is cut.
    if log.metadata()?.len() > 10 << 20 {
        log.set_len(0)?;
    }

    let mut reader = File::open(&path)?;
    reader.seek(SeekFrom::End(0))?;
    let pipoca = std::env::current_exe()?.with_file_name("pipoca");
    let mut command = Command::new(pipoca);

    outside::clean(&mut command);
    command
        .args(&args)
        .stdin(Stdio::null())
        .stdout(log.try_clone()?)
        .stderr(log)
        .process_group(0);

    if let Some(path) = &desktop.path {
        command.env("PATH", path);
    }

    if args.first().is_some_and(|command| command == "up") {
        command.env("PIPOCA_SUPERVISED", "1");
        command.env("PIPOCA_DESKTOP", "1");
    }

    Ok((command.spawn()?, reader))
}

fn log_path(desktop: &Desktop, id: &str) -> PathBuf {
    desktop.logs.join(format!("{id}.log"))
}

// Bun prints the error that stopped it after the code around it.
fn error(output: &[String]) -> String {
    output
        .iter()
        .rev()
        .find(|line| line.starts_with("error:"))
        .or(output.last())
        .cloned()
        .unwrap_or_else(|| "Stopped before it could sign in.".to_owned())
}

fn watch(app: &AppHandle, id: &str, mut child: std::process::Child, mut log: File, show: bool) {
    let mut output = Vec::new();
    let mut pending = String::new();
    let mut signed_in = false;

    loop {
        let exited = child.try_wait().ok().flatten();
        let mut read = String::new();
        let _ = log.read_to_string(&mut read);
        pending.push_str(&read);

        while let Some(end) = pending.find('\n') {
            let line: String = pending.drain(..=end).collect();
            let line = line.trim_end();

            match line.strip_prefix("sign in at ").map(Url::parse) {
                Some(Ok(link)) if !signed_in => {
                    signed_in = true;
                    signed_in_at(app, id, &link, show);
                }
                _ if !signed_in && !line.is_empty() => {
                    output.push(line.to_owned());
                    if output.len() > 50 {
                        output.remove(0);
                    }
                }
                _ => {}
            }
        }

        if let Some(status) = exited {
            let desktop = app.state::<Desktop>();

            if status.code() == Some(RESTART) {
                let wanted = desktop.running.lock().unwrap().remove(id).is_some();

                if wanted {
                    let _ = start(app, id, false);
                }

                return;
            }

            // `pipoca up` hands over to a server that was already running,
            // and that one keeps serving.
            if signed_in && status.success() {
                if let Some(running) = desktop.running.lock().unwrap().get_mut(id) {
                    running.pid = None;
                }

                return;
            }

            let failed = desktop.running.lock().unwrap().remove(id);
            refresh_tray(app);

            // Stopped from the app, it's no failure.
            if let Some(Running { origin, .. }) = failed {
                let stopped = Stopped {
                    id: id.to_owned(),
                    error: if signed_in {
                        "Pipoca stopped by itself.".to_owned()
                    } else {
                        error(&output)
                    },
                    log: log_path(&desktop, id),
                };

                desktop
                    .stopped
                    .lock()
                    .unwrap()
                    .insert(id.to_owned(), stopped.clone());

                let _ = app.emit("stopped", stopped);
                show_stopped(app, origin.as_ref());
            }

            return;
        }

        thread::sleep(Duration::from_millis(200));
    }
}

// A page of the server that stopped can't say so, and neither can a hidden
// window. One that shows another server is left alone.
fn show_stopped(app: &AppHandle, origin: Option<&Url>) {
    let Some(window) = main_window(app) else {
        return;
    };

    let shown = window.url().ok().map(|url| url.origin());
    let launcher = app.state::<Desktop>().launcher.lock().unwrap().clone();

    if shown == launcher.map(|url| url.origin()) {
        let _ = window.show();
    } else if shown == origin.map(Url::origin) || !window.is_visible().unwrap_or(true) {
        show_launcher(app);
    }
}

fn signed_in_at(app: &AppHandle, id: &str, link: &Url, show: bool) {
    let mut origin = link.clone();
    origin.set_path("/");
    origin.set_query(None);
    origin.set_fragment(None);

    if let Some(running) = app.state::<Desktop>().running.lock().unwrap().get_mut(id) {
        running.origin = Some(origin);
    }

    // A link signs in once. Opened later, the window's cookie is enough.
    if show {
        navigate(app, link.clone());
    }
}

// A server connection runs nothing on this machine.
fn arguments(place: &Place) -> Option<Vec<String>> {
    Some(match place {
        Place::ThisMac { folders, port } => {
            let mut args = vec!["up".to_owned(), "--print-link".to_owned()];

            if let Some(port) = port {
                args.extend(["--port".to_owned(), port.to_string()]);
            }

            let folders = if folders.is_empty() {
                vec![home()]
            } else {
                folders.clone()
            };

            for folder in folders {
                args.extend(["--folder".to_owned(), folder]);
            }

            args
        }
        Place::Ssh { host, local_port } => vec![
            "connect".to_owned(),
            host.clone(),
            "--print-link".to_owned(),
            "--local-port".to_owned(),
            local_port.to_string(),
        ],
        Place::Server { .. } => return None,
    })
}

// Pipoca stops its Sessions and runner on SIGTERM.
fn terminate(pid: u32) {
    let _ = Command::new("kill").arg(pid.to_string()).status();
}

pub(crate) fn navigate(app: &AppHandle, url: Url) {
    if let Some(window) = main_window(app) {
        let _ = window.navigate(url);
        let _ = window.show();
        let _ = window.set_focus();
    }
}

pub(crate) fn show_launcher(app: &AppHandle) {
    let launcher = app.state::<Desktop>().launcher.lock().unwrap().clone();

    if let Some(url) = launcher {
        navigate(app, url);
    }
}

// Pages a server serves find window.pipocaDesktop and can ask the app for
// what a browser can't do, which today is signing in through the person's
// browser (ADR 0055). They ask by going to a pipoca:// address, which the
// window never loads.
fn build_window(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    let handle = app.clone();

    let window = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()));

    with_links(app, window)
        .on_download(downloaded)
        .title("Pipoca")
        .min_inner_size(480.0, 400.0)
        .visible(false)
        .initialization_script("window.pipocaDesktop = { signIn: true };")
        .on_navigation(move |url| {
            if url.scheme() != "pipoca" {
                return true;
            }

            let handle = handle.clone();
            let url = url.clone();
            thread::spawn(move || sign_in::asked(&handle, &url));

            false
        })
        .build()
}

// Without this a web view drops links that open a new tab.
// Another page of a server opens in a window of the app, which is signed in
// to it, and everything else in the person's browser.
fn with_links<'a>(
    app: &AppHandle,
    window: WebviewWindowBuilder<'a, Wry, AppHandle>,
) -> WebviewWindowBuilder<'a, Wry, AppHandle> {
    let app = app.clone();

    window
        .inner_size(1200.0, 800.0)
        .on_new_window(move |url, features| {
            if outside::is_own_page(&app, &url) {
                return match page_window(&app, features) {
                    Ok(window) => NewWindowResponse::Create { window },
                    Err(_) => NewWindowResponse::Deny,
                };
            }

            if matches!(url.scheme(), "http" | "https" | "mailto") {
                let _ = outside::open(url.as_str());
            }

            NewWindowResponse::Deny
        })
}

// The window shows nothing of a download, so its folder does.
fn downloaded(webview: Webview, event: DownloadEvent) -> bool {
    if let DownloadEvent::Finished { success: true, .. } = event {
        let paths = webview.path();

        if let Ok(folder) = paths.download_dir().or_else(|_| paths.home_dir()) {
            let _ = outside::open(folder);
        }
    }

    true
}

fn page_window(app: &AppHandle, features: NewWindowFeatures) -> tauri::Result<WebviewWindow> {
    static OPENED: AtomicUsize = AtomicUsize::new(0);

    let label = format!("page-{}", OPENED.fetch_add(1, Ordering::Relaxed));
    let blank = WebviewUrl::External(Url::parse("about:blank").expect("a fixed address"));

    let mut window = with_links(app, WebviewWindowBuilder::new(app, label, blank));

    // On Linux the windows share their downloads, so the main one hears all.
    if cfg!(target_os = "macos") {
        window = window.on_download(downloaded);
    }

    window
        .window_features(features)
        .title("Pipoca")
        .on_document_title_changed(|window, title| {
            let _ = window.set_title(&title);
        })
        .build()
}

pub(crate) fn main_window(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window("main")
}

fn tray_menu(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let desktop = app.state::<Desktop>();
    let connections = desktop.connections.lock().unwrap().clone();
    let labels: Vec<(String, String)> = {
        let running = desktop.running.lock().unwrap();

        connections
            .into_iter()
            .map(|connection| {
                let label = if running.contains_key(&connection.id) {
                    format!("● {}", connection.name)
                } else {
                    connection.name
                };

                (format!("open:{}", connection.id), label)
            })
            .collect()
    };

    // Off the main thread, making a menu item waits for the main thread,
    // so no lock may be held here that the main thread could be waiting for.
    let menu = Menu::new(app)?;

    for (id, label) in labels {
        menu.append(&MenuItem::with_id(app, id, label, true, None::<&str>)?)?;
    }

    menu.append(&PredefinedMenuItem::separator(app)?)?;

    if let Some(version) = update::available(app) {
        menu.append(&MenuItem::with_id(
            app,
            "connections",
            format!("Update to {version}…"),
            true,
            None::<&str>,
        )?)?;
    }

    menu.append(&MenuItem::with_id(
        app,
        "connections",
        "Connections…",
        true,
        None::<&str>,
    )?)?;
    menu.append(&MenuItem::with_id(
        app,
        "quit",
        "Quit Pipoca",
        true,
        None::<&str>,
    )?)?;

    Ok(menu)
}

pub(crate) fn refresh_tray(app: &AppHandle) {
    if let (Some(tray), Ok(menu)) = (app.tray_by_id("main"), tray_menu(app)) {
        let _ = tray.set_menu(Some(menu));
    }
}

fn home() -> String {
    std::env::var("HOME").unwrap_or_else(|_| "/".to_owned())
}

// An app opened from the Finder gets a bare PATH, and Sessions need the
// tools the person's shell finds, such as git.
fn login_path() -> Option<String> {
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".to_owned());
    let marker = "__PIPOCA_PATH__";
    let mut command = Command::new(shell);

    outside::clean(&mut command);
    let output = command
        .args(["-ilc", &format!("printf '{marker}%s{marker}' \"$PATH\"")])
        .stdin(Stdio::null())
        .output()
        .ok()?;

    let stdout = String::from_utf8_lossy(&output.stdout);
    let path = stdout.split(marker).nth(1)?;

    (!path.is_empty()).then(|| path.to_owned())
}

// A file it can't read is put aside, since people edit it by hand and the
// next save would write over it.
fn load(file: &Path) -> (Vec<Connection>, Option<PathBuf>) {
    let Ok(json) = fs::read(file) else {
        return (this_mac(), None);
    };

    match serde_json::from_slice(&json) {
        Ok(connections) => (connections, None),
        Err(_) => {
            let aside = file.with_extension("unread.json");
            let _ = fs::rename(file, &aside);

            (this_mac(), Some(aside))
        }
    }
}

fn this_mac() -> Vec<Connection> {
    vec![Connection {
        id: "this-mac".to_owned(),
        name: if cfg!(target_os = "macos") {
            "This Mac"
        } else {
            "This computer"
        }
        .to_owned(),
        place: Place::ThisMac {
            folders: vec![],
            port: None,
        },
        at_login: false,
    }]
}

fn main() {
    // Downloads land here for someone without a Downloads folder.
    let _ = std::env::set_current_dir(home());

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(window) = main_window(app) {
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            Some(vec![AT_LOGIN]),
        ))
        .setup(|app| {
            let file = app.path().app_config_dir()?.join("connections.json");
            let (connections, unread) = load(&file);
            let at_login = std::env::args().any(|arg| arg == AT_LOGIN);

            // With only this machine to open, there is nothing to pick.
            let first = match connections.as_slice() {
                [only]
                    if !at_login
                        && unread.is_none()
                        && matches!(only.place, Place::ThisMac { .. }) =>
                {
                    Some(only.id.clone())
                }
                _ => None,
            };

            app.manage(Desktop {
                file,
                logs: app.path().app_log_dir()?,
                connections: Mutex::new(connections.clone()),
                running: Mutex::new(HashMap::new()),
                launcher: Mutex::new(None),
                path: login_path(),
                signing_in: Mutex::new(HashMap::new()),
                first: Mutex::new(first),
                stopped: Mutex::new(HashMap::new()),
                unread,
            });
            app.manage(update::Updates::default());

            sign_in::listen(app.handle());
            update::watch(app.handle());

            let window = build_window(app.handle())?;
            *app.state::<Desktop>().launcher.lock().unwrap() = window.url().ok();

            TrayIconBuilder::with_id("main")
                .icon(app.default_window_icon().ok_or("no icon")?.clone())
                .tooltip("Pipoca")
                .menu(&tray_menu(app.handle())?)
                .show_menu_on_left_click(true)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "quit" => app.exit(0),
                    "connections" => show_launcher(app),
                    id => {
                        if let Some(id) = id.strip_prefix("open:") {
                            let _ = start(app, id, true);
                        }
                    }
                })
                .build(app)?;

            if at_login {
                for connection in connections.iter().filter(|c| c.at_login) {
                    let _ = start(app.handle(), &connection.id, false);
                }
            } else {
                window.show()?;
            }

            Ok(())
        })
        .on_window_event(|window, event| {
            // Sessions keep running with the window closed, as with a
            // server started from a terminal.
            if let (WindowEvent::CloseRequested { api, .. }, "main") = (event, window.label()) {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .invoke_handler(tauri::generate_handler![
            list,
            save,
            open,
            stop,
            show_log,
            free_port,
            update::update
        ])
        .build(tauri::generate_context!())
        .expect("Pipoca could not start");

    app.run(|app, event| match event {
        RunEvent::Exit => {
            let running = std::mem::take(&mut *app.state::<Desktop>().running.lock().unwrap());

            for pid in running.into_values().filter_map(|r| r.pid) {
                terminate(pid);
            }
        }
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { .. } => {
            if let Some(window) = main_window(app) {
                let _ = window.show();
                let _ = window.set_focus();
            }
        }
        _ => {}
    });
}
