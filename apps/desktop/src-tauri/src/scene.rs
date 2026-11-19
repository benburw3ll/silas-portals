// The desktop scene's windows (#389, ADR-0030). In the layout's scene mode core_ready opens these
// instead of one window per widget (windows.rs):
// - the scene window (label `scene`): its monitor's whole work area, transparent, a tool window
//   pinned below everything (win/subclass.rs), shown without activation, loading scene.html under
//   a token with the single scope `scene`. Only its window region takes clicks (win/region.rs):
//   on these windows a transparent pixel never passes a click through to the desktop;
// - one focus window at most: a widget window (windows.rs, open_widget) under `plugin:<id>`, owned
//   by the scene window so Win32 keeps it above the scene, placed inside the ring (#436), at
//   the focus rect (the outside stage) for a body too wide for it, or on the hub screen as the
//   portal's page (#468), moved between them without a reload;
// - the scene's hub: the hub's page and an `admin` token in a window owned by the scene window,
//   on the hub screen (a rectangle beside the gate, ADR-0031), closed when the owner leaves;
// - a slot window (label `s-<slot>`, ADR-0032) for each glance slot whose chosen view is a
//   `card`: the portal's own card page under a token with the single scope `plugin:<id>`, owned
//   by the scene window, opaque, at the slot's rect, never resized by its page, reconciled on
//   every apply (open the missing, close the stale, move the kept). Its one command is
//   slot_expand (capabilities/slot.json).
// The scene page asks for them through the commands at the bottom (capabilities/scene.json),
// each checked against the calling window's label. The geometry is layout::scene's; this module
// applies it. The scene lives on the gate monitor, else the primary (an unplugged gate monitor),
// and is placed again on every display change, on the settings core holds.
// Never hold the state lock while calling into Tauri (see windows.rs).
use std::sync::{Mutex, MutexGuard};
use std::thread;
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use tauri::webview::PageLoadEvent;
use tauri::{
    AppHandle, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindow, WindowEvent,
};

use crate::bar;
use crate::core_api::{Core, SceneSettings};
use crate::layout::scene::console::{
    self as console_geo, ConsoleInput, ConsoleParts, KEPT_MAX_H, KEPT_MAX_W,
};
use crate::layout::scene::door::Door;
use crate::layout::scene::{self as geo, GateStyle, LRect, SceneInput, ScenePlan};
use crate::layout::{self, Monitor, Rect};
use crate::log::{error, info, warn};
use crate::tray;
use crate::win::{self, Hwnd, region};
use crate::windows::{self, HUB, WIDGET_PREFIX, hwnd, on_main};

pub const SCENE: &str = "scene";
/// The tray's line when the scene could not run (ADR-0030, decision 9): the saved mode stays.
pub const FELL_BACK_LINE: &str = "Scene unavailable: showing widgets";
/// A scene page that hasn't called scene_ready by then, twice in a row, falls back.
const READY_WITHIN: Duration = Duration::from_secs(10);
/// Two renderer failures within this fall back.
const CRASHES_WITHIN: Duration = Duration::from_secs(60);
/// The scene's hub shows once its page has loaded, or after this anyway.
const HUB_SHOW_AFTER: Duration = Duration::from_millis(300);
/// The hub screen's window colour before its page paints: the panel's iron, `--scene-iron` in
/// apps/ui/src/hub/Hub.module.css.
const HUB_IRON: tauri::window::Color = tauri::window::Color(0x18, 0x14, 0x1d, 0xff);
/// The smallest place the collection opens in (logical px): its preview column, two tile columns
/// and a few rows (Collection.tsx).
const MIN_COLLECTION: (f64, f64) = (420.0, 300.0);
/// A slot window's label: this and the slot's index (ADR-0032).
pub const SLOT_PREFIX: &str = "s-";
/// A card shows once its page has loaded, or after this anyway, as the scene's hub does.
const CARD_SHOW_AFTER: Duration = Duration::from_millis(300);
/// Dispatched on the scene page with its rects whenever the shell places the scene again.
const RECTS_EVENT: &str = "wb:scene";

#[derive(Default)]
pub struct Scene(Mutex<State>);

#[derive(Default)]
struct State {
    /// The scene's settings from core's GET /v1/layout (#387).
    settings: SceneSettings,
    /// The scene's windows are this run's (scene mode, and it has not fallen back).
    on: bool,
    /// The scene failed this run: the widgets show until the shell starts again.
    fell_back: bool,
    /// The self-test's stand-in for an unplugged monitor: the monitors to place on.
    monitors: Option<Vec<Monitor>>,
    /// The self-test's stand-in for the slots' chosen portals (#472); None: the setting's.
    slot_portals: Option<Vec<Option<String>>>,
    /// The self-test's gate monitor (Some(None): the primary); None: the setting's.
    gate: Option<Option<String>>,
    /// Where the scene was placed last, and on which monitor.
    /// In the door style, the door's scale and parts too (#594).
    placed: Option<(Monitor, ScenePlan, Option<Door>)>,
    /// In the console style (#695), its parts as placed last; None in any other style.
    console: Option<ConsoleParts>,
    /// The console's body is open under its strip (scene_console). Closed at start, and
    /// forgotten on a restart as the focus is.
    console_open: bool,
    /// The self-test's stand-in for the gate's style; None: the setting's.
    style: Option<GateStyle>,
    /// The plugin whose focus view is open.
    focus: Option<String>,
    /// The open focus view was asked for from the keyboard while the scene had it, so its window
    /// takes the keyboard (the one window that may, #392).
    focus_keys: bool,
    /// Where the open focus view is: inside the ring (#436), in the outside stage (a body measured
    /// wider than the ring's box moves there once, and stays until it closes), on the hub
    /// screen, popped out as the portal's page (#468), or under the slot it was opened from (#472).
    place: FocusPlace,
    /// Where a body on the hub screen goes back to: the ring, the stage or the slot it was in.
    back: FocusPlace,
    /// The body in the ring is on its way to the stage (claim_stage): one move, one thread.
    staging: bool,
    /// A move the focus view asked for (widget_page) and a thread is about to carry: the latest.
    page_ask: Option<bool>,
    /// The scene's hub is open on the hub screen (ADR-0031).
    hub: bool,
    /// The scene's hub was entered from the keyboard while the scene had it, so it takes the
    /// keyboard when shown (#393), and gives it back to the scene when it leaves with it.
    hub_keys: bool,
    /// The scene's hub took the keyboard when shown.
    hub_keys_held: bool,
    /// Which scene hub is the current one (one more per entry), so a leave meant for a hub that
    /// has gone never closes the next one (#479).
    hub_instance: u64,
    /// The collection ("All portals", #466) is open in the outside stage's place. One thing is
    /// open at a time: opening it closes a body and leaves the hub; a body or an entry closes it.
    collection: bool,
    /// Which scene window is the current one (one more per open), and the last one ready.
    instance: u64,
    ready: u64,
    /// Scene windows in a row that never said they were ready.
    misses: u32,
    /// When the scene's renderer failed lately.
    crashes: Vec<Instant>,
    /// The slot windows open now (ADR-0032), by slot. One that did not close when asked stays
    /// here, so no second opens beside it.
    cards: Vec<Option<OpenCard>>,
    /// The bodies kept open beside the console (#700), in the saved order: one widget window
    /// each, owned by the scene window. One that did not close when asked stays here, so no
    /// second window opens with its label.
    kept: Vec<OpenKept>,
}

/// A slot window the shell opened: the portal and the card view it runs, and its token's id.
#[derive(Clone, Debug, PartialEq)]
struct OpenCard {
    plugin: String,
    view: String,
    token: String,
}

impl OpenCard {
    fn key(&self) -> (String, String) {
        (self.plugin.clone(), self.view.clone())
    }
}

/// Where the one focus window is (#468): inside the ring at its cap with the ring's elliptic
/// region; in the outside stage, a plain rectangle at `plan.focus` for a body too wide for the
/// ring; on the hub screen at `plan.screen`, no region, the ring at idle, as the portal's page; or
/// under slot `i` (#472), a plain opaque rectangle at most `plan.slot_bodies[i]`, from its top-left;
/// or in the console's pane (#695), a plain opaque rectangle at `plan.interior`, the pane.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum FocusPlace {
    Ring,
    #[default]
    Stage,
    Screen,
    Slot(usize),
    Pane,
}

impl FocusPlace {
    /// The page's word for it (focus.ts): `wb:focus-place`'s detail and the rects' `focusPlace`.
    pub fn word(self) -> &'static str {
        match self {
            FocusPlace::Ring => "ring",
            FocusPlace::Stage => "stage",
            FocusPlace::Screen => "page",
            FocusPlace::Slot(_) => "slot",
            FocusPlace::Pane => "pane",
        }
    }

    /// The plan's rect for a body here, in the scene's logical pixels. A slot the plan no longer
    /// has (the rail changed meanwhile) falls back to the stage's.
    fn rect(self, plan: &ScenePlan) -> LRect {
        match self {
            FocusPlace::Ring | FocusPlace::Pane => plan.interior,
            FocusPlace::Stage => plan.focus,
            FocusPlace::Screen => plan.screen,
            FocusPlace::Slot(i) => plan.slot_bodies.get(i).copied().unwrap_or(plan.focus),
        }
    }

    /// Where a window `width` logical pixels wide goes here: the rect's top-left, except under a
    /// slot (#585), where the body hangs from the slot's left edge by its own width.
    fn rect_for(self, plan: &ScenePlan, work: &LRect, width: f64) -> LRect {
        match self {
            FocusPlace::Slot(i) => plan.slots.get(i).map_or_else(
                || self.rect(plan),
                |slot| geo::slot_body_at(work, slot, width),
            ),
            _ => self.rect(plan),
        }
    }
}

/// Where a body leaving the hub screen goes: back under the slot it came from (#472), to the
/// console's pane it came from (#695), to the ring it came from while the ring's box still holds a
/// body, else the outside stage.
fn back_from_screen(back: FocusPlace, ring_holds_a_body: bool) -> FocusPlace {
    match back {
        FocusPlace::Slot(_) | FocusPlace::Pane => back,
        FocusPlace::Ring if ring_holds_a_body => FocusPlace::Ring,
        _ => FocusPlace::Stage,
    }
}

/// Whether slot `slot` may open `plugin`'s body under it (#472): the slot is on the rail (`slots`
/// of them) and its chosen view is that portal's, as core's scene settings say, never the page.
fn slot_allows(
    slots: usize,
    portals: &[Option<String>],
    slot: usize,
    plugin: &str,
) -> Result<(), String> {
    if slot >= slots {
        return Err("no such slot".into());
    }
    if portals.get(slot).and_then(Option::as_deref) != Some(plugin) {
        return Err("that slot does not show this portal".into());
    }
    Ok(())
}

/// Whether the window `label` may move itself between the ring and the hub screen: only the open
/// focus view's own window (widget_page).
pub fn may_move(focus: Option<&str>, label: &str) -> bool {
    label
        .strip_prefix(WIDGET_PREFIX)
        .is_some_and(|p| !p.is_empty() && focus == Some(p))
}

/// Opening and closing the focus view and the scene's hub, one request at a time.
static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());
/// Placing the scene's windows (apply), one at a time: some callers (scene_rects, a display
/// change) do not take ONE_AT_A_TIME. Never taken on the main thread.
static APPLY: Mutex<()> = Mutex::new(());
/// The focus view's webview colour in the ring and the stage: see-through. On the hub screen it
/// is HUB_IRON until its page paints (#468): a rectangle with no region takes every click on it,
/// so it is never an invisible window, as the hub's is not.
const CLEAR: tauri::window::Color = tauri::window::Color(0, 0, 0, 0);
/// Opening, reopening, falling back and core going: one at a time, so two never race for the
/// `scene` label. Taken by the public entry points only, never twice on one thread.
static LIFE: Mutex<()> = Mutex::new(());

fn life() -> MutexGuard<'static, ()> {
    LIFE.lock().unwrap_or_else(|e| e.into_inner())
}

fn state(app: &AppHandle) -> MutexGuard<'_, State> {
    app.state::<Scene>()
        .inner()
        .0
        .lock()
        .unwrap_or_else(|e| e.into_inner())
}

/// Whether core_ready opens the scene: the mode is scene, and it has not failed this run.
pub fn wanted(app: &AppHandle, settings: &SceneSettings) -> bool {
    settings.scene_mode && !state(app).fell_back
}

pub fn set_settings(app: &AppHandle, settings: SceneSettings) {
    state(app).settings = settings;
}

pub fn fell_back(app: &AppHandle) -> bool {
    state(app).fell_back
}

/// The scene's windows are this run's.
pub fn on(app: &AppHandle) -> bool {
    state(app).on
}

/// The scene's hub is open (not the plain hub window the tray opens).
pub fn hub_open(app: &AppHandle) -> bool {
    state(app).hub
}

/// core_ready closes every window: none of the scene's is open any more.
pub fn forget_windows(app: &AppHandle) {
    let mut s = state(app);
    s.on = false;
    s.focus = None;
    s.focus_keys = false;
    s.place = FocusPlace::default();
    s.back = FocusPlace::default();
    s.hub = false;
    s.collection = false;
    s.console_open = false;
    drop(s);
    // After any reconcile in flight, which would write its list back over this one; the kept
    // bodies stay listed until their windows are gone (reconcile_kept drops them), so a fit
    // landing while core_ready closes them is still a kept body's.
    let _cards = cards_lock();
    state(app).cards.clear();
    drop(_cards);
    let _kept = kept_lock();
}

/// The scene window and the scene's hub (the hotkey shows and hides them with the widgets; the
/// focus view is a widget window, so it is among those).
pub fn windows(app: &AppHandle) -> Vec<WebviewWindow> {
    let hub = hub_open(app);
    let mut ws: Vec<WebviewWindow> = app.get_webview_window(SCENE).into_iter().collect();
    if hub {
        ws.extend(app.get_webview_window(HUB));
    }
    ws.extend(card_windows(app));
    ws.extend(kept_windows(app, true));
    ws
}

