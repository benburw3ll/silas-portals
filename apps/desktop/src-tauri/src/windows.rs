// The windows (ADR-0001, ADR-0010): one widget window per plugin with a widget, and the hub. In
// the layout's scene mode (ADR-0030) core_ready opens the scene's windows instead (scene.rs): the
// scene window, a focus window (a widget window owned by it) and the scene's hub.
// - Their pages come from core, through the app's own protocol (ui.rs, #204), or are the fallback
//   page while core is down.
// - Each window gets a token of its own from core, scoped to what it shows, in an init script
//   (window.__WB__), never in a URL or the HTML. The tokens live in core's memory only.
// - Widget windows are transparent tool windows pinned below everything (win/subclass.rs),
//   shown without taking the focus, and sized to their widget: the page measures itself and
//   asks with widget_fit (apps/ui/src/shell.ts).
// - When core restarts, its tokens are gone and its port may change, so every window is
//   reopened. Widgets keep their places.
// - Layout (M2.5, layout.rs): core keeps each widget's lock and places. A widget moves when it's
//   unlocked or in edit mode (the tray): the page asks with widget_drag, Windows runs the drag,
//   and the place is saved when it ends. When monitors change, every widget is placed again.
//
// Never hold the state lock while calling into Tauri: Tauri calls from other threads wait for the
// main thread, which may itself be waiting for the lock (in widget_fit).
use std::collections::{HashMap, HashSet};
use std::sync::mpsc;
use std::sync::{Mutex, MutexGuard};
use std::thread;
use std::time::{Duration, Instant};

use serde_json::{Value, json};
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

use crate::config::Config;
use crate::core_api::{Core, WidgetLayout};
use crate::layout::{self, Edge, Placement, Rect};
use crate::log::{error, info, warn};
use crate::scene;
use crate::shortcuts;
use crate::tray;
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
/// Dispatched on a widget's window when edit mode or its lock changes, with widget_layout's answer.
const LAYOUT_EVENT: &str = "wb:layout";
/// A widget that hasn't asked to be fitted by then is shown at the size it has.
const SHOW_ANYWAY_AFTER: Duration = Duration::from_secs(5);
/// Bounds for a widget window's sides, in logical pixels.
const MIN_SIDE: f64 = 40.0;
const MAX_SIDE: f64 = 2000.0;
/// A widget is locked until it's unlocked (as in core: LOCKED_BY_DEFAULT).
const LOCKED_BY_DEFAULT: bool = true;
/// After a display change, wait this long for the rest of its messages before placing widgets.
const DISPLAY_SETTLE: Duration = Duration::from_millis(800);

#[derive(Default)]
pub struct Windows(Mutex<State>);

#[derive(Default)]
struct State {
    /// The core the windows talk to; None while it's down.
    core: Option<Core>,
    /// How many times core has come up; the windows belong to the latest.
    generation: u64,
    /// How many widget windows the latest core gets.
    expected: usize,
    /// Widget windows that have been fitted and placed at least once.
    fitted: HashSet<String>,
    /// Each widget's lock and saved places by plugin id, from core and kept up to date here.
    layout: HashMap<String, WidgetLayout>,
    /// Each widget window's size in logical pixels, from widget_fit.
    sizes: HashMap<String, LogicalSize<f64>>,
    /// How far a refit last pulled each widget to keep it on-screen, and where it left it
    /// (physical pixels), so the next refit starts from where it was before the pull.
    pulled: HashMap<String, Pulled>,
    /// Where widgets without a saved place went, so they stay put across core restarts.
    defaults: HashMap<String, PhysicalPosition<i32>>,
    placement: Placement,
    /// All widgets hidden (the hotkey or the tray).
    hidden: bool,
    /// Edit mode (the tray): every widget can be dragged, locked or not.
    editing: bool,
    /// The hub was opened while core was down, so it has no token and shows the fallback page.
    hub_on_fallback: bool,
}

/// Where a refit left a widget (its top-left) and how far it pulled it there, physical pixels.
type Pulled = ((i32, i32), (i32, i32));

impl State {
    fn locked(&self, label: &str) -> bool {
        label
            .strip_prefix(WIDGET_PREFIX)
            .and_then(|plugin| self.layout.get(plugin))
            .map_or(LOCKED_BY_DEFAULT, |l| l.locked)
    }
}

fn state(app: &AppHandle) -> MutexGuard<'_, State> {
    app.state::<Windows>()
        .inner()
        .0
        .lock()
        .unwrap_or_else(|e| e.into_inner())
}

pub fn hwnd(w: &WebviewWindow) -> Hwnd {
    w.hwnd().map(|h| h.0 as Hwnd).unwrap_or(0)
}

