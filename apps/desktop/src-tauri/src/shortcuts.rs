// The global hotkey that shows or hides every widget: Ctrl+Alt+Shift+W for now, because v0.1's
// tray holds Win+Shift+W until v0.1 retires (M8).
use tauri::plugin::TauriPlugin;
use tauri::{AppHandle, Wry};
use tauri_plugin_global_shortcut::{
    Builder, Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState,
};

use crate::log::warn;
use crate::windows;

/// Shown next to the tray's "Show/hide widgets".
pub const TOGGLE_KEYS: &str = "Ctrl+Alt+Shift+W";

fn toggle() -> Shortcut {
    Shortcut::new(
        Some(Modifiers::CONTROL | Modifiers::ALT | Modifiers::SHIFT),
        Code::KeyW,
    )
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

/// Another app (or another WidgetButler, on a dev home) may hold the keys; the tray still works.
pub fn register(app: &AppHandle) {
    if let Err(e) = app.global_shortcut().register(toggle()) {
        warn!(
            "the hotkey {TOGGLE_KEYS} is taken ({e}); the tray menu still shows and hides widgets"
        );
    }
}
