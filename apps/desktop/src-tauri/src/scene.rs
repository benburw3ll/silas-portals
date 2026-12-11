// The desktop scene's windows (#389, ADR-0030), the only desktop (ADR-0039): core_ready opens these
// (windows.rs), and a scene that can't start opens the hub with the reason instead:
// - the scene window (label `scene`): its monitor's whole work area, transparent, a tool window
//   pinned below everything (win/subclass.rs), shown without activation, loading scene.html under
//   a token with the single scope `scene`. Only its window region takes clicks (win/region.rs):
//   on these windows a transparent pixel never passes a click through to the desktop;
// - one focus window at most: a widget window (windows.rs, open_widget) under `plugin:<id>`, owned
//   by the scene window so Win32 keeps it above the scene, placed in the console's pane (#695),
//   which grows around it while it is expanded (ADR-0069, decision 2): the same window, moved and
//   resized, never reloaded. A body wider than the pane stays in it, fitted in place; the stage
//   is a body's place only before the console is placed;
// - the scene's hub: the hub's page and an `admin` token in a window owned by the scene window,
//   on the hub screen (a rectangle beside the console, ADR-0031), closed when the owner leaves;
// - a slot window (label `s-<slot>`, ADR-0032) for each glance slot whose chosen view is a
//   `card`: the portal's own card page under a token with the single scope `plugin:<id>`, owned
//   by the scene window, opaque, at the slot's rect, never resized by its page, reconciled on
//   every apply (open the missing, close the stale, move the kept). Its one command is
//   slot_expand (capabilities/slot.json);
// - the prompt (bar.rs, #974): the command bar's own window (label `bar`) at the console's foot,
//   pinned at the bottom like the scene window (not owned by it, so it can be lifted on top while
//   it is grown), opened, placed, hidden, shown and closed with the scene's windows on every
//   apply, never focused by any page. Its row is as wide as the console, grown or not (#1295):
//   while the console moves, the stepper gives its window its end place once (bar::land), and
//   bar.rs places it again when the move ends (bar::after_move).
// The scene page asks for them through the commands at the bottom (capabilities/scene.json),
// each checked against the calling window's label. The geometry is layout::scene's: the console
// is the only desktop (ADR-0039), whatever gate style core has saved. This module applies it. The
// scene lives on the gate monitor, else the primary (an unplugged gate monitor), and is placed
// again on every display change, on the settings core holds.
// Never hold the state lock while calling into Tauri (see windows.rs).
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::{Mutex, MutexGuard};
use std::thread;
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use tauri::webview::PageLoadEvent;
use tauri::{
    AppHandle, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindow, WindowEvent,
};
use windows_sys::Win32::Graphics::Dwm::DwmFlush;

use crate::bar;
use crate::core_api::{Core, SceneSettings};
use crate::held::{self, Held};
use crate::layout::scene::console::{
    self as console_geo, ConsoleInput, ConsoleParts, KeptBody, KeptSize, MAX_KEPT, MAX_TILES,
};
use crate::layout::scene::{self as geo, LRect, ScenePlan, Shape};
use crate::layout::{self, Monitor, Rect};
use crate::log::{error, info, warn};
use crate::motion;
use crate::win::{self, Hwnd, region};
use crate::windows::{self, HUB, WIDGET_PREFIX, hwnd, on_main};

pub const SCENE: &str = "scene";
/// A scene page that hasn't called scene_ready by then, twice in a row, falls back.
const READY_WITHIN: Duration = Duration::from_secs(10);
/// Two renderer failures within this fall back.
const CRASHES_WITHIN: Duration = Duration::from_secs(60);
/// A slot window or a kept body whose browser process went reopens at most this many times
/// within REOPENS_WITHIN; past that it stays closed until the scene opens again (#757). The plain
/// hub too, until the owner opens it (windows.rs, hub_may_open, #857).
pub(crate) const REOPENS_MAX: usize = 3;
pub(crate) const REOPENS_WITHIN: Duration = Duration::from_secs(60);
/// The scene's hub shows once its page has loaded, or after this anyway.
const HUB_SHOW_AFTER: Duration = Duration::from_millis(300);
/// The moment after the hub comes forward from outside the console (windows.rs, open_hub) in
/// which a loss of its activation is the taskbar, the Start menu or an ending second launch taking
/// it back, never the owner clicking away: the hub takes it back (after_loss, #1453).
const HUB_SETTLE: Duration = Duration::from_millis(1500);
/// How long the hub that came forward from outside waits after losing its activation before it
/// acts on it: a tray click's press takes the activation and its release brings the hub forward
/// again, so a click on the tray while it is open never closes it (#1453).
const HUB_BEAT: Duration = Duration::from_millis(400);
/// An opaque scene window's colour before its page paints (#890): the console's window colour
/// (`--wb-window-bg` in packages/ui/src/styles/tokens.css) without its alpha, which the hub's
/// plate (apps/ui/src/hub/HubSkin.module.css), a portal's page (apps/ui/src/screen.module.css)
/// and hub.html's body paint too, so a window opening never shows another colour first. The
/// prompt's window too (bar.rs).
pub(crate) const CONSOLE_SURFACE: tauri::window::Color =
    tauri::window::Color(0x0d, 0x0d, 0x11, 0xff);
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
    /// The scene's windows are this run's (it has not fallen back).
    on: bool,
    /// The scene failed this run, and why: the hub says so, and nothing else opens until the
    /// shell starts again (ADR-0039, decision 5).
    fell_back: Option<FallBack>,
    /// The self-test's stand-in for an unplugged monitor: the monitors to place on.
    monitors: Option<Vec<Monitor>>,
    /// The self-test's stand-in for the slots' chosen portals (#472); None: the setting's.
    slot_portals: Option<Vec<Option<String>>>,
    /// The self-test's gate monitor (Some(None): the primary); None: the setting's.
    gate: Option<Option<String>>,
    /// Where the scene was placed last, and on which monitor.
    placed: Option<(Monitor, ScenePlan)>,
    /// The console's parts (#695) as placed last; None until the scene is placed.
    console: Option<ConsoleParts>,
    /// The console's body is open under its strip (scene_console). Closed at start, and
    /// forgotten on a restart as the focus is.
    console_open: bool,
    /// The plugin whose focus view is open.
    focus: Option<String>,
    /// The open focus view was asked for from the keyboard while the scene had it, so its window
    /// takes the keyboard (the one window that may, #392).
    focus_keys: bool,
    /// Where the open focus view is: in the console's pane (#695), whatever it measures
    /// (ADR-0069), or in the grown console (decision 2), expanded; on the stage or under a slot
    /// only when it opened before the console was placed. Forgotten when the body closes.
    place: FocusPlace,
    /// The open body measured wider than the pane, and the log said so (claim_wide_note): once
    /// per open.
    wide_noted: bool,
    /// The open body that has yet to hear it grew (tell_waiting): it hears once its window has
    /// the grown size, as the console first reaches its place (ADR-0071), so its page never lays
    /// out wide in the pane's window (ADR-0070).
    to_tell: Option<String>,
    /// A move the focus view asked for (widget_page) and a thread is about to carry: the latest.
    page_ask: Option<bool>,
    /// When a move a page asked for (widget_page) was last carried: the next ask waits out the
    /// longest move after it (page_ask_taken).
    page_moved: Option<Instant>,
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
    /// When the scene's hub last came forward on top of every window from outside the console
    /// (came_forward, #1453); None for one the console opened, which leaves at once on a loss of
    /// its activation.
    hub_forward: Option<Instant>,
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
    /// When each slot window and kept body, by label, reopened after a crash lately, and the scene
    /// window after its browser process went (#757).
    reopens: HashMap<String, Vec<Instant>>,
    /// The slot windows and kept bodies, by label, that crashed too often (crashed): none wants
    /// them until the scene opens again (open_now) or the shell starts again.
    given_up: HashSet<String>,
    /// The slot windows open now (ADR-0032), by slot. One that did not close when asked stays
    /// here, so no second opens beside it.
    cards: Vec<Option<OpenCard>>,
    /// The bodies kept open beside the console (#700), in the saved order: one widget window
    /// each, owned by the scene window. One that did not close when asked stays here, so no
    /// second window opens with its label.
    kept: Vec<OpenKept>,
    /// The kept bodies the owner unlocked (#949), by portal: free to be dragged, and never moved
    /// by the flow. In the shell's memory only: every body starts locked after a restart.
    unlocked: HashSet<String>,
    /// The unlocked bodies dragged since they were unlocked (widget_drag): only their moves are
    /// saved, so a move the shell made is never taken for the owner's.
    dragged: HashSet<String>,
    /// When each dragged body last moved, while its save waits for it to stop (SAVE_AFTER).
    moves: HashMap<String, Instant>,
    /// The bodies the owner moved since their place was last saved: the only ones a lock or the
    /// debounced save saves (save_moved).
    unsaved: HashSet<String>,
    /// Where each kept body sits, by portal, as the last placement put it (the grid's rule,
    /// place_blocks): None for one with no size yet or no room.
    kept_rects: Vec<(String, Option<LRect>)>,
    /// The scene window (`instance`) whose first layout is placed: a new one jumps into place.
    laid_out: u64,
    /// The last placement's motion, as the page hears it (ADR-0069, decision 8).
    motion: Motion,
    /// The self-test's stand-in for Windows' animation setting; None: Windows' own.
    reduced: Option<bool>,
    /// The self-test's stand-in for what an expanded body's wide layout asks for (set_wide);
    /// None: the body's own (wide_of).
    wide: Option<(f64, f64)>,
    /// The windows the shell is moving now, step by step (step_windows).
    moving: Option<Move>,
    /// Where the shell last put each window it moves (the body in the pane, a card tile's
    /// window, a kept body), by label, with that window's handle: a move starts from there.
    at: HashMap<String, (Hwnd, LRect)>,
    /// The scene window's region as set last, in physical px from its top-left.
    region: Vec<Shape>,
    /// A kept body fitted itself during a move: the scene is placed again once it is over.
    flow_after_move: bool,
}

/// What a placement tells the page about its move (ADR-0069, decision 8): how long it takes
/// (`ms`, 0 for a jump) and which placement it is (`seq`, one more for each that moves
/// something).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
struct Motion {
    ms: u64,
    seq: u64,
}

/// A move the shell is making: its windows' steps from where each was to where the plan puts it,
/// on the gate monitor, started at `start` and over after motion::TOTAL_MS; then the windows in `show`
/// show, and the scene window's region becomes `region`. `prompt` is the prompt's window's end
/// place (#1295), given once when it is due and None after, or when it has nothing to move.
struct Move {
    seq: u64,
    start: Instant,
    monitor: Monitor,
    steps: Vec<Step>,
    show: Vec<String>,
    region: Vec<Shape>,
    prompt: Option<bar::Ride>,
}

/// One window's part of a move: logical px in the scene's space.
#[derive(Clone, Debug, PartialEq)]
struct Step {
    label: String,
    from: LRect,
    to: LRect,
}

/// A window the shell places on this apply: where it goes, and
/// whether to show it (a kept body fitted and wanted; the others show themselves).
struct Target {
    label: String,
    window: WebviewWindow,
    to: LRect,
    show: bool,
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

impl State {
    /// The window `label` (a slot window or a kept body) crashed at `now`: whether it reopens, or
    /// has crashed too often and stays closed until the scene opens again (#757).
    fn crashed(&mut self, label: &str, now: Instant) -> bool {
        let history = self.reopens.entry(label.to_string()).or_default();
        if may_reopen(history, now, REOPENS_MAX, REOPENS_WITHIN) {
            return true;
        }
        self.given_up.insert(label.to_string());
        false
    }

    /// The window `label` is hidden by this placement (a kept body left out of the grid, or let
    /// go): the running move no longer shows it when it ends, though an earlier one put it on
    /// its list, and a kept body is marked not shown.
    fn unshow(&mut self, label: &str) {
        if let Some(mv) = self.moving.as_mut() {
            mv.show.retain(|l| l != label);
        }
        for k in &mut self.kept {
            if kept_label(&k.plugin) == label {
                k.shown = false;
            }
        }
    }

    /// Whether show_now may show the window `label`: any but a kept body the last placement did
    /// not place (its `shown` false), which stays hidden, as over the grown console.
    fn showable(&self, label: &str) -> bool {
        self.kept
            .iter()
            .find(|k| kept_label(&k.plugin) == label)
            .is_none_or(|k| k.shown)
    }

    /// Whether the window `label` has its end size now: no move runs, the move running now does
    /// not step it (it was placed at once), or its last step gave it its target's size (a growing
    /// window takes it when the move first reaches its place, motion::riding).
    fn sized(&self, label: &str) -> bool {
        let Some(step) = self
            .moving
            .as_ref()
            .and_then(|mv| mv.steps.iter().find(|st| st.label == label))
        else {
            return true;
        };
        self.at
            .get(label)
            .is_some_and(|(_, r)| (r.width, r.height) == (step.to.width, step.to.height))
    }

    /// No move runs any more, and none will place the scene again when it ends (retire_move).
    fn retire_move(&mut self) {
        self.moving = None;
        self.flow_after_move = false;
        self.to_tell = None;
    }

    /// Whether the log says now that the open body `label` in the pane is wider than it
    /// (fitted_in_place): once per open, so a page fitting again and again says it once.
    fn claim_wide_note(&mut self, label: &str) -> bool {
        let mine = may_move(self.focus.as_deref(), label) && self.place.in_console();
        if !mine || self.wide_noted {
            return false;
        }
        self.wide_noted = true;
        true
    }
}

/// Whether a window that crashed at `now` may reopen (#757): at most `limit` reopens within
/// `within`, counted in `history`, which keeps only that span. A refused one is not counted.
pub(crate) fn may_reopen(
    history: &mut Vec<Instant>,
    now: Instant,
    limit: usize,
    within: Duration,
) -> bool {
    history.retain(|t| now.saturating_duration_since(*t) < within);
    if history.len() >= limit {
        return false;
    }
    history.push(now);
    true
}

/// Where the one focus window is (#468): in the console's pane (#695), a plain opaque rectangle at
/// `plan.interior`, the pane, whatever the body measures (ADR-0069); or in the grown console
/// (decision 2), the same window at `plan.interior`, the grown pane, while the body is expanded.
/// Before the console is placed (no monitor yet) a body opens on the stage, a plain rectangle at
/// `plan.focus`, or under slot `i` (#472), a plain opaque rectangle at most
/// `plan.slot_bodies[i]`, from its top-left; the stage is also the place of no body (the
/// default). No body moves to the stage for its width, and none to the hub screen, which is the
/// hub's. A window here never has a region.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum FocusPlace {
    #[default]
    Stage,
    Grown,
    Slot(usize),
    Pane,
}

/// The pane's own size, logical px: what a portal with no declared sizes asks for grown, so its
/// console grows nothing (layout.rs, grown_size).
const PANE_SIZE: (f64, f64) = (656.0, 632.0);

