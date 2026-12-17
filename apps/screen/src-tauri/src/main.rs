// Silas Portals as a screen (ADR-0019, ADR-0092): a small menu-bar app that reaches the hub on
// the Windows PC over the private network. No core, no Node and no data home here: a pair
// window, the hub window (pages the hub serves), a menu-bar icon and a hotkey.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod client;
mod contract;
mod hub;
mod log;
mod session;
mod settings;
mod store;

use client::HubClient;
use hub::Hub;
use serde::Serialize;
use session::{OpenError, Status};
use settings::Settings;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread;
use std::time::Duration;
use store::{KeyStore, MemoryStore, TokenStore};
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::webview::NewWindowResponse;
use tauri::{AppHandle, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder, WindowEvent, Wry};
use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

const HUB: &str = "hub";
const PAIR: &str = "pair";
/// Shows or hides the hub window: Control+Option+H on a Mac, Ctrl+Alt+H on Windows.
const HOTKEY: &str = "Ctrl+Alt+KeyH";
/// How often the menu's status line asks the hub.
const POLL: Duration = Duration::from_secs(20);
/// How long the app waits at exit for the hub to revoke the hub window's token.
const EXIT_WAIT: Duration = Duration::from_secs(2);
/// Passed by the login item, so a start at login opens no window.
const AT_LOGIN: &str = "--at-login";
/// Dev only, with a loopback hub: pair at start with this code, no pair window.
const PAIR_CODE: &str = "--pair-code";
/// Dev only, with a loopback hub: the device token in memory, not the OS key store.
const MEMORY_STORE: &str = "--memory-store";

struct Screen {
    /// The app's own data folder: settings.json and screen.log.
    dir: PathBuf,
    settings: Mutex<Settings>,
    status: Mutex<Status>,
    /// What the pair window says first, such as "This device was unpaired".
    notice: Mutex<Option<String>>,
    /// The open hub window's child token id, and its hub.
    child: Mutex<Option<(String, Hub)>>,
    opening: AtomicBool,
    /// --memory-store: the token held here, and nothing saved to settings.json.
    memory: Option<Arc<MemoryStore>>,
}

struct Tray {
    status: MenuItem<Wry>,
    pair: MenuItem<Wry>,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

fn screen(app: &AppHandle) -> tauri::State<'_, Screen> {
    app.state::<Screen>()
}

/// The hub the app is set to, if any.
fn current_hub(app: &AppHandle) -> Option<Hub> {
    let hub = lock(&screen(app).settings).hub.clone()?;
    Hub::parse(&hub).ok()
}

fn store_for(app: &AppHandle, hub: &Hub) -> Arc<dyn TokenStore> {
    match &screen(app).memory {
        Some(memory) => memory.clone(),
        None => Arc::new(KeyStore::new(&app.config().identifier, &hub.origin())),
    }
}

/// Saves the settings, unless this is a --memory-store run.
fn save_settings(app: &AppHandle) {
    let s = screen(app);
    if s.memory.is_some() {
        return;
    }
    if let Err(e) = lock(&s.settings).save(&s.dir) {
        log::line(&e);
    }
}

fn set_status(app: &AppHandle, status: Status) {
    if let Some(tray) = app.try_state::<Tray>() {
        let _ = tray.status.set_text(status.line());
        let _ = tray.pair.set_text(if status.paired() {
            "Unpair this device"
        } else {
            "Pair…"
        });
    }
    *lock(&screen(app).status) = status;
}

fn show(w: &tauri::WebviewWindow) {
    let _ = w.unminimize();
    let _ = w.show();
    let _ = w.set_focus();
}

fn open_pair(app: &AppHandle) {
    if let Some(w) = app.get_webview_window(PAIR) {
        show(&w);
        return;
    }
    let built = WebviewWindowBuilder::new(app, PAIR, WebviewUrl::App("pair.html".into()))
        .title("Pair with the hub")
        .inner_size(440.0, 460.0)
        .resizable(false)
        .build();
    if let Err(e) = built {
        log::line(&format!("pair window: {e}"));
    }
}

