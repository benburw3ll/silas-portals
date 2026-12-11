// Where things are: the data home (shared with core, ADR-0007), node.exe and core's entry file.
// All of it comes from the environment and the exe's own folder; nothing user-specific is here.
use std::env;
use std::ffi::{OsStr, OsString};
use std::path::{Component, Path, PathBuf, Prefix};

pub struct Config {
    /// Core's data home; the shell's log and WebView2 profile live in it too.
    pub home: PathBuf,
    /// True for the real home (%LOCALAPPDATA%\SilasPortals), false for a dev or test home.
    pub default_home: bool,
    pub node: PathBuf,
    /// core.mjs from the bundle, or apps/core/src/main.ts in a checkout.
    pub core: PathBuf,
    /// All windows share one renderer process (ADR-0010); SILAS_SHARED_RENDERER=0 gives
    /// each its own, in case one widget's scripts ever slow the others.
    pub shared_renderer: bool,
    /// --selftest <report.json>: run the window checks, write the report and quit.
    pub selftest: Option<PathBuf>,
}

impl Config {
    pub fn from_env() -> Result<Config, String> {
        let exe_dir = env::current_exe()
            .ok()
            .and_then(|p| p.parent().map(Path::to_path_buf))
            .unwrap_or_default();
        let default = env::var_os("LOCALAPPDATA").map(|d| PathBuf::from(d).join("SilasPortals"));
        let home = match path_var("SILAS_HOME") {
            Some(home) => home,
            None => default
                .clone()
                .ok_or("Set SILAS_HOME (or LOCALAPPDATA) to choose the data home.")?,
        };
        if !home.is_absolute() {
            return Err("SILAS_HOME must be an absolute path.".into());
        }
        let node = path_var("SILAS_NODE").unwrap_or_else(|| {
            let bundled = exe_dir.join("node.exe");
            if bundled.is_file() {
                bundled
            } else {
                PathBuf::from("node.exe")
            }
        });
        let core = path_var("SILAS_CORE").unwrap_or_else(|| exe_dir.join("core").join("core.mjs"));
        if !core.is_file() {
            return Err(format!(
                "Core isn't at {}. Set SILAS_CORE to core.mjs, or to apps/core/src/main.ts in a checkout.",
                core.display()
            ));
        }
        let real = real_homes(
            env::var_os("LOCALAPPDATA").as_deref(),
            env::var_os("USERPROFILE").as_deref(),
        );
        let selftest = selftest_arg(env::args_os().skip(1), selftest_refused(&home, &real))?;
        Ok(Config {
            default_home: default
                .as_deref()
                .is_some_and(|d| is_default_home(&home, d)),
            home,
            node,
            core,
            shared_renderer: env::var("SILAS_SHARED_RENDERER").map_or(true, |v| v != "0"),
            selftest,
        })
    }

    pub fn logs_dir(&self) -> PathBuf {
        self.home.join("logs")
    }

    pub fn core_file(&self) -> PathBuf {
        self.home.join("core.json")
    }

    pub fn webview_dir(&self) -> PathBuf {
        self.home.join("webview2")
    }

    /// While this file is fresh, core isn't started (core_proc.rs): a core-only install is
    /// swapping core\ (apps/core/src/ops/install.ts, #198).
    pub fn hold_file(&self) -> PathBuf {
        self.home.join("core.hold")
    }

    /// The app identifier for this data home. The real home keeps the app's own; a dev or test
    /// home gets its own, so its shell is a separate single instance (and hotkey owner attempt)
    /// from the real one.
    pub fn identifier(&self, app_identifier: &str) -> String {
        if self.default_home {
            return app_identifier.to_string();
        }
        let key = self.home.to_string_lossy().to_lowercase();
        format!(
            "{app_identifier}.dev-{:08x}",
            fnv1a(key.trim_end_matches('\\').as_bytes())
        )
    }
}

fn path_var(name: &str) -> Option<PathBuf> {
    env::var_os(name)
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
}

