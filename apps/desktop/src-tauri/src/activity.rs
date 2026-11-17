// The PC activity sampler (#510, ADR-0036). A thread of its own reads the PC every 15 seconds and
// sends core what changed (another app, a lock or an unlock, input back after a while), plus a
// full sample a minute (every read while the PC may be idle, so core sees idle start within one
// read), to PUT /v1/activity/sample. It holds a token of its own, `shell:activity`
// with only the `activity` scope, minted against each core and minted again on a 401; the shell's
// admin token never sends a sample. Core's answer { collect, titles } drives it: with collect
// false (the portal off or paused) it reads nothing and sends only { at }, once a minute; it reads
// a window title only while titles is true. Its log holds states and status codes only, never an
// executable name or a title.
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde_json::{Value, json};
use tauri::AppHandle;

use crate::core_api::Core;
use crate::log::{info, warn};
use crate::win;

/// How often the PC is read.
const EVERY: Duration = Duration::from_secs(15);
/// The longest core goes without a sample: what tells it the shell is alive.
const MINUTE_MS: u64 = 60_000;
/// No input for this long (core's shortest idle time): every read is sent, so core sees idle start
/// within one read, and input after it is "input back", a change sent at once.
const BACK_AFTER_SECS: u64 = 60;
/// How often the thread looks at the stop flag while it waits.
const TICK: Duration = Duration::from_millis(250);

/// The running core, or none while it starts or restarts.
static CORE: Mutex<Option<Core>> = Mutex::new(None);
static STOPPING: AtomicBool = AtomicBool::new(false);

/// What the sampler reads from the PC: each read is asked for alone, only when it may be made.
pub trait Reader {
    /// The foreground window's executable file name, no folder.
    fn exe(&mut self) -> Option<String>;
    fn locked(&mut self) -> bool;
    fn idle_seconds(&mut self) -> u64;
    fn title(&mut self) -> Option<String>;
}

/// The PC itself, through Win32 (win/activity.rs).
struct Pc;

impl Reader for Pc {
    fn exe(&mut self) -> Option<String> {
        win::activity::foreground_exe()
    }
    fn locked(&mut self) -> bool {
        win::activity::session_locked()
    }
    fn idle_seconds(&mut self) -> u64 {
        win::activity::idle_seconds()
    }
    fn title(&mut self) -> Option<String> {
        win::activity::foreground_title()
    }
}

/// What was read last, to tell a change from the same again.
#[derive(Clone, PartialEq)]
struct Seen {
    exe: Option<String>,
    locked: bool,
    idle: u64,
}

/// Decides what to read and send at each tick, from core's last answer. Starts collecting
/// nothing: it reads only once core said so.
#[derive(Default)]
pub struct Sampler {
    collect: bool,
    titles: bool,
    last: Option<Seen>,
    /// When the last sample went, in ms of a clock that never steps back; none sends at the next
    /// tick.
    sent_at: Option<u64>,
}

impl Sampler {
    /// One tick: `at_ms` (Unix ms) stamps the sample, `now_ms` (a clock that never steps back)
    /// times the minute. Reads only what core's answer allows, and gives the body to send, if any.
    pub fn tick(&mut self, at_ms: u64, now_ms: u64, pc: &mut impl Reader) -> Option<Value> {
        let due = self
            .sent_at
            .is_none_or(|t| now_ms.saturating_sub(t) >= MINUTE_MS);
        let at = iso(at_ms);
        if !self.collect {
            // Off or paused: nothing is read, and core only hears that the shell is alive.
            self.last = None;
            if !due {
                return None;
            }
            self.sent_at = Some(now_ms);
            return Some(json!({ "at": at }));
        }
        let locked = pc.locked();
        // The lock screen is no app: nothing in front is read while locked.
        let exe = if locked { None } else { pc.exe() };
        let idle = pc.idle_seconds();
        let now = Seen { exe, locked, idle };
        let changed = match &self.last {
            None => true,
            Some(last) => {
                last.exe != now.exe
                    || last.locked != now.locked
                    || (now.idle < last.idle && last.idle >= BACK_AFTER_SECS)
            }
        };
        // While the PC may be idle, every read goes: core times idle from it.
        let idling = now.idle >= BACK_AFTER_SECS && !now.locked;
        self.last = Some(now.clone());
        if !changed && !due && !idling {
            return None;
        }
        self.sent_at = Some(now_ms);
        let mut body = json!({ "at": at, "locked": now.locked, "idleSeconds": now.idle });
        if let Some(exe) = now.exe {
            body["exe"] = exe.into();
        }
        if self.titles
            && !now.locked
            && let Some(title) = pc.title()
        {
            body["title"] = title.into();
        }
        Some(body)
    }

    /// Core's answer to a sample. Starting to collect sends a full sample at the next tick.
    pub fn answered(&mut self, collect: bool, titles: bool) {
        if collect && !self.collect {
            self.sent_at = None;
        }
        self.collect = collect;
        self.titles = titles;
    }

