// The windows (ADR-0001, ADR-0010): one widget window per plugin with a widget, and the hub.
// - Each window gets a token of its own from core, scoped to what it shows, in an init script
//   (window.__WB__), never in a URL or the HTML. The tokens live in core's memory only.
// - Widget windows are transparent tool windows pinned below everything (win/subclass.rs),
//   shown without taking the focus, and sized to their widget: the page measures itself and
//   asks with widget_fit (apps/ui/src/shell.ts).
// - When core restarts, its tokens are gone and its port may change, so every window is
//   reopened. Widgets keep their places.
//
// Never hold the state lock while calling into Tauri: Tauri calls from other threads wait for the
// main thread, which may itself be waiting for the lock (in widget_fit).
use std::collections::{HashMap, HashSet};
use std::sync::mpsc;
use std::sync::{Mutex, MutexGuard};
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

use crate::config::Config;
use crate::core_api::Core;
use crate::log::{error, info, warn};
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
/// A widget that hasn't asked to be fitted by then is shown at the size it has.
const SHOW_ANYWAY_AFTER: Duration = Duration::from_secs(5);
/// Bounds for a widget window's sides, in logical pixels.
const MIN_SIDE: f64 = 40.0;
const MAX_SIDE: f64 = 2000.0;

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
    /// Where each widget sits. Kept across core restarts, so widgets don't move.
    positions: HashMap<String, PhysicalPosition<i32>>,
    placement: Placement,
    /// All widgets hidden (the hotkey or the tray).
    hidden: bool,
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
    let hub_was_open = app.get_webview_window(HUB).is_some();
    close_and_wait(app, app.webview_windows().into_values().collect());
    {
        let mut s = state(app);
        s.core = Some(core.clone());
        s.fitted.clear();
    }
    let result = core.plugins();
    {
        // Counted before the windows open, so a waiter knows how many this core gets.
        let mut s = state(app);
        s.generation += 1;
        s.expected = result
            .as_ref()
            .map_or(0, |ps| ps.iter().filter(|p| p.widget).count());
    }
    match result {
        Ok(plugins) => {
            for plugin in plugins.iter().filter(|p| p.widget) {
                if let Err(e) = open_widget(app, &core, &plugin.id) {
                    error!("could not open the {} widget: {e}", plugin.id);
                }
            }
        }
        Err(e) => error!("could not list core's plugins: {e}"),
    }
    if hub_was_open && let Err(e) = open_hub_window(app, &core, false) {
        error!("could not reopen the hub: {e}");
    }
}

/// Closes windows and waits until they're gone: destroy() returns first, and a window's label
/// stays taken until then, so a new window with it would fail. Not on the main thread.
fn close_and_wait(app: &AppHandle, windows: Vec<WebviewWindow>) {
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

/// Core is down. The windows stay up, showing what they last had, until it's back.
pub fn core_gone(app: &AppHandle) {
    state(app).core = None;
}

/// A window with the settings every window shares: its token, the WebView2 profile in the data
/// home, and the browser switches (which must be the same for every window).
fn builder<'a>(
    app: &'a AppHandle,
    label: &str,
    url: WebviewUrl,
    core: &Core,
    token: &str,
) -> WebviewWindowBuilder<'a, tauri::Wry, AppHandle> {
    let config = app.state::<Config>();
    let boot = json!({ "coreUrl": core.url(), "token": token, "apiVersion": core.api_version });
    let args = if config.shared_renderer {
        format!("{BROWSER_ARGS} {SHARED_RENDERER_ARG}")
    } else {
        BROWSER_ARGS.to_string()
    };
    WebviewWindowBuilder::new(app, label, url)
        .initialization_script(format!("window.__WB__ = Object.freeze({boot});"))
        .data_directory(config.webview_dir())
        .additional_browser_args(&args)
}

