// The windows (ADR-0001, ADR-0010): the hub, and the scene's (ADR-0030, scene.rs), the only
// desktop (ADR-0039): the scene window, its focus window and kept bodies (widget windows owned by
// it), its slot windows, the prompt (bar.rs, #974) and the scene's hub. No widget window opens on
// its own.
// - Their pages come from core, through the app's own protocol (ui.rs, #204), or are the fallback
//   page while core is down.
// - Each window gets a token of its own from core, scoped to what it shows, in an init script
//   (window.__WB__), never in a URL or the HTML. The tokens live in core's memory only. Tauri runs
//   that script on every page a window loads, so no window ever loads a page that isn't the app's
//   own: its links and its navigation away go to the browser (builder, own_page, #949).
// - Widget windows are transparent tool windows pinned below everything (win/subclass.rs),
//   shown without taking the focus, and sized to their body: the page measures itself and asks
//   with widget_fit (apps/ui/src/shell.ts). The scene puts them where they go.
// - When core restarts, its tokens are gone and its port may change, so every window is
//   reopened. When monitors change, the scene is placed again.
//
// Never hold the state lock while calling into Tauri: Tauri calls from other threads wait for the
// main thread, which may itself be waiting for the lock (in widget_fit).
use std::collections::{HashMap, HashSet};
use std::sync::Mutex;
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};

use serde_json::json;
use tauri::{
    AppHandle, LogicalSize, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, WindowEvent,
};
use webview2_com::Microsoft::Web::WebView2::Win32::{
    COREWEBVIEW2_PROCESS_FAILED_KIND, COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED,
    COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED,
    COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE,
};
use webview2_com::ProcessFailedEventHandler;

use crate::bar;
use crate::config::Config;
use crate::core_api::Core;
use crate::held::{self, Held};
use crate::layout;
use crate::log::{error, info, warn};
use crate::scene;
use crate::shortcuts;
use crate::win::subclass::Event;
use crate::win::{self, Hwnd};

pub const HUB: &str = "hub";
pub const WIDGET_PREFIX: &str = "w-";
/// Tauri's own WebView2 switches. A custom set replaces them, so they're repeated here.
const BROWSER_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection";
/// One renderer process for every window instead of one each: about a quarter less memory with
/// 9 widgets (ADR-0010). A crash then takes several windows down, so each reloads itself.
const SHARED_RENDERER_ARG: &str = "--renderer-process-limit=1";
/// Dispatched on a widget's window when it's shown again, so it refetches (apps/ui/src/shell.ts).
const SHOWN_EVENT: &str = "wb:shown";
/// Dispatched on a window just before the hotkey hides it: a raw hide doesn't tell WebView2, so
/// `visibilitychange` may never fire (apps/ui/src/shell.ts). Live view ends on it.
const HIDDEN_EVENT: &str = "wb:hidden";
/// A widget that hasn't asked to be fitted by then is shown at the size it has.
const SHOW_ANYWAY_AFTER: Duration = Duration::from_secs(5);
/// Bounds for a widget window's sides, in logical pixels.
const MIN_SIDE: f64 = 40.0;
const MAX_SIDE: f64 = 2000.0;
/// After a display change, wait this long for the rest of its messages before placing the scene.
const DISPLAY_SETTLE: Duration = Duration::from_millis(800);

#[derive(Default)]
pub struct Windows(Mutex<State>);

#[derive(Default)]
struct State {
    /// The core the windows talk to; None while it's down.
    core: Option<Core>,
    /// How many times core has come up; the windows belong to the latest.
    generation: u64,
    /// How many windows the latest core gets at its start: the scene window, or none after a fall
    /// back.
    expected: usize,
    /// Widget windows that have been fitted and placed at least once.
    fitted: HashSet<String>,
    /// The scene's windows hidden (the hotkey or the tray).
    hidden: bool,
    /// The hub was opened while core was down, so it has no token and shows the fallback page.
    hub_on_fallback: bool,
    /// The token of each open window that has one (revoke_on_close).
    tokens: Tokens,
    /// When the plain hub reopened after its browser process exited lately (#857).
    hub_reopens: Vec<Instant>,
}

/// Why the plain hub opens (#857): the owner asked (the tray, a second launch), the shell opened
/// it (a fall back, core coming back), or its browser process exited. Only the last is counted.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum HubOpen {
    Owner,
    Shell,
    Exited,
}

impl State {
    /// Whether the plain hub opens for `why` at `now` (#857): after its browser process exited at
    /// most REOPENS_MAX times within REOPENS_WITHIN, as a slot window or a kept body (#757); an
    /// open the owner asks for, or the shell's own, is never refused and never counted.
    fn hub_may_open(&mut self, why: HubOpen, now: Instant) -> bool {
        why != HubOpen::Exited
            || scene::may_reopen(
                &mut self.hub_reopens,
                now,
                scene::REOPENS_MAX,
                scene::REOPENS_WITHIN,
            )
    }
}

/// The token id of each open window, with its label (revoke_on_close), so a window that would not
/// close can lose its token before it goes (revoke_early, #758). Whoever takes an id off the
/// record revokes it, the window's close or revoke_early, so each is revoked once. A revoke that
/// failed puts it back for the window's close; if the window closed during the call, it is tried
/// once more at once.
#[derive(Default)]
struct Tokens {
    open: HashMap<String, String>,
    /// Taken off by revoke_early and being revoked: whether the window closed meanwhile.
    revoking: HashMap<String, bool>,
}

impl Tokens {
    fn opened(&mut self, label: &str, id: String) {
        self.open.insert(id, label.to_string());
    }

    /// The window with token `id` is gone: whether its token is still to be revoked (nothing
    /// took it off the record yet).
    fn closed(&mut self, id: &str) -> bool {
        if self.open.remove(id).is_some() {
            return true;
        }
        if let Some(gone) = self.revoking.get_mut(id) {
            *gone = true;
        }
        false
    }

    /// The ids on record now for windows labelled `labels`.
    fn of(&self, labels: &[String]) -> Vec<String> {
        self.open
            .iter()
            .filter(|(_, l)| labels.contains(l))
            .map(|(id, _)| id.clone())
            .collect()
    }

    /// Takes `ids` off the record to revoke now: those whose window has not closed, with its label.
    fn take(&mut self, ids: &[String]) -> Vec<(String, String)> {
        let mut taken = Vec::new();
        for id in ids {
            if let Some(label) = self.open.remove(id) {
                self.revoking.insert(id.clone(), false);
                taken.push((id.clone(), label));
            }
        }
        taken
    }

    /// The revoke of a taken id ended (`ok`): a failed one goes back on the record for its
    /// window's close. Whether to try once more now: it failed and the window closed meanwhile.
    fn revoke_ended(&mut self, id: &str, label: &str, ok: bool) -> bool {
        let gone = self.revoking.remove(id).unwrap_or(false);
        if ok {
            return false;
        }
        if gone {
            return true;
        }
        self.opened(label, id.to_string());
        false
    }
}

fn state(app: &AppHandle) -> Held<'_, State> {
    lock(record(app))
}

fn record(app: &AppHandle) -> &Mutex<State> {
    &app.state::<Windows>().inner().0
}

fn lock(record: &Mutex<State>) -> Held<'_, State> {
    held::lock(record)
}

/// The window's handle. Waits on the main thread, with no timeout: never with a lock held that
/// the main thread takes too (held.rs).
pub fn hwnd(w: &WebviewWindow) -> Hwnd {
    held::none_before_waiting();
    w.hwnd().map(|h| h.0 as Hwnd).unwrap_or(0)
}

/// Runs `f` on the main thread (where Win32 calls on Tauri's windows must run) and returns its
/// result. Called on the main thread, it runs `f` at once (tauri-runtime-wry runs a main-thread
/// task inline); from any other thread it waits up to 10 s, None after.
pub fn on_main<T: Send + 'static>(
    app: &AppHandle,
    f: impl FnOnce() -> T + Send + 'static,
) -> Option<T> {
    held::none_before_waiting();
    let (tx, rx) = mpsc::channel();
    app.run_on_main_thread(move || {
        let _ = tx.send(f());
    })
    .ok()?;
    rx.recv_timeout(Duration::from_secs(10)).ok()
}

pub fn widget_windows(app: &AppHandle) -> Vec<WebviewWindow> {
    let mut ws: Vec<_> = app
        .webview_windows()
        .into_iter()
        .filter(|(label, _)| label.starts_with(WIDGET_PREFIX))
        .map(|(_, w)| w)
        .collect();
    ws.sort_by(|a, b| a.label().cmp(b.label()));
    ws
}

