// The finding box (#505). The finding hotkey (shortcuts.rs: core's `hotkeys.finding`,
// Super+Shift+F unless the owner picks others) first captures the Silas Portals desktop windows
// that are showing (win/capture.rs): the scene window, the widget windows (a focus view is one),
// the slot windows and the prompt (#1044), taken by their own handles, never the hub or the box,
// never another app's window, never the monitor. The capture covers the gate monitor's work area (with
// no scene, the monitor holding most of the widgets) with everything else transparent. Then it
// opens a small window on finding.html, with no core token: Enter sends the line to
// `finding_save`, the window's one command, which posts it with the capture to POST /v1/findings
// under the shell's own token and closes the box. Escape (the page's title) or the hotkey again
// closes it and drops the capture; a save already on its way still lands. With nothing showing, a
// finding saves with no capture. Logs carry counts, sizes and times, never the words or image.
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::thread;
use std::time::Instant;

use tauri::{AppHandle, Manager, PhysicalPosition, WebviewUrl, WebviewWindow, WindowEvent};

use crate::bar::BAR;
use crate::layout::{Monitor, Rect};
use crate::log::{error, info, warn};
use crate::scene::{SCENE, SLOT_PREFIX};
use crate::win::{self, Hwnd, capture, monitors};
use crate::windows::{self, WIDGET_PREFIX};

pub const FINDING: &str = "finding";
/// Its size in logical pixels: the line, and room for the line that says why a save failed.
const WIDTH: f64 = 560.0;
const HEIGHT: f64 = 96.0;
/// The page's title for Escape (apps/ui/src/finding/main.tsx).
const TITLE_CLOSE: &str = "Save a finding (close)";
/// What core takes (apps/core/src/findings/store.ts): the words in UTF-16 units, the PNG's bytes.
const MAX_CHARS: usize = 2000;
const MAX_CAPTURE_BYTES: usize = 8 * 1024 * 1024;

/// An open on its way: a second press meanwhile does nothing.
static OPENING: AtomicBool = AtomicBool::new(false);
/// A save on its way: a second one meanwhile is refused, so nothing saves twice.
static SAVING: AtomicBool = AtomicBool::new(false);

/// Clears its flag however the work ends, a panic included, so the hotkey never stays dead.
struct Busy(&'static AtomicBool);

impl Drop for Busy {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}
/// Which box the pending capture belongs to, so a closed box's late event never drops a newer one.
static BOX: AtomicU64 = AtomicU64::new(0);
/// The open box's capture, with its box's number.
static PENDING: Mutex<Option<(u64, Shot)>> = Mutex::new(None);

/// What the hotkey captured: the PNG (None when nothing of the shell showed in the area), the
/// work area it covers and how many windows drew.
#[derive(Clone)]
pub struct Shot {
    pub png: Option<Vec<u8>>,
    pub area: Option<Rect>,
    pub windows: usize,
}

fn pending() -> std::sync::MutexGuard<'static, Option<(u64, Shot)>> {
    PENDING.lock().unwrap_or_else(|e| e.into_inner())
}

/// The open box's capture, for the self-test.
pub fn pending_shot() -> Option<Shot> {
    pending().as_ref().map(|(_, s)| s.clone())
}

/// Drops box `n`'s capture, if it is still the pending one.
fn drop_capture(n: u64) {
    let mut p = pending();
    if p.as_ref().is_some_and(|(at, _)| *at == n) {
        *p = None;
    }
}

/// The hotkey: captures and opens the box, or closes it (dropping the capture) when it is open.
pub fn toggle(app: &AppHandle) {
    if OPENING.load(Ordering::SeqCst) {
        return;
    }
    if let Some(w) = app.get_webview_window(FINDING) {
        info!("the finding hotkey again: closing the box");
        let _ = w.destroy();
        return;
    }
    if OPENING.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    // Off the hotkey's thread: the capture and the build wait for the main thread.
    thread::spawn(move || {
        let _busy = Busy(&OPENING);
        if let Err(e) = open(&app) {
            error!("could not open the finding box: {e}");
        }
    });
}

/// Captures, then opens the box: the box is never in its own capture.
pub fn open(app: &AppHandle) -> Result<(), String> {
    if windows::core(app).is_none() {
        warn!("the finding box waits for core");
        return Ok(());
    }
    let shot = take(app);
    let area = shot.area;
    let n = BOX.fetch_add(1, Ordering::SeqCst) + 1;
    *pending() = Some((n, shot));
    let w = build(app, n).inspect_err(|_| drop_capture(n))?;
    if let Some(at) = place(app, area) {
        let _ = w.set_position(at);
    }
    let _ = w.show();
    // After show, which rewrites the extended style from tao's own flags.
    let h = windows::hwnd(&w);
    if windows::on_main(app, move || win::tool_window(h)) != Some(true) {
        warn!("finding: could not keep the box out of Alt+Tab");
    }
    let _ = w.set_focus();
    info!("the finding box opened");
    Ok(())
}