/// Runs `f` on the main thread (where Win32 calls on Tauri's windows must run) and returns its
/// result. Never call it from the main thread.
pub fn on_main<T: Send + 'static>(
    app: &AppHandle,
    f: impl FnOnce() -> T + Send + 'static,
) -> Option<T> {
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

/// How many times core has come up, and how many widget windows the latest core gets.
pub fn generation(app: &AppHandle) -> (u64, usize) {
    let s = state(app);
    (s.generation, s.expected)
}

/// Core is up (first start or a restart): open a window for each widget, against this core.
/// Runs on the core thread.
pub fn core_ready(app: &AppHandle, core: Core) {
    // The plain hub comes back with core; a scene one closes with the scene (ADR-0030).
    let hub_was_open = app.get_webview_window(HUB).is_some() && !scene::hub_open(app);
    scene::forget_windows(app);
    close_and_wait(app, app.webview_windows().into_values().collect());
    report_monitors(&core);
    let layout = core.layout();
    let scene_settings = layout.as_ref().map(|l| l.scene.clone()).unwrap_or_default();
    // The command bar's keys (#504), registered and reported against this core.
    let bar_keys = layout.as_ref().ok().and_then(|l| l.bar_keys.clone());
    let finding_keys = layout.as_ref().ok().and_then(|l| l.finding_keys.clone());
    shortcuts::sync_keys(app, &core, bar_keys.as_deref(), finding_keys.as_deref());
    {
        let mut s = state(app);
        s.core = Some(core.clone());
        s.fitted.clear();
        // Every window refits against this core, so each size is reported to it again (a size
        // fitted while core was down would otherwise never reach it).
        s.sizes.clear();
        match layout {
            Ok(read) => {
                s.layout = read
                    .widgets
                    .into_iter()
                    .map(|w| (w.widget.clone(), w))
                    .collect();
                // The dock is a setting, read whatever the setup: widgets with no place for this
                // one stack down it. A changed dock starts a fresh column.
                if *s.placement.dock() != read.dock {
                    s.placement = Placement::new(read.dock);
                    s.defaults.clear();
                }
            }
            // The last layout read stays, so widgets keep their places this time.
            Err(e) => error!("could not read the widget layout: {e}"),
        }
    }
    // Known before the generation goes up, so a waiter can tell which mode's windows come.
    scene::set_settings(app, scene_settings.clone());
    if scene::wanted(app, &scene_settings) {
        {
            // The scene window is this mode's one window until a focus view opens.
            let mut s = state(app);
            s.generation += 1;
            s.expected = 1;
        }
        tray::set_mode(app, true, None);
        if let Err(e) = scene::open(app, &core, scene_settings) {
            scene::fall_back(app, &format!("the scene window could not be created: {e}"));
        }
    } else {
        tray::set_mode(
            app,
            false,
            scene::fell_back(app).then_some(scene::FELL_BACK_LINE),
        );
        open_widgets(app, &core, true);
    }
    if hub_was_open && let Err(e) = open_hub_window(app, Some(&core), false) {
        error!("could not reopen the hub: {e}");
    }
    // A hub opened on the fallback page while this ran has no token yet: it gets one now.
    let on_fallback = state(app).hub_on_fallback;
    if on_fallback && app.get_webview_window(HUB).is_some() {
        reopen(app, HUB);
    }
}

/// Opens a window for each widget against this core (windows mode, and the scene's fall back).
/// With `bump`, this is a new core's set: the generation goes up with the count, in one step.
pub(crate) fn open_widgets(app: &AppHandle, core: &Core, bump: bool) {
    // No window is a kept body in windows mode (#700): each widget gets its drag, lock and place.
    scene::forget_kept(app);
    let result = core.plugins();
    {
        // Counted before the windows open, so a waiter knows how many this core gets.
        let mut s = state(app);
        if bump {
            s.generation += 1;
        }
        s.expected = result
            .as_ref()
            .map_or(0, |ps| ps.iter().filter(|p| p.widget).count());
    }
    match result {
        Ok(plugins) => {
            for plugin in plugins.iter().filter(|p| p.widget) {
                if let Err(e) = open_widget(app, core, &plugin.id, None) {
                    error!("could not open the {} widget: {e}", plugin.id);
                }
            }
        }
        Err(e) => error!("could not list core's plugins: {e}"),
    }
}

/// Closes windows and waits until they're gone: destroy() returns first, and a window's label
/// stays taken until then, so a new window with it would fail. Not on the main thread.
pub(crate) fn close_and_wait(app: &AppHandle, windows: Vec<WebviewWindow>) {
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

/// Whether every widget (and the scene) is hidden: the hotkey or the tray.
pub fn hidden(app: &AppHandle) -> bool {
    state(app).hidden
}

/// The core the windows talk to, while it runs: the only one ui.rs takes pages from.
pub fn core(app: &AppHandle) -> Option<Core> {
    state(app).core.clone()
}

/// A window with the settings every window shares: its token (none for a hub opened while core
/// is down, which shows the fallback page), the WebView2 profile in the data home, and the
/// browser switches (which must be the same for every window).
pub(crate) fn builder<'a>(
    app: &'a AppHandle,
    label: &str,
    url: WebviewUrl,
    core: Option<(&Core, &str)>,
) -> WebviewWindowBuilder<'a, tauri::Wry, AppHandle> {
    let config = app.state::<Config>();
    let args = if config.shared_renderer {
        format!("{BROWSER_ARGS} {SHARED_RENDERER_ARG}")
    } else {
        BROWSER_ARGS.to_string()
    };
    let mut b = WebviewWindowBuilder::new(app, label, url)
        .data_directory(config.webview_dir())
        .additional_browser_args(&args);
    if let Some((core, token)) = core {
        let boot = json!({ "coreUrl": core.url(), "token": token, "apiVersion": core.api_version });
        b = b.initialization_script(format!("window.__WB__ = Object.freeze({boot});"));
    }
    b
}

