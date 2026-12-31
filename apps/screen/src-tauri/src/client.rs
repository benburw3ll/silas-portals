// HTTP to the hub, in Rust only: the device token never reaches a page. TLS is rustls with the
// Mozilla roots built in and certificate checks on; plain HTTP only to a loopback hub (hub.rs).
use crate::contract::{self, Health, Minted, PairAnswer, PairRequest, Refusal, TokenList, WhoAmI};
use crate::hub::Hub;
use std::time::Duration;
use ureq::{Agent, RequestBuilder};

#[derive(Debug, PartialEq)]
pub enum HubError {
    /// No answer: the network, the name, TLS or a timeout.
    Unreachable(String),
    /// 401: the token (or the pairing code) is no good.
    Unauthorized(Option<String>),
    /// 429.
    RateLimited,
    /// Any other answer the call didn't want.
    Refused(u16, Option<String>),
    /// An answer the app can't read.
    Unreadable(String),
}

impl HubError {
    /// What the owner reads for a refusal, by core's error code.
    pub fn plain(&self, hub: &Hub) -> String {
        let code = match self {
            HubError::Unreachable(_) => return format!("Can't reach the hub at {}.", hub.origin()),
            HubError::Unreadable(_) => {
                return "The hub's answer can't be read: update this app.".into();
            }
            HubError::RateLimited => {
                return "Too many tries. Wait a minute, then try again.".into();
            }
            HubError::Unauthorized(code) | HubError::Refused(_, code) => code.as_deref(),
        };
        match code {
            Some(contract::INVALID_CODE) => {
                "That code didn't work: it is wrong, used or expired. Make a new one on the hub."
                    .into()
            }
            Some(contract::TOO_MANY_ATTEMPTS) => {
                "Too many tries. Wait a minute, then try again.".into()
            }
            Some(contract::HUB_ONLY) => {
                "The hub refused: that token works only on the hub itself.".into()
            }
            Some(contract::FORBIDDEN_ORIGIN | contract::FORBIDDEN_SITE) => format!(
                "The hub refused this address: use its private name as set on the hub, not {}.",
                hub.origin()
            ),
            Some(contract::FORBIDDEN) => "The hub refused: this device may not do that.".into(),
            Some(contract::INVALID_REQUEST) => {
                "The hub didn't understand the request: check the code, or update this app.".into()
            }
            Some(contract::TOO_MANY) => {
                "This device holds too many window tokens: unpair it and pair it again.".into()
            }
            _ => format!("The hub refused: {self}."),
        }
    }
}

impl std::fmt::Display for HubError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            HubError::Unreachable(e) => write!(f, "no answer ({e})"),
            HubError::Unauthorized(code) => write!(f, "401 {}", code.as_deref().unwrap_or("")),
            HubError::RateLimited => write!(f, "429"),
            HubError::Refused(status, code) => {
                write!(f, "{status} {}", code.as_deref().unwrap_or(""))
            }
            HubError::Unreadable(e) => write!(f, "unreadable answer ({e})"),
        }
    }
}

pub struct HubClient {
    hub: Hub,
    agent: Agent,
}

enum Method {
    Get,
    Post(String),
    Delete,
}

fn with_token<B>(req: RequestBuilder<B>, token: Option<&str>) -> RequestBuilder<B> {
    match token {
        Some(t) => req.header("Authorization", format!("Bearer {t}")),
        None => req,
    }
}

impl HubClient {
    pub fn new(hub: Hub) -> HubClient {
        HubClient::with_wait(hub, Duration::from_secs(10))
    }

    /// A client that waits at most `wait` for each answer.
    pub fn with_wait(hub: Hub, wait: Duration) -> HubClient {
        // ring as rustls's provider, once for the process (Cargo.toml says why not aws-lc-rs).
        // rustls marks it deprecated only because ring has no post-quantum key exchange.
        #[allow(deprecated)]
        let _ = rustls::crypto::ring::default_provider().install_default();
        let agent: Agent = Agent::config_builder()
            .http_status_as_error(false)
            // A redirect could carry a token to another host: none are followed.
            .max_redirects(0)
            .max_redirects_will_error(false)
            .https_only(!hub.is_loopback())
            .timeout_global(Some(wait))
            .user_agent(concat!("SilasPortalsScreen/", env!("CARGO_PKG_VERSION")))
            .build()
            .into();
        HubClient { hub, agent }
    }

