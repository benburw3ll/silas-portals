// Core's lifetime (ADR-0001). The shell starts core, keeps it running and takes it down with it:
// - Core runs in a Job Object that kills it when the shell's handle closes, however the shell ends.
// - Core's stdin is a pipe the shell never writes to. When the shell quits it closes it, and core
//   shuts down cleanly (core's "stdin lifeline"); the job is the backstop.
// - If core exits, it's restarted after a backoff that grows while it keeps failing, and the
//   windows are reopened against the new core (its tokens and port are new).
// - A ready core's /v1/health is asked every HEALTH_POLL; one that misses HEALTH_MISSES in a row
//   (hung, so it never exits by itself) is restarted the way the tray's "Restart core" does (#1196).
// - A restart on purpose (the tray's "Restart core", `--restart-core`) stops core the same clean
//   way and starts it again at once, with the backoff reset.
// - Core is never started while <home>\core.hold is fresh: a core-only install (#198) writes it,
//   asks for a restart, swaps core\ once core has exited, and deletes it. So the old core can't
//   start from a half-swapped folder, and the new one starts the moment the file goes. A run that
//   was cut off can't keep core down: a hold not written again within HOLD_LIMIT is ignored.
//   Only one core runs at a time either way: a start waits for the previous core to have exited.
use std::io::{BufRead, BufReader};
use std::os::windows::process::CommandExt;
use std::path::Path;
use std::process::{Child, ChildStderr, ChildStdin, Command, Stdio};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::thread;
use std::time::{Duration, Instant, SystemTime};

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
/// How long a hold counts after it was last written (`cli install` writes it again before each
/// step). Longer than any step of a core-only install, short enough to come back by itself.
const HOLD_LIMIT: Duration = Duration::from_secs(120);
/// How often a hold, or a waiting restart, is looked at.
const TICK: Duration = Duration::from_millis(100);
/// How often a ready core's /v1/health is asked (#1196). With HEALTH_MISSES and each check's own
/// 10 s limit (core_api.rs), core must give no answer for over a minute before it is restarted:
/// a long backup snapshot or a VACUUM that keeps it busy for a while is waited out, and the
/// migrations run before core is ready, so they are never polled at all.
const HEALTH_POLL: Duration = Duration::from_secs(30);
/// Health checks in a row with no answer before a hung core is restarted.
const HEALTH_MISSES: u32 = 3;

#[derive(Default)]
pub struct CoreProc {
    /// Core's end of the lifeline; dropping it tells core to shut down.
    stdin: Mutex<Option<ChildStdin>>,
    /// The running core's pid, or 0.
    pid: AtomicU32,
    stopping: AtomicBool,
    /// A restart on purpose was asked for: the next start comes without a backoff.
    restarting: AtomicBool,
}

impl CoreProc {
    pub fn pid(&self) -> u32 {
        self.pid.load(Ordering::SeqCst)
    }

    /// Takes a core just started as the running one: its lifeline, then its pid. A restart or a
    /// quit asked while it was being started found no core to stop (pid 0) and would be lost, the
    /// restart leaving the health watch off for this core's whole life: so its lifeline closes at
    /// once, core shuts down cleanly, and the supervisor starts the next one (or stops). A request
    /// that lands after the check below finds this pid, or this lifeline, as for any running core.
    /// Answers whether one was asked.
    fn running(&self, stdin: Option<ChildStdin>, pid: u32) -> bool {
        *self.stdin.lock().unwrap_or_else(|e| e.into_inner()) = stdin;
        self.pid.store(pid, Ordering::SeqCst);
        let asked = self.restarting.load(Ordering::SeqCst) || self.stopping.load(Ordering::SeqCst);
        if asked {
            drop(self.stdin.lock().unwrap_or_else(|e| e.into_inner()).take());
        }
        asked
    }