pub fn is_fitted(app: &AppHandle, label: &str) -> bool {
    state(app).fitted.contains(label)
}

/// How many times core has come up, and how many windows the latest core opens at its start.
pub fn generation(app: &AppHandle) -> (u64, usize) {
    let s = state(app);
    (s.generation, s.expected)
}

/// What a start opens (ADR-0039): the scene, whatever mode core's answer names; nothing when the
/// scene fell back this run (the hub says why, and the scene tries again at the shell's next
/// start). Never a widget window: there is no widget-window mode left.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Start {
    Scene,
    Nothing,
}

fn start(fell_back: bool) -> Start {
    if fell_back {
        Start::Nothing
    } else {
        Start::Scene
    }
}

/// Core is up (first start or a restart): open the scene against this core. Runs on the core
/// thread.
pub fn core_ready(app: &AppHandle, core: Core) {
    // The plain hub comes back with core; a scene one closes with the scene (ADR-0030).
    let hub_was_open = app.get_webview_window(HUB).is_some() && !scene::hub_open(app);
    scene::forget_windows(app);
    close_and_wait(app, app.webview_windows().into_values().collect());
    report_monitors(&core);
    let layout = core.layout();
    if let Err(e) = &layout {
        error!("could not read the layout: {e}");
    }
    let scene_settings = layout.as_ref().map(|l| l.scene.clone()).unwrap_or_default();
    // The command bar's keys (#504), registered and reported against this core.
    let bar_keys = layout.as_ref().ok().and_then(|l| l.bar_keys.clone());
    let finding_keys = layout.as_ref().ok().and_then(|l| l.finding_keys.clone());
    shortcuts::sync_keys(app, &core, bar_keys.as_deref(), finding_keys.as_deref());
    let opens = start(scene::fell_back(app));
    {
        // Known before the generation goes up, so a waiter can tell how many windows come.
        let mut s = state(app);
        s.core = Some(core.clone());
        s.fitted.clear();
        s.generation += 1;
        s.expected = usize::from(opens == Start::Scene);
    }
    scene::set_settings(app, scene_settings.clone());
    if opens == Start::Scene
        && let Err(e) = scene::open(app, &core, scene_settings)
    {
        scene::fall_back(app, scene::FallBack::Window, &e);
    }
    // Not when the fall back above opened it already.
    let address = scene::fall_back_address(app);
    if hub_was_open
        && app.get_webview_window(HUB).is_none()
        && let Err(e) = open_hub_window(app, Some(&core), false, address, HubOpen::Shell)
    {
        error!("could not reopen the hub: {e}");
    }
    // A hub opened on the fallback page while this ran has no token yet: it gets one now.
    let on_fallback = state(app).hub_on_fallback;
    if on_fallback && app.get_webview_window(HUB).is_some() {
        reopen(app, HUB, false);
    }
}

/// Closes windows and waits until they're gone: destroy() returns first, and a window's label
/// stays taken until then, so a new window with it would fail. Not on the main thread.
pub(crate) fn close_and_wait(app: &AppHandle, windows: Vec<WebviewWindow>) {
    held::none_before_waiting();
    let labels: Vec<String> = windows.iter().map(|w| w.label().to_string()).collect();
    for w in windows {
        let _ = w.destroy();
    }
    let deadline = Instant::now() + Duration::from_secs(5);
    while labels.iter().any(|l| app.get_webview_window(l).is_some()) {
        if Instant::now() >= deadline {
            warn!("windows still closing after 5 s: {}", labels.join(", "));
            break;
        }
        thread::sleep(Duration::from_millis(10));
    }
}

/// Core is down. The windows stay up, showing what they last had, until it's back; a window that
/// loads meanwhile gets the fallback page (ui.rs).
pub fn core_gone(app: &AppHandle) {
    state(app).core = None;
    // The scene shows the fallback page in the gate's rect, and its focus view closes.
    scene::core_gone(app);
}

/// Whether the desktop (the scene and every window on it) is hidden: the hotkey or the tray.
pub fn hidden(app: &AppHandle) -> bool {
    state(app).hidden
}

/// The core the windows talk to, while it runs: the only one ui.rs takes pages from.
pub fn core(app: &AppHandle) -> Option<Core> {
    state(app).core.clone()
}

/// A window with the settings every window shares: its token (none for a hub opened while core
/// is down, which shows the fallback page), the WebView2 profile in the data home, the browser
/// switches (which must be the same for every window), and its links. Tauri runs the init script
/// that holds the token on every page the window loads, so a window never leaves the app's own
/// pages (own_page): a new window (a link with target=_blank, window.open) never opens in the
/// shell, and an outside page never replaces the window's page; either goes to the browser as
/// open_outside says (#949), on the main thread after the webview's event, never inside it.
pub(crate) fn builder<'a>(
    app: &'a AppHandle,
    label: &str,
    url: WebviewUrl,
    core: Option<(&Core, &str)>,
) -> WebviewWindowBuilder<'a, tauri::Wry, AppHandle> {
    held::none_before_waiting();
    let config = app.state::<Config>();
    let args = if config.shared_renderer {
        format!("{BROWSER_ARGS} {SHARED_RENDERER_ARG}")
    } else {
        BROWSER_ARGS.to_string()
    };
    let (on_new, on_nav, a) = (label.to_string(), label.to_string(), app.clone());
    let mut b = WebviewWindowBuilder::new(app, label, url)
        .data_directory(config.webview_dir())
        .additional_browser_args(&args)
        .on_new_window(move |url, _| {
            open_outside(&on_new, &url);
            tauri::webview::NewWindowResponse::Deny
        })
        .on_navigation(move |url| {
            if own_page(url) {
                return true;
            }
            let (l, u) = (on_nav.clone(), url.clone());
            let _ = a.run_on_main_thread(move || open_outside(&l, &u));
            false
        });
    if let Some((core, token)) = core {
        let boot = json!({ "coreUrl": core.url(), "token": token, "apiVersion": core.api_version });
        b = b.initialization_script(format!("window.__WB__ = Object.freeze({boot});"));
    }
    b
}

/// When the window closes, its token goes too. Its id is on record until then, so a window that
/// will not close can lose its token anyway (revoke_early). A window already gone by the time
/// this runs (an owner closed meanwhile takes it along) has its token revoked here.
pub(crate) fn revoke_on_close(w: &WebviewWindow, core: &Core, token_id: String) {
    let label = w.label().to_string();
    let app = w.app_handle().clone();
    state(&app).tokens.opened(&label, token_id.clone());
    let revoke = {
        let (app, core, id, label) = (app.clone(), core.clone(), token_id, label.clone());
        move || {
            // Not due: revoke_early, or this window's close, took it already.
            if !state(&app).tokens.closed(&id) {
                return;
            }
            let (app, core, id, label) = (app.clone(), core.clone(), id.clone(), label.clone());
            // Fails when core already went (a restart), which is fine: so did the token. A
            // failure while the shell still talks to that core is logged (#855).
            thread::spawn(move || {
                if let Err(e) = core.revoke(&id)
                    && state(&app)
                        .core
                        .as_ref()
                        .is_some_and(|c| c.url() == core.url())
                {
                    warn!("{label}: closed, and its token could not be revoked: {e}");
                }
            });
        }
    };
    let on_close = revoke.clone();
    let (a, l) = (app.clone(), label.clone());
    w.on_window_event(move |e| {
        if let WindowEvent::Destroyed = e {
            state(&a).fitted.remove(&l);
            on_close();
        }
    });
    // Destroyed before the handler above was attached: it never fires.
    if app.get_webview_window(&label).is_none() {
        revoke();
    }
}

/// The token ids on record now for the windows labelled `labels` (scene.rs, close_all, read
/// before it closes them, so a window opened after with one of the labels is not among them).
pub(crate) fn token_ids(app: &AppHandle, labels: &[String]) -> Vec<String> {
    state(app).tokens.of(labels)
}

/// Revokes now each of the tokens `ids` whose window has not closed (it is still on record): a
/// window that did not close when asked keeps nothing its page could reach core with (#758). Its
/// close later revokes nothing twice; a revoke that fails goes back on the record for that close.
/// Answers the label of each window whose token was taken, with whether its revoke succeeded
/// (#855). Not on the main thread.
pub(crate) fn revoke_early(app: &AppHandle, ids: &[String]) -> Vec<(String, bool)> {
    // With core down its tokens went with it.
    let Some(core) = core(app) else {
        return Vec::new();
    };
    revoke_taken(record(app), ids, |id| core.revoke(id))
}

