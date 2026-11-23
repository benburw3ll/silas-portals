// The prompt (#974, #504): the command bar's own window (label `bar`, bar.html, apps/ui/src/bar),
// docked by the shell at the foot of the console: a row the console's width and 44 px tall
// (layout.rs, the console's `prompt`). It is there whenever the console is: scene.rs opens,
// places, hides, shows and closes it with the scene's windows on every apply, so it moves with
// the console (a display change, another gate monitor). Typing runs a portal's command, `/` lists
// them, and a free line reaches Silas.
// - Its token holds only the `commands` scope: one minted when the scene's windows open it, kept
//   while they are open, revoked when it closes with them or when core goes; core coming back
//   opens it again with a fresh one. Its capability grants no shell command: the page asks only
//   through its title.
// - The title: `Prompt` is the row; `Prompt (<r>+<a>)`, whole numbers of logical px, is a row
//   r tall (a longer draft, 44..=144) with a px of list, reply or chat above it; `Prompt (<h>)`
//   is the row with h - 44 above it. `Prompt (close)` is the row again, and gives the focus
//   back. Anything else is the row.
// - What is above the row never covers the strip, and never the rail while the console is open
//   (#1004, layout.rs `prompt_grown`): closed, it sits over the tiles above the strip; open, in
//   the pane beside the rail. The window is one rectangle from its top to the row's bottom, and
//   its region is the two parts, so the strip between them shows and takes its clicks. The shell
//   tells the page where its two parts are with two CSS variables (the gap between them, and
//   how far the upper one starts from the left); the page still asks only through its title.
// - The focus: only the owner's click in it, its hotkey (shortcuts.rs) or the strip's control
//   (scene.rs, scene_bar) gives it the keyboard; opening it never does, and no page can. It
//   remembers the window that had the foreground before it, however it got the keyboard (#990:
//   for a click, the window the foreground hook heard last, win/subclass.rs before_watched); the
//   hotkey again, or `Prompt (close)`, gives the focus back to that window when it still exists.
//   Losing the focus changes nothing in it: no shrink, no close.
// - On top (on_top, ADR-0049 decision 1 as narrowed by #991): on top of every window only while
//   it has the focus, so a prompt focused from an app that covers the console is seen. Grown
//   without it (a list or a result left open), it is held over the scene's windows, just below
//   the app the owner went to, never over another app; the row without it is at the bottom with
//   the scene's windows. The shell hears its activation from Windows (win/subclass.rs,
//   watch_activation), never from the page.
// - A tool window pinned at the bottom with the scene's windows (win/subclass.rs): out of the
//   taskbar and Alt+Tab, undecorated, not resizable, opaque in the console's colour until its page
//   paints. It is not owned by the scene window as the bodies are: Windows keeps an owned window's
//   topmost flag only while its owner allows it, and the scene window goes back to the bottom on
//   every change, so an owned prompt could never be lifted (the self-test's first run). As the
//   row it overlaps no scene window (the console's region leaves its rect out), so it needs no
//   owner to be seen.
use std::sync::atomic::{AtomicBool, AtomicIsize, AtomicU32, Ordering};
use std::sync::{Mutex, MutexGuard};

use tauri::{
    AppHandle, Manager, PhysicalPosition, PhysicalSize, Webview, WebviewUrl, WebviewWindow,
};

use crate::core_api::Core;
use crate::layout::scene::console::{
    PANEL_W, PROMPT_ABOVE_MAX, PROMPT_H, PROMPT_ROW_MAX, prompt_grown, prompt_region,
};
use crate::layout::scene::{scene_physical, scene_work};
use crate::log::{error, info, warn};
use crate::scene;
use crate::win::{self, Hwnd};
use crate::windows;

pub const BAR: &str = "bar";
/// The row's height, the most a draft may make it, and the most the page may ask for above it,
/// in whole logical px.
const ROW: u32 = PROMPT_H as u32;
const ROW_MOST: u32 = PROMPT_ROW_MAX as u32;
const MOST: u32 = PROMPT_ABOVE_MAX as u32;
/// The titles' shared start (apps/ui/src/bar/main.tsx), and the word that closes.
const GROWN: &str = "Prompt (";
const CLOSE: &str = "close";

