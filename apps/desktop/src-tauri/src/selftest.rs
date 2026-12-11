// The window self-test (ADR-0010). `silas-portals --selftest <report.json>` checks from Win32
// that the scene (ADR-0030), the only desktop (ADR-0039), stays on the desktop through what users
// and other apps do to windows, that its pages come from core (#204), that it comes back after a
// core crash, and that it shows the fallback page while core is down and its page again after;
// then it writes a JSON report and quits (exit code 1 if anything failed). It's the check for
// win/subclass.rs, for core's restart and hold (core_proc.rs) and for ui.rs: run it after
// changing those, windows.rs or scene.rs, and after Windows updates
// (docs/testing/desktop-checklist.md). It keeps a portal's body open and chooses a slot's card
// through core, so run it on a dev or test data home.
// The stages, on the console whatever the home saved: sceneOk (every scene window a tool window
// at the bottom, also after a caller sets WS_EX_APPWINDOW, the owner's app keeps the focus, the
// region set, the focus view owned by the scene and above it; focusOne (two focus requests leave
// one window in the console's pane, with no region, clear of the tiles, above the scene and below
// the owner's app; Enter's view takes the keyboard and gives it back; a body measured wider than
// the pane stays in it, fitted in place, and the hub closes a body and a body closes the hub); no
// two scene rects overlapping, each inside its work area; the gate monitor unplugged and replugged
// by code), sceneKept (the same after a core crash),
// rendererKilled and scenePageRefused (#395: the renderer ended, and core's answers refused as a
// bad signature is; each ends in core's page again and the console opening the hub; no portal
// skips the focus stages), hubScreen (ADR-0031: the scene's hub at the hub screen's rect with no
// region, above the scene, below the owner's app, over no tile; closed on leaving; the tray's hub
// the plain window), hubFromOutside (#1453: the owner's "open the hub" from outside the console
// while another window is in front brings the scene's hub on top with the activation, still there
// two seconds later; a tray click while it is open keeps it, an activation taken right after it
// came forward is taken back, a click away leaves), sceneFallback, reported as coreSwap too (the
// fallback page while core is
// held, no hub then, the page back after and the scene's hub following with core's page; then
// afterHeldOk: every scene window a tool window, out of Alt+Tab, at the bottom, the region set),
// and fallBack last (ADR-0039, decision 5: the renderer failing twice falls back, and the plain hub
// opens with `desktop=renderer` in its address and no widget window). slotOpen (#472): a tile
// opens only its own portal's body, in the pane (slot_open_check). grow (#1268, ADR-0069): a body
// grows the console around it and sinks it back, the same window never reloaded, the console and
// the window back at the rects they had, the prompt's row as wide as the console each way with
// only its two widths on the way (#1295), and a grown console shrinks first (grow_check). slotCard
// (ADR-0032): the
// example portal's card in a slot window of its own (slot_card_check). console (#695): the
// console's region, a body in its pane, open and close, and the prompt not focused by the strip's
// control without a click (console_check). kept (#700): a body kept open beside the console, and
// back beside it at its own size after a reopen (#742). prompt (#974): the prompt's window with
// the scene's at the prompt's rect, left out of the scene's region, hidden and shown with it,
// focused by no page,
// grown and back by its title, its hotkey's command giving it the keyboard and back; after core
// crashed (sceneKept) and while core is held (sceneFallback) it is gone, then back in a new
// window (prompt_check, prompt_back). The report's `mode` is `scene`, and its `style` is
// `console` once the console is placed. finding (#505): the
// finding hotkey's capture is the gate monitor's work area in size and shows the shell's windows,
// the box it opens is never in a capture, only the box's save is taken and it carries the capture
// to core (the self-test's own finding, deleted after) and closes the box, and the hotkey again
// closes a box and drops its capture.
// busyOpen (#1425): the desktop opened again and again, core restarted too, while the main thread
// keeps taking the locks its commands and window events take; an open that never ends stops the
// self-test there, with `hung` in the report (busy_open_check).
// Bodies the home keeps open stay beside the console through every stage, and the focus stages
// count only the focus views (#703).
// `pnpm desktop dev --selftest <report.json>` runs it once (scripts/desktop.ts).
use std::os::windows::process::CommandExt;
use std::path::PathBuf;
use std::process::Command;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread::sleep;
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use tauri::{AppHandle, Manager};
use windows_sys::Win32::Foundation::{HWND, RECT};
use windows_sys::Win32::UI::WindowsAndMessaging::{GW_HWNDNEXT, GetWindow, GetWindowRect};

use crate::bar::BAR;
use crate::config::Config;
use crate::core_proc::{self, CoreProc};
use crate::finding::{self, FINDING};
use crate::layout::scene::{self as geo, scene_physical};
use crate::layout::{Monitor, Rect};
use crate::log::{error, info};
use crate::scene::{self, SCENE};
use crate::ui::{self, Served};
use crate::win::{Hwnd, capture, focus, idle, monitors, probe, region};
use crate::windows::{self, HUB, WIDGET_PREFIX, hwnd, on_main, widget_windows};

/// How long core may take to come back after a crash (the desktop checklist's bar).
const RESTART_BAR: Duration = Duration::from_secs(5);
/// How long the hold keeps core down, as an install does while it swaps core.
const SWAP_HOLD: Duration = Duration::from_secs(2);

pub fn run(app: AppHandle, report: PathBuf, user_app: Hwnd, started: Instant) {
    std::thread::spawn(move || {
        let result = checks(&app, user_app, started);
        let pass = result["pass"] == true;
        let text = serde_json::to_string_pretty(&result).unwrap_or_default();
        let tmp = report.with_extension("tmp");
        if std::fs::write(&tmp, text)
            .and_then(|()| std::fs::rename(&tmp, &report))
            .is_err()
        {
            error!("self-test: could not write {}", report.display());
        }
        info!(
            "self-test {}: {}",
            if pass { "passed" } else { "FAILED" },
            report.display()
        );
        if result["hung"] == true {
            // The main thread takes nothing more: no clean exit. Core goes with the job object.
            std::process::exit(1);
        }
        core_proc::stop(&app);
        app.exit(if pass { 0 } else { 1 });
    });
}

fn checks(app: &AppHandle, user_app: Hwnd, started: Instant) -> Value {
    // The scene's windows come once core is up (windows.rs, core_ready): the only desktop.
    let t = Instant::now();
    while windows::generation(app).0 == 0 && t.elapsed() < Duration::from_secs(60) {
        sleep(Duration::from_millis(20));
    }
    scene_checks(app, user_app, started)
}

/// Waits a while for a window to have been given that page (ui.rs).
fn wait_served(label: &str, page: Served) -> bool {
    let t = Instant::now();
    while t.elapsed() < Duration::from_secs(5) {
        if ui::served(label) == Some(page) {
            return true;
        }
        sleep(Duration::from_millis(20));
    }
    false
}

/// finding (#505), the finding hotkey's way from the shell's side. The box opens after its capture,
/// which is the gate monitor's work area in size (found here from Win32's own rects: the scene
/// window's monitor) and shows the shell's windows; a second
/// capture taken while the box shows is the same inside the box's rectangle, so the box is never
/// in one. The box's own save (another window's is refused) carries the capture to core (the
/// self-test's own finding, deleted after), closes the box and drops the capture; a second box
/// closes on the hotkey again and drops its capture. A focus view is closed first.
fn finding_check(app: &AppHandle, user_app: Hwnd) -> Value {
    scene::close_focus_view(app);
    sleep(Duration::from_millis(500));
    let prompt = finding_prompt_check(app);
    let expected = expected_area(app);
    let opened = finding::open(app);
    let shown = wait_box(app, true);
    let shot = finding::pending_shot();
    let area = shot.as_ref().and_then(|s| s.area);
    let png = shot.as_ref().and_then(|s| s.png.clone());
    let canvas = png.as_deref().and_then(decode_png);
    let box_rect = shown.as_ref().and_then(|w| rect_of(hwnd(w)));
    let size_ok = area.is_some()
        && area == expected
        && matches!((area, &canvas), (Some(a), Some(c))
            if i64::from(c.width) == i64::from(a.width) && i64::from(c.height) == i64::from(a.height));
    let shows = canvas.as_ref().is_some_and(capture::Canvas::shows_anything);
    // The box shows now: a capture taken now must still not hold it.
    let again = finding::take(app);
    let again = again.png.as_deref().and_then(decode_png);
    let box_out = match (area, box_rect, &canvas, &again) {
        (Some(a), Some(b), Some(first), Some(second)) => {
            pixels_in(first, a, b) == pixels_in(second, a, b)
        }
        _ => false,
    };
    // Only the box may save; the box's save closes it and drops its capture.
    let refused = widget_windows(app)
        .first()
        .or(app.get_webview_window(SCENE).as_ref())
        .is_some_and(|w| finding::save_from(app, w, "Self-test finding").is_err());
    let saved = shown
        .as_ref()
        .map(|w| finding::save_from(app, w, "Self-test finding"));
    if let (Some(core), Some(Ok((id, _)))) = (windows::core(app), &saved) {
        let _ = core.delete_finding(*id);
    }
    let saved_ok = matches!(saved, Some(Ok((_, true))));
    let closed_on_save = wait_box(app, false).is_none();
    let dropped_on_save = capture_dropped();
    // A second box: the hotkey again closes it and drops its capture.
    let reopened = finding::open(app).is_ok() && wait_box(app, true).is_some();
    finding::toggle(app);
    let closed_on_hotkey = wait_box(app, false).is_none();
    let dropped_on_hotkey = capture_dropped();
    // The box took the focus: the owner's app gets it back for the stages after this one (a
    // closed window can leave no foreground for a moment, so it is asked again until it holds).
    let t = Instant::now();
    let focus_back = user_app == 0
        || loop {
            let back = on_main(app, move || focus::force_foreground(user_app)).unwrap_or(false);
            if back || t.elapsed() > Duration::from_secs(3) {
                break back;
            }
            sleep(Duration::from_millis(200));
        };
    sleep(Duration::from_millis(300));
    json!({
        "ok": opened.is_ok() && shown.is_some() && size_ok && shows && box_out && refused
            && saved_ok && closed_on_save && dropped_on_save && reopened && closed_on_hotkey
            && dropped_on_hotkey && prompt["ok"] == true,
        "prompt": prompt,
        "openError": opened.err(),
        "area": area.map(|a| [a.x, a.y, a.width, a.height]),
        "gateWorkArea": expected.map(|a| [a.x, a.y, a.width, a.height]),
        "captureSize": canvas.as_ref().map(|c| [c.width, c.height]),
        "captureBytes": png.as_ref().map(Vec::len),
        "windows": shot.as_ref().map(|s| s.windows),
        "sizeOk": size_ok,
        "showsWindows": shows,
        "boxRect": box_rect.map(|b| [b.x, b.y, b.width, b.height]),
        "boxNotInCapture": box_out,
        "otherWindowRefused": refused,
        "savedWithCapture": saved_ok,
        "saveError": saved.and_then(Result::err),
        "closedOnSave": closed_on_save,
        "captureDroppedOnSave": dropped_on_save,
        "closedOnHotkey": closed_on_hotkey,
        "captureDroppedOnHotkey": dropped_on_hotkey,
        "focusBackToTheApp": focus_back,
    })
}

/// The prompt in a finding's capture (#1044): as the row, its rect is drawn in the capture; grown
/// (`Prompt (312)`), what it has open is drawn too, so the capture differs inside the grown
/// window's rect from the one taken with the row. Back to the row after.
fn finding_prompt_check(app: &AppHandle) -> Value {
    let Some(w) = app.get_webview_window(BAR) else {
        return json!({ "ok": false, "error": "no prompt window" });
    };
    let h = hwnd(&w);
    let title = |t: &str| {
        let _ = w.eval(format!("document.title = '{t}'"));
    };
    let row = rect_of(h);
    let as_row = finding::take(app);
    let row_canvas = as_row.png.as_deref().and_then(decode_png);
    let shows_row = match (as_row.area, row, &row_canvas) {
        (Some(a), Some(r), Some(c)) => pixels_in(c, a, r).chunks(4).any(|p| p[3] != 0),
        _ => false,
    };
    title("Prompt (312)");
    let grew = wait_until(|| {
        rect_of(h)
            .zip(row)
            .is_some_and(|(g, r)| g.height > r.height)
    });
    sleep(Duration::from_millis(500));
    let tall = rect_of(h);
    let as_grown = finding::take(app);
    let grown_canvas = as_grown.png.as_deref().and_then(decode_png);
    let differs = match (as_row.area, tall, &row_canvas, &grown_canvas) {
        (Some(a), Some(t), Some(before), Some(after)) => {
            as_grown.area == Some(a) && pixels_in(before, a, t) != pixels_in(after, a, t)
        }
        _ => false,
    };
    title("Prompt");
    let back = wait_until(|| rect_of(h).zip(row).is_some_and(|(g, r)| near(g, r)));
    json!({
        "ok": shows_row && grew && differs && back,
        "rowInTheCapture": shows_row,
        "grown": grew,
        "grownDiffersInsideItsRect": differs,
        "backToTheRow": back,
    })
}

/// The RGBA bytes of `canvas` (which covers `area`) inside `r`, row by row.
fn pixels_in(c: &capture::Canvas, area: Rect, r: Rect) -> Vec<u8> {
    let (x0, y0) = ((r.x - area.x).max(0) as u32, (r.y - area.y).max(0) as u32);
    let x1 = ((r.x - area.x + r.width).max(0) as u32).min(c.width);
    let y1 = ((r.y - area.y + r.height).max(0) as u32).min(c.height);
    (y0..y1)
        .flat_map(|y| {
            let at = ((y * c.width + x0) * 4) as usize;
            c.rgba[at..at + ((x1.saturating_sub(x0)) * 4) as usize].to_vec()
        })
        .collect()
}

/// The box once it shows (`open`), or None once it is gone from the app (`!open`); waits up to
/// 10 s.
fn wait_box(app: &AppHandle, open: bool) -> Option<tauri::WebviewWindow> {
    let t = Instant::now();
    loop {
        let w = app.get_webview_window(FINDING);
        let done = if open {
            w.as_ref().is_some_and(|w| w.is_visible().unwrap_or(false))
        } else {
            w.is_none()
        };
        if done || t.elapsed() > Duration::from_secs(10) {
            return w;
        }
        sleep(Duration::from_millis(50));
    }
}

/// Whether no capture is pending, within 2 s (the closed box's event drops it).
fn capture_dropped() -> bool {
    let t = Instant::now();
    while finding::pending_shot().is_some() && t.elapsed() < Duration::from_secs(2) {
        sleep(Duration::from_millis(20));
    }
    finding::pending_shot().is_none()
}

/// The gate monitor's work area from Win32's own rects: the scene window's monitor.
fn expected_area(app: &AppHandle) -> Option<Rect> {
    let ms = monitors::all();
    let holds = |m: &Monitor, r: Rect| {
        let (x, y) = (r.x + r.width / 2, r.y + r.height / 2);
        x >= m.bounds.x
            && x < m.bounds.x + m.bounds.width
            && y >= m.bounds.y
            && y < m.bounds.y + m.bounds.height
    };
    if let Some(scene) = app
        .get_webview_window(SCENE)
        .and_then(|w| rect_of(hwnd(&w)))
    {
        return ms.iter().find(|m| holds(m, scene)).map(|m| m.work);
    }
    None
}

/// A PNG's pixels as RGBA, for the finding check; None when it isn't an 8-bit RGBA PNG.
fn decode_png(png: &[u8]) -> Option<capture::Canvas> {
    let mut reader = png::Decoder::new(std::io::Cursor::new(png))
        .read_info()
        .ok()?;
    let mut rgba = vec![0; reader.output_buffer_size()?];
    let info = reader.next_frame(&mut rgba).ok()?;
    if info.color_type != png::ColorType::Rgba || info.bit_depth != png::BitDepth::Eight {
        return None;
    }
    rgba.truncate(info.buffer_size());
    Some(capture::Canvas {
        width: info.width,
        height: info.height,
        rgba,
    })
}

/// A widget's outer rect, in physical pixels.
fn rect_of(h: Hwnd) -> Option<Rect> {
    let mut r = RECT {
        left: 0,
        top: 0,
        right: 0,
        bottom: 0,
    };
    // SAFETY: a plain read of a window's rect into a local.
    (unsafe { GetWindowRect(h as HWND, &mut r) } != 0).then_some(Rect {
        x: r.left,
        y: r.top,
        width: r.right - r.left,
        height: r.bottom - r.top,
    })
}

/// The windows below this one in the z-order.
fn below(h: Hwnd) -> Vec<Hwnd> {
    let mut out = Vec::new();
    // SAFETY: walking the z-order reads handles only.
    let mut cur = unsafe { GetWindow(h as HWND, GW_HWNDNEXT) };
    while !cur.is_null() {
        out.push(cur as Hwnd);
        cur = unsafe { GetWindow(cur, GW_HWNDNEXT) };
    }
    out
}

/// Waits until the scene window of a core after `after_generation` is shown and its page said it is
/// ready.
fn wait_for_scene(app: &AppHandle, after_generation: u64, limit: Duration) -> Option<Duration> {
    let t = Instant::now();
    while t.elapsed() < limit {
        let shown = app
            .get_webview_window(SCENE)
            .is_some_and(|w| probe::is_visible(hwnd(&w)));
        if windows::generation(app).0 > after_generation && scene::ready(app) && shown {
            return Some(t.elapsed());
        }
        sleep(Duration::from_millis(20));
    }
    None
}

fn scene_hwnd(app: &AppHandle) -> Hwnd {
    app.get_webview_window(SCENE).map_or(0, |w| hwnd(&w))
}