/// revoke_early's work on the record, each revoke with `revoke` outside the lock. Logs labels
/// only, never a token or its id.
fn revoke_taken(
    record: &Mutex<State>,
    ids: &[String],
    revoke: impl Fn(&str) -> Result<(), String>,
) -> Vec<(String, bool)> {
    let taken = lock(record).tokens.take(ids);
    let mut answers = Vec::with_capacity(taken.len());
    for (id, label) in taken {
        let mut revoked = revoke(&id);
        if let Err(e) = &revoked {
            warn!("{label}: could not revoke its token: {e}");
        }
        // It failed and the window closed during the call, finding nothing to revoke: once more,
        // and only once.
        if lock(record)
            .tokens
            .revoke_ended(&id, &label, revoked.is_ok())
        {
            revoked = revoke(&id);
            if let Err(e) = &revoked {
                warn!("{label}: closed, and the second try to revoke its token failed too: {e}");
            }
        }
        answers.push((label, revoked.is_ok()));
    }
    answers
}

/// Closes windows with `close` and then revokes each token on record before it for `labels`
/// whose window has not closed (revoke_early): leave and close_focus (scene.rs) as close_all
/// does, so a window that will not close keeps nothing its page could reach core with, and one
/// that closes is revoked once, by its close (#855). Answers revoke_early's. Not on the main
/// thread.
pub(crate) fn close_revoking(
    app: &AppHandle,
    labels: &[String],
    close: impl FnOnce(),
) -> Vec<(String, bool)> {
    close_then_revoke(record(app), labels, close, || {
        core(app).map(|c| move |id: &str| c.revoke(id))
    })
}

/// close_revoking's work on the record, with core's revoke from `revoker` after the close (None
/// while core is down: its tokens went with it).
fn close_then_revoke<R: Fn(&str) -> Result<(), String>>(
    record: &Mutex<State>,
    labels: &[String],
    close: impl FnOnce(),
    revoker: impl FnOnce() -> Option<R>,
) -> Vec<(String, bool)> {
    // Read before the close, so a window opened after with one of the labels keeps its own.
    let ids = lock(record).tokens.of(labels);
    close();
    match revoker() {
        Some(revoke) => revoke_taken(record, &ids, revoke),
        None => Vec::new(),
    }
}

/// A log line's words for revoke_early's answer (#855): each window's token revoked, or not,
/// never "revoked" for a revoke that failed (one whose window is still open goes back on the
/// record for its close). Labels only. An empty answer says only that nothing was revoked: none
/// was on record, or core is down and its tokens went with it.
pub(crate) fn revoked_words(answers: &[(String, bool)]) -> String {
    if answers.is_empty() {
        return "no token revoked".into();
    }
    let words: Vec<String> = answers
        .iter()
        .map(|(label, ok)| {
            if *ok {
                format!("{label}: its token revoked")
            } else {
                format!("{label}: its token could not be revoked")
            }
        })
        .collect();
    words.join("; ")
}

/// The end of a widget page's address: none for a plain widget, else its focus view laid out for
/// where it opens (the console's pane too, #695, and the grown console, ADR-0069).
fn focus_address(place: Option<scene::FocusPlace>) -> &'static str {
    match place {
        Some(scene::FocusPlace::Grown) => "?view=focus&place=grown",
        Some(scene::FocusPlace::Slot(_)) => "?view=focus&place=slot",
        Some(scene::FocusPlace::Pane) => "?view=focus&place=pane",
        Some(scene::FocusPlace::Stage) => "?view=focus",
        None => "",
    }
}

/// A widget window for a plugin: with an `owner`, the scene's focus window (ADR-0030, decision
/// 2), owned by the scene window so Win32 keeps it above the scene, and placed in the console's
/// pane, whatever it measures (scene.rs, #695, ADR-0069).
pub(crate) fn open_widget(
    app: &AppHandle,
    core: &Core,
    plugin: &str,
    owner: Option<&WebviewWindow>,
) -> Result<(), String> {
    // The focus view is the same page in its focus view: expanded, a close control, no pin (#392),
    // laid out for the place it opens in: the console's pane (#695), the grown console (ADR-0069)
    // or, before the console is placed, a slot (#472) or the stage.
    let view = focus_address(owner.map(|_| scene::opening_place(app)));
    open_widget_at(app, core, plugin, owner, view).map(|_| ())
}

/// A body kept open beside the console (#700): its page in the place `kept`.
pub const KEPT_ADDRESS: &str = "?view=focus&place=kept";

/// open_widget with the page's address given: a kept body (#700) opens with KEPT_ADDRESS, owned
/// by the scene window, under the same single-scope token as any widget window.
pub(crate) fn open_widget_at(
    app: &AppHandle,
    core: &Core,
    plugin: &str,
    owner: Option<&WebviewWindow>,
    view: &str,
) -> Result<String, String> {
    let label = format!("{WIDGET_PREFIX}{plugin}");
    let minted = core.mint(&format!("window:{plugin}"), &[&format!("plugin:{plugin}")])?;
    let url = WebviewUrl::App(format!("widget.html#/{plugin}{view}").into());
    let built = (|| {
        // Its links open in the browser, as every window's do (builder, #949).
        let mut b = builder(app, &label, url, Some((core, &minted.token)));
        if let Some(owner) = owner {
            b = b.parent(owner)?;
        }
        // A body may read the clipboard when the owner presses for it (Files' Paste image) with no
        // WebView2 prompt. WebView2 may keep the answer for the app's origin, where only the app's
        // own pages ever load (own_page).
        b.enable_clipboard_access()
            .title(format!("Silas Portals: {plugin}"))
            .inner_size(320.0, 200.0)
            .decorations(false)
            .transparent(true)
            .shadow(false)
            .resizable(false)
            .skip_taskbar(true)
            .always_on_bottom(true)
            .focused(false)
            .visible(false)
            .build()
    })();
    let w = match built {
        Ok(w) => w,
        Err(e) => {
            // No window holds the token: it goes now, not with core (as for a slot window).
            if let Err(r) = core.revoke(&minted.id) {
                warn!("{label}: could not revoke the unused token: {r}");
            }
            return Err(e.to_string());
        }
    };
    revoke_on_close(&w, core, minted.id.clone());
    let h = hwnd(&w);
    if on_main(app, move || win::subclass::pin_to_desktop(h)) != Some(true) {
        warn!("{label}: could not pin it to the desktop");
    }
    reload_on_crash(&w);
    // Alt+F4 on a focus view closes it as its close control does; a kept body stays.
    scene::guard_close(&w);

    // Shown once the widget has fitted the window to itself, or after a while anyway.
    let app = app.clone();
    thread::spawn(move || {
        thread::sleep(SHOW_ANYWAY_AFTER);
        if let Some(w) = app.get_webview_window(&label)
            && !is_fitted(&app, &label)
        {
            warn!("{label} didn't ask to be fitted; showing it as it is");
            place(&app, &w);
        }
    });
    Ok(minted.id)
}

/// Only widget windows may call the widget_* commands (capabilities/widget.json); this makes
/// sure, and each only ever acts on the window that called it.
fn widget_label(window: &WebviewWindow) -> Result<&str, String> {
    let label = window.label();
    if label.starts_with(WIDGET_PREFIX) {
        Ok(label)
    } else {
        Err("only widget windows can do that".into())
    }
}

/// The page asks for its window to be its size (apps/ui/src/shell.ts), in its own CSS pixels, with
/// the width of the window it measured in (`viewport`, from the same layout); a page that does not
/// send it is read against the window as it is now.
#[tauri::command]
pub fn widget_fit(
    app: AppHandle,
    window: WebviewWindow,
    width: f64,
    height: f64,
    viewport: Option<f64>,
) -> Result<(), String> {
    widget_label(&window)?;
    fit(&app, &window, width, height, viewport)
}

/// The focus view's expand control (apps/ui/src/shell.ts, ADR-0069, decision 2): `on` grows the
/// console around the calling window in the pane, off sinks it back. Only the open focus view's
/// own window may, and it moves only itself and the console.
#[tauri::command]
pub fn widget_page(app: AppHandle, window: WebviewWindow, on: bool) -> Result<(), String> {
    let label = widget_label(&window)?;
    if !scene::may_move(scene::focus_plugin(&app).as_deref(), label) {
        return Err("only the open focus view can do that".into());
    }
    // Off the main thread, which this command runs on: the move waits on the scene's requests,
    // and a page asking again and again queues one move, with its latest answer.
    scene::ask_place(&app, label, on);
    Ok(())
}

