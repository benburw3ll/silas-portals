// What the app does with the hub, apart from windows and menus: pair, check, mint and revoke the
// hub window's child token. Everything here runs off the main thread and is tested against a
// fake hub (tests below).
use crate::client::{HubClient, HubError};
use crate::contract::{self, Device};
use crate::hub::Hub;
use crate::store::TokenStore;

#[derive(Clone, Debug, PartialEq)]
pub enum Status {
    Connected,
    Unreachable,
    NotPaired,
    /// The hub answered 401 for the device token: the store has been cleared.
    Unpaired,
    /// The hub speaks another API version than this app.
    WrongApi(i64),
}

impl Status {
    /// The menu's first line.
    pub fn line(&self) -> String {
        match self {
            Status::Connected => "Hub: connected".into(),
            Status::Unreachable => "Hub: unreachable".into(),
            Status::NotPaired | Status::Unpaired => "Not paired".into(),
            Status::WrongApi(v) => format!(
                "Hub: API version {v}, this app needs {}: update one of them",
                contract::API_VERSION
            ),
        }
    }

    pub fn paired(&self) -> bool {
        !matches!(self, Status::NotPaired | Status::Unpaired)
    }
}

/// What the page is told after a pairing: the device's name, never its token.
pub fn pair(hub: &Hub, code: &str, store: &dyn TokenStore) -> Result<Device, String> {
    let code = code.trim();
    if code.is_empty() {
        return Err("Type the pairing code the hub shows.".into());
    }
    let answer = HubClient::new(hub.clone()).pair(code).map_err(|e| {
        crate::log::line(&format!("pair: {e}"));
        e.plain(hub)
    })?;
    if answer.token.is_empty() {
        return Err("The hub's answer had no token.".into());
    }
    store.set(&answer.token)?;
    Ok(answer.device)
}

/// Health first (no token), then whoami with the device token. A 401 clears the store.
pub fn check(client: &HubClient, store: &dyn TokenStore) -> Status {
    let token = match store.get() {
        Ok(Some(t)) => t,
        Ok(None) => return Status::NotPaired,
        Err(e) => {
            crate::log::line(&format!("check: {e}"));
            return Status::NotPaired;
        }
    };
    match client.health() {
        Ok(h) if h.api_version.is_some_and(|v| v != contract::API_VERSION) => {
            return Status::WrongApi(h.api_version.unwrap_or_default());
        }
        Ok(_) => {}
        Err(e) => {
            crate::log::line(&format!("health: {e}"));
            return Status::Unreachable;
        }
    }
    match client.whoami(&token) {
        Ok(w) => match w.api_version {
            Some(v) if v != contract::API_VERSION => Status::WrongApi(v),
            _ => Status::Connected,
        },
        Err(HubError::Unauthorized(_)) => unpaired(store),
        Err(e) => {
            crate::log::line(&format!("whoami: {e}"));
            Status::Unreachable
        }
    }
}

fn unpaired(store: &dyn TokenStore) -> Status {
    crate::log::line("the hub refused the device token: unpaired");
    if let Err(e) = store.clear() {
        crate::log::line(&format!("unpair: {e}"));
    }
    Status::Unpaired
}

/// A hub window's token and what goes in its `__WB__`.
pub struct Child {
    pub id: String,
    pub token: String,
    pub api_version: i64,
}

pub enum OpenError {
    NotPaired,
    Unpaired,
    Other(String),
}

/// Mints a child token for one hub window, with the device's own scopes.
pub fn mint_child(client: &HubClient, store: &dyn TokenStore) -> Result<Child, OpenError> {
    let token = store
        .get()
        .map_err(OpenError::Other)?
        .ok_or(OpenError::NotPaired)?;
    let refused = |e: HubError| match e {
        HubError::Unauthorized(_) => {
            unpaired(store);
            OpenError::Unpaired
        }
        other => {
            crate::log::line(&format!("window token: {other}"));
            OpenError::Other(other.plain(client.hub()))
        }
    };
    let me = client.whoami(&token).map_err(refused)?;
    if me.kind != "device" {
        return Err(OpenError::Other(
            "The stored token is not a device token.".into(),
        ));
    }
    let minted = client.mint(&token, &me.scopes).map_err(refused)?;
    Ok(Child {
        id: minted.id,
        token: minted.token,
        api_version: me.api_version.unwrap_or(contract::API_VERSION),
    })
}

