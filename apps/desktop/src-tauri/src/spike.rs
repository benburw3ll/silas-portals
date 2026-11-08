// The #386 spike (branch spike/scene-windows, kept for reference and never merged, like
// ADR-0010's). It opens a candidate window model for the desktop scene (docs/design/desktop-scene.md
// section 9) from the real shell, measures it and writes a JSON report for ADR-0030, then quits:
//
//   silas-portals --spike <a|a1|c|d> --pages <n> --report <report.json> [--idle-minutes <m>]
//
// Without --spike nothing here runs, and the shell opens its windows as always (windows.rs).
// - A:  one scene window on the primary monitor under a `scene` token, a focus window and <n> slot
//       windows under `plugin:example` tokens.
// - A1: A, plus the hub's own window (an `admin` token) over the gate's interior: shaped by a
//       window region, or transparent with the ring drawn by the scene beneath.
// - C:  a backdrop window (the gate art) under `scene`, and <n> per-widget windows placed as a
//       focus stage and a slot rail.
// - D:  several webviews in one window (Tauri's unstable multi-webview API, `--features spike-d`).
// Every portal page is widget.html#/example; the scene and the backdrop load it too, with an init
// script that draws the ring, eight orbs and one pulsing element (~30 fps), so there is an animated
// layer to measure. No token is ever wider than its kind's scope.
use std::collections::HashMap;
use std::ffi::OsString;
use std::path::PathBuf;
use std::process::Command;
use std::sync::{Mutex, MutexGuard, OnceLock};
use std::thread::{self, sleep};
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use tauri::webview::PageLoadEvent;
use tauri::{AppHandle, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindow};
use windows_sys::Win32::Foundation::{FILETIME, HWND, POINT, RECT};
use windows_sys::Win32::Graphics::Gdi::{
    CreateEllipticRgn, CreateRectRgn, DeleteObject, GetWindowRgn, PtInRegion, SetWindowRgn,
};
use windows_sys::Win32::System::Threading::{GetCurrentThread, GetThreadTimes};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    GA_ROOT, GW_HWNDNEXT, GWL_EXSTYLE, GetAncestor, GetTopWindow, GetWindow, GetWindowLongPtrW,
    GetWindowRect, IsWindowVisible, WS_EX_LAYERED, WS_EX_NOREDIRECTIONBITMAP, WS_EX_TRANSPARENT,
    WindowFromPoint,
};

use crate::config::Config;
use crate::core_api::Core;
use crate::core_proc::{self, CoreProc};
use crate::layout::{Monitor, Rect};
use crate::log::{error, info, warn};
use crate::selftest::{allowed_below, below};
use crate::ui::{self, Served};
use crate::win::{Hwnd, focus, monitors, probe, subclass};
use crate::windows::{self, hwnd, on_main};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Candidate {
    A,
    A1,
    C,
    D,
}

impl Candidate {
    fn name(self) -> &'static str {
        match self {
            Candidate::A => "A",
            Candidate::A1 => "A1",
            Candidate::C => "C",
            Candidate::D => "D",
        }
    }
}

#[derive(Debug, PartialEq)]
pub struct Args {
    pub candidate: Candidate,
    pub pages: usize,
    pub report: PathBuf,
    pub idle_minutes: u64,
}

static ARGS: OnceLock<Args> = OnceLock::new();

/// The spike's arguments, or None without --spike.
pub fn parse(args: impl Iterator<Item = OsString>) -> Result<Option<Args>, String> {
    let args: Vec<String> = args.map(|a| a.to_string_lossy().into_owned()).collect();
    let value = |flag: &str| {
        args.iter()
            .position(|a| a == flag)
            .and_then(|i| args.get(i + 1).cloned())
    };
    let Some(candidate) = value("--spike") else {
        return Ok(None);
    };
    let candidate = match candidate.as_str() {
        "a" => Candidate::A,
        "a1" => Candidate::A1,
        "c" => Candidate::C,
        "d" => Candidate::D,
        other => return Err(format!("--spike takes a, a1, c or d, not {other}")),
    };
    let pages = value("--pages")
        .map_or(Ok(9), |p| p.parse::<usize>())
        .map_err(|_| "--pages takes a number")?;
    if !(1..=40).contains(&pages) {
        return Err("--pages takes 1 to 40".into());
    }
    let report = value("--report")
        .map(PathBuf::from)
        .ok_or("--spike needs --report <report.json>")?;
    let idle_minutes = value("--idle-minutes")
        .map_or(Ok(0), |m| m.parse::<u64>())
        .map_err(|_| "--idle-minutes takes a number")?;
    Ok(Some(Args {
        candidate,
        pages,
        report,
        idle_minutes,
    }))
}

pub fn init(args: Args) {
    let _ = ARGS.set(args);
}

