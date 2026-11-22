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
// - The title: `Prompt` is the row; `Prompt (<h>)`, h a whole number of logical px, grows it to h
//   (44..=676, the open console's height) upward from the row's bottom edge at the row's width,
//   over the strip, the tiles and the body;
//   `Prompt (close)` is the row again, and gives the focus back. Anything else is the row.
// - The focus: only the owner's click in it, its hotkey (shortcuts.rs) or the strip's control
//   (scene.rs, scene_bar) gives it the keyboard; opening it never does, and no page can. Before
//   the shell gives it the focus it remembers the window that had it; the hotkey again, or
//   `Prompt (close)`, gives the focus back to that window when it still exists. Losing the focus
//   changes nothing in it: no shrink, no close.
// - On top (on_top): on top of every window while it is grown (a list or a result is open, even
//   after the owner went elsewhere) or while it has the focus, so a prompt focused from an app
//   that covers the console is seen; otherwise at the bottom with the scene's windows. The shell
//   hears its activation from Windows (win/subclass.rs, watch_activation), never from the page.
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
use crate::layout::scene::console::{PANEL_W, PROMPT_H, PROMPT_MAX_H, prompt_at};
use crate::layout::scene::{scene_physical, scene_work};
use crate::log::{error, info, warn};
use crate::scene;
use crate::win::{self, Hwnd};
use crate::windows;

pub const BAR: &str = "bar";
/// The row's height and the most the page may grow it to, in whole logical px.
const ROW: u32 = PROMPT_H as u32;
const MOST: u32 = PROMPT_MAX_H as u32;
/// The titles' shared start (apps/ui/src/bar/main.tsx), and the word that closes.
const GROWN: &str = "Prompt (";
const CLOSE: &str = "close";

/// Opening, placing and closing the window, one at a time. Never taken on the main thread.
static ONE: Mutex<()> = Mutex::new(());
/// The height the page asked for last (logical px): ROW until it grows.
static HEIGHT: AtomicU32 = AtomicU32::new(ROW);
/// The prompt is the active window (its activation, as Windows reported it last).
static FOCUSED: AtomicBool = AtomicBool::new(false);
/// The window that had the foreground when the shell gave the prompt the focus, else 0.
static BEFORE: AtomicIsize = AtomicIsize::new(0);

/// Whether the prompt is on top of every window: while it is grown or has the focus. A grown
/// prompt that loses the focus stays on top (its result is still open); the row without the focus
/// is at the bottom with the scene's windows.
fn on_top(grown: bool, focused: bool) -> bool {
    grown || focused
}

fn grown() -> bool {
    HEIGHT.load(Ordering::SeqCst) > ROW
}

/// Puts the window on top or at the bottom as on_top says for `focused` and its height now. Main
/// thread.
fn settle(h: Hwnd, focused: bool) {
    let top = on_top(grown(), focused);
    if !win::subclass::lift(h, top) {
        warn!(
            "the prompt: could not {}",
            if top { "lift it on top" } else { "let it down" }
        );
    }
}

