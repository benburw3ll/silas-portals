// Keeps a widget window a desktop widget (ADR-0010): out of the taskbar, Alt+Tab and Task View,
// and below every other window. Tauri's own flags (skip_taskbar, always_on_bottom) don't stick on
// Windows, so a window subclass enforces both on every change, whoever makes it. The self-test
// (selftest.rs) is this module's check; rerun it after any change here or a Windows update.
// It also tells the shell when the monitors change (Event).
// The scene's windows are all owned by the scene window, so they stay above it and among
// themselves the one sent to the bottom last is lowest. While the scene's hub is open, each time
// it goes to the bottom the scene's other pinned windows go after it, so no tile, kept body or
// the console covers the hub screen (#748). One pinned window may be lifted on top of every
// window for a while (lift): the prompt while it is grown or has the focus (#974); it stays a
// tool window, and goes back to the bottom when it is let down. One pinned window may have its
// activation heard (watch_activation): the prompt's rule hears when it gains or loses the focus.
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, AtomicIsize, Ordering};
use std::sync::mpsc::Sender;

use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows_sys::Win32::UI::Accessibility::{HWINEVENTHOOK, SetWinEventHook};
use windows_sys::Win32::UI::Shell::{DefSubclassProc, SetWindowSubclass};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    EVENT_SYSTEM_FOREGROUND, GW_HWNDPREV, GWL_EXSTYLE, GetWindow, GetWindowLongPtrW, HWND_BOTTOM,
    HWND_NOTOPMOST, HWND_TOPMOST, PostMessageW, SPI_SETWORKAREA, STYLESTRUCT, SW_HIDE,
    SW_SHOWNOACTIVATE, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER, SetWindowLongPtrW,
    SetWindowPos, ShowWindow, WA_INACTIVE, WINDOWPOS, WINEVENT_OUTOFCONTEXT, WM_ACTIVATE, WM_APP,
    WM_DISPLAYCHANGE, WM_NCDESTROY, WM_SETTINGCHANGE, WM_STYLECHANGING, WM_WINDOWPOSCHANGED,
    WM_WINDOWPOSCHANGING, WS_EX_APPWINDOW, WS_EX_TOOLWINDOW, WS_EX_TOPMOST,
};

use super::{Hwnd, h};

const SUBCLASS_ID: usize = 0x5742;
/// Posted to a widget to put it back at the bottom once the current change has finished.
const WM_REBOTTOM: u32 = WM_APP + 0x57;
/// Posted to the watched window (watch_activation) once its activation has changed: wparam 1 when
/// it is the active window now, 0 when it is not.
const WM_ACTIVATED: u32 = WM_APP + 0x58;
/// The one window whose activation is heard, and what hears it (on the main thread, after the
/// activation has finished), else None. Cleared when its window is destroyed.
type Heard = (Hwnd, fn(Hwnd, bool));
static WATCHED: Mutex<Option<Heard>> = Mutex::new(None);

fn watched() -> Option<Heard> {
    *WATCHED.lock().unwrap_or_else(|e| e.into_inner())
}

/// Hears a pinned window's activation (the prompt, #974): `heard(hwnd, active)` runs on the main
/// thread each time it becomes the active window or stops being it, a real activation change and
/// never the page moving the focus inside it. One window at a time; the latest call wins. Main
/// thread: it also starts hearing the foreground (before_watched).
pub fn watch_activation(hwnd: Hwnd, heard: fn(Hwnd, bool)) {
    *WATCHED.lock().unwrap_or_else(|e| e.into_inner()) = Some((hwnd, heard));
    hear_foreground();
}

/// The last window other than the watched one that had the foreground (#990), else 0: the window
/// the prompt gives the keyboard back to when Windows itself gave the prompt the keyboard (the
/// owner's click), so the shell never remembered one.
static LAST_OTHER: AtomicIsize = AtomicIsize::new(0);
static HEARING: AtomicBool = AtomicBool::new(false);

