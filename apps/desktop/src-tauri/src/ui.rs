// The windows' pages (#204, ADR-0027). The UI isn't built into the exe: core serves it
// (apps/core/src/http/ui.ts), and the windows load it through the app's own protocol, which this
// module answers in place of Tauri's built-in one. So the windows keep the app's origin
// (http://tauri.localhost), their capabilities and their tokens (an init script, windows.rs), and
// a change to the UI ships inside core\ and installs without a Rust build.
// - Every file comes from the core this shell started, and only while it runs: core signs each
//   answer for this shell (core_api.rs, ui_file), and a page must carry core's content security
//   policy. Nothing else on core's port can put a page in a window that has the shell's IPC.
// - While core is down or restarting, or when an answer can't be trusted, a page is the fallback
//   compiled into the exe (fallback/fallback.html, tauri.conf.json's frontendDist). It asks for
//   its page again every second through this protocol, and loads it once core answers. When core
//   comes back the windows are reopened anyway, with new tokens (windows.rs, core_ready).
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::thread;

use tauri::http::{HeaderValue, Method, Request, Response, StatusCode, header};
use tauri::{AppHandle, UriSchemeContext, UriSchemeResponder, Wry};

use crate::core_api::UiFile;
use crate::log::warn;
use crate::windows;

/// The scheme of the app's own pages. Registering it replaces Tauri's built-in handler, which
/// would serve them from the exe.
pub const SCHEME: &str = "tauri";
/// The page compiled into the exe.
const FALLBACK: &str = "fallback.html";
/// Which page a window got: "ui" from core, or "fallback". The fallback page reads it.
const PAGE_HEADER: &str = "x-silas-page";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Served {
    Core,
    Fallback,
}

fn pages() -> &'static Mutex<HashMap<String, Served>> {
    static PAGES: OnceLock<Mutex<HashMap<String, Served>>> = OnceLock::new();
    PAGES.get_or_init(Mutex::default)
}

/// The page a window was given last: core's, or the fallback (the self-test checks it).
/// Forgets which page a window was given, so the self-test can wait for the next one.
pub fn forget(label: &str) {
    pages()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(label);
}

pub fn served(label: &str) -> Option<Served> {
    pages()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(label)
        .copied()
}

/// For the self-test: answers as if core were down while on, with core still running, so the
/// fallback page's own retry can be seen to bring the page back.
static OFFLINE: AtomicBool = AtomicBool::new(false);

pub fn set_offline(on: bool) {
    OFFLINE.store(on, Ordering::SeqCst);
}

/// For the self-test (#395): every answer from core is refused as if its signature were wrong,
/// the path a tampered or foreign page takes, with core still running.
static REFUSE: AtomicBool = AtomicBool::new(false);

pub fn set_refused(on: bool) {
    REFUSE.store(on, Ordering::SeqCst);
}

/// The protocol handler (main.rs). WebView2 asks on the main thread, and a file from core is a
/// loopback round trip, so each answer is made on a thread of its own.
pub fn protocol(
    ctx: UriSchemeContext<'_, Wry>,
    request: Request<Vec<u8>>,
    responder: UriSchemeResponder,
) {
    let app = ctx.app_handle().clone();
    let label = ctx.webview_label().to_string();
    thread::spawn(move || responder.respond(answer(&app, &label, &request)));
}

fn answer(app: &AppHandle, label: &str, request: &Request<Vec<u8>>) -> Response<Vec<u8>> {
    if request.method() != Method::GET && request.method() != Method::HEAD {
        return plain(StatusCode::METHOD_NOT_ALLOWED);
    }
    let path = request.uri().path();
    let page = path.ends_with(".html");
    // None while core is down: then there is nothing to ask.
    let core = windows::core(app).filter(|_| !OFFLINE.load(Ordering::SeqCst));
    let from_core = core.map(|core| {
        if REFUSE.load(Ordering::SeqCst) {
            Err("the answer's signature is wrong (self-test)".to_string())
        } else {
            core.ui_file(path)
        }
    });
    let relayed = match from_core {
        Some(Ok(file)) if !page || (file.status == 200 && !file.csp.is_empty()) => {
            relay(file, page)
        }
        Some(Ok(file)) => {
            warn!(
                "{label}: core answered {path} with {} and no page",
                file.status
            );
            None
        }
        Some(Err(e)) => {
            warn!("{label}: {e}");
            None
        }
        None => None,
    };
    // A page loads with GET; the fallback page only asks with HEAD whether it's back.
    if page && request.method() == Method::GET {
        let served = if relayed.is_some() {
            Served::Core
        } else {
            Served::Fallback
        };
        pages()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(label.to_string(), served);
    }
    match relayed {
        Some(response) => response,
        None if page => fallback(app),
        None => plain(StatusCode::SERVICE_UNAVAILABLE),
    }
}

/// Core's answer as the window gets it: its status, type, caching and policy, nothing else.
fn relay(file: UiFile, page: bool) -> Option<Response<Vec<u8>>> {
    let mut b = Response::builder()
        .status(file.status)
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff");
    for (name, value) in [
        (header::CONTENT_TYPE, &file.content_type),
        (header::CACHE_CONTROL, &file.cache_control),
        (header::CONTENT_SECURITY_POLICY, &file.csp),
    ] {
        if !value.is_empty() {
            b = b.header(name, HeaderValue::from_str(value).ok()?);
        }
    }
    if page {
        b = b.header(PAGE_HEADER, "ui");
    }
    b.body(file.body).ok()
}

/// The page compiled into the exe, with the policy Tauri gives it (tauri.conf.json).
fn fallback(app: &AppHandle) -> Response<Vec<u8>> {
    let Some(asset) = app.asset_resolver().get_for_scheme(FALLBACK.into(), false) else {
        return plain(StatusCode::SERVICE_UNAVAILABLE);
    };
    let mut b = Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, asset.mime_type.as_str())
        .header(header::CACHE_CONTROL, "no-store")
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .header(PAGE_HEADER, "fallback");
    if let Some(csp) = asset.csp_header.as_deref() {
        b = b.header(header::CONTENT_SECURITY_POLICY, csp);
    }
    b.body(asset.bytes)
        .unwrap_or_else(|_| plain(StatusCode::SERVICE_UNAVAILABLE))
}

fn plain(status: StatusCode) -> Response<Vec<u8>> {
    let mut response = Response::new(Vec::new());
    *response.status_mut() = status;
    response
}
