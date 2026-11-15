// Keeps a widget window a desktop widget (ADR-0010): out of the taskbar, Alt+Tab and Task View,
// and below every other window. Tauri's own flags (skip_taskbar, always_on_bottom) don't stick on
// Windows, so a window subclass enforces both on every change, whoever makes it. The self-test
// (selftest.rs) is this module's check; rerun it after any change here or a Windows update.
// It also tells the shell when a drag ends and when the monitors change (Event).
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::Sender;

use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows_sys::Win32::UI::Shell::{DefSubclassProc, SetWindowSubclass};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    GWL_EXSTYLE, GetWindowLongPtrW, HWND_BOTTOM, PostMessageW, SPI_SETWORKAREA, STYLESTRUCT,
    SW_HIDE, SW_SHOWNOACTIVATE, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER,
    SetWindowLongPtrW, SetWindowPos, ShowWindow, WINDOWPOS, WM_ACTIVATE, WM_APP, WM_DISPLAYCHANGE,
    WM_EXITSIZEMOVE, WM_SETTINGCHANGE, WM_STYLECHANGING, WM_WINDOWPOSCHANGED, WM_WINDOWPOSCHANGING,
    WS_EX_APPWINDOW, WS_EX_TOOLWINDOW,
};

use super::{Hwnd, h};

const SUBCLASS_ID: usize = 0x5742;
/// Posted to a widget to put it back at the bottom once the current change has finished.
const WM_REBOTTOM: u32 = WM_APP + 0x57;
/// Set while a widget moves itself to the bottom, so that move doesn't post another one. Every
/// widget window belongs to the main thread, so one flag covers them all.
static REBOTTOMING: AtomicBool = AtomicBool::new(false);

/// What widget windows tell the shell (windows.rs).
pub enum Event {
    /// A drag of this widget ended.
    Moved(Hwnd),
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
            // Every move, resize, show or activation keeps the window at the bottom.
            WM_WINDOWPOSCHANGING => {
                let p = &mut *(lparam as *mut WINDOWPOS);
                p.hwndInsertAfter = HWND_BOTTOM;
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
                return 0;
            }
            WM_EXITSIZEMOVE => send(Event::Moved(hwnd as Hwnd)),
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

/// Sends a widget to the bottom once the messages already queued on its thread have run: the
/// re-bottom step above, asked for by the shell. windows.rs sends every other widget there after
/// one grew, so the grown one ends up above them, while all of them stay below every other app.
/// Every request goes to HWND_BOTTOM, so WM_WINDOWPOSCHANGING above has nothing to undo.
pub fn rebottom_later(hwnd: Hwnd) {
    unsafe {
        PostMessageW(h(hwnd), WM_REBOTTOM, 0, 0);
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
