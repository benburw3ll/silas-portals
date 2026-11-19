// Where widgets go (M2.5). Geometry only, so it's tested here: win/monitors.rs reads the real
// monitors, windows.rs moves the windows, and core keeps the places (apps/core/src/layout/).
// - A place is saved per setup (the set of monitors connected), in logical pixels from the
//   top-left of a monitor's work area, so it stays on that monitor at any scale.
// - The place that applies: this setup's or v0.1's (imported at cutover), whichever is newer;
//   else the newest from another setup on a monitor that's connected now; else none, and the
//   widget takes the next spot down the dock's edge of the dock's monitor (Placement; by
//   default the right edge of the primary).
// - Wherever it goes, it's pulled fully onto its monitor's work area.

/// v0.1's places, imported as they were: WPF Left/Top, which are pixels at the primary monitor's
/// scale across the whole virtual screen.
pub const LEGACY_SETUP: &str = "legacy";

/// An area of the screen, in physical pixels on the virtual screen.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

impl Rect {
    /// How far a point is from the rectangle, squared; 0 when it's inside.
    fn distance2(&self, x: i32, y: i32) -> i64 {
        let gap =
            |v: i32, lo: i32, len: i32| i64::from((lo - v).max(0).max(v - (lo + len - 1)).max(0));
        let (dx, dy) = (gap(x, self.x, self.width), gap(y, self.y, self.height));
        dx * dx + dy * dy
    }
}

#[derive(Clone, Debug)]
pub struct Monitor {
    /// Stable across restarts and replugging: a hash of the monitor's device path.
    pub key: String,
    pub primary: bool,
    pub bounds: Rect,
    /// The monitor less the taskbar and other app bars.
    pub work: Rect,
    /// Physical pixels per logical pixel (1.5 at 150%).
    pub scale: f64,
}

/// A place core keeps for a widget (GET /v1/layout).
#[derive(Clone, Debug, PartialEq)]
pub struct Saved {
    pub setup: String,
    pub monitor: String,
    pub x: f64,
    pub y: f64,
    /// ISO 8601 in UTC, as core writes it, so newer sorts later.
    pub updated_at: String,
}

/// Where a widget goes: logical pixels from the top-left of `monitors[monitor]`'s work area.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Spot {
    pub monitor: usize,
    pub x: f64,
    pub y: f64,
}

/// 64-bit FNV-1a, for short keys that name nothing.
pub fn hash(bytes: &[u8]) -> String {
    let h = bytes.iter().fold(0xcbf2_9ce4_8422_2325_u64, |h, &b| {
        (h ^ u64::from(b)).wrapping_mul(0x0100_0000_01b3)
    });
    format!("{h:016x}")
}

/// The setup: which monitors are connected, whatever their order or arrangement.
pub fn setup_key(monitors: &[Monitor]) -> String {
    let mut keys: Vec<&str> = monitors.iter().map(|m| m.key.as_str()).collect();
    keys.sort_unstable();
    hash(keys.join("|").as_bytes())
}

/// The monitor nearest a point: the one it's on, if any.
pub fn nearest(monitors: &[Monitor], x: i32, y: i32) -> Option<usize> {
    (0..monitors.len()).min_by_key(|&i| monitors[i].bounds.distance2(x, y))
}

/// Which saved place applies now (see the top of this file).
pub fn resolve(saved: &[Saved], setup: &str, monitors: &[Monitor]) -> Option<Spot> {
    fn on<'a>(p: &'a Saved, monitors: &[Monitor]) -> Option<(Spot, &'a str)> {
        let monitor = monitors.iter().position(|m| m.key == p.monitor)?;
        Some((
            Spot {
                monitor,
                x: p.x,
                y: p.y,
            },
            p.updated_at.as_str(),
        ))
    }
    let on_monitor = |p| on(p, monitors);
    let current = saved
        .iter()
        .filter(|p| p.setup == setup)
        .find_map(on_monitor);
    let legacy = saved
        .iter()
        .find(|p| p.setup == LEGACY_SETUP)
        .and_then(|p| Some((from_legacy(p.x, p.y, monitors)?, p.updated_at.as_str())));
    match (current, legacy) {
        (Some(c), Some(l)) => return Some(if l.1 > c.1 { l.0 } else { c.0 }),
        (Some((spot, _)), None) | (None, Some((spot, _))) => return Some(spot),
        (None, None) => {}
    }
    saved
        .iter()
        .filter(|p| p.setup != setup && p.setup != LEGACY_SETUP)
        .filter_map(on_monitor)
        .max_by(|a, b| a.1.cmp(b.1))
        .map(|(spot, _)| spot)
}

/// A v0.1 place on the monitor it falls on (or the nearest one).
fn from_legacy(left: f64, top: f64, monitors: &[Monitor]) -> Option<Spot> {
    let primary = monitors.iter().find(|m| m.primary).or(monitors.first())?;
    let (px, py) = (
        (left * primary.scale).round() as i32,
        (top * primary.scale).round() as i32,
    );
    let monitor = nearest(monitors, px, py)?;
    let m = &monitors[monitor];
    Some(Spot {
        monitor,
        x: f64::from(px - m.work.x) / m.scale,
        y: f64::from(py - m.work.y) / m.scale,
    })
}

/// Where a widget of `size` (logical pixels) goes for a spot, in physical pixels, pulled fully
/// onto the work area. One bigger than the work area goes to its top-left.
pub fn to_physical(m: &Monitor, spot: Spot, size: (f64, f64)) -> (i32, i32) {
    let scaled = |v: f64| (v * m.scale).round() as i32;
    let fit = |v: i32, lo: i32, len: i32, side: i32| v.min(lo + len - side).max(lo);
    (
        fit(
            m.work.x + scaled(spot.x),
            m.work.x,
            m.work.width,
            scaled(size.0),
        ),
        fit(
            m.work.y + scaled(spot.y),
            m.work.y,
            m.work.height,
            scaled(size.1),
        ),
    )
}

/// The spot to save for a window at `position` of `size` (physical pixels): on the monitor that
/// holds its centre, rounded to hundredths.
pub fn from_physical(monitors: &[Monitor], position: (i32, i32), size: (i32, i32)) -> Option<Spot> {
    let monitor = nearest(monitors, position.0 + size.0 / 2, position.1 + size.1 / 2)?;
    let m = &monitors[monitor];
    let logical = |v: i32| (f64::from(v) / m.scale * 100.0).round() / 100.0;
    Some(Spot {
        monitor,
        x: logical(position.0 - m.work.x),
        y: logical(position.1 - m.work.y),
    })
}

/// Which side of the monitor the widgets stack down.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Edge {
    Left,
    #[default]
    Right,
}

/// The dock (#294), core's setting (apps/core/src/layout/settings.ts): which monitor and edge
/// widgets without a place stack down, and the space between them. It's a setting, not a place,
/// so a new monitor setup uses it too.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Dock {
    /// A monitor's key; None for the primary.
    pub monitor: Option<String>,
    pub edge: Edge,
    /// Logical pixels between widgets and between columns.
    pub gap: f64,
}

