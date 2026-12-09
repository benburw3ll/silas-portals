// The app's log, screen.log beside settings.json, moved to screen.1.log at start once it passes
// 1 MB. It records what happened (statuses, HTTP codes, window labels), never a token.
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_BYTES: u64 = 1024 * 1024;
static FILE: Mutex<Option<PathBuf>> = Mutex::new(None);

pub fn init(dir: &Path) {
    let _ = fs::create_dir_all(dir);
    let path = dir.join("screen.log");
    if fs::metadata(&path).is_ok_and(|m| m.len() > MAX_BYTES) {
        let _ = fs::rename(&path, dir.join("screen.1.log"));
    }
    *FILE.lock().unwrap_or_else(|e| e.into_inner()) = Some(path);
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
    if let Some(path) = held.as_ref()
        && let Ok(mut f) = OpenOptions::new().create(true).append(true).open(path)
    {
        let _ = f.write_all(entry.as_bytes());
    }
}