pub fn active() -> bool {
    ARGS.get().is_some()
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
enum Kind {
    Scene,
    Backdrop,
    Focus,
    Slot,
    Hub,
}

impl Kind {
    fn name(self) -> &'static str {
        match self {
            Kind::Scene => "scene",
            Kind::Backdrop => "backdrop",
            Kind::Focus => "focus",
            Kind::Slot => "slot",
            Kind::Hub => "hub",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum HubShape {
    /// The hub's window clipped to an ellipse with SetWindowRgn.
    Region,
    /// A transparent, rectangular hub window, its page clipped to a circle with CSS.
    Transparent,
}

const HUB: &str = "s-hub";
const SCENE: &str = "s-scene";
const BACKDROP: &str = "s-backdrop";
const FOCUS: &str = "s-focus";

#[derive(Default)]
struct State {
    /// The spike's windows of the current core: label, kind, logical size.
    windows: Vec<(String, Kind, (f64, f64))>,
    /// Page loads finished, per label (a reload after a renderer crash counts again).
    loads: HashMap<String, u32>,
    /// Token ids per label (never the tokens).
    tokens: HashMap<String, String>,
    /// The in-gate hub's shape while it is open; it reopens with core.
    hub: Option<HubShape>,
    /// windows::generation when the windows were last opened.
    generation: u64,
}

fn state() -> MutexGuard<'static, State> {
    static STATE: OnceLock<Mutex<State>> = OnceLock::new();
    STATE
        .get_or_init(Mutex::default)
        .lock()
        .unwrap_or_else(|e| e.into_inner())
}

fn loaded(label: &str) {
    *state().loads.entry(label.to_string()).or_default() += 1;
}

fn loads(label: &str) -> u32 {
    state().loads.get(label).copied().unwrap_or(0)
}

/// Where everything goes, in logical pixels relative to the primary monitor's work area.
#[derive(Clone, Copy, Debug, PartialEq)]
struct LRect {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}

/// The gate's ring: 620 logical px idle, 688 at the cap (1.11) when the hub is entered; anchored
/// 24 px from the work area's left and bottom.
const RING_IDLE: f64 = 620.0;
const RING_CAP: f64 = 688.0;
const PAD: f64 = 24.0;
/// The usable inside of the ring, as a share of its diameter.
const INSIDE: f64 = 0.72;
const FOCUS_SIZE: (f64, f64) = (420.0, 520.0);
const SLOT_SIZE: (f64, f64) = (260.0, 170.0);
const GAP: f64 = 12.0;

struct Geometry {
    ring: LRect,
    scene: LRect,
    backdrop: LRect,
    focus: LRect,
    hub: LRect,
    slots: Vec<LRect>,
}

/// The scene's layout on a work area of `w` by `h` logical px, with `slots` slot windows.
fn geometry(w: f64, h: f64, ring_d: f64, slots: usize) -> Geometry {
    let ring = LRect {
        x: PAD,
        y: h - PAD - ring_d,
        w: ring_d,
        h: ring_d,
    };
    let focus = LRect {
        x: ring.x + ring_d + 40.0,
        y: h - PAD - FOCUS_SIZE.1,
        w: FOCUS_SIZE.0,
        h: FOCUS_SIZE.1,
    };
    let start = focus.x + focus.w + PAD;
    let cols = (((w - PAD - start + GAP) / (SLOT_SIZE.0 + GAP)).floor() as usize).max(1);
    let slots = (0..slots)
        .map(|i| LRect {
            x: start + (i % cols) as f64 * (SLOT_SIZE.0 + GAP),
            y: PAD + (i / cols) as f64 * (SLOT_SIZE.1 + GAP),
            w: SLOT_SIZE.0,
            h: SLOT_SIZE.1,
        })
        .collect();
    let side = (INSIDE * ring_d).round();
    Geometry {
        ring,
        scene: LRect {
            x: 0.0,
            y: 0.0,
            w,
            h,
        },
        backdrop: LRect {
            x: 0.0,
            y: h - ring_d - 2.0 * PAD,
            w: ring_d + 2.0 * PAD,
            h: ring_d + 2.0 * PAD,
        },
        focus,
        hub: LRect {
            x: ring.x + (ring_d - side) / 2.0,
            y: ring.y + (ring_d - side) / 2.0,
            w: side,
            h: side,
        },
        slots,
    }
}

fn physical(m: &Monitor, r: LRect) -> Rect {
    Rect {
        x: m.work.x + (r.x * m.scale).round() as i32,
        y: m.work.y + (r.y * m.scale).round() as i32,
        width: (r.w * m.scale).round() as i32,
        height: (r.h * m.scale).round() as i32,
    }
}

fn primary() -> Option<Monitor> {
    let ms = monitors::all();
    ms.iter().find(|m| m.primary).or(ms.first()).cloned()
}

fn secondary() -> Option<Monitor> {
    monitors::all().into_iter().find(|m| !m.primary)
}

fn ring_d() -> f64 {
    match ARGS.get().map(|a| a.candidate) {
        Some(Candidate::A1) => RING_CAP,
        _ => RING_IDLE,
    }
}

fn layout_now() -> Option<(Monitor, Geometry)> {
    let m = primary()?;
    let args = ARGS.get()?;
    let slots = match args.candidate {
        Candidate::C => args.pages.saturating_sub(1),
        _ => args.pages,
    };
    let g = geometry(
        f64::from(m.work.width) / m.scale,
        f64::from(m.work.height) / m.scale,
        ring_d(),
        slots,
    );
    Some((m, g))
}

/// The scene's drawing: the ring, eight orbs on it and a pulsing element at its centre, which
/// changes about 30 times a second from requestAnimationFrame. Style properties set from script
/// (CSSOM), which core's content security policy allows.
fn scene_script(ring: LRect) -> String {
    format!(
        r#"(() => {{
  const R = {{ x: {x}, y: {y}, d: {d} }};
  const put = (el, s) => {{ Object.assign(el.style, s); document.body.appendChild(el); return el; }};
  const draw = () => {{
    put(document.createElement('div'), {{ position: 'fixed', left: R.x + 'px', top: R.y + 'px',
      width: R.d + 'px', height: R.d + 'px', borderRadius: '50%', boxSizing: 'border-box',
      border: '28px solid rgba(150,40,40,0.95)', pointerEvents: 'none', zIndex: '2147483646' }});
    for (let i = 0; i < 8; i++) {{
      const a = i * Math.PI / 4, r = R.d / 2 - 14;
      put(document.createElement('div'), {{ position: 'fixed', width: '36px', height: '36px',
        left: (R.x + R.d / 2 + r * Math.cos(a) - 18) + 'px', top: (R.y + R.d / 2 + r * Math.sin(a) - 18) + 'px',
        borderRadius: '50%', background: 'rgba(60,160,200,0.95)', zIndex: '2147483647' }});
    }}
    const p = put(document.createElement('div'), {{ position: 'fixed', width: '40px', height: '40px',
      left: (R.x + R.d / 2 - 20) + 'px', top: (R.y + R.d / 2 - 20) + 'px', borderRadius: '50%',
      background: 'rgba(240,200,60,0.9)', zIndex: '2147483647' }});
    let last = 0;
    const tick = (now) => {{
      if (now - last >= 33) {{ last = now; p.style.transform = 'scale(' + (1 + 0.15 * Math.sin(now / 300)).toFixed(3) + ')'; }}
      requestAnimationFrame(tick);
    }};
    requestAnimationFrame(tick);
  }};
  if (document.readyState === 'loading') addEventListener('DOMContentLoaded', draw); else draw();
}})();"#,
        x = ring.x,
        y = ring.y,
        d = ring.w
    )
}

/// The transparent hub's page: no background, clipped to a circle.
const HUB_TRANSPARENT_SCRIPT: &str = r"(() => {
  const clip = () => {
    for (const e of [document.documentElement, document.body]) e.style.background = 'transparent';
    document.documentElement.style.clipPath = 'circle(50% at 50% 50%)';
  };
  if (document.readyState === 'loading') addEventListener('DOMContentLoaded', clip); else clip();
})();";

struct Spec<'a> {
    label: String,
    kind: Kind,
    url: &'a str,
    /// The token's one scope; None opens it without a token (core is down: the fallback page).
    scope: Option<&'a str>,
    monitor: &'a Monitor,
    rect: LRect,
    script: Option<String>,
    owner: Option<WebviewWindow>,
}

/// Opens one of the spike's windows the way the shell opens a widget: a token of its own, a
/// transparent, undecorated tool window at the bottom (the subclass), the renderer-crash reload,
/// shown without taking the focus.
fn open_one(app: &AppHandle, core: Option<&Core>, spec: Spec<'_>) -> Result<WebviewWindow, String> {
    let minted = match (core, spec.scope) {
        (Some(c), Some(scope)) => Some(c.mint(&format!("window:{}", spec.kind.name()), &[scope])?),
        _ => None,
    };
    let token = core.zip(minted.as_ref().map(|m| m.token.as_str()));
    let label = spec.label.clone();
    let mut b = windows::builder(app, &label, WebviewUrl::App(spec.url.into()), token)
        .title(format!("Silas Portals spike: {}", spec.kind.name()))
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .resizable(false)
        .skip_taskbar(true)
        .always_on_bottom(true)
        .focused(false)
        .visible(false)
        .on_page_load(move |w, p| {
            if p.event() == PageLoadEvent::Finished {
                loaded(w.label());
            }
        });
    if let Some(script) = spec.script {
        b = b.initialization_script(script);
    }
    if let Some(owner) = &spec.owner {
        b = b.parent(owner).map_err(|e| e.to_string())?;
    }
    let w = b.build().map_err(|e| e.to_string())?;
    if let (Some(c), Some(m)) = (core, &minted) {
        windows::revoke_on_close(&w, c, m.id.clone());
        state().tokens.insert(label.clone(), m.id.clone());
    }
    let r = physical(spec.monitor, spec.rect);
    let _ = w.set_position(PhysicalPosition::new(r.x, r.y));
    // A window built on another monitor rescales itself when it lands on this one (its DPI
    // change), which can come after the resize: size it again until it holds (A-9's first run had
    // one slot shrunk by 1/1.5 this way).
    for _ in 0..5 {
        sleep(Duration::from_millis(40));
        let _ = w.set_size(PhysicalSize::new(r.width as u32, r.height as u32));
        sleep(Duration::from_millis(40));
        if w.inner_size()
            .is_ok_and(|s| s.width == r.width as u32 && s.height == r.height as u32)
        {
            break;
        }
    }
    let h = hwnd(&w);
    if on_main(app, move || subclass::pin_to_desktop(h)) != Some(true) {
        warn!("{label}: could not pin it to the desktop");
    }
    windows::reload_on_crash(&w);
    subclass::show_no_activate(h);
    let mut s = state();
    s.windows.retain(|(l, _, _)| *l != label);
    s.windows
        .push((label, spec.kind, (spec.rect.w, spec.rect.h)));
    Ok(w)
}

