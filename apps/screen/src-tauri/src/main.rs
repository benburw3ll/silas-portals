// Silas Portals as a screen (ADR-0019, ADR-0092): a small menu-bar app that reaches the hub on
// the Windows PC over the private network. No core, no Node and no data home here: a pair
// window that finds the hub by itself, the hub window (pages the hub serves), a page of its own in
// its place while the hub can't be reached, a menu-bar icon and a hotkey.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod client;
mod contract;
mod find;
mod hub;
mod log;
mod reach;
mod session;
mod settings;
mod store;
#[cfg(test)]
mod testing;

use client::HubClient;
use find::{Outside, Step};
use hub::Hub;
use reach::{End, Load, Stage, Why};
use serde::Serialize;
use session::{Child, OpenError, Status};
use settings::Settings;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread;
use std::time::Duration;
use store::{KeyStore, MemoryStore, TokenStore};
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::webview::{NewWindowResponse, PageLoadEvent};
use tauri::{
    AppHandle, Manager, PhysicalPosition, PhysicalSize, RunEvent, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, WindowEvent, Wry,
};
use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

const HUB: &str = "hub";
const PAIR: &str = "pair";
/// The app's own page (pages/offline.html), in the hub window's place while the hub can't be
/// reached. As the hub window, it has no capability.
const OFFLINE: &str = "offline";
/// Shows or hides the hub window: Control+Option+H on a Mac, Ctrl+Alt+H on Windows.
const HOTKEY: &str = "Ctrl+Alt+KeyH";
/// How often the menu's status line asks the hub.
const POLL: Duration = Duration::from_secs(20);
/// How long one question about the hub's health may take while a window waits for it.
const HEALTH_WAIT: Duration = Duration::from_secs(3);
/// How long a page must stay up before earlier failures are forgotten.
const LASTED: Duration = Duration::from_secs(60);
/// How long the app waits at exit for the hub to revoke the hub window's token.
const EXIT_WAIT: Duration = Duration::from_secs(2);
/// Passed by the login item, so a start at login opens no window.
const AT_LOGIN: &str = "--at-login";
/// Asks the running app to quit as its menu does, its window token revoked first; with none
/// running it does nothing. `pnpm screen boot` and the install script use it.
const QUIT: &str = "--quit";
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
    /// The hub window's child token id, and its hub.
    child: Mutex<Option<(String, Hub)>>,
    /// Held while a window token is made or the leftovers go, so no new one goes with them.
    minting: Mutex<()>,
    /// Whether the hub may still hold window tokens no window has.
    leftovers: AtomicBool,
    /// The hub window that is on its way, if any.
    opening: Mutex<Option<Opening>>,
    /// Counts the pages sent for in the hub window: only the newest is watched.
    pages: AtomicU64,
    /// How often in a row the hub's page failed with the hub answering.
    failures: AtomicU32,
    /// Where the window that made room for the next one was.
    place: Mutex<Option<Place>>,
    /// The counts the last look for the hub logged: machines online, hubs.
    looked: Mutex<Option<(usize, usize)>>,
    /// --memory-store: the token held here, and nothing saved to settings.json.
    memory: Option<Arc<MemoryStore>>,
}

/// A hub window on its way: minting its token, or waiting for the hub behind the app's own page.
struct Opening {
    hub: Hub,
    /// The page's Try again.
    again: Sender<()>,
    /// Set when nobody waits for it any more.
    over: Arc<AtomicBool>,
}

type Place = (PhysicalPosition<i32>, PhysicalSize<u32>);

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

fn show(w: &WebviewWindow) {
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
        .title("Pair with your PC")
        .inner_size(460.0, 580.0)
        .resizable(false)
        .build();
    if let Err(e) = built {
        log::line(&format!("pair window: {e}"));
    }
}