/// Shows the hub window, opening it with a fresh child token when there is none. With `home`
/// (the menu's Open hub), a window that went to a portal's page goes back to hub.html.
fn open_hub(app: &AppHandle, home: bool) {
    if let Some(w) = app.get_webview_window(HUB) {
        if home {
            go_home(app, &w);
        }
        show(&w);
        return;
    }
    let Some(hub) = current_hub(app) else {
        open_pair(app);
        return;
    };
    if screen(app).opening.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    thread::spawn(move || {
        let store = store_for(&app, &hub);
        match session::mint_child(&HubClient::new(hub.clone()), &store) {
            Ok(child) => {
                log::line("window token minted");
                build_hub(&app, &hub, child);
            }
            Err(OpenError::NotPaired) => open_pair(&app),
            Err(OpenError::Unpaired) => unpaired(&app),
            Err(OpenError::Other(e)) => {
                log::line(&format!("hub window: {e}"));
                set_status(&app, Status::Unreachable);
            }
        }
        screen(&app).opening.store(false, Ordering::SeqCst);
    });
}

fn build_hub(app: &AppHandle, hub: &Hub, child: session::Child) {
    let page = match url::Url::parse(&hub.at(contract::HUB_PAGE)) {
        Ok(page) => page,
        Err(e) => return log::line(&format!("hub window: {e}")),
    };
    let allowed = hub.clone();
    // No capability names this window or the hub's origin: its page gets no app commands.
    let built = WebviewWindowBuilder::new(app, HUB, WebviewUrl::External(page))
        .title("Silas Portals")
        .inner_size(1280.0, 820.0)
        .min_inner_size(480.0, 360.0)
        // The main frame only: no frame the page embeds sees the token.
        .initialization_script(session::boot_script(hub, &child))
        .on_navigation(move |url| {
            let ok = allowed.allows(url);
            if !ok {
                log::line("hub window: a navigation off the hub was blocked");
            }
            ok
        })
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .build();
    match built {
        Ok(w) => {
            log::line("hub window opened");
            *lock(&screen(app).child) = Some((child.id, hub.clone()));
            let app = app.clone();
            w.on_window_event(move |e| {
                if let WindowEvent::Destroyed = e {
                    revoke_child(&app);
                }
            });
        }
        Err(e) => {
            log::line(&format!("hub window: {e}"));
            let store = store_for(app, hub);
            session::revoke_child(&HubClient::new(hub.clone()), &store, &child.id);
        }
    }
}

/// Revokes the hub window's child token, off the main thread.
fn revoke_child(app: &AppHandle) {
    if let Some(revoke) = child_revoke(app) {
        thread::spawn(revoke);
    }
}

/// At the menu's Quit, and at exit (logout, restart, shutdown), where the process ends right after
/// `RunEvent::Exit`, the revoke is waited for, briefly; a token it misses goes at the next
/// connected start.
fn revoke_child_at_exit(app: &AppHandle) {
    if let Some(revoke) = child_revoke(app)
        && !wait_at_most(EXIT_WAIT, revoke)
    {
        log::line("exit: the hub didn't answer in time; the window token goes at the next start");
    }
}

/// Takes the hub window's child token and returns the call that revokes it.
fn child_revoke(app: &AppHandle) -> Option<impl FnOnce() + Send + 'static> {
    let (id, hub) = lock(&screen(app).child).take()?;
    let store = store_for(app, &hub);
    Some(move || {
        if session::revoke_child(&HubClient::new(hub), &store, &id) {
            log::line("hub window closed and token revoked");
        }
    })
}

/// Runs `work` on its own thread and waits for it, at most `bound`: whether it finished.
fn wait_at_most(bound: Duration, work: impl FnOnce() + Send + 'static) -> bool {
    let (done, finished) = std::sync::mpsc::channel();
    thread::spawn(move || {
        work();
        let _ = done.send(());
    });
    finished.recv_timeout(bound).is_ok()
}

/// The menu's Open hub takes a window that went to a portal's page back to hub.html.
fn go_home(app: &AppHandle, w: &tauri::WebviewWindow) {
    let Some(hub) = current_hub(app) else { return };
    let at_home = w
        .url()
        .is_ok_and(|u| hub.allows(&u) && u.path() == contract::HUB_PAGE);
    if !at_home && let Ok(home) = url::Url::parse(&hub.at(contract::HUB_PAGE)) {
        let _ = w.navigate(home);
    }
}

/// Shows the hub window, or hides it when it is in front.
fn toggle_hub(app: &AppHandle) {
    match app.get_webview_window(HUB) {
        Some(w) if w.is_visible().unwrap_or(false) && w.is_focused().unwrap_or(false) => {
            let _ = w.hide();
        }
        _ => open_hub(app, false),
    }
}

/// The hub refused the device token: the store is clear already (session.rs).
fn unpaired(app: &AppHandle) {
    lock(&screen(app).child).take();
    if let Some(w) = app.get_webview_window(HUB) {
        let _ = w.destroy();
    }
    *lock(&screen(app).notice) =
        Some("This device was unpaired. Pair it again with a new code from the hub.".into());
    set_status(app, Status::NotPaired);
    open_pair(app);
}