/// Opening, placing and closing the window, one at a time. Never taken on the main thread.
static ONE: Mutex<()> = Mutex::new(());
/// What the page asked for last (logical px): the row's height, ROW until a draft grows it, and
/// what is open above the row, 0 until something is.
static ROW_H: AtomicU32 = AtomicU32::new(ROW);
static ABOVE: AtomicU32 = AtomicU32::new(0);
/// The prompt is the active window (its activation, as Windows reported it last).
static FOCUSED: AtomicBool = AtomicBool::new(false);
/// The window that had the foreground when the shell gave the prompt the focus, else 0.
static BEFORE: AtomicIsize = AtomicIsize::new(0);

/// Where the prompt is in the z-order (on_top).
#[derive(Debug, PartialEq, Eq, Clone, Copy)]
enum Place {
    /// On top of every window: it has the keyboard.
    Top,
    /// Above the scene's windows and below the app the owner went to (#991): grown, without the
    /// keyboard, so what it has open stays over the console and never covers another app.
    OverScene,
    /// At the bottom with the scene's windows: the row without the keyboard.
    Bottom,
}

/// Where the prompt goes for its height and whether it has the keyboard (ADR-0049, decision 1,
/// as narrowed by #991): on top of every window only while it has the keyboard.
fn on_top(grown: bool, focused: bool) -> Place {
    match (focused, grown) {
        (true, _) => Place::Top,
        (false, true) => Place::OverScene,
        (false, false) => Place::Bottom,
    }
}

fn grown() -> bool {
    ROW_H.load(Ordering::SeqCst) > ROW || ABOVE.load(Ordering::SeqCst) > 0
}

/// Puts the window where on_top says for `focused` and its height now; held over the scene, just
/// below the foreground window. Main thread.
fn settle(h: Hwnd, focused: bool) {
    let (took, what) = match on_top(grown(), focused) {
        Place::Top => (win::subclass::lift(h, true), "lift it on top"),
        Place::OverScene => (
            win::subclass::hold_over(h, win::focus::foreground()),
            "hold it over the console",
        ),
        Place::Bottom => (win::subclass::lift(h, false), "let it down"),
    };
    if !took {
        warn!("the prompt: could not {what}");
    }
}

/// The prompt became the active window or stopped being it (win/subclass.rs hears it, on the main
/// thread): on top while it has the focus; without it, over the console while it is grown, else
/// at the bottom. Gaining it by the owner's click, which the shell never saw, remembers the
/// window that had the foreground before (#990), so `Prompt (close)` gives the keyboard back to
/// it. Leaving forgets that window, so a click back into it and `Prompt (close)` never send the
/// keyboard somewhere stale. Nothing in the window changes.
fn activated(h: Hwnd, active: bool) {
    FOCUSED.store(active, Ordering::SeqCst);
    if active {
        let had = win::subclass::before_watched();
        if had != 0 && had != h {
            let _ = BEFORE.compare_exchange(0, had, Ordering::SeqCst, Ordering::SeqCst);
        }
    } else {
        BEFORE.store(0, Ordering::SeqCst);
    }
    settle(h, active);
}

fn one() -> MutexGuard<'static, ()> {
    ONE.lock().unwrap_or_else(|e| e.into_inner())
}

/// What the page's title asks of its window.
#[derive(Debug, PartialEq, Eq)]
enum Ask {
    /// The row.
    Row,
    /// A row `row` logical px tall (ROW..=ROW_MOST) with `above` px open over it (at most MOST);
    /// never the row alone.
    Grow { row: u32, above: u32 },
    /// The row, and the focus back to the window that had it.
    Close,
}

/// Reads the page's title: `Prompt (close)`; `Prompt (<r>+<a>)`, a row r tall (clamped to
/// ROW..=ROW_MOST) with a above it (at most MOST); `Prompt (<h>)`, the row with h - ROW above
/// it; and anything else, a bad number (a sign, a point, a space, one too large for a u32)
/// included, the row. A row of ROW with nothing above it is the row.
fn ask(title: &str) -> Ask {
    let Some(inner) = title.strip_prefix(GROWN).and_then(|t| t.strip_suffix(')')) else {
        return Ask::Row;
    };
    if inner == CLOSE {
        return Ask::Close;
    }
    let number = |s: &str| {
        let digits = !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
        s.parse::<u32>().ok().filter(|_| digits)
    };
    let (row, above) = match inner.split_once('+') {
        Some((r, a)) => match (number(r), number(a)) {
            (Some(r), Some(a)) => (r.clamp(ROW, ROW_MOST), a.min(MOST)),
            _ => return Ask::Row,
        },
        None => match number(inner) {
            Some(h) => (ROW, h.saturating_sub(ROW).min(MOST)),
            None => return Ask::Row,
        },
    };
    if row == ROW && above == 0 {
        Ask::Row
    } else {
        Ask::Grow { row, above }
    }
}