/// Shows the hub window, opening it with a fresh child token when there is none. With `home`
/// (the menu's Open hub, or a second launch), a window that went to a portal's page goes back to
/// hub.html, and one whose hub is gone makes room for the app's own page.
fn open_hub(app: &AppHandle, home: bool) {
    if let Some(w) = app.get_webview_window(HUB) {
        if home {
            go_home(app, &w);
            ask_the_hub(app);
        }
        show(&w);
        return;
    }
    let Some(hub) = current_hub(app) else {
        open_pair(app);
        return;
    };
    if let Some(w) = app.get_webview_window(OFFLINE) {
        show(&w);
    }
    bring_hub(app, &hub, None);
}

/// Opens the hub window off the calling thread: a fresh child token, then the hub's page, or the
/// app's own page for as long as the hub can't be reached (reach.rs). One at a time: asked for
/// again, the one on its way tries at once. `failed` starts with the app's own page.
fn bring_hub(app: &AppHandle, hub: &Hub, failed: Option<(Why, Duration)>) {
    let over = Arc::new(AtomicBool::new(false));
    let (again, pressed) = mpsc::channel();
    {
        let s = screen(app);
        let mut opening = lock(&s.opening);
        if let Some(now) = opening.as_ref() {
            if now.hub == *hub && !now.over.load(Ordering::SeqCst) {
                let _ = now.again.send(());
                return;
            }
            now.over.store(true, Ordering::SeqCst);
        }
        *opening = Some(Opening {
            hub: hub.clone(),
            again,
            over: over.clone(),
        });
    }
    let windows = Windows {
        app: app.clone(),
        hub: hub.clone(),
        store: store_for(app, hub),
        over: over.clone(),
    };
    thread::spawn(move || {
        let client = HubClient::new(windows.hub.clone());
        let end = reach::bring(&client, &windows, &pressed, failed);
        let app = &windows.app;
        {
            let s = screen(app);
            let mut opening = lock(&s.opening);
            if opening
                .as_ref()
                .is_some_and(|o| Arc::ptr_eq(&o.over, &over))
            {
                *opening = None;
            }
        }
        match end {
            // Only now, with nothing on its way: a hub that goes silent here holds no window up.
            End::Hub => sweep(app, &client, &windows.store),
            End::GivenUp => {}
            End::NotPaired => {
                close(app, OFFLINE);
                open_pair(app);
            }
            End::Unpaired => unpaired(app),
        }
    });
}

/// The real windows for reach.rs.
struct Windows {
    app: AppHandle,
    hub: Hub,
    store: Arc<dyn TokenStore>,
    over: Arc<AtomicBool>,
}

impl Stage for Windows {
    fn child(&self) -> Result<Child, OpenError> {
        let s = screen(&self.app);
        let _one = lock(&s.minting);
        let child = session::mint_child(&HubClient::new(self.hub.clone()), &self.store)?;
        log::line("window token minted");
        *lock(&s.child) = Some((child.id.clone(), self.hub.clone()));
        Ok(child)
    }

    fn hub(&self, child: Child) {
        if !self.wanted() {
            revoke_child(&self.app, &child.id);
            return;
        }
        let own = self.app.get_webview_window(OFFLINE);
        if let Some(w) = &own {
            keep_place(&self.app, w);
        }
        // An own page the owner had hidden with the hotkey stays out of sight as the hub's page.
        let seen = own.as_ref().is_none_or(|w| w.is_visible().unwrap_or(true));
        build_hub(&self.app, &self.hub, child, seen);
        close(&self.app, OFFLINE);
        set_status(&self.app, Status::Connected);
    }

    fn own_page(&self, why: &Why) {
        if *why == Why::Unreachable {
            set_status(&self.app, Status::Unreachable);
        }
        show_own_page(&self.app, &self.hub, why, &self.over);
    }

    fn wanted(&self) -> bool {
        !self.over.load(Ordering::SeqCst)
    }
}

/// Nobody waits for the hub window any more: the app's own page closes, if it shows.
fn stop_opening(app: &AppHandle) {
    if let Some(now) = lock(&screen(app).opening).take() {
        now.over.store(true, Ordering::SeqCst);
    }
    close(app, OFFLINE);
}

fn close(app: &AppHandle, label: &str) {
    if let Some(w) = app.get_webview_window(label) {
        let _ = w.destroy();
    }
}