/// A slot window's label.
fn card_label(slot: usize) -> String {
    format!("{SLOT_PREFIX}{slot}")
}

/// The slot a slot window's label names (`s-<n>`, n a slot index); None for any other label.
pub fn card_slot(label: &str) -> Option<usize> {
    let n = label.strip_prefix(SLOT_PREFIX)?;
    if n.is_empty() || n.len() > 2 || !n.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    n.parse().ok()
}

/// The slot windows there are now (the hotkey hides and shows them with the scene).
fn card_windows(app: &AppHandle) -> Vec<WebviewWindow> {
    let n = state(app).cards.len();
    (0..n)
        .filter_map(|i| app.get_webview_window(&card_label(i)))
        .collect()
}

/// Where the open focus view is, in physical pixels, when `label` is its window: the ring's
/// inside, the focus rect or the hub screen.
pub fn focus_rect(app: &AppHandle, label: &str) -> Option<Rect> {
    focus_place(app, label).map(|(r, _)| r)
}

/// That rect and its monitor's scale, so the view is capped in that monitor's pixels whichever
/// monitor the window was made on.
pub fn focus_place(app: &AppHandle, label: &str) -> Option<(Rect, f64)> {
    let s = state(app);
    if !may_move(s.focus.as_deref(), label) {
        return None;
    }
    let (m, plan, _) = s.placed.as_ref()?;
    Some((geo::scene_physical(m, &s.place.rect(plan)), m.scale))
}

/// Where the open focus view's window goes, in physical pixels, when `label` is its window and
/// it is `width` physical pixels wide: its place's top-left, except under a slot, where it hangs
/// from the slot's left edge by that width (#585). Its size stays capped by `focus_place`.
pub fn focus_at(app: &AppHandle, label: &str, width: i32) -> Option<Rect> {
    let s = state(app);
    if !may_move(s.focus.as_deref(), label) {
        return None;
    }
    let (m, plan, _) = s.placed.as_ref()?;
    let r = s
        .place
        .rect_for(plan, &geo::scene_work(m), f64::from(width) / m.scale);
    Some(geo::scene_physical(m, &r))
}

/// The open focus view's place, when `label` is its window.
pub fn place_of(app: &AppHandle, label: &str) -> Option<FocusPlace> {
    let s = state(app);
    may_move(s.focus.as_deref(), label).then_some(s.place)
}

/// Whether `label` is the open focus view and on the hub screen: its window is the screen's
/// size, whatever the body measures (windows.rs, fit).
pub fn on_screen(app: &AppHandle, label: &str) -> bool {
    place_of(app, label) == Some(FocusPlace::Screen)
}

/// The side of the ring's box in logical pixels, when `label` is the open focus view's window and
/// it is inside the ring; in the console's pane (#695), the pane's width. A body measured wider
/// goes to the outside stage (windows.rs, fit), and the window keeps the place's rect meanwhile.
pub fn ring_box(app: &AppHandle, label: &str) -> Option<f64> {
    let s = state(app);
    if !may_move(s.focus.as_deref(), label) {
        return None;
    }
    let (_, plan, door) = s.placed.as_ref()?;
    match s.place {
        FocusPlace::Ring => Some(body_box(plan, door.as_ref())),
        FocusPlace::Pane => Some(plan.interior.width),
        _ => None,
    }
}

/// The width a body in the gate has: in the ring, the box inside its circle (RING_BOX of the
/// inside); in the door, the doorway's body rect whole, since the door holds a rectangle (#594).
fn body_box(plan: &ScenePlan, door: Option<&Door>) -> f64 {
    match door {
        Some(_) => plan.interior.width,
        None => geo::ring_box(&plan.interior),
    }
}

/// Claims the move of `label`'s body from the ring to the stage: true once per body, so a page
/// fitting again and again starts one to_stage, not a thread per fit.
pub fn claim_stage(app: &AppHandle, label: &str) -> bool {
    let mut s = state(app);
    let mine = label
        .strip_prefix(WIDGET_PREFIX)
        .is_some_and(|p| s.focus.as_deref() == Some(p));
    let movable = matches!(s.place, FocusPlace::Ring | FocusPlace::Pane);
    if !mine || !movable || s.staging {
        return false;
    }
    s.staging = true;
    true
}

/// Where the focus view about to open goes (open_widget's address says so).
pub fn opening_place(app: &AppHandle) -> FocusPlace {
    state(app).place
}

/// The monitors to place on: the real ones, or the self-test's.
fn monitors(app: &AppHandle) -> Vec<Monitor> {
    state(app)
        .monitors
        .clone()
        .unwrap_or_else(win::monitors::all)
}

/// The scene for these settings on these monitors: on the gate monitor, else the primary, in the
/// gate's style (#594).
pub fn plan_for(
    settings: &SceneSettings,
    monitors: &[Monitor],
) -> Option<(Monitor, ScenePlan, Option<Door>)> {
    let m = gate_monitor(settings, monitors)?;
    let (plan, door) = geo::place_gate(&SceneInput {
        work: geo::scene_work(&m),
        style: settings.style,
        gate: settings.idle_size,
        cap: settings.entry_scale,
        door_scale: settings.door_scale,
        slots: settings.slots,
        orbs: settings.belt.len(),
        sockets: settings.sockets,
    });
    Some((m, plan, door))
}

fn gate_monitor(settings: &SceneSettings, monitors: &[Monitor]) -> Option<Monitor> {
    Some(monitors[layout::monitor_or_primary(settings.gate_monitor.as_deref(), monitors)?].clone())
}

/// What one placement holds: the monitor, the plan, the door's parts (door style) and the
/// console's (console style).
type Placed = (Monitor, ScenePlan, Option<Door>, Option<ConsoleParts>);

/// plan_for, with the console (#695) placed open or closed as `console_open` says.
fn place_for(settings: &SceneSettings, monitors: &[Monitor], console_open: bool) -> Option<Placed> {
    if settings.style != GateStyle::Console {
        let (m, plan, door) = plan_for(settings, monitors)?;
        return Some((m, plan, door, None));
    }
    let m = gate_monitor(settings, monitors)?;
    let c = console_geo::place_console(&ConsoleInput {
        work: geo::scene_work(&m),
        slots: settings.slots,
        open: console_open,
    });
    Some((m, c.plan, None, Some(c.console)))
}

fn rect(r: &LRect) -> Value {
    json!({ "x": r.x, "y": r.y, "width": r.width, "height": r.height })
}

/// The door's own rects (#594, agreed with #595): what `rects()` adds as `door` in its style.
/// `sockets` holds every socket in belt order, the empty ones too; the first `orbs` hold an orb.
fn door_rects(d: &Door) -> Value {
    let p = &d.parts;
    json!({
        "scale": d.scale,
        "crown": rect(&p.crown),
        "opening": rect(&p.opening),
        "board": rect(&p.board),
        "body": rect(&p.body),
        "controls": { "hub": rect(&p.controls.hub), "all": rect(&p.controls.all) },
        "shelf": rect(&p.shelf),
        "tiers": p.tiers,
        "sockets": p.sockets.iter().map(rect).collect::<Vec<_>>(),
    })
}

/// What scene_rects answers and RECTS_EVENT carries: logical pixels from the scene window's
/// top-left (its monitor's work area), the page's own CSS pixels. The door style adds `style`
/// and `door` (#594); a classic answer is exactly the keys it had before the door.
fn rects(s: &State) -> Value {
    let Some((_, p, door)) = &s.placed else {
        return Value::Null;
    };
    let mut v = classic_rects(s, p);
    if let (Some(d), Some(o)) = (door, v.as_object_mut()) {
        o.insert("style".into(), json!("door"));
        o.insert("door".into(), door_rects(d));
    }
    if let (Some(c), Some(o)) = (&s.console, v.as_object_mut()) {
        o.insert("style".into(), json!("console"));
        o.insert("console".into(), console_rects(c));
    }
    v
}

/// The console's own rects (#695): `panel` and `tiles` where they are now; `strip`, `body`,
/// `rail` and `pane` always the open state's, so the page lays out before it opens; `open` which.
fn console_rects(c: &ConsoleParts) -> Value {
    json!({
        "panel": rect(&c.panel),
        "strip": rect(&c.strip),
        "body": rect(&c.body),
        "rail": rect(&c.rail),
        "pane": rect(&c.pane),
        "tiles": c.tiles.iter().map(rect).collect::<Vec<_>>(),
        "open": c.open,
    })
}

fn classic_rects(s: &State, p: &ScenePlan) -> Value {
    json!({
        "gate": rect(&p.gate),
        "entered": rect(&p.entered),
        "interior": rect(&p.interior),
        "zone": rect(&p.zone),
        "orbs": p.orbs.iter().map(rect).collect::<Vec<_>>(),
        "labels": p.labels.iter().map(rect).collect::<Vec<_>>(),
        "slots": p.slots.iter().map(rect).collect::<Vec<_>>(),
        "switched": p.switched,
        "focus": rect(&p.focus),
        "focusSide": if p.focus_right { "right" } else { "above" },
        "focusOpen": s.focus,
        "focusInRing": s.focus.is_some() && s.place == FocusPlace::Ring,
        "focusPlace": s.focus.as_ref().map(|_| s.place.word()),
        // Which slot the open body is under (#472), so that slot's control shows it open.
        "focusSlot": match (&s.focus, s.place) {
            (Some(_), FocusPlace::Slot(i)) => Some(i),
            _ => None,
        },
        // The open body was opened from a slot, under it or popped out from there: the page's
        // hover mode never closes it (#472).
        "focusFromSlot": s.focus.is_some() && matches!(s.back, FocusPlace::Slot(_)),
        "hubOpen": s.hub,
        "collection": rect(&p.collection),
        "collectionOpen": s.collection,
        "screen": rect(&p.screen),
    })
}

/// Places the scene's windows from the settings and the monitors there are now: the scene window
/// over the work area with its region, the focus view on the ring's inside, at the focus rect or
/// on the hub screen, the scene's hub on the hub screen, and tells the page. Not on the main
/// thread. One at a time, from the state as it is then: an apply that read the state before a
/// move (#468) never lands after the move's own apply with the old place.
pub fn apply(app: &AppHandle) {
    let _one = APPLY.lock().unwrap_or_else(|e| e.into_inner());
    apply_now(app);
}

fn apply_now(app: &AppHandle) {
    let (settings, hub, focus, place, collection, console_open) = {
        let s = state(app);
        let mut settings = s.settings.clone();
        if let Some(gate) = &s.gate {
            settings.gate_monitor = gate.clone();
        }
        if let Some(style) = s.style {
            settings.style = style;
        }
        let open = s.console_open;
        (
            settings,
            s.hub,
            s.focus.clone(),
            s.place,
            s.collection,
            open,
        )
    };
    let Some((m, plan, door, console)) = place_for(&settings, &monitors(app), console_open) else {
        warn!("no monitor to place the scene on");
        return;
    };
    {
        let mut s = state(app);
        s.placed = Some((m.clone(), plan.clone(), door.clone()));
        s.console = console.clone();
    }
    let Some(w) = app.get_webview_window(SCENE) else {
        return;
    };
    if windows::core(app).is_none() {
        fallback_form(app, &w, &m, &plan);
        return;
    }
    let _ = w.set_position(PhysicalPosition::new(m.work.x, m.work.y));
    let _ = w.set_size(PhysicalSize::new(
        m.work.width.max(1) as u32,
        m.work.height.max(1) as u32,
    ));
    // Only a body in the ring swells it (the hub has its own screen, ADR-0031); only one in the
    // stage needs the stage's frame; a body on the hub screen draws its own panel (#468).
    let inside = focus.is_some() && place == FocusPlace::Ring;
    let staged = focus.is_some() && place == FocusPlace::Stage;
    // The door never grows for a body: its crown, jambs and shelf whatever is open (#594).
    // The console (#695): rectangles only, the strip alone while closed; it has no collection.
    let shapes = match (&door, &console) {
        (Some(d), _) => geo::door::door_region(&m, &plan, &d.parts, staged || collection),
        (None, Some(c)) => console_geo::console_region(&m, c, staged.then_some(&plan.focus)),
        (None, None) => geo::scene_region(&m, &plan, inside, staged, collection),
    };
    let h = hwnd(&w);
    if on_main(app, move || region::set(h, &shapes)) != Some(true) {
        warn!("scene: could not set its window region");
    }
    let detail = rects(&state(app));
    let _ = w.eval(format!(
        "dispatchEvent(new CustomEvent('{RECTS_EVENT}', {{ detail: {detail} }}))"
    ));
    let f = focus.and_then(|p| app.get_webview_window(&format!("{WIDGET_PREFIX}{p}")));
    if let Some(f) = f.as_ref().filter(|_| place == FocusPlace::Ring) {
        place_in_ring(app, f, &m, &plan, door.is_some());
    } else if let Some(f) = f.as_ref().filter(|_| place == FocusPlace::Screen) {
        // The portal's page (#468): the screen's rect, rectangular, no region, opaque.
        let _ = AsRef::<tauri::Webview>::as_ref(f).set_background_color(Some(HUB_IRON));
        place_at(app, f, geo::scene_physical(&m, &plan.screen), false);
    } else if let Some(f) = f.as_ref().filter(|_| place == FocusPlace::Pane) {
        // In the console's pane (#695): the pane's rect whole, rectangular, no region, opaque,
        // never a see-through window before its page paints.
        let _ = AsRef::<tauri::Webview>::as_ref(f).set_background_color(Some(HUB_IRON));
        place_at(app, f, geo::scene_physical(&m, &plan.interior), false);
    } else if let Some(f) = f {
        if matches!(place, FocusPlace::Slot(_)) {
            // Under a slot (#472): a rectangle with no region over the desktop takes every click
            // on it, so it is opaque, never a see-through window before its page paints.
            let _ = AsRef::<tauri::Webview>::as_ref(&f).set_background_color(Some(HUB_IRON));
        }
        // In the stage, or under a slot (#472): moved first, then capped in the new monitor's
        // pixels: a move across a scale change resizes the window by itself. Under a slot, the
        // capped width places it from the slot's left edge (#585): the first move already uses
        // the width it has, so on the same monitor the second one moves nothing.
        let r = geo::scene_physical(&m, &place.rect(&plan));
        let work = geo::scene_work(&m);
        let width = f.outer_size().map_or(0, |s| (s.width as i32).min(r.width));
        let first = geo::scene_physical(
            &m,
            &place.rect_for(&plan, &work, f64::from(width) / m.scale),
        );
        let _ = f.set_position(PhysicalPosition::new(first.x, first.y));
        if let Ok(size) = f.outer_size() {
            let (w, h) = (
                (size.width as i32).min(r.width),
                (size.height as i32).min(r.height),
            );
            let _ = f.set_size(PhysicalSize::new(w.max(1) as u32, h.max(1) as u32));
            if matches!(place, FocusPlace::Slot(_)) {
                let at = place.rect_for(&plan, &work, f64::from(w) / m.scale);
                let at = geo::scene_physical(&m, &at);
                if (at.x, at.y) != (first.x, first.y) {
                    let _ = f.set_position(PhysicalPosition::new(at.x, at.y));
                }
            }
        }
    }
    if let Some(w) = app.get_webview_window(HUB).filter(|_| hub) {
        place_hub(app, &w, &m, &plan);
    }
    reconcile_cards(app, &m, &plan);
    reconcile_kept(app);
    flow_kept(app);
}