fn same_path(a: &Path, b: &Path) -> bool {
    let norm = |p: &Path| {
        p.to_string_lossy()
            .to_lowercase()
            .trim_end_matches('\\')
            .to_string()
    };
    norm(a) == norm(b)
}

/// Where the real data home may be: SilasPortals under %LOCALAPPDATA% and under the user's own
/// AppData\Local, so an unset or altered variable can't hide it (as core's isRealHome, #433).
fn real_homes(local_app_data: Option<&OsStr>, user_profile: Option<&OsStr>) -> Vec<PathBuf> {
    let user_local = user_profile
        .filter(|p| !p.is_empty())
        .map(|p| Path::new(p).join("AppData").join("Local"));
    let local = local_app_data.filter(|p| !p.is_empty()).map(PathBuf::from);
    user_local
        .into_iter()
        .chain(local)
        .map(|base| base.join("SilasPortals"))
        .collect()
}

/// A path as the file system has it: links, junctions and 8.3 short names followed for the part
/// that exists, the rest kept as written.
fn canonical(path: &Path) -> PathBuf {
    let mut head = path.to_path_buf();
    let mut tail = Vec::new();
    loop {
        if let Ok(real) = std::fs::canonicalize(&head) {
            return tail.iter().rev().fold(real, |p, part| p.join(part));
        }
        match (head.parent(), head.file_name()) {
            (Some(up), Some(name)) => {
                tail.push(name.to_os_string());
                head = up.to_path_buf();
            }
            _ => return path.to_path_buf(),
        }
    }
}

/// Whether `home` is one of the real homes, however the path names it: as written (case and a
/// trailing separator aside), or as the file system resolves both.
fn is_real_home(home: &Path, real: &[PathBuf]) -> bool {
    // Absolute and without `.` or `..`, by text, before anything is looked up.
    let full = |p: &Path| std::path::absolute(p).unwrap_or_else(|_| p.to_path_buf());
    let home = full(home);
    let home_real = canonical(&home);
    real.iter()
        .map(|r| full(r))
        .any(|r| same_path(&home, &r) || same_path(&home_real, &canonical(&r)))
}

/// Whether `home` is the default home (%LOCALAPPDATA%\SilasPortals), however the path names it:
/// mixed separators, a junction, an 8.3 name. The same test as the self-test's guard, so that
/// spelling never gets a dev identifier and a second single instance beside the real shell.
fn is_default_home(home: &Path, default: &Path) -> bool {
    is_real_home(home, &[default.to_path_buf()])
}

/// Whether `home` is on a network path (`\\server\share`, `\\?\UNC\`, or a drive mapped to one),
/// as written or resolved. A loopback share like `\\localhost\C$\` can name the real home, and
/// without file ids the shell can't tell, so it treats every network home as possibly real.
fn on_network(home: &Path) -> bool {
    let unc = |p: &Path| {
        matches!(
            p.components().next(),
            Some(Component::Prefix(prefix))
                if matches!(prefix.kind(), Prefix::UNC(..) | Prefix::VerbatimUNC(..))
        )
    };
    unc(home) || unc(&canonical(home))
}

/// Whether the self-test must not run on `home`: the real home, or a network path that may be it.
fn selftest_refused(home: &Path, real: &[PathBuf]) -> bool {
    on_network(home) || is_real_home(home, real)
}

/// Whether these arguments (without the exe's own path) ask the running shell to quit: `--quit`.
/// `cli install` sends it before it swaps the app's folder (apps/core/src/ops/install-run.ts).
pub fn asks_to_quit<A: AsRef<OsStr>>(args: impl IntoIterator<Item = A>) -> bool {
    args.into_iter().any(|arg| arg.as_ref() == "--quit")
}

/// Whether these arguments (without the exe's own path) ask the running shell to restart core:
/// `--restart-core`, what the tray's "Restart core" does. `cli install` sends it for a build that
/// differs only in core (#198).
pub fn asks_to_restart_core<A: AsRef<OsStr>>(args: impl IntoIterator<Item = A>) -> bool {
    args.into_iter().any(|arg| arg.as_ref() == "--restart-core")
}