/// The scene stages (see the top of this file).
fn scene_checks(app: &AppHandle, user_app: Hwnd, started: Instant) -> Value {
    if wait_for_scene(app, 0, Duration::from_secs(60)).is_none() {
        let why = if scene::fell_back(app) {
            "the scene fell back to the hub"
        } else {
            "the scene never showed"
        };
        return json!({ "mode": "scene", "pass": false, "error": why });
    }
    let shown_ms = started.elapsed().as_millis();
    // What is placed, read before the fallback stages unplace it: the console, the only desktop.
    let style = if scene::console(app).is_some() {
        "console"
    } else {
        "none"
    };
    sleep(Duration::from_secs(2));
    let mut snaps = vec![scene_snapshot("after start", app)];
    // The owner's app had the foreground when the shell started (main.rs reads it then).
    snaps[0]["userAppKeptFocus"] = kept_focus(user_app, true);
    let served_from_core = ui::served(SCENE) == Some(Served::Core);

    // A focus view, as a click on a row asks for it: owned by the scene and above it, and the
    // same portal again changes nothing, and a portal core doesn't run is refused.
    let widgets: Vec<String> = windows::core(app)
        .and_then(|c| c.plugins().ok())
        .unwrap_or_default()
        .into_iter()
        .filter(|p| p.widget)
        .map(|p| p.id)
        .collect();
    let busy_open = busy_open_check(app, &widgets);
    if busy_open["hung"] == true {
        return json!({ "mode": "scene", "style": style, "pass": false, "hung": true,
            "busyOpen": busy_open });
    }
    let belt = scene::belt(app);
    let (free, portal) = free_portals(&widgets, &scene::kept_open(app), &belt);
    // Every portal off (#395), or every one kept: no focus view to open.
    let none = free.is_empty();
    let focus = portal.as_deref().map_or_else(
        || json!({ "ok": none, "skipped": "no portal" }),
        |p| focus_check(app, p),
    );
    let mut s = scene_snapshot("with a focus view open", app);
    s["userAppKeptFocus"] = kept_focus(user_app, snaps[0]["userAppKeptFocus"] == true);
    s["focus"] = focus.clone();
    s["rects"] = scene_rects_check(app);
    snaps.push(s);
    // The synthetic portal when the home runs it and it is free, else the first free one.
    let grower = free
        .iter()
        .find(|p| *p == "example")
        .or(portal.as_ref())
        .cloned();
    let grow = grower.as_deref().map_or_else(
        || json!({ "ok": none, "skipped": "no portal" }),
        |p| grow_check(app, p),
    );
    let (grid, reduced_motion) = grower.as_deref().map_or_else(
        || {
            let skipped = json!({ "ok": none, "skipped": "no portal" });
            (skipped.clone(), skipped)
        },
        |p| grid_check(app, p, &free),
    );
    let slot_open = portal.as_deref().map_or_else(
        || json!({ "ok": none, "skipped": "no portal" }),
        |p| slot_open_check(app, p),
    );
    let slot_card = slot_card_check(app, &widgets, user_app);
    let console = portal.as_deref().map_or_else(
        || json!({ "ok": none, "skipped": "no portal" }),
        |p| console_check(app, p, &widgets),
    );
    let kept = portal.as_deref().map_or_else(
        || json!({ "ok": none, "skipped": "no portal" }),
        |p| kept_check(app, p),
    );
    let focus_one = if none {
        json!({ "ok": true, "skipped": "no portal" })
    } else {
        focus_one_check(app, &free, user_app)
    };
    // The prompt (#974), with or without portals: it is there whenever the console is.
    let prompt = prompt_check(app, user_app);

    // The hotkey's command (the installed app holds Win+Shift+W, so the dev shell can't register
    // it): every scene window hides and shows again.
    for _ in 0..3 {
        windows::toggle_widgets(app);
        sleep(Duration::from_millis(400));
        windows::toggle_widgets(app);
        sleep(Duration::from_millis(600));
    }
    snaps.push(scene_snapshot("after 3 hide/show cycles", app));

    // Activation and a raise, as for the widgets, then the focus goes back to the owner's app.
    let h = scene_hwnd(app);
    let activated = on_main(app, move || focus::force_foreground(h)).unwrap_or(false);
    sleep(Duration::from_millis(500));
    let mut s = scene_snapshot("after activating the scene window", app);
    s["activationSucceeded"] = json!(activated);
    snaps.push(s);
    probe::raise_to_top(h);
    sleep(Duration::from_millis(500));
    snaps.push(scene_snapshot("after raising it to the top", app));
    // A misbehaving caller turns it into an app window: the subclass keeps it a tool window.
    probe::make_app_window(h);
    sleep(Duration::from_millis(500));
    snaps.push(scene_snapshot("after setting WS_EX_APPWINDOW on it", app));
    if user_app != 0 && user_app != h {
        let _ = on_main(app, move || focus::force_foreground(user_app));
        sleep(Duration::from_millis(300));
        probe::raise_to_top(h);
        sleep(Duration::from_millis(500));
        snaps.push(scene_snapshot(
            "after raising it while another app has the focus",
            app,
        ));
    }

    let moved = unplug_check(app);
    let rects = scene_rects_check(app);
    let windows_ok = snaps.iter().all(|s| {
        s["allToolWindows"] == true
            && s["noneInAltTab"] == true
            && s["allAtBottom"] == true
            && s["allVisible"] == true
            && s["regionSet"] == true
    });
    let focus_kept = all_words(&[
        snaps[0]["userAppKeptFocus"].clone(),
        snaps[1]["userAppKeptFocus"].clone(),
    ]);
    let scene_ok = windows_ok
        && focus_ok(&focus_kept)
        && served_from_core
        && focus["ok"] == true
        && focus_one["ok"] == true
        && grow["ok"] == true
        && grid["ok"] == true
        && reduced_motion["ok"] == true
        && slot_open["ok"] == true
        && slot_card["ok"] == true
        && console["ok"] == true
        && kept["ok"] == true
        && prompt["ok"] == true
        && rects["ok"] == true
        && moved["ok"] == true;

    // Core crashes: the scene comes back with a new token (a new window), the focus view closed,
    // and the prompt with a new token in a new window (#974).
    let (generation, _) = windows::generation(app);
    let instance = scene::instance(app);
    let prompt_was = app.get_webview_window(BAR).map_or(0, |w| hwnd(&w));
    let killed = core_proc::kill(app);
    // Core itself is back within the checklist's bar, then the scene with it.
    let t = Instant::now();
    while windows::generation(app).0 == generation && t.elapsed() < Duration::from_secs(30) {
        sleep(Duration::from_millis(20));
    }
    let core_back = (windows::generation(app).0 > generation).then(|| t.elapsed());
    let back = wait_for_scene(app, generation, Duration::from_secs(30));
    sleep(Duration::from_secs(1));
    let mut s = scene_snapshot("after core crashed and came back", app);
    let focus_closed = scene::focus_plugin(app).is_none() && focus_windows(app).is_empty();
    let kept_rects = scene_rects_check(app);
    let prompt_back = prompt_back(app, prompt_was);
    let scene_kept = killed
        && core_back.is_some_and(|d| d <= RESTART_BAR)
        && back.is_some()
        && scene::instance(app) > instance
        && focus_closed
        && kept_rects["ok"] == true
        && prompt_back["ok"] == true
        && s["allToolWindows"] == true
        && s["noneInAltTab"] == true
        && s["allAtBottom"] == true
        && s["regionSet"] == true
        && ui::served(SCENE) == Some(Served::Core);
    s["coreKilled"] = json!(killed);
    s["msToCoreBack"] = json!(core_back.map(|d| d.as_millis()));
    s["msToSceneBack"] = json!(back.map(|d| d.as_millis()));
    s["focusClosed"] = json!(focus_closed);
    s["rects"] = kept_rects;
    s["promptBack"] = prompt_back;
    snaps.push(s);

    let finding = finding_check(app, user_app);
    let finding_ok = finding["ok"] == true;
    let renderer = renderer_killed(app);
    let refused = page_refused(app);
    let recovered = renderer["ok"] == true && refused["ok"] == true;

    let hub_screen = hub_screen_check(app, user_app);
    let hub_leaves = hub_leaves_check(app, user_app);
    let hub_outside = hub_outside_check(app, user_app);
    let entry_ok =
        hub_screen["ok"] == true && hub_leaves["ok"] == true && hub_outside["ok"] == true;
    let fallback = scene_fallback(app);
    let fallback_ok = fallback["ok"] == true;
    // scene_fallback ends with core back and the hub left: the scene after a held core's restart
    // (an install's swap) keeps the window rules a crash's restart keeps (scene_kept), once a
    // move started by the hub's leaving is over.
    sleep(Duration::from_secs(1));
    let mut s = scene_snapshot("after core was held and came back", app);
    let after_held_ok = s["allToolWindows"] == true
        && s["noneInAltTab"] == true
        && s["allAtBottom"] == true
        && s["regionSet"] == true;
    s["fallback"] = fallback;
    snaps.push(s);
    let fall_back = fall_back_check(app, user_app);
    let fall_back_ok = fall_back["ok"] == true;

    json!({
        "mode": "scene",
        "style": style,
        "pass": busy_open["ok"] == true && scene_ok && scene_kept && recovered && entry_ok
            && fallback_ok && after_held_ok && fall_back_ok && finding_ok,
        "busyOpen": busy_open,
        "finding": finding,
        "fallBack": fall_back,
        "portals": widgets.len(),
        "belt": belt.len(),
        "rendererKilled": renderer,
        "scenePageRefused": refused,
        "sceneOk": scene_ok,
        "sceneKept": scene_kept,
        "hubScreen": hub_screen,
        "hubLeaves": hub_leaves,
        "hubFromOutside": hub_outside,
        "sceneFallback": fallback_ok,
        "coreSwap": fallback_ok,
        "afterHeldOk": after_held_ok,
        "windowsOk": windows_ok,
        "userAppKeptFocus": focus_kept,
        "servedFromCore": served_from_core,
        "focusView": focus,
        "focusOne": focus_one,
        "grow": grow,
        "grid": grid,
        "reducedMotion": reduced_motion,
        "slotOpen": slot_open,
        "slotCard": slot_card,
        "console": console,
        "kept": kept,
        "prompt": prompt,
        "rects": rects,
        "monitorUnplugged": moved,
        "msToSceneShown": shown_ms,
        "monitors": monitors::all()
            .iter()
            .map(|m| json!({ "scale": m.scale, "work": [m.work.x, m.work.y, m.work.width, m.work.height], "primary": m.primary }))
            .collect::<Vec<_>>(),
        "snapshots": snaps,
    })
}

/// How many times busy_open_check opens the desktop, every fifth time by a core restart, and how
/// long one open may take.
const BUSY_OPENS: usize = 20;
const BUSY_OPEN_WITHIN: Duration = Duration::from_secs(30);

/// busyOpen (#1425): the desktop, with a card on its rail and the prompt, opens while the main
/// thread takes the scene's and the windows' locks over and over, as `scene_ready`, a fit and the
/// windows' events do. A worker that waited on the main thread with one of them held would never
/// end: `hung` then, and no later stage runs. A load that stopped before the last open (the main
/// thread did not answer within 10 s) fails it too: `loadRan`, with `loadRuns` its count.
fn busy_open_check(app: &AppHandle, widgets: &[String]) -> Value {
    // Two cards on the tiles, from portals that were off: they go back off after.
    let set =
        |w: &str, show: &str| windows::core(app).is_some_and(|c| c.save_desktop(w, show).is_ok());
    let cards = || scene::cards(app).iter().flatten().count();
    let on = windows::core(app)
        .and_then(|c| c.layout().ok())
        .map(|l| l.scene)
        .unwrap_or_default();
    let mut glanced = Vec::new();
    for w in widgets {
        if cards() >= 2 {
            break;
        }
        let off = !on.kept.contains(w) && !on.slot_portals.iter().flatten().any(|p| p == w);
        if off && set(w, "glance") {
            glanced.push(w);
            scene::read_settings(app);
            scene::apply(app);
        }
    }
    let with_cards = cards();
    let busy = Arc::new(AtomicBool::new(true));
    let (a, b) = (app.clone(), busy.clone());
    // Whether the load ran to the end, and how many times it took the locks on the main thread:
    // one main-thread wait past on_main's 10 s ends it, and the opens after ran with no load.
    let load = std::thread::spawn(move || {
        let mut runs: u64 = 0;
        while b.load(Ordering::SeqCst) {
            let a2 = a.clone();
            let took = on_main(&a, move || {
                let t = Instant::now();
                while t.elapsed() < Duration::from_millis(4) {
                    let _ = (scene::ready(&a2), windows::hidden(&a2));
                }
            });
            if took.is_none() {
                return (false, runs);
            }
            runs += 1;
        }
        (true, runs)
    });
    let mut slowest = Duration::ZERO;
    for i in 0..BUSY_OPENS {
        let t = Instant::now();
        let ended = if i % 5 == 4 {
            let (generation, _) = windows::generation(app);
            core_proc::restart(app);
            wait_for_prompt(app, generation)
        } else {
            let (tx, rx) = std::sync::mpsc::channel();
            let a = app.clone();
            std::thread::spawn(move || {
                scene::reopen(&a);
                let _ = tx.send(());
            });
            rx.recv_timeout(BUSY_OPEN_WITHIN).is_ok()
        };
        if !ended {
            error!(
                "self-test: the desktop did not open under load, open {}",
                i + 1
            );
            return json!({ "ok": false, "hung": true, "opened": i });
        }
        slowest = slowest.max(t.elapsed());
    }
    busy.store(false, Ordering::SeqCst);
    let (loaded, load_runs) = load.join().unwrap_or((false, 0));
    if !loaded {
        error!("self-test: the main thread's load stopped after {load_runs} runs");
    }
    let prompt = app.get_webview_window(BAR).is_some();
    let back_off = glanced.iter().all(|w| set(w, "off"));
    scene::read_settings(app);
    scene::apply(app);
    sleep(Duration::from_secs(2));
    json!({
        "ok": loaded && prompt && back_off && (with_cards > 0 || widgets.is_empty()),
        "loadRan": loaded,
        "loadRuns": load_runs,
        "opened": BUSY_OPENS,
        "cards": with_cards,
        "promptOpen": prompt,
        "msSlowest": slowest.as_millis(),
    })
}

/// Waits for the desktop of the core after `generation`, its prompt open and the opening over
/// (the scene's page said it is ready). False when that takes longer than one open may.
fn wait_for_prompt(app: &AppHandle, generation: u64) -> bool {
    let (tx, rx) = std::sync::mpsc::channel();
    let a = app.clone();
    // On a thread of its own: its own reads wait on the locks a hung shell holds.
    std::thread::spawn(move || {
        while windows::generation(&a).0 == generation
            || !scene::ready(&a)
            || a.get_webview_window(BAR).is_none()
        {
            sleep(Duration::from_millis(50));
        }
        let _ = tx.send(());
    });
    rx.recv_timeout(BUSY_OPEN_WITHIN).is_ok()
}

/// The gate opens the hub with core's page, then leaves again: the way into the hub that every
/// recovery case must end with (#395).
fn hub_reachable(app: &AppHandle) -> bool {
    ui::forget(HUB);
    let ok = scene::enter(app, Some("widgets"), false).is_ok() && wait_served(HUB, Served::Core);
    scene::leave(app);
    sleep(Duration::from_millis(500));
    ok
}

/// Waits until a window's page is core's again, up to `limit`.
fn wait_core_page(label: &str, limit: Duration) -> Option<Duration> {
    let t = Instant::now();
    while t.elapsed() < limit {
        if ui::served(label) == Some(Served::Core) {
            return Some(t.elapsed());
        }
        sleep(Duration::from_millis(50));
    }
    None
}

/// Ends the WebView2 renderer processes in this shell's own process tree, as a crash would, and
/// says how many. Only descendants of this process: never another app's, never the installed one.
fn kill_renderers() -> usize {
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    // Down the tree only, each process once, and a child only if it started after its parent, so
    // an orphan whose dead parent's pid was reused is never taken for ours.
    let script = format!(
        "$root = {pid}; $all = @{{}}; $kids = @{{}}; \
         foreach ($p in Get-CimInstance Win32_Process) {{ $all[[int]$p.ProcessId] = $p; \
         $k = [int]$p.ParentProcessId; if (-not $kids.ContainsKey($k)) {{ $kids[$k] = @() }}; \
         $kids[$k] += $p }}; \
         $seen = @{{}}; $q = New-Object System.Collections.Queue; $q.Enqueue($root); $n = 0; \
         while ($q.Count -gt 0) {{ $id = $q.Dequeue(); if ($seen.ContainsKey($id)) {{ continue }}; \
         $seen[$id] = $true; \
         if (-not $kids.ContainsKey($id) -or -not $all.ContainsKey($id)) {{ continue }}; \
         foreach ($c in $kids[$id]) {{ \
         if ($c.CreationDate -lt $all[$id].CreationDate) {{ continue }}; \
         $q.Enqueue([int]$c.ProcessId); \
         if ($c.Name -eq 'msedgewebview2.exe' -and $c.CommandLine -like '*--type=renderer*') {{ \
         Stop-Process -Id $c.ProcessId -Force -ErrorAction SilentlyContinue; $n++ }} }} }}; $n",
        pid = std::process::id()
    );
    let root = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into());
    Command::new(format!(
        r"{root}\System32\WindowsPowerShell\v1.0\powershell.exe"
    ))
    .args(["-NoProfile", "-NonInteractive", "-Command", &script])
    .creation_flags(CREATE_NO_WINDOW)
    .output()
    .ok()
    .and_then(|o| String::from_utf8_lossy(&o.stdout).trim().parse().ok())
    .unwrap_or(0)
}