/// The hub's page and the app's own take turns in one place on the screen.
fn keep_place(app: &AppHandle, w: &WebviewWindow) {
    if let (Ok(at), Ok(size)) = (w.outer_position(), w.inner_size()) {
        *lock(&screen(app).place) = Some((at, size));
    }
}

fn take_place(app: &AppHandle, w: &WebviewWindow) {
    if let Some((at, size)) = lock(&screen(app).place).take() {
        let _ = w.set_size(size);
        let _ = w.set_position(at);
    }
}

fn build_hub(app: &AppHandle, hub: &Hub, child: Child, seen: bool) {
    let page = match url::Url::parse(&hub.at(contract::HUB_PAGE)) {
        Ok(page) => page,
        Err(e) => return log::line(&format!("hub window: {e}")),
    };
    let allowed = hub.clone();
    let (watched, on) = (app.clone(), hub.clone());
    // No capability names this window or the hub's origin: its page gets no app commands.
    let built = WebviewWindowBuilder::new(app, HUB, WebviewUrl::External(page))
        .title("Silas Portals")
        .inner_size(1280.0, 820.0)
        .min_inner_size(480.0, 360.0)
        .visible(seen)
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
        // Each page the window goes to is watched until it is up, or has failed.
        .on_page_load(move |_, load| {
            if matches!(load.event(), PageLoadEvent::Started) && on.allows(load.url()) {
                watch_page(&watched, &on);
            }
        })
        .build();
    match built {
        Ok(w) => {
            log::line("hub window opened");
            take_place(app, &w);
            let (gone, id) = (app.clone(), child.id);
            w.on_window_event(move |e| {
                if let WindowEvent::Destroyed = e {
                    revoke_child(&gone, &id);
                }
            });
            // The first page too: when it finds nobody, a Mac's web view reports nothing at all.
            watch_page(app, hub);
        }
        Err(e) => {
            log::line(&format!("hub window: {e}"));
            revoke_child(app, &child.id);
        }
    }
}

/// Watches the hub window's page, off the calling thread, until it shows something of the hub's
/// or has failed; then the app's own page takes its place.
fn watch_page(app: &AppHandle, hub: &Hub) {
    let turn = screen(app).pages.fetch_add(1, Ordering::SeqCst) + 1;
    let (app, hub) = (app.clone(), hub.clone());
    thread::spawn(move || {
        let load = reach::watch_page(
            &reach::PACE,
            || page_is_up(&app, &hub),
            || hub_answers(&hub),
            || {
                screen(&app).pages.load(Ordering::SeqCst) == turn
                    && app.get_webview_window(HUB).is_some()
            },
        );
        match load {
            Load::Up => {
                log::line("hub page loaded");
                // A page that comes up and goes again counts as failing, or it would reopen for good.
                thread::sleep(LASTED);
                let s = screen(&app);
                if s.pages.load(Ordering::SeqCst) == turn && app.get_webview_window(HUB).is_some() {
                    s.failures.store(0, Ordering::SeqCst);
                }
            }
            Load::Over => {}
            Load::Failed(why) => page_failed(&app, why),
        }
    });
}

/// Whether the hub window shows a page of the hub's own origin with something drawn in it. The
/// app asks the page; the page can't tell the app anything else.
fn page_is_up(app: &AppHandle, hub: &Hub) -> bool {
    let Some(w) = app.get_webview_window(HUB) else {
        return false;
    };
    let origin = serde_json::Value::String(hub.origin());
    let js = format!(
        "location.origin === {origin} && document.getElementById(\"{}\")?.childElementCount \
         ? \"up\" : \"not yet\"",
        contract::PAGE_ROOT
    );
    let (send, answer) = mpsc::channel();
    let asked = w.eval_with_callback(js, move |said| {
        let _ = send.send(said);
    });
    asked.is_ok()
        && answer
            .recv_timeout(Duration::from_secs(2))
            .is_ok_and(|said| said == "\"up\"")
}