fn build(app: &AppHandle, n: u64) -> Result<WebviewWindow, String> {
    let url = WebviewUrl::App("finding.html".into());
    // No core token: the page reaches only the shell's finding_save.
    let w = windows::builder(app, FINDING, url, None)
        .title("Save a finding")
        .inner_size(WIDTH, HEIGHT)
        .decorations(false)
        .resizable(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .focused(true)
        .visible(false)
        .on_document_title_changed(|w, title| {
            if title == TITLE_CLOSE {
                // Not inside the page's own event: destroying waits for the main thread.
                let w = w.clone();
                thread::spawn(move || {
                    let _ = w.destroy();
                });
            }
        })
        .build()
        .map_err(|e| e.to_string())?;
    // However it closes, a capture not saved goes with it.
    w.on_window_event(move |e| {
        if let WindowEvent::Destroyed = e {
            drop_capture(n);
        }
    });
    Ok(w)
}

/// Whether a window is one of the desktop's own that a capture draws: the scene, the widgets, the
/// slots and the prompt (#1044: what it has open, a plan, a reply or the chat, is what a finding
/// is often about). Never the hub or the box.
fn is_own(label: &str) -> bool {
    label == SCENE
        || label == BAR
        || label.starts_with(WIDGET_PREFIX)
        || label.starts_with(SLOT_PREFIX)
}

/// This shell's own desktop windows that show (is_own). The capture draws each where it is, in
/// the z-order, and only inside its window region: a grown prompt over the console's tiles, and
/// the strip between its two parts the console's.
fn own_windows(app: &AppHandle) -> Vec<WebviewWindow> {
    app.webview_windows()
        .into_iter()
        .filter(|(label, _)| is_own(label))
        .map(|(_, w)| w)
        .filter(|w| w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(true))
        .collect()
}

fn outer_rect(w: &WebviewWindow) -> Option<Rect> {
    let at = w.outer_position().ok()?;
    let size = w.outer_size().ok()?;
    Some(Rect {
        x: at.x,
        y: at.y,
        width: i32::try_from(size.width).ok()?,
        height: i32::try_from(size.height).ok()?,
    })
}

fn centre_in(m: &Monitor, r: Rect) -> bool {
    let (x, y) = (r.x + r.width / 2, r.y + r.height / 2);
    let b = m.bounds;
    x >= b.x && x < b.x + b.width && y >= b.y && y < b.y + b.height
}

fn overlaps(a: Rect, b: Rect) -> bool {
    a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
}

/// The work area a capture covers: the gate monitor's (the scene window's), or with no scene the
/// monitor holding most of the windows that show; None when none shows.
fn area_for(rects: &[(bool, Rect)], monitors: &[Monitor]) -> Option<Rect> {
    if let Some(&(_, scene)) = rects.iter().find(|(is_scene, _)| *is_scene) {
        return monitors
            .iter()
            .find(|m| centre_in(m, scene))
            .map(|m| m.work);
    }
    monitors
        .iter()
        .map(|m| (rects.iter().filter(|(_, r)| centre_in(m, *r)).count(), m))
        .filter(|&(n, _)| n > 0)
        .max_by_key(|&(n, m)| (n, m.primary))
        .map(|(_, m)| m.work)
}

/// The capture: this shell's own windows that show, on one PNG of the area. Not from the main
/// thread (the grab runs there).
pub fn take(app: &AppHandle) -> Shot {
    let t0 = Instant::now();
    let own: Vec<(Hwnd, bool, Rect)> = own_windows(app)
        .iter()
        .filter_map(|w| Some((windows::hwnd(w), w.label() == SCENE, outer_rect(w)?)))
        .collect();
    let rects: Vec<(bool, Rect)> = own.iter().map(|&(_, scene, r)| (scene, r)).collect();
    let Some(area) = area_for(&rects, &monitors::all()) else {
        info!("finding: nothing of the shell shows, so no capture");
        return Shot {
            png: None,
            area: None,
            windows: 0,
        };
    };
    let handles: Vec<Hwnd> = own
        .iter()
        .filter(|&&(_, _, r)| overlaps(r, area))
        .map(|&(h, _, _)| h)
        .collect();
    let grabbed =
        windows::on_main(app, move || capture::grab_all(&handles, area)).unwrap_or_default();
    let canvas = capture::compose(area, &grabbed);
    let png = if canvas.shows_anything() {
        encoded(&canvas)
    } else {
        None
    };
    info!(
        "finding: captured {} windows on {}x{}, {} bytes, in {} ms",
        grabbed.len(),
        area.width,
        area.height,
        png.as_ref().map_or(0, Vec::len),
        t0.elapsed().as_millis()
    );
    Shot {
        png,
        area: Some(area),
        windows: grabbed.len(),
    }
}

/// The PNG, compressed harder when the quick one is over what core keeps; None when even that is.
fn encoded(canvas: &capture::Canvas) -> Option<Vec<u8>> {
    for level in [png::Compression::Fast, png::Compression::High] {
        match capture::png(canvas, level) {
            Ok(png) if png.len() <= MAX_CAPTURE_BYTES => return Some(png),
            Ok(png) => warn!("finding: the capture is {} bytes, over 8 MB", png.len()),
            Err(e) => {
                warn!("finding: could not make the capture's PNG ({e})");
                return None;
            }
        }
    }
    None
}

/// The top-left that centres the box in the captured area, else on the monitor under the pointer.
fn place(app: &AppHandle, area: Option<Rect>) -> Option<PhysicalPosition<i32>> {
    let (r, scale) = match area {
        Some(a) => {
            let scale = monitors::all()
                .iter()
                .find(|m| m.work == a)
                .map_or(1.0, |m| m.scale);
            (a, scale)
        }
        None => {
            let p = app.cursor_position().ok()?;
            let m = app.monitor_from_point(p.x, p.y).ok().flatten()?;
            let (at, size) = (*m.position(), *m.size());
            let r = Rect {
                x: at.x,
                y: at.y,
                width: i32::try_from(size.width).ok()?,
                height: i32::try_from(size.height).ok()?,
            };
            (r, m.scale_factor())
        }
    };
    Some(centred(r, scale))
}

fn centred(r: Rect, scale: f64) -> PhysicalPosition<i32> {
    let (w, h) = ((WIDTH * scale).round(), (HEIGHT * scale).round());
    let x = f64::from(r.x) + (f64::from(r.width) - w) / 2.0;
    let y = f64::from(r.y) + (f64::from(r.height) - h) / 2.0;
    PhysicalPosition::new(x.round() as i32, y.round() as i32)
}

/// The box's one command (#505): saves the line with the box's capture, then closes the box.
#[tauri::command]
pub async fn finding_save(
    app: AppHandle,
    window: WebviewWindow,
    text: String,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || save_from(&app, &window, &text).map(|_| ()))
        .await
        .map_err(|e| e.to_string())?
}