/// rendererKilled (#395): the renderer ended as a crash ends it; the scene reloads core's page,
/// stays the scene (one crash is no fallback), and the gate opens the hub again.
fn renderer_killed(app: &AppHandle) -> Value {
    ui::forget(SCENE);
    // Timed from before the kill, PowerShell's own start included.
    let t = Instant::now();
    let ended = kill_renderers();
    let back = wait_core_page(SCENE, Duration::from_secs(20)).map(|_| t.elapsed());
    sleep(Duration::from_secs(1));
    let still_scene = !scene::fell_back(app);
    let visible = probe::is_visible(scene_hwnd(app));
    let hub = back.is_some() && hub_reachable(app);
    json!({
        "ok": ended > 0 && back.is_some() && still_scene && visible && hub,
        "renderersEnded": ended,
        "msToPageBack": back.map(|d| d.as_millis()),
        "stillScene": still_scene,
        "visible": visible,
        "hubReachable": hub,
    })
}

/// scenePageRefused (#395): core's answers refused as a bad signature refuses them (ui.rs): the
/// scene shows the fallback page in its window, then core's page by the fallback's own retry once
/// answers are trusted again, and the gate opens the hub.
fn page_refused(app: &AppHandle) -> Value {
    let Some(w) = app.get_webview_window(SCENE) else {
        return json!({ "ok": false, "error": "no scene window" });
    };
    ui::set_refused(true);
    ui::forget(SCENE);
    let _ = w.reload();
    let shown = wait_served(SCENE, Served::Fallback);
    sleep(Duration::from_millis(500));
    let visible = probe::is_visible(hwnd(&w));
    ui::set_refused(false);
    let back = wait_core_page(SCENE, Duration::from_secs(10));
    sleep(Duration::from_millis(500));
    let still_scene = !scene::fell_back(app);
    let hub = back.is_some() && hub_reachable(app);
    json!({
        "ok": shown && visible && back.is_some() && still_scene && hub,
        "fallbackShown": shown,
        "visibleWhileRefused": visible,
        "msToPageBack": back.map(|d| d.as_millis()),
        "stillScene": still_scene,
        "hubReachable": hub,
    })
}

/// fallBack (ADR-0039, decision 5), the last stage since it ends the scene for the run: the
/// renderer failing twice within a minute falls back. The scene's windows close, the plain hub
/// opens at an address carrying `desktop=renderer` and does not take the focus, no widget window
/// opens, and core holds no scene token.
fn fall_back_check(app: &AppHandle, user_app: Hwnd) -> Value {
    let had = has_focus(user_app);
    ui::forget(SCENE);
    // The hub's page is read again below: a mark from an earlier stage proves nothing.
    ui::forget(HUB);
    let mut ended = kill_renderers();
    let _ = wait_core_page(SCENE, Duration::from_secs(10));
    if !scene::fell_back(app) {
        sleep(Duration::from_millis(500));
        ended += kill_renderers();
    }
    let t = Instant::now();
    while !scene::fell_back(app) && t.elapsed() < Duration::from_secs(10) {
        sleep(Duration::from_millis(50));
    }
    let fell_back = scene::fell_back(app);
    let hub_says = || {
        app.get_webview_window(HUB)
            .and_then(|w| w.url().ok())
            .is_some_and(|u| u.as_str().ends_with("#/?desktop=renderer"))
    };
    let t = Instant::now();
    while !hub_says() && t.elapsed() < Duration::from_secs(10) {
        sleep(Duration::from_millis(100));
    }
    // A moment for anything else that might open, then what is there.
    sleep(Duration::from_secs(2));
    let hub_opened = hub_says() && wait_served(HUB, Served::Core);
    let scene_closed = !scene::on(app) && app.get_webview_window(SCENE).is_none();
    let widgets = widget_windows(app).len();
    let others: Vec<String> = app
        .webview_windows()
        .into_keys()
        .filter(|l| l != HUB)
        .collect();
    let kept = kept_focus(user_app, had);
    let scene_token_gone = windows::core(app)
        .and_then(|c| c.token_names().ok())
        .is_some_and(|t| !t.iter().any(|n| n == "window:scene"));
    let lone = lone_prompt_check(app);
    json!({
        "ok": ended > 0 && fell_back && hub_opened && scene_closed && widgets == 0
            && others.is_empty() && focus_ok(&kept) && scene_token_gone && lone["ok"] == true,
        "promptWithNoConsole": lone,
        "renderersEnded": ended,
        "fellBack": fell_back,
        "hubOpenedWithTheCode": hub_opened,
        "sceneClosed": scene_closed,
        "widgetWindows": widgets,
        "otherWindows": others,
        "userAppKeptFocus": kept,
        // Who has it when the app doesn't, so a failure names its cause.
        "foreground": if kept == true { Value::Null } else { foreground_named() },
        "sceneTokenRevoked": scene_token_gone,
    })
}

/// The prompt with no console (#1043), after the fall back: the keys' command opens it as a window
/// of its own with the keyboard, under a `window:bar` token; the keys again close it and leave no
/// window and no token.
fn lone_prompt_check(app: &AppHandle) -> Value {
    let bar_token = || {
        windows::core(app)
            .and_then(|c| c.token_names().ok())
            .map(|t| t.iter().any(|n| n == "window:bar"))
    };
    crate::bar::hotkey(app);
    let t = Instant::now();
    let shown = loop {
        let w = app.get_webview_window(BAR);
        if w.as_ref().is_some_and(|w| probe::is_visible(hwnd(w))) || t.elapsed().as_secs() >= 10 {
            break w;
        }
        sleep(Duration::from_millis(50));
    };
    let h = shown.as_ref().map_or(0, hwnd);
    let opened = h != 0 && probe::is_visible(h);
    let keyboard = opened && wait_foreground(|fg| fg == h);
    let token = bar_token() == Some(true);
    crate::bar::hotkey(app);
    let t = Instant::now();
    while app.get_webview_window(BAR).is_some() && t.elapsed() < Duration::from_secs(5) {
        sleep(Duration::from_millis(50));
    }
    let closed = app.get_webview_window(BAR).is_none();
    let token_gone = wait_until(|| bar_token() == Some(false));
    json!({
        "ok": opened && keyboard && token && closed && token_gone,
        "opened": opened,
        "hasTheKeyboard": keyboard,
        "tokenWindowBar": token,
        "closedOnTheKeysAgain": closed,
        "tokenRevoked": token_gone,
    })
}

/// The widget windows open now that are not kept bodies: the focus views. A home with bodies
/// kept open (#700) has them beside the console through every stage, and back after a core
/// crash, so the focus stages count only the others (#703).
fn focus_windows(app: &AppHandle) -> Vec<String> {
    widget_windows(app)
        .iter()
        .map(|w| w.label().to_string())
        .filter(|label| !scene::is_kept(app, label))
        .collect()
}

/// The portals the focus stages may open, and the one they start with (#703): every portal with
/// a widget but the kept ones, whose row opens no focus view; the belt's first of them, else the
/// first. A kept portal first in the list would leave those stages with nothing open.
fn free_portals(
    widgets: &[String],
    kept: &[String],
    belt: &[String],
) -> (Vec<String>, Option<String>) {
    let free: Vec<String> = widgets
        .iter()
        .filter(|w| !kept.contains(w))
        .cloned()
        .collect();
    let first = belt
        .iter()
        .find(|id| free.contains(id))
        .or(free.first())
        .cloned();
    (free, first)
}

/// Waits until a window's page has fitted it, then a moment more.
fn wait_fitted(app: &AppHandle, label: &str) -> bool {
    let t = Instant::now();
    while !windows::is_fitted(app, label) && t.elapsed() < Duration::from_secs(10) {
        sleep(Duration::from_millis(20));
    }
    sleep(Duration::from_millis(500));
    windows::is_fitted(app, label)
}

/// focusOne (#392): two focus requests in a row (two portals when there are two) leave one focus
/// window, in the console's pane, with no region, above the scene window, below the owner's app
/// (the test app) and clear of every tile. Then a view Enter asks for while the scene has the
/// keyboard takes it, and gives it back to the scene when it closes; the owner's app gets it back
/// after. A wide body stays in the pane (wide_body). Leaves the second view open, as a click
/// opens it.
fn focus_one_check(app: &AppHandle, widgets: &[String], user_app: Hwnd) -> Value {
    let Some(first) = widgets.first() else {
        return json!({ "ok": false, "error": "no portal" });
    };
    let second = widgets.get(1).unwrap_or(first);
    let label = format!("{WIDGET_PREFIX}{second}");
    let had = has_focus(user_app);
    // From nothing open, two requests back to back, the second landing before the first view has
    // fitted. The first claims the keyboard while the owner's app has it: it must not take it.
    let asked = scene::request_focus(app, None, false)
        .and_then(|()| scene::request_focus(app, Some(first), true))
        .and_then(|()| scene::request_focus(app, Some(second), false));
    let fitted = wait_fitted(app, &label);
    let app_kept_keys = if user_app == 0 {
        json!(false)
    } else {
        kept_focus(user_app, had)
    };
    let open = focus_windows(app);
    let one = open == [label.clone()];
    let h = app.get_webview_window(&label).map_or(0, |w| hwnd(&w));
    let scene_h = scene_hwnd(app);
    let got = rect_of(h);
    let inside = scene::focus_rect(app, &label)
        .zip(got)
        .is_some_and(|(r, g)| {
            g.x >= r.x - 1
                && g.y >= r.y - 1
                && g.x + g.width <= r.x + r.width + 1
                && g.y + g.height <= r.y + r.height + 1
        });
    let clear_of_slots = scene::placed(app).zip(got).is_some_and(|((m, plan), g)| {
        plan.slots.iter().all(|s| {
            let s = scene_physical(&m, s);
            let w = (s.x + s.width).min(g.x + g.width) - s.x.max(g.x);
            let h = (s.y + s.height).min(g.y + g.height) - s.y.max(g.y);
            w <= 1 || h <= 1
        })
    });
    let above_scene = h != 0 && below(h).contains(&scene_h);
    let below_app = h != 0 && user_app != 0 && below(user_app).contains(&h);
    // #695, ADR-0069: in the pane, whatever it measures; a rectangle.
    let place = scene::place_of(app, &label);
    let pane_ok = h != 0 && !region::has(h) && place == Some(scene::FocusPlace::Pane);

    // From the keyboard: the scene has it, Enter on a row opens a view that takes it, and the
    // view's close gives it back to the scene.
    let _ = on_main(app, move || focus::force_foreground(scene_h));
    sleep(Duration::from_millis(300));
    let key_label = format!("{WIDGET_PREFIX}{first}");
    let key_open = scene::request_focus(app, Some(first), true).is_ok();
    wait_fitted(app, &key_label);
    let key_h = app.get_webview_window(&key_label).map_or(0, |w| hwnd(&w));
    let took_keys = key_open && key_h != 0 && focus::foreground() == key_h;
    let closed = scene::request_focus(app, None, false).is_ok();
    sleep(Duration::from_millis(300));
    let gave_back = closed && focus::foreground() == scene_h;
    let had_back = user_app != 0 && {
        let _ = on_main(app, move || focus::force_foreground(user_app));
        has_focus(user_app)
    };
    let wide = wide_body(app, first);
    let shared = hub_or_body(app, first);
    // A click's view again, for the stages after this one; it must not take the keyboard.
    let reopened =
        scene::request_focus(app, Some(second), false).is_ok() && wait_fitted(app, &label);
    let kept = kept_focus(user_app, had_back);
    json!({
        "ok": asked.is_ok() && fitted && one && inside && clear_of_slots && above_scene
            && below_app && focus_ok(&app_kept_keys) && took_keys && gave_back && reopened
            && focus_ok(&kept)
            && pane_ok && wide["ok"] == true && shared["ok"] == true,
        "portals": [first, second],
        "asked": asked.err().unwrap_or_else(|| "yes".into()),
        "fitted": fitted,
        "focusWindows": open,
        "place": place.map(scene::FocusPlace::word),
        "inPaneWithNoRegion": pane_ok,
        "wideStaysInPane": wide,
        "hubOrBody": shared,
        "insideItsRect": inside,
        "clearOfSlots": clear_of_slots,
        "aboveScene": above_scene,
        "belowTestApp": below_app,
        "keyboardClaimLeftAppFocus": app_kept_keys,
        "keyboardTookFocus": took_keys,
        "closeGaveFocusBack": gave_back,
        "clickOpenKeptAppFocus": if reopened { kept } else { json!(false) },
    })
}

/// wideStaysInPane (#1267, ADR-0069): a body measured wider than the console's pane stays in it,
/// fitted in place: after the fit settles it is still the open body in the pane, the same window
/// at the pane's rect with no region, and the shell noted it once (scene::claim_wide_note). A fit
/// as wide as the live view and its frame (720 px, apps/ui/src/widget/focus.ts) stands in for the
/// page's measure, as a page that sends no viewport.
fn wide_body(app: &AppHandle, portal: &str) -> Value {
    let label = format!("{WIDGET_PREFIX}{portal}");
    let opened = scene::request_focus(app, Some(portal), false).is_ok() && wait_fitted(app, &label);
    let in_pane = scene::pane_room(app, &label).is_some();
    let before = app.get_webview_window(&label).map_or(0, |w| hwnd(&w));
    let refit = in_pane && windows::refit(app, &label, 720.0, 480.0).is_ok();
    sleep(Duration::from_millis(800));
    let h = app.get_webview_window(&label).map_or(0, |w| hwnd(&w));
    let stayed = scene::focus_plugin(app).as_deref() == Some(portal)
        && scene::place_of(app, &label) == Some(scene::FocusPlace::Pane)
        && focus_windows(app) == [label.clone()];
    let same_window = h != 0 && h == before;
    let no_region = h != 0 && !region::has(h);
    let at_pane = scene::placed(app)
        .zip(rect_of(h))
        .is_some_and(|((m, p), g)| near(g, scene_physical(&m, &p.interior)));
    // Claimed already by the refit: a second claim for the same open is refused.
    let noted = refit && !scene::claim_wide_note(app, &label);
    let _ = scene::request_focus(app, None, false);
    json!({
        "ok": opened && refit && stayed && same_window && no_region && at_pane && noted,
        "openedInPane": opened && in_pane,
        "stayedInPane": stayed,
        "sameWindow": same_window,
        "noRegion": no_region,
        "atPaneRect": at_pane,
        "fittedInPlaceNoted": noted,
    })
}

/// hubOrBody (#436): the hub and a body never show together. Entering the hub closes an open
/// body, and opening a body leaves the hub. Ends with neither open.
fn hub_or_body(app: &AppHandle, portal: &str) -> Value {
    let label = format!("{WIDGET_PREFIX}{portal}");
    let body = scene::request_focus(app, Some(portal), false).is_ok() && wait_fitted(app, &label);
    let entered = scene::enter(app, Some("widgets"), false).is_ok();
    sleep(Duration::from_millis(500));
    let hub_closed_body = entered
        && scene::hub_open(app)
        && scene::focus_plugin(app).is_none()
        && focus_windows(app).is_empty();
    let reopened =
        scene::request_focus(app, Some(portal), false).is_ok() && wait_fitted(app, &label);
    let body_left_hub = reopened && !scene::hub_open(app) && app.get_webview_window(HUB).is_none();
    scene::leave(app);
    let _ = scene::request_focus(app, None, false);
    json!({
        "ok": body && hub_closed_body && body_left_hub,
        "hubClosesTheBody": hub_closed_body,
        "bodyLeavesTheHub": body_left_hub,
    })
}

/// Waits for what the last change moved to settle (ADR-0069, decision 8): no move for a moment
/// (a kept body that fitted itself during one places the scene again after it), up to three
/// seconds, then a moment more for the windows to land.
fn settle(app: &AppHandle) {
    let t = Instant::now();
    let mut still = 0;
    while still < 5 && t.elapsed() < Duration::from_secs(3) {
        sleep(Duration::from_millis(30));
        still = if scene::moving(app) { 0 } else { still + 1 };
    }
    sleep(Duration::from_millis(200));
}

/// Waits until the open focus view is in `place`, up to five seconds.
fn wait_place(app: &AppHandle, label: &str, place: scene::FocusPlace) -> bool {
    let t = Instant::now();
    while scene::place_of(app, label) != Some(place) && t.elapsed() < Duration::from_secs(5) {
        sleep(Duration::from_millis(20));
    }
    sleep(Duration::from_millis(500));
    scene::place_of(app, label) == Some(place)
}

/// The page's address carries a mark the stage set, from the same window: the page was never
/// loaded again (a load would start from the shell's address, with no mark).
fn marked(app: &AppHandle, label: &str, mark: &str) -> bool {
    app.get_webview_window(label)
        .and_then(|w| w.url().ok())
        .is_some_and(|u| u.query().is_some_and(|q| q.contains(mark)))
}

/// What a body's window did while the console moved round it (ADR-0070), looked at every couple
/// of milliseconds for longer than a move takes.
#[derive(Default)]
struct Watched {
    /// How many looks found it under the scene window, whose see-through panel then covers it:
    /// the body flashes away.
    under: u32,
    looks: u32,
    /// Each width and height it had, once each: its two ends and nothing between.
    sizes: Vec<(i32, i32)>,
}

impl Watched {
    fn ok(&self) -> bool {
        self.looks > 0 && self.under == 0 && self.sizes.len() <= 2
    }
}

/// What the prompt's row did while the console moved round it (#1295): each width its window
/// had; the looks whose region reached past the window's right edge, where the window's square
/// edge shows, a shape that is neither of the row's two; and the looks taken while no move ran
/// whose region did not end at that edge. The rule (bar.rs, land) is that the region never
/// reaches past the window, and is the window's own shape once it rests. While the shell gives
/// the row its new place, its size and its region change in two calls, and the size call lays
/// the page out again before it returns, so for a few milliseconds the region may be short of
/// the window: what shows is then the row's other shape, never a wrong one, so those looks are
/// not counted. A look counts only when the window's rect was the same before and after its
/// region was read, so the probe never pairs a rect and a region from two moments.
#[derive(Default)]
struct RowWatched {
    looks: u32,
    widths: Vec<i32>,
    past: u32,
    off_at_rest: u32,
}