/// Brings the prompt in step with the scene (scene.rs, apply, with the scene window open; not on
/// the main thread): opened while the scene wants it (`wanted`) and placed at the console's foot;
/// closed, its token with it, when the scene does not want it.
pub fn reconcile(app: &AppHandle, wanted: bool) {
    let _one = one();
    match (app.get_webview_window(BAR), wanted) {
        (Some(_), false) => close_now(app),
        (Some(w), true) => place(app, &w),
        (None, true) => {
            if let Err(e) = open(app) {
                warn!("the prompt could not open: {e}");
            }
        }
        (None, false) => {}
    }
}

/// Opens the prompt as the row, under a fresh token with only the `commands` scope, never taking
/// the focus, and shows it unless the scene is hidden. A window that could not be built leaves no
/// token behind.
fn open(app: &AppHandle) -> Result<(), String> {
    let core = windows::core(app).ok_or("core is down")?;
    let minted = core.mint("window:bar", &["commands"])?;
    // A new page starts as the row at the bottom, and the shell has given it no focus yet.
    ROW_H.store(ROW, Ordering::SeqCst);
    ABOVE.store(0, Ordering::SeqCst);
    FOCUSED.store(false, Ordering::SeqCst);
    BEFORE.store(0, Ordering::SeqCst);
    let w = match build(app, &core, &minted.token) {
        Ok(w) => w,
        Err(e) => {
            if let Err(r) = core.revoke(&minted.id) {
                warn!("the prompt: could not revoke its unused token: {r}");
            }
            return Err(e);
        }
    };
    windows::revoke_on_close(&w, &core, minted.id);
    let h = windows::hwnd(&w);
    // Pinned at the bottom, and its activation heard: on top while it has the focus (on_top).
    let pinned = windows::on_main(app, move || {
        let pinned = win::subclass::pin_to_desktop(h);
        win::subclass::watch_activation(h, activated);
        pinned
    });
    if pinned != Some(true) {
        warn!("the prompt: could not pin it with the scene's windows");
    }
    windows::reload_on_crash(&w);
    // Alt+F4 never closes it behind the shell's back.
    scene::guard_close(&w);
    place(app, &w);
    if !windows::hidden(app) {
        win::subclass::show_no_activate(h);
    }
    info!("the prompt opened");
    Ok(())
}

fn build(app: &AppHandle, core: &Core, token: &str) -> Result<WebviewWindow, String> {
    let url = WebviewUrl::App("bar.html".into());
    // Opaque, in the console's colour until its page paints (#890): a rectangle with no region
    // takes every click on it, so it is never an invisible window over the desktop.
    windows::builder(app, BAR, url, Some((core, token)))
        .title("Silas Portals: prompt")
        .inner_size(PANEL_W, PROMPT_H)
        .decorations(false)
        .transparent(false)
        .background_color(scene::CONSOLE_SURFACE)
        .shadow(false)
        .resizable(false)
        .skip_taskbar(true)
        .focused(false)
        .visible(false)
        .on_document_title_changed(|w, title| asked(&w, &title))
        .build()
        .map_err(|e| e.to_string())
}

/// Puts the window where the page asked (ROW_H, ABOVE) and the console allows (#1004,
/// `prompt_grown`): the prompt's row, or one rectangle from the top of what is open above it to
/// the row's bottom edge, with a region of the two parts so the strip between them stays the
/// console's. A shrink is sized before it moves and a growth moved before it is sized, so its
/// bottom edge never passes the row's; sized again after the move, which may have brought it to a
/// monitor of another scale. The region follows on the main thread, and the page is told where
/// its two parts are. Any thread; scene.rs calls it again whenever the console opens or closes.
fn place(app: &AppHandle, w: &WebviewWindow) {
    let Some((m, console)) = scene::prompt_place(app) else {
        return;
    };
    let row_h = f64::from(ROW_H.load(Ordering::SeqCst));
    let above = f64::from(ABOVE.load(Ordering::SeqCst));
    let g = prompt_grown(&scene_work(&m), &console, row_h, above);
    let r = scene_physical(&m, &g.window);
    let size = PhysicalSize::new(r.width.max(1) as u32, r.height.max(1) as u32);
    let shrinks = w.outer_size().is_ok_and(|s| s.height > size.height);
    let shapes = prompt_region(&m, &g);
    let h = windows::hwnd(w);
    let shape = move || {
        let set = match &shapes {
            Some(shapes) => win::region::set(h, shapes),
            None => win::region::clear(h),
        };
        if !set {
            warn!("the prompt: could not set its window region");
        }
    };
    if shrinks {
        // The new shape before the smaller size, so no pixel of the old one is left behind.
        let _ = w.set_size(size);
    }
    let _ = w.set_position(PhysicalPosition::new(r.x, r.y));
    let _ = w.set_size(size);
    let _ = app.run_on_main_thread(shape);
    // Numbers only, in CSS px: where the page leaves the strip its room, and where its upper
    // part starts. The page lays itself out from them (Bar.module.css).
    let _ = w.eval(format!(
        "document.documentElement.style.setProperty('--prompt-hole','{}px');\
         document.documentElement.style.setProperty('--prompt-left','{}px')",
        g.hole().round(),
        g.left().round(),
    ));
}