/// Core is up (windows::core_ready, which has closed every window): opens the candidate's windows
/// against it, and the in-gate hub again if it was open.
pub fn open(app: &AppHandle, core: &Core) {
    let Some(args) = ARGS.get() else {
        return;
    };
    {
        let mut s = state();
        s.windows.clear();
        s.loads.clear();
        s.tokens.clear();
    }
    let Some((m, g)) = layout_now() else {
        error!("spike: no monitor");
        return;
    };
    let second = secondary();
    let example = "widget.html#/example";
    let portal = "plugin:example";
    let mut specs = Vec::new();
    match args.candidate {
        Candidate::A | Candidate::A1 => {
            let mut ring = g.ring;
            (ring.x, ring.y) = (ring.x - g.scene.x, ring.y - g.scene.y);
            specs.push((
                SCENE.to_string(),
                Kind::Scene,
                g.scene,
                Some(scene_script(ring)),
            ));
            specs.push((FOCUS.to_string(), Kind::Focus, g.focus, None));
        }
        Candidate::C => {
            let mut ring = g.ring;
            (ring.x, ring.y) = (ring.x - g.backdrop.x, ring.y - g.backdrop.y);
            specs.push((
                BACKDROP.to_string(),
                Kind::Backdrop,
                g.backdrop,
                Some(scene_script(ring)),
            ));
            specs.push((FOCUS.to_string(), Kind::Focus, g.focus, None));
        }
        Candidate::D => {
            d::open(app, core, &m, &g);
            state().generation = windows::generation(app).0;
            return;
        }
    }
    let n = g.slots.len();
    for (i, r) in g.slots.iter().enumerate() {
        specs.push((format!("s-slot-{:02}", i + 1), Kind::Slot, *r, None));
    }
    for (i, (label, kind, rect, script)) in specs.into_iter().enumerate() {
        // The last slot goes to the second monitor when there is one, for the DPI check there.
        let on_second = kind == Kind::Slot && i + 1 == n + 2 && second.is_some();
        let (monitor, rect) = match (&second, on_second) {
            (Some(s), true) => (
                s,
                LRect {
                    x: 40.0,
                    y: 40.0,
                    ..rect
                },
            ),
            _ => (&m, rect),
        };
        let scope = if matches!(kind, Kind::Scene | Kind::Backdrop) {
            "scene"
        } else {
            portal
        };
        let spec = Spec {
            label: label.clone(),
            kind,
            url: example,
            scope: Some(scope),
            monitor,
            rect,
            script,
            owner: None,
        };
        if let Err(e) = open_one(app, Some(core), spec) {
            error!("spike: could not open {label}: {e}");
        }
    }
    let hub = state().hub;
    if let Some(shape) = hub
        && let Err(e) = open_hub(app, Some(core), shape)
    {
        error!("spike: could not reopen the hub: {e}");
    }
    state().generation = windows::generation(app).0;
}

/// The in-gate hub: the hub's page and token (`admin`, as open_hub_window mints it) in a window
/// over the gate's interior, owned by the scene window so it stays just above it.
fn open_hub(
    app: &AppHandle,
    core: Option<&Core>,
    shape: HubShape,
) -> Result<WebviewWindow, String> {
    let (m, g) = layout_now().ok_or("no monitor")?;
    let spec = Spec {
        label: HUB.to_string(),
        kind: Kind::Hub,
        url: "hub.html",
        scope: Some("admin"),
        monitor: &m,
        rect: g.hub,
        script: (shape == HubShape::Transparent).then(|| HUB_TRANSPARENT_SCRIPT.to_string()),
        owner: app.get_webview_window(SCENE),
    };
    let w = open_one(app, core, spec)?;
    state().hub = Some(shape);
    if shape == HubShape::Region {
        let h = hwnd(&w);
        let r = physical(&m, g.hub);
        on_main(app, move || set_ellipse(h, r.width, r.height));
    }
    Ok(w)
}

fn close(app: &AppHandle, label: &str) {
    windows::close_and_wait(app, app.get_webview_window(label).into_iter().collect());
    let mut s = state();
    s.windows.retain(|(l, _, _)| l != label);
    s.loads.remove(label);
    s.tokens.remove(label);
    if label == HUB {
        s.hub = None;
    }
}

fn set_ellipse(h: Hwnd, width: i32, height: i32) -> bool {
    // SAFETY: the region goes to the window, which owns it from then on.
    unsafe {
        let rgn = CreateEllipticRgn(0, 0, width + 1, height + 1);
        SetWindowRgn(h as HWND, rgn, 1) != 0
    }
}

fn clear_region(h: Hwnd) -> bool {
    // SAFETY: a null region removes the window's region.
    unsafe { SetWindowRgn(h as HWND, std::ptr::null_mut(), 1) != 0 }
}

fn has_region(h: Hwnd) -> bool {
    // SAFETY: a scratch region, deleted after the read.
    unsafe {
        let rgn = CreateRectRgn(0, 0, 0, 0);
        let kind = GetWindowRgn(h as HWND, rgn);
        DeleteObject(rgn);
        kind > 1 // SIMPLEREGION or COMPLEXREGION
    }
}

fn rect_of(h: Hwnd) -> Rect {
    let mut r = RECT::default();
    // SAFETY: a plain read into a local.
    unsafe { GetWindowRect(h as HWND, &mut r) };
    Rect {
        x: r.left,
        y: r.top,
        width: r.right - r.left,
        height: r.bottom - r.top,
    }
}

fn ex_style(h: Hwnd) -> u32 {
    // SAFETY: a plain read.
    unsafe { GetWindowLongPtrW(h as HWND, GWL_EXSTYLE) as u32 }
}

/// One of the spike's pages as Win32 sees it: its top-level window (D's pages share one), and the
/// page's scale and physical size.
struct Item {
    label: String,
    kind: Kind,
    h: Hwnd,
    scale: f64,
    inner: (u32, u32),
}

/// The spike's pages of the current core, with their handles.
fn ours(app: &AppHandle) -> Vec<Item> {
    let list = state().windows.clone();
    list.into_iter()
        .filter_map(|(label, kind, _)| {
            if let Some(w) = app.get_webview_window(&label) {
                return Some(Item {
                    h: hwnd(&w),
                    scale: w.scale_factor().unwrap_or(0.0),
                    inner: w.inner_size().map_or((0, 0), |s| (s.width, s.height)),
                    label,
                    kind,
                });
            }
            let (h, scale, inner) = d::item(app, &label)?;
            Some(Item {
                label,
                kind,
                h,
                scale,
                inner,
            })
        })
        .collect()
}

fn handles(app: &AppHandle) -> Vec<Hwnd> {
    let mut hs: Vec<Hwnd> = ours(app).iter().map(|i| i.h).collect();
    hs.dedup();
    hs
}

fn handle(app: &AppHandle, label: &str) -> Hwnd {
    app.get_webview_window(label).map_or(0, |w| hwnd(&w))
}