/// When the window closes, its token goes too.
pub(crate) fn revoke_on_close(w: &WebviewWindow, core: &Core, token_id: String) {
    let core = core.clone();
    let label = w.label().to_string();
    let app = w.app_handle().clone();
    w.on_window_event(move |e| {
        if let WindowEvent::Destroyed = e {
            state(&app).fitted.remove(&label);
            let (core, id) = (core.clone(), token_id.clone());
            // Fails when core already went (a restart), which is fine: so did the token.
            thread::spawn(move || {
                let _ = core.revoke(&id);
            });
        }
    });
}

/// The end of a widget page's address: none for a plain widget, else its focus view laid out for
/// where it opens (the console's pane too, #695).
fn focus_address(place: Option<scene::FocusPlace>) -> &'static str {
    match place {
        Some(scene::FocusPlace::Screen) => "?view=focus&place=page",
        Some(scene::FocusPlace::Slot(_)) => "?view=focus&place=slot",
        Some(scene::FocusPlace::Pane) => "?view=focus&place=pane",
        Some(scene::FocusPlace::Stage) => "?view=focus",
        None => "",
    }
}

/// A widget window for a plugin. With an `owner` it is the scene's focus window (ADR-0030,
/// decision 2): the same window, token and capability, owned by the scene window so Win32 keeps
/// it above the scene, and placed in the console's pane or on the stage (scene.rs, #695)
/// instead of a saved place.
pub(crate) fn open_widget(
    app: &AppHandle,
    core: &Core,
    plugin: &str,
    owner: Option<&WebviewWindow>,
) -> Result<(), String> {
    // The focus view is the same page in its focus view: expanded, a close control, no pin (#392),
    // laid out for the console's pane when it opens there (#695), or as the portal's page on the
    // hub screen (#468).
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
        let mut b = builder(app, &label, url, Some((core, &minted.token)));
        if let Some(owner) = owner {
            b = b.parent(owner)?;
        }
        b.title(format!("Silas Portals: {plugin}"))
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

/// The page asks for its window to be its size (apps/ui/src/shell.ts).
#[tauri::command]
pub fn widget_fit(
    app: AppHandle,
    window: WebviewWindow,
    width: f64,
    height: f64,
) -> Result<(), String> {
    widget_label(&window)?;
    fit(&app, &window, width, height)
}

/// The focus view's pop-out (#468, apps/ui/src/shell.ts): `on` moves the calling window from the
/// pane (or the stage) onto the hub screen as the portal's page, off moves it back. Only the open
/// focus view's own window may, and it moves only itself.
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

/// widget_fit from another thread (the self-test): the same steps, on the main thread.
pub fn refit(app: &AppHandle, label: &str, width: f64, height: f64) -> Result<(), String> {
    let window = app
        .get_webview_window(label)
        .ok_or_else(|| format!("no window {label}"))?;
    let a = app.clone();
    on_main(app, move || fit(&a, &window, width, height))
        .unwrap_or_else(|| Err("the main thread did not answer".into()))
}

/// The size widget_fit last gave a widget's window, in logical pixels.
pub fn fitted_size(app: &AppHandle, label: &str) -> Option<(f64, f64)> {
    state(app).sizes.get(label).map(|s| (s.width, s.height))
}

/// The edge widgets stack down (the dock, #294), which refits grow away from.
pub fn dock_edge(app: &AppHandle) -> Edge {
    state(app).placement.dock().edge
}

/// Sizes a widget's window to its page. Runs on the main thread. A page swaps between its compact
/// line and its full body many times a session (#295), so once the widget has its place, every
/// refit that changes the size keeps the window's side that faces the dock edge, grows away from
/// it and down, pulls the window fully onto its work area, and raises it above the other widgets
/// (never above other apps). A refit to the same size moves nothing.
fn fit(app: &AppHandle, window: &WebviewWindow, width: f64, height: f64) -> Result<(), String> {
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
    // A portal's page on the hub screen (#468): the window is the screen's rect, whatever the
    // body measures; never moved or resized from here.
    if scene::on_screen(app, label) {
        state(app).sizes.insert(label.to_string(), size);
        if !state(app).fitted.contains(label) {
            place(app, window);
        }
        return Ok(());
    }
    // A body in the console's pane (#695): the window is the pane, whatever the body measures; one
    // wider than the pane moves to the stage (off this thread: it waits on it).
    if let Some(room) = scene::pane_room(app, label) {
        if scene::wider_than_pane(size.width, room) {
            if scene::claim_stage(app, label) {
                info!(
                    "{label} measured {} px, wider than the pane ({room} px)",
                    size.width
                );
                let (a, l) = (app.clone(), label.to_string());
                thread::spawn(move || scene::to_stage(&a, &l));
            }
            return Ok(());
        }
        state(app).sizes.insert(label.to_string(), size);
        if !state(app).fitted.contains(label) {
            place(app, window);
        }
        return Ok(());
    }
    // The scene's focus view: capped to the focus rect and kept at its top-left; its size is not
    // the widget's own, so core's tidy never hears it.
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
        let logical = LogicalSize::new(f64::from(w) / scale, f64::from(h) / scale);
        state(app).sizes.insert(label.to_string(), logical);
        if !state(app).fitted.contains(label) {
            place(app, window);
        }
        return Ok(());
    }
    let (changed, placed, core, edge) = {
        let s = state(app);
        (
            s.sizes.get(label) != Some(&size),
            s.fitted.contains(label),
            s.core.clone(),
            s.placement.dock().edge,
        )
    };
    // Measured before the resize: the rect the refit keeps an edge of.
    let before = if changed && placed {
        outer_rect(window)
    } else {
        None
    };
    window.set_size(size).map_err(|e| e.to_string())?;
    state(app).sizes.insert(label.to_string(), size);
    if let Some(before) = before {
        settle(app, window, before, edge);
    }
    // Core keeps the size for its tidy. Off the main thread, which this runs on; a failed report
    // is logged and changes nothing here.
    if changed && let Some(core) = core {
        let plugin = label.trim_start_matches(WIDGET_PREFIX).to_string();
        thread::spawn(move || {
            if let Err(e) = core.save_size(&plugin, size.width, size.height) {
                warn!("could not report {plugin}'s size: {e}");
            }
        });
    }
    if !placed {
        place(app, window);
    }
    Ok(())
}