impl RowWatched {
    fn ok(&self) -> bool {
        self.looks > 0 && self.widths.len() <= 2 && self.past == 0 && self.off_at_rest == 0
    }
}

/// Where the region of the window `h`, at `r`, ends against its right edge on its row's middle
/// line (22 logical px up from its foot, clear of the rounded corners): whether it reaches the
/// edge, and whether it goes past it.
fn region_edge(h: Hwnd, r: Rect, scale: f64) -> (bool, bool) {
    let y = r.height - (22.0 * scale).round() as i32;
    (
        region::contains(h, r.width - 2, y),
        region::contains(h, r.width + 1, y),
    )
}

/// The body's window `h` and the prompt's row, looked at together while the console moves.
fn watch_move(app: &AppHandle, h: Hwnd) -> (Watched, RowWatched) {
    let scene = scene_hwnd(app);
    let row = app.get_webview_window(BAR).map_or(0, |w| hwnd(&w));
    let scale = scene::placed(app).map_or(1.0, |(m, _)| m.scale);
    let (mut seen, mut prompt) = (Watched::default(), RowWatched::default());
    let t = Instant::now();
    while t.elapsed() < Duration::from_millis(1500) {
        seen.looks += 1;
        seen.under += u32::from(!probe::is_above(h, scene));
        if let Some(r) = rect_of(h)
            && !seen.sizes.contains(&(r.width, r.height))
        {
            seen.sizes.push((r.width, r.height));
        }
        let rest = !scene::moving(app);
        if let Some(r) = rect_of(row) {
            let (reaches, past) = region_edge(row, r, scale);
            let rested = rest && !scene::moving(app);
            if rect_of(row) == Some(r) {
                prompt.looks += 1;
                if !prompt.widths.contains(&r.width) {
                    prompt.widths.push(r.width);
                }
                prompt.past += u32::from(past);
                prompt.off_at_rest += u32::from(rested && !(reaches && !past));
            }
        }
        sleep(Duration::from_millis(2));
    }
    (seen, prompt)
}

/// Whether the prompt's row is the console `c`'s width (#1295): its left and right edges the
/// panel's at its own foot, and its window there, its left edge, its width and its foot (what it
/// has open above the row changes only its top).
fn prompt_row_at(app: &AppHandle, c: Option<&geo::console::ConsoleParts>) -> bool {
    let Some(((m, _), c)) = scene::placed(app).zip(c) else {
        return false;
    };
    let spans = c.prompt.x == c.panel.x && c.prompt.right() == c.panel.right();
    let want = scene_physical(&m, &c.prompt);
    let at = app
        .get_webview_window(BAR)
        .and_then(|w| rect_of(hwnd(&w)))
        .is_some_and(|g| {
            (g.x - want.x).abs() <= 1
                && (g.width - want.width).abs() <= 1
                && (g.y + g.height - (want.y + want.height)).abs() <= 1
        });
    spans && at
}

/// What the grow stage's body asks for expanded (scene::set_wide): wider than the open pane, so
/// the console takes the band's columns beside it where there are any (four of 288 on a portrait
/// screen 1440 wide), and the prompt's row has two widths to keep to (#1295).
const GROW_WIDE: (f64, f64) = (1200.0, 760.0);

/// grow (#1268, ADR-0069, decision 2): a body in the pane grows the console through its own
/// widget_page (the frame's expand control), and sinks it back. Grown, it is the same window (the
/// same handle, its page not served again and a mark the stage set in its address still there),
/// at the grown pane's rect with no region, the console grown and larger; shrunk, the console's
/// rects and the window's are exactly what they were. The body asks for GROW_WIDE, so the console
/// grows wider where the band has the columns. The prompt's row is the console's width while it
/// is grown and after it shrinks, its left and right edges the panel's; while the console grows
/// and sinks its window has only its two widths, its region never reaches past the window, and it
/// ends at the window's right edge once the window rests (#1295, RowWatched). A grown console
/// shrinks first: entering the hub closes the body and leaves the console ungrown, and so does
/// closing the console. Each measure waits for the move to settle. Ends with nothing open, the
/// console closed and the body's own wide layout back.
fn grow_check(app: &AppHandle, portal: &str) -> Value {
    use scene::FocusPlace::{Grown, Pane};
    let label = format!("{WIDGET_PREFIX}{portal}");
    scene::set_wide(app, Some(GROW_WIDE));
    let _ = scene::request_focus(app, None, false);
    let opened = scene::request_focus(app, Some(portal), false).is_ok() && wait_fitted(app, &label);
    settle(app);
    let home = scene::place_of(app, &label);
    let before = app.get_webview_window(&label).map_or(0, |w| hwnd(&w));
    let (console_was, rect_was) = (scene::console(app), rect_of(before));
    // A mark in the page's own address, set without a load; a page loaded again loses it.
    let mark = format!("wbgrow{}", scene::instance(app));
    ui::forget(&label);
    if let Some(w) = app.get_webview_window(&label) {
        let _ = w.eval(format!(
            "history.replaceState(history.state, '', '?{mark}' + location.hash)"
        ));
    }
    sleep(Duration::from_millis(300));
    let mark_set = marked(app, &label, &mark);
    // Grown through the page's own command, as the frame's control calls it (its capability and
    // widget_page's guard included).
    if let Some(w) = app.get_webview_window(&label) {
        let _ = w.eval("window.__TAURI_INTERNALS__.invoke('widget_page', { on: true })");
    }
    let (growing, row_growing) = watch_move(app, before);
    let grew = wait_place(app, &label, Grown);
    settle(app);
    let h = app.get_webview_window(&label).map_or(0, |w| hwnd(&w));
    let same_window =
        h != 0 && h == before && ui::served(&label).is_none() && marked(app, &label, &mark);
    let grown = scene::console(app);
    let larger = grown
        .as_ref()
        .zip(console_was.as_ref())
        .is_some_and(|(g, o)| {
            g.grown
                && g.panel.width >= o.panel.width
                && g.panel.height >= o.panel.height
                && (g.panel.width > o.panel.width || g.panel.height > o.panel.height)
                && (g.prompt.bottom(), g.prompt.height) == (o.prompt.bottom(), o.prompt.height)
        });
    let wider = grown
        .as_ref()
        .zip(console_was.as_ref())
        .is_some_and(|(g, o)| g.panel.width > o.panel.width);
    let row_grown = prompt_row_at(app, grown.as_ref());
    let at_grown = scene::placed(app)
        .zip(rect_of(h))
        .zip(grown.as_ref())
        .is_some_and(|(((m, p), g), c)| {
            p.interior == c.pane && near(g, scene_physical(&m, &c.pane))
        });
    let no_region = h != 0 && !region::has(h);
    // Back through the same command: the console and the window exactly as they were.
    if let Some(w) = app.get_webview_window(&label) {
        let _ = w.eval("window.__TAURI_INTERNALS__.invoke('widget_page', { on: false })");
    }
    let (sinking, row_sinking) = watch_move(app, before);
    let shrank = wait_place(app, &label, Pane);
    settle(app);
    let row_back = prompt_row_at(app, scene::console(app).as_ref());
    let h2 = app.get_webview_window(&label).map_or(0, |w| hwnd(&w));
    let back = shrank
        && h2 == before
        && scene::console(app) == console_was
        && rect_of(h2).zip(rect_was).is_some_and(|(g, w)| near(g, w))
        && ui::served(&label).is_none()
        && marked(app, &label, &mark);
    // Shrinking first: entering the hub, and closing the console, each leave it ungrown with the
    // body closed.
    scene::to_place(app, &label, true);
    settle(app);
    let entered = scene::enter(app, Some("widgets"), false).is_ok();
    settle(app);
    let hub_shrank = entered
        && scene::hub_open(app)
        && scene::focus_plugin(app).is_none()
        && scene::console(app).is_some_and(|c| !c.grown);
    scene::leave(app);
    let reopened =
        scene::request_focus(app, Some(portal), false).is_ok() && wait_fitted(app, &label);
    scene::to_place(app, &label, true);
    settle(app);
    let closed = reopened && scene::set_console(app, false).is_ok();
    settle(app);
    let console_shrank = closed
        && scene::focus_plugin(app).is_none()
        && focus_windows(app).is_empty()
        && scene::console(app).is_some_and(|c| !c.grown && !c.open);
    scene::set_wide(app, None);
    let rows = row_grown && row_back && row_growing.ok() && row_sinking.ok();
    json!({
        "ok": opened && home == Some(Pane) && mark_set && grew && same_window && larger && at_grown
            && no_region && back && hub_shrank && console_shrank && growing.ok() && sinking.ok()
            && rows,
        "whileGrowing": { "underTheScene": growing.under, "looks": growing.looks,
            "sizes": growing.sizes.len() },
        "whileShrinking": { "underTheScene": sinking.under, "looks": sinking.looks,
            "sizes": sinking.sizes.len() },
        "consoleWider": wider,
        "promptRowSpansTheGrownConsole": row_grown,
        "promptRowSpansTheConsoleAfterTheShrink": row_back,
        "promptWhileGrowing": { "looks": row_growing.looks, "widths": row_growing.widths.len(),
            "regionPastTheWindow": row_growing.past,
            "regionOffAtRest": row_growing.off_at_rest },
        "promptWhileShrinking": { "looks": row_sinking.looks, "widths": row_sinking.widths.len(),
            "regionPastTheWindow": row_sinking.past,
            "regionOffAtRest": row_sinking.off_at_rest },
        "portal": portal,
        "openedIn": home.map(scene::FocusPlace::word),
        "markSet": mark_set,
        "grew": grew,
        "sameWindowNotReloaded": same_window,
        "consoleLarger": larger,
        "atGrownPaneRect": at_grown,
        "noRegion": no_region,
        "shrankToTheRectsItHad": back,
        "enteringTheHubShrinksFirst": hub_shrank,
        "closingTheConsoleShrinksFirst": console_shrank,
    })
}

/// What the grid stage measures in one state, after the move settled: the console's parts, the
/// kept bodies' rects as placed, and each window it owns that the stage watches (physical px).
#[derive(Clone, Debug, PartialEq)]
struct GridShot {
    console: Option<geo::console::ConsoleParts>,
    kept: Vec<(String, Option<geo::LRect>)>,
    windows: Vec<(String, Option<Rect>)>,
}

fn grid_shot(app: &AppHandle, labels: &[String]) -> GridShot {
    GridShot {
        console: scene::console(app),
        kept: scene::kept_rule(app),
        windows: labels
            .iter()
            .map(|l| {
                let r = app
                    .get_webview_window(l)
                    .map(|w| hwnd(&w))
                    .and_then(rect_of);
                (l.clone(), r)
            })
            .collect(),
    }
}

/// One state of the grid stage on its own: the tiles and the kept rects are what the grid's rule
/// says for the console as it is now (scene::grid_rule), each flowing kept window is its block,
/// and the placed one (`placed`, by label) is where it was saved.
fn grid_state_ok(app: &AppHandle, shot: &GridShot, placed: &str) -> (bool, Value) {
    let Some(((m, _), console)) = scene::placed(app).zip(shot.console.as_ref()) else {
        return (false, json!({ "error": "the scene is not placed" }));
    };
    let ruled = scene::grid_rule(app).is_some_and(|(tiles, kept)| {
        tiles == console.tiles && kept == shot.kept.iter().map(|(_, r)| *r).collect::<Vec<_>>()
    });
    let mut off = Vec::new();
    for (p, r) in &shot.kept {
        let label = format!("{WIDGET_PREFIX}{p}");
        let window = shot
            .windows
            .iter()
            .find(|(l, _)| *l == label)
            .and_then(|(_, g)| *g);
        let at = r
            .zip(window)
            .is_some_and(|(r, g)| near(g, scene_physical(&m, &r)));
        if !at {
            off.push(label);
        }
    }
    let placed_there = shot
        .kept
        .iter()
        .find(|(p, _)| format!("{WIDGET_PREFIX}{p}") == placed)
        .is_some_and(|(_, r)| r.is_some());
    let ok = ruled && off.is_empty() && placed_there;
    (
        ok,
        json!({
            "ok": ok,
            "tilesAndBodiesByTheRule": ruled,
            "keptWindowsOffTheirBlocks": off,
            "placedBodyShown": placed_there,
            "tiles": console.tiles.len(),
            "open": console.open,
            "grown": console.grown,
            "motion": scene::last_motion(app),
        }),
    )
}

/// grid (#1269, ADR-0069 decision 4) and reducedMotion (decision 5): with three portals at a
/// glance (set through core, as the hub does, on the throwaway home), two kept open and one of
/// them placed by the owner (its place saved through core), the console is closed, opened, grown
/// around a body and shrunk, and closed again, each after the move settled. In every state the
/// tiles and the kept bodies are where the grid's rule puts them for the console as it is, each
/// flowing kept window on its block, and the placed body's window never moves. Then the same
/// steps under reduced motion (the shell's switch for Windows' setting): every placement is a
/// jump (`motion.ms` 0, no move running), and every state ends at the same rects. Everything set
/// goes back after.
fn grid_check(app: &AppHandle, body: &str, free: &[String]) -> (Value, Value) {
    let skipped = || json!({ "ok": true, "skipped": "fewer than three free portals" });
    let others: Vec<&String> = free.iter().filter(|p| *p != body).collect();
    let (Some(a), Some(b)) = (others.first(), others.get(1)) else {
        return (skipped(), skipped());
    };
    let Some(core) = windows::core(app) else {
        return (json!({ "ok": false, "error": "core is down" }), skipped());
    };
    let _ = scene::request_focus(app, None, false);
    let _ = scene::set_console(app, false);
    // Three tiles at least: the portals off now go to a glance, and back off after.
    let Some(before) = core.layout().ok().map(|l| l.scene) else {
        return (json!({ "ok": false, "error": "no layout" }), skipped());
    };
    let off_now = |w: &&String| {
        !before.kept.contains(w)
            && !before.slot_portals.iter().flatten().any(|p| p == *w)
            && **w != body
            && *w != *a
            && *w != *b
    };
    let glanced: Vec<&String> = free
        .iter()
        .filter(off_now)
        .take(3usize.saturating_sub(before.slots))
        .filter(|w| core.save_desktop(w, "glance").is_ok())
        .collect();
    // Two kept open; the second placed by the owner, high on the right, out of the console's way.
    let kept_ok = core.save_kept(a, true).is_ok() && core.save_kept(b, true).is_ok();
    scene::read_settings(app);
    scene::apply(app);
    let open = wait_kept(app, a, true) && wait_kept(app, b, true);
    let placed_label = format!("{WIDGET_PREFIX}{b}");
    let place = scene::placed(app).map(|(m, _)| {
        let work = geo::scene_work(&m);
        ((work.right() - 700.0).floor(), 40.0)
    });
    let place_ok = place.is_some_and(|p| core.save_place(b, Some(p)).is_ok());
    scene::read_settings(app);
    scene::apply(app);
    settle(app);
    let labels = vec![format!("{WIDGET_PREFIX}{a}"), placed_label.clone()];
    let body_label = format!("{WIDGET_PREFIX}{body}");
    // The four changes, from closed: open, grow (a body in the pane), shrink, close.
    let run = |reduced: bool| {
        scene::set_reduced_motion(app, reduced.then_some(true));
        // A placement that moves nothing, so the first state is measured against this switch.
        scene::apply(app);
        settle(app);
        let mut shots = Vec::new();
        let mut states = Vec::new();
        let mut jumps = true;
        let step = |shots: &mut Vec<GridShot>, states: &mut Vec<Value>, jumps: &mut bool| {
            if reduced {
                *jumps &= !scene::moving(app) && scene::last_motion(app)["ms"] == 0;
            }
            settle(app);
            let shot = grid_shot(app, &labels);
            let (_, v) = grid_state_ok(app, &shot, &placed_label);
            states.push(v);
            shots.push(shot);
        };
        let _ = scene::set_console(app, false);
        step(&mut shots, &mut states, &mut jumps);
        let _ = scene::set_console(app, true);
        step(&mut shots, &mut states, &mut jumps);
        let _ =
            scene::request_focus(app, Some(body), false).is_ok() && wait_fitted(app, &body_label);
        scene::to_place(app, &body_label, true);
        step(&mut shots, &mut states, &mut jumps);
        scene::to_place(app, &body_label, false);
        step(&mut shots, &mut states, &mut jumps);
        let _ = scene::set_console(app, false);
        step(&mut shots, &mut states, &mut jumps);
        scene::set_reduced_motion(app, None);
        (shots, states, jumps)
    };
    let (shots, states, _) = run(false);
    let all_ok = states.iter().all(|v| v["ok"] == true);
    // The placed body's window never moved, through all four.
    let placed_still = shots
        .iter()
        .map(|s| s.windows[1].1)
        .collect::<Vec<_>>()
        .windows(2)
        .all(|w| w[0].is_some() && w[0] == w[1]);
    // Grown, the console did grow, and closing again is where it started.
    let grew = shots[2].console.as_ref().is_some_and(|c| c.grown);
    let back = shots[0] == shots[4];
    let grid = json!({
        "ok": kept_ok && open && place_ok && all_ok && placed_still && grew && back,
        "glanced": glanced.len(),
        "keptAndPlaced": kept_ok && open && place_ok,
        "states": states,
        "placedBodyNeverMoved": placed_still,
        "grew": grew,
        "closedAgainAsAtFirst": back,
    });
    let (reduced, reduced_states, jumps) = run(true);
    let same = reduced.len() == shots.len()
        && reduced.iter().zip(&shots).all(|(r, s)| {
            r.console == s.console
                && r.kept == s.kept
                && r.windows
                    .iter()
                    .zip(&s.windows)
                    .all(|((_, x), (_, y))| x.zip(*y).is_some_and(|(x, y)| near(x, y)))
        });
    let reduced_ok = reduced_states.iter().all(|v| v["ok"] == true);
    let reduced_motion = json!({
        "ok": jumps && same && reduced_ok,
        "everyPlacementAJump": jumps,
        "sameEndRects": same,
        "byTheRule": reduced_ok,
    });
    // Everything set goes back: the place, the kept bodies, the glances.
    let _ = scene::request_focus(app, None, false);
    let _ = core.save_place(b, None);
    let _ = core.save_kept(b, false);
    let _ = core.save_kept(a, false);
    for w in &glanced {
        let _ = core.save_desktop(w, "off");
    }
    scene::read_settings(app);
    scene::apply(app);
    let _ = wait_kept(app, a, false) && wait_kept(app, b, false);
    settle(app);
    (grid, reduced_motion)
}