/// The dock's monitor: the one whose key matches, else the primary, else the first.
pub fn dock_monitor(dock: &Dock, monitors: &[Monitor]) -> Option<usize> {
    monitor_or_primary(dock.monitor.as_deref(), monitors)
}

/// The monitor whose key matches, else the primary, else the first: the dock's rule, and the
/// gate's (a gate monitor that is unplugged brings the scene to the primary, and back on replug).
pub fn monitor_or_primary(key: Option<&str>, monitors: &[Monitor]) -> Option<usize> {
    key.and_then(|k| monitors.iter().position(|m| m.key == k))
        .or_else(|| monitors.iter().position(|m| m.primary))
        .or(if monitors.is_empty() { None } else { Some(0) })
}

/// Where widgets without a place go: down the dock's edge of its monitor's work area, then in a
/// new column inward. Widget frames carry their own shadow room, so with no gap they sit edge to
/// edge. Core's tidy (apps/core/src/layout/tidy.ts) stacks the same way.
#[derive(Default)]
pub struct Placement {
    dock: Dock,
    /// How far the current column's outer side is from the edge's margin, and how wide it is
    /// so far.
    column: Option<(i32, i32)>,
    /// Where the next widget's top goes.
    next_y: i32,
}

/// Space between the work area's edge and the widgets, in logical pixels (core's EDGE).
pub const EDGE: f64 = 8.0;

impl Placement {
    pub fn new(dock: Dock) -> Placement {
        Placement {
            dock,
            ..Placement::default()
        }
    }

    pub fn dock(&self) -> &Dock {
        &self.dock
    }

    /// The next spot for a widget of `size` (physical pixels), in physical pixels.
    pub fn next(&mut self, area: Rect, scale: f64, size: (i32, i32)) -> (i32, i32) {
        let edge = (EDGE * scale).round() as i32;
        let gap = (self.dock.gap.clamp(0.0, 64.0) * scale).round() as i32;
        let (w, h) = size;
        let top = area.y + edge;
        let (mut inset, mut width) = self.column.unwrap_or((0, 0));
        if self.column.is_none() {
            self.next_y = top;
        }
        if self.next_y > top && self.next_y + h > area.y + area.height - edge {
            inset += width + gap;
            width = 0;
            self.next_y = top;
        }
        let x = match self.dock.edge {
            Edge::Left => area.x + edge + inset,
            Edge::Right => area.x + area.width - edge - inset - w,
        };
        let y = self.next_y;
        self.column = Some((inset, width.max(w)));
        self.next_y += h + gap;
        (x, y)
    }
}

// The desktop scene (#389, ADR-0030): where the console (the only desktop, ADR-0039), its tiles,
// the hub screen and the stage go on the gate monitor's work area (docs/design/
// desktop-console.md, sections 5 and 9). Logical pixels in the work area's own space;
// scene_physical turns a rect into physical pixels on a monitor.

pub mod scene {
    use super::{Monitor, Rect};

    /// An area in logical pixels.
    #[derive(Clone, Copy, Debug, PartialEq)]
    pub struct LRect {
        pub x: f64,
        pub y: f64,
        pub width: f64,
        pub height: f64,
    }

    impl LRect {
        pub fn right(&self) -> f64 {
            self.x + self.width
        }
        pub fn bottom(&self) -> f64 {
            self.y + self.height
        }
        #[cfg(test)]
        pub fn intersects(&self, o: &LRect) -> bool {
            self.x < o.right() && o.x < self.right() && self.y < o.bottom() && o.y < self.bottom()
        }
        pub fn inside(&self, area: &LRect) -> bool {
            self.x >= area.x
                && self.y >= area.y
                && self.right() <= area.right()
                && self.bottom() <= area.bottom()
        }
    }

    /// Space between the scene and the work area's edges, and the focus view's clearance above.
    pub const SCENE_PAD: f64 = 24.0;
    /// The slot frame's width outside each slot: SCENE_FRAMES.slot.border in
    /// packages/ui/src/art/layers.ts, drawn outside the slot's box (parts.tsx, nineSlice).
    pub const SLOT_FRAME: f64 = 12.0;
    /// The hub screen's smallest free area beside or above the console, and its largest size
    /// (ADR-0031, decision 1).
    pub const SCREEN_MIN: (f64, f64) = (960.0, 600.0);
    pub const SCREEN_MAX: (f64, f64) = (1440.0, 960.0);

    /// The stage's shape (w, h): the designer's focus shape, section 4 of desktop-scene.md.
    fn stage_shape(work: &LRect) -> (f64, f64) {
        if work.width >= work.height {
            (720.0, 644.0)
        } else {
            (800.0, 672.0)
        }
    }

    /// Where everything goes, in the same space as the input's work area: the console's plan
    /// (`console::place_console` says what each field holds there).
    #[derive(Clone, Debug, PartialEq)]
    pub struct ScenePlan {
        pub gate: LRect,
        pub entered: LRect,
        /// Where a body opens: the console's pane.
        pub interior: LRect,
        /// None in the console: the page's answer still carries the keys.
        pub orbs: Vec<LRect>,
        pub labels: Vec<LRect>,
        /// The open console with its tiles.
        pub zone: LRect,
        pub slots: Vec<LRect>,
        /// How many slots share the row's last place through a switcher (0: none).
        pub switched: usize,
        /// The stage: a body wider than the pane opens here.
        pub focus: LRect,
        /// The stage is right of the console (else above it).
        pub focus_right: bool,
        /// The collection's place, the stage's: the console has no collection to open there.
        pub collection: LRect,
        /// The hub screen (ADR-0031): the hub's window and a portal's page open here.
        pub screen: LRect,
        /// Under each slot, in the slots' order, the most a portal's body opened from it takes
        /// (#472): the cap on its size. The window is the body's own size, placed by
        /// `slot_body_at` (#585).
        pub slot_bodies: Vec<LRect>,
    }

    /// A body under its slot (#472) starts this far below the slot's frame.
    pub const SLOT_BODY_GAP: f64 = 8.0;
    /// A body under its slot is at most this tall, and scrolls inside past it.
    pub const SLOT_BODY_MAX_H: f64 = 560.0;

    /// Where a portal's body opened from a slot goes (#472): under the slot, below its frame and
    /// 8 px more, from the slot's left edge (slid left only to stay inside the work area) and as
    /// wide as the outside stage's shape, since a regular body with its frame (400 px) is wider
    /// than a slot; at most 560 px tall and never past the work area's bottom less 24. It caps the
    /// window's size; `slot_body_at` places the body by its own width. Below the whole rail, so
    /// it meets no slot.
    pub fn slot_body_rect(work: &LRect, slot: &LRect) -> LRect {
        let width = stage_shape(work)
            .0
            .min(work.width - 2.0 * SCENE_PAD)
            .max(0.0);
        let y = slot.bottom() + SLOT_FRAME + SLOT_BODY_GAP;
        LRect {
            x: slot.x.min(work.right() - SCENE_PAD - width).max(work.x),
            y,
            width,
            height: SLOT_BODY_MAX_H.min(work.bottom() - SCENE_PAD - y).max(0.0),
        }
    }

