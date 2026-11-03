// Where things are: the data home (shared with core, ADR-0007), node.exe and core's entry file.
// All of it comes from the environment and the exe's own folder; nothing user-specific is here.
use std::env;
use std::ffi::OsString;
use std::path::{Path, PathBuf};

pub struct Config {
    /// Core's data home; the shell's log and WebView2 profile live in it too.
    pub home: PathBuf,
    /// True for the real home (%LOCALAPPDATA%\WidgetButler), false for a dev or test home.
    pub default_home: bool,
    pub node: PathBuf,
    /// core.mjs from the bundle, or apps/core/src/main.ts in a checkout.
    pub core: PathBuf,
    /// All windows share one renderer process (ADR-0010); WIDGETBUTLER_SHARED_RENDERER=0 gives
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
        let default = env::var_os("LOCALAPPDATA").map(|d| PathBuf::from(d).join("WidgetButler"));
        let home = match path_var("WIDGETBUTLER_HOME") {
            Some(home) => home,
            None => default
                .clone()
                .ok_or("Set WIDGETBUTLER_HOME (or LOCALAPPDATA) to choose the data home.")?,
        };
        if !home.is_absolute() {
            return Err("WIDGETBUTLER_HOME must be an absolute path.".into());
        }
        let node = path_var("WIDGETBUTLER_NODE").unwrap_or_else(|| {
            let bundled = exe_dir.join("node.exe");
            if bundled.is_file() {
                bundled
            } else {
                PathBuf::from("node.exe")
            }
        });
        let core =
            path_var("WIDGETBUTLER_CORE").unwrap_or_else(|| exe_dir.join("core").join("core.mjs"));
        if !core.is_file() {
            return Err(format!(
                "Core isn't at {}. Set WIDGETBUTLER_CORE to core.mjs, or to apps/core/src/main.ts in a checkout.",
                core.display()
            ));
        }
        Ok(Config {
            default_home: default.as_deref().is_some_and(|d| same_path(d, &home)),
            home,
            node,
            core,
            shared_renderer: env::var("WIDGETBUTLER_SHARED_RENDERER").map_or(true, |v| v != "0"),
            selftest: selftest_arg(env::args_os().skip(1))?,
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

fn selftest_arg(mut args: impl Iterator<Item = OsString>) -> Result<Option<PathBuf>, String> {
    while let Some(arg) = args.next() {
        if arg == "--selftest" {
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
        let id = "com.widgetbutler.app";
        assert_eq!(config(r"C:\Data\WidgetButler", true).identifier(id), id);
        let dev = config(r"C:\Repo\.dev-home", false).identifier(id);
        assert!(dev.starts_with("com.widgetbutler.app.dev-"));
        assert_eq!(dev, config(r"c:\repo\.dev-home\", false).identifier(id));
        assert_ne!(dev, config(r"C:\Repo\.e2e-home", false).identifier(id));
    }

    #[test]
    fn selftest_takes_a_report_path() {
        let args = |a: &[&str]| a.iter().map(OsString::from).collect::<Vec<_>>().into_iter();
        assert_eq!(selftest_arg(args(&[])), Ok(None));
        assert_eq!(
            selftest_arg(args(&["--selftest", "r.json"])),
            Ok(Some("r.json".into()))
        );
        assert!(selftest_arg(args(&["--selftest"])).is_err());
    }

    #[test]
    fn paths_compare_without_case_or_trailing_slash() {
        assert!(same_path(Path::new(r"C:\A\B\"), Path::new(r"c:\a\b")));
        assert!(!same_path(Path::new(r"C:\A\B"), Path::new(r"C:\A\C")));
    }
}