/// slotOpen (#472, #695): with the first tile showing `portal` (a stand-in, nothing saved), its
/// body opens from the tile in the console's pane, whatever it measures: the only
/// focus window, within its place's rect, rectangular with no region, over no tile; a tile that
/// does not show the portal refuses; closing leaves no focus window. Ends with nothing open and
/// the tiles as the settings say.
fn slot_open_check(app: &AppHandle, portal: &str) -> Value {
    let Some((_, plan)) = scene::placed(app) else {
        return json!({ "ok": false, "error": "the scene is not placed" });
    };
    if plan.slots.is_empty() {
        return json!({ "ok": true, "skipped": "no slot" });
    }
    let label = format!("{WIDGET_PREFIX}{portal}");
    let _ = scene::request_focus(app, None, false);
    scene::show_in_slots(app, Some(vec![Some(portal.to_string())]));
    let refused = scene::open_focus(app, Some("zorbulon"), false, false, Some(0)).is_err()
        && scene::open_focus(app, Some(portal), false, false, Some(1)).is_err()
        && scene::focus_plugin(app).is_none();
    let opened = scene::open_focus(app, Some(portal), false, false, Some(0)).is_ok()
        && wait_fitted(app, &label);
    let in_pane = scene::place_of(app, &label) == Some(scene::FocusPlace::Pane);
    let one = focus_windows(app).len() == 1;
    let h = app.get_webview_window(&label).map_or(0, |w| hwnd(&w));
    let at_rect = scene::focus_rect(app, &label)
        .zip(rect_of(h))
        .is_some_and(|(r, g)| within(g, r));
    let clear = scene::placed(app)
        .zip(rect_of(h))
        .is_some_and(|((m, p), g)| {
            p.slots.iter().all(|s| {
                let f = scene_physical(&m, s);
                g.x >= f.x + f.width
                    || f.x >= g.x + g.width
                    || g.y >= f.y + f.height
                    || f.y >= g.y + g.height
            })
        });
    let no_region = h != 0 && !region::has(h);
    let _ = scene::request_focus(app, None, false);
    sleep(Duration::from_millis(300));
    let closed = scene::focus_plugin(app).is_none() && focus_windows(app).is_empty();
    scene::show_in_slots(app, None);
    json!({
        "ok": refused && opened && in_pane && one && at_rect && clear && no_region && closed,
        "othersRefused": refused,
        "opened": opened,
        "inPane": in_pane,
        "oneFocusWindow": one,
        "withinItsPlace": at_rect,
        "overNoTile": clear,
        "noRegion": no_region,
        "closed": closed,
    })
}

/// The console (#695), whatever style the home has saved: its rectangles inside the work area, the
/// region the strip alone while closed and the body too while open, a body opening the console and
/// taking the pane's rect with `place=pane` in its address, closing the console closing that body,
/// and the strip's prompt control refused, leaving the prompt unfocused, while the owner's app has
/// the foreground.
fn console_check(app: &AppHandle, portal: &str, widgets: &[String]) -> Value {
    let label = format!("{WIDGET_PREFIX}{portal}");
    let _ = scene::request_focus(app, None, false);
    // The stages before this one opened bodies in the pane, which opened the console: closed
    // again, as at start.
    let _ = scene::set_console(app, false);
    sleep(Duration::from_millis(300));
    let scene_h = scene_hwnd(app);
    // A point in the middle of a rect, from the scene window's top-left.
    let mid = |m: &Monitor, r: &geo::LRect| {
        let p = scene_physical(m, r);
        (p.x - m.work.x + p.width / 2, p.y - m.work.y + p.height / 2)
    };
    let hits = |m: &Monitor, r: &geo::LRect| {
        let (x, y) = mid(m, r);
        region::contains(scene_h, x, y)
    };
    let shut = scene::console(app).zip(scene::placed(app));
    let (closed_ok, inside) = shut.as_ref().map_or((false, false), |(c, (m, _))| {
        let work = geo::scene_work(m);
        let inside = [c.panel, c.strip, c.body, c.rail, c.pane]
            .iter()
            .chain(&c.tiles)
            .all(|r| r.inside(&work));
        let tiles = c.tiles.iter().all(|t| hits(m, t));
        (
            !c.open && hits(m, &c.panel) && !hits(m, &c.pane) && tiles,
            inside,
        )
    });
    let rects = scene_rects_check(app);
    let kept = kept_placed(app);

    // A body opens the console and takes the pane.
    let opened = scene::request_focus(app, Some(portal), false).is_ok() && wait_fitted(app, &label);
    let w = app.get_webview_window(&label);
    let in_pane = scene::place_of(app, &label) == Some(scene::FocusPlace::Pane);
    let address = w
        .as_ref()
        .and_then(|w| w.url().ok())
        .is_some_and(|u| u.as_str().ends_with("place=pane"));
    let h = w.as_ref().map_or(0, hwnd);
    let open = scene::console(app).zip(scene::placed(app));
    let (open_ok, at_pane) = open.as_ref().map_or((false, false), |(c, (m, _))| {
        let at = rect_of(h).is_some_and(|g| near(g, scene_physical(m, &c.pane)));
        (c.open && hits(m, &c.pane), at)
    });
    let no_region = h != 0 && !region::has(h);

    // Closing the console closes the body in the pane; opening and closing it again sends new
    // rectangles each time.
    let closes = scene::set_console(app, false).is_ok();
    sleep(Duration::from_millis(300));
    let body_closed = scene::focus_plugin(app).is_none() && focus_windows(app).is_empty();
    let reopened =
        scene::set_console(app, true).is_ok() && scene::console(app).is_some_and(|c| c.open);
    let shut_again =
        scene::set_console(app, false).is_ok() && scene::console(app).is_some_and(|c| !c.open);

    // The prompt (#974): the strip's control from a scene that is not the foreground window (the
    // owner's app has it) is refused, and the prompt does not take the focus.
    let prompt_h = app.get_webview_window(BAR).map_or(0, |w| hwnd(&w));
    let bar_refused = focus::foreground() != scene_h && scene::show_bar(app).is_err() && {
        sleep(Duration::from_millis(300));
        prompt_h != 0 && focus::foreground() != prompt_h
    };

    let _ = scene::request_focus(app, None, false);
    let tiles = glance_tiles(app, widgets);
    json!({
        "ok": closed_ok && inside && rects["ok"] == true && tiles["ok"] == true
            && kept["ok"] == true && opened && in_pane && address && open_ok && at_pane
            && no_region && closes && body_closed && reopened && shut_again && bar_refused,
        "closedRegionIsTheStrip": closed_ok,
        "insideWorkArea": inside,
        "rects": rects,
        "tilesShown": tiles,
        "keptPlaced": kept,
        "bodyOpened": opened,
        "inPane": in_pane,
        "addressSaysPane": address,
        "openRegionHasTheBody": open_ok,
        "atPaneRect": at_pane,
        "bodyHasNoRegion": no_region,
        "closingClosesTheBody": closes && body_closed,
        "opensAndClosesAgain": reopened && shut_again,
        "promptNotFocusedWithoutAClick": bar_refused,
    })
}

/// prompt (#974): the prompt's window is there with the scene's windows: at the console's prompt
/// rect, which the scene window's region leaves out (so the scene covers no part of it, though it
/// is not the scene's owned window), its page from core, under a token of its own
/// (`window:bar`); hidden and shown with the scene. No page focuses it: the strip's control from
/// a scene that is not the foreground window is refused and leaves the focus where it was. Its
/// page's title grows it upward from the row's bottom edge, on top of every window, and grown it
/// stays on top when it gains and loses the focus; its title brings it back to the row, let down.
/// What it opens never covers the strip, closed or open, and never the rail while open (#1004).
/// Its hotkey's command gives it the keyboard, on top while it has it, and, pressed again, gives
/// the keyboard back to the window that had it, at the bottom again; `Prompt (close)` does the
/// same. On an open console the chat takes the pane's whole height, with a line in its thread and
/// after "New chat" emptied it (#1028, chat_place_check). The owner's app has the focus again
/// after. Where the foreground went is read as `moved` reads it, so a desktop in use leaves those
/// reads not run (#997).
fn prompt_check(app: &AppHandle, user_app: Hwnd) -> Value {
    let Some(w) = app.get_webview_window(BAR) else {
        return json!({ "ok": false, "error": "no prompt window" });
    };
    // Whether the owner's app had the foreground as the stage began: `moved`'s `had` (#997).
    let had_app = user_app == 0 || has_focus(user_app);
    let h = hwnd(&w);
    let scene_h = scene_hwnd(app);
    let served = wait_served(BAR, Served::Core);
    let place = scene::prompt_place(app);
    let row = place.as_ref().map(|(m, c)| scene_physical(m, &c.prompt));
    let at_row = row.zip(rect_of(h)).is_some_and(|(r, g)| near(g, r));
    // No point of its row is in the scene window's region: the scene draws and clicks nothing
    // there, so the prompt shows through it.
    let clear = place.as_ref().is_some_and(|(m, _)| {
        row.is_some_and(|r| {
            let (x0, y0) = (r.x - m.work.x, r.y - m.work.y);
            [
                (1, 1),
                (r.width / 2, r.height / 2),
                (r.width - 2, r.height - 2),
            ]
            .iter()
            .all(|(dx, dy)| !region::contains(scene_h, x0 + dx, y0 + dy))
        })
    });
    let token = windows::core(app)
        .and_then(|c| c.token_names().ok())
        .is_some_and(|t| t.iter().any(|n| n == "window:bar"));
    let tool = probe::is_tool_window(h) && !probe::in_alt_tab(h) && !probe::is_topmost(h);

    // Hidden and shown with the scene's windows (the hotkey's command).
    windows::toggle_widgets(app);
    sleep(Duration::from_millis(400));
    let hid = !probe::is_visible(h);
    windows::toggle_widgets(app);
    sleep(Duration::from_millis(600));
    let hides = hid && probe::is_visible(h);

    // No page focuses it: the strip's control while the scene is not the foreground window.
    let scene_behind = focus::foreground() != scene_h;
    let refused = scene_behind && scene::show_bar(app).is_err() && {
        sleep(Duration::from_millis(300));
        focus::foreground() != h
    };
    let refused_read = if scene_behind {
        json!(refused)
    } else {
        moved(false, had_app, 0)
    };

    // The page's title grows it upward, on top, and brings it back to the row, let down.
    let title = |t: &str| {
        let _ = w.eval(format!("document.title = '{t}'"));
    };
    let settle = |want: Option<i32>| {
        let t = Instant::now();
        while t.elapsed() < Duration::from_secs(3) {
            if want.is_some_and(|hh| rect_of(h).is_some_and(|g| (g.height - hh).abs() <= 1)) {
                break;
            }
            sleep(Duration::from_millis(50));
        }
        sleep(Duration::from_millis(200));
    };
    // `Prompt (312)` is the row with 268 px above it, placed where the console allows (#1004).
    let grown_place = |m: &Monitor, c: &geo::console::ConsoleParts| {
        geo::console::prompt_grown(&geo::scene_work(m), c, 44.0, 268.0)
    };
    let tall = place
        .as_ref()
        .map(|(m, c)| scene_physical(m, &grown_place(m, c).window));
    // Grown while another window has the focus: over the console, and on top of no app (#991):
    // not topmost, the scene window below it, and no visible window but the shell's own between
    // them (the system's invisible windows, such as a window's IME window, may be).
    let apps_between = || {
        let ours: Vec<Hwnd> = app.webview_windows().values().map(hwnd).collect();
        let under = below(h);
        under.iter().position(|w| *w == scene_hwnd(app)).map(|at| {
            under[..at]
                .iter()
                .filter(|w| !ours.contains(w) && probe::is_visible(**w))
                .count()
        })
    };
    let over_scene = || !probe::is_topmost(h) && apps_between() == Some(0);
    let held_at = || {
        json!({
            "topmost": probe::is_topmost(h),
            "aboveTheScene": below(h).contains(&scene_hwnd(app)),
            "visibleAppWindowsBetweenItAndTheScene": apps_between(),
        })
    };
    title("Prompt (312)");
    settle(tall.map(|r| r.height));
    let grown_at = rect_of(h);
    let grown = tall
        .zip(grown_at)
        .is_some_and(|(want, got)| near(got, want))
        && row.zip(grown_at).is_some_and(|(r, g)| {
            (g.y + g.height - (r.y + r.height)).abs() <= 1 && (g.width - r.width).abs() <= 1
        });
    let on_top = wait_until(over_scene);
    let grown_held = held_at();
    // Grown, it never covers the strip, and never the rail while the console is open (#1004):
    // closed and open in turn, no point of the strip (or the rail) is in the prompt's region,
    // and the middle of what it opened is. Then the console is as it was.
    let was_open = place.as_ref().is_some_and(|(_, c)| c.open);
    let clear_of = |open: bool| {
        let _ = scene::set_console(app, open);
        sleep(Duration::from_millis(500));
        let Some((m, c)) = scene::prompt_place(app) else {
            return false;
        };
        let Some(win) = rect_of(h) else {
            return false;
        };
        let g = grown_place(&m, &c);
        // A rect's corners (a pixel in) and its middle, from the prompt window's top-left.
        let points = |r: &geo::LRect| {
            let p = scene_physical(&m, r);
            [
                (p.x + 1, p.y + 1),
                (p.x + p.width / 2, p.y + p.height / 2),
                (p.x + p.width - 2, p.y + p.height - 2),
            ]
            .map(|(x, y)| (x - win.x, y - win.y))
        };
        let outside = |r: &geo::LRect| points(r).iter().all(|(x, y)| !region::contains(h, *x, *y));
        let strip = if c.open { c.strip } else { c.panel };
        let shown = g.above.is_some_and(|a| {
            let [_, (x, y), _] = points(&a);
            region::contains(h, x, y)
        });
        c.open == open && shown && outside(&strip) && (!c.open || outside(&c.rail))
    };
    let strip_clear = clear_of(false);
    let rail_clear = clear_of(true);
    let _ = scene::set_console(app, was_open);
    settle(tall.map(|r| r.height));
    // Grown, given the keyboard by the hotkey's command and left again: it stays grown (a result
    // is open), since losing the focus changes nothing in it, and is held over the console, not
    // on top of the app the keyboard went back to (#991).
    let had = focus::foreground();
    crate::bar::hotkey(app);
    let took_grown = wait_foreground(|fg| fg == h);
    let took_grown_read = moved(took_grown, had_app, had);
    crate::bar::hotkey(app);
    let left_grown = had == 0 || wait_foreground(|fg| fg == had);
    let left_grown_read = moved(left_grown, had_app, h);
    sleep(Duration::from_millis(200));
    // With no window to give the keyboard back to, the prompt keeps it, and is on top.
    let left_over_scene = had == 0 || wait_until(over_scene);
    let left_size = tall
        .zip(rect_of(h))
        .is_some_and(|(want, got)| near(got, want));
    let grown_stays = took_grown && left_grown && left_over_scene && left_size;
    let grown_left = json!({
        "tookTheKeyboard": took_grown,
        "gaveItBack": left_grown,
        "held": held_at(),
        "sizeKept": left_size,
        "hadAWindow": had != 0,
        "hadIsTheScene": had == scene_hwnd(app),
        "hadBelowTheScene": had != 0 && below(scene_hwnd(app)).contains(&had),
        "foreground": focus::foreground() == had,
    });
    title("Prompt");
    settle(row.map(|r| r.height));
    let back = row.zip(rect_of(h)).is_some_and(|(r, g)| near(g, r));
    let let_down = wait_until(|| !probe::is_topmost(h));

    // The row, through the hotkey's command: the keyboard to the prompt, on top while it has it,
    // and again back to the window that had it (when one had it: with none, there is nowhere to
    // give it back to), at the bottom again.
    let had = focus::foreground();
    crate::bar::hotkey(app);
    let took = wait_foreground(|fg| fg == h);
    let took_read = moved(took, had_app, had);
    let topmost_focused = !took || wait_until(|| probe::is_topmost(h));
    crate::bar::hotkey(app);
    let gave_back = had == 0 || wait_foreground(|fg| fg == had);
    let gave_back_read = moved(gave_back, had_app, h);
    let bottom_again = had == 0 || wait_until(|| !probe::is_topmost(h));
    // `Prompt (close)` gives it back too, and the row stays the row, at the bottom again.
    let had = focus::foreground();
    crate::bar::hotkey(app);
    let took_again = wait_foreground(|fg| fg == h);
    let took_again_read = moved(took_again, had_app, had);
    title("Prompt (close)");
    let closed_back = had == 0 || wait_foreground(|fg| fg == had);
    let closed_back_read = moved(closed_back, had_app, h);
    title("Prompt");
    sleep(Duration::from_millis(300));
    let still_row = row.zip(rect_of(h)).is_some_and(|(r, g)| near(g, r))
        && (had == 0 || wait_until(|| !probe::is_topmost(h)));

    // A click's activation (#990): Windows gives the prompt the keyboard, which the shell never
    // asked for, and `Prompt (close)` still gives it back to the window that had it.
    let had = focus::foreground();
    let clicked = had != h
        && on_main(app, move || focus::force_foreground(h)).unwrap_or(false)
        && wait_foreground(|fg| fg == h);
    let clicked_read = moved(clicked, had_app, had);
    title("Prompt (close)");
    let click_back = had == 0 || wait_foreground(|fg| fg == had);
    let click_back_read = moved(click_back, had_app, h);
    title("Prompt");
    sleep(Duration::from_millis(300));
    let click_gives_back = clicked && click_back;
    let click_had = had != 0;

    // The chat has a place (#1028): on an open console it takes the pane, however short its
    // thread, an emptied one too.
    let chat = chat_place_check(app, &w, h);

    // The owner's app has the focus again for the stages after this one.
    let t = Instant::now();
    let app_back = user_app == 0
        || loop {
            let back = on_main(app, move || focus::force_foreground(user_app)).unwrap_or(false);
            if back || t.elapsed() > Duration::from_secs(3) {
                break back;
            }
            sleep(Duration::from_millis(200));
        };
    let app_back_read = moved(app_back, had_app, 0);
    sleep(Duration::from_millis(300));
    // Where the foreground went, in one word (#997): a desktop in use leaves the stage's other
    // reads to decide it.
    let foreground_reads = all_words(&[
        refused_read,
        took_grown_read,
        left_grown_read,
        took_read,
        gave_back_read,
        took_again_read,
        closed_back_read,
        clicked_read,
        click_back_read,
        app_back_read,
    ]);
    json!({
        "ok": clear && served && at_row && token && tool && hides && grown && on_top
            && strip_clear && rail_clear && left_over_scene && left_size && back && let_down
            && topmost_focused && bottom_again && still_row && chat["ok"] == true
            && focus_ok(&foreground_reads),
        "foregroundReads": foreground_reads,
        "foreground": if foreground_reads == true { Value::Null } else { foreground_named() },
        "sceneRegionLeavesItsRect": clear,
        "servedFromCore": served,
        "atPromptRect": at_row,
        "prompt": row.map(|r| [r.x, r.y, r.width, r.height]),
        "tokenWindowBar": token,
        "toolWindowAtTheBottom": tool,
        "hiddenAndShownWithTheScene": hides,
        "noPageFocusesIt": refused,
        "grownUpwardFromItsRow": grown,
        "grown": grown_at.map(|r| [r.x, r.y, r.width, r.height]),
        "grownLeftIsNotTopmostAndAboveTheScene": on_top,
        "grownHeld": grown_held,
        "grownLeavesTheStripWhileClosed": strip_clear,
        "grownLeavesTheStripAndTheRailWhileOpen": rail_clear,
        "grownStaysOverTheConsoleWhenItLosesTheFocus": grown_stays,
        "grownLeft": grown_left,
        "backToTheRow": back,
        "letDownAsTheRow": let_down,
        "hotkeyGivesItTheKeyboard": took,
        "onTopWhileFocused": took && topmost_focused,
        "hotkeyAgainGivesItBack": gave_back,
        "atTheBottomAgainWhenItLosesTheFocus": bottom_again,
        "closeGivesItBack": took_again && closed_back && still_row,
        "closeAfterAClickGivesItBack": click_gives_back,
        "aWindowHadItBeforeTheClick": click_had,
        "chatTakesThePaneWhileOpen": chat,
        "userAppHasTheFocusAgain": app_back,
    })
}