/// The body's "Keep open" control (#700): keeps the calling window's own portal open beside the
/// console, or lets it go. Refused unless the scene is on in the console style and the caller is
/// the body in the pane or a kept body (scene::keep); core saves it and holds the cap. Async, so
/// it runs off the main thread and the page hears a refusal.
#[tauri::command]
pub async fn widget_keep(app: AppHandle, window: WebviewWindow, kept: bool) -> Result<(), String> {
    let label = widget_label(&window)?.to_string();
    scene::keep(&app, &label, kept)
}

/// A kept body's lock control (#949): `locked: false` frees the calling kept body to be dragged
/// anywhere on the gate monitor, and the flow leaves it where it is; `true` locks it again,
/// saving its place in core if the owner moved it. Refused unless the caller is a kept body
/// (scene::lock). Async, so it runs off the main thread and the page hears a refusal.
#[tauri::command]
pub async fn widget_lock(
    app: AppHandle,
    window: WebviewWindow,
    locked: bool,
) -> Result<(), String> {
    let label = widget_label(&window)?.to_string();
    scene::lock(&app, &label, locked)
}

/// The unlocked kept body's header, pressed (#949): the owner drags the calling window. Refused
/// unless the caller is a kept body and unlocked (scene::drag). On the main thread, while the
/// mouse button is still down.
#[tauri::command]
pub fn widget_drag(app: AppHandle, window: WebviewWindow) -> Result<(), String> {
    let label = widget_label(&window)?;
    scene::drag(&app, label)?;
    window.start_dragging().map_err(|e| e.to_string())
}

/// A kept body back in the flow (#949): core forgets the calling kept body's place, and the shell
/// places it with the others again. Refused unless the caller is a kept body (scene::unplace).
#[tauri::command]
pub async fn widget_unplace(app: AppHandle, window: WebviewWindow) -> Result<(), String> {
    let label = widget_label(&window)?.to_string();
    scene::unplace(&app, &label)
}

/// What a window does with an address its page sends out of itself (#949): a new window (a link
/// with target=_blank, window.open), or its own navigation away from the app's pages.
#[derive(Debug, PartialEq)]
enum OutsideLink {
    /// An https page: the default browser opens it, never a window of the shell.
    Browser,
    /// Any other scheme: refused, and logged by its scheme alone.
    Refused(String),
}

fn outside_link(url: &tauri::Url) -> OutsideLink {
    match url.scheme() {
        "https" => OutsideLink::Browser,
        other => OutsideLink::Refused(other.to_string()),
    }
}

/// Whether a window may navigate itself to `url` (every window, builder): only to the app's own
/// pages (http://tauri.localhost, ui.rs), about:blank, and a file one of them made for the owner
/// to save (a `blob:` of the app's own origin, as the hub's download is). Its init script holds
/// its token, so no outside page ever loads in it; such a link is an outside one (open_outside).
fn own_page(url: &tauri::Url) -> bool {
    match url.scheme() {
        "http" | "https" => {
            url.host_str().and_then(|h| h.strip_suffix(".localhost")) == Some(crate::ui::SCHEME)
        }
        "about" => url.as_str() == "about:blank",
        "blob" => tauri::Url::parse(url.path()).is_ok_and(|made_by| {
            matches!(made_by.scheme(), "http" | "https") && own_page(&made_by)
        }),
        _ => false,
    }
}

/// Opens an outside link from the window `label` as outside_link says. Never logs the
/// address, which may name the owner's things; only that it opened, or the scheme refused. On
/// the main thread (ShellExecuteW wants its COM), never inside a webview's event.
fn open_outside(label: &str, url: &tauri::Url) {
    match outside_link(url) {
        OutsideLink::Browser if win::open_in_browser(url.as_str()) => {
            info!("{label}: a link opened in the browser");
        }
        OutsideLink::Browser => warn!("{label}: the browser did not open a link"),
        OutsideLink::Refused(scheme) => warn!("{label}: a {scheme} link was refused"),
    }
}

/// widget_fit from another thread (the self-test): the same steps, on the main thread.
pub fn refit(app: &AppHandle, label: &str, width: f64, height: f64) -> Result<(), String> {
    let window = app
        .get_webview_window(label)
        .ok_or_else(|| format!("no window {label}"))?;
    let a = app.clone();
    on_main(app, move || fit(&a, &window, width, height, None))
        .unwrap_or_else(|| Err("the main thread did not answer".into()))
}

/// The window's width in logical pixels as the shell reads it now: a page that sends no
/// `viewport` is measured against it.
fn window_width(window: &WebviewWindow) -> Option<f64> {
    window
        .inner_size()
        .ok()
        .zip(window.scale_factor().ok())
        .map(|(s, scale)| f64::from(s.width) / scale)
}

/// Sizes a scene body's window to its page. Runs on the main thread. Each place has its rule
/// below; the first fit places the window and shows it.
fn fit(
    app: &AppHandle,
    window: &WebviewWindow,
    width: f64,
    height: f64,
    viewport: Option<f64>,
) -> Result<(), String> {
    let label = window.label();
    if !width.is_finite() || !height.is_finite() {
        return Err("the size must be a number of pixels".into());
    }
    let size = LogicalSize::new(
        width.clamp(MIN_SIDE, MAX_SIDE),
        height.clamp(MIN_SIDE, MAX_SIDE),
    );
    // A body kept open (#700): its own size, never past 656 by 632, and never saved (core never
    // hears it); the shell places every kept body again, since one's size moves the others.
    if scene::is_kept(app, label) {
        scene::kept_fitted(app, label, (size.width, size.height));
        state(app).fitted.insert(label.to_string());
        let a = app.clone();
        thread::spawn(move || scene::flow_kept(&a));
        return Ok(());
    }
    // A body in the console's pane (#695), grown or not (ADR-0069): the window is the pane,
    // whatever the body measures. One wider than the pane stays, fitted in place (decision 6: its
    // page scrolls it sideways), and the log says so once per open; nothing moves. Wider in the
    // page's own pixels (scene::wider_in_pane): than the window it measured in, as the page says,
    // else as the window is now, and than the pane. A page that fills its window says nothing
    // about the pane: one the console is growing or sinking around, or one Windows moved to a
    // monitor at another scale.
    if let Some(room) = scene::pane_room(app, label) {
        let viewport = viewport
            .filter(|v| v.is_finite() && *v > 0.0)
            .or_else(|| window_width(window));
        if let Some(line) = scene::fitted_in_place(label, width, viewport, room)
            && scene::claim_wide_note(app, label)
        {
            warn!("{line}");
        }
        if !state(app).fitted.contains(label) {
            place(app, window);
        }
        return Ok(());
    }
    // The scene's focus view elsewhere: capped to its place's rect and kept at its top-left.
    // In the focus monitor's pixels, after the move: a window made on another monitor would
    // otherwise be rescaled by the move.
    if let Some((rect, scale)) = scene::focus_place(app, label) {
        let w = ((size.width * scale).round() as i32).min(rect.width).max(1);
        let h = ((size.height * scale).round() as i32)
            .min(rect.height)
            .max(1);
        // Under a slot, placed by its own width from the slot's left edge (#585).
        let at = scene::focus_at(app, label, w).unwrap_or(rect);
        window
            .set_position(PhysicalPosition::new(at.x, at.y))
            .map_err(|e| e.to_string())?;
        window
            .set_size(PhysicalSize::new(w as u32, h as u32))
            .map_err(|e| e.to_string())?;
        if !state(app).fitted.contains(label) {
            place(app, window);
        }
        return Ok(());
    }
    // Any other widget window is no body of the scene (one still closing): never sized or shown.
    Ok(())
}

/// Puts a scene body in its place and shows it, unless the scene is hidden: a kept body where the
/// shell flows the kept bodies (#700), the focus view at its place's rect. A widget window the
/// scene has no place for is never shown.
fn place(app: &AppHandle, w: &WebviewWindow) {
    state(app).fitted.insert(w.label().to_string());
    // A kept body (#700) that never asked to be fitted: at the size it has, where the shell puts
    // kept bodies.
    if scene::is_kept(app, w.label()) {
        let scale = w.scale_factor().unwrap_or(1.0);
        if let Ok(size) = w.outer_size().map(|s| s.to_logical::<f64>(scale)) {
            scene::kept_fitted(app, w.label(), (size.width, size.height));
        }
        // Off this thread: the placement waits on the main thread.
        let a = app.clone();
        thread::spawn(move || scene::flow_kept(&a));
        return;
    }
    // While the desktop moves (ADR-0069, decision 8), the scene placed it already and shows it
    // when the move ends (scene::show_after_move, then show_placed).
    if scene::show_after_move(app, w.label()) {
        return;
    }
    // Under a slot, by the window's own width from the slot's left edge (#585).
    let width = w.outer_size().map_or(0, |s| s.width as i32);
    let Some(rect) = scene::focus_at(app, w.label(), width) else {
        warn!(
            "{}: the scene has no place for it; it stays hidden",
            w.label()
        );
        return;
    };
    if let Err(e) = w.set_position(PhysicalPosition::new(rect.x, rect.y)) {
        warn!("{}: could not move it to its place: {e}", w.label());
    }
    show_placed(app, w);
}