/// The window that had the foreground before the watched window took it, as the foreground hook
/// heard it; 0 when none was heard.
pub fn before_watched() -> Hwnd {
    LAST_OTHER.load(Ordering::Relaxed)
}

/// What the foreground hook keeps of a change: the new foreground window, unless it is the
/// watched one (or none), so the window before it stays remembered.
fn keep_foreground(last: Hwnd, now: Hwnd, watched: Hwnd) -> Hwnd {
    if now == 0 || now == watched {
        last
    } else {
        now
    }
}

unsafe extern "system" fn foreground_changed(
    _hook: HWINEVENTHOOK,
    _event: u32,
    hwnd: HWND,
    _object: i32,
    _child: i32,
    _thread: u32,
    _time: u32,
) {
    let watched = watched().map_or(0, |(w, _)| w);
    let last = LAST_OTHER.load(Ordering::Relaxed);
    LAST_OTHER.store(
        keep_foreground(last, hwnd as Hwnd, watched),
        Ordering::Relaxed,
    );
}

/// Hears every foreground change, once per run, out of context on the main thread's messages.
fn hear_foreground() {
    if HEARING.swap(true, Ordering::SeqCst) {
        return;
    }
    // The window in front now, before any change is heard.
    let watched = watched().map_or(0, |(w, _)| w);
    let now = super::focus::foreground();
    LAST_OTHER.store(keep_foreground(0, now, watched), Ordering::Relaxed);
    // SAFETY: an out-of-context hook with a plain callback; it lives as long as the process.
    let hook = unsafe {
        SetWinEventHook(
            EVENT_SYSTEM_FOREGROUND,
            EVENT_SYSTEM_FOREGROUND,
            std::ptr::null_mut(),
            Some(foreground_changed),
            0,
            0,
            WINEVENT_OUTOFCONTEXT,
        )
    };
    if hook.is_null() {
        HEARING.store(false, Ordering::SeqCst);
    }
}
/// Set while a widget moves itself to the bottom, so that move doesn't post another one. Every
/// widget window belongs to the main thread, so one flag covers them all.
static REBOTTOMING: AtomicBool = AtomicBool::new(false);
/// The scene's hub while it is open (set_hub), else 0; cleared when its window is destroyed.
static HUB: AtomicIsize = AtomicIsize::new(0);
/// Every window pinned here and not yet destroyed (pin_to_desktop, WM_NCDESTROY).
static PINNED: Mutex<Vec<Hwnd>> = Mutex::new(Vec::new());
/// The one pinned window lifted on top of every window (lift), else 0: the subclass leaves its
/// place in the z-order alone. Cleared when it is let down or destroyed.
static LIFTED: AtomicIsize = AtomicIsize::new(0);

fn lifted(hwnd: Hwnd) -> bool {
    hwnd != 0 && LIFTED.load(Ordering::Relaxed) == hwnd
}

/// Lifts a pinned window on top of every window (`on`), out of the subclass's hold on the
/// bottom, or lets it down to the bottom again, which drops its topmost flag. Still a tool window
/// either way, and never activated. Main thread only. Whether it took.
pub fn lift(hwnd: Hwnd, on: bool) -> bool {
    unsafe {
        if on {
            LIFTED.store(hwnd, Ordering::Relaxed);
            SetWindowPos(
                h(hwnd),
                HWND_TOPMOST,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
            );
        } else {
            let _ = LIFTED.compare_exchange(hwnd, 0, Ordering::Relaxed, Ordering::Relaxed);
            // To the bottom, as every pinned window: a topmost window sent there loses the flag.
            SetWindowPos(
                h(hwnd),
                HWND_BOTTOM,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
            );
        }
        let topmost = GetWindowLongPtrW(h(hwnd), GWL_EXSTYLE) as u32 & WS_EX_TOPMOST != 0;
        topmost == on
    }
}

/// The highest of the windows given with how many windows are above each: the one with the
/// fewest; None for none.
fn highest(above: &[(Hwnd, usize)]) -> Option<Hwnd> {
    above.iter().min_by_key(|(_, n)| *n).map(|(w, _)| *w)
}

