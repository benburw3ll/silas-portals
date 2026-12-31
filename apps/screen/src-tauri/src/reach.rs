// The hub's window is never blank. While the hub doesn't answer, or its page doesn't come up, a
// page of the app's own takes its place (pages/offline.html), and the hub's page comes back by
// itself once /v1/health answers. This file decides which of the two shows and when; main.rs
// opens the real windows, and the tests below note what would open.
use crate::client::HubClient;
use crate::session::{Child, OpenError};
use std::sync::mpsc::{Receiver, RecvTimeoutError};
use std::thread;
use std::time::{Duration, Instant};

/// How long after a try the hub is asked again.
pub const SOON: Duration = Duration::from_secs(3);
/// How often a wait looks up, to see whether anyone still waits.
const STEP: Duration = Duration::from_millis(250);

/// Why the app's own page shows.
#[derive(Clone, Debug, PartialEq)]
pub enum Why {
    /// The hub doesn't answer.
    Unreachable,
    /// The hub answers, and its page didn't come up.
    NoPage,
    /// The hub answers, and refused the window: what the owner reads.
    Refused(String),
}

/// The windows, and who waits for them.
pub trait Stage {
    /// A token for one hub window.
    fn child(&self) -> Result<Child, OpenError>;
    /// Shows the hub's page.
    fn hub(&self, child: Child);
    /// Shows the app's own page.
    fn own_page(&self, why: &Why);
    /// False once nobody waits: the window was closed, the device unpaired, another hub paired.
    fn wanted(&self) -> bool;
}

#[derive(Debug, PartialEq)]
pub enum End {
    Hub,
    NotPaired,
    Unpaired,
    GivenUp,
}

/// Shows the hub's page, with the app's own in its place for as long as the hub can't be
/// reached. `failed` starts with the app's own page: why, and how long before the next try.
/// `again` is the page's Try again.
pub fn bring(
    client: &HubClient,
    stage: &dyn Stage,
    again: &Receiver<()>,
    failed: Option<(Why, Duration)>,
) -> End {
    let mut failed = failed;
    loop {
        if let Some((why, wait)) = failed.take() {
            stage.own_page(&why);
            if !wait_for_the_hub(client, stage, again, wait) {
                return End::GivenUp;
            }
        }
        match stage.child() {
            Ok(child) => {
                stage.hub(child);
                return End::Hub;
            }
            Err(OpenError::NotPaired) => return End::NotPaired,
            Err(OpenError::Unpaired) => return End::Unpaired,
            Err(OpenError::Unreachable) => failed = Some((Why::Unreachable, SOON)),
            Err(OpenError::Other(e)) => failed = Some((Why::Refused(e), wait_after(3))),
        }
        if !stage.wanted() {
            return End::GivenUp;
        }
    }
}

/// Waits until the hub answers /v1/health: first after `wait` or a Try again, then every SOON.
/// False when nobody waits any more.
fn wait_for_the_hub(
    client: &HubClient,
    stage: &dyn Stage,
    again: &Receiver<()>,
    wait: Duration,
) -> bool {
    let mut wait = wait;
    loop {
        let started = Instant::now();
        while started.elapsed() < wait {
            if !stage.wanted() {
                return false;
            }
            match again.recv_timeout(STEP.min(wait)) {
                Ok(()) => break,
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => return false,
            }
        }
        if !stage.wanted() {
            return false;
        }
        if client.health().is_ok() {
            return true;
        }
        wait = SOON.min(wait);
    }
}

/// How long to wait before the hub's page is tried again when it failed `times` times in a row
/// with the hub answering: soon at first, then ever less often, so no window flickers for good.
pub fn wait_after(times: u32) -> Duration {
    match times {
        0 | 1 => SOON,
        2 => Duration::from_secs(15),
        _ => Duration::from_secs(60),
    }
}

/// How a page that was sent for ended up.
#[derive(Debug, PartialEq)]
pub enum Load {
    Up,
    /// Another page was sent for since, or the window is gone.
    Over,
    Failed(Why),
}

/// How often a page is looked at, how often the hub is asked, and when to give up.
pub struct Pace {
    pub look: Duration,
    pub ask: Duration,
    pub most: Duration,
}

pub const PACE: Pace = Pace {
    look: Duration::from_millis(300),
    ask: Duration::from_secs(2),
    most: Duration::from_secs(30),
};

