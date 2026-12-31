// The tests' fake hub: a small HTTP server on 127.0.0.1 that answers as each test says, and keeps
// what it was asked.
use crate::hub::Hub;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::sync::{Arc, Mutex};
use std::thread;

/// One request the fake hub took: method, path, the Authorization header and the body.
#[derive(Debug, Clone)]
pub struct Seen {
    pub method: String,
    pub path: String,
    pub auth: Option<String>,
    pub body: String,
}

pub type Answer = Box<dyn Fn(&Seen) -> (u16, String) + Send + Sync>;

/// A port nobody listens on.
pub fn free_port() -> u16 {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.local_addr().unwrap().port()
}

/// A hub on 127.0.0.1 answering each request with `answer`, and what it saw.
pub fn fake_hub(answer: Answer) -> (Hub, Arc<Mutex<Vec<Seen>>>) {
    fake_hub_on(0, answer)
}

/// The same on one port; 0 picks a free one.
pub fn fake_hub_on(port: u16, answer: Answer) -> (Hub, Arc<Mutex<Vec<Seen>>>) {
    let listener = TcpListener::bind(("127.0.0.1", port)).unwrap();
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
