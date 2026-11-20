// Keeps a widget window a desktop widget (ADR-0010): out of the taskbar, Alt+Tab and Task View,
// and below every other window. Tauri's own flags (skip_taskbar, always_on_bottom) don't stick on
// Windows, so a window subclass enforces both on every change, whoever makes it. The self-test
// (selftest.rs) is this module's check; rerun it after any change here or a Windows update.
// It also tells the shell when the monitors change (Event).
// While the scene's hub is open, every other pinned window goes right below it instead of to the
// bottom, so no tile, kept body or the console ever covers the hub screen (#748).
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, AtomicIsize, Ordering};
use std::sync::mpsc::Sender;

use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows_sys::Win32::UI::Shell::{DefSubclassProc, SetWindowSubclass};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    GWL_EXSTYLE, GetWindowLongPtrW, HWND_BOTTOM, IsWindow, PostMessageW, SPI_SETWORKAREA,
    STYLESTRUCT, SW_HIDE, SW_SHOWNOACTIVATE, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER,
    SetWindowLongPtrW, SetWindowPos, ShowWindow, WINDOWPOS, WM_ACTIVATE, WM_APP, WM_DISPLAYCHANGE,
    WM_NCDESTROY, WM_SETTINGCHANGE, WM_STYLECHANGING, WM_WINDOWPOSCHANGED, WM_WINDOWPOSCHANGING,
    WS_EX_APPWINDOW, WS_EX_TOOLWINDOW,
};

use super::{Hwnd, h};

const SUBCLASS_ID: usize = 0x5742;
/// Posted to a widget to put it back at the bottom once the current change has finished.
const WM_REBOTTOM: u32 = WM_APP + 0x57;
/// Set while a widget moves itself to the bottom, so that move doesn't post another one. Every
/// widget window belongs to the main thread, so one flag covers them all.
static REBOTTOMING: AtomicBool = AtomicBool::new(false);
/// The scene's hub while it is open (set_hub), else 0; cleared when its window is destroyed.
static HUB: AtomicIsize = AtomicIsize::new(0);
/// Every window pinned here and not yet destroyed: each goes back below the hub after the hub
/// itself goes back to the bottom.
static PINNED: Mutex<Vec<Hwnd>> = Mutex::new(Vec::new());

/// Where a pinned window goes in the z-order (#748): right below the scene's hub while the hub is
/// open and still a window, else the bottom. The hub itself always goes to the bottom, so other
/// apps' windows still cover it, and the scene's other windows then go below it again.
fn insert_after(window: Hwnd, hub: Hwnd, hub_is_window: bool) -> Hwnd {
    if hub != 0 && window != hub && hub_is_window {
        hub
    } else {
        HWND_BOTTOM as Hwnd
    }
}

/// insert_after for `window`, against the hub there is now.
fn place_of(window: Hwnd) -> HWND {
    let hub = HUB.load(Ordering::Relaxed);
    // SAFETY: IsWindow takes any handle, a stale one included.
    let alive = hub != 0 && unsafe { IsWindow(h(hub)) } != 0;
    h(insert_after(window, hub, alive))
}

/// Posts WM_REBOTTOM to every pinned window but `except`: each goes back to its place.
fn rebottom_others(except: Hwnd) {
    let pinned = PINNED.lock().unwrap_or_else(|e| e.into_inner()).clone();
    for w in pinned.into_iter().filter(|w| *w != except) {
        unsafe {
            PostMessageW(h(w), WM_REBOTTOM, 0, 0);
        }
    }
}

/// The scene's hub opened (scene.rs, enter), pinned already: the scene's other windows go below
/// it now, and after every change of theirs until it is destroyed.
pub fn set_hub(hwnd: Hwnd) {
    HUB.store(hwnd, Ordering::Relaxed);
    rebottom_others(hwnd);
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
        match msg {
            // Whoever changes the extended style (tao on show/hide, or anything else), the window
            // stays a tool window: no taskbar button, not in Alt+Tab or Task View.
            WM_STYLECHANGING if wparam as i32 == GWL_EXSTYLE => {
                let s = &mut *(lparam as *mut STYLESTRUCT);
                s.styleNew = (s.styleNew | WS_EX_TOOLWINDOW) & !WS_EX_APPWINDOW;
            }
            // Every move, resize, show or activation keeps the window at the bottom (below the
            // scene's hub while it is open).
            WM_WINDOWPOSCHANGING => {
                let p = &mut *(lparam as *mut WINDOWPOS);
                p.hwndInsertAfter = place_of(hwnd as Hwnd);
                p.flags &= !SWP_NOZORDER;
            }
            // Some paths (an activation the foreground lock refused, for one) still leave the
            // window higher up. Afterwards, go back to the bottom, once the change has finished.
            // Without this, a widget raised while another app had the focus went above it in 3 of
            // 3 spike runs.
            WM_WINDOWPOSCHANGED | WM_ACTIVATE if !REBOTTOMING.load(Ordering::Relaxed) => {
                PostMessageW(hwnd, WM_REBOTTOM, 0, 0);
            }
            WM_REBOTTOM => {
                let me = hwnd as Hwnd;
                REBOTTOMING.store(true, Ordering::Relaxed);
                SetWindowPos(
                    hwnd,
                    place_of(me),
                    0,
                    0,
                    0,
                    0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
                );
                REBOTTOMING.store(false, Ordering::Relaxed);
                // The hub went to the bottom, under the scene's other windows: they go below it.
                if me == HUB.load(Ordering::Relaxed) {
                    rebottom_others(me);
                }
                return 0;
            }
            WM_NCDESTROY => {
                let me = hwnd as Hwnd;
                PINNED
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .retain(|w| *w != me);
                let _ = HUB.compare_exchange(me, 0, Ordering::Relaxed, Ordering::Relaxed);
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
            place_of(hwnd),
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
    fn while_the_hub_is_open_every_other_scene_window_goes_below_it_and_the_hub_to_the_bottom() {
        let bottom = HWND_BOTTOM as Hwnd;
        let (hub, kept, scene) = (0x51, 0x52, 0x53);
        // The hub open: a kept body and the scene window go right below it.
        assert_eq!(insert_after(kept, hub, true), hub);
        assert_eq!(insert_after(scene, hub, true), hub);
        // The hub itself stays at the bottom of everything else on the desktop.
        assert_eq!(insert_after(hub, hub, true), bottom);
        // No hub, or one that is no longer a window: the bottom, as before.
        assert_eq!(insert_after(kept, 0, false), bottom);
        assert_eq!(insert_after(kept, hub, false), bottom);
    }
}