fn hub_answers(hub: &Hub) -> bool {
    HubClient::with_wait(hub.clone(), HEALTH_WAIT)
        .health()
        .is_ok()
}

/// Asks the open window's hub whether it is there, off the calling thread.
fn ask_the_hub(app: &AppHandle) {
    let Some(hub) = current_hub(app) else { return };
    let app = app.clone();
    thread::spawn(move || {
        if !hub_answers(&hub) {
            page_failed(&app, Why::Unreachable);
        }
    });
}

/// The hub window has nothing of the hub's to show: it closes, its token with it, and the app's
/// own page takes its place until the hub answers.
fn page_failed(app: &AppHandle, why: Why) {
    let Some(w) = app.get_webview_window(HUB) else {
        return;
    };
    log::line(match why {
        Why::Unreachable => "hub page failed: the hub doesn't answer",
        _ => "hub page failed: nothing came up",
    });
    let seen = w.is_visible().unwrap_or(true);
    keep_place(app, &w);
    let _ = w.destroy();
    let Some(hub) = current_hub(app) else { return };
    // A window the owner has hidden just goes: the next Open hub makes a fresh one.
    if !seen {
        return;
    }
    let wait = if why == Why::Unreachable {
        reach::SOON
    } else {
        reach::wait_after(screen(app).failures.fetch_add(1, Ordering::SeqCst) + 1)
    };
    bring_hub(app, &hub, Some((why, wait)));
}

/// What the app's own page says.
#[derive(Serialize)]
struct Words {
    title: &'static str,
    text: String,
    hub: String,
}

fn words(hub: &Hub, why: &Why) -> Words {
    let (title, text) = match why {
        Why::Unreachable => (
            "Can't reach your PC",
            "Check that it is awake, that Silas Portals is running, and that Tailscale is on here and there.",
        ),
        Why::NoPage => (
            "The hub's page didn't come up",
            "The hub answers, but its page stayed empty.",
        ),
        Why::Refused(e) => ("The hub didn't open its page", e.as_str()),
    };
    Words {
        title,
        text: text.into(),
        hub: hub.origin(),
    }
}

/// Where the app's own page may go: nowhere. Its Try again is a link to `again`, which the app
/// takes as the press it is, so the page needs no command.
#[derive(Debug, PartialEq)]
enum OwnPage {
    Itself,
    TryAgain,
    Elsewhere,
}

fn own_page_goes(url: &url::Url) -> OwnPage {
    // tauri://localhost on a Mac, http://tauri.localhost on Windows.
    let ours = matches!(url.host_str(), Some("localhost" | "tauri.localhost"));
    match url.path() {
        "/offline.html" if ours => OwnPage::Itself,
        "/again" if ours => OwnPage::TryAgain,
        _ => OwnPage::Elsewhere,
    }
}

fn show_own_page(app: &AppHandle, hub: &Hub, why: &Why, over: &Arc<AtomicBool>) {
    let words = serde_json::json!(words(hub, why));
    if let Some(w) = app.get_webview_window(OFFLINE) {
        let _ = w.eval(format!("window.say({words})"));
        return;
    }
    let pressed = app.clone();
    let built = WebviewWindowBuilder::new(app, OFFLINE, WebviewUrl::App("offline.html".into()))
        .title("Silas Portals")
        .inner_size(1280.0, 820.0)
        .min_inner_size(480.0, 360.0)
        .initialization_script(format!("window.__WORDS__ = Object.freeze({words});"))
        .on_navigation(move |url| {
            let goes = own_page_goes(url);
            if goes == OwnPage::TryAgain
                && let Some(now) = lock(&screen(&pressed).opening).as_ref()
            {
                let _ = now.again.send(());
            }
            goes == OwnPage::Itself
        })
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .build();
    match built {
        Ok(w) => {
            log::line("the app's own page is shown until the hub answers");
            take_place(app, &w);
            let over = over.clone();
            w.on_window_event(move |e| {
                if let WindowEvent::Destroyed = e {
                    over.store(true, Ordering::SeqCst);
                }
            });
        }
        Err(e) => log::line(&format!("the app's own page: {e}")),
    }
}