/// Unpair this device: the hub revokes the device token, then the app forgets it. When the hub
/// can't be told, the app still forgets it and says where the owner revokes it.
pub fn unpair_device(client: &HubClient, store: &dyn TokenStore) -> Result<(), String> {
    let told = match store.get() {
        Ok(Some(token)) => match client.revoke_self(&token) {
            // A 401: the hub has revoked it already.
            Ok(()) | Err(HubError::Unauthorized(_)) => Ok(()),
            Err(e) => {
                crate::log::line(&format!("unpair: {e}"));
                Err(
                    "This device is forgotten here, but the hub could not be told: \
                     revoke it on the hub, in Settings → Devices."
                        .into(),
                )
            }
        },
        _ => Ok(()),
    };
    store.clear()?;
    told
}

/// Revokes one window's token; whether the hub took it.
pub fn revoke_child(client: &HubClient, store: &dyn TokenStore, id: &str) -> bool {
    let Ok(Some(token)) = store.get() else {
        return false;
    };
    match client.revoke(&token, id) {
        Ok(()) => true,
        Err(e) => {
            crate::log::line(&format!("revoke a window token: {e}"));
            false
        }
    }
}

/// Revokes the hub-window tokens an earlier run left (a crash, a forced quit), all but `keep`
/// (the open window's). How many went.
pub fn revoke_leftovers(client: &HubClient, store: &dyn TokenStore, keep: Option<&str>) -> usize {
    let Ok(Some(token)) = store.get() else {
        return 0;
    };
    let Ok(list) = client.children(&token) else {
        return 0;
    };
    list.tokens
        .iter()
        .filter(|t| t.name == contract::CHILD_NAME && Some(t.id.as_str()) != keep)
        .filter(|t| client.revoke(&token, &t.id).is_ok())
        .count()
}

