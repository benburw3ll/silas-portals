// The window self-test (ADR-0010). `silas-portals --selftest <report.json>` checks from Win32
// that the widgets stay desktop widgets through what users and other apps do to windows, that
// their pages come from core (#204), that core comes back after a crash, and after a core swap
// (#198), with every widget in its place, and that a window shows the fallback page while core is
// down and gets its page back after; then it writes a JSON report and quits (exit code 1 if
// anything failed). It's the check for win/subclass.rs, for core's restart and hold
// (core_proc.rs) and for ui.rs: run it after changing those or windows.rs, and after Windows
// updates (docs/testing/desktop-checklist.md).
// It saves a place for one widget, then tidies them all (saving every place), so run it on a dev
// or test data home.
// In the layout's scene mode (ADR-0030, #389) it runs the scene's stages instead: sceneOk (every
// scene window a tool window at the bottom, the owner's app keeps the focus, the region set, the
// focus view owned by the scene and above it, focusOne (two focus requests leave one window
// inside the ring with its region when the ring's box holds a body, else in the focus rect, clear
// of the slots, above the scene and below the owner's app; Enter's view takes the keyboard and
// gives it back; #436: a body measured wider than the ring's box goes to the outside stage with
// its region cleared, and the hub closes a body and a body closes the hub), no two scene rects
// overlapping, each inside its work
// area, the gate monitor unplugged and replugged by code), sceneKept (the same after a core
// crash), rendererKilled and scenePageRefused (#395: the renderer ended, and core's answers refused
// as a bad signature is; each ends in core's page again and the gate opening the hub; an empty
// belt skips the focus stages), windowsFallback last (the renderer failing twice falls back to
// the widgets for the run), hubScreen (ADR-0031: the scene's hub at the hub screen's rect with no
// region, above the scene, below the owner's app, over no slot, the ring at idle; closed on
// leaving; the tray's hub the plain window) and sceneFallback, reported as coreSwap too (the
// fallback page while core is held, the gate opening no hub then, the page back after and the
// scene's hub following with core's page). slotOpen (#472): a portal's body under its slot
// (slot_open_check). slotCard (ADR-0032): the example portal's card in a slot window of its own
// (slot_card_check). console (#695): the console placed by a stand-in style, its region, a body
// in its pane, open and close, and the command bar refused without a click (console_check).
// The scene stages run in the gate's style as placed (#594), reported as `style`: in the door a
// body opens in the doorway as a rectangle with no region, and the door never grows.
// In both modes, finding (#505): the finding hotkey's capture is the gate monitor's work area in
// size and shows the shell's windows, the box it opens is never in a capture, only the box's save
// is taken and it carries the capture to core (the self-test's own finding, deleted after) and
// closes the box, and the hotkey again closes a box and drops its capture.
// `pnpm desktop dev --selftest` runs the shell once in each mode (scripts/desktop.ts).
use std::collections::BTreeMap;
use std::os::windows::process::CommandExt;
use std::path::PathBuf;
use std::process::Command;
use std::thread::sleep;
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use tauri::{AppHandle, Manager};
use windows_sys::Win32::Foundation::{HWND, RECT};
use windows_sys::Win32::UI::WindowsAndMessaging::{GW_HWNDNEXT, GetWindow, GetWindowRect};

use crate::config::Config;
use crate::core_proc::{self, CoreProc};
use crate::finding::{self, FINDING};
use crate::layout::scene::{self as geo, SLOT_FRAME, scene_physical};
use crate::layout::{self, Edge, Monitor, Rect};
use crate::log::{error, info};
use crate::scene::{self, SCENE};
use crate::ui::{self, Served};
use crate::win::{Hwnd, capture, focus, monitors, probe, region, subclass};
use crate::windows::{self, HUB, WIDGET_PREFIX, hwnd, on_main, widget_windows};

/// How long core may take to come back after a crash (the desktop checklist's bar).
const RESTART_BAR: Duration = Duration::from_secs(5);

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
        core_proc::stop(&app);
        app.exit(if pass { 0 } else { 1 });
    });
}

/// Waits until every widget window of the current core has been fitted and shown.
fn wait_for_widgets(app: &AppHandle, after_generation: u64, limit: Duration) -> Option<Duration> {
    let t = Instant::now();
    while t.elapsed() < limit {
        let ws = widget_windows(app);
        let (generation, expected) = windows::generation(app);
        if generation > after_generation
            && expected > 0
            && ws.len() == expected
            && ws
                .iter()
                .all(|w| windows::is_fitted(app, w.label()) && probe::is_visible(hwnd(w)))
        {
            return Some(t.elapsed());
        }
        sleep(Duration::from_millis(20));
    }
    None
}

