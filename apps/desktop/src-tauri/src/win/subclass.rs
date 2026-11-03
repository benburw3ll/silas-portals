// Keeps a widget window a desktop widget (ADR-0010): out of the taskbar, Alt+Tab and Task View,
// and below every other window. Tauri's own flags (skip_taskbar, always_on_bottom) don't stick on
// Windows, so a window subclass enforces both on every change, whoever makes it. The self-test
// (selftest.rs) is this module's check; rerun it after any change here or a Windows update.
use std::sync::atomic::{AtomicBool, Ordering};

use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows_sys::Win32::UI::Shell::{DefSubclassProc, SetWindowSubclass};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    GWL_EXSTYLE, GetWindowLongPtrW, HWND_BOTTOM, PostMessageW, STYLESTRUCT, SW_SHOWNOACTIVATE,
    SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER, SetWindowLongPtrW, SetWindowPos,
    ShowWindow, WINDOWPOS, WM_ACTIVATE, WM_APP, WM_STYLECHANGING, WM_WINDOWPOSCHANGED,
    WM_WINDOWPOSCHANGING, WS_EX_APPWINDOW, WS_EX_TOOLWINDOW,
};

use super::{Hwnd, h};

const SUBCLASS_ID: usize = 0x5742;
/// Posted to a widget to put it back at the bottom once the current change has finished.
const WM_REBOTTOM: u32 = WM_APP + 0x57;
/// Set while a widget moves itself to the bottom, so that move doesn't post another one. Every
/// widget window belongs to the main thread, so one flag covers them all.
static REBOTTOMING: AtomicBool = AtomicBool::new(false);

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

/// Shows a widget without taking the focus from the app the user is in. Tauri's show() activates
/// the window, so widgets are never shown with it (ADR-0010).
pub fn show_no_activate(hwnd: Hwnd) {
    unsafe {
        ShowWindow(h(hwnd), SW_SHOWNOACTIVATE);
    }
}
