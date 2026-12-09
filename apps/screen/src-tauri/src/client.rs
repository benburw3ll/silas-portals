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
            .timeout_global(Some(Duration::from_secs(10)))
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
        let text = res.body_mut().read_to_string().unwrap_or_default();
        if ok.contains(&status) {
            return Ok(text);
        }
        let code = serde_json::from_str::<Refusal>(&text)
            .ok()
            .and_then(|r| r.error);
        Err(match status {
            401 => HubError::Unauthorized(code),
            429 => HubError::RateLimited,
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
        Self::json(&self.call(Method::Post(body), contract::PAIR, None, &[200, 201])?)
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
            &[200, 201],
        )?)
    }

    pub fn children(&self, token: &str) -> Result<TokenList, HubError> {
        Self::json(&self.call(Method::Get, contract::TOKENS, Some(token), &[200])?)
    }

    /// Revokes one child. One that is gone already (404) counts as revoked.
    pub fn revoke(&self, token: &str, id: &str) -> Result<(), HubError> {
        let path = contract::token_path(id);
        self.call(Method::Delete, &path, Some(token), &[200, 204, 404])
            .map(|_| ())
    }
}