fn checks(app: &AppHandle, user_app: Hwnd, started: Instant) -> Value {
    // Which mode's windows come is known once core is up (windows.rs, core_ready).
    let t = Instant::now();
    while windows::generation(app).0 == 0 && t.elapsed() < Duration::from_secs(60) {
        sleep(Duration::from_millis(20));
    }
    if scene::scene_mode(app) {
        return scene_checks(app, user_app, started);
    }
    let Some(_) = wait_for_widgets(app, 0, Duration::from_secs(60)) else {
        return json!({ "pass": false, "error": "the widgets never showed" });
    };
    let shown_ms = started.elapsed().as_millis();
    sleep(Duration::from_secs(2));
    let mut snaps = vec![snapshot("after start", app)];
    snaps[0]["userAppKeptFocus"] = json!(focus::foreground() == user_app);
    // Every widget's page came from core, through the app's protocol (ui.rs).
    let served_from_core = widget_windows(app)
        .iter()
        .all(|w| ui::served(w.label()) == Some(Served::Core));
    let finding = finding_check(app, user_app);
    let finding_ok = finding["ok"] == true;

    for _ in 0..3 {
        windows::toggle_widgets(app);
        sleep(Duration::from_millis(400));
        windows::toggle_widgets(app);
        sleep(Duration::from_millis(600));
    }
    snaps.push(snapshot("after 3 hide/show cycles", app));

    let own: Vec<Hwnd> = widget_windows(app).iter().map(hwnd).collect();
    let first = own[0];
    // Activation the way a click does it (a plain set_focus from a background process is
    // refused right after the user typed or clicked elsewhere).
    let activated = on_main(app, move || focus::force_foreground(first)).unwrap_or(false);
    sleep(Duration::from_millis(500));
    let mut s = snapshot("after activating the first widget", app);
    s["activationSucceeded"] = json!(activated);
    snaps.push(s);
    probe::raise_to_top(first);
    sleep(Duration::from_millis(500));
    snaps.push(snapshot("after raising it to the top", app));

    // The case that got through in the spike without the re-bottom step: a widget raised while
    // another app has the focus. This also gives the focus back to what the user had.
    if user_app != 0 && !own.contains(&user_app) {
        let returned = on_main(app, move || focus::force_foreground(user_app)).unwrap_or(false);
        sleep(Duration::from_millis(300));
        probe::raise_to_top(first);
        sleep(Duration::from_millis(500));
        let mut s = snapshot("after raising it while another app has the focus", app);
        s["focusReturned"] = json!(returned);
        snaps.push(s);
    }

    probe::make_app_window(first);
    sleep(Duration::from_millis(500));
    snaps.push(snapshot("after setting WS_EX_APPWINDOW on it", app));

    // A drag that ends on another monitor (if there's only one, on that): the shell saves the
    // place, and the widget must be back there after the crash below, like every other widget.
    let last = *own.last().unwrap_or(&first);
    let monitors = monitors::all();
    if let Some(m) = monitors.iter().find(|m| !m.primary).or(monitors.first()) {
        probe::drop_at(
            last,
            m.work.x + m.work.width / 4,
            m.work.y + m.work.height / 4,
        );
        // The shell saves it on its own thread.
        sleep(Duration::from_secs(1));
    }

    let before = places(app);

    // Core crashes: it must be back within the bar, with every widget reopened against it.
    let (generation, _) = windows::generation(app);
    let killed = core_proc::kill(app);
    let t = Instant::now();
    let mut core_back = None;
    while t.elapsed() < Duration::from_secs(30) {
        if windows::generation(app).0 > generation {
            core_back = Some(t.elapsed());
            break;
        }
        sleep(Duration::from_millis(20));
    }
    let widgets_back = core_back.and(wait_for_widgets(app, generation, Duration::from_secs(30)));
    sleep(Duration::from_secs(1));
    let after = places(app);
    let places_kept = !before.is_empty() && after == before;
    let mut s = snapshot("after core crashed and came back", app);
    s["placesBefore"] = json!(before);
    s["placesAfter"] = json!(after);
    s["coreKilled"] = json!(killed);
    s["msToCoreBack"] = json!(core_back.map(|d| d.as_millis()));
    s["msToWidgetsBack"] = json!(
        core_back
            .zip(widgets_back)
            .map(|(c, w)| (c + w).as_millis())
    );
    snaps.push(s);

    // Tidy widgets (#294), as the tray does it, once the widgets have stopped resizing (a page
    // refits itself as its data comes in): no two widgets overlap, and each is inside a monitor's
    // work area. The core swap below restarts core and checks the tidied places come back.
    let settled = windows::wait_for_sizes_to_settle(app, Duration::from_secs(10));
    let tidied = windows::tidy(app);
    sleep(Duration::from_secs(1));
    let tidy_check = tidy_check(app);
    let places_tidy = tidied.as_ref().is_ok_and(|&n| n > 0) && tidy_check["ok"] == true;
    let mut s = snapshot("after tidying the widgets", app);
    s["tidy"] = tidy_check;
    s["sizesSettled"] = json!(settled);
    s["tidyMoved"] = json!(tidied.as_ref().ok());
    s["tidyError"] = json!(tidied.err());
    snaps.push(s);

    // A compact widget grows (#295): the one lowest in the dock column grows past the work
    // area's bottom, as a hover does, then goes back to its size. Run after the tidy, so the core
    // swap below checks that it went back to its tidied place.
    let compact = compact_fit(app);
    let compact_ok = compact["ok"] == true;
    let mut s = snapshot("after a widget grew and shrank back", app);
    s["compactFit"] = compact;
    snaps.push(s);

    // A core-only install (#198), the shell's side of it.
    let swap = core_swap(app);
    let places_tidy_kept = places_tidy && swap["placesKept"] == true;
    let swap_ok = swap["ok"] == true;
    let mut s = snapshot("after a core swap", app);
    s["coreSwap"] = swap;
    snaps.push(s);

    // The fallback page brings its page back by itself, with no core restart.
    let fallback = fallback_recovers(app);
    let fallback_ok = fallback["ok"] == true;
    let mut s = snapshot("after the fallback page recovered", app);
    s["fallback"] = fallback;
    snaps.push(s);

    let restart_ok =
        killed && core_back.is_some_and(|d| d <= RESTART_BAR) && widgets_back.is_some();
    let windows_ok = snaps.iter().all(|s| {
        s["allToolWindows"] == true && s["noneInAltTab"] == true && s["allAtBottom"] == true
    });
    let focus_ok = snaps[0]["userAppKeptFocus"] == true;
    let monitors: Vec<Value> = app
        .available_monitors()
        .unwrap_or_default()
        .iter()
        .map(|m| json!({ "scale": m.scale_factor(), "size": [m.size().width, m.size().height] }))
        .collect();
    json!({
        "mode": "windows",
        "pass": windows_ok && focus_ok && restart_ok && places_kept && swap_ok
            && served_from_core && fallback_ok && places_tidy && places_tidy_kept && compact_ok
            && finding_ok,
        "finding": finding,
        "placesTidy": places_tidy,
        "compactFit": compact_ok,
        "placesTidyKept": places_tidy_kept,
        "windowsOk": windows_ok,
        "servedFromCore": served_from_core,
        "fallbackOk": fallback_ok,
        "userAppKeptFocus": focus_ok,
        "restartOk": restart_ok,
        "placesKept": places_kept,
        "coreSwapOk": swap_ok,
        "msToWidgetsShown": shown_ms,
        "monitors": monitors,
        "snapshots": snaps,
    })
}

/// How long the core swap holds core down, as an install does while it swaps core\.
const SWAP_HOLD: Duration = Duration::from_secs(2);

