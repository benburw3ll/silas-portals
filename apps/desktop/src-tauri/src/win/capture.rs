// A picture of this shell's own windows for a finding (#505). Each window given is drawn from its
// own content through PrintWindow (PW_RENDERFULLCONTENT, which takes a WebView2 window's composed
// content), clipped to its window region, onto one transparent canvas the size of a work area,
// bottom of the z-order first. Only the handles it is given are read: never the screen, never a
// window of another app. Call it before the finding box opens, so the box is not in it.
// The finding box (finding.rs) calls it from #505's next part; until then nothing does.
#![allow(dead_code)]

use std::ffi::c_void;

use windows_sys::Win32::Foundation::RECT;
use windows_sys::Win32::Graphics::Gdi::{
    BI_RGB, BITMAPINFO, BITMAPINFOHEADER, CreateCompatibleDC, CreateDIBSection, CreateRectRgn,
    DIB_RGB_COLORS, DeleteDC, DeleteObject, GetRegionData, GetWindowRgn, NULLREGION, RGN_ERROR,
    RGNDATAHEADER, SelectObject,
};
use windows_sys::Win32::Storage::Xps::PrintWindow;
use windows_sys::Win32::System::Threading::GetCurrentProcessId;
use windows_sys::Win32::UI::WindowsAndMessaging::{
    GW_HWNDNEXT, GetWindow, GetWindowRect, GetWindowThreadProcessId,
};

use super::{Hwnd, h};
use crate::layout::Rect;

/// PrintWindow's flag for a window's full composed content (not in windows-sys).
const PW_RENDERFULLCONTENT: u32 = 2;

/// An RGBA picture with straight alpha, rows from the top.
pub struct Canvas {
    pub width: u32,
    pub height: u32,
    pub rgba: Vec<u8>,
}

impl Canvas {
    fn new(width: u32, height: u32) -> Canvas {
        Canvas {
            width,
            height,
            rgba: vec![0; width as usize * height as usize * 4],
        }
    }

    /// Whether any pixel shows.
    pub fn shows_anything(&self) -> bool {
        self.rgba.iter().skip(3).step_by(4).any(|&a| a != 0)
    }
}

/// The part of one window inside the area, as PrintWindow drew it: its rect on the screen, its
/// BGRA rows, which pixels its region shows, and whether it came with no alpha at all.
pub struct Grabbed {
    pub rect: Rect,
    bgra: Vec<u8>,
    mask: Option<Vec<bool>>,
    opaque: bool,
}

/// Each window's part inside `area`, bottom of the z-order first. Call on the thread that owns
/// the windows (PrintWindow asks the window to paint); the drawing (`compose`) can go elsewhere.
/// A handle that is no longer this process's window (closed meanwhile, its number reused) is
/// skipped.
pub fn grab_all(windows: &[Hwnd], area: Rect) -> Vec<Grabbed> {
    let mut order: Vec<(usize, Hwnd)> = windows
        .iter()
        .filter(|&&w| ours(w))
        .map(|&w| (depth(w), w))
        .collect();
    // Fewest windows below it first: the bottom of the z-order is drawn first.
    order.sort_by_key(|&(below, _)| below);
    order
        .into_iter()
        .filter_map(|(_, w)| grab(w, area))
        .collect()
}

/// The grabbed windows drawn in order onto a transparent canvas of `area` (physical pixels).
pub fn compose(area: Rect, grabbed: &[Grabbed]) -> Canvas {
    let mut canvas = Canvas::new(area.width.max(0) as u32, area.height.max(0) as u32);
    for g in grabbed {
        draw(
            &mut canvas,
            area,
            g.rect,
            &g.bgra,
            g.mask.as_deref(),
            g.opaque,
        );
    }
    canvas
}

/// Whether the handle is a window of this process.
fn ours(w: Hwnd) -> bool {
    let mut pid = 0u32;
    // SAFETY: reads the window's process id into a local.
    unsafe { GetWindowThreadProcessId(h(w), &mut pid) != 0 && pid == GetCurrentProcessId() }
}

/// How many windows are below this one in the z-order.
fn depth(w: Hwnd) -> usize {
    let mut n = 0;
    // SAFETY: walking the z-order reads handles only.
    let mut cur = unsafe { GetWindow(h(w), GW_HWNDNEXT) };
    while !cur.is_null() {
        n += 1;
        cur = unsafe { GetWindow(cur, GW_HWNDNEXT) };
    }
    n
}

fn intersect(a: Rect, b: Rect) -> Option<Rect> {
    let (x, y) = (a.x.max(b.x), a.y.max(b.y));
    let (right, bottom) = (
        (a.x + a.width).min(b.x + b.width),
        (a.y + a.height).min(b.y + b.height),
    );
    (right > x && bottom > y).then_some(Rect {
        x,
        y,
        width: right - x,
        height: bottom - y,
    })
}

