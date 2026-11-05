// Values under HKCU\Software\Microsoft\Windows\CurrentVersion\Run, the per-user "start at login"
// list that the autostart plugin writes. Only for carrying an entry over from an old app name.
use windows_sys::Win32::Foundation::ERROR_SUCCESS;
use windows_sys::Win32::System::Registry::{
    HKEY_CURRENT_USER, RRF_RT_ANY, RegDeleteKeyValueW, RegGetValueW,
};

use super::wide;

const RUN_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";

/// True if the Run list has a value with this name.
pub fn exists(name: &str) -> bool {
    let (key, name) = (wide(RUN_KEY), wide(name));
    unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            key.as_ptr(),
            name.as_ptr(),
            RRF_RT_ANY,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        ) == ERROR_SUCCESS
    }
}

/// Removes the value with this name from the Run list; true if it was there.
pub fn remove(name: &str) -> bool {
    let (key, name) = (wide(RUN_KEY), wide(name));
    unsafe { RegDeleteKeyValueW(HKEY_CURRENT_USER, key.as_ptr(), name.as_ptr()) == ERROR_SUCCESS }
}
