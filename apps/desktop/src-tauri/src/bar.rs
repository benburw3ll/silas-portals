// The command bar (#504): a small window on its own hotkey (shortcuts.rs) that runs the portals'
// commands by typing (apps/ui/src/bar). It holds a token with only the `commands` scope, minted
// for each open and revoked when the window closes, and its capability grants no shell command:
// the page asks for room or to close through its title alone. Undecorated, on top while open,
// focused, out of the taskbar and Alt+Tab, centred on the monitor under the pointer. The hotkey
// again, Escape (the page's title) or losing the focus closes it.
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::{Duration, Instant};

use tauri::{
    AppHandle, LogicalSize, Manager, PhysicalPosition, PhysicalSize, Webview, WebviewUrl,
    WebviewWindow, WindowEvent,
};

use crate::core_api::Core;
use crate::log::{error, info, warn};
use crate::win;
use crate::windows;

pub const BAR: &str = "bar";
/// Its size in logical pixels: the field alone, and with a list or a reply.
const WIDTH: f64 = 640.0;
const SMALL: f64 = 72.0;
const OPEN: f64 = 480.0;
/// The page's titles (apps/ui/src/bar/main.tsx); any other reads as the field alone.
const TITLE_OPEN: &str = "Command bar (open)";
const TITLE_CLOSE: &str = "Command bar (close)";

/// An open on its way: a second press meanwhile does nothing.
static OPENING: AtomicBool = AtomicBool::new(false);

/// What the page's title asks of its window.
#[derive(Debug, PartialEq)]
enum Ask {
    Small,
    Open,
    Close,
}

fn ask(title: &str) -> Ask {
    match title {
        TITLE_OPEN => Ask::Open,
        TITLE_CLOSE => Ask::Close,
        _ => Ask::Small,
    }
}

/// The hotkey: opens the bar, or closes it when it is open.
pub fn toggle(app: &AppHandle) {
    // An open on its way finishes first, so its window always gets its token's revoke.
    if OPENING.load(Ordering::SeqCst) {
        return;
    }
    if let Some(w) = app.get_webview_window(BAR) {
        info!("the command bar's keys again: closing it");
        let _ = w.destroy();
        return;
    }
    start_open(app);
}

/// The console's command bar control (scene.rs, scene_bar, #695): opens the bar as the hotkey
/// does, but never closes it. Open already, or opening: nothing.
pub fn show(app: &AppHandle) {
    if OPENING.load(Ordering::SeqCst) || app.get_webview_window(BAR).is_some() {
        return;
    }
    start_open(app);
}

/// Opens the bar off the caller's thread, unless an open is on its way already or the bar is
/// open by the time this one claims the open.
fn start_open(app: &AppHandle) {
    if OPENING.swap(true, Ordering::SeqCst) {
        return;
    }
    if app.get_webview_window(BAR).is_some() {
        OPENING.store(false, Ordering::SeqCst);
        return;
    }
    let app = app.clone();
    // Off the hotkey's thread: minting asks core, and building waits for the main thread.
    thread::spawn(move || {
        if let Err(e) = open(&app) {
            error!("could not open the command bar: {e}");
        }
        OPENING.store(false, Ordering::SeqCst);
    });
}

fn open(app: &AppHandle) -> Result<(), String> {
    let Some(core) = windows::core(app) else {
        warn!("the command bar waits for core");
        return Ok(());
    };
    let minted = core.mint("window:bar", &["commands"])?;
    // A window that isn't built takes its token with it.
    let w = build(app, &core, &minted.token).inspect_err(|_| {
        let _ = core.revoke(&minted.id);
    })?;
    windows::revoke_on_close(&w, &core, minted.id.clone());
    // Closed (it lost the focus) before the revoke above was attached: revoke it here.
    if app.get_webview_window(BAR).is_none() {
        let _ = core.revoke(&minted.id);
        return Ok(());
    }
    if let Some(at) = place(app) {
        let _ = w.set_position(at);
    }
    let _ = w.show();
    // After show, which rewrites the extended style from tao's own flags.
    let h = windows::hwnd(&w);
    if windows::on_main(app, move || win::tool_window(h)) != Some(true) {
        warn!("bar: could not keep it out of Alt+Tab");
    }
    let _ = w.set_focus();
    info!("the command bar opened");
    Ok(())
}