/// When the window closes, its token goes too.
fn revoke_on_close(w: &WebviewWindow, core: &Core, token_id: String) {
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

fn open_widget(app: &AppHandle, core: &Core, plugin: &str) -> Result<(), String> {
    let label = format!("{WIDGET_PREFIX}{plugin}");
    let minted = core.mint(&format!("window:{plugin}"), &[&format!("plugin:{plugin}")])?;
    let url = WebviewUrl::App(format!("widget.html#/{plugin}").into());
    let w = builder(app, &label, url, core, &minted.token)
        .title(format!("WidgetButler: {plugin}"))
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
        .map_err(|e| e.to_string())?;
    revoke_on_close(&w, core, minted.id);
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
    Ok(())
}

/// The page asks for its window to be its size (apps/ui/src/shell.ts). Only widget windows may
/// (capabilities/widget.json), and only for their own window.
#[tauri::command]
pub fn widget_fit(
    app: AppHandle,
    window: WebviewWindow,
    width: f64,
    height: f64,
) -> Result<(), String> {
    if !window.label().starts_with(WIDGET_PREFIX) {
        return Err("only widget windows can be fitted".into());
    }
    if !width.is_finite() || !height.is_finite() {
        return Err("the size must be a number of pixels".into());
    }
    let size = LogicalSize::new(
        width.clamp(MIN_SIDE, MAX_SIDE),
        height.clamp(MIN_SIDE, MAX_SIDE),
    );
    window.set_size(size).map_err(|e| e.to_string())?;
    if !is_fitted(&app, window.label()) {
        place(&app, &window);
    }
    Ok(())
}

/// Puts a widget where it was, or in the next free spot, and shows it unless widgets are hidden.
fn place(app: &AppHandle, w: &WebviewWindow) {
    let label = w.label().to_string();
    let size = w.outer_size().unwrap_or(PhysicalSize::new(320, 200));
    let monitor = w.primary_monitor().ok().flatten();
    let (position, hidden) = {
        let mut s = state(app);
        s.fitted.insert(label.clone());
        let position = match (s.positions.get(&label), &monitor) {
            (Some(p), _) => Some(*p),
            (None, Some(m)) => {
                let a = m.work_area();
                let area = Rect {
                    x: a.position.x,
                    y: a.position.y,
                    width: a.size.width as i32,
                    height: a.size.height as i32,
                };
                let p = s.placement.next(area, m.scale_factor(), size);
                s.positions.insert(label.clone(), p);
                Some(p)
            }
            (None, None) => None,
        };
        (position, s.hidden)
    };
    if let Some(p) = position
        && let Err(e) = w.set_position(p)
    {
        warn!("{label}: could not move it: {e}");
    }
    if !hidden {
        win::subclass::show_no_activate(hwnd(w));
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
        if !is_fitted(app, w.label()) {
            continue; // it shows itself once fitted, if widgets are showing by then
        }
        if hidden {
            let _ = w.hide();
        } else {
            win::subclass::show_no_activate(hwnd(&w));
            let _ = w.eval(format!("dispatchEvent(new Event('{SHOWN_EVENT}'))"));
        }
    }
    info!("widgets {}", if hidden { "hidden" } else { "shown" });
}

/// Opens the hub, or brings it forward (the tray, and a second launch).
pub fn open_hub(app: &AppHandle) {
    let app = app.clone();
    // Not on the main thread: Tauri can deadlock building a window from there (WebView2).
    thread::spawn(move || {
        if let Some(w) = app.get_webview_window(HUB) {
            bring_forward(&app, &w);
            return;
        }
        let core = state(&app).core.clone();
        match core {
            Some(core) => {
                if let Err(e) = open_hub_window(&app, &core, true) {
                    error!("could not open the hub: {e}");
                }
            }
            None => warn!("the hub can't open while core is down"),
        }
    });
}

fn open_hub_window(app: &AppHandle, core: &Core, focus: bool) -> Result<(), String> {
    let minted = core.mint("window:hub", &["admin"])?;
    let w = builder(
        app,
        HUB,
        WebviewUrl::App("hub.html".into()),
        core,
        &minted.token,
    )
    .title("WidgetButler")
    .inner_size(1100.0, 760.0)
    .min_inner_size(720.0, 480.0)
    .center()
    .focused(focus)
    .build()
    .map_err(|e| e.to_string())?;
    revoke_on_close(&w, core, minted.id);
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
fn reload_on_crash(w: &WebviewWindow) {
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

/// Closes a window and opens it again against the same core.
fn reopen(app: &AppHandle, label: &str) {
    let (app, label) = (app.clone(), label.to_string());
    thread::spawn(move || {
        close_and_wait(&app, app.get_webview_window(&label).into_iter().collect());
        let Some(core) = state(&app).core.clone() else {
            return;
        };
        let result = match label.strip_prefix(WIDGET_PREFIX) {
            Some(plugin) => open_widget(&app, &core, plugin),
            None => open_hub_window(&app, &core, false),
        };
        if let Err(e) = result {
            error!("could not reopen {label}: {e}");
        }
    });
}

/// An area of the screen, in physical pixels.
#[derive(Clone, Copy)]
struct Rect {
    x: i32,
    y: i32,
    width: i32,
    height: i32,
}

/// Where new widgets go until layouts are saved (M2.5): down the right edge of the primary
/// monitor's work area, then in a new column to the left. Widget frames carry their own shadow
/// room, so they sit edge to edge.
#[derive(Default)]
struct Placement {
    /// The right edge of the current column, and how wide it is so far.
    column: Option<(i32, i32)>,
    /// Where the next widget's top goes.
    next_y: i32,
}

/// Space between the work area's edge and the widgets, in logical pixels.
const EDGE: f64 = 8.0;

impl Placement {
    fn next(&mut self, area: Rect, scale: f64, size: PhysicalSize<u32>) -> PhysicalPosition<i32> {
        let edge = (EDGE * scale).round() as i32;
        let (w, h) = (size.width as i32, size.height as i32);
        let top = area.y + edge;
        let (mut right, mut width) = self.column.unwrap_or((area.x + area.width - edge, 0));
        if self.column.is_none() {
            self.next_y = top;
        }
        if self.next_y > top && self.next_y + h > area.y + area.height - edge {
            right -= width;
            width = 0;
            self.next_y = top;
        }
        let position = PhysicalPosition::new(right - w, self.next_y);
        self.column = Some((right, width.max(w)));
        self.next_y += h;
        position
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const AREA: Rect = Rect {
        x: 0,
        y: 0,
        width: 1000,
        height: 500,
    };

    #[test]
    fn widgets_go_down_the_right_edge_then_into_a_new_column() {
        let mut p = Placement::default();
        let at = |p: &mut Placement, w, h| {
            let pos = p.next(AREA, 1.0, PhysicalSize::new(w, h));
            (pos.x, pos.y)
        };
        assert_eq!(at(&mut p, 300, 200), (692, 8));
        assert_eq!(at(&mut p, 250, 200), (742, 208));
        // 408 + 200 runs past the bottom edge (492): a new column left of the widest one.
        assert_eq!(at(&mut p, 300, 200), (392, 8));
    }

    #[test]
    fn the_edge_scales_with_the_monitor() {
        let mut p = Placement::default();
        let pos = p.next(
            Rect {
                x: -1920,
                y: 40,
                ..AREA
            },
            1.5,
            PhysicalSize::new(450, 300),
        );
        assert_eq!((pos.x, pos.y), (-1920 + 1000 - 12 - 450, 52));
    }

    #[test]
    fn a_widget_taller_than_the_screen_still_gets_a_column_of_its_own() {
        let mut p = Placement::default();
        let first = p.next(AREA, 1.0, PhysicalSize::new(100, 900));
        assert_eq!((first.x, first.y), (892, 8));
        let second = p.next(AREA, 1.0, PhysicalSize::new(100, 900));
        assert_eq!((second.x, second.y), (792, 8));
    }
}
