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

// The desktop scene (#389, ADR-0030): where the gate, the orbs, the glance slots and the focus
// view go on the gate monitor's work area. The rule is the design page's (docs/design/
// desktop-scene.md, sections 4 and 10) as the prototype has it (apps/ui/src/prototype/
// geometry.ts, #385), ported line for line so its test vectors hold here too. Logical pixels in
// the work area's own space; scene_physical turns a rect into physical pixels on a monitor.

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
        pub fn intersects(&self, o: &LRect) -> bool {
            self.x < o.right() && o.x < self.right() && self.y < o.bottom() && o.y < self.bottom()
        }
        pub fn inside(&self, area: &LRect) -> bool {
            self.x >= area.x
                && self.y >= area.y
                && self.right() <= area.right()
                && self.bottom() <= area.bottom()
        }
        /// Whether it reaches into the circle inscribed in `square` (a ring's rect).
        pub fn meets_circle(&self, square: &LRect) -> bool {
            let r = square.width / 2.0;
            let (cx, cy) = (square.x + r, square.y + r);
            let (nx, ny) = (
                cx.clamp(self.x, self.right()),
                cy.clamp(self.y, self.bottom()),
            );
            (nx - cx).hypot(ny - cy) < r
        }
        /// Grown by `by` on every side.
        pub fn grown(&self, by: f64) -> LRect {
            LRect {
                x: self.x - by,
                y: self.y - by,
                width: self.width + 2.0 * by,
                height: self.height + 2.0 * by,
            }
        }
    }

    /// Space between the scene and the work area's edges, and the focus view's clearance above.
    pub const SCENE_PAD: f64 = 24.0;
    const SLOT_GAP: f64 = 16.0;
    pub const ORB: f64 = 72.0;
    const ORB_GAP: f64 = 12.0;
    /// The focus view sits this far right of the orb zone.
    const FOCUS_GAP: f64 = 40.0;
    /// Right of the zone the focus view ends this far above the work area's bottom (the designer's
    /// 68 to 80, section 4).
    const FOCUS_LIFT: f64 = 80.0;
    /// The usable inside of the ring, as a share of its diameter (the wall is thick).
    pub const INSIDE: f64 = 0.72;
    /// An orb's label (#465): two short lines, its name and its state word, cut with an ellipsis
    /// by the page. 104 px is the widest that fits under the 9 o'clock orb, between the work
    /// area's edge and the ring, whatever the gate's size.
    pub const LABEL_W: f64 = 104.0;
    pub const LABEL_H: f64 = 34.0;
    /// Between an orb and its label: more than an orb grows on hover (72 px brought forward 1.12
    /// times, 4.3 px a side).
    const LABEL_GAP: f64 = 6.0;
    /// The slot frame's width outside each slot: SCENE_FRAMES.slot.border in
    /// packages/ui/src/art/layers.ts, drawn outside the slot's box (parts.tsx, nineSlice).
    pub const SLOT_FRAME: f64 = 12.0;
    /// The hub screen's smallest free area beside or above the orb zone, and its largest size
    /// (ADR-0031, decision 1).
    pub const SCREEN_MIN: (f64, f64) = (960.0, 600.0);
    pub const SCREEN_MAX: (f64, f64) = (1440.0, 960.0);

    /// The designer's slot (w, h, left, top) and focus (w, h) shapes, section 4.
    struct Shapes {
        slot: (f64, f64, f64, f64),
        focus: (f64, f64),
    }
    const LANDSCAPE: Shapes = Shapes {
        slot: (356.0, 120.0, 48.0, 40.0),
        focus: (720.0, 644.0),
    };
    const PORTRAIT: Shapes = Shapes {
        slot: (432.0, 124.0, 24.0, 24.0),
        focus: (800.0, 672.0),
    };
    fn shapes(work: &LRect) -> &'static Shapes {
        if work.width >= work.height {
            &LANDSCAPE
        } else {
            &PORTRAIT
        }
    }

    /// How the gate is drawn (#593): the tower door, the classic ring as it was before
    /// 2026-11-16, or the console (#695, docs/design/desktop-console.md). Core's default is the
    /// door, and a style the shell does not know reads as it.
    #[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
    pub enum GateStyle {
        #[default]
        Door,
        Classic,
        Console,
    }

    /// What the scene is placed from: the work area and the scene's settings (GET /v1/layout).
    #[derive(Clone, Copy, Debug)]
    pub struct SceneInput {
        pub work: LRect,
        pub style: GateStyle,
        /// The classic gate's idle diameter (the setting's idleSize).
        pub gate: f64,
        /// How much the classic gate grows on entry (entryScale).
        pub cap: f64,
        /// The door's size (doorScale, 0.8 to 1.2).
        pub door_scale: f64,
        pub slots: usize,
        pub orbs: usize,
        /// The belt's limit: the door's sockets, the empty ones too.
        pub sockets: usize,
    }

    /// Where everything goes, in the same space as the input's work area.
    #[derive(Clone, Debug, PartialEq)]
    pub struct ScenePlan {
        pub gate: LRect,
        pub entered: LRect,
        /// The square inside the entered ring that a body in the ring takes (#436).
        pub interior: LRect,
        pub orbs: Vec<LRect>,
        /// Each orb's label, in the orbs' order (#465).
        pub labels: Vec<LRect>,
        /// The entered ring and its orbs.
        pub zone: LRect,
        pub slots: Vec<LRect>,
        /// How many slots share the row's last place through a switcher (0: none).
        pub switched: usize,
        pub focus: LRect,
        /// The focus view is right of the zone (else above it).
        pub focus_right: bool,
        /// The collection's panel, "All portals" (#466): the outside stage's place, which clears
        /// every orb, label, slot and ring already. A body and the collection are never open
        /// together (scene.rs), so they never share it.
        pub collection: LRect,
        /// The hub screen (ADR-0031): the hub's window opens here, not in the ring. It may
        /// overlap the collection's place, since opening the hub closes the collection.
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
        let width = shapes(work)
            .focus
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

    /// The slot rail along the top. Slots that don't fit side by side never wrap into the focus view
    /// or the gate: the last place in the row becomes a switcher over the rest (section 10).
    pub fn slot_rects(work: &LRect, n: usize) -> (Vec<LRect>, usize) {
        let (w, h, left, top) = shapes(work).slot;
        let per_row = ((work.width - left - SCENE_PAD + SLOT_GAP) / (w + SLOT_GAP))
            .floor()
            .max(1.0) as usize;
        let slots = (0..n.min(per_row))
            .map(|i| LRect {
                x: work.x + left + i as f64 * (w + SLOT_GAP),
                y: work.y + top,
                width: w,
                height: h,
            })
            .collect();
        (slots, if n > per_row { n - per_row + 1 } else { 0 })
    }

    /// The idle gate's diameter: the drawn size, shrunk only when the entered ring and an orb row
    /// above it would reach the slot rail.
    pub fn gate_size(work: &LRect, gate: f64, cap: f64, rail_bottom: f64) -> f64 {
        let room = work.bottom() - SCENE_PAD - (rail_bottom + SCENE_PAD) - ORB - ORB_GAP;
        gate.min((room / cap).floor()).max(0.0)
    }

    /// The orb arc around a ring of `diameter`, as offsets of each centre from the ring's: from
    /// about 8 o'clock over the top to about 1 o'clock, outside the ring.
    fn orb_centres(diameter: f64, n: usize) -> Vec<(f64, f64)> {
        let r = diameter / 2.0 + ORB_GAP + ORB / 2.0;
        let (from, to) = (210f64.to_radians(), 60f64.to_radians());
        (0..n)
            .map(|i| {
                let a = if n == 1 {
                    std::f64::consts::FRAC_PI_2
                } else {
                    from + (to - from) * i as f64 / (n - 1) as f64
                };
                (r * a.cos(), -r * a.sin())
            })
            .collect()
    }

    /// The entered ring at the bottom left and its orbs: the zone, not the ring, sits on the left
    /// padding, since the 8 o'clock orb hangs left of the ring.
    pub fn ring_and_orbs(work: &LRect, entered_size: f64, n: usize) -> (LRect, Vec<LRect>) {
        let centres = orb_centres(entered_size, n);
        let overhang = centres
            .iter()
            .map(|c| -(c.0 + entered_size / 2.0) + ORB / 2.0)
            .fold(0.0, f64::max);
        let gb = work.bottom() - SCENE_PAD;
        let entered = LRect {
            x: work.x + SCENE_PAD + overhang,
            y: gb - entered_size,
            width: entered_size,
            height: entered_size,
        };
        let (cx, cy) = (entered.x + entered_size / 2.0, gb - entered_size / 2.0);
        let orbs = centres
            .iter()
            .map(|c| LRect {
                x: cx + c.0 - ORB / 2.0,
                y: cy + c.1 - ORB / 2.0,
                width: ORB,
                height: ORB,
            })
            .collect();
        (entered, orbs)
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

    /// The focus view: 40 px right of the zone when the work area has room for it and the padding,
    /// else above the zone with 24 px of clearance. Either way it stays inside the work area and
    /// below the slot rail, shrinking only on a work area too small for its shape (a short
    /// landscape one, such as 1920 by 1080 at 150%: the prototype has no such case).
    pub fn focus_rect(work: &LRect, zone: &LRect, rail_bottom: f64) -> (LRect, bool) {
        let (w, h) = shapes(work).focus;
        let top = rail_bottom.max(work.y) + SCENE_PAD;
        let right = {
            let x = zone.right() + FOCUS_GAP;
            let bottom = work.bottom() - FOCUS_LIFT;
            let height = h.min(bottom - top).max(0.0);
            let width = w.min(work.right() - SCENE_PAD - x).max(0.0);
            LRect {
                x,
                y: bottom - height,
                width,
                height,
            }
        };
        if right.width == w {
            return (right, true);
        }
        let width = w.min(work.width - 2.0 * SCENE_PAD).max(0.0);
        let height = h.min(zone.y - SCENE_PAD - top).max(0.0);
        let above = LRect {
            x: zone.x.min(work.right() - SCENE_PAD - width).max(work.x),
            y: zone.y - SCENE_PAD - height,
            width,
            height,
        };
        // Room for neither at full size: the side with more of it.
        let area = |r: &LRect| r.width * r.height;
        if above.height < h && area(&right) > area(&above) {
            return (right, true);
        }
        (above, false)
    }

    /// The hub screen (ADR-0031, decision 1): below the slot rail with 24 px of clearance and 24 px
    /// inside the work area's other edges. The free area right of `zone` (the orb zone with its
    /// labels) when it is at least SCREEN_MIN, bottom-aligned and flush beside the zone; else the
    /// free area above the zone, flush with its left edge and 24 px above it; else the whole area
    /// below the rail, where it covers the gate. At most SCREEN_MAX either way.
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

    /// The ring's inside at the cap: the square of INSIDE times the entered ring's diameter,
    /// centred in it. A body opened in the ring takes it (#436).
    pub fn inside_at_cap(entered: &LRect) -> LRect {
        let side = INSIDE * entered.width;
        LRect {
            x: entered.x + (entered.width - side) / 2.0,
            y: entered.y + (entered.height - side) / 2.0,
            width: side,
            height: side,
        }
    }

    /// The side of a body's layout box in the ring, as a share of the inside's: a little under the
    /// square inscribed in its circle (0.707), so the header's close control stays clear of the
    /// edge (RING_BOX in apps/ui/src/widget/focus.ts, the page's 70vmin).
    pub const RING_BOX: f64 = 0.70;

    pub fn ring_box(inside: &LRect) -> f64 {
        inside.width * RING_BOX
    }

    /// The widest regular body's width in the ring: 340 px of content and the window's border
    /// (RING_BODY_WIDTH in apps/ui/src/widget/focus.ts). A ring whose box is narrower opens every
    /// body in the outside stage.
    pub const RING_BODY: f64 = 342.0;

    #[derive(Clone, Copy, PartialEq, Eq)]
    enum Side {
        Below,
        Above,
        Right,
        Left,
    }

    /// A label on one side of an orb: centred on it, or flush with its start or end edge, and
    /// slid along that side to stay inside the work area.
    fn label_at(orb: &LRect, side: Side, align: usize, work: &LRect) -> LRect {
        let along = |start: f64, size: f64, lo: f64, hi: f64| {
            let v = match align {
                0 => start + (ORB - size) / 2.0,
                1 => start,
                _ => start + ORB - size,
            };
            v.min(hi - size).max(lo)
        };
        let (x, y) = match side {
            Side::Above | Side::Below => (
                along(orb.x, LABEL_W, work.x, work.right()),
                if side == Side::Above {
                    orb.y - LABEL_GAP - LABEL_H
                } else {
                    orb.bottom() + LABEL_GAP
                },
            ),
            Side::Left | Side::Right => (
                if side == Side::Left {
                    orb.x - LABEL_GAP - LABEL_W
                } else {
                    orb.right() + LABEL_GAP
                },
                along(orb.y, LABEL_H, work.y, work.bottom()),
            ),
        };
        LRect {
            x,
            y,
            width: LABEL_W,
            height: LABEL_H,
        }
    }

    /// Each orb's label (#465): on the side away from the ring's centre when it fits, else the
    /// first side that does, in a fixed order (below, above, right, left). A label fits when it is
    /// inside the work area and meets no orb, slot (its frame included), earlier label, the focus
    /// rect or either ring. On a work area so short that the gate shrank and the orbs crowd (1280 by
    /// 672), the first side clear of all but the rings: the words lie on the ring's art, as before
    /// #465. With neither (no work area the tests know), the away side, inside the area.
    fn label_rects(work: &LRect, plan: &ScenePlan) -> Vec<LRect> {
        let r = plan.entered.width / 2.0;
        let (cx, cy) = (plan.entered.x + r, plan.entered.y + r);
        let mut labels: Vec<LRect> = Vec::with_capacity(plan.orbs.len());
        for orb in &plan.orbs {
            let (dx, dy) = (orb.x + ORB / 2.0 - cx, orb.y + ORB / 2.0 - cy);
            let away = match (dx.abs() > dy.abs(), dx < 0.0, dy < 0.0) {
                (true, true, _) => Side::Left,
                (true, false, _) => Side::Right,
                (false, _, true) => Side::Above,
                (false, _, false) => Side::Below,
            };
            let order = [away, Side::Below, Side::Above, Side::Right, Side::Left];
            let clear = |l: &LRect| {
                l.inside(work)
                    && !l.intersects(&plan.focus)
                    && plan.orbs.iter().chain(&labels).all(|o| !l.intersects(o))
                    && plan
                        .slots
                        .iter()
                        .all(|s| !l.intersects(&s.grown(SLOT_FRAME)))
            };
            let off_rings =
                |l: &LRect| !l.meets_circle(&plan.entered) && !l.meets_circle(&plan.gate);
            let candidates: Vec<LRect> = order
                .iter()
                .flat_map(|&side| (0..3).map(move |align| (side, align)))
                .map(|(side, align)| label_at(orb, side, align, work))
                .collect();
            let found = candidates
                .iter()
                .find(|l| clear(l) && off_rings(l))
                .or_else(|| candidates.iter().find(|l| clear(l)))
                .copied();
            let label = found.unwrap_or_else(|| {
                let l = label_at(orb, away, 0, work);
                LRect {
                    x: l.x.min(work.right() - l.width).max(work.x),
                    y: l.y.min(work.bottom() - l.height).max(work.y),
                    ..l
                }
            });
            labels.push(label);
        }
        labels
    }

    /// The placement rule for the gate's style: the classic ring's `place_scene`, or the door's
    /// `place_door` with its own parts. `style`, `door_scale` and `sockets` are the door's only.
    /// The console's plan here is the closed one; scene.rs places the console with
    /// `console::place_console` itself, since its parts and its open state are its own.
    pub fn place_gate(input: &SceneInput) -> (ScenePlan, Option<door::Door>) {
        match input.style {
            GateStyle::Classic => (place_scene(input), None),
            GateStyle::Console => {
                let c = console::place_console(&console::ConsoleInput {
                    work: input.work,
                    slots: input.slots,
                    open: false,
                });
                (c.plan, None)
            }
            GateStyle::Door => {
                let d = door::place_door(&door::DoorInput {
                    work: input.work,
                    slots: input.slots,
                    orbs: input.orbs,
                    sockets: input.sockets,
                    door_scale: input.door_scale,
                });
                (
                    d.plan,
                    Some(door::Door {
                        scale: d.scale,
                        parts: d.door,
                    }),
                )
            }
        }
    }

    /// The classic gate's placement rule.
    pub fn place_scene(input: &SceneInput) -> ScenePlan {
        let work = &input.work;
        let (slots, switched) = slot_rects(work, input.slots);
        let slot_bodies = slots.iter().map(|s| slot_body_rect(work, s)).collect();
        let rail_bottom = slots.iter().map(LRect::bottom).fold(work.y, f64::max);
        let cap = input.cap.clamp(1.0, 1.5);
        let d = gate_size(work, input.gate, cap, rail_bottom);
        let big = d * cap;
        let (entered, orbs) = ring_and_orbs(work, big, input.orbs);
        let mut all = vec![entered];
        all.extend(orbs.iter().copied());
        let zone = bounding(&all);
        let interior = inside_at_cap(&entered);
        let (focus, focus_right) = focus_rect(work, &zone, rail_bottom);
        let mut plan = ScenePlan {
            gate: LRect {
                x: entered.x,
                y: entered.bottom() - d,
                width: d,
                height: d,
            },
            entered,
            interior,
            orbs,
            labels: Vec::new(),
            zone,
            slots,
            switched,
            focus,
            focus_right,
            collection: focus,
            screen: focus,
            slot_bodies,
        };
        plan.labels = label_rects(work, &plan);
        let mut around = vec![plan.zone];
        around.extend(plan.labels.iter().copied());
        plan.screen = screen_rect(work, &bounding(&around), rail_bottom);
        plan
    }

    /// The tower door (#594, docs/design/desktop-scene.md section 15): the gate's `door` style,
    /// ported from `placeDoor` in apps/ui/src/prototype/gate-door/geometry.ts line for line, so
    /// its numbers hold here too. `place_gate` picks it by style; scene.rs sends its parts to the
    /// page and sets the window region from `door_region`.
    pub mod door {
        use super::super::{Monitor, Rect};
        use super::{
            LRect, SCENE_PAD, SCREEN_MAX, SCREEN_MIN, SLOT_FRAME, ScenePlan, Shape, bounding,
            scene_physical, screen_rect, shapes, slot_body_rect, slot_rects,
        };

        /// The door at full size: as wide as its crown's circle, a crown of half that, then
        /// the jambs.
        pub const DOOR_W: f64 = 760.0;
        pub const DOOR_H: f64 = 1000.0;
        /// The ring's band, as a share of its radius (the inner edge is at 0.8).
        const BAND: f64 = 0.2;
        /// One socket: an orb's box, the pitch between sockets and the plate under each orb.
        pub const SOCKET: f64 = 72.0;
        pub const PITCH: f64 = 136.0;
        pub const PLATE: (f64, f64) = (128.0, 48.0);
        /// A tier of the shelf, top to bottom: rail, orb, gap, plate, foot.
        const TIER_RAIL: f64 = 14.0;
        const TIER_GAP: f64 = 6.0;
        const TIER_FOOT: f64 = 8.0;
        pub const TIER_HEIGHT: f64 = TIER_RAIL + SOCKET + TIER_GAP + PLATE.1 + TIER_FOOT;
        /// The shelf's end caps, and how far it runs past the door's left jamb.
        const END: f64 = 16.0;
        const LIP: f64 = 16.0;
        /// Between the door and the hub screen beside it.
        const HUB_GAP: f64 = 40.0;
        /// The door's size setting's bounds (#593's doorScale), and the least it shrinks to
        /// so the hub screen keeps its least size (#594's floor).
        pub const DOOR_SCALE: (f64, f64) = (0.8, 1.2);
        pub const DOOR_FLOOR: f64 = 0.5;

        /// What the door is placed from.
        #[derive(Clone, Copy, Debug)]
        pub struct DoorInput {
            pub work: LRect,
            pub slots: usize,
            /// Equipped portals on the belt.
            pub orbs: usize,
            /// The belt's limit: sockets drawn, the empty ones too. Never below `orbs`.
            pub sockets: usize,
            /// The setting's doorScale, clamped to DOOR_SCALE.
            pub door_scale: f64,
        }

        /// The two controls in the threshold.
        #[derive(Clone, Copy, Debug, PartialEq)]
        pub struct DoorControls {
            /// "Open the hub" (gold).
            pub hub: LRect,
            /// "All portals".
            pub all: LRect,
        }

        /// The door's own rects: what `rects()` sends as `door` for the `door` style (#595).
        #[derive(Clone, Debug, PartialEq)]
        pub struct DoorParts {
            /// The crown's circle: the ring's box, of which the top half shows.
            pub crown: LRect,
            /// The clear opening between the jambs, under the crown's spring line.
            pub opening: LRect,
            /// The live board hung in the crown.
            pub board: LRect,
            /// Where a portal's body opens inside the doorway; the door never grows for it.
            pub body: LRect,
            pub controls: DoorControls,
            pub shelf: LRect,
            /// Sockets per tier, top tier first.
            pub tiers: Vec<usize>,
            /// Every socket's orb box, in belt order: the first `orbs` hold an orb.
            pub sockets: Vec<LRect>,
        }

        /// The door's placement: the scene's usual plan, with `gate` and `entered` the doorway,
        /// `orbs` the filled sockets, `labels` their plates, `interior` the body, `zone` the door
        /// and its shelf, `focus` and `collection` the stage on the hub screen; and the door's
        /// own parts.
        #[derive(Clone, Debug, PartialEq)]
        pub struct DoorPlan {
            /// The door's size against 760 by 1000: the setting's, less only where the work
            /// area is too small.
            pub scale: f64,
            pub plan: ScenePlan,
            pub door: DoorParts,
        }

        /// What the shell keeps of a placed door beside its `ScenePlan`: its scale and parts.
        #[derive(Clone, Debug, PartialEq)]
        pub struct Door {
            pub scale: f64,
            pub parts: DoorParts,
        }

        /// Sockets per tier: one row while it fits the work area's width, else even rows.
        pub fn tiers(width: f64, sockets: usize) -> Vec<usize> {
            let per_tier = ((width - 2.0 * SCENE_PAD - 2.0 * END) / PITCH)
                .floor()
                .max(1.0) as usize;
            let rows = sockets.div_ceil(per_tier).max(1);
            let each = sockets.div_ceil(rows);
            (0..rows)
                .map(|i| each.min(sockets.saturating_sub(i * each)))
                .collect()
        }

        /// The door's scale: the setting's, shrunk while the hub screen's least size would not
        /// fit beside or above it, but not below DOOR_FLOOR for that; and never past the room
        /// between the slot rail and the shelf, nor the work area's width, whatever the floor.
        /// Returns the scale and whether the hub screen goes beside the door.
        fn door_scale(work: &LRect, top: f64, shelf_top: f64, setting: f64) -> (f64, bool) {
            let setting = setting.clamp(DOOR_SCALE.0, DOOR_SCALE.1);
            let beside_at = work.x + SCENE_PAD + LIP + DOOR_W * setting + HUB_GAP;
            let beside = work.right() - SCENE_PAD - beside_at >= SCREEN_MIN.0;
            let room_above = shelf_top - top;
            let for_hub = if beside {
                room_above
            } else {
                room_above - SCREEN_MIN.1 - SCENE_PAD
            };
            let hub_squeeze = (for_hub / DOOR_H).max(DOOR_FLOOR);
            let fits = (room_above / DOOR_H)
                .min((work.width - 2.0 * SCENE_PAD - 2.0 * LIP) / DOOR_W)
                .max(0.0);
            (setting.min(hub_squeeze).min(fits), beside)
        }

        /// The whole placement rule for the `door` style.
        pub fn place_door(input: &DoorInput) -> DoorPlan {
            let work = &input.work;
            let (slots, switched) = slot_rects(work, input.slots);
            let slot_bodies = slots.iter().map(|s| slot_body_rect(work, s)).collect();
            let rail_bottom = slots.iter().map(LRect::bottom).fold(work.y, f64::max);
            let top = rail_bottom + SCENE_PAD;

            // The shelf first: it stands on the work area's bottom padding, at least as wide as
            // the door.
            let count = input.orbs.max(input.sockets);
            let tiers = tiers(work.width, count);
            let widest = tiers.iter().copied().max().unwrap_or(0) as f64;
            let shelf_height = tiers.len() as f64 * TIER_HEIGHT;
            let shelf_top = work.bottom() - SCENE_PAD - shelf_height;

            let (scale, beside) = door_scale(work, top, shelf_top, input.door_scale);
            let k = |n: f64| n * scale;
            let (width, height) = (k(DOOR_W), k(DOOR_H));
            let shelf = LRect {
                x: work.x + SCENE_PAD,
                y: shelf_top,
                width: (2.0 * END + widest * PITCH).max(width + 2.0 * LIP),
                height: shelf_height,
            };
            let gate = LRect {
                x: shelf.x + LIP,
                y: shelf.y - height,
                width,
                height,
            };
            let crown = LRect {
                height: width,
                ..gate
            };
            let band = BAND * width / 2.0;
            let spring = gate.y + width / 2.0;
            let opening = LRect {
                x: gate.x + band,
                y: spring,
                width: width - 2.0 * band,
                height: gate.bottom() - spring,
            };
            // The door's furniture, in the door's own px (760 by 1000), scaled with it.
            let at = |x: f64, y: f64, w: f64, h: f64| LRect {
                x: gate.x + k(x),
                y: gate.y + k(y),
                width: k(w),
                height: k(h),
            };
            let board = at(160.0, 196.0, 440.0, 270.0);
            let controls = DoorControls {
                hub: at(92.0, 936.0, 280.0, 52.0),
                all: at(388.0, 936.0, 280.0, 52.0),
            };
            let body = at(88.0, 380.0, 584.0, 544.0);

            let mut sockets = Vec::with_capacity(count);
            let mut plates = Vec::with_capacity(count);
            for (row, &n) in tiers.iter().enumerate() {
                let y = shelf.y + row as f64 * TIER_HEIGHT;
                for i in 0..n {
                    let cx = shelf.x + END + PITCH * (i as f64 + 0.5);
                    sockets.push(LRect {
                        x: cx - SOCKET / 2.0,
                        y: y + TIER_RAIL,
                        width: SOCKET,
                        height: SOCKET,
                    });
                    plates.push(LRect {
                        x: cx - PLATE.0 / 2.0,
                        y: y + TIER_RAIL + SOCKET + TIER_GAP,
                        width: PLATE.0,
                        height: PLATE.1,
                    });
                }
            }

            let zone = bounding(&[gate, shelf]);
            let screen = hub_screen(work, &gate, &shelf, &zone, top, rail_bottom, beside);
            let stage = stage_rect(work, &screen);
            let orbs = input.orbs.min(sockets.len());
            DoorPlan {
                scale,
                plan: ScenePlan {
                    gate,
                    entered: gate,
                    interior: body,
                    orbs: sockets[..orbs].to_vec(),
                    labels: plates[..orbs].to_vec(),
                    zone,
                    slots,
                    switched,
                    focus: stage,
                    focus_right: stage.x >= gate.right(),
                    collection: stage,
                    screen,
                    slot_bodies,
                },
                door: DoorParts {
                    crown,
                    opening,
                    board,
                    body,
                    controls,
                    shelf,
                    tiers,
                    sockets,
                },
            }
        }

        /// The hub screen: beside the door when 960 px fit there, else above it, as the
        /// prototype places it; when that leaves less than SCREEN_MIN (the door at its floor),
        /// where `screen_rect` puts it for the door and its shelf, as for the classic gate.
        fn hub_screen(
            work: &LRect,
            gate: &LRect,
            shelf: &LRect,
            zone: &LRect,
            top: f64,
            rail_bottom: f64,
            beside: bool,
        ) -> LRect {
            let height = |room: f64| SCREEN_MAX.1.min(room).max(0.0);
            let screen = if beside {
                let h = height(shelf.y - SCENE_PAD - top);
                LRect {
                    x: gate.right() + HUB_GAP,
                    y: shelf.y - SCENE_PAD - h,
                    width: SCREEN_MAX
                        .0
                        .min(work.right() - SCENE_PAD - gate.right() - HUB_GAP)
                        .max(0.0),
                    height: h,
                }
            } else {
                let h = height(gate.y - SCENE_PAD - top);
                LRect {
                    x: work.x + SCENE_PAD,
                    y: gate.y - SCENE_PAD - h,
                    width: SCREEN_MAX.0.min(work.width - 2.0 * SCENE_PAD).max(0.0),
                    height: h,
                }
            };
            // Half a pixel of slack: a door the hub squeezed leaves exactly 600 above it, which
            // the scale's division and product may round a hair under.
            if screen.width >= SCREEN_MIN.0 - 0.5 && screen.height >= SCREEN_MIN.1 - 0.5 {
                screen
            } else {
                screen_rect(work, zone, rail_bottom)
            }
        }

        /// The stage for a body wider than the door's `body`, and the collection's place: the
        /// outside stage's shape at the hub screen's bottom left, inside it. Neither is ever
        /// open with the hub (one thing on the screen, section 7).
        pub(super) fn stage_rect(work: &LRect, screen: &LRect) -> LRect {
            let (w, h) = shapes(work).focus;
            let (width, height) = (w.min(screen.width), h.min(screen.height));
            LRect {
                x: screen.x,
                y: screen.bottom() - height,
                width,
                height,
            }
        }

        /// The door's part of the window region: three shapes whatever the belt holds, the
        /// crown's ellipse, the jambs under the spring line and the shelf; then each slot with
        /// its frame and the stage while a body or the collection is open, as for the classic
        /// gate. In physical px from the window's top-left.
        pub fn door_region(
            m: &Monitor,
            plan: &ScenePlan,
            door: &DoorParts,
            stage_open: bool,
        ) -> Vec<Shape> {
            let local = |r: &LRect| {
                let p = scene_physical(m, r);
                Rect {
                    x: p.x - m.work.x,
                    y: p.y - m.work.y,
                    ..p
                }
            };
            let gate = &plan.gate;
            let jambs = LRect {
                y: door.opening.y,
                height: gate.bottom() - door.opening.y,
                ..*gate
            };
            let mut shapes = vec![
                Shape::Ellipse(local(&door.crown)),
                Shape::Rect(local(&jambs)),
                Shape::Rect(local(&door.shelf)),
            ];
            shapes.extend(
                plan.slots
                    .iter()
                    .map(|s| Shape::Rect(local(&s.grown(SLOT_FRAME)))),
            );
            if stage_open {
                shapes.push(Shape::Rect(local(&plan.focus)));
            }
            shapes.retain(|(Shape::Ellipse(r) | Shape::Rect(r))| r.width > 0 && r.height > 0);
            shapes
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
            LRect, SCENE_PAD, ScenePlan, Shape, bounding, door, scene_physical, screen_rect,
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

        /// The whole placement rule for the `console` style.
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
            let stage = door::stage_rect(work, &screen);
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
            shapes.retain(|(Shape::Ellipse(r) | Shape::Rect(r))| r.width > 0 && r.height > 0);
            shapes
        }

        // The shell opens the kept windows from these in #700's next PR; until then the tests
        // are their only callers.

        /// A kept body's largest size, the pane's as the design page gives it (section 9; the
        /// pane itself is a pixel less each way inside the panel's border). A body that wants
        /// more scrolls inside.
        #[cfg_attr(not(test), allow(dead_code))]
        pub const KEPT_MAX_W: f64 = 656.0;
        #[cfg_attr(not(test), allow(dead_code))]
        pub const KEPT_MAX_H: f64 = 632.0;
        /// Between kept bodies, and between them and the console.
        #[cfg_attr(not(test), allow(dead_code))]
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
        #[cfg_attr(not(test), allow(dead_code))]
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

    /// One part of a window region, in physical pixels from the window's top-left.
    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    pub enum Shape {
        Ellipse(Rect),
        Rect(Rect),
    }

    /// The scene window's region (ADR-0030, decision 1): the ring (the entered one while the owner is
    /// inside), each orb and its label (#465), each slot with its frame, and the focus frame while a
    /// focus view is open, and the collection's panel while it is open (#466), for a scene window
    /// that covers its monitor's work area. Everything else lets the desktop keep its clicks.
    pub fn scene_region(
        m: &Monitor,
        plan: &ScenePlan,
        entered: bool,
        focus_open: bool,
        collection_open: bool,
    ) -> Vec<Shape> {
        let local = |r: &LRect| {
            let p = scene_physical(m, r);
            Rect {
                x: p.x - m.work.x,
                y: p.y - m.work.y,
                ..p
            }
        };
        let ring = if entered { &plan.entered } else { &plan.gate };
        let mut shapes = vec![Shape::Ellipse(local(ring))];
        shapes.extend(plan.orbs.iter().map(|o| Shape::Ellipse(local(o))));
        shapes.extend(
            plan.slots
                .iter()
                .map(|s| Shape::Rect(local(&s.grown(SLOT_FRAME)))),
        );
        shapes.extend(plan.labels.iter().map(|l| Shape::Rect(local(l))));
        if focus_open {
            shapes.push(Shape::Rect(local(&plan.focus)));
        }
        // The panel draws inside its rect, so the rect is not grown.
        if collection_open {
            shapes.push(Shape::Rect(local(&plan.collection)));
        }
        // An empty part (a focus view squeezed to nothing) adds nothing to a region.
        shapes.retain(|(Shape::Ellipse(r) | Shape::Rect(r))| r.width > 0 && r.height > 0);
        shapes
    }

    /// The region of a body's window on the ring's inside (#436): the ellipse filling the window.
    pub fn ring_region(window: (i32, i32)) -> Shape {
        Shape::Ellipse(Rect {
            x: 0,
            y: 0,
            width: window.0,
            height: window.1,
        })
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

    fn classic(work: LRect, slots: usize, orbs: usize) -> SceneInput {
        SceneInput {
            work,
            style: GateStyle::Classic,
            gate: 620.0,
            cap: 1.11,
            door_scale: 1.0,
            slots,
            orbs,
            sockets: orbs,
        }
    }

    fn scene(work: LRect, slots: usize) -> ScenePlan {
        place_scene(&classic(work, slots, 6))
    }

    fn landscape() -> LRect {
        work_area((LANDSCAPE_PX.0, LANDSCAPE_PX.1), 1.0, Bar::Bottom)
    }

    fn portrait() -> LRect {
        work_area((PORTRAIT_PX.0, PORTRAIT_PX.1), 1.5, Bar::Bottom)
    }

    fn xywh(r: &LRect) -> [f64; 4] {
        [r.x, r.y, r.width, r.height]
    }

    #[test]
    fn the_scene_draws_the_designers_slot_rail_on_both_monitors() {
        let l: Vec<_> = scene(landscape(), 3).slots.iter().map(xywh).collect();
        assert_eq!(
            l,
            [
                [48.0, 40.0, 356.0, 120.0],
                [420.0, 40.0, 356.0, 120.0],
                [792.0, 40.0, 356.0, 120.0]
            ]
        );
        let p: Vec<_> = scene(portrait(), 3).slots.iter().map(xywh).collect();
        assert_eq!(
            p,
            [
                [24.0, 24.0, 432.0, 124.0],
                [472.0, 24.0, 432.0, 124.0],
                [920.0, 24.0, 432.0, 124.0]
            ]
        );
    }

    #[test]
    fn the_focus_view_goes_right_of_the_zone_on_landscape_and_above_it_on_portrait() {
        let l = scene(landscape(), 3);
        assert!(l.focus_right);
        assert_eq!(l.focus.x, l.zone.right() + 40.0);
        assert_eq!(
            [l.focus.width, l.focus.height, l.focus.bottom()],
            [720.0, 644.0, 1312.0]
        );
        let p = scene(portrait(), 3);
        assert!(!p.focus_right);
        assert_eq!([p.focus.width, p.focus.height], [800.0, 672.0]);
        assert!(p.zone.y - p.focus.bottom() >= 24.0);
    }

    #[test]
    fn the_focus_view_goes_right_exactly_when_it_and_the_padding_fit() {
        let at = |width: f64| {
            scene(
                LRect {
                    width,
                    ..landscape()
                },
                3,
            )
        };
        let edge = (at(2560.0).zone.right() + 40.0 + 720.0 + 24.0).ceil();
        let wide = at(edge);
        assert!(wide.focus_right);
        assert_eq!(wide.focus.width, 720.0);
        // One pixel short: the prototype puts it above, where a landscape work area has no room
        // for 644 px under the rail (its rect would leave the area). Here it keeps the side with
        // more room, 1 px narrower, inside the area and clear of the rail.
        let narrow = at(edge - 1.0);
        let area = LRect {
            width: edge - 1.0,
            ..landscape()
        };
        assert!(narrow.focus.inside(&area));
        assert!(narrow.slots.iter().all(|s| !s.intersects(&narrow.focus)));
        assert!(narrow.focus_right && (719.0..720.0).contains(&narrow.focus.width));
    }

    #[test]
    fn a_work_area_too_narrow_beside_the_gate_puts_the_focus_view_above_with_24_px() {
        for wa in [
            portrait(),
            LRect {
                width: 1100.0,
                height: 2000.0,
                ..portrait()
            },
        ] {
            let s = scene(wa, 3);
            assert!(!s.focus_right);
            assert_eq!([s.focus.width, s.focus.height], [800.0, 672.0]);
            assert!(s.zone.y - s.focus.bottom() >= 24.0);
            assert!(s.focus.inside(&wa));
            assert!(s.slots.iter().all(|r| !r.intersects(&s.focus)));
        }
    }

    #[test]
    fn the_gate_keeps_its_drawn_size_bottom_left_with_the_orbs_outside_the_grown_ring() {
        let s = scene(landscape(), 3);
        assert_eq!(s.gate.width, 620.0);
        assert_eq!(s.gate.bottom(), landscape().height - 24.0);
        assert_eq!(s.gate.x, s.entered.x);
        assert_eq!(s.gate.bottom(), s.entered.bottom());
        assert_eq!(s.zone.x, 24.0);
        let r = s.entered.width / 2.0;
        for orb in &s.orbs {
            let gap = (orb.x + 36.0 - (s.entered.x + r)).hypot(orb.y + 36.0 - (s.entered.y + r));
            assert!(gap >= r + 36.0);
        }
        assert!((s.interior.width - 0.72 * s.entered.width).abs() < 1e-9);
        assert!(s.interior.inside(&s.entered));
    }

    #[test]
    fn the_gate_shrinks_to_558_on_landscape_at_150_percent() {
        let s = scene(
            work_area((LANDSCAPE_PX.0, LANDSCAPE_PX.1), 1.5, Bar::Bottom),
            3,
        );
        assert_eq!(s.gate.width, 558.0);
    }

    #[test]
    fn slots_that_do_not_fit_share_a_switcher() {
        let s = scene(
            LRect {
                width: 1000.0,
                height: 700.0,
                ..landscape()
            },
            3,
        );
        // 48 + 2 slots of 356 + 16 + 24 fits 1000 px; a third would need 1372.
        assert_eq!((s.slots.len(), s.switched), (2, 2));
        assert_eq!(scene(landscape(), 3).switched, 0);
    }

    #[test]
    fn every_scene_rect_fits_at_each_scale_with_the_taskbar_on_any_side() {
        for (w, h, _) in [LANDSCAPE_PX, PORTRAIT_PX, SHORT_PX] {
            for scale in [1.0, 1.25, 1.5] {
                for bar in [Bar::Bottom, Bar::Top, Bar::Left, Bar::Right] {
                    let wa = work_area((w, h), scale, bar);
                    for slots in [0, 3, 5] {
                        let s = scene(wa, slots);
                        let mut all = vec![s.zone, s.focus];
                        all.extend(s.slots.iter().copied());
                        for r in &all {
                            assert!(r.inside(&wa), "{r:?} leaves {wa:?}");
                        }
                        if !s.focus_right {
                            assert!(s.zone.y - s.focus.bottom() >= 24.0);
                        }
                        for (i, a) in all.iter().enumerate() {
                            for b in &all[i + 1..] {
                                assert!(!a.intersects(b), "{a:?} and {b:?} overlap");
                            }
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn a_body_under_each_slot_stays_inside_the_work_area_and_meets_no_slot() {
        for (w, h, _) in [LANDSCAPE_PX, PORTRAIT_PX, SHORT_PX] {
            for scale in [1.0, 1.25, 1.5] {
                for bar in [Bar::Bottom, Bar::Top, Bar::Left, Bar::Right] {
                    let wa = work_area((w, h), scale, bar);
                    // 5 slots: a switcher on the narrower areas.
                    for slots in [1, 3, 5] {
                        let s = scene(wa, slots);
                        assert_eq!(s.slot_bodies.len(), s.slots.len());
                        for (slot, r) in s.slots.iter().zip(&s.slot_bodies) {
                            let at = format!("{w}x{h} at {scale}, {bar:?}, {slots} slots: {r:?}");
                            assert!(r.inside(&wa), "{at} leaves {wa:?}");
                            assert!(r.bottom() <= wa.bottom() - 24.0, "{at}");
                            assert!(r.height <= 560.0 && r.height >= 400.0, "{at}");
                            // Under its own slot's frame, starting at its left edge when there is
                            // room, and clear of every slot's frame.
                            assert_eq!(r.y, slot.bottom() + SLOT_FRAME + 8.0, "{at}");
                            assert!(r.x <= slot.x && r.right() > slot.x, "{at}");
                            for other in &s.slots {
                                assert!(!r.intersects(&other.grown(SLOT_FRAME)), "{at}");
                            }
                            // A regular body, 400 px, narrower than the cap (#585): it hangs
                            // from the slot's left edge whenever it fits there, else slides left
                            // only as far as it must; inside, and clear of every slot.
                            let b = slot_body_at(&wa, slot, 400.0);
                            let at = format!("{at}, a 400 px body: {b:?}");
                            assert_eq!([b.y, b.width, b.height], [r.y, 400.0, r.height], "{at}");
                            if slot.x + 400.0 <= wa.right() - 24.0 {
                                assert_eq!(b.x, slot.x, "{at}");
                            } else {
                                assert_eq!(b.right(), wa.right() - 24.0, "{at}");
                            }
                            assert!(b.inside(&wa), "{at} leaves {wa:?}");
                            for other in &s.slots {
                                assert!(!b.intersects(&other.grown(SLOT_FRAME)), "{at}");
                            }
                            // A body as wide as the cap, or wider, lands where the cap is.
                            assert_eq!(slot_body_at(&wa, slot, r.width), *r, "{at}");
                            assert_eq!(slot_body_at(&wa, slot, 5000.0), *r, "{at}");
                        }
                    }
                }
            }
        }
        // The first slot's body on the landscape monitor at 100%: its left edge, 20 px down.
        let l = scene(landscape(), 3);
        assert_eq!(xywh(&l.slot_bodies[0]), [48.0, 180.0, 720.0, 560.0]);
        // The last slot's slides left to stay inside a narrow work area.
        let narrow = LRect {
            width: 1000.0,
            ..landscape()
        };
        let n = scene(narrow, 3);
        assert_eq!(n.slot_bodies[1].right(), 1000.0 - 24.0);
        // Under that area's rightmost slot, a 400 px body starts at the slot's own left edge; one
        // wider than the room left before the edge slides left by exactly the excess.
        let last = n.slots[n.slots.len() - 1];
        assert_eq!(slot_body_at(&narrow, &last, 400.0).x, last.x);
        let room = narrow.right() - 24.0 - last.x;
        let wide = room + 30.0;
        assert!(wide < n.slot_bodies[1].width, "{room}");
        assert_eq!(slot_body_at(&narrow, &last, wide).x, last.x - 30.0);
    }

    /// The orb zone with its labels, as the hub screen keeps clear of it.
    fn zone_and_labels(s: &ScenePlan) -> Vec<LRect> {
        let mut all = vec![s.zone];
        all.extend(s.labels.iter().copied());
        all
    }

    #[test]
    fn the_hub_screen_stays_below_the_rail_inside_the_work_area_and_clear_where_there_is_room() {
        for (w, h, _) in [LANDSCAPE_PX, PORTRAIT_PX, SHORT_PX] {
            for scale in [1.0, 1.25, 1.5] {
                for bar in [Bar::Bottom, Bar::Top, Bar::Left, Bar::Right] {
                    let wa = work_area((w, h), scale, bar);
                    for slots in [0, 3, 5] {
                        let s = scene(wa, slots);
                        let r = s.screen;
                        let at = format!("{w}x{h} at {scale}, {bar:?}, {slots} slots: {r:?}");
                        assert!(r.inside(&wa), "{at} leaves {wa:?}");
                        assert!(r.width <= 1440.0 && r.height <= 960.0, "{at}");
                        let rail = s.slots.iter().map(LRect::bottom).fold(wa.y, f64::max);
                        assert!(r.y >= rail + 24.0, "{at}");
                        for slot in &s.slots {
                            assert!(!r.intersects(&slot.grown(SLOT_FRAME)), "{at}");
                        }
                        // Over the zone only when neither free area holds the smallest screen.
                        let around = zone_and_labels(&s);
                        if around.iter().any(|z| r.intersects(z)) {
                            let b = around.iter().fold(s.zone, |a, z| LRect {
                                x: a.x.min(z.x),
                                y: a.y.min(z.y),
                                width: a.right().max(z.right()) - a.x.min(z.x),
                                height: a.bottom().max(z.bottom()) - a.y.min(z.y),
                            });
                            let beside = wa.right() - 24.0 - (b.right() + 24.0);
                            let tall = wa.bottom() - 24.0 - (rail + 24.0);
                            let above = b.y - 24.0 - (rail + 24.0);
                            assert!(!(beside >= 960.0 && tall >= 600.0), "{at}: room beside");
                            assert!(
                                !(wa.width - 48.0 >= 960.0 && above >= 600.0),
                                "{at}: room above"
                            );
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn the_hub_screen_is_full_size_beside_the_gate_on_landscape_and_above_it_on_portrait() {
        let l = scene(landscape(), 3);
        assert_eq!([l.screen.width, l.screen.height], [1440.0, 960.0]);
        assert_eq!(l.screen.bottom(), landscape().height - 24.0);
        assert!(l.screen.x >= l.zone.right() + 24.0);
        let p = scene(portrait(), 3);
        assert_eq!([p.screen.width, p.screen.height], [1392.0, 960.0]);
        assert!(p.screen.bottom() <= p.zone.y - 24.0);
        for s in [&l, &p] {
            assert!(zone_and_labels(s).iter().all(|z| !s.screen.intersects(z)));
        }
    }

    #[test]
    fn on_a_small_work_area_the_hub_screen_takes_the_area_below_the_rail_over_the_gate() {
        let wa = work_area((SHORT_PX.0, SHORT_PX.1), 1.5, Bar::Bottom);
        let s = scene(wa, 3);
        assert!(s.screen.intersects(&s.gate));
        assert_eq!(s.screen.x, wa.x + 24.0);
        assert_eq!(s.screen.width, wa.width - 48.0);
        assert_eq!(s.screen.y, 160.0 + 24.0);
        assert_eq!(s.screen.bottom(), wa.bottom() - 24.0);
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
    fn the_region_and_every_rect_stay_inside_the_work_area_in_physical_pixels() {
        for (w, h, _) in [LANDSCAPE_PX, PORTRAIT_PX, SHORT_PX] {
            for scale in [1.0, 1.25, 1.5] {
                for bar in [Bar::Bottom, Bar::Top, Bar::Left, Bar::Right] {
                    let m = monitor("zorbulon", true, -1920, (w as i32, h as i32), scale, bar);
                    let s = scene(scene_work(&m), 3);
                    for r in [s.zone, s.focus, s.interior, s.screen]
                        .iter()
                        .chain(&s.slots)
                    {
                        let p = scene_physical(&m, r);
                        assert!(
                            p.x >= m.work.x
                                && p.y >= m.work.y
                                && p.x + p.width <= m.work.x + m.work.width
                                && p.y + p.height <= m.work.y + m.work.height,
                            "{p:?} leaves {:?}",
                            m.work
                        );
                    }
                    let region = scene_region(&m, &s, true, true, false);
                    assert_eq!(
                        region.len(),
                        1 + 6 + s.slots.len() + 6 + 1,
                        "{w}x{h} at {scale}: focus {:?}",
                        s.focus
                    );
                    for shape in region {
                        let (Shape::Ellipse(r) | Shape::Rect(r)) = shape;
                        assert!(r.x >= 0 && r.y >= 0 && r.width > 0 && r.height > 0);
                        assert!(r.x + r.width <= m.work.width && r.y + r.height <= m.work.height);
                    }
                }
            }
        }
    }

    #[test]
    fn the_region_holds_the_focus_frame_only_while_it_is_open() {
        let m = monitor("zorbulon", true, 0, (2560, 1440), 1.0, Bar::Bottom);
        let s = scene(scene_work(&m), 3);
        let shut = scene_region(&m, &s, false, false, false);
        assert_eq!(shut.len(), 1 + 6 + 3 + 6);
        let Shape::Ellipse(ring) = shut[0] else {
            panic!("the ring is not an ellipse");
        };
        assert_eq!(ring, scene_physical(&m, &s.gate));
        assert_eq!((ring.width, ring.height), (620, 620));
        assert!(matches!(
            scene_region(&m, &s, false, true, false).last(),
            Some(Shape::Rect(_))
        ));
        assert_eq!(
            ring_region((400, 400)),
            Shape::Ellipse(Rect {
                x: 0,
                y: 0,
                width: 400,
                height: 400
            })
        );
    }

    #[test]
    fn every_label_fits_beside_its_orb_on_both_monitors_at_100_125_and_150_percent() {
        // And on the short monitor, whose gate shrinks until its orbs crowd: there a label may lie
        // on the ring's art, never on an orb, a slot or another label.
        for (w, h, _) in [LANDSCAPE_PX, PORTRAIT_PX, SHORT_PX] {
            let short = (w, h) == (SHORT_PX.0, SHORT_PX.1);
            for scale in [1.0, 1.25, 1.5] {
                for bar in [Bar::Bottom, Bar::Top, Bar::Left, Bar::Right] {
                    let wa = work_area((w, h), scale, bar);
                    for (slots, orbs) in [(0, 6), (3, 6), (5, 6), (3, 1), (3, 3), (3, 4)] {
                        let s = place_scene(&classic(wa, slots, orbs));
                        let at = format!("{w}x{h} at {scale}, {bar:?}, {slots} slots, {orbs} orbs");
                        assert_eq!(s.labels.len(), orbs);
                        for (i, l) in s.labels.iter().enumerate() {
                            assert_eq!([l.width, l.height], [LABEL_W, LABEL_H]);
                            assert!(l.inside(&wa), "{at}: label {i} leaves the work area");
                            let on_ring = l.meets_circle(&s.entered) || l.meets_circle(&s.gate);
                            assert!(short || !on_ring, "{at}: label {i} on the ring");
                            assert!(!l.intersects(&s.focus), "{at}: label {i} on the stage");
                            for o in s.orbs.iter().chain(s.labels.iter()) {
                                assert!(l == o || !l.intersects(o), "{at}: label {i} meets {o:?}");
                            }
                            for slot in &s.slots {
                                assert!(!l.intersects(&slot.grown(SLOT_FRAME)), "{at}: {i}");
                            }
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn the_top_orbs_label_sits_above_it_and_the_8_oclock_orbs_falls_back_below() {
        let s = scene(landscape(), 3);
        // Away from the ring: above the top orb.
        let (top, top_label) = (&s.orbs[4], &s.labels[4]);
        assert_eq!(top_label.bottom(), top.y - 6.0);
        // Its away side (left) leaves the work area: the first in the fixed order, below.
        assert_eq!(s.labels[0].y, s.orbs[0].bottom() + 6.0);
    }

    #[test]
    fn the_region_holds_every_label_and_every_slot_frame_at_100_125_and_150_percent() {
        let setups = [((2160, 3840), Bar::Bottom), ((2560, 1440), Bar::Left)];
        for (scale, (px, bar)) in [1.0, 1.25, 1.5]
            .into_iter()
            .flat_map(|s| setups.map(|p| (s, p)))
        {
            let m = monitor("zorbulon", true, 0, px, scale, bar);
            let edge = (12.0 * scale).round() as i32;
            let s = scene(scene_work(&m), 3);
            let region = scene_region(&m, &s, false, false, false);
            let local = |r: &LRect| {
                let p = scene_physical(&m, r);
                Rect {
                    x: p.x - m.work.x,
                    y: p.y - m.work.y,
                    ..p
                }
            };
            for l in &s.labels {
                assert!(region.contains(&Shape::Rect(local(l))));
            }
            for slot in &s.slots {
                let framed = local(&slot.grown(SLOT_FRAME));
                assert!(region.contains(&Shape::Rect(framed)));
                let bare = local(slot);
                assert!(framed.x < bare.x && framed.width - bare.width >= 2 * edge - 1);
            }
        }
    }

    #[test]
    fn the_collection_has_a_place_of_its_own_on_both_monitors_at_100_125_and_150_percent() {
        for (w, h, _) in [LANDSCAPE_PX, PORTRAIT_PX] {
            for scale in [1.0, 1.25, 1.5] {
                for bar in [Bar::Bottom, Bar::Top, Bar::Left, Bar::Right] {
                    let wa = work_area((w, h), scale, bar);
                    let s = scene(wa, 3);
                    let c = &s.collection;
                    let at = format!("{w}x{h} at {scale}, {bar:?}");
                    assert!(c.inside(&wa), "{at}: {c:?} leaves the work area");
                    // Room for its grid and its preview column.
                    assert!(c.width >= 640.0 && c.height >= 400.0, "{at}: {c:?}");
                    assert!(
                        !c.meets_circle(&s.entered) && !c.meets_circle(&s.gate),
                        "{at}"
                    );
                    for r in s.orbs.iter().chain(&s.labels) {
                        assert!(!c.intersects(r), "{at}: meets {r:?}");
                    }
                    for slot in &s.slots {
                        assert!(
                            !c.intersects(&slot.grown(SLOT_FRAME)),
                            "{at}: meets {slot:?}"
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn the_region_holds_the_collection_only_while_it_is_open() {
        for (px, scale) in [((2560, 1440), 1.0), ((2160, 3840), 1.5)] {
            let m = monitor("zorbulon", true, 0, px, scale, Bar::Bottom);
            let s = scene(scene_work(&m), 3);
            let shut = scene_region(&m, &s, false, false, false);
            let open = scene_region(&m, &s, false, false, true);
            assert_eq!(open.len(), shut.len() + 1);
            let p = scene_physical(&m, &s.collection);
            let local = Rect {
                x: p.x - m.work.x,
                y: p.y - m.work.y,
                ..p
            };
            assert_eq!(open.last(), Some(&Shape::Rect(local)));
            assert!(!shut.contains(&Shape::Rect(local)));
        }
    }

    #[test]
    fn the_inside_at_the_cap_sits_in_the_entered_ring_at_100_125_and_150_percent() {
        // The drawn 620 px gate holds a 340 px body at 100% and 125%; at 150% the gate shrinks
        // to 558 and a body takes the outside stage.
        for (scale, fits) in [(1.0, true), (1.25, true), (1.5, false)] {
            let m = monitor("zorbulon", true, 0, (2560, 1440), scale, Bar::Bottom);
            let s = scene(scene_work(&m), 3);
            let inside = inside_at_cap(&s.entered);
            assert_eq!(inside, s.interior);
            assert!((inside.width - 0.72 * s.entered.width).abs() < 1e-9);
            assert!(inside.inside(&s.entered) && inside.inside(&scene_work(&m)));
            let (c, e) = (scene_physical(&m, &inside), scene_physical(&m, &s.entered));
            assert!(c.x > e.x && c.y > e.y && c.x + c.width < e.x + e.width);
            assert!(s.slots.iter().all(|r| !r.intersects(&inside)));
            assert_eq!(ring_box(&inside) >= RING_BODY, fits, "at {scale}");
        }
        let s = scene(landscape(), 3);
        // A 620 px gate at its 1.11 cap: an inside of about 495 px and a box of about 347.
        assert!((s.interior.width - 495.5).abs() < 0.1);
        assert!((ring_box(&s.interior) - 346.8).abs() < 0.1);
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
        let s = scene(scene_work(m), 3);
        for r in [s.zone, s.focus].iter().chain(&s.slots) {
            let p = scene_physical(m, r);
            assert!(p.x >= 0 && p.y >= 0 && p.x + p.width <= 2560 && p.y + p.height <= 1392);
        }
        assert_eq!(monitor_or_primary(Some("side"), &both), Some(1));
        assert_eq!(monitor_or_primary(None, &both), Some(0));
    }

    // The tower door (#594, part 1): `place_door`, ported from the prototype's `placeDoor`.

    fn door(work: LRect, orbs: usize, sockets: usize, door_scale: f64) -> door::DoorPlan {
        door::place_door(&door::DoorInput {
            work,
            slots: 3,
            orbs,
            sockets,
            door_scale,
        })
    }

    #[test]
    fn the_door_reproduces_the_prototypes_numbers_on_both_monitors() {
        // apps/ui/src/prototype/gate-door/geometry.ts on the same work areas, at scale 1.
        let l = door(landscape(), 9, 10, 1.0);
        assert_eq!(l.scale, 1.0);
        assert_eq!(xywh(&l.plan.gate), [40.0, 220.0, 760.0, 1000.0]);
        assert_eq!(xywh(&l.door.crown), [40.0, 220.0, 760.0, 760.0]);
        assert_eq!(xywh(&l.door.opening), [116.0, 600.0, 608.0, 620.0]);
        assert_eq!(xywh(&l.door.board), [200.0, 416.0, 440.0, 270.0]);
        assert_eq!(xywh(&l.door.body), [128.0, 600.0, 584.0, 544.0]);
        assert_eq!(xywh(&l.door.controls.hub), [132.0, 1156.0, 280.0, 52.0]);
        assert_eq!(xywh(&l.door.controls.all), [428.0, 1156.0, 280.0, 52.0]);
        assert_eq!(xywh(&l.door.shelf), [24.0, 1220.0, 1392.0, 148.0]);
        assert_eq!(l.door.tiers, [10]);
        assert_eq!(xywh(&l.door.sockets[0]), [72.0, 1234.0, 72.0, 72.0]);
        assert_eq!(xywh(&l.door.sockets[9]), [1296.0, 1234.0, 72.0, 72.0]);
        assert_eq!(xywh(&l.plan.labels[0]), [44.0, 1312.0, 128.0, 48.0]);
        assert_eq!(xywh(&l.plan.screen), [840.0, 236.0, 1440.0, 960.0]);
        assert_eq!((l.plan.orbs.len(), l.plan.labels.len()), (9, 9));

        let l12 = door(landscape(), 12, 12, 1.0);
        assert_eq!(xywh(&l12.door.shelf), [24.0, 1220.0, 1664.0, 148.0]);
        assert_eq!(l12.door.tiers, [12]);
        assert_eq!(xywh(&l12.door.sockets[11]), [1568.0, 1234.0, 72.0, 72.0]);

        let p = door(portrait(), 9, 10, 1.0);
        assert_eq!(xywh(&p.plan.gate), [40.0, 1340.0, 760.0, 1000.0]);
        assert_eq!(xywh(&p.door.shelf), [24.0, 2340.0, 1392.0, 148.0]);
        assert_eq!(xywh(&p.plan.screen), [24.0, 356.0, 1392.0, 960.0]);

        let p12 = door(portrait(), 12, 12, 1.0);
        assert_eq!(xywh(&p12.plan.gate), [40.0, 1192.0, 760.0, 1000.0]);
        assert_eq!(xywh(&p12.door.shelf), [24.0, 2192.0, 848.0, 296.0]);
        assert_eq!(p12.door.tiers, [6, 6]);
        assert_eq!(xywh(&p12.door.sockets[0]), [72.0, 2206.0, 72.0, 72.0]);
        assert_eq!(xywh(&p12.door.sockets[11]), [752.0, 2354.0, 72.0, 72.0]);
        assert_eq!(xywh(&p12.plan.labels[0]), [44.0, 2284.0, 128.0, 48.0]);
        assert_eq!(xywh(&p12.plan.screen), [24.0, 208.0, 1392.0, 960.0]);
    }

    #[test]
    fn every_door_rect_fits_at_each_scale_size_and_belt_with_the_taskbar_on_any_side() {
        for (w, h, _) in [LANDSCAPE_PX, PORTRAIT_PX] {
            for scale in [1.0, 1.25, 1.5] {
                for bar in [Bar::Bottom, Bar::Top, Bar::Left, Bar::Right] {
                    let wa = work_area((w, h), scale, bar);
                    for orbs in [6, 9, 12] {
                        for door_scale in [0.8, 1.0, 1.2] {
                            let s = door(wa, orbs, 12.min(orbs + 1), door_scale);
                            let (p, d) = (&s.plan, &s.door);
                            let case = format!("{wa:?} {orbs} orbs at {door_scale}");
                            assert!(s.scale <= door_scale, "{case}");
                            let parts = [
                                p.gate,
                                d.shelf,
                                d.board,
                                d.body,
                                d.controls.hub,
                                d.controls.all,
                                p.screen,
                                p.focus,
                            ];
                            let all = parts.iter().chain(&d.sockets).chain(&p.labels);
                            for r in all.chain(&p.slots) {
                                assert!(r.inside(&wa), "{case}: {r:?} leaves the work area");
                            }
                            // Nothing of the door, nor the hub screen, over the slot rail.
                            for slot in &p.slots {
                                let framed = slot.grown(SLOT_FRAME);
                                for r in [p.gate, d.shelf, p.screen] {
                                    assert!(!r.intersects(&framed), "{case}: {r:?} on the rail");
                                }
                            }
                            // No plate over a plate or an orb; each plate under its orb.
                            let cells: Vec<_> = d.sockets.iter().chain(&p.labels).collect();
                            for (i, a) in cells.iter().enumerate() {
                                for b in &cells[i + 1..] {
                                    assert!(!a.intersects(b), "{case}: {a:?} and {b:?}");
                                }
                            }
                            for (orb, plate) in p.orbs.iter().zip(&p.labels) {
                                let mid = |r: &LRect| r.x + r.width / 2.0;
                                assert_eq!(mid(orb), mid(plate));
                                assert!(plate.y > orb.bottom());
                            }
                            assert_eq!(p.orbs.len(), orbs);
                            // The hub screen keeps its least size and clears the door and shelf,
                            // except on the landscape monitor at 150% (912 or 960 px tall), where
                            // 600 px fit neither beside the door over its shelf nor above it: there
                            // it goes where screen_rect puts it for the classic gate, over it.
                            assert!(p.screen.width >= 959.5 && p.screen.height >= 599.5);
                            if wa.height >= 1000.0 {
                                assert!(!p.screen.intersects(&p.gate), "{case}");
                                assert!(!p.screen.intersects(&d.shelf), "{case}");
                            } else {
                                let rail = p.slots.iter().map(LRect::bottom).fold(wa.y, f64::max);
                                assert_eq!(p.screen, screen_rect(&wa, &p.zone, rail), "{case}");
                            }
                            assert!(d.body.inside(&p.gate) && p.interior == d.body);
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn the_door_shrinks_for_the_hub_screen_no_lower_than_half_then_the_screen_falls_back() {
        let wa = LRect {
            x: 0.0,
            y: 0.0,
            width: 1100.0,
            height: 1400.0,
        };
        let s = door(wa, 9, 10, 1.0);
        assert_eq!(s.scale, 0.5);
        assert_eq!([s.plan.gate.width, s.plan.gate.height], [380.0, 500.0]);
        let rail = s.plan.slots.iter().map(LRect::bottom).fold(0.0, f64::max);
        assert!(s.plan.gate.y >= rail + 24.0);
        // No room for 960 by 600 beside or above the half-size door: the classic fallback.
        assert_eq!(s.plan.screen, screen_rect(&wa, &s.plan.zone, rail));
        assert!(s.plan.screen.inside(&wa));
        // A little more room: the door shrinks, the hub screen keeps its least size above it.
        let roomy = LRect {
            height: 1800.0,
            ..wa
        };
        let s = door(roomy, 9, 10, 1.0);
        assert!(s.scale > 0.5 && s.scale < 1.0);
        assert!(s.plan.screen.height >= 599.5 && s.plan.screen.bottom() <= s.plan.gate.y);
        // The room under the slot rail wins over the floor: on the landscape monitor at 150%
        // (912 px tall) a half-size door would reach the rail, so it is smaller still.
        let short = work_area((LANDSCAPE_PX.0, LANDSCAPE_PX.1), 1.5, Bar::Bottom);
        let s = door(short, 12, 12, 1.0);
        assert!(s.scale < 0.5);
        let rail = s.plan.slots.iter().map(LRect::bottom).fold(0.0, f64::max);
        assert!((s.plan.gate.y - (rail + 24.0)).abs() < 1e-9);
    }

    #[test]
    fn the_shelf_wraps_into_even_tiers_only_when_one_row_cannot_fit() {
        assert_eq!(door::tiers(landscape().width, 12), [12]);
        assert_eq!(door::tiers(portrait().width, 10), [10]);
        assert_eq!(door::tiers(portrait().width, 12), [6, 6]);
        assert_eq!(door::tiers(portrait().width, 11), [6, 5]);
    }

    #[test]
    fn the_doors_region_is_three_shapes_whatever_the_belt_holds() {
        let m = monitor("side", false, 2560, (2160, 3840), 1.5, Bar::Bottom);
        for orbs in [0, 6, 9, 12] {
            // A belt as full as its limit: one tier of up to 10 sockets on this monitor, else two.
            let s = door(scene_work(&m), orbs, orbs.max(6), 1.0);
            let shapes = door::door_region(&m, &s.plan, &s.door, false);
            assert!(matches!(
                shapes[..3],
                [Shape::Ellipse(_), Shape::Rect(_), Shape::Rect(_)]
            ));
            // Then only the three slots with their frames; the stage while it is open.
            assert_eq!(shapes.len(), 3 + 3);
            assert_eq!(
                door::door_region(&m, &s.plan, &s.door, true).len(),
                3 + 3 + 1
            );
        }
    }

    #[test]
    fn the_gate_is_placed_by_its_style_and_classic_is_todays_rule() {
        for wa in [landscape(), portrait()] {
            // Classic: exactly place_scene, and no door.
            let input = classic(wa, 3, 6);
            assert_eq!(place_gate(&input), (place_scene(&input), None));
            // Door: exactly place_door, with its scale and parts kept.
            let input = SceneInput {
                style: GateStyle::Door,
                door_scale: 1.2,
                sockets: 10,
                ..classic(wa, 3, 9)
            };
            let d = door(wa, 9, 10, 1.2);
            let (plan, got) = place_gate(&input);
            assert_eq!(plan, d.plan);
            let got = got.unwrap();
            assert_eq!((got.scale, got.parts), (d.scale, d.door));
        }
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
                    for r in shapes.iter().map(|(Shape::Ellipse(r) | Shape::Rect(r))| r) {
                        assert!(r.x >= 0 && r.y >= 0);
                        assert!(r.x + r.width <= m.work.width && r.y + r.height <= m.work.height);
                    }
                }
            }
        }
    }

    #[test]
    fn the_gate_places_the_console_closed() {
        for wa in [landscape(), portrait()] {
            let input = SceneInput {
                style: GateStyle::Console,
                ..classic(wa, 3, 9)
            };
            assert_eq!(place_gate(&input), (console_at(wa, 3, false).plan, None));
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
