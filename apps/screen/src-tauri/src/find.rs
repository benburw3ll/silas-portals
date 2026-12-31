// Finding the hub on the private network (Tailscale), so the owner never types its address. The
// app asks Tailscale's own command on this machine which machines are online, then asks each for
// /v1/health, at once and for a few seconds: one that answers as a hub is offered by name. No
// token and no code is sent while looking, and the log gets counts only, never a machine's name.
use crate::client::HubClient;
use crate::hub::Hub;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::io::Read;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};

/// How long Tailscale's command may take to answer.
const COMMAND_WAIT: Duration = Duration::from_secs(5);
/// How long one machine may take to answer /v1/health.
const HEALTH_WAIT: Duration = Duration::from_secs(3);
/// How many machines are asked at most: a home network has a handful.
const MOST: usize = 48;

/// What Tailscale's command said.
pub enum Said {
    NotInstalled,
    /// Installed, but no answer: its app is closed, or the command failed or took too long.
    Nothing,
    /// The output of `status --json`. It names the owner's machines, so it is never logged.
    Text(String),
}

/// Why the private network isn't on.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Off {
    /// Nobody is signed in.
    SignedOut,
    /// Switched off, or its app is closed.
    Stopped,
    /// This machine waits for an OK in the network's admin page.
    Approval,
}

#[derive(Debug, PartialEq)]
enum Network {
    NotInstalled,
    Off(Off),
    /// The machines that are online, by name.
    On(Vec<String>),
}

/// A machine that answered as a hub.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Found {
    /// What the owner knows it by, such as `hub`.
    pub name: String,
    /// Its address, such as `https://hub.example.ts.net`.
    pub address: String,
}

/// The one thing the pair window shows now.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "step", rename_all = "camelCase")]
pub enum Step {
    GetTailscale,
    TurnOn { why: Off },
    Looking,
    Found { hubs: Vec<Found> },
}

/// One look, with the count the log may hold.
pub struct Look {
    pub step: Step,
    pub online: usize,
}

/// Looks once: the machines Tailscale names, and `known`, the hub this app was set to before.
/// `is_hub` asks one address for /v1/health (`answers_as_a_hub`, or a test's).
pub fn look(said: &Said, known: Option<&Hub>, is_hub: &(dyn Fn(&Hub) -> bool + Sync)) -> Look {
    let network = read(said);
    let names: &[String] = match &network {
        Network::On(names) => names,
        _ => &[],
    };
    let online = names.len();
    let mut hubs: Vec<Hub> = known.cloned().into_iter().collect();
    for name in names {
        if let Ok(hub) = Hub::parse(&format!("https://{name}"))
            && !hubs.contains(&hub)
        {
            hubs.push(hub);
        }
    }
    let answers: Vec<bool> = thread::scope(|s| {
        let asked: Vec<_> = hubs.iter().map(|hub| s.spawn(|| is_hub(hub))).collect();
        asked
            .into_iter()
            .map(|a| a.join().unwrap_or(false))
            .collect()
    });
    let found: Vec<Found> = hubs
        .iter()
        .zip(answers)
        .filter(|(_, yes)| *yes)
        .map(|(hub, _)| Found {
            name: hub.name(),
            address: hub.origin(),
        })
        .collect();
    let step = match network {
        _ if !found.is_empty() => Step::Found { hubs: found },
        Network::NotInstalled => Step::GetTailscale,
        Network::Off(why) => Step::TurnOn { why },
        Network::On(_) => Step::Looking,
    };
    Look { step, online }
}

/// Whether the machine at `hub` answers /v1/health as a hub does. No token is sent.
pub fn answers_as_a_hub(hub: &Hub) -> bool {
    HubClient::with_wait(hub.clone(), HEALTH_WAIT)
        .health()
        .is_ok_and(|h| h.ok == Some(true) && h.api_version.is_some())
}

