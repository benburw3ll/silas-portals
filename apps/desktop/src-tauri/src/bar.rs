// The prompt (#974, #504): the command bar's own window (label `bar`, bar.html, apps/ui/src/bar),
// docked by the shell at the foot of the console: a row the console's width, the grown console's
// while a pane is grown (#1295), and 44 px tall (layout.rs, the console's `prompt`). It is there
// whenever the console is: scene.rs opens, places, hides, shows and closes it with the scene's
// windows on every apply, so it moves with the console (a display change, another gate monitor).
// Typing runs a portal's command, `/` lists them, and a free line reaches Silas.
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
//   its region is the two parts, so the strip between them shows and takes its clicks. Each part
//   (and the row alone) has the strip's rounded corners in the region (#993). The shell
//   tells the page where its two parts are with two CSS variables (the gap between them, and
//   how far the upper one starts from the left); the page still asks only through its title.
// - While the console moves (scene.rs, step_windows), its window has only its two places, as
//   every window of the shell (ADR-0071, #1295): the stepper gives it its end place once (land),
//   with the region for that size, as the console first reaches its own place when the window
//   grows and as the move starts when it shrinks. Its own placing (on a placement, on a change of
//   its page's title) waits meanwhile and runs once when the move ends (after_move), so the two
//   never fight. A lone prompt (#1043) has no console to wait for.
// - The focus: only the owner's click in it, its hotkey (shortcuts.rs) or the strip's control
//   (scene.rs, scene_bar) gives it the keyboard; opening it never does, and no page can. It
//   remembers the window that had the foreground before it, however it got the keyboard (#990:
//   for a click, the window the foreground hook heard last, win/subclass.rs before_watched); the
//   hotkey again, or `Prompt (close)`, gives the focus back to that window when it still exists.
//   Losing the focus changes nothing in it: no shrink, no close.
// - On top (on_top, ADR-0049 decision 1 as narrowed by #991): on top of every window only while
//   it has the focus, so a prompt focused from an app that covers the console is seen. Grown
//   without it (a list or a result left open), it is held directly above the scene's windows,
//   under every app, whichever window has the foreground; the row without it is at the bottom
//   with the scene's windows. The shell hears its activation from Windows (win/subclass.rs,
//   watch_activation), never from the page.
// - A tool window pinned at the bottom with the scene's windows (win/subclass.rs): out of the
//   taskbar and Alt+Tab, undecorated, not resizable, opaque in the console's colour until its page
//   paints. It is not owned by the scene window as the bodies are: Windows keeps an owned window's
//   topmost flag only while its owner allows it, and the scene window goes back to the bottom on
//   every change, so an owned prompt could never be lifted (the self-test's first run). As the
//   row it overlaps no scene window (the console's region leaves its rect out), so it needs no
//   owner to be seen.
use std::sync::atomic::{AtomicBool, AtomicIsize, AtomicU32, Ordering};
use std::sync::{Mutex, MutexGuard, OnceLock};

use tauri::{
    AppHandle, Manager, PhysicalPosition, PhysicalSize, Webview, WebviewUrl, WebviewWindow,
};

use crate::core_api::Core;
use crate::layout::scene::console::{
    ConsoleParts, PANEL_W, PROMPT_ABOVE_MAX, PROMPT_H, PROMPT_RADIUS, PROMPT_ROW_MAX, prompt_grown,
    prompt_region,
};
use crate::layout::scene::{LRect, Shape, scene_physical, scene_work};
use crate::layout::{Monitor, Rect};
use crate::log::{error, info, warn};
use crate::motion;
use crate::scene;
use crate::win::{self, Hwnd, monitors};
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
/// A change of the page's title came while the console moved (held): the move's end places the
/// window and puts it where on_top says (catch_up).
static PENDING: AtomicBool = AtomicBool::new(false);