/// The prompt became the active window or stopped being it (win/subclass.rs hears it, on the main
/// thread): on top while it has the focus, and down again with it unless it is grown. Leaving
/// also forgets the window the shell gave it the focus from, so a click back into it and
/// `Prompt (close)` never send the keyboard somewhere stale. Nothing in the window changes.
fn activated(h: Hwnd, active: bool) {
    FOCUSED.store(active, Ordering::SeqCst);
    if !active {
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
    /// Grown upward to this many logical px, more than the row and at most MOST.
    Grow(u32),
    /// The row, and the focus back to the window that had it.
    Close,
}

/// Reads the page's title: `Prompt (close)`, `Prompt (<digits>)` clamped to ROW..=MOST (the
/// row's height is the row), and anything else, a bad number (a sign, a point, a space, one too
/// large for a u32) included, the row.
fn ask(title: &str) -> Ask {
    let Some(inner) = title.strip_prefix(GROWN).and_then(|t| t.strip_suffix(')')) else {
        return Ask::Row;
    };
    if inner == CLOSE {
        return Ask::Close;
    }
    let digits = !inner.is_empty() && inner.bytes().all(|b| b.is_ascii_digit());
    match inner.parse::<u32>() {
        Ok(h) if digits && h.clamp(ROW, MOST) > ROW => Ask::Grow(h.clamp(ROW, MOST)),
        _ => Ask::Row,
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
    HEIGHT.store(ROW, Ordering::SeqCst);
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

/// Puts the window where the page asked (HEIGHT): the prompt's row, or grown upward from its
/// bottom edge. A shrink is sized before it moves and a growth moved before it is sized, so its
/// bottom edge never passes the row's; sized again after the move, which may have brought it to a
/// monitor of another scale. Any thread.
fn place(app: &AppHandle, w: &WebviewWindow) {
    let Some((m, row)) = scene::prompt_place(app) else {
        return;
    };
    let height = f64::from(HEIGHT.load(Ordering::SeqCst));
    let r = scene_physical(&m, &prompt_at(&scene_work(&m), &row, height));
    let size = PhysicalSize::new(r.width.max(1) as u32, r.height.max(1) as u32);
    if w.outer_size().is_ok_and(|s| s.height > size.height) {
        let _ = w.set_size(size);
    }
    let _ = w.set_position(PhysicalPosition::new(r.x, r.y));
    let _ = w.set_size(size);
}

/// The page's title changed (its event, on the main thread): the row, grown, or the row with the
/// focus given back. The work runs on the main thread just after the page's event.
fn asked(w: &WebviewWindow, title: &str) {
    let ask = ask(title);
    let height = match ask {
        Ask::Grow(h) => h,
        Ask::Row | Ask::Close => ROW,
    };
    let (app, w) = (w.app_handle().clone(), w.clone());
    let a = app.clone();
    let _ = app.run_on_main_thread(move || {
        let h = windows::hwnd(&w);
        let focused = FOCUSED.load(Ordering::SeqCst);
        if HEIGHT.swap(height, Ordering::SeqCst) != height {
            // On top before it grows over the console; as the row, down again once it is placed,
            // unless it has the focus (on_top).
            if height > ROW {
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
        assert_eq!(ask("Prompt (312)"), Ask::Grow(312));
        assert_eq!(ask("Prompt (close)"), Ask::Close);
        // Clamped to 44..=676: the row's own height, or less, is the row; more than 676 is 676.
        assert_eq!(ask("Prompt (45)"), Ask::Grow(45));
        assert_eq!(ask("Prompt (44)"), Ask::Row);
        assert_eq!(ask("Prompt (10)"), Ask::Row);
        assert_eq!(ask("Prompt (0)"), Ask::Row);
        assert_eq!(ask("Prompt (480)"), Ask::Grow(480));
        assert_eq!(ask("Prompt (676)"), Ask::Grow(676));
        assert_eq!(ask("Prompt (5000)"), Ask::Grow(676));
        assert_eq!(ask("Prompt (9999999)"), Ask::Grow(676));
        assert_eq!(ask("Prompt (0312)"), Ask::Grow(312));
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
            "Command bar (open)",
            "Command bar (close)",
        ] {
            assert_eq!(ask(title), Ask::Row, "{title:?}");
        }
    }

    #[test]
    fn the_prompt_is_on_top_while_it_is_grown_or_has_the_focus_and_at_the_bottom_otherwise() {
        // Focused from the hotkey, the strip or a click: on top, row or grown.
        assert!(on_top(false, true));
        assert!(on_top(true, true));
        // Grown and left (a result is open): still on top.
        assert!(on_top(true, false));
        // The row with the focus elsewhere: at the bottom with the scene's windows.
        assert!(!on_top(false, false));
    }

    #[test]
    fn the_prompts_capability_grants_the_page_no_shell_command() {
        let cap: serde_json::Value =
            serde_json::from_str(include_str!("../capabilities/bar.json")).unwrap();
        assert_eq!(cap["windows"], serde_json::json!([BAR]));
        assert_eq!(cap["permissions"], serde_json::json!([]));
    }
}
