// Talking to core over loopback HTTP: its health, the plugin list, window tokens and the UI's
// files. HTTP/1.0 with one request per connection, so a response is never chunked and ends when
// the socket closes. Errors name the request, never the token.
use std::collections::BTreeMap;
use std::io::{Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpStream};
use std::path::Path;
use std::time::Duration;

use serde_json::{Value, json};

use crate::layout::Monitor;
use crate::layout::scene::console::{KEPT_MAX_H, KEPT_MAX_W, KEPT_SIZE_MAX, MAX_KEPT, MAX_TILES};
use crate::win::random;

/// The most an answer may weigh; core's largest UI file is well under 1 MB.
const MAX_ANSWER: u64 = 64 * 1024 * 1024;

/// What core writes to <home>\core.json once it listens (apps/core/src/core-file.ts).
pub struct CoreFile {
    pub port: u16,
    pub pid: u32,
    pub api_version: i64,
}

pub fn read_core_file(path: &Path) -> Option<CoreFile> {
    let v: Value = serde_json::from_str(&std::fs::read_to_string(path).ok()?).ok()?;
    Some(CoreFile {
        port: u16::try_from(v["port"].as_u64()?).ok()?,
        pid: u32::try_from(v["pid"].as_u64()?).ok()?,
        api_version: v["apiVersion"].as_i64()?,
    })
}

/// A running core, and the shell's admin token for it (the bootstrap token).
#[derive(Clone)]
pub struct Core {
    pub port: u16,
    pub api_version: i64,
    token: String,
}

/// A token core made for one window.
pub struct Minted {
    pub id: String,
    pub token: String,
}

/// One file of the UI core serves (apps/core/src/http/ui.ts), proven to come from this core.
pub struct UiFile {
    pub status: u16,
    pub content_type: String,
    pub cache_control: String,
    /// Core's content security policy for a page; empty for other files.
    pub csp: String,
    pub body: Vec<u8>,
}

pub struct Plugin {
    pub id: String,
    pub widget: bool,
}

impl Core {
    pub fn new(port: u16, api_version: i64, token: String) -> Core {
        Core {
            port,
            api_version,
            token,
        }
    }

    pub fn url(&self) -> String {
        format!("http://127.0.0.1:{}", self.port)
    }

    pub fn healthy(&self) -> bool {
        matches!(request(self.port, "GET", "/v1/health", None, None), Ok((200, v)) if v["ok"] == true)
    }

    /// The plugins core loaded, and which have a widget window.
    pub fn plugins(&self) -> Result<Vec<Plugin>, String> {
        let v = self.call("GET", "/v1/plugins", None, 200)?;
        let list = v["plugins"]
            .as_array()
            .ok_or("GET /v1/plugins: no plugin list")?;
        Ok(list
            .iter()
            .filter_map(|p| {
                Some(Plugin {
                    id: p["id"].as_str()?.to_string(),
                    widget: p["widget"] == true,
                })
            })
            .collect())
    }

    /// A token for one window, kept in core's memory only: it ends with this core.
    pub fn mint(&self, name: &str, scopes: &[&str]) -> Result<Minted, String> {
        let body = json!({ "name": name, "scopes": scopes, "ephemeral": true });
        let v = self.call("POST", "/v1/auth/tokens", Some(&body), 201)?;
        match (v["id"].as_str(), v["token"].as_str()) {
            (Some(id), Some(token)) => Ok(Minted {
                id: id.into(),
                token: token.into(),
            }),
            _ => Err("POST /v1/auth/tokens: no token in the answer".into()),
        }
    }

    /// The names of the tokens core holds now, such as `window:hub` (the self-test: a closed
    /// window's token is gone).
    pub fn token_names(&self) -> Result<Vec<String>, String> {
        let v = self.call("GET", "/v1/auth/tokens", None, 200)?;
        Ok(v["tokens"]
            .as_array()
            .ok_or("GET /v1/auth/tokens: no list")?
            .iter()
            .filter_map(|t| t["name"].as_str().map(String::from))
            .collect())
    }

    /// Revokes the token with id `id`. Its error names no id (the request's path carries it), so
    /// a log line about a failed revoke never shows one (#855).
    pub fn revoke(&self, id: &str) -> Result<(), String> {
        let path = format!("/v1/auth/tokens/{id}");
        self.call("DELETE", &path, None, 204)
            .map(|_| ())
            .map_err(|e| e.replace(&path, "/v1/auth/tokens/<id>"))
    }

    /// The scene's settings and the hotkeys (apps/core/src/http/routes/layout.ts).
    pub fn layout(&self) -> Result<Layout, String> {
        let v = self.call("GET", "/v1/layout", None, 200)?;
        Ok(Layout {
            scene: SceneSettings {
                portal_sizes: read_portal_sizes(&v["portalSizes"]),
                ..read_scene(&v["scene"])
            },
            bar_keys: v["hotkeys"]["bar"].as_str().map(String::from),
            finding_keys: v["hotkeys"]["finding"].as_str().map(String::from),
        })
    }

    /// Tells core whether each hotkey registered (#504): "ok", or "taken" by another app; the
    /// finding box's (#505) only when core has its keys.
    pub fn report_hotkeys(
        &self,
        bar: &str,
        toggle: &str,
        finding: Option<&str>,
    ) -> Result<(), String> {
        let mut body = json!({ "bar": bar, "toggle": toggle });
        if let Some(finding) = finding {
            body["finding"] = json!(finding);
        }
        self.call("PUT", "/v1/layout/hotkeys/status", Some(&body), 200)
            .map(|_| ())
    }