/// Which window answers a click at `p` (physical): Windows' own answer (WindowFromPoint, which
/// other apps above the spike's windows can cover), and the answer among the spike's windows and
/// the desktop alone (the z-order walked from the top, honouring window regions), which is what
/// the owner gets where no other app covers the spot.
fn hit(app: &AppHandle, p: (i32, i32)) -> Value {
    let list = ours(app);
    let name = |h: Hwnd| {
        list.iter()
            .find(|i| i.h == h)
            .map(|i| format!("spike:{}", i.label))
    };
    // SAFETY: reads only.
    let real = unsafe {
        let root = GetAncestor(WindowFromPoint(POINT { x: p.0, y: p.1 }), GA_ROOT) as Hwnd;
        name(root).unwrap_or_else(|| format!("other:{}", probe::describe(root)))
    };
    let mut among = "desktop (no spike window)".to_string();
    // SAFETY: walking the z-order and reading rects and regions.
    unsafe {
        let mut cur = GetTopWindow(std::ptr::null_mut());
        while !cur.is_null() {
            let h = cur as Hwnd;
            if let Some(n) = name(h)
                && IsWindowVisible(cur) != 0
            {
                let r = rect_of(h);
                let inside =
                    p.0 >= r.x && p.1 >= r.y && p.0 < r.x + r.width && p.1 < r.y + r.height;
                let in_region = !has_region(h) || {
                    let rgn = CreateRectRgn(0, 0, 0, 0);
                    GetWindowRgn(cur, rgn);
                    let hit = PtInRegion(rgn, p.0 - r.x, p.1 - r.y) != 0;
                    DeleteObject(rgn);
                    hit
                };
                if inside && in_region && ex_style(h) & WS_EX_TRANSPARENT == 0 {
                    among = n;
                    break;
                }
            }
            cur = GetWindow(cur, GW_HWNDNEXT);
        }
    }
    json!({ "point": [p.0, p.1], "windowFromPoint": real, "amongSpikeWindows": among })
}

/// Every spike window: a tool window, out of Alt+Tab, below every other app; summed by kind.
fn snapshot(app: &AppHandle, stage: &str) -> Value {
    let own_exe = std::env::current_exe()
        .ok()
        .and_then(|p| p.file_name().map(|n| n.to_string_lossy().to_lowercase()))
        .unwrap_or_default();
    let list = ours(app);
    let handles = handles(app);
    let fg = focus::foreground();
    let mut kinds: HashMap<&str, (usize, bool, bool, bool)> = HashMap::new();
    let mut offenders = Vec::new();
    for Item { label, kind, h, .. } in &list {
        let above: Vec<String> = probe::visible_below(*h, &handles)
            .into_iter()
            .filter(|d| !allowed_below(d, &own_exe))
            .collect();
        let tool = probe::is_tool_window(*h) && !probe::is_app_window(*h);
        let alt = probe::in_alt_tab(*h);
        let e = kinds.entry(kind.name()).or_insert((0, true, true, true));
        e.0 += 1;
        e.1 &= tool;
        e.2 &= !alt;
        e.3 &= above.is_empty();
        if !tool || alt || !above.is_empty() {
            offenders.push(json!({ "label": label, "toolWindow": tool, "inAltTab": alt, "appWindowsBelow": above }));
        }
    }
    let by_kind: serde_json::Map<String, Value> = kinds
        .into_iter()
        .map(|(k, (n, tool, alt, bottom))| {
            (
                k.to_string(),
                json!({ "windows": n, "allToolWindows": tool, "noneInAltTab": alt, "allAtBottom": bottom }),
            )
        })
        .collect();
    // Whether the scene (or the backdrop) is below every other spike window: all of them sit at
    // HWND_BOTTOM, so their order among themselves is whatever the last re-bottom left, and a
    // full-area scene above a slot takes the slot's clicks.
    let base = list
        .iter()
        .find(|i| matches!(i.kind, Kind::Scene | Kind::Backdrop))
        .map(|i| i.h);
    let above_base: Vec<&str> = base.map_or(Vec::new(), |b| {
        let lower = below(b);
        list.iter()
            .filter(|i| i.h != b && lower.contains(&i.h))
            .map(|i| i.label.as_str())
            .collect()
    });
    json!({
        "stage": stage,
        "sceneLowestOfSpikeWindows": base.map(|_| above_base.is_empty()),
        "spikeWindowsBelowScene": above_base,
        "ok": offenders.is_empty() && !list.is_empty(),
        "foregroundIsSpikeWindow": handles.contains(&fg),
        "byKind": by_kind,
        "offenders": offenders,
    })
}

fn kinds_present(app: &AppHandle) -> Vec<(Kind, String, Hwnd)> {
    let mut seen = Vec::new();
    for i in ours(app) {
        if !seen.iter().any(|(k, _, _)| *k == i.kind) {
            seen.push((i.kind, i.label, i.h));
        }
    }
    seen
}

/// Another app's window the owner could Alt+Tab to: visible, in Alt+Tab, not ours, not the app
/// the owner is in.
fn other_app(app: &AppHandle, user_app: Hwnd) -> Hwnd {
    let ours = handles(app);
    // SAFETY: walking the z-order.
    unsafe {
        let mut cur = GetTopWindow(std::ptr::null_mut());
        while !cur.is_null() {
            let h = cur as Hwnd;
            if h != user_app && !ours.contains(&h) && probe::in_alt_tab(h) {
                return h;
            }
            cur = GetWindow(cur, GW_HWNDNEXT);
        }
    }
    0
}

/// The self-test's z-order steps against one window of each kind: activated (as a click does) and
/// raised; raised while the owner's app has the focus; and after an Alt+Tab to another app.
fn zorder(app: &AppHandle, user_app: Hwnd) -> Value {
    let mut out = serde_json::Map::new();
    let other = other_app(app, user_app);
    for (kind, label, h) in kinds_present(app) {
        let activated = on_main(app, move || focus::force_foreground(h)).unwrap_or(false);
        sleep(Duration::from_millis(400));
        probe::raise_to_top(h);
        sleep(Duration::from_millis(400));
        let after_activation = snapshot(app, "activated and raised");
        let mut returned = false;
        let mut while_user = Value::Null;
        if user_app != 0 {
            returned = on_main(app, move || focus::force_foreground(user_app)).unwrap_or(false);
            sleep(Duration::from_millis(300));
            probe::raise_to_top(h);
            sleep(Duration::from_millis(500));
            while_user = snapshot(app, "raised while the owner's app has the focus");
        }
        let mut alt_tab = Value::Null;
        if other != 0 {
            on_main(app, move || focus::force_foreground(h));
            sleep(Duration::from_millis(300));
            let switched = on_main(app, move || focus::force_foreground(other)).unwrap_or(false);
            sleep(Duration::from_millis(500));
            let mut s = snapshot(app, "after an Alt+Tab to another app");
            s["switched"] = json!(switched);
            alt_tab = s;
            if user_app != 0 {
                on_main(app, move || focus::force_foreground(user_app));
                sleep(Duration::from_millis(300));
            }
        }
        out.insert(
            kind.name().into(),
            json!({
                "window": label,
                "activationSucceeded": activated,
                "bottomAfterActivation": after_activation["ok"],
                "bottomWhileOwnersAppHasFocus": while_user["ok"],
                "focusReturned": returned,
                "bottomAfterAltTab": alt_tab["ok"],
                "altTabSwitched": alt_tab["switched"],
                "details": [after_activation, while_user, alt_tab],
            }),
        );
    }
    Value::Object(out)
}