/// Reads `status --json`. Every field may be missing or of another shape in another version.
fn read(said: &Said) -> Network {
    let text = match said {
        Said::NotInstalled => return Network::NotInstalled,
        Said::Nothing => return Network::Off(Off::Stopped),
        Said::Text(text) => text,
    };
    let Ok(status) = serde_json::from_str::<Value>(text) else {
        return Network::Off(Off::Stopped);
    };
    match status["BackendState"].as_str() {
        Some("Running") | None => Network::On(machines(&status)),
        // On, and not connected yet: the next look tells.
        Some("Starting") => Network::On(Vec::new()),
        Some("NeedsLogin") => Network::Off(Off::SignedOut),
        Some("NeedsMachineAuth") => Network::Off(Off::Approval),
        Some(_) => Network::Off(Off::Stopped),
    }
}

/// The online machines of this machine's own network, Windows PCs first (the hub is one). A
/// machine of another network (one shared in, or a VPN company's exit node) is left out: it is
/// not the owner's, and a code typed for it would leave the owner's network.
fn machines(status: &Value) -> Vec<String> {
    let own = name_of(&status["Self"]);
    let Some((_, network)) = own.as_deref().and_then(|n| n.split_once('.')) else {
        return Vec::new();
    };
    let mut online: Vec<(bool, String)> = status["Peer"]
        .as_object()
        .into_iter()
        .flat_map(|peers| peers.values())
        .filter(|p| p["Online"].as_bool() == Some(true))
        .filter_map(|p| Some((p["OS"].as_str() != Some("windows"), name_of(p)?)))
        .filter(|(_, name)| name.split_once('.').is_some_and(|(_, net)| net == network))
        .collect();
    online.sort();
    online.truncate(MOST);
    online.into_iter().map(|(_, name)| name).collect()
}

/// A machine's private name without its last dot, or None when it has none that can be one.
fn name_of(machine: &Value) -> Option<String> {
    let name = machine["DNSName"].as_str()?.trim_end_matches('.');
    let plain = |c: char| c.is_ascii_alphanumeric() || c == '-' || c == '.';
    (!name.is_empty() && name.chars().all(plain)).then(|| name.to_ascii_lowercase())
}

/// Asks Tailscale's command on this machine. With several installed, the one that is on wins.
pub fn ask_tailscale() -> Said {
    let mut said = Said::NotInstalled;
    for command in commands().iter().filter(|c| c.is_file()) {
        let mut status = Command::new(command);
        // On a Mac the command is the app's own binary: this makes it the command line, never
        // the app. Only here: Tailscale's app, opened below, must not get it.
        status
            .args(["status", "--json"])
            .env("TAILSCALE_BE_CLI", "1");
        let Some((_, text)) = run(status, COMMAND_WAIT) else {
            if matches!(said, Said::NotInstalled) {
                said = Said::Nothing;
            }
            continue;
        };
        let text = Said::Text(text);
        if matches!(read(&text), Network::On(_)) {
            return text;
        }
        if !matches!(said, Said::Text(_)) {
            said = text;
        }
    }
    said
}

/// Where Tailscale's command may be: inside its app, or a command-line install.
fn commands() -> Vec<PathBuf> {
    if cfg!(target_os = "macos") {
        [
            "/Applications/Tailscale.app/Contents/MacOS/Tailscale",
            "/usr/local/bin/tailscale",
            "/opt/homebrew/bin/tailscale",
        ]
        .map(PathBuf::from)
        .into()
    } else {
        // Development only: the app is a Mac's.
        vec![on_windows("tailscale.exe")]
    }
}

fn on_windows(file: &str) -> PathBuf {
    let programs = std::env::var_os("ProgramFiles").unwrap_or_default();
    PathBuf::from(programs).join("Tailscale").join(file)
}

/// What the pair window's buttons may open outside the app. The page names one of these: it can
/// send no address of its own.
#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Outside {
    /// Tailscale's download page, in the browser.
    TailscaleDownload,
    /// Tailscale's own app.
    Tailscale,
}

/// The program and the fixed arguments that open it.
fn opener(what: Outside) -> (PathBuf, &'static [&'static str]) {
    let mac = cfg!(target_os = "macos");
    match what {
        Outside::TailscaleDownload if mac => (
            "/usr/bin/open".into(),
            &["https://tailscale.com/download/mac"],
        ),
        Outside::Tailscale if mac => ("/usr/bin/open".into(), &["-a", "Tailscale"]),
        Outside::TailscaleDownload => (
            "explorer.exe".into(),
            &["https://tailscale.com/download/windows"],
        ),
        Outside::Tailscale => (on_windows("tailscale-ipn.exe"), &[]),
    }
}