fn build(app: &AppHandle, core: &Core, token: &str) -> Result<WebviewWindow, String> {
    let url = WebviewUrl::App("bar.html".into());
    let w = windows::builder(app, BAR, url, Some((core, token)))
        .title("Command bar")
        .inner_size(WIDTH, SMALL)
        .decorations(false)
        .resizable(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .focused(true)
        .visible(false)
        .on_document_title_changed(|w, title| asked(&w, &title))
        .build()
        .map_err(|e| e.to_string())?;
    close_on_blur(app, &w);
    Ok(w)
}

/// The page's title changed: grow, shrink or close.
fn asked(w: &WebviewWindow, title: &str) {
    match ask(title) {
        Ask::Open => {
            let _ = w.set_size(LogicalSize::new(WIDTH, OPEN));
        }
        Ask::Small => {
            let _ = w.set_size(LogicalSize::new(WIDTH, SMALL));
        }
        Ask::Close => {
            // Not inside the page's own event: destroying waits for the main thread.
            let w = w.clone();
            thread::spawn(move || {
                let _ = w.destroy();
            });
        }
    }
}

/// How long after it is built a blur may still be the bar's own opening: the console's click that
/// opened it finishing in the scene, or its page's first load moving the focus about.
const SETTLING: Duration = Duration::from_millis(1500);
/// How long a blur waits before asking Windows which window has the foreground.
const BLUR_CHECK: Duration = Duration::from_millis(120);

/// What a blur does to the open bar.
#[derive(Debug, PartialEq)]
enum Blur {
    /// Still the foreground window: the focus only moved inside it. It goes back to the page.
    Keep,
    /// Another window took the foreground while the bar was opening: the bar takes it back once.
    TakeBack,
    /// The owner went elsewhere: it closes.
    Close,
}

fn blur(still_foreground: bool, since_built: Duration) -> Blur {
    if still_foreground {
        Blur::Keep
    } else if since_built < SETTLING {
        Blur::TakeBack
    } else {
        Blur::Close
    }
}

/// Losing the focus closes it, once it has had it (a window may hear "unfocused" as it opens).
/// The blur is checked against Windows first: WebView2 reports one while the page is still
/// loading, and the console's click can take the foreground back to the scene just after the bar
/// showed. Before that check, a click on the strip's control opened a bar that closed again at
/// once (the owner's finding, 2026-11-20).
fn close_on_blur(app: &AppHandle, w: &WebviewWindow) {
    let had = Arc::new(AtomicBool::new(false));
    let built = Instant::now();
    let app = app.clone();
    w.on_window_event(move |e| match e {
        WindowEvent::Focused(true) => had.store(true, Ordering::SeqCst),
        WindowEvent::Focused(false) if had.load(Ordering::SeqCst) => {
            let app = app.clone();
            thread::spawn(move || blurred(&app, built));
        }
        _ => {}
    });
}

/// After a blur: keeps the bar, takes the foreground back for it, or closes it (`blur`).
fn blurred(app: &AppHandle, built: Instant) {
    thread::sleep(BLUR_CHECK);
    let Some(w) = app.get_webview_window(BAR) else {
        return;
    };
    let h = windows::hwnd(&w);
    let page = |w: &WebviewWindow| {
        let page: &Webview = w.as_ref();
        let _ = page.set_focus();
    };
    match blur(win::focus::foreground() == h, built.elapsed()) {
        // The page gets the focus back, so the next blur is heard and the field takes the keys.
        Blur::Keep => page(&w),
        Blur::TakeBack => {
            if windows::on_main(app, move || win::focus::force_foreground(h)) == Some(true) {
                info!("the command bar took the focus back as it opened");
                page(&w);
            } else {
                // Not in front and not focused: it would sit over everything, so it closes.
                let _ = w.destroy();
            }
        }
        Blur::Close => {
            let _ = w.destroy();
        }
    }
}

/// The top-left that centres the open bar on the monitor under the pointer.
fn place(app: &AppHandle) -> Option<PhysicalPosition<i32>> {
    let p = app.cursor_position().ok()?;
    let m = app.monitor_from_point(p.x, p.y).ok().flatten()?;
    Some(centred(*m.position(), *m.size(), m.scale_factor()))
}

fn centred(
    at: PhysicalPosition<i32>,
    size: PhysicalSize<u32>,
    scale: f64,
) -> PhysicalPosition<i32> {
    let (w, h) = ((WIDTH * scale).round(), (OPEN * scale).round());
    let x = f64::from(at.x) + (f64::from(size.width) - w) / 2.0;
    let y = f64::from(at.y) + (f64::from(size.height) - h) / 2.0;
    PhysicalPosition::new(x.round() as i32, y.round() as i32)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_what_the_page_asks_through_its_title() {
        assert_eq!(ask("Command bar"), Ask::Small);
        assert_eq!(ask("Command bar (open)"), Ask::Open);
        assert_eq!(ask("Command bar (close)"), Ask::Close);
        assert_eq!(ask("anything else"), Ask::Small);
    }

    #[test]
    fn a_blur_closes_the_bar_only_once_another_window_has_the_foreground_after_it_settled() {
        let early = Duration::from_millis(200);
        let late = SETTLING + Duration::from_millis(1);
        // The focus moved inside the bar (its page loading): it stays, early or late.
        assert_eq!(blur(true, early), Blur::Keep);
        assert_eq!(blur(true, late), Blur::Keep);
        // The scene took the foreground back just after the console's click opened it.
        assert_eq!(blur(false, early), Blur::TakeBack);
        // The owner went elsewhere.
        assert_eq!(blur(false, late), Blur::Close);
    }

    #[test]
    fn centres_the_open_bar_on_a_monitor() {
        let at = centred(
            PhysicalPosition::new(1920, 0),
            PhysicalSize::new(2560, 1440),
            1.5,
        );
        assert_eq!(at, PhysicalPosition::new(1920 + 800, 360));
    }
}