    /// The sample didn't reach core: the next tick tries again.
    pub fn retry(&mut self) {
        self.sent_at = None;
    }
}

/// Unix ms as core's ISO time, `2026-03-02T09:00:00.000Z`.
pub fn iso(ms: u64) -> String {
    let secs = ms / 1000;
    let days = i64::try_from(secs / 86_400).unwrap_or(0);
    let rest = secs % 86_400;
    // Days to a civil date (Howard Hinnant's algorithm), from 1970-01-01.
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!(
        "{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}.{:03}Z",
        rest / 3600,
        rest % 3600 / 60,
        rest % 60,
        ms % 1000
    )
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
        .unwrap_or(0)
}

/// Core is up: the sampler mints its token against it.
pub fn core_ready(core: Core) {
    *CORE.lock().unwrap_or_else(|e| e.into_inner()) = Some(core);
}

/// Core is gone: nothing is read or sent until the next one is ready.
pub fn core_gone() {
    CORE.lock().unwrap_or_else(|e| e.into_inner()).take();
}

/// Ends the sampler's thread at its next tick (the shell is quitting).
pub fn stop() {
    STOPPING.store(true, Ordering::SeqCst);
}

/// Starts the sampler on a thread of its own: Win32 reads and core's answers never touch the UI
/// thread.
pub fn start(_app: &AppHandle) {
    let started = thread::Builder::new().name("activity".into()).spawn(run);
    if let Err(e) = started {
        warn!("activity: the sampler did not start: {e}");
    }
}

/// The token minted against one core: its port tells a restarted core apart.
struct Token {
    port: u16,
    token: String,
}

