// Window regions for the desktop scene (ADR-0030, decision 1): on these windows a transparent
// pixel never passes a click through, so the scene window and a body in the ring take only the
// shapes layout.rs computes, and the desktop under the rest keeps its clicks. Regions are in
// physical pixels from the window's top-left. Call from the thread that owns the window.
use windows_sys::Win32::Foundation::RECT;
use windows_sys::Win32::Graphics::Gdi::{
    CombineRgn, CreateEllipticRgn, CreateRectRgn, DeleteObject, GetWindowRgn, GetWindowRgnBox,
    HRGN, PtInRegion, RGN_ERROR, RGN_OR, SetWindowRgn,
};

use super::{Hwnd, h};
use crate::layout::scene::Shape;

/// Gives the window the union of the shapes as its region. Whether it was set.
pub fn set(hwnd: Hwnd, shapes: &[Shape]) -> bool {
    // SAFETY: plain GDI calls on regions this function owns until SetWindowRgn takes the union.
    unsafe {
        let union: HRGN = CreateRectRgn(0, 0, 0, 0);
        if union.is_null() {
            return false;
        }
        for shape in shapes {
            let part = match shape {
                Shape::Ellipse(r) => CreateEllipticRgn(r.x, r.y, r.x + r.width, r.y + r.height),
                Shape::Rect(r) => CreateRectRgn(r.x, r.y, r.x + r.width, r.y + r.height),
            };
            if !part.is_null() {
                CombineRgn(union, union, part, RGN_OR);
                DeleteObject(part);
            }
        }
        // On success the window owns the region; on failure it is still ours to free.
        if SetWindowRgn(h(hwnd), union, 1) == 0 {
            DeleteObject(union);
            return false;
        }
        true
    }
}

/// Takes the region away: the whole window takes clicks again (the fallback page).
pub fn clear(hwnd: Hwnd) -> bool {
    // SAFETY: a null region removes the window's region.
    unsafe { SetWindowRgn(h(hwnd), std::ptr::null_mut(), 1) != 0 }
}

/// Whether the window has a region (the self-test).
pub fn has(hwnd: Hwnd) -> bool {
    let mut r = RECT {
        left: 0,
        top: 0,
        right: 0,
        bottom: 0,
    };
    // SAFETY: reads the region's bounding box into a local.
    unsafe { GetWindowRgnBox(h(hwnd), &mut r) != RGN_ERROR }
}

/// Whether the window's region holds a point, in physical pixels from its top-left (the
/// self-test: the ring at idle while the hub screen is open, ADR-0031).
pub fn contains(hwnd: Hwnd, x: i32, y: i32) -> bool {
    // SAFETY: a copy of the window's region into one this function owns and frees.
    unsafe {
        let copy: HRGN = CreateRectRgn(0, 0, 0, 0);
        if copy.is_null() {
            return false;
        }
        let inside = GetWindowRgn(h(hwnd), copy) != RGN_ERROR && PtInRegion(copy, x, y) != 0;
        DeleteObject(copy);
        inside
    }
}