/// Where a held window goes (hold_over), given `over`, the window just above the highest of the
/// other pinned windows (0 for none), and whether `over` is topmost: just below `over`, so it is
/// directly above the scene's windows and under every app. None when it is there already, or
/// when `over` is topmost: out of the topmost band, it is then right above them already.
fn hold_after(over: Hwnd, over_topmost: bool, hwnd: Hwnd) -> Option<Hwnd> {
    (over != 0 && over != hwnd && !over_topmost).then_some(over)
}

fn topmost(hwnd: Hwnd) -> bool {
    unsafe { GetWindowLongPtrW(h(hwnd), GWL_EXSTYLE) as u32 & WS_EX_TOPMOST != 0 }
}

/// How many windows are above this one in the z-order.
fn windows_above(hwnd: Hwnd) -> usize {
    let mut n = 0;
    // SAFETY: walking the z-order reads handles only.
    let mut cur = unsafe { GetWindow(h(hwnd), GW_HWNDPREV) };
    while !cur.is_null() {
        n += 1;
        cur = unsafe { GetWindow(cur, GW_HWNDPREV) };
    }
    n
}

/// Holds a pinned window above the scene's windows without being on top of any app (#991): out of
/// the subclass's hold on the bottom like a lifted one, its topmost flag dropped, and directly
/// above the highest of the other pinned windows, so it covers the console and nothing else,
/// whichever window has the foreground (another app, a tile of the console, the taskbar or none).
/// The scene's windows go back to the bottom on every change, so it stays above them. Main thread
/// only. Whether it is not topmost now.
pub fn hold_over(hwnd: Hwnd) -> bool {
    let others: Vec<Hwnd> = PINNED
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .iter()
        .copied()
        .filter(|w| *w != hwnd)
        .collect();
    unsafe {
        LIFTED.store(hwnd, Ordering::Relaxed);
        let flags = SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE;
        // Out of the topmost band first: a window placed after another keeps its own band.
        SetWindowPos(h(hwnd), HWND_NOTOPMOST, 0, 0, 0, 0, flags);
        let counted: Vec<(Hwnd, usize)> = others.iter().map(|w| (*w, windows_above(*w))).collect();
        if let Some(top) = highest(&counted) {
            let over = GetWindow(h(top), GW_HWNDPREV) as Hwnd;
            let over_topmost = over != 0 && topmost(over);
            if let Some(after) = hold_after(over, over_topmost, hwnd) {
                SetWindowPos(h(hwnd), h(after), 0, 0, 0, 0, flags);
            }
        }
        !topmost(hwnd)
    }
}

/// The windows to send to the bottom after `window` went there (#748): every other pinned window
/// when it is the open hub, so they end up below it; none for any other window, so a window
/// that goes back after the hub never sends anything back in turn.
fn after_bottom(window: Hwnd, hub: Hwnd, pinned: &[Hwnd]) -> Vec<Hwnd> {
    if hub == 0 || window != hub {
        return Vec::new();
    }
    pinned.iter().copied().filter(|w| *w != hub).collect()
}

/// Posts WM_REBOTTOM to each window after_bottom names for `window`.
fn rebottom_after(window: Hwnd) {
    let pinned = PINNED.lock().unwrap_or_else(|e| e.into_inner()).clone();
    for w in after_bottom(window, HUB.load(Ordering::Relaxed), &pinned) {
        unsafe {
            PostMessageW(h(w), WM_REBOTTOM, 0, 0);
        }
    }
}

/// The scene's hub opened (scene.rs, enter), pinned already: the scene's other windows go below
/// it now, and again each time it goes to the bottom, until it is destroyed.
pub fn set_hub(hwnd: Hwnd) {
    HUB.store(hwnd, Ordering::Relaxed);
    rebottom_after(hwnd);
}

/// What the shell's windows tell it (windows.rs).
pub enum Event {
    /// A monitor came or went, or a resolution or work area (the taskbar) changed. Every widget
    /// hears it, so it comes several times at once.
    DisplayChanged,
}

