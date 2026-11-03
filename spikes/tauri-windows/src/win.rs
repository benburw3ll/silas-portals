// The Win32 part of the spike: a window subclass that keeps widget windows out of Alt+Tab, Task View
// and the taskbar and pinned below every other window, plus read-only probes for the self-test.
// Handles cross threads as isize because HWND is a raw pointer (not Send).
use std::ffi::c_void;
use std::sync::atomic::{AtomicBool, Ordering};

use windows_sys::Win32::Foundation::{CloseHandle, HWND, LPARAM, LRESULT, RECT, WPARAM};
use windows_sys::Win32::Graphics::Dwm::{DWMWA_CLOAKED, DwmGetWindowAttribute};
use windows_sys::Win32::System::Threading::{
    AttachThreadInput, GetCurrentThreadId, OpenProcess, PROCESS_NAME_WIN32,
    PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW,
};
use windows_sys::Win32::UI::HiDpi::GetDpiForWindow;
use windows_sys::Win32::UI::Shell::{DefSubclassProc, SetWindowSubclass};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    GW_HWNDNEXT, GW_OWNER, GWL_EXSTYLE, GetClassNameW, GetForegroundWindow, GetWindow,
    GetWindowLongPtrW, GetWindowRect, GetWindowThreadProcessId, HWND_BOTTOM, HWND_TOP, IsIconic,
    IsWindowVisible, PostMessageW, STYLESTRUCT, SW_SHOWNOACTIVATE, SWP_NOACTIVATE, SWP_NOMOVE,
    SWP_NOSIZE, SWP_NOZORDER, SetForegroundWindow, SetWindowLongPtrW, SetWindowPos, ShowWindow,
    WINDOWPOS, WM_ACTIVATE,
    WM_APP, WM_STYLECHANGING, WM_WINDOWPOSCHANGED, WM_WINDOWPOSCHANGING, WS_EX_APPWINDOW,
    WS_EX_TOOLWINDOW,
};

pub type Hwnd = isize;

const SUBCLASS_ID: usize = 0x5742;
/// Posted to a widget to put it back at the bottom once the current change has finished.
const WM_REBOTTOM: u32 = WM_APP + 0x57;
/// Set while the widget moves itself to the bottom, so that move doesn't post another one.
static REBOTTOMING: AtomicBool = AtomicBool::new(false);

/// WB_SPIKE_NO_REBOTTOM=1 turns the after-the-fact safeguard off, to see whether it is needed.
fn rebottom_enabled() -> bool {
    static ENABLED: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *ENABLED.get_or_init(|| std::env::var("WB_SPIKE_NO_REBOTTOM").is_err())
}

fn h(hwnd: Hwnd) -> HWND {
    hwnd as HWND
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
            // Every move, resize, show or activation keeps the window at the bottom of the z-order.
            WM_WINDOWPOSCHANGING => {
                let p = &mut *(lparam as *mut WINDOWPOS);
                p.hwndInsertAfter = HWND_BOTTOM;
                p.flags &= !SWP_NOZORDER;
            }
            // Some paths (activation refused by the foreground lock, for one) still leave the
            // window higher up. Afterwards, go back to the bottom, once the change has finished.
            WM_WINDOWPOSCHANGED | WM_ACTIVATE if !REBOTTOMING.load(Ordering::Relaxed) && rebottom_enabled() => {
                PostMessageW(hwnd, WM_REBOTTOM, 0, 0);
            }
            WM_REBOTTOM => {
                REBOTTOMING.store(true, Ordering::Relaxed);
                SetWindowPos(hwnd, HWND_BOTTOM, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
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

/// Shows the window without taking the focus from the app the user is in (Tauri's show() activates).
pub fn show_no_activate(hwnd: Hwnd) {
    unsafe {
        ShowWindow(h(hwnd), SW_SHOWNOACTIVATE);
    }
}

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

/// Activates the window even when Windows' foreground lock would refuse (the user typed or clicked
/// recently), by attaching to the foreground thread's input first: what a user's click does.
pub fn force_foreground(hwnd: Hwnd) -> bool {
    unsafe {
        let fg = GetForegroundWindow();
        let fg_thread = GetWindowThreadProcessId(fg, std::ptr::null_mut());
        let me = GetCurrentThreadId();
        let attached = fg_thread != 0 && fg_thread != me && AttachThreadInput(me, fg_thread, 1) != 0;
        SetForegroundWindow(h(hwnd));
        if attached {
            AttachThreadInput(me, fg_thread, 0);
        }
        GetForegroundWindow() as Hwnd == hwnd
    }
}

pub fn foreground() -> Hwnd {
    unsafe { GetForegroundWindow() as Hwnd }
}

pub fn ex_style(hwnd: Hwnd) -> u32 {
    unsafe { GetWindowLongPtrW(h(hwnd), GWL_EXSTYLE) as u32 }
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
    let mut r = RECT { left: 0, top: 0, right: 0, bottom: 0 };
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
    let ok = unsafe { QueryFullProcessImageNameW(process, PROCESS_NAME_WIN32, buf.as_mut_ptr(), &mut len) };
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