/// The page's title changed (its event, on the main thread): the row, grown, or the row with the
/// focus given back. The work runs on the main thread just after the page's event.
fn asked(w: &WebviewWindow, title: &str) {
    let ask = ask(title);
    let (row, above) = match ask {
        Ask::Grow { row, above } => (row, above),
        Ask::Row | Ask::Close => (ROW, 0),
    };
    let (app, w) = (w.app_handle().clone(), w.clone());
    let a = app.clone();
    let _ = app.run_on_main_thread(move || {
        let h = windows::hwnd(&w);
        let focused = FOCUSED.load(Ordering::SeqCst);
        let changed = ROW_H.swap(row, Ordering::SeqCst) != row;
        if (ABOVE.swap(above, Ordering::SeqCst) != above) || changed {
            // On top before it grows over the tiles or the pane; as the row, down again once it
            // is placed, unless it has the focus (on_top).
            if row > ROW || above > 0 {
                settle(h, focused);
                place(&a, &w);
            } else {
                place(&a, &w);
                settle(h, focused);
            }
        }
        if ask == Ask::Close && win::focus::foreground() == h {
            give_back(&w);
        }
    });
}

/// The prompt's hotkey (shortcuts.rs): gives the prompt the keyboard, showing the scene's windows
/// first when they are hidden; pressed while the prompt has it, gives it back to the window that
/// had it. With no prompt (the scene is not open) it does nothing. Any thread.
pub fn hotkey(app: &AppHandle) {
    let Some(w) = app.get_webview_window(BAR) else {
        info!("the prompt's keys: there is no prompt while the scene is not open");
        return;
    };
    if windows::hidden(app) {
        windows::toggle_widgets(app);
    }
    let _ = app.run_on_main_thread(move || {
        if win::focus::foreground() == windows::hwnd(&w) {
            give_back(&w);
        } else {
            take(&w);
        }
    });
}

/// The strip's prompt control (scene.rs, show_bar, which has checked that the owner just clicked
/// the scene): gives the prompt the keyboard, never back. Any thread.
pub fn focus(app: &AppHandle) -> Result<(), String> {
    let w = app
        .get_webview_window(BAR)
        .ok_or("there is no prompt while the scene is not open")?;
    let _ = app.run_on_main_thread(move || {
        if win::focus::foreground() != windows::hwnd(&w) {
            take(&w);
        }
    });
    Ok(())
}

/// Gives the prompt the keyboard, its window and then its page, remembering the window that had
/// the foreground, and puts it on top at once, so a prompt under another app shows as it takes
/// the keys (its activation, heard after, says the same). Main thread.
fn take(w: &WebviewWindow) {
    let h = windows::hwnd(w);
    let had = win::focus::foreground();
    if had != h {
        BEFORE.store(had, Ordering::SeqCst);
    }
    // Tao's own way past the foreground lock when Windows refuses this one.
    if !win::focus::force_foreground(h) && w.set_focus().is_err() {
        warn!("the prompt could not take the focus");
    }
    let page: &Webview = w.as_ref();
    if let Err(e) = page.set_focus() {
        warn!("the prompt: its page could not take the keyboard: {e}");
    }
    if win::focus::foreground() == h {
        FOCUSED.store(true, Ordering::SeqCst);
        settle(h, true);
    }
    info!("the prompt has the keyboard");
}

/// Gives the keyboard back to the window that had it before the shell gave it to the prompt, when
/// the shell knows one and it still exists; otherwise the prompt keeps it. Main thread.
fn give_back(w: &WebviewWindow) {
    let had = BEFORE.swap(0, Ordering::SeqCst);
    if had == windows::hwnd(w) || !win::focus::exists(had) {
        info!("the prompt keeps the keyboard: no window to give it back to");
        return;
    }
    if win::focus::force_foreground(had) {
        info!("the prompt gave the keyboard back");
    } else {
        warn!("the prompt could not give the keyboard back");
    }
}