impl FocusPlace {
    /// The page's word for it (focus.ts): `wb:focus-place`'s detail and the rects' `focusPlace`.
    pub fn word(self) -> &'static str {
        match self {
            FocusPlace::Stage => "stage",
            FocusPlace::Grown => "grown",
            FocusPlace::Slot(_) => "slot",
            FocusPlace::Pane => "pane",
        }
    }

    /// In the console: the pane, or the grown console's pane.
    pub fn in_console(self) -> bool {
        matches!(self, FocusPlace::Pane | FocusPlace::Grown)
    }

    /// The plan's rect for a body here, in the scene's logical pixels: grown, the grown pane, as
    /// placed while it is grown. A slot the plan no longer has (the rail changed meanwhile) falls
    /// back to the stage's.
    fn rect(self, plan: &ScenePlan) -> LRect {
        match self {
            FocusPlace::Pane | FocusPlace::Grown => plan.interior,
            FocusPlace::Stage => plan.focus,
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

/// What a body's expand control asks for (ADR-0069, decision 2): the pane its wide layout wants,
/// as its manifest declares it (core's `portalSizes`), else the pane's own size, so a portal with
/// no sizes grows nothing.
fn wide_of(settings: &SceneSettings, plugin: &str) -> (f64, f64) {
    settings
        .portal_sizes
        .get(plugin)
        .map_or(PANE_SIZE, |s| s.wide)
}

/// Where widget_page's ask moves a body (to_place): `grow` from the pane to the grown console,
/// else back to the pane; None when it is not in the console or is there already.
fn grown_move(from: FocusPlace, grow: bool) -> Option<FocusPlace> {
    match (from, grow) {
        (FocusPlace::Pane, true) => Some(FocusPlace::Grown),
        (FocusPlace::Grown, false) => Some(FocusPlace::Pane),
        _ => None,
    }
}

/// Where a body opens (#695): in the console's pane, from the rail, the prompt or a tile alike,
/// since there is no room under a tile. Before the console is placed (no monitor yet), the
/// stage, or under the slot it was opened from. It stays there whatever it measures (ADR-0069,
/// decision 1): a body wider than the pane is fitted in place (`fitted_in_place`).
fn home(console: bool, slot: Option<usize>) -> FocusPlace {
    if console {
        FocusPlace::Pane
    } else {
        slot.map_or(FocusPlace::Stage, FocusPlace::Slot)
    }
}

/// Whether a body measured `width` logical pixels wide is wider than a window `pane` wide (the
/// pane window, `pane_window_width`, or the one the page measured in). The page rounds its measure
/// up to a whole pixel (apps/ui/src/shell.ts, fitWindowTo), so a body that fills a pane window of
/// 655.33 measures 656: compared with the pane's width rounded up, half a pixel to spare.
pub fn wider_than_pane(width: f64, pane: f64) -> bool {
    width > (pane - 1e-6).ceil() + 0.5
}

/// Whether a body in the pane is wider than it (windows.rs, fit): its page measured it `width`
/// wide in a window `viewport` wide, both in the page's own pixels from one layout, and it is
/// wider than that window and than the pane window, `pane` logical pixels (`pane_window_width`).
/// The page's two numbers never mix with a scale: a pane window Windows moved to a monitor at
/// another scale (the gate monitor asleep: 983 px at 150% laid out at 100% measures 983, the
/// owner's log of 2026-11-26) fills its window and is not wider. A body measured before its window
/// reached the pane is wider only if it is wider than the pane too. None: the pane alone.
pub fn wider_in_pane(width: f64, viewport: Option<f64>, pane: f64) -> bool {
    wider_than_pane(width, pane) && viewport.is_none_or(|v| wider_than_pane(width, v))
}

/// What a body in the pane measured wider than it gets (ADR-0069, decision 6): it stays where it
/// is, fitted in place (its page scrolls it sideways inside the pane), and the log says so: the
/// line, with the window's label and the sizes only. Nothing moves. None for a body that fits
/// (`wider_in_pane`).
pub fn fitted_in_place(
    label: &str,
    width: f64,
    viewport: Option<f64>,
    pane: f64,
) -> Option<String> {
    wider_in_pane(width, viewport, pane).then(|| {
        let pane = (pane * 100.0).round() / 100.0;
        format!("{label} measured {width} px, wider than the pane ({pane} px): fitted in place")
    })
}

/// The pane window's width in logical pixels as the shell makes it: the pane's rect in whole
/// physical pixels (both edges rounded, `scene_physical`), back in logical ones. At 150% the 655
/// pane is 983 px wide, 655.33 logical.
fn pane_window_width(m: &Monitor, pane: &LRect) -> f64 {
    f64::from(geo::scene_physical(m, pane).width) / m.scale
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

/// Whether the window `label` may grow the console around itself or sink it back (ADR-0069,
/// decision 2): only the open focus view's own window (widget_page).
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
/// Opening, reopening, falling back and core going: one at a time, so two never race for the
/// `scene` label. Taken by the public entry points only, never twice on one thread.
static LIFE: Mutex<()> = Mutex::new(());

fn life() -> MutexGuard<'static, ()> {
    LIFE.lock().unwrap_or_else(|e| e.into_inner())
}

fn state(app: &AppHandle) -> Held<'_, State> {
    held::lock(&app.state::<Scene>().inner().0)
}

pub fn set_settings(app: &AppHandle, settings: SceneSettings) {
    state(app).settings = settings;
}

/// Whether the scene fell back this run.
pub fn fell_back(app: &AppHandle) -> bool {
    state(app).fell_back.is_some()
}

/// The hub's address after a fall back this run, so a hub reopened meanwhile still says why.
pub fn fall_back_address(app: &AppHandle) -> Option<String> {
    state(app).fell_back.map(FallBack::hub_address)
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
    s.hub = false;
    s.collection = false;
    s.console_open = false;
    // No move goes on over windows that are gone, and none is waited for.
    s.moving = None;
    s.flow_after_move = false;
    s.at.clear();
    s.region.clear();
    drop(s);
    // After any reconcile in flight, which would write its list back over this one; the kept
    // bodies stay listed until their windows are gone (reconcile_kept drops them), so a fit
    // landing while core_ready closes them is still a kept body's.
    let _cards = cards_lock();
    state(app).cards.clear();
    drop(_cards);
    let _kept = kept_lock();
}

/// The scene window, the scene's hub, the slot windows, the kept bodies shown and the prompt (the
/// hotkey shows and hides them with the widgets; the focus view is a widget window, so it is
/// among those).
pub fn windows(app: &AppHandle) -> Vec<WebviewWindow> {
    let hub = hub_open(app);
    let mut ws: Vec<WebviewWindow> = app.get_webview_window(SCENE).into_iter().collect();
    if hub {
        ws.extend(app.get_webview_window(HUB));
    }
    ws.extend(card_windows(app));
    ws.extend(kept_windows(app, true));
    ws.extend(app.get_webview_window(bar::BAR));
    ws
}

/// Whether the scene wants the prompt open (#974): while it is on and has not fallen back, unless
/// its window crashed too often, until the scene opens again (#757).
fn prompt_wanted(s: &State) -> bool {
    s.on && s.fell_back.is_none() && !s.given_up.contains(bar::BAR)
}

/// prompt_wanted, for the prompt's keys: without it there is no console (#1043).
pub fn wants_prompt(app: &AppHandle) -> bool {
    prompt_wanted(&state(app))
}

/// The gate monitor and the console's parts as placed last (#974, #1004), for bar.rs to place
/// its window: the prompt's row, and the strip, the rail and the pane its result must leave
/// alone. None before the scene is placed.
pub fn prompt_place(app: &AppHandle) -> Option<(Monitor, console_geo::ConsoleParts)> {
    let s = state(app);
    let (m, _) = s.placed.as_ref()?;
    Some((m.clone(), s.console.clone()?))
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

/// Where the open focus view is, in physical pixels, when `label` is its window: the pane (grown
/// or not), the stage or under a slot.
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
    let (m, plan) = s.placed.as_ref()?;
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
    let (m, plan) = s.placed.as_ref()?;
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

/// The pane window's width in logical pixels (`pane_window_width`), when `label` is the open focus
/// view's window and it is in the console's pane (#695), grown or not (the grown pane's, then). A
/// body measured wider stays, fitted in place (windows.rs, fit): the window keeps the pane's rect.
pub fn pane_room(app: &AppHandle, label: &str) -> Option<f64> {
    let s = state(app);
    if !may_move(s.focus.as_deref(), label) || !s.place.in_console() {
        return None;
    }
    s.placed
        .as_ref()
        .map(|(m, plan)| pane_window_width(m, &plan.interior))
}

/// Claims the log's line for `label`'s body in the pane, measured wider than it (fitted_in_place):
/// true once per open.
pub fn claim_wide_note(app: &AppHandle, label: &str) -> bool {
    state(app).claim_wide_note(label)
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

fn gate_monitor(settings: &SceneSettings, monitors: &[Monitor]) -> Option<Monitor> {
    Some(monitors[layout::monitor_or_primary(settings.gate_monitor.as_deref(), monitors)?].clone())
}

/// What one placement holds: the monitor, the plan, the console's parts and each kept body's
/// rect in the bodies' order.
type Placed = (Monitor, ScenePlan, ConsoleParts, Vec<Option<LRect>>);

/// The scene for these settings on these monitors: the console (#695, the only desktop,
/// ADR-0039), open or closed as `console_open` says, grown to the pane `grown` asks for while a
/// body is expanded (ADR-0069, decision 2), with the tiles (`tiles`, each slot's span) and the
/// kept bodies (`bodies`) in the one grid around it (decision 4), on the gate monitor, else the
/// primary.
fn place_for(
    settings: &SceneSettings,
    monitors: &[Monitor],
    console_open: bool,
    grown: Option<(f64, f64)>,
    tiles: &[usize],
    bodies: &[KeptBody],
) -> Option<Placed> {
    let m = gate_monitor(settings, monitors)?;
    let c = console_geo::place_console(&ConsoleInput {
        work: geo::scene_work(&m),
        tiles,
        bodies,
        open: console_open,
        grown,
    });
    Some((m, c.plan, c.console, c.kept))
}

/// Each slot's tile span in the grid (ADR-0069, decision 4): its portal's declared `sizes.tile`,
/// 1 for an empty slot or a portal core answered no sizes for; the settings' slots, MAX_TILES at
/// most.
fn tile_spans(settings: &SceneSettings, portals: &[Option<String>]) -> Vec<usize> {
    (0..settings.slots.min(MAX_TILES))
        .map(|i| {
            portals
                .get(i)
                .and_then(Option::as_deref)
                .and_then(|p| settings.portal_sizes.get(p))
                .map_or(1, |s| usize::from(s.tile))
        })
        .collect()
}

/// Each of `items` as the grid takes it (place_blocks, ADR-0069 decision 4): one the owner
/// placed (ADR-0046), at its saved place at its page's own size; one unlocked to move, where it
/// is now (`free_at`) at that size, so nothing packs over it and the flow never moves it; every
/// other one flowing, as wide as its portal declares (its compact width, or its own larger kept
/// size: the whole columns that hold it, two at least) and as tall as its page fitted (whole rows
/// in the grid). One its page has not fitted yet has no size and takes no room.
fn kept_bodies(
    settings: &SceneSettings,
    items: &[OpenKept],
    unlocked: &HashSet<String>,
    free_at: &HashMap<String, (f64, f64)>,
) -> Vec<KeptBody> {
    items
        .iter()
        .map(|k| {
            let max = settings.sizes.get(&k.plugin).copied();
            let fitted = k.size.unwrap_or((0.0, 0.0));
            let free = unlocked.contains(&k.plugin);
            let place = if free {
                free_at.get(&k.plugin).copied()
            } else {
                settings.places.get(&k.plugin).copied()
            };
            let size = if place.is_some() {
                fitted
            } else {
                let declared = settings
                    .portal_sizes
                    .get(&k.plugin)
                    .map_or(0.0, |s| s.compact)
                    .max(max.map_or(0.0, |m| m.0));
                let width = if fitted.1 > 0.0 {
                    declared.max(1.0)
                } else {
                    0.0
                };
                (width, fitted.1)
            };
            (KeptSize { size, max }, place, free || place.is_some())
        })
        .collect()
}

fn rect(r: &LRect) -> Value {
    json!({ "x": r.x, "y": r.y, "width": r.width, "height": r.height })
}

/// What scene_rects answers and RECTS_EVENT carries: logical pixels from the scene window's
/// top-left (its monitor's work area), the page's own CSS pixels, with `style: "console"`, the
/// console's own parts and the placement's motion (`motion_rects`).
fn rects(s: &State) -> Value {
    let Some((_, p)) = &s.placed else {
        return Value::Null;
    };
    let mut v = plan_rects(s, p);
    if let (Some(c), Some(o)) = (&s.console, v.as_object_mut()) {
        o.insert("style".into(), json!("console"));
        o.insert("console".into(), console_rects(c));
        o.insert("motion".into(), motion_rects(s.motion));
    }
    v
}

/// The placement's motion (ADR-0069, decisions 5 and 8): `ms` the move's length (0: a jump),
/// and `seq`, one more for each placement that moves something. The page starts one move
/// per `seq`, with the same spring (motion.rs), and the shell steps its own windows alongside.
fn motion_rects(m: Motion) -> Value {
    json!({
        "ms": m.ms,
        "seq": m.seq,
    })
}

/// The console's own rects (#695): `panel` and `tiles` where they are now; `strip`, `body`,
/// `rail` and `pane` the open state's, so the page lays out before it opens, and the grown
/// console's while it is grown (ADR-0069, decision 2); `prompt` the prompt's row (#974), its own
/// window, as wide as the panel: the same open or closed, the grown width while grown (#1295);
/// `open` and `grown` which.
fn console_rects(c: &ConsoleParts) -> Value {
    json!({
        "panel": rect(&c.panel),
        "strip": rect(&c.strip),
        "body": rect(&c.body),
        "rail": rect(&c.rail),
        "pane": rect(&c.pane),
        "tiles": c.tiles.iter().map(rect).collect::<Vec<_>>(),
        "prompt": rect(&c.prompt),
        "open": c.open,
        "grown": c.grown,
    })
}

/// The plan's keys, which every answer has (the page's `RectsAnswer`).
fn plan_rects(s: &State, p: &ScenePlan) -> Value {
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
        "focusPlace": s.focus.as_ref().map(|_| s.place.word()),
        // Which slot the open body is under (#472), so that slot's control shows it open.
        "focusSlot": match (&s.focus, s.place) {
            (Some(_), FocusPlace::Slot(i)) => Some(i),
            _ => None,
        },
        // The open body is under the slot it was opened from: the page's hover mode never closes
        // it (#472).
        "focusFromSlot": s.focus.is_some() && matches!(s.place, FocusPlace::Slot(_)),
        "hubOpen": s.hub,
        "collection": rect(&p.collection),
        "collectionOpen": s.collection,
        "screen": rect(&p.screen),
    })
}

/// The motion of a placement (ADR-0069, decisions 5 and 8): `seq` one more when what the page
/// draws moved, or on a scene window's first layout; `ms` MOVE_MS when it moved, else 0 (a
/// jump): on the first layout, on another monitor, and under reduced motion. Answers it and
/// whether every window jumps into place.
fn next_motion(was: Motion, moved: bool, first: bool, reduced: bool) -> (Motion, bool) {
    let jump = first || reduced;
    let seq = if moved || first { was.seq + 1 } else { was.seq };
    let ms = if moved && !jump { motion::MOVE_MS } else { 0 };
    (Motion { ms, seq }, jump)
}

/// Places the scene's windows from the settings and the monitors there are now: the scene window
/// over the work area with its region, the console (grown around an expanded body), its tiles
/// and the kept bodies in the one grid (ADR-0069), the focus view in the pane (on the stage or
/// under a slot before the console was placed), the card tiles' windows on their tiles, the
/// scene's hub on the hub screen, and tells the page with the placement's motion. The windows
/// the shell owns move along the spring when what the page draws moved (move_windows). Not on
/// the main thread. One at a time, from the state as it is then: an apply that read the state
/// before a move (#468) never lands after the move's own apply with the old place.
pub fn apply(app: &AppHandle) {
    let _one = APPLY.lock().unwrap_or_else(|e| e.into_inner());
    apply_now(app);
}

fn apply_now(app: &AppHandle) {
    let (settings, hub, focus, place, console_open, spans, items, unlocked, wide) = {
        let s = state(app);
        let mut settings = s.settings.clone();
        if let Some(gate) = &s.gate {
            settings.gate_monitor = gate.clone();
        }
        let portals = s
            .slot_portals
            .clone()
            .unwrap_or_else(|| settings.slot_portals.clone());
        let spans = tile_spans(&settings, &portals);
        // Only the bodies the list still wants take room: one let go is gone from the grid
        // before its window closes (reconcile_kept, below).
        let want = wanted_kept(&s);
        let items: Vec<OpenKept> = s
            .kept
            .iter()
            .filter(|k| want.contains(&k.plugin))
            .cloned()
            .collect();
        (
            settings,
            s.hub,
            s.focus.clone(),
            s.place,
            s.console_open,
            spans,
            items,
            s.unlocked.clone(),
            s.wide,
        )
    };
    let grown = focus
        .as_deref()
        .filter(|_| place == FocusPlace::Grown)
        .map(|p| wide.unwrap_or_else(|| wide_of(&settings, p)));
    let monitors = monitors(app);
    // Where each unlocked body is now, from its window on the gate monitor.
    let free_at: HashMap<String, (f64, f64)> = gate_monitor(&settings, &monitors)
        .map(|m| {
            items
                .iter()
                .filter(|k| unlocked.contains(&k.plugin))
                .filter_map(|k| {
                    let w = app.get_webview_window(&kept_label(&k.plugin))?;
                    let (p, z) = (w.outer_position().ok()?, w.outer_size().ok()?);
                    let at = console_geo::window_place(&m, (p.x, p.y), (z.width, z.height));
                    Some((k.plugin.clone(), at))
                })
                .collect()
        })
        .unwrap_or_default();
    let bodies = kept_bodies(&settings, &items, &unlocked, &free_at);
    let Some((m, plan, console, kept)) =
        place_for(&settings, &monitors, console_open, grown, &spans, &bodies)
    else {
        warn!("no monitor to place the scene on");
        return;
    };
    let shapes = console_geo::console_region(&m, &console);
    let (motion, jump) = {
        let mut s = state(app);
        let first = s.laid_out != s.instance
            || s.placed.as_ref().is_none_or(|(was, _)| *was != m)
            || s.console.is_none();
        let moved = s.console.as_ref() != Some(&console);
        let reduced = s.reduced.unwrap_or_else(motion::reduced_by_windows);
        let (motion, jump) = next_motion(s.motion, moved, first, reduced);
        s.motion = motion;
        s.laid_out = s.instance;
        s.placed = Some((m.clone(), plan.clone()));
        s.console = Some(console.clone());
        s.kept_rects = items
            .iter()
            .map(|k| k.plugin.clone())
            .zip(kept.iter().copied())
            .collect();
        (motion, jump)
    };
    let Some(w) = app.get_webview_window(SCENE) else {
        return;
    };
    if windows::core(app).is_none() {
        retire_move(app);
        fallback_form(app, &w, &m, &plan);
        state(app).region.clear();
        return;
    }
    let _ = w.set_position(PhysicalPosition::new(m.work.x, m.work.y));
    let _ = w.set_size(PhysicalSize::new(
        m.work.width.max(1) as u32,
        m.work.height.max(1) as u32,
    ));
    let detail = rects(&state(app));
    let _ = w.eval(format!(
        "dispatchEvent(new CustomEvent('{RECTS_EVENT}', {{ detail: {detail} }}))"
    ));
    // The windows the shell moves: the body in the pane, each card tile's window and each kept
    // body.
    let mut targets = Vec::new();
    let f = focus.and_then(|p| app.get_webview_window(&format!("{WIDGET_PREFIX}{p}")));
    if let Some(f) = f.as_ref().filter(|_| place.in_console()) {
        // In the console's pane (#695), grown or not (the same window, ADR-0069): the pane's rect
        // whole, rectangular, no region, opaque, never a see-through window before its page
        // paints.
        let _ = AsRef::<tauri::Webview>::as_ref(f).set_background_color(Some(CONSOLE_SURFACE));
        targets.push(Target {
            label: f.label().to_string(),
            window: f.clone(),
            to: plan.interior,
            show: false,
        });
    } else if let Some(f) = f {
        place_outside_console(&f, place, &m, &plan);
    }
    if let Some(w) = app.get_webview_window(HUB).filter(|_| hub) {
        place_hub(app, &w, &m, &plan);
    }
    // The card tiles' windows open and close here, and sit on their tiles.
    reconcile_cards(app, &m, &plan);
    let cards = state(app).cards.clone();
    for (i, (card, tile)) in cards.iter().zip(&plan.slots).enumerate() {
        let label = card_label(i);
        if let (Some(_), Some(w)) = (card, app.get_webview_window(&label)) {
            targets.push(Target {
                label,
                window: w,
                to: *tile,
                show: false,
            });
        }
    }
    // The kept bodies: a flowing one is its block (whole columns its page fills, as tall as the
    // grid's rows hold its fitted height), a placed one at its place and its own size; one left
    // out hides at once; an unlocked one is only sized, never moved (the owner may be dragging
    // it).
    let show = on(app) && !windows::hidden(app);
    let mut placed_kept = Vec::new();
    for (k, r) in items.iter().zip(&kept) {
        let Some(w) = app.get_webview_window(&kept_label(&k.plugin)) else {
            continue;
        };
        let Some(r) = r else {
            state(app).unshow(w.label());
            win::subclass::hide_now(hwnd(&w));
            continue;
        };
        placed_kept.push(k.plugin.clone());
        let fitted = windows::is_fitted(app, w.label());
        if unlocked.contains(&k.plugin) {
            let p = geo::scene_physical(&m, r);
            let _ = w.set_size(PhysicalSize::new(
                p.width.max(1) as u32,
                p.height.max(1) as u32,
            ));
            if show && fitted {
                win::subclass::show_no_activate(hwnd(&w));
            }
            continue;
        }
        targets.push(Target {
            label: w.label().to_string(),
            window: w,
            to: *r,
            show: show && fitted,
        });
    }
    // Every kept window not wanted now (let go, or the scene off) hides.
    let wanted: Vec<String> = items.iter().map(|k| k.plugin.clone()).collect();
    // Read first: a guard in a for loop's head lives through the loop, and unshow locks again.
    let open_kept = state(app).kept.clone();
    for k in open_kept {
        if !wanted.contains(&k.plugin)
            && let Some(w) = app.get_webview_window(&kept_label(&k.plugin))
        {
            state(app).unshow(w.label());
            win::subclass::hide_now(hwnd(&w));
        }
    }
    for k in &mut state(app).kept {
        k.shown = placed_kept.contains(&k.plugin);
    }
    move_windows(app, &m, &w, motion, jump, targets, shapes);
    // A body that grew with no move (a jump, under reduced motion) hears it now.
    tell_waiting(app);
    // Kept windows open and close after the placement: a new one has no size yet, and is placed
    // once its page has fitted it (flow_kept).
    reconcile_kept(app);
    // The prompt (#974): opened with the scene's windows, at the console's foot on its monitor.
    // Read first: the state's lock is never held across the window calls.
    let wanted = prompt_wanted(&state(app));
    bar::reconcile(app, wanted);
}

/// A body on the stage or under a slot, before the console is placed: moved first, then capped
/// in the new monitor's pixels (a move across a scale change resizes the window by itself).
/// Under a slot, the capped width places it from the slot's left edge (#585): the first move
/// already uses the width it has, so on the same monitor the second one moves nothing.
fn place_outside_console(f: &WebviewWindow, place: FocusPlace, m: &Monitor, plan: &ScenePlan) {
    if matches!(place, FocusPlace::Slot(_)) {
        // Under a slot (#472): a rectangle with no region over the desktop takes every click on
        // it, so it is opaque, never a see-through window before its page paints.
        let _ = AsRef::<tauri::Webview>::as_ref(f).set_background_color(Some(CONSOLE_SURFACE));
    }
    let r = geo::scene_physical(m, &place.rect(plan));
    let work = geo::scene_work(m);
    let width = f.outer_size().map_or(0, |s| (s.width as i32).min(r.width));
    let first = geo::scene_physical(m, &place.rect_for(plan, &work, f64::from(width) / m.scale));
    let _ = f.set_position(PhysicalPosition::new(first.x, first.y));
    if let Ok(size) = f.outer_size() {
        let (w, h) = (
            (size.width as i32).min(r.width),
            (size.height as i32).min(r.height),
        );
        let _ = f.set_size(PhysicalSize::new(w.max(1) as u32, h.max(1) as u32));
        if matches!(place, FocusPlace::Slot(_)) {
            let at = geo::scene_physical(m, &place.rect_for(plan, &work, f64::from(w) / m.scale));
            if (at.x, at.y) != (first.x, first.y) {
                let _ = f.set_position(PhysicalPosition::new(at.x, at.y));
            }
        }
    }
}

/// While core is down the scene window is the fallback page in the console panel's rect
/// (ADR-0030, decision 7): no region, so the whole page shows and takes clicks.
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

// --- The windows the shell owns, moved in step with the page (ADR-0069, decision 8).

/// One frame of a 60 Hz screen: the stepper's wait when Windows cannot say when a frame is.
const FRAME: Duration = Duration::from_millis(16);
/// The least the stepper waits between frames, so a wait that ends at once never spins it.
const MIN_FRAME: Duration = Duration::from_millis(4);
/// A frame of the stepper and a placement's own window calls, one at a time, so a frame computed
/// before a jump never lands after it. Never taken on the main thread.
static STEP: Mutex<()> = Mutex::new(());

fn step_lock() -> MutexGuard<'static, ()> {
    STEP.lock().unwrap_or_else(|e| e.into_inner())
}

