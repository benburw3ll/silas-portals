// The global hotkey that shows or hides every widget: Win+Shift+W.
use tauri::plugin::TauriPlugin;
use tauri::{AppHandle, Wry};
use tauri_plugin_global_shortcut::{
    Builder, Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState,
};

use crate::log::warn;
use crate::windows;

/// Shown next to the tray's "Show/hide widgets".
pub const TOGGLE_KEYS: &str = "Win+Shift+W";

/// SUPER is the Windows key (MOD_WIN to RegisterHotKey).
fn toggle() -> Shortcut {
    Shortcut::new(Some(Modifiers::SUPER | Modifiers::SHIFT), Code::KeyW)
}

pub fn plugin() -> TauriPlugin<Wry> {
    Builder::new()
        .with_handler(|app, shortcut, event| {
            if event.state() == ShortcutState::Pressed && *shortcut == toggle() {
                windows::toggle_widgets(app);
            }
        })
        .build()
}

/// Another app (or another Silas Portals, on a dev home) may hold the keys; the tray still works.
pub fn register(app: &AppHandle) {
    if let Err(e) = app.global_shortcut().register(toggle()) {
        warn!(
            "the hotkey {TOGGLE_KEYS} is taken ({e}); the tray menu still shows and hides widgets"
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_tray_shows_the_keys_that_are_registered() {
        let shown = TOGGLE_KEYS.replace("Win+", "Super+");
        assert_eq!(shown.parse::<Shortcut>().unwrap(), toggle());
    }
}
