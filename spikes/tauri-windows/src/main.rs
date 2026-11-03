// M2.0 spike (throwaway): N transparent widget windows showing the real built widget UI, kept out
// of Alt+Tab/Task View/taskbar and below other windows by a Win32 subclass (win.rs).
//
//   wb-spike [--windows N] [--route usage] [--no-subclass] [--selftest]
//
// Env: WB_SPIKE_CORE_URL and WB_SPIKE_TOKEN go into window.__WB__ through an init script, as the
// real shell will do; WB_SPIKE_REPORT is where --selftest writes its JSON report.
// Stdin lines "hide", "show" and "quit" drive it from a measuring script; the tray does the same.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod win;

use std::io::BufRead;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::thread::sleep;
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use tauri::menu::{Menu, MenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::webview::PageLoadEvent;
use tauri::{AppHandle, Manager, PhysicalPosition, RunEvent, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

struct Opts {
    windows: usize,
    route: String,
    subclass: bool,
    selftest: bool,
}

fn opts() -> Opts {
    let mut o = Opts { windows: 3, route: "usage".into(), subclass: true, selftest: false };
    let mut args = std::env::args().skip(1);
    while let Some(a) = args.next() {
        match a.as_str() {
            "--windows" => o.windows = args.next().and_then(|v| v.parse().ok()).unwrap_or(3),
            "--route" => o.route = args.next().unwrap_or(o.route),
            "--no-subclass" => o.subclass = false,
            "--selftest" => o.selftest = true,
            _ => eprintln!("unknown argument {a}"),
        }
    }
    o
}

fn hwnd(w: &WebviewWindow) -> win::Hwnd {
    w.hwnd().map(|h| h.0 as win::Hwnd).unwrap_or(0)
}

fn widgets(app: &AppHandle) -> Vec<WebviewWindow> {
    let mut ws: Vec<_> = app.webview_windows().into_values().collect();
    ws.sort_by_key(|w| w.label()[1..].parse::<usize>().unwrap_or(0));
    ws
}

fn set_visible(app: &AppHandle, visible: bool) {
    for w in widgets(app) {
        if visible {
            win::show_no_activate(hwnd(&w));
        } else {
            let _ = w.hide();
        }
    }
}

fn main() {
    let o = opts();
    let started = Instant::now();
    // The app the user is in, so the self-test can check widgets don't take its focus.
    let user_app = win::foreground();
    let boot = json!({
        "coreUrl": std::env::var("WB_SPIKE_CORE_URL").unwrap_or_default(),
        "token": std::env::var("WB_SPIKE_TOKEN").unwrap_or_default(),
        "apiVersion": 1,
    });
    let init = format!("window.__WB__ = Object.freeze({boot});");
    let loaded = Arc::new(AtomicUsize::new(0));

    let app = tauri::Builder::default()
        .setup({
            let loaded = loaded.clone();
            let route = o.route.clone();
            let (n, subclass, selftest) = (o.windows, o.subclass, o.selftest);
            move |app| {
                let monitors = app.available_monitors()?;
                for i in 0..n {
                    let loaded = loaded.clone();
                    let url = WebviewUrl::App(format!("widget.html#/{route}").into());
                    let w = WebviewWindowBuilder::new(app, format!("w{i}"), url)
                        .title(format!("Spike widget {i}"))
                        .inner_size(340.0, 230.0)
                        .decorations(false)
                        .transparent(true)
                        .shadow(false)
                        .resizable(false)
                        .skip_taskbar(true)
                        .always_on_bottom(true)
                        .focused(false)
                        .visible(false)
                        .initialization_script(init.clone())
                        .on_page_load(move |_w, p| {
                            if matches!(p.event(), PageLoadEvent::Finished) {
                                loaded.fetch_add(1, Ordering::SeqCst);
                            }
                        })
                        .build()?;
                    // Spread the windows over the monitors, so mixed DPI gets exercised.
                    if let Some(m) = monitors.get(i % monitors.len().max(1)) {
                        let slot = i / monitors.len().max(1);
                        let s = m.scale_factor();
                        let x = m.position().x + ((24.0 + (slot % 3) as f64 * 360.0) * s) as i32;
                        let y = m.position().y + ((24.0 + (slot / 3) as f64 * 250.0) * s) as i32;
                        w.set_position(PhysicalPosition::new(x, y))?;
                    }
                    if subclass && !win::pin_to_desktop(hwnd(&w)) {
                        eprintln!("could not subclass w{i}");
                    }
                    win::show_no_activate(hwnd(&w));
                }

                let toggle = MenuItem::with_id(app, "toggle", "Show/hide widgets", true, None::<&str>)?;
                let quit = MenuItem::with_id(app, "quit", "Quit spike", true, None::<&str>)?;
                let menu = Menu::with_items(app, &[&toggle, &quit])?;
                TrayIconBuilder::with_id("spike")
                    .icon(app.default_window_icon().cloned().expect("an app icon"))
                    .tooltip("WidgetButler spike")
                    .menu(&menu)
                    .on_menu_event(|app, e| match e.id.as_ref() {
                        "toggle" => {
                            let shown = widgets(app).first().is_some_and(|w| w.is_visible().unwrap_or(false));
                            set_visible(app, !shown);
                        }
                        "quit" => app.exit(0),
                        _ => {}
                    })
                    .build(app)?;

                let handle = app.handle().clone();
                std::thread::spawn(move || {
                    for line in std::io::stdin().lock().lines() {
                        let Ok(line) = line else { break };
                        match line.trim() {
                            "hide" => set_visible(&handle, false),
                            "show" => set_visible(&handle, true),
                            "quit" => handle.exit(0),
                            _ => {}
                        }
                    }
                });

                if selftest {
                    let handle = app.handle().clone();
                    let loaded = loaded.clone();
                    std::thread::spawn(move || selftest_run(handle, n, subclass, loaded, started, user_app));
                }
                Ok(())
            }
        })
        .build(tauri::generate_context!())
        .expect("the spike app builds");

    app.run(|_app, event| {
        // The tray keeps the app alive when no widget is showing; only "quit" ends it.
        if let RunEvent::ExitRequested { api, code: None, .. } = event {
            api.prevent_exit();
        }
    });
}

/// Windows that may sit below a widget: the desktop itself, the spike's own hidden helper window,
/// and v0.1's WPF widgets (which are pinned to the bottom too).
fn allowed_below(desc: &str) -> bool {
    desc == "explorer.exe:Progman"
        || desc == "explorer.exe:WorkerW"
        || desc.starts_with("wb-spike.exe:")
        || desc.starts_with("powershell.exe:HwndWrapper[")
}

fn snapshot(stage: &str, app: &AppHandle) -> Value {
    let ws = widgets(app);
    let handles: Vec<win::Hwnd> = ws.iter().map(hwnd).collect();
    let fg = win::foreground();
    let mut below: Vec<String> = Vec::new();
    let windows: Vec<Value> = ws
        .iter()
        .zip(&handles)
        .map(|(w, &h)| {
            let under = win::visible_below(h, &handles);
            let violations: Vec<&String> = under.iter().filter(|d| !allowed_below(d)).collect();
            for b in &under {
                if !below.contains(b) {
                    below.push(b.clone());
                }
            }
            let monitor = w.current_monitor().ok().flatten();
            json!({
                "label": w.label(),
                "foreground": fg == h,
                "appWindowsBelow": violations,
                "visible": win::is_visible(h),
                "toolWindow": win::is_tool_window(h),
                "appWindow": win::is_app_window(h),
                "inAltTab": win::in_alt_tab(h),
                "dpi": win::dpi(h),
                "scale": w.scale_factor().ok(),
                "monitor": monitor.as_ref().and_then(|m| m.name().cloned()),
                "innerSize": w.inner_size().ok().map(|s| [s.width, s.height]),
            })
        })
        .collect();
    json!({
        "stage": stage,
        "allToolWindows": windows.iter().all(|w| w["toolWindow"] == true && w["appWindow"] == false),
        "noneInAltTab": windows.iter().all(|w| w["inAltTab"] == false),
        "allAtBottom": windows.iter().all(|w| w["appWindowsBelow"].as_array().is_some_and(|a| a.is_empty())),
        "foregroundWidget": windows.iter().find(|w| w["foreground"] == true).map(|w| w["label"].clone()),
        "visibleWindowsBelowWidgets": below,
        "windows": windows,
    })
}

fn selftest_run(
    app: AppHandle,
    n: usize,
    subclass: bool,
    loaded: Arc<AtomicUsize>,
    started: Instant,
    user_app: win::Hwnd,
) {
    let deadline = Instant::now() + Duration::from_secs(60);
    while loaded.load(Ordering::SeqCst) < n && Instant::now() < deadline {
        sleep(Duration::from_millis(50));
    }
    let load_ms = started.elapsed().as_millis();
    sleep(Duration::from_secs(3));
    let mut snaps = vec![snapshot("after start", &app)];

    let mut show_ms = Vec::new();
    for _ in 0..5 {
        set_visible(&app, false);
        sleep(Duration::from_millis(400));
        let t = Instant::now();
        set_visible(&app, true);
        let handles: Vec<win::Hwnd> = widgets(&app).iter().map(hwnd).collect();
        while !handles.iter().all(|&h| win::is_visible(h)) && t.elapsed() < Duration::from_secs(5) {
            sleep(Duration::from_millis(2));
        }
        show_ms.push(t.elapsed().as_secs_f64() * 1000.0);
        sleep(Duration::from_millis(600));
    }
    snaps.push(snapshot("after 5 hide/show cycles", &app));

    let first = widgets(&app).into_iter().next();
    let own: Vec<win::Hwnd> = widgets(&app).iter().map(hwnd).collect();
    let previous = Some(user_app).filter(|f| *f != 0 && !own.contains(f));
    snaps[0]["userAppKeptFocus"] = json!(win::foreground() == user_app);
    if let Some(w) = &first {
        // Activation the way a click does it (the foreground lock refuses a plain set_focus
        // from a background process right after the user typed or clicked elsewhere).
        let h = hwnd(w);
        let (tx, rx) = std::sync::mpsc::channel();
        let _ = app.run_on_main_thread(move || {
            let _ = tx.send(win::force_foreground(h));
        });
        let activated = rx.recv_timeout(Duration::from_secs(5)).unwrap_or(false);
        sleep(Duration::from_millis(500));
        let mut s = snapshot("after activating w0", &app);
        s["activationSucceeded"] = json!(activated);
        snaps.push(s);
        win::raise_to_top(h);
        sleep(Duration::from_millis(500));
    }
    snaps.push(snapshot("after raising w0 to the top", &app));

    // The case that once got through: w0 raised while another app has the focus. This also
    // hands the focus back to whatever the user had before the test took it.
    if let (Some(w), Some(prev)) = (&first, previous) {
        let (tx, rx) = std::sync::mpsc::channel();
        let _ = app.run_on_main_thread(move || {
            let _ = tx.send(win::force_foreground(prev));
        });
        let returned = rx.recv_timeout(Duration::from_secs(5)).unwrap_or(false);
        sleep(Duration::from_millis(300));
        win::raise_to_top(hwnd(w));
        sleep(Duration::from_millis(500));
        let mut s = snapshot("after raising w0 while another app has the focus", &app);
        s["focusReturned"] = json!(returned);
        snaps.push(s);
    }

    if let Some(w) = &first {
        win::make_app_window(hwnd(w));
        sleep(Duration::from_millis(500));
    }
    snaps.push(snapshot("after setting WS_EX_APPWINDOW on w0", &app));

    let monitors: Vec<Value> = app
        .available_monitors()
        .unwrap_or_default()
        .iter()
        .map(|m| json!({ "name": m.name(), "scale": m.scale_factor(), "size": [m.size().width, m.size().height] }))
        .collect();
    let report = json!({
        "windows": n,
        "subclass": subclass,
        "pagesLoaded": loaded.load(Ordering::SeqCst),
        "msToAllPagesLoaded": load_ms,
        "msToShowAll": show_ms,
        "monitors": monitors,
        "snapshots": snaps,
    });
    let text = serde_json::to_string_pretty(&report).unwrap_or_default();
    match std::env::var("WB_SPIKE_REPORT") {
        Ok(path) => {
            let tmp = format!("{path}.tmp");
            if std::fs::write(&tmp, &text).is_ok() {
                let _ = std::fs::rename(&tmp, &path);
            }
        }
        Err(_) => println!("{text}"),
    }
}