/// While core is down the scene window is the fallback page in the gate's rect (ADR-0030,
/// decision 7): no region, so the whole page shows and takes clicks.
fn fallback_form(app: &AppHandle, w: &WebviewWindow, m: &Monitor, plan: &ScenePlan) {
    let r = geo::scene_physical(m, &plan.gate);
    let _ = w.set_position(PhysicalPosition::new(r.x, r.y));
    let _ = w.set_size(PhysicalSize::new(
        r.width.max(1) as u32,
        r.height.max(1) as u32,
    ));
    let h = hwnd(w);
    let _ = on_main(app, move || region::clear(h));
}

/// Opens the scene window against this core (core_ready). Runs on the core thread.
pub fn open(app: &AppHandle, core: &Core, settings: SceneSettings) -> Result<(), String> {
    let _life = life();
    open_now(app, core, settings)
}

fn open_now(app: &AppHandle, core: &Core, settings: SceneSettings) -> Result<(), String> {
    // A scene window still closing would keep the label taken.
    windows::close_and_wait(app, app.get_webview_window(SCENE).into_iter().collect());
    let instance = {
        let mut s = state(app);
        s.settings = settings;
        s.on = true;
        s.focus = None;
        s.place = FocusPlace::default();
        s.hub = false;
        // A new scene page starts with the console closed (#695), as with no focus.
        s.console_open = false;
        s.instance += 1;
        s.instance
    };
    // Its own scope only: GET /v1/layout/scene, the glance reads and two retained events (#387).
    let minted = core.mint("window:scene", &["scene"])?;
    let url = WebviewUrl::App("scene.html".into());
    let w = windows::builder(app, SCENE, url, Some((core, &minted.token)))
        .title("Silas Portals: scene")
        .inner_size(400.0, 300.0)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .resizable(false)
        .skip_taskbar(true)
        .always_on_bottom(true)
        .focused(false)
        .visible(false)
        .build()
        .map_err(|e| e.to_string())?;
    windows::revoke_on_close(&w, core, minted.id);
    let h = hwnd(&w);
    if on_main(app, move || win::subclass::pin_to_desktop(h)) != Some(true) {
        warn!("scene: could not pin it to the desktop");
    }
    windows::reload_on_crash(&w);
    apply(app);
    if !windows::hidden(app) {
        win::subclass::show_no_activate(h);
    }
    if let Some((m, _, _)) = &state(app).placed {
        info!("scene window open on monitor {}", m.key);
    }
    watch_ready(app, instance);
    Ok(())
}

/// A scene page that never says it is ready is opened once more, then falls back.
fn watch_ready(app: &AppHandle, instance: u64) {
    let app = app.clone();
    thread::spawn(move || {
        thread::sleep(READY_WITHIN);
        // Replaced meanwhile, or core is down (the fallback page never says it's ready).
        if windows::core(&app).is_none() {
            return;
        }
        let misses = {
            let mut s = state(&app);
            if !s.on || s.instance != instance || s.ready == instance {
                return;
            }
            s.misses += 1;
            s.misses
        };
        if misses >= 2 {
            fall_back(&app, "the scene page did not say it was ready, twice");
        } else {
            warn!("the scene page did not say it was ready; opening it again");
            reopen(&app);
        }
    });
}

/// Closes every scene window: the focus view, the scene's hub, then the scene window.
fn close_all(app: &AppHandle) {
    // The focus view stays the focus view until its window is gone (close_focus).
    let hub = {
        let mut s = state(app);
        // A reopened page starts with the collection closed (#466).
        s.collection = false;
        std::mem::take(&mut s.hub)
    };
    let mut ws: Vec<WebviewWindow> = focus_label(app)
        .and_then(|l| app.get_webview_window(&l))
        .into_iter()
        .collect();
    if hub {
        ws.extend(app.get_webview_window(HUB));
    }
    // The slot windows and the kept bodies first: they are owned by the scene window, which
    // takes them with it.
    close_cards(app);
    close_kept(app);
    ws.extend(app.get_webview_window(SCENE));
    windows::close_and_wait(app, ws);
    let mut s = state(app);
    s.focus = None;
    s.focus_keys = false;
    s.place = FocusPlace::default();
}

/// The scene window again, with a new `scene` token (a crashed browser process, a page that never
/// said it was ready). Not on the main thread.
pub fn reopen(app: &AppHandle) {
    let _life = life();
    if !on(app) {
        return; // fallen back, or core_ready is opening it anyway
    }
    close_all(app);
    let Some(core) = windows::core(app) else {
        return; // it comes back with core (core_ready)
    };
    let settings = state(app).settings.clone();
    if let Err(e) = open_now(app, &core, settings) {
        fall_back_now(
            app,
            &format!("the scene window could not be opened again: {e}"),
        );
    }
}

/// The focus view's window after its browser process went (windows.rs, reopen): it closes, and
/// the owner opens it again from its orb; the scene window reopens itself meanwhile.
pub fn close_focus_view(app: &AppHandle) {
    let _one = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
    if let Err(e) = close_focus(app) {
        warn!("scene: {e}");
    }
    apply(app);
}

/// The scene cannot run this time: its windows close and the widgets open, the tray says so, and
/// the saved mode stays as it is (ADR-0030, decision 9). Not on the main thread.
pub fn fall_back(app: &AppHandle, reason: &str) {
    let _life = life();
    fall_back_now(app, reason);
}

fn fall_back_now(app: &AppHandle, reason: &str) {
    if fell_back(app) {
        return;
    }
    error!("the scene is unavailable ({reason}); showing the widgets for this run");
    close_all(app);
    {
        let mut s = state(app);
        s.fell_back = true;
        s.on = false;
        s.placed = None;
        s.console = None;
    }
    // An apply that raced the close above opens no card or kept body now (the scene is off): any
    // it did goes, before the widgets open with the same labels.
    close_cards(app);
    close_kept(app);
    tray::set_mode(app, false, Some(FELL_BACK_LINE));
    if let Some(core) = windows::core(app) {
        windows::open_widgets(app, &core, false);
    }
}

/// The scene's renderer failed (windows.rs, reload_on_crash, on the main thread): twice within a
/// minute falls back. Whether it did, so the window isn't reloaded.
pub fn renderer_failed(app: &AppHandle) -> bool {
    let now = Instant::now();
    let twice = {
        let mut s = state(app);
        s.crashes
            .retain(|t| now.duration_since(*t) < CRASHES_WITHIN);
        s.crashes.push(now);
        s.crashes.len() >= 2
    };
    if twice {
        let app = app.clone();
        thread::spawn(move || fall_back(&app, "its renderer failed twice within a minute"));
    }
    twice
}

/// Core is down (windows.rs, core_gone, on the core thread): the focus view and the scene's hub
/// close, and the scene window shows the fallback page in the gate's rect.
pub fn core_gone(app: &AppHandle) {
    let _life = life();
    if !on(app) {
        return;
    }
    if let Err(e) = close_focus(app) {
        warn!("scene: {e}");
    }
    leave(app);
    // A card's token went with core: its window closes and opens again with the scene (apply);
    // a kept body's too (#700).
    close_cards(app);
    close_kept(app);
    state(app).collection = false;
    let placed = state(app).placed.clone();
    if let (Some(w), Some((m, plan, _))) = (app.get_webview_window(SCENE), placed) {
        fallback_form(app, &w, &m, &plan);
        let _ = w.reload();
    }
}

/// The open focus view's window label.
fn focus_label(app: &AppHandle) -> Option<String> {
    state(app)
        .focus
        .as_ref()
        .map(|p| format!("{WIDGET_PREFIX}{p}"))
}

/// Closes the focus view. Its window stays the focus view (fit capped, no drag, lock or saved
/// size) until it is gone, so a fit or a drag landing during the close saves nothing; a window
/// still there after the wait is an error, so no second one opens beside it.
fn close_focus(app: &AppHandle) -> Result<(), String> {
    let Some(label) = focus_label(app) else {
        return Ok(());
    };
    windows::close_and_wait(app, app.get_webview_window(&label).into_iter().collect());
    let stuck = app.get_webview_window(&label).is_some();
    let mut s = state(app);
    if !stuck {
        s.focus = None;
        s.focus_keys = false;
        s.place = FocusPlace::default();
        // A move the closed view asked for never lands on the next one.
        s.page_ask = None;
    }
    if stuck {
        Err(format!("{label} did not close"))
    } else {
        Ok(())
    }
}

/// Whether the window is the foreground window.
fn has_foreground(w: Option<WebviewWindow>) -> bool {
    w.is_some_and(|w| win::focus::foreground() == hwnd(&w))
}

/// Whether the open focus view's window takes the keyboard when it shows (windows.rs, place).
pub fn focus_takes_keys(app: &AppHandle, label: &str) -> bool {
    focus_label(app).as_deref() == Some(label) && state(app).focus_keys
}

/// Opens the focus view for a portal, or closes it (None). One focus slot: another portal closes
/// the open one first, the same one is a no-op. The shell picks the rect; a portal core doesn't
/// run with a widget is refused. `keyboard`: Enter on an orb asked, so the window may take the
/// keyboard, but only while the scene (or the focus view) has it, so no call takes it from the
/// owner's app; a view closed while it had the keyboard gives it back to the scene, whose page
/// puts it on the orb. Not on the main thread.
pub fn request_focus(app: &AppHandle, plugin: Option<&str>, keyboard: bool) -> Result<(), String> {
    open_focus(app, plugin, keyboard, false, None)
}

/// request_focus, opening straight on the hub screen as the portal's page when `page` (#468);
/// the portal already open moves there instead. With `slot` (and not `page`), under that slot
/// (#472), refused unless the slot shows that portal; the portal open elsewhere closes and opens
/// again there.
pub fn open_focus(
    app: &AppHandle,
    plugin: Option<&str>,
    keyboard: bool,
    page: bool,
    slot: Option<usize>,
) -> Result<(), String> {
    let _one = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
    if !on(app) {
        return Err("the scene is not open".into());
    }
    let slot = slot.filter(|_| !page && plugin.is_some());
    if let (Some(p), Some(i)) = (plugin, slot) {
        let (n, portals) = {
            let s = state(app);
            let n = s.placed.as_ref().map_or(0, |(_, plan, _)| plan.slots.len());
            let portals = s
                .slot_portals
                .clone()
                .unwrap_or_else(|| s.settings.slot_portals.clone());
            (n, portals)
        };
        slot_allows(n, &portals, i, p)?;
    }
    // A kept portal's body is already on the desktop (#700): its row and its slot's control
    // open nothing more, so no second window ever has its label.
    if plugin.is_some_and(|p| kept_portal(&state(app), p)) {
        return Ok(());
    }
    let (open, place, console) = {
        let s = state(app);
        (s.focus.clone(), s.place, s.console.is_some())
    };
    // In the console every body opens in the pane, a slot's too (#695): there is no room under a
    // tile, so the portal open there is not elsewhere.
    let elsewhere = !console && slot.is_some_and(|i| place != FocusPlace::Slot(i));
    if open.as_deref() == plugin && !elsewhere {
        if page && let Some(label) = focus_label(app) {
            move_to(app, &label, true);
        }
        return Ok(());
    }
    let core = windows::core(app).ok_or("core is down")?;
    let next = match plugin {
        Some(p) if core.plugins()?.iter().any(|q| q.widget && q.id == p) => Some(p.to_string()),
        Some(_) => return Err("no such portal".into()),
        None => None,
    };
    let view_had_keys = has_foreground(focus_label(app).and_then(|l| app.get_webview_window(&l)));
    let keys = keyboard && (view_had_keys || has_foreground(app.get_webview_window(SCENE)));
    close_focus(app)?;
    if let Some(plugin) = next {
        let owner = app.get_webview_window(SCENE).ok_or("no scene window")?;
        let place = {
            let mut s = state(app);
            // The hub may have kept it since the check above (#700): one window per label.
            if kept_portal(&s, &plugin) {
                return Ok(());
            }
            let fits = ring_holds_a_body(&s);
            let home = if fits {
                FocusPlace::Ring
            } else {
                FocusPlace::Stage
            };
            let home = if console {
                FocusPlace::Pane
            } else {
                slot.map_or(home, FocusPlace::Slot)
            };
            s.focus = Some(plugin.clone());
            s.focus_keys = keys;
            s.place = if page { FocusPlace::Screen } else { home };
            s.back = home;
            s.staging = false;
            // A body closes the collection (#466): one thing open at a time.
            s.collection = false;
            s.place
        };
        // A body in the pane opens the console first (#695).
        let opens_console = place == FocusPlace::Pane && !state(app).console_open;
        if opens_console {
            state(app).console_open = true;
        }
        let ring = place == FocusPlace::Ring;
        // The hub and a body never share the ring: the hub leaves first (#436), with the body
        // already the scene's, so a ring the body swells never shrinks in between.
        leave(app);
        // The gate swells to its cap before the body opens in it, as on entry; the console
        // opens before a body opens in its pane.
        if ring || opens_console {
            apply(app);
        }
        if let Err(e) = windows::open_widget(app, &core, &plugin, Some(&owner)) {
            {
                let mut s = state(app);
                s.focus = None;
                s.focus_keys = false;
                s.place = FocusPlace::default();
                // The console opened for this body only: no empty pane is left open.
                if opens_console {
                    s.console_open = false;
                }
            }
            apply(app);
            return Err(e);
        }
        let place = match place {
            FocusPlace::Ring => "inside the ring",
            FocusPlace::Stage => "in the outside stage",
            FocusPlace::Screen => "on the hub screen",
            FocusPlace::Slot(_) => "under its slot",
            FocusPlace::Pane => "in the console's pane",
        };
        info!("scene: focus view {plugin}, {place}");
    } else if view_had_keys && let Some(scene) = app.get_webview_window(SCENE) {
        let h = hwnd(&scene);
        if on_main(app, move || win::focus::force_foreground(h)) != Some(true) {
            warn!("scene: could not give the keyboard back to the scene");
        }
    }
    apply(app);
    Ok(())
}