/// Shows a focus view placed at its rect, unless the desktop is hidden: without taking the
/// focus, unless Enter asked for it while the scene had the keyboard (#392). Its first fit, or
/// the end of the move it opened during (scene.rs, end_move).
pub fn show_placed(app: &AppHandle, w: &WebviewWindow) {
    if !state(app).hidden {
        let h = hwnd(w);
        win::subclass::show_no_activate(h);
        // A focus view Enter asked for while the scene had the keyboard takes it (#392); every
        // other widget window never does. Only while the scene still has it: the owner may have
        // gone to another app since the request.
        if scene::focus_takes_keys(app, w.label())
            && let Some(scene) = app.get_webview_window(scene::SCENE)
        {
            let scene = hwnd(&scene);
            let _ = app.run_on_main_thread(move || {
                if win::focus::foreground() != scene {
                    info!("the focus view left the keyboard where the owner went");
                } else if !win::focus::force_foreground(h) {
                    warn!("the focus view could not take the keyboard");
                }
            });
        }
    }
}

/// Listens for display changes (win/subclass.rs): once Windows has settled, core hears the
/// monitors and the scene is placed again.
pub fn watch(app: &AppHandle) {
    info!("monitors: {}", describe_monitors());
    let (tx, rx) = mpsc::channel();
    win::subclass::send_events_to(tx);
    let app = app.clone();
    thread::spawn(move || {
        while let Ok(Event::DisplayChanged) = rx.recv() {
            // Every window hears it, and Windows moves windows about just after.
            while rx.recv_timeout(DISPLAY_SETTLE).is_ok() {}
            if let Some(core) = core(&app) {
                report_monitors(&core);
            }
            relayout(&app);
        }
    });
}

/// For the log: "setup 1a2b…: 2560x1440 at 100% (primary), 1440x2560 at 150%".
fn describe_monitors() -> String {
    let monitors = win::monitors::all();
    let each: Vec<String> = monitors
        .iter()
        .map(|m| {
            let primary = if m.primary { " (primary)" } else { "" };
            let (w, h, pct) = (m.bounds.width, m.bounds.height, m.scale * 100.0);
            format!("{w}x{h} at {pct:.0}%{primary}")
        })
        .collect();
    format!(
        "setup {}: {}",
        layout::setup_key(&monitors),
        each.join(", ")
    )
}

/// Tells core the monitors there are now (core_api.rs). A failure is logged, never in the way.
fn report_monitors(core: &Core) {
    let monitors = win::monitors::all();
    if monitors.is_empty() {
        return;
    }
    if let Err(e) = core.save_monitors(&layout::setup_key(&monitors), &monitors) {
        warn!("could not report the monitors: {e}");
    }
}

/// The monitors changed: the scene is placed again on the gate monitor (else the primary).
fn relayout(app: &AppHandle) {
    if !scene::on(app) {
        return;
    }
    info!(
        "monitors changed: {}; placing the scene again",
        describe_monitors()
    );
    scene::apply(app);
}

/// Shows or hides the desktop (the hotkey and the tray).
pub fn toggle_widgets(app: &AppHandle) {
    let hidden = {
        let mut s = state(app);
        s.hidden = !s.hidden;
        s.hidden
    };
    // A hub that came forward from outside the console leaves with the desktop (#1453).
    if hidden {
        scene::leave_if_came_forward(app);
    }
    for w in widget_windows(app) {
        // A kept body (#700) shows with the scene's windows below, and only where it has room; a
        // window the scene has no place for never shows.
        let placed = scene::focus_rect(app, w.label()).is_some();
        if !is_fitted(app, w.label()) || scene::is_kept(app, w.label()) || !placed {
            continue; // it shows itself once fitted, if widgets are showing by then
        }
        if hidden {
            // Built hidden and shown with show_no_activate (place), so Tauri still thinks it is
            // hidden and its hide() does nothing: the body stayed on the desktop the hotkey hid.
            let _ = w.eval(format!("dispatchEvent(new Event('{HIDDEN_EVENT}'))"));
            win::subclass::hide_now(hwnd(&w));
        } else {
            win::subclass::show_no_activate(hwnd(&w));
            let _ = w.eval(format!("dispatchEvent(new Event('{SHOWN_EVENT}'))"));
        }
    }
    // The scene window and the scene's hub (scene.rs), never activated.
    for w in scene::windows(app) {
        if hidden {
            // Shown with show_no_activate, so hidden the same way (a slot window, ADR-0032).
            let _ = w.eval(format!("dispatchEvent(new Event('{HIDDEN_EVENT}'))"));
            win::subclass::hide_now(hwnd(&w));
        } else {
            win::subclass::show_no_activate(hwnd(&w));
            if scene::is_kept(app, w.label()) {
                let _ = w.eval(format!("dispatchEvent(new Event('{SHOWN_EVENT}'))"));
            }
        }
    }
    info!("widgets {}", if hidden { "hidden" } else { "shown" });
}

/// The owner's "open the hub" (the tray, and a second launch, #1279): while the scene is on and
/// core is up, the scene's hub on the hub screen, on the console's monitor, as the console's "Open
/// the hub" opens it (ADR-0031), brought forward with the focus (lift_hub_screen); one open
/// already stays on its page and comes forward. Otherwise, or when the hub screen can't open, the
/// plain hub window (open_hub_focused).
pub fn open_hub(app: &AppHandle) {
    use crate::owner_hub::{self, OwnerHub};
    let app = app.clone();
    // Not on the main thread: Tauri can deadlock building a window from there (WebView2).
    thread::spawn(move || {
        let core_up = state(&app).core.is_some();
        let plain_open = app.get_webview_window(HUB).is_some() && !scene::hub_open(&app);
        if owner_hub::choose(scene::on(&app), core_up, plain_open) == OwnerHub::Screen {
            // Hidden by the hotkey, the hub screen would open hidden too: the desktop shows first.
            if hidden(&app) {
                toggle_widgets(&app);
            }
            if !scene::hub_open(&app)
                && let Err(e) = scene::enter(&app, Some(owner_hub::PAGE), false)
            {
                warn!("hub: the hub screen did not open ({e}); the plain hub opens");
            } else {
                lift_hub_screen(&app);
                return;
            }
        }
        open_hub_focused(&app, true);
    });
}

/// How long lift_hub_screen waits for the hub screen to show: scene.rs shows it once its page
/// has loaded, or after HUB_SHOW_AFTER.
const HUB_SHOWN_WITHIN: Duration = Duration::from_secs(3);

/// The hub screen opened from outside the console (open_hub, #1279) is pinned at the bottom and
/// shown without the focus, so a maximised app would hide it. Once it shows, it is lifted on top
/// of every window and takes the focus, as the plain hub does; one already open comes forward
/// again the same way (a tray click while it is open, #1453). The lift drops the hub's owner, the
/// scene window, which the subclass holds at the bottom and Windows moves with an owned window:
/// owned, the hub never went on top (subclass.rs, lift). Clicking away still leaves (scene.rs,
/// its Focused(false)), a beat later, as do its close control and Escape; the activation taken
/// back in the moment after it came forward (the taskbar, the Start menu, an ending second
/// launch) is taken back instead (scene.rs, outside_loss). When the focus is refused, it still
/// shows on top, and a click into it gives it the focus. Leaving destroys the window, which clears
/// the lift (subclass.rs, WM_NCDESTROY), so nothing stays on top after it. Not on the main thread.
fn lift_hub_screen(app: &AppHandle) {
    let Some(h) = app.get_webview_window(HUB).map(|w| hwnd(&w)) else {
        return;
    };
    let deadline = Instant::now() + HUB_SHOWN_WITHIN;
    while !win::probe::is_visible(h) {
        if !scene::hub_open(app) {
            return;
        }
        if Instant::now() >= deadline {
            warn!("hub: the hub screen did not show within 3 s; it stays where it is");
            return;
        }
        thread::sleep(Duration::from_millis(50));
    }
    let a = app.clone();
    // On the main thread, where windows are destroyed too: the hub checked here as still the
    // scene's, and shown, can't go before it is lifted.
    let done = on_main(app, move || {
        let same = a.get_webview_window(HUB).is_some_and(|w| hwnd(&w) == h);
        if !same || !scene::hub_open(&a) || !win::probe::is_visible(h) {
            return None;
        }
        // Before it takes the activation, so a loss from here on is heard as this coming forward's.
        scene::came_forward(&a);
        Some((
            win::subclass::lift(h, true),
            win::focus::force_foreground(h),
        ))
    });
    match done.flatten() {
        Some((true, true)) => info!("hub: the hub screen came forward with the focus"),
        Some((lifted, focused)) => {
            warn!("hub: the hub screen came forward in part (on top {lifted}, focus {focused})");
        }
        None => {}
    }
}