/// A 100 logical px span stays 100 × the monitor's scale physical px: each window's inner size
/// against the logical size it was given, on whichever monitor it sits.
fn dpi(app: &AppHandle) -> Value {
    let sizes: HashMap<String, (f64, f64)> = state()
        .windows
        .iter()
        .map(|(l, _, s)| (l.clone(), *s))
        .collect();
    let mut by_kind: HashMap<String, Vec<Value>> = HashMap::new();
    let mut ok = true;
    for Item {
        label,
        kind,
        h,
        scale,
        inner,
    } in ours(app)
    {
        let Some(&(lw, lh)) = sizes.get(&label) else {
            continue;
        };
        let want = ((lw * scale).round() as u32, (lh * scale).round() as u32);
        let fine = inner.0.abs_diff(want.0) <= 1 && inner.1.abs_diff(want.1) <= 1;
        ok &= fine;
        let span = (100.0 * scale).round();
        by_kind
            .entry(kind.name().to_string())
            .or_default()
            .push(json!({
                "label": label, "dpi": probe::dpi(h), "scale": scale, "logical": [lw, lh],
                "physical": [inner.0, inner.1], "span100px": span, "ok": fine,
            }));
    }
    json!({ "ok": ok, "byKind": by_kind })
}

/// Click-through on a transparent spot of each kind: the scene's empty area, the backdrop's
/// corner outside the ring, a slot's and the focus window's bottom-right corner.
fn click_through(app: &AppHandle) -> Value {
    let mut out = serde_json::Map::new();
    for (kind, label, h) in kinds_present(app) {
        let r = rect_of(h);
        let p = match kind {
            Kind::Scene => (r.x + r.width - 100, r.y + r.height - 100),
            _ => (r.x + r.width - 8, r.y + r.height - 8),
        };
        let mut v = hit(app, p);
        v["window"] = json!(label);
        let ex = ex_style(h);
        v["layered"] = json!(ex & WS_EX_LAYERED != 0);
        v["exTransparent"] = json!(ex & WS_EX_TRANSPARENT != 0);
        v["noRedirectionBitmap"] = json!(ex & WS_EX_NOREDIRECTIONBITMAP != 0);
        v["passesThrough"] = json!(v["amongSpikeWindows"] != json!(format!("spike:{label}")));
        out.insert(kind.name().into(), v);
    }
    Value::Object(out)
}

/// Runs one of the spike's PowerShell scripts (apps/desktop/scripts) and reads its JSON line.
fn ps(script: &str, args: &[String]) -> Value {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("scripts")
        .join(script);
    let out = Command::new("powershell")
        .args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-File"])
        .arg(path)
        .args(args)
        .output();
    match out {
        Ok(o) => String::from_utf8_lossy(&o.stdout)
            .lines()
            .rev()
            .find_map(|l| serde_json::from_str(l.trim()).ok())
            .unwrap_or_else(
                || json!({ "error": format!("{script}: no JSON (exit {:?})", o.status.code()) }),
            ),
        Err(e) => json!({ "error": format!("{script}: {e}") }),
    }
}

fn core_pid(app: &AppHandle) -> u32 {
    app.state::<CoreProc>().pid()
}

/// measure-tree.ps1 on the shell's own pid (never by name: the installed app is running too), and
/// on core's, so the shell and WebView2 part is the difference.
fn memory(app: &AppHandle) -> Value {
    let shell = std::process::id();
    let core = core_pid(app);
    let tree = ps("measure-tree.ps1", &["-RootPid".into(), shell.to_string()]);
    let core_tree = ps("measure-tree.ps1", &["-RootPid".into(), core.to_string()]);
    let less = |k: &str| {
        let d = tree[k].as_f64().unwrap_or(0.0) - core_tree[k].as_f64().unwrap_or(0.0);
        (d * 10.0).round() / 10.0
    };
    json!({
        "shellAndWebView2": {
            "processes": tree["processes"].as_i64().unwrap_or(0) - core_tree["processes"].as_i64().unwrap_or(0),
            "workingSetMB": less("workingSetMB"),
            "privateWorkingSetMB": less("privateWorkingSetMB"),
            "privateBytesMB": less("privateBytesMB"),
        },
        "wholeTreeWithCore": tree,
        "core": core_tree,
    })
}

fn main_thread_time(app: &AppHandle) -> Option<u64> {
    on_main(app, || {
        let ft = |f: FILETIME| (u64::from(f.dwHighDateTime) << 32) | u64::from(f.dwLowDateTime);
        let (mut c, mut e, mut k, mut u) = (
            FILETIME::default(),
            FILETIME::default(),
            FILETIME::default(),
            FILETIME::default(),
        );
        // SAFETY: the pseudo-handle of the calling thread, which is the main thread here.
        unsafe { GetThreadTimes(GetCurrentThread(), &mut c, &mut e, &mut k, &mut u) };
        ft(k) + ft(u)
    })
}

/// CPU (the shell's main thread, the shell and WebView2 processes, core) and GPU over `seconds`.
fn cpu(app: &AppHandle, seconds: u64) -> Value {
    let t0 = main_thread_time(app);
    let wall = Instant::now();
    let mut v = ps(
        "spike-sample.ps1",
        &[
            "-RootPid".into(),
            std::process::id().to_string(),
            "-CorePid".into(),
            core_pid(app).to_string(),
            "-Seconds".into(),
            seconds.to_string(),
        ],
    );
    let t1 = main_thread_time(app);
    let elapsed = wall.elapsed().as_secs_f64();
    v["mainThreadCpuPercentOfOneCore"] = json!(
        t0.zip(t1)
            .map(|(a, b)| ((b - a) as f64 / 1e7 / elapsed * 10000.0).round() / 100.0)
    );
    v
}

/// Waits until every spike window of a core newer than `after_generation` has loaded its page
/// at least `more_than` times more than in `before`.
fn wait_loaded(
    after_generation: Option<u64>,
    before: &HashMap<String, u32>,
    limit: Duration,
) -> Option<Duration> {
    let t = Instant::now();
    while t.elapsed() < limit {
        {
            let s = state();
            let fresh = after_generation.is_none_or(|g| s.generation > g);
            if fresh
                && !s.windows.is_empty()
                && s.windows.iter().all(|(l, _, _)| {
                    s.loads.get(l).copied().unwrap_or(0) > before.get(l).copied().unwrap_or(0)
                })
            {
                return Some(t.elapsed());
            }
        }
        sleep(Duration::from_millis(20));
    }
    None
}

/// A renderer crash: every WebView2 renderer in the shell's tree is killed; each window must load
/// its page again (windows.rs, reload_on_crash).
fn renderer_crash(app: &AppHandle) -> Value {
    let before = state().loads.clone();
    let t = Instant::now();
    let killed = ps(
        "spike-kill-renderers.ps1",
        &["-RootPid".into(), std::process::id().to_string()],
    );
    let back = wait_loaded(None, &before, Duration::from_secs(30)).map(|_| t.elapsed());
    let missing: Vec<String> = {
        let s = state();
        s.windows
            .iter()
            .filter(|(l, _, _)| s.loads.get(l) <= before.get(l))
            .map(|(l, _, _)| l.clone())
            .collect()
    };
    sleep(Duration::from_secs(1));
    json!({
        "ok": back.is_some() && killed["killed"].as_i64().unwrap_or(0) > 0,
        "renderersKilled": killed["killed"],
        "msToEveryWindowReloaded": back.map(|d| d.as_millis()),
        "windowsNotReloaded": missing,
        "after": snapshot(app, "after the renderer crash"),
    })
}