    /// Saves a finding from the box (#505): its words, and the capture as a base64 PNG. Its id,
    /// and whether core kept the capture.
    pub fn save_finding(&self, text: &str, png: Option<&[u8]>) -> Result<(i64, bool), String> {
        let mut body = json!({ "text": text });
        if let Some(png) = png {
            body["capture"] = json!(base64(png));
        }
        let v = self.call("POST", "/v1/findings", Some(&body), 201)?;
        let f = &v["finding"];
        match f["id"].as_i64() {
            Some(id) => Ok((id, f["hasCapture"] == true)),
            None => Err("POST /v1/findings: no id in the answer".into()),
        }
    }

    /// Deletes a finding and its capture (the self-test's own, #505).
    pub fn delete_finding(&self, id: i64) -> Result<(), String> {
        self.call("DELETE", &format!("/v1/findings/{id}"), None, 200)
            .map(|_| ())
    }

    /// Tells core the monitors there are now (logical pixels; keys are hashes, nothing else
    /// about a monitor goes), so the hub can list them. Moves nothing.
    pub fn save_monitors(&self, setup: &str, monitors: &[Monitor]) -> Result<(), String> {
        let list: Vec<Value> = monitors
            .iter()
            .map(|m| {
                let logical = |v: i32| (f64::from(v) / m.scale * 100.0).round() / 100.0;
                json!({
                    "key": m.key,
                    "primary": m.primary,
                    "work": { "w": logical(m.work.width), "h": logical(m.work.height) },
                    "scale": m.scale,
                })
            })
            .collect();
        let body = json!({ "setup": setup, "monitors": list });
        self.call("PUT", "/v1/layout/monitors", Some(&body), 200)
            .map(|_| ())
    }
}

/// GET /v1/layout's answer.
pub struct Layout {
    pub scene: SceneSettings,
    /// The command bar's keys (#504), as the global shortcut parses them; None from an older core.
    pub bar_keys: Option<String>,
    /// The finding box's keys (#505); None from a core before them.
    pub finding_keys: Option<String>,
}

/// The desktop scene's settings (#387, apps/core/src/layout/settings.ts), as far as the shell
/// places windows from them. The mode, the gate's style and its sizes are not read: the scene in
/// the console is the only desktop (ADR-0039), whatever mode and style core has saved.
#[derive(Clone, Debug, PartialEq)]
pub struct SceneSettings {
    /// The gate monitor's key; None for the primary.
    pub gate_monitor: Option<String>,
    /// The glance tiles core answers (ADR-0040: the portals on and not kept, in the portal order),
    /// at most MAX_TILES. The shell keeps no order or filter of its own.
    pub slots: usize,
    /// The portal each slot's chosen view is of, in the slots' order (None: an empty slot), so the
    /// shell knows which portal a slot may open under it (#472).
    pub slot_portals: Vec<Option<String>>,
    /// The card view each slot shows (ADR-0032), in the slots' order (None: not a card), as core
    /// derives it from the manifests of the portals that are on: the shell opens a slot window for
    /// each, and never reads a manifest itself.
    pub slot_cards: Vec<Option<String>>,
    /// The portal order (the belt's saved order, ADR-0039), as core sends it, at most 12.
    pub belt: Vec<String>,
    /// The portals whose bodies are kept open beside the console (#700), in core's order (the
    /// portal order, ADR-0040), already filtered by core to the portals on with a widget; at most
    /// MAX_KEPT.
    pub kept: Vec<String>,
    /// Where the owner put a kept body (#949): its top-left in logical px from the gate
    /// monitor's work area's top-left, for kept portals only. Empty from an older core.
    pub places: BTreeMap<String, (f64, f64)>,
    /// A kept portal's own largest size (#949), for those whose manifest asks, within
    /// KEPT_MAX_W..KEPT_SIZE_MAX; the others keep KEPT_MAX_W by KEPT_MAX_H. Empty from an older
    /// core.
    pub sizes: BTreeMap<String, (f64, f64)>,
    /// Each portal's sizes on the desktop (ADR-0069, decision 6), from GET /v1/layout's
    /// `portalSizes` beside the scene part (read_portal_sizes). Empty from an older core.
    #[allow(dead_code)] // The grown console and the grid read it (#1268, #1269).
    pub portal_sizes: BTreeMap<String, PortalSize>,
}

/// A portal's sizes on the desktop (ADR-0069, decision 6), its manifest's `sizes` as core answers
/// them, in logical px: the compact body's least width (the pane and a kept body), the pane the
/// wide body asks for while the console is grown, and its tile's width in grid columns.
#[derive(Clone, Copy, Debug, PartialEq)]
#[allow(dead_code)] // The grown console and the grid read it (#1268, #1269).
pub struct PortalSize {
    pub compact: f64,
    pub wide: (f64, f64),
    pub tile: u8,
}

/// The bounds a manifest's `sizes` are held to (packages/sdk/src/manifest.ts, SIZES_COMPACT and
/// SIZES_WIDE): the shell reads nothing past them.
const COMPACT_WIDTH: (f64, f64) = (280.0, 656.0);
const WIDE_LEAST: (f64, f64) = (656.0, 632.0);
const WIDE_MOST: (f64, f64) = (1600.0, 1000.0);