/// Opens or closes the collection, "All portals" (#466), in the outside stage's place. Opening
/// closes the focus view and leaves the hub first, so one thing is open at a time; then the
/// panel's rect joins the scene window's region and the page hears it. Not on the main thread.
pub fn set_collection(app: &AppHandle, open: bool) -> Result<(), String> {
    let _one = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
    if !on(app) {
        return Err("the scene is not open".into());
    }
    // The console's rail holds every portal (#695): it has no collection to open.
    if state(app).collection == open || (open && state(app).console.is_some()) {
        return Ok(());
    }
    // A work area too small for the stage squeezes its rect: the panel would be drawn outside
    // the region, where the desktop takes its clicks. Refused; the hub's Portals page lists all.
    let roomy = state(app).placed.as_ref().is_some_and(|(_, p, _)| {
        p.collection.width >= MIN_COLLECTION.0 && p.collection.height >= MIN_COLLECTION.1
    });
    if open && !roomy {
        return Err("no room for the collection on this work area".into());
    }
    if open {
        close_focus(app)?;
        leave(app);
    }
    state(app).collection = open;
    apply(app);
    Ok(())
}

/// Opens or closes the console's body (#695): the console is placed again, its region set and
/// the page sent its rectangles, as on a display change. Closing closes the body in the pane
/// first; one that does not close keeps the console open. Not on the main thread.
pub fn set_console(app: &AppHandle, open: bool) -> Result<(), String> {
    let _one = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
    if !on(app) {
        return Err("the scene is not open".into());
    }
    let (console, now, in_pane) = {
        let s = state(app);
        let in_pane = s.focus.is_some() && s.place == FocusPlace::Pane;
        (s.console.is_some(), s.console_open, in_pane)
    };
    if !console {
        return Err("the gate is not the console".into());
    }
    if now == open {
        return Ok(());
    }
    if !open && in_pane {
        close_focus(app)?;
    }
    state(app).console_open = open;
    apply(app);
    Ok(())
}

/// The owner's last input is at most this old when the scene asks for the command bar.
const BAR_AFTER_INPUT_MS: u64 = 1000;

/// Whether the scene may show the command bar now: only right after the owner clicked the scene,
/// so it is the foreground window and the owner's last input (`idle_ms`) was just now. The bar
/// opens focused and on top, so a page asking at any other time would take the keyboard from the
/// owner's app. An input time Windows cannot give refuses.
fn bar_allowed(scene_has_foreground: bool, idle_ms: Option<u64>) -> Result<(), String> {
    let just_now = idle_ms.is_some_and(|ms| ms <= BAR_AFTER_INPUT_MS);
    if scene_has_foreground && just_now {
        Ok(())
    } else {
        Err("the command bar opens only from a click on the scene".into())
    }
}

/// The strip's command bar control (#695): shows the command bar as its keys do (#504), but
/// never closes it, and only while the scene window is the foreground window right after an input.
pub fn show_bar(app: &AppHandle) -> Result<(), String> {
    bar_allowed(
        has_foreground(app.get_webview_window(SCENE)),
        win::activity::idle_millis(),
    )?;
    bar::show(app);
    Ok(())
}

/// A hub page the scene may enter, put into `hub.html#/<page>?scene=1`: lowercase letters (at
/// most 32), or `portals/<id>` with an id of lowercase letters, digits and hyphens (at most 48,
/// #617). Nothing else, so no `?`, `#`, `%`, `.` or second slash reaches the URL.
fn hub_page_ok(page: &str) -> bool {
    let word = |s: &str, max: usize, ok: fn(u8) -> bool| {
        !s.is_empty() && s.len() <= max && s.bytes().all(ok)
    };
    match page.strip_prefix("portals/") {
        Some(id) => word(id, 48, |b| {
            b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-'
        }),
        None => word(page, 32, |b| b.is_ascii_lowercase()),
    }
}

/// Opens the scene's hub on a hub page, on the hub screen (ADR-0031), or leaves (None). Not on
/// the main thread.
pub fn enter(app: &AppHandle, page: Option<&str>, keyboard: bool) -> Result<(), String> {
    let _one = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
    let Some(page) = page else {
        leave(app);
        return Ok(());
    };
    if !hub_page_ok(page) {
        return Err("no such hub page".into());
    }
    if !on(app) {
        return Err("the scene is not open".into());
    }
    if app.get_webview_window(HUB).is_some() && !hub_open(app) {
        return Err("the hub is open in its own window".into());
    }
    // An entry closes the collection (#466), applied with the rest below.
    state(app).collection = false;
    // The hub and a body never show together: the body closes first (#436, ADR-0031).
    close_focus(app).inspect_err(|_| apply(app))?;
    leave(app);
    let keys = keyboard && has_foreground(app.get_webview_window(SCENE));
    // A body closed above: when no hub follows it, the ring goes back to idle.
    let fail = |e: String| {
        apply(app);
        e
    };
    let core = windows::core(app).ok_or_else(|| fail("core is down".into()))?;
    let owner = app
        .get_webview_window(SCENE)
        .ok_or_else(|| fail("no scene window".into()))?;
    let minted = core.mint("window:hub", &["admin"]).map_err(fail)?;
    // The scene's mode (#393): the plain hub's pages on an opaque panel, with a close control.
    let url = WebviewUrl::App(format!("hub.html#/{page}?scene=1").into());
    // Opaque, in the panel's iron (Hub.module.css): a rectangle with no region takes every click
    // on it, so a page still loading when the window shows (HUB_SHOW_AFTER) must not be an
    // invisible window over the desktop.
    let w = windows::builder(app, HUB, url, Some((&core, &minted.token)))
        .title("Silas Portals")
        .decorations(false)
        .transparent(false)
        .background_color(HUB_IRON)
        .shadow(false)
        .resizable(false)
        .skip_taskbar(true)
        .focused(false)
        .visible(false)
        .on_page_load(|w, payload| {
            if payload.event() == PageLoadEvent::Finished {
                show_hub(w.app_handle(), &w);
            }
        })
        .parent(&owner)
        .and_then(tauri::webview::WebviewWindowBuilder::build);
    let w = match w {
        Ok(w) => w,
        Err(e) => {
            // No window holds the admin token: it goes now, not with core (#479).
            if let Err(r) = core.revoke(&minted.id) {
                warn!("scene hub: could not revoke the unused hub token: {r}");
            }
            return Err(fail(e.to_string()));
        }
    };
    let instance = {
        let mut s = state(app);
        s.hub = true;
        s.hub_keys = keys;
        s.hub_keys_held = false;
        s.hub_instance += 1;
        s.hub_instance
    };
    windows::revoke_on_close(&w, &core, minted.id);
    let h = hwnd(&w);
    if on_main(app, move || win::subclass::pin_to_desktop(h)) != Some(true) {
        warn!("scene hub: could not pin it to the desktop");
    }
    windows::reload_on_crash(&w);
    // Clicking the desktop (or any other app) leaves, once the owner has clicked into it.
    let a = app.clone();
    w.on_window_event(move |e| {
        if let WindowEvent::Focused(false) = e
            && hub_open(&a)
        {
            info!("scene: the hub lost the activation; leaving");
            let a = a.clone();
            // This hub only: an entry that won the race meanwhile opened another (#479).
            thread::spawn(move || leave_in_turn(&a, Some(instance)));
        }
    });
    apply(app);
    let a = app.clone();
    thread::spawn(move || {
        thread::sleep(HUB_SHOW_AFTER);
        if let Some(w) = a.get_webview_window(HUB) {
            show_hub(&a, &w);
        }
    });
    info!("scene: the hub screen opened on {page}");
    Ok(())
}

fn show_hub(app: &AppHandle, w: &WebviewWindow) {
    if windows::hidden(app) {
        return;
    }
    let keys = {
        let mut s = state(app);
        if !s.hub {
            return;
        }
        std::mem::take(&mut s.hub_keys)
    };
    let h = hwnd(w);
    // Entered from the keyboard: the hub takes it, and its page puts it on the navigation; but
    // only while the scene still has it, so it is never taken from another app meanwhile.
    if keys && has_foreground(app.get_webview_window(SCENE)) {
        let mut s = state(app);
        s.hub_keys_held = s.hub;
        drop(s);
        if on_main(app, move || win::focus::force_foreground(h)) == Some(true) {
            return;
        }
        warn!("scene hub: could not take the keyboard");
    }
    win::subclass::show_no_activate(h);
}

/// The scene's hub on the hub screen: rectangular, no region (ADR-0031). Not on the main thread.
fn place_hub(app: &AppHandle, w: &WebviewWindow, m: &Monitor, plan: &ScenePlan) {
    place_at(app, w, geo::scene_physical(m, &plan.screen), false);
}

/// Places a window owned by the scene on the ring's inside at the cap, shaped to its circle: a
/// body in the ring (#436). In the door, the doorway's body rect, a plain rectangle (#594). Not
/// on the main thread.
fn place_in_ring(app: &AppHandle, w: &WebviewWindow, m: &Monitor, plan: &ScenePlan, door: bool) {
    place_at(app, w, geo::scene_physical(m, &plan.interior), !door);
}

/// Moves and sizes a window to `r`, with the ring's region or none.
fn place_at(app: &AppHandle, w: &WebviewWindow, r: Rect, ring: bool) {
    let _ = w.set_position(PhysicalPosition::new(r.x, r.y));
    let _ = w.set_size(PhysicalSize::new(
        r.width.max(1) as u32,
        r.height.max(1) as u32,
    ));
    let h = hwnd(w);
    let ok = on_main(app, move || {
        if ring {
            region::set(h, &[geo::ring_region((r.width, r.height))])
        } else {
            region::clear(h)
        }
    });
    if ok != Some(true) {
        warn!("{}: could not set its region", w.label());
    }
}

/// Dispatched on a focus page when the shell moves its body (focus.ts), with the new place's
/// word as its detail: `ring`, `stage` or `page`.
const PLACE_EVENT: &str = "wb:focus-place";

fn tell_place(w: &WebviewWindow, place: FocusPlace) {
    let word = place.word();
    let _ = w.eval(format!(
        "dispatchEvent(new CustomEvent('{PLACE_EVENT}', {{ detail: '{word}' }}))"
    ));
}

/// Whether a body opens in the gate: its box holds a regular body (#436). In the door the box is
/// the doorway's body rect whole (`body_box`), so only a door squeezed well under its floor (a
/// short work area) sends bodies to the stage; one measured wider than the box moves there as
/// from the ring (#594).
fn ring_holds_a_body(s: &State) -> bool {
    s.placed
        .as_ref()
        .is_some_and(|(_, p, door)| body_box(p, door.as_ref()) >= geo::RING_BODY)
}

/// Whether a body opens in the gate as the scene is placed now (the self-test's want).
pub fn holds_a_body(app: &AppHandle) -> bool {
    ring_holds_a_body(&state(app))
}

/// The focus view's own move (widget_page, #468): onto the hub screen as the portal's page, or
/// back to the ring (the stage, for a body that was there or a ring too small for one). The
/// window is moved, never reloaded, so the body keeps its state. Not on the main thread.
pub fn to_place(app: &AppHandle, label: &str, page: bool) {
    let _one = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
    move_to(app, label, page);
}