/// Core crashes and comes back: every window reopens against the new core with a new token.
fn core_restart(app: &AppHandle) -> Value {
    let (generation, _) = windows::generation(app);
    let (old_tokens, old_labels) = {
        let s = state();
        let mut labels: Vec<String> = s.windows.iter().map(|(l, _, _)| l.clone()).collect();
        labels.sort();
        (s.tokens.values().cloned().collect::<Vec<_>>(), labels)
    };
    let t = Instant::now();
    let killed = core_proc::kill(app);
    let back = wait_loaded(Some(generation), &HashMap::new(), Duration::from_secs(60))
        .map(|_| t.elapsed());
    sleep(Duration::from_secs(1));
    let s = state();
    let mut labels: Vec<String> = s.windows.iter().map(|(l, _, _)| l.clone()).collect();
    labels.sort();
    let new_tokens: Vec<String> = s.tokens.values().cloned().collect();
    let all_new = !new_tokens.is_empty() && new_tokens.iter().all(|t| !old_tokens.contains(t));
    drop(s);
    json!({
        "ok": killed && back.is_some() && labels == old_labels && all_new,
        "coreKilled": killed,
        "msToEveryWindowReopened": back.map(|d| d.as_millis()),
        "sameWindows": labels == old_labels,
        "windows": labels.len(),
        "tokensMinted": new_tokens.len(),
        "everyTokenNew": all_new,
        "after": snapshot(app, "after the core restart"),
    })
}

/// The hub above the scene, and both below every other app.
fn layering(app: &AppHandle) -> Value {
    let (hub, scene) = (handle(app, HUB), handle(app, SCENE));
    let own_exe = std::env::current_exe()
        .ok()
        .and_then(|p| p.file_name().map(|n| n.to_string_lossy().to_lowercase()))
        .unwrap_or_default();
    let ours = handles(app);
    let at_bottom = |h: Hwnd| {
        h != 0
            && probe::visible_below(h, &ours)
                .iter()
                .all(|d| allowed_below(d, &own_exe))
    };
    let above = hub != 0 && scene != 0 && below(hub).contains(&scene);
    let (hub_bottom, scene_bottom) = (at_bottom(hub), at_bottom(scene));
    json!({
        "ok": above && hub_bottom && scene_bottom,
        "hubAboveScene": above,
        "hubBelowOtherApps": hub_bottom,
        "sceneBelowOtherApps": scene_bottom,
        "hubToolWindow": probe::is_tool_window(hub),
        "hubInAltTab": probe::in_alt_tab(hub),
    })
}

/// The orbs on the ring: a click on each must reach the scene, not the hub.
fn orb_hits(app: &AppHandle) -> Value {
    let Some((m, g)) = layout_now() else {
        return json!({ "error": "no monitor" });
    };
    let ring = physical(&m, g.ring);
    let (cx, cy) = (ring.x + ring.width / 2, ring.y + ring.height / 2);
    let r = f64::from(ring.width) / 2.0 - 14.0 * m.scale;
    let hits: Vec<Value> = (0..8)
        .map(|i| {
            let a = f64::from(i) * std::f64::consts::FRAC_PI_4;
            let p = (
                cx + (r * a.cos()).round() as i32,
                cy + (r * a.sin()).round() as i32,
            );
            hit(app, p)
        })
        .collect();
    let to_scene = hits
        .iter()
        .filter(|h| h["amongSpikeWindows"] == json!(format!("spike:{SCENE}")))
        .count();
    json!({ "orbs": hits.len(), "reachTheScene": to_scene, "ok": to_scene == hits.len(), "hits": hits })
}

/// Opens the in-gate hub, and times it from the request to its page loaded.
fn time_hub(app: &AppHandle, shape: HubShape) -> (Value, Hwnd) {
    let fg_before = focus::foreground();
    let t = Instant::now();
    let core = windows::core(app);
    let built = open_hub(app, core.as_ref(), shape);
    let built_ms = t.elapsed().as_millis();
    let mut visible_before_load = Value::Null;
    let mut loaded_ms = None;
    while t.elapsed() < Duration::from_secs(15) {
        if loads(HUB) > 0 {
            loaded_ms = Some(t.elapsed().as_millis());
            break;
        }
        if visible_before_load.is_null() && t.elapsed() > Duration::from_millis(500) {
            visible_before_load = json!(probe::is_visible(handle(app, HUB)));
        }
        sleep(Duration::from_millis(5));
    }
    sleep(Duration::from_millis(300));
    let fg_after = focus::foreground();
    let h = handle(app, HUB);
    (
        json!({
            "shape": format!("{shape:?}"),
            "error": built.err(),
            "msToWindowBuilt": built_ms,
            "msToPageLoaded": loaded_ms,
            "visibleBeforeItsPageLoaded": visible_before_load,
            "focusKept": fg_after == fg_before,
            "regionSet": has_region(h),
        }),
        h,
    )
}

/// A1: the in-gate hub over the scene. Ends with the region-shaped hub open, so the memory and the
/// other checks run with it.
fn hub_tests(app: &AppHandle, user_app: Hwnd) -> Value {
    // The transparent window, with the ring drawn by the scene beneath.
    let (mut transparent, _) = time_hub(app, HubShape::Transparent);
    transparent["layering"] = layering(app);
    transparent["orbHits"] = orb_hits(app);
    close(app, HUB);

    // Slow: core takes 2 s to answer the hub's page.
    ui::set_slow(Some(HUB), Duration::from_secs(2));
    let (slow, _) = time_hub(app, HubShape::Region);
    ui::set_slow(None, Duration::ZERO);
    close(app, HUB);

    // The window region.
    let (mut region, h) = time_hub(app, HubShape::Region);
    region["layering"] = layering(app);
    region["orbHits"] = orb_hits(app);
    let other = other_app(app, user_app);
    if user_app != 0 {
        on_main(app, move || focus::force_foreground(user_app));
        sleep(Duration::from_millis(400));
        region["afterOwnersAppActivated"] = layering(app);
    }
    // The owner clicks into the hub: does the activation lift the scene (its owner) above other
    // apps, and how soon do the two subclasses' re-bottoms put both back?
    let clicked = on_main(app, move || focus::force_foreground(h)).unwrap_or(false);
    let t = Instant::now();
    let mut samples = Vec::new();
    for at in [0u64, 20, 50, 100, 200, 400] {
        let wait = Duration::from_millis(at).saturating_sub(t.elapsed());
        sleep(wait);
        let l = layering(app);
        samples.push(json!({ "ms": t.elapsed().as_millis(), "ok": l["ok"],
            "sceneBelowOtherApps": l["sceneBelowOtherApps"], "hubAboveScene": l["hubAboveScene"] }));
    }
    let mut s = layering(app);
    s["hubHasFocus"] = json!(focus::foreground() == h);
    s["activationSucceeded"] = json!(clicked);
    s["samplesAfterActivation"] = json!(samples);
    region["afterClickIntoHub"] = s;
    // The order of the two re-bottoms: hub then scene, and scene then hub.
    let scene = handle(app, SCENE);
    let mut order = serde_json::Map::new();
    for (name, first, second) in [("hubThenScene", h, scene), ("sceneThenHub", scene, h)] {
        subclass::rebottom_later(first);
        subclass::rebottom_later(second);
        sleep(Duration::from_millis(300));
        order.insert(name.into(), layering(app));
    }
    region["rebottomOrder"] = Value::Object(order);
    region["regionAt150"] = region_on_second_monitor(app, h);
    if other != 0 {
        let switched = on_main(app, move || focus::force_foreground(other)).unwrap_or(false);
        sleep(Duration::from_millis(500));
        let mut s = layering(app);
        s["switched"] = json!(switched);
        region["afterAltTab"] = s;
    }
    if user_app != 0 {
        on_main(app, move || focus::force_foreground(user_app));
        sleep(Duration::from_millis(300));
    }
    region["fallbackForm"] = fallback_form(app, h);
    json!({ "transparent": transparent, "slowHub": slow, "region": region })
}