/// GET /v1/layout's `portalSizes`: `{ "<portal>": { "compact": n, "wide": { "width": n,
/// "height": n }, "tile": 1 | 2 } }`. Each number is finite or the entry is left out, and read
/// within the manifest's bounds; the tile is 1 unless it is exactly 2. Anything but an object (an
/// older core sends none) reads as no sizes.
pub(crate) fn read_portal_sizes(v: &Value) -> BTreeMap<String, PortalSize> {
    let Some(map) = v.as_object() else {
        return BTreeMap::new();
    };
    let num = |v: &Value| v.as_f64().filter(|n| n.is_finite());
    map.iter()
        .filter_map(|(id, p)| {
            let compact = num(&p["compact"])?.clamp(COMPACT_WIDTH.0, COMPACT_WIDTH.1);
            let wide = (
                num(&p["wide"]["width"])?.clamp(WIDE_LEAST.0, WIDE_MOST.0),
                num(&p["wide"]["height"])?.clamp(WIDE_LEAST.1, WIDE_MOST.1),
            );
            let tile = if p["tile"] == 2 { 2 } else { 1 };
            let size = PortalSize {
                compact,
                wide,
                tile,
            };
            Some((id.clone(), size))
        })
        .collect()
}

impl Default for SceneSettings {
    fn default() -> SceneSettings {
        read_scene(&Value::Null)
    }
}

/// A map of portal to two numbers (`{ "<portal>": { "<a>": n, "<b>": n } }`), for the `ids`
/// given only, each pair both finite; anything else is left out.
fn read_pairs(v: &Value, (a, b): (&str, &str), ids: &[String]) -> BTreeMap<String, (f64, f64)> {
    let Some(map) = v.as_object() else {
        return BTreeMap::new();
    };
    map.iter()
        .filter(|(id, _)| ids.iter().any(|k| k == *id))
        .filter_map(|(id, p)| {
            let (x, y) = (p[a].as_f64()?, p[b].as_f64()?);
            (x.is_finite() && y.is_finite()).then(|| (id.clone(), (x, y)))
        })
        .collect()
}

/// The places of a kept part (`kept.places`, or the place route's answer), for the `kept` ids.
pub(crate) fn read_places(v: &Value, kept: &[String]) -> BTreeMap<String, (f64, f64)> {
    read_pairs(v, ("x", "y"), kept)
}

/// The scene part of GET /v1/layout's answer, as the shell reads it.
pub(crate) fn read_scene(v: &Value) -> SceneSettings {
    let gate = &v["gate"];
    let kept: Vec<String> = v["kept"]["ids"]
        .as_array()
        .map(|ids| {
            let mut kept: Vec<String> = Vec::new();
            for id in ids.iter().filter_map(Value::as_str) {
                if kept.len() < MAX_KEPT && !kept.iter().any(|k| k == id) {
                    kept.push(id.to_string());
                }
            }
            kept
        })
        .unwrap_or_default();
    let (lo, hi) = ((KEPT_MAX_W, KEPT_MAX_H), KEPT_SIZE_MAX);
    let sizes = read_pairs(&v["kept"]["sizes"], ("width", "height"), &kept)
        .into_iter()
        .map(|(id, (w, h))| (id, (w.clamp(lo.0, hi.0), h.clamp(lo.1, hi.1))))
        .collect();
    SceneSettings {
        places: read_places(&v["kept"]["places"], &kept),
        sizes,
        // Beside the scene part, not in it: layout() reads them.
        portal_sizes: BTreeMap::new(),
        gate_monitor: gate["monitor"]
            .as_str()
            .filter(|k| *k != "primary")
            .map(String::from),
        slots: v["slots"]["count"]
            .as_u64()
            .unwrap_or(3)
            .min(MAX_TILES as u64) as usize,
        slot_portals: v["slots"]["views"]
            .as_array()
            .map(|views| {
                views
                    .iter()
                    .take(MAX_TILES)
                    .map(|v| v["portal"].as_str().map(String::from))
                    .collect()
            })
            .unwrap_or_default(),
        slot_cards: v["slots"]["views"]
            .as_array()
            .map(|views| {
                views
                    .iter()
                    .take(MAX_TILES)
                    .enumerate()
                    .map(|(i, view)| {
                        // Only where core says so: an older core's answer has no cards at all.
                        (v["cards"][i] == true)
                            .then(|| view["view"].as_str().map(String::from))
                            .flatten()
                    })
                    .collect()
            })
            .unwrap_or_default(),
        belt: v["belt"]["order"]
            .as_array()
            .map(|ids| {
                ids.iter()
                    .filter_map(|id| id.as_str().map(String::from))
                    .take(12)
                    .collect()
            })
            .unwrap_or_default(),
        kept,
    }
}

impl Core {
    /// The slots' chosen views (PATCH /v1/layout/scene/slots), for the self-test's slotCard stage on
    /// its throwaway home only: the owner chooses a slot's view in the hub.
    pub fn save_slot_views(&self, views: &Value) -> Result<(), String> {
        self.call(
            "PATCH",
            "/v1/layout/scene/slots",
            Some(&json!({ "views": views })),
            200,
        )
        .map(|_| ())
    }

    /// Shows a portal on the desktop `off`, at a `glance` (its first glance view) or `full`, as the
    /// hub's Desktop page does (PUT /v1/layout/<portal>/desktop, ADR-0040). For the self-test's
    /// console stage on its throwaway home only: the owner chooses in the hub.
    pub fn save_desktop(&self, widget: &str, show: &str) -> Result<(), String> {
        let path = format!("/v1/layout/{widget}/desktop");
        self.call("PUT", &path, Some(&json!({ "show": show })), 200)
            .map(|_| ())
    }