    /// Where a body `width` wide goes under its slot (#585): at the slot's left edge, slid left
    /// only as far as that width needs to stay inside the work area less 24 (never past its left
    /// edge), at the cap's top and height. A body wider than the cap is capped first, so one as
    /// wide as the cap lands where `slot_body_rect` is.
    pub fn slot_body_at(work: &LRect, slot: &LRect, width: f64) -> LRect {
        let cap = slot_body_rect(work, slot);
        let width = width.min(cap.width).max(0.0);
        LRect {
            x: slot.x.min(work.right() - SCENE_PAD - width).max(work.x),
            width,
            ..cap
        }
    }

    /// The smallest rect holding them all.
    fn bounding(rects: &[LRect]) -> LRect {
        let x = rects.iter().map(|r| r.x).fold(f64::INFINITY, f64::min);
        let y = rects.iter().map(|r| r.y).fold(f64::INFINITY, f64::min);
        let right = rects
            .iter()
            .map(LRect::right)
            .fold(f64::NEG_INFINITY, f64::max);
        let bottom = rects
            .iter()
            .map(LRect::bottom)
            .fold(f64::NEG_INFINITY, f64::max);
        LRect {
            x,
            y,
            width: right - x,
            height: bottom - y,
        }
    }

    /// The hub screen (ADR-0031, decision 1): below `rail_bottom` with 24 px of clearance and
    /// 24 px inside the work area's other edges. The free area right of `zone` (the console with
    /// its tiles) when it is at least SCREEN_MIN, bottom-aligned and 24 px beside the zone; else
    /// the free area above the zone, flush with its left edge and 24 px above it; else the whole
    /// area, where it covers the console. At most SCREEN_MAX either way.
    pub fn screen_rect(work: &LRect, zone: &LRect, rail_bottom: f64) -> LRect {
        let top = rail_bottom.max(work.y) + SCENE_PAD;
        let (left, right, bottom) = (
            work.x + SCENE_PAD,
            work.right() - SCENE_PAD,
            work.bottom() - SCENE_PAD,
        );
        let fits = |w: f64, h: f64| w >= SCREEN_MIN.0 && h >= SCREEN_MIN.1;
        let size = |w: f64, h: f64| (w.min(SCREEN_MAX.0).max(0.0), h.min(SCREEN_MAX.1).max(0.0));
        let beside = zone.right() + SCENE_PAD;
        if fits(right - beside, bottom - top) {
            let (width, height) = size(right - beside, bottom - top);
            return LRect {
                x: beside,
                y: bottom - height,
                width,
                height,
            };
        }
        let over = zone.y - SCENE_PAD;
        if fits(right - left, over - top) {
            let (width, height) = size(right - left, over - top);
            return LRect {
                x: zone.x.min(right - width).max(left),
                y: over - height,
                width,
                height,
            };
        }
        let (width, height) = size(right - left, bottom - top);
        LRect {
            x: left,
            y: bottom - height,
            width,
            height,
        }
    }

    /// The stage for a body wider than the pane: the stage's shape at the hub screen's bottom
    /// left, inside it. It is never open with the hub (one thing on the screen, section 7).
    fn stage_rect(work: &LRect, screen: &LRect) -> LRect {
        let (w, h) = stage_shape(work);
        let (width, height) = (w.min(screen.width), h.min(screen.height));
        LRect {
            x: screen.x,
            y: screen.bottom() - height,
            width,
            height,
        }
    }

    /// The console (#695, docs/design/desktop-console.md section 5): a panel at the bottom left
    /// whose top line is the strip and whose body, while open, holds the rail and the pane a
    /// portal's body opens in; the glance slots as tiles in rows of three above it. Its rectangle
    /// never changes with the number of portals. scene.rs sends the parts to the page and sets the
    /// window region from `console_region`.
    pub mod console {
        use super::super::{Monitor, Rect};
        use super::{
            LRect, SCENE_PAD, ScenePlan, Shape, bounding, scene_physical, screen_rect, stage_rect,
        };

        /// The panel's width. On a work area narrower than 928 it is the width less 48: the
        /// design's least of 640 holds on every work area at least 688 wide, and below that the
        /// work area wins.
        pub const PANEL_W: f64 = 880.0;
        /// The strip: the panel's top line, and the whole panel while closed.
        pub const STRIP_H: f64 = 44.0;
        /// The body under the strip while open, and the least it shrinks to on a short work area.
        pub const BODY_H: f64 = 632.0;
        pub const BODY_MIN_H: f64 = 360.0;
        /// The rail: the body's left part, listing every portal.
        pub const RAIL_W: f64 = 224.0;
        /// The pane stays inside the panel's border on its right and bottom.
        pub const BORDER: f64 = 1.0;
        /// A tile: 80 tall, three to a row, 8 px from each other and from the panel.
        pub const TILE_H: f64 = 80.0;
        pub const TILE_GAP: f64 = 8.0;
        pub const PER_ROW: usize = 3;
        /// The most tiles: two rows.
        pub const MAX_TILES: usize = 2 * PER_ROW;

        /// What the console is placed from.
        #[derive(Clone, Copy, Debug)]
        pub struct ConsoleInput {
            pub work: LRect,
            /// The glance slots: a tile each, up to MAX_TILES.
            pub slots: usize,
            /// Whether the body is open (the shell's state, `scene_console`).
            pub open: bool,
        }

        /// The console's own rects: what `rects()` sends as `console`. `panel` and `tiles` are
        /// where they are now; `strip`, `body`, `rail` and `pane` are always the open state's, so
        /// the page can lay out before it opens.
        #[derive(Clone, Debug, PartialEq)]
        pub struct ConsoleParts {
            pub panel: LRect,
            pub strip: LRect,
            pub body: LRect,
            pub rail: LRect,
            pub pane: LRect,
            pub tiles: Vec<LRect>,
            pub open: bool,
        }

        /// The console's placement: the scene's usual plan, with `gate` the panel now and
        /// `entered` the open panel, `interior` and each slot's body the pane, `slots` the tiles,
        /// `zone` the open panel with its tiles (also while closed, so the hub screen and the
        /// stage never move when it opens), `focus` and `collection` the stage on the hub screen,
        /// no orbs and no labels; and the console's own parts.
        #[derive(Clone, Debug, PartialEq)]
        pub struct ConsolePlan {
            pub plan: ScenePlan,
            pub console: ConsoleParts,
        }

        /// The tiles over a panel whose top is `top`: rows of three from the left, the first row
        /// 8 px above the panel, each further row 8 px above the last.
        fn tiles(panel_x: f64, panel_w: f64, top: f64, n: usize) -> Vec<LRect> {
            let w = (panel_w - 2.0 * TILE_GAP) / PER_ROW as f64;
            (0..n)
                .map(|i| {
                    let (row, col) = ((i / PER_ROW) as f64, (i % PER_ROW) as f64);
                    LRect {
                        x: panel_x + col * (w + TILE_GAP),
                        y: top - (row + 1.0) * (TILE_H + TILE_GAP),
                        width: w,
                        height: TILE_H,
                    }
                })
                .collect()
        }

