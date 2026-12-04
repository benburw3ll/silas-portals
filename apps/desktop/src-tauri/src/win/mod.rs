// The Win32 parts of the shell. Window handles cross threads as isize, because HWND is a raw
// pointer (not Send).
pub mod capture;
pub mod focus;
pub mod idle;
pub mod job;
pub mod monitors;
pub mod probe;
pub mod random;
pub mod region;
pub mod run_key;
pub mod subclass;

use windows_sys::Win32::Foundation::HWND;
use windows_sys::Win32::UI::HiDpi::{GetDpiForSystem, GetSystemMetricsForDpi};
use windows_sys::Win32::UI::Shell::ShellExecuteW;
use windows_sys::Win32::UI::WindowsAndMessaging::{
    FindWindowW, GWL_EXSTYLE, GetWindowLongPtrW, IsWindow, MB_ICONERROR, MB_OK, MessageBoxW,
    SM_CXSMICON, SMTO_NORMAL, SW_SHOWNORMAL, SendMessageTimeoutW, SetWindowLongPtrW, WM_NULL,
    WS_EX_APPWINDOW, WS_EX_TOOLWINDOW,
};

pub type Hwnd = isize;

fn h(hwnd: Hwnd) -> HWND {
    hwnd as HWND
}

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

/// Whether the window of this class and title, of any program, takes a message within `ms`. One
/// that isn't there, or goes meanwhile, has nothing to answer: true.
pub fn answers(class: &str, title: &str, ms: u32) -> bool {
    let (class, title) = (wide(class), wide(title));
    unsafe {
        let w = FindWindowW(class.as_ptr(), title.as_ptr());
        w.is_null()
            || SendMessageTimeoutW(w, WM_NULL, 0, 0, SMTO_NORMAL, ms, std::ptr::null_mut()) != 0
            || IsWindow(w) == 0
    }
}

/// For errors before there is any window or log to show them in.
pub fn error_box(title: &str, text: &str) {
    let (title, text) = (wide(title), wide(text));
    unsafe {
        MessageBoxW(
            std::ptr::null_mut(),
            text.as_ptr(),
            title.as_ptr(),
            MB_OK | MB_ICONERROR,
        );
    }
}

/// Opens an https address in the default browser (a body's outside link, #949), through the
/// shell's file associations. The caller has checked the scheme. On the main thread, which has
/// COM, as ShellExecuteW wants. Whether Windows took it.
pub fn open_in_browser(url: &str) -> bool {
    let (verb, url) = (wide("open"), wide(url));
    let done = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            verb.as_ptr(),
            url.as_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            SW_SHOWNORMAL,
        )
    };
    // Above 32 is success (ShellExecuteW's documented answer).
    done as isize > 32
}

/// Makes a window a tool window, out of the taskbar and Alt+Tab, once it is shown (the finding
/// box, #505). Main thread only. Whether it took.
pub fn tool_window(hwnd: Hwnd) -> bool {
    unsafe {
        let ex = GetWindowLongPtrW(h(hwnd), GWL_EXSTYLE) as u32;
        let tool = (ex | WS_EX_TOOLWINDOW) & !WS_EX_APPWINDOW;
        SetWindowLongPtrW(h(hwnd), GWL_EXSTYLE, tool as isize);
        GetWindowLongPtrW(h(hwnd), GWL_EXSTYLE) as u32 & WS_EX_TOOLWINDOW != 0
    }
}

/// A small icon's size at the system's scale, such as the tray's: 16 px at 100%, 24 at 150%.
pub fn small_icon_size() -> u32 {
    let px = unsafe { GetSystemMetricsForDpi(SM_CXSMICON, GetDpiForSystem()) };
    u32::try_from(px).ok().filter(|&n| n > 0).unwrap_or(16)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_small_icon_is_at_least_16_px() {
        assert!(small_icon_size() >= 16);
    }
}