    /// Keeps a portal's body open beside the console, or lets it go (#700): core adds or removes
    /// this one id and refuses an unknown portal and a seventh. Answers the kept ids after.
    pub fn save_kept(&self, widget: &str, kept: bool) -> Result<Vec<String>, String> {
        let path = format!("/v1/layout/{widget}/kept");
        let v = self.call("PUT", &path, Some(&json!({ "kept": kept })), 200)?;
        Ok(read_scene(&json!({ "kept": v["kept"] })).kept)
    }

    /// Saves where the owner put a kept body (#949), in whole logical px from the gate monitor's
    /// work area's top-left, or forgets it (`None`: the flow places it again). Core refuses a
    /// portal that is not kept (409) or unknown (404). Answers every place after, unfiltered.
    pub fn save_place(
        &self,
        widget: &str,
        place: Option<(f64, f64)>,
    ) -> Result<BTreeMap<String, (f64, f64)>, String> {
        let path = format!("/v1/layout/{widget}/kept/place");
        let body = match place {
            Some((x, y)) => json!({ "place": { "x": x.round() as i64, "y": y.round() as i64 } }),
            None => json!({ "place": null }),
        };
        let v = self.call("PUT", &path, Some(&body), 200)?;
        let ids: Vec<String> = v["places"]
            .as_object()
            .map(|m| m.keys().cloned().collect())
            .unwrap_or_default();
        Ok(read_places(&v["places"], &ids))
    }

    /// A file of the UI by its path ("/widget.html"), checked to come from this core: the request
    /// carries a fresh nonce, and core signs its answer with the bootstrap token this shell gave it
    /// (ui_proof). Something else listening on core's port can't, so its answer is an error.
    pub fn ui_file(&self, path: &str) -> Result<UiFile, String> {
        if !path.starts_with('/') || path.bytes().any(|b| b <= b' ' || b == 0x7f) {
            return Err("not a path core serves".into());
        }
        let nonce = random::nonce();
        let req = format!(
            "GET {path} HTTP/1.0\r\nHost: 127.0.0.1:{}\r\nX-Silas-Nonce: {nonce}\r\n\r\n",
            self.port
        );
        let raw = exchange(self.port, req.as_bytes()).map_err(|e| format!("GET {path}: {e}"))?;
        let (status, headers, body) =
            split_response(&raw).map_err(|e| format!("GET {path}: {e}"))?;
        let header = |name: &str| {
            headers
                .iter()
                .find(|(n, _)| n.eq_ignore_ascii_case(name))
                .map_or(String::new(), |(_, v)| v.clone())
        };
        let file = UiFile {
            status,
            content_type: header("content-type"),
            cache_control: header("cache-control"),
            csp: header("content-security-policy"),
            body: body.to_vec(),
        };
        let proof = header("x-silas-proof");
        if proof.is_empty() || !random::same(&proof, &ui_proof(&self.token, &nonce, path, &file)) {
            return Err(format!(
                "GET {path}: the answer isn't signed by this shell's core"
            ));
        }
        Ok(file)
    }

    /// A request under another token than the shell's admin one (the PC activity sampler's own,
    /// activity.rs): its status and answer, whatever the status.
    pub fn call_as(
        &self,
        token: &str,
        method: &str,
        path: &str,
        body: &Value,
    ) -> Result<(u16, Value), String> {
        request(self.port, method, path, Some(token), Some(body))
            .map_err(|e| format!("{method} {path}: {e}"))
    }

    fn call(
        &self,
        method: &str,
        path: &str,
        body: Option<&Value>,
        ok: u16,
    ) -> Result<Value, String> {
        match request(self.port, method, path, Some(&self.token), body) {
            Ok((status, v)) if status == ok => Ok(v),
            Ok((status, v)) => Err(format!("{method} {path}: {status} {}", v["error"])),
            Err(e) => Err(format!("{method} {path}: {e}")),
        }
    }
}

/// Standard base64 with padding, for a capture in a JSON body.
fn base64(data: &[u8]) -> String {
    const ABC: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
    for chunk in data.chunks(3) {
        let at = |i: usize| u32::from(chunk.get(i).copied().unwrap_or(0));
        let n = (at(0) << 16) | (at(1) << 8) | at(2);
        for i in 0..4 {
            if i <= chunk.len() {
                out.push(char::from(ABC[(n >> (18 - 6 * i)) as usize & 63]));
            } else {
                out.push('=');
            }
        }
    }
    out
}

fn request(
    port: u16,
    method: &str,
    path: &str,
    token: Option<&str>,
    body: Option<&Value>,
) -> Result<(u16, Value), String> {
    let body = body.map(Value::to_string).unwrap_or_default();
    // Core accepts only this Host (apps/core/src/http/middleware/host-origin.ts).
    let mut req = format!("{method} {path} HTTP/1.0\r\nHost: 127.0.0.1:{port}\r\n");
    if let Some(token) = token {
        req.push_str(&format!("Authorization: Bearer {token}\r\n"));
    }
    if !body.is_empty() {
        req.push_str(&format!(
            "Content-Type: application/json\r\nContent-Length: {}\r\n",
            body.len()
        ));
    }
    req.push_str("\r\n");
    req.push_str(&body);
    parse_response(&exchange(port, req.as_bytes())?)
}