/// A window's outer rect, in physical pixels.
fn outer_rect(w: &WebviewWindow) -> Option<Rect> {
    let (p, s) = (w.outer_position().ok()?, w.outer_size().ok()?);
    Some(Rect {
        x: p.x,
        y: p.y,
        width: s.width as i32,
        height: s.height as i32,
    })
}

/// After a resize: moves the window where refit_rect says, and raises it among the widgets.
fn settle(app: &AppHandle, w: &WebviewWindow, before: Rect, edge: Edge) {
    let Ok(outer) = w.outer_size() else {
        return;
    };
    let monitors = win::monitors::all();
    let centre = (before.x + before.width / 2, before.y + before.height / 2);
    let Some(m) = layout::nearest(&monitors, centre.0, centre.1) else {
        return;
    };
    let label = w.label().to_string();
    // The last pull counts only while the window is still where that refit left it: a drag or a
    // tidy since then gave it a new place.
    let pull = state(app)
        .pulled
        .get(&label)
        .filter(|(left_at, _)| *left_at == (before.x, before.y))
        .map_or((0, 0), |(_, pull)| *pull);
    let size = (outer.width as i32, outer.height as i32);
    let (after, pull) = refit_rect(before, pull, size, edge, monitors[m].work);
    state(app)
        .pulled
        .insert(label.clone(), ((after.x, after.y), pull));
    if (after.x, after.y) != (before.x, before.y)
        && let Err(e) = w.set_position(PhysicalPosition::new(after.x, after.y))
    {
        warn!("{label}: could not move it after a refit: {e}");
    }
    // Every refit raises it, not only one that grew: each move or resize sends the window back to
    // the bottom of the band (the subclass), so a widget that refits again while expanded (a
    // chart coming in, a narrower body) would otherwise drop under its neighbours. A shrunk one
    // on top overlaps nothing it didn't already.
    raise_among_widgets(app, hwnd(w));
}

/// Where a widget window goes when a refit makes it `size` (physical pixels): it keeps the side
/// facing the dock `edge` and its top, as they were before the last refit's `pull`, and is then
/// pulled the least distance that puts it fully inside `work` (the clamp layout::to_physical
/// uses). Also returns the new pull, so a widget pulled up as it grew goes back down as it shrinks.
fn refit_rect(
    before: Rect,
    pull: (i32, i32),
    size: (i32, i32),
    edge: Edge,
    work: Rect,
) -> (Rect, (i32, i32)) {
    let (x, y) = (before.x - pull.0, before.y - pull.1);
    let x = match edge {
        Edge::Left => x,
        Edge::Right => x + before.width - size.0,
    };
    let fit = |v: i32, lo: i32, len: i32, side: i32| v.min(lo + len - side).max(lo);
    let after = Rect {
        x: fit(x, work.x, work.width, size.0),
        y: fit(y, work.y, work.height, size.1),
        width: size.0,
        height: size.1,
    };
    (after, (after.x - x, after.y - y))
}

/// Puts a grown widget above the other widgets, never above other apps. The subclass keeps every
/// widget at HWND_BOTTOM (win/subclass.rs), so each other widget goes to the bottom after this
/// one, by the subclass's own re-bottom step. It's posted, so it runs after the re-bottom this
/// window's resize already queued on the same thread; nothing is activated.
fn raise_among_widgets(app: &AppHandle, grown: Hwnd) {
    for w in widget_windows(app) {
        let h = hwnd(&w);
        if h != grown && h != 0 {
            win::subclass::rebottom_later(h);
        }
    }
}

/// Whether edit mode is on and this widget is locked (apps/ui/src/shell.ts).
#[tauri::command]
pub fn widget_layout(app: AppHandle, window: WebviewWindow) -> Result<Value, String> {
    let label = widget_label(&window)?;
    Ok(layout_state(&state(&app), label))
}

fn layout_state(s: &State, label: &str) -> Value {
    json!({ "editing": s.editing, "locked": s.locked(label) })
}