/// The elliptic region on the owned, subclassed hub on the other monitor (the portrait one at
/// 150% on the owner's desk): the same logical size, the region set in physical pixels there, a
/// click at its centre reaching the hub and one at its corner (outside the ellipse) not.
fn region_on_second_monitor(app: &AppHandle, h: Hwnd) -> Value {
    let (Some(w), Some(m), Some((_, g))) = (app.get_webview_window(HUB), secondary(), layout_now())
    else {
        return json!({ "measured": false, "why": "no second monitor" });
    };
    let before = rect_of(h);
    let r = physical(
        &m,
        LRect {
            x: 40.0,
            y: 200.0,
            ..g.hub
        },
    );
    let _ = w.set_position(PhysicalPosition::new(r.x, r.y));
    sleep(Duration::from_millis(200));
    let _ = w.set_size(PhysicalSize::new(r.width as u32, r.height as u32));
    on_main(app, move || set_ellipse(h, r.width, r.height));
    sleep(Duration::from_millis(500));
    let there = rect_of(h);
    let centre = hit(app, (there.x + there.width / 2, there.y + there.height / 2));
    let corner = hit(app, (there.x + 6, there.y + 6));
    let size_ok = there.width == r.width && there.height == r.height;
    let scale = w.scale_factor().unwrap_or(0.0);
    let result = json!({
        "measured": true,
        "monitorScale": m.scale,
        "windowScale": scale,
        "dpi": probe::dpi(h),
        "logicalSide": g.hub.w,
        "physicalSize": [there.width, there.height],
        "sizeOk": size_ok,
        "regionSet": has_region(h),
        "centreHit": centre["amongSpikeWindows"],
        "cornerHit": corner["amongSpikeWindows"],
        "ok": size_ok && has_region(h)
            && centre["amongSpikeWindows"] == json!(format!("spike:{HUB}"))
            && corner["amongSpikeWindows"] != json!(format!("spike:{HUB}")),
        "layering": layering(app),
    });
    let _ = w.set_position(PhysicalPosition::new(before.x, before.y));
    sleep(Duration::from_millis(200));
    let _ = w.set_size(PhysicalSize::new(before.width as u32, before.height as u32));
    on_main(app, move || set_ellipse(h, before.width, before.height));
    sleep(Duration::from_millis(300));
    result
}

/// The fallback form: the hub takes the whole work area for one page, then goes back into the
/// gate.
fn fallback_form(app: &AppHandle, h: Hwnd) -> Value {
    let Some(w) = app.get_webview_window(HUB) else {
        return json!({ "ok": false, "error": "no hub" });
    };
    let Some(m) = primary() else {
        return json!({ "ok": false, "error": "no monitor" });
    };
    let before = rect_of(h);
    let t = Instant::now();
    on_main(app, move || clear_region(h));
    let _ = w.set_position(PhysicalPosition::new(m.work.x, m.work.y));
    let _ = w.set_size(PhysicalSize::new(m.work.width as u32, m.work.height as u32));
    let ms_out = t.elapsed().as_millis();
    sleep(Duration::from_millis(500));
    let full = rect_of(h);
    let covers = full == m.work;
    let while_full = layering(app);
    let t = Instant::now();
    let _ = w.set_position(PhysicalPosition::new(before.x, before.y));
    let _ = w.set_size(PhysicalSize::new(before.width as u32, before.height as u32));
    on_main(app, move || set_ellipse(h, before.width, before.height));
    let ms_back = t.elapsed().as_millis();
    sleep(Duration::from_millis(500));
    let back = rect_of(h) == before && has_region(h);
    json!({
        "ok": covers && back && while_full["ok"] == true,
        "coversWorkArea": covers,
        "msToFullView": ms_out,
        "whileFull": while_full,
        "msBackToGate": ms_back,
        "backInGateWithRegion": back,
    })
}

/// The hub refused: core is held down (as an install does) and the hub opens meanwhile; it must
/// show the fallback page, then core's page once core is back with the scene.
fn refused_hub(app: &AppHandle) -> Value {
    let hold = app.state::<Config>().hold_file();
    let (generation, _) = windows::generation(app);
    if std::fs::write(&hold, r#"{"by":"spike"}"#).is_err() {
        return json!({ "ok": false, "error": "could not write the hold file" });
    }
    core_proc::restart(app);
    let t = Instant::now();
    while core_pid(app) != 0 && t.elapsed() < Duration::from_secs(10) {
        sleep(Duration::from_millis(20));
    }
    let stopped = core_pid(app) == 0;
    close(app, HUB);
    let t = Instant::now();
    let opened = open_hub(app, None, HubShape::Region).err();
    let fallback = wait_served(HUB, Served::Fallback);
    let ms_fallback = t.elapsed().as_millis();
    let scene_stayed = probe::is_visible(handle(app, SCENE));
    let _ = std::fs::remove_file(&hold);
    let back = wait_loaded(Some(generation), &HashMap::new(), Duration::from_secs(60));
    let page_back = wait_served(HUB, Served::Core);
    json!({
        "ok": stopped && fallback && back.is_some() && page_back,
        "coreStopped": stopped,
        "openError": opened,
        "fallbackShown": fallback,
        "msToFallback": ms_fallback,
        "sceneStayedOnScreen": scene_stayed,
        "msToEverythingBackAfterHold": back.map(|d| d.as_millis()),
        "hubPageBackWithCore": page_back,
    })
}

fn wait_served(label: &str, page: Served) -> bool {
    let t = Instant::now();
    while t.elapsed() < Duration::from_secs(8) {
        if ui::served(label) == Some(page) {
            return true;
        }
        sleep(Duration::from_millis(20));
    }
    false
}

pub fn run(app: AppHandle, user_app: Hwnd, started: Instant) {
    thread::spawn(move || {
        let Some(args) = ARGS.get() else {
            return;
        };
        let report = measure(&app, args, user_app, started);
        let text = serde_json::to_string_pretty(&report).unwrap_or_default();
        let tmp = args.report.with_extension("tmp");
        if std::fs::write(&tmp, text)
            .and_then(|()| std::fs::rename(&tmp, &args.report))
            .is_err()
        {
            error!("spike: could not write the report");
        }
        info!(
            "spike {} with {} pages done",
            args.candidate.name(),
            args.pages
        );
        core_proc::stop(&app);
        app.exit(0);
    });
}

fn measure(app: &AppHandle, args: &Args, user_app: Hwnd, started: Instant) -> Value {
    let Some(_) = wait_loaded(Some(0), &HashMap::new(), Duration::from_secs(120)) else {
        return json!({ "candidate": args.candidate.name(), "pages": args.pages,
            "error": "the windows never loaded", "windows": state().windows.len() });
    };
    let ms_loaded = started.elapsed().as_millis();
    sleep(Duration::from_millis(500));
    let focus_kept = user_app != 0 && focus::foreground() == user_app;
    let mut r = json!({
        "candidate": args.candidate.name(),
        "pages": args.pages,
        "tauri": tauri::VERSION,
        "msFromStartToEveryPageLoaded": ms_loaded,
        "ownersAppKeptFocusAfterOpen": focus_kept,
        "ownersAppKnown": user_app != 0,
    });
    if args.candidate == Candidate::A1 {
        r["hub"] = hub_tests(app, user_app);
    }
    let counts: HashMap<&str, usize> = state().windows.iter().fold(HashMap::new(), |mut m, w| {
        *m.entry(w.1.name()).or_default() += 1;
        m
    });
    r["windowsByKind"] = json!(counts);
    r["monitors"] = json!(
        monitors::all()
            .iter()
            .map(|m| json!({ "primary": m.primary, "scale": m.scale,
                "work": [f64::from(m.work.width) / m.scale, f64::from(m.work.height) / m.scale] }))
            .collect::<Vec<_>>()
    );
    sleep(Duration::from_secs(15));
    r["memory"] = memory(app);
    r["cpu10s"] = cpu(app, 10);
    r["snapshot"] = snapshot(app, "after load");
    r["dpi"] = dpi(app);
    r["clickThrough"] = click_through(app);
    r["zOrder"] = zorder(app, user_app);
    if args.idle_minutes > 0 {
        let cpu = cpu(app, args.idle_minutes * 60);
        r["idle"] = json!({ "minutes": args.idle_minutes, "cpu": cpu, "memoryAfter": memory(app) });
    }
    r["rendererCrash"] = renderer_crash(app);
    r["coreRestart"] = core_restart(app);
    if args.candidate == Candidate::A1 {
        r["refusedHub"] = refused_hub(app);
    }
    r["snapshotAtEnd"] = snapshot(app, "at the end");
    r
}