/// Sends one request on a connection of its own and reads the whole answer.
fn exchange(port: u16, req: &[u8]) -> Result<Vec<u8>, String> {
    let addr = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
    let mut stream =
        TcpStream::connect_timeout(&addr, Duration::from_secs(2)).map_err(|e| e.to_string())?;
    let timeout = Some(Duration::from_secs(10));
    stream
        .set_read_timeout(timeout)
        .map_err(|e| e.to_string())?;
    stream
        .set_write_timeout(timeout)
        .map_err(|e| e.to_string())?;
    stream.write_all(req).map_err(|e| e.to_string())?;
    let mut raw = Vec::new();
    stream
        .take(MAX_ANSWER)
        .read_to_end(&mut raw)
        .map_err(|e| e.to_string())?;
    Ok(raw)
}

/// What core signs for a UI file (apps/core/src/http/ui.ts, uiProof), in hex.
pub fn ui_proof(key: &str, nonce: &str, path: &str, f: &UiFile) -> String {
    let mut message = format!(
        "silas-ui/1\n{nonce}\n{path}\n{}\n{}\n{}\n{}\n",
        f.status, f.content_type, f.cache_control, f.csp
    )
    .into_bytes();
    message.extend_from_slice(&f.body);
    random::hmac_sha256_hex(key.as_bytes(), &message)
}

type Headers = Vec<(String, String)>;

/// An answer's status, headers and body, as bytes. A body shorter than its Content-Length (cut
/// off) is an error, and so is a chunked one, which core never sends to HTTP/1.0.
fn split_response(raw: &[u8]) -> Result<(u16, Headers, &[u8]), String> {
    let end = raw
        .windows(4)
        .position(|w| w == b"\r\n\r\n")
        .ok_or("the answer has no end of headers")?;
    let head = std::str::from_utf8(&raw[..end]).map_err(|_| "the headers aren't UTF-8")?;
    let body = &raw[end + 4..];
    let mut lines = head.split("\r\n");
    let status = lines
        .next()
        .and_then(|l| l.split(' ').nth(1))
        .and_then(|s| s.parse().ok())
        .ok_or("the answer has no status")?;
    let headers: Headers = lines
        .filter_map(|l| l.split_once(':'))
        .map(|(n, v)| (n.trim().to_string(), v.trim().to_string()))
        .collect();
    let named = |name: &str| {
        headers
            .iter()
            .find(|(n, _)| n.eq_ignore_ascii_case(name))
            .map(|(_, v)| v.as_str())
    };
    if named("transfer-encoding").is_some() {
        return Err("the answer is chunked".into());
    }
    if let Some(length) = named("content-length") {
        let length: usize = length.parse().map_err(|_| "a bad Content-Length")?;
        if body.len() != length {
            return Err(format!("{} of {length} bytes arrived", body.len()));
        }
    }
    Ok((status, headers, body))
}