/// Watches a page until it shows something of the hub's (`up`). Neither WebKit nor a proxy says
/// so by itself: a first load that finds nobody raises no event, and the private network's own
/// "502" counts as a finished page. So the page is looked at, and the hub asked (`answers`).
pub fn watch_page(
    pace: &Pace,
    up: impl Fn() -> bool,
    answers: impl Fn() -> bool,
    wanted: impl Fn() -> bool,
) -> Load {
    let started = Instant::now();
    let mut asked = started;
    loop {
        if !wanted() {
            return Load::Over;
        }
        if up() {
            return Load::Up;
        }
        if asked.elapsed() >= pace.ask {
            // It may have come up while the hub was slow to answer.
            if !answers() && !up() {
                return if wanted() {
                    Load::Failed(Why::Unreachable)
                } else {
                    Load::Over
                };
            }
            asked = Instant::now();
        }
        if started.elapsed() >= pace.most {
            return Load::Failed(Why::NoPage);
        }
        thread::sleep(pace.look);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::contract;
    use crate::hub::Hub;
    use crate::session;
    use crate::store::{MemoryStore, TokenStore};
    use crate::testing::{Answer, fake_hub, fake_hub_on, free_port};
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, Mutex, mpsc};

    /// What would open, in order.
    struct Notes {
        client: HubClient,
        store: MemoryStore,
        shown: Arc<Mutex<Vec<String>>>,
        wanted: Arc<AtomicBool>,
    }

    impl Stage for Notes {
        fn child(&self) -> Result<Child, OpenError> {
            session::mint_child(&self.client, &self.store)
        }
        fn hub(&self, child: Child) {
            self.shown.lock().unwrap().push(format!("hub {}", child.id));
        }
        fn own_page(&self, why: &Why) {
            self.shown.lock().unwrap().push(format!("own {why:?}"));
        }
        fn wanted(&self) -> bool {
            self.wanted.load(Ordering::SeqCst)
        }
    }

    fn notes(hub: &Hub) -> Notes {
        let store = MemoryStore::default();
        store.set("a-made-up-device-value").unwrap();
        Notes {
            client: HubClient::new(hub.clone()),
            store,
            shown: Arc::default(),
            wanted: Arc::new(AtomicBool::new(true)),
        }
    }

    fn a_hub() -> Answer {
        Box::new(|r| match (r.method.as_str(), r.path.as_str()) {
            ("GET", contract::HEALTH) => (200, r#"{"ok":true,"apiVersion":1}"#.into()),
            ("GET", contract::WHOAMI) => (
                200,
                r#"{"kind":"device","scopes":["plugin:*"],"apiVersion":1}"#.into(),
            ),
            ("POST", contract::TOKENS) => (201, r#"{"id":"c-1","token":"made-up"}"#.into()),
            _ => (404, String::new()),
        })
    }

    fn until(what: impl Fn() -> bool) -> bool {
        let started = Instant::now();
        while started.elapsed() < Duration::from_secs(20) {
            if what() {
                return true;
            }
            thread::sleep(Duration::from_millis(20));
        }
        false
    }

    #[test]
    fn a_hub_that_cant_be_reached_shows_the_apps_page_and_the_hubs_comes_back_when_it_answers() {
        // Nobody listens on this port yet.
        let port = free_port();
        let hub = Hub::parse(&format!("http://127.0.0.1:{port}")).unwrap();
        let stage = notes(&hub);
        let (shown, client) = (stage.shown.clone(), HubClient::new(hub));
        let (press, again) = mpsc::channel();
        let run = thread::spawn(move || bring(&client, &stage, &again, None));
        assert!(until(|| *shown.lock().unwrap() == ["own Unreachable"]));
        // Try again, with the hub still gone: the app's page stays, and nothing else opens.
        press.send(()).unwrap();
        thread::sleep(Duration::from_millis(300));
        assert_eq!(*shown.lock().unwrap(), ["own Unreachable"]);

        fake_hub_on(port, a_hub());
        assert_eq!(run.join().unwrap(), End::Hub);
        assert_eq!(*shown.lock().unwrap(), ["own Unreachable", "hub c-1"]);
    }

    #[test]
    fn a_closed_window_ends_the_wait_and_a_proxys_502_is_no_hub() {
        // The private network answers for a hub that is down.
        let (hub, _) = fake_hub(Box::new(|_| (502, String::new())));
        let stage = notes(&hub);
        let (shown, wanted) = (stage.shown.clone(), stage.wanted.clone());
        let client = HubClient::new(hub);
        let (_press, again) = mpsc::channel();
        let run = thread::spawn(move || bring(&client, &stage, &again, None));
        assert!(until(|| *shown.lock().unwrap() == ["own Unreachable"]));
        wanted.store(false, Ordering::SeqCst);
        assert_eq!(run.join().unwrap(), End::GivenUp);
    }

    #[test]
    fn a_page_is_up_only_when_it_shows_something_of_the_hubs() {
        let ms = Duration::from_millis;
        let pace = Pace {
            look: ms(5),
            ask: ms(20),
            most: ms(200),
        };
        let looks = Mutex::new(0);
        let third = || {
            *looks.lock().unwrap() += 1;
            *looks.lock().unwrap() > 3
        };
        assert_eq!(watch_page(&pace, third, || true, || true), Load::Up);
        assert_eq!(
            watch_page(&pace, || false, || false, || true),
            Load::Failed(Why::Unreachable)
        );
        assert_eq!(
            watch_page(&pace, || false, || true, || true),
            Load::Failed(Why::NoPage)
        );
        assert_eq!(watch_page(&pace, || false, || true, || false), Load::Over);
        assert!(wait_after(1) < wait_after(2) && wait_after(2) < wait_after(9));
    }
}
