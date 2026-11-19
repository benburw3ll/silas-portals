// Talking to core over loopback HTTP: its health, the plugin list, window tokens and the UI's
// files. HTTP/1.0 with one request per connection, so a response is never chunked and ends when
// the socket closes. Errors name the request, never the token.
use std::io::{Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpStream};
use std::path::Path;
use std::time::Duration;

use serde_json::{Value, json};

use crate::layout::scene::GateStyle;
use crate::layout::{Dock, Edge, Monitor, Saved};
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

#[derive(Clone)]
pub struct WidgetLayout {
    pub widget: String,
    pub locked: bool,
    pub positions: Vec<Saved>,
}

fn saved(v: &Value) -> Option<Saved> {
    Some(Saved {
        setup: v["setup"].as_str()?.to_string(),
        monitor: v["monitor"].as_str()?.to_string(),
        x: v["x"].as_f64()?,
        y: v["y"].as_f64()?,
        updated_at: v["updatedAt"].as_str()?.to_string(),
    })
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

    pub fn revoke(&self, id: &str) -> Result<(), String> {
        self.call("DELETE", &format!("/v1/auth/tokens/{id}"), None, 204)
            .map(|_| ())
    }

    /// Each widget's lock and saved places, and the dock (apps/core/src/http/routes/layout.ts).
    pub fn layout(&self) -> Result<Layout, String> {
        let v = self.call("GET", "/v1/layout", None, 200)?;
        Ok(Layout {
            widgets: widgets(&v)?,
            dock: dock(&v["dock"]),
            scene: scene(&v["scene"]),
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
    /// about a monitor goes), so it can tidy and the hub can list them. Moves nothing.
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

    /// Tells core a widget's fitted size, in logical pixels. Moves nothing.
    pub fn save_size(&self, widget: &str, w: f64, h: f64) -> Result<(), String> {
        let path = format!("/v1/layout/{widget}/size");
        self.call("PUT", &path, Some(&json!({ "w": w, "h": h })), 200)
            .map(|_| ())
    }

    /// Core stacks these widgets down the dock edge for the setup last reported and saves each
    /// place; each widget left out (no size, no room) stays where it is.
    pub fn tidy(&self, widgets: &[String]) -> Result<Tidied, String> {
        let v = self.call(
            "POST",
            "/v1/layout/tidy",
            Some(&json!({ "widgets": widgets })),
            200,
        )?;
        let places = v["places"]
            .as_array()
            .ok_or("POST /v1/layout/tidy: no places")?
            .iter()
            .filter_map(|p| {
                Some((
                    p["widget"].as_str()?.to_string(),
                    p["x"].as_f64()?,
                    p["y"].as_f64()?,
                ))
            })
            .collect();
        Ok(Tidied {
            setup: v["setup"].as_str().unwrap_or_default().to_string(),
            monitor: v["monitor"].as_str().unwrap_or_default().to_string(),
            places,
        })
    }
}

/// What a tidy did: the setup and monitor its places are for, and each (widget, x, y).
pub struct Tidied {
    pub setup: String,
    pub monitor: String,
    pub places: Vec<(String, f64, f64)>,
}

/// GET /v1/layout's answer.
pub struct Layout {
    pub widgets: Vec<WidgetLayout>,
    pub dock: Dock,
    pub scene: SceneSettings,
    /// The command bar's keys (#504), as the global shortcut parses them; None from an older core.
    pub bar_keys: Option<String>,
    /// The finding box's keys (#505); None from a core before them.
    pub finding_keys: Option<String>,
}

/// The desktop scene's settings (#387, apps/core/src/layout/settings.ts), as far as the shell
/// places windows from them. An answer without them (an older core) reads as windows mode.
#[derive(Clone, Debug, PartialEq)]
pub struct SceneSettings {
    /// The layout mode is "scene" (else "windows").
    pub scene_mode: bool,
    /// The gate monitor's key; None for the primary.
    pub gate_monitor: Option<String>,
    /// How the gate is drawn (#593); a style the shell does not know, or none, reads as the door.
    pub style: GateStyle,
    /// The door's size (doorScale), in core's bounds (0.8 to 1.2). The door style only.
    pub door_scale: f64,
    /// The classic gate's idle diameter and how much it grows on entry, in core's bounds.
    pub idle_size: f64,
    pub entry_scale: f64,
    /// The belt's limit (the door's sockets, the empty ones too), at most 12; 0 from a core
    /// that does not say, which places one socket per portal on the belt.
    pub sockets: usize,
    pub slots: usize,
    /// The portal each slot's chosen view is of, in the slots' order (None: an empty slot), so the
    /// shell knows which portal a slot may open under it (#472).
    pub slot_portals: Vec<Option<String>>,
    /// The card view each slot shows (ADR-0032), in the slots' order (None: not a card), as core
    /// derives it from the manifests of the portals that are on: the shell opens a slot window for
    /// each, and never reads a manifest itself.
    pub slot_cards: Vec<Option<String>>,
    /// The belt's portals in order, already cut to its limit by core.
    pub belt: Vec<String>,
    /// The portals whose bodies are kept open beside the console (#700), in the saved order,
    /// already filtered by core to the portals on with a widget; at most four.
    pub kept: Vec<String>,
}

impl Default for SceneSettings {
    fn default() -> SceneSettings {
        scene(&Value::Null)
    }
}

fn scene(v: &Value) -> SceneSettings {
    let gate = &v["gate"];
    SceneSettings {
        scene_mode: v["mode"] == "scene",
        gate_monitor: gate["monitor"]
            .as_str()
            .filter(|k| *k != "primary")
            .map(String::from),
        style: match gate["style"].as_str() {
            Some("classic") => GateStyle::Classic,
            Some("console") => GateStyle::Console,
            _ => GateStyle::Door,
        },
        door_scale: gate["doorScale"].as_f64().unwrap_or(1.0).clamp(0.8, 1.2),
        sockets: v["belt"]["limit"].as_u64().unwrap_or(0).min(12) as usize,
        idle_size: gate["idleSize"]
            .as_f64()
            .unwrap_or(620.0)
            .clamp(400.0, 900.0),
        entry_scale: gate["entryScale"].as_f64().unwrap_or(1.11).clamp(1.0, 1.5),
        slots: v["slots"]["count"].as_u64().unwrap_or(3).min(6) as usize,
        slot_portals: v["slots"]["views"]
            .as_array()
            .map(|views| {
                views
                    .iter()
                    .take(6)
                    .map(|v| v["portal"].as_str().map(String::from))
                    .collect()
            })
            .unwrap_or_default(),
        slot_cards: v["slots"]["views"]
            .as_array()
            .map(|views| {
                views
                    .iter()
                    .take(6)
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
        kept: v["kept"]["ids"]
            .as_array()
            .map(|ids| {
                let mut kept: Vec<String> = Vec::new();
                for id in ids.iter().filter_map(Value::as_str) {
                    if kept.len() < 4 && !kept.iter().any(|k| k == id) {
                        kept.push(id.to_string());
                    }
                }
                kept
            })
            .unwrap_or_default(),
    }
}

/// Core's dock, or the default when its answer has none (an older core).
fn dock(v: &Value) -> Dock {
    Dock {
        monitor: v["monitor"]
            .as_str()
            .filter(|k| *k != "primary")
            .map(String::from),
        edge: if v["edge"] == "left" {
            Edge::Left
        } else {
            Edge::Right
        },
        gap: v["gap"].as_f64().unwrap_or(0.0).clamp(0.0, 64.0),
    }
}

fn widgets(v: &Value) -> Result<Vec<WidgetLayout>, String> {
    let list = v["widgets"]
        .as_array()
        .ok_or("GET /v1/layout: no widget list")?;
    Ok(list
        .iter()
        .filter_map(|w| {
            Some(WidgetLayout {
                widget: w["widget"].as_str()?.to_string(),
                locked: w["locked"].as_bool()?,
                positions: w["positions"]
                    .as_array()?
                    .iter()
                    .filter_map(saved)
                    .collect(),
            })
        })
        .collect())
}

impl Core {
    pub fn save_position(
        &self,
        widget: &str,
        setup: &str,
        monitor: &str,
        x: f64,
        y: f64,
    ) -> Result<Saved, String> {
        let body = json!({ "setup": setup, "monitor": monitor, "x": x, "y": y });
        let path = format!("/v1/layout/{widget}/position");
        let v = self.call("PUT", &path, Some(&body), 200)?;
        saved(&v["position"]).ok_or_else(|| format!("PUT {path}: no position in the answer"))
    }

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

    /// Keeps a portal's body open beside the console, or lets it go (#700): core adds or removes
    /// this one id and refuses an unknown portal and a fifth. Answers the kept ids after.
    pub fn save_kept(&self, widget: &str, kept: bool) -> Result<Vec<String>, String> {
        let path = format!("/v1/layout/{widget}/kept");
        let v = self.call("PUT", &path, Some(&json!({ "kept": kept })), 200)?;
        Ok(scene(&json!({ "kept": v["kept"] })).kept)
    }

    pub fn save_lock(&self, widget: &str, locked: bool) -> Result<(), String> {
        let path = format!("/v1/layout/{widget}/lock");
        self.call("PUT", &path, Some(&json!({ "locked": locked })), 200)
            .map(|_| ())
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
    fn reads_the_layout_and_skips_what_it_cant_read() {
        let answer = concat!(
            "HTTP/1.1 200 OK\r\n\r\n",
            r#"{"widgets":[{"widget":"usage","locked":false,"positions":["#,
            r#"{"setup":"s1","monitor":"m1","x":10.5,"y":-4,"updatedAt":"2026-11-03T10:00:00.000Z"},"#,
            r#"{"setup":"s2","monitor":"m2","x":"far"}]},{"widget":"hue"}]}"#
        );
        let sent = round_trip(answer, |core| {
            let read = core.layout().unwrap();
            // An answer without a dock or a scene (an older core) reads as the defaults.
            assert_eq!(read.dock, Dock::default());
            assert_eq!(read.scene, SceneSettings::default());
            assert!(!read.scene.scene_mode);
            let layout = read.widgets;
            assert_eq!(layout.len(), 1);
            let usage = &layout[0];
            assert_eq!((usage.widget.as_str(), usage.locked), ("usage", false));
            assert_eq!(usage.positions.len(), 1);
            let p = &usage.positions[0];
            assert_eq!(
                (p.setup.as_str(), p.monitor.as_str(), p.x, p.y),
                ("s1", "m1", 10.5, -4.0)
            );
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
            assert!(s.scene_mode);
            assert_eq!(s.gate_monitor.as_deref(), Some("zorbulon"));
            assert_eq!((s.idle_size, s.entry_scale, s.slots), (900.0, 1.2, 2));
            assert_eq!(s.belt, ["example", "usage"]);
            // No style from this core: the door, at its usual size.
            assert_eq!(
                (s.style, s.door_scale, s.sockets),
                (GateStyle::Door, 1.0, 2)
            );
            assert_eq!(s.slot_portals, [None, Some("example".to_string())]);
            assert_eq!(s.slot_cards, [None, None]);
        });
    }

    #[test]
    fn reads_the_gate_style_and_the_doors_size_in_bounds() {
        let read = |gate: &str| {
            scene(
                &serde_json::from_str(&format!(r#"{{"gate":{gate},"belt":{{"limit":40}}}}"#))
                    .unwrap(),
            )
        };
        let s = read(r#"{"style":"classic","doorScale":3}"#);
        assert_eq!(
            (s.style, s.door_scale, s.sockets),
            (GateStyle::Classic, 1.2, 12)
        );
        let s = read(r#"{"style":"door","doorScale":0.1}"#);
        assert_eq!((s.style, s.door_scale), (GateStyle::Door, 0.8));
        assert_eq!(read(r#"{"style":"console"}"#).style, GateStyle::Console);
        // A style this shell does not know reads as the door.
        assert_eq!(read(r#"{"style":"zorbulon"}"#).style, GateStyle::Door);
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
    fn saves_a_place() {
        let answer = concat!(
            "HTTP/1.1 200 OK\r\n\r\n",
            r#"{"position":{"setup":"s1","monitor":"m1","x":1,"y":2,"updatedAt":"2026-11-03T10:00:00.000Z"}}"#
        );
        let sent = round_trip(answer, |core| {
            let p = core.save_position("usage", "s1", "m1", 1.0, 2.0).unwrap();
            assert_eq!(p.updated_at, "2026-11-03T10:00:00.000Z");
        });
        assert!(sent.starts_with("PUT /v1/layout/usage/position HTTP/1.0\r\n"));
        assert!(sent.ends_with(r#"{"monitor":"m1","setup":"s1","x":1.0,"y":2.0}"#));
    }

    #[test]
    fn reads_the_dock() {
        let d = dock(&json!({ "monitor": "abc123", "edge": "left", "gap": 6 }));
        assert_eq!(
            d,
            Dock {
                monitor: Some("abc123".into()),
                edge: Edge::Left,
                gap: 6.0
            }
        );
        assert_eq!(
            dock(&json!({ "monitor": "primary", "edge": "right", "gap": 0 })),
            Dock::default()
        );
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
    fn reads_a_tidy() {
        let answer = concat!(
            "HTTP/1.1 200 OK\r\n\r\n",
            r#"{"setup":"s1","monitor":"m1","places":[{"widget":"zorb","x":8,"y":8.5}],"skipped":["yolt"]}"#
        );
        let sent = round_trip(answer, |core| {
            let t = core.tidy(&["zorb".into(), "yolt".into()]).unwrap();
            assert_eq!((t.setup.as_str(), t.monitor.as_str()), ("s1", "m1"));
            assert_eq!(t.places, vec![("zorb".to_string(), 8.0, 8.5)]);
        });
        assert!(sent.starts_with("POST /v1/layout/tidy HTTP/1.0\r\n"));
        assert!(sent.ends_with(r#"{"widgets":["zorb","yolt"]}"#));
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
    fn reads_the_kept_bodies_in_order_once_each_four_at_most() {
        let s = scene(&json!({ "kept": { "ids": ["a", "b", "a", 7, "c", "d", "e"] } }));
        assert_eq!(s.kept, ["a", "b", "c", "d"]);
        // A core from before #700 keeps nothing open.
        assert!(scene(&json!({})).kept.is_empty());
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