fn parse_response(raw: &[u8]) -> Result<(u16, Value), String> {
    let text = std::str::from_utf8(raw).map_err(|_| "the answer isn't UTF-8")?;
    let (head, body) = text
        .split_once("\r\n\r\n")
        .ok_or("the answer has no end of headers")?;
    let status = head
        .split(' ')
        .nth(1)
        .and_then(|s| s.parse().ok())
        .ok_or("the answer has no status")?;
    let value = if body.trim().is_empty() {
        Value::Null
    } else {
        serde_json::from_str(body).map_err(|_| format!("{status} with a body that isn't JSON"))?
    };
    Ok((status, value))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;
    use std::thread;

    #[test]
    fn parses_answers() {
        let ok =
            b"HTTP/1.1 201 Created\r\ncontent-type: application/json\r\n\r\n{\"id\":\"tok_1\"}";
        assert_eq!(parse_response(ok).unwrap(), (201, json!({ "id": "tok_1" })));
        assert_eq!(
            parse_response(b"HTTP/1.1 204 No Content\r\n\r\n").unwrap(),
            (204, Value::Null)
        );
        assert!(parse_response(b"HTTP/1.1 200 OK\r\n\r\nnot json").is_err());
        assert!(parse_response(b"garbage").is_err());
    }

    /// One request against a stand-in core: what it receives, and what the client makes of it.
    fn round_trip(answer: &'static str, run: impl FnOnce(Core) + Send + 'static) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let client = thread::spawn(move || run(Core::new(port, 1, "wb_secret".into())));
        let (mut conn, _) = listener.accept().unwrap();
        let mut buf = [0u8; 4096];
        let n = conn.read(&mut buf).unwrap();
        conn.write_all(answer.as_bytes()).unwrap();
        drop(conn);
        client.join().unwrap();
        String::from_utf8_lossy(&buf[..n]).into_owned()
    }

    #[test]
    fn base64_as_core_reads_it() {
        assert_eq!(base64(b"M"), "TQ==");
        assert_eq!(base64(b"Ma"), "TWE=");
        assert_eq!(base64(b"Man"), "TWFu");
        assert_eq!(base64(&[0x89, 0x50, 0x4e, 0x47, 0xff]), "iVBOR/8=");
        assert_eq!(base64(b""), "");
    }

    #[test]
    fn calls_as_another_token_never_the_admin_one() {
        let answer = "HTTP/1.1 200 OK\r\n\r\n{\"collect\":false,\"titles\":false}";
        let sent = round_trip(answer, |core| {
            let body = json!({ "at": "2026-03-02T09:00:00.000Z" });
            let (status, v) = core
                .call_as("wb_sampler", "PUT", "/v1/activity/sample", &body)
                .unwrap();
            assert_eq!((status, v["collect"].as_bool()), (200, Some(false)));
        });
        assert!(sent.starts_with("PUT /v1/activity/sample HTTP/1.0\r\n"));
        assert!(sent.contains("\r\nAuthorization: Bearer wb_sampler\r\n"));
        assert!(!sent.contains("wb_secret"));
    }

    #[test]
    fn mints_ephemeral_tokens_with_the_admin_token() {
        let answer = "HTTP/1.1 201 Created\r\n\r\n{\"id\":\"tok_1\",\"token\":\"wb_window\"}";
        let sent = round_trip(answer, |core| {
            let minted = core.mint("window:usage", &["plugin:usage"]).unwrap();
            assert_eq!(
                (minted.id.as_str(), minted.token.as_str()),
                ("tok_1", "wb_window")
            );
        });
        assert!(sent.starts_with("POST /v1/auth/tokens HTTP/1.0\r\n"));
        assert!(sent.contains("\r\nAuthorization: Bearer wb_secret\r\n"));
        assert!(sent.contains("\r\nHost: 127.0.0.1:"));
        assert!(
            sent.ends_with(r#"{"ephemeral":true,"name":"window:usage","scopes":["plugin:usage"]}"#)
        );
    }

    #[test]
    fn a_failed_revoke_says_so_without_the_tokens_id() {
        let answer = "HTTP/1.1 404 Not Found\r\n\r\n{\"error\":\"not_found\"}";
        let sent = round_trip(answer, |core| {
            let e = core.revoke("zorbulon-7").unwrap_err();
            assert_eq!(e, "DELETE /v1/auth/tokens/<id>: 404 \"not_found\"");
        });
        assert!(sent.starts_with("DELETE /v1/auth/tokens/zorbulon-7 HTTP/1.0\r\n"));
    }

    #[test]
    fn reads_the_layout_and_ignores_the_widget_windows_rows() {
        // The widget windows' rows core still sends for older readers (ADR-0039) are not read,
        // and an answer without a scene reads as the defaults.
        let answer = concat!(
            "HTTP/1.1 200 OK\r\n\r\n",
            r#"{"widgets":[{"widget":"example","locked":false,"positions":[]}],"#,
            r#""dock":{"edge":"left"},"hotkeys":{"bar":"Super+Shift+Space"}}"#
        );
        let sent = round_trip(answer, |core| {
            let read = core.layout().unwrap();
            assert_eq!(read.scene, SceneSettings::default());
            assert_eq!(read.bar_keys.as_deref(), Some("Super+Shift+Space"));
        });
        assert!(sent.starts_with("GET /v1/layout HTTP/1.0\r\n"));
    }

    #[test]
    fn reads_the_scene_and_keeps_it_in_bounds() {
        let answer = concat!(
            "HTTP/1.1 200 OK\r\n\r\n",
            r#"{"widgets":[],"scene":{"mode":"scene","gate":{"monitor":"zorbulon","#,
            r#""corner":"bottom-left","idleSize":9000,"entryScale":1.2},"#,
            r#""belt":{"limit":2,"order":["example","usage"]},"#,
            r#""slots":{"count":2,"views":[null,{"portal":"example","view":"today"}]},"#,
            r#""cards":[false,false]}}"#
        );
        round_trip(answer, |core| {
            let s = core.layout().unwrap().scene;
            assert_eq!(s.gate_monitor.as_deref(), Some("zorbulon"));
            assert_eq!(s.slots, 2);
            assert_eq!(s.belt, ["example", "usage"]);
            assert_eq!(s.slot_portals, [None, Some("example".to_string())]);
            assert_eq!(s.slot_cards, [None, None]);
        });
    }

    #[test]
    fn reads_a_saved_door_classic_or_unknown_style_as_the_console() {
        let read = |gate: &str| {
            read_scene(
                &serde_json::from_str(&format!(
                    r#"{{"mode":"scene","gate":{gate},"belt":{{"limit":2,"order":["example"]}}}}"#
                ))
                .unwrap(),
            )
        };
        // The console's own word, and no style at all, as a newer core sends them.
        let console = read(r#"{"style":"console","monitor":"zorbulon"}"#);
        assert_eq!(console, read(r#"{"monitor":"zorbulon"}"#));
        assert_eq!(console.gate_monitor.as_deref(), Some("zorbulon"));
        // A saved door or classic gate, with the sizes only they had, and a style no shell knows:
        // each reads exactly as the console, nothing of theirs kept.
        for gate in [
            r#"{"style":"door","doorScale":1.2,"monitor":"zorbulon"}"#,
            r#"{"style":"classic","idleSize":900,"entryScale":1.5,"monitor":"zorbulon"}"#,
            r#"{"style":"zorbulon","monitor":"zorbulon"}"#,
        ] {
            assert_eq!(read(gate), console, "{gate}");
        }
    }

    #[test]
    fn reads_a_card_slot_only_where_core_names_one() {
        let answer = concat!(
            "HTTP/1.1 200 OK\r\n\r\n",
            r#"{"widgets":[],"scene":{"mode":"scene","slots":{"count":3,"views":["#,
            r#"{"portal":"example","view":"tally"},{"portal":"example","view":"tally"},null]},"#,
            r#""cards":[true,false,true]}}"#
        );
        round_trip(answer, |core| {
            let s = core.layout().unwrap().scene;
            // The second names the same view, but core did not say it is a card there.
            assert_eq!(s.slot_cards, [Some("tally".to_string()), None, None]);
        });
    }

    #[test]
    fn reports_monitors_in_logical_pixels_and_only_their_keys() {
        let m = Monitor {
            key: "k1".into(),
            primary: true,
            bounds: crate::layout::Rect {
                x: 0,
                y: 0,
                width: 3000,
                height: 2000,
            },
            work: crate::layout::Rect {
                x: 0,
                y: 0,
                width: 3000,
                height: 1925,
            },
            scale: 1.5,
        };
        let sent = round_trip("HTTP/1.1 200 OK\r\n\r\n{}", move |core| {
            core.save_monitors("s1", &[m]).unwrap();
        });
        assert!(sent.starts_with("PUT /v1/layout/monitors HTTP/1.0\r\n"));
        assert!(sent.ends_with(
            r#"{"monitors":[{"key":"k1","primary":true,"scale":1.5,"work":{"h":1283.33,"w":2000.0}}],"setup":"s1"}"#
        ));
    }

    #[test]
    fn signs_ui_files_as_core_does() {
        // The same inputs give this proof in apps/core/src/http/ui.ts (uiProof), and
        // apps/core/test/ui.test.ts pins the same literal.
        let file = UiFile {
            status: 200,
            content_type: "text/html; charset=utf-8".into(),
            cache_control: "no-cache".into(),
            csp: "default-src 'self'".into(),
            body: b"<p>hi</p>".to_vec(),
        };
        assert_eq!(
            ui_proof("wb_secret", &"n".repeat(32), "/hub.html", &file),
            "0915c2d0fa654a5f7ce3feedba2f3bdd9cc0458f3563be855f109a3d868dacf7"
        );
    }

    /// A stand-in on core's port that signs UI answers with `key`.
    fn serve_ui_once(key: &'static str, path: &'static str) -> Result<UiFile, String> {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let client = thread::spawn(move || Core::new(port, 1, "wb_secret".into()).ui_file(path));
        let (mut conn, _) = listener.accept().unwrap();
        let mut buf = [0u8; 4096];
        let n = conn.read(&mut buf).unwrap();
        let sent = String::from_utf8_lossy(&buf[..n]).into_owned();
        assert!(sent.starts_with(&format!("GET {path} HTTP/1.0\r\n")));
        assert!(!sent.contains("wb_secret"), "the key never travels");
        let nonce = sent
            .lines()
            .find_map(|l| l.strip_prefix("X-Silas-Nonce: "))
            .unwrap()
            .to_string();
        let file = UiFile {
            status: 200,
            content_type: "text/html; charset=utf-8".into(),
            cache_control: "no-cache".into(),
            csp: "default-src 'self'".into(),
            body: b"<p>hi</p>".to_vec(),
        };
        let proof = ui_proof(key, &nonce, path, &file);
        let answer = format!(
            "HTTP/1.1 200 OK\r\ncontent-type: {}\r\ncache-control: {}\r\ncontent-security-policy: {}\r\nContent-Length: {}\r\nx-silas-proof: {proof}\r\n\r\n<p>hi</p>",
            file.content_type,
            file.cache_control,
            file.csp,
            file.body.len()
        );
        conn.write_all(answer.as_bytes()).unwrap();
        drop(conn);
        client.join().unwrap()
    }

    #[test]
    fn takes_ui_files_only_from_its_own_core() {
        let file = serve_ui_once("wb_secret", "/hub.html").unwrap();
        assert_eq!(file.status, 200);
        assert_eq!(file.csp, "default-src 'self'");
        assert_eq!(file.body, b"<p>hi</p>");
        // Something else on core's port doesn't know the bootstrap token.
        let err = serve_ui_once("wb_other", "/hub.html").err().unwrap();
        assert!(err.contains("isn't signed"), "{err}");
    }

    #[test]
    fn splits_answers_and_refuses_cut_off_ones() {
        let (status, headers, body) =
            split_response(b"HTTP/1.1 404 Not Found\r\nContent-Length: 2\r\n\r\n{}").unwrap();
        assert_eq!((status, body), (404, &b"{}"[..]));
        assert_eq!(headers, vec![("Content-Length".into(), "2".into())]);
        assert!(split_response(b"HTTP/1.1 200 OK\r\nContent-Length: 9\r\n\r\nshort").is_err());
        assert!(
            split_response(b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n2\r\nhi")
                .is_err()
        );
        let core = Core::new(1, 1, "wb_secret".into());
        assert!(core.ui_file("/a b.html").is_err());
        assert!(core.ui_file("hub.html").is_err());
    }

    #[test]
    fn reports_refusals_without_the_token() {
        let answer = "HTTP/1.1 403 Forbidden\r\n\r\n{\"error\":\"forbidden\"}";
        round_trip(answer, |core| {
            let err = core.plugins().err().unwrap();
            assert!(err.contains("GET /v1/plugins: 403"), "{err}");
            assert!(!err.contains("wb_secret"));
        });
    }

    #[test]
    fn reads_up_to_twelve_tiles_and_six_kept_bodies_in_order_once_each() {
        let ids = json!(["a", "b", "a", 7, "c", "d", "e", "f", "g"]);
        let s = read_scene(&json!({ "kept": { "ids": ids } }));
        assert_eq!(s.kept, ["a", "b", "c", "d", "e", "f"]);
        // A core from before #700 keeps nothing open.
        assert!(read_scene(&json!({})).kept.is_empty());
        // Up to twelve tiles, as core answers them; a thirteenth is not read.
        let views: Vec<Value> = (0..13)
            .map(|i| json!({ "portal": format!("zorbulon-{i}"), "view": "glance" }))
            .collect();
        let s = read_scene(&json!({ "slots": { "count": 13, "views": views } }));
        assert_eq!((s.slots, s.slot_portals.len()), (12, 12));
        assert_eq!(s.slot_portals[11].as_deref(), Some("zorbulon-11"));
    }

    #[test]
    fn reads_the_kept_bodies_places_and_own_sizes_for_kept_portals_only() {
        let s = read_scene(&json!({ "kept": {
            "ids": ["example", "zorbulon"],
            "places": {
                "example": { "x": 120, "y": 40 },
                "zorbulon": { "x": "far", "y": 1 },
                "quibble": { "x": 1, "y": 2 },
            },
            "sizes": {
                "example": { "width": 1280, "height": 1000 },
                "zorbulon": { "width": 9000, "height": 10 },
                "quibble": { "width": 700, "height": 700 },
            },
        } }));
        // Not a number, or not kept: left out. A size is read within 656..1280 by 632..1000.
        assert_eq!(
            s.places.into_iter().collect::<Vec<_>>(),
            [("example".into(), (120.0, 40.0))]
        );
        assert_eq!(
            s.sizes.into_iter().collect::<Vec<_>>(),
            [
                ("example".into(), (1280.0, 1000.0)),
                ("zorbulon".into(), (1280.0, 632.0))
            ]
        );
        // A core from before #949 sends neither: none placed, every body the pane's cap.
        let old = read_scene(&json!({ "kept": { "ids": ["example"] } }));
        assert!(old.places.is_empty() && old.sizes.is_empty());
    }

    #[test]
    fn reads_each_portals_sizes_beside_the_scene_and_leaves_out_a_malformed_one() {
        let answer = concat!(
            "HTTP/1.1 200 OK\r\n\r\n",
            r#"{"widgets":[],"scene":{"portalSizes":{"quibble":{"compact":400,"#,
            r#""wide":{"width":800,"height":700},"tile":2}}},"portalSizes":{"#,
            r#""example":{"compact":480,"wide":{"width":1280,"height":900},"tile":2},"#,
            r#""zorbulon":{"compact":9000,"wide":{"width":10,"height":5000},"tile":3},"#,
            r#""wobble":{"compact":480,"wide":{"width":1280},"tile":1},"#,
            r#""flimflam":{"compact":"wide","wide":{"width":1280,"height":900}},"#,
            r#""gizmo":{"compact":480,"wide":{"width":1280,"height":900},"tile":2.0}}}"#
        );
        round_trip(answer, |core| {
            let s = core.layout().unwrap().scene;
            let size = |compact, wide, tile| PortalSize {
                compact,
                wide,
                tile,
            };
            // Beside the scene part, never in it. Out of bounds: read within the manifest's; a
            // tile of anything but exactly 2 is 1; a missing or non-number side: left out.
            assert_eq!(
                s.portal_sizes.into_iter().collect::<Vec<_>>(),
                [
                    ("example".into(), size(480.0, (1280.0, 900.0), 2)),
                    ("gizmo".into(), size(480.0, (1280.0, 900.0), 1)),
                    ("zorbulon".into(), size(656.0, (656.0, 1000.0), 1)),
                ]
            );
        });
        // An older core sends none: no sizes, and nothing else changes.
        assert!(read_portal_sizes(&Value::Null).is_empty());
        assert!(read_portal_sizes(&json!([1, 2])).is_empty());
    }

    #[test]
    fn saves_and_forgets_a_kept_bodys_place() {
        let answer = concat!(
            "HTTP/1.1 200 OK\r\n\r\n",
            r#"{"places":{"example":{"x":120,"y":40}}}"#
        );
        let sent = round_trip(answer, |core| {
            let places = core.save_place("example", Some((119.6, 40.2))).unwrap();
            assert_eq!(places.get("example"), Some(&(120.0, 40.0)));
        });
        assert!(sent.starts_with("PUT /v1/layout/example/kept/place HTTP/1.0\r\n"));
        assert!(sent.ends_with(r#"{"place":{"x":120,"y":40}}"#), "{sent}");
        let sent = round_trip("HTTP/1.1 200 OK\r\n\r\n{\"places\":{}}", |core| {
            assert!(core.save_place("example", None).unwrap().is_empty());
        });
        assert!(sent.ends_with(r#"{"place":null}"#), "{sent}");
        let refused = "HTTP/1.1 409 Conflict\r\n\r\n{\"error\":\"not_kept\"}";
        round_trip(refused, |core| {
            let e = core.save_place("example", None).unwrap_err();
            assert!(e.contains("409") && e.contains("not_kept"), "{e}");
        });
    }

    #[test]
    fn saves_one_kept_portal_and_hears_a_refusal() {
        let answer = concat!(
            "HTTP/1.1 200 OK\r\n\r\n",
            r#"{"kept":{"ids":["example","zorbulon"]}}"#
        );
        round_trip(answer, |core| {
            assert_eq!(
                core.save_kept("zorbulon", true).unwrap(),
                ["example", "zorbulon"]
            );
        });
        let full = concat!(
            "HTTP/1.1 409 Conflict\r\n\r\n",
            r#"{"error":"kept_full","issues":[]}"#
        );
        round_trip(full, |core| {
            let e = core.save_kept("zorbulon", true).unwrap_err();
            assert!(e.contains("409") && e.contains("kept_full"), "{e}");
        });
    }
}