/// Revokes a hub window's child token, off the calling thread.
fn revoke_child(app: &AppHandle, id: &str) {
    if let Some(revoke) = child_revoke(app, Some(id)) {
        thread::spawn(revoke);
    }
}

/// Revokes the window tokens no window has any more: an earlier run's (a crash, a forced quit),
/// or one whose window closed while the hub was away.
fn sweep(app: &AppHandle, client: &HubClient, store: &dyn TokenStore) {
    let s = screen(app);
    let _one = lock(&s.minting);
    if !s.leftovers.swap(false, Ordering::SeqCst) {
        return;
    }
    let keep = lock(&s.child).as_ref().map(|c| c.0.clone());
    let (gone, all) = session::revoke_leftovers(client, store, keep.as_deref());
    if !all {
        // The hub went away halfway: the next connected look takes the rest.
        s.leftovers.store(true, Ordering::SeqCst);
    }
    if all || gone > 0 {
        log::line(&format!("revoked {gone} window token(s) left from before"));
    }
}

/// At the menu's Quit, and at exit (logout, restart, shutdown), where the process ends right after
/// `RunEvent::Exit`, the revoke is waited for, briefly; a token it misses goes at the next
/// connected start.
fn revoke_child_at_exit(app: &AppHandle) {
    if let Some(revoke) = child_revoke(app, None)
        && !wait_at_most(EXIT_WAIT, revoke)
    {
        log::line("exit: the hub didn't answer in time; the window token goes at the next start");
    }
}