/// The shell's side of a core-only install (#198), done the way `cli install` does it: write the
/// hold file, ask for a restart, wait, delete the file. Core must stop and stay down while held,
/// the widgets must stay on screen meanwhile, and once the hold goes core must be back within the
/// bar with every widget in its place. (The install's side, swapping core\, is tested in
/// apps/core/test/install.test.ts.)
fn core_swap(app: &AppHandle) -> Value {
    let hold = app.state::<Config>().hold_file();
    let pid = || app.state::<CoreProc>().pid();
    let before = places(app);
    let (generation, expected) = windows::generation(app);
    if std::fs::write(&hold, r#"{"by":"selftest"}"#).is_err() {
        return json!({ "ok": false, "error": "could not write the hold file" });
    }
    core_proc::restart(app);
    let t = Instant::now();
    while pid() != 0 && t.elapsed() < Duration::from_secs(10) {
        sleep(Duration::from_millis(20));
    }
    let stopped = pid() == 0;
    // Held: nothing may start core, and the widgets stay where they are.
    let t = Instant::now();
    let mut stayed_down = stopped;
    while t.elapsed() < SWAP_HOLD {
        stayed_down &= pid() == 0 && windows::generation(app).0 == generation;
        sleep(Duration::from_millis(50));
    }
    let ws = widget_windows(app);
    let widgets_stayed = ws.len() == expected && ws.iter().all(|w| probe::is_visible(hwnd(w)));
    // Core is down: a widget that loads again, and the hub opened now, show the fallback page.
    let first = ws
        .first()
        .map(|w| w.label().to_string())
        .unwrap_or_default();
    if let Some(w) = ws.first() {
        let _ = w.reload();
    }
    windows::open_hub_focused(app, false);
    let fallback_shown =
        wait_served(&first, Served::Fallback) && wait_served(HUB, Served::Fallback);
    let _ = std::fs::remove_file(&hold);
    let t = Instant::now();
    let mut core_back = None;
    while t.elapsed() < Duration::from_secs(30) {
        if windows::generation(app).0 > generation {
            core_back = Some(t.elapsed());
            break;
        }
        sleep(Duration::from_millis(20));
    }
    let widgets_back = core_back.and(wait_for_widgets(app, generation, Duration::from_secs(30)));
    // Back with core: the widget and the hub (reopened with its token) have core's pages.
    let pages_back = wait_served(&first, Served::Core) && wait_served(HUB, Served::Core);
    if let Some(hub) = app.get_webview_window(HUB) {
        let _ = hub.destroy();
    }
    sleep(Duration::from_secs(1));
    let after = places(app);
    let places_kept = !before.is_empty() && after == before;
    json!({
        "ok": stopped && stayed_down && widgets_stayed && places_kept && fallback_shown
            && pages_back && core_back.is_some_and(|d| d <= RESTART_BAR) && widgets_back.is_some(),
        "coreStopped": stopped,
        "stayedDownWhileHeld": stayed_down,
        "widgetsStayedOnScreen": widgets_stayed,
        "fallbackWhileDown": fallback_shown,
        "pagesBackWithCore": pages_back,
        "msToCoreBackAfterHold": core_back.map(|d| d.as_millis()),
        "placesKept": places_kept,
    })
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

/// A widget gets the fallback page while core can't answer (ui.rs answers as if it were down),
/// then its own page back from the fallback's retry alone: the same core, no window reopened.
fn fallback_recovers(app: &AppHandle) -> Value {
    let Some(w) = widget_windows(app).into_iter().next() else {
        return json!({ "ok": false, "error": "no widget" });
    };
    let label = w.label().to_string();
    let (generation, _) = windows::generation(app);
    ui::set_offline(true);
    let _ = w.reload();
    let shown = wait_served(&label, Served::Fallback);
    ui::set_offline(false);
    let t = Instant::now();
    let back = wait_served(&label, Served::Core);
    let ms = t.elapsed().as_millis();
    let same_core = windows::generation(app).0 == generation;
    sleep(Duration::from_secs(1));
    let visible = probe::is_visible(hwnd(&w));
    json!({
        "ok": shown && back && same_core && visible,
        "fallbackShown": shown,
        "pageBack": back,
        "msToPageBack": ms,
        "sameCore": same_core,
        "visible": visible,
    })
}

/// Where each widget window is, by label, in physical pixels.
fn places(app: &AppHandle) -> BTreeMap<String, (i32, i32)> {
    widget_windows(app)
        .iter()
        .map(|w| (w.label().to_string(), probe::position(hwnd(w))))
        .collect()
}

/// After a tidy: every widget window inside one monitor's work area, and no two overlapping.
/// Physical pixels, from the windows' outer rects; a 1 px overlap is allowed, since places are
/// rounded from logical pixels at the monitor's scale.
fn tidy_check(app: &AppHandle) -> Value {
    let work: Vec<Rect> = monitors::all().iter().map(|m| m.work).collect();
    let rects: Vec<(String, Rect)> = widget_windows(app)
        .iter()
        .filter_map(|w| {
            let (p, s) = (w.outer_position().ok()?, w.outer_size().ok()?);
            Some((
                w.label().to_string(),
                Rect {
                    x: p.x,
                    y: p.y,
                    width: s.width as i32,
                    height: s.height as i32,
                },
            ))
        })
        .collect();
    let inside = |r: &Rect| {
        work.iter().any(|a| {
            r.x >= a.x
                && r.y >= a.y
                && r.x + r.width <= a.x + a.width
                && r.y + r.height <= a.y + a.height
        })
    };
    let outside: Vec<&str> = rects
        .iter()
        .filter(|(_, r)| !inside(r))
        .map(|(l, _)| l.as_str())
        .collect();
    let mut overlapping = Vec::new();
    for (i, (la, a)) in rects.iter().enumerate() {
        for (lb, b) in &rects[i + 1..] {
            let w = (a.x + a.width).min(b.x + b.width) - a.x.max(b.x);
            let h = (a.y + a.height).min(b.y + b.height) - a.y.max(b.y);
            if w > 1 && h > 1 {
                overlapping.push(format!("{la} and {lb}"));
            }
        }
    }
    json!({
        "ok": !rects.is_empty() && outside.is_empty() && overlapping.is_empty(),
        "widgets": rects.len(),
        "outsideWorkArea": outside,
        "overlapping": overlapping,
    })
}

/// finding (#505), the finding hotkey's way from the shell's side. The box opens after its capture,
/// which is the gate monitor's work area in size (found here from Win32's own rects: the scene
/// window's monitor, else the one holding most widgets) and shows the shell's windows; a second
/// capture taken while the box shows is the same inside the box's rectangle, so the box is never
/// in one. The box's own save (another window's is refused) carries the capture to core (the
/// self-test's own finding, deleted after), closes the box and drops the capture; a second box
/// closes on the hotkey again and drops its capture. A focus view is closed first.
fn finding_check(app: &AppHandle, user_app: Hwnd) -> Value {
    if scene::scene_mode(app) {
        scene::close_focus_view(app);
        sleep(Duration::from_millis(500));
    }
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
    let in_box = |c: &capture::Canvas, a: Rect, b: Rect| -> Vec<u8> {
        let (x0, y0) = ((b.x - a.x).max(0) as u32, (b.y - a.y).max(0) as u32);
        let x1 = ((b.x - a.x + b.width).max(0) as u32).min(c.width);
        let y1 = ((b.y - a.y + b.height).max(0) as u32).min(c.height);
        (y0..y1)
            .flat_map(|y| {
                let at = ((y * c.width + x0) * 4) as usize;
                c.rgba[at..at + ((x1.saturating_sub(x0)) * 4) as usize].to_vec()
            })
            .collect()
    };
    let box_out = match (area, box_rect, &canvas, &again) {
        (Some(a), Some(b), Some(first), Some(second)) => {
            in_box(first, a, b) == in_box(second, a, b)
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
            && dropped_on_hotkey,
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

/// The gate monitor's work area from Win32's own rects: the scene window's monitor, else the one
/// holding the centres of most widget windows.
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
    let rects: Vec<Rect> = widget_windows(app)
        .iter()
        .filter_map(|w| rect_of(hwnd(w)))
        .collect();
    ms.iter()
        .map(|m| (rects.iter().filter(|r| holds(m, **r)).count(), m))
        .filter(|&(n, _)| n > 0)
        .max_by_key(|&(n, m)| (n, m.primary))
        .map(|(_, m)| m.work)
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

/// The widget nearest its work area's bottom grows through the shell's own fit (as a hover does),
/// enough to cross that bottom, so the refit must pull it up: it must stay inside the work area,
/// keep the edge facing the dock, end up above every other widget and still below every other
/// app; then it goes back to its size and its place.
fn compact_fit(app: &AppHandle) -> Value {
    let ws = widget_windows(app);
    let Some((w, h, before)) = ws
        .iter()
        .filter_map(|w| Some((w, hwnd(w), rect_of(hwnd(w))?)))
        .max_by_key(|(_, _, r)| r.y + r.height)
    else {
        return json!({ "ok": false, "error": "no widget" });
    };
    let label = w.label().to_string();
    let Some((width, height)) = windows::fitted_size(app, &label) else {
        return json!({ "ok": false, "error": "the widget has no fitted size" });
    };
    let monitors = monitors::all();
    let Some(work) = layout::nearest(
        &monitors,
        before.x + before.width / 2,
        before.y + before.height / 2,
    )
    .map(|m| monitors[m].work) else {
        return json!({ "ok": false, "error": "no monitor" });
    };
    // 300 px, or enough to cross the work area's bottom by 100 px.
    let scale = w.scale_factor().unwrap_or(1.0);
    let room = f64::from(work.y + work.height - (before.y + before.height)) / scale;
    let grow_by = (room + 100.0).max(300.0);
    let neighbours: Vec<Hwnd> = ws.iter().map(hwnd).filter(|&n| n != h).collect();
    // It starts below every other widget, so being above them after is the raise's doing.
    subclass::rebottom_later(h);
    sleep(Duration::from_millis(300));
    let lower = below(h);
    let started_lowest = !neighbours.iter().any(|n| lower.contains(n));
    let grew = windows::refit(app, &label, width, height + grow_by);
    // The raise is posted: let the main thread run it.
    sleep(Duration::from_millis(500));
    let after = rect_of(h);
    let at_bottom = snapshot("while a widget is grown", app)["allAtBottom"] == true;
    let inside = after.is_some_and(|r| {
        r.x >= work.x
            && r.y >= work.y
            && r.x + r.width <= work.x + work.width
            && r.y + r.height <= work.y + work.height
    });
    let lower = below(h);
    let above = !neighbours.is_empty() && neighbours.iter().all(|n| lower.contains(n));
    let anchored = after.is_some_and(|r| match windows::dock_edge(app) {
        Edge::Left => r.x == before.x,
        Edge::Right => r.x + r.width == before.x + before.width,
    });
    let taller = after.is_some_and(|r| r.height > before.height);
    let pulled = after.is_some_and(|r| r.y < before.y);
    let shrank = windows::refit(app, &label, width, height);
    sleep(Duration::from_millis(500));
    let restored = rect_of(h) == Some(before);
    json!({
        "ok": grew.is_ok() && shrank.is_ok() && started_lowest && taller && pulled && inside
            && above && at_bottom && anchored && restored,
        "widget": label,
        "startedBelowNeighbours": started_lowest,
        "grew": taller,
        "pulledUp": pulled,
        "insideWorkArea": inside,
        "aboveNeighbours": above,
        "belowOtherAppsWhileGrown": at_bottom,
        "anchoredEdgeHeld": anchored,
        "backInPlace": restored,
        "before": [before.x, before.y, before.width, before.height],
        "grown": after.map(|r| [r.x, r.y, r.width, r.height]),
        "error": grew.err().or(shrank.err()),
    })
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
            "the scene fell back to the widgets"
        } else {
            "the scene never showed"
        };
        return json!({ "mode": "scene", "pass": false, "error": why });
    }
    let shown_ms = started.elapsed().as_millis();
    // The gate's style as placed (#594), read before the fallback stages unplace it.
    let style = if scene::is_door(app) {
        "door"
    } else {
        "classic"
    };
    sleep(Duration::from_secs(2));
    let mut snaps = vec![scene_snapshot("after start", app)];
    snaps[0]["userAppKeptFocus"] = json!(focus::foreground() == user_app);
    let served_from_core = ui::served(SCENE) == Some(Served::Core);

    // A focus view, as a click on an orb asks for it: owned by the scene and above it, and the
    // same portal again changes nothing, and a portal core doesn't run is refused.
    let widgets: Vec<String> = windows::core(app)
        .and_then(|c| c.plugins().ok())
        .unwrap_or_default()
        .into_iter()
        .filter(|p| p.widget)
        .map(|p| p.id)
        .collect();
    let belt = scene::belt(app);
    let portal = belt
        .iter()
        .find(|id| widgets.contains(id))
        .or(widgets.first())
        .cloned();
    // Every portal off (#395): an empty belt has no focus view to open.
    let none = widgets.is_empty();
    let focus = portal.as_deref().map_or_else(
        || json!({ "ok": none, "skipped": "no portal" }),
        |p| focus_check(app, p),
    );
    let mut s = scene_snapshot("with a focus view open", app);
    s["userAppKeptFocus"] = json!(focus::foreground() == user_app);
    s["focus"] = focus.clone();
    s["rects"] = scene_rects_check(app);
    snaps.push(s);
    let portal_page = portal.as_deref().map_or_else(
        || json!({ "ok": none, "skipped": "no portal" }),
        |p| portal_page_check(app, p),
    );
    let slot_open = portal.as_deref().map_or_else(
        || json!({ "ok": none, "skipped": "no portal" }),
        |p| slot_open_check(app, p),
    );
    let slot_card = slot_card_check(app, &widgets, user_app);
    let console = portal.as_deref().map_or_else(
        || json!({ "ok": none, "skipped": "no portal" }),
        |p| console_check(app, p),
    );
    let kept = portal.as_deref().map_or_else(
        || json!({ "ok": none, "skipped": "no portal" }),
        |p| kept_check(app, p),
    );
    let focus_one = if none {
        json!({ "ok": true, "skipped": "no portal" })
    } else {
        focus_one_check(app, &widgets, user_app)
    };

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
    let focus_kept = snaps[0]["userAppKeptFocus"] == true && snaps[1]["userAppKeptFocus"] == true;
    let scene_ok = windows_ok
        && focus_kept
        && served_from_core
        && focus["ok"] == true
        && focus_one["ok"] == true
        && portal_page["ok"] == true
        && slot_open["ok"] == true
        && slot_card["ok"] == true
        && console["ok"] == true
        && kept["ok"] == true
        && rects["ok"] == true
        && moved["ok"] == true;

    // Core crashes: the scene comes back with a new token (a new window), the focus view closed.
    let (generation, _) = windows::generation(app);
    let instance = scene::instance(app);
    let killed = core_proc::kill(app);
    let back = wait_for_scene(app, generation, Duration::from_secs(30));
    sleep(Duration::from_secs(1));
    let mut s = scene_snapshot("after core crashed and came back", app);
    let focus_closed = scene::focus_plugin(app).is_none() && widget_windows(app).is_empty();
    let kept_rects = scene_rects_check(app);
    let scene_kept = killed
        && back.is_some()
        && scene::instance(app) > instance
        && focus_closed
        && kept_rects["ok"] == true
        && s["allToolWindows"] == true
        && s["noneInAltTab"] == true
        && s["allAtBottom"] == true
        && s["regionSet"] == true
        && ui::served(SCENE) == Some(Served::Core);
    s["coreKilled"] = json!(killed);
    s["msToSceneBack"] = json!(back.map(|d| d.as_millis()));
    s["focusClosed"] = json!(focus_closed);
    s["rects"] = kept_rects;
    snaps.push(s);

    let finding = finding_check(app, user_app);
    let finding_ok = finding["ok"] == true;
    let renderer = renderer_killed(app);
    let refused = page_refused(app);
    let recovered = renderer["ok"] == true && refused["ok"] == true;

    let hub_screen = hub_screen_check(app, user_app);
    let hub_leaves = hub_leaves_check(app, user_app);
    let entry_ok = hub_screen["ok"] == true && hub_leaves["ok"] == true;
    let fallback = scene_fallback(app);
    let fallback_ok = fallback["ok"] == true;
    let mut s = scene_snapshot("after the fallback page", app);
    s["fallback"] = fallback;
    snaps.push(s);
    let to_windows = windows_fallback(app, widgets.len());
    let to_windows_ok = to_windows["ok"] == true;

    json!({
        "mode": "scene",
        "style": style,
        "pass": scene_ok && scene_kept && recovered && entry_ok && fallback_ok && to_windows_ok
            && finding_ok,
        "finding": finding,
        "windowsFallback": to_windows,
        "portals": widgets.len(),
        "belt": belt.len(),
        "rendererKilled": renderer,
        "scenePageRefused": refused,
        "sceneOk": scene_ok,
        "sceneKept": scene_kept,
        "hubScreen": hub_screen,
        "hubLeaves": hub_leaves,
        "sceneFallback": fallback_ok,
        "coreSwap": fallback_ok,
        "windowsOk": windows_ok,
        "userAppKeptFocus": focus_kept,
        "servedFromCore": served_from_core,
        "focusView": focus,
        "focusOne": focus_one,
        "portalPage": portal_page,
        "slotOpen": slot_open,
        "slotCard": slot_card,
        "console": console,
        "kept": kept,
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

/// windowsFallback (#395), the last stage since it ends the scene for the run: the renderer
/// failing twice within a minute falls back to `windows` mode, the scene's windows closed and the
/// widgets open (when any portal is on). The tray's line and the hub's reason are checked by hand.
fn windows_fallback(app: &AppHandle, portals: usize) -> Value {
    ui::forget(SCENE);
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
    let t = Instant::now();
    while portals > 0 && widget_windows(app).is_empty() && t.elapsed() < Duration::from_secs(20) {
        sleep(Duration::from_millis(100));
    }
    sleep(Duration::from_secs(1));
    let scene_closed = !scene::on(app) && app.get_webview_window(SCENE).is_none();
    let widgets = widget_windows(app).len();
    json!({
        "ok": ended > 0 && fell_back && scene_closed && (portals == 0 || widgets > 0),
        "renderersEnded": ended,
        "fellBack": fell_back,
        "sceneClosed": scene_closed,
        "widgetWindows": widgets,
    })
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
/// window, inside the ring (or the focus rect), above the scene window, below the owner's app (the test app)
/// and clear of every slot rect. Then a view Enter asks for while the scene has the keyboard takes
/// it, and gives it back to the scene when it closes; the owner's app gets it back after. Leaves
/// the second view open, as a click opens it.
fn focus_one_check(app: &AppHandle, widgets: &[String], user_app: Hwnd) -> Value {
    let Some(first) = widgets.first() else {
        return json!({ "ok": false, "error": "no portal" });
    };
    let second = widgets.get(1).unwrap_or(first);
    let label = format!("{WIDGET_PREFIX}{second}");
    // From nothing open, two requests back to back, the second landing before the first view has
    // fitted. The first claims the keyboard while the owner's app has it: it must not take it.
    let asked = scene::request_focus(app, None, false)
        .and_then(|()| scene::request_focus(app, Some(first), true))
        .and_then(|()| scene::request_focus(app, Some(second), false));
    let fitted = wait_fitted(app, &label);
    let app_kept_keys = user_app != 0 && focus::foreground() == user_app;
    let open: Vec<String> = widget_windows(app)
        .iter()
        .map(|w| w.label().to_string())
        .collect();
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
    // #436: inside the entered ring's box with the ring's region when its box holds a body. In
    // the door (#594): always in the doorway, a rectangle with no region.
    let want_ring = scene::holds_a_body(app);
    let door = scene::is_door(app);
    let in_ring = scene::ring_box(app, &label).is_some();
    let ring_ok = scene::placed(app).zip(got).is_some_and(|((m, p), g)| {
        let region = region::has(h);
        if want_ring {
            in_ring && region != door && within(g, scene_physical(&m, &p.entered))
        } else {
            !in_ring && !region
        }
    });
    let place = if in_ring { "ring" } else { "stage" };

    // From the keyboard: the scene has it, Enter on an orb opens a view that takes it, and the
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
    if user_app != 0 {
        let _ = on_main(app, move || focus::force_foreground(user_app));
        sleep(Duration::from_millis(300));
    }
    let wide = wide_body(app, first, want_ring);
    let shared = hub_or_body(app, first);
    // A click's view again, for the stages after this one; it must not take the keyboard.
    let reopened =
        scene::request_focus(app, Some(second), false).is_ok() && wait_fitted(app, &label);
    let kept = user_app == 0 || focus::foreground() == user_app;
    json!({
        "ok": asked.is_ok() && fitted && one && inside && clear_of_slots && above_scene
            && below_app && app_kept_keys && took_keys && gave_back && reopened && kept
            && ring_ok && wide["ok"] == true && shared["ok"] == true,
        "portals": [first, second],
        "asked": asked.err().unwrap_or_else(|| "yes".into()),
        "fitted": fitted,
        "focusWindows": open,
        "place": place,
        "ringHoldsABody": want_ring,
        "inRingWithRegion": ring_ok,
        "widestToStage": wide,
        "hubOrBody": shared,
        "insideItsRect": inside,
        "clearOfSlots": clear_of_slots,
        "aboveScene": above_scene,
        "belowTestApp": below_app,
        "keyboardClaimLeftAppFocus": app_kept_keys,
        "keyboardTookFocus": took_keys,
        "closeGaveFocusBack": gave_back,
        "clickOpenKeptAppFocus": reopened && kept,
    })
}

/// widestToStage (#436): a body measured wider than the ring's box, as the ring portal's live view
/// measures, goes to the outside stage: in the focus rect, its region cleared. A fit as wide as the
/// live view and its frame (720 px, apps/ui/src/widget/focus.ts) stands in for the page's measure.
fn wide_body(app: &AppHandle, portal: &str, want_ring: bool) -> Value {
    if !want_ring {
        return json!({ "ok": true, "skipped": "the ring's box holds no body: all go to the stage" });
    }
    let label = format!("{WIDGET_PREFIX}{portal}");
    let opened = scene::request_focus(app, Some(portal), false).is_ok() && wait_fitted(app, &label);
    let was_ring = scene::ring_box(app, &label).is_some();
    let refit = windows::refit(app, &label, 720.0, 480.0).is_ok();
    let t = Instant::now();
    while scene::ring_box(app, &label).is_some() && t.elapsed() < Duration::from_secs(5) {
        sleep(Duration::from_millis(50));
    }
    sleep(Duration::from_millis(500));
    let h = app.get_webview_window(&label).map_or(0, |w| hwnd(&w));
    let moved = scene::focus_plugin(app).as_deref() == Some(portal)
        && scene::ring_box(app, &label).is_none();
    let no_region = h != 0 && !region::has(h);
    let at_stage = scene::placed(app)
        .zip(rect_of(h))
        .is_some_and(|((m, p), g)| within(g, scene_physical(&m, &p.focus)));
    let _ = scene::request_focus(app, None, false);
    json!({
        "ok": opened && was_ring && refit && moved && no_region && at_stage,
        "openedInRing": opened && was_ring,
        "movedToStage": moved,
        "regionCleared": no_region,
        "inFocusRect": at_stage,
    })
}

/// hubOrBody (#436): the hub and a body never share the ring. Entering the hub closes an open
/// body, and opening a body leaves the hub. Ends with neither open.
fn hub_or_body(app: &AppHandle, portal: &str) -> Value {
    let label = format!("{WIDGET_PREFIX}{portal}");
    let body = scene::request_focus(app, Some(portal), false).is_ok() && wait_fitted(app, &label);
    let entered = scene::enter(app, Some("widgets"), false).is_ok();
    sleep(Duration::from_millis(500));
    let hub_closed_body = entered
        && scene::hub_open(app)
        && scene::focus_plugin(app).is_none()
        && widget_windows(app).is_empty();
    let reopened =
        scene::request_focus(app, Some(portal), false).is_ok() && wait_fitted(app, &label);
    let body_left_hub = reopened && !scene::hub_open(app) && app.get_webview_window(HUB).is_none();
    // #466: the collection closes the body, a body closes the collection, and an entry too.
    let collection_closed_body = scene::set_collection(app, true).is_ok()
        && scene::collection_open(app)
        && scene::focus_plugin(app).is_none()
        && widget_windows(app).is_empty();
    let body_closed_collection = scene::request_focus(app, Some(portal), false).is_ok()
        && wait_fitted(app, &label)
        && !scene::collection_open(app);
    let _ = scene::set_collection(app, true);
    let entry_closed_collection =
        scene::enter(app, Some("widgets"), false).is_ok() && !scene::collection_open(app);
    let collection_left_hub = scene::set_collection(app, true).is_ok()
        && scene::collection_open(app)
        && !scene::hub_open(app)
        && app.get_webview_window(HUB).is_none();
    let _ = scene::set_collection(app, false);
    scene::leave(app);
    let _ = scene::request_focus(app, None, false);
    json!({
        "ok": body && hub_closed_body && body_left_hub && collection_closed_body
            && body_closed_collection && entry_closed_collection && collection_left_hub,
        "hubClosesTheBody": hub_closed_body,
        "bodyLeavesTheHub": body_left_hub,
        "collectionClosesTheBody": collection_closed_body,
        "bodyClosesTheCollection": body_closed_collection,
        "entryClosesTheCollection": entry_closed_collection,
        "collectionLeavesTheHub": collection_left_hub,
    })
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

/// portalPage (#468): a body in the ring pops out onto the hub screen through its own
/// widget_page (the frame's control), and back (to_place): on the screen the same window, its
/// page not loaded again (so the body keeps its state), is at the screen's rect with no region,
/// the only focus window, with the ring at idle; back in the ring it has the ring's region inside the entered
/// ring (or the stage's rect when the ring holds no body). Then the hub and a page never share
/// the screen: entering closes the page, and a page opened straight on the screen leaves the hub.
/// Ends with nothing open.
fn portal_page_check(app: &AppHandle, portal: &str) -> Value {
    use scene::FocusPlace::{Ring, Screen, Stage};
    let label = format!("{WIDGET_PREFIX}{portal}");
    let _ = scene::request_focus(app, None, false);
    let opened = scene::request_focus(app, Some(portal), false).is_ok() && wait_fitted(app, &label);
    let home = scene::place_of(app, &label);
    let before = app.get_webview_window(&label).map_or(0, |w| hwnd(&w));
    // Out through the page's own command, as the frame's control calls it (its capability and
    // widget_page's guard included); a page load meanwhile would be served again.
    ui::forget(&label);
    if let Some(w) = app.get_webview_window(&label) {
        let _ = w.eval("window.__TAURI_INTERNALS__.invoke('widget_page', { on: true })");
    }
    let on_screen = wait_place(app, &label, Screen);
    let h = app.get_webview_window(&label).map_or(0, |w| hwnd(&w));
    let same_window = h != 0 && h == before && ui::served(&label).is_none();
    let one = widget_windows(app).len() == 1;
    let at_screen = scene::placed(app)
        .zip(rect_of(h))
        .is_some_and(|((m, p), g)| near(g, scene_physical(&m, &p.screen)));
    let no_region = h != 0 && !region::has(h);
    let idle = ring_idle(app);
    scene::to_place(app, &label, false);
    let back = home.unwrap_or(Stage);
    let returned = wait_place(app, &label, back);
    let h2 = app.get_webview_window(&label).map_or(0, |w| hwnd(&w));
    let back_ok = h2 == before
        && scene::placed(app)
            .zip(rect_of(h2))
            .is_some_and(|((m, p), g)| {
                if back == Ring {
                    // The ring's region in the ring; none in the door (#594).
                    region::has(h2) != scene::is_door(app)
                        && within(g, scene_physical(&m, &p.entered))
                } else {
                    !region::has(h2) && within(g, scene_physical(&m, &p.focus))
                }
            });
    // One thing on the screen (ADR-0031, decision 5).
    scene::to_place(app, &label, true);
    let _ = wait_place(app, &label, Screen);
    let entered = scene::enter(app, Some("widgets"), false).is_ok();
    sleep(Duration::from_millis(500));
    let hub_closed_page = entered
        && scene::hub_open(app)
        && scene::focus_plugin(app).is_none()
        && widget_windows(app).is_empty();
    let straight = scene::open_focus(app, Some(portal), false, true, None).is_ok()
        && wait_fitted(app, &label)
        && scene::place_of(app, &label) == Some(Screen);
    let page_left_hub = straight && !scene::hub_open(app) && app.get_webview_window(HUB).is_none();
    let straight_at_screen = scene::placed(app)
        .zip(rect_of(
            app.get_webview_window(&label).map_or(0, |w| hwnd(&w)),
        ))
        .is_some_and(|((m, p), g)| near(g, scene_physical(&m, &p.screen)));
    let _ = scene::request_focus(app, None, false);
    json!({
        "ok": opened && on_screen && same_window && one && at_screen && no_region && idle
            && returned && back_ok && hub_closed_page && page_left_hub && straight_at_screen,
        "openedIn": home.map(scene::FocusPlace::word),
        "onScreen": on_screen,
        "sameWindow": same_window,
        "oneFocusWindow": one,
        "atScreenRect": at_screen,
        "noRegion": no_region,
        "ringIdle": idle,
        "backInPlace": returned && back_ok,
        "hubClosesThePage": hub_closed_page,
        "pageLeavesTheHub": page_left_hub,
        "openedStraightOnScreen": straight_at_screen,
    })
}

/// slotOpen (#472): with the first slot showing `portal` (a stand-in, nothing saved), the portal's
/// body opens under it: the only focus window, from the slot's body rect's top-left and within it,
/// rectangular with no region, over no slot's frame; a slot that does not show the portal refuses;
/// closing leaves no focus window. Ends with nothing open and the slots as the settings say.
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
    let under = scene::place_of(app, &label) == Some(scene::FocusPlace::Slot(0));
    let one = widget_windows(app).len() == 1;
    let h = app.get_webview_window(&label).map_or(0, |w| hwnd(&w));
    let (at_rect, clear) =
        scene::placed(app)
            .zip(rect_of(h))
            .map_or((false, false), |((m, p), g)| {
                // Capped by the slot's body rect, and placed by its own width from the slot's
                // left edge (#585).
                let cap = scene_physical(&m, &p.slot_bodies[0]);
                let width = f64::from(g.width) / m.scale;
                let want = scene_physical(
                    &m,
                    &geo::slot_body_at(&geo::scene_work(&m), &p.slots[0], width),
                );
                let at = (g.x - want.x).abs() <= 1 && (g.y - want.y).abs() <= 1 && within(g, cap);
                let clear = p.slots.iter().all(|s| {
                    let f = scene_physical(&m, &s.grown(SLOT_FRAME));
                    g.x >= f.x + f.width
                        || f.x >= g.x + g.width
                        || g.y >= f.y + f.height
                        || f.y >= g.y + g.height
                });
                (at, clear)
            });
    let no_region = h != 0 && !region::has(h);
    let _ = scene::request_focus(app, None, false);
    sleep(Duration::from_millis(300));
    let closed = scene::focus_plugin(app).is_none() && widget_windows(app).is_empty();
    scene::show_in_slots(app, None);
    json!({
        "ok": refused && opened && under && one && at_rect && clear && no_region && closed,
        "othersRefused": refused,
        "opened": opened,
        "underItsSlot": under,
        "oneFocusWindow": one,
        "atSlotBodyRect": at_rect,
        "overNoSlot": clear,
        "noRegion": no_region,
        "closed": closed,
    })
}

/// The console (#695), placed by the self-test's stand-in style whatever the home's setting:
/// its rectangles inside the work area, the region the strip alone while closed and the body too
/// while open, a body opening the console and taking the pane's rect with `place=pane` in its
/// address, closing the console closing that body, and the command bar refused while the owner's
/// app has the foreground. The home's own style comes back after.
fn console_check(app: &AppHandle, portal: &str) -> Value {
    let label = format!("{WIDGET_PREFIX}{portal}");
    let _ = scene::request_focus(app, None, false);
    scene::use_style(app, Some(geo::GateStyle::Console));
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
    let body_closed = scene::focus_plugin(app).is_none() && widget_windows(app).is_empty();
    let reopened =
        scene::set_console(app, true).is_ok() && scene::console(app).is_some_and(|c| c.open);
    let shut_again =
        scene::set_console(app, false).is_ok() && scene::console(app).is_some_and(|c| !c.open);

    // The command bar: refused while the owner's app, not the scene, has the foreground.
    let bar_refused = focus::foreground() != scene_h
        && scene::show_bar(app).is_err()
        && app.get_webview_window(crate::bar::BAR).is_none();

    let _ = scene::request_focus(app, None, false);
    scene::use_style(app, None);
    sleep(Duration::from_millis(300));
    let restored = scene::console(app).is_none();
    json!({
        "ok": closed_ok && inside && rects["ok"] == true && opened && in_pane && address
            && open_ok && at_pane && no_region && closes && body_closed && reopened
            && shut_again && bar_refused && restored,
        "closedRegionIsTheStrip": closed_ok,
        "insideWorkArea": inside,
        "rects": rects,
        "bodyOpened": opened,
        "inPane": in_pane,
        "addressSaysPane": address,
        "openRegionHasTheBody": open_ok,
        "atPaneRect": at_pane,
        "bodyHasNoRegion": no_region,
        "closingClosesTheBody": closes && body_closed,
        "opensAndClosesAgain": reopened && shut_again,
        "barRefusedWithoutAClick": bar_refused,
        "styleRestored": restored,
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

/// Bodies kept open (#700), in the console placed by the self-test's stand-in style: a portal kept
/// through core's route opens one window, owned by the scene, with `place=kept` in its address, at
/// most 656 by 632, inside the work area and clear of the console's panel and tiles, with no
/// region; it has no lock and no drag; its row asks for nothing (no focus view, no second window);
/// the scene opened again brings it back kept, with a fresh window; let go, it closes; and in
/// another style none is open. The throwaway home's list is left empty.
fn kept_check(app: &AppHandle, portal: &str) -> Value {
    let label = format!("{WIDGET_PREFIX}{portal}");
    let _ = scene::request_focus(app, None, false);
    scene::use_style(app, Some(geo::GateStyle::Console));
    sleep(Duration::from_millis(300));
    let save = |kept: bool| {
        let saved = windows::core(app).is_some_and(|c| c.save_kept(portal, kept).is_ok());
        scene::read_settings(app);
        scene::apply(app);
        saved
    };
    let opened = save(true) && wait_kept(app, portal, true);
    // A body asking for more than the pane gets 656 by 632 at most.
    let _ = windows::refit(app, &label, 2000.0, 2000.0);
    sleep(Duration::from_millis(500));
    let w = app.get_webview_window(&label);
    let h = w.as_ref().map_or(0, hwnd);
    let address = w
        .as_ref()
        .and_then(|w| w.url().ok())
        .is_some_and(|u| u.as_str().ends_with("place=kept"));
    let placed = scene::placed(app);
    let (inside, clear, capped) = match (rect_of(h), placed.as_ref()) {
        (Some(g), Some((m, plan))) => {
            let work = m.work;
            // The console's zone: its open panel with its tiles, open or closed.
            let console = [scene_physical(m, &plan.zone)];
            let overlaps = |a: &Rect, b: &Rect| {
                a.x < b.x + b.width
                    && b.x < a.x + a.width
                    && a.y < b.y + b.height
                    && b.y < a.y + a.height
            };
            (
                within(g, work),
                !console.iter().any(|r| overlaps(&g, r)),
                f64::from(g.width) <= 656.0 * m.scale + 1.0
                    && f64::from(g.height) <= 632.0 * m.scale + 1.0,
            )
        }
        _ => (false, false, false),
    };
    let no_region = h != 0 && !region::has(h);
    let (no_lock, no_drag) = w.as_ref().map_or((false, false), |w| {
        (
            windows::widget_lock(app.clone(), w.clone(), false).is_err(),
            windows::widget_drag(app.clone(), w.clone()).is_err(),
        )
    });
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

    // Another style: no kept window, the list still saved; back in the console, it opens again.
    scene::use_style(app, Some(geo::GateStyle::Classic));
    let away = wait_kept(app, portal, false);
    scene::use_style(app, Some(geo::GateStyle::Console));
    let again = wait_kept(app, portal, true);

    // Let go: it closes.
    let let_go = save(false) && wait_kept(app, portal, false);
    scene::use_style(app, None);
    sleep(Duration::from_millis(300));
    json!({
        "ok": opened && address && inside && clear && capped && no_region && no_lock && no_drag
            && row_quiet && back && away && again && let_go,
        "opened": opened,
        "addressSaysKept": address,
        "insideWorkArea": inside,
        "clearOfTheConsole": clear,
        "atMost656By632": capped,
        "noRegion": no_region,
        "noLockNoDrag": no_lock && no_drag,
        "rowAsksForNothing": row_quiet,
        "backAfterReopen": back,
        "noneInAnotherStyle": away,
        "backInTheConsole": again,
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
/// the owner's app, without taking the focus, its page served by core; slot_expand's path opens
/// the portal's body under that slot; a hide and show keeps the window; clearing the slot closes
/// it and its token is revoked. Ends with every slot empty and nothing open.
fn slot_card_check(app: &AppHandle, widgets: &[String], user_app: Hwnd) -> Value {
    const PORTAL: &str = "example";
    let Some((_, plan)) = scene::placed(app) else {
        return json!({ "ok": false, "error": "the scene is not placed" });
    };
    if plan.slots.is_empty() || !widgets.iter().any(|w| w == PORTAL) {
        return json!({ "ok": true, "skipped": "no slot, or no example portal" });
    }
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
    let kept_focus = user_app == 0 || focus::foreground() == user_app;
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
    // slot_expand's path, from the slot window's label: the slot's own portal's body under it.
    let expanded = scene::expand_from(app, &label).is_ok()
        && wait_fitted(app, &format!("{WIDGET_PREFIX}{PORTAL}"))
        && scene::place_of(app, &format!("{WIDGET_PREFIX}{PORTAL}"))
            == Some(scene::FocusPlace::Slot(0));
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
            && kept_focus && no_region && hidden && kept && expanded && gone && revoked,
        "startedEmpty": empty,
        "chosen": chosen,
        "shown": shown,
        "oneSlotWindow": one,
        "servedFromCore": served,
        "atSlotRect": at_rect,
        "aboveScene": above_scene,
        "belowTestApp": below_app,
        "userAppKeptFocus": kept_focus,
        "noRegion": no_region,
        "hiddenWithTheScene": hidden,
        "keptAfterHideShow": kept,
        "expandOpensBelow": expanded,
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
    json!({
        "ok": opened.is_ok() && fitted && owned && above && at_rect && same && refused,
        "portal": portal,
        "opened": opened.err().unwrap_or_else(|| "yes".into()),
        "fitted": fitted,
        "ownedByScene": owned,
        "aboveScene": above,
        "atFocusRect": at_rect,
        "sameAgainChangesNothing": same,
        "unknownRefused": refused,
    })
}

/// The scene's rects in physical pixels: each inside its monitor's work area, no two overlapping
/// (a 1 px overlap allowed for rounding), and the scene window over that work area.
fn scene_rects_check(app: &AppHandle) -> Value {
    let Some((m, plan)) = scene::placed(app) else {
        return json!({ "ok": false, "error": "the scene is not placed" });
    };
    // The door's zone is the box round the door and its shelf, which runs past the door's right
    // jamb under the hub screen: the door and the shelf are checked each on its own (#594).
    // The console's zone holds its tiles (#695): the panel is checked on its own, the tiles as
    // the slots below.
    let mut rects = match (scene::door(app), scene::console(app)) {
        (Some(d), _) => vec![
            ("door".to_string(), scene_physical(&m, &plan.gate)),
            ("shelf".to_string(), scene_physical(&m, &d.parts.shelf)),
        ],
        (None, Some(c)) => vec![("console".to_string(), scene_physical(&m, &c.panel))],
        (None, None) => vec![("zone".to_string(), scene_physical(&m, &plan.zone))],
    };
    rects.push(("focus".into(), scene_physical(&m, &plan.focus)));
    for (i, r) in plan.slots.iter().enumerate() {
        rects.push((format!("slot {i}"), scene_physical(&m, r)));
    }
    let a = m.work;
    let mut outside: Vec<&str> = rects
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
    // The orbs' labels (#465) sit in the zone, beside their orbs: inside the work area, and clear
    // of the focus rect, the slots with their frames, the orbs and each other.
    let mut others = vec![("focus".to_string(), scene_physical(&m, &plan.focus))];
    for (i, r) in plan.slots.iter().enumerate() {
        others.push((
            format!("slot {i}"),
            scene_physical(&m, &r.grown(SLOT_FRAME)),
        ));
    }
    for (i, r) in plan.orbs.iter().enumerate() {
        others.push((format!("orb {i}"), scene_physical(&m, r)));
    }
    let labels: Vec<Rect> = plan.labels.iter().map(|l| scene_physical(&m, l)).collect();
    for (i, (l, p)) in plan.labels.iter().zip(&labels).enumerate() {
        // scene_physical clamps to the work area: a label cut short by it left the area.
        let whole = |px: i32, logical: f64| (f64::from(px) - logical * m.scale).abs() <= 1.0;
        if !whole(p.width, l.width) || !whole(p.height, l.height) {
            outside.push("a label");
        }
        for (other, r) in &others {
            if meet(p, r) {
                overlapping.push(format!("label {i} and {other}"));
            }
        }
        for (j, q) in labels.iter().enumerate().skip(i + 1) {
            if meet(p, q) {
                overlapping.push(format!("label {i} and label {j}"));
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
        "gate": plan.gate.width,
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
    let shown = wait_served(SCENE, Served::Fallback);
    sleep(Duration::from_millis(500));
    let h = scene_hwnd(app);
    let visible = probe::is_visible(h);
    let no_region = !region::has(h);
    let at_gate = scene::placed(app)
        .zip(rect_of(h))
        .is_some_and(|((m, plan), w)| near(w, scene_physical(&m, &plan.gate)));
    // The gate opens no hub without core: the fallback page is what it shows.
    let no_hub_while_held =
        scene::enter(app, Some("widgets"), false).is_err() && app.get_webview_window(HUB).is_none();
    let _ = std::fs::remove_file(&hold);
    let back = wait_for_scene(app, generation, Duration::from_secs(30));
    let page_back = back.is_some() && ui::served(SCENE) == Some(Served::Core);
    // Core is back: the hub follows, with core's page.
    ui::forget(HUB);
    let hub_follows = page_back
        && scene::enter(app, Some("widgets"), false).is_ok()
        && wait_served(HUB, Served::Core);
    scene::leave(app);
    json!({
        "ok": stopped && shown && visible && no_region && at_gate && page_back
            && no_hub_while_held && hub_follows,
        "noHubWhileHeld": no_hub_while_held,
        "hubFollowsCore": hub_follows,
        "coreStopped": stopped,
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

/// Whether the scene window's ring is at idle: a point just inside the entered ring's top, above
/// the idle gate, is not in the window's region, which it has. True when the cap leaves no such
/// point (a cap of 1).
fn ring_idle(app: &AppHandle) -> bool {
    let Some((m, plan)) = scene::placed(app) else {
        return false;
    };
    if !region::has(scene_hwnd(app)) {
        return false;
    }
    let (entered, gate) = (
        scene_physical(&m, &plan.entered),
        scene_physical(&m, &plan.gate),
    );
    if entered.height - gate.height < 6 {
        return true;
    }
    let (x, y) = (
        entered.x + entered.width / 2 - m.work.x,
        entered.y + 3 - m.work.y,
    );
    !region::contains(scene_hwnd(app), x, y)
}

/// hubScreen (ADR-0031): the gate opens the scene's hub at the hub screen's rect (within a pixel),
/// rectangular with no region, above the scene window and below the owner's app, which keeps the
/// focus, over no slot, with the ring at idle; leaving closes it and the ring stays at idle; the
/// tray's "Open hub" opens the plain hub window, never the scene's.
fn hub_screen_check(app: &AppHandle, user_app: Hwnd) -> Value {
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
    let app_kept_keys = user_app == 0 || focus::foreground() == user_app;
    let clear_of_slots = hub_rect.is_some_and(|g| {
        plan.slots.iter().all(|s| {
            let s = scene_physical(&m, s);
            let w = (s.x + s.width).min(g.x + g.width) - s.x.max(g.x);
            let h = (s.y + s.height).min(g.y + g.height) - s.y.max(g.y);
            w <= 1 || h <= 1
        })
    });
    let idle_while_open = ring_idle(app);
    scene::leave(app);
    let closed = app.get_webview_window(HUB).is_none() && !scene::hub_open(app);
    let idle_after = ring_idle(app);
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
        "ok": shown && at_screen && no_region && above_scene && below_app && app_kept_keys
            && clear_of_slots && idle_while_open && closed && idle_after && plain,
        "hubShown": shown,
        "atScreenRect": at_screen,
        "screen": [screen.x, screen.y, screen.width, screen.height],
        "hub": hub_rect.map(|r| [r.x, r.y, r.width, r.height]),
        "noRegion": no_region,
        "aboveScene": above_scene,
        "belowTestApp": below_app,
        "userAppKeptFocus": app_kept_keys,
        "clearOfSlots": clear_of_slots,
        "ringIdleWhileOpen": idle_while_open,
        "closedOnLeave": closed,
        "ringIdleAfter": idle_after,
        "trayOpensPlainHub": plain,
    })
}

/// hubLeaves (#479): the hub has the activation (the owner clicked into it), then the scene window
/// is activated, as a click on the gate, an orb or a slot does: the hub window is gone within a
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
        "ok": entered && hub_had_it && activated && left && token_gone,
        "entered": entered,
        "hubHadTheActivation": hub_had_it,
        "sceneActivated": activated,
        "hubLeftWithinASecond": left,
        "msToLeave": left_ms,
        "hubTokenRevoked": token_gone,
    })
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

fn snapshot(stage: &str, app: &AppHandle) -> Value {
    let own_exe = std::env::current_exe()
        .ok()
        .and_then(|p| p.file_name().map(|n| n.to_string_lossy().to_lowercase()))
        .unwrap_or_default();
    let ws = widget_windows(app);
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
                "dpi": probe::dpi(h),
                "scale": w.scale_factor().ok(),
                "innerSize": w.inner_size().ok().map(|s| [s.width, s.height]),
            })
        })
        .collect();
    json!({
        "stage": stage,
        "allToolWindows": windows.iter().all(|w| w["toolWindow"] == true && w["appWindow"] == false),
        "noneInAltTab": windows.iter().all(|w| w["inAltTab"] == false),
        "allAtBottom": windows.iter().all(|w| w["appWindowsBelow"].as_array().is_some_and(Vec::is_empty)),
        "foregroundWidget": windows.iter().find(|w| w["foreground"] == true).map(|w| w["label"].clone()),
        "windows": windows,
    })
}
