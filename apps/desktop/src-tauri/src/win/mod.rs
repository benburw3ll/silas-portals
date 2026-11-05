// The Win32 parts of the shell. Window handles cross threads as isize, because HWND is a raw
// pointer (not Send).
pub mod focus;
pub mod job;
pub mod monitors;
pub mod probe;
pub mod random;
pub mod run_key;
pub mod subclass;

use windows_sys::Win32::Foundation::HWND;
use windows_sys::Win32::UI::WindowsAndMessaging::{MB_ICONERROR, MB_OK, MessageBoxW};

pub type Hwnd = isize;

fn h(hwnd: Hwnd) -> HWND {
    hwnd as HWND
}

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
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