/// Saves the line with the box's capture under the shell's own token, then closes the box; the
/// finding's id, and whether core kept a capture. Only the box may, one save at a time; a refusal
/// gives the capture back to the box, and the page shows the reason. Never on the main thread.
pub fn save_from(
    app: &AppHandle,
    window: &WebviewWindow,
    text: &str,
) -> Result<(i64, bool), String> {
    if window.label() != FINDING {
        return Err("only the finding box can do that".into());
    }
    let text = text.trim();
    if text.is_empty() || text.encode_utf16().count() > MAX_CHARS {
        return Err(format!("A finding is 1 to {MAX_CHARS} characters."));
    }
    let core = windows::core(app).ok_or("Core is not running.")?;
    if SAVING.swap(true, Ordering::SeqCst) {
        return Err("It is already being saved.".into());
    }
    let _busy = Busy(&SAVING);
    let taken = pending().take();
    let png = taken.as_ref().and_then(|(_, shot)| shot.png.as_deref());
    let bytes = png.map_or(0, <[u8]>::len);
    let drawn = taken.as_ref().map_or(0, |(_, shot)| shot.windows);
    match core.save_finding(text, png) {
        Ok((id, kept)) => {
            info!("finding {id} saved, with {bytes} bytes of capture from {drawn} windows");
            let window = window.clone();
            thread::spawn(move || {
                let _ = window.destroy();
            });
            Ok((id, kept))
        }
        Err(e) => {
            // Back to its box for another try, unless the box has gone meanwhile.
            if let Some((n, shot)) = taken
                && app.get_webview_window(FINDING).is_some()
            {
                let mut p = pending();
                if p.is_none() {
                    *p = Some((n, shot));
                }
            }
            warn!("a finding could not be saved: {e}");
            Err(e)
        }
    }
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

    fn monitor(primary: bool, x: i32) -> Monitor {
        Monitor {
            key: format!("m{x}"),
            primary,
            bounds: rect(x, 0, 1920, 1080),
            work: rect(x, 0, 1920, 1040),
            scale: 1.0,
        }
    }

    #[test]
    fn covers_the_scene_monitor_else_the_one_with_most_windows() {
        let ms = [monitor(true, 0), monitor(false, 1920)];
        // The scene on the second monitor wins over two widgets on the first.
        let scene = [
            (false, rect(10, 10, 300, 200)),
            (false, rect(10, 300, 300, 200)),
            (true, rect(1920, 0, 1920, 1040)),
        ];
        assert_eq!(area_for(&scene, &ms), Some(ms[1].work));
        let widgets = [
            (false, rect(2000, 10, 300, 200)),
            (false, rect(10, 300, 300, 200)),
            (false, rect(2000, 300, 300, 200)),
        ];
        assert_eq!(area_for(&widgets, &ms), Some(ms[1].work));
        assert_eq!(area_for(&[], &ms), None);
    }

    #[test]
    fn the_capture_keeps_the_prompt_and_still_leaves_out_the_hub_and_the_box() {
        for own in [SCENE, BAR, "w-zorb", "s-1"] {
            assert!(is_own(own), "{own}");
        }
        for other in [crate::windows::HUB, FINDING, "main", ""] {
            assert!(!is_own(other), "{other}");
        }
    }

    #[test]
    fn centres_the_box_in_the_area() {
        let at = centred(rect(1920, 0, 1920, 1040), 1.5);
        assert_eq!(at, PhysicalPosition::new(1920 + 540, 448));
    }
}