static EVENTS: Mutex<Option<Sender<Event>>> = Mutex::new(None);

pub fn send_events_to(tx: Sender<Event>) {
    *EVENTS.lock().unwrap_or_else(|e| e.into_inner()) = Some(tx);
}

fn send(event: Event) {
    if let Some(tx) = EVENTS.lock().unwrap_or_else(|e| e.into_inner()).as_ref() {
        let _ = tx.send(event);
    }
}

unsafe extern "system" fn desktop_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
    _id: usize,
    _data: usize,
) -> LRESULT {
    unsafe {
        // The watched window's activation changed: heard once the change has finished, before the
        // rebottom the arm below posts, so a window lifted for it stays lifted.
        if msg == WM_ACTIVATE && watched().is_some_and(|(w, _)| w == hwnd as Hwnd) {
            let active = (wparam & 0xffff) as u32 != WA_INACTIVE;
            PostMessageW(hwnd, WM_ACTIVATED, usize::from(active), 0);
        }
        match msg {
            WM_ACTIVATED => {
                // Copied out first: what hears it moves the window, which comes back here.
                if let Some((w, heard)) = watched().filter(|(w, _)| *w == hwnd as Hwnd) {
                    heard(w, wparam != 0);
                }
                return 0;
            }
            // Whoever changes the extended style (tao on show/hide, or anything else), the window
            // stays a tool window: no taskbar button, not in Alt+Tab or Task View.
            WM_STYLECHANGING if wparam as i32 == GWL_EXSTYLE => {
                let s = &mut *(lparam as *mut STYLESTRUCT);
                s.styleNew = (s.styleNew | WS_EX_TOOLWINDOW) & !WS_EX_APPWINDOW;
            }
            // Every move, resize, show or activation keeps the window at the bottom, unless it is
            // the one lifted on top (lift).
            WM_WINDOWPOSCHANGING if !lifted(hwnd as Hwnd) => {
                let p = &mut *(lparam as *mut WINDOWPOS);
                p.hwndInsertAfter = HWND_BOTTOM;
                p.flags &= !SWP_NOZORDER;
            }
            // Some paths (an activation the foreground lock refused, for one) still leave the
            // window higher up. Afterwards, go back to the bottom, once the change has finished.
            // Without this, a widget raised while another app had the focus went above it in 3 of
            // 3 spike runs.
            WM_WINDOWPOSCHANGED | WM_ACTIVATE
                if !REBOTTOMING.load(Ordering::Relaxed) && !lifted(hwnd as Hwnd) =>
            {
                PostMessageW(hwnd, WM_REBOTTOM, 0, 0);
            }
            // Posted before it was lifted: it stays on top.
            WM_REBOTTOM if lifted(hwnd as Hwnd) => return 0,
            WM_REBOTTOM => {
                REBOTTOMING.store(true, Ordering::Relaxed);
                SetWindowPos(
                    hwnd,
                    HWND_BOTTOM,
                    0,
                    0,
                    0,
                    0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
                );
                REBOTTOMING.store(false, Ordering::Relaxed);
                // The hub went below the scene's other windows: they follow it down.
                rebottom_after(hwnd as Hwnd);
                return 0;
            }
            WM_NCDESTROY => {
                let me = hwnd as Hwnd;
                PINNED
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .retain(|w| *w != me);
                let _ = HUB.compare_exchange(me, 0, Ordering::Relaxed, Ordering::Relaxed);
                let _ = LIFTED.compare_exchange(me, 0, Ordering::Relaxed, Ordering::Relaxed);
                let mut w = WATCHED.lock().unwrap_or_else(|e| e.into_inner());
                if w.is_some_and(|(at, _)| at == me) {
                    *w = None;
                }
            }
            WM_DISPLAYCHANGE => send(Event::DisplayChanged),
            WM_SETTINGCHANGE if wparam as u32 == SPI_SETWORKAREA => send(Event::DisplayChanged),
            _ => {}
        }
        DefSubclassProc(hwnd, msg, wparam, lparam)
    }
}