        /// The whole placement rule for the console.
        pub fn place_console(input: &ConsoleInput) -> ConsolePlan {
            let work = &input.work;
            let width = PANEL_W.min(work.width - 2.0 * SCENE_PAD).max(0.0);
            // The body takes 632, or what a short work area leaves under the tile rows; while
            // that is under 360, the top row of tiles goes.
            let wanted = input.slots.min(MAX_TILES);
            let mut rows = wanted.div_ceil(PER_ROW);
            let room_h = |rows: usize| {
                work.height - 2.0 * SCENE_PAD - STRIP_H - rows as f64 * (TILE_H + TILE_GAP)
            };
            while rows > 0 && room_h(rows) < BODY_MIN_H {
                rows -= 1;
            }
            let shown = wanted.min(rows * PER_ROW);
            let body_h = BODY_H.min(room_h(rows)).max(0.0);

            let x = work.x + SCENE_PAD;
            let bottom = work.bottom() - SCENE_PAD;
            let open_panel = LRect {
                x,
                y: bottom - STRIP_H - body_h,
                width,
                height: STRIP_H + body_h,
            };
            let strip = LRect {
                height: STRIP_H,
                ..open_panel
            };
            let body = LRect {
                y: strip.bottom(),
                height: body_h,
                ..open_panel
            };
            let rail = LRect {
                width: RAIL_W.min(width),
                ..body
            };
            let pane = LRect {
                x: rail.right(),
                y: body.y,
                width: (body.right() - BORDER - rail.right()).max(0.0),
                height: (body_h - BORDER).max(0.0),
            };
            let closed_panel = LRect {
                y: bottom - STRIP_H,
                height: STRIP_H,
                ..open_panel
            };
            let panel = if input.open { open_panel } else { closed_panel };
            let open_tiles = tiles(x, width, open_panel.y, shown);
            let now_tiles = tiles(x, width, panel.y, shown);

            let mut all = vec![open_panel];
            all.extend(open_tiles.iter().copied());
            let zone = bounding(&all);
            // No slot rail along the top: the hub screen may start 24 px under the work area's top.
            let screen = screen_rect(work, &zone, work.y);
            let stage = stage_rect(work, &screen);
            ConsolePlan {
                plan: ScenePlan {
                    gate: panel,
                    entered: open_panel,
                    interior: pane,
                    orbs: Vec::new(),
                    labels: Vec::new(),
                    zone,
                    slot_bodies: vec![pane; shown],
                    slots: now_tiles.clone(),
                    // As on the slot rail: the last tile is a switcher over the rest.
                    switched: if input.slots > shown && shown > 0 {
                        input.slots - shown + 1
                    } else {
                        0
                    },
                    focus: stage,
                    focus_right: stage.x >= open_panel.right(),
                    collection: stage,
                    screen,
                },
                console: ConsoleParts {
                    panel,
                    strip,
                    body,
                    rail,
                    pane,
                    tiles: now_tiles,
                    open: input.open,
                },
            }
        }

        /// The console's window region: rectangles only, each tile and the panel (the strip
        /// alone while closed), and the stage while a body is open on it. A body window has
        /// none. In physical px from the window's top-left.
        pub fn console_region(
            m: &Monitor,
            parts: &ConsoleParts,
            stage: Option<&LRect>,
        ) -> Vec<Shape> {
            let local = |r: &LRect| {
                let p = scene_physical(m, r);
                Shape::Rect(Rect {
                    x: p.x - m.work.x,
                    y: p.y - m.work.y,
                    ..p
                })
            };
            let mut shapes: Vec<Shape> = parts.tiles.iter().map(local).collect();
            shapes.push(local(&parts.panel));
            shapes.extend(stage.map(local));
            shapes.retain(|Shape::Rect(r)| r.width > 0 && r.height > 0);
            shapes
        }

        /// A kept body's largest size, the pane's as the design page gives it (section 9; the
        /// pane itself is a pixel less each way inside the panel's border). A body that wants
        /// more scrolls inside.
        pub const KEPT_MAX_W: f64 = 656.0;
        pub const KEPT_MAX_H: f64 = 632.0;
        /// Between kept bodies, and between them and the console.
        pub const KEPT_GAP: f64 = 16.0;

        /// Where each body kept open sits (#700, docs/design/desktop-console.md section 9), in
        /// the saved order: a first row right of the console, bottom-aligned with it, left to
        /// right 16 px apart; then rows across the work area above the console, its tiles and
        /// every row below, each bottom-aligned 16 px above the highest thing under it. A body
        /// that doesn't fit the row it reaches starts the next. One that fits no fresh row
        /// either takes the room left at the end of an earlier row, under the row above it; one
        /// that fits nowhere, or has no size yet, is `None` (not shown), and the bodies after it
        /// carry on. `zone` is the console's open panel with its tiles (`ScenePlan::zone`), the
        /// same open or closed, so opening the console never moves them. Each size is capped at
        /// KEPT_MAX_W by KEPT_MAX_H. The hub screen may cover them while it is open.
        pub fn place_kept(work: &LRect, zone: &LRect, sizes: &[(f64, f64)]) -> Vec<Option<LRect>> {
            let (left, right, top) = (
                work.x + SCENE_PAD,
                work.right() - SCENE_PAD,
                work.y + SCENE_PAD,
            );
            // The row being filled: where the next body starts, its bottom line, and the top
            // of everything at or under it (the console and its tiles for the first).
            let (mut x, mut bottom, mut under) = (zone.right() + KEPT_GAP, zone.bottom(), zone.y);
            // Each earlier row: where its next body would start, its bottom, and the highest a
            // body there may reach (its top when the row above opened, 16 px under that row).
            let mut earlier: Vec<(f64, f64, f64)> = Vec::new();
            sizes
                .iter()
                .map(|&(w, h)| {
                    // Not a positive size (none reported yet, or NaN): nothing to show.
                    if !(w > 0.0 && h > 0.0) {
                        return None;
                    }
                    let (w, h) = (w.min(KEPT_MAX_W), h.min(KEPT_MAX_H));
                    let fits =
                        |x: f64, bottom: f64, ceiling: f64| x + w <= right && bottom - h >= ceiling;
                    if !fits(x, bottom, top) {
                        let next = under - KEPT_GAP;
                        if !fits(left, next, top) {
                            let row = earlier.iter_mut().find(|(x, b, c)| fits(*x, *b, *c))?;
                            let r = LRect {
                                x: row.0,
                                y: row.1 - h,
                                width: w,
                                height: h,
                            };
                            row.0 = r.right() + KEPT_GAP;
                            return Some(r);
                        }
                        earlier.push((x, bottom, under));
                        (x, bottom, under) = (left, next, next);
                    }
                    let r = LRect {
                        x,
                        y: bottom - h,
                        width: w,
                        height: h,
                    };
                    x = r.right() + KEPT_GAP;
                    under = under.min(r.y);
                    Some(r)
                })
                .collect()
        }
    }