fn run() {
    let started = Instant::now();
    let steady_ms = || u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
    let mut sampler = Sampler::default();
    let mut token: Option<Token> = None;
    // The last trouble logged, so a core that stays away is said once, not every tick.
    let mut trouble: Option<String> = None;
    let mut say = |now: Option<String>| {
        if now != trouble {
            match &now {
                Some(t) => warn!("activity: {t}"),
                None => info!("activity: samples reach core again"),
            }
            trouble = now;
        }
    };
    while !STOPPING.load(Ordering::SeqCst) {
        let core = CORE.lock().unwrap_or_else(|e| e.into_inner()).clone();
        match core {
            None => {
                // A new core holds no token of the last one, and starts from collecting nothing.
                token = None;
                sampler = Sampler::default();
            }
            Some(core) => {
                if token.as_ref().is_some_and(|t| t.port != core.port) {
                    token = None;
                    sampler = Sampler::default();
                }
                if token.is_none() {
                    match core.mint("shell:activity", &["activity"]) {
                        Ok(m) => {
                            token = Some(Token {
                                port: core.port,
                                token: m.token,
                            });
                        }
                        Err(e) => say(Some(format!("no token: {e}"))),
                    }
                }
                if let Some(t) = &token
                    && let Some(body) = sampler.tick(now_ms(), steady_ms(), &mut Pc)
                {
                    match core.call_as(&t.token, "PUT", "/v1/activity/sample", &body) {
                        Ok((200, v)) => {
                            sampler.answered(v["collect"] == true, v["titles"] == true);
                            say(None);
                        }
                        Ok((401, _)) => {
                            // The token is gone (core restarted on the same port): mint again, and
                            // read nothing until the new core has answered.
                            token = None;
                            sampler = Sampler::default();
                            say(Some("the token was refused; minting another".into()));
                        }
                        Ok((status, v)) => {
                            sampler.retry();
                            say(Some(format!("core answered {status} {}", v["error"])));
                        }
                        Err(_) => {
                            sampler.retry();
                            say(Some("core can't be reached".into()));
                        }
                    }
                }
            }
        }
        let mut waited = Duration::ZERO;
        while waited < EVERY && !STOPPING.load(Ordering::SeqCst) {
            thread::sleep(TICK);
            waited += TICK;
        }
    }
    info!("activity: the sampler stopped");
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A PC that counts what was read, with made-up values.
    #[derive(Default)]
    struct FakePc {
        exe: Option<String>,
        locked: bool,
        idle: u64,
        title: Option<String>,
        reads: Vec<&'static str>,
    }

    impl Reader for FakePc {
        fn exe(&mut self) -> Option<String> {
            self.reads.push("exe");
            self.exe.clone()
        }
        fn locked(&mut self) -> bool {
            self.reads.push("locked");
            self.locked
        }
        fn idle_seconds(&mut self) -> u64 {
            self.reads.push("idle");
            self.idle
        }
        fn title(&mut self) -> Option<String> {
            self.reads.push("title");
            self.title.clone()
        }
    }

    fn pc() -> FakePc {
        FakePc {
            exe: Some("app-a.exe".into()),
            title: Some("Zorbulon notes".into()),
            ..FakePc::default()
        }
    }

    const T0: u64 = 1_772_442_000_000;
    const S: u64 = 15_000;

    /// A tick whose wall clock and steady clock agree.
    fn tick(s: &mut Sampler, ms: u64, pc: &mut FakePc) -> Option<Value> {
        s.tick(ms, ms, pc)
    }

    #[test]
    fn times_the_minute_by_the_steady_clock_when_the_wall_clock_steps_back() {
        let (mut s, mut pc) = (Sampler::default(), pc());
        assert!(s.tick(T0, 0, &mut pc).is_some());
        // The wall clock went back an hour; a minute still passed.
        assert!(s.tick(T0 - 3_600_000, 4 * S, &mut pc).is_some());
    }

    #[test]
    fn with_collect_false_it_reads_no_app_and_sends_only_the_minute_heartbeat() {
        let (mut s, mut pc) = (Sampler::default(), pc());
        let sent: Vec<_> = (0..9)
            .filter_map(|i| tick(&mut s, T0 + i * S, &mut pc))
            .collect();
        assert!(pc.reads.is_empty(), "read {:?}", pc.reads);
        assert_eq!(sent.len(), 3);
        assert_eq!(sent[0], json!({ "at": iso(T0) }));
        // Paused after collecting: from the next tick it reads nothing again.
        s.answered(true, true);
        assert!(tick(&mut s, T0 + 9 * S, &mut pc).is_some());
        s.answered(false, false);
        pc.reads.clear();
        let beats: Vec<_> = (10..20)
            .filter_map(|i| tick(&mut s, T0 + i * S, &mut pc))
            .collect();
        assert_eq!(beats.len(), 2);
        assert!(
            beats
                .iter()
                .all(|b| b.as_object().map(|o| o.len()) == Some(1))
        );
        assert!(pc.reads.is_empty(), "read {:?}", pc.reads);
    }

    #[test]
    fn collecting_it_sends_changes_and_a_full_sample_a_minute_with_a_title_only_when_asked() {
        let (mut s, mut pc) = (Sampler::default(), pc());
        s.answered(true, false);
        let first = tick(&mut s, T0, &mut pc).expect("the first sample goes at once");
        assert_eq!(
            first,
            json!({ "at": iso(T0), "locked": false, "idleSeconds": 0, "exe": "app-a.exe" })
        );
        assert!(!pc.reads.contains(&"title"));
        // Nothing changed: quiet until the minute is up, then a full sample.
        assert!(tick(&mut s, T0 + S, &mut pc).is_none());
        assert!(tick(&mut s, T0 + 2 * S, &mut pc).is_none());
        assert!(tick(&mut s, T0 + 3 * S, &mut pc).is_none());
        assert!(tick(&mut s, T0 + 4 * S, &mut pc).is_some_and(|b| b["exe"] == "app-a.exe"));
        // Another app goes at once.
        pc.exe = Some("app-b.exe".into());
        assert!(tick(&mut s, T0 + 5 * S, &mut pc).is_some_and(|b| b["exe"] == "app-b.exe"));
        // While the PC may be idle every read goes, and input back after it goes at once.
        pc.idle = 240;
        assert!(tick(&mut s, T0 + 6 * S, &mut pc).is_some_and(|b| b["idleSeconds"] == 240));
        pc.idle = 255;
        assert!(tick(&mut s, T0 + 7 * S, &mut pc).is_some_and(|b| b["idleSeconds"] == 255));
        pc.idle = 2;
        assert!(tick(&mut s, T0 + 8 * S, &mut pc).is_some_and(|b| b["idleSeconds"] == 2));
        // Titles on: the title rides along, but never from the lock screen.
        s.answered(true, true);
        pc.exe = Some("app-c.exe".into());
        let with = tick(&mut s, T0 + 11 * S, &mut pc).expect("another app");
        assert_eq!(with["title"], "Zorbulon notes");
        pc.locked = true;
        pc.reads.clear();
        let locked = tick(&mut s, T0 + 12 * S, &mut pc).expect("a lock");
        assert_eq!(locked["locked"], true);
        assert!(locked.get("exe").is_none() && locked.get("title").is_none());
        assert!(!pc.reads.contains(&"exe") && !pc.reads.contains(&"title"));
    }

    #[test]
    fn a_failed_send_goes_again_at_the_next_tick() {
        let (mut s, mut pc) = (Sampler::default(), pc());
        assert!(tick(&mut s, T0, &mut pc).is_some());
        s.retry();
        assert!(tick(&mut s, T0 + S, &mut pc).is_some());
    }

    #[test]
    fn writes_unix_ms_as_core_reads_times() {
        assert_eq!(iso(0), "1970-01-01T00:00:00.000Z");
        assert_eq!(iso(1_700_000_000_123), "2023-11-14T22:13:20.123Z");
        assert_eq!(iso(951_782_400_000), "2000-02-29T00:00:00.000Z");
    }
}
