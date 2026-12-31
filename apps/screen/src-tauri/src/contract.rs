// The hub's side of the contract, in one place: every route, field, status and error code the
// app sends or reads. Core owns the shapes (apps/core/README.md, "Screens: pairing and the screens
// listener"; routes/pair.ts and routes/auth.ts); when they move, this file moves with them.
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

/// DELETE with the device token as bearer: the hub revokes the device itself and its children
/// (204). The menu's Unpair this device.
pub const TOKEN_SELF: &str = "/v1/auth/tokens/self";
pub const UNPAIR_OK: &[u16] = &[204];

/// One child token's path, for DELETE.
pub fn token_path(id: &str) -> String {
    format!("{TOKENS}/{id}")
}

/// The page the hub window opens.
pub const HUB_PAGE: &str = "/hub.html";

/// The page a pairing link opens: `https://<hub>/pair#ABCD-EFGH`, the code in its fragment.
pub const PAIR_PAGE: &str = "/pair";

/// The element every page of the hub draws in (apps/ui/*.html): something in it means it is up.
pub const PAGE_ROOT: &str = "root";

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

/// 200 `{ device: { id, name }, scopes, expiresAt, token }` (the token only for `client: "shell"`):
/// the app reads the device and the token; the scopes come from whoami when a window token is
/// minted.
#[derive(Deserialize)]
pub struct PairAnswer {
    pub device: Device,
    pub token: String,
}

/// The screens listener answers only its status and `apiVersion`: the app reads nothing else.
#[derive(Deserialize)]
pub struct Health {
    pub ok: Option<bool>,
    #[serde(rename = "apiVersion")]
    pub api_version: Option<i64>,
}

/// `{ id, name, scopes, ephemeral, kind: "api" | "device" | "child", device: { id, name } | null,
/// expiresAt, apiVersion }`.
#[derive(Deserialize)]
pub struct WhoAmI {
    pub kind: String,
    /// Read by the real-hub test only.
    #[allow(dead_code)]
    pub device: Option<Device>,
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

/// 201: the child, with its `token` (and `name`, `scopes`, `kind`, which the app does not read).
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

/// The error code in a refusal's body, such as `{ "error": "invalid_code" }`.
#[derive(Deserialize)]
pub struct Refusal {
    pub error: Option<String>,
}

/// A wrong, used or expired pairing code (401).
pub const INVALID_CODE: &str = "invalid_code";
/// Past 10 pairing tries a minute, or 30 failed credentials (429).
pub const TOO_MANY_ATTEMPTS: &str = "too_many_attempts";
/// An admin or API token on the screens listener (403): this address is the hub's screens port,
/// and such a token works only on the hub itself.
pub const HUB_ONLY: &str = "hub_only";
/// The cookie request came from another site (403).
pub const FORBIDDEN_SITE: &str = "forbidden_site";
/// A scope the token doesn't cover, or a browser asking for a token (403).
pub const FORBIDDEN: &str = "forbidden";
/// The Host or Origin is not the hub's private name (403).
pub const FORBIDDEN_ORIGIN: &str = "forbidden_origin";
/// A malformed body (400).
pub const INVALID_REQUEST: &str = "invalid_request";
/// A device holds 50 window tokens at most (409).
pub const TOO_MANY: &str = "too_many";

/// The answers each call wants.
pub const PAIR_OK: &[u16] = &[200];
pub const MINT_OK: &[u16] = &[201];
/// 404 too: a child that is gone already counts as revoked.
pub const REVOKE_OK: &[u16] = &[204, 404];