/// Closes the prompt, its token with it: the scene's windows closing, a fall back, core going
/// (scene.rs). One that does not close loses its token all the same (#855). Not on the main
/// thread.
pub fn close(app: &AppHandle) {
    let _one = one();
    close_now(app);
}

fn close_now(app: &AppHandle) {
    let Some(w) = app.get_webview_window(BAR) else {
        return;
    };
    let revoked = windows::close_revoking(app, &[BAR.to_string()], || {
        windows::close_and_wait(app, vec![w]);
    });
    BEFORE.store(0, Ordering::SeqCst);
    if app.get_webview_window(BAR).is_some() {
        error!(
            "the prompt did not close ({})",
            windows::revoked_words(&revoked)
        );
    } else {
        info!("the prompt closed");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_row_a_growth_or_a_close_from_the_pages_title_and_anything_else_as_the_row() {
        assert_eq!(ask("Prompt"), Ask::Row);
        let grow = |row, above| Ask::Grow { row, above };
        // One number is the row with the rest above it.
        assert_eq!(ask("Prompt (312)"), grow(44, 268));
        assert_eq!(ask("Prompt (close)"), Ask::Close);
        assert_eq!(ask("Prompt (45)"), grow(44, 1));
        assert_eq!(ask("Prompt (44)"), Ask::Row);
        assert_eq!(ask("Prompt (10)"), Ask::Row);
        assert_eq!(ask("Prompt (0)"), Ask::Row);
        assert_eq!(ask("Prompt (0312)"), grow(44, 268));
        // Two numbers: the row's own height (a draft's, 44..=144), and what is open above it,
        // each clamped; the row alone with nothing above is the row.
        assert_eq!(ask("Prompt (44+200)"), grow(44, 200));
        assert_eq!(ask("Prompt (84+0)"), grow(84, 0));
        assert_eq!(ask("Prompt (84+200)"), grow(84, 200));
        assert_eq!(ask("Prompt (10+200)"), grow(44, 200));
        assert_eq!(ask("Prompt (500+200)"), grow(144, 200));
        assert_eq!(ask("Prompt (44+0)"), Ask::Row);
        assert_eq!(ask("Prompt (10+0)"), Ask::Row);
        // What the console and the work area allow is layout.rs's to say; the page may ask for
        // 2000 at most.
        assert_eq!(ask("Prompt (44+9999999)"), grow(44, 2000));
        assert_eq!(ask("Prompt (9999999)"), grow(44, 2000));
        // Bad numbers, other words and other titles: the row.
        for title in [
            "",
            "prompt (312)",
            "Prompt (Close)",
            "Prompt ()",
            "Prompt (-5)",
            "Prompt (+312)",
            "Prompt (31.5)",
            "Prompt ( 312)",
            "Prompt (312 )",
            "Prompt (0x1f)",
            "Prompt (312",
            "Prompt (312) ",
            "Prompt (99999999999999999999)",
            "Prompt (312)(close)",
            "Prompt (44+)",
            "Prompt (+200)",
            "Prompt (44+200+1)",
            "Prompt (44 + 200)",
            "Prompt (44+-200)",
            "Prompt (4.4+200)",
            "Prompt (99999999999999999999+1)",
            "Command bar (open)",
            "Command bar (close)",
        ] {
            assert_eq!(ask(title), Ask::Row, "{title:?}");
        }
    }

    #[test]
    fn the_prompt_is_on_top_only_with_the_focus_and_over_the_console_while_grown() {
        // Focused from the hotkey, the strip or a click: on top, row or grown.
        assert_eq!(on_top(false, true), Place::Top);
        assert_eq!(on_top(true, true), Place::Top);
        // Grown and left (a result is open): over the console, under the app the owner went to.
        assert_eq!(on_top(true, false), Place::OverScene);
        // The row with the focus elsewhere: at the bottom with the scene's windows.
        assert_eq!(on_top(false, false), Place::Bottom);
    }

    #[test]
    fn the_prompts_capability_grants_the_page_no_shell_command() {
        let cap: serde_json::Value =
            serde_json::from_str(include_str!("../capabilities/bar.json")).unwrap();
        assert_eq!(cap["windows"], serde_json::json!([BAR]));
        assert_eq!(cap["permissions"], serde_json::json!([]));
    }
}
