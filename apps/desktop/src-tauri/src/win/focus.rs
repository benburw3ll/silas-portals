// Focus. Windows refuses SetForegroundWindow from a background process right after the user
// typed or clicked somewhere else (the foreground lock), so bringing the hub forward, or the
// self-test's simulated click, attaches to the foreground thread's input first, as a click does.
use windows_sys::Win32::Foundation::CloseHandle;
use windows_sys::Win32::System::Threading::{
    AttachThreadInput, GetCurrentProcessId, GetCurrentThreadId, OpenProcess, PROCESS_NAME_WIN32,
    PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    GUITHREADINFO, GetClassNameW, GetForegroundWindow, GetGUIThreadInfo, GetWindowThreadProcessId,
    IsWindow, SetForegroundWindow,
};

use super::{Hwnd, h};

pub fn foreground() -> Hwnd {
    unsafe { GetForegroundWindow() as Hwnd }
}

/// Whether a window handle still names a window (the prompt gives the focus back only to one
/// that does, #974).
pub fn exists(hwnd: Hwnd) -> bool {
    hwnd != 0 && unsafe { IsWindow(h(hwnd)) != 0 }
}

/// Whether a window belongs to this process: one of the shell's own windows.
pub fn is_ours(hwnd: Hwnd) -> bool {
    let mut pid = 0u32;
    // SAFETY: reads the window's process id into a local.
    hwnd != 0
        && unsafe {
            GetWindowThreadProcessId(h(hwnd), &mut pid) != 0 && pid == GetCurrentProcessId()
        }
}

/// A window as the self-test may name it (#997): its class and its owner process's file name, never
/// its title or path. Either is empty when Windows can't say.
pub fn class_and_process(hwnd: Hwnd) -> (String, String) {
    if hwnd == 0 {
        return (String::new(), String::new());
    }
    // SAFETY: each call writes into a local buffer of the length it is given; the process handle
    // is closed before returning.
    unsafe {
        let mut class = [0u16; 256];
        let n = GetClassNameW(h(hwnd), class.as_mut_ptr(), class.len() as i32);
        let class = String::from_utf16_lossy(&class[..usize::try_from(n).unwrap_or(0)]);
        let mut pid = 0u32;
        GetWindowThreadProcessId(h(hwnd), &mut pid);
        let mut process = String::new();
        let handle = if pid == 0 {
            std::ptr::null_mut()
        } else {
            OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid)
        };
        if !handle.is_null() {
            let mut path = [0u16; 1024];
            let mut len = path.len() as u32;
            if QueryFullProcessImageNameW(handle, PROCESS_NAME_WIN32, path.as_mut_ptr(), &mut len)
                != 0
            {
                let path = String::from_utf16_lossy(&path[..len as usize]);
                process = path.rsplit('\\').next().unwrap_or_default().to_string();
            }
            CloseHandle(handle);
        }
        (class, process)
    }
}

/// The thread that holds the keyboard focus in the foreground window, else 0. A page with the
/// focus holds it in its WebView's own process, not in the thread of the window around it.
fn focus_thread() -> u32 {
    unsafe {
        let mut info: GUITHREADINFO = std::mem::zeroed();
        info.cbSize = std::mem::size_of::<GUITHREADINFO>() as u32;
        if GetGUIThreadInfo(0, &mut info) == 0 || info.hwndFocus as Hwnd == 0 {
            return 0;
        }
        GetWindowThreadProcessId(info.hwndFocus, std::ptr::null_mut())
    }
}

/// Makes the window the foreground window, even past the foreground lock. Must run on the thread
/// that owns the window. Returns whether it worked.
///
/// It attaches to the foreground window's thread and to the thread that holds the keyboard there.
/// The second matters when one of the shell's own windows is in front with the focus in its page
/// (the prompt, #974): the last key went to the WebView's process, so Windows does not count the
/// shell as the foreground process and refuses to hand the foreground on.
pub fn force_foreground(hwnd: Hwnd) -> bool {
    unsafe {
        let fg = GetForegroundWindow();
        let me = GetCurrentThreadId();
        let threads = [
            GetWindowThreadProcessId(fg, std::ptr::null_mut()),
            focus_thread(),
        ];
        let mut attached = [0u32; 2];
        for (i, t) in threads.into_iter().enumerate() {
            let again = i == 1 && t == threads[0];
            if t != 0 && t != me && !again && AttachThreadInput(me, t, 1) != 0 {
                attached[i] = t;
            }
        }
        SetForegroundWindow(h(hwnd));
        for t in attached.into_iter().filter(|t| *t != 0) {
            AttachThreadInput(me, t, 0);
        }
        GetForegroundWindow() as Hwnd == hwnd
    }
}