/// The plain hub window, or brings it forward: open_hub's while the scene is off or core is
/// down, and the self-test's (without taking the focus when `focus` is false). While core is down
/// it opens on the fallback page, and is opened again with its token when core is back
/// (core_ready).
pub fn open_hub_focused(app: &AppHandle, focus: bool) {
    let app = app.clone();
    // Not on the main thread: Tauri can deadlock building a window from there (WebView2).
    thread::spawn(move || {
        // One hub at a time: a scene one closes first (ADR-0030).
        if scene::hub_open(&app) {
            scene::leave(&app);
            // One that would not close lost its token (#855): never brought forward as the hub.
            if scene::hub_open(&app) {
                error!("hub: the scene's hub did not close, so the hub cannot open until it does");
                return;
            }
        }
        if let Some(w) = app.get_webview_window(HUB) {
            if focus {
                bring_forward(&app, &w);
            }
            return;
        }
        let core = state(&app).core.clone();
        if core.is_none() {
            warn!("core is down: the hub opens on the fallback page");
        }
        // The owner's: it opens even after the hub gave up reopening (#857).
        let address = scene::fall_back_address(&app);
        if let Err(e) = open_hub_window(&app, core.as_ref(), focus, address, HubOpen::Owner) {
            error!("could not open the hub: {e}");
        }
    });
}

/// The scene could not start (scene.rs, fall_back): the plain hub opens at `address`, which
/// carries the reason's code for its line (ADR-0039, decision 5), without taking the focus. A hub
/// already open closes first, so the new one has the address. Under the hub's own token, as the
/// tray's hub. Not on the main thread.
pub fn open_hub_at(app: &AppHandle, address: String) {
    if scene::hub_open(app) {
        scene::leave(app);
    }
    // Its token goes whether or not it closes (#855).
    let revoked = close_revoking(app, &[HUB.to_string()], || {
        close_and_wait(app, app.get_webview_window(HUB).into_iter().collect());
    });
    if app.get_webview_window(HUB).is_some() {
        error!(
            "hub did not close ({}); the hub with the reason cannot open",
            revoked_words(&revoked)
        );
        return;
    }
    let core = state(app).core.clone();
    if let Err(e) = open_hub_window(app, core.as_ref(), false, Some(address), HubOpen::Shell) {
        error!("could not open the hub: {e}");
    }
}

/// The plain hub window, at `address` when it has one (a fall back's), else its home, unless its
/// browser process exited too often (`why`, hub_may_open): then it stays closed, with one line
/// logged, until the owner opens it (#857).
fn open_hub_window(
    app: &AppHandle,
    core: Option<&Core>,
    focus: bool,
    address: Option<String>,
    why: HubOpen,
) -> Result<(), String> {
    if !state(app).hub_may_open(why, Instant::now()) {
        error!(
            "hub: its browser process exited more than {} times within {} s; it stays closed \
             until it is opened from the tray",
            scene::REOPENS_MAX,
            scene::REOPENS_WITHIN.as_secs()
        );
        return Ok(());
    }
    let minted = core.map(|c| c.mint("window:hub", &["admin"])).transpose()?;
    let token = core.zip(minted.as_ref().map(|m| m.token.as_str()));
    let url = WebviewUrl::App(address.unwrap_or_else(|| "hub.html".into()).into());
    let built = builder(app, HUB, url, token)
        .title("Silas Portals")
        .inner_size(1100.0, 760.0)
        .min_inner_size(720.0, 480.0)
        .center()
        .focused(focus)
        .build();
    let w = match built {
        Ok(w) => w,
        Err(e) => {
            // No window holds the admin token: it goes now, not with core (as for a body).
            if let (Some(core), Some(minted)) = (core, minted.as_ref())
                && let Err(r) = core.revoke(&minted.id)
            {
                warn!("hub: could not revoke the unused hub token: {r}");
            }
            return Err(e.to_string());
        }
    };
    state(app).hub_on_fallback = core.is_none();
    if let (Some(core), Some(minted)) = (core, minted) {
        revoke_on_close(&w, core, minted.id);
    }
    reload_on_crash(&w);
    if focus {
        bring_forward(app, &w);
    }
    Ok(())
}

fn bring_forward(app: &AppHandle, w: &WebviewWindow) {
    let _ = w.unminimize();
    let _ = w.show();
    let _ = w.set_focus();
    let h = hwnd(w);
    thread::sleep(Duration::from_millis(100));
    if win::focus::foreground() != h
        && on_main(app, move || win::focus::force_foreground(h)) != Some(true)
    {
        warn!("the hub could not take the focus");
    }
}

/// With one renderer process for every window, a renderer crash blanks several at once. Each
/// window reloads itself; if the whole browser process went, the window is opened again.
pub(crate) fn reload_on_crash(w: &WebviewWindow) {
    let app = w.app_handle().clone();
    let label = w.label().to_string();
    let result = w.with_webview(move |webview| {
        // SAFETY: with_webview runs this on the window's own thread, where its COM objects live.
        unsafe {
            let Ok(core_webview) = webview.controller().CoreWebView2() else {
                warn!("{label}: no WebView2 to watch for crashes");
                return;
            };
            let name = label.clone();
            let handler = ProcessFailedEventHandler::create(Box::new(move |sender, args| {
                let label = &name;
                let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
                if let Some(args) = args {
                    args.ProcessFailedKind(&mut kind)?;
                }
                if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED
                    || kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE
                {
                    warn!(
                        "{label}: its renderer process failed ({}); reloading",
                        kind.0
                    );
                    // A scene that fails twice in a minute falls back to the hub instead.
                    if label == scene::SCENE && scene::renderer_failed(&app) {
                        return Ok(());
                    }
                    if let Some(webview) = sender {
                        webview.Reload()?;
                    }
                } else if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED {
                    // The scene's second within a minute falls back to the hub instead of
                    // reopening it again (#757).
                    if label == scene::SCENE && scene::browser_exited(&app) {
                        warn!("{label}: the WebView2 browser process exited; falling back");
                        return Ok(());
                    }
                    // What comes next is logged by what reopens it, or gives up (#857).
                    warn!("{label}: the WebView2 browser process exited");
                    reopen(&app, label, true);
                }
                Ok(())
            }));
            let mut token = 0i64;
            if let Err(e) = core_webview.add_ProcessFailed(&handler, &mut token) {
                warn!("{label}: can't watch for renderer crashes: {e}");
            }
        }
    });
    if let Err(e) = result {
        warn!("can't watch a window for renderer crashes: {e}");
    }
}