/// The box round every shape of `a` and `b`, `pad` px larger each way and inside a window `w` by
/// `h` px: the scene window's region while a move runs, so the page's panel and tiles are never
/// cut off on their way (ADR-0069, decision 8). Nothing when there are no shapes.
fn moving_region(a: &[Shape], b: &[Shape], pad: i32, w: i32, h: i32) -> Vec<Shape> {
    let rects: Vec<Rect> = a
        .iter()
        .chain(b)
        .map(|Shape::Rect(r)| *r)
        .filter(|r| r.width > 0 && r.height > 0)
        .collect();
    let (Some(x0), Some(y0), Some(x1), Some(y1)) = (
        rects.iter().map(|r| r.x).min(),
        rects.iter().map(|r| r.y).min(),
        rects.iter().map(|r| r.x + r.width).max(),
        rects.iter().map(|r| r.y + r.height).max(),
    ) else {
        return Vec::new();
    };
    let (x0, y0) = ((x0 - pad).clamp(0, w), (y0 - pad).clamp(0, h));
    let (x1, y1) = ((x1 + pad).clamp(x0, w), (y1 + pad).clamp(y0, h));
    vec![Shape::Rect(Rect {
        x: x0,
        y: y0,
        width: x1 - x0,
        height: y1 - y0,
    })]
}

/// What move_windows does with this apply's windows, from where the shell last put each
/// (`from`, None for a window new to it) and the move running now (`running`, with its steps):
/// - a new move (`moves`): each window that changes place steps there along the spring; a new
///   one is placed at once and shown when the move ends;
/// - a jump (`jump`), or no move running: every one at once;
/// - else (a move runs, and this apply moves nothing the page draws): one already stepping goes
///   on to its new target, the others are placed at once and shown when the move ends.
///
/// Answers the steps (all of them, for a move), the windows to place at once and the windows to
/// show now, by index. Pure.
fn plan_moves(
    targets: &[(String, LRect, bool)],
    from: &[Option<LRect>],
    moves: bool,
    jump: bool,
    running: Option<&[Step]>,
) -> (Vec<Step>, Vec<usize>, Vec<usize>, Vec<usize>) {
    let (mut steps, mut at_once, mut now, mut later) =
        (Vec::new(), Vec::new(), Vec::new(), Vec::new());
    for (i, ((label, to, show), f)) in targets.iter().zip(from).enumerate() {
        let step = |from: LRect| Step {
            label: label.clone(),
            from,
            to: *to,
        };
        if moves && !jump {
            match f {
                Some(f) if f != to => {
                    steps.push(step(*f));
                    if *show {
                        later.push(i);
                    }
                }
                Some(_) if *show => now.push(i),
                Some(_) => {}
                None => {
                    at_once.push(i);
                    if *show {
                        later.push(i);
                    }
                }
            }
        } else if let Some(running) = running.filter(|_| !jump) {
            match running.iter().find(|s| s.label == *label) {
                Some(s) => steps.push(Step {
                    to: *to,
                    ..s.clone()
                }),
                None => at_once.push(i),
            }
            if *show {
                later.push(i);
            }
        } else {
            at_once.push(i);
            if *show {
                now.push(i);
            }
        }
    }
    (steps, at_once, now, later)
}

/// Places this apply's windows (`targets`) and sets the scene window's region (plan_moves says
/// which way): a new move starts a stepper thread for it, and the region is the box round the
/// old and the new shapes until the move ends (the exact `shapes` then); a jump retires any move
/// and sets `shapes` at once. Windows a retired move was to show show now, or with the new move.
/// A new move takes the prompt's window with it to its place on the console placed now
/// (bar::ride, #1295); otherwise bar.rs places it itself.
fn move_windows(
    app: &AppHandle,
    m: &Monitor,
    scene: &WebviewWindow,
    motion: Motion,
    jump: bool,
    targets: Vec<Target>,
    shapes: Vec<Shape>,
) {
    let _step = step_lock();
    // Read first: the state's lock is never held across the prompt window's calls.
    let console = state(app).console.clone();
    let ride = console
        .filter(|_| motion.ms > 0 && !jump)
        .and_then(|c| bar::ride(app, m, &c));
    let handles: Vec<Hwnd> = targets.iter().map(|t| hwnd(&t.window)).collect();
    let keys: Vec<(String, LRect, bool)> = targets
        .iter()
        .map(|t| (t.label.clone(), t.to, t.show))
        .collect();
    let (at_once, now, region, start, carried) = {
        let mut s = state(app);
        let from: Vec<Option<LRect>> = keys
            .iter()
            .zip(&handles)
            .map(|((label, ..), h)| s.at.get(label).filter(|(was, _)| was == h).map(|(_, r)| *r))
            .collect();
        let moves = motion.ms > 0;
        let running = s.moving.as_ref().map(|mv| mv.steps.clone());
        let (steps, at_once, now, later) =
            plan_moves(&keys, &from, moves, jump, running.as_deref());
        let carried = s
            .moving
            .as_ref()
            .map(|mv| mv.show.clone())
            .unwrap_or_default();
        let later: Vec<String> = later.iter().map(|&i| keys[i].0.clone()).collect();
        let (region, start, carried) = if moves && !jump {
            let pad = (motion::OVERSHOOT_PX * m.scale).ceil() as i32;
            let region = moving_region(&s.region, &shapes, pad, m.work.width, m.work.height);
            s.moving = Some(Move {
                seq: motion.seq,
                start: Instant::now(),
                monitor: m.clone(),
                steps,
                show: carried.into_iter().chain(later).collect(),
                region: shapes,
                prompt: ride,
            });
            (Some(region), true, Vec::new())
        } else if let Some(mv) = s.moving.as_mut().filter(|_| !jump) {
            // A move runs on: its end takes this apply's region and windows.
            mv.steps = steps;
            mv.region = shapes;
            mv.show.extend(later);
            (None, false, Vec::new())
        } else {
            // A jump, or nothing moving: a retired move's windows show now, and this apply has
            // the latest sizes, so nothing waits for its end.
            s.moving = None;
            s.flow_after_move = false;
            (Some(shapes), false, carried)
        };
        for &i in &at_once {
            s.at.insert(keys[i].0.clone(), (handles[i], keys[i].1));
        }
        if let Some(r) = &region {
            s.region = r.clone();
        }
        (at_once, now, region, start, carried)
    };
    if let Some(shapes) = region {
        let h = hwnd(scene);
        if on_main(app, move || region::set(h, &shapes)) != Some(true) {
            warn!("scene: could not set its window region");
        }
    }
    for &i in &at_once {
        place_at(
            app,
            &targets[i].window,
            geo::scene_physical(m, &targets[i].to),
        );
    }
    for &i in &now {
        win::subclass::show_no_activate(hwnd(&targets[i].window));
    }
    for label in carried {
        show_now(app, &label);
    }
    if start {
        let (a, seq) = (app.clone(), motion.seq);
        thread::spawn(move || step_windows(&a, seq));
    }
}

/// The stepper of the move `seq` (ADR-0069, decision 8): on each of the desktop's frames
/// (next_frame) every window of it goes to where the spring has it, at one of its two sizes
/// (motion::riding: a growing one takes its end size as the move first reaches its place; a
/// rising one starts a frame late, motion::start_lag), until the move's time is up; then each is
/// at its target exactly, and the move ends (end_move). A body waiting to hear it grew hears it
/// once the frame that gave it the grown size has landed (tell_waiting). The prompt's window
/// takes its end place once, on the first frame its ride is due (bar::Ride::due, behind the page
/// as the console it lines up with, #1295). A newer move or a jump retires it. A frame lands
/// whole before the next is worked out: every window of it placed in one call, on the main
/// thread at once, waited for (land_frame). Not on the main thread.
fn step_windows(app: &AppHandle, seq: u64) {
    loop {
        let started = Instant::now();
        let done = {
            let _step = step_lock();
            let frame = {
                let mut s = state(app);
                let Some(mv) = s.moving.as_mut().filter(|mv| mv.seq == seq) else {
                    return;
                };
                let t = u64::try_from(mv.start.elapsed().as_millis()).unwrap_or(u64::MAX);
                let done = t >= motion::TOTAL_MS;
                let at: Vec<(String, LRect)> = mv
                    .steps
                    .iter()
                    .map(|st| {
                        let x = if done {
                            1.0
                        } else {
                            let lag = motion::start_lag(&st.from, &st.to);
                            motion::progress(t.saturating_sub(lag))
                        };
                        (st.label.clone(), motion::riding(&st.from, &st.to, x))
                    })
                    .collect();
                let row_x = if done {
                    1.0
                } else {
                    motion::progress(t.saturating_sub(motion::RISE_LAG_MS))
                };
                let ride = mv.prompt.take_if(|r| r.due(row_x));
                (at, mv.monitor.clone(), done, ride)
            };
            let (at, m, done, ride) = frame;
            let bounds: Vec<(Hwnd, Rect)> = at
                .iter()
                .filter_map(|(label, r)| {
                    let w = app.get_webview_window(label)?;
                    Some((hwnd(&w), geo::scene_physical(&m, r)))
                })
                .collect();
            land_frame(app, bounds);
            if let Some(ride) = ride {
                bar::land(app, &ride);
            }
            let mut s = state(app);
            for (label, r) in &at {
                if let Some(e) = s.at.get_mut(label) {
                    e.1 = *r;
                }
            }
            done
        };
        if done {
            end_move(app, seq);
            return;
        }
        tell_waiting(app);
        next_frame(started);
    }
}

/// Waits for the desktop's next composed frame, so the stepper's windows move once for each
/// frame the page draws, not on a clock of their own; a frame's time when Windows cannot say.
/// A frame that took longer than one leaves no wait: the next starts from the time it is then.
fn next_frame(started: Instant) {
    // SAFETY: DwmFlush takes nothing and only waits for the next composition.
    let flushed = unsafe { DwmFlush() } >= 0;
    let least = if flushed { MIN_FRAME } else { FRAME };
    thread::sleep(least.saturating_sub(started.elapsed()));
}

/// One frame of a move: each window moved and sized in one SetWindowPos, all of them in one run
/// on the main thread, which this waits for. Tauri's setters sent from the stepper's thread are
/// queued for the main thread and not waited for, so while the body's window was resized every
/// frame they fell behind and the windows trailed the page by 150 to 300 ms (the joint run of
/// 2026-11-26); a position before its size also let the window's foot jump each frame.
fn land_frame(app: &AppHandle, bounds: Vec<(Hwnd, Rect)>) {
    if bounds.is_empty() {
        return;
    }
    if on_main(app, move || {
        for (h, r) in bounds {
            set_bounds(h, r);
        }
    })
    .is_none()
    {
        warn!("scene: the main thread did not take a step of the move");
    }
}

/// Moves and sizes the window `h` to `r` (physical px) in one call: not activated, its place in
/// the z-order kept. Main thread only.
pub(crate) fn set_bounds(h: Hwnd, r: Rect) {
    use windows_sys::Win32::Foundation::HWND;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        SWP_NOACTIVATE, SWP_NOOWNERZORDER, SWP_NOZORDER, SetWindowPos,
    };
    // SAFETY: SetWindowPos with a window handle and plain numbers; a window that has gone fails
    // the call, which changes nothing.
    unsafe {
        SetWindowPos(
            h as HWND,
            std::ptr::null_mut(),
            r.x,
            r.y,
            r.width.max(1),
            r.height.max(1),
            SWP_NOZORDER | SWP_NOACTIVATE | SWP_NOOWNERZORDER,
        );
    }
}

/// Ends the move running now, if any, with nothing more done (core gone, the scene falling back):
/// its stepper stops at its next frame, and its end sets no region, shows no window and places
/// nothing again, so the old console's region never lands on the fallback page. After the frame
/// in hand, under the step lock.
fn retire_move(app: &AppHandle) {
    let _step = step_lock();
    State::retire_move(&mut state(app));
}

/// The move `seq` is over: the scene window's region is the exact shapes, the windows it was to
/// show show, the prompt is placed once for the console as it is now (bar::after_move, #1295),
/// and a kept body that fitted itself meanwhile has the scene placed again. Nothing when that
/// move was retired or another took its place.
fn end_move(app: &AppHandle, seq: u64) {
    let (region, show, again) = {
        let _step = step_lock();
        let mut s = state(app);
        let Some(mv) = s.moving.take_if(|mv| mv.seq == seq) else {
            return;
        };
        s.region = mv.region.clone();
        (mv.region, mv.show, std::mem::take(&mut s.flow_after_move))
    };
    if let Some(w) = app.get_webview_window(SCENE) {
        let h = hwnd(&w);
        if on_main(app, move || region::set(h, &region)) != Some(true) {
            warn!("scene: could not set its window region");
        }
    }
    tell_waiting(app);
    for label in show {
        show_now(app, &label);
    }
    bar::after_move(app);
    if again {
        apply(app);
    }
}

/// Shows the window `label` now, unless the scene is hidden or off, or it is a kept body the last
/// placement left out (State::showable): the open focus view as its first fit would have
/// (windows::show_placed, which may give it the keyboard), any other without taking the focus.
fn show_now(app: &AppHandle, label: &str) {
    let Some(w) = app.get_webview_window(label) else {
        return;
    };
    if windows::hidden(app) || !on(app) || !state(app).showable(label) {
        return;
    }
    if focus_label(app).as_deref() == Some(label) {
        windows::show_placed(app, &w);
    } else {
        win::subclass::show_no_activate(hwnd(&w));
    }
}

/// While a move runs, the window `label` shows when it ends, not now (a body that fitted itself,
/// a card that loaded): answers whether it waits. Never while no move runs.
pub fn show_after_move(app: &AppHandle, label: &str) -> bool {
    let mut s = state(app);
    let Some(mv) = s.moving.as_mut() else {
        return false;
    };
    if !mv.show.iter().any(|l| l == label) {
        mv.show.push(label.to_string());
    }
    true
}

/// Whether the shell is moving its windows now (the self-test waits for a move to settle).
pub fn moving(app: &AppHandle) -> bool {
    state(app).moving.is_some()
}

/// The self-test's stand-in for Windows' animation setting (None: Windows' own): with it on,
/// every placement jumps.
pub fn set_reduced_motion(app: &AppHandle, reduced: Option<bool>) {
    state(app).reduced = reduced;
}

/// The self-test's stand-in for what an expanded body's wide layout asks for (None: the body's
/// own): its grow stage widens the console (#1295), which its synthetic portal's own wide layout
/// does not.
pub fn set_wide(app: &AppHandle, wide: Option<(f64, f64)>) {
    state(app).wide = wide;
}

/// The last placement's motion, as the page hears it (the self-test).
pub fn last_motion(app: &AppHandle) -> Value {
    motion_rects(state(app).motion)
}

/// The grid's rule run again on the state as it is now (the self-test): the tiles shown and each
/// kept body's rect place_blocks gives for the console placed last, from the same settings and
/// sizes, with no body unlocked. None before the scene is placed.
pub fn grid_rule(app: &AppHandle) -> Option<(Vec<LRect>, Vec<Option<LRect>>)> {
    let s = state(app);
    let (m, _) = s.placed.as_ref()?;
    let console = s.console.as_ref()?;
    let portals = s
        .slot_portals
        .clone()
        .unwrap_or_else(|| s.settings.slot_portals.clone());
    let spans = tile_spans(&s.settings, &portals);
    let want = wanted_kept(&s);
    let items: Vec<OpenKept> = s
        .kept
        .iter()
        .filter(|k| want.contains(&k.plugin))
        .cloned()
        .collect();
    let bodies = kept_bodies(&s.settings, &items, &s.unlocked, &HashMap::new());
    let work = geo::scene_work(m);
    Some(console_geo::place_blocks(&work, console, &spans, &bodies))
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
        // A card or kept body that crashed too often comes back with the scene (#757).
        s.given_up.clear();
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
        .build();
    let w = match w {
        Ok(w) => w,
        Err(e) => {
            // No window holds the scene token: it goes now, not with core (#479).
            if let Err(r) = core.revoke(&minted.id) {
                warn!("scene: could not revoke the unused scene token: {r}");
            }
            return Err(e.to_string());
        }
    };
    windows::revoke_on_close(&w, core, minted.id);
    let h = hwnd(&w);
    if on_main(app, move || win::subclass::pin_to_desktop(h)) != Some(true) {
        warn!("scene: could not pin it to the desktop");
    }
    windows::reload_on_crash(&w);
    // Alt+F4 never closes it behind the shell's back.
    guard_close(&w);
    apply(app);
    if !windows::hidden(app) {
        win::subclass::show_no_activate(h);
    }
    if let Some((m, _)) = &state(app).placed {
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
            fall_back(
                &app,
                FallBack::Ready,
                "the scene page did not say it was ready, twice",
            );
        } else {
            warn!("the scene page did not say it was ready; opening it again");
            reopen(&app);
        }
    });
}

/// Closes every scene window: the focus view, the scene's hub, then the scene window. A window
/// that does not close is dropped all the same, with its token revoked (#758), and the log says
/// whether each revoke succeeded (#855); the slot windows and kept bodies revoke theirs as they
/// always have (stuck, stuck_kept).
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
    // Their tokens as they are now, and the scene window's: a window opened after with one of
    // these labels keeps its own.
    let mut labels: Vec<String> = ws.iter().map(|w| w.label().to_string()).collect();
    labels.push(SCENE.to_string());
    let ids = windows::token_ids(app, &labels);
    // The slot windows, the kept bodies and the prompt first: they are owned by the scene window,
    // which takes them with it. The prompt's token goes with its window (#974).
    close_cards(app);
    close_kept(app);
    bar::close(app);
    ws.extend(app.get_webview_window(SCENE));
    windows::close_and_wait(app, ws);
    // Each that did not close, with whether its revoke succeeded (#855).
    let stuck = windows::revoke_early(app, &ids);
    if !stuck.is_empty() {
        error!(
            "scene: did not close, dropped ({})",
            windows::revoked_words(&stuck)
        );
    }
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
            FallBack::Window,
            &format!("it could not be opened again: {e}"),
        );
    }
}