    pub fn hub(&self) -> &Hub {
        &self.hub
    }

    /// One request; the answer's status and body when it is one of `ok`.
    fn call(
        &self,
        method: Method,
        path: &str,
        token: Option<&str>,
        ok: &[u16],
    ) -> Result<String, HubError> {
        let url = self.hub.at(path);
        let sent = match method {
            Method::Get => with_token(self.agent.get(&url), token).call(),
            Method::Delete => with_token(self.agent.delete(&url), token).call(),
            Method::Post(body) => with_token(self.agent.post(&url), token)
                .header("Content-Type", "application/json")
                .send(body),
        };
        let mut res = sent.map_err(|e| HubError::Unreachable(e.to_string()))?;
        let status = res.status().as_u16();
        let read = res.body_mut().read_to_string();
        // A body cut off (the network, the timeout) is no answer, not an unreadable one: the
        // owner hears the hub can't be reached, not that this app needs an update.
        if ok.contains(&status) {
            return read.map_err(|e| HubError::Unreachable(e.to_string()));
        }
        // A refusal goes by its status, so a cut-off 401 still unpairs.
        let code = read
            .ok()
            .and_then(|text| serde_json::from_str::<Refusal>(&text).ok())
            .and_then(|r| r.error);
        Err(match status {
            401 => HubError::Unauthorized(code),
            429 => HubError::RateLimited,
            // Not the hub's own words: the private network answers for a hub that is down.
            502..=504 if code.is_none() => HubError::Unreachable(format!("{status}")),
            _ => HubError::Refused(status, code),
        })
    }

    fn json<T: serde::de::DeserializeOwned>(text: &str) -> Result<T, HubError> {
        serde_json::from_str(text).map_err(|e| HubError::Unreadable(e.to_string()))
    }

    pub fn health(&self) -> Result<Health, HubError> {
        Self::json(&self.call(Method::Get, contract::HEALTH, None, &[200])?)
    }

    pub fn pair(&self, code: &str) -> Result<PairAnswer, HubError> {
        let body = serde_json::to_string(&PairRequest {
            code,
            client: contract::CLIENT,
        })
        .map_err(|e| HubError::Unreadable(e.to_string()))?;
        Self::json(&self.call(Method::Post(body), contract::PAIR, None, contract::PAIR_OK)?)
    }

    pub fn whoami(&self, token: &str) -> Result<WhoAmI, HubError> {
        Self::json(&self.call(Method::Get, contract::WHOAMI, Some(token), &[200])?)
    }

    pub fn mint(&self, token: &str, scopes: &[String]) -> Result<Minted, HubError> {
        let body = serde_json::to_string(&contract::MintRequest {
            name: contract::CHILD_NAME,
            scopes,
        })
        .map_err(|e| HubError::Unreadable(e.to_string()))?;
        Self::json(&self.call(
            Method::Post(body),
            contract::TOKENS,
            Some(token),
            contract::MINT_OK,
        )?)
    }

    pub fn children(&self, token: &str) -> Result<TokenList, HubError> {
        Self::json(&self.call(Method::Get, contract::TOKENS, Some(token), &[200])?)
    }

    /// Revokes the device token itself (and with it its children).
    pub fn revoke_self(&self, token: &str) -> Result<(), HubError> {
        self.call(
            Method::Delete,
            contract::TOKEN_SELF,
            Some(token),
            contract::UNPAIR_OK,
        )
        .map(|_| ())
    }

    /// Revokes one child. One that is gone already (404) counts as revoked.
    pub fn revoke(&self, token: &str, id: &str) -> Result<(), HubError> {
        let path = contract::token_path(id);
        self.call(Method::Delete, &path, Some(token), contract::REVOKE_OK)
            .map(|_| ())
    }
}
