// Talking to core over loopback HTTP: its health, the plugin list, and window tokens. HTTP/1.0
// with one request per connection, so a response is never chunked and ends when the socket
// closes. Errors name the request, never the token.
use std::io::{Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpStream};
use std::path::Path;
use std::time::Duration;

use serde_json::{Value, json};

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

    pub fn revoke(&self, id: &str) -> Result<(), String> {
        self.call("DELETE", &format!("/v1/auth/tokens/{id}"), None, 204)
            .map(|_| ())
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

fn request(
    port: u16,
    method: &str,
    path: &str,
    token: Option<&str>,
    body: Option<&Value>,
) -> Result<(u16, Value), String> {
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
    stream
        .write_all(req.as_bytes())
        .map_err(|e| e.to_string())?;

    let mut raw = Vec::new();
    stream.read_to_end(&mut raw).map_err(|e| e.to_string())?;
    parse_response(&raw)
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
    fn reports_refusals_without_the_token() {
        let answer = "HTTP/1.1 403 Forbidden\r\n\r\n{\"error\":\"forbidden\"}";
        round_trip(answer, |core| {
            let err = core.plugins().err().unwrap();
            assert!(err.contains("GET /v1/plugins: 403"), "{err}");
            assert!(!err.contains("wb_secret"));
        });
    }
}