/// One window through PrintWindow, kept only where it meets the area.
fn grab(w: Hwnd, area: Rect) -> Option<Grabbed> {
    let mut r = RECT {
        left: 0,
        top: 0,
        right: 0,
        bottom: 0,
    };
    // SAFETY: a read of the window's rect into a local.
    if unsafe { GetWindowRect(h(w), &mut r) } == 0 {
        return None;
    }
    let win = Rect {
        x: r.left,
        y: r.top,
        width: r.right - r.left,
        height: r.bottom - r.top,
    };
    let part = intersect(win, area)?;
    let full = print(w, win)?;
    let opaque = !full.iter().skip(3).step_by(4).any(|&a| a != 0);
    let bgra = crop(&full, win, part);
    drop(full);
    let mask = mask(w, win, part);
    Some(Grabbed {
        rect: part,
        bgra,
        mask,
        opaque,
    })
}

/// The window's whole content as BGRA rows from the top.
fn print(w: Hwnd, win: Rect) -> Option<Vec<u8>> {
    // SAFETY: a memory DC and a DIB section this function owns and frees on every path; the bits
    // are read only while the section lives, within the size it was made with. The memory DC is
    // made from no DC at all: nothing of the screen is ever read.
    unsafe {
        let dc = CreateCompatibleDC(std::ptr::null_mut());
        if dc.is_null() {
            return None;
        }
        let mut info: BITMAPINFO = std::mem::zeroed();
        info.bmiHeader.biSize = size_of::<BITMAPINFOHEADER>() as u32;
        info.bmiHeader.biWidth = win.width;
        // Negative: rows from the top.
        info.bmiHeader.biHeight = -win.height;
        info.bmiHeader.biPlanes = 1;
        info.bmiHeader.biBitCount = 32;
        info.bmiHeader.biCompression = BI_RGB;
        let mut bits: *mut c_void = std::ptr::null_mut();
        let bmp = CreateDIBSection(
            dc,
            &info,
            DIB_RGB_COLORS,
            &mut bits,
            std::ptr::null_mut(),
            0,
        );
        let mut out = None;
        if !bmp.is_null() && !bits.is_null() {
            let old = SelectObject(dc, bmp);
            if PrintWindow(h(w), dc, PW_RENDERFULLCONTENT) != 0 {
                let len = win.width as usize * win.height as usize * 4;
                out = Some(std::slice::from_raw_parts(bits as *const u8, len).to_vec());
            }
            SelectObject(dc, old);
        }
        if !bmp.is_null() {
            DeleteObject(bmp);
        }
        DeleteDC(dc);
        out
    }
}

/// The rows of `part` (inside `win`, both on the screen) out of the window's BGRA.
fn crop(full: &[u8], win: Rect, part: Rect) -> Vec<u8> {
    let row = part.width as usize * 4;
    let mut out = Vec::with_capacity(row * part.height as usize);
    for y in part.y..part.y + part.height {
        let from = ((y - win.y) as usize * win.width as usize + (part.x - win.x) as usize) * 4;
        out.extend_from_slice(&full[from..from + row]);
    }
    out
}

/// Which of `part`'s pixels the window's region shows; None when it has no region (all of them),
/// or its region can't be read.
fn mask(w: Hwnd, win: Rect, part: Rect) -> Option<Vec<bool>> {
    let width = part.width as usize;
    // SAFETY: a region this function owns; its data is read into a buffer of the size asked for,
    // aligned for RGNDATA's fields, and the rects are read within its count.
    unsafe {
        let rgn = CreateRectRgn(0, 0, 0, 0);
        if rgn.is_null() {
            return None;
        }
        let kind = GetWindowRgn(h(w), rgn);
        let shown = if kind == RGN_ERROR {
            None
        } else if kind == NULLREGION {
            Some(vec![false; width * part.height as usize])
        } else {
            let size = GetRegionData(rgn, 0, std::ptr::null_mut());
            let mut buf = vec![0u32; (size as usize).div_ceil(4) + 1];
            if size > 0 && GetRegionData(rgn, size, buf.as_mut_ptr().cast()) != 0 {
                let mut shown = vec![false; width * part.height as usize];
                let head = &*(buf.as_ptr() as *const RGNDATAHEADER);
                let rects = (buf.as_ptr() as *const u8).add(head.dwSize as usize) as *const RECT;
                for i in 0..head.nCount as usize {
                    // Region rects are from the window's top-left; on the screen, then in `part`.
                    let r = *rects.add(i);
                    let on_screen = Rect {
                        x: win.x + r.left,
                        y: win.y + r.top,
                        width: r.right - r.left,
                        height: r.bottom - r.top,
                    };
                    let Some(s) = intersect(on_screen, part) else {
                        continue;
                    };
                    for y in s.y - part.y..s.y - part.y + s.height {
                        let at = y as usize * width;
                        shown[at + (s.x - part.x) as usize..at + (s.x - part.x + s.width) as usize]
                            .fill(true);
                    }
                }
                Some(shown)
            } else {
                None
            }
        };
        DeleteObject(rgn);
        shown
    }
}