/// Takes the hub window's child token, or only the one with this id, and returns the call that
/// revokes it.
fn child_revoke(app: &AppHandle, only: Option<&str>) -> Option<impl FnOnce() + Send + 'static> {
    let (id, hub) =
        lock(&screen(app).child).take_if(|(id, _)| only.is_none_or(|only| only == id.as_str()))?;
    let store = store_for(app, &hub);
    let app = app.clone();
    Some(move || {
        if session::revoke_child(&HubClient::new(hub), &store, &id) {
            log::line("hub window closed and token revoked");
        } else {
            // The hub is away: it goes when the hub is back (`sweep`).
            screen(&app).leftovers.store(true, Ordering::SeqCst);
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
fn go_home(app: &AppHandle, w: &WebviewWindow) {
    let Some(hub) = current_hub(app) else { return };
    let at_home = w
        .url()
        .is_ok_and(|u| hub.allows(&u) && u.path() == contract::HUB_PAGE);
    if !at_home && let Ok(home) = url::Url::parse(&hub.at(contract::HUB_PAGE)) {
        let _ = w.navigate(home);
    }
}

/// Shows the hub window, or hides it (or the app's own page in its place) when it is in front.
fn toggle_hub(app: &AppHandle) {
    let in_front = [HUB, OFFLINE]
        .iter()
        .filter_map(|label| app.get_webview_window(label))
        .find(|w| w.is_visible().unwrap_or(false) && w.is_focused().unwrap_or(false));
    match in_front {
        Some(w) => {
            let _ = w.hide();
        }
        None => open_hub(app, false),
    }
}

/// The hub refused the device token: the store is clear already (session.rs).
fn unpaired(app: &AppHandle) {
    lock(&screen(app).child).take();
    stop_opening(app);
    close(app, HUB);
    *lock(&screen(app).notice) =
        Some("This device was unpaired. Pair it again with a new code from the PC.".into());
    set_status(app, Status::NotPaired);
    open_pair(app);
}

/// The menu's "Unpair this device": the window token goes, then the device token.
fn unpair(app: &AppHandle) {
    let app = app.clone();
    thread::spawn(move || {
        stop_opening(&app);
        // Taken first, so the lock is not held while the hub is asked.
        let held = lock(&screen(&app).child).take();
        if let Some((id, hub)) = held {
            session::revoke_child(&HubClient::new(hub.clone()), &store_for(&app, &hub), &id);
        }
        close(&app, HUB);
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
    stop_opening(app);
    if let Some(w) = app.get_webview_window(HUB) {
        let _ = w.hide();
    }
    let app = app.clone();
    thread::spawn(move || {
        revoke_child_at_exit(&app);
        app.exit(0);
    });
}

/// Asks the hub how things stand every POLL, and revokes the window tokens left behind.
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
                    if status == Status::Connected {
                        sweep(&app, &client, &store);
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

/// One look for the hub on the private network (find.rs). The pair window asks again while it
/// waits, and gets the hubs that answered, never the other machines.
#[tauri::command]
async fn find_hub(app: AppHandle) -> Result<Step, String> {
    let known = current_hub(&app);
    let look = tauri::async_runtime::spawn_blocking(move || {
        find::look(
            &find::ask_tailscale(),
            known.as_ref(),
            &find::answers_as_a_hub,
        )
    })
    .await
    .map_err(|e| e.to_string())?;
    let hubs = match &look.step {
        Step::Found { hubs } => hubs.len(),
        _ => 0,
    };
    // Counts only, and only when they change: a machine's name never reaches the log.
    let counts = Some((look.online, hubs));
    if std::mem::replace(&mut *lock(&screen(&app).looked), counts) != counts {
        log::line(&format!(
            "looked for the hub: {} other machine(s) online, {hubs} hub(s)",
            look.online
        ));
    }
    Ok(look.step)
}

/// Opens Tailscale's download page or its app, by name: the page can send no address.
#[tauri::command]
async fn open_outside(what: Outside) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || find::open(what))
        .await
        .map_err(|e| e.to_string())?
}

/// Exchanges a pairing code for the device token, kept in the key store. `hub` and `code` are an
/// address and a code, or the hub's whole pairing link in either. The page gets the device's name
/// back, never the token.
#[tauri::command]
async fn pair(app: AppHandle, hub: String, code: String) -> Result<String, String> {
    let (hub, code) = hub::pairing(&hub, &code)?;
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
    stop_opening(app);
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
    let app = tauri::Builder::default();
    // The system ended the page's own process (short of memory): an empty window, on a Mac.
    #[cfg(target_os = "macos")]
    let app = app.on_web_content_process_terminate(|page| {
        if page.label() == HUB {
            page_failed(page.app_handle(), Why::NoPage);
        }
    });
    let app = app
        // First, so a second launch hands over before anything else starts. Of its arguments only
        // --quit counts: nothing else on a command line changes a running app.
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            if args.iter().any(|a| a == QUIT) {
                quit(app);
            } else {
                open_hub(app, true);
            }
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
        .invoke_handler(tauri::generate_handler![
            pair,
            pair_info,
            find_hub,
            open_outside
        ])
        .setup(move |app| {
            // Still here, so no other copy runs: there is nothing to quit.
            if std::env::args().any(|a| a == QUIT) {
                app.handle().cleanup_before_exit();
                std::process::exit(0);
            }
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
                minting: Mutex::new(()),
                leftovers: AtomicBool::new(true),
                opening: Mutex::new(None),
                pages: AtomicU64::new(0),
                failures: AtomicU32::new(0),
                place: Mutex::new(None),
                looked: Mutex::new(None),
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
    fn the_apps_own_page_goes_nowhere_and_says_which_hub_it_waits_for() {
        let goes = |s: &str| own_page_goes(&url::Url::parse(s).unwrap());
        for home in ["tauri://localhost", "http://tauri.localhost"] {
            assert_eq!(goes(&format!("{home}/offline.html")), OwnPage::Itself);
            assert_eq!(goes(&format!("{home}/again")), OwnPage::TryAgain);
            assert_eq!(goes(&format!("{home}/pair.html")), OwnPage::Elsewhere);
        }
        assert_eq!(goes("https://hub.example.test/again"), OwnPage::Elsewhere);
        let hub = Hub::parse("hub.example.test").unwrap();
        let said = words(&hub, &Why::Unreachable);
        assert_eq!(said.title, "Can't reach your PC");
        assert_eq!(said.hub, "https://hub.example.test");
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