/// to_place's steps, under ONE_AT_A_TIME. The hub and a page never share the screen: the hub
/// leaves first. The page hears its new place before the window moves, so it lays itself out
/// for it; apply then swells the ring or lets it go back to idle, and places the window.
fn move_to(app: &AppHandle, label: &str, page: bool) {
    // Closed meanwhile, or another body: nothing to move.
    let Some(from) = place_of(app, label) else {
        return;
    };
    let to = if page {
        FocusPlace::Screen
    } else if from == FocusPlace::Screen {
        let s = state(app);
        back_from_screen(s.back, ring_holds_a_body(&s))
    } else {
        return;
    };
    if from == to {
        return;
    }
    let Some(w) = app.get_webview_window(label) else {
        return;
    };
    if to == FocusPlace::Screen {
        leave(app);
    }
    {
        let mut s = state(app);
        if to == FocusPlace::Screen {
            s.back = from;
        }
        s.place = to;
        s.staging = false;
        // Back to the console's pane (#695): the console opens for it, if it was closed meanwhile.
        if to == FocusPlace::Pane {
            s.console_open = true;
        }
    }
    if from == FocusPlace::Screen && !matches!(to, FocusPlace::Slot(_) | FocusPlace::Pane) {
        // Out of the screen's rectangle: see-through again round the disc or the stage's frame
        // (under a slot and in the console's pane it stays opaque, #472, #695).
        let _ = AsRef::<tauri::Webview>::as_ref(&w).set_background_color(Some(CLEAR));
    }
    tell_place(&w, to);
    apply(app);
    info!("scene: {label} moved to the {}", to.word());
}

/// widget_page's request (#468): the latest `page` wins, and one thread at a time carries it, so
/// a page asking again and again queues no more than one move. Not on the main thread's time:
/// the move runs on its own thread.
pub fn ask_place(app: &AppHandle, label: &str, page: bool) {
    let first = state(app).page_ask.replace(page).is_none();
    if !first {
        return;
    }
    let (a, l) = (app.clone(), label.to_string());
    thread::spawn(move || {
        let _one = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
        // Taken first: the state's lock must not be held across the move.
        let asked = state(&a).page_ask.take();
        if let Some(page) = asked {
            move_to(&a, &l, page);
        }
    });
}

/// A body in the ring measured wider than its box (windows.rs, fit): it moves to the outside
/// stage, its region cleared, and stays there until it closes. Not on the main thread.
pub fn to_stage(app: &AppHandle, label: &str) {
    let _one = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
    // Closed, or reopened since the claim (a new body has staging false): nothing to move.
    if ring_box(app, label).is_none() || !std::mem::take(&mut state(app).staging) {
        return;
    }
    let from = {
        let mut s = state(app);
        let from = s.place;
        s.place = FocusPlace::Stage;
        s.back = FocusPlace::Stage;
        from
    };
    let (Some(w), Some((m, plan))) = (app.get_webview_window(label), placed(app)) else {
        return;
    };
    if from == FocusPlace::Pane {
        // Out of the console's pane (#695): see-through again round the stage's frame.
        let _ = AsRef::<tauri::Webview>::as_ref(&w).set_background_color(Some(CLEAR));
    }
    let r = geo::scene_physical(&m, &plan.focus);
    let size = w.outer_size().ok();
    let fit = |have: Option<u32>, room: i32| have.map_or(room, |v| (v as i32).min(room));
    let rect = Rect {
        width: fit(size.map(|s| s.width), r.width),
        height: fit(size.map(|s| s.height), r.height),
        ..r
    };
    place_at(app, &w, rect, false);
    tell_place(&w, FocusPlace::Stage);
    info!("scene: {label} is wider than the ring; it moved to the outside stage");
    apply(app);
}

/// leave, in turn with the requests: a click away or the hub's own close never races a body
/// opening in the ring (#436). With `only`, the leave is for that hub: one that has gone by the
/// time the leave gets its turn is not the current one, which stays (#479).
fn leave_in_turn(app: &AppHandle, only: Option<u64>) {
    let _one = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
    if only.is_some_and(|i| i != state(app).hub_instance) {
        return;
    }
    leave(app);
}

/// Closes the scene's hub (its token goes with it) and puts the scene back. Not on the main
/// thread.
pub fn leave(app: &AppHandle) {
    let held = {
        let mut s = state(app);
        if !std::mem::take(&mut s.hub) {
            return;
        }
        s.hub_keys = false;
        std::mem::take(&mut s.hub_keys_held)
    };
    let hub = app.get_webview_window(HUB);
    // Left with the keyboard (Escape, the close control): it goes back to the scene, whose page
    // puts it on the gate's control; left by clicking another app, the keyboard stays there.
    let back = held && has_foreground(hub.clone());
    windows::close_and_wait(app, hub.into_iter().collect());
    if let Some(stuck) = app.get_webview_window(HUB) {
        // Never left open unseen with its admin token (#479): once more, and if it is still
        // there it stays the scene's hub, so the next way of leaving closes it again.
        windows::close_and_wait(app, vec![stuck]);
        if app.get_webview_window(HUB).is_some() {
            error!("scene: the hub window did not close; it stays the scene's to close again");
            state(app).hub = true;
        }
    }
    apply(app);
    if back && let Some(scene) = app.get_webview_window(SCENE) {
        let h = hwnd(&scene);
        if on_main(app, move || win::focus::force_foreground(h)) != Some(true) {
            warn!("scene: could not give the keyboard back to the scene");
        }
    }
}

// The slot windows (ADR-0032).

/// Opening, closing and moving the slot windows: one at a time, so a label is never opened twice.
/// Taken inside APPLY (reconcile) and by the closes; nothing under it takes APPLY or LIFE.
static CARDS: Mutex<()> = Mutex::new(());

fn cards_lock() -> MutexGuard<'static, ()> {
    CARDS.lock().unwrap_or_else(|e| e.into_inner())
}

/// The card each slot on the rail should run: the slot's portal and its card view, as core's
/// settings say (`slot_cards`, derived by core from the manifests of the portals that are on), for
/// the `slots` slots the plan placed. None everywhere while the scene is off or has fallen back.
fn wanted_cards(s: &State, slots: usize) -> Vec<Option<(String, String)>> {
    (0..slots)
        .map(|i| {
            if !s.on || s.fell_back {
                return None;
            }
            let view = s.settings.slot_cards.get(i)?.as_ref()?;
            let portal = s.settings.slot_portals.get(i)?.as_ref()?;
            Some((portal.clone(), view.clone()))
        })
        .collect()
}

/// Brings the slot windows in step with the settings and the plan (apply, not on the main thread):
/// a stale one closes (its token with it), a missing one opens, a kept one moves to its slot's
/// rect. A window that did not close stays tracked and no second one opens beside it (#479).
fn reconcile_cards(app: &AppHandle, m: &Monitor, plan: &ScenePlan) {
    let _cards = cards_lock();
    let want = wanted_cards(&state(app), plan.slots.len());
    let have = state(app).cards.clone();
    let n = want.len().max(have.len());
    let mut now: Vec<Option<OpenCard>> = vec![None; n];
    for (i, slot) in now.iter_mut().enumerate() {
        let had = have.get(i).cloned().flatten();
        let wanted = want.get(i).cloned().flatten();
        let label = card_label(i);
        let w = app.get_webview_window(&label);
        let gone = had.is_some() && w.is_none();
        if !gone && had.as_ref().map(OpenCard::key) == wanted {
            // Kept: moved to its slot's rect, which a display change may have moved.
            if let (Some(w), Some(r)) = (w, plan.slots.get(i)) {
                place_at(app, &w, geo::scene_physical(m, r), false);
            }
            *slot = had;
            continue;
        }
        if let Some(w) = w {
            windows::close_and_wait(app, vec![w]);
            if app.get_webview_window(&label).is_some() {
                stuck(app, &label, had.as_ref());
                *slot = had;
                continue;
            }
        }
        if let (Some((plugin, view)), Some(r)) = (&wanted, plan.slots.get(i)) {
            match open_card(app, i, plugin, view, geo::scene_physical(m, r)) {
                Ok(token) => {
                    *slot = Some(OpenCard {
                        plugin: plugin.clone(),
                        view: view.clone(),
                        token,
                    });
                }
                Err(e) => warn!("scene: the {plugin} card for slot {i} could not open: {e}"),
            }
        }
    }
    while now.last().is_some_and(Option::is_none) {
        now.pop();
    }
    state(app).cards = now;
}

/// Opens slot `slot`'s window at `r`: the portal's card page under a fresh token with the single
/// scope `plugin:<plugin>`, owned by the scene window (so it sits above the scene and below other
/// apps), pinned to the desktop, opaque, never activated. A window that could not be built leaves
/// no token behind. Answers the token's id.
fn open_card(
    app: &AppHandle,
    slot: usize,
    plugin: &str,
    view: &str,
    r: Rect,
) -> Result<String, String> {
    let core = windows::core(app).ok_or("core is down")?;
    let owner = app.get_webview_window(SCENE).ok_or("no scene window")?;
    let label = card_label(slot);
    let minted = core.mint("window:slot", &[&format!("plugin:{plugin}")])?;
    let url = WebviewUrl::App(format!("widget.html#/{plugin}?view=slot&card={view}").into());
    // Opaque, in the scene's iron until the card paints: a rectangle with no region takes every
    // click on it, so it is never an invisible window over the desktop.
    let w = windows::builder(app, &label, url, Some((&core, &minted.token)))
        .title(format!("Silas Portals: {plugin} card"))
        .decorations(false)
        .transparent(false)
        .background_color(HUB_IRON)
        .shadow(false)
        .resizable(false)
        .skip_taskbar(true)
        .focused(false)
        .visible(false)
        .on_page_load(|w, payload| {
            if payload.event() == PageLoadEvent::Finished {
                show_card(w.app_handle(), &w);
            }
        })
        .parent(&owner)
        .and_then(tauri::webview::WebviewWindowBuilder::build);
    let w = match w {
        Ok(w) => w,
        Err(e) => {
            // No window holds the token: it goes now, not with core (#479).
            if let Err(r) = core.revoke(&minted.id) {
                warn!("scene: could not revoke the unused slot token: {r}");
            }
            return Err(e.to_string());
        }
    };
    windows::revoke_on_close(&w, &core, minted.id.clone());
    let h = hwnd(&w);
    if on_main(app, move || win::subclass::pin_to_desktop(h)) != Some(true) {
        warn!("{label}: could not pin it to the desktop");
    }
    windows::reload_on_crash(&w);
    place_at(app, &w, r, false);
    let a = app.clone();
    thread::spawn(move || {
        thread::sleep(CARD_SHOW_AFTER);
        if let Some(w) = a.get_webview_window(&label) {
            show_card(&a, &w);
        }
    });
    info!("scene: the {plugin} card opened in slot {slot}");
    Ok(minted.id)
}

/// A slot window that did not close when asked: it stays tracked, so no second one opens for its
/// slot, and its token is revoked now, so a page left behind can reach nothing (#479).
fn stuck(app: &AppHandle, label: &str, card: Option<&OpenCard>) {
    error!("scene: the slot window {label} did not close; it stays tracked, its token revoked");
    if let (Some(core), Some(card)) = (windows::core(app), card)
        && let Err(e) = core.revoke(&card.token)
    {
        warn!("scene: could not revoke {label}'s token: {e}");
    }
}

/// Shows a slot window without activating it, unless the scene is hidden (the hotkey) or off.
fn show_card(app: &AppHandle, w: &WebviewWindow) {
    if windows::hidden(app) || !on(app) {
        return;
    }
    win::subclass::show_no_activate(hwnd(w));
}

/// Closes every slot window (their tokens go with them). One that did not close stays tracked.
fn close_cards(app: &AppHandle) {
    let _cards = cards_lock();
    windows::close_and_wait(app, card_windows(app));
    let cards = state(app).cards.clone();
    let mut left = Vec::with_capacity(cards.len());
    for (i, card) in cards.into_iter().enumerate() {
        let label = card_label(i);
        if app.get_webview_window(&label).is_some() {
            stuck(app, &label, card.as_ref());
            left.push(card);
        } else {
            left.push(None);
        }
    }
    while left.last().is_some_and(Option::is_none) {
        left.pop();
    }
    state(app).cards = left;
}

/// A slot window whose browser process went (windows.rs, reopen, with the window `crashed` was
/// then): it closes, and the apply after opens it again as a slot window with a fresh token, never
/// as anything else. A window opened since (the scene reopened meanwhile) is left alone. Not on
/// the main thread.
pub fn reopen_card(app: &AppHandle, label: &str, crashed: Hwnd) {
    let Some(slot) = card_slot(label) else {
        return;
    };
    {
        let _cards = cards_lock();
        let Some(w) = app.get_webview_window(label).filter(|w| hwnd(w) == crashed) else {
            return;
        };
        windows::close_and_wait(app, vec![w]);
        if app.get_webview_window(label).is_none()
            && let Some(c) = state(app).cards.get_mut(slot)
        {
            *c = None;
        }
    }
    apply(app);
}

// --- Bodies kept open beside the console (#700, docs/design/desktop-console.md section 9).

/// A kept body's window the shell opened: its portal, the size its page last fitted (logical
/// px, at most KEPT_MAX_W by KEPT_MAX_H; None until then), whether it is shown where the shell
/// placed it, and its token's id (None while it is being built).
#[derive(Clone, Debug, PartialEq)]
struct OpenKept {
    plugin: String,
    size: Option<(f64, f64)>,
    shown: bool,
    token: Option<String>,
}

/// The most bodies kept open; core holds the same cap and refuses a fifth.
const MAX_KEPT: usize = 4;

/// Opening and closing the kept windows, one at a time (as CARDS for the slot windows).
static KEPT: Mutex<()> = Mutex::new(());
/// Placing the kept bodies (flow_kept), one at a time. Never taken on the main thread.
static FLOW: Mutex<()> = Mutex::new(());

fn kept_lock() -> MutexGuard<'static, ()> {
    KEPT.lock().unwrap_or_else(|e| e.into_inner())
}

/// The style the scene is placed in now: the self-test's stand-in, else the setting's.
fn style_of(s: &State) -> GateStyle {
    s.style.unwrap_or(s.settings.style)
}