/// Installs the subclass. Must run on the thread that owns the window (Tauri's main thread).
pub fn pin_to_desktop(hwnd: Hwnd) -> bool {
    unsafe {
        if SetWindowSubclass(h(hwnd), Some(desktop_proc), SUBCLASS_ID, 0) == 0 {
            return false;
        }
        {
            let mut pinned = PINNED.lock().unwrap_or_else(|e| e.into_inner());
            if !pinned.contains(&hwnd) {
                pinned.push(hwnd);
            }
        }
        let ex = GetWindowLongPtrW(h(hwnd), GWL_EXSTYLE) as u32;
        SetWindowLongPtrW(
            h(hwnd),
            GWL_EXSTYLE,
            ((ex | WS_EX_TOOLWINDOW) & !WS_EX_APPWINDOW) as isize,
        );
        SetWindowPos(
            h(hwnd),
            HWND_BOTTOM,
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
        );
        true
    }
}

/// Shows a widget without taking the focus from the app the user is in. Tauri's show() activates
/// the window, so widgets are never shown with it (ADR-0010).
pub fn show_no_activate(hwnd: Hwnd) {
    unsafe {
        ShowWindow(h(hwnd), SW_SHOWNOACTIVATE);
    }
}

/// Hides a window that show_no_activate showed. Tauri's hide() is a no-op for one Tauri still
/// thinks is hidden (built with visible(false) and shown here), so its pair is hidden here too.
pub fn hide_now(hwnd: Hwnd) {
    unsafe {
        ShowWindow(h(hwnd), SW_HIDE);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_held_window_goes_directly_above_the_highest_scene_window_and_under_every_app() {
        let (prompt, scene, body, app) = (0x70, 0x71, 0x72, 0x73);
        // The body the scene owns is above the scene: it is the highest of the pinned windows.
        assert_eq!(highest(&[(scene, 40), (body, 39)]), Some(body));
        assert_eq!(highest(&[]), None);
        // An app just above it: the prompt goes just below that app, so directly above the body.
        assert_eq!(hold_after(app, false, prompt), Some(app));
        // Already there, nothing above, or a topmost window above (the taskbar): out of the
        // topmost band, the prompt is right above the body already.
        assert_eq!(hold_after(prompt, false, prompt), None);
        assert_eq!(hold_after(0, false, prompt), None);
        assert_eq!(hold_after(app, true, prompt), None);
    }

    #[test]
    fn while_the_hub_is_open_the_scenes_other_windows_follow_it_to_the_bottom_and_nothing_back() {
        let (scene, hub, kept, card) = (0x50, 0x51, 0x52, 0x53);
        let pinned = [scene, hub, kept, card];
        // The open hub went to the bottom: every other pinned window goes after it, below it.
        assert_eq!(after_bottom(hub, hub, &pinned), [scene, kept, card]);
        // Those going after it send nothing in turn, so nothing goes back and forth.
        for w in [scene, kept, card] {
            assert!(after_bottom(w, hub, &pinned).is_empty());
        }
        // No hub open: each window goes to the bottom alone, as before.
        assert!(after_bottom(kept, 0, &pinned).is_empty());
        assert!(after_bottom(0, 0, &pinned).is_empty());
    }

    #[test]
    fn the_window_before_the_prompt_is_the_last_other_foreground_heard() {
        let (prompt, editor, browser) = (0x60, 0x61, 0x62);
        // The owner was in the editor, then clicked the prompt: the editor stays remembered.
        let last = keep_foreground(0, editor, prompt);
        assert_eq!(last, editor);
        assert_eq!(keep_foreground(last, prompt, prompt), editor);
        // A moment with no foreground forgets nothing; another app is the new one.
        assert_eq!(keep_foreground(editor, 0, prompt), editor);
        assert_eq!(keep_foreground(editor, browser, prompt), browser);
    }
}