/// Whether these arguments only hand a request to the shell running on the home: with none
/// running, such a launch starts nothing.
pub fn hands_over<A: AsRef<OsStr>>(args: &[A]) -> bool {
    asks_to_quit(args) || asks_to_restart_core(args)
}

/// `--selftest <report.json>`. The self-test kills renderers and core and moves widgets, so it is
/// refused on the real data home (and a network home) before anything starts (#433).
fn selftest_arg(
    mut args: impl Iterator<Item = OsString>,
    refused: bool,
) -> Result<Option<PathBuf>, String> {
    while let Some(arg) = args.next() {
        if arg == "--selftest" {
            if refused {
                return Err(
                    "--selftest is refused on the real data home and on a network path: \
                    set SILAS_HOME to a local dev or test home to run it."
                        .into(),
                );
            }
            return args
                .next()
                .map(|p| Some(PathBuf::from(p)))
                .ok_or_else(|| "--selftest needs the path of the report to write.".into());
        }
    }
    Ok(None)
}

/// 32-bit FNV-1a: a short, stable name for a path.
fn fnv1a(bytes: &[u8]) -> u32 {
    bytes.iter().fold(0x811c_9dc5, |h, b| {
        (h ^ u32::from(*b)).wrapping_mul(0x0100_0193)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config(home: &str, default_home: bool) -> Config {
        Config {
            home: PathBuf::from(home),
            default_home,
            node: PathBuf::new(),
            core: PathBuf::new(),
            shared_renderer: true,
            selftest: None,
        }
    }

    #[test]
    fn the_real_home_keeps_the_app_identifier() {
        let id = "com.silasportals.app";
        assert_eq!(config(r"C:\Data\SilasPortals", true).identifier(id), id);
        let dev = config(r"C:\Repo\.dev-home", false).identifier(id);
        assert!(dev.starts_with("com.silasportals.app.dev-"));
        assert_eq!(dev, config(r"c:\repo\.dev-home\", false).identifier(id));
        assert_ne!(dev, config(r"C:\Repo\.e2e-home", false).identifier(id));
    }

    fn args(a: &[&str]) -> std::vec::IntoIter<OsString> {
        a.iter().map(OsString::from).collect::<Vec<_>>().into_iter()
    }

    #[test]
    fn selftest_takes_a_report_path() {
        assert_eq!(selftest_arg(args(&[]), false), Ok(None));
        assert_eq!(
            selftest_arg(args(&["--selftest", "r.json"]), false),
            Ok(Some("r.json".into()))
        );
        assert!(selftest_arg(args(&["--selftest"]), false).is_err());
        // Without --selftest, the real home starts as always.
        assert_eq!(selftest_arg(args(&["--quit"]), true), Ok(None));
    }

    /// A throwaway folder standing in for %LOCALAPPDATA% and the user's profile.
    struct Scratch(PathBuf);

    impl Scratch {
        fn new(name: &str) -> Scratch {
            let dir = env::temp_dir().join(format!("silas-config-{name}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            Scratch(dir)
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn junction(link: &Path, target: &Path) {
        let made = std::process::Command::new("cmd")
            .arg("/C")
            .arg("mklink")
            .arg("/J")
            .arg(link)
            .arg(target)
            .output()
            .unwrap();
        assert!(made.status.success(), "mklink /J failed");
    }

    #[test]
    fn selftest_is_refused_on_the_real_home_however_it_is_named() {
        let tmp = Scratch::new("selftest");
        let local = tmp.0.join("Local");
        let profile = tmp.0.join("Profile");
        let real = real_homes(Some(local.as_os_str()), Some(profile.as_os_str()));
        let refused = |home: &Path| {
            let got = selftest_arg(
                args(&["--selftest", "r.json"]),
                selftest_refused(home, &real),
            );
            let message = got.expect_err("the self-test must be refused");
            assert!(message.contains("--selftest"), "{message}");
            assert!(!message.contains(&*tmp.0.to_string_lossy()), "{message}");
        };
        // Not made yet: compared as written, whatever the case or a trailing separator.
        let home = local.join("SilasPortals");
        refused(&home);
        refused(Path::new(&format!(
            "{}\\",
            home.to_string_lossy().to_uppercase()
        )));
        // LOCALAPPDATA unset or elsewhere: the user's own AppData\Local still counts.
        let user_real = profile.join("AppData").join("Local").join("SilasPortals");
        assert!(is_real_home(
            &user_real,
            &real_homes(None, Some(profile.as_os_str()))
        ));
        refused(&user_real);
        // Made, and reached through a junction.
        std::fs::create_dir_all(&home).unwrap();
        let alias = tmp.0.join("alias");
        junction(&alias, &home);
        refused(&alias);
        refused(&tmp.0.join("x").join("..").join("alias"));
        // Windows drops trailing dots and spaces from a name.
        refused(Path::new(&format!("{}. .", home.to_string_lossy())));
        // A network path may be the real home through a loopback share: refused as written.
        let drive = home.to_string_lossy().chars().next().unwrap();
        let rest = &home.to_string_lossy()[2..];
        refused(Path::new(&format!(r"\\localhost\{drive}${rest}")));
        refused(Path::new(r"\\?\UNC\localhost\share\dev-home"));
        // A dev or test home runs it.
        let dev = tmp.0.join("dev-home");
        assert!(!selftest_refused(&dev, &real));
        assert_eq!(
            selftest_arg(args(&["--selftest", "r.json"]), is_real_home(&dev, &real)),
            Ok(Some("r.json".into()))
        );
    }

    #[test]
    fn the_default_home_is_known_however_it_is_named() {
        let tmp = Scratch::new("default");
        let local = tmp.0.join("Local");
        let default = local.join("SilasPortals");
        // Not made yet: Git Bash's forward slash, another case or a trailing separator.
        let mixed = format!("{}/SilasPortals", local.to_string_lossy());
        assert!(is_default_home(Path::new(&mixed), &default));
        let shouted = format!("{}\\", default.to_string_lossy().to_uppercase());
        assert!(is_default_home(Path::new(&shouted), &default));
        // Made, and reached through a junction.
        std::fs::create_dir_all(&default).unwrap();
        let alias = tmp.0.join("alias");
        junction(&alias, &default);
        assert!(is_default_home(&alias, &default));
        // A dev or test home is a home of its own.
        assert!(!is_default_home(&tmp.0.join("dev-home"), &default));
        assert!(!is_default_home(&local.join("SilasPortals-dev"), &default));
    }

    #[test]
    fn quit_is_asked_with_a_flag() {
        assert!(asks_to_quit(["--quit"]));
        assert!(asks_to_quit([OsString::from("--quit")]));
        assert!(!asks_to_quit(Vec::<&str>::new()));
        assert!(!asks_to_quit(["--selftest", "r.json"]));
        assert!(!asks_to_quit(["quit", "--quitting", "--QUIT"]));
        // What a second launch hands the first: the exe's path, then its arguments.
        let handed = [
            r"C:\Apps\--quit\SilasPortals.exe".to_string(),
            "--quit".to_string(),
        ];
        assert!(asks_to_quit(handed.iter().skip(1)));
        assert!(!asks_to_quit(handed.iter().take(1)));
    }

    #[test]
    fn restart_core_is_asked_with_a_flag_and_starts_nothing_itself() {
        assert!(asks_to_restart_core(["--restart-core"]));
        assert!(!asks_to_restart_core([
            "--quit",
            "--restart",
            "restart-core"
        ]));
        assert!(hands_over(&["--restart-core"]));
        assert!(hands_over(&["--quit"]));
        assert!(!hands_over(&["--selftest", "r.json"]));
        assert!(!hands_over::<&str>(&[]));
    }

    #[test]
    fn paths_compare_without_case_or_trailing_slash() {
        assert!(same_path(Path::new(r"C:\A\B\"), Path::new(r"c:\a\b")));
        assert!(!same_path(Path::new(r"C:\A\B"), Path::new(r"C:\A\C")));
    }
}