/// The portals whose bodies the shell keeps open now: the saved list, in its order, while the
/// scene is on in the console style and has not fallen back; none otherwise (the list stays
/// saved). The portal open in the pane waits until it closes: one window per label.
fn wanted_kept(s: &State) -> Vec<String> {
    if !s.on || s.fell_back || style_of(s) != GateStyle::Console {
        return Vec::new();
    }
    s.settings
        .kept
        .iter()
        .filter(|p| s.focus.as_deref() != Some(p.as_str()))
        .take(MAX_KEPT)
        .cloned()
        .collect()
}

/// Whether a portal is kept: its window is open as a kept body, or the list wants it. The focus
/// view never opens for it.
fn kept_portal(s: &State, plugin: &str) -> bool {
    s.kept.iter().any(|k| k.plugin == plugin) || wanted_kept(s).iter().any(|p| p == plugin)
}

fn kept_label(plugin: &str) -> String {
    format!("{WIDGET_PREFIX}{plugin}")
}

/// Whether a widget window is a kept body (windows.rs): its fit is its own size, capped and
/// never saved; it has no drag and no lock; a crash brings it back kept.
pub fn is_kept(app: &AppHandle, label: &str) -> bool {
    label
        .strip_prefix(WIDGET_PREFIX)
        .is_some_and(|p| state(app).kept.iter().any(|k| k.plugin == p))
}

/// The kept bodies open now, by portal (the self-test).
pub fn kept_open(app: &AppHandle) -> Vec<String> {
    state(app).kept.iter().map(|k| k.plugin.clone()).collect()
}

/// The kept windows there are now; with `shown`, only the ones placed and showing (the hotkey
/// hides and shows those with the scene).
fn kept_windows(app: &AppHandle, shown: bool) -> Vec<WebviewWindow> {
    let kept = state(app).kept.clone();
    kept.iter()
        .filter(|k| k.shown || !shown)
        .filter_map(|k| app.get_webview_window(&kept_label(&k.plugin)))
        .collect()
}

/// A kept body's page fitted itself (windows.rs, fit): its size, capped at the pane's.
pub fn kept_fitted(app: &AppHandle, label: &str, size: (f64, f64)) {
    let Some(plugin) = label.strip_prefix(WIDGET_PREFIX) else {
        return;
    };
    let capped = (size.0.min(KEPT_MAX_W), size.1.min(KEPT_MAX_H));
    if let Some(k) = state(app).kept.iter_mut().find(|k| k.plugin == plugin) {
        k.size = Some(capped);
    }
}

/// Whether the body in window `plugin` may keep itself open or let itself go (widget_keep): the
/// scene on in the console style, and the caller the body in the pane or a kept body; never a
/// plain widget window. Answers whether the caller is the body in the pane.
fn keep_allowed(s: &State, plugin: &str) -> Result<bool, String> {
    if !s.on || s.fell_back {
        return Err("the scene is not open".into());
    }
    if style_of(s) != GateStyle::Console {
        return Err("bodies are kept open in the console style only".into());
    }
    let in_pane = s.focus.as_deref() == Some(plugin) && s.place == FocusPlace::Pane;
    if !in_pane && !s.kept.iter().any(|k| k.plugin == plugin) {
        return Err("only the body in the pane or a kept body can do that".into());
    }
    Ok(in_pane)
}

/// widget_keep (windows.rs): keeps the calling body's own portal open, or lets it go, under
/// ONE_AT_A_TIME with the focus view, so a label is never opened twice. Core saves the one id
/// and refuses a fifth even when this copy is stale; only then does the body in the pane close,
/// and the apply after opens it kept (or closes the kept body let go). Not on the main thread.
pub fn keep(app: &AppHandle, label: &str, kept: bool) -> Result<(), String> {
    let _one = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
    let plugin = label
        .strip_prefix(WIDGET_PREFIX)
        .filter(|p| !p.is_empty())
        .ok_or("only a body can do that")?;
    let (in_pane, full) = {
        let s = state(app);
        let in_pane = keep_allowed(&s, plugin)?;
        let saved = &s.settings.kept;
        (
            in_pane,
            saved.len() >= MAX_KEPT && !saved.iter().any(|p| p == plugin),
        )
    };
    if kept && full {
        return Err("four bodies are already kept open".into());
    }
    let core = windows::core(app).ok_or("core is down")?;
    let ids = core.save_kept(plugin, kept)?;
    state(app).settings.kept = ids;
    if kept && in_pane {
        close_focus(app)?;
    }
    info!(
        "scene: {plugin} {}",
        if kept { "kept open" } else { "let go" }
    );
    apply(app);
    Ok(())
}

/// Brings the kept windows in step with the list (apply, not on the main thread): one let go,
/// or no longer wanted (another style, the scene off), closes and its token goes with it; one
/// wanted opens with its portal's own token, owned by the scene window, in the place `kept`. A
/// label that already has a window (a focus view still closing) opens nothing beside it.
fn reconcile_kept(app: &AppHandle) {
    let _kept = kept_lock();
    let (want, have) = {
        let s = state(app);
        (wanted_kept(&s), s.kept.clone())
    };
    // Entries change in place, never from this snapshot: a size fitted meanwhile is kept.
    let mut gone: Vec<String> = Vec::new();
    for k in &have {
        let label = kept_label(&k.plugin);
        // A window gone (core_ready closed it, or a crash) is forgotten; reopened below if wanted.
        let Some(w) = app.get_webview_window(&label) else {
            gone.push(k.plugin.clone());
            continue;
        };
        if want.contains(&k.plugin) {
            continue;
        }
        windows::close_and_wait(app, vec![w]);
        if app.get_webview_window(&label).is_some() {
            stuck_kept(app, &label, k);
        } else {
            gone.push(k.plugin.clone());
            info!("scene: the kept {} body closed", k.plugin);
        }
    }
    state(app).kept.retain(|k| !gone.contains(&k.plugin));
    let now: Vec<String> = state(app).kept.iter().map(|k| k.plugin.clone()).collect();
    let core = windows::core(app);
    let owner = app.get_webview_window(SCENE);
    for plugin in &want {
        let label = kept_label(plugin);
        if now.contains(plugin) || app.get_webview_window(&label).is_some() {
            continue;
        }
        let (Some(core), Some(owner)) = (core.as_ref(), owner.as_ref()) else {
            break;
        };
        {
            // Kept before the window exists, so its first fit is a kept body's, never a widget's;
            // in the same lock as the focus check, so a focus view opening now keeps its label.
            let mut s = state(app);
            if s.focus.as_deref() == Some(plugin.as_str()) {
                continue;
            }
            s.kept.push(OpenKept {
                plugin: plugin.clone(),
                size: None,
                shown: false,
                token: None,
            });
        }
        match windows::open_widget_at(app, core, plugin, Some(owner), windows::KEPT_ADDRESS) {
            Ok(token) => {
                if let Some(w) = app.get_webview_window(&label) {
                    // A rectangle with no region takes every click on it: opaque until it paints.
                    let _ =
                        AsRef::<tauri::Webview>::as_ref(&w).set_background_color(Some(HUB_IRON));
                }
                if let Some(k) = state(app).kept.iter_mut().find(|k| &k.plugin == plugin) {
                    k.token = Some(token);
                }
                info!("scene: the {plugin} body kept open");
            }
            Err(e) => {
                state(app).kept.retain(|k| &k.plugin != plugin);
                warn!("scene: the kept {plugin} body could not open: {e}");
            }
        }
    }
    // In the saved order, the stuck ones last.
    let mut s = state(app);
    s.kept.sort_by_key(|k| {
        want.iter()
            .position(|p| *p == k.plugin)
            .unwrap_or(usize::MAX)
    });
}

/// Places every kept body where the shell's rule puts it (console_geo::place_kept) on the gate
/// monitor, at its own size, and shows it unless the scene is hidden; one with no room, or not
/// wanted, is hidden. Again on every apply (a display change, a new gate monitor, the list) and
/// whenever a kept body's size changes. Any thread.
pub fn flow_kept(app: &AppHandle) {
    // One flow at a time, each from the latest sizes, so an older one never hides a body a newer
    // one showed. Never on the main thread: the window calls below wait on it.
    let _flow = FLOW.lock().unwrap_or_else(|e| e.into_inner());
    let (placed, items, want) = {
        let s = state(app);
        (s.placed.clone(), s.kept.clone(), wanted_kept(&s))
    };
    let Some((m, plan, _)) = placed else {
        return;
    };
    let items: Vec<OpenKept> = items
        .into_iter()
        .filter(|k| {
            let keep = want.contains(&k.plugin);
            if !keep && let Some(w) = app.get_webview_window(&kept_label(&k.plugin)) {
                win::subclass::hide_now(hwnd(&w));
            }
            keep
        })
        .collect();
    let sizes: Vec<(f64, f64)> = items.iter().map(|k| k.size.unwrap_or((0.0, 0.0))).collect();
    let at = console_geo::place_kept(&geo::scene_work(&m), &plan.zone, &sizes);
    let show = on(app) && !windows::hidden(app);
    let mut shown = Vec::new();
    for (k, r) in items.iter().zip(at) {
        let Some(w) = app.get_webview_window(&kept_label(&k.plugin)) else {
            continue;
        };
        match r {
            Some(r) => {
                // Moved first, then sized in the gate monitor's pixels.
                let p = geo::scene_physical(&m, &r);
                let _ = w.set_position(PhysicalPosition::new(p.x, p.y));
                let _ = w.set_size(PhysicalSize::new(
                    p.width.max(1) as u32,
                    p.height.max(1) as u32,
                ));
                shown.push(k.plugin.clone());
                if show && windows::is_fitted(app, w.label()) {
                    win::subclass::show_no_activate(hwnd(&w));
                }
            }
            None => win::subclass::hide_now(hwnd(&w)),
        }
    }
    for k in &mut state(app).kept {
        k.shown = shown.contains(&k.plugin);
    }
}

/// A kept window that did not close when asked: it stays tracked, so no second one opens with
/// its label, and its token is revoked now, so a page left behind can reach nothing.
fn stuck_kept(app: &AppHandle, label: &str, k: &OpenKept) {
    error!("scene: the kept window {label} did not close; it stays tracked, its token revoked");
    if let (Some(core), Some(token)) = (windows::core(app), k.token.as_ref())
        && let Err(e) = core.revoke(token)
    {
        warn!("scene: could not revoke {label}'s token: {e}");
    }
}

/// Closes every kept window (their tokens go with them): core gone, a fall back, the scene
/// closing. One that did not close stays tracked.
fn close_kept(app: &AppHandle) {
    let _kept = kept_lock();
    windows::close_and_wait(app, kept_windows(app, false));
    let kept = state(app).kept.clone();
    let mut left = Vec::new();
    for k in kept {
        let label = kept_label(&k.plugin);
        if app.get_webview_window(&label).is_some() {
            stuck_kept(app, &label, &k);
            left.push(OpenKept { shown: false, ..k });
        }
    }
    state(app).kept = left;
}

/// The widget windows of `windows` mode are opening (windows.rs, open_widgets): no window is a
/// kept body any more, so a plain widget with the same label gets its drag, lock and place.
pub fn forget_kept(app: &AppHandle) {
    let _kept = kept_lock();
    let kept = state(app).kept.clone();
    // One that never closed stays a kept body (its token is revoked): no lock, drag or place.
    let left: Vec<OpenKept> = kept
        .into_iter()
        .filter(|k| app.get_webview_window(&kept_label(&k.plugin)).is_some())
        .collect();
    state(app).kept = left;
}

/// A kept window whose browser process went (windows.rs, reopen, with the window `crashed` was
/// then): it closes, and the apply after opens it again as a kept body with a fresh token, never
/// as a plain widget. Not on the main thread.
pub fn reopen_kept(app: &AppHandle, label: &str, crashed: Hwnd) {
    {
        let _kept = kept_lock();
        let Some(w) = app.get_webview_window(label).filter(|w| hwnd(w) == crashed) else {
            return;
        };
        windows::close_and_wait(app, vec![w]);
        let plugin = label.trim_start_matches(WIDGET_PREFIX);
        if app.get_webview_window(label).is_none() {
            state(app).kept.retain(|k| k.plugin != plugin);
        } else if let Some(k) = state(app).kept.iter().find(|k| k.plugin == plugin).cloned() {
            stuck_kept(app, label, &k);
        }
    }
    apply(app);
}

/// The portal slot `slot`'s window was opened for, while it is open.
fn card_of(app: &AppHandle, slot: usize) -> Option<String> {
    state(app)
        .cards
        .get(slot)
        .cloned()
        .flatten()
        .map(|c| c.plugin)
}

/// The slot windows open now, by slot: the portal and the card view (the self-test).
pub fn cards(app: &AppHandle) -> Vec<Option<(String, String)>> {
    state(app)
        .cards
        .iter()
        .map(|c| c.as_ref().map(OpenCard::key))
        .collect()
}

/// A card's "open below" from the slot window `label` (slot_expand, and the self-test): the
/// portal's body under that window's own slot, for the portal the shell opened there.
pub fn expand_from(app: &AppHandle, label: &str) -> Result<(), String> {
    let slot = card_slot(label).ok_or("only a slot window can do that")?;
    let plugin = card_of(app, slot).ok_or("this slot runs no card")?;
    open_focus(app, Some(&plugin), false, false, Some(slot))
}

// For the self-test (selftest.rs).

/// The collection is open (#466).
pub fn collection_open(app: &AppHandle) -> bool {
    state(app).collection
}

/// The current scene window has said it is ready.
pub fn ready(app: &AppHandle) -> bool {
    let s = state(app);
    s.on && s.instance > 0 && s.ready == s.instance
}

/// This run is in scene mode, as core said at its last start.
pub fn scene_mode(app: &AppHandle) -> bool {
    state(app).settings.scene_mode
}