/// Where the prompt is in the z-order (on_top).
#[derive(Debug, PartialEq, Eq, Clone, Copy)]
enum Place {
    /// On top of every window: it has the keyboard.
    Top,
    /// Directly above the scene's windows and under every app (#991): grown, without the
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

/// Puts the window where on_top says for `focused` and its height now. Main thread.
fn settle(h: Hwnd, focused: bool) {
    let (took, what) = match on_top(grown(), focused) {
        Place::Top => (win::subclass::lift(h, true), "lift it on top"),
        Place::OverScene => (win::subclass::hold_over(h), "hold it over the console"),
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
    // A lone prompt is there only while it has the keyboard (#1043).
    if !active
        && LONE.load(Ordering::SeqCst)
        && let Some(app) = APP.get()
    {
        let app = app.clone();
        std::thread::spawn(move || close(&app));
    }
    settle(h, active);
}

fn one() -> MutexGuard<'static, ()> {
    ONE.lock().unwrap_or_else(|e| e.into_inner())
}

/// The prompt is open on its own (#1043): there is no console on the desktop (a fall back, or the
/// scene off), so the prompt's keys opened it as a window of its own, on the monitor the cursor
/// was on (LONE_AT). It closes, its token with it, on Escape with nothing open, on the keys
/// again, and when it loses the keyboard.
static LONE: AtomicBool = AtomicBool::new(false);
static LONE_AT: Mutex<Option<Monitor>> = Mutex::new(None);
/// The app, for a lone prompt's activation (which hears only its window) to close it.
static APP: OnceLock<AppHandle> = OnceLock::new();
/// A lone prompt's room on its monitor, in logical px: its row's bottom above the work area's
/// foot, the least left over its top, and the least at each side.
const LONE_FOOT: f64 = 96.0;
const LONE_TOP: f64 = 16.0;
const LONE_SIDE: f64 = 16.0;

/// A lone prompt's window (#1043) on a work area (scene_work's space): the console's prompt
/// width at most, centred, its row's bottom LONE_FOOT above the foot, and what is open above the
/// row growing upward to LONE_TOP under the work area's top at most. One rectangle: with no
/// strip to leave alone, its region only rounds its corners (#993).
fn lone_window(work: &LRect, row_h: f64, above: f64) -> LRect {
    let width = PANEL_W.min(work.width - 2.0 * LONE_SIDE).max(1.0);
    let bottom = (work.bottom() - LONE_FOOT).max(work.y + PROMPT_H);
    let row_h = row_h.clamp(PROMPT_H, PROMPT_ROW_MAX);
    let tallest = (bottom - (work.y + LONE_TOP)).max(PROMPT_H);
    let height = (row_h + above.clamp(0.0, PROMPT_ABOVE_MAX)).min(tallest);
    LRect {
        x: work.x + (work.width - width) / 2.0,
        y: bottom - height,
        width,
        height,
    }
}

/// The monitor a lone prompt opens on: the one under the cursor, else the primary one.
fn lone_monitor(app: &AppHandle) -> Option<Monitor> {
    let ms = monitors::all();
    let under = app.cursor_position().ok().and_then(|p| {
        let (x, y) = (p.x.round() as i32, p.y.round() as i32);
        ms.iter()
            .find(|m| {
                let b = m.bounds;
                x >= b.x && x < b.x + b.width && y >= b.y && y < b.y + b.height
            })
            .cloned()
    });
    under
        .or_else(|| ms.iter().find(|m| m.primary).cloned())
        .or_else(|| ms.first().cloned())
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
    // The console is back: a lone prompt (#1043) gives way to the docked one.
    if wanted && LONE.load(Ordering::SeqCst) {
        close_now(app);
    }
    match (app.get_webview_window(BAR), wanted) {
        (Some(_), false) => close_now(app),
        (Some(w), true) => catch_up(app, &w),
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
    PENDING.store(false, Ordering::SeqCst);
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
    // A lone prompt shows whatever the scene's hotkey last did: there is no scene to hide.
    if LONE.load(Ordering::SeqCst) || !windows::hidden(app) {
        win::subclass::show_no_activate(h);
    }
    info!("the prompt opened");
    Ok(())
}

/// The prompt's keys with no console (#1043): the prompt opens on its own on the monitor the
/// cursor is on, under a fresh token with only the `commands` scope (open), with the keyboard.
/// Not on the main thread.
fn open_lone(app: &AppHandle) {
    let _one = one();
    if app.get_webview_window(BAR).is_some() {
        return;
    }
    let Some(m) = lone_monitor(app) else {
        warn!("the prompt's keys: no monitor to open the prompt on");
        return;
    };
    *LONE_AT.lock().unwrap_or_else(|e| e.into_inner()) = Some(m);
    let _ = APP.set(app.clone());
    LONE.store(true, Ordering::SeqCst);
    if let Err(e) = open(app) {
        LONE.store(false, Ordering::SeqCst);
        warn!("the prompt could not open on its own: {e}");
        return;
    }
    info!("the prompt opened on its own: there is no console");
    if let Some(w) = app.get_webview_window(BAR) {
        let _ = app.run_on_main_thread(move || take(&w));
    }
}

/// The whole window as one part of its region, for the row alone and the lone prompt.
fn whole(r: &Rect) -> Vec<Shape> {
    vec![Shape::Rect(Rect {
        x: 0,
        y: 0,
        width: r.width,
        height: r.height,
    })]
}

/// The corners of the prompt's parts on this monitor, in physical px (#993): the strip's.
fn corner(m: &Monitor) -> i32 {
    (PROMPT_RADIUS * m.scale).round() as i32
}

/// Where a lone prompt goes (#1043): lone_window on its monitor, one rectangle with the strip's
/// corners (#993).
fn place_lone(app: &AppHandle, w: &WebviewWindow) {
    let Some(m) = LONE_AT.lock().unwrap_or_else(|e| e.into_inner()).clone() else {
        return;
    };
    let row_h = f64::from(ROW_H.load(Ordering::SeqCst));
    let above = f64::from(ABOVE.load(Ordering::SeqCst));
    let work = scene_work(&m);
    let r = scene_physical(&m, &lone_window(&work, row_h, above));
    let size = PhysicalSize::new(r.width.max(1) as u32, r.height.max(1) as u32);
    if w.outer_size().is_ok_and(|s| s.height > size.height) {
        let _ = w.set_size(size);
    }
    let _ = w.set_position(PhysicalPosition::new(r.x, r.y));
    let _ = w.set_size(size);
    let h = windows::hwnd(w);
    let (shapes, radius) = (whole(&r), corner(&m));
    let _ = app.run_on_main_thread(move || {
        if !win::region::set_rounded(h, &shapes, radius) {
            warn!("the prompt: could not set its window region");
        }
    });
    // No strip, no rail and no console to be open (#1028): the chat asks as on a closed one.
    let _ = w.eval(vars(0.0, 0.0, false, lone_room(&work, row_h).round()));
}

/// The most a lone prompt can show above its row (#1028): what lone_window gives it, at most
/// what the page may ask.
fn lone_room(work: &LRect, row_h: f64) -> f64 {
    let row_h = row_h.clamp(PROMPT_H, PROMPT_ROW_MAX);
    (lone_window(work, row_h, PROMPT_ABOVE_MAX).height - row_h).max(0.0)
}

fn build(app: &AppHandle, core: &Core, token: &str) -> Result<WebviewWindow, String> {
    let url = WebviewUrl::App("bar.html".into());
    // Opaque, in the console's colour until its page paints (#890): its region is its plates with
    // their corners rounded (#993), and every pixel in it is drawn, so it is never an invisible
    // window over the desktop.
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

/// Where the docked prompt's window goes on a console (#1004, #1295): its rect in physical px,
/// its region's parts with the strip's corners (#993), and the numbers its page lays itself out
/// by, in CSS px: where it leaves the strip its room, and where its upper part starts; and the
/// two the chat asks by (#1028): whether the console is open, and the most its upper part can get.
#[derive(Clone, Debug, PartialEq)]
struct Docked {
    rect: Rect,
    shapes: Vec<Shape>,
    radius: i32,
    hole: f64,
    left: f64,
    open: bool,
    room: f64,
}

/// The docked prompt's place on `console` on `m`, for a row `row_h` tall with `above` asked over
/// it (`prompt_grown`): one rectangle from the top of what is open above the row to the row's
/// bottom edge, the row's width, which is the console's as it is now (#1295).
fn docked(m: &Monitor, console: &ConsoleParts, row_h: f64, above: f64) -> Docked {
    let g = prompt_grown(&scene_work(m), console, row_h, above);
    let rect = scene_physical(m, &g.window);
    Docked {
        // Its two parts, or the row alone, each with the strip's corners (#993).
        shapes: prompt_region(m, &g).unwrap_or_else(|| whole(&rect)),
        rect,
        radius: corner(m),
        hole: g.hole().round(),
        left: g.left().round(),
        open: console.open,
        room: g.room.round(),
    }
}

/// Tells the page where its two parts are, and whether the console is open and how much room
/// its upper part has (#1028): numbers only, in CSS px. The page lays itself out from them
/// (Bar.module.css), and the chat asks for its place by the last two (Bar.tsx). Any thread.
fn tell(w: &WebviewWindow, d: &Docked) {
    let _ = w.eval(vars(d.hole, d.left, d.open, d.room));
}

/// The script that sets the page's four numbers (tell, place_lone): `--prompt-open` is 1 while
/// the console is open, else 0.
fn vars(hole: f64, left: f64, open: bool, room: f64) -> String {
    format!(
        "document.documentElement.style.setProperty('--prompt-hole','{hole}px');\
         document.documentElement.style.setProperty('--prompt-left','{left}px');\
         document.documentElement.style.setProperty('--prompt-open','{}');\
         document.documentElement.style.setProperty('--prompt-room','{room}px')",
        u8::from(open),
    )
}

/// Puts the window where the page asked (ROW_H, ABOVE) and the console allows (#1004,
/// `prompt_grown`): the prompt's row, or one rectangle from the top of what is open above it to
/// the row's bottom edge, with a region of the two parts so the strip between them stays the
/// console's. A shrink is sized before it moves and a growth moved before it is sized, so its
/// bottom edge never passes the row's; sized again after the move, which may have brought it to a
/// monitor of another scale. The region follows on the main thread, and the page is told where
/// its two parts are. Any thread; scene.rs calls it again whenever the console opens or closes,
/// or when its move ends (catch_up).
fn place(app: &AppHandle, w: &WebviewWindow) {
    if LONE.load(Ordering::SeqCst) {
        place_lone(app, w);
        return;
    }
    let Some((m, console)) = scene::prompt_place(app) else {
        return;
    };
    let row_h = f64::from(ROW_H.load(Ordering::SeqCst));
    let above = f64::from(ABOVE.load(Ordering::SeqCst));
    let d = docked(&m, &console, row_h, above);
    let r = d.rect;
    let size = PhysicalSize::new(r.width.max(1) as u32, r.height.max(1) as u32);
    let shrinks = w.outer_size().is_ok_and(|s| s.height > size.height);
    let (shapes, radius) = (d.shapes.clone(), d.radius);
    let h = windows::hwnd(w);
    let shape = move || {
        if !win::region::set_rounded(h, &shapes, radius) {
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
    tell(w, &d);
}

/// The console is moving: the stepper gives the docked prompt its place (land) and the move's
/// end places it once (after_move), so its own placing waits. A lone prompt (#1043) has no
/// console.
fn held(app: &AppHandle) -> bool {
    !LONE.load(Ordering::SeqCst) && scene::moving(app)
}

/// Places the window for what the page asked and puts it where on_top says: on top before it
/// grows over the tiles or the pane; as the row, down again once it is placed, unless it has the
/// focus. Main thread.
fn arrange(app: &AppHandle, w: &WebviewWindow, h: Hwnd) {
    let focused = FOCUSED.load(Ordering::SeqCst);
    if grown() {
        settle(h, focused);
        place(app, w);
    } else {
        place(app, w);
        settle(h, focused);
    }
}

/// The prompt in step with the console placed last, unless the console is moving, whose end
/// does it (after_move): placed, and put where on_top says when a change of its page's title
/// waited for it (PENDING). Not on the main thread.
fn catch_up(app: &AppHandle, w: &WebviewWindow) {
    if held(app) {
        return;
    }
    if PENDING.swap(false, Ordering::SeqCst) {
        let (a, w) = (app.clone(), w.clone());
        let _ = app.run_on_main_thread(move || {
            let h = windows::hwnd(&w);
            arrange(&a, &w, h);
        });
    } else {
        place(app, w);
    }
}

/// A move of the console ended (scene.rs, end_move): the docked prompt is placed once for the
/// console as it is now, with what its page asked meanwhile (catch_up). Not on the main thread.
pub fn after_move(app: &AppHandle) {
    let _one = one();
    if let Some(w) = app.get_webview_window(BAR) {
        catch_up(app, &w);
    }
}

/// The prompt's part of a move of the console (scene.rs, step_windows; ADR-0071, #1295): the
/// place the stepper gives its window once, and whether that place is wider or taller than the
/// window is now, which says when (`due`).
#[derive(Clone, Debug, PartialEq)]
pub struct Ride {
    to: Docked,
    grows: bool,
}

impl Ride {
    /// Whether the stepper gives the window its place `x` of the way through the move: growing,
    /// as the console the page draws first reaches its own place; shrinking, as the move starts
    /// (motion::docked).
    pub fn due(&self, x: f64) -> bool {
        motion::docked(self.grows, x)
    }
}

/// The docked prompt's ride to `console` on `m` as a move starts (scene.rs, move_windows), for
/// what its page asked last: None with no docked prompt (none open, or a lone one, #1043), or
/// with its window there already. Not on the main thread.
pub fn ride(app: &AppHandle, m: &Monitor, console: &ConsoleParts) -> Option<Ride> {
    if LONE.load(Ordering::SeqCst) {
        return None;
    }
    let w = app.get_webview_window(BAR)?;
    let (p, s) = (w.outer_position().ok()?, w.outer_size().ok()?);
    let now = Rect {
        x: p.x,
        y: p.y,
        width: i32::try_from(s.width).unwrap_or(i32::MAX),
        height: i32::try_from(s.height).unwrap_or(i32::MAX),
    };
    let row_h = f64::from(ROW_H.load(Ordering::SeqCst));
    let above = f64::from(ABOVE.load(Ordering::SeqCst));
    ride_from(now, docked(m, console, row_h, above))
}

/// The ride of a window at `now` to `to`, in physical px: none when it is there.
fn ride_from(now: Rect, to: Docked) -> Option<Ride> {
    if now == to.rect {
        return None;
    }
    let grows = to.rect.width > now.width || to.rect.height > now.height;
    Some(Ride { to, grows })
}

/// The stepper's frame that gives the prompt's window its end place (scene.rs, step_windows): its
/// bounds and its region in one run on the main thread, its place in the z-order kept; then its
/// page hears where its parts are. The region never reaches past the window, so what shows is
/// always one of the row's two shapes: growing, the window first, which shows its old shape until
/// the new region comes; shrinking, the region first, which shows the new shape before the window
/// narrows. The other order left the narrowed window with the wide region for milliseconds, not
/// an instant: the size call lays the page out again before it returns (the self-test's grow
/// stage, #1295). Not on the main thread.
pub fn land(app: &AppHandle, ride: &Ride) {
    if LONE.load(Ordering::SeqCst) {
        return;
    }
    let Some(w) = app.get_webview_window(BAR) else {
        return;
    };
    let h = windows::hwnd(&w);
    let (rect, grows) = (ride.to.rect, ride.grows);
    let (shapes, radius) = (ride.to.shapes.clone(), ride.to.radius);
    let shaped = windows::on_main(app, move || {
        if grows {
            scene::set_bounds(h, rect);
            win::region::set_rounded(h, &shapes, radius)
        } else {
            let shaped = win::region::set_rounded(h, &shapes, radius);
            scene::set_bounds(h, rect);
            shaped
        }
    });
    if shaped != Some(true) {
        warn!("the prompt: could not set its window region as the console moved");
    }
    tell(&w, &ride.to);
}

/// The page's title changed (its event, on the main thread): the row, grown, or the row with the
/// focus given back. The work runs at once, inside that event (tauri-runtime-wry runs a task
/// sent from the main thread inline).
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
        // Escape with nothing open above the row closes a lone prompt (#1043); with something
        // open it closes only that, and the prompt keeps the keyboard.
        let lone_close =
            ask == Ask::Close && LONE.load(Ordering::SeqCst) && ABOVE.load(Ordering::SeqCst) == 0;
        if lone_close {
            give_back(&w);
            std::thread::spawn(move || close(&a));
            return;
        }
        let changed = ROW_H.swap(row, Ordering::SeqCst) != row;
        if (ABOVE.swap(above, Ordering::SeqCst) != above) || changed {
            // While the console moves, the move's end places it (catch_up): the stepper may be
            // giving it its place right now. Marked first, so a move ending meanwhile takes it.
            PENDING.store(true, Ordering::SeqCst);
            if !held(&a) && PENDING.swap(false, Ordering::SeqCst) {
                arrange(&a, &w, h);
            }
        }
        if ask == Ask::Close && win::focus::foreground() == h && !LONE.load(Ordering::SeqCst) {
            give_back(&w);
        }
    });
}

/// The prompt's hotkey (shortcuts.rs): gives the prompt the keyboard, showing the scene's windows
/// first when they are hidden; pressed while the prompt has it, gives it back to the window that
/// had it. With no console (a fall back, or the scene off) it opens the prompt on its own, and
/// pressed again closes that (#1043). Any thread.
pub fn hotkey(app: &AppHandle) {
    let Some(w) = app.get_webview_window(BAR) else {
        if scene::console_up(app) {
            if scene::wants_prompt(app) {
                info!("the prompt's keys: the prompt opens with the scene's windows");
            } else {
                info!(
                    "the prompt's keys: the prompt crashed too often; it comes back when the \
                     scene opens again"
                );
            }
            return;
        }
        let app = app.clone();
        std::thread::spawn(move || open_lone(&app));
        return;
    };
    if LONE.load(Ordering::SeqCst) {
        let (app, a) = (app.clone(), app.clone());
        let _ = app.run_on_main_thread(move || {
            give_back(&w);
            std::thread::spawn(move || close(&a));
        });
        return;
    }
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
    // Forgotten even when the window is gone already (a core restart closes every window by
    // itself), so a docked prompt opened after a lone one is never placed or closed as lone.
    // ONE is held, so this never clears a lone prompt that is still opening.
    BEFORE.store(0, Ordering::SeqCst);
    LONE.store(false, Ordering::SeqCst);
    *LONE_AT.lock().unwrap_or_else(|e| e.into_inner()) = None;
    let Some(w) = app.get_webview_window(BAR) else {
        return;
    };
    let revoked = windows::close_revoking(app, &[BAR.to_string()], || {
        windows::close_and_wait(app, vec![w]);
    });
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
        // Grown and left (a result is open): over the console, under every app.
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

    #[test]
    fn a_move_gives_the_prompts_window_its_end_place_once_growing_as_the_console_arrives() {
        use crate::layout::scene::console::{ConsoleInput, place_console};
        // #1295 on a portrait screen 1440 logical px wide at 150%: the row under the open
        // console (three columns, 1320 physical px) and under the grown one (four, 1764).
        let m = Monitor {
            key: "tall".into(),
            primary: true,
            bounds: Rect {
                x: 0,
                y: 0,
                width: 2160,
                height: 3840,
            },
            work: Rect {
                x: 0,
                y: 0,
                width: 2160,
                height: 3768,
            },
            scale: 1.5,
        };
        let console = |grown: Option<(f64, f64)>| {
            place_console(&ConsoleInput {
                work: scene_work(&m),
                tiles: &[1; 7],
                bodies: &[],
                open: true,
                grown,
            })
            .console
        };
        let (open, wide) = (console(None), console(Some((1200.0, 800.0))));
        let (row, grown) = (docked(&m, &open, 44.0, 0.0), docked(&m, &wide, 44.0, 0.0));
        assert_eq!((row.rect.x, row.rect.width), (36, 1320));
        assert_eq!((grown.rect.x, grown.rect.width), (36, 1764));
        let foot = |d: &Docked| d.rect.y + d.rect.height;
        assert_eq!(foot(&grown), foot(&row));
        // Its region is the window's own shape at the width it has, with the strip's corners.
        let whole_row = Rect {
            x: 0,
            y: 0,
            width: 1764,
            height: 66,
        };
        assert_eq!(grown.shapes, vec![Shape::Rect(whole_row)]);
        assert_eq!(grown.radius, 15);
        // Growing: wider, so it takes the grown place as the console first reaches its own.
        let up = ride_from(row.rect, grown.clone()).unwrap();
        assert!(up.grows && !up.due(0.0) && !up.due(0.4));
        assert!(up.due(motion::arrival()) && up.due(1.0));
        // Shrinking: the open place from the move's start.
        let down = ride_from(grown.rect, row.clone()).unwrap();
        assert!(!down.grows && down.due(0.0));
        // There already: nothing to ride.
        assert_eq!(ride_from(row.rect, row.clone()), None);
        // With a result open in the grown pane, the window keeps the row's width and foot, and
        // what it opened starts past the rail.
        let chat = docked(&m, &wide, 44.0, 300.0);
        assert_eq!((chat.rect.x, chat.rect.width), (36, 1764));
        assert_eq!(foot(&chat), foot(&row));
        assert_eq!(chat.left, 224.0);
        assert_eq!(chat.shapes.len(), 2);
    }

    #[test]
    fn the_page_hears_whether_the_console_is_open_and_how_much_room_its_chat_may_take() {
        use crate::layout::scene::console::{ConsoleInput, place_console};
        // #1028 on a landscape monitor at 100%, where logical px are physical px.
        let m = Monitor {
            key: "wide".into(),
            primary: true,
            bounds: Rect {
                x: 0,
                y: 0,
                width: 2560,
                height: 1440,
            },
            work: Rect {
                x: 0,
                y: 0,
                width: 2560,
                height: 1392,
            },
            scale: 1.0,
        };
        let console = |open: bool| {
            place_console(&ConsoleInput {
                work: scene_work(&m),
                tiles: &[1; 3],
                bodies: &[],
                open,
                grown: None,
            })
            .console
        };
        let (open, closed) = (console(true), console(false));
        // Open: the row alone says so, with the pane's whole height as the room; the chat asks
        // for all of it (Bar.tsx), before and after its thread is emptied, and its window's
        // upper part is the pane.
        let row = docked(&m, &open, 44.0, 0.0);
        assert!(row.open);
        assert_eq!(row.room, open.pane.height);
        let chat = docked(&m, &open, 44.0, row.room);
        assert_eq!((chat.open, chat.room), (true, row.room));
        assert_eq!(chat.rect.y, open.pane.y.round() as i32);
        let Shape::Rect(upper) = chat.shapes[0];
        assert_eq!(
            (upper.x, upper.y, upper.height),
            (224, 0, open.pane.height.round() as i32)
        );
        // Closed: the room over the strip, to 24 px under the work area's top.
        let shut = docked(&m, &closed, 44.0, 0.0);
        assert!(!shut.open);
        assert_eq!(shut.room, closed.panel.y - 8.0 - 24.0);
        // With no console, a lone prompt's room is what its window gives above its row, at
        // most what the page may ask.
        let lone = LRect {
            x: 0.0,
            y: 0.0,
            width: 1920.0,
            height: 1040.0,
        };
        assert_eq!(
            lone_room(&lone, PROMPT_H),
            1040.0 - LONE_FOOT - LONE_TOP - PROMPT_H
        );
        let tall = LRect {
            height: 4000.0,
            ..lone
        };
        assert_eq!(lone_room(&tall, PROMPT_H), PROMPT_ABOVE_MAX);
        // The page's four numbers, and nothing else.
        let script = vars(8.0, 224.0, true, 631.0);
        for set in [
            "'--prompt-hole','8px'",
            "'--prompt-left','224px'",
            "'--prompt-open','1'",
            "'--prompt-room','631px'",
        ] {
            assert!(script.contains(set), "{set}: {script}");
        }
        assert_eq!(script.matches("setProperty").count(), 4);
        assert!(vars(0.0, 0.0, false, 300.0).contains("'--prompt-open','0'"));
    }

    #[test]
    fn a_prompt_with_no_console_is_the_rows_size_centred_near_the_foot_and_grows_upward() {
        let work = LRect {
            x: 0.0,
            y: 0.0,
            width: 1920.0,
            height: 1040.0,
        };
        // The row: the console's prompt width, centred, its bottom LONE_FOOT above the foot.
        let row = lone_window(&work, PROMPT_H, 0.0);
        assert_eq!(row.width, PANEL_W);
        assert_eq!(row.x, (1920.0 - PANEL_W) / 2.0);
        assert_eq!(row.height, PROMPT_H);
        assert_eq!(row.bottom(), 1040.0 - LONE_FOOT);
        // A draft and a reply grow it upward from the same bottom edge.
        let grown = lone_window(&work, 84.0, 300.0);
        assert_eq!((grown.height, grown.bottom()), (384.0, row.bottom()));
        // The chat grows to LONE_TOP under the work area's top at most.
        let chat = lone_window(&work, PROMPT_H, PROMPT_ABOVE_MAX);
        assert_eq!((chat.y, chat.bottom()), (LONE_TOP, row.bottom()));
        // A narrow monitor: the width leaves LONE_SIDE at each side.
        let narrow = LRect {
            width: 600.0,
            ..work
        };
        let r = lone_window(&narrow, PROMPT_H, 0.0);
        assert_eq!((r.x, r.width), (LONE_SIDE, 600.0 - 2.0 * LONE_SIDE));
        // A monitor's own space need not start at 0, 0.
        let off = LRect {
            x: 100.0,
            y: 50.0,
            ..work
        };
        let r = lone_window(&off, PROMPT_H, 0.0);
        assert_eq!((r.x, r.bottom()), (100.0 + row.x, 50.0 + row.bottom()));
    }
}
