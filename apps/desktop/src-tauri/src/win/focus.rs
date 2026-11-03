// Focus. Windows refuses SetForegroundWindow from a background process right after the user
// typed or clicked somewhere else (the foreground lock), so bringing the hub forward, or the
// self-test's simulated click, attaches to the foreground thread's input first, as a click does.
use windows_sys::Win32::System::Threading::{AttachThreadInput, GetCurrentThreadId};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    GetForegroundWindow, GetWindowThreadProcessId, SetForegroundWindow,
};

use super::{Hwnd, h};

pub fn foreground() -> Hwnd {
    unsafe { GetForegroundWindow() as Hwnd }
}

/// Makes the window the foreground window, even past the foreground lock. Must run on the thread
/// that owns the window. Returns whether it worked.
pub fn force_foreground(hwnd: Hwnd) -> bool {
    unsafe {
        let fg = GetForegroundWindow();
        let fg_thread = GetWindowThreadProcessId(fg, std::ptr::null_mut());
        let me = GetCurrentThreadId();
        let attached =
            fg_thread != 0 && fg_thread != me && AttachThreadInput(me, fg_thread, 1) != 0;
        SetForegroundWindow(h(hwnd));
        if attached {
            AttachThreadInput(me, fg_thread, 0);
        }
        GetForegroundWindow() as Hwnd == hwnd
    }
}