pub fn instance(app: &AppHandle) -> u64 {
    state(app).instance
}

pub fn placed(app: &AppHandle) -> Option<(Monitor, ScenePlan)> {
    state(app).placed.clone().map(|(m, p, _)| (m, p))
}

/// The door's scale and parts as placed now; None for the classic ring.
pub fn door(app: &AppHandle) -> Option<Door> {
    state(app).placed.as_ref().and_then(|(_, _, d)| d.clone())
}

/// The gate is the tower door as placed now (#594): a body in it is a rectangle in the doorway.
pub fn is_door(app: &AppHandle) -> bool {
    state(app)
        .placed
        .as_ref()
        .is_some_and(|(_, _, d)| d.is_some())
}

pub fn focus_plugin(app: &AppHandle) -> Option<String> {
    state(app).focus.clone()
}

pub fn belt(app: &AppHandle) -> Vec<String> {
    state(app).settings.belt.clone()
}

/// Places the scene as if only these monitors were connected (None: the real ones), with the
/// gate on `gate` (Some(None): the primary; None: the setting's). Nothing is saved, and core's
/// settings read meanwhile (scene_rects) don't undo it.
pub fn place_on(app: &AppHandle, monitors: Option<Vec<Monitor>>, gate: Option<Option<String>>) {
    {
        let mut s = state(app);
        s.monitors = monitors;
        s.gate = gate;
    }
    apply(app);
}

/// Places the scene in this gate style (None: the setting's), so the self-test can check the
/// console (#695) on a home whose setting is another style. Nothing is saved.
pub fn use_style(app: &AppHandle, style: Option<GateStyle>) {
    state(app).style = style;
    apply(app);
}

/// The console's parts as placed now (#695); None in any other style.
pub fn console(app: &AppHandle) -> Option<ConsoleParts> {
    state(app).console.clone()
}

/// Reads the slots as if they showed these portals (None: the setting's), so the self-test can
/// open a body under a slot on a home whose slots are empty (#472). Nothing is saved.
pub fn show_in_slots(app: &AppHandle, portals: Option<Vec<Option<String>>>) {
    state(app).slot_portals = portals;
}

// The scene page's commands (capabilities/scene.json) and the hub's one (capabilities/hub.json).

/// Only the scene window may call the scene_* commands; each acts on the scene only.
fn scene_label(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == SCENE {
        Ok(())
    } else {
        Err("only the scene window can do that".into())
    }
}

/// The scene's rects. Asked after core.sceneChanged too, so the settings are read again first.
#[tauri::command]
pub async fn scene_rects(app: AppHandle, window: WebviewWindow) -> Result<Value, String> {
    scene_label(&window)?;
    read_settings(&app);
    apply(&app);
    Ok(rects(&state(&app)))
}

/// Reads the scene's settings from core again (scene_rects, and the self-test after it saves the
/// slots). The mode stays this run's: a new one restarts core, which opens the new mode's windows.
pub fn read_settings(app: &AppHandle) {
    if let Some(core) = windows::core(app)
        && let Ok(read) = core.layout()
    {
        let mut s = state(app);
        let mode = s.settings.scene_mode;
        s.settings = SceneSettings {
            scene_mode: mode,
            ..read.scene
        };
    }
}

/// A card's "open below" (capabilities/slot.json, ADR-0032): opens the portal's body under the
/// calling slot window's own slot, the same path as the scene's chevron (#472). The slot and the
/// portal come from the window's label and what the shell opened there, never from the page; it
/// acts on nothing else.
#[tauri::command]
pub async fn slot_expand(app: AppHandle, window: WebviewWindow) -> Result<(), String> {
    expand_from(&app, window.label())
}

/// The page is mounted: the scene works (the fallback rule counts pages that never say so).
#[tauri::command]
pub fn scene_ready(app: AppHandle, window: WebviewWindow) -> Result<(), String> {
    scene_label(&window)?;
    let mut s = state(&app);
    s.ready = s.instance;
    s.misses = 0;
    Ok(())
}

/// Opens the focus view for a portal, or closes it (`plugin: null`); `keyboard` when Enter on an
/// orb asked (request_focus says when that counts); `page` opens it straight on the hub screen as
/// the portal's page (#468); `slot` under that slot, only for the portal the slot shows (#472).
#[tauri::command]
pub async fn scene_focus(
    app: AppHandle,
    window: WebviewWindow,
    plugin: Option<String>,
    keyboard: Option<bool>,
    page: Option<bool>,
    slot: Option<u32>,
) -> Result<(), String> {
    scene_label(&window)?;
    open_focus(
        &app,
        plugin.as_deref(),
        keyboard == Some(true),
        page == Some(true),
        slot.map(|i| i as usize),
    )
}

/// Whether the mouse is over the open focus view's window: the scene page's hover mode polls it
/// to close the view once the mouse has left it and its orb (#392). A yes or no, never where.
#[tauri::command]
pub fn scene_pointer(app: AppHandle, window: WebviewWindow) -> Result<bool, String> {
    scene_label(&window)?;
    let Some(w) = focus_label(&app).and_then(|l| app.get_webview_window(&l)) else {
        return Ok(false);
    };
    let (Ok(at), Ok(pos), Ok(size)) = (app.cursor_position(), w.outer_position(), w.outer_size())
    else {
        return Ok(false);
    };
    let (x, y) = (f64::from(pos.x), f64::from(pos.y));
    let (rx, ry) = (f64::from(size.width) / 2.0, f64::from(size.height) / 2.0);
    let in_ring = state(&app).place == FocusPlace::Ring;
    if in_ring && !is_door(&app) {
        // In the ring the window is its circle (its region): the corners are the scene's. In the
        // door it is a rectangle, as everywhere else (#594).
        let (dx, dy) = ((at.x - x - rx) / rx.max(1.0), (at.y - y - ry) / ry.max(1.0));
        return Ok(dx * dx + dy * dy <= 1.0);
    }
    Ok(at.x >= x && at.y >= y && at.x < x + 2.0 * rx && at.y < y + 2.0 * ry)
}

/// Opens or closes the collection (#466); the scene's own region and windows only.
#[tauri::command]
pub async fn scene_collection(
    app: AppHandle,
    window: WebviewWindow,
    open: bool,
) -> Result<(), String> {
    scene_label(&window)?;
    set_collection(&app, open)
}

/// Opens or closes the console's body (#695); the scene's own region and windows only.
#[tauri::command]
pub async fn scene_console(
    app: AppHandle,
    window: WebviewWindow,
    open: bool,
) -> Result<(), String> {
    scene_label(&window)?;
    set_console(&app, open)
}

/// Shows the command bar (#695, #504): only opens it, never closes it, and only while the scene
/// window is the foreground window (the owner just clicked it).
#[tauri::command]
pub async fn scene_bar(app: AppHandle, window: WebviewWindow) -> Result<(), String> {
    scene_label(&window)?;
    show_bar(&app)
}

/// Opens the hub screen on a hub page, or leaves it (`page: null`).
#[tauri::command]
pub async fn scene_enter(
    app: AppHandle,
    window: WebviewWindow,
    page: Option<String>,
    keyboard: Option<bool>,
) -> Result<(), String> {
    scene_label(&window)?;
    enter(&app, page.as_deref(), keyboard.unwrap_or(false))
}