    /// A monitor's work area in logical pixels, in its own space (the top-left is 0, 0).
    pub fn scene_work(m: &Monitor) -> LRect {
        LRect {
            x: 0.0,
            y: 0.0,
            width: f64::from(m.work.width) / m.scale,
            height: f64::from(m.work.height) / m.scale,
        }
    }

    /// A rect of scene_work's space in physical pixels on the virtual screen. Both edges are rounded,
    /// not the size, so rects that touch in logical pixels still touch, and none leaves the work area.
    pub fn scene_physical(m: &Monitor, r: &LRect) -> Rect {
        let px = |v: f64| (v * m.scale).round() as i32;
        let (x0, y0) = (
            px(r.x).clamp(0, m.work.width),
            px(r.y).clamp(0, m.work.height),
        );
        let (x1, y1) = (
            px(r.right()).clamp(x0, m.work.width),
            px(r.bottom()).clamp(y0, m.work.height),
        );
        Rect {
            x: m.work.x + x0,
            y: m.work.y + y0,
            width: x1 - x0,
            height: y1 - y0,
        }
    }

    /// One part of a window region, in physical pixels from the window's top-left: the
    /// console's regions are rectangles only.
    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    pub enum Shape {
        Rect(Rect),
    }
}

#[cfg(test)]
mod tests {
    use super::scene::*;
    use super::*;

    const AREA: Rect = Rect {
        x: 0,
        y: 0,
        width: 1000,
        height: 500,
    };

    /// A 2560x1440 primary at 100% with a 48 px taskbar, and a 1440x2560 portrait monitor at
    /// 150% to its right.
    fn two_monitors() -> Vec<Monitor> {
        vec![
            Monitor {
                key: "main".into(),
                primary: true,
                bounds: Rect {
                    x: 0,
                    y: 0,
                    width: 2560,
                    height: 1440,
                },
                work: Rect {
                    x: 0,
                    y: 0,
                    width: 2560,
                    height: 1392,
                },
                scale: 1.0,
            },
            Monitor {
                key: "side".into(),
                primary: false,
                bounds: Rect {
                    x: 2560,
                    y: 0,
                    width: 1440,
                    height: 2560,
                },
                work: Rect {
                    x: 2560,
                    y: 0,
                    width: 1440,
                    height: 2512,
                },
                scale: 1.5,
            },
        ]
    }

    fn saved(setup: &str, monitor: &str, x: f64, y: f64, at: &str) -> Saved {
        Saved {
            setup: setup.into(),
            monitor: monitor.into(),
            x,
            y,
            updated_at: format!("2026-11-03T{at}:00.000Z"),
        }
    }

    #[test]
    fn a_setup_is_its_monitors_in_any_order() {
        let ms = two_monitors();
        let reversed: Vec<Monitor> = ms.iter().rev().cloned().collect();
        assert_eq!(setup_key(&ms), setup_key(&reversed));
        assert_ne!(setup_key(&ms), setup_key(&ms[..1]));
        assert_eq!(setup_key(&ms).len(), 16);
    }

    #[test]
    fn this_setups_place_wins_over_other_setups() {
        let ms = two_monitors();
        let here = setup_key(&ms);
        let places = [
            saved("laptop-only", "main", 5.0, 5.0, "12:00"),
            saved(&here, "side", 100.0, 200.0, "09:00"),
        ];
        assert_eq!(
            resolve(&places, &here, &ms),
            Some(Spot {
                monitor: 1,
                x: 100.0,
                y: 200.0
            })
        );
    }

    #[test]
    fn a_new_setup_borrows_the_newest_place_on_a_monitor_it_still_has() {
        let ms = two_monitors();
        let places = [
            saved("a", "main", 1.0, 1.0, "09:00"),
            saved("b", "side", 2.0, 2.0, "11:00"),
            saved("c", "gone", 3.0, 3.0, "12:00"),
        ];
        assert_eq!(
            resolve(&places, "new", &ms),
            Some(Spot {
                monitor: 1,
                x: 2.0,
                y: 2.0
            })
        );
        assert_eq!(resolve(&places[2..], "new", &ms), None);
        assert_eq!(resolve(&[], "new", &ms), None);
    }

    #[test]
    fn a_v01_place_lands_on_its_monitor_and_wins_only_while_newer() {
        let ms = two_monitors();
        let here = setup_key(&ms);
        // WPF pixels at the primary's scale: 3000 is 440 px into the side monitor's work area,
        // which at 150% is 293.33 logical pixels.
        let legacy = saved(LEGACY_SETUP, "virtual", 3000.0, 30.0, "10:00");
        let spot = resolve(std::slice::from_ref(&legacy), &here, &ms).unwrap();
        assert_eq!(spot.monitor, 1);
        assert!((spot.x - 440.0 / 1.5).abs() < 1e-9 && (spot.y - 20.0).abs() < 1e-9);

        let dragged = saved(&here, "main", 7.0, 8.0, "11:00");
        let places = [legacy.clone(), dragged.clone()];
        assert_eq!(resolve(&places, &here, &ms).unwrap().monitor, 0);
        let reimported = Saved {
            updated_at: "2026-11-03T12:00:00.000Z".into(),
            ..legacy
        };
        assert_eq!(
            resolve(&[reimported, dragged], &here, &ms).unwrap().monitor,
            1
        );
    }

    #[test]
    fn a_v01_place_off_every_monitor_goes_to_the_nearest() {
        let ms = two_monitors();
        let spot = from_legacy(-500.0, 100.0, &ms).unwrap();
        assert_eq!(spot.monitor, 0);
        assert_eq!(spot.x, -500.0); // to_physical pulls it on
        let m = &ms[spot.monitor];
        assert_eq!(to_physical(m, spot, (300.0, 200.0)), (0, 100));
    }

    #[test]
    fn spots_scale_with_their_monitor_and_stay_on_its_work_area() {
        let ms = two_monitors();
        let side = &ms[1];
        let spot = Spot {
            monitor: 1,
            x: 100.0,
            y: 200.0,
        };
        assert_eq!(to_physical(side, spot, (300.0, 200.0)), (2560 + 150, 300));
        // Past the bottom-right: pulled back so the whole widget shows.
        let far = Spot {
            monitor: 1,
            x: 2000.0,
            y: 5000.0,
        };
        assert_eq!(
            to_physical(side, far, (300.0, 200.0)),
            (2560 + 1440 - 450, 2512 - 300)
        );
        // Above the taskbar on the primary.
        let low = Spot {
            monitor: 0,
            x: 10.0,
            y: 1300.0,
        };
        assert_eq!(to_physical(&ms[0], low, (300.0, 200.0)), (10, 1392 - 200));
        // Bigger than the work area: its top-left corner shows.
        assert_eq!(to_physical(&ms[0], low, (3000.0, 2000.0)), (0, 0));
    }

    #[test]
    fn a_dragged_window_is_saved_on_the_monitor_holding_its_centre() {
        let ms = two_monitors();
        // Mostly on the side monitor, though its left edge is on the primary.
        let spot = from_physical(&ms, (2500, 301), (450, 300)).unwrap();
        assert_eq!(
            spot,
            Spot {
                monitor: 1,
                x: -40.0,
                y: 200.67
            }
        );
        let back = to_physical(&ms[1], spot, (300.0, 200.0));
        assert_eq!(back, (2560, 301));
        let on_main = from_physical(&ms, (100, 50), (300, 200)).unwrap();
        assert_eq!(
            on_main,
            Spot {
                monitor: 0,
                x: 100.0,
                y: 50.0
            }
        );
    }

