// The Win32 reads behind the PC activity sampler (activity.rs, #510): the foreground window's
// executable file name and title, whether the session is locked, and the time since the last
// input. Nothing more: no keystrokes, no input contents, no screen. None needs admin rights.
use windows_sys::Win32::Foundation::CloseHandle;
use windows_sys::Win32::System::RemoteDesktop::{
    WTS_CURRENT_SERVER_HANDLE, WTS_CURRENT_SESSION, WTS_SESSIONSTATE_LOCK, WTSFreeMemory,
    WTSINFOEXW, WTSQuerySessionInformationW, WTSSessionInfoEx,
};
use windows_sys::Win32::System::SystemInformation::GetTickCount;
use windows_sys::Win32::System::Threading::{
    OpenProcess, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW,
};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    GetForegroundWindow, GetWindowThreadProcessId, InternalGetWindowText,
};

/// The most of a name or a title kept, in characters: what core takes (its contract's limits).
const MAX_EXE: usize = 128;
const MAX_TITLE: usize = 300;

/// The foreground window's executable file name, without its folder; none with no foreground
/// window, or one whose process can't be opened for its name.
pub fn foreground_exe() -> Option<String> {
    unsafe {
        let hwnd = GetForegroundWindow();
        if hwnd.is_null() {
            return None;
        }
        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, &mut pid);
        if pid == 0 {
            return None;
        }
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if process.is_null() {
            return None;
        }
        let mut buf = [0u16; 1024];
        let mut len = buf.len() as u32;
        let ok =
            QueryFullProcessImageNameW(process, PROCESS_NAME_WIN32, buf.as_mut_ptr(), &mut len)
                != 0;
        CloseHandle(process);
        if !ok {
            return None;
        }
        file_name(&String::from_utf16_lossy(
            &buf[..(len as usize).min(buf.len())],
        ))
    }
}

/// The last part of a path, cut to what core takes; none when empty.
pub fn file_name(path: &str) -> Option<String> {
    let name = path.rsplit(['\\', '/']).next()?.trim();
    (!name.is_empty()).then(|| name.chars().take(MAX_EXE).collect())
}

/// The foreground window's title, cut to what core takes; none when it has none. It reads the
/// caption Windows holds and sends the window no message, so neither a hung app nor the shell's
/// own busy UI thread can block it.
pub fn foreground_title() -> Option<String> {
    unsafe {
        let hwnd = GetForegroundWindow();
        if hwnd.is_null() {
            return None;
        }
        let mut buf = [0u16; MAX_TITLE + 1];
        let n = InternalGetWindowText(hwnd, buf.as_mut_ptr(), buf.len() as i32);
        let n = usize::try_from(n).ok().filter(|&n| n > 0)?;
        let title: String = String::from_utf16_lossy(&buf[..n.min(MAX_TITLE)])
            .chars()
            .filter(|c| !c.is_control())
            .take(MAX_TITLE)
            .collect();
        let title = title.trim();
        (!title.is_empty()).then(|| title.to_string())
    }
}

/// Whether this session is locked (Windows 10 and later). Unknown reads as unlocked.
pub fn session_locked() -> bool {
    unsafe {
        let mut info = std::ptr::null_mut();
        let mut bytes = 0u32;
        let ok = WTSQuerySessionInformationW(
            WTS_CURRENT_SERVER_HANDLE,
            WTS_CURRENT_SESSION,
            WTSSessionInfoEx,
            &mut info,
            &mut bytes,
        ) != 0;
        if !ok || info.is_null() {
            return false;
        }
        let whole = bytes as usize >= size_of::<WTSINFOEXW>();
        let ex = whole.then(|| info.cast::<WTSINFOEXW>().read_unaligned());
        WTSFreeMemory(info.cast());
        ex.is_some_and(|ex| {
            ex.Level == 1 && ex.Data.WTSInfoExLevel1.SessionFlags == WTS_SESSIONSTATE_LOCK as i32
        })
    }
}

/// Seconds since the last keyboard or mouse input in this session: the time alone, never what.
pub fn idle_seconds() -> u64 {
    idle_millis().unwrap_or(0) / 1000
}

/// Milliseconds since the last keyboard or mouse input in this session; None when Windows
/// cannot say.
pub fn idle_millis() -> Option<u64> {
    unsafe {
        let mut info = LASTINPUTINFO {
            cbSize: size_of::<LASTINPUTINFO>() as u32,
            dwTime: 0,
        };
        if GetLastInputInfo(&mut info) == 0 {
            return None;
        }
        // Both tick counts wrap every 49.7 days; the difference doesn't.
        Some(u64::from(GetTickCount().wrapping_sub(info.dwTime)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_the_file_name_alone() {
        assert_eq!(
            file_name(r"C:\Apps\Zorbulon\app-a.exe").as_deref(),
            Some("app-a.exe")
        );
        assert_eq!(file_name("app-b.exe").as_deref(), Some("app-b.exe"));
        assert_eq!(file_name(r"C:\Apps\"), None);
        assert_eq!(file_name(&"z".repeat(400)).map(|n| n.len()), Some(MAX_EXE));
    }

    #[test]
    fn reads_the_lock_and_the_idle_time_without_failing() {
        // This PC's own state: only that each read answers is checked. The foreground app and
        // its title are never read in a test.
        let _ = session_locked();
        let _ = idle_seconds();
    }
}