/// The script the hub window runs before the page's own, in the main frame only.
pub fn boot_script(hub: &Hub, child: &Child) -> String {
    let boot = serde_json::json!({
        "coreUrl": hub.origin(),
        "token": child.token,
        "apiVersion": child.api_version,
        // The hub's page runs on a screen, not on the hub itself.
        "screen": true,
    });
    // Only in a document of the hub's own origin, even if the navigation lock ever missed.
    let origin = serde_json::Value::String(hub.origin());
    format!(
        "if (location.origin === {origin}) window.{} = Object.freeze({boot});",
        contract::BOOT_GLOBAL
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::MemoryStore;
    use std::io::{BufRead, BufReader, Read, Write};
    use std::net::TcpListener;
    use std::sync::{Arc, Mutex};
    use std::thread;

    /// One request the fake hub took: method, path, the Authorization header and the body.
    #[derive(Debug, Clone)]
    struct Seen {
        method: String,
        path: String,
        auth: Option<String>,
        body: String,
    }

    type Answer = Box<dyn Fn(&Seen) -> (u16, String) + Send + Sync>;

    /// A hub on 127.0.0.1 answering each request with `answer`, and what it saw.
    fn fake_hub(answer: Answer) -> (Hub, Arc<Mutex<Vec<Seen>>>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let seen = Arc::new(Mutex::new(Vec::new()));
        let kept = seen.clone();
        thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { continue };
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut first = String::new();
                if reader.read_line(&mut first).is_err() {
                    continue;
                }
                let mut parts = first.split_whitespace();
                let method = parts.next().unwrap_or("").to_string();
                let path = parts.next().unwrap_or("").to_string();
                let (mut len, mut auth) = (0usize, None);
                loop {
                    let mut line = String::new();
                    if reader.read_line(&mut line).unwrap_or(0) == 0 || line == "\r\n" {
                        break;
                    }
                    let (name, value) = line.split_once(':').unwrap_or((&line, ""));
                    let value = value.trim().to_string();
                    match name.to_ascii_lowercase().as_str() {
                        "content-length" => len = value.parse().unwrap_or(0),
                        "authorization" => auth = Some(value),
                        _ => {}
                    }
                }
                let mut body = vec![0; len];
                let _ = reader.read_exact(&mut body);
                let req = Seen {
                    method,
                    path,
                    auth,
                    body: String::from_utf8_lossy(&body).into(),
                };
                let (status, text) = answer(&req);
                kept.lock().unwrap().push(req);
                let _ = write!(
                    stream,
                    "HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{text}",
                    text.len()
                );
            }
        });
        let hub = Hub::parse(&format!("http://127.0.0.1:{port}")).unwrap();
        (hub, seen)
    }

    // Test values only, built from parts so no scanner takes them for real ones.
    fn device_value() -> String {
        ["dev", "ice", "-zorbulon-1"].concat()
    }

    fn child_value() -> String {
        ["chi", "ld", "-zorbulon-2"].concat()
    }

    fn bearer(value: &str) -> Option<String> {
        Some(format!("Bearer {value}"))
    }

    #[test]
    fn pairing_keeps_the_token_in_the_store_and_returns_only_the_device() {
        let (hub, seen) = fake_hub(Box::new(|r| match r.path.as_str() {
            contract::PAIR => (
                200,
                serde_json::json!({
                    "device": { "id": "d-1", "name": "Zorbulon's laptop" },
                    "scopes": ["plugin:*"],
                    "expiresAt": "2099-01-01T00:00:00Z",
                    "token": device_value(),
                })
                .to_string(),
            ),
            _ => (404, String::new()),
        }));
        let store = MemoryStore::default();
        let device = pair(&hub, " 123-456 ", &store).unwrap();
        assert_eq!(device.name, "Zorbulon's laptop");
        assert_eq!(store.get().unwrap(), Some(device_value()));
        let seen = seen.lock().unwrap();
        assert_eq!(seen[0].method, "POST");
        let sent: serde_json::Value = serde_json::from_str(&seen[0].body).unwrap();
        assert_eq!(
            sent,
            serde_json::json!({ "code": "123-456", "client": "shell" })
        );
        assert_eq!(seen[0].auth, None);
    }

    #[test]
    fn a_refused_code_stores_nothing_and_says_why() {
        let (hub, _) = fake_hub(Box::new(|_| (401, r#"{"error":"invalid_code"}"#.into())));
        let store = MemoryStore::default();
        let e = pair(&hub, "123-456", &store).unwrap_err();
        assert!(e.contains("expired"), "{e}");
        assert_eq!(store.get().unwrap(), None);
        let (hub, _) = fake_hub(Box::new(|_| {
            (429, r#"{"error":"too_many_attempts"}"#.into())
        }));
        assert!(
            pair(&hub, "123-456", &store)
                .unwrap_err()
                .contains("Too many")
        );
    }

    #[test]
    fn a_pairing_answer_cut_off_mid_body_says_the_hub_cant_be_reached() {
        // One answer: a 200 that promises 200 bytes, sends 10 and closes.
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        thread::spawn(move || {
            let Ok((mut stream, _)) = listener.accept() else {
                return;
            };
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut len = 0usize;
            loop {
                let mut line = String::new();
                if reader.read_line(&mut line).unwrap_or(0) == 0 || line == "\r\n" {
                    break;
                }
                if let Some((name, value)) = line.split_once(':')
                    && name.eq_ignore_ascii_case("content-length")
                {
                    len = value.trim().parse().unwrap_or(0);
                }
            }
            let mut body = vec![0; len];
            let _ = reader.read_exact(&mut body);
            let _ = write!(
                stream,
                "HTTP/1.1 200 X\r\nContent-Type: application/json\r\nContent-Length: 200\r\n\r\n{{\"device\":"
            );
        });
        let hub = Hub::parse(&format!("http://127.0.0.1:{port}")).unwrap();
        let store = MemoryStore::default();
        let e = pair(&hub, "123-456", &store).unwrap_err();
        assert!(e.starts_with("Can't reach the hub"), "{e}");
        assert_eq!(store.get().unwrap(), None);
    }

    #[test]
    fn a_401_for_the_device_token_unpairs_the_app() {
        let (hub, _) = fake_hub(Box::new(|r| match r.path.as_str() {
            contract::HEALTH => (200, r#"{"ok":true,"apiVersion":1}"#.into()),
            _ => (401, r#"{"error":"revoked"}"#.into()),
        }));
        let store = MemoryStore::default();
        store.set(&device_value()).unwrap();
        let client = HubClient::new(hub);
        assert_eq!(check(&client, &store), Status::Unpaired);
        assert_eq!(store.get().unwrap(), None);
        assert_eq!(check(&client, &store), Status::NotPaired);
    }

    #[test]
    fn the_status_says_connected_unreachable_or_another_api() {
        let (hub, _) = fake_hub(Box::new(|r| match r.path.as_str() {
            contract::HEALTH => (200, r#"{"ok":true,"apiVersion":1}"#.into()),
            _ => (
                200,
                r#"{"kind":"device","scopes":["plugin:*"],"apiVersion":1}"#.into(),
            ),
        }));
        let store = MemoryStore::default();
        store.set(&device_value()).unwrap();
        assert_eq!(check(&HubClient::new(hub), &store), Status::Connected);

        let (hub, _) = fake_hub(Box::new(|_| (200, r#"{"ok":true,"apiVersion":2}"#.into())));
        let status = check(&HubClient::new(hub), &store);
        assert_eq!(status, Status::WrongApi(2));
        assert!(status.line().contains("API version 2"));

        // Nobody listens on the port the dropped listener had.
        let port = TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        let gone = Hub::parse(&format!("127.0.0.1:{port}")).unwrap();
        assert_eq!(check(&HubClient::new(gone), &store), Status::Unreachable);
        assert_eq!(store.get().unwrap(), Some(device_value()));
    }

    #[test]
    fn a_window_token_is_minted_and_revoked_with_the_device_token() {
        let (hub, seen) = fake_hub(Box::new(|r| {
            match (r.method.as_str(), r.path.as_str()) {
            ("GET", contract::WHOAMI) => (
                200,
                r#"{"kind":"device","device":{"id":"d-1","name":"x"},"scopes":["plugin:*"],"apiVersion":1}"#.into(),
            ),
            ("POST", contract::TOKENS) => (
                201,
                serde_json::json!({ "id": "c-9", "token": child_value() }).to_string(),
            ),
            ("GET", contract::TOKENS) => (
                200,
                r#"{"tokens":[{"id":"c-1","name":"screen:hub"},{"id":"c-2","name":"other"},{"id":"c-3","name":"screen:hub"}]}"#
                    .into(),
            ),
            ("DELETE", _) => (204, String::new()),
            _ => (404, String::new()),
        }
        }));
        let store = MemoryStore::default();
        store.set(&device_value()).unwrap();
        let client = HubClient::new(hub.clone());
        let Ok(child) = mint_child(&client, &store) else {
            panic!("no child token")
        };
        assert_eq!(
            (child.id.as_str(), child.token.as_str()),
            ("c-9", child_value().as_str())
        );
        let script = boot_script(&hub, &child);
        let guard = format!(
            "if (location.origin === \"{}\") window.__WB__ = Object.freeze(",
            hub.origin()
        );
        assert!(script.starts_with(&guard), "{script}");
        let boot: serde_json::Value =
            serde_json::from_str(script.trim_start_matches(&guard).trim_end_matches(");")).unwrap();
        assert_eq!(boot["coreUrl"], hub.origin());
        assert_eq!(boot["apiVersion"], 1);
        assert_eq!(boot["screen"], true);
        assert!(!script.contains(&device_value()));

        revoke_child(&client, &store, "c-9");
        assert_eq!(revoke_leftovers(&client, &store, Some("c-3")), 1);

        let seen = seen.lock().unwrap();
        assert!(seen.iter().all(|r| r.auth == bearer(&device_value())));
        let mint = seen.iter().find(|r| r.method == "POST").unwrap();
        let sent: serde_json::Value = serde_json::from_str(&mint.body).unwrap();
        assert_eq!(
            sent,
            serde_json::json!({ "name": "screen:hub", "scopes": ["plugin:*"] })
        );
        let deleted: Vec<&str> = seen
            .iter()
            .filter(|r| r.method == "DELETE")
            .map(|r| r.path.as_str())
            .collect();
        assert_eq!(deleted, ["/v1/auth/tokens/c-9", "/v1/auth/tokens/c-1"]);
    }

    #[test]
    fn unpair_tells_the_hub_then_forgets_the_token() {
        let (hub, seen) = fake_hub(Box::new(|r| match (r.method.as_str(), r.path.as_str()) {
            ("DELETE", contract::TOKEN_SELF) => (204, String::new()),
            _ => (404, String::new()),
        }));
        let store = MemoryStore::default();
        store.set(&device_value()).unwrap();
        assert_eq!(unpair_device(&HubClient::new(hub), &store), Ok(()));
        assert_eq!(store.get().unwrap(), None);
        let seen = seen.lock().unwrap();
        assert_eq!(
            (seen[0].method.as_str(), seen[0].path.as_str()),
            ("DELETE", "/v1/auth/tokens/self")
        );
        assert_eq!(seen[0].auth, bearer(&device_value()));
    }

    #[test]
    fn unpair_forgets_the_token_even_when_the_hub_is_unreachable() {
        let port = TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        let gone = Hub::parse(&format!("127.0.0.1:{port}")).unwrap();
        let store = MemoryStore::default();
        store.set(&device_value()).unwrap();
        let said = unpair_device(&HubClient::new(gone), &store).unwrap_err();
        assert!(said.contains("Settings → Devices"), "{said}");
        assert_eq!(store.get().unwrap(), None);
    }

    /// The whole flow against a running core's screens listener, with the app's own client and
    /// session code and the memory store. Ignored by default; `pnpm screen real-hub` runs it with
    /// SILAS_SCREEN_TEST_HUB (such as http://127.0.0.1:<screensPort>) and SILAS_SCREEN_TEST_CODE
    /// (a code from `cli devices pair <name>`). It prints no token.
    #[test]
    #[ignore = "needs a running core: SILAS_SCREEN_TEST_HUB and SILAS_SCREEN_TEST_CODE"]
    fn real_hub() {
        let var = |name: &str| std::env::var(name).unwrap_or_else(|_| panic!("set {name}"));
        let hub = Hub::parse(&var("SILAS_SCREEN_TEST_HUB")).unwrap();
        let store = MemoryStore::default();
        let device = pair(&hub, &var("SILAS_SCREEN_TEST_CODE"), &store).unwrap();
        println!("paired as {}", device.name);

        let client = HubClient::new(hub.clone());
        let held = store.get().unwrap().expect("a device token in the store");
        let me = client.whoami(&held).unwrap();
        assert_eq!(me.kind, "device");
        assert_eq!(me.device.map(|d| d.id), Some(device.id));
        assert_eq!(check(&client, &store), Status::Connected);

        let Ok(child) = mint_child(&client, &store) else {
            panic!("no window token")
        };
        assert_eq!(client.whoami(&child.token).unwrap().kind, "child");
        let listed = client.children(&held).unwrap();
        assert!(
            listed
                .tokens
                .iter()
                .any(|t| t.id == child.id && t.name == contract::CHILD_NAME)
        );

        assert!(revoke_child(&client, &store, &child.id));
        assert!(matches!(
            client.whoami(&child.token),
            Err(HubError::Unauthorized(_))
        ));
        println!("minted, listed and revoked a window token");
    }
}