/// The menu's "Unpair this device": the window token goes, then the device token.
fn unpair(app: &AppHandle) {
    let app = app.clone();
    thread::spawn(move || {
        if let Some((id, hub)) = lock(&screen(&app).child).take() {
            session::revoke_child(&HubClient::new(hub.clone()), &store_for(&app, &hub), &id);
        }
        if let Some(w) = app.get_webview_window(HUB) {
            let _ = w.destroy();
        }
        // The hub revokes the device first; the token is forgotten here either way.
        let told = match current_hub(&app) {
            Some(hub) => {
                session::unpair_device(&HubClient::new(hub.clone()), &store_for(&app, &hub))
            }
            None => Ok(()),
        };
        lock(&screen(&app).settings).device_name = None;
        save_settings(&app);
        log::line("unpaired from the menu");
        set_status(&app, Status::NotPaired);
        if let Err(e) = told {
            *lock(&screen(&app).notice) = Some(e);
            open_pair(&app);
        }
    });
}

/// The menu's Quit: the hub window goes at once, and the app ends once the hub has revoked its
/// token or EXIT_WAIT has passed, never the client's full wait on a hub that doesn't answer. A
/// token it misses goes at the next connected start (`watch`).
fn quit(app: &AppHandle) {
    if let Some(w) = app.get_webview_window(HUB) {
        let _ = w.hide();
    }
    let app = app.clone();
    thread::spawn(move || {
        revoke_child_at_exit(&app);
        app.exit(0);
    });
}

/// Asks the hub how things stand every POLL; first revokes what an earlier run left.
fn watch(app: &AppHandle, open_at_start: bool, pair_code: Option<String>) {
    let app = app.clone();
    thread::spawn(move || {
        // --pair-code (dev, loopback hubs only): pair first, as the pair window would.
        if let (Some(code), Some(hub)) = (pair_code, current_hub(&app)) {
            let store = store_for(&app, &hub);
            match session::pair(&hub, &code, store.as_ref()) {
                Ok(device) => paired(&app, &hub, &device.name),
                Err(e) => log::line(&format!("--pair-code: {e}")),
            }
        }
        let mut swept = false;
        let mut opened = !open_at_start;
        // The log gets a status line when the status changes, not at every POLL.
        let mut last: Option<Status> = None;
        loop {
            let status = match current_hub(&app) {
                None => Status::NotPaired,
                Some(hub) => {
                    let client = HubClient::new(hub.clone());
                    let store = store_for(&app, &hub);
                    let status = session::check(&client, &store);
                    if status == Status::Connected && !swept {
                        swept = true;
                        let keep = lock(&screen(&app).child).as_ref().map(|c| c.0.clone());
                        let gone = session::revoke_leftovers(&client, &store, keep.as_deref());
                        log::line(&format!("revoked {gone} window token(s) left from before"));
                    }
                    status
                }
            };
            if last.as_ref() != Some(&status) {
                log::line(&status.line());
                last = Some(status.clone());
            }
            if status == Status::Unpaired {
                unpaired(&app);
            } else {
                let paired = status.paired();
                set_status(&app, status);
                if !opened {
                    opened = true;
                    if paired {
                        open_hub(&app, true);
                    } else {
                        open_pair(&app);
                    }
                }
            }
            thread::sleep(POLL);
        }
    });
}

