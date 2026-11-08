// The tray icon. Left-click opens the hub; the menu shows core's state and holds the switches.
use std::thread;

use tauri::image::Image;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{App, AppHandle, Manager, Wry};
use tauri_plugin_autostart::ManagerExt;

use crate::config::Config;
use crate::log::{info, warn};
use crate::{core_proc, shortcuts, win, windows};

pub struct Tray {
    status: MenuItem<Wry>,
    mode: MenuItem<Wry>,
    arrange: CheckMenuItem<Wry>,
    tidy: MenuItem<Wry>,
}

pub fn create(app: &App) -> tauri::Result<()> {
    let default_home = app.state::<Config>().default_home;
    let status = MenuItem::with_id(app, "status", "Core: starting", false, None::<&str>)?;
    // The layout mode (ADR-0030): the widgets, or the desktop scene; set once core is up.
    let mode = MenuItem::with_id(app, "mode", "Mode: widgets", false, None::<&str>)?;
    let hub = MenuItem::with_id(app, "hub", "Open hub", true, None::<&str>)?;
    // The keys go in the label's accelerator column (after the tab): a Windows menu accelerator
    // can't hold the Windows key, and the hotkey is global anyway (shortcuts.rs).
    let toggle = MenuItem::with_id(
        app,
        "toggle",
        format!("Show/hide widgets\t{}", shortcuts::TOGGLE_KEYS),
        true,
        None::<&str>,
    )?;
    // Edit mode: every widget can be dragged, locked or not (windows.rs).
    let arrange =
        CheckMenuItem::with_id(app, "arrange", "Arrange widgets", true, false, None::<&str>)?;
    // One column down the dock edge, every place saved, locks kept (windows.rs, #294).
    let tidy = MenuItem::with_id(app, "tidy", "Tidy widgets", true, None::<&str>)?;
    // Autostart registers this exe without the environment, so it would start on the real data
    // home: only offered when this shell runs on the real home.
    let autostart = CheckMenuItem::with_id(
        app,
        "autostart",
        "Start with Windows",
        default_home,
        default_home && app.autolaunch().is_enabled().unwrap_or(false),
        None::<&str>,
    )?;
    // Core stops cleanly and starts again at once; the windows stay and reconnect (core_proc.rs).
    let restart = MenuItem::with_id(app, "restart-core", "Restart core", true, None::<&str>)?;
    let exit = MenuItem::with_id(app, "quit", "Quit Silas Portals", true, None::<&str>)?;
    let menu = Menu::with_items(
        app,
        &[
            &status,
            &mode,
            &PredefinedMenuItem::separator(app)?,
            &hub,
            &toggle,
            &arrange,
            &tidy,
            &autostart,
            &PredefinedMenuItem::separator(app)?,
            &restart,
            &exit,
        ],
    )?;
    let kept = Tray {
        status,
        mode,
        arrange: arrange.clone(),
        tidy: tidy.clone(),
    };
    let mut tray = TrayIconBuilder::with_id("main")
        .tooltip("Silas Portals")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(move |app, e| match e.id.as_ref() {
            "hub" => windows::open_hub(app),
            "toggle" => windows::toggle_widgets(app),
            // The click has already toggled the check mark.
            "arrange" => windows::set_editing(app, arrange.is_checked().unwrap_or(false)),
            "tidy" => {
                // Off the main thread: it waits on core and moves windows.
                let app = app.clone();
                thread::spawn(move || {
                    if let Err(e) = windows::tidy(&app) {
                        warn!("could not tidy the widgets: {e}");
                    }
                });
            }
            "autostart" => set_autostart(app, &autostart),
            "restart-core" => core_proc::restart(app),
            "quit" => quit(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, e| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = e
            {
                windows::open_hub(tray.app_handle());
            }
        });
    // The icon file's own small picture for this scale (16, 24 and 32 px are each drawn for
    // their size). The default window icon is the 256 px one, which Windows shrinks badly here.
    let icon = Image::from_app_icon_resource(win::small_icon_size())
        .ok()
        .or_else(|| app.default_window_icon().cloned());
    if let Some(icon) = icon {
        tray = tray.icon(icon);
    }
    tray.build(app)?;
    app.manage(kept);
    Ok(())
}

/// The first line of the menu, such as "Core: running".
pub fn set_status(app: &AppHandle, text: &str) {
    if let Some(tray) = app.try_state::<Tray>() {
        let _ = tray.status.set_text(text);
    }
}

/// The mode line, and "Arrange widgets" and "Tidy widgets" greyed while the scene shows (they move
/// widget windows, which scene mode doesn't have). `note` replaces the line, such as the scene's
/// fall back (scene.rs).
pub fn set_mode(app: &AppHandle, scene: bool, note: Option<&str>) {
    let Some(tray) = app.try_state::<Tray>() else {
        return;
    };
    let line = note.unwrap_or(if scene {
        "Mode: scene"
    } else {
        "Mode: widgets"
    });
    let _ = tray.mode.set_text(line);
    let _ = tray.arrange.set_enabled(!scene);
    let _ = tray.tidy.set_enabled(!scene);
}

fn set_autostart(app: &AppHandle, item: &CheckMenuItem<Wry>) {
    // The click has already toggled the check mark.
    let want = item.is_checked().unwrap_or(false);
    let manager = app.autolaunch();
    let result = if want {
        manager.enable()
    } else {
        manager.disable()
    };
    match result {
        Ok(()) => info!("start with Windows: {}", if want { "on" } else { "off" }),
        Err(e) => {
            warn!(
                "could not turn start with Windows {}: {e}",
                if want { "on" } else { "off" }
            );
            let _ = item.set_checked(!want);
        }
    }
}

/// Stops core, then exits: the tray's Quit, and what a second launch with `--quit` asks for.
pub fn quit(app: &AppHandle) {
    let app = app.clone();
    // Off the main thread: stopping core waits for it to exit.
    thread::spawn(move || {
        info!("quitting");
        core_proc::stop(&app);
        app.exit(0);
    });
}