/// Types a line into the prompt's field and sends it as the owner does, with Enter: the field is
/// React's, so its value is set the way an input sets it, and Enter waits for the page to have
/// read it. The fake AI answers it.
const CHAT_SEND: &str = "(() => {\
    const f = document.querySelector('textarea[aria-label=\"Prompt\"]');\
    if (f === null) return;\
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(f, 'Hello');\
    f.dispatchEvent(new Event('input', { bubbles: true }));\
    setTimeout(() => f.dispatchEvent(new KeyboardEvent('keydown',\
        { key: 'Enter', bubbles: true, cancelable: true })), 300);\
})()";

/// "New chat" once Silas has answered (it waits while he works; "Yes, new chat" when a list
/// waits), then the page's address marked with `{mark}` once the emptied thread says so: no line
/// of the owner's or Silas's, and the quiet line (Bar.tsx, NEW_CHAT_LINE). Gives up after 15 s.
const CHAT_NEW: &str = "(() => {\
    let clicked = false;\
    const started = Date.now();\
    const tick = setInterval(() => {\
        if (Date.now() - started > 15000) { clearInterval(tick); return; }\
        const chat = document.querySelector('section[aria-label=\"Chat with Silas\"]');\
        if (chat === null) return;\
        const named = (t) => [...chat.querySelectorAll('button')]\
            .find((b) => b.textContent.trim() === t && !b.disabled);\
        const yes = named('Yes, new chat');\
        if (yes !== undefined) { yes.click(); clicked = true; return; }\
        if (!clicked) {\
            const b = named('New chat');\
            if (b !== undefined) { b.click(); clicked = true; }\
            return;\
        }\
        const log = chat.querySelector('[role=\"log\"]');\
        if (log === null) return;\
        if (log.querySelector('[data-who=\"owner\"], [data-who=\"silas\"]') !== null) return;\
        if (!log.textContent.includes('Nothing is remembered')) return;\
        clearInterval(tick);\
        history.replaceState(history.state, '', '?{mark}' + location.hash);\
    }, 200);\
})()";

/// The chat's Close, and the page's address without the mark.
const CHAT_CLOSE: &str = "(() => {\
    const chat = document.querySelector('section[aria-label=\"Chat with Silas\"]');\
    const b = chat === null ? null : chat.querySelector('button[aria-label=\"Close\"]');\
    if (b !== null) b.click();\
    history.replaceState(history.state, '', location.pathname + location.hash);\
})()";

/// The chat's place on an open console (#1028), driven through the prompt's page as the owner
/// drives it: a line sent opens the chat, which asks for the room the shell told the page
/// (`--prompt-room`), so the window's upper part is the pane's whole height, as a body has the
/// pane; "New chat" empties the thread and the chat stays there; its Close brings the row back.
/// The page marks its own address once the thread is emptied (without a load), so a "New chat"
/// that never ran is not read as one. Ends with the console as it was.
fn chat_place_check(app: &AppHandle, w: &tauri::WebviewWindow, h: Hwnd) -> Value {
    let was_open = scene::console(app).is_some_and(|c| c.open);
    let _ = scene::set_console(app, true);
    sleep(Duration::from_millis(500));
    // The window the chat should have: the row, and the pane's whole height above it.
    let place = scene::prompt_place(app).filter(|(_, c)| c.open);
    let want = place.as_ref().map(|(m, c)| {
        let work = geo::scene_work(m);
        let room = geo::console::prompt_grown(&work, c, 44.0, 0.0).room;
        scene_physical(m, &geo::console::prompt_grown(&work, c, 44.0, room).window)
    });
    let row = place.as_ref().map(|(m, c)| scene_physical(m, &c.prompt));
    let reaches = |target: Option<Rect>| {
        let t = Instant::now();
        while t.elapsed() < Duration::from_secs(10) {
            if target
                .zip(rect_of(h))
                .is_some_and(|(want, got)| near(got, want))
            {
                return true;
            }
            sleep(Duration::from_millis(100));
        }
        false
    };
    let _ = w.eval(CHAT_SEND);
    let opened = reaches(want);
    let opened_at = rect_of(h);
    let mark = format!("wbchat{}", scene::instance(app));
    let _ = w.eval(CHAT_NEW.replace("{mark}", &mark));
    let t = Instant::now();
    while !marked(app, BAR, &mark) && t.elapsed() < Duration::from_secs(16) {
        sleep(Duration::from_millis(100));
    }
    let emptied = marked(app, BAR, &mark);
    // A moment for an ask after the thread emptied, then where it is.
    sleep(Duration::from_millis(500));
    let stays = emptied && reaches(want);
    let emptied_at = rect_of(h);
    let _ = w.eval(CHAT_CLOSE);
    let closed = reaches(row);
    let _ = scene::set_console(app, was_open);
    sleep(Duration::from_millis(500));
    let at = |r: Option<Rect>| r.map(|r| [r.x, r.y, r.width, r.height]);
    json!({
        "ok": want.is_some() && opened && emptied && stays && closed,
        "pane": at(want),
        "atThePaneWithALine": opened,
        "withALine": at(opened_at),
        "threadEmptied": emptied,
        "atThePaneEmptied": stays,
        "emptied": at(emptied_at),
        "closedToTheRow": closed,
    })
}

/// Whether `ok` holds within 2 s.
fn wait_until(ok: impl Fn() -> bool) -> bool {
    let t = Instant::now();
    while !ok() && t.elapsed() < Duration::from_secs(2) {
        sleep(Duration::from_millis(50));
    }
    ok()
}

/// Whether the foreground window is what `want` asks within 3 s, and still a moment after.
fn wait_foreground(want: impl Fn(Hwnd) -> bool) -> bool {
    let t = Instant::now();
    while !want(focus::foreground()) && t.elapsed() < Duration::from_secs(3) {
        sleep(Duration::from_millis(50));
    }
    sleep(Duration::from_millis(200));
    want(focus::foreground())
}

/// A "kept the focus" check the self-test could not make (#997).
const IN_USE: &str = "not run: the desktop is in use";

/// Whether the owner's app has the foreground as a stage begins: `kept_focus`'s `had`.
fn has_focus(user_app: Hwnd) -> bool {
    user_app != 0 && wait_foreground(|fg| fg == user_app)
}

/// A check that the owner's app kept the foreground (#997): true, false, or IN_USE. Read as the
/// prompt stage reads one (wait_foreground): after recent real input Windows settles a hand-over a
/// moment later. Losing it is a fault (false) only when the app had it as the stage began
/// (`had`) and one of the shell's own windows has it now. Otherwise the self-test can't tell:
/// its own hand-back didn't take (Windows's foreground lock after real input), or another program
/// took it, so the check is not run rather than failed.
fn kept_focus(user_app: Hwnd, had: bool) -> Value {
    let back = user_app == 0 || wait_foreground(|fg| fg == user_app);
    kept_word(back, had, !back && focus::is_ours(focus::foreground()))
}

/// `kept_focus`'s answer: the app has the foreground (`back`), or else whether it had it as the
/// stage began and the shell's own window (`ours`) has it now.
fn kept_word(back: bool, had: bool, ours: bool) -> Value {
    if back {
        json!(true)
    } else if had && ours {
        json!(false)
    } else {
        json!(IN_USE)
    }
}

/// Whether a `kept_focus` read lets its stage pass: kept, or not run.
fn focus_ok(kept: &Value) -> bool {
    *kept != Value::Bool(false)
}

/// A read of where a stage moved the foreground, made once it settled (#997): true, or else
/// false when the owner's app had the foreground as the stage began (`had`) and the shell's own
/// window, `from` (where the move began) or no window has it now. Otherwise not run: the stage
/// began without the app in front, or a third program took the foreground.
fn moved(ok: bool, had: bool, from: Hwnd) -> Value {
    let fg = if ok { 0 } else { focus::foreground() };
    kept_word(ok, had, fg == 0 || fg == from || focus::is_ours(fg))
}

/// Reads in one word (#997): false if any is false, true if all are true, else not run.
fn all_words(reads: &[Value]) -> Value {
    if !reads.iter().all(focus_ok) {
        json!(false)
    } else if reads.iter().all(|r| *r == true) {
        json!(true)
    } else {
        json!(IN_USE)
    }
}

/// The window with the foreground, by its class and owner process only (#997).
fn foreground_named() -> Value {
    let (class, process) = focus::class_and_process(focus::foreground());
    json!({ "class": class, "process": process })
}

/// The prompt after core came back (#974): there again with the scene's windows, a new window
/// (`was` is the old one's handle) at the prompt's rect under a token of its own.
fn prompt_back(app: &AppHandle, was: Hwnd) -> Value {
    let w = app.get_webview_window(BAR);
    let h = w.as_ref().map_or(0, hwnd);
    let row = scene::prompt_place(app).map(|(m, c)| scene_physical(&m, &c.prompt));
    let at_row = row.zip(rect_of(h)).is_some_and(|(r, g)| near(g, r));
    let token = windows::core(app)
        .and_then(|c| c.token_names().ok())
        .is_some_and(|t| t.iter().any(|n| n == "window:bar"));
    json!({
        "ok": h != 0 && h != was && at_row && token && probe::is_visible(h),
        "newWindow": h != 0 && h != was,
        "atPromptRect": at_row,
        "tokenWindowBar": token,
    })
}

/// What the console draws against core's answer (#729): every tile the answer asks for drawn, or
/// behind the last one's switcher, twelve at most.
fn tiles_shown(app: &AppHandle) -> Value {
    let (answer, shown, switched) = scene::tiles_drawn(app);
    let ok = shown <= geo::console::MAX_TILES
        && if shown < answer {
            shown > 0 && switched == answer - shown + 1
        } else {
            shown == answer && switched == 0
        };
    json!({ "ok": ok, "answer": answer, "shown": shown, "switched": switched })
}

/// tilesShown with every portal at a glance, as the hub's Desktop page sets it (ADR-0040), on the
/// self-test's home: core answers a tile per portal at a glance, twelve at most, and the console
/// draws each or switches over the rest. Only portals that were off are set, and they go back off
/// after.
fn glance_tiles(app: &AppHandle, widgets: &[String]) -> Value {
    let core = windows::core(app);
    let set = |w: &str, show: &str| {
        core.as_ref()
            .is_some_and(|c| c.save_desktop(w, show).is_ok())
    };
    // Only the portals off now are set, and only they go back off: a portal already at a glance
    // or kept keeps its choice on a dev home.
    let Some(before) = core.as_ref().and_then(|c| c.layout().ok()).map(|l| l.scene) else {
        return json!({ "ok": false, "error": "core's layout could not be read" });
    };
    let glancing = before.slot_portals.iter().flatten().count();
    let off_now = |w: &&String| {
        !before.kept.contains(w) && !before.slot_portals.iter().flatten().any(|p| p == *w)
    };
    let glanced: Vec<&String> = widgets
        .iter()
        .filter(off_now)
        .filter(|w| set(w, "glance"))
        .collect();
    scene::read_settings(app);
    scene::apply(app);
    sleep(Duration::from_millis(500));
    let mut v = tiles_shown(app);
    // Core took every one it did not refuse (the thirteenth is `slots_full`).
    let answer = v["answer"].as_u64().unwrap_or(0) as usize;
    v["ok"] = json!(v["ok"] == true && answer == glancing + glanced.len());
    v["glanced"] = json!(glanced.len());
    let off = glanced.iter().all(|w| set(w, "off"));
    scene::read_settings(app);
    scene::apply(app);
    v["offAfter"] = json!(off);
    v["ok"] = json!(v["ok"] == true && off && answer > 0);
    v
}

/// The bodies kept open against core's answer (#729): each one the answer keeps placed, in its
/// order, six at most.
fn kept_placed(app: &AppHandle) -> Value {
    let (answer, placed) = scene::kept_drawn(app);
    json!({
        "ok": placed == answer && answer.len() <= geo::console::MAX_KEPT,
        "answer": answer,
        "placed": placed,
    })
}

/// Waits until the portal's kept body is open and fitted, or closed (`open` false).
fn wait_kept(app: &AppHandle, portal: &str, open: bool) -> bool {
    let label = format!("{WIDGET_PREFIX}{portal}");
    let t = Instant::now();
    let done = |a: &AppHandle| {
        let is = scene::kept_open(a).iter().any(|p| p == portal) && windows::is_fitted(a, &label);
        if open {
            is
        } else {
            !is && a.get_webview_window(&label).is_none()
        }
    };
    while !done(app) && t.elapsed() < Duration::from_secs(10) {
        sleep(Duration::from_millis(20));
    }
    sleep(Duration::from_millis(500));
    done(app)
}

/// Whether `r` is the block the grid gives a kept body whose page fitted `own` (ADR-0069,
/// decision 4): as tall as whole rows of 88 hold its height, at most what they hold for its cap.
fn kept_block(r: &geo::LRect, own: (f64, f64), cap: (f64, f64)) -> bool {
    let rows = |h: f64| ((h + 8.0) / 88.0 - 1e-9).ceil().max(1.0) * 88.0 - 8.0;
    (r.height - rows(own.1.min(cap.1))).abs() < 1e-6 && r.width > 0.0
}

