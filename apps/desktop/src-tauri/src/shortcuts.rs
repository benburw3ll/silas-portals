// The global hotkeys: Win+Shift+W shows or hides the desktop (the console, its tiles, the prompt,
// the open and kept bodies and the scene's hub, ADR-0039), the prompt's keys (#504, #974, core's
// `hotkeys.bar` setting, Super+Shift+Space unless the owner picks others) give the prompt at the
// console's foot the keyboard, showing the desktop first when it is hidden, and pressed again
// while the prompt has it give the keyboard back to the window that had it (bar.rs), and the
// finding box's (#505, Super+Shift+F unless changed) capture the shell's windows and open the
// box, or close it. A key another app holds is logged and reported to core, never fatal: the
// hub's Settings page says so, and the tray still shows and hides the desktop.
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};

use tauri::plugin::TauriPlugin;
use tauri::{AppHandle, WebviewWindow, Wry};
use tauri_plugin_global_shortcut::{
    Builder, Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState,
};

use crate::bar;
use crate::core_api::Core;
use crate::finding;
use crate::log::{info, warn};
use crate::windows;

/// Shown next to the tray's "Show/hide the desktop".
pub const TOGGLE_KEYS: &str = "Win+Shift+W";

/// Whether Win+Shift+W is registered: at start, or at a later sync_keys once the key was free.
static TOGGLE_OK: AtomicBool = AtomicBool::new(false);
/// The prompt's keys while they are registered. The hotkey handler reads it on the main thread,
/// so nothing holds it while waiting for that thread.
static BAR_KEYS: Mutex<Option<Shortcut>> = Mutex::new(None);
/// The finding box's keys while they are registered, read the same way.
static FINDING_KEYS: Mutex<Option<Shortcut>> = Mutex::new(None);
/// One change of the keys at a time (core_ready, hotkeys_changed).
static SYNCING: Mutex<()> = Mutex::new(());

/// SUPER is the Windows key (MOD_WIN to RegisterHotKey).
fn toggle() -> Shortcut {
    Shortcut::new(Some(Modifiers::SUPER | Modifiers::SHIFT), Code::KeyW)
}

fn held(slot: &Mutex<Option<Shortcut>>) -> Option<Shortcut> {
    *slot.lock().unwrap_or_else(|e| e.into_inner())
}

fn set_held(slot: &Mutex<Option<Shortcut>>, keys: Option<Shortcut>) {
    *slot.lock().unwrap_or_else(|e| e.into_inner()) = keys;
}

pub fn plugin() -> TauriPlugin<Wry> {
    Builder::new()
        .with_handler(|app, shortcut, event| {
            if event.state() != ShortcutState::Pressed {
                return;
            }
            if *shortcut == toggle() {
                windows::toggle_widgets(app);
            } else if held(&BAR_KEYS) == Some(*shortcut) {
                bar::hotkey(app);
            } else if held(&FINDING_KEYS) == Some(*shortcut) {
                finding::toggle(app);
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
                "the hotkey {TOGGLE_KEYS} is taken ({e}); the tray menu still shows and hides the desktop"
            );
            false
        }
    };
    TOGGLE_OK.store(ok, Ordering::SeqCst);
}

/// Registers the prompt's keys and the finding box's from core's setting in place of the ones
/// before, takes Win+Shift+W when another app held it at start and has let it go, and tells core
/// whether each hotkey is registered. At core_ready and when the hub saves new keys; never on the
/// main thread. `bar` is None from a core without the setting: no keys for the prompt then, and no
/// report; `finding` is None from a core before the finding box (#505): no box then.
pub fn sync_keys(app: &AppHandle, core: &Core, bar: Option<&str>, finding: Option<&str>) {
    let _one = SYNCING.lock().unwrap_or_else(|e| e.into_inner());
    if !TOGGLE_OK.load(Ordering::SeqCst) && app.global_shortcut().register(toggle()).is_ok() {
        TOGGLE_OK.store(true, Ordering::SeqCst);
        info!("the hotkey {TOGGLE_KEYS} is free now and shows and hides the desktop");
    }
    let Some(bar) = bar else {
        return;
    };
    // Every key that changes is let go before any is taken, so the two can swap keys in one save.
    release(app, &BAR_KEYS, bar.parse().ok());
    if let Some(keys) = finding {
        release(app, &FINDING_KEYS, keys.parse().ok());
    }
    let bar_ok = claim(app, &BAR_KEYS, bar, "the prompt's");
    let finding_ok = finding.map(|keys| claim(app, &FINDING_KEYS, keys, "the finding box's"));
    let state = |ok: bool| if ok { "ok" } else { "taken" };
    let toggle = state(TOGGLE_OK.load(Ordering::SeqCst));
    if let Err(e) = core.report_hotkeys(state(bar_ok), toggle, finding_ok.map(state)) {
        warn!("could not report the hotkeys to core: {e}");
    }
}

/// Lets go of the keys `slot` holds unless they are the ones wanted: the owner's keys are new
/// ones, and the old keys don't stay behind them.
fn release(app: &AppHandle, slot: &Mutex<Option<Shortcut>>, wanted: Option<Shortcut>) {
    if let Some(old) = held(slot)
        && Some(old) != wanted
    {
        set_held(slot, None);
        let _ = app.global_shortcut().unregister(old);
    }
}

/// Registers `keys` into `slot` unless it holds them already; whether they are registered.
fn claim(app: &AppHandle, slot: &Mutex<Option<Shortcut>>, keys: &str, whose: &str) -> bool {
    let s = match keys.parse::<Shortcut>() {
        Ok(s) => s,
        Err(e) => {
            warn!("{whose} hotkey {keys} can't be read ({e})");
            return false;
        }
    };
    if held(slot) == Some(s) {
        return true;
    }
    match app.global_shortcut().register(s) {
        Ok(()) => {
            set_held(slot, Some(s));
            info!("{whose} hotkey is {keys}");
            true
        }
        Err(e) => {
            warn!("{whose} hotkey {keys} is taken ({e})");
            false
        }
    }
}

/// The hub saved new keys for the prompt (#504) or the finding box (#505): the shell reads them
/// from core, never from the page, registers them and reports, before it answers.
#[tauri::command]
pub async fn hotkeys_changed(app: AppHandle, window: WebviewWindow) -> Result<(), String> {
    if window.label() != windows::HUB {
        return Err("only the hub can do that".into());
    }
    let core = windows::core(&app).ok_or("core is not running")?;
    tauri::async_runtime::spawn_blocking(move || {
        let layout = core.layout()?;
        let (bar, finding) = (layout.bar_keys, layout.finding_keys);
        sync_keys(&app, &core, bar.as_deref(), finding.as_deref());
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
            "Super+Shift+F",
        ] {
            assert!(keys.parse::<Shortcut>().is_ok(), "{keys}");
        }
    }
}
