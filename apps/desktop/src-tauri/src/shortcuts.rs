// The global hotkeys: Win+Shift+W shows or hides every widget, and the command bar's keys (#504,
// core's `hotkeys` setting, Super+Shift+Space unless the owner picks others) open or close the
// bar. A key another app holds is logged and reported to core, never fatal: the hub's Settings
// page says so, and the tray still shows and hides widgets.
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};

use tauri::plugin::TauriPlugin;
use tauri::{AppHandle, WebviewWindow, Wry};
use tauri_plugin_global_shortcut::{
    Builder, Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState,
};

use crate::bar;
use crate::core_api::Core;
use crate::log::{info, warn};
use crate::windows;

/// Shown next to the tray's "Show/hide widgets".
pub const TOGGLE_KEYS: &str = "Win+Shift+W";

/// Whether Win+Shift+W registered at start.
static TOGGLE_OK: AtomicBool = AtomicBool::new(false);
/// The bar's keys while they are registered. The hotkey handler reads it on the main thread, so
/// nothing holds it while waiting for that thread.
static BAR_KEYS: Mutex<Option<Shortcut>> = Mutex::new(None);
/// One change of the bar's keys at a time (core_ready, hotkeys_changed).
static SYNCING: Mutex<()> = Mutex::new(());

/// SUPER is the Windows key (MOD_WIN to RegisterHotKey).
fn toggle() -> Shortcut {
    Shortcut::new(Some(Modifiers::SUPER | Modifiers::SHIFT), Code::KeyW)
}

fn bar_keys() -> Option<Shortcut> {
    *BAR_KEYS.lock().unwrap_or_else(|e| e.into_inner())
}

fn set_bar_keys(keys: Option<Shortcut>) {
    *BAR_KEYS.lock().unwrap_or_else(|e| e.into_inner()) = keys;
}

pub fn plugin() -> TauriPlugin<Wry> {
    Builder::new()
        .with_handler(|app, shortcut, event| {
            if event.state() != ShortcutState::Pressed {
                return;
            }
            if *shortcut == toggle() {
                windows::toggle_widgets(app);
            } else if bar_keys() == Some(*shortcut) {
                bar::toggle(app);
            }
        })
        .build()
}

/// Another app (or another Silas Portals, on a dev home) may hold the keys; the tray still works.
pub fn register(app: &AppHandle) {
    let ok = match app.global_shortcut().register(toggle()) {
        Ok(()) => true,
        Err(e) => {
            warn!(
                "the hotkey {TOGGLE_KEYS} is taken ({e}); the tray menu still shows and hides widgets"
            );
            false
        }
    };
    TOGGLE_OK.store(ok, Ordering::SeqCst);
}

/// Registers the bar's keys from core's setting in place of the ones before, and tells core
/// whether each hotkey is registered. At core_ready and when the hub saves new keys; never on the
/// main thread. `keys` is None from a core without the setting: no bar then, and no report.
pub fn sync_bar(app: &AppHandle, core: &Core, keys: Option<&str>) {
    let _one = SYNCING.lock().unwrap_or_else(|e| e.into_inner());
    let Some(keys) = keys else {
        return;
    };
    let wanted = keys.parse::<Shortcut>();
    let held = bar_keys();
    let ok = match wanted {
        Ok(s) if held == Some(s) => true,
        Ok(s) => {
            if let Some(old) = held {
                set_bar_keys(None);
                let _ = app.global_shortcut().unregister(old);
            }
            match app.global_shortcut().register(s) {
                Ok(()) => {
                    set_bar_keys(Some(s));
                    info!("the command bar's hotkey is {keys}");
                    true
                }
                Err(e) => {
                    warn!("the command bar's hotkey {keys} is taken ({e})");
                    false
                }
            }
        }
        Err(e) => {
            // The owner's keys are new ones: the old keys don't stay behind them.
            if let Some(old) = held {
                set_bar_keys(None);
                let _ = app.global_shortcut().unregister(old);
            }
            warn!("the command bar's hotkey {keys} can't be read ({e})");
            false
        }
    };
    let state = |ok: bool| if ok { "ok" } else { "taken" };
    if let Err(e) = core.report_hotkeys(state(ok), state(TOGGLE_OK.load(Ordering::SeqCst))) {
        warn!("could not report the hotkeys to core: {e}");
    }
}

/// The hub saved new keys for the bar (#504): the shell reads them from core, never from the page,
/// registers them and reports, before it answers.
#[tauri::command]
pub async fn hotkeys_changed(app: AppHandle, window: WebviewWindow) -> Result<(), String> {
    if window.label() != windows::HUB {
        return Err("only the hub can do that".into());
    }
    let core = windows::core(&app).ok_or("core is not running")?;
    tauri::async_runtime::spawn_blocking(move || {
        let keys = core.layout()?.bar_keys;
        sync_bar(&app, &core, keys.as_deref());
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_tray_shows_the_keys_that_are_registered() {
        let shown = TOGGLE_KEYS.replace("Win+", "Super+");
        assert_eq!(shown.parse::<Shortcut>().unwrap(), toggle());
    }

    #[test]
    fn parses_the_bar_keys_core_accepts() {
        let default = "Super+Shift+Space".parse::<Shortcut>().unwrap();
        assert_eq!(
            default,
            Shortcut::new(Some(Modifiers::SUPER | Modifiers::SHIFT), Code::Space)
        );
        for keys in [
            "Ctrl+Alt+K",
            "super+shift+digit1",
            "Alt+F12",
            "Ctrl+Backquote",
        ] {
            assert!(keys.parse::<Shortcut>().is_ok(), "{keys}");
        }
    }
}