    #[test]
    fn widgets_go_down_the_right_edge_then_into_a_new_column() {
        let mut p = Placement::default();
        assert_eq!(p.next(AREA, 1.0, (300, 200)), (692, 8));
        assert_eq!(p.next(AREA, 1.0, (250, 200)), (742, 208));
        // 408 + 200 runs past the bottom edge (492): a new column left of the widest one.
        assert_eq!(p.next(AREA, 1.0, (300, 200)), (392, 8));
    }

    #[test]
    fn the_edge_scales_with_the_monitor() {
        let mut p = Placement::default();
        let area = Rect {
            x: -1920,
            y: 40,
            ..AREA
        };
        assert_eq!(p.next(area, 1.5, (450, 300)), (-1920 + 1000 - 12 - 450, 52));
    }

    #[test]
    fn the_dock_puts_widgets_down_the_left_edge_with_its_gap() {
        let mut p = Placement::new(Dock {
            monitor: None,
            edge: Edge::Left,
            gap: 10.0,
        });
        assert_eq!(p.next(AREA, 1.0, (300, 200)), (8, 8));
        assert_eq!(p.next(AREA, 1.0, (250, 200)), (8, 218));
        // 428 + 200 runs past 492: a new column right of the widest one, plus the gap.
        assert_eq!(p.next(AREA, 1.0, (300, 200)), (8 + 310, 8));
        let mut r = Placement::new(Dock {
            gap: 10.0,
            ..Dock::default()
        });
        assert_eq!(r.next(AREA, 1.0, (300, 200)), (692, 8));
        assert_eq!(r.next(AREA, 1.0, (300, 200)), (692, 218));
        assert_eq!(r.next(AREA, 1.0, (300, 200)), (692 - 310, 8));
    }

    #[test]
    fn the_dock_monitor_is_its_key_else_the_primary() {
        let ms = two_monitors();
        let dock = |k: Option<&str>| Dock {
            monitor: k.map(String::from),
            ..Dock::default()
        };
        assert_eq!(dock_monitor(&dock(Some("side")), &ms), Some(1));
        assert_eq!(dock_monitor(&dock(Some("gone")), &ms), Some(0));
        assert_eq!(dock_monitor(&dock(None), &ms), Some(0));
        let no_primary: Vec<Monitor> = ms
            .iter()
            .rev()
            .cloned()
            .map(|m| Monitor {
                primary: false,
                ..m
            })
            .collect();
        assert_eq!(dock_monitor(&dock(None), &no_primary), Some(0));
        assert_eq!(dock_monitor(&dock(None), &[]), None);
    }

    #[test]
    fn a_widget_taller_than_the_screen_still_gets_a_column_of_its_own() {
        let mut p = Placement::default();
        assert_eq!(p.next(AREA, 1.0, (100, 900)), (892, 8));
        assert_eq!(p.next(AREA, 1.0, (100, 900)), (792, 8));
    }

    // The scene (#389): the prototype's vectors (apps/ui/src/prototype/geometry.test.ts) first.

    #[derive(Clone, Copy, Debug)]
    enum Bar {
        Bottom,
        Top,
        Left,
        Right,
    }

    /// A monitor's work area in logical px at a scale, with a 48 px taskbar on one side.
    fn work_area(px: (f64, f64), scale: f64, bar: Bar) -> LRect {
        let (w, h, t) = ((px.0 / scale).round(), (px.1 / scale).round(), 48.0);
        let r = |x, y, width, height| LRect {
            x,
            y,
            width,
            height,
        };
        match bar {
            Bar::Bottom => r(0.0, 0.0, w, h - t),
            Bar::Top => r(0.0, t, w, h - t),
            Bar::Left => r(t, 0.0, w - t, h),
            Bar::Right => r(0.0, 0.0, w - t, h),
        }
    }

    /// The two monitors of ADR-0010, in physical px with their scale.
    const LANDSCAPE_PX: (f64, f64, f64) = (2560.0, 1440.0, 1.0);
    const PORTRAIT_PX: (f64, f64, f64) = (2160.0, 3840.0, 1.5);
    /// A short landscape monitor: 1920 by 1080, whose work area at 150% is 1280 by 672.
    const SHORT_PX: (f64, f64, f64) = (1920.0, 1080.0, 1.0);

    fn landscape() -> LRect {
        work_area((LANDSCAPE_PX.0, LANDSCAPE_PX.1), 1.0, Bar::Bottom)
    }

    fn portrait() -> LRect {
        work_area((PORTRAIT_PX.0, PORTRAIT_PX.1), 1.5, Bar::Bottom)
    }

    fn xywh(r: &LRect) -> [f64; 4] {
        [r.x, r.y, r.width, r.height]
    }

    /// A monitor of `px` at `scale` whose work area loses a 48 logical px taskbar on one side.
    fn monitor(
        key: &str,
        primary: bool,
        origin: i32,
        px: (i32, i32),
        scale: f64,
        bar: Bar,
    ) -> Monitor {
        let t = (48.0 * scale).round() as i32;
        let bounds = Rect {
            x: origin,
            y: 0,
            width: px.0,
            height: px.1,
        };
        let work = match bar {
            Bar::Bottom => Rect {
                height: px.1 - t,
                ..bounds
            },
            Bar::Top => Rect {
                y: t,
                height: px.1 - t,
                ..bounds
            },
            Bar::Left => Rect {
                x: origin + t,
                width: px.0 - t,
                ..bounds
            },
            Bar::Right => Rect {
                width: px.0 - t,
                ..bounds
            },
        };
        Monitor {
            key: key.into(),
            primary,
            bounds,
            work,
            scale,
        }
    }

    #[test]
    fn an_unplugged_gate_monitor_brings_the_scene_to_the_primary_whole_and_back() {
        let main = monitor("main", true, 0, (2560, 1440), 1.0, Bar::Bottom);
        let side = monitor("side", false, 2560, (2160, 3840), 1.5, Bar::Bottom);
        let both = vec![main.clone(), side.clone()];
        assert_eq!(monitor_or_primary(Some("side"), &both), Some(1));
        let unplugged = vec![main.clone()];
        let m = &unplugged[monitor_or_primary(Some("side"), &unplugged).unwrap()];
        assert_eq!(m.key, "main");
        let s = console_at(scene_work(m), 3, true).plan;
        for r in [s.zone, s.focus].iter().chain(&s.slots) {
            let p = scene_physical(m, r);
            assert!(p.x >= 0 && p.y >= 0 && p.x + p.width <= 2560 && p.y + p.height <= 1392);
        }
        assert_eq!(monitor_or_primary(Some("side"), &both), Some(1));
        assert_eq!(monitor_or_primary(None, &both), Some(0));
    }

    // The console (#695): docs/design/desktop-console.md section 5.

