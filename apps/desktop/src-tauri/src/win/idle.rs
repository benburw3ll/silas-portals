// The time since the owner's last input, for the console's own checks (scene.rs, show_bar): the
// time alone, never what. It needs no admin rights.
use windows_sys::Win32::System::SystemInformation::GetTickCount;
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO};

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
    fn reads_the_idle_time_without_failing() {
        // This PC's own state: only that the read answers is checked.
        let _ = idle_millis();
    }
}