fn create_tray(app: &tauri::App) -> tauri::Result<()> {
    let status = MenuItem::with_id(app, "status", "Hub: checking…", false, None::<&str>)?;
    let open = MenuItem::with_id(app, "hub", "Open hub", true, None::<&str>)?;
    let pair = MenuItem::with_id(app, "pair", "Pair…", true, None::<&str>)?;
    let at_login = app.autolaunch().is_enabled().unwrap_or(false);
    let autostart = CheckMenuItem::with_id(
        app,
        "autostart",
        "Open at login",
        true,
        at_login,
        None::<&str>,
    )?;
    let exit = MenuItem::with_id(app, "quit", "Quit Silas Portals", true, None::<&str>)?;
    let menu = Menu::with_items(
        app,
        &[
            &status,
            &PredefinedMenuItem::separator(app)?,
            &open,
            &pair,
            &PredefinedMenuItem::separator(app)?,
            &autostart,
            &PredefinedMenuItem::separator(app)?,
            &exit,
        ],
    )?;
    let mut tray = TrayIconBuilder::with_id("main")
        .tooltip("Silas Portals")
        .menu(&menu)
        .on_menu_event(move |app, e| match e.id.as_ref() {
            "hub" => open_hub(app, true),
            "pair" => {
                if screen(app).status.lock().is_ok_and(|s| s.paired()) {
                    unpair(app);
                } else {
                    open_pair(app);
                }
            }
            "autostart" => set_autostart(app, &autostart),
            "quit" => quit(app),
            _ => {}
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    app.manage(Tray { status, pair });
    Ok(())
}

fn set_autostart(app: &AppHandle, item: &CheckMenuItem<Wry>) {
    // The click has already toggled the check mark.
    let want = item.is_checked().unwrap_or(false);
    let manager = app.autolaunch();
    let result = if want {
        manager.enable()
    } else {
        manager.disable()
    };
    if let Err(e) = result {
        log::line(&format!("open at login: {e}"));
        let _ = item.set_checked(!want);
    }
}

#[derive(Serialize)]
struct PairInfo {
    hub: Option<String>,
    notice: Option<String>,
}

/// What the pair window shows first: the hub it is set to, and why it opened.
#[tauri::command]
fn pair_info(app: AppHandle) -> PairInfo {
    let s = screen(&app);
    PairInfo {
        hub: lock(&s.settings).hub.clone(),
        notice: lock(&s.notice).clone(),
    }
}

/// Exchanges a pairing code for the device token, kept in the key store. The page gets the
/// device's name back, never the token.
#[tauri::command]
async fn pair(app: AppHandle, hub: String, code: String) -> Result<String, String> {
    let hub = Hub::parse(&hub)?;
    let store = store_for(&app, &hub);
    let target = hub.clone();
    let device =
        tauri::async_runtime::spawn_blocking(move || session::pair(&target, &code, &store))
            .await
            .map_err(|e| e.to_string())??;
    paired(&app, &hub, &device.name);
    if let Some(w) = app.get_webview_window(PAIR) {
        let _ = w.close();
    }
    open_hub(&app, true);
    Ok(device.name)
}

/// After a pairing (the pair window or --pair-code): the hub and the device's name are saved,
/// and another hub's pairing, if there was one, ends.
fn paired(app: &AppHandle, hub: &Hub, device_name: &str) {
    log::line(&format!("paired as {device_name}"));
    let previous = current_hub(app);
    {
        let s = screen(app);
        let mut settings = lock(&s.settings);
        settings.hub = Some(hub.origin());
        settings.device_name = Some(device_name.to_string());
        *lock(&s.notice) = None;
    }
    save_settings(app);
    if let Some(old) = previous.filter(|old| old != hub) {
        forget_hub(app, old);
    }
    set_status(app, Status::Connected);
}

/// The hub this device was paired with before: its window closes, and that hub revokes the old
/// device token (its window tokens with it) before it is forgotten here, as "Unpair this device"
/// does, off the calling thread. A --memory-store run keeps one token for every hub, the new one
/// now, so it has nothing to forget.
fn forget_hub(app: &AppHandle, old: Hub) {
    if screen(app).memory.is_some() {
        return;
    }
    // Any open hub window is the old hub's: its page and its window token are that hub's.
    lock(&screen(app).child).take();
    if let Some(w) = app.get_webview_window(HUB) {
        // destroy() is only queued here, so the `open_hub` after a pairing may still find this
        // window. Once it is gone, the new hub's opens: Tauri drops the label before a window's
        // own listeners hear Destroyed. Only this window carries the handler, so it runs once.
        let reopen = app.clone();
        w.on_window_event(move |e| {
            if let WindowEvent::Destroyed = e {
                open_hub(&reopen, true);
            }
        });
        let _ = w.destroy();
    }
    let store = store_for(app, &old);
    thread::spawn(
        move || match session::unpair_device(&HubClient::new(old), &store) {
            Ok(()) => log::line("the previous hub's pairing was ended"),
            Err(e) => log::line(&format!("the previous hub: {e}")),
        },
    );
}

/// The value after `flag` on the command line.
fn argument(flag: &str) -> Option<String> {
    let args: Vec<String> = std::env::args().collect();
    let i = args.iter().position(|a| a == flag)?;
    args.get(i + 1).cloned()
}

/// --pair-code and --memory-store are for a dev run against a core on this machine only.
fn dev_flags_allowed(hub: Option<&Hub>) -> Result<(), String> {
    match hub {
        Some(hub) if hub.is_loopback() => Ok(()),
        _ => Err(format!(
            "{PAIR_CODE} and {MEMORY_STORE} work only with a hub on this machine: \
             --hub http://127.0.0.1:<port> (or localhost, or [::1])."
        )),
    }
}

/// `--hub <url>`: the hub for this run (dev), before anything saved.
fn hub_argument() -> Option<Hub> {
    match Hub::parse(&argument("--hub")?) {
        Ok(hub) => Some(hub),
        Err(e) => {
            eprintln!("--hub: {e}");
            None
        }
    }
}

fn main() {
    let hub_arg = hub_argument();
    let at_login = std::env::args().any(|a| a == AT_LOGIN);
    let pair_code = argument(PAIR_CODE);
    let memory = std::env::args().any(|a| a == MEMORY_STORE);
    // The dev flags take the hub from --hub, never from saved settings.
    if (pair_code.is_some() || memory)
        && let Err(e) = dev_flags_allowed(hub_arg.as_ref())
    {
        eprintln!("{e}");
        std::process::exit(2);
    }
    let app = tauri::Builder::default()
        // First, so a second launch hands over before anything else starts.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            open_hub(app, true);
        }))
        .plugin(
            tauri_plugin_autostart::Builder::new()
                // Not the Windows shell's "Silas Portals": both may run on one Windows PC.
                .app_name("Silas Portals Screen")
                .args([AT_LOGIN])
                .build(),
        )
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _shortcut, event| {
                    if event.state() == ShortcutState::Pressed {
                        toggle_hub(app);
                    }
                })
                .build(),
        )
        .invoke_handler(tauri::generate_handler![pair, pair_info])
        .setup(move |app| {
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);
            let dir = app.path().app_data_dir()?;
            log::init(&dir);
            log::line(concat!("screen ", env!("CARGO_PKG_VERSION"), " starting"));
            let mut settings = Settings::load(&dir);
            if let Some(hub) = &hub_arg {
                settings.hub = Some(hub.origin());
            }
            if pair_code.is_some() || memory {
                log::line("dev run: --pair-code or --memory-store");
            }
            app.manage(Screen {
                dir,
                settings: Mutex::new(settings),
                status: Mutex::new(Status::NotPaired),
                notice: Mutex::new(None),
                child: Mutex::new(None),
                opening: AtomicBool::new(false),
                memory: memory.then(|| Arc::new(MemoryStore::default())),
            });
            create_tray(app)?;
            // A taken hotkey must not stop the app.
            match HOTKEY.parse::<Shortcut>() {
                Ok(keys) => {
                    if let Err(e) = app.global_shortcut().register(keys) {
                        log::line(&format!("hotkey {HOTKEY}: {e}"));
                    }
                }
                Err(e) => log::line(&format!("hotkey {HOTKEY}: {e}")),
            }
            watch(app.handle(), !at_login, pair_code.clone());
            Ok(())
        })
        .build(tauri::generate_context!());
    let app = match app {
        Ok(app) => app,
        Err(e) => {
            eprintln!("Silas Portals can't start: {e}");
            std::process::exit(1);
        }
    };
    app.run(|app, event| match event {
        // The menu-bar icon keeps the app alive with no window open: only Quit exits.
        RunEvent::ExitRequested {
            api, code: None, ..
        } => api.prevent_exit(),
        RunEvent::Exit => revoke_child_at_exit(app),
        _ => {}
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_exit_waits_for_the_revoke_but_no_longer_than_its_bound() {
        let ran = Arc::new(AtomicBool::new(false));
        let flag = ran.clone();
        assert!(wait_at_most(Duration::from_secs(5), move || {
            flag.store(true, Ordering::SeqCst)
        }));
        assert!(ran.load(Ordering::SeqCst));

        let started = std::time::Instant::now();
        assert!(!wait_at_most(Duration::from_millis(50), || {
            thread::sleep(Duration::from_secs(2))
        }));
        assert!(started.elapsed() < Duration::from_secs(1));
    }

    #[test]
    fn the_hotkey_parses() {
        assert!(HOTKEY.parse::<Shortcut>().is_ok());
    }

    #[test]
    fn the_dev_flags_want_a_hub_on_this_machine() {
        let local = Hub::parse("http://127.0.0.1:4321").unwrap();
        assert!(dev_flags_allowed(Some(&local)).is_ok());
        let remote = Hub::parse("https://hub.example.test").unwrap();
        let refused = dev_flags_allowed(Some(&remote)).unwrap_err();
        assert!(refused.contains("this machine"));
        assert!(dev_flags_allowed(None).is_err());
    }
}