/// Draws one window's BGRA over the canvas. A window whose content came with no alpha at all
/// (`opaque`, drawn the old GDI way) is opaque; otherwise its alpha is kept (premultiplied, as DWM
/// gives it).
fn draw(
    canvas: &mut Canvas,
    area: Rect,
    at: Rect,
    bgra: &[u8],
    mask: Option<&[bool]>,
    opaque: bool,
) {
    for y in 0..at.height {
        let cy = at.y + y - area.y;
        if cy < 0 || cy >= area.height {
            continue;
        }
        for x in 0..at.width {
            let cx = at.x + x - area.x;
            if cx < 0 || cx >= area.width {
                continue;
            }
            let i = (y * at.width + x) as usize;
            if mask.is_some_and(|m| !m[i]) {
                continue;
            }
            let p = &bgra[i * 4..i * 4 + 4];
            let a = if opaque { 255 } else { u32::from(p[3]) };
            if a == 0 {
                continue;
            }
            // From premultiplied to straight, then over what is below.
            let straight = |c: u8| (u32::from(c) * 255 / a).min(255);
            let src = [straight(p[2]), straight(p[1]), straight(p[0])];
            let o = ((cy as u32 * canvas.width + cx as u32) * 4) as usize;
            let below = &mut canvas.rgba[o..o + 4];
            let da = u32::from(below[3]) * (255 - a) / 255;
            let out_a = a + da;
            for c in 0..3 {
                below[c] = ((src[c] * a + u32::from(below[c]) * da) / out_a) as u8;
            }
            below[3] = out_a as u8;
        }
    }
}

/// The canvas as a PNG at `level`: the transparent parts take almost nothing.
pub fn png(canvas: &Canvas, level: png::Compression) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    let mut enc = png::Encoder::new(&mut out, canvas.width, canvas.height);
    enc.set_color(png::ColorType::Rgba);
    enc.set_depth(png::BitDepth::Eight);
    enc.set_compression(level);
    let mut writer = enc.write_header().map_err(|e| e.to_string())?;
    writer
        .write_image_data(&canvas.rgba)
        .map_err(|e| e.to_string())?;
    writer.finish().map_err(|e| e.to_string())?;
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rect(x: i32, y: i32, width: i32, height: i32) -> Rect {
        Rect {
            x,
            y,
            width,
            height,
        }
    }

    #[test]
    fn draws_a_window_at_its_place_in_the_area_and_clips_it() {
        let area = rect(100, 50, 4, 3);
        let mut canvas = Canvas::new(4, 3);
        // A 2 by 2 window at (103, 51): only its left column falls inside the area.
        let red = [0, 0, 255, 255].repeat(4);
        draw(&mut canvas, area, rect(103, 51, 2, 2), &red, None, false);
        let at = |x: u32, y: u32| &canvas.rgba[((y * 4 + x) * 4) as usize..][..4];
        assert_eq!(at(3, 1), [255, 0, 0, 255]);
        assert_eq!(at(3, 2), [255, 0, 0, 255]);
        assert_eq!(at(2, 1), [0, 0, 0, 0]);
        // Nothing else shows: three columns of the four are still transparent.
        let shown = canvas
            .rgba
            .iter()
            .skip(3)
            .step_by(4)
            .filter(|&&a| a != 0)
            .count();
        assert_eq!(shown, 2);
    }

    #[test]
    fn keeps_a_region_out_and_reads_gdi_content_as_opaque() {
        let area = rect(0, 0, 2, 1);
        let mut canvas = Canvas::new(2, 1);
        // No alpha at all: the old GDI way, so opaque; the region shows only the right pixel.
        let grey = [9, 9, 9, 0].repeat(2);
        draw(
            &mut canvas,
            area,
            rect(0, 0, 2, 1),
            &grey,
            Some(&[false, true]),
            true,
        );
        assert_eq!(canvas.rgba, [0, 0, 0, 0, 9, 9, 9, 255]);
    }

    #[test]
    fn keeps_only_the_part_of_a_window_inside_the_area() {
        let win = rect(10, 10, 3, 2);
        let full: Vec<u8> = (0..24).collect();
        let part = intersect(win, rect(11, 11, 10, 10)).unwrap();
        assert_eq!(part, rect(11, 11, 2, 1));
        // The second row's last two pixels.
        assert_eq!(crop(&full, win, part), (16..24).collect::<Vec<u8>>());
        assert_eq!(intersect(win, rect(20, 20, 5, 5)), None);
    }

    #[test]
    fn makes_a_png_of_the_canvas_size() {
        let canvas = Canvas::new(64, 32);
        let png = png(&canvas, png::Compression::Fast).unwrap();
        assert_eq!(&png[..8], b"\x89PNG\r\n\x1a\n");
        let info = png::Decoder::new(std::io::Cursor::new(&png))
            .read_info()
            .unwrap();
        assert_eq!((info.info().width, info.info().height), (64, 32));
        assert!(!canvas.shows_anything());
    }
}
