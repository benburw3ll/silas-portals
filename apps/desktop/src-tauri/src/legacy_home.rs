// The product was called WidgetButler until ADR-0018 renamed it Silas Portals. On the real
// (default) home, the shell adopts the old install once:
// - before it opens its log, %LOCALAPPDATA%\WidgetButler becomes the new default home, with
//   everything in it: the database, logs, blobs, backups and the WebView2 profile. Core then
//   renames the database and copies the master key to its new Credential Manager entry
//   (apps/core/src/ops/legacy-home.ts);
// - the old "Start with Windows" entry becomes the new one.
// This file is the only Rust that may still say the old name (scripts/lib/old-name.ts).
use std::fs;
use std::path::Path;

use tauri::{App, Manager};
use tauri_plugin_autostart::ManagerExt;

use crate::config::Config;
use crate::log::{info, warn};
use crate::win::run_key;

const LEGACY_HOME_DIR: &str = "WidgetButler";
/// The old app's value in the Run list (its autostart app name).
const LEGACY_RUN_VALUE: &str = "WidgetButler";

/// Moves the old default home to the new one when only the old one exists; true if it moved.
/// A failure (the old app still running holds files open) is for an error box: nothing moved.
pub fn adopt_home(config: &Config) -> Result<bool, String> {
    match config.home.parent() {
        Some(parent) if config.default_home => {
            move_home(&parent.join(LEGACY_HOME_DIR), &config.home)
        }
        _ => Ok(false),
    }
}

fn move_home(old: &Path, new: &Path) -> Result<bool, String> {
    if new.exists() || !old.is_dir() {
        return Ok(false);
    }
    fs::rename(old, new).map(|()| true).map_err(|e| {
        format!(
            "Silas Portals can't move its data from {} to {}: {e}\n\nQuit WidgetButler first (its tray icon, then Quit), then start Silas Portals again.",
            old.display(),
            new.display()
        )
    })
}

/// If the old app started with Windows, the new one does instead. Before the tray reads it.
pub fn adopt_autostart(app: &App) {
    if !app.state::<Config>().default_home || !run_key::exists(LEGACY_RUN_VALUE) {
        return;
    }
    match app.autolaunch().enable() {
        Ok(()) => {
            run_key::remove(LEGACY_RUN_VALUE);
            info!("rename migration: start with Windows carried over");
        }
        Err(e) => warn!("rename migration: could not carry start with Windows over: {e}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_old_home_moves_once_and_never_over_a_new_one() {
        let base = std::env::temp_dir().join(format!("sp-legacy-home-{}", std::process::id()));
        let (old, new) = (base.join(LEGACY_HOME_DIR), base.join("SilasPortals"));
        fs::create_dir_all(old.join("logs")).unwrap();
        fs::write(old.join("logs").join("shell.log"), "x").unwrap();

        assert_eq!(move_home(&old, &new), Ok(true));
        assert!(!old.exists());
        assert!(new.join("logs").join("shell.log").is_file());
        // Done: nothing left to move, and an old folder that turns up later stays put.
        assert_eq!(move_home(&old, &new), Ok(false));
        fs::create_dir_all(&old).unwrap();
        assert_eq!(move_home(&old, &new), Ok(false));
        assert!(old.exists());

        fs::remove_dir_all(&base).unwrap();
    }
}