/// The focus view's window after its browser process went (windows.rs, reopen): it closes, and
/// the owner opens it again from its row; the scene window reopens itself meanwhile.
pub fn close_focus_view(app: &AppHandle) {
    let _one = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
    if let Err(e) = close_focus(app) {
        warn!("scene: {e}");
    }
    apply(app);
}

/// What a close the shell did not ask for does to one of the scene's windows: Alt+F4 while it has
/// the keyboard (a click gives the scene window the foreground; a focus view, the scene's hub or
/// the prompt may take the keyboard). The shell closes these windows itself with destroy, which
/// never asks. Before, the window simply went: the scene window until the shell started again,
/// and a focus view left its portal marked open, so its row opened nothing.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum OwnerClose {
    /// It stays: the scene window, a slot window, a kept body (its own control lets it go) or the
    /// prompt (#974), which is there whenever the console is.
    Stay,
    /// The open focus view closes as its close control closes it.
    CloseBody,
    /// The scene's hub leaves as its Escape does.
    Leave,
}

/// owner_close's answer for the window `label`, with the open focus view's portal and whether the
/// scene's hub is open; None for any other window (the plain hub, the box), which closes as any
/// window does.
fn owner_close(label: &str, focus: Option<&str>, hub: bool) -> Option<OwnerClose> {
    if label == HUB {
        return hub.then_some(OwnerClose::Leave);
    }
    if may_move(focus, label) {
        return Some(OwnerClose::CloseBody);
    }
    let ours = label == SCENE
        || label == bar::BAR
        || card_slot(label).is_some()
        || label.starts_with(WIDGET_PREFIX);
    ours.then_some(OwnerClose::Stay)
}

/// Keeps a close request on one of the scene's windows inside the scene's own paths
/// (owner_close). The handler runs on the main thread; the close or leave runs off it.
pub fn guard_close(w: &WebviewWindow) {
    let app = w.app_handle().clone();
    let label = w.label().to_string();
    w.on_window_event(move |e| {
        let WindowEvent::CloseRequested { api, .. } = e else {
            return;
        };
        let asked = {
            let s = state(&app);
            owner_close(&label, s.focus.as_deref(), s.hub)
        };
        let Some(asked) = asked else {
            return;
        };
        api.prevent_close();
        let (app, label) = (app.clone(), label.clone());
        match asked {
            OwnerClose::Stay => info!("{label}: asked to close (Alt+F4); it stays"),
            OwnerClose::CloseBody => {
                thread::spawn(move || {
                    // Still the open body: never the next one opened meanwhile.
                    if focus_label(&app).as_deref() == Some(label.as_str())
                        && let Err(e) = request_focus(&app, None, false)
                    {
                        warn!("{label}: asked to close, and could not: {e}");
                    }
                });
            }
            OwnerClose::Leave => {
                thread::spawn(move || leave_in_turn(&app, None));
            }
        }
    });
}

/// Why the scene could not start (ADR-0039, decision 5), one per trigger: its window was not
/// created, its page never said it was ready (twice), or its renderer or browser process failed
/// twice in a minute.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FallBack {
    Window,
    Ready,
    Renderer,
}

impl FallBack {
    /// The code the hub draws its line from (#724, apps/ui/src/hub/Hub.tsx).
    pub fn code(self) -> &'static str {
        match self {
            FallBack::Window => "window",
            FallBack::Ready => "ready",
            FallBack::Renderer => "renderer",
        }
    }

    /// The plain hub's address for it: its home page, with the code in the hash query. A hub
    /// page, never a widget's.
    pub fn hub_address(self) -> String {
        format!("hub.html#/?desktop={}", self.code())
    }
}

/// The scene cannot run this time (ADR-0039, decision 5): its windows close, the reason is
/// logged, and the plain hub opens with the reason's code; nothing else opens, and the scene tries
/// again at the shell's next start. Once a run: a second trigger changes nothing. Not on the main
/// thread.
pub fn fall_back(app: &AppHandle, why: FallBack, detail: &str) {
    let _life = life();
    fall_back_now(app, why, detail);
}

fn fall_back_now(app: &AppHandle, why: FallBack, detail: &str) {
    if fell_back(app) {
        return;
    }
    error!(
        "the desktop couldn't start ({}: {detail}); the hub opens with the reason",
        why.code()
    );
    retire_move(app);
    close_all(app);
    {
        let mut s = state(app);
        s.fell_back = Some(why);
        s.on = false;
        s.placed = None;
        s.console = None;
    }
    // An apply that raced the close above opens no card, kept body or prompt now (the scene is
    // off): any it did goes.
    close_cards(app);
    close_kept(app);
    bar::close(app);
    windows::open_hub_at(app, why.hub_address());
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
        thread::spawn(move || {
            fall_back(
                &app,
                FallBack::Renderer,
                "its renderer failed twice within a minute",
            );
        });
    }
    twice
}

/// The scene window's browser process went (windows.rs, reload_on_crash, on the main thread): the
/// second time within a minute falls back as a failed renderer does (#757), counted apart from
/// renderer failures, so one crash reported both ways never falls back. Whether it did, so the
/// window isn't reopened.
pub fn browser_exited(app: &AppHandle) -> bool {
    let again = {
        let mut s = state(app);
        let history = s.reopens.entry(SCENE.to_string()).or_default();
        !may_reopen(history, Instant::now(), 1, CRASHES_WITHIN)
    };
    if again {
        let app = app.clone();
        thread::spawn(move || {
            fall_back(
                &app,
                FallBack::Renderer,
                "its browser process exited twice within a minute",
            );
        });
    }
    again
}