    /// The flags' half of a restart on purpose: marks it, then closes the running core's
    /// lifeline. Answers the pid it found, 0 between two starts (the supervisor's next start comes
    /// at once, and a core being started takes the request in `running`).
    fn ask_restart(&self) -> u32 {
        let pid = self.pid();
        self.restarting.store(true, Ordering::SeqCst);
        drop(self.stdin.lock().unwrap_or_else(|e| e.into_inner()).take());
        pid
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
    let mut said_missing = false;
    while !proc.stopping.load(Ordering::SeqCst) {
        wait_while_held(app, &config.hold_file(), &proc);
        if proc.stopping.load(Ordering::SeqCst) {
            break;
        }
        // This start answers any restart asked for before it (also one asked while core was
        // held): only a restart asked while this core runs skips the next backoff.
        proc.restarting.store(false, Ordering::SeqCst);
        let missing = !config.core.is_file();
        if !missing {
            said_missing = false;
            tray::set_status(app, "Core: starting");
        } else {
            // Only an install cut off between its two renames of core\ leaves this (#198).
            tray::set_status(app, "Core: missing, run the install again");
            if !said_missing {
                error!(
                    "core isn't at {}: an install was probably cut off while it swapped core\\. \
                     Run the install line again (docs/install.md): it puts core\\ back first",
                    config.core.display()
                );
                said_missing = true;
            }
        }
        let started = Instant::now();
        match (!missing).then(|| spawn(&config, &token)) {
            Some(Ok(mut child)) => {
                let pid = child.id();
                if let Some(job) = &job
                    && let Err(e) = job.assign(&child)
                {
                    warn!("core {pid} is not in the job object: {e}");
                }
                if proc.running(child.stdin.take(), pid) {
                    info!("core {pid}: a restart or a quit came while it started: stopping it");
                }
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
                        watch_health(app, core.clone(), pid);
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
            Some(Err(e)) => error!("could not start core with {}: {e}", config.node.display()),
            // Nothing to start: Node would only fail to find it, and log that, at every retry.
            // The backoff below looks again until the install puts core\ back; the tray keeps
            // saying what to do.
            None => {}
        }
        if proc.stopping.load(Ordering::SeqCst) {
            break;
        }
        if !missing {
            tray::set_status(app, "Core: restarting");
        }
        if proc.restarting.swap(false, Ordering::SeqCst) {
            failures = 0;
            info!("restarting core, as asked");
            continue;
        }
        if started.elapsed() >= HEALTHY_RUN {
            failures = 0;
        }
        let wait = BACKOFF[failures.min(BACKOFF.len() - 1)];
        failures += 1;
        if !missing {
            info!("restarting core in {} ms", wait.as_millis());
        }
        // A restart asked for meanwhile cuts the wait short.
        let until = Instant::now() + wait;
        while Instant::now() < until && !proc.restarting.load(Ordering::SeqCst) {
            thread::sleep(TICK.min(until.saturating_duration_since(Instant::now())));
        }
        if proc.restarting.swap(false, Ordering::SeqCst) {
            failures = 0;
        }
    }
}

/// Whether a hold file asks the shell not to start core: it exists and was written within
/// HOLD_LIMIT (either way, in case the clock moved).
fn held(file: &Path) -> bool {
    std::fs::metadata(file)
        .and_then(|m| m.modified())
        .is_ok_and(|written| {
            let age = SystemTime::now()
                .duration_since(written)
                .unwrap_or_else(|e| e.duration());
            age < HOLD_LIMIT
        })
}

/// Waits while a core-only install swaps core\ (its hold file), or until the shell quits.
fn wait_while_held(app: &AppHandle, file: &Path, proc: &CoreProc) {
    if !held(file) {
        return;
    }
    info!("core is held: an install is swapping core\\");
    tray::set_status(app, "Core: paused for an update");
    let since = Instant::now();
    while held(file) && !proc.stopping.load(Ordering::SeqCst) {
        thread::sleep(TICK);
    }
    info!(
        "core's hold ended after {} ms{}",
        since.elapsed().as_millis(),
        if file.exists() {
            " (it was not written again in time)"
        } else {
            ""
        }
    );
}

fn spawn(config: &Config, token: &str) -> std::io::Result<Child> {
    std::fs::create_dir_all(&config.home)?;
    // Everything else in the shell's environment passes through: core takes its settings from
    // there (apps/core/src/config.ts).
    Command::new(&config.node)
        .arg(&config.core)
        .env("SILAS_HOME", &config.home)
        .env("SILAS_LIFELINE", "stdin")
        .env("SILAS_BOOTSTRAP_TOKEN", token)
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

/// Counts a ready core's health checks that went unanswered in a row (#1196).
#[derive(Default)]
struct HealthWatch {
    misses: u32,
}

impl HealthWatch {
    /// Takes one check's answer: true once HEALTH_MISSES in a row went unanswered. An answer
    /// starts the count again.
    fn observe(&mut self, answered: bool) -> bool {
        if answered {
            self.misses = 0;
            return false;
        }
        self.misses += 1;
        self.misses >= HEALTH_MISSES
    }
}

/// Asks the ready core `pid` for /v1/health every HEALTH_POLL while it is the running core, on a
/// thread of its own (#1196). A hung core keeps its port and never exits, so the supervisor's
/// restart after an exit never comes: after HEALTH_MISSES in a row it is restarted the way the
/// tray's "Restart core" does (its lifeline, then the job ends it), and the supervisor starts
/// the next one. The thread ends with this core, on a quit, or on a restart asked meanwhile.
fn watch_health(app: &AppHandle, core: Core, pid: u32) {
    let app = app.clone();
    let spawned = thread::Builder::new()
        .name("core-health".into())
        .spawn(move || {
            let proc = app.state::<CoreProc>();
            let current = || {
                proc.pid() == pid
                    && !proc.stopping.load(Ordering::SeqCst)
                    && !proc.restarting.load(Ordering::SeqCst)
            };
            let mut watch = HealthWatch::default();
            loop {
                let until = Instant::now() + HEALTH_POLL;
                while Instant::now() < until && current() {
                    thread::sleep(TICK.min(until.saturating_duration_since(Instant::now())));
                }
                if !current() {
                    return;
                }
                if watch.observe(core.healthy()) {
                    warn!(
                        "core {pid} did not answer /v1/health {HEALTH_MISSES} times in a row, {} s \
                         apart: restarting it",
                        HEALTH_POLL.as_secs()
                    );
                    restart(&app);
                    return;
                }
            }
        });
    if let Err(e) = spawned {
        warn!("core {pid}'s health is not watched: {e}");
    }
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

/// Restarts core on purpose: the tray's "Restart core" and `--restart-core`. Core gets its clean
/// shutdown (the lifeline) and is ended if it hasn't exited within STOP_TIMEOUT. The supervisor
/// then starts it again at once, unless a hold file asks it to wait. The windows stay open
/// meanwhile and are reopened against the new core, as after a crash.
pub fn restart(app: &AppHandle) {
    let app = app.clone();
    // Off the main thread: it waits for core to exit.
    thread::spawn(move || {
        let proc = app.state::<CoreProc>();
        if proc.stopping.load(Ordering::SeqCst) {
            return;
        }
        info!("restarting core on request");
        let pid = proc.ask_restart();
        if pid == 0 {
            // Between two starts: the supervisor's next start comes at once (it cuts a backoff
            // short), and clears the request when it starts core; a core being started now
            // takes the request when it is stored (CoreProc::running).
            return;
        }
        let deadline = Instant::now() + STOP_TIMEOUT;
        while proc.pid() == pid && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(50));
        }
        if proc.pid() == pid {
            warn!(
                "core {pid} did not stop within {} s: ending it",
                STOP_TIMEOUT.as_secs()
            );
            job::kill(pid);
        }
    });
}

/// Ends core at once, as a crash would. The self-test uses it to check the restart.
pub fn kill(app: &AppHandle) -> bool {
    let pid = app.state::<CoreProc>().pid();
    pid != 0 && job::kill(pid)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_hold_counts_while_fresh_and_never_for_long() {
        let file = std::env::temp_dir().join(format!("silas-hold-test-{}", std::process::id()));
        let _ = std::fs::remove_file(&file);
        assert!(!held(&file), "no file, no hold");
        std::fs::write(&file, "{}").unwrap();
        assert!(held(&file), "a hold just written counts");
        let stale = SystemTime::now() - HOLD_LIMIT - Duration::from_secs(1);
        let f = std::fs::File::options().write(true).open(&file).unwrap();
        f.set_modified(stale).unwrap();
        drop(f);
        assert!(!held(&file), "a run that was cut off can't keep core down");
        let _ = std::fs::remove_file(&file);
    }

    /// A lifeline as core's: the stdin of a process that ends at once.
    fn lifeline() -> (Child, Option<ChildStdin>) {
        let mut child = Command::new("cmd")
            .args(["/c", "exit"])
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let stdin = child.stdin.take();
        (child, stdin)
    }

    #[test]
    fn a_restart_asked_while_core_is_being_started_stops_that_core_and_is_kept() {
        let proc = CoreProc::default();
        // The supervisor starts core, answering any request from before it (supervise).
        proc.restarting.store(false, Ordering::SeqCst);
        // "Restart core" lands before the new core is stored: there is no core to stop yet.
        assert_eq!(proc.ask_restart(), 0);
        // Stored as running, the new core loses its lifeline at once, and the request stays for
        // the supervisor's next start, which comes without a backoff.
        let (mut first, stdin) = lifeline();
        assert!(proc.running(stdin, first.id()));
        assert!(proc.stdin.lock().unwrap().is_none());
        assert!(proc.restarting.load(Ordering::SeqCst));
        // A quit asked then is taken the same way.
        let quitting = CoreProc::default();
        quitting.stopping.store(true, Ordering::SeqCst);
        let (mut second, stdin) = lifeline();
        assert!(quitting.running(stdin, second.id()));
        assert!(quitting.stdin.lock().unwrap().is_none());
        // Nothing asked: the core keeps its lifeline, and a restart asked while it runs finds it
        // and closes it.
        let calm = CoreProc::default();
        let (mut third, stdin) = lifeline();
        assert!(!calm.running(stdin, third.id()));
        assert!(calm.stdin.lock().unwrap().is_some());
        assert_eq!(calm.ask_restart(), third.id());
        assert!(calm.stdin.lock().unwrap().is_none());
        for child in [&mut first, &mut second, &mut third] {
            let _ = child.wait();
        }
    }

    /// The checks a fake core answers, in turn; the index of the one that asks for a restart.
    fn restart_at(answers: impl IntoIterator<Item = bool>) -> Option<usize> {
        let mut watch = HealthWatch::default();
        answers
            .into_iter()
            .position(|answered| watch.observe(answered))
    }

    #[test]
    fn a_core_that_stops_answering_after_start_is_restarted_after_the_miss_count() {
        // Ready, answering twice, then hung: the third miss in a row restarts it.
        let misses = HEALTH_MISSES as usize;
        let answers = [true, true]
            .into_iter()
            .chain(std::iter::repeat_n(false, 10));
        assert_eq!(restart_at(answers), Some(2 + misses - 1));
        // An answer between misses starts the count again.
        let flaky = [false, false, true, false, false, true, false, false, false];
        assert_eq!(restart_at(flaky), Some(8));
    }

    #[test]
    fn a_core_that_keeps_answering_is_never_restarted() {
        assert_eq!(restart_at(std::iter::repeat_n(true, 10_000)), None);
        // Fewer misses in a row than the count, again and again, never restart it either.
        let busy = std::iter::repeat_n([false, false, true], 1_000).flatten();
        assert_eq!(restart_at(busy), None);
    }
}