/// Bodies kept open (#700) in the grid (ADR-0069): a portal kept through core's route opens one
/// window, owned by the scene, with `place=kept` in its address, its block in the grid (whole
/// columns, whole rows holding its height up to its cap) inside the work area and clear of the
/// console, with no region; its row asks for nothing (no focus view, no second window); the scene
/// opened again brings it back kept, with a fresh window, on its block; let go, it closes. The
/// throwaway home's list is left empty.
fn kept_check(app: &AppHandle, portal: &str) -> Value {
    let label = format!("{WIDGET_PREFIX}{portal}");
    let _ = scene::request_focus(app, None, false);
    sleep(Duration::from_millis(300));
    let save = |kept: bool| {
        let saved = windows::core(app).is_some_and(|c| c.save_kept(portal, kept).is_ok());
        scene::read_settings(app);
        scene::apply(app);
        saved
    };
    let opened = save(true) && wait_kept(app, portal, true);
    let in_order = kept_placed(app);
    // A body asking for more than the pane is capped at 656 by 632, or its portal's own kept
    // size (#949), and its block holds that cap.
    let cap = scene::kept_cap_of(app, portal);
    let _ = windows::refit(app, &label, 2000.0, 2000.0);
    sleep(Duration::from_millis(300));
    settle(app);
    let w = app.get_webview_window(&label);
    let h = w.as_ref().map_or(0, hwnd);
    let address = w
        .as_ref()
        .and_then(|w| w.url().ok())
        .is_some_and(|u| u.as_str().ends_with("place=kept"));
    let rule = |portal: &str| {
        scene::kept_rule(app)
            .into_iter()
            .find(|(p, _)| p == portal)
            .and_then(|(_, r)| r)
    };
    let (inside, clear, capped) = match (rect_of(h), scene::placed(app), rule(portal)) {
        (Some(g), Some((m, plan)), Some(r)) => {
            let zone = scene_physical(&m, &plan.zone);
            let overlaps = |a: &Rect, b: &Rect| {
                a.x < b.x + b.width
                    && b.x < a.x + a.width
                    && a.y < b.y + b.height
                    && b.y < a.y + a.height
            };
            (
                within(g, m.work),
                !overlaps(&g, &zone),
                near(g, scene_physical(&m, &r)) && kept_block(&r, (2000.0, 2000.0), cap),
            )
        }
        _ => (false, false, false),
    };
    let no_region = h != 0 && !region::has(h);
    // Its row and its slot's control ask for nothing: no focus view, the same one window.
    let row_quiet = scene::request_focus(app, Some(portal), false).is_ok()
        && scene::focus_plugin(app).is_none()
        && app
            .get_webview_window(&label)
            .is_some_and(|x| hwnd(&x) == h);

    // The scene opened again (as after a restart): the body comes back kept, in a new window.
    scene::reopen(app);
    let back = wait_kept(app, portal, true)
        && app
            .get_webview_window(&label)
            .is_some_and(|x| hwnd(&x) != h)
        && app
            .get_webview_window(&label)
            .and_then(|x| x.url().ok())
            .is_some_and(|u| u.as_str().ends_with("place=kept"));
    settle(app);
    // On its block after the reopen (#742): the block the grid gives the size its page fitted
    // (the shell's record of it), where the rule puts it among every body kept open now (a home
    // may keep one before it, #703); on the floor right beside the console wherever that is free
    // (reported, not required).
    let (on_block, beside) = match (
        app.get_webview_window(&label)
            .map(|x| hwnd(&x))
            .and_then(rect_of),
        scene::placed(app),
        scene::kept_size_of(app, portal),
        rule(portal),
    ) {
        (Some(g), Some((m, plan)), Some(own), Some(r)) => (
            own.0 > 0.0
                && own.1 > 0.0
                && kept_block(&r, own, cap)
                && near(g, scene_physical(&m, &r)),
            (r.x - (plan.zone.right() + 8.0)).abs() < 1e-6
                && (r.bottom() - plan.zone.bottom()).abs() < 1e-6,
        ),
        _ => (false, false),
    };

    // Let go: it closes.
    let let_go = save(false) && wait_kept(app, portal, false);
    settle(app);
    json!({
        "ok": opened && in_order["ok"] == true && address && inside && clear && capped && no_region
            && row_quiet && back && on_block && let_go,
        "opened": opened,
        "keptPlaced": in_order,
        "addressSaysKept": address,
        "insideWorkArea": inside,
        "clearOfTheConsole": clear,
        "blockHoldsItsCap": capped,
        "noRegion": no_region,
        "rowAsksForNothing": row_quiet,
        "backAfterReopen": back,
        "backOnItsBlock": on_block,
        "backBesideTheConsole": beside,
        "letGoCloses": let_go,
    })
}

/// Saves the slots' chosen views through core's layout API and has the shell read them again, as
/// the hub's Apply and the scene page's next scene_rects do. The self-test's throwaway home only.
fn choose_slots(app: &AppHandle, views: &Value) -> bool {
    let saved = windows::core(app).is_some_and(|c| c.save_slot_views(views).is_ok());
    scene::read_settings(app);
    scene::apply(app);
    saved
}

/// Waits until slot 0's window exists and is shown, or is gone (`open` false).
fn wait_card(app: &AppHandle, open: bool) -> bool {
    let t = Instant::now();
    while t.elapsed() < Duration::from_secs(10) {
        let shown = app
            .get_webview_window(&format!("{}0", scene::SLOT_PREFIX))
            .is_some_and(|w| probe::is_visible(hwnd(&w)));
        if shown == open {
            return true;
        }
        sleep(Duration::from_millis(50));
    }
    false
}

/// slotCard (ADR-0032): with the example portal's `tally` card chosen for the first slot through
/// core's layout API, one slot window opens at the slot's physical rect, above the scene and below
/// the owner's app, without taking the focus, its page served by core; slot_expand's path opens the
/// portal's body in the console's pane, whatever it measures; a hide and show keeps
/// the window; clearing the slot closes it and its token is revoked. Ends with every slot empty and
/// nothing open.
fn slot_card_check(app: &AppHandle, widgets: &[String], user_app: Hwnd) -> Value {
    const PORTAL: &str = "example";
    let Some((_, plan)) = scene::placed(app) else {
        return json!({ "ok": false, "error": "the scene is not placed" });
    };
    if plan.slots.is_empty() || !widgets.iter().any(|w| w == PORTAL) {
        return json!({ "ok": true, "skipped": "no slot, or no example portal" });
    }
    let had = has_focus(user_app);
    let n = windows::core(app)
        .and_then(|c| c.layout().ok())
        .map_or(0, |l| l.scene.slots);
    let views = |card: bool| {
        let mut v = vec![Value::Null; n];
        if card && let Some(first) = v.first_mut() {
            *first = json!({ "portal": PORTAL, "view": "tally" });
        }
        Value::Array(v)
    };
    let label = format!("{}0", scene::SLOT_PREFIX);
    let _ = scene::request_focus(app, None, false);
    // From no card at all, so the token count is the stage's own.
    let empty = choose_slots(app, &views(false)) && wait_card(app, false);
    let tokens_before = windows::core(app)
        .and_then(|c| c.token_names().ok())
        .map_or(0, |t| t.iter().filter(|n| *n == "window:slot").count());
    let chosen = choose_slots(app, &views(true));
    let shown = wait_card(app, true);
    let one = scene::cards(app) == vec![Some((PORTAL.to_string(), "tally".to_string()))];
    let served = wait_served(&label, Served::Core);
    let h = app.get_webview_window(&label).map_or(0, |w| hwnd(&w));
    let at_rect = scene::placed(app)
        .zip(rect_of(h))
        .is_some_and(|((m, p), g)| near(g, scene_physical(&m, &p.slots[0])));
    let above_scene = h != 0 && below(h).contains(&scene_hwnd(app));
    let below_app = h != 0 && user_app != 0 && below(user_app).contains(&h);
    let app_kept = kept_focus(user_app, had);
    let no_region = h != 0 && !region::has(h);
    // A hide and show (the hotkey's command) keeps it, never activated.
    windows::toggle_widgets(app);
    sleep(Duration::from_millis(400));
    let hidden = h != 0 && !probe::is_visible(h);
    windows::toggle_widgets(app);
    sleep(Duration::from_millis(600));
    let kept = h != 0
        && probe::is_visible(h)
        && app.get_webview_window(&label).map_or(0, |w| hwnd(&w)) == h;
    // slot_expand's path, from the slot window's label: the slot's own portal's body, in the pane.
    let expanded = scene::expand_from(app, &label).is_ok()
        && wait_fitted(app, &format!("{WIDGET_PREFIX}{PORTAL}"))
        && scene::place_of(app, &format!("{WIDGET_PREFIX}{PORTAL}"))
            == Some(scene::FocusPlace::Pane);
    let _ = scene::request_focus(app, None, false);
    // Clearing the slot closes the window, and its token goes with it.
    let cleared = choose_slots(app, &views(false)) && wait_card(app, false);
    let gone = cleared && app.get_webview_window(&label).is_none() && scene::cards(app).is_empty();
    sleep(Duration::from_millis(500));
    let tokens_after = windows::core(app)
        .and_then(|c| c.token_names().ok())
        .map_or(usize::MAX, |t| {
            t.iter().filter(|n| *n == "window:slot").count()
        });
    let revoked = tokens_after == tokens_before;
    json!({
        "ok": empty && chosen && shown && one && served && at_rect && above_scene && below_app
            && focus_ok(&app_kept) && no_region && hidden && kept && expanded && gone && revoked,
        "startedEmpty": empty,
        "chosen": chosen,
        "shown": shown,
        "oneSlotWindow": one,
        "servedFromCore": served,
        "atSlotRect": at_rect,
        "aboveScene": above_scene,
        "belowTestApp": below_app,
        "userAppKeptFocus": app_kept,
        "noRegion": no_region,
        "hiddenWithTheScene": hidden,
        "keptAfterHideShow": kept,
        "expandOpensInThePane": expanded,
        "closedWhenCleared": gone,
        "tokenRevoked": revoked,
    })
}

/// Opens a focus view and checks it (see scene_checks); leaves it open.
fn focus_check(app: &AppHandle, portal: &str) -> Value {
    let label = format!("{WIDGET_PREFIX}{portal}");
    let opened = scene::request_focus(app, Some(portal), false);
    let t = Instant::now();
    while !windows::is_fitted(app, &label) && t.elapsed() < Duration::from_secs(10) {
        sleep(Duration::from_millis(20));
    }
    sleep(Duration::from_millis(500));
    let fitted = windows::is_fitted(app, &label);
    let h = app.get_webview_window(&label).map_or(0, |w| hwnd(&w));
    let scene_h = scene_hwnd(app);
    let owned = h != 0 && probe::owner(h) == scene_h;
    let above = h != 0 && below(h).contains(&scene_h);
    let at_rect = scene::focus_rect(app, &label)
        .zip(rect_of(h))
        .is_some_and(|(want, got)| {
            (want.x, want.y) == (got.x, got.y)
                && got.width <= want.width + 1
                && got.height <= want.height + 1
        });
    let same = scene::request_focus(app, Some(portal), false).is_ok()
        && app.get_webview_window(&label).map(|w| hwnd(&w)) == Some(h);
    let refused = scene::request_focus(app, Some("zorbulon"), false).is_err()
        && scene::focus_plugin(app).as_deref() == Some(portal);
    // The hotkey's command hides the open body with the rest of the desktop, and shows it again.
    windows::toggle_widgets(app);
    sleep(Duration::from_millis(400));
    let hid = h != 0 && !probe::is_visible(h);
    windows::toggle_widgets(app);
    sleep(Duration::from_millis(600));
    let hides = hid && probe::is_visible(h);
    json!({
        "ok": opened.is_ok() && fitted && owned && above && at_rect && same && refused && hides,
        "portal": portal,
        "opened": opened.err().unwrap_or_else(|| "yes".into()),
        "fitted": fitted,
        "ownedByScene": owned,
        "aboveScene": above,
        "atFocusRect": at_rect,
        "sameAgainChangesNothing": same,
        "unknownRefused": refused,
        "hidesWithTheDesktop": hides,
    })
}

/// The scene's rects in physical pixels: each inside its monitor's work area, no two overlapping
/// (a 1 px overlap allowed for rounding), and the scene window over that work area.
fn scene_rects_check(app: &AppHandle) -> Value {
    let Some((m, plan)) = scene::placed(app) else {
        return json!({ "ok": false, "error": "the scene is not placed" });
    };
    // The console's zone holds its tiles (#695): the panel is checked on its own, the tiles as
    // the slots below.
    let Some(console) = scene::console(app) else {
        return json!({ "ok": false, "error": "the console is not placed" });
    };
    let mut rects = vec![("console".to_string(), scene_physical(&m, &console.panel))];
    // The prompt's row (#974): under the panel, over nothing.
    rects.push(("prompt".into(), scene_physical(&m, &console.prompt)));
    // The tiles are the grid's, anywhere in the band (ADR-0069): the stage is no body's place
    // and is not checked against them.
    for (i, r) in plan.slots.iter().enumerate() {
        rects.push((format!("slot {i}"), scene_physical(&m, r)));
    }
    let a = m.work;
    let outside: Vec<&str> = rects
        .iter()
        .filter(|(_, r)| {
            r.x < a.x
                || r.y < a.y
                || r.x + r.width > a.x + a.width
                || r.y + r.height > a.y + a.height
        })
        .map(|(l, _)| l.as_str())
        .collect();
    let meet = |x: &Rect, y: &Rect| {
        let w = (x.x + x.width).min(y.x + y.width) - x.x.max(y.x);
        let h = (x.y + x.height).min(y.y + y.height) - x.y.max(y.y);
        w > 1 && h > 1
    };
    let mut overlapping = Vec::new();
    for (i, (la, x)) in rects.iter().enumerate() {
        for (lb, y) in &rects[i + 1..] {
            if meet(x, y) {
                overlapping.push(format!("{la} and {lb}"));
            }
        }
    }
    let window = rect_of(scene_hwnd(app));
    let covers = window.is_some_and(|w| near(w, a));
    json!({
        "ok": outside.is_empty() && overlapping.is_empty() && covers,
        "monitor": m.key,
        "outsideWorkArea": outside,
        "overlapping": overlapping,
        "windowOverWorkArea": covers,
        "focusSide": if plan.focus_right { "right" } else { "above" },
        "panel": console.panel.width,
    })
}

/// Within a pixel each way.
fn near(a: Rect, b: Rect) -> bool {
    (a.x - b.x).abs() <= 1
        && (a.y - b.y).abs() <= 1
        && (a.width - b.width).abs() <= 1
        && (a.height - b.height).abs() <= 1
}

/// The gate monitor unplugged by code, as the widget stages move widgets: with the gate on a
/// second monitor, the scene is placed as if only the others were connected, then with all of
/// them again. It must go to the primary whole, and come back. Nothing is saved.
fn unplug_check(app: &AppHandle) -> Value {
    let all = monitors::all();
    let (Some(primary), Some(other)) = (
        all.iter().position(|m| m.primary),
        all.iter().position(|m| !m.primary),
    ) else {
        return json!({ "ok": true, "skipped": "one monitor: nothing to unplug" });
    };
    let on = |m: &Monitor| {
        sleep(Duration::from_millis(600));
        let placed = scene::placed(app).is_some_and(|(p, _)| p.key == m.key);
        placed
            && rect_of(scene_hwnd(app)).is_some_and(|w| near(w, m.work))
            && scene_rects_check(app)["ok"] == true
    };
    scene::place_on(app, None, Some(Some(all[other].key.clone())));
    let on_gate = on(&all[other]);
    let without: Vec<Monitor> = all
        .iter()
        .enumerate()
        .filter(|(i, _)| *i != other)
        .map(|(_, m)| m.clone())
        .collect();
    scene::place_on(app, Some(without), Some(Some(all[other].key.clone())));
    let on_primary = on(&all[primary]);
    scene::place_on(app, None, Some(Some(all[other].key.clone())));
    let back = on(&all[other]);
    scene::place_on(app, None, None);
    sleep(Duration::from_millis(600));
    json!({
        "ok": on_gate && on_primary && back,
        "onTheGateMonitor": on_gate,
        "unpluggedToThePrimary": on_primary,
        "replugged": back,
    })
}

/// Core held as an install holds it: the scene window shows the fallback page (no region), then
/// its page again with core.
fn scene_fallback(app: &AppHandle) -> Value {
    let hold = app.state::<Config>().hold_file();
    let pid = || app.state::<CoreProc>().pid();
    let (generation, _) = windows::generation(app);
    if std::fs::write(&hold, r#"{"by":"selftest"}"#).is_err() {
        return json!({ "ok": false, "error": "could not write the hold file" });
    }
    core_proc::restart(app);
    let t = Instant::now();
    while pid() != 0 && t.elapsed() < Duration::from_secs(10) {
        sleep(Duration::from_millis(20));
    }
    let stopped = pid() == 0;
    // Held: nothing may start core meanwhile, as an install holds it while it swaps core.
    let t = Instant::now();
    let mut stayed_down = stopped;
    while t.elapsed() < SWAP_HOLD {
        stayed_down &= pid() == 0 && windows::generation(app).0 == generation;
        sleep(Duration::from_millis(50));
    }
    let shown = wait_served(SCENE, Served::Fallback);
    sleep(Duration::from_millis(500));
    let h = scene_hwnd(app);
    let visible = probe::is_visible(h);
    let no_region = !region::has(h);
    let at_gate = scene::placed(app)
        .zip(rect_of(h))
        .is_some_and(|((m, plan), w)| near(w, scene_physical(&m, &plan.gate)));
    // The gate opens no hub without core: the fallback page is what it shows. The prompt went with
    // core (#974).
    let no_hub_while_held =
        scene::enter(app, Some("widgets"), false).is_err() && app.get_webview_window(HUB).is_none();
    let no_prompt_while_held = app.get_webview_window(BAR).is_none();
    let _ = std::fs::remove_file(&hold);
    let back = wait_for_scene(app, generation, Duration::from_secs(30));
    let page_back = back.is_some() && ui::served(SCENE) == Some(Served::Core);
    sleep(Duration::from_millis(500));
    let prompt_back = prompt_back(app, 0);
    // Core is back: the hub follows, with core's page.
    ui::forget(HUB);
    let hub_follows = page_back
        && scene::enter(app, Some("widgets"), false).is_ok()
        && wait_served(HUB, Served::Core);
    scene::leave(app);
    json!({
        "ok": stopped && stayed_down && shown && visible && no_region && at_gate && page_back
            && no_hub_while_held && hub_follows && no_prompt_while_held
            && prompt_back["ok"] == true,
        "noHubWhileHeld": no_hub_while_held,
        "hubFollowsCore": hub_follows,
        "noPromptWhileHeld": no_prompt_while_held,
        "promptBackWithCore": prompt_back,
        "coreStopped": stopped,
        "stayedDownWhileHeld": stayed_down,
        "fallbackWhileHeld": shown,
        "visibleWhileHeld": visible,
        "inTheGatesRect": at_gate,
        "noRegionWhileHeld": no_region,
        "pageBackWithCore": page_back,
        "msToSceneBack": back.map(|d| d.as_millis()),
    })
}

/// a lies inside b (one pixel of rounding either way).
fn within(a: Rect, b: Rect) -> bool {
    a.x >= b.x - 1
        && a.y >= b.y - 1
        && a.x + a.width <= b.x + b.width + 1
        && a.y + a.height <= b.y + b.height + 1
}