/// The hub page's Escape and close control: leaves the hub screen when this is the scene's hub,
/// and does nothing in the plain hub window.
#[tauri::command]
pub fn hub_leave(app: AppHandle, window: WebviewWindow) -> Result<(), String> {
    if window.label() != HUB {
        return Err("only the hub can do that".into());
    }
    if hub_open(&app) {
        // Off the main thread, which this command runs on: closing waits for the window.
        thread::spawn(move || leave_in_turn(&app, None));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::layout::scene::GateStyle;

    #[test]
    fn enter_takes_a_page_word_or_a_portals_page_and_refuses_anything_else() {
        for ok in [
            "widgets",
            "portals",
            "portals/example-portal",
            "portals/zorbulon2",
        ] {
            assert!(hub_page_ok(ok), "{ok}");
        }
        let long = format!("portals/{}", "a".repeat(49));
        for bad in [
            "",
            "Widgets",
            "portals/",
            "portals/Example",
            "portals/a/b",
            "portals/..",
            "portals/a?x=1",
            "portals/a#b",
            "portals/a%2f",
            "portals/a_b",
            "portals//a",
            "settings/a",
            "widgets?scene=0",
            long.as_str(),
        ] {
            assert!(!hub_page_ok(bad), "{bad}");
        }
    }

    fn monitor(key: &str, primary: bool, x: i32) -> Monitor {
        let r = Rect {
            x,
            y: 0,
            width: 2560,
            height: 1440,
        };
        Monitor {
            key: key.into(),
            primary,
            bounds: r,
            work: Rect { height: 1392, ..r },
            scale: 1.0,
        }
    }

    #[test]
    fn the_scene_follows_its_gate_monitor_and_falls_back_to_the_primary() {
        let settings = SceneSettings {
            gate_monitor: Some("zorbulon".into()),
            belt: vec!["example".into(), "usage".into()],
            ..SceneSettings::default()
        };
        let both = [monitor("main", true, 0), monitor("zorbulon", false, 2560)];
        let (m, plan, _) = plan_for(&settings, &both).unwrap();
        assert_eq!(m.key, "zorbulon");
        assert_eq!(plan.orbs.len(), 2);
        let (m, _, _) = plan_for(&settings, &both[..1]).unwrap();
        assert_eq!(m.key, "main");
        assert!(plan_for(&settings, &[]).is_none());
    }

    fn classic() -> SceneSettings {
        SceneSettings {
            style: GateStyle::Classic,
            ..SceneSettings::default()
        }
    }

    #[test]
    fn a_classic_answer_has_exactly_the_keys_it_had_before_the_door() {
        let placed = plan_for(&classic(), &[monitor("main", true, 0)]);
        assert!(placed.as_ref().is_some_and(|(_, _, d)| d.is_none()));
        let s = State {
            placed,
            focus: Some("example".into()),
            ..State::default()
        };
        let v = rects(&s);
        let mut keys: Vec<&str> = v.as_object().unwrap().keys().map(String::as_str).collect();
        keys.sort_unstable();
        assert_eq!(
            keys,
            [
                "collection",
                "collectionOpen",
                "entered",
                "focus",
                "focusFromSlot",
                "focusInRing",
                "focusOpen",
                "focusPlace",
                "focusSide",
                "focusSlot",
                "gate",
                "hubOpen",
                "interior",
                "labels",
                "orbs",
                "screen",
                "slots",
                "switched",
                "zone",
            ]
        );
        // The classic ring's own numbers, as before the door.
        assert_eq!(v["gate"]["width"], 620.0);
        assert!(v["entered"]["width"].as_f64() > v["gate"]["width"].as_f64());
    }

    #[test]
    fn a_door_answer_adds_its_style_and_parts_over_the_usual_keys() {
        let settings = SceneSettings {
            belt: vec!["example".into(), "usage".into()],
            sockets: 6,
            ..SceneSettings::default()
        };
        let placed = plan_for(&settings, &[monitor("main", true, 0)]);
        let s = State {
            placed,
            ..State::default()
        };
        let v = rects(&s);
        assert_eq!(v["style"], "door");
        let d = &v["door"];
        assert_eq!(d["scale"], 1.0);
        // The doorway is the gate and the entered gate: the door never grows.
        assert_eq!(v["gate"], v["entered"]);
        assert_eq!(v["gate"]["width"], 760.0);
        assert_eq!(v["interior"], d["body"]);
        // Every socket, the empty ones too; an orb and a plate for each portal on the belt.
        assert_eq!(d["sockets"].as_array().map(Vec::len), Some(6));
        assert_eq!(d["tiers"], json!([6]));
        assert_eq!(v["orbs"][1], d["sockets"][1]);
        assert_eq!(v["labels"].as_array().map(Vec::len), Some(2));
        for part in ["crown", "opening", "board", "shelf"] {
            assert!(d[part]["width"].as_f64() > Some(0.0), "{part}");
        }
        assert!(d["controls"]["hub"]["x"].as_f64() < d["controls"]["all"]["x"].as_f64());
    }

    #[test]
    fn a_body_in_the_door_takes_the_doorways_body_rect_whole() {
        let door = plan_for(&SceneSettings::default(), &[monitor("main", true, 0)]).unwrap();
        let (_, plan, d) = &door;
        // The ring's share and its RING_BODY test are the ring's: the door holds a body always.
        assert_eq!(body_box(plan, d.as_ref()), plan.interior.width);
        let s = State {
            placed: Some(door.clone()),
            ..State::default()
        };
        assert!(ring_holds_a_body(&s));
        // A short work area (1280 by 672) squeezes the door under its floor: its body rect is
        // narrower than a regular body, so bodies open on the stage, never jumping there.
        let mut short = monitor("main", true, 0);
        short.work = Rect {
            width: 1920,
            height: 1008,
            ..short.work
        };
        short.scale = 1.5;
        let s = State {
            placed: plan_for(&SceneSettings::default(), &[short]),
            ..State::default()
        };
        assert!(s.placed.as_ref().is_some_and(|(_, _, d)| d.is_some()));
        assert!(!ring_holds_a_body(&s));
        let (_, plan, d) = plan_for(&classic(), &[monitor("main", true, 0)]).unwrap();
        assert_eq!(body_box(&plan, d.as_ref()), geo::ring_box(&plan.interior));
    }

    #[test]
    fn the_rects_are_the_plan_in_the_pages_pixels() {
        let settings = classic();
        let placed = plan_for(&settings, &[monitor("main", true, 0)]);
        let s = State {
            placed,
            focus: Some("example".into()),
            ..State::default()
        };
        let v = rects(&s);
        assert_eq!(v["gate"]["width"], 620.0);
        assert_eq!(v["focusSide"], "right");
        assert_eq!(v["focusOpen"], "example");
        assert_eq!(v["hubOpen"], false);
        // The hub screen (ADR-0031): its own rect, clear of the ring and its orbs here.
        assert_eq!(v["screen"]["width"], 1440.0);
        assert!(v["screen"]["x"].as_f64() > v["zone"]["x"].as_f64());
        assert_eq!(v["slots"].as_array().map(Vec::len), Some(3));
        // One label per orb (#465).
        assert_eq!(
            v["labels"].as_array().map(Vec::len),
            v["orbs"].as_array().map(Vec::len)
        );
        // The collection's place is the outside stage's, closed until the page opens it (#466).
        assert_eq!(v["collection"], v["focus"]);
        assert_eq!(v["collectionOpen"], false);
        assert_eq!(rects(&State::default()), Value::Null);
    }

    #[test]
    fn a_body_on_the_hub_screen_is_at_the_screens_rect_with_the_ring_idle() {
        let placed = plan_for(&classic(), &[monitor("main", true, 0)]);
        let plan = placed.as_ref().map(|(_, p, _)| p.clone()).unwrap();
        assert_eq!(FocusPlace::Screen.rect(&plan), plan.screen);
        assert_eq!(FocusPlace::Ring.rect(&plan), plan.interior);
        assert_eq!(FocusPlace::Stage.rect(&plan), plan.focus);
        let s = State {
            placed,
            focus: Some("example".into()),
            place: FocusPlace::Screen,
            ..State::default()
        };
        let v = rects(&s);
        assert_eq!(v["focusPlace"], "page");
        assert_eq!(v["focusInRing"], false);
        // Nothing open: no place.
        let none = State {
            placed: s.placed.clone(),
            ..State::default()
        };
        assert_eq!(rects(&none)["focusPlace"], Value::Null);
    }

    #[test]
    fn a_page_goes_back_to_the_ring_only_when_it_came_from_one_that_still_holds_it() {
        assert_eq!(back_from_screen(FocusPlace::Ring, true), FocusPlace::Ring);
        assert_eq!(back_from_screen(FocusPlace::Ring, false), FocusPlace::Stage);
        assert_eq!(back_from_screen(FocusPlace::Stage, true), FocusPlace::Stage);
        assert_eq!(
            back_from_screen(FocusPlace::Screen, true),
            FocusPlace::Stage
        );
        // A body popped out from under a slot goes back under it (#472).
        assert_eq!(
            back_from_screen(FocusPlace::Slot(2), false),
            FocusPlace::Slot(2)
        );
    }

    #[test]
    fn a_slot_opens_only_the_portal_it_shows_under_itself() {
        let portals = [None, Some("example".to_string()), Some("usage".into())];
        assert!(slot_allows(3, &portals, 1, "example").is_ok());
        // The wrong portal, an empty slot, and a slot past the rail (or one with no choice).
        assert!(slot_allows(3, &portals, 1, "usage").is_err());
        assert!(slot_allows(3, &portals, 0, "example").is_err());
        assert!(slot_allows(2, &portals, 2, "usage").is_err());
        assert!(slot_allows(5, &portals, 4, "example").is_err());
    }

    #[test]
    fn a_body_under_a_slot_is_at_that_slots_rect_and_the_page_hears_which() {
        let placed = plan_for(&classic(), &[monitor("main", true, 0)]);
        let plan = placed.as_ref().map(|(_, p, _)| p.clone()).unwrap();
        assert_eq!(FocusPlace::Slot(1).rect(&plan), plan.slot_bodies[1]);
        // A slot the rail no longer has: the stage's rect, never a panic.
        assert_eq!(FocusPlace::Slot(9).rect(&plan), plan.focus);
        // Placed by its own width (#585): a 400 px body at its slot's left edge; elsewhere, and
        // under a slot the rail no longer has, the place's own rect.
        let work = placed.as_ref().map(|(m, _, _)| geo::scene_work(m)).unwrap();
        let at = FocusPlace::Slot(1).rect_for(&plan, &work, 400.0);
        assert_eq!(
            [at.x, at.y, at.width],
            [plan.slots[1].x, plan.slot_bodies[1].y, 400.0]
        );
        assert_eq!(
            FocusPlace::Slot(9).rect_for(&plan, &work, 400.0),
            plan.focus
        );
        assert_eq!(FocusPlace::Stage.rect_for(&plan, &work, 400.0), plan.focus);
        let s = State {
            placed,
            focus: Some("example".into()),
            place: FocusPlace::Slot(1),
            ..State::default()
        };
        let v = rects(&s);
        assert_eq!(v["focusPlace"], "slot");
        assert_eq!(v["focusSlot"], 1);
        assert_eq!(v["focusFromSlot"], false);
        assert_eq!(v["focusInRing"], false);
        let elsewhere = State {
            placed: s.placed.clone(),
            focus: Some("example".into()),
            place: FocusPlace::Stage,
            ..State::default()
        };
        assert_eq!(rects(&elsewhere)["focusSlot"], Value::Null);
    }

    fn console_state(open: bool, focus: Option<&str>, place: FocusPlace) -> State {
        let settings = SceneSettings {
            style: GateStyle::Console,
            slots: 3,
            ..SceneSettings::default()
        };
        let (m, plan, door, console) =
            place_for(&settings, &[monitor("main", true, 0)], open).unwrap();
        State {
            placed: Some((m, plan, door)),
            console,
            console_open: open,
            focus: focus.map(String::from),
            place,
            ..State::default()
        }
    }

    #[test]
    fn a_console_answer_adds_its_style_and_parts_and_opening_sends_new_rects() {
        let shut = rects(&console_state(false, None, FocusPlace::Stage));
        assert_eq!(shut["style"], "console");
        let c = &shut["console"];
        let mut keys: Vec<&str> = c.as_object().unwrap().keys().map(String::as_str).collect();
        keys.sort_unstable();
        assert_eq!(
            keys,
            ["body", "open", "pane", "panel", "rail", "strip", "tiles"]
        );
        assert_eq!(c["open"], false);
        assert_eq!(c["panel"]["height"], 44.0);
        assert_eq!(c["tiles"].as_array().map(Vec::len), Some(3));
        // No orbs and no labels; a body's rect in the gate is the pane.
        assert_eq!(shut["orbs"], json!([]));
        assert_eq!(shut["interior"], c["pane"]);
        // Open: the panel and the tiles move, the open state's parts and the stage do not.
        let open = rects(&console_state(true, None, FocusPlace::Stage));
        let o = &open["console"];
        assert_eq!(o["open"], true);
        assert_eq!(o["panel"]["height"], 676.0);
        assert_ne!(o["tiles"], c["tiles"]);
        for part in ["strip", "body", "rail", "pane"] {
            assert_eq!(o[part], c[part], "{part}");
        }
        assert_eq!(open["focus"], shut["focus"]);
        assert_eq!(open["screen"], shut["screen"]);
        // A door or classic answer carries no console.
        let door = plan_for(&SceneSettings::default(), &[monitor("main", true, 0)]);
        let s = State {
            placed: door,
            ..State::default()
        };
        assert_eq!(rects(&s)["console"], Value::Null);
    }

    #[test]
    fn a_body_in_the_pane_has_the_panes_rect_and_goes_back_there_from_the_page() {
        let s = console_state(true, Some("example"), FocusPlace::Pane);
        let plan = s.placed.as_ref().map(|(_, p, _)| p.clone()).unwrap();
        let pane = s.console.as_ref().unwrap().pane;
        assert_eq!(FocusPlace::Pane.rect(&plan), pane);
        let work = s
            .placed
            .as_ref()
            .map(|(m, _, _)| geo::scene_work(m))
            .unwrap();
        assert_eq!(FocusPlace::Pane.rect_for(&plan, &work, 300.0), pane);
        let v = rects(&s);
        assert_eq!(v["focusPlace"], "pane");
        assert_eq!(v["focusInRing"], false);
        assert_eq!(back_from_screen(FocusPlace::Pane, false), FocusPlace::Pane);
    }

    #[test]
    fn the_command_bar_opens_only_while_the_scene_has_the_foreground() {
        assert!(bar_allowed(true, Some(40)).is_ok());
        // Another app has the foreground, the last input was long ago, or Windows cannot say.
        assert!(bar_allowed(false, Some(40)).is_err());
        assert!(bar_allowed(true, Some(5000)).is_err());
        assert!(bar_allowed(true, None).is_err());
    }

    #[test]
    fn the_scene_capability_grants_the_two_console_commands_and_nothing_else_new() {
        let cap: Value = serde_json::from_str(include_str!("../capabilities/scene.json")).unwrap();
        assert_eq!(cap["windows"], json!(["scene"]));
        assert_eq!(
            cap["permissions"],
            json!([
                "allow-scene-rects",
                "allow-scene-ready",
                "allow-scene-focus",
                "allow-scene-pointer",
                "allow-scene-enter",
                "allow-scene-collection",
                "allow-scene-console",
                "allow-scene-bar"
            ])
        );
    }

    #[test]
    fn only_the_open_focus_views_own_window_may_move_itself() {
        assert!(may_move(Some("example"), "w-example"));
        assert!(!may_move(Some("example"), "w-usage"));
        assert!(!may_move(None, "w-example"));
        assert!(!may_move(Some("example"), "hub"));
        assert!(!may_move(Some("example"), "scene"));
        assert!(!may_move(Some(""), "w-"));
    }

    // Bodies kept open (#700).

    fn console_scene(kept: &[&str]) -> State {
        State {
            on: true,
            settings: SceneSettings {
                style: GateStyle::Console,
                kept: kept.iter().map(|p| p.to_string()).collect(),
                ..SceneSettings::default()
            },
            ..State::default()
        }
    }

    fn open_kept(plugin: &str) -> OpenKept {
        OpenKept {
            plugin: plugin.into(),
            size: None,
            shown: false,
            token: None,
        }
    }

    #[test]
    fn the_saved_list_is_kept_open_in_the_console_only_while_the_scene_is_on() {
        let s = console_scene(&["zorbulon", "example"]);
        assert_eq!(wanted_kept(&s), ["zorbulon", "example"]);
        // Another style, a scene that is off or fell back to windows mode: none, the list saved.
        for s in [
            State {
                settings: SceneSettings {
                    style: GateStyle::Door,
                    ..s.settings.clone()
                },
                ..console_scene(&["zorbulon"])
            },
            State {
                on: false,
                ..console_scene(&["zorbulon"])
            },
            State {
                fell_back: true,
                ..console_scene(&["zorbulon"])
            },
        ] {
            assert!(wanted_kept(&s).is_empty());
        }
        // The self-test's stand-in style counts, whatever the setting.
        let stand_in = State {
            style: Some(GateStyle::Console),
            settings: SceneSettings {
                style: GateStyle::Classic,
                ..s.settings.clone()
            },
            ..console_scene(&[])
        };
        assert_eq!(wanted_kept(&stand_in), ["zorbulon", "example"]);
        // Back in the console: the same list again.
        assert_eq!(
            wanted_kept(&console_scene(&["zorbulon", "example"])).len(),
            2
        );
    }

    #[test]
    fn the_body_in_the_pane_waits_to_be_kept_until_it_closes_one_window_per_label() {
        let s = State {
            focus: Some("zorbulon".into()),
            place: FocusPlace::Pane,
            ..console_scene(&["zorbulon", "example"])
        };
        assert_eq!(wanted_kept(&s), ["example"]);
    }

    #[test]
    fn a_kept_portal_opens_no_focus_view() {
        let s = State {
            kept: vec![open_kept("example")],
            ..console_scene(&["example", "zorbulon"])
        };
        // Open as a kept body, or wanted by the list and about to open: its row and its slot's
        // control do nothing (open_focus returns before opening anything).
        assert!(kept_portal(&s, "example") && kept_portal(&s, "zorbulon"));
        assert!(!kept_portal(&s, "quibble"));
        // Outside the console nothing is kept, so a body opens as before.
        let door = State {
            settings: SceneSettings {
                style: GateStyle::Door,
                ..s.settings.clone()
            },
            kept: Vec::new(),
            ..console_scene(&["example"])
        };
        assert!(!kept_portal(&door, "example"));
    }

    #[test]
    fn only_the_body_in_the_pane_or_a_kept_body_may_keep_itself_in_the_console() {
        let pane = State {
            focus: Some("example".into()),
            place: FocusPlace::Pane,
            kept: vec![open_kept("zorbulon")],
            ..console_scene(&["zorbulon"])
        };
        assert_eq!(keep_allowed(&pane, "example"), Ok(true));
        assert_eq!(keep_allowed(&pane, "zorbulon"), Ok(false));
        // A plain widget window (neither in the pane nor kept) is refused.
        assert!(keep_allowed(&pane, "quibble").is_err());
        // The same body anywhere else than the pane is refused.
        let stage = State {
            place: FocusPlace::Stage,
            ..pane
        };
        assert!(keep_allowed(&stage, "example").is_err());
        // Outside the console style, with the scene off or fallen back: refused.
        let door = State {
            settings: SceneSettings {
                style: GateStyle::Door,
                ..SceneSettings::default()
            },
            focus: Some("example".into()),
            place: FocusPlace::Pane,
            on: true,
            ..State::default()
        };
        assert!(keep_allowed(&door, "example").is_err());
        let off = State {
            on: false,
            kept: vec![open_kept("zorbulon")],
            ..console_scene(&["zorbulon"])
        };
        assert!(keep_allowed(&off, "zorbulon").is_err());
        let fell = State {
            fell_back: true,
            kept: vec![open_kept("zorbulon")],
            ..console_scene(&["zorbulon"])
        };
        assert!(keep_allowed(&fell, "zorbulon").is_err());
    }
}