/// D: one transparent window on the primary's work area, its pages child webviews (Tauri's
/// unstable multi-webview API): the scene filling it under `scene`, the focus view and the slots
/// under `plugin:example`, each with its own init script and token.
#[cfg(feature = "spike-d")]
mod d {
    use super::*;
    use tauri::window::WindowBuilder;
    use tauri::{PhysicalPosition, Webview, WebviewBuilder};

    const WINDOW: &str = "s-d";

    pub fn item(app: &AppHandle, label: &str) -> Option<(Hwnd, f64, (u32, u32))> {
        let wv: Webview = app.get_webview(label)?;
        let window = wv.window();
        let h = window.hwnd().ok()?.0 as Hwnd;
        let size = wv.size().ok()?;
        Some((
            h,
            window.scale_factor().unwrap_or(0.0),
            (size.width, size.height),
        ))
    }

    pub fn open(app: &AppHandle, core: &Core, m: &Monitor, g: &Geometry) {
        if let Some(w) = app.get_window(WINDOW) {
            let _ = w.destroy();
            let t = Instant::now();
            while app.get_window(WINDOW).is_some() && t.elapsed() < Duration::from_secs(5) {
                sleep(Duration::from_millis(10));
            }
        }
        let window = match WindowBuilder::new(app, WINDOW)
            .title("Silas Portals spike: D")
            .decorations(false)
            .transparent(true)
            .shadow(false)
            .resizable(false)
            .skip_taskbar(true)
            .always_on_bottom(true)
            .focused(false)
            .visible(false)
            .build()
        {
            Ok(w) => w,
            Err(e) => {
                error!("spike D: no window: {e}");
                return;
            }
        };
        let r = physical(m, g.scene);
        let _ = window.set_position(PhysicalPosition::new(r.x, r.y));
        let _ = window.set_size(PhysicalSize::new(r.width as u32, r.height as u32));
        let h = window.hwnd().map_or(0, |h| h.0 as Hwnd);
        if on_main(app, move || subclass::pin_to_desktop(h)) != Some(true) {
            warn!("spike D: could not pin the window to the desktop");
        }
        let config = app.state::<Config>();
        let mut pages = vec![(SCENE.to_string(), Kind::Scene, g.scene, "scene")];
        pages.push((FOCUS.to_string(), Kind::Focus, g.focus, "plugin:example"));
        for (i, s) in g.slots.iter().enumerate() {
            pages.push((
                format!("s-slot-{:02}", i + 1),
                Kind::Slot,
                *s,
                "plugin:example",
            ));
        }
        for (label, kind, rect, scope) in pages {
            let minted = match core.mint(&format!("window:{}", kind.name()), &[scope]) {
                Ok(m) => m,
                Err(e) => {
                    error!("spike D: {label}: {e}");
                    continue;
                }
            };
            let mut b = WebviewBuilder::new(&label, WebviewUrl::App("widget.html#/example".into()))
                .data_directory(config.webview_dir())
                .additional_browser_args(&windows::browser_args(app))
                .transparent(true)
                .initialization_script(windows::boot_script(core, &minted.token))
                .on_page_load(|w, p| {
                    if p.event() == PageLoadEvent::Finished {
                        loaded(w.label());
                    }
                });
            if kind == Kind::Scene {
                b = b.initialization_script(scene_script(g.ring));
            }
            let pr = physical(m, rect);
            let at = PhysicalPosition::new(pr.x - r.x, pr.y - r.y);
            match window.add_child(b, at, PhysicalSize::new(pr.width as u32, pr.height as u32)) {
                Ok(wv) => {
                    reload_on_crash(&wv);
                    let mut s = state();
                    s.tokens.insert(label.clone(), minted.id);
                    s.windows.push((label, kind, (rect.w, rect.h)));
                }
                Err(e) => error!("spike D: {label}: {e}"),
            }
        }
        subclass::show_no_activate(h);
    }

    /// windows::reload_on_crash, for a child webview.
    fn reload_on_crash(wv: &Webview) {
        use webview2_com::Microsoft::Web::WebView2::Win32::{
            COREWEBVIEW2_PROCESS_FAILED_KIND,
            COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED,
            COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE,
        };
        use webview2_com::ProcessFailedEventHandler;
        let _ = wv.with_webview(|webview| {
            // SAFETY: with_webview runs this on the webview's own thread.
            unsafe {
                let Ok(core_webview) = webview.controller().CoreWebView2() else {
                    return;
                };
                let handler = ProcessFailedEventHandler::create(Box::new(|sender, args| {
                    let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
                    if let Some(args) = args {
                        args.ProcessFailedKind(&mut kind)?;
                    }
                    if (kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED
                        || kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE)
                        && let Some(webview) = sender
                    {
                        webview.Reload()?;
                    }
                    Ok(())
                }));
                let mut token = 0i64;
                let _ = core_webview.add_ProcessFailed(&handler, &mut token);
            }
        });
    }
}

#[cfg(not(feature = "spike-d"))]
mod d {
    use super::*;

    pub fn item(_app: &AppHandle, _label: &str) -> Option<(Hwnd, f64, (u32, u32))> {
        None
    }

    pub fn open(_app: &AppHandle, _core: &Core, _m: &Monitor, _g: &Geometry) {
        error!("spike: D needs a build with --features spike-d");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(a: &[&str]) -> impl Iterator<Item = OsString> {
        a.iter().map(OsString::from).collect::<Vec<_>>().into_iter()
    }

    #[test]
    fn the_spike_runs_only_with_its_flag() {
        assert_eq!(parse(args(&["--selftest", "r.json"])), Ok(None));
        let a = parse(args(&[
            "--", "--spike", "a1", "--pages", "20", "--report", "r.json",
        ]))
        .unwrap()
        .unwrap();
        assert_eq!(
            (a.candidate, a.pages, a.idle_minutes),
            (Candidate::A1, 20, 0)
        );
        assert!(parse(args(&["--spike", "b", "--report", "r.json"])).is_err());
        assert!(parse(args(&["--spike", "a"])).is_err());
    }

    #[test]
    fn the_gate_sits_bottom_left_and_the_hub_inside_it() {
        let g = geometry(2560.0, 1392.0, RING_CAP, 20);
        assert_eq!((g.ring.x, g.ring.y + g.ring.h), (24.0, 1368.0));
        assert_eq!(g.hub.w, (0.72 * RING_CAP).round());
        let centre = |r: LRect| (r.x + r.w / 2.0, r.y + r.h / 2.0);
        assert_eq!(centre(g.hub), centre(g.ring));
        // Nothing overlaps the gate, and every slot is on the work area.
        assert!(g.focus.x >= g.ring.x + g.ring.w);
        assert!(
            g.slots
                .iter()
                .all(|s| s.x >= g.focus.x + g.focus.w && s.x + s.w <= 2560.0)
        );
    }
}
