// Read-only probes for the self-test (selftest.rs), plus the two things a misbehaving caller
// might do to a widget, so the test can check the subclass undoes them, and a stand-in for the
// end of a drag.
use std::ffi::c_void;

use windows_sys::Win32::Foundation::{CloseHandle, HWND, RECT};
use windows_sys::Win32::Graphics::Dwm::{DWMWA_CLOAKED, DwmGetWindowAttribute};
use windows_sys::Win32::System::Threading::{
    OpenProcess, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW,
};
use windows_sys::Win32::UI::HiDpi::GetDpiForWindow;
use windows_sys::Win32::UI::WindowsAndMessaging::{
    GW_HWNDNEXT, GW_OWNER, GWL_EXSTYLE, GetClassNameW, GetWindow, GetWindowLongPtrW, GetWindowRect,
    GetWindowThreadProcessId, HWND_TOP, IsIconic, IsWindowVisible, SWP_NOACTIVATE, SWP_NOMOVE,
    SWP_NOSIZE, SWP_NOZORDER, SendMessageW, SetWindowLongPtrW, SetWindowPos, WM_EXITSIZEMOVE,
    WS_EX_APPWINDOW, WS_EX_TOOLWINDOW,
};

use super::{Hwnd, h};

/// What a misbehaving caller might do: raise the window to the top of the z-order.
pub fn raise_to_top(hwnd: Hwnd) {
    unsafe {
        SetWindowPos(h(hwnd), HWND_TOP, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE);
    }
}

/// What a misbehaving caller might do: turn the window back into a taskbar/Alt+Tab window.
pub fn make_app_window(hwnd: Hwnd) {
    unsafe {
        let ex = GetWindowLongPtrW(h(hwnd), GWL_EXSTYLE) as u32;
        SetWindowLongPtrW(
            h(hwnd),
            GWL_EXSTYLE,
            ((ex | WS_EX_APPWINDOW) & !WS_EX_TOOLWINDOW) as isize,
        );
    }
}

/// What the end of a user's drag looks like to the window: it moves, then the move loop ends.
/// Not on the window's own thread: the move is sent to it and waited for.
pub fn drop_at(hwnd: Hwnd, x: i32, y: i32) {
    unsafe {
        SetWindowPos(
            h(hwnd),
            std::ptr::null_mut(),
            x,
            y,
            0,
            0,
            SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE,
        );
        SendMessageW(h(hwnd), WM_EXITSIZEMOVE, 0, 0);
    }
}

/// Where the window is, in physical pixels.
pub fn position(hwnd: Hwnd) -> (i32, i32) {
    let mut r = RECT::default();
    unsafe { GetWindowRect(h(hwnd), &mut r) };
    (r.left, r.top)
}

fn ex_style(hwnd: Hwnd) -> u32 {
    unsafe { GetWindowLongPtrW(h(hwnd), GWL_EXSTYLE) as u32 }
}

/// The window that owns this one (0: none), as the scene owns its focus window and in-gate hub.
pub fn owner(hwnd: Hwnd) -> Hwnd {
    // SAFETY: reads a handle only.
    unsafe { GetWindow(h(hwnd), GW_OWNER) as Hwnd }
}

pub fn is_tool_window(hwnd: Hwnd) -> bool {
    ex_style(hwnd) & WS_EX_TOOLWINDOW != 0
}

pub fn is_app_window(hwnd: Hwnd) -> bool {
    ex_style(hwnd) & WS_EX_APPWINDOW != 0
}

pub fn is_visible(hwnd: Hwnd) -> bool {
    unsafe { IsWindowVisible(h(hwnd)) != 0 }
}

pub fn dpi(hwnd: Hwnd) -> u32 {
    unsafe { GetDpiForWindow(h(hwnd)) }
}

fn is_cloaked(hwnd: HWND) -> bool {
    let mut cloaked: u32 = 0;
    let hr = unsafe {
        DwmGetWindowAttribute(
            hwnd,
            DWMWA_CLOAKED as u32,
            &mut cloaked as *mut u32 as *mut c_void,
            size_of::<u32>() as u32,
        )
    };
    hr >= 0 && cloaked != 0
}

fn has_area(hwnd: HWND) -> bool {
    let mut r = RECT {
        left: 0,
        top: 0,
        right: 0,
        bottom: 0,
    };
    unsafe { GetWindowRect(hwnd, &mut r) != 0 && r.right > r.left && r.bottom > r.top }
}

/// Roughly the shell's own rule (Raymond Chen's): visible, not cloaked, and either marked as an
/// app window or an unowned window that is not a tool window.
pub fn in_alt_tab(hwnd: Hwnd) -> bool {
    let w = h(hwnd);
    let ex = ex_style(hwnd);
    let owner = unsafe { GetWindow(w, GW_OWNER) };
    is_visible(hwnd)
        && !is_cloaked(w)
        && (ex & WS_EX_APPWINDOW != 0 || (ex & WS_EX_TOOLWINDOW == 0 && owner.is_null()))
}

fn class_of(hwnd: HWND) -> String {
    let mut buf = [0u16; 256];
    let n = unsafe { GetClassNameW(hwnd, buf.as_mut_ptr(), buf.len() as i32) };
    String::from_utf16_lossy(&buf[..n.max(0) as usize])
}

fn exe_of(hwnd: HWND) -> String {
    let mut pid: u32 = 0;
    unsafe { GetWindowThreadProcessId(hwnd, &mut pid) };
    let process = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
    if process.is_null() {
        return format!("pid {pid}");
    }
    let mut buf = [0u16; 1024];
    let mut len = buf.len() as u32;
    let ok = unsafe {
        QueryFullProcessImageNameW(process, PROCESS_NAME_WIN32, buf.as_mut_ptr(), &mut len)
    };
    unsafe { CloseHandle(process) };
    if ok == 0 {
        return format!("pid {pid}");
    }
    let path = String::from_utf16_lossy(&buf[..len as usize]);
    path.rsplit('\\').next().unwrap_or(&path).to_string()
}

/// The visible, on-screen windows below this one in the z-order, as "exe:class" (never titles,
/// which can hold anything). Windows in `skip` (the other widgets) are left out.
pub fn visible_below(hwnd: Hwnd, skip: &[Hwnd]) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = unsafe { GetWindow(h(hwnd), GW_HWNDNEXT) };
    while !cur.is_null() {
        let visible = unsafe { IsWindowVisible(cur) != 0 && IsIconic(cur) == 0 };
        if !skip.contains(&(cur as Hwnd)) && visible && !is_cloaked(cur) && has_area(cur) {
            out.push(format!("{}:{}", exe_of(cur), class_of(cur)));
        }
        cur = unsafe { GetWindow(cur, GW_HWNDNEXT) };
    }
    out
}