/// The widget's lock (its pin) was clicked.
#[tauri::command]
pub fn widget_lock(app: AppHandle, window: WebviewWindow, locked: bool) -> Result<(), String> {
    let label = widget_label(&window)?;
    if scene::focus_rect(&app, label).is_some() {
        return Err("the focus view has no lock".into());
    }
    if scene::is_kept(&app, label) {
        return Err("a kept body has no lock".into());
    }
    let plugin = label.trim_start_matches(WIDGET_PREFIX).to_string();
    let core = {
        let mut s = state(&app);
        let entry = s
            .layout
            .entry(plugin.clone())
            .or_insert_with(|| WidgetLayout {
                widget: plugin.clone(),
                locked: LOCKED_BY_DEFAULT,
                positions: Vec::new(),
            });
        entry.locked = locked;
        s.core.clone()
    };
    tell_layout(&app, &window);
    // Off the main thread, which this command runs on.
    thread::spawn(move || match core.map(|c| c.save_lock(&plugin, locked)) {
        Some(Ok(())) => info!("{plugin} {}", if locked { "locked" } else { "unlocked" }),
        Some(Err(e)) => error!("could not save {plugin}'s lock: {e}"),
        None => warn!("core is down, so {plugin}'s lock is kept until the shell quits"),
    });
    Ok(())
}

/// The mouse went down on the widget's drag handle. Windows runs the drag from here, and
/// win/subclass.rs reports its end (save_drag).
#[tauri::command]
pub fn widget_drag(app: AppHandle, window: WebviewWindow) -> Result<(), String> {
    let label = widget_label(&window)?;
    if scene::focus_rect(&app, label).is_some() {
        return Err("the focus view stays where the scene puts it".into());
    }
    if scene::is_kept(&app, label) {
        return Err("a kept body stays where the shell puts it".into());
    }
    {
        let s = state(&app);
        if !s.editing && s.locked(label) {
            return Err("the widget is locked".into());
        }
    }
    window.start_dragging().map_err(|e| e.to_string())
}

/// Tells a widget's page the layout state changed (apps/ui/src/shell.ts).
fn tell_layout(app: &AppHandle, w: &WebviewWindow) {
    let detail = layout_state(&state(app), w.label());
    let _ = w.eval(format!(
        "dispatchEvent(new CustomEvent('{LAYOUT_EVENT}', {{ detail: {detail} }}))"
    ));
}

/// Edit mode on or off (the tray). Turning it on shows the widgets if they were hidden.
pub fn set_editing(app: &AppHandle, on: bool) {
    let show = {
        let mut s = state(app);
        s.editing = on;
        on && s.hidden
    };
    if show {
        toggle_widgets(app);
    }
    for w in widget_windows(app) {
        tell_layout(app, &w);
    }
    info!("edit mode {}", if on { "on" } else { "off" });
}

/// Where a widget goes now, in physical pixels (layout.rs): its saved place, or the spot it
/// got before, or the next free spot.
fn place_for(app: &AppHandle, w: &WebviewWindow) -> Option<PhysicalPosition<i32>> {
    let label = w.label();
    let monitors = win::monitors::all();
    let primary = monitors.iter().find(|m| m.primary).or(monitors.first())?;
    let current_scale = w.scale_factor().unwrap_or(primary.scale);
    let measured = w
        .outer_size()
        .map(|s| s.to_logical::<f64>(current_scale))
        .unwrap_or(LogicalSize::new(320.0, 200.0));
    let mut s = state(app);
    let size = s.sizes.get(label).copied().unwrap_or(measured);
    let saved = label
        .strip_prefix(WIDGET_PREFIX)
        .and_then(|plugin| s.layout.get(plugin))
        .map_or(&[][..], |l| l.positions.as_slice());
    if let Some(spot) = layout::resolve(saved, &layout::setup_key(&monitors), &monitors) {
        let (x, y) = layout::to_physical(&monitors[spot.monitor], spot, (size.width, size.height));
        return Some(PhysicalPosition::new(x, y));
    }
    if let Some(p) = s.defaults.get(label) {
        return Some(*p);
    }
    // No place for this setup: the next spot down the dock (the primary's right edge until core
    // has said otherwise).
    let dock = &monitors[layout::dock_monitor(s.placement.dock(), &monitors)?];
    let physical = (
        (size.width * dock.scale).round() as i32,
        (size.height * dock.scale).round() as i32,
    );
    let (x, y) = s.placement.next(dock.work, dock.scale, physical);
    let p = PhysicalPosition::new(x, y);
    s.defaults.insert(label.to_string(), p);
    Some(p)
}

fn move_to_place(app: &AppHandle, w: &WebviewWindow) {
    if let Some(p) = place_for(app, w)
        && let Err(e) = w.set_position(p)
    {
        warn!("{}: could not move it: {e}", w.label());
    }
}

