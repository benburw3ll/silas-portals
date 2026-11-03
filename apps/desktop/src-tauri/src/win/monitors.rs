// The connected monitors, from Win32: Tauri's list names monitors by \\.\DISPLAYn, which can
// change when monitors are replugged or Windows restarts. A monitor's device path names the
// panel and the port it's on, so its hash is the key layouts are saved under. Callable from any
// thread.
use windows_sys::Win32::Foundation::{LPARAM, RECT};
use windows_sys::Win32::Graphics::Gdi::{
    DISPLAY_DEVICEW, EnumDisplayDevicesW, EnumDisplayMonitors, GetMonitorInfoW, HDC, HMONITOR,
    MONITORINFO, MONITORINFOEXW,
};
use windows_sys::Win32::UI::HiDpi::{GetDpiForMonitor, MDT_EFFECTIVE_DPI};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    EDD_GET_DEVICE_INTERFACE_NAME, MONITORINFOF_PRIMARY,
};
use windows_sys::core::BOOL;

use crate::layout::{self, Monitor, Rect};

pub fn all() -> Vec<Monitor> {
    let mut found: Vec<Monitor> = Vec::new();
    unsafe {
        EnumDisplayMonitors(
            std::ptr::null_mut(),
            std::ptr::null(),
            Some(add),
            &mut found as *mut Vec<Monitor> as LPARAM,
        );
    }
    found
}

unsafe extern "system" fn add(monitor: HMONITOR, _: HDC, _: *mut RECT, data: LPARAM) -> BOOL {
    unsafe {
        let found = &mut *(data as *mut Vec<Monitor>);
        let mut info = MONITORINFOEXW {
            monitorInfo: MONITORINFO {
                cbSize: size_of::<MONITORINFOEXW>() as u32,
                ..Default::default()
            },
            ..Default::default()
        };
        if GetMonitorInfoW(monitor, &mut info.monitorInfo) == 0 {
            return 1;
        }
        let (mut dpi, mut unused) = (96, 96);
        if GetDpiForMonitor(monitor, MDT_EFFECTIVE_DPI, &mut dpi, &mut unused) != 0 {
            dpi = 96;
        }
        let name = info.szDevice;
        let id = device_path(&name).unwrap_or_else(|| text(&name));
        let i = &info.monitorInfo;
        found.push(Monitor {
            key: layout::hash(id.to_lowercase().as_bytes()),
            primary: i.dwFlags & MONITORINFOF_PRIMARY != 0,
            bounds: rect(&i.rcMonitor),
            work: rect(&i.rcWork),
            scale: f64::from(dpi) / 96.0,
        });
        1
    }
}

/// The device path of the monitor on an adapter output such as \\.\DISPLAY1.
fn device_path(output: &[u16; 32]) -> Option<String> {
    let mut device = DISPLAY_DEVICEW {
        cb: size_of::<DISPLAY_DEVICEW>() as u32,
        ..Default::default()
    };
    let ok = unsafe {
        EnumDisplayDevicesW(
            output.as_ptr(),
            0,
            &mut device,
            EDD_GET_DEVICE_INTERFACE_NAME,
        )
    };
    let path = text(&device.DeviceID);
    (ok != 0 && !path.is_empty()).then_some(path)
}

fn text(wide: &[u16]) -> String {
    let end = wide.iter().position(|&c| c == 0).unwrap_or(wide.len());
    String::from_utf16_lossy(&wide[..end])
}

fn rect(r: &RECT) -> Rect {
    Rect {
        x: r.left,
        y: r.top,
        width: r.right - r.left,
        height: r.bottom - r.top,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_monitor_has_a_key_a_scale_and_a_work_area_inside_it() {
        let monitors = all();
        assert!(!monitors.is_empty(), "no monitors found");
        assert_eq!(monitors.iter().filter(|m| m.primary).count(), 1);
        for m in &monitors {
            assert_eq!(m.key.len(), 16);
            assert!(m.scale >= 1.0);
            let (b, w) = (m.bounds, m.work);
            assert!(w.x >= b.x && w.y >= b.y && w.width <= b.width && w.height <= b.height);
        }
    }
}