pub fn open(what: Outside) -> Result<(), String> {
    let (program, args) = opener(what);
    let mut command = Command::new(program);
    command.args(args);
    // Only macOS's `open` ends at once and says whether it worked.
    let opened = if cfg!(target_os = "macos") {
        run(command, COMMAND_WAIT).is_some_and(|(ok, _)| ok)
    } else {
        command.spawn().is_ok()
    };
    if opened {
        return Ok(());
    }
    Err(match what {
        Outside::TailscaleDownload => "The browser didn't open: go to tailscale.com/download.",
        Outside::Tailscale => "Tailscale's app didn't open from here: open it yourself.",
    }
    .into())
}

/// Runs a command with no shell: whether it ended well and what it printed, or None when it
/// can't start or isn't done after `wait` (it is ended then).
fn run(mut command: Command, wait: Duration) -> Option<(bool, String)> {
    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    let mut child = command.spawn().ok()?;
    let mut out = child.stdout.take()?;
    let (send, text) = mpsc::channel();
    thread::spawn(move || {
        let mut bytes = Vec::new();
        let _ = out.read_to_end(&mut bytes);
        let _ = send.send(String::from_utf8_lossy(&bytes).into_owned());
    });
    let started = Instant::now();
    let ended = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status.success()),
            Ok(None) if started.elapsed() < wait => thread::sleep(Duration::from_millis(25)),
            _ => break None,
        }
    };
    let Some(ok) = ended else {
        let _ = child.kill();
        let _ = child.wait();
        return None;
    };
    Some((ok, text.recv_timeout(Duration::from_secs(1)).ok()?))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::contract;
    use crate::testing::fake_hub;
    use std::sync::Mutex;

    /// A made-up `status --json`: this Mac, and one entry per (name, OS, online).
    fn status(state: &str, peers: &[(&str, &str, bool)]) -> Said {
        let peers: serde_json::Map<String, Value> = peers
            .iter()
            .enumerate()
            .map(|(i, (name, os, online))| {
                let peer = serde_json::json!({ "DNSName": name, "OS": os, "Online": online });
                (format!("nodekey:{i}"), peer)
            })
            .collect();
        Said::Text(
            serde_json::json!({
                "BackendState": state,
                "Self": { "DNSName": "laptop.example.ts.net.", "OS": "macOS", "Online": true },
                "Peer": peers,
            })
            .to_string(),
        )
    }

    fn found(names: &[&str]) -> Step {
        Step::Found {
            hubs: names
                .iter()
                .map(|n| Found {
                    name: (*n).into(),
                    address: format!("https://{n}.example.ts.net"),
                })
                .collect(),
        }
    }

    #[test]
    fn each_answer_of_tailscale_gives_the_one_thing_to_do_next() {
        let step = |said: Said| look(&said, None, &|_| false).step;
        assert_eq!(step(Said::NotInstalled), Step::GetTailscale);
        let why = Off::SignedOut;
        assert_eq!(step(status("NeedsLogin", &[])), Step::TurnOn { why });
        let why = Off::Approval;
        assert_eq!(step(status("NeedsMachineAuth", &[])), Step::TurnOn { why });
        let why = Off::Stopped;
        for off in [
            Said::Nothing,
            Said::Text("not json".into()),
            status("Stopped", &[]),
            status("NoState", &[]),
        ] {
            assert_eq!(step(off), Step::TurnOn { why });
        }
        assert_eq!(step(status("Starting", &[])), Step::Looking);
        // A machine is online and is no hub; and an answer with none of the fields.
        let peers = [("desk.example.ts.net.", "windows", true)];
        assert_eq!(step(status("Running", &peers)), Step::Looking);
        assert_eq!(step(Said::Text("{}".into())), Step::Looking);
    }

    #[test]
    fn one_hub_or_two_are_offered_by_name() {
        let said = status(
            "Running",
            &[
                ("phone.example.ts.net.", "iOS", true),
                ("spare.example.ts.net.", "windows", true),
                ("hub.example.ts.net.", "windows", true),
            ],
        );
        let one = look(&said, None, &|h| h.name() == "hub");
        assert_eq!((one.step, one.online), (found(&["hub"]), 3));
        let two = look(&said, None, &|h| h.name() != "phone");
        assert_eq!(two.step, found(&["hub", "spare"]));

        // The hub from before comes first, once, and is offered with no Tailscale command too.
        let known = Hub::parse("spare.example.ts.net").unwrap();
        let again = look(&said, Some(&known), &|h| h.name() != "phone");
        assert_eq!(again.step, found(&["spare", "hub"]));
        let alone = look(&Said::NotInstalled, Some(&known), &|_| true);
        assert_eq!(alone.step, found(&["spare"]));
    }

    #[test]
    fn only_online_machines_of_the_owners_own_network_are_asked() {
        let asked = Mutex::new(Vec::new());
        let peers = [
            ("hub.example.ts.net.", "windows", true),
            ("asleep.example.ts.net.", "windows", false),
            ("shared.stranger.ts.net.", "windows", true),
            ("exit-1.vpn.ts.net.", "linux", true),
            ("evil.example.test/x.example.ts.net.", "windows", true),
            ("", "windows", true),
        ];
        look(&status("Running", &peers), None, &|h| {
            asked.lock().unwrap().push(h.origin());
            false
        });
        assert_eq!(*asked.lock().unwrap(), ["https://hub.example.ts.net"]);
    }

    #[test]
    fn a_hub_is_found_by_its_health_and_another_machine_is_not_offered() {
        let (hub, hub_saw) = fake_hub(Box::new(|r| match r.path.as_str() {
            contract::HEALTH => (200, r#"{"ok":true,"apiVersion":1}"#.into()),
            _ => (404, String::new()),
        }));
        let (printer, _) = fake_hub(Box::new(|_| (200, "<h1>a printer</h1>".into())));
        let (other, _) = fake_hub(Box::new(|_| (200, r#"{"ok":true}"#.into())));
        let (down, _) = fake_hub(Box::new(|_| (502, String::new())));
        let peers = [
            ("hub.example.ts.net.", "windows", true),
            ("printer.example.ts.net.", "linux", true),
            ("nas.example.ts.net.", "linux", true),
            ("down.example.ts.net.", "windows", true),
        ];
        // Each private name stands for a fake on this machine.
        let seen = look(&status("Running", &peers), None, &|h| {
            answers_as_a_hub(match h.name().as_str() {
                "hub" => &hub,
                "printer" => &printer,
                "nas" => &other,
                _ => &down,
            })
        });
        assert_eq!(seen.step, found(&["hub"]));
        let saw = hub_saw.lock().unwrap();
        assert_eq!(saw.len(), 1);
        assert_eq!(
            (saw[0].method.as_str(), saw[0].path.as_str()),
            ("GET", contract::HEALTH)
        );
        assert_eq!((&saw[0].auth, saw[0].body.as_str()), (&None, ""));
    }

    #[test]
    fn a_command_that_hangs_is_ended_and_one_that_answers_is_read() {
        let command = |program: &str, args: &[&str]| {
            let mut command = Command::new(program);
            command.args(args);
            command
        };
        let (slow, quick) = if cfg!(windows) {
            (
                command("ping", &["-n", "20", "127.0.0.1"]),
                command("cmd", &["/c", "echo hi"]),
            )
        } else {
            (command("sleep", &["20"]), command("echo", &["hi"]))
        };
        let started = Instant::now();
        assert!(run(slow, Duration::from_millis(200)).is_none());
        assert!(started.elapsed() < Duration::from_secs(5));
        let (ok, text) = run(quick, COMMAND_WAIT).unwrap();
        assert_eq!((ok, text.trim()), (true, "hi"));
        assert!(run(command("no-such-program-zorbulon", &[]), COMMAND_WAIT).is_none());
    }

    #[test]
    fn the_page_can_open_only_tailscales_page_or_app() {
        for what in [Outside::TailscaleDownload, Outside::Tailscale] {
            for arg in opener(what).1.iter().filter(|a| a.contains("://")) {
                assert!(arg.starts_with("https://tailscale.com/"), "{arg}");
            }
        }
        let asked = |text: &str| serde_json::from_value::<Outside>(text.into());
        assert!(asked("tailscaleDownload").is_ok());
        assert!(asked("https://evil.example.test").is_err());
    }
}