/// Puts a widget in its place (a focus view in the pane or on the stage) and shows it, unless
/// widgets are hidden.
fn place(app: &AppHandle, w: &WebviewWindow) {
    state(app).fitted.insert(w.label().to_string());
    // A kept body (#700) that never asked to be fitted: at the size it has, where the shell puts
    // kept bodies, never at a saved place.
    if scene::is_kept(app, w.label()) {
        let scale = w.scale_factor().unwrap_or(1.0);
        if let Ok(size) = w.outer_size().map(|s| s.to_logical::<f64>(scale)) {
            scene::kept_fitted(app, w.label(), (size.width, size.height));
        }
        scene::flow_kept(app);
        return;
    }
    // Under a slot, by the window's own width from the slot's left edge (#585).
    let width = w.outer_size().map_or(0, |s| s.width as i32);
    match scene::focus_at(app, w.label(), width) {
        Some(rect) => {
            if let Err(e) = w.set_position(PhysicalPosition::new(rect.x, rect.y)) {
                warn!("{}: could not move it to the focus rect: {e}", w.label());
            }
        }
        None => move_to_place(app, w),
    }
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

/// Listens to the widget windows (win/subclass.rs): saves where a drag left a widget, and
/// places every widget again when the monitors change.
pub fn watch(app: &AppHandle) {
    info!("monitors: {}", describe_monitors());
    let (tx, rx) = mpsc::channel();
    win::subclass::send_events_to(tx);
    let app = app.clone();
    thread::spawn(move || {
        while let Ok(event) = rx.recv() {
            match event {
                Event::Moved(h) => save_drag(&app, h),
                Event::DisplayChanged => {
                    // Every widget hears it, and Windows moves windows about just after.
                    let mut moved = Vec::new();
                    while let Ok(e) = rx.recv_timeout(DISPLAY_SETTLE) {
                        if let Event::Moved(h) = e {
                            moved.push(h);
                        }
                    }
                    for h in moved {
                        save_drag(&app, h);
                    }
                    if let Some(core) = core(&app) {
                        report_monitors(&core);
                    }
                    relayout(&app);
                }
            }
        }
    });
}

/// A drag ended: pulls the widget fully onto the monitor it was dropped on, and saves the place
/// for this setup.
fn save_drag(app: &AppHandle, h: Hwnd) {
    let Some(w) = widget_windows(app).into_iter().find(|w| hwnd(w) == h) else {
        return;
    };
    let label = w.label().to_string();
    // The focus view's place is the scene's, never a widget's saved place; a kept body's too.
    if scene::focus_rect(app, &label).is_some() || scene::is_kept(app, &label) {
        return;
    }
    let plugin = label.trim_start_matches(WIDGET_PREFIX).to_string();
    let (Ok(position), Ok(outer)) = (w.outer_position(), w.outer_size()) else {
        return;
    };
    let monitors = win::monitors::all();
    let size = (outer.width as i32, outer.height as i32);
    let Some(dropped) = layout::from_physical(&monitors, (position.x, position.y), size) else {
        return;
    };
    let m = &monitors[dropped.monitor];
    let logical = (f64::from(size.0) / m.scale, f64::from(size.1) / m.scale);
    let (x, y) = layout::to_physical(m, dropped, logical);
    let spot = if (x, y) == (position.x, position.y) {
        dropped
    } else {
        let _ = w.set_position(PhysicalPosition::new(x, y));
        layout::from_physical(&monitors, (x, y), size).unwrap_or(dropped)
    };
    let monitor = monitors[spot.monitor].key.clone();
    let setup = layout::setup_key(&monitors);
    let core = state(app).core.clone();
    let saved = match core.map(|c| c.save_position(&plugin, &setup, &monitor, spot.x, spot.y)) {
        Some(Ok(saved)) => saved,
        Some(Err(e)) => {
            error!("could not save where {plugin} was moved: {e}");
            return;
        }
        None => {
            warn!("core is down, so where {plugin} was moved isn't saved");
            return;
        }
    };
    let mut s = state(app);
    let entry = s
        .layout
        .entry(plugin.clone())
        .or_insert_with(|| WidgetLayout {
            widget: plugin.clone(),
            locked: LOCKED_BY_DEFAULT,
            positions: Vec::new(),
        });
    entry.positions.retain(|p| p.setup != setup);
    entry.positions.insert(0, saved);
    info!(
        "{plugin} moved to {:.0}, {:.0} on monitor {monitor}",
        spot.x, spot.y
    );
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

/// Tidy widgets (the tray, #294): core stacks every fitted widget down the dock edge and saves
/// each place for this setup; this moves the windows there. Locks are not touched, and a widget
/// core left out stays where it is. Not on the main thread. Returns how many moved.
///
/// A widget moved onto a monitor at another scale refits itself there, and its page may come out
/// a pixel or two different, so when any size changed after the move, it tidies once more with
/// the new sizes.
pub fn tidy(app: &AppHandle) -> Result<usize, String> {
    let before = state(app).sizes.clone();
    let moved = tidy_once(app)?;
    thread::sleep(TIDY_REFIT);
    if state(app).sizes == before {
        return Ok(moved);
    }
    info!("widgets refitted after moving; tidying again");
    tidy_once(app)
}

/// How long a moved widget gets to refit before tidy checks its size again.
const TIDY_REFIT: Duration = Duration::from_millis(1500);

fn tidy_once(app: &AppHandle) -> Result<usize, String> {
    let Some(core) = core(app) else {
        return Err("core is down".into());
    };
    let monitors = win::monitors::all();
    if monitors.is_empty() {
        return Err("no monitors".into());
    }
    let setup = layout::setup_key(&monitors);
    core.save_monitors(&setup, &monitors)?;
    let fitted: Vec<(String, LogicalSize<f64>)> = {
        let s = state(app);
        let mut each: Vec<_> = s
            .fitted
            .iter()
            .filter_map(|label| {
                let plugin = label.strip_prefix(WIDGET_PREFIX)?;
                Some((plugin.to_string(), *s.sizes.get(label)?))
            })
            .collect();
        each.sort_by(|a, b| a.0.cmp(&b.0));
        each
    };
    for (plugin, size) in &fitted {
        if let Err(e) = core.save_size(plugin, size.width, size.height) {
            warn!("could not report {plugin}'s size: {e}");
        }
    }
    let widgets: Vec<String> = fitted.iter().map(|(p, _)| p.clone()).collect();
    let tidied = core.tidy(&widgets)?;
    // Core has saved them: read its layout back, so place_for finds them from now on (the next
    // display change too). If that read fails, the places go in by hand, with no time (older than
    // any v0.1 place, which is what resolve compares the time with).
    match core.layout() {
        Ok(read) => {
            let mut s = state(app);
            for w in read.widgets {
                s.layout.insert(w.widget.clone(), w);
            }
        }
        Err(e) => {
            warn!("could not read the layout back after tidying: {e}");
            let mut s = state(app);
            for (plugin, x, y) in &tidied.places {
                let entry = s
                    .layout
                    .entry(plugin.clone())
                    .or_insert_with(|| WidgetLayout {
                        widget: plugin.clone(),
                        locked: LOCKED_BY_DEFAULT,
                        positions: Vec::new(),
                    });
                entry.positions.retain(|p| p.setup != tidied.setup);
                entry.positions.insert(
                    0,
                    layout::Saved {
                        setup: tidied.setup.clone(),
                        monitor: tidied.monitor.clone(),
                        x: *x,
                        y: *y,
                        updated_at: String::new(),
                    },
                );
            }
        }
    }
    let Some(m) = monitors.iter().position(|m| m.key == tidied.monitor) else {
        return Err("core tidied onto a monitor that isn't connected".into());
    };
    if tidied.setup != setup {
        return Err("the monitors changed while tidying".into());
    }
    let mut moved = 0;
    for (plugin, x, y) in &tidied.places {
        let label = format!("{WIDGET_PREFIX}{plugin}");
        let (Some(w), Some(size)) = (
            app.get_webview_window(&label),
            fitted.iter().find(|(p, _)| p == plugin).map(|(_, s)| *s),
        ) else {
            continue;
        };
        let spot = layout::Spot {
            monitor: m,
            x: *x,
            y: *y,
        };
        let (px, py) = layout::to_physical(&monitors[m], spot, (size.width, size.height));
        match w.set_position(PhysicalPosition::new(px, py)) {
            Ok(()) => moved += 1,
            Err(e) => warn!("{label}: could not move it: {e}"),
        }
    }
    info!(
        "tidied {moved} widgets down the dock on monitor {}",
        tidied.monitor
    );
    Ok(moved)
}

/// Waits until no widget has been refitted for a second (the self-test, before it tidies), at
/// most `limit`. Whether they settled.
pub fn wait_for_sizes_to_settle(app: &AppHandle, limit: Duration) -> bool {
    let t = Instant::now();
    let mut last = state(app).sizes.clone();
    while t.elapsed() < limit {
        thread::sleep(Duration::from_secs(1));
        let now = state(app).sizes.clone();
        if now == last {
            return true;
        }
        last = now;
    }
    false
}

/// The monitors changed: every widget goes to its place for the setup there is now, or the scene
/// is placed again on the gate monitor (else the primary).
fn relayout(app: &AppHandle) {
    if scene::on(app) {
        info!(
            "monitors changed: {}; placing the scene again",
            describe_monitors()
        );
        scene::apply(app);
        return;
    }
    {
        let mut s = state(app);
        s.defaults.clear();
        let dock = s.placement.dock().clone();
        s.placement = Placement::new(dock);
    }
    info!(
        "monitors changed: {}; placing widgets again",
        describe_monitors()
    );
    for w in widget_windows(app) {
        if is_fitted(app, w.label()) {
            move_to_place(app, &w);
        }
    }
}

/// Shows or hides every widget (the hotkey and the tray).
pub fn toggle_widgets(app: &AppHandle) {
    let hidden = {
        let mut s = state(app);
        s.hidden = !s.hidden;
        s.hidden
    };
    for w in widget_windows(app) {
        // A kept body (#700) shows with the scene's windows below, and only where it has room.
        if !is_fitted(app, w.label()) || scene::is_kept(app, w.label()) {
            continue; // it shows itself once fitted, if widgets are showing by then
        }
        if hidden {
            let _ = w.hide();
        } else {
            win::subclass::show_no_activate(hwnd(&w));
            let _ = w.eval(format!("dispatchEvent(new Event('{SHOWN_EVENT}'))"));
        }
    }
    // The scene window and the scene's hub (scene.rs), never activated.
    for w in scene::windows(app) {
        if hidden {
            // Shown with show_no_activate, so hidden the same way (a slot window, ADR-0032).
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

/// Opens the hub, or brings it forward (the tray, and a second launch). While core is down it
/// opens on the fallback page, and is opened again with its token when core is back (core_ready).
pub fn open_hub(app: &AppHandle) {
    open_hub_focused(app, true);
}

/// open_hub, without taking the focus when `focus` is false (the self-test).
pub fn open_hub_focused(app: &AppHandle, focus: bool) {
    let app = app.clone();
    // Not on the main thread: Tauri can deadlock building a window from there (WebView2).
    thread::spawn(move || {
        // The tray's hub is the plain window: a scene one closes first (ADR-0030).
        if scene::hub_open(&app) {
            scene::leave(&app);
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
        if let Err(e) = open_hub_window(&app, core.as_ref(), focus) {
            error!("could not open the hub: {e}");
        }
    });
}

fn open_hub_window(app: &AppHandle, core: Option<&Core>, focus: bool) -> Result<(), String> {
    let minted = core.map(|c| c.mint("window:hub", &["admin"])).transpose()?;
    let token = core.zip(minted.as_ref().map(|m| m.token.as_str()));
    let w = builder(app, HUB, WebviewUrl::App("hub.html".into()), token)
        .title("Silas Portals")
        .inner_size(1100.0, 760.0)
        .min_inner_size(720.0, 480.0)
        .center()
        .focused(focus)
        .build()
        .map_err(|e| e.to_string())?;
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
                    // A scene that fails twice in a minute falls back to the widgets instead.
                    if label == scene::SCENE && scene::renderer_failed(&app) {
                        return Ok(());
                    }
                    if let Some(webview) = sender {
                        webview.Reload()?;
                    }
                } else if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED {
                    warn!("{label}: the WebView2 browser process exited; reopening");
                    reopen(&app, label);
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

/// Closes a window and opens it again against the same core, as the same kind: a widget as a
/// widget, the scene as the scene with a new `scene` token, a slot window as a slot window with a
/// new token (ADR-0032), the plain hub as the hub. A focus view and a scene hub just close; the
/// owner opens them again from the scene (ADR-0030).
fn reopen(app: &AppHandle, label: &str) {
    // Which window crashed: a slot window opened again meanwhile is not closed for it.
    let crashed = app.get_webview_window(label).map_or(0, |w| hwnd(&w));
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
        if label == HUB && scene::hub_open(&app) {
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
        close_and_wait(&app, app.get_webview_window(&label).into_iter().collect());
        // In scene mode a widget window is the scene's (a kept body raced by the scene's own
        // reopen): never a plain widget here; the apply opens what the scene wants.
        if scene::on(&app) && label.starts_with(WIDGET_PREFIX) {
            scene::apply(&app);
            return;
        }
        let core = state(&app).core.clone();
        let result = match (label.strip_prefix(WIDGET_PREFIX), &core) {
            (Some(plugin), Some(core)) => open_widget(&app, core, plugin, None),
            // A widget comes back with core (core_ready); the hub shows the fallback meanwhile.
            (Some(_), None) => return,
            (None, core) => open_hub_window(&app, core.as_ref(), false),
        };
        if let Err(e) = result {
            error!("could not reopen {label}: {e}");
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_focus_view_is_addressed_to_its_place_and_never_to_a_ring() {
        use scene::FocusPlace::{Pane, Screen, Slot, Stage};
        let all = [Pane, Stage, Screen, Slot(0)].map(|p| focus_address(Some(p)));
        assert_eq!(
            all,
            [
                "?view=focus&place=pane",
                "?view=focus",
                "?view=focus&place=page",
                "?view=focus&place=slot",
            ]
        );
        assert!(all.iter().all(|a| !a.contains("ring")));
        assert_eq!(focus_address(None), "");
    }

    const WORK: Rect = Rect {
        x: 0,
        y: 0,
        width: 1000,
        height: 800,
    };

    fn rect(x: i32, y: i32, width: i32, height: i32) -> Rect {
        Rect {
            x,
            y,
            width,
            height,
        }
    }

    #[test]
    fn a_widget_on_a_right_dock_grows_left_and_down() {
        let before = rect(672, 8, 320, 40);
        let (after, pull) = refit_rect(before, (0, 0), (400, 300), Edge::Right, WORK);
        assert_eq!(after, rect(592, 8, 400, 300));
        assert_eq!(pull, (0, 0));
        // On a left dock the left edge stays.
        let before = rect(8, 8, 320, 40);
        let (after, _) = refit_rect(before, (0, 0), (400, 300), Edge::Left, WORK);
        assert_eq!(after, rect(8, 8, 400, 300));
    }

    #[test]
    fn a_widget_at_the_bottom_is_pulled_up_and_goes_back_down_as_it_shrinks() {
        let home = rect(672, 752, 320, 40);
        let (grown, pull) = refit_rect(home, (0, 0), (320, 340), Edge::Right, WORK);
        assert_eq!(grown, rect(672, 460, 320, 340));
        assert_eq!(pull, (0, -292));
        let (shrunk, pull) = refit_rect(grown, pull, (320, 40), Edge::Right, WORK);
        assert_eq!(shrunk, home);
        assert_eq!(pull, (0, 0));
    }

    #[test]
    fn a_widget_that_fits_stays_where_it_is() {
        let before = rect(500, 200, 320, 200);
        let (after, pull) = refit_rect(before, (0, 0), (320, 200), Edge::Right, WORK);
        assert_eq!(after, before);
        assert_eq!(pull, (0, 0));
    }
    #[test]
    fn a_widget_grown_wider_than_the_room_left_of_it_is_pulled_right() {
        let before = rect(108, 8, 320, 40);
        let (after, pull) = refit_rect(before, (0, 0), (500, 40), Edge::Right, WORK);
        assert_eq!(after, rect(0, 8, 500, 40));
        assert_eq!(pull, (72, 0));
        let (back, _) = refit_rect(after, pull, (320, 40), Edge::Right, WORK);
        assert_eq!(back, before);
    }

    #[test]
    fn a_body_in_the_consoles_pane_says_so_in_its_address() {
        let pane = focus_address(Some(scene::FocusPlace::Pane));
        assert!(pane.ends_with("place=pane"));
        assert_eq!(focus_address(Some(scene::FocusPlace::Stage)), "?view=focus");
        assert_eq!(focus_address(None), "");
    }
}
