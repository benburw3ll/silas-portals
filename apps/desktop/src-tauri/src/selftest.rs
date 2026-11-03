// The window self-test (ADR-0010). `widgetbutler --selftest <report.json>` checks from Win32 that
// the widgets stay desktop widgets through what users and other apps do to windows, and that core
// comes back after a crash with every widget in its place; then it writes a JSON report and
// quits (exit code 1 if anything failed). It's the check for win/subclass.rs: run it after
// changing that or windows.rs, and after Windows updates (docs/testing/desktop-checklist.md).
// It saves a place for one widget, so run it on a dev or test data home.
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::thread::sleep;
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use tauri::AppHandle;

use crate::core_proc;
use crate::log::{error, info};
use crate::win::{Hwnd, focus, monitors, probe};
use crate::windows::{self, hwnd, on_main, widget_windows};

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
    let Some(_) = wait_for_widgets(app, 0, Duration::from_secs(60)) else {
        return json!({ "pass": false, "error": "the widgets never showed" });
    };
    let shown_ms = started.elapsed().as_millis();
    sleep(Duration::from_secs(2));
    let mut snaps = vec![snapshot("after start", app)];
    snaps[0]["userAppKeptFocus"] = json!(focus::foreground() == user_app);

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
        "pass": windows_ok && focus_ok && restart_ok && places_kept,
        "windowsOk": windows_ok,
        "userAppKeptFocus": focus_ok,
        "restartOk": restart_ok,
        "placesKept": places_kept,
        "msToWidgetsShown": shown_ms,
        "monitors": monitors,
        "snapshots": snaps,
    })
}

/// Where each widget window is, by label, in physical pixels.
fn places(app: &AppHandle) -> BTreeMap<String, (i32, i32)> {
    widget_windows(app)
        .iter()
        .map(|w| (w.label().to_string(), probe::position(hwnd(w))))
        .collect()
}

/// Windows that may sit below a widget: the desktop itself, the shell's own hidden windows, and
/// v0.1's WPF widgets (which are pinned to the bottom too).
fn allowed_below(desc: &str, own_exe: &str) -> bool {
    let desc = desc.to_lowercase();
    desc == "explorer.exe:progman"
        || desc == "explorer.exe:workerw"
        || desc.starts_with(&format!("{own_exe}:"))
        || desc.starts_with("powershell.exe:hwndwrapper[")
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
