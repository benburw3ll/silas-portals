// Core's lifetime (ADR-0001). The shell starts core, keeps it running and takes it down with it:
// - Core runs in a Job Object that kills it when the shell's handle closes, however the shell ends.
// - Core's stdin is a pipe the shell never writes to. When the shell quits it closes it, and core
//   shuts down cleanly (core's "stdin lifeline"); the job is the backstop.
// - If core exits, it's restarted after a backoff that grows while it keeps failing, and the
//   windows are reopened against the new core (its tokens and port are new).
use std::io::{BufRead, BufReader};
use std::os::windows::process::CommandExt;
use std::process::{Child, ChildStderr, ChildStdin, Command, Stdio};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::thread;
use std::time::{Duration, Instant};

use tauri::{AppHandle, Manager};

use crate::config::Config;
use crate::core_api::{Core, read_core_file};
use crate::log::{error, info, warn};
use crate::win::job::{self, Job};
use crate::{tray, win, windows};

/// No console for core at all: no window, and no conhost.exe behind a hidden one. Its stdio are
/// the pipes set up here.
const DETACHED_PROCESS: u32 = 0x0000_0008;
/// Waits before each restart, growing while core keeps failing.
const BACKOFF: [Duration; 6] = [
    Duration::from_millis(500),
    Duration::from_secs(1),
    Duration::from_secs(2),
    Duration::from_secs(5),
    Duration::from_secs(10),
    Duration::from_secs(30),
];
/// A core that stayed up this long was fine: the next restart starts the backoff again.
const HEALTHY_RUN: Duration = Duration::from_secs(60);
/// How long core gets to write core.json and answer /v1/health.
const READY_TIMEOUT: Duration = Duration::from_secs(30);
/// How long a quit waits for core to shut down cleanly before the job ends it.
const STOP_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Default)]
pub struct CoreProc {
    /// Core's end of the lifeline; dropping it tells core to shut down.
    stdin: Mutex<Option<ChildStdin>>,
    /// The running core's pid, or 0.
    pid: AtomicU32,
    stopping: AtomicBool,
}

impl CoreProc {
    pub fn pid(&self) -> u32 {
        self.pid.load(Ordering::SeqCst)
    }
}

/// Starts core and keeps it running, on a thread of its own.
pub fn start(app: &AppHandle) {
    let app = app.clone();
    thread::Builder::new()
        .name("core".into())
        .spawn(move || supervise(&app))
        .expect("can't start the core thread");
}

fn supervise(app: &AppHandle) {
    let config = app.state::<Config>();
    let proc = app.state::<CoreProc>();
    let job = Job::kill_on_close()
        .inspect_err(|e| error!("no job object, so core may outlive a killed shell: {e}"))
        .ok();
    // Core's admin token for this run of the shell. It's passed in the environment, which core
    // reads once and clears; nothing writes it down.
    let token = win::random::token();
    let mut failures = 0;
    while !proc.stopping.load(Ordering::SeqCst) {
        tray::set_status(app, "Core: starting");
        let started = Instant::now();
        match spawn(&config, &token) {
            Ok(mut child) => {
                let pid = child.id();
                if let Some(job) = &job
                    && let Err(e) = job.assign(&child)
                {
                    warn!("core {pid} is not in the job object: {e}");
                }
                *proc.stdin.lock().unwrap_or_else(|e| e.into_inner()) = child.stdin.take();
                proc.pid.store(pid, Ordering::SeqCst);
                if let Some(stderr) = child.stderr.take() {
                    forward_stderr(stderr);
                }
                match wait_ready(&config, &mut child, &token) {
                    Ok(core) => {
                        info!(
                            "core {pid} ready on port {} in {} ms",
                            core.port,
                            started.elapsed().as_millis()
                        );
                        tray::set_status(app, "Core: running");
                        windows::core_ready(app, core);
                    }
                    Err(e) => {
                        error!("core {pid} did not start: {e}");
                        let _ = child.kill();
                    }
                }
                let status = child.wait();
                proc.pid.store(0, Ordering::SeqCst);
                proc.stdin.lock().unwrap_or_else(|e| e.into_inner()).take();
                windows::core_gone(app);
                match status {
                    Ok(s) => info!("core {pid} exited ({s})"),
                    Err(e) => warn!("core {pid} is gone, exit status unknown: {e}"),
                }
            }
            Err(e) => error!("could not start core with {}: {e}", config.node.display()),
        }
        if proc.stopping.load(Ordering::SeqCst) {
            break;
        }
        if started.elapsed() >= HEALTHY_RUN {
            failures = 0;
        }
        let wait = BACKOFF[failures.min(BACKOFF.len() - 1)];
        failures += 1;
        tray::set_status(app, "Core: restarting");
        info!("restarting core in {} ms", wait.as_millis());
        thread::sleep(wait);
    }
}

fn spawn(config: &Config, token: &str) -> std::io::Result<Child> {
    std::fs::create_dir_all(&config.home)?;
    // Everything else in the shell's environment passes through: core takes its settings from
    // there (apps/core/src/config.ts).
    Command::new(&config.node)
        .arg(&config.core)
        .env("WIDGETBUTLER_HOME", &config.home)
        .env("WIDGETBUTLER_LIFELINE", "stdin")
        .env("WIDGETBUTLER_BOOTSTRAP_TOKEN", token)
        .current_dir(&config.home)
        .stdin(Stdio::piped())
        // Core logs to its own file; stdout would only repeat it.
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .creation_flags(DETACHED_PROCESS)
        .spawn()
}

/// Core writes core.json once it listens; it's ready when that names this process and
/// /v1/health answers.
fn wait_ready(config: &Config, child: &mut Child, token: &str) -> Result<Core, String> {
    let deadline = Instant::now() + READY_TIMEOUT;
    while Instant::now() < deadline {
        if let Some(status) = child.try_wait().map_err(|e| e.to_string())? {
            return Err(format!("it exited ({status})"));
        }
        if let Some(file) = read_core_file(&config.core_file())
            && file.pid == child.id()
        {
            let core = Core::new(file.port, file.api_version, token.to_string());
            if core.healthy() {
                return Ok(core);
            }
        }
        thread::sleep(Duration::from_millis(100));
    }
    Err(format!("no answer within {} s", READY_TIMEOUT.as_secs()))
}

/// Core writes to stderr only when it can't start or crashes; those lines go to the shell log.
fn forward_stderr(stderr: ChildStderr) {
    let _ = thread::Builder::new()
        .name("core-stderr".into())
        .spawn(move || {
            for line in BufReader::new(stderr).lines() {
                let Ok(line) = line else { break };
                if !line.trim().is_empty() {
                    warn!("core: {}", line.chars().take(500).collect::<String>());
                }
            }
        });
}

/// Shuts core down cleanly: closes the lifeline and waits for core to exit, for a while.
pub fn stop(app: &AppHandle) {
    let proc = app.state::<CoreProc>();
    proc.stopping.store(true, Ordering::SeqCst);
    drop(proc.stdin.lock().unwrap_or_else(|e| e.into_inner()).take());
    let deadline = Instant::now() + STOP_TIMEOUT;
    while proc.pid() != 0 && Instant::now() < deadline {
        thread::sleep(Duration::from_millis(50));
    }
    if proc.pid() != 0 {
        warn!(
            "core did not stop within {} s; the job object ends it",
            STOP_TIMEOUT.as_secs()
        );
    }
}

/// Ends core at once, as a crash would. The self-test uses it to check the restart.
pub fn kill(app: &AppHandle) -> bool {
    let pid = app.state::<CoreProc>().pid();
    pid != 0 && job::kill(pid)
}