/// hubScreen (ADR-0031): the console opens the scene's hub at the hub screen's rect (within a
/// pixel), rectangular with no region, above the scene window and below the owner's app, which
/// keeps the focus, over no tile; leaving closes it; the tray's "Open hub" opens the plain hub
/// window, never the scene's.
fn hub_screen_check(app: &AppHandle, user_app: Hwnd) -> Value {
    let had = has_focus(user_app);
    ui::forget(HUB);
    let entered_ok = scene::enter(app, Some("widgets"), false).is_ok();
    let shown = entered_ok && wait_served(HUB, Served::Core);
    sleep(Duration::from_millis(500));
    let Some((m, plan)) = scene::placed(app) else {
        scene::leave(app);
        return json!({ "ok": false, "error": "the scene is not placed" });
    };
    let screen = scene_physical(&m, &plan.screen);
    let hub = app.get_webview_window(HUB).map_or(0, |w| hwnd(&w));
    let hub_rect = rect_of(hub);
    let at_screen = hub != 0 && hub_rect.is_some_and(|r| near(r, screen) && within(r, m.work));
    let no_region = hub != 0 && !region::has(hub);
    let above_scene = hub != 0 && below(hub).contains(&scene_hwnd(app));
    let below_app = hub != 0 && user_app != 0 && below(user_app).contains(&hub);
    let app_kept_keys = kept_focus(user_app, had);
    // With the desktop in use, the app's place in the z-order says nothing either (#997).
    let below_app = if !below_app && app_kept_keys == IN_USE {
        json!(IN_USE)
    } else {
        json!(below_app)
    };
    let clear_of_slots = hub_rect.is_some_and(|g| {
        plan.slots.iter().all(|s| {
            let s = scene_physical(&m, s);
            let w = (s.x + s.width).min(g.x + g.width) - s.x.max(g.x);
            let h = (s.y + s.height).min(g.y + g.height) - s.y.max(g.y);
            w <= 1 || h <= 1
        })
    });
    scene::leave(app);
    let closed = app.get_webview_window(HUB).is_none() && !scene::hub_open(app);
    // The way back: the tray's hub is the plain window, closing the scene's one first.
    let _ = scene::enter(app, Some("widgets"), false);
    let _ = wait_served(HUB, Served::Core);
    ui::forget(HUB);
    windows::open_hub_focused(app, false);
    // A new page load, in a window that is not the scene's one (no scene=1 in its address).
    let plain = wait_served(HUB, Served::Core)
        && !scene::hub_open(app)
        && app
            .get_webview_window(HUB)
            .and_then(|w| w.url().ok())
            .is_some_and(|u| !u.as_str().contains("scene=1"));
    if let Some(w) = app.get_webview_window(HUB) {
        let _ = w.destroy();
    }
    sleep(Duration::from_millis(500));
    json!({
        "ok": shown && at_screen && no_region && above_scene && focus_ok(&below_app)
            && focus_ok(&app_kept_keys) && clear_of_slots && closed && plain,
        "hubShown": shown,
        "atScreenRect": at_screen,
        "screen": [screen.x, screen.y, screen.width, screen.height],
        "hub": hub_rect.map(|r| [r.x, r.y, r.width, r.height]),
        "noRegion": no_region,
        "aboveScene": above_scene,
        "belowTestApp": below_app,
        "userAppKeptFocus": app_kept_keys,
        "clearOfSlots": clear_of_slots,
        "closedOnLeave": closed,
        "trayOpensPlainHub": plain,
    })
}

/// hubLeaves (#479): the hub has the activation (the owner clicked into it), then the scene window
/// is activated, as a click on the console or a tile does: the hub window is gone within a
/// second and core holds no hub token. The owner's app gets the activation back after.
fn hub_leaves_check(app: &AppHandle, user_app: Hwnd) -> Value {
    ui::forget(HUB);
    let entered =
        scene::enter(app, Some("widgets"), false).is_ok() && wait_served(HUB, Served::Core);
    sleep(Duration::from_millis(300));
    let hub = app.get_webview_window(HUB).map_or(0, |w| hwnd(&w));
    let _ = on_main(app, move || focus::force_foreground(hub));
    sleep(Duration::from_millis(300));
    let hub_had_it = hub != 0 && focus::foreground() == hub;
    // The hotkey's command hides the hub with the desktop, which takes its activation, and shows
    // it again: it never leaves for that. Then it takes the activation back for the click below.
    windows::toggle_widgets(app);
    sleep(Duration::from_millis(400));
    let hid = !probe::is_visible(hub) && scene::hub_open(app);
    windows::toggle_widgets(app);
    sleep(Duration::from_millis(600));
    let back = probe::is_visible(hub)
        && scene::hub_open(app)
        && app.get_webview_window(HUB).map_or(0, |w| hwnd(&w)) == hub;
    let stays_hidden = hub != 0 && hid && back;
    let _ = on_main(app, move || focus::force_foreground(hub));
    sleep(Duration::from_millis(300));
    let scene_h = scene_hwnd(app);
    let activated = on_main(app, move || focus::force_foreground(scene_h)).unwrap_or(false);
    let t = Instant::now();
    while (scene::hub_open(app) || app.get_webview_window(HUB).is_some())
        && t.elapsed() < Duration::from_secs(1)
    {
        sleep(Duration::from_millis(10));
    }
    let left_ms = t.elapsed().as_millis();
    let left = !scene::hub_open(app) && app.get_webview_window(HUB).is_none();
    // The token goes on the window's close, on a thread: a moment more.
    // Only a list core answered counts: a failed read proves nothing.
    let mut token_gone = false;
    for _ in 0..20 {
        let read = windows::core(app).map(|c| c.token_names());
        if let Some(Ok(names)) = read
            && !names.is_empty()
            && !names.iter().any(|n| n == "window:hub")
        {
            token_gone = true;
            break;
        }
        sleep(Duration::from_millis(50));
    }
    // Whatever happened, nothing of the hub stays for the stages after this one.
    scene::leave(app);
    if user_app != 0 {
        let _ = on_main(app, move || focus::force_foreground(user_app));
        sleep(Duration::from_millis(300));
    }
    json!({
        "ok": entered && hub_had_it && stays_hidden && activated && left && token_gone,
        "entered": entered,
        "hubHadTheActivation": hub_had_it,
        "hiddenAndShownWithTheDesktop": stays_hidden,
        "sceneActivated": activated,
        "hubLeftWithinASecond": left,
        "msToLeave": left_ms,
        "hubTokenRevoked": token_gone,
    })
}

/// hubFromOutside (#1453): the owner's "open the hub" from outside the console (the tray, a second
/// launch: windows::open_hub) while another window has the foreground. The scene's hub comes on
/// top of every window, above that window, with the activation, out of Alt+Tab, and two seconds
/// later it is the same window, still on top with the activation. A tray click while it is open
/// (its press takes the activation, its release opens the hub) keeps that window in front; the
/// activation taken right after it came forward (the taskbar, the Start menu, an ending second
/// launch) is taken back; a click away once it settled leaves, its token revoked, with no window of
/// the shell left on top; and it leaves when the hotkey hides the desktop, so showing it again
/// brings nothing back on top. The other window is the owner's app when the stage can put it in
/// front, else the scene window, which also stands in for the taskbar and for the click away (as
/// in hubLeaves).
fn hub_outside_check(app: &AppHandle, user_app: Hwnd) -> Value {
    scene::leave(app);
    let since = Instant::now();
    let scene_h = scene_hwnd(app);
    let app_in_front = user_app != 0 && {
        let _ = on_main(app, move || focus::force_foreground(user_app));
        has_focus(user_app)
    };
    let other = if app_in_front { user_app } else { scene_h };
    if !app_in_front {
        let _ = on_main(app, move || focus::force_foreground(scene_h));
    }
    let other_had_it = wait_foreground(|fg| fg == other);
    let take = |h: Hwnd| {
        let _ = on_main(app, move || focus::force_foreground(h));
    };

    // Opened from outside: on top of every window, above the other one, with the activation.
    ui::forget(HUB);
    windows::open_hub(app);
    let (hub, _) = wait_hub_in_front(app, 0, Duration::from_secs(8));
    let on_top = hub != 0 && probe::is_topmost(hub) && probe::is_above(hub, other);
    let came = outside_word(hub != 0 && focus::foreground() == hub, since, other);
    // Lifted, it is owned by no window, and still a tool window out of Alt+Tab.
    let out_of_alt_tab = hub != 0 && !probe::in_alt_tab(hub);

    // Two seconds later, with nothing clicked: the same window, on top, with the activation.
    sleep(Duration::from_secs(2));
    let stayed = outside_word(hub_in_front(app, hub), since, other);
    let in_front_after = foreground_named();

    // A tray click while it is open: the press takes the activation, the release opens the hub.
    take(scene_h);
    windows::open_hub(app);
    sleep(Duration::from_millis(1000));
    let tray_kept = outside_word(hub_in_front(app, hub), since, other);

    // Settled, a click away leaves: the window gone, its token revoked, nothing left on top.
    sleep(Duration::from_millis(1600));
    take(scene_h);
    let t = Instant::now();
    while (scene::hub_open(app) || app.get_webview_window(HUB).is_some())
        && t.elapsed() < Duration::from_secs(2)
    {
        sleep(Duration::from_millis(20));
    }
    let left = !scene::hub_open(app) && app.get_webview_window(HUB).is_none();
    let left_ms = t.elapsed().as_millis();
    let mut token_gone = false;
    for _ in 0..20 {
        if let Some(Ok(names)) = windows::core(app).map(|c| c.token_names())
            && !names.is_empty()
            && !names.iter().any(|n| n == "window:hub")
        {
            token_gone = true;
            break;
        }
        sleep(Duration::from_millis(50));
    }
    let none_on_top = scene::windows(app)
        .iter()
        .all(|w| !probe::is_topmost(hwnd(w)));

    // Opened again from outside, then the taskbar (or the ending second launch) takes the
    // activation at once: a beat later the hub has taken it back, nothing having brought it
    // forward meanwhile.
    take(other);
    ui::forget(HUB);
    windows::open_hub(app);
    let (again, in_front) = wait_hub_in_front(app, 0, Duration::from_secs(8));
    take(scene_h);
    sleep(Duration::from_millis(1200));
    let taken_back = outside_word(in_front && hub_in_front(app, again), since, other);

    // The hotkey hides the desktop and shows it again: that hub leaves with it, never coming back
    // on top of every window without the activation, where no click away reaches it.
    let open_before_hide = again != 0 && scene::hub_open(app);
    windows::toggle_widgets(app);
    sleep(Duration::from_millis(400));
    windows::toggle_widgets(app);
    let t = Instant::now();
    while (scene::hub_open(app) || app.get_webview_window(HUB).is_some())
        && t.elapsed() < Duration::from_secs(2)
    {
        sleep(Duration::from_millis(20));
    }
    sleep(Duration::from_millis(300));
    let gone_on_hide = open_before_hide
        && !scene::hub_open(app)
        && app.get_webview_window(HUB).is_none()
        && scene::windows(app)
            .iter()
            .all(|w| !probe::is_topmost(hwnd(w)));

    // Whatever happened, nothing of the hub stays for the stages after this one.
    scene::leave(app);
    if user_app != 0 {
        take(user_app);
        sleep(Duration::from_millis(300));
    }
    json!({
        "ok": on_top && out_of_alt_tab && focus_ok(&came) && focus_ok(&stayed)
            && focus_ok(&tray_kept) && focus_ok(&taken_back) && left && token_gone && none_on_top
            && gone_on_hide,
        "otherWindow": if app_in_front { "the owner's app" } else { "the scene window" },
        "otherHadTheForeground": other_had_it,
        "onTopAboveTheOther": on_top,
        "outOfAltTab": out_of_alt_tab,
        "cameWithTheActivation": came,
        "stillInFrontAfter2s": stayed,
        "foregroundAfter2s": in_front_after,
        "trayClickKeptIt": tray_kept,
        "earlyLossTakenBack": taken_back,
        "leftOnClickAway": left,
        "msToLeave": left_ms,
        "hubTokenRevoked": token_gone,
        "noneLeftOnTop": none_on_top,
        "leftWhenTheDesktopHid": gone_on_hide,
    })
}

/// Waits up to `limit` for the scene's hub (that window, unless `was` is 0) to be open, on top of
/// every window and in front: its handle (0: none) and whether it got there.
fn wait_hub_in_front(app: &AppHandle, was: Hwnd, limit: Duration) -> (Hwnd, bool) {
    let t = Instant::now();
    loop {
        let hub = app.get_webview_window(HUB).map_or(0, |w| hwnd(&w));
        let ok = (was == 0 || hub == was) && hub_in_front(app, hub);
        if ok || t.elapsed() >= limit {
            return (hub, ok);
        }
        sleep(Duration::from_millis(20));
    }
}

/// Whether `hub` is still the scene's open hub, shown on top of every window, with the activation.
fn hub_in_front(app: &AppHandle, hub: Hwnd) -> bool {
    hub != 0
        && scene::hub_open(app)
        && app.get_webview_window(HUB).map_or(0, |w| hwnd(&w)) == hub
        && probe::is_visible(hub)
        && probe::is_topmost(hub)
        && focus::foreground() == hub
}

/// A read of hubFromOutside (#997): true; else false, unless the owner used the desktop since the
/// stage began (their last input is newer than `since`) or a program the stage never put in front
/// (not the shell's, not `other`) has the foreground: then not run.
fn outside_word(ok: bool, since: Instant, other: Hwnd) -> Value {
    let fg = focus::foreground();
    let foreign = fg != 0 && fg != other && !focus::is_ours(fg);
    let used = idle::idle_millis().is_some_and(|ms| u128::from(ms) < since.elapsed().as_millis());
    kept_word(ok, true, !foreign && !used)
}

/// The scene's windows (the scene, the focus view, the scene's hub), as snapshot() reads widgets.
fn scene_snapshot(stage: &str, app: &AppHandle) -> Value {
    let own_exe = std::env::current_exe()
        .ok()
        .and_then(|p| p.file_name().map(|n| n.to_string_lossy().to_lowercase()))
        .unwrap_or_default();
    let mut ws = scene::windows(app);
    ws.extend(widget_windows(app));
    let handles: Vec<Hwnd> = ws.iter().map(hwnd).collect();
    let fg = focus::foreground();
    let windows: Vec<Value> = ws
        .iter()
        .zip(&handles)
        .map(|(w, &h)| {
            let above: Vec<String> = probe::visible_below(h, &handles)
                .into_iter()
                .filter(|d| !allowed_below(d, &own_exe))
                .collect();
            json!({
                "label": w.label(),
                "foreground": fg == h,
                "appWindowsBelow": above,
                "visible": probe::is_visible(h),
                "toolWindow": probe::is_tool_window(h),
                "appWindow": probe::is_app_window(h),
                "inAltTab": probe::in_alt_tab(h),
                "region": region::has(h),
                "dpi": probe::dpi(h),
            })
        })
        .collect();
    let scene_region = windows
        .iter()
        .find(|w| w["label"] == SCENE)
        .is_some_and(|w| w["region"] == true);
    json!({
        "stage": stage,
        "allToolWindows": windows.iter().all(|w| w["toolWindow"] == true && w["appWindow"] == false),
        "noneInAltTab": windows.iter().all(|w| w["inAltTab"] == false),
        "allAtBottom": windows.iter().all(|w| w["appWindowsBelow"].as_array().is_some_and(Vec::is_empty)),
        "allVisible": !windows.is_empty() && windows.iter().all(|w| w["visible"] == true),
        "regionSet": scene_region,
        "windows": windows,
    })
}

/// Windows that may sit below a widget: the desktop itself and the shell's own hidden windows.
fn allowed_below(desc: &str, own_exe: &str) -> bool {
    let desc = desc.to_lowercase();
    desc == "explorer.exe:progman"
        || desc == "explorer.exe:workerw"
        || desc.starts_with(&format!("{own_exe}:"))
}

#[cfg(test)]
mod tests {
    use super::{IN_USE, all_words, focus_ok, free_portals, kept_word};
    use serde_json::json;

    fn ids(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| (*s).to_string()).collect()
    }

    #[test]
    fn the_focus_stages_skip_kept_portals_even_when_one_comes_first() {
        let widgets = ids(&["weight", "example", "gratitude"]);
        let (free, first) =
            free_portals(&widgets, &ids(&["weight"]), &ids(&["weight", "gratitude"]));
        assert_eq!(free, ids(&["example", "gratitude"]));
        assert_eq!(first.as_deref(), Some("gratitude"));
        // With no belt, the first free portal; with every portal kept, none.
        let (_, first) = free_portals(&widgets, &ids(&["weight"]), &[]);
        assert_eq!(first.as_deref(), Some("example"));
        let (free, first) = free_portals(&widgets, &widgets, &[]);
        assert!(free.is_empty() && first.is_none());
    }

    #[test]
    fn a_kept_focus_read_fails_only_when_the_shell_took_what_the_app_had() {
        // #997: back in time passes; lost to the shell's own window after the app had it fails.
        assert_eq!(kept_word(true, false, false), json!(true));
        assert_eq!(kept_word(false, true, true), json!(false));
        // A hand-back that didn't take, or another program in front: not run, which passes.
        assert_eq!(kept_word(false, false, true), json!(IN_USE));
        assert_eq!(kept_word(false, true, false), json!(IN_USE));
        assert!(focus_ok(&json!(IN_USE)) && focus_ok(&json!(true)) && !focus_ok(&json!(false)));
        // A stage's reads: one fault fails it, whatever else could not be read.
        let (t, f, n) = (json!(true), json!(false), json!(IN_USE));
        assert_eq!(all_words(&[t.clone(), t.clone()]), t);
        assert_eq!(all_words(&[t.clone(), n.clone()]), n);
        assert_eq!(all_words(&[n, f.clone(), t]), f);
    }
}