    fn console_at(work: LRect, slots: usize, open: bool) -> console::ConsolePlan {
        console::place_console(&console::ConsoleInput { work, slots, open })
    }

    #[test]
    fn the_console_has_the_design_pages_numbers_on_both_monitors() {
        let open = console_at(landscape(), 3, true);
        let c = &open.console;
        assert_eq!(xywh(&c.panel), [24.0, 692.0, 880.0, 676.0]);
        assert_eq!(xywh(&c.strip), [24.0, 692.0, 880.0, 44.0]);
        assert_eq!(xywh(&c.body), [24.0, 736.0, 880.0, 632.0]);
        assert_eq!(xywh(&c.rail), [24.0, 736.0, 224.0, 632.0]);
        // The rest of the body, inside the panel's 1 px border on the right and bottom.
        assert_eq!(xywh(&c.pane), [248.0, 736.0, 655.0, 631.0]);
        let tiles: Vec<_> = c.tiles.iter().map(xywh).collect();
        assert_eq!(
            tiles,
            [
                [24.0, 604.0, 288.0, 80.0],
                [320.0, 604.0, 288.0, 80.0],
                [616.0, 604.0, 288.0, 80.0]
            ]
        );
        assert!(c.open);
        assert_eq!(open.plan.interior, c.pane);
        assert!(open.plan.orbs.is_empty() && open.plan.labels.is_empty());

        // Closed: the strip alone on the same bottom, the tiles moving with its top; the open
        // state's parts unchanged.
        let shut = console_at(landscape(), 3, false);
        let s = &shut.console;
        assert_eq!(xywh(&s.panel), [24.0, 1324.0, 880.0, 44.0]);
        assert!(s.tiles.iter().all(|t| t.y == 1236.0));
        assert_eq!(
            (s.strip, s.body, s.rail, s.pane),
            (c.strip, c.body, c.rail, c.pane)
        );
        assert!(!s.open);
        // The zone, the hub screen and the stage do not move when it opens.
        let p = |x: &console::ConsolePlan| (x.plan.zone, x.plan.screen, x.plan.focus);
        assert_eq!(p(&shut), p(&open));
        assert_eq!(xywh(&open.plan.screen), [928.0, 408.0, 1440.0, 960.0]);

        let tall = console_at(portrait(), 3, true);
        assert_eq!(xywh(&tall.console.panel), [24.0, 1812.0, 880.0, 676.0]);
        // Six slots make a second row 8 px above the first.
        let six = console_at(portrait(), 6, true);
        assert_eq!(six.console.tiles.len(), 6);
        assert_eq!(six.console.tiles[0].y, 1724.0);
        assert_eq!(xywh(&six.console.tiles[3]), [24.0, 1636.0, 288.0, 80.0]);
        assert_eq!(xywh(&six.plan.screen), [24.0, 652.0, 1392.0, 960.0]);
    }