/// Core is down (windows.rs, core_gone, on the core thread): the focus view and the scene's hub
/// close, and the scene window shows the fallback page in the console panel's rect.
pub fn core_gone(app: &AppHandle) {
    let _life = life();
    if !on(app) {
        return;
    }
    retire_move(app);
    if let Err(e) = close_focus(app) {
        warn!("scene: {e}");
    }
    leave(app);
    // A card's token went with core: its window closes and opens again with the scene (apply);
    // a kept body's too (#700), and the prompt's (#974).
    close_cards(app);
    close_kept(app);
    bar::close(app);
    state(app).collection = false;
    let placed = state(app).placed.clone();
    if let (Some(w), Some((m, plan))) = (app.get_webview_window(SCENE), placed) {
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

/// Closes the focus view. A grown console shrinks first (ADR-0069, decision 2), so closing the
/// body, opening another, entering the hub and closing the console all start from the console's
/// own size, and `grown` is forgotten with the body. Its window stays the focus view (fit capped)
/// until it is gone, so a fit landing during the close places nothing; a window still there
/// after the wait is an error, so no second one opens beside it, and its token is revoked all the
/// same (#855).
fn close_focus(app: &AppHandle) -> Result<(), String> {
    let Some(label) = focus_label(app) else {
        return Ok(());
    };
    shrink(app, &label);
    let revoked = windows::close_revoking(app, std::slice::from_ref(&label), || {
        windows::close_and_wait(app, app.get_webview_window(&label).into_iter().collect());
    });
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
        Err(format!(
            "{label} did not close ({})",
            windows::revoked_words(&revoked)
        ))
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
/// run with a widget is refused. `keyboard`: Enter on a row asked, so the window may take the
/// keyboard, but only while the scene (or the focus view) has it, so no call takes it from the
/// owner's app; a view closed while it had the keyboard gives it back to the scene, whose page
/// puts it on the row. Not on the main thread.
pub fn request_focus(app: &AppHandle, plugin: Option<&str>, keyboard: bool) -> Result<(), String> {
    open_focus(app, plugin, keyboard, false, None)
}

/// request_focus, opening straight in the grown console when `page` (ADR-0069, decision 2); the
/// portal already open grows there instead. With `slot` (and not `page`), refused unless the slot
/// (a tile) shows that portal (#472); it opens in the pane like any other (`home`).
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
            let n = s.placed.as_ref().map_or(0, |(_, plan)| plan.slots.len());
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
    // tile, so the portal open there is not elsewhere. The open body asked for again stays as it
    // is: nothing sends a body out of the pane, so nothing brings one back (ADR-0069).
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
            let opens_in = home(console, slot);
            s.focus = Some(plugin.clone());
            s.focus_keys = keys;
            s.place = match opens_in {
                FocusPlace::Pane if page => FocusPlace::Grown,
                _ => opens_in,
            };
            s.wide_noted = false;
            // A body closes the collection (#466): one thing open at a time.
            s.collection = false;
            s.place
        };
        // A body in the pane opens the console first (#695).
        let opens_console = place.in_console() && !state(app).console_open;
        if opens_console {
            state(app).console_open = true;
        }
        // The hub and a body never show together: the hub leaves first (#436).
        leave(app);
        // The console opens before a body opens in its pane.
        if opens_console {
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
            FocusPlace::Stage => "on the stage",
            FocusPlace::Grown => "in the grown console",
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
    let roomy = state(app).placed.as_ref().is_some_and(|(_, p)| {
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
/// the page sent its rectangles, as on a display change. Closing closes the open body first,
/// wherever it is (a body lives in the console, ADR-0069); one that does not close keeps the
/// console open. Not on the main thread.
pub fn set_console(app: &AppHandle, open: bool) -> Result<(), String> {
    let _one = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
    if !on(app) {
        return Err("the scene is not open".into());
    }
    let (console, now, body) = {
        let s = state(app);
        (s.console.is_some(), s.console_open, s.focus.is_some())
    };
    if !console {
        return Err("the console is not placed".into());
    }
    if now == open {
        return Ok(());
    }
    if !open && body {
        close_focus(app)?;
    }
    state(app).console_open = open;
    apply(app);
    Ok(())
}

/// The owner's last input is at most this old when the scene asks for the prompt.
const BAR_AFTER_INPUT_MS: u64 = 1000;

/// Whether the scene may give the prompt the focus now: only right after the owner clicked the
/// scene, so it is the foreground window and the owner's last input (`idle_ms`) was just now. A
/// page asking at any other time would take the keyboard from the owner's app. An input time
/// Windows cannot give refuses.
fn bar_allowed(scene_has_foreground: bool, idle_ms: Option<u64>) -> Result<(), String> {
    let just_now = idle_ms.is_some_and(|ms| ms <= BAR_AFTER_INPUT_MS);
    if scene_has_foreground && just_now {
        Ok(())
    } else {
        Err("the prompt takes the focus only from a click on the scene".into())
    }
}

/// The strip's prompt control (#695, #974): gives the prompt the focus as its keys do (#504), but
/// never gives it back, and only while the scene window is the foreground window right after an
/// input.
pub fn show_bar(app: &AppHandle) -> Result<(), String> {
    bar_allowed(
        has_foreground(app.get_webview_window(SCENE)),
        win::idle::idle_millis(),
    )?;
    bar::focus(app)
}

/// The prompt's window after its browser process went (windows.rs, reopen, with the window
/// `crashed` was then): it closes, and the apply after opens it again with a fresh token; past
/// REOPENS_MAX within REOPENS_WITHIN it stays closed until the scene opens again (#757). A prompt
/// opened since is left alone. Not on the main thread.
pub fn reopen_prompt(app: &AppHandle, crashed: Hwnd) {
    let same = app
        .get_webview_window(bar::BAR)
        .is_some_and(|w| hwnd(&w) == crashed);
    if !same {
        return;
    }
    if !state(app).crashed(bar::BAR, Instant::now()) {
        give_up(bar::BAR);
    }
    bar::close(app);
    if on(app) {
        apply(app);
    }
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
    // A body closed above: when no hub follows it, the scene is placed again.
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
    // Opaque, in the colour of the hub's plate (CONSOLE_SURFACE, #890): a rectangle with no
    // region takes every click on it, so a page still loading when the window shows
    // (HUB_SHOW_AFTER) must not be an invisible window over the desktop.
    let w = windows::builder(app, HUB, url, Some((&core, &minted.token)))
        .title("Silas Portals")
        .decorations(false)
        .transparent(false)
        .background_color(CONSOLE_SURFACE)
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
    // On record before it is the scene's hub, so a close_all from then on revokes its token too.
    windows::revoke_on_close(&w, &core, minted.id);
    let instance = {
        let mut s = state(app);
        s.hub = true;
        s.hub_keys = keys;
        s.hub_keys_held = false;
        s.hub_forward = None;
        s.hub_instance += 1;
        s.hub_instance
    };
    let h = hwnd(&w);
    // Pinned like the scene's other windows, which go below it while it is open (#748).
    let pinned = on_main(app, move || {
        let pinned = win::subclass::pin_to_desktop(h);
        if pinned {
            win::subclass::set_hub(h);
        }
        pinned
    });
    if pinned != Some(true) {
        warn!("scene hub: could not pin it to the desktop");
    }
    windows::reload_on_crash(&w);
    // Alt+F4 never closes it behind the shell's back.
    guard_close(&w);
    // Clicking the desktop (or any other app) leaves once the hub has the activation: the owner
    // clicked into it, or it came forward from outside the console, where a loss is acted on
    // after a beat (outside_loss). Not when the hotkey hid the desktop: hiding the hub takes its
    // activation, and it comes back with the rest when the desktop shows again (one that came
    // forward from outside leaves instead, leave_if_came_forward).
    let a = app.clone();
    w.on_window_event(move |e| {
        if let WindowEvent::Focused(false) = e
            && hub_open(&a)
            && !windows::hidden(&a)
        {
            let a = a.clone();
            let forward = state(&a).hub_forward;
            if let Some(at) = forward {
                let lost_after = at.elapsed();
                let (class, process) = win::focus::class_and_process(win::focus::foreground());
                info!(
                    "scene: the hub lost the activation to {class} ({process}), {} ms after it \
                     came forward",
                    lost_after.as_millis()
                );
                thread::spawn(move || outside_loss(&a, instance, lost_after));
                return;
            }
            info!("scene: the hub lost the activation; leaving");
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
    place_at(app, w, geo::scene_physical(m, &plan.screen));
}

/// Moves and sizes a window to `r`, a plain rectangle with no region.
fn place_at(app: &AppHandle, w: &WebviewWindow, r: Rect) {
    let _ = w.set_position(PhysicalPosition::new(r.x, r.y));
    let _ = w.set_size(PhysicalSize::new(
        r.width.max(1) as u32,
        r.height.max(1) as u32,
    ));
    let h = hwnd(w);
    if on_main(app, move || region::clear(h)) != Some(true) {
        warn!("{}: could not clear its region", w.label());
    }
}

/// Dispatched on a focus page when the shell moves its body (focus.ts), with the new place's
/// word as its detail: `pane` or `grown` (`stage` or `slot` before the console is placed).
const PLACE_EVENT: &str = "wb:focus-place";

fn tell_place(w: &WebviewWindow, place: FocusPlace) {
    let word = place.word();
    let _ = w.eval(format!(
        "dispatchEvent(new CustomEvent('{PLACE_EVENT}', {{ detail: '{word}' }}))"
    ));
}

/// The focus view's own expand and shrink (widget_page, ADR-0069, decision 2): `grow` grows the
/// console around the body in the pane, else sinks it back to the size it had. The window is
/// moved and resized, never reloaded, so the body keeps its state. Not on the main thread.
pub fn to_place(app: &AppHandle, label: &str, grow: bool) {
    let _one = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
    move_to(app, label, grow);
}

/// Tells a body that waits for it (to_tell) the place it is in now, once its window has that
/// place's size (State::sized): with no move, at once; growing, on the stepper's frame that gives
/// it the grown size, as the console first reaches its place (ADR-0071), not at the move's end.
fn tell_waiting(app: &AppHandle) {
    let waiting = {
        let mut s = state(app);
        let sized = s.to_tell.as_deref().is_some_and(|l| s.sized(l));
        let label = if sized { s.to_tell.take() } else { None };
        label.map(|l| (l, s.place))
    };
    if let Some((label, place)) = waiting
        && let Some(w) = app.get_webview_window(&label)
    {
        tell_place(&w, place);
    }
}

/// to_place's steps, under ONE_AT_A_TIME: only between the pane and the grown console
/// (`grown_move`), so a body under a slot or on the stage stays. A window is never resized on
/// its way (ADR-0070), so its page hears its new place when the window has that size: sinking,
/// first, as the window takes the pane's size when the move starts; growing, on the frame that
/// gives it the grown size, as the console first reaches its place (tell_waiting, ADR-0071).
/// apply places the console and the window.
fn move_to(app: &AppHandle, label: &str, grow: bool) {
    // Closed meanwhile, or another body: nothing to move.
    let Some(to) = place_of(app, label).and_then(|from| grown_move(from, grow)) else {
        return;
    };
    let Some(w) = app.get_webview_window(label) else {
        return;
    };
    {
        let mut s = state(app);
        s.place = to;
        // The console is open while a body is in it; closing it closes the body first.
        s.console_open = true;
        s.to_tell = (to == FocusPlace::Grown).then(|| label.to_string());
    }
    if to != FocusPlace::Grown {
        tell_place(&w, to);
    }
    apply(app);
    info!(
        "scene: the console {} around {label}",
        if to == FocusPlace::Grown {
            "grew"
        } else {
            "shrank"
        }
    );
}

/// A grown console sinks back to its own size around the open body `label` (ADR-0069, decision
/// 2: shrinking first), before that body closes or the console does. Nothing when it is not
/// grown. Under ONE_AT_A_TIME.
fn shrink(app: &AppHandle, label: &str) {
    if place_of(app, label) == Some(FocusPlace::Grown) {
        move_to(app, label, false);
    }
}

/// Whether a page's ask to grow or shrink the console (widget_page) is taken: never while a move
/// runs, nor within a move's time of the last move
/// a page asked for, `since` ago. A page asking in a loop, with no click, then never keeps the
/// desktop repacking and the scene's region loose (ADR-0069, decision 8).
fn page_ask_taken(moving: bool, since: Option<Duration>) -> bool {
    let gap = Duration::from_millis(motion::TOTAL_MS);
    !moving && since.is_none_or(|d| d >= gap)
}

/// widget_page's request (the body's expand control, ADR-0069): `page` true grows the console,
/// false shrinks it. The latest wins, and one thread at a time carries it, so a page asking
/// again and again queues no more than one move; an ask while the desktop moves, or right after
/// a move a page asked for, is dropped (page_ask_taken) and logged by its window's label. Not on
/// the main thread's time: the move runs on its own thread.
pub fn ask_place(app: &AppHandle, label: &str, page: bool) {
    let first = {
        let mut s = state(app);
        page_ask_taken(s.moving.is_some(), s.page_moved.map(|t| t.elapsed()))
            .then(|| s.page_ask.replace(page).is_none())
    };
    let Some(first) = first else {
        info!("scene: {label} asked to grow or shrink while the desktop moved; dropped");
        return;
    };
    if !first {
        return;
    }
    let (a, l) = (app.clone(), label.to_string());
    thread::spawn(move || {
        let _one = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
        // Taken first: the state's lock must not be held across the move.
        let asked = {
            let mut s = state(&a);
            let asked = s.page_ask.take();
            if asked.is_some() {
                s.page_moved = Some(Instant::now());
            }
            asked
        };
        if let Some(page) = asked {
            move_to(&a, &l, page);
        }
    });
}

/// leave, in turn with the requests: a click away or the hub's own close never races a body
/// opening (#436). With `only`, the leave is for that hub: one that has gone by the
/// time the leave gets its turn is not the current one, which stays (#479).
fn leave_in_turn(app: &AppHandle, only: Option<u64>) {
    let _one = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
    if only.is_some_and(|i| i != state(app).hub_instance) {
        return;
    }
    leave(app);
}

/// The scene's hub came forward on top of every window from outside the console (windows.rs,
/// lift_hub_screen, #1453): a loss of its activation from now on is acted on after HUB_BEAT, and
/// one within HUB_SETTLE is taken back. Main thread, before it takes the activation.
pub fn came_forward(app: &AppHandle) {
    let mut s = state(app);
    if s.hub {
        s.hub_forward = Some(Instant::now());
    }
}

/// The desktop hid (windows.rs, toggle_widgets): a hub that came forward from outside the console
/// leaves rather than coming back with the desktop. Shown again without the activation, it would
/// sit on top of every window, where no click away reaches it (#1453). This hub only (#479); the
/// hub the console opened hides and comes back as before. Takes no lock past its own read.
pub fn leave_if_came_forward(app: &AppHandle) {
    let instance = {
        let s = state(app);
        (s.hub && s.hub_forward.is_some()).then_some(s.hub_instance)
    };
    if let Some(instance) = instance {
        let a = app.clone();
        thread::spawn(move || leave_in_turn(&a, Some(instance)));
    }
}

/// What the hub that came forward from outside the console does a beat (HUB_BEAT) after it lost
/// the activation, `lost_after` its coming forward (#1453).
#[derive(Debug, PartialEq, Eq)]
enum AfterLoss {
    /// It has the activation again: a tray click brought it forward meanwhile.
    Stays,
    /// Lost in the moment after it came forward: the taskbar, the Start menu or the ending
    /// second launch took it, so the hub takes it back.
    TakesBack,
    /// Lost once it had settled: the owner clicked away.
    Leaves,
}

fn after_loss(lost_after: Duration, has_it: bool) -> AfterLoss {
    if has_it {
        AfterLoss::Stays
    } else if lost_after < HUB_SETTLE {
        AfterLoss::TakesBack
    } else {
        AfterLoss::Leaves
    }
}

/// The hub that came forward from outside lost the activation `lost_after` its coming forward:
/// a beat later it stays, takes the activation back, or leaves (after_loss). This hub only
/// (#479), and nothing while the hotkey hides the desktop. It takes the activation back once per
/// coming forward: the next loss leaves, so an owner clicking back into their app twice is never
/// pulled into the hub twice. One that can't take the activation back leaves, so it is never left
/// on top of every window without it, where a click away would not close it. Not on the main
/// thread.
fn outside_loss(app: &AppHandle, instance: u64, lost_after: Duration) {
    thread::sleep(HUB_BEAT);
    if !hub_open(app) || state(app).hub_instance != instance || windows::hidden(app) {
        return;
    }
    let Some(h) = app.get_webview_window(HUB).map(|w| hwnd(&w)) else {
        return;
    };
    // Read on the main thread, behind a lift a tray click's release queued there (windows.rs,
    // lift_hub_screen), so a busy main thread never makes a hub brought forward again leave.
    let has_it = on_main(app, move || win::focus::foreground() == h).unwrap_or(false);
    match after_loss(lost_after, has_it) {
        AfterLoss::Stays => info!("scene: the hub has the activation again; it stays"),
        AfterLoss::TakesBack => {
            if on_main(app, move || win::focus::force_foreground(h)) == Some(true) {
                {
                    // Settled from now on: the next loss leaves.
                    let mut s = state(app);
                    if s.hub && s.hub_instance == instance {
                        s.hub_forward = Instant::now().checked_sub(HUB_SETTLE);
                    }
                }
                info!("scene: the hub took the activation back");
            } else {
                warn!("scene: the hub could not take the activation back; leaving");
                leave_in_turn(app, Some(instance));
            }
        }
        AfterLoss::Leaves => {
            info!("scene: the hub lost the activation; leaving");
            leave_in_turn(app, Some(instance));
        }
    }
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
        s.hub_forward = None;
        std::mem::take(&mut s.hub_keys_held)
    };
    let hub = app.get_webview_window(HUB);
    // Left with the keyboard (Escape, the close control): it goes back to the scene, whose page
    // puts it on the gate's control; left by clicking another app, the keyboard stays there.
    let back = held && has_foreground(hub.clone());
    // Never left open unseen with its admin token (#479, #855): closed, once more if it is still
    // there, and its token revoked whether or not it closed.
    let revoked = windows::close_revoking(app, &[HUB.to_string()], || {
        windows::close_and_wait(app, hub.into_iter().collect());
        if let Some(stuck) = app.get_webview_window(HUB) {
            windows::close_and_wait(app, vec![stuck]);
        }
    });
    if app.get_webview_window(HUB).is_some() {
        // It stays the scene's hub, so the next way of leaving closes it again.
        error!(
            "scene: the hub window did not close ({}); it stays the scene's to close again",
            windows::revoked_words(&revoked)
        );
        state(app).hub = true;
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
/// the `slots` slots the plan placed. None everywhere while the scene is off or has fallen back,
/// and in a slot whose window crashed too often (#757).
fn wanted_cards(s: &State, slots: usize) -> Vec<Option<(String, String)>> {
    (0..slots)
        .map(|i| {
            if !s.on || s.fell_back.is_some() || s.given_up.contains(&card_label(i)) {
                return None;
            }
            let view = s.settings.slot_cards.get(i)?.as_ref()?;
            let portal = s.settings.slot_portals.get(i)?.as_ref()?;
            Some((portal.clone(), view.clone()))
        })
        .collect()
}

/// Brings the slot windows in step with the settings and the plan (apply, not on the main thread):
/// a stale one closes (its token with it), a missing one opens at its tile; apply moves the kept
/// ones to theirs (move_windows). A window that did not close stays tracked and no second one
/// opens beside it (#479).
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
            // Kept: apply moves it to its tile (move_windows).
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
                    // Placed at its tile: a move starts from there.
                    if let Some(w) = app.get_webview_window(&label) {
                        // Read first: hwnd waits on the main thread, which may want the state's
                        // lock just then (scene_ready), and neither ever ended (#1425).
                        let h = hwnd(&w);
                        state(app).at.insert(label.clone(), (h, *r));
                    }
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
    // Opaque, in the console's surface until the card paints (#890): a rectangle with no region
    // takes every click on it, so it is never an invisible window over the desktop.
    let w = windows::builder(app, &label, url, Some((&core, &minted.token)))
        .title(format!("Silas Portals: {plugin} card"))
        .decorations(false)
        .transparent(false)
        .background_color(CONSOLE_SURFACE)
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
    // Alt+F4 never closes it behind the shell's back.
    guard_close(&w);
    place_at(app, &w, r);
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
    let revoked = card
        .map(|c| windows::revoke_early(app, std::slice::from_ref(&c.token)))
        .unwrap_or_default();
    error!(
        "scene: the slot window {label} did not close; it stays tracked ({})",
        windows::revoked_words(&revoked)
    );
}

/// Shows a slot window without activating it, unless the scene is hidden (the hotkey) or off;
/// while a move runs, when it ends (ADR-0069, decision 8).
fn show_card(app: &AppHandle, w: &WebviewWindow) {
    if windows::hidden(app) || !on(app) || show_after_move(app, w.label()) {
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

/// The one line for a window that crashed too often (#757): its label, nothing else.
fn give_up(label: &str) {
    error!(
        "scene: {label} crashed more than {REOPENS_MAX} times within {} s; it stays closed until \
         the scene opens again",
        REOPENS_WITHIN.as_secs()
    );
}

/// A slot window whose browser process went (windows.rs, reopen, with the window `crashed` was
/// then): it closes, and the apply after opens it again as a slot window with a fresh token, never
/// as anything else; past REOPENS_MAX within REOPENS_WITHIN it stays closed (#757). A window
/// opened since (the scene reopened meanwhile) is left alone. Not on the main thread.
pub fn reopen_card(app: &AppHandle, label: &str, crashed: Hwnd) {
    let Some(slot) = card_slot(label) else {
        return;
    };
    {
        let _cards = cards_lock();
        let Some(w) = app.get_webview_window(label).filter(|w| hwnd(w) == crashed) else {
            return;
        };
        // Past the limit the apply below wants no card in this slot: it stays closed (#757).
        if !state(app).crashed(label, Instant::now()) {
            give_up(label);
        }
        windows::close_and_wait(app, vec![w]);
        if app.get_webview_window(label).is_some() {
            // It stays tracked, with its token revoked, as a kept body's does (#758).
            let card = state(app).cards.get(slot).cloned().flatten();
            stuck(app, label, card.as_ref());
        } else if let Some(c) = state(app).cards.get_mut(slot) {
            *c = None;
        }
    }
    apply(app);
}

// --- Bodies kept open beside the console (#700, docs/design/desktop-console.md section 9).

/// A kept body's window the shell opened: its portal, the size its page last fitted (logical
/// px, as the page asked; the flow caps it, kept_size; None until then), whether it is shown
/// where the shell placed it, and its token's id (None while it is being built).
#[derive(Clone, Debug, PartialEq)]
struct OpenKept {
    plugin: String,
    size: Option<(f64, f64)>,
    shown: bool,
    token: Option<String>,
}

/// Opening and closing the kept windows, one at a time (as CARDS for the slot windows).
static KEPT: Mutex<()> = Mutex::new(());

fn kept_lock() -> MutexGuard<'static, ()> {
    KEPT.lock().unwrap_or_else(|e| e.into_inner())
}

/// The portals whose bodies the shell keeps open now: core's list, in its order (the portal
/// order, ADR-0040), at most MAX_KEPT, while the
/// scene is on and has not fallen back; none otherwise (the list stays saved). The portal open
/// in the pane waits until it closes: one window per label. One that crashed too often waits for
/// the scene to open again (#757).
fn wanted_kept(s: &State) -> Vec<String> {
    if !s.on || s.fell_back.is_some() {
        return Vec::new();
    }
    s.settings
        .kept
        .iter()
        .filter(|p| s.focus.as_deref() != Some(p.as_str()))
        .filter(|p| !s.given_up.contains(&kept_label(p)))
        .take(MAX_KEPT)
        .cloned()
        .collect()
}

/// The open kept bodies in core's answer's order (`want`, wanted_kept: the portal order), whatever
/// order their windows opened in, and one the answer no longer wants (a stuck window) last:
/// reconcile_kept keeps the list so, and flow_kept places them in it (#729).
fn in_answer_order(mut items: Vec<OpenKept>, want: &[String]) -> Vec<OpenKept> {
    items.sort_by_key(|k| {
        want.iter()
            .position(|p| *p == k.plugin)
            .unwrap_or(usize::MAX)
    });
    items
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
/// never saved; a crash brings it back kept.
pub fn is_kept(app: &AppHandle, label: &str) -> bool {
    label
        .strip_prefix(WIDGET_PREFIX)
        .is_some_and(|p| state(app).kept.iter().any(|k| k.plugin == p))
}

/// The kept bodies open now, by portal (the self-test).
pub fn kept_open(app: &AppHandle) -> Vec<String> {
    state(app).kept.iter().map(|k| k.plugin.clone()).collect()
}

/// The size a kept body's page last fitted, as the shell shows it (kept_size), in logical
/// pixels; None before its first fit (the self-test, #742).
pub fn kept_size_of(app: &AppHandle, plugin: &str) -> Option<(f64, f64)> {
    let s = state(app);
    let k = s.kept.iter().find(|k| k.plugin == plugin)?;
    Some(kept_size(&s, plugin, k.size?))
}

/// The portal's own largest kept size on the gate monitor (#949, kept_cap): what the self-test
/// holds a kept body to.
pub fn kept_cap_of(app: &AppHandle, plugin: &str) -> (f64, f64) {
    let s = state(app);
    console_geo::kept_cap(&kept_work(&s), s.settings.sizes.get(plugin).copied())
}

/// Where the last placement put each kept body, by portal, in the grid (the self-test): a placed
/// or unlocked one at its place, the others their blocks; None for one with no size or no room.
pub fn kept_rule(app: &AppHandle) -> Vec<(String, Option<LRect>)> {
    state(app).kept_rects.clone()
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

/// A kept body's page fitted itself (windows.rs, fit): the size it asked for. The flow caps it
/// (kept_size) with the cap core answers then, so a portal's own size read after the fit still
/// counts.
pub fn kept_fitted(app: &AppHandle, label: &str, size: (f64, f64)) {
    let Some(plugin) = label.strip_prefix(WIDGET_PREFIX) else {
        return;
    };
    if let Some(k) = state(app).kept.iter_mut().find(|k| k.plugin == plugin) {
        k.size = Some(size);
    }
}

/// The work area kept bodies are capped on: the gate monitor's as placed last, else one so
/// large that only a portal's own size caps them.
fn kept_work(s: &State) -> LRect {
    s.placed.as_ref().map_or(
        LRect {
            x: 0.0,
            y: 0.0,
            width: f64::MAX,
            height: f64::MAX,
        },
        |(m, _)| geo::scene_work(m),
    )
}

/// A kept body's size as the shell shows it: its own, never past its portal's own kept size
/// (core's `sizes`, #949), else KEPT_MAX_W by KEPT_MAX_H (the pane's; the body scrolls inside
/// past that), nor the work area less its padding; never saved.
fn kept_size(s: &State, plugin: &str, size: (f64, f64)) -> (f64, f64) {
    let body = KeptSize {
        size,
        max: s.settings.sizes.get(plugin).copied(),
    };
    console_geo::kept_size(&kept_work(s), body)
}

/// Whether the body in window `plugin` may keep itself open or let itself go (widget_keep): the
/// scene on, and the caller the body in the pane or a kept body; never a plain widget window.
/// Answers whether the caller is the body in the pane.
fn keep_allowed(s: &State, plugin: &str) -> Result<bool, String> {
    if !s.on || s.fell_back.is_some() {
        return Err("the scene is not open".into());
    }
    let in_pane = s.focus.as_deref() == Some(plugin) && s.place.in_console();
    if !in_pane && !s.kept.iter().any(|k| k.plugin == plugin) {
        return Err("only the body in the pane or a kept body can do that".into());
    }
    Ok(in_pane)
}

/// What widget_keep from the window `label` may do (keep): the portal it acts on, the label's
/// own and never another, and whether the caller is the body in the pane. Refused from a window
/// that is not a body in the pane or a kept body (keep_allowed), and, when keeping, at the cap:
/// MAX_KEPT already kept, the shell's check before core's.
fn keep_request(s: &State, label: &str, kept: bool) -> Result<(String, bool), String> {
    let plugin = label
        .strip_prefix(WIDGET_PREFIX)
        .filter(|p| !p.is_empty())
        .ok_or("only a body can do that")?;
    let in_pane = keep_allowed(s, plugin)?;
    let saved = &s.settings.kept;
    if kept && saved.len() >= MAX_KEPT && !saved.iter().any(|p| p == plugin) {
        return Err("six bodies are already kept open".into());
    }
    Ok((plugin.to_string(), in_pane))
}

/// widget_keep (windows.rs): keeps the calling body's own portal open, or lets it go, under
/// ONE_AT_A_TIME with the focus view, so a label is never opened twice. Core saves the one id
/// and refuses a seventh even when this copy is stale; only then does the body in the pane close,
/// and the apply after opens it kept (or closes the kept body let go). Not on the main thread.
pub fn keep(app: &AppHandle, label: &str, kept: bool) -> Result<(), String> {
    let _one = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
    let (plugin, in_pane) = keep_request(&state(app), label, kept)?;
    let plugin = plugin.as_str();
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

// --- A kept body the owner moves (#949): unlocked, dragged, its place saved in core.

/// A dragged body's move is saved once the window has stopped moving this long.
const SAVE_AFTER: Duration = Duration::from_millis(500);
/// Saving a kept body's place, one at a time (the debounced save, a lock, an unplace). Never
/// taken on the main thread.
static PLACE: Mutex<()> = Mutex::new(());

/// The portal whose kept body the window `label` is, for widget_lock, widget_drag and
/// widget_unplace: its own and never another, and only while the scene is on and the window is
/// a kept body (never the body in the pane, a plain widget window or any other window).
fn kept_body(s: &State, label: &str) -> Result<String, String> {
    let plugin = label
        .strip_prefix(WIDGET_PREFIX)
        .filter(|p| !p.is_empty())
        .ok_or("only a body can do that")?;
    if !s.on || s.fell_back.is_some() {
        return Err("the scene is not open".into());
    }
    if !s.kept.iter().any(|k| k.plugin == plugin) {
        return Err("only a kept body can do that".into());
    }
    Ok(plugin.to_string())
}

/// widget_drag from the window `label`: a kept body (kept_body), and only while it is unlocked.
fn drag_request(s: &State, label: &str) -> Result<String, String> {
    let plugin = kept_body(s, label)?;
    if !s.unlocked.contains(&plugin) {
        return Err("unlock the body to move it".into());
    }
    Ok(plugin)
}

/// A kept body is locked again (locked, put back, let go, closed or reopened): nothing of its
/// unlocking is left, no save waits on it, and no move of it is left to save.
fn lock_again(s: &mut State, plugin: &str) {
    s.unlocked.remove(plugin);
    s.dragged.remove(plugin);
    s.moves.remove(plugin);
    s.unsaved.remove(plugin);
}

/// widget_lock (windows.rs): unlocks the calling kept body, so it may be dragged and the flow
/// leaves it where it is, or locks it again. Locking saves its place only when the owner dragged
/// it since the last save (`unsaved`), never where the flow put it; the flow then puts it at its
/// place. Not on the main thread.
pub fn lock(app: &AppHandle, label: &str, locked: bool) -> Result<(), String> {
    let plugin = kept_body(&state(app), label)?;
    if !locked {
        let mut s = state(app);
        s.unlocked.insert(plugin.clone());
        s.dragged.remove(&plugin);
        drop(s);
        info!("scene: the kept {plugin} body unlocked");
        return Ok(());
    }
    // Saved while still unlocked, so no flow moves it back before its place is read. Locked
    // even when the save fails: the page is locked again either way, and hears why.
    let saved = save_moved(app, &plugin);
    lock_again(&mut state(app), &plugin);
    info!("scene: the kept {plugin} body locked");
    flow_kept(app);
    saved
}

/// widget_drag (windows.rs): the calling kept body, unlocked, is being dragged by the owner, so
/// its moves from now on are theirs and are saved. Answers the portal.
pub fn drag(app: &AppHandle, label: &str) -> Result<String, String> {
    let plugin = drag_request(&state(app), label)?;
    state(app).dragged.insert(plugin.clone());
    Ok(plugin)
}

/// widget_unplace (windows.rs, "Put back"): forgets the calling kept body's place and locks it
/// (the page is locked again after it), so the flow places it with the others. Its unsaved move
/// goes too, under PLACE, so no save waiting on it lands after this one, and the flow's own move
/// is never taken for the owner's. Not on the main thread.
pub fn unplace(app: &AppHandle, label: &str) -> Result<(), String> {
    let plugin = kept_body(&state(app), label)?;
    {
        let _place = PLACE.lock().unwrap_or_else(|e| e.into_inner());
        let core = windows::core(app).ok_or("core is down")?;
        let places = core.save_place(&plugin, None)?;
        let mut s = state(app);
        set_places(&mut s, places);
        lock_again(&mut s, &plugin);
    }
    info!("scene: the kept {plugin} body back in the flow");
    flow_kept(app);
    Ok(())
}

/// The places core answered, for the bodies kept now.
fn set_places(s: &mut State, mut places: BTreeMap<String, (f64, f64)>) {
    places.retain(|p, _| s.settings.kept.contains(p));
    s.settings.places = places;
}

/// A kept window moved (its WindowEvent::Moved, on the main thread): when the owner is dragging
/// it (unlocked, and dragged since), the move is theirs and unsaved, and its place is saved once
/// it has stopped for SAVE_AFTER. A move the shell made is never saved: the flow moves no
/// unlocked body, and no other is dragged.
fn owner_moved(app: &AppHandle, plugin: &str) {
    {
        let mut s = state(app);
        if !s.unlocked.contains(plugin) || !s.dragged.contains(plugin) {
            return;
        }
        s.unsaved.insert(plugin.to_string());
        // A save already waits: it waits longer.
        if s.moves.insert(plugin.to_string(), Instant::now()).is_some() {
            return;
        }
    }
    let (app, plugin) = (app.clone(), plugin.to_string());
    thread::spawn(move || {
        loop {
            let wait = {
                let mut s = state(&app);
                // Locked or let go meanwhile: the lock saved it, or nothing is to be saved.
                let Some(gone) = s.moves.get(&plugin).map(Instant::elapsed) else {
                    return;
                };
                if gone < SAVE_AFTER {
                    SAVE_AFTER - gone
                } else {
                    s.moves.remove(&plugin);
                    if !s.unlocked.contains(&plugin) || !s.dragged.contains(&plugin) {
                        return;
                    }
                    break;
                }
            };
            thread::sleep(wait);
        }
        if let Err(e) = save_moved(&app, &plugin) {
            warn!("scene: the kept {plugin} body's place could not be saved: {e}");
        }
    });
}

/// Saves where the kept body of `plugin` is now (window_place on the gate monitor), only when
/// the owner moved it since the last save (`unsaved`, taken here under PLACE, so a lock, a put
/// back and the debounced save never save one move twice or a move put back), and unless it is
/// its saved place already. A move during the save is left unsaved for the next. Not on the main
/// thread.
fn save_moved(app: &AppHandle, plugin: &str) -> Result<(), String> {
    let _place = PLACE.lock().unwrap_or_else(|e| e.into_inner());
    let (placed, saved) = {
        let mut s = state(app);
        if !s.unsaved.remove(plugin) {
            return Ok(());
        }
        (
            s.placed.as_ref().map(|(m, _)| m.clone()),
            s.settings.places.get(plugin).copied(),
        )
    };
    let (Some(m), Some(w)) = (placed, app.get_webview_window(&kept_label(plugin))) else {
        return Ok(());
    };
    let saving = (|| {
        let (pos, size) = (
            w.outer_position().map_err(|e| e.to_string())?,
            w.outer_size().map_err(|e| e.to_string())?,
        );
        let at = console_geo::window_place(&m, (pos.x, pos.y), (size.width, size.height));
        if saved == Some(at) {
            return Ok(None);
        }
        let core = windows::core(app).ok_or("core is down")?;
        core.save_place(plugin, Some(at)).map(Some)
    })();
    match saving {
        Ok(Some(places)) => {
            set_places(&mut state(app), places);
            info!("scene: the kept {plugin} body's place saved");
            Ok(())
        }
        Ok(None) => Ok(()),
        Err(e) => {
            // Still the owner's move: the next save, or the lock, tries again. Only while the
            // body is still unlocked: one let go meanwhile (409) keeps no mark for later.
            let mut s = state(app);
            if s.unlocked.contains(plugin) {
                s.unsaved.insert(plugin.to_string());
            }
            Err(e)
        }
    }
}

/// What reconcile_kept does with the kept list (`have`) against what the answer wants (`want`,
/// wanted_kept) and the windows there are (`has_window`, by label): the entries whose window
/// is gone (core_ready closed every window, or a crash) are forgotten; those no longer wanted
/// (let go, the scene off or fallen back, the portal off) close; and the wanted portals with no
/// window yet open, in the answer's order. Pure.
#[derive(Debug, Default, PartialEq)]
struct KeptChanges {
    forget: Vec<String>,
    close: Vec<String>,
    open: Vec<String>,
}

fn kept_changes(
    have: &[OpenKept],
    want: &[String],
    has_window: impl Fn(&str) -> bool,
) -> KeptChanges {
    let mut c = KeptChanges::default();
    for k in have {
        if !has_window(&kept_label(&k.plugin)) {
            c.forget.push(k.plugin.clone());
        } else if !want.contains(&k.plugin) {
            c.close.push(k.plugin.clone());
        }
    }
    for p in want {
        let tracked = have.iter().any(|k| k.plugin == *p) && !c.forget.contains(p);
        if !tracked && !has_window(&kept_label(p)) {
            c.open.push(p.clone());
        }
    }
    c
}

/// Brings the kept windows in step with the list (apply, not on the main thread), as
/// kept_changes says: one let go, or no longer wanted (the scene off or fallen back), closes and
/// its token goes with it; one wanted opens with its portal's own token, owned by the scene
/// window, in the place `kept`. A label that already has a window (a focus view still closing)
/// opens nothing beside it.
fn reconcile_kept(app: &AppHandle) {
    let _kept = kept_lock();
    let (want, have) = {
        let s = state(app);
        (wanted_kept(&s), s.kept.clone())
    };
    let changes = kept_changes(&have, &want, |label| {
        app.get_webview_window(label).is_some()
    });
    // Entries change in place, never from this snapshot: a size fitted meanwhile is kept.
    let mut gone = changes.forget;
    for k in have.iter().filter(|k| changes.close.contains(&k.plugin)) {
        let label = kept_label(&k.plugin);
        let Some(w) = app.get_webview_window(&label) else {
            gone.push(k.plugin.clone());
            continue;
        };
        windows::close_and_wait(app, vec![w]);
        if app.get_webview_window(&label).is_some() {
            stuck_kept(app, &label, k);
        } else {
            gone.push(k.plugin.clone());
            info!("scene: the kept {} body closed", k.plugin);
        }
    }
    {
        let mut s = state(app);
        s.kept.retain(|k| !gone.contains(&k.plugin));
        for p in &gone {
            lock_again(&mut s, p);
        }
    }
    let core = windows::core(app);
    let owner = app.get_webview_window(SCENE);
    for plugin in &changes.open {
        let label = kept_label(plugin);
        // A window with its label since (a focus view opening) keeps it.
        if app.get_webview_window(&label).is_some() {
            continue;
        }
        let (Some(core), Some(owner)) = (core.as_ref(), owner.as_ref()) else {
            break;
        };
        {
            // Kept before the window exists, so its first fit is a kept body's, never a widget's;
            // in the same lock as the focus check, so a focus view opening now keeps its label.
            let mut s = state(app);
            if s.focus.as_deref() == Some(plugin.as_str())
                || s.kept.iter().any(|k| &k.plugin == plugin)
            {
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
                    let _ = AsRef::<tauri::Webview>::as_ref(&w)
                        .set_background_color(Some(CONSOLE_SURFACE));
                    // The owner's drags (#949): owner_moved saves the ones it should.
                    let (a, p) = (app.clone(), plugin.clone());
                    w.on_window_event(move |e| {
                        if let WindowEvent::Moved(_) = e {
                            owner_moved(&a, &p);
                        }
                    });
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
    // In core's order, the stuck ones last: flow_kept places them in this order.
    let mut s = state(app);
    let kept = std::mem::take(&mut s.kept);
    s.kept = in_answer_order(kept, &want);
}

/// A kept body fitted itself (windows.rs, fit), or was locked or put back: the scene is placed
/// again, since its block moves the tiles and the other bodies (place_blocks). While a move runs,
/// once it is over, so a fit never fights the stepper (ADR-0069, decision 8). Any thread but the
/// main one.
pub fn flow_kept(app: &AppHandle) {
    {
        let mut s = state(app);
        if s.moving.is_some() {
            s.flow_after_move = true;
            return;
        }
    }
    apply(app);
}

/// A kept window that did not close when asked: it stays tracked, so no second one opens with
/// its label, and its token is revoked now, so a page left behind can reach nothing.
fn stuck_kept(app: &AppHandle, label: &str, k: &OpenKept) {
    let revoked = k
        .token
        .as_ref()
        .map(|t| windows::revoke_early(app, std::slice::from_ref(t)))
        .unwrap_or_default();
    error!(
        "scene: the kept window {label} did not close; it stays tracked ({})",
        windows::revoked_words(&revoked)
    );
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
    let mut s = state(app);
    s.kept = left;
    // Every body opened again starts locked.
    s.unlocked.clear();
    s.dragged.clear();
    s.moves.clear();
    s.unsaved.clear();
}

/// A kept window whose browser process went (windows.rs, reopen, with the window `crashed` was
/// then): it closes, and the apply after opens it again as a kept body with a fresh token, never
/// as a plain widget; past REOPENS_MAX within REOPENS_WITHIN it stays closed (#757). Not on the
/// main thread.
pub fn reopen_kept(app: &AppHandle, label: &str, crashed: Hwnd) {
    {
        let _kept = kept_lock();
        let Some(w) = app.get_webview_window(label).filter(|w| hwnd(w) == crashed) else {
            return;
        };
        // Past the limit the list no longer wants it (wanted_kept): it stays closed (#757).
        if !state(app).crashed(label, Instant::now()) {
            give_up(label);
        }
        windows::close_and_wait(app, vec![w]);
        let plugin = label.trim_start_matches(WIDGET_PREFIX);
        // Read first: stuck_kept asks core, never with the state's lock held.
        let kept = state(app).kept.iter().find(|k| k.plugin == plugin).cloned();
        if app.get_webview_window(label).is_none() {
            let mut s = state(app);
            s.kept.retain(|k| k.plugin != plugin);
            // Its page comes back locked, and so does the shell's record of it.
            lock_again(&mut s, plugin);
        } else if let Some(k) = kept {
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

pub fn instance(app: &AppHandle) -> u64 {
    state(app).instance
}

pub fn placed(app: &AppHandle) -> Option<(Monitor, ScenePlan)> {
    state(app).placed.clone()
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

/// The console's parts as placed now (#695); None before the scene is placed.
pub fn console(app: &AppHandle) -> Option<ConsoleParts> {
    state(app).console.clone()
}

/// The tiles core's answer asks for, the tiles drawn now and the views behind the last one's
/// switcher (the self-test, #729).
pub fn tiles_drawn(app: &AppHandle) -> (usize, usize, usize) {
    let s = state(app);
    let shown = s.console.as_ref().map_or(0, |c| c.tiles.len());
    let switched = s.placed.as_ref().map_or(0, |(_, plan)| plan.switched);
    (s.settings.slots, shown, switched)
}

/// The bodies core's answer keeps open now (wanted_kept), and those placed beside the console, in
/// the order flow_kept placed them (the self-test, #729).
pub fn kept_drawn(app: &AppHandle) -> (Vec<String>, Vec<String>) {
    let s = state(app);
    let placed = s
        .kept
        .iter()
        .filter(|k| k.shown)
        .map(|k| k.plugin.clone())
        .collect();
    (wanted_kept(&s), placed)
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
/// slots).
pub fn read_settings(app: &AppHandle) {
    if let Some(core) = windows::core(app)
        && let Ok(read) = core.layout()
    {
        state(app).settings = read.scene;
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

/// Opens the focus view for a portal, or closes it (`plugin: null`); `keyboard` when Enter on a
/// row asked (request_focus says when that counts); `page` opens it straight in the grown console
/// (ADR-0069); `slot` from that tile, only for the portal the tile shows (#472).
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
/// to close the view once the mouse has left it and its row (#392). A yes or no, never where.
/// The window is a rectangle wherever it is.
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
    let (w, h) = (f64::from(size.width), f64::from(size.height));
    Ok(at.x >= x && at.y >= y && at.x < x + w && at.y < y + h)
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

/// Gives the prompt the focus (#695, #504, #974): never gives it back, and only while the scene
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

    #[test]
    fn the_hub_from_outside_takes_back_an_early_loss_and_leaves_on_a_later_one() {
        let ms = Duration::from_millis;
        // The taskbar or the ending second launch took the activation right after (#1453).
        assert_eq!(after_loss(ms(15), false), AfterLoss::TakesBack);
        assert_eq!(after_loss(ms(850), false), AfterLoss::TakesBack);
        // Once it settled, a loss is the owner clicking away.
        assert_eq!(after_loss(HUB_SETTLE, false), AfterLoss::Leaves);
        assert_eq!(after_loss(ms(60_000), false), AfterLoss::Leaves);
        // A tray click's press took it and its release brought the hub forward again: it stays.
        assert_eq!(after_loss(ms(60_000), true), AfterLoss::Stays);
        assert_eq!(after_loss(ms(15), true), AfterLoss::Stays);
    }

    #[test]
    fn each_fall_back_opens_the_hub_with_its_code_and_no_widget_window() {
        // The scene is still marked on here, so only the fall back keeps the bodies and cards shut.
        let at = |why: FallBack| why.hub_address();
        assert_eq!(at(FallBack::Window), "hub.html#/?desktop=window");
        assert_eq!(at(FallBack::Ready), "hub.html#/?desktop=ready");
        assert_eq!(at(FallBack::Renderer), "hub.html#/?desktop=renderer");
        // Each address is the hub's page, never a widget's; the run that fell back keeps its
        // address for a hub reopened later, and wants no kept body or card.
        for why in [FallBack::Window, FallBack::Ready, FallBack::Renderer] {
            assert!(at(why).starts_with("hub.html#/") && !at(why).contains("widget"));
            let s = State {
                on: true,
                fell_back: Some(why),
                settings: SceneSettings {
                    kept: vec!["example".into()],
                    slot_portals: vec![Some("example".into())],
                    slot_cards: vec![Some("tally".into())],
                    ..SceneSettings::default()
                },
                ..State::default()
            };
            assert_eq!(s.fell_back.map(FallBack::hub_address), Some(at(why)));
            // The same scene not fallen back wants both.
            let up = State {
                fell_back: None,
                settings: s.settings.clone(),
                on: true,
                ..State::default()
            };
            assert!(!wanted_kept(&up).is_empty() && wanted_cards(&up, 1)[0].is_some());
            assert!(wanted_kept(&s).is_empty() && wanted_cards(&s, 3).iter().all(Option::is_none));
        }
    }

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
            ..SceneSettings::default()
        };
        let both = [monitor("main", true, 0), monitor("zorbulon", false, 2560)];
        let (m, plan, console, _) = place_for(&settings, &both, false, None, &[1; 3], &[]).unwrap();
        assert_eq!(m.key, "zorbulon");
        // The console, closed: the strip alone, 880 wide, 24 px in from the left, 8 px over the
        // prompt's row, which is 24 px in from the bottom (#974).
        let p = console.panel;
        assert_eq!([p.x, p.y, p.width, p.height], [24.0, 1272.0, 880.0, 44.0]);
        let r = console.prompt;
        assert_eq!([r.x, r.y, r.width, r.height], [24.0, 1324.0, 880.0, 44.0]);
        assert!(!console.open && plan.orbs.is_empty() && plan.labels.is_empty());
        let (m, ..) = place_for(&settings, &both[..1], false, None, &[], &[]).unwrap();
        assert_eq!(m.key, "main");
        assert!(place_for(&settings, &[], false, None, &[], &[]).is_none());
    }

    fn console_state(open: bool, focus: Option<&str>, place: FocusPlace) -> State {
        let settings = SceneSettings {
            slots: 3,
            ..SceneSettings::default()
        };
        let grown = (place == FocusPlace::Grown).then_some((1200.0, 800.0));
        let (m, plan, console, _) = place_for(
            &settings,
            &[monitor("main", true, 0)],
            open,
            grown,
            &[1; 3],
            &[],
        )
        .unwrap();
        State {
            placed: Some((m, plan)),
            console: Some(console),
            console_open: open,
            focus: focus.map(String::from),
            place,
            ..State::default()
        }
    }

    #[test]
    fn the_rects_answer_the_consoles_keys_with_no_door_part_and_no_focus_in_ring() {
        let s = console_state(true, Some("example"), FocusPlace::Pane);
        let v = rects(&s);
        let mut keys: Vec<&str> = v.as_object().unwrap().keys().map(String::as_str).collect();
        keys.sort_unstable();
        assert_eq!(
            keys,
            [
                "collection",
                "collectionOpen",
                "console",
                "entered",
                "focus",
                "focusFromSlot",
                "focusOpen",
                "focusPlace",
                "focusSide",
                "focusSlot",
                "gate",
                "hubOpen",
                "interior",
                "labels",
                "motion",
                "orbs",
                "screen",
                "slots",
                "style",
                "switched",
                "zone",
            ]
        );
        assert_eq!(v["style"], "console");
        assert_eq!(v["door"], Value::Null);
        assert_eq!(v["focusInRing"], Value::Null);
        assert_eq!(
            (&v["focusOpen"], &v["focusPlace"]),
            (&json!("example"), &json!("pane"))
        );
        // No orbs and no labels; the collection's place is the stage's, and never open.
        assert_eq!((&v["orbs"], &v["labels"]), (&json!([]), &json!([])));
        assert_eq!(v["collection"], v["focus"]);
        assert_eq!(v["collectionOpen"], false);
        assert_eq!(rects(&State::default()), Value::Null);
    }

    #[test]
    fn a_body_from_the_rail_a_tile_or_the_command_bar_opens_in_the_pane_whatever_its_width() {
        let s = console_state(true, None, FocusPlace::Stage);
        let pane = s.console.as_ref().unwrap().pane;
        let plan = &s.placed.as_ref().unwrap().1;
        // The rail and the prompt ask with no slot, a tile with its own: each in the pane. Only
        // before the console is placed does a body open on the stage, or under its slot.
        for slot in [None, Some(0), Some(2)] {
            assert_eq!(home(true, slot), FocusPlace::Pane, "{slot:?}");
        }
        assert_eq!(home(false, None), FocusPlace::Stage);
        assert_eq!(home(false, Some(1)), FocusPlace::Slot(1));
        assert_eq!(FocusPlace::Pane.rect(plan), pane);
        // A body as wide as the pane (655) fits it; a wider one is wider, and stays, fitted in
        // place (fitted_in_place).
        assert_eq!(pane.width, 655.0);
        let room = pane_window_width(&s.placed.as_ref().unwrap().0, &pane);
        assert_eq!(room, 655.0);
        assert!(!wider_than_pane(655.0, room));
        assert!(!wider_than_pane(655.5, room));
        assert!(wider_than_pane(656.0, room));
        assert!(wider_than_pane(720.0, room));
        // The pane window is whole physical pixels: at 125% and 150% 655.2 and 655.33 logical, so
        // a page that fills it rounds its measure up to 656, which fits, and 657 does not; at
        // 175% 654.86, so it measures 655, which fits, and 656 does not.
        for (scale, px, fills) in [(1.25, 819, 656.0), (1.5, 983, 656.0), (1.75, 1146, 655.0)] {
            let m = Monitor {
                scale,
                ..monitor("main", true, 0)
            };
            assert_eq!(geo::scene_physical(&m, &pane).width, px);
            let room = pane_window_width(&m, &pane);
            assert_eq!(room.ceil(), fills, "{scale}: {room}");
            assert!(!wider_than_pane(fills, room), "{scale}");
            assert!(wider_than_pane(fills + 1.0, room), "{scale}");
        }
        assert_eq!(FocusPlace::Stage.rect(plan), plan.focus);
        // The words a page can hear for a body's place.
        let words = [FocusPlace::Pane, FocusPlace::Stage, FocusPlace::Grown]
            .map(FocusPlace::word)
            .to_vec();
        assert_eq!(words, ["pane", "stage", "grown"]);
    }

    #[test]
    fn the_expand_control_grows_the_console_around_the_body_and_shrinking_sinks_it_back() {
        use FocusPlace::{Grown, Pane, Slot, Stage};
        // Only between the pane and the grown console; a body elsewhere stays where it is.
        assert_eq!(grown_move(Pane, true), Some(Grown));
        assert_eq!(grown_move(Grown, false), Some(Pane));
        for (from, grow) in [(Pane, false), (Grown, true), (Stage, true), (Slot(0), true)] {
            assert_eq!(grown_move(from, grow), None, "{from:?} {grow}");
        }
        // The pane its wide layout asks for, from core's sizes; with none, the pane's own size,
        // which grows nothing.
        let mut settings = SceneSettings::default();
        assert_eq!(wide_of(&settings, "zorbulon"), (656.0, 632.0));
        settings.portal_sizes.insert(
            "zorbulon".into(),
            crate::core_api::PortalSize {
                compact: 400.0,
                wide: (1200.0, 800.0),
                tile: 2,
            },
        );
        assert_eq!(wide_of(&settings, "zorbulon"), (1200.0, 800.0));
        // Grown, the body's rect is the grown pane, the rects say so, and the same body shrunk
        // is back at the open console's pane; the prompt's row keeps its foot and is as wide as
        // the panel (#1295).
        let grown = console_state(true, Some("zorbulon"), Grown);
        let open = console_state(true, Some("zorbulon"), Pane);
        let (g, o) = (
            grown.console.clone().unwrap(),
            open.console.clone().unwrap(),
        );
        let plan = &grown.placed.as_ref().unwrap().1;
        assert_eq!(Grown.rect(plan), g.pane);
        assert!(g.grown && !o.grown);
        assert!(g.pane.width > o.pane.width && g.pane.height > o.pane.height);
        assert_eq!((g.panel.x, g.panel.bottom()), (o.panel.x, o.panel.bottom()));
        assert_eq!((g.prompt.x, g.prompt.right()), (g.panel.x, g.panel.right()));
        assert_eq!((o.prompt.x, o.prompt.right()), (o.panel.x, o.panel.right()));
        assert_eq!(
            (g.prompt.bottom(), g.prompt.height),
            (o.prompt.bottom(), o.prompt.height)
        );
        assert_eq!(Pane.rect(&open.placed.as_ref().unwrap().1), o.pane);
        let v = rects(&grown);
        assert_eq!(v["focusPlace"], "grown");
        assert_eq!(v["console"]["grown"], true);
        assert_eq!(v["console"]["pane"], rect(&g.pane));
        assert_eq!(v["console"]["prompt"], rect(&g.prompt));
        assert_eq!(v["interior"], v["console"]["pane"]);
        assert_eq!(rects(&open)["console"]["grown"], false);
        // The hub screen stays the open console's: growing never moves it.
        assert_eq!(plan.screen, open.placed.as_ref().unwrap().1.screen);
    }

    #[test]
    fn a_body_that_fills_the_pane_is_not_wider_at_100_125_or_150_percent() {
        let pane = console_state(true, None, FocusPlace::Pane)
            .console
            .unwrap()
            .pane;
        for (scale, px) in [(1.0, 655), (1.25, 819), (1.5, 983)] {
            let m = Monitor {
                scale,
                ..monitor("main", true, 0)
            };
            assert_eq!(geo::scene_physical(&m, &pane).width, px);
            // The page's window is the pane's: it measures that width rounded up (shell.ts).
            let room = pane_window_width(&m, &pane);
            let fills = room.ceil();
            assert!(!wider_in_pane(fills, Some(room), room), "{scale}");
            assert!(!wider_in_pane(fills, None, room), "{scale}");
            assert!(wider_in_pane(fills + 1.0, Some(room), room), "{scale}");
        }
        // The owner's log: the gate monitor at 150% went to sleep, and the pane window, moved to
        // the 100% one, laid its page out 983 wide. Filling its window, it is not wider; a body
        // wider than that window is.
        let at_150 = pane_window_width(
            &Monitor {
                scale: 1.5,
                ..monitor("main", true, 0)
            },
            &pane,
        );
        assert!(!wider_in_pane(983.0, Some(983.0), at_150));
        assert!(wider_in_pane(1222.0, Some(983.0), at_150));
        // Measured before its window reached the pane (320 wide): wider than the pane, or not.
        assert!(!wider_in_pane(500.0, Some(320.0), at_150));
        assert!(wider_in_pane(700.0, Some(320.0), at_150));
    }

    #[test]
    fn a_body_wider_than_the_pane_stays_and_the_log_names_its_window_and_width_once() {
        let mut s = console_state(true, Some("zorbulon"), FocusPlace::Pane);
        let room = pane_window_width(
            &Monitor {
                scale: 1.5,
                ..monitor("main", true, 0)
            },
            &s.console.as_ref().unwrap().pane,
        );
        // A synthetic body 1222 wide in its 655.33 pane: fitted in place, its label and sizes.
        assert_eq!(
            fitted_in_place("w-zorbulon", 1222.0, Some(room), room).as_deref(),
            Some("w-zorbulon measured 1222 px, wider than the pane (655.33 px): fitted in place")
        );
        assert_eq!(fitted_in_place("w-zorbulon", 656.0, Some(room), room), None);
        // Once per open, for the open body in the pane only; it stays in the pane.
        assert!(!s.claim_wide_note("w-quibble"));
        assert!(s.claim_wide_note("w-zorbulon"));
        assert!(!s.claim_wide_note("w-zorbulon"));
        assert_eq!(s.place, FocusPlace::Pane);
        // Grown it is still the console's: its line too. On the stage the pane says nothing.
        let mut grown = console_state(true, Some("zorbulon"), FocusPlace::Grown);
        assert!(grown.claim_wide_note("w-zorbulon"));
        let mut staged = console_state(true, Some("zorbulon"), FocusPlace::Stage);
        assert!(!staged.claim_wide_note("w-zorbulon"));
        // Nothing open: no place.
        let none = State {
            focus: None,
            ..console_state(true, None, FocusPlace::Grown)
        };
        assert_eq!(rects(&none)["focusPlace"], Value::Null);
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
    fn a_body_under_a_slot_has_that_slots_cap_and_the_page_hears_which() {
        let s = console_state(true, Some("example"), FocusPlace::Slot(1));
        let plan = s.placed.as_ref().map(|(_, p)| p.clone()).unwrap();
        assert_eq!(FocusPlace::Slot(1).rect(&plan), plan.slot_bodies[1]);
        // A slot the rail no longer has: the stage's rect, never a panic.
        assert_eq!(FocusPlace::Slot(9).rect(&plan), plan.focus);
        let work = s.placed.as_ref().map(|(m, _)| geo::scene_work(m)).unwrap();
        assert_eq!(
            FocusPlace::Slot(9).rect_for(&plan, &work, 400.0),
            plan.focus
        );
        assert_eq!(FocusPlace::Stage.rect_for(&plan, &work, 400.0), plan.focus);
        let v = rects(&s);
        assert_eq!(v["focusPlace"], "slot");
        assert_eq!(v["focusSlot"], 1);
        assert_eq!(v["focusFromSlot"], true);
        let elsewhere = console_state(true, Some("example"), FocusPlace::Stage);
        assert_eq!(rects(&elsewhere)["focusSlot"], Value::Null);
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
            [
                "body", "grown", "open", "pane", "panel", "prompt", "rail", "strip", "tiles"
            ]
        );
        assert_eq!((&c["open"], &c["grown"]), (&json!(false), &json!(false)));
        assert_eq!(c["panel"]["height"], 44.0);
        assert_eq!(c["tiles"].as_array().map(Vec::len), Some(3));
        // The prompt's row (#974), in the same pixels as the panel: under it, the console's width.
        assert_eq!(
            c["prompt"],
            json!({ "x": 24.0, "y": 1324.0, "width": 880.0, "height": 44.0 })
        );
        // No orbs and no labels; a body's rect in the gate is the pane.
        assert_eq!(shut["orbs"], json!([]));
        assert_eq!(shut["interior"], c["pane"]);
        // Open: the panel and the tiles move, the open state's parts and the stage do not.
        let open = rects(&console_state(true, None, FocusPlace::Stage));
        let o = &open["console"];
        assert_eq!(o["open"], true);
        assert_eq!(o["panel"]["height"], 676.0);
        assert_ne!(o["tiles"], c["tiles"]);
        for part in ["strip", "body", "rail", "pane", "prompt"] {
            assert_eq!(o[part], c[part], "{part}");
        }
        assert_eq!(open["focus"], shut["focus"]);
        assert_eq!(open["screen"], shut["screen"]);
    }

    #[test]
    fn a_body_in_the_pane_has_the_panes_rect() {
        let s = console_state(true, Some("example"), FocusPlace::Pane);
        let plan = s.placed.as_ref().map(|(_, p)| p.clone()).unwrap();
        let pane = s.console.as_ref().unwrap().pane;
        assert_eq!(FocusPlace::Pane.rect(&plan), pane);
        let work = s.placed.as_ref().map(|(m, _)| geo::scene_work(m)).unwrap();
        assert_eq!(FocusPlace::Pane.rect_for(&plan, &work, 300.0), pane);
        let v = rects(&s);
        assert_eq!(v["focusPlace"], "pane");
    }
    #[test]
    fn the_strip_gives_the_prompt_the_focus_only_while_the_scene_has_the_foreground() {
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

    #[test]
    fn alt_f4_closes_the_open_body_or_leaves_the_hub_and_never_takes_the_desktop() {
        use OwnerClose::{CloseBody, Leave, Stay};
        // The scene window, a slot window and a kept body stay: nothing would bring them back.
        assert_eq!(owner_close(SCENE, Some("example"), false), Some(Stay));
        assert_eq!(owner_close("s-0", None, false), Some(Stay));
        assert_eq!(
            owner_close("w-gratitude", Some("example"), false),
            Some(Stay)
        );
        // The open body closes through the scene, so its portal is not left marked open.
        assert_eq!(
            owner_close("w-example", Some("example"), false),
            Some(CloseBody)
        );
        // The prompt stays: it is there whenever the console is (#974).
        assert_eq!(owner_close(crate::bar::BAR, None, false), Some(Stay));
        // The scene's hub leaves; the plain hub and the box close as any window.
        assert_eq!(owner_close(HUB, None, true), Some(Leave));
        assert_eq!(owner_close(HUB, Some("example"), false), None);
        assert_eq!(owner_close(crate::finding::FINDING, None, false), None);
    }

    #[test]
    fn the_prompt_is_wanted_whenever_the_scene_is_on_and_not_after_a_fall_back() {
        let on = State {
            on: true,
            ..State::default()
        };
        assert!(prompt_wanted(&on));
        // Off (core_ready opening it, or closed), fallen back, or crashed too often: none, until
        // the scene opens again (open_now clears given_up).
        assert!(!prompt_wanted(&State::default()));
        let fell = State {
            fell_back: Some(FallBack::Renderer),
            ..State {
                on: true,
                ..State::default()
            }
        };
        assert!(!prompt_wanted(&fell));
        let mut crashed = State {
            on: true,
            ..State::default()
        };
        let t0 = Instant::now();
        for s in 0..=REOPENS_MAX as u64 {
            crashed.crashed(crate::bar::BAR, t0 + Duration::from_secs(s));
        }
        assert!(!prompt_wanted(&crashed));
        crashed.given_up.clear();
        assert!(prompt_wanted(&crashed));
    }

    // Bodies kept open (#700).

    fn console_scene(kept: &[&str]) -> State {
        State {
            on: true,
            settings: SceneSettings {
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
        // A scene that is off or fell back: none, the list saved.
        for s in [
            State {
                on: false,
                ..console_scene(&["zorbulon"])
            },
            State {
                fell_back: Some(FallBack::Renderer),
                ..console_scene(&["zorbulon"])
            },
        ] {
            assert!(wanted_kept(&s).is_empty());
        }
        // Back on: the same list again.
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
    }

    #[test]
    fn seven_kept_sizes_place_six_bodies_in_the_answers_order_inside_and_overlapping_nothing() {
        // Synthetic portals, in core's answer's order (the portal order); seven, past the cap.
        let ids = ["zeta", "alpha", "mu", "beta", "omega", "gamma", "delta"];
        let sizes = [
            (480.0, 360.0),
            (400.0, 300.0),
            (656.0, 632.0),
            (320.0, 200.0),
            (600.0, 400.0),
            (240.0, 160.0),
            (500.0, 500.0),
        ];
        let mut s = console_state(true, None, FocusPlace::Stage);
        s.on = true;
        s.settings.kept = ids.map(String::from).to_vec();
        let want = wanted_kept(&s);
        assert_eq!(want, ids[..6]);
        // The windows opened in another order, the seventh's stuck from before: the list is kept
        // in the answer's order, the stuck one last, and flow_kept places the six in it.
        let open: Vec<OpenKept> = [6, 3, 0, 5, 1, 4, 2]
            .iter()
            .map(|&i| OpenKept {
                plugin: ids[i].into(),
                size: Some(sizes[i]),
                shown: false,
                token: None,
            })
            .collect();
        let mut items = in_answer_order(open, &want);
        let order: Vec<&str> = items.iter().map(|k| k.plugin.as_str()).collect();
        assert_eq!(order, ids);
        items.retain(|k| want.contains(&k.plugin));
        let at = kept_by_grid(&s, &items);
        let (m, plan) = s.placed.as_ref().unwrap();
        let (work, console) = (geo::scene_work(m), s.console.as_ref().unwrap());
        assert_eq!(at.len(), 6);
        // The first on the floor in the columns beside the console, two columns wide, as tall
        // as whole rows of 88 hold its 360.
        assert_eq!(
            at[0].map(|r| [r.x, r.y, r.width, r.height]),
            Some([912.0, 936.0, 584.0, 432.0])
        );
        let shown: Vec<LRect> = at.iter().flatten().copied().collect();
        for (i, r) in shown.iter().enumerate() {
            assert!(r.inside(&work), "{r:?}");
            for t in [console.panel, console.prompt, plan.zone] {
                assert!(!r.intersects(&t), "{r:?} over {t:?}");
            }
            for o in &shown[i + 1..] {
                assert!(!r.intersects(o), "{r:?} and {o:?}");
            }
        }
    }

    /// Where the grid puts `items` beside the console `s` has (apply's placement, from the same
    /// settings, with no tile).
    fn kept_by_grid(s: &State, items: &[OpenKept]) -> Vec<Option<LRect>> {
        let bodies = kept_bodies(&s.settings, items, &s.unlocked, &HashMap::new());
        let monitors = [monitor("main", true, 0)];
        let placed = place_for(&s.settings, &monitors, s.console_open, None, &[], &bodies);
        placed.unwrap().3
    }

    #[test]
    fn a_kept_body_is_as_wide_as_its_portal_declares_and_as_tall_as_its_page_fitted() {
        let mut settings = SceneSettings::default();
        let sized = |compact, tile| crate::core_api::PortalSize {
            compact,
            wide: (656.0, 632.0),
            tile,
        };
        settings
            .portal_sizes
            .insert("zorbulon".into(), sized(640.0, 2));
        settings
            .portal_sizes
            .insert("quibble".into(), sized(320.0, 1));
        settings.sizes.insert("wobble".into(), (1280.0, 1000.0));
        settings.places.insert("gizmo".into(), (100.0, 50.0));
        let item = |p: &str, size: Option<(f64, f64)>| OpenKept {
            size,
            ..open_kept(p)
        };
        let items = [
            item("zorbulon", Some((300.0, 250.0))),
            item("quibble", Some((900.0, 250.0))),
            item("wobble", Some((300.0, 250.0))),
            item("gizmo", Some((300.0, 250.0))),
            item("flimflam", None),
            item("sprocket", Some((300.0, 250.0))),
        ];
        let unlocked: HashSet<String> = ["sprocket".to_string()].into();
        let free_at: HashMap<String, (f64, f64)> = [("sprocket".to_string(), (60.0, 70.0))].into();
        let b = kept_bodies(&settings, &items, &unlocked, &free_at);
        let parts = |i: usize| (b[i].0.size, b[i].1, b[i].2);
        // Flowing: its declared compact width (whatever its page measured), else its own kept
        // width, as tall as its page fitted.
        assert_eq!(parts(0), ((640.0, 250.0), None, false));
        assert_eq!(parts(1), ((320.0, 250.0), None, false));
        assert_eq!(parts(2), ((1280.0, 250.0), None, false));
        assert_eq!(b[2].0.max, Some((1280.0, 1000.0)));
        // Placed: its page's own size at its place; unlocked: where it is, never flowed.
        assert_eq!(parts(3), ((300.0, 250.0), Some((100.0, 50.0)), true));
        assert_eq!(parts(5), ((300.0, 250.0), Some((60.0, 70.0)), true));
        // Not fitted yet: no size, so no room.
        assert_eq!(parts(4).0, (0.0, 0.0));
        // Each slot's tile is its portal's span; an empty slot or an unknown portal is one wide.
        let mut settings = settings.clone();
        settings.slots = 4;
        let portals = [
            Some("zorbulon".to_string()),
            None,
            Some("quibble".into()),
            Some("unknown".into()),
        ];
        assert_eq!(tile_spans(&settings, &portals), [2, 1, 1, 1]);
        settings.slots = 20;
        assert_eq!(tile_spans(&settings, &portals).len(), MAX_TILES);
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
        // With the scene off or fallen back: refused.
        let off = State {
            on: false,
            kept: vec![open_kept("zorbulon")],
            ..console_scene(&["zorbulon"])
        };
        assert!(keep_allowed(&off, "zorbulon").is_err());
        let fell = State {
            fell_back: Some(FallBack::Renderer),
            kept: vec![open_kept("zorbulon")],
            ..console_scene(&["zorbulon"])
        };
        assert!(keep_allowed(&fell, "zorbulon").is_err());
    }

    // Crashes in a row (#757).

    #[test]
    fn a_fourth_crash_inside_a_minute_does_not_reopen_and_the_window_stays_closed() {
        let t0 = Instant::now();
        let at = |s: u64| t0 + Duration::from_secs(s);
        let mut history = Vec::new();
        let reopens: Vec<bool> = [0, 10, 20, 30]
            .map(|s| may_reopen(&mut history, at(s), REOPENS_MAX, REOPENS_WITHIN))
            .into();
        assert_eq!(reopens, [true, true, true, false]);
        // The scene window's browser process (browser_exited): it reopens after the first exit,
        // and the second within a minute falls back to the hub instead.
        let mut scene = Vec::new();
        let exits: Vec<bool> = [0, 30, 45]
            .map(|s| may_reopen(&mut scene, at(s), 1, CRASHES_WITHIN))
            .into();
        assert_eq!(exits, [true, false, false]);
        // A slot window and a kept body that crash a fourth time: neither is wanted any more,
        // the other slot and body still are, and both come back when the scene opens again.
        let mut s = console_scene(&["zorbulon", "example"]);
        s.settings.slot_portals = vec![Some("zorbulon".into()), Some("example".into())];
        s.settings.slot_cards = vec![Some("tally".into()), Some("tally".into())];
        for label in ["s-0", "w-zorbulon"] {
            let crashes: Vec<bool> = [0, 10, 20, 30].map(|t| s.crashed(label, at(t))).into();
            assert_eq!(crashes, [true, true, true, false], "{label}");
        }
        assert_eq!(
            wanted_cards(&s, 2),
            [None, Some(("example".into(), "tally".into()))]
        );
        assert_eq!(wanted_kept(&s), ["example"]);
        s.given_up.clear();
        assert!(wanted_cards(&s, 2).iter().all(Option::is_some));
        assert_eq!(wanted_kept(&s), ["zorbulon", "example"]);
    }

    #[test]
    fn crashes_spread_over_more_than_a_minute_still_reopen() {
        let t0 = Instant::now();
        let mut history = Vec::new();
        // Every 25 s for two minutes, and 21 s apart (the fourth is 63 s after the first).
        for gap in [25, 21] {
            history.clear();
            for n in 0..6 {
                let now = t0 + Duration::from_secs(gap * n);
                assert!(
                    may_reopen(&mut history, now, REOPENS_MAX, REOPENS_WITHIN),
                    "crash {n}, {gap} s apart"
                );
            }
        }
        // The scene window's browser process going once in a minute or less often: it reopens.
        let mut scene = Vec::new();
        for s in [0, 61, 122] {
            let now = t0 + Duration::from_secs(s);
            assert!(
                may_reopen(&mut scene, now, 1, CRASHES_WITHIN),
                "exit at {s} s"
            );
        }
    }

    // Bodies kept open (#742): the tests #700 left open.

    #[test]
    fn widget_keep_acts_on_its_own_portal_only_and_is_refused_elsewhere_and_at_the_cap() {
        // widget_keep (windows.rs) names no portal: the shell acts on the calling window's
        // own, read from its label, and on nothing else.
        let five = ["alpha", "beta", "gamma", "delta", "epsilon"];
        let mut s = State {
            focus: Some("example".into()),
            place: FocusPlace::Pane,
            kept: five.iter().map(|p| open_kept(p)).collect(),
            ..console_scene(&five)
        };
        assert_eq!(
            keep_request(&s, "w-example", true),
            Ok(("example".into(), true))
        );
        assert_eq!(
            keep_request(&s, "w-alpha", false),
            Ok(("alpha".into(), false))
        );
        assert_eq!(
            keep_request(&s, "w-alpha", true),
            Ok(("alpha".into(), false))
        );
        // Not a body in the pane or a kept body: a plain widget window, the scene window, a
        // slot window, the hub, and a label with no portal in it.
        for label in ["w-quibble", "scene", "s-0", "hub", "w-", ""] {
            assert!(keep_request(&s, label, true).is_err(), "{label}");
            assert!(keep_request(&s, label, false).is_err(), "{label}");
        }
        // At six kept the shell refuses a seventh before core does; one of the six may still
        // let itself go, or ask again.
        s.settings.kept.push("zeta".into());
        s.kept.push(open_kept("zeta"));
        assert_eq!(s.settings.kept.len(), MAX_KEPT);
        assert_eq!(
            keep_request(&s, "w-example", true),
            Err("six bodies are already kept open".into())
        );
        assert_eq!(
            keep_request(&s, "w-zeta", false),
            Ok(("zeta".into(), false))
        );
        assert_eq!(keep_request(&s, "w-zeta", true), Ok(("zeta".into(), false)));
    }

    #[test]
    fn a_kept_window_saves_only_its_place_and_never_fits_past_its_cap() {
        // The widget commands the shell registers: no layout command (it went with ADR-0039);
        // lock, drag and unplace are a kept body's alone (#949, kept_body).
        let main = include_str!("main.rs");
        let registered: Vec<&str> = main
            .lines()
            .filter_map(|l| l.trim().strip_prefix("windows::widget_"))
            .map(|l| l.trim_end_matches(','))
            .collect();
        assert_eq!(
            registered,
            ["fit", "page", "keep", "lock", "drag", "unplace"]
        );
        // Its size is kept in the shell alone (kept_fitted): the shell's calls into core
        // (core_api.rs) carry no window size; the layout writes about a kept body are the `kept`
        // route and its place.
        let core_api = include_str!("core_api.rs");
        for route in ["/size", "/position", "/geometry"] {
            assert!(!core_api.contains(route), "{route}");
        }
        assert!(core_api.contains("\"/v1/layout/{widget}/kept/place\""));
        let mut s = console_state(true, None, FocusPlace::Stage);
        assert_eq!(kept_size(&s, "zorbulon", (2000.0, 2000.0)), (656.0, 632.0));
        assert_eq!(kept_size(&s, "zorbulon", (300.0, 200.0)), (300.0, 200.0));
        assert_eq!(kept_size(&s, "zorbulon", (700.0, 100.0)), (656.0, 100.0));
        // A portal with its own kept size (#949) is capped there instead, read after its fit too.
        s.settings.sizes.insert("zorbulon".into(), (1280.0, 1000.0));
        assert_eq!(
            kept_size(&s, "zorbulon", (2000.0, 2000.0)),
            (1280.0, 1000.0)
        );
        assert_eq!(kept_size(&s, "example", (2000.0, 2000.0)), (656.0, 632.0));
        // Placed, it is never larger either, whatever the page asked; flowing, its block is the
        // whole columns and rows that hold that cap (a 632 cap: eight rows of 88, less a gutter).
        for (plugin, cap, block) in [
            ("example", (656.0, 632.0), (584.0, 696.0)),
            ("zorbulon", (1280.0, 1000.0), (1472.0, 1048.0)),
        ] {
            let item = OpenKept {
                size: Some((2000.0, 2000.0)),
                ..open_kept(plugin)
            };
            for place in [None, Some((40.0, 40.0))] {
                let mut s = State {
                    settings: s.settings.clone(),
                    console_open: true,
                    ..State::default()
                };
                if let Some(at) = place {
                    s.settings.places.insert(plugin.into(), at);
                }
                let r = kept_by_grid(&s, std::slice::from_ref(&item))[0];
                let want = if place.is_some() { cap } else { block };
                assert_eq!(
                    r.map(|r| (r.width, r.height)),
                    Some(want),
                    "{plugin} at {place:?}"
                );
            }
        }
    }

    #[test]
    fn only_a_kept_body_may_lock_drag_or_unplace_itself_and_drag_only_while_unlocked() {
        let mut s = State {
            focus: Some("example".into()),
            place: FocusPlace::Pane,
            kept: vec![open_kept("zorbulon")],
            ..console_scene(&["zorbulon"])
        };
        // Its own portal, from its label, and nothing else.
        assert_eq!(kept_body(&s, "w-zorbulon"), Ok("zorbulon".into()));
        // The body in the pane, a plain widget window, the scene, a slot window, the hub and a
        // label with no portal: refused.
        for label in ["w-example", "w-quibble", "scene", "s-0", "hub", "w-", ""] {
            assert!(kept_body(&s, label).is_err(), "{label}");
            assert!(drag_request(&s, label).is_err(), "{label}");
        }
        // Locked (every body starts so): no drag. Unlocked: its own drag only.
        assert!(drag_request(&s, "w-zorbulon").is_err());
        s.unlocked.insert("zorbulon".into());
        assert_eq!(drag_request(&s, "w-zorbulon"), Ok("zorbulon".into()));
        // Locked again (a lock, or Put back): refused, and a move the owner made is no longer
        // waiting to be saved, so the flow's placement after is never saved as theirs.
        s.dragged.insert("zorbulon".into());
        s.unsaved.insert("zorbulon".into());
        s.moves.insert("zorbulon".into(), Instant::now());
        lock_again(&mut s, "zorbulon");
        assert!(drag_request(&s, "w-zorbulon").is_err());
        assert!(s.unlocked.is_empty() && s.dragged.is_empty());
        assert!(s.unsaved.is_empty() && s.moves.is_empty());
        let off = State { on: false, ..s };
        assert!(kept_body(&off, "w-zorbulon").is_err());
    }

    #[test]
    fn core_back_opens_the_kept_bodies_fresh_and_a_fall_back_or_a_portal_off_closes_them() {
        let have = vec![open_kept("zorbulon"), open_kept("example")];
        let both = vec!["zorbulon".to_string(), "example".to_string()];
        let all_there = |_: &str| true;
        let none_there = |_: &str| false;
        // Core gone: close_kept closes every kept window, and its token went with core. Core
        // back: core_ready closed every window, so the reconcile against the new core's answer
        // forgets both and opens both again, each with a fresh token (open_widget_at mints one
        // per window).
        let back = console_scene(&["zorbulon", "example"]);
        let c = kept_changes(&have, &wanted_kept(&back), none_there);
        assert_eq!(
            c,
            KeptChanges {
                forget: both.clone(),
                close: vec![],
                open: both.clone(),
            }
        );
        // A fall back (the hub opens with the reason): the scene wants nothing kept, so both
        // close, and nothing opens while it lasts.
        let fell = State {
            fell_back: Some(FallBack::Renderer),
            ..console_scene(&["zorbulon", "example"])
        };
        let c = kept_changes(&have, &wanted_kept(&fell), all_there);
        assert_eq!(
            c,
            KeptChanges {
                forget: vec![],
                close: both.clone(),
                open: vec![],
            }
        );
        assert_eq!(
            fell.fell_back.map(FallBack::hub_address),
            Some("hub.html#/?desktop=renderer".into())
        );
        // A portal switched off: core's answer leaves it out, so its window closes, the other
        // stays, and nothing opens for it.
        let off = console_scene(&["example"]);
        let c = kept_changes(&have, &wanted_kept(&off), all_there);
        assert_eq!(
            c,
            KeptChanges {
                forget: vec![],
                close: vec!["zorbulon".into()],
                open: vec![],
            }
        );
        // Each window closed loses its token on its close (revoke_on_close), and one that would
        // not close loses it as it is dropped (windows.rs, its close_all test): the token side
        // is proved there.
    }

    #[test]
    fn a_shell_restart_with_a_kept_portal_opens_its_body_beside_the_console_at_its_own_size() {
        // At the start nothing is open; core's answer keeps zorbulon: the first reconcile opens
        // its body as a kept one (KEPT_ADDRESS), and nothing else.
        let mut s = console_state(true, None, FocusPlace::Stage);
        s.on = true;
        s.settings.kept = vec!["zorbulon".into()];
        let c = kept_changes(&[], &wanted_kept(&s), |_| false);
        assert_eq!(
            c,
            KeptChanges {
                forget: vec![],
                close: vec![],
                open: vec!["zorbulon".into()],
            }
        );
        assert!(windows::KEPT_ADDRESS.ends_with("place=kept"));
        // Its page fits itself at 480 by 360: its block is two columns and the five rows of 88
        // that hold 360, on the floor in the columns beside the console, a gutter off.
        let item = OpenKept {
            size: Some((480.0, 360.0)),
            ..open_kept("zorbulon")
        };
        let r = kept_by_grid(&s, &[item])[0].expect("placed");
        let console = s.console.as_ref().unwrap();
        assert_eq!((r.width, r.height), (584.0, 432.0));
        assert_eq!(r.x, console.panel.right() + 8.0);
        assert_eq!(r.bottom(), console.prompt.bottom());
    }

    #[test]
    fn a_move_steps_what_changed_and_jumps_on_a_first_layout_or_under_reduced_motion() {
        // The page's motion: a move when what it draws moved, a jump on the first layout or
        // under reduced motion, and one more seq whenever something moved.
        let was = Motion { ms: 0, seq: 4 };
        assert_eq!(
            next_motion(was, true, false, false),
            (Motion { ms: 520, seq: 5 }, false)
        );
        assert_eq!(
            next_motion(was, false, false, false),
            (Motion { ms: 0, seq: 4 }, false)
        );
        assert_eq!(
            next_motion(was, true, true, false),
            (Motion { ms: 0, seq: 5 }, true)
        );
        assert_eq!(
            next_motion(was, true, false, true),
            (Motion { ms: 0, seq: 5 }, true)
        );
        let s = console_state(true, None, FocusPlace::Stage);
        let m = rects(&State {
            motion: Motion { ms: 520, seq: 7 },
            ..s
        })["motion"]
            .clone();
        assert_eq!(m, json!({ "ms": 520, "seq": 7 }));
        // The windows: a body that changes place steps; one already there shows now; one new to
        // the shell is placed at once and shown when the move ends.
        let r = |x: f64| LRect {
            x,
            y: 0.0,
            width: 100.0,
            height: 80.0,
        };
        let targets = [
            ("w-zorbulon".to_string(), r(10.0), false),
            ("s-0".to_string(), r(20.0), false),
            ("w-quibble".to_string(), r(30.0), true),
            ("w-wobble".to_string(), r(40.0), true),
        ];
        let from = [Some(r(0.0)), Some(r(20.0)), Some(r(30.0)), None];
        let (steps, at_once, now, later) = plan_moves(&targets, &from, true, false, None);
        assert_eq!(
            steps,
            [Step {
                label: "w-zorbulon".into(),
                from: r(0.0),
                to: r(10.0)
            }]
        );
        assert_eq!((at_once, now, later), (vec![3], vec![2], vec![3]));
        // A jump: everything at once, the ones to show now.
        let (steps, at_once, now, _) = plan_moves(&targets, &from, true, true, None);
        assert!(steps.is_empty());
        assert_eq!((at_once, now), (vec![0, 1, 2, 3], vec![2, 3]));
        // A move runs and this apply moves nothing the page draws: the stepping body goes on to
        // its new place from where it started; the rest at once, shown when the move ends.
        let running = [Step {
            label: "w-zorbulon".into(),
            from: r(0.0),
            to: r(5.0),
        }];
        let (steps, at_once, _, later) = plan_moves(&targets, &from, false, false, Some(&running));
        assert_eq!((steps[0].from, steps[0].to), (r(0.0), r(10.0)));
        assert_eq!((at_once, later), (vec![1, 2, 3], vec![2, 3]));
        // While a move runs, the region is the box round the old and the new shapes, 6 px more.
        let shape = |x, y, width, height| {
            Shape::Rect(Rect {
                x,
                y,
                width,
                height,
            })
        };
        let boxed = moving_region(
            &[shape(24, 1272, 880, 44)],
            &[shape(24, 640, 880, 676), shape(912, 900, 584, 432)],
            6,
            2560,
            1392,
        );
        assert_eq!(boxed, [shape(18, 634, 1484, 704)]);
        assert!(moving_region(&[], &[], 6, 2560, 1392).is_empty());
    }

    #[test]
    fn an_opaque_scene_window_opens_in_the_console_colour_its_pages_paint() {
        // The console's window colour without its alpha (#890), never the removed door's: the
        // shell's colour before a page paints is the one the hub's plate, a portal's page and
        // hub.html's body paint after it.
        let tokens = include_str!("../../../../packages/ui/src/styles/tokens.css");
        let at = tokens
            .find("[data-wb-family='console'] {")
            .expect("the console family");
        let bg = tokens[at..]
            .lines()
            .find_map(|l| l.trim().strip_prefix("--wb-window-bg: rgb("))
            .expect("the console's window colour");
        let rgb: Vec<u8> = bg
            .split(['/', ')'])
            .next()
            .unwrap()
            .split_whitespace()
            .map(|n| n.parse().unwrap())
            .collect();
        let tauri::window::Color(r, g, b, a) = CONSOLE_SURFACE;
        assert_eq!((rgb, a), (vec![r, g, b], 0xff));
        let hex = format!("#{r:02x}{g:02x}{b:02x}");
        for (file, page) in [
            ("hub.html", include_str!("../../../ui/hub.html")),
            (
                "HubSkin.module.css",
                include_str!("../../../ui/src/hub/HubSkin.module.css"),
            ),
            (
                "screen.module.css",
                include_str!("../../../ui/src/screen.module.css"),
            ),
        ] {
            assert!(page.contains(&hex), "{file} paints {hex}");
        }
    }

    /// A move as the stepper runs it: one window stepping, one to show at its end, and a kept
    /// body that fitted itself meanwhile.
    fn running_move(s: &mut State) {
        let r = LRect {
            x: 24.0,
            y: 684.0,
            width: 655.0,
            height: 631.0,
        };
        s.moving = Some(Move {
            seq: 7,
            start: Instant::now(),
            monitor: monitor("main", true, 0),
            steps: vec![Step {
                label: "w-example".into(),
                from: r,
                to: LRect { height: 799.0, ..r },
            }],
            show: vec!["w-example".into()],
            region: Vec::new(),
            prompt: None,
        });
        s.flow_after_move = true;
    }

    #[test]
    fn core_going_or_a_fall_back_retires_the_move_so_its_end_does_nothing() {
        let mut s = console_state(true, Some("example"), FocusPlace::Grown);
        running_move(&mut s);
        s.retire_move();
        // The stepper finds no move of its seq and stops; end_move takes none, so it sets no
        // region, shows nothing and places nothing again.
        assert!(s.moving.is_none());
        assert!(!s.flow_after_move);
        assert!(s.moving.take_if(|mv| mv.seq == 7).is_none());
    }

    #[test]
    fn a_kept_body_the_next_placement_leaves_out_is_not_shown_by_an_earlier_moves_end() {
        let mut s = console_state(true, Some("example"), FocusPlace::Grown);
        running_move(&mut s);
        s.kept = vec![
            OpenKept {
                shown: true,
                ..open_kept("todo")
            },
            OpenKept {
                shown: true,
                ..open_kept("hue")
            },
        ];
        // The earlier move was to show the todo body when it ended.
        s.moving.as_mut().unwrap().show.push("w-todo".into());
        // The grown console leaves no room for it: this placement hides it.
        s.unshow("w-todo");
        let show = &s.moving.as_ref().unwrap().show;
        assert_eq!(show, &vec!["w-example".to_string()]);
        assert!(!s.showable("w-todo"));
        // The other kept body, and a window that is no kept body, still show.
        assert!(s.showable("w-hue"));
        assert!(s.showable("w-example"));
        // Placed again with room (apply marks it shown), it shows.
        s.kept[0].shown = true;
        assert!(s.showable("w-todo"));
    }

    #[test]
    fn a_growing_body_hears_it_grew_on_the_frame_that_gives_it_the_grown_size() {
        let mut s = console_state(true, Some("example"), FocusPlace::Grown);
        running_move(&mut s);
        let step = s.moving.as_ref().unwrap().steps[0].clone();
        // At its start size, or still at it just before the console first reaches its place,
        // it waits.
        s.at.insert("w-example".into(), (0, step.from));
        assert!(!s.sized("w-example"));
        let x = motion::arrival();
        let before = motion::riding(&step.from, &step.to, x - 0.01);
        s.at.insert("w-example".into(), (0, before));
        assert!(!s.sized("w-example"));
        // The frame at the console's arrival, about 0.4 of the time, gives it the grown size:
        // it hears then, not at the move's end.
        s.at.insert(
            "w-example".into(),
            (0, motion::riding(&step.from, &step.to, x)),
        );
        assert!(x < 0.5 && s.sized("w-example"));
        // A window the move does not step, and any once no move runs, has its size.
        assert!(s.sized("w-other"));
        s.retire_move();
        assert!(s.sized("w-example"));
    }

    #[test]
    fn a_page_asking_to_grow_again_and_again_waits_out_the_longest_move() {
        let ms = Duration::from_millis;
        // The first ask, and one long after the last, are taken.
        assert!(page_ask_taken(false, None));
        assert!(page_ask_taken(false, Some(ms(5_000))));
        // None while the desktop moves, whoever moved it.
        assert!(!page_ask_taken(true, None));
        assert!(!page_ask_taken(true, Some(ms(5_000))));
        // None within a move's time (520 ms and a rising window's 16) of the last page ask.
        assert_eq!(motion::TOTAL_MS, 536);
        assert!(!page_ask_taken(false, Some(ms(10))));
        assert!(!page_ask_taken(false, Some(ms(535))));
        assert!(page_ask_taken(false, Some(ms(536))));
    }
}
