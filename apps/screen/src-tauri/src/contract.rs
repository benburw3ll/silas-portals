// The hub's side of the contract, in one place: every route, field and name the app sends or
// reads. Core owns the shapes (the screens listener, ADR-0019); when they move, this file moves
// with them and nothing else should need to.
use serde::{Deserialize, Serialize};

/// The core API this app speaks. `/v1/health` and `/v1/auth/whoami` say the hub's.
pub const API_VERSION: i64 = 1;

/// No token.
pub const HEALTH: &str = "/v1/health";
/// No token: a pairing code for the device token.
pub const PAIR: &str = "/v1/pair";
/// Who a token is: the device token or one of its children.
pub const WHOAMI: &str = "/v1/auth/whoami";
/// The device's child tokens: POST mints one, GET lists them.
pub const TOKENS: &str = "/v1/auth/tokens";

/// One child token's path, for DELETE.
pub fn token_path(id: &str) -> String {
    format!("{TOKENS}/{id}")
}

/// The page the hub window opens.
pub const HUB_PAGE: &str = "/hub.html";

/// What the app calls itself when it pairs.
pub const CLIENT: &str = "shell";

/// The name of the child token each hub window gets. The app revokes leftovers by this name.
pub const CHILD_NAME: &str = "screen:hub";

/// What the page script reads: `window.__WB__` (apps/ui/src/boot.ts).
pub const BOOT_GLOBAL: &str = "__WB__";

#[derive(Serialize)]
pub struct PairRequest<'a> {
    pub code: &'a str,
    pub client: &'a str,
}

#[derive(Deserialize, Debug, Clone, PartialEq)]
pub struct Device {
    pub id: String,
    pub name: String,
}

/// `{ device: { id, name }, scopes, expiresAt, token }`: the app reads the device and the token
/// (the scopes come from whoami when a window token is minted).
#[derive(Deserialize)]
pub struct PairAnswer {
    pub device: Device,
    pub token: String,
}

#[derive(Deserialize)]
pub struct Health {
    #[serde(rename = "apiVersion")]
    pub api_version: Option<i64>,
}

/// `{ kind: "device" | "child", device, scopes, apiVersion }`: the device itself is not read.
#[derive(Deserialize)]
pub struct WhoAmI {
    pub kind: String,
    #[serde(default)]
    pub scopes: Vec<String>,
    #[serde(rename = "apiVersion")]
    pub api_version: Option<i64>,
}

#[derive(Serialize)]
pub struct MintRequest<'a> {
    pub name: &'a str,
    pub scopes: &'a [String],
}

#[derive(Deserialize)]
pub struct Minted {
    pub id: String,
    pub token: String,
}

#[derive(Deserialize)]
pub struct TokenList {
    pub tokens: Vec<TokenEntry>,
}

#[derive(Deserialize)]
pub struct TokenEntry {
    pub id: String,
    pub name: String,
}

/// The error code in a refusal's body, such as `{ "error": "code_expired" }`.
#[derive(Deserialize)]
pub struct Refusal {
    pub error: Option<String>,
}
