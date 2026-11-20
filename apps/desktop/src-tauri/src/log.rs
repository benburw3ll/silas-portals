// The shell's log, next to core's: <home>\logs\shell.log, rotated to shell.1.log once it passes
// 1 MB, at start and while the shell runs (it runs for weeks on an always-on PC). Like core's
// logs, it records what happened (labels, ports, exit codes, timings), never a token or anything
// a widget shows. Debug builds also print it to stderr.
use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_BYTES: u64 = 1024 * 1024;
static FILE: Mutex<Option<Sink>> = Mutex::new(None);

/// The open log file, its folder, how much it holds, and the size that moves it on.
struct Sink {
    dir: PathBuf,
    file: Option<File>,
    len: u64,
    limit: u64,
}

impl Sink {
    /// Opens shell.log in `dir`, moving it to shell.1.log first when it is past MAX_BYTES.
    fn open(dir: &Path) -> Sink {
        let _ = fs::create_dir_all(dir);
        let mut sink = Sink {
            dir: dir.to_path_buf(),
            file: None,
            len: 0,
            limit: MAX_BYTES,
        };
        sink.reopen();
        sink
    }

    fn reopen(&mut self) {
        let path = self.dir.join("shell.log");
        // Closed first: Windows renames no file this process holds open.
        self.file = None;
        if fs::metadata(&path).is_ok_and(|m| m.len() > MAX_BYTES) {
            let _ = fs::rename(&path, self.dir.join("shell.1.log"));
        }
        self.file = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&path)
            .ok();
        self.len = fs::metadata(&path).map_or(0, |m| m.len());
        // A rename that failed (shell.1.log held open elsewhere) is tried again a megabyte on,
        // never at every line.
        self.limit = if self.len > MAX_BYTES {
            self.len + MAX_BYTES
        } else {
            MAX_BYTES
        };
    }

    fn write(&mut self, line: &str) {
        if let Some(file) = self.file.as_mut() {
            let _ = file.write_all(line.as_bytes());
        }
        // Counted even with no file, so a log that failed to reopen is tried again a
        // megabyte later rather than never.
        self.len += line.len() as u64;
        if self.len > self.limit {
            self.reopen();
        }
    }
}

pub fn init(dir: &Path) {
    *FILE.lock().unwrap_or_else(|e| e.into_inner()) = Some(Sink::open(dir));
}

pub fn write(level: &str, message: &str) {
    let line = format!("{} {level:<5} {message}\n", timestamp(SystemTime::now()));
    if cfg!(debug_assertions) {
        eprint!("{line}");
    }
    if let Some(sink) = FILE.lock().unwrap_or_else(|e| e.into_inner()).as_mut() {
        sink.write(&line);
    }
}

// Used as info!, warn! and error! (`use crate::log::{error, info, warn}`). Defined under other
// names because a macro_rules named warn clashes with the built-in #[warn] where it's defined.
macro_rules! log_info {
    ($($arg:tt)*) => { $crate::log::write("info", &format!($($arg)*)) };
}
macro_rules! log_warn {
    ($($arg:tt)*) => { $crate::log::write("warn", &format!($($arg)*)) };
}
macro_rules! log_error {
    ($($arg:tt)*) => { $crate::log::write("error", &format!($($arg)*)) };
}
pub(crate) use {log_error as error, log_info as info, log_warn as warn};

/// UTC, like core's log: 2026-11-03T08:15:00.123Z.
fn timestamp(t: SystemTime) -> String {
    let d = t.duration_since(UNIX_EPOCH).unwrap_or_default();
    let secs = d.as_secs();
    let (y, m, day) = civil_from_days((secs / 86_400) as i64);
    let s = secs % 86_400;
    format!(
        "{y:04}-{m:02}-{day:02}T{:02}:{:02}:{:02}.{:03}Z",
        s / 3600,
        s % 3600 / 60,
        s % 60,
        d.subsec_millis()
    )
}

/// The calendar date of a day number counted from 1970-01-01 (Howard Hinnant's algorithm).
fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let month = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    let year = yoe + era * 400 + i64::from(month <= 2);
    (year, month, day)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn the_log_moves_to_shell_1_once_it_passes_1_mb_while_the_shell_runs() {
        let dir = std::env::temp_dir().join(format!("silas-log-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let mut sink = Sink::open(&dir);
        let line = format!("{}\n", "x".repeat(1023));
        for _ in 0..1025 {
            sink.write(&line);
        }
        let size = |name: &str| fs::metadata(dir.join(name)).map_or(0, |m| m.len());
        let (current, moved) = (size("shell.log"), size("shell.1.log"));
        drop(sink);
        let _ = fs::remove_dir_all(&dir);
        assert!(moved > MAX_BYTES, "the full log is shell.1.log: {moved}");
        assert!(current < MAX_BYTES, "shell.log starts again: {current}");
    }

    #[test]
    fn dates() {
        assert_eq!(civil_from_days(0), (1970, 1, 1));
        assert_eq!(civil_from_days(19_723), (2024, 1, 1));
        assert_eq!(civil_from_days(19_782), (2024, 2, 29));
        assert_eq!(civil_from_days(20_760), (2026, 11, 3));
    }

    #[test]
    fn timestamps() {
        let t = UNIX_EPOCH + Duration::from_millis(20_760 * 86_400_000 + 8 * 3_600_000 + 61_234);
        assert_eq!(timestamp(t), "2026-11-03T08:01:01.234Z");
    }
}