/// Closes a window and opens it again against the same core, as the same kind: the scene as the
/// scene with a new `scene` token, a slot window as a slot window with a new token (ADR-0032), the
/// plain hub as the hub. A focus view and a scene hub just close; the owner opens them again from
/// the scene (ADR-0030). `exited`: its browser process went (reload_on_crash), so the plain hub's
/// reopen is counted (#857); false when core came back.
fn reopen(app: &AppHandle, label: &str, exited: bool) {
    // Which window crashed: a slot window or a plain hub opened again meanwhile is not closed for
    // it.
    let crashed = app.get_webview_window(label).map_or(0, |w| hwnd(&w));
    // Whether it was the scene's hub then: the scene's own reopen (close_all) may forget it before
    // the thread below runs, and it never comes back as the plain hub (#857).
    let scene_hub = label == HUB && scene::hub_open(app);
    let (app, label) = (app.clone(), label.to_string());
    thread::spawn(move || {
        if label == scene::SCENE {
            scene::reopen(&app);
            return;
        }
        // A slot window comes back as a slot window with a fresh token (ADR-0032), never as the
        // hub, which the last arm below would make of any other label.
        if scene::card_slot(&label).is_some() {
            scene::reopen_card(&app, &label, crashed);
            return;
        }
        // The prompt comes back as the prompt with a fresh token (#974), never as the hub.
        if label == bar::BAR {
            scene::reopen_prompt(&app, crashed);
            return;
        }
        if label == HUB && (scene_hub || scene::hub_open(&app)) {
            scene::leave(&app);
            return;
        }
        if scene::focus_rect(&app, &label).is_some() {
            scene::close_focus_view(&app);
            return;
        }
        // A kept body comes back kept, with a fresh token, never as a plain widget (#700).
        if scene::is_kept(&app, &label) {
            scene::reopen_kept(&app, &label, crashed);
            return;
        }
        // A plain hub opened since (the owner's, a fall back's) is not the one that crashed.
        if label == HUB
            && app
                .get_webview_window(HUB)
                .is_some_and(|w| hwnd(&w) != crashed)
        {
            return;
        }
        // Its token goes whether or not it closes (#855).
        let revoked = close_revoking(&app, std::slice::from_ref(&label), || {
            close_and_wait(&app, app.get_webview_window(&label).into_iter().collect());
        });
        let stuck = app.get_webview_window(&label).is_some();
        if stuck {
            error!("{label} did not close ({})", revoked_words(&revoked));
        }
        // A widget window is the scene's (a kept body raced by the scene's own reopen): never a
        // plain widget; the apply opens what the scene wants.
        if label.starts_with(WIDGET_PREFIX) {
            if scene::on(&app) {
                scene::apply(&app);
            }
            return;
        }
        // A hub that did not close keeps its label: none opens beside it, and nothing is counted.
        if stuck {
            return;
        }
        // The plain hub: past the limit it stays closed (#857).
        let why = if exited {
            HubOpen::Exited
        } else {
            HubOpen::Shell
        };
        let core = state(&app).core.clone();
        let address = scene::fall_back_address(&app);
        if let Err(e) = open_hub_window(&app, core.as_ref(), false, address, why) {
            error!("could not reopen {label}: {e}");
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    #[test]
    fn a_focus_view_is_addressed_to_its_place_and_never_to_a_ring() {
        use scene::FocusPlace::{Grown, Pane, Slot, Stage};
        let all = [Pane, Stage, Grown, Slot(0)].map(|p| focus_address(Some(p)));
        assert_eq!(
            all,
            [
                "?view=focus&place=pane",
                "?view=focus",
                "?view=focus&place=grown",
                "?view=focus&place=slot",
            ]
        );
        assert!(all.iter().all(|a| !a.contains("ring")));
        assert_eq!(focus_address(None), "");
    }

    #[test]
    fn whatever_mode_cores_answer_names_the_start_opens_the_scene_and_no_widget_window() {
        // Core's answer with each mode, an unknown one and none: read alike, nothing of the mode
        // kept, and a start opens the scene (Start has no widget-window case to pick).
        let read = |mode: Value| {
            crate::core_api::read_scene(&json!({ "mode": mode, "gate": { "monitor": "zorbulon" } }))
        };
        let scene = read(json!("scene"));
        for mode in [json!("windows"), json!("zorbulon"), Value::Null] {
            assert_eq!(read(mode.clone()), scene, "{mode}");
        }
        assert_eq!(start(false), Start::Scene);
        // After a fall back this run, a core restart opens nothing: the hub says why.
        assert_eq!(start(true), Start::Nothing);
    }

    #[test]
    fn a_widget_window_may_fit_page_keep_and_move_itself_and_nothing_else() {
        let cap: Value = serde_json::from_str(include_str!("../capabilities/widget.json")).unwrap();
        assert_eq!(cap["windows"], json!(["w-*"]));
        assert_eq!(
            cap["permissions"],
            json!([
                "allow-widget-fit",
                "allow-widget-page",
                "allow-widget-keep",
                "allow-widget-lock",
                "allow-widget-drag",
                "allow-widget-unplace"
            ])
        );
        // Each of the hand-written ones names its one command (#949's three among them).
        let perms = include_str!("../permissions/widget.toml");
        for c in [
            "widget_page",
            "widget_keep",
            "widget_lock",
            "widget_drag",
            "widget_unplace",
        ] {
            assert!(
                perms.contains(&format!("commands.allow = [\"{c}\"]")),
                "{c}"
            );
        }
        // The old layout command is not registered, nor made into a permission by the build
        // script.
        let main = include_str!("main.rs");
        let build = include_str!("../build.rs");
        assert!(!main.contains("widget_layout") && !build.contains("widget_layout"));
    }

    #[test]
    fn a_body_opens_only_https_links_outside_and_never_leaves_the_apps_pages() {
        let url = |s: &str| tauri::Url::parse(s).unwrap();
        assert_eq!(
            outside_link(&url("https://example.com/a/pull/1")),
            OutsideLink::Browser
        );
        for (link, scheme) in [
            ("http://example.com/", "http"),
            ("file:///C:/x.txt", "file"),
            ("javascript:alert(1)", "javascript"),
            ("mailto:someone@example.com", "mailto"),
        ] {
            assert_eq!(
                outside_link(&url(link)),
                OutsideLink::Refused(scheme.into())
            );
        }
        // Its own navigation stays on the app's pages; anything else goes out (or is refused).
        assert!(own_page(&url(
            "http://tauri.localhost/widget.html#/example?view=focus"
        )));
        assert!(own_page(&url("about:blank")));
        for away in [
            "https://example.com/",
            "http://example.com/",
            "http://tauri.localhost.example.com/",
            "http://127.0.0.1:8080/",
            "file:///C:/x.html",
        ] {
            assert!(!own_page(&url(away)), "{away}");
        }
    }

    #[test]
    fn every_windows_page_may_load_and_no_outside_page_ever_gets_a_windows_token() {
        // builder puts every window's token in an init script that runs on every page it loads,
        // so the one rule holds for them all: the hub (plain, the scene's, a fall back's), the
        // scene, a slot, the prompt, the finding box and the fallback's reload of its own page.
        let url = |s: &str| tauri::Url::parse(s).unwrap();
        for own in [
            "http://tauri.localhost/hub.html",
            "http://tauri.localhost/hub.html#/portals?scene=1",
            "http://tauri.localhost/hub.html#/?desktop=renderer",
            "http://tauri.localhost/scene.html",
            "http://tauri.localhost/widget.html#/example?view=slot&card=glance",
            "http://tauri.localhost/bar.html",
            "http://tauri.localhost/finding.html",
            // A file the hub made for the owner to save.
            "blob:http://tauri.localhost/0f0e0d0c-0000-4000-8000-000000000000",
        ] {
            assert!(own_page(&url(own)), "{own}");
        }
        for away in [
            "https://example.com/hub.html",
            "http://localhost:5173/hub.html",
            "http://example.localhost/hub.html",
            "blob:https://example.com/0f0e0d0c-0000-4000-8000-000000000000",
            "blob:null/0f0e0d0c-0000-4000-8000-000000000000",
            "blob:blob:http://tauri.localhost/0f0e0d0c",
            "data:text/html,example",
            "about:srcdoc",
        ] {
            assert!(!own_page(&url(away)), "{away}");
        }
    }

    #[test]
    fn every_window_is_made_by_builder_so_none_misses_its_guard() {
        // A window made any other way would load an outside page with nothing to stop it. The
        // words are put together here so this test's own text is not counted.
        let made = [
            ["Window", "Builder::new("].concat(),
            ["Webview", "Builder::new("].concat(),
        ];
        let mut found = Vec::new();
        let mut dirs = vec![std::path::PathBuf::from(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/src"
        ))];
        while let Some(dir) = dirs.pop() {
            for entry in std::fs::read_dir(dir).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    dirs.push(path);
                } else if path.extension().is_some_and(|e| e == "rs") {
                    let text = std::fs::read_to_string(&path).unwrap();
                    for m in &made {
                        found.extend(text.matches(m.as_str()).map(|_| path.clone()));
                    }
                }
            }
        }
        assert_eq!(found.len(), 1, "{found:?}");
        assert!(found[0].ends_with("windows.rs"), "{found:?}");
    }

    #[test]
    fn no_token_stays_live_for_a_window_close_all_dropped_even_one_that_would_not_close() {
        // close_all drops the scene window, the scene's hub and the focus view. `live` is core's
        // tokens: each revoke takes one, and revoking one twice fails.
        let mut t = Tokens::default();
        let mut live: HashSet<String> = HashSet::new();
        let opened = [
            ("scene", "zorbulon-scene"),
            ("hub", "zorbulon-hub"),
            ("w-example", "zorbulon-focus"),
        ];
        for (label, id) in opened {
            t.opened(label, id.into());
            live.insert(id.into());
        }
        let mut revoke = |id: &str| assert!(live.remove(id), "{id} revoked twice");
        // close_all reads their ids, then closes them: the scene and the hub close and revoke
        // their own (revoke_on_close); the focus view does not close.
        let labels = opened.map(|(label, _)| label.to_string());
        let mut ids = t.of(&labels);
        ids.sort();
        assert_eq!(ids, ["zorbulon-focus", "zorbulon-hub", "zorbulon-scene"]);
        for (_, id) in &opened[..2] {
            assert!(t.closed(id));
            revoke(id);
        }
        // Meanwhile a focus view opens again with the same label: not one close_all read.
        t.opened("w-example", "zorbulon-next".into());
        live.insert("zorbulon-next".into());
        // After the wait revoke_early takes the focus view's token, only its, and it is revoked.
        let taken = t.take(&ids);
        assert_eq!(
            taken,
            [("zorbulon-focus".to_string(), "w-example".to_string())]
        );
        assert!(!t.revoke_ended("zorbulon-focus", "w-example", true));
        live.remove("zorbulon-focus");
        assert_eq!(live, HashSet::from(["zorbulon-next".to_string()]));
        // When it does close at last, nothing is revoked twice; the new window's token is still on
        // record for its own close.
        assert!(!t.closed("zorbulon-focus"));
        assert!(t.closed("zorbulon-next"));
        // A revoke that failed goes back on the record, so the window's close revokes it; one
        // that failed while the window closed is tried again at once.
        for (id, closes_meanwhile) in [("zorbulon-later", false), ("zorbulon-again", true)] {
            t.opened("s-0", id.into());
            assert_eq!(t.take(&[id.to_string()]).len(), 1);
            if closes_meanwhile {
                assert!(!t.closed(id));
            }
            let again = t.revoke_ended(id, "s-0", false);
            assert_eq!(again, closes_meanwhile, "{id}");
            assert_eq!(t.closed(id), !closes_meanwhile, "{id}");
        }
    }

    /// Core's tokens for the tests below: a revoke takes one, and one revoked twice or never
    /// minted fails, as core's 404 does.
    fn fake_core(ids: &[&str]) -> Mutex<HashSet<String>> {
        Mutex::new(ids.iter().map(|id| id.to_string()).collect())
    }

    fn revoke_from(live: &Mutex<HashSet<String>>, id: &str) -> Result<(), String> {
        if live.lock().unwrap().remove(id) {
            Ok(())
        } else {
            Err("DELETE /v1/auth/tokens/<id>: 404 \"not_found\"".into())
        }
    }

    #[test]
    fn close_revoking_takes_the_token_of_a_hub_or_focus_view_that_will_not_close() {
        // leave and close_focus close through close_revoking (close_then_revoke on the record):
        // the scene's hub (`hub`, an admin token) and a focus view (`w-example`, plugin:example)
        // that stay open when asked.
        let record = Mutex::new(State::default());
        let live = fake_core(&["zorbulon-hub", "zorbulon-focus", "zorbulon-next"]);
        let revoke = |id: &str| revoke_from(&live, id);
        for (label, id) in [("hub", "zorbulon-hub"), ("w-example", "zorbulon-focus")] {
            lock(&record).tokens.opened(label, id.into());
            let stays_open = || {};
            let answer = close_then_revoke(&record, &[label.into()], stays_open, || Some(revoke));
            assert_eq!(answer, [(label.to_string(), true)], "{label}");
            assert!(!live.lock().unwrap().contains(id), "{label}");
            // A leave again finds nothing left to revoke, and when the window does close at last
            // its close revokes nothing twice (revoke_on_close finds nothing due).
            let again = close_then_revoke(&record, &[label.into()], || {}, || Some(revoke));
            assert_eq!(revoked_words(&again), "no token revoked");
            assert!(!lock(&record).tokens.closed(id), "{label}");
        }
        // One that closes: its own close revokes it (revoke_on_close), and the revoke after takes
        // nothing, so it is revoked once.
        lock(&record).tokens.opened("hub", "zorbulon-next".into());
        let closes = || {
            if lock(&record).tokens.closed("zorbulon-next") {
                revoke("zorbulon-next").unwrap();
            }
        };
        let answer = close_then_revoke(&record, &["hub".into()], closes, || Some(revoke));
        assert!(answer.is_empty());
        assert!(live.lock().unwrap().is_empty());
        // With core down (no revoker) nothing is revoked: its tokens went with it.
        lock(&record).tokens.opened("hub", "zorbulon-gone".into());
        let no_core = || None::<fn(&str) -> Result<(), String>>;
        assert!(close_then_revoke(&record, &["hub".into()], || {}, no_core).is_empty());
    }

    #[test]
    fn revoked_words_say_revoked_only_for_a_revoke_that_succeeded() {
        // close_all's line (and leave's, close_focus's, the slot and kept ones): it drops a
        // scene's hub and a focus view that would not close, and core refuses the focus view's
        // revoke (its token already gone from core's side, say).
        let record = Mutex::new(State::default());
        let live = fake_core(&["zorbulon-hub"]);
        lock(&record).tokens.opened("hub", "zorbulon-hub".into());
        lock(&record)
            .tokens
            .opened("w-example", "zorbulon-focus".into());
        let ids = lock(&record).tokens.of(&["hub".into(), "w-example".into()]);
        let mut dropped = revoke_taken(&record, &ids, |id| revoke_from(&live, id));
        dropped.sort();
        assert_eq!(
            revoked_words(&dropped),
            "hub: its token revoked; w-example: its token could not be revoked"
        );
        // The failed one is back on the record, so the window's close revokes it.
        assert!(lock(&record).tokens.closed("zorbulon-focus"));
        // One whose window closes during a failed revoke is tried once more, and only once; a
        // second failure is answered as not revoked, never as revoked.
        lock(&record).tokens.opened("s-0", "zorbulon-again".into());
        let tries = Mutex::new(0);
        let fails_while_closing = |id: &str| {
            *tries.lock().unwrap() += 1;
            lock(&record).tokens.closed(id);
            Err::<(), String>("connection refused".into())
        };
        let answer = revoke_taken(&record, &["zorbulon-again".into()], fails_while_closing);
        assert_eq!(answer, [("s-0".to_string(), false)]);
        assert_eq!(*tries.lock().unwrap(), 2);
        // A second try that succeeds is answered as revoked.
        lock(&record).tokens.opened("s-1", "zorbulon-third".into());
        let live = fake_core(&["zorbulon-third"]);
        let first = Mutex::new(true);
        let fails_once_while_closing = |id: &str| {
            if std::mem::take(&mut *first.lock().unwrap()) {
                lock(&record).tokens.closed(id);
                return Err("connection refused".into());
            }
            revoke_from(&live, id)
        };
        let answer = revoke_taken(
            &record,
            &["zorbulon-third".into()],
            fails_once_while_closing,
        );
        assert_eq!(answer, [("s-1".to_string(), true)]);
        assert!(live.lock().unwrap().is_empty());
    }

    #[test]
    fn a_fourth_browser_exit_in_a_minute_keeps_the_plain_hub_closed_and_no_other_open_counts() {
        let t0 = Instant::now();
        let at = |s: u64| t0 + Duration::from_secs(s);
        let mut s = State::default();
        let exits: Vec<bool> = [0, 10, 20, 30]
            .map(|t| s.hub_may_open(HubOpen::Exited, at(t)))
            .into();
        assert_eq!(exits, [true, true, true, false]);
        // The tray's "Open hub" (and the shell's own opens: a fall back, core coming back) opens
        // it all the same, and counts nothing.
        for why in [HubOpen::Owner, HubOpen::Shell] {
            assert!(s.hub_may_open(why, at(31)), "{why:?}");
        }
        assert_eq!(s.hub_reopens.len(), 3);
        // Once the first exit is a minute old it reopens after an exit again.
        assert!(s.hub_may_open(HubOpen::Exited, at(61)));
        // Exits spread over longer always reopen it: every 25 s for two minutes, and 21 s apart
        // (the fourth 63 s after the first).
        for gap in [25, 21] {
            let mut spread = State::default();
            for n in 0..6 {
                let now = at(gap * n);
                assert!(
                    spread.hub_may_open(HubOpen::Exited, now),
                    "exit {n}, {gap} s apart"
                );
            }
        }
    }

    #[test]
    fn a_body_in_the_consoles_pane_says_so_in_its_address() {
        let pane = focus_address(Some(scene::FocusPlace::Pane));
        assert!(pane.ends_with("place=pane"));
        assert_eq!(focus_address(Some(scene::FocusPlace::Stage)), "?view=focus");
        assert_eq!(focus_address(None), "");
    }
}