    #[test]
    fn every_console_rect_fits_at_each_scale_with_the_taskbar_on_any_side_and_none_overlaps() {
        for (w, h, _) in [LANDSCAPE_PX, PORTRAIT_PX, SHORT_PX] {
            for scale in [1.0, 1.25, 1.5] {
                for bar in [Bar::Bottom, Bar::Top, Bar::Left, Bar::Right] {
                    let wa = work_area((w, h), scale, bar);
                    for slots in [0, 3, 6] {
                        for open in [false, true] {
                            let s = console_at(wa, slots, open);
                            let (p, c) = (&s.plan, &s.console);
                            let case = format!("{wa:?} {slots} slots, open {open}");
                            let parts = [c.panel, c.strip, c.body, c.rail, c.pane, p.screen];
                            for r in parts.iter().chain(&c.tiles).chain([&p.focus]) {
                                assert!(r.inside(&wa), "{case}: {r:?} leaves the work area");
                            }
                            // The tiles, the strip, the rail and the pane: none over another.
                            let mut cells = c.tiles.clone();
                            cells.extend([c.panel]);
                            if open {
                                cells.pop();
                                cells.extend([c.strip, c.rail, c.pane]);
                            }
                            for (i, a) in cells.iter().enumerate() {
                                for b in &cells[i + 1..] {
                                    assert!(!a.intersects(b), "{case}: {a:?} and {b:?}");
                                }
                            }
                            assert!(c.pane.inside(&c.body) && c.rail.inside(&c.body));
                            assert_eq!(c.tiles.len(), slots, "{case}");
                            assert!(c.body.height >= 360.0, "{case}");
                            assert!(p.screen.width >= 960.0 && p.screen.height >= 600.0);
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn a_narrow_or_short_work_area_shrinks_the_console_then_drops_the_top_tile_row() {
        let wa = |width: f64, height: f64| LRect {
            x: 0.0,
            y: 0.0,
            width,
            height,
        };
        // Narrow: the work area's width less 48.
        let n = console_at(wa(800.0, 1200.0), 3, true).console;
        assert_eq!(n.panel.width, 752.0);
        assert!((n.tiles[0].width - 736.0 / 3.0).abs() < 1e-9);
        assert_eq!(n.rail.width, 224.0);
        // Short: the body takes what is left, then the top row goes while it is under 360.
        let s = console_at(wa(1280.0, 700.0), 6, true);
        assert_eq!(s.console.tiles.len(), 6);
        assert_eq!(s.console.body.height, 700.0 - 48.0 - 44.0 - 176.0);
        let s = console_at(wa(1280.0, 600.0), 6, true);
        assert_eq!(s.console.tiles.len(), 3);
        assert_eq!(s.console.body.height, 600.0 - 48.0 - 44.0 - 88.0);
        assert_eq!(s.plan.switched, 4);
        // The bottom row is the one kept, 8 px above the panel.
        let top = s.console.panel.y;
        assert!(s.console.tiles.iter().all(|t| t.y == top - 88.0));
        // More than six slots: six tiles, the last a switcher over the rest.
        let many = console_at(wa(2560.0, 1392.0), 9, true);
        assert_eq!((many.console.tiles.len(), many.plan.switched), (6, 4));
        let s = console_at(wa(1280.0, 400.0), 3, true);
        assert!(s.console.tiles.is_empty());
        assert_eq!(s.console.body.height, 400.0 - 48.0 - 44.0);
        for r in [s.console.panel, s.console.pane] {
            assert!(r.inside(&wa(1280.0, 400.0)));
        }
    }

    #[test]
    fn the_consoles_region_is_rectangles_only_the_strip_alone_while_closed() {
        for (px, scale) in [((2560, 1440), 1.0), ((2160, 3840), 1.5)] {
            for bar in [Bar::Bottom, Bar::Left] {
                let m = monitor("side", false, 2560, px, scale, bar);
                let local = |r: &LRect| {
                    let p = scene_physical(&m, r);
                    Rect {
                        x: p.x - m.work.x,
                        y: p.y - m.work.y,
                        ..p
                    }
                };
                for slots in [3, 6] {
                    let shut = console_at(scene_work(&m), slots, false);
                    let shapes = console::console_region(&m, &shut.console, None);
                    assert!(shapes.iter().all(|s| matches!(s, Shape::Rect(_))));
                    assert_eq!(shapes.len(), slots + 1);
                    // The panel while closed is the strip alone: 44 tall, on the open one's bottom.
                    let panel = shut.console.panel;
                    assert_eq!(panel.height, shut.console.strip.height);
                    assert_eq!(panel.bottom(), shut.console.body.bottom());
                    assert_eq!(shapes[slots], Shape::Rect(local(&panel)));
                    let open = console_at(scene_work(&m), slots, true);
                    let shapes = console::console_region(&m, &open.console, Some(&open.plan.focus));
                    assert!(shapes.iter().all(|s| matches!(s, Shape::Rect(_))));
                    assert_eq!(shapes.len(), slots + 2);
                    assert_eq!(shapes[slots], Shape::Rect(local(&open.console.panel)));
                    assert_eq!(shapes[slots + 1], Shape::Rect(local(&open.plan.focus)));
                    for r in shapes.iter().map(|Shape::Rect(r)| r) {
                        assert!(r.x >= 0 && r.y >= 0);
                        assert!(r.x + r.width <= m.work.width && r.y + r.height <= m.work.height);
                    }
                }
            }
        }
    }

    // Bodies kept open (#700): docs/design/desktop-console.md section 9.

    fn kept_at(work: LRect, slots: usize, sizes: &[(f64, f64)]) -> (LRect, Vec<Option<LRect>>) {
        let zone = console_at(work, slots, false).plan.zone;
        (zone, console::place_kept(&work, &zone, sizes))
    }

    #[test]
    fn kept_bodies_fill_a_row_right_of_the_console_then_a_row_above_it() {
        let (zone, at) = kept_at(landscape(), 3, &[(400.0, 300.0); 4]);
        // The console: 880 wide from 24, its tiles from 604, its bottom at 1368.
        assert_eq!(xywh(&zone), [24.0, 604.0, 880.0, 764.0]);
        let at: Vec<[f64; 4]> = at.iter().map(|r| xywh(&r.expect("shown"))).collect();
        assert_eq!(
            at,
            [
                [920.0, 1068.0, 400.0, 300.0],
                [1336.0, 1068.0, 400.0, 300.0],
                [1752.0, 1068.0, 400.0, 300.0],
                // 2168 + 400 passes 2536: the next row, 16 over the tiles, from the left.
                [24.0, 288.0, 400.0, 300.0],
            ]
        );
        // The same open or closed, so opening the console moves none of them.
        assert_eq!(console_at(landscape(), 3, true).plan.zone, zone);
    }

    #[test]
    fn a_kept_body_is_never_larger_than_656_by_632() {
        let (_, at) = kept_at(portrait(), 3, &[(2000.0, 2000.0), (700.0, 100.0)]);
        let sizes: Vec<(f64, f64)> = at
            .iter()
            .map(|r| r.map(|r| (r.width, r.height)).unwrap())
            .collect();
        assert_eq!(sizes, [(656.0, 632.0), (656.0, 100.0)]);
    }

    #[test]
    fn a_kept_body_that_fits_nowhere_is_not_shown_and_the_next_still_is() {
        // 1280 by 672 at 150%: right of the console 336 is left, and nothing above its tiles.
        let wa = work_area((SHORT_PX.0, SHORT_PX.1), 1.5, Bar::Bottom);
        let (zone, at) = kept_at(wa, 3, &[(656.0, 632.0), (300.0, 200.0)]);
        assert_eq!(zone.y, 24.0);
        assert_eq!(at[0], None);
        assert_eq!(xywh(&at[1].expect("shown")), [920.0, 448.0, 300.0, 200.0]);
        // A body with no size yet is not shown either, and takes no room.
        let (_, at) = kept_at(wa, 3, &[(0.0, 200.0), (f64::NAN, 1.0), (300.0, 200.0)]);
        assert_eq!((at[0], at[1]), (None, None));
        assert_eq!(xywh(&at[2].expect("shown")), [920.0, 448.0, 300.0, 200.0]);
    }

    #[test]
    fn a_kept_body_too_tall_for_the_rows_above_takes_the_room_left_in_an_earlier_row() {
        let sizes = [
            (656.0, 100.0),
            (656.0, 100.0),
            (600.0, 100.0),
            (250.0, 600.0),
        ];
        let (_, at) = kept_at(landscape(), 3, &sizes);
        let at: Vec<[f64; 4]> = at.iter().map(|r| xywh(&r.expect("shown"))).collect();
        assert_eq!(
            at,
            [
                [920.0, 1268.0, 656.0, 100.0],
                [1592.0, 1268.0, 656.0, 100.0],
                // Too wide for the first row: the row above the console's tiles.
                [24.0, 488.0, 600.0, 100.0],
                // Too tall for that row or a third: the end of the first, under the tiles' top.
                [2264.0, 768.0, 250.0, 600.0],
            ]
        );
    }

    #[test]
    fn one_to_four_kept_bodies_stay_inside_and_overlap_nothing_on_both_monitors() {
        let sets: [&[(f64, f64)]; 4] = [
            &[(320.0, 200.0)],
            &[(480.0, 360.0), (656.0, 632.0)],
            &[(240.0, 160.0), (600.0, 400.0), (656.0, 632.0)],
            &[(656.0, 632.0); 4],
        ];
        for (w, h, _) in [LANDSCAPE_PX, PORTRAIT_PX] {
            for scale in [1.0, 1.25, 1.5] {
                for bar in [Bar::Bottom, Bar::Top, Bar::Left, Bar::Right] {
                    let wa = work_area((w, h), scale, bar);
                    let inner = LRect {
                        x: wa.x + 24.0,
                        y: wa.y + 24.0,
                        width: wa.width - 48.0,
                        height: wa.height - 48.0,
                    };
                    for slots in [0, 3, 6] {
                        let c = console_at(wa, slots, true);
                        let mut taken: Vec<LRect> = c.console.tiles.clone();
                        taken.push(c.console.panel);
                        for sizes in sets {
                            let case = format!("{wa:?} {slots} slots, {} kept", sizes.len());
                            let (zone, at) = kept_at(wa, slots, sizes);
                            assert_eq!(at.len(), sizes.len(), "{case}");
                            let shown: Vec<LRect> = at.iter().flatten().copied().collect();
                            // Both monitors hold at least the first of every set.
                            assert!(!shown.is_empty(), "{case}: {at:?}");
                            for (i, r) in shown.iter().enumerate() {
                                assert!(r.inside(&inner), "{case}: {r:?} leaves the work area");
                                assert!(!r.intersects(&zone), "{case}: {r:?} over the console");
                                for t in &taken {
                                    assert!(!r.intersects(t), "{case}: {r:?} over {t:?}");
                                }
                                for o in &shown[i + 1..] {
                                    assert!(!r.intersects(o), "{case}: {r:?} and {o:?}");
                                }
                                let beside =
                                    r.x >= zone.right() + 16.0 && r.bottom() == zone.bottom();
                                assert!(beside || r.bottom() <= zone.y - 16.0, "{case}: {r:?}");
                            }
                        }
                    }
                }
            }
        }
    }
}
