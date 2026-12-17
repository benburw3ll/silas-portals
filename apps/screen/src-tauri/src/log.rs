// The app's log, screen.log beside settings.json, moved to screen.1.log once it passes 1 MB, at
// start and while the app runs (it can run for weeks from the login item). It records what
// happened (statuses, HTTP codes, window labels), never a token.
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_BYTES: u64 = 1024 * 1024;
static FILE: Mutex<Option<PathBuf>> = Mutex::new(None);

pub fn init(dir: &Path) {
    let _ = fs::create_dir_all(dir);
    *FILE.lock().unwrap_or_else(|e| e.into_inner()) = Some(dir.join("screen.log"));
}

pub fn line(text: &str) {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let entry = format!("{secs} {text}\n");
    if cfg!(debug_assertions) {
        eprint!("{entry}");
    }
    let held = FILE.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(path) = held.as_ref() {
        append(path, &entry);
    }
}

/// Adds `entry` to the log at `path`, first moving a log past MAX_BYTES to screen.1.log (over
/// the one before). The file is opened for each line and never held, so the move can't fail on
/// a handle of this app's.
fn append(path: &Path, entry: &str) {
    if fs::metadata(path).is_ok_and(|m| m.len() > MAX_BYTES) {
        let _ = fs::rename(path, path.with_file_name("screen.1.log"));
    }
    if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(path) {
        let _ = f.write_all(entry.as_bytes());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_log_moves_to_screen_1_once_it_passes_1_mb_while_the_app_runs() {
        let dir = std::env::temp_dir().join(format!("silas-screen-log-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("screen.log");
        let entry = format!("{}\n", "x".repeat(1023));
        for _ in 0..1030 {
            append(&path, &entry);
        }
        let size = |name: &str| fs::metadata(dir.join(name)).map_or(0, |m| m.len());
        let (current, moved) = (size("screen.log"), size("screen.1.log"));
        let _ = fs::remove_dir_all(&dir);
        assert!(moved > MAX_BYTES, "the full log is screen.1.log: {moved}");
        assert!(current < MAX_BYTES, "screen.log starts again: {current}");
    }
}
