// The monitors and the desktop scene's geometry. Geometry only, so it's tested here:
// win/monitors.rs reads the real monitors, and scene.rs places the scene's windows.
// - A setup is the set of monitors connected; core hears it with the monitors (windows.rs).
// - The scene goes on the gate monitor, else the primary (monitor_or_primary).

/// An area of the screen, in physical pixels on the virtual screen.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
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

/// The monitor whose key matches, else the primary, else the first: the gate's rule (a gate
/// monitor that is unplugged brings the scene to the primary, and back on replug).
pub fn monitor_or_primary(key: Option<&str>, monitors: &[Monitor]) -> Option<usize> {
    key.and_then(|k| monitors.iter().position(|m| m.key == k))
        .or_else(|| monitors.iter().position(|m| m.primary))
        .or(if monitors.is_empty() { None } else { Some(0) })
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
    /// portal's body opens in; the glance slots as tiles in rows of three above it; and under the
    /// panel, its lowest part, the prompt's row (#974), the command bar's own window. Its
    /// rectangle never changes with the number of portals. scene.rs sends the parts to the page
    /// and sets the window region from `console_region`; bar.rs places the prompt.
    pub mod console {
        use super::super::{Monitor, Rect};
        use super::{
            LRect, SCENE_PAD, ScenePlan, Shape, bounding, scene_physical, scene_work, screen_rect,
            stage_rect,
        };
        use crate::grid::{self, Block, Kind};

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
        /// The most tiles: four rows (ADR-0040; core answers at most twelve).
        pub const MAX_TILES: usize = 4 * PER_ROW;
        /// The prompt (#974): a row the panel's width at the console's foot, SCENE_PAD above the
        /// work area's bottom, with the panel PROMPT_GAP above it. The row itself grows upward
        /// with a longer draft, to PROMPT_ROW_MAX. What the page opens above it (a list, a reply,
        /// the chat) never covers the strip, and never the rail while the console is open
        /// (#1004, `prompt_grown`); the page may ask for at most PROMPT_ABOVE_MAX of it, and the
        /// console and the work area decide how much it gets.
        pub const PROMPT_H: f64 = 44.0;
        pub const PROMPT_GAP: f64 = 8.0;
        /// A draft of six lines (Bar.tsx): the row's 44 and five more lines of 20.
        pub const PROMPT_ROW_MAX: f64 = 144.0;
        pub const PROMPT_ABOVE_MAX: f64 = 2000.0;
        /// The corners of the prompt's parts (#993): the strip's, `--wb-window-radius` in the
        /// `console` family. The prompt's window region rounds each part by it.
        pub const PROMPT_RADIUS: f64 = 10.0;

        /// What the console is placed from.
        #[derive(Clone, Copy, Debug)]
        pub struct ConsoleInput {
            pub work: LRect,
            /// The glance slots: a tile each, up to MAX_TILES.
            pub slots: usize,
            /// Whether the body is open (the shell's state, `scene_console`).
            pub open: bool,
            /// The pane the body's wide layout asks for while the console is grown (ADR-0069,
            /// decision 2), logical px; None: not grown. It only applies while `open`.
            pub grown: Option<(f64, f64)>,
        }

        /// The console's own rects: what `rects()` sends as `console`. `panel` and `tiles` are
        /// where they are now; `strip`, `body`, `rail` and `pane` are always the open state's, so
        /// the page can lay out before it opens, and the grown console's while it is grown.
        /// `prompt` is the prompt's row, open or closed: its own window (bar.rs), never part of
        /// the scene window's region.
        #[derive(Clone, Debug, PartialEq)]
        pub struct ConsoleParts {
            pub panel: LRect,
            pub strip: LRect,
            pub body: LRect,
            pub rail: LRect,
            pub pane: LRect,
            pub tiles: Vec<LRect>,
            pub prompt: LRect,
            pub open: bool,
            pub grown: bool,
        }

        /// The console's placement: the scene's usual plan, with `gate` the panel now and
        /// `entered` the open panel, `interior` and each slot's body the pane, `slots` the tiles,
        /// `zone` the open panel with its tiles and the prompt's row (also while closed, so the
        /// hub screen, the stage and the kept bodies never move when it opens, and nothing covers
        /// the prompt), `focus` and `collection` the stage on the hub screen, no orbs and no
        /// labels; and the console's own parts.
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

        /// The panel's width on `work`, not grown.
        fn panel_width(work: &LRect) -> f64 {
            PANEL_W.min(work.width - 2.0 * SCENE_PAD).max(0.0)
        }

        /// The panel's top line, its body, the rail and the pane, for a panel `width` wide whose
        /// body is `body_h` tall and whose bottom edge is at `bottom`, from `x`.
        fn panel_parts(x: f64, bottom: f64, width: f64, body_h: f64) -> [LRect; 5] {
            let panel = LRect {
                x,
                y: bottom - STRIP_H - body_h,
                width,
                height: STRIP_H + body_h,
            };
            let strip = LRect {
                height: STRIP_H,
                ..panel
            };
            let body = LRect {
                y: strip.bottom(),
                height: body_h,
                ..panel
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
            [panel, strip, body, rail, pane]
        }

        /// The grown console's width and body height (ADR-0069, decision 2) for a pane `wide`
        /// asks for: the whole columns of the band (grid::band) that hold the rail and that pane,
        /// the console's three at least and the band's at most; a body as tall as that pane,
        /// never taller than the most a body may take (the work area less both pads, the prompt's
        /// row and gap and the strip) and never shorter than the open body. The panel's border
        /// comes out of the pane, as in the open console (656 asked, 655 inside the border), so
        /// the pane's own 656 by 632 grows nothing. `body_h` is (the open body's height, that
        /// most).
        fn grown_size(
            work: &LRect,
            width: f64,
            body_h: (f64, f64),
            wide: (f64, f64),
        ) -> (f64, f64) {
            let finite = |v: f64| if v.is_finite() { v } else { 0.0 };
            let band = grid::band(work, width);
            let cols =
                grid::span_for(&band, RAIL_W + finite(wide.0)).clamp(grid::CONSOLE_COLS, band.cols);
            let (open_h, most) = body_h;
            let h = finite(wide.1).min(most).max(open_h);
            (grid::span_width(&band, cols).max(width), h)
        }

        /// The whole placement rule for the console. While it is grown (open, with `grown`),
        /// the panel grows up and to the right from the open panel's bottom-left corner; the
        /// prompt's row, the zone, the hub screen and the old tile rows stay the open
        /// console's (`place_blocks` places the tiles around the grown console).
        pub fn place_console(input: &ConsoleInput) -> ConsolePlan {
            let work = &input.work;
            let width = panel_width(work);
            // The body takes 632, or what a short work area leaves under the tile rows and over
            // the prompt's row; while that is under 360, the top row of tiles goes.
            let wanted = input.slots.min(MAX_TILES);
            let mut rows = wanted.div_ceil(PER_ROW);
            let room_h = |rows: usize| {
                work.height
                    - 2.0 * SCENE_PAD
                    - PROMPT_H
                    - PROMPT_GAP
                    - STRIP_H
                    - rows as f64 * (TILE_H + TILE_GAP)
            };
            while rows > 0 && room_h(rows) < BODY_MIN_H {
                rows -= 1;
            }
            let shown = wanted.min(rows * PER_ROW);
            let body_h = BODY_H.min(room_h(rows)).max(0.0);

            let x = work.x + SCENE_PAD;
            // The prompt is the lowest part; the panel stands PROMPT_GAP above it.
            let prompt = LRect {
                x,
                y: work.bottom() - SCENE_PAD - PROMPT_H,
                width,
                height: PROMPT_H,
            };
            let bottom = prompt.y - PROMPT_GAP;
            let [open_panel, strip, body, rail, pane] = panel_parts(x, bottom, width, body_h);
            let closed_panel = LRect {
                y: bottom - STRIP_H,
                height: STRIP_H,
                ..open_panel
            };
            let grown = input.grown.filter(|_| input.open).map(|wide| {
                let (w, h) = grown_size(work, width, (body_h, room_h(0)), wide);
                panel_parts(x, bottom, w, h)
            });
            let [panel, strip, body, rail, pane] = match grown {
                Some(parts) => parts,
                None if input.open => [open_panel, strip, body, rail, pane],
                None => [closed_panel, strip, body, rail, pane],
            };
            let open_tiles = tiles(x, width, open_panel.y, shown);
            // The old rows stay over the open panel while it is grown.
            let now_tiles = if input.open {
                open_tiles.clone()
            } else {
                tiles(x, width, panel.y, shown)
            };

            let mut all = vec![open_panel, prompt];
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
                    prompt,
                    open: input.open,
                    grown: grown.is_some(),
                },
            }
        }

        /// A prompt with something open above its row (#1004): one window whose region is the
        /// row and `above`, with whatever lies between them (the strip) left to the console.
        #[derive(Clone, Debug, PartialEq)]
        pub struct PromptGrown {
            /// The window's rectangle: from the top of `above` to the row's bottom edge, the
            /// row's width.
            pub window: LRect,
            /// The row, at the window's foot: `row_h` tall, upward from the prompt's bottom.
            pub row: LRect,
            /// Where the page's list, reply or chat shows; None for the row alone, or when
            /// there is no room for it.
            pub above: Option<LRect>,
        }

        impl PromptGrown {
            /// What the page leaves empty between `above` and the row: the window's region has
            /// no pixel there, so the strip under it shows and takes its clicks.
            pub fn hole(&self) -> f64 {
                self.above
                    .map_or(PROMPT_GAP, |a| (self.row.y - a.bottom()).max(0.0))
            }

            /// How far `above` starts from the window's left: the rail's width while the
            /// console is open, nothing while it is closed.
            pub fn left(&self) -> f64 {
                self.above.map_or(0.0, |a| (a.x - self.window.x).max(0.0))
            }
        }

        /// Where a prompt goes whose row is `row_h` tall and whose page wants `above` logical px
        /// over it (#1004). Nothing the prompt opens covers the strip, and nothing covers the
        /// rail while the console is open:
        /// - closed, `above` sits over the tiles, PROMPT_GAP above the strip, the console's
        ///   width, as tall as the work area allows under SCENE_PAD from its top;
        /// - open, it sits in the pane beside the rail, from the pane's foot upward, at most the
        ///   pane's height; grown (ADR-0069), in the grown pane as far as the row's right edge.
        ///
        /// The row keeps the prompt's bottom edge and width, PROMPT_H to PROMPT_ROW_MAX tall; a
        /// row grown past the strip pushes `above` up, never into itself. Anything that is not
        /// a number is the row alone.
        pub fn prompt_grown(work: &LRect, c: &ConsoleParts, row_h: f64, above: f64) -> PromptGrown {
            let ceiling = work.y + SCENE_PAD;
            let most_row = (c.prompt.bottom() - ceiling).max(PROMPT_H);
            let row_h = if row_h.is_nan() {
                PROMPT_H
            } else {
                row_h.clamp(PROMPT_H, PROMPT_ROW_MAX).min(most_row)
            };
            let row = LRect {
                y: c.prompt.bottom() - row_h,
                height: row_h,
                ..c.prompt
            };
            let want = if above.is_nan() {
                0.0
            } else {
                above.clamp(0.0, PROMPT_ABOVE_MAX)
            };
            let (x, width, top, foot) = if c.open {
                // Never past the row's right edge: the window is the row's width, and a grown
                // pane (ADR-0069) is wider.
                let width = c.pane.width.min(row.right() - c.pane.x).max(0.0);
                (c.pane.x, width, c.pane.y, c.pane.bottom())
            } else {
                (row.x, row.width, ceiling, c.panel.y - PROMPT_GAP)
            };
            let foot = foot.min(row.y - PROMPT_GAP);
            let height = want.min(foot - top);
            if height < 1.0 {
                return PromptGrown {
                    window: row,
                    row,
                    above: None,
                };
            }
            let above = LRect {
                x,
                y: foot - height,
                width,
                height,
            };
            PromptGrown {
                window: LRect {
                    y: above.y,
                    height: row.bottom() - above.y,
                    ..row
                },
                row,
                above: Some(above),
            }
        }

        /// A grown prompt's window region: the row and what is above it, in physical px from the
        /// window's top-left. None for the row alone, which is the whole window.
        pub fn prompt_region(m: &Monitor, g: &PromptGrown) -> Option<Vec<Shape>> {
            let above = g.above?;
            let w = scene_physical(m, &g.window);
            let local = |r: &LRect| {
                let p = scene_physical(m, r);
                Shape::Rect(Rect {
                    x: p.x - w.x,
                    y: p.y - w.y,
                    ..p
                })
            };
            Some(vec![local(&above), local(&g.row)])
        }

        /// The console's window region: rectangles only, each tile and the panel (the strip
        /// alone while closed, the grown panel while grown). A body window has none, and the
        /// prompt is its own window, never in it. In physical px from the window's top-left.
        pub fn console_region(m: &Monitor, parts: &ConsoleParts) -> Vec<Shape> {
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
            shapes.retain(|Shape::Rect(r)| r.width > 0 && r.height > 0);
            shapes
        }

        /// A kept body's largest size, the pane's as the design page gives it (section 9; the
        /// pane itself is a pixel less each way inside the panel's border). A body that wants
        /// more scrolls inside. A portal whose manifest asks has its own (KeptSize::max).
        pub const KEPT_MAX_W: f64 = 656.0;
        pub const KEPT_MAX_H: f64 = 632.0;
        /// The largest a portal's own kept size may be (#949): core answers 656..1280 by
        /// 632..1000, and the shell reads nothing past it.
        pub const KEPT_SIZE_MAX: (f64, f64) = (1280.0, 1000.0);
        /// Between kept bodies, and between them and the console.
        pub const KEPT_GAP: f64 = 16.0;
        /// The most bodies kept open (ADR-0040); core holds the same cap and refuses a seventh.
        pub const MAX_KEPT: usize = 6;

        /// One kept body as the flow takes it: the size its page fitted ((0, 0) until it has),
        /// and its portal's own largest size (core's `sizes`, #949; None: KEPT_MAX_W by
        /// KEPT_MAX_H).
        #[derive(Clone, Copy, Debug, Default, PartialEq)]
        pub struct KeptSize {
            pub size: (f64, f64),
            pub max: Option<(f64, f64)>,
        }

        impl From<(f64, f64)> for KeptSize {
            fn from(size: (f64, f64)) -> KeptSize {
                KeptSize { size, max: None }
            }
        }

        /// A kept body's largest size on `work`: its portal's own (`max`), else KEPT_MAX_W by
        /// KEPT_MAX_H, and never past the work area less SCENE_PAD each side.
        pub fn kept_cap(work: &LRect, max: Option<(f64, f64)>) -> (f64, f64) {
            let (w, h) = max.unwrap_or((KEPT_MAX_W, KEPT_MAX_H));
            (
                w.min(work.width - 2.0 * SCENE_PAD).max(0.0),
                h.min(work.height - 2.0 * SCENE_PAD).max(0.0),
            )
        }

        /// A kept body's size as the shell shows it on `work`: its page's own, capped (kept_cap).
        pub fn kept_size(work: &LRect, body: KeptSize) -> (f64, f64) {
            let (w, h) = kept_cap(work, body.max);
            (body.size.0.min(w), body.size.1.min(h))
        }

        /// Where a body the owner placed (#949) sits: at `place` (logical px from the work
        /// area's top-left), moved so it is wholly inside the work area; one that can't fit is
        /// at the work area's top-left.
        pub fn clamp_place(work: &LRect, place: (f64, f64), size: (f64, f64)) -> LRect {
            let (w, h) = size;
            let (x, y) = if w <= work.width && h <= work.height {
                (
                    place.0.clamp(work.x, work.right() - w),
                    place.1.clamp(work.y, work.bottom() - h),
                )
            } else {
                (work.x, work.y)
            };
            LRect {
                x,
                y,
                width: w,
                height: h,
            }
        }

        /// The place to save for a kept window the owner moved (#949): its top-left at `pos`
        /// (physical px on the virtual screen), `size` physical px, on the gate monitor `m`, as
        /// whole logical px from the work area's top-left, wholly inside it (clamp_place).
        /// scene_physical's inverse.
        pub fn window_place(m: &Monitor, pos: (i32, i32), size: (u32, u32)) -> (f64, f64) {
            let logical = |v: i32, origin: i32| f64::from(v - origin) / m.scale;
            let size = (f64::from(size.0) / m.scale, f64::from(size.1) / m.scale);
            let at = (logical(pos.0, m.work.x), logical(pos.1, m.work.y));
            let r = clamp_place(&scene_work(m), at, size);
            // Down, so a body at the far edge stays inside.
            (r.x.floor(), r.y.floor())
        }

        /// Where every kept body sits (#949): one with a saved place there (clamp_place), the
        /// others where place_kept flows them, in their order, as if the placed ones were not
        /// there (an overlap with a placed body is the owner's choice). One with no size yet is
        /// `None`, placed or not.
        pub fn arrange_kept(
            work: &LRect,
            zone: &LRect,
            bodies: &[(KeptSize, Option<(f64, f64)>)],
        ) -> Vec<Option<LRect>> {
            let flowed: Vec<KeptSize> = bodies
                .iter()
                .filter(|(_, place)| place.is_none())
                .map(|(b, _)| *b)
                .collect();
            let mut flow = place_kept(work, zone, &flowed).into_iter();
            bodies
                .iter()
                .map(|(b, place)| match place {
                    Some(at) => {
                        let (w, h) = kept_size(work, *b);
                        (w > 0.0 && h > 0.0).then(|| clamp_place(work, *at, (w, h)))
                    }
                    None => flow.next().flatten(),
                })
                .collect()
        }

        /// A flowing kept body's height in the grid: its own rounded up to whole tile rows
        /// (`rows × 88 − 8`), so the rows beside it line up with its top.
        fn whole_rows(h: f64) -> f64 {
            let row = TILE_H + TILE_GAP;
            let rows = ((h + TILE_GAP) / row - 1e-9).ceil().max(1.0);
            rows * row - TILE_GAP
        }

        /// One kept body as `place_blocks` takes it: its size, the owner's saved place, and
        /// whether it is fixed (placed, or unlocked to move).
        pub type KeptBody = (KeptSize, Option<(f64, f64)>, bool);

        /// Where the tiles and the kept bodies go (ADR-0069, decision 4), through the grid's one
        /// rule (`grid::pack`). `tiles` is each shown glance slot's span (1 or 2 columns), in
        /// the slots' order; `bodies` each kept body in the portal order with the owner's saved
        /// place and whether it is fixed (placed, or unlocked to move). The console is taken as
        /// it is now (closed, open or grown) from its panel's top to the band's floor.
        /// - A fixed body sits at its place (clamp_place) at its own capped size (kept_size), and
        ///   the grid packs around it. A fixed body with no place flows.
        /// - A flowing body is `body_span` columns wide and its capped height rounded up to whole
        ///   rows, held under the band's height.
        /// - A body with no size yet is None, fixed or not, and takes no room.
        ///
        /// Answers the shown tiles' rects (a prefix of `tiles`) and each body's rect, None when
        /// it has no size yet or no room.
        #[allow(dead_code)] // Until scene.rs calls it: the wiring commit removes this.
        pub fn place_blocks(
            work: &LRect,
            console: &ConsoleParts,
            tiles: &[usize],
            bodies: &[KeptBody],
        ) -> (Vec<LRect>, Vec<Option<LRect>>) {
            let band = grid::band(work, panel_width(work));
            let taken = LRect {
                height: (band.floor - console.panel.y).max(0.0),
                ..console.panel
            };
            let mut answers = vec![None; bodies.len()];
            let mut placed = Vec::new();
            let mut blocks = Vec::new();
            // Each flowing body: its index in `bodies` and in `blocks`.
            let mut flowing = Vec::new();
            for (i, (body, place, fixed)) in bodies.iter().enumerate() {
                let (w, h) = body.size;
                if !(w > 0.0 && h > 0.0) {
                    continue;
                }
                let (w, h) = kept_size(work, *body);
                if !(w > 0.0 && h > 0.0) {
                    continue;
                }
                match place.filter(|_| *fixed) {
                    Some(at) => {
                        let r = clamp_place(work, at, (w, h));
                        placed.push(r);
                        answers[i] = Some(r);
                    }
                    None => {
                        flowing.push((i, blocks.len()));
                        blocks.push(Block {
                            kind: Kind::Body,
                            span: grid::body_span(&band, w),
                            height: whole_rows(h).min(band.floor - band.top),
                        });
                    }
                }
            }
            let first_tile = blocks.len();
            blocks.extend(tiles.iter().map(|&span| Block {
                kind: Kind::Tile,
                span: span.clamp(1, 2),
                height: TILE_H,
            }));
            let at = grid::pack(&band, &taken, &placed, &blocks);
            for (i, b) in flowing {
                answers[i] = at[b];
            }
            let shown = at[first_tile..].iter().map_while(|r| *r).collect();
            (shown, answers)
        }

        /// Where each body kept open sits (#700, docs/design/desktop-console.md section 9), in
        /// core's order (the portal order): a first row right of the console, bottom-aligned with it, left to
        /// right 16 px apart; then rows across the work area above the console, its tiles and
        /// every row below, each bottom-aligned 16 px above the highest thing under it. A body
        /// that doesn't fit the row it reaches starts the next. One that fits no fresh row
        /// either takes the room left at the end of an earlier row, under the row above it; one
        /// that fits nowhere, or has no size yet, is `None` (not shown), and the bodies after it
        /// carry on. `zone` is the console's open panel with its tiles and the prompt's row
        /// (`ScenePlan::zone`), the same open or closed, so opening the console never moves them. Each size is capped by
        /// kept_cap: its portal's own, else KEPT_MAX_W by KEPT_MAX_H, never past the work area.
        /// The hub screen may cover them while it is open.
        pub fn place_kept(work: &LRect, zone: &LRect, sizes: &[KeptSize]) -> Vec<Option<LRect>> {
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
                .map(|&body| {
                    let (w, h) = body.size;
                    // Not a positive size (none reported yet, or NaN): nothing to show.
                    if !(w > 0.0 && h > 0.0) {
                        return None;
                    }
                    let (w, h) = kept_size(work, body);
                    if !(w > 0.0 && h > 0.0) {
                        return None;
                    }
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

    #[test]
    fn a_setup_is_its_monitors_in_any_order() {
        let ms = two_monitors();
        let reversed: Vec<Monitor> = ms.iter().rev().cloned().collect();
        assert_eq!(setup_key(&ms), setup_key(&reversed));
        assert_ne!(setup_key(&ms), setup_key(&ms[..1]));
        assert_eq!(setup_key(&ms).len(), 16);
    }

    #[test]
    fn the_gate_monitor_is_its_key_else_the_primary() {
        let ms = two_monitors();
        assert_eq!(monitor_or_primary(Some("side"), &ms), Some(1));
        assert_eq!(monitor_or_primary(Some("gone"), &ms), Some(0));
        assert_eq!(monitor_or_primary(None, &ms), Some(0));
        let no_primary: Vec<Monitor> = ms
            .iter()
            .rev()
            .cloned()
            .map(|m| Monitor {
                primary: false,
                ..m
            })
            .collect();
        assert_eq!(monitor_or_primary(None, &no_primary), Some(0));
        assert_eq!(monitor_or_primary(None, &[]), None);
    }

    // The scene (#389): the geometry's vectors first.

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
        console::place_console(&console::ConsoleInput {
            work,
            slots,
            open,
            grown: None,
        })
    }

    /// The console open and grown to a pane `wide` asks for.
    fn grown_at(work: LRect, slots: usize, wide: (f64, f64)) -> console::ConsolePlan {
        console::place_console(&console::ConsoleInput {
            work,
            slots,
            open: true,
            grown: Some(wide),
        })
    }

    #[test]
    fn the_console_has_the_design_pages_numbers_on_both_monitors() {
        let open = console_at(landscape(), 3, true);
        let c = &open.console;
        // The prompt (#974): the console's width, 44 tall, 24 px above the work area's bottom;
        // the panel 8 px above it.
        assert_eq!(xywh(&c.prompt), [24.0, 1324.0, 880.0, 44.0]);
        assert_eq!(xywh(&c.panel), [24.0, 640.0, 880.0, 676.0]);
        assert_eq!(c.panel.bottom(), c.prompt.y - 8.0);
        assert_eq!(xywh(&c.strip), [24.0, 640.0, 880.0, 44.0]);
        assert_eq!(xywh(&c.body), [24.0, 684.0, 880.0, 632.0]);
        assert_eq!(xywh(&c.rail), [24.0, 684.0, 224.0, 632.0]);
        // The rest of the body, inside the panel's 1 px border on the right and bottom.
        assert_eq!(xywh(&c.pane), [248.0, 684.0, 655.0, 631.0]);
        let tiles: Vec<_> = c.tiles.iter().map(xywh).collect();
        assert_eq!(
            tiles,
            [
                [24.0, 552.0, 288.0, 80.0],
                [320.0, 552.0, 288.0, 80.0],
                [616.0, 552.0, 288.0, 80.0]
            ]
        );
        assert!(c.open);
        assert_eq!(open.plan.interior, c.pane);
        assert!(open.plan.orbs.is_empty() && open.plan.labels.is_empty());
        // The zone holds the prompt's row, so nothing beside the console covers it.
        assert_eq!(xywh(&open.plan.zone), [24.0, 552.0, 880.0, 816.0]);

        // Closed: the strip alone on the same bottom, the tiles moving with its top; the open
        // state's parts and the prompt unchanged.
        let shut = console_at(landscape(), 3, false);
        let s = &shut.console;
        assert_eq!(xywh(&s.panel), [24.0, 1272.0, 880.0, 44.0]);
        assert!(s.tiles.iter().all(|t| t.y == 1184.0));
        assert_eq!(
            (s.strip, s.body, s.rail, s.pane, s.prompt),
            (c.strip, c.body, c.rail, c.pane, c.prompt)
        );
        assert!(!s.open);
        // The zone, the hub screen and the stage do not move when it opens.
        let p = |x: &console::ConsolePlan| (x.plan.zone, x.plan.screen, x.plan.focus);
        assert_eq!(p(&shut), p(&open));
        assert_eq!(xywh(&open.plan.screen), [928.0, 408.0, 1440.0, 960.0]);

        let tall = console_at(portrait(), 3, true);
        assert_eq!(xywh(&tall.console.panel), [24.0, 1760.0, 880.0, 676.0]);
        assert_eq!(xywh(&tall.console.prompt), [24.0, 2444.0, 880.0, 44.0]);
        // Six slots make a second row 8 px above the first.
        let six = console_at(portrait(), 6, true);
        assert_eq!(six.console.tiles.len(), 6);
        assert_eq!(six.console.tiles[0].y, 1672.0);
        assert_eq!(xywh(&six.console.tiles[3]), [24.0, 1584.0, 288.0, 80.0]);
        assert_eq!(xywh(&six.plan.screen), [24.0, 600.0, 1392.0, 960.0]);
    }

    #[test]
    fn the_prompt_is_the_lowest_part_inside_the_work_area_whatever_the_tiles() {
        let wa = |width: f64, height: f64| LRect {
            x: 0.0,
            y: 0.0,
            width,
            height,
        };
        // Full, short and narrow work areas, with no tiles, one row and four.
        for work in [landscape(), wa(1280.0, 600.0), wa(800.0, 1200.0)] {
            for slots in [0, 3, 12] {
                for open in [false, true] {
                    let c = console_at(work, slots, open).console;
                    let case = format!("{work:?} {slots} slots, open {open}");
                    let p = c.prompt;
                    assert!(p.inside(&work), "{case}: {p:?}");
                    assert_eq!(p.bottom(), work.bottom() - 24.0, "{case}");
                    assert_eq!((p.x, p.width, p.height), (c.panel.x, c.panel.width, 44.0));
                    // Every other part is above it: the panel 8 px clear, the tiles over that.
                    assert_eq!(c.panel.bottom(), p.y - 8.0, "{case}");
                    for r in [c.panel, c.strip, c.body, c.rail, c.pane]
                        .iter()
                        .chain(&c.tiles)
                    {
                        assert!(r.bottom() <= p.y - 8.0, "{case}: {r:?} over the prompt");
                    }
                }
            }
        }
        // The narrow one is the work area less 48, as the panel is.
        assert_eq!(
            console_at(wa(800.0, 1200.0), 3, true).console.prompt.width,
            752.0
        );
    }

    #[test]
    fn what_the_prompt_opens_never_meets_the_strip_and_never_the_rail_while_open() {
        // #1004: a result of 60, 200 and 480 px, on a closed and an open console.
        let work = landscape();
        for open in [false, true] {
            let c = console_at(work, 3, open).console;
            // The strip as it shows now: the whole panel while closed, the panel's top line
            // while open.
            let strip = if open { c.strip } else { c.panel };
            for want in [60.0, 200.0, 480.0] {
                let g = console::prompt_grown(&work, &c, 44.0, want);
                let above = g.above.expect("a result has room on this work area");
                assert_eq!(above.height, want, "{open} {want}");
                assert!(!above.intersects(&strip), "{open} {want}: over the strip");
                assert!(!g.row.intersects(&strip));
                assert!(above.inside(&work) && g.window.inside(&work));
                // The row is the prompt's own rect, and the window ends on its bottom edge.
                assert_eq!(xywh(&g.row), xywh(&c.prompt));
                assert_eq!(g.window.bottom(), c.prompt.bottom());
                assert_eq!((g.window.x, g.window.width), (c.prompt.x, c.prompt.width));
                if open {
                    // In the pane, beside the rail, from the pane's foot upward.
                    assert!(!above.intersects(&c.rail), "{want}: over the rail");
                    assert!(above.inside(&c.pane));
                    assert_eq!(above.bottom(), c.pane.bottom());
                    assert_eq!(g.left(), c.rail.width);
                } else {
                    // Over the tiles, 8 px above the strip, the console's width.
                    assert_eq!(above.bottom(), c.panel.y - 8.0);
                    assert_eq!((above.x, above.width), (c.prompt.x, c.prompt.width));
                    assert_eq!(g.left(), 0.0);
                    // The page leaves the strip and its two gaps empty: 8 + 44 + 8.
                    assert_eq!(g.hole(), 60.0);
                }
            }
        }
    }

    #[test]
    fn the_prompt_gets_what_the_console_and_the_work_area_allow_and_no_more() {
        let work = landscape();
        let closed = console_at(work, 3, false).console;
        let open = console_at(work, 3, true).console;
        // The row alone: nothing above, the window is the row, and anything that is not a
        // number is the row too.
        for (row_h, above) in [(44.0, 0.0), (10.0, -5.0), (f64::NAN, f64::NAN)] {
            let g = console::prompt_grown(&work, &closed, row_h, above);
            assert_eq!((g.above, xywh(&g.window)), (None, xywh(&closed.prompt)));
        }
        // Closed, a chat is as tall as the work area allows above the strip: to 24 px under the
        // work area's top, never wider than the console.
        let g = console::prompt_grown(&work, &closed, 44.0, 5000.0);
        let above = g.above.unwrap();
        assert_eq!((above.y, above.bottom()), (24.0, closed.panel.y - 8.0));
        assert_eq!(above.width, 880.0);
        // Open, it takes the pane and no more.
        let g = console::prompt_grown(&work, &open, 44.0, 5000.0);
        assert_eq!(xywh(&g.above.unwrap()), xywh(&open.pane));
        // A draft of six lines makes the row taller, upward, to its most; what is above it
        // moves up, never under the row.
        let g = console::prompt_grown(&work, &closed, 500.0, 200.0);
        assert_eq!(g.row.height, console::PROMPT_ROW_MAX);
        assert_eq!(g.row.bottom(), closed.prompt.bottom());
        assert_eq!(g.above.unwrap().bottom(), g.row.y - 8.0);
        // A work area with no room above the strip: the row alone, never over the strip.
        let short = LRect {
            x: 0.0,
            y: 0.0,
            width: 1280.0,
            height: 150.0,
        };
        let c = console_at(short, 0, false).console;
        let g = console::prompt_grown(&short, &c, 44.0, 300.0);
        assert_eq!(g.above, None);
        assert!(g.window.inside(&short));
    }

    #[test]
    fn a_grown_prompts_region_is_its_row_and_what_is_above_it_with_the_strip_left_out() {
        let m = monitor("a", true, 0, (2560, 1440), 1.0, Bar::Bottom);
        let work = scene_work(&m);
        let c = console_at(work, 3, false).console;
        // The row alone has no region: the whole window is the row.
        assert_eq!(
            console::prompt_region(&m, &console::prompt_grown(&work, &c, 44.0, 0.0)),
            None
        );
        let g = console::prompt_grown(&work, &c, 44.0, 200.0);
        let shapes = console::prompt_region(&m, &g).unwrap();
        // The result at the window's top, the row at its foot, and 60 px of nothing between.
        assert_eq!(
            shapes,
            vec![
                Shape::Rect(Rect {
                    x: 0,
                    y: 0,
                    width: 880,
                    height: 200
                }),
                Shape::Rect(Rect {
                    x: 0,
                    y: 260,
                    width: 880,
                    height: 44
                }),
            ]
        );
        // Open: the result starts past the rail.
        let c = console_at(work, 3, true).console;
        let g = console::prompt_grown(&work, &c, 44.0, 200.0);
        let Shape::Rect(above) = console::prompt_region(&m, &g).unwrap()[0];
        assert_eq!((above.x, above.width), (224, 655));
    }

    #[test]
    fn with_the_console_grown_the_prompt_stays_in_its_row_and_opens_in_the_grown_pane() {
        // ADR-0069: the grown pane is wider and taller than the row; what the prompt opens sits
        // in it, from its foot upward, never past the row's right edge or over the rail.
        let m = monitor("a", true, 0, (2560, 1440), 1.0, Bar::Bottom);
        let work = scene_work(&m);
        let open = console_at(work, 3, true).console;
        let c = grown_at(work, 3, (1200.0, 800.0)).console;
        assert_eq!(c.prompt, open.prompt);
        for want in [60.0, 480.0, 5000.0] {
            let g = console::prompt_grown(&work, &c, 44.0, want);
            let above = g.above.expect("room in the grown pane");
            assert!(
                above.inside(&c.pane) && above.inside(&g.window),
                "{want}: {above:?}"
            );
            assert!(!above.intersects(&c.rail) && !above.intersects(&c.strip));
            assert_eq!(above.bottom(), c.pane.bottom());
            assert_eq!((above.x, above.right()), (c.pane.x, c.prompt.right()));
            assert_eq!(above.height, want.min(c.pane.height));
            assert_eq!(xywh(&g.row), xywh(&c.prompt));
            assert_eq!(g.left(), c.rail.width);
            // Its region stays inside its window.
            let w = scene_physical(&m, &g.window);
            for Shape::Rect(r) in console::prompt_region(&m, &g).unwrap() {
                assert!(r.x >= 0 && r.y >= 0 && r.x + r.width <= w.width, "{r:?}");
                assert!(r.y + r.height <= w.height, "{r:?}");
            }
        }
    }

    #[test]
    fn every_console_rect_fits_at_each_scale_with_the_taskbar_on_any_side_and_none_overlaps() {
        for (w, h, _) in [LANDSCAPE_PX, PORTRAIT_PX, SHORT_PX] {
            for scale in [1.0, 1.25, 1.5] {
                for bar in [Bar::Bottom, Bar::Top, Bar::Left, Bar::Right] {
                    let wa = work_area((w, h), scale, bar);
                    for slots in [0, 3, 6, 12] {
                        for open in [false, true] {
                            let s = console_at(wa, slots, open);
                            let (p, c) = (&s.plan, &s.console);
                            let case = format!("{wa:?} {slots} slots, open {open}");
                            let parts =
                                [c.panel, c.strip, c.body, c.rail, c.pane, c.prompt, p.screen];
                            for r in parts.iter().chain(&c.tiles).chain([&p.focus]) {
                                assert!(r.inside(&wa), "{case}: {r:?} leaves the work area");
                            }
                            // The tiles, the strip, the rail, the pane and the prompt: none over
                            // another.
                            let mut cells = c.tiles.clone();
                            cells.extend([c.prompt, c.panel]);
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
                            // Every view a tile, or behind the last one's switcher.
                            let shown = c.tiles.len();
                            assert!(shown == slots || (shown > 0 && shown < slots), "{case}");
                            let over = if shown < slots { slots - shown + 1 } else { 0 };
                            assert_eq!(p.switched, over, "{case}");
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
        // Short: the body takes what is left over the prompt's row (44 and its 8 px gap), then
        // the top row goes while it is under 360.
        let s = console_at(wa(1280.0, 700.0), 6, true);
        assert_eq!(s.console.tiles.len(), 6);
        assert_eq!(s.console.body.height, 700.0 - 48.0 - 52.0 - 44.0 - 176.0);
        let s = console_at(wa(1280.0, 600.0), 6, true);
        assert_eq!(s.console.tiles.len(), 3);
        assert_eq!(s.console.body.height, 600.0 - 48.0 - 52.0 - 44.0 - 88.0);
        assert_eq!(s.plan.switched, 4);
        // The bottom row is the one kept, 8 px above the panel.
        let top = s.console.panel.y;
        assert!(s.console.tiles.iter().all(|t| t.y == top - 88.0));
        let s = console_at(wa(1280.0, 400.0), 3, true);
        assert!(s.console.tiles.is_empty());
        assert_eq!(s.console.body.height, 400.0 - 48.0 - 52.0 - 44.0);
        for r in [s.console.panel, s.console.pane, s.console.prompt] {
            assert!(r.inside(&wa(1280.0, 400.0)));
        }
    }

    #[test]
    fn nine_tiles_are_three_rows_of_three_twelve_are_four_and_a_thirteenth_is_not_drawn() {
        // The 2560 by 1440 landscape monitor, its work area 2560 by 1392: the body keeps 632.
        let rows = |slots: usize| {
            let c = console_at(landscape(), slots, true);
            let ys: Vec<f64> = c.console.tiles.iter().map(|t| t.y).collect();
            (c, ys)
        };
        let (nine, ys) = rows(9);
        assert_eq!(
            ys,
            [
                552.0, 552.0, 552.0, 464.0, 464.0, 464.0, 376.0, 376.0, 376.0
            ]
        );
        let xs: Vec<f64> = nine.console.tiles.iter().map(|t| t.x).collect();
        assert_eq!(xs, [24.0, 320.0, 616.0].repeat(3));
        assert!(nine.console.tiles.iter().all(|t| t.width == 288.0));
        assert_eq!((nine.console.body.height, nine.plan.switched), (632.0, 0));
        let (twelve, ys) = rows(12);
        assert_eq!(ys[9..], [288.0, 288.0, 288.0]);
        assert_eq!(xywh(&twelve.console.tiles[11]), [616.0, 288.0, 288.0, 80.0]);
        assert_eq!(
            (twelve.console.body.height, twelve.plan.switched),
            (632.0, 0)
        );
        // A thirteenth view is not drawn: twelve tiles, the last a switcher over the two left.
        let (thirteen, _) = rows(13);
        assert_eq!(thirteen.console.tiles, twelve.console.tiles);
        assert_eq!(thirteen.plan.switched, 2);
        // The hub screen and the stage stay clear of four rows of tiles.
        let p = &twelve.plan;
        for t in &twelve.console.tiles {
            assert!(!t.intersects(&p.screen) && !t.intersects(&p.focus), "{t:?}");
        }
    }

    #[test]
    fn a_work_area_too_short_for_four_rows_shrinks_the_body_first_then_drops_the_top_rows() {
        let at = |height: f64| {
            let work = LRect {
                x: 0.0,
                y: 0.0,
                width: 1600.0,
                height,
            };
            let c = console_at(work, 12, true);
            (
                c.console.tiles.len(),
                c.console.body.height,
                c.plan.switched,
            )
        };
        // Four rows while the body has 360 or more under them and over the prompt's row (44 and
        // its 8 px gap): 1000 tall leaves it 504 of 632.
        assert_eq!(at(1000.0), (12, 1000.0 - 48.0 - 52.0 - 44.0 - 352.0, 0));
        assert_eq!(at(856.0), (12, 360.0, 0));
        // A pixel less and the top row goes: nine tiles, the body back to what three rows leave,
        // and the last tile a switcher over the four views left.
        assert_eq!(at(855.0), (9, 855.0 - 48.0 - 52.0 - 44.0 - 264.0, 4));
        // Then the next: 600 tall keeps one row; the switcher shares its last place with ten.
        assert_eq!(at(600.0), (3, 600.0 - 48.0 - 52.0 - 44.0 - 88.0, 10));
        let c = console_at(
            LRect {
                x: 0.0,
                y: 0.0,
                width: 1600.0,
                height: 600.0,
            },
            12,
            true,
        );
        assert!(
            c.console
                .tiles
                .iter()
                .all(|t| t.y == c.console.panel.y - 88.0)
        );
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
                    let shapes = console::console_region(&m, &shut.console);
                    assert!(shapes.iter().all(|s| matches!(s, Shape::Rect(_))));
                    assert_eq!(shapes.len(), slots + 1);
                    // The panel while closed is the strip alone: 44 tall, on the open one's bottom.
                    let panel = shut.console.panel;
                    assert_eq!(panel.height, shut.console.strip.height);
                    assert_eq!(panel.bottom(), shut.console.body.bottom());
                    assert_eq!(shapes[slots], Shape::Rect(local(&panel)));
                    // Open, and grown (ADR-0069): the panel as it is, no stage.
                    let open = console_at(scene_work(&m), slots, true);
                    let grown = grown_at(scene_work(&m), slots, (1200.0, 800.0));
                    for c in [&open.console, &grown.console] {
                        let shapes = console::console_region(&m, c);
                        assert!(shapes.iter().all(|s| matches!(s, Shape::Rect(_))));
                        assert_eq!(shapes.len(), c.tiles.len() + 1);
                        assert_eq!(shapes[c.tiles.len()], Shape::Rect(local(&c.panel)));
                        for r in shapes.iter().map(|Shape::Rect(r)| r) {
                            assert!(r.x >= 0 && r.y >= 0);
                            assert!(
                                r.x + r.width <= m.work.width && r.y + r.height <= m.work.height
                            );
                        }
                    }
                }
            }
        }
    }

    // Bodies kept open (#700): docs/design/desktop-console.md section 9.

    fn kept_at(work: LRect, slots: usize, sizes: &[(f64, f64)]) -> (LRect, Vec<Option<LRect>>) {
        let zone = console_at(work, slots, false).plan.zone;
        let sizes: Vec<console::KeptSize> = sizes.iter().map(|&s| s.into()).collect();
        (zone, console::place_kept(&work, &zone, &sizes))
    }

    #[test]
    fn a_portals_own_kept_size_caps_it_and_the_work_area_caps_every_size() {
        let wa = landscape();
        let zone = console_at(wa, 3, false).plan.zone;
        let own = console::KeptSize {
            size: (2000.0, 2000.0),
            max: Some((1280.0, 1000.0)),
        };
        // Its own 1280 by 1000, right of the console; one without keeps the pane's 656 by 632.
        let at = console::place_kept(&wa, &zone, &[own]);
        assert_eq!(xywh(&at[0].expect("shown")), [920.0, 368.0, 1280.0, 1000.0]);
        let at = console::place_kept(&wa, &zone, &[(2000.0, 2000.0).into()]);
        assert_eq!(at[0].map(|r| (r.width, r.height)), Some((656.0, 632.0)));
        // A work area smaller than its own size: never past it less 24 px each side.
        let small = LRect {
            x: 0.0,
            y: 0.0,
            width: 1000.0,
            height: 700.0,
        };
        assert_eq!(console::kept_size(&small, own), (952.0, 652.0));
        assert_eq!(console::kept_cap(&small, None), (656.0, 632.0));
    }

    #[test]
    fn a_placed_kept_body_stays_wholly_inside_the_work_area() {
        let wa = landscape();
        let r = |x, y| xywh(&console::clamp_place(&wa, (x, y), (400.0, 300.0)));
        assert_eq!(r(100.0, 200.0), [100.0, 200.0, 400.0, 300.0]);
        // Past an edge: moved back in, on that side only.
        assert_eq!(r(2400.0, -50.0), [2160.0, 0.0, 400.0, 300.0]);
        assert_eq!(r(-10.0, 1300.0), [0.0, 1092.0, 400.0, 300.0]);
        // A work area that is not at 0, 0 (a taskbar on the left).
        let left = work_area((LANDSCAPE_PX.0, LANDSCAPE_PX.1), 1.0, Bar::Left);
        let at = console::clamp_place(&left, (0.0, 0.0), (400.0, 300.0));
        assert_eq!((at.x, at.y), (48.0, 0.0));
        // Larger than the work area: at its top-left.
        let big = console::clamp_place(&wa, (500.0, 500.0), (3000.0, 300.0));
        assert_eq!((big.x, big.y), (0.0, 0.0));
        // A window the owner moved on the 150% side monitor: its place in logical px from that
        // work area's top-left, which scene_physical puts back at the same pixels; dragged onto
        // the other monitor, it is saved at the gate monitor's edge.
        let side = &two_monitors()[1];
        let at = console::window_place(side, (2560 + 150, 300), (600, 450));
        assert_eq!(at, (100.0, 200.0));
        let back = scene_physical(
            side,
            &console::clamp_place(&scene_work(side), at, (400.0, 300.0)),
        );
        assert_eq!((back.x, back.y), (2710, 300));
        assert_eq!(
            console::window_place(side, (0, 300), (600, 450)),
            (0.0, 200.0)
        );
    }

    #[test]
    fn a_placed_kept_body_sits_at_its_place_and_the_others_flow_as_if_it_were_not_there() {
        let wa = landscape();
        let zone = console_at(wa, 3, false).plan.zone;
        let b = |w, h| console::KeptSize::from((w, h));
        let bodies = [
            (b(400.0, 300.0), None),
            (b(500.0, 400.0), Some((1000.0, 100.0))),
            (b(400.0, 300.0), None),
            // Placed, with no size yet: not shown.
            (b(0.0, 0.0), Some((10.0, 10.0))),
        ];
        let at = console::arrange_kept(&wa, &zone, &bodies);
        assert_eq!(xywh(&at[1].expect("placed")), [1000.0, 100.0, 500.0, 400.0]);
        assert_eq!(at[3], None);
        // The flowed two are where place_kept puts them with no placed body among them.
        let alone = console::place_kept(&wa, &zone, &[b(400.0, 300.0), b(400.0, 300.0)]);
        assert_eq!((at[0], at[2]), (alone[0], alone[1]));
        assert_eq!(
            xywh(&at[2].expect("flowed")),
            [1336.0, 1068.0, 400.0, 300.0]
        );
    }

    #[test]
    fn kept_bodies_fill_a_row_right_of_the_console_then_a_row_above_it() {
        let (zone, at) = kept_at(landscape(), 3, &[(400.0, 300.0); 4]);
        // The console: 880 wide from 24, its tiles from 552, its bottom (the prompt's) at 1368.
        assert_eq!(xywh(&zone), [24.0, 552.0, 880.0, 816.0]);
        let at: Vec<[f64; 4]> = at.iter().map(|r| xywh(&r.expect("shown"))).collect();
        assert_eq!(
            at,
            [
                [920.0, 1068.0, 400.0, 300.0],
                [1336.0, 1068.0, 400.0, 300.0],
                [1752.0, 1068.0, 400.0, 300.0],
                // 2168 + 400 passes 2536: the next row, 16 over the tiles, from the left.
                [24.0, 236.0, 400.0, 300.0],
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
                [24.0, 436.0, 600.0, 100.0],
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
                        taken.extend([c.console.panel, c.console.prompt]);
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

    // The grown console and the grid (ADR-0069, decisions 2 and 4).

    #[test]
    fn the_grown_console_takes_whole_columns_up_and_right_from_the_same_foot() {
        let open = console_at(landscape(), 3, true).console;
        let g = grown_at(landscape(), 3, (1200.0, 800.0)).console;
        // 224 + 1200 needs five columns of 288; the body is the 800 asked, the border inside it.
        assert!(g.grown && g.open);
        assert_eq!(xywh(&g.panel), [24.0, 472.0, 1472.0, 844.0]);
        assert_eq!(xywh(&g.strip), [24.0, 472.0, 1472.0, 44.0]);
        assert_eq!(xywh(&g.rail), [24.0, 516.0, 224.0, 800.0]);
        assert_eq!(xywh(&g.pane), [248.0, 516.0, 1247.0, 799.0]);
        assert_eq!(g.prompt, open.prompt);
        // The pane's own 656 by 632 is the open console, three columns: nothing grows. An ask of
        // 656 wide and taller stays three columns and only grows taller.
        let least = grown_at(landscape(), 3, (656.0, 632.0)).console;
        assert_eq!(
            (least.panel, least.pane, least.rail),
            (open.panel, open.pane, open.rail)
        );
        let taller = grown_at(landscape(), 3, (656.0, 900.0)).console;
        assert_eq!(xywh(&taller.panel), [24.0, 372.0, 880.0, 944.0]);
        assert_eq!(xywh(&taller.pane), [248.0, 416.0, 655.0, 899.0]);
        // One pixel more than the pane takes a fourth column.
        let wider = grown_at(landscape(), 3, (657.0, 632.0)).console;
        assert_eq!(wider.panel.width, 1176.0);
        // Closed, there is nothing to grow.
        let shut = console::place_console(&console::ConsoleInput {
            work: landscape(),
            slots: 3,
            open: false,
            grown: Some((1200.0, 800.0)),
        });
        assert_eq!(shut, console_at(landscape(), 3, false));
        assert!(!shut.console.grown);

        let asks = [
            (656.0, 632.0),
            (1000.0, 700.0),
            (1200.0, 800.0),
            (1600.0, 1000.0),
            (5000.0, 5000.0),
            (f64::NAN, f64::INFINITY),
        ];
        for (w, h, _) in [LANDSCAPE_PX, PORTRAIT_PX] {
            for scale in [1.0, 1.25, 1.5] {
                let work = work_area((w, h), scale, Bar::Bottom);
                let band = crate::grid::band(&work, 880.0_f64.min(work.width - 48.0));
                for slots in [0, 3, 12] {
                    let o = console_at(work, slots, true).console;
                    for wide in asks {
                        let c = grown_at(work, slots, wide).console;
                        let case = format!("{work:?} {slots} slots, {wide:?}");
                        for r in [c.panel, c.strip, c.body, c.rail, c.pane, c.prompt] {
                            assert!(r.inside(&work), "{case}: {r:?} leaves the work area");
                        }
                        // The foot and the prompt stay; it is never smaller than open.
                        assert_eq!((c.panel.x, c.panel.bottom()), (o.panel.x, o.panel.bottom()));
                        assert_eq!(c.prompt, o.prompt, "{case}");
                        assert!(c.panel.width >= o.panel.width, "{case}");
                        assert!(c.body.height >= o.body.height, "{case}");
                        // Whole columns of the band, the console's three at least.
                        let cols = (3..=band.cols).find(|&n| {
                            (crate::grid::span_width(&band, n) - c.panel.width).abs() < 1e-6
                        });
                        assert!(cols.is_some(), "{case}: {} wide", c.panel.width);
                        // The rail keeps its width; the pane is the rest, inside the border.
                        assert_eq!(c.rail.width, console::RAIL_W, "{case}");
                        assert!(c.pane.inside(&c.body) && c.rail.inside(&c.body), "{case}");
                        assert_eq!(c.pane.right(), c.body.right() - 1.0, "{case}");
                        assert_eq!(c.strip.y, c.panel.y);
                        // What is asked for, its border inside, where the work area has the
                        // room.
                        let fits_w = crate::grid::span_width(&band, band.cols) >= 224.0 + wide.0;
                        if wide.0.is_finite() && fits_w {
                            assert!(c.pane.width >= wide.0 - 1.0, "{case}");
                        }
                        let most = work.height - 48.0 - 44.0 - 8.0 - 44.0;
                        if !wide.1.is_finite() {
                            // Not a size: the open body's height.
                            assert_eq!(c.body.height, o.body.height, "{case}");
                        } else if wide.1 <= most {
                            assert!(c.pane.height >= wide.1 - 1.0, "{case}");
                        } else {
                            assert_eq!(c.body.height, most, "{case}");
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn kept_bodies_and_tiles_pack_around_the_console_closed_and_grown() {
        let work = landscape();
        let sized = |w: f64, h: f64| console::KeptSize {
            size: (w, h),
            max: None,
        };
        let bodies = [
            // Flowing: two columns, and 300 rounded up to four tile rows (344).
            (sized(500.0, 300.0), None, false),
            // Placed by the owner: at its place, its own size.
            (sized(400.0, 250.0), Some((1600.0, 200.0)), true),
            // No size yet.
            (sized(0.0, 0.0), None, false),
        ];
        let closed = console_at(work, 4, false).console;
        let (tiles, at) = console::place_blocks(&work, &closed, &[1; 4], &bodies);
        assert_eq!(
            at.iter().map(|r| r.as_ref().map(xywh)).collect::<Vec<_>>(),
            [
                Some([912.0, 1024.0, 584.0, 344.0]),
                Some([1600.0, 200.0, 400.0, 250.0]),
                None
            ]
        );
        // Four tiles over the closed console: two rows of two.
        assert_eq!(
            tiles.iter().map(xywh).collect::<Vec<_>>(),
            [
                [24.0, 1184.0, 436.0, 80.0],
                [468.0, 1184.0, 436.0, 80.0],
                [24.0, 1096.0, 436.0, 80.0],
                [468.0, 1096.0, 436.0, 80.0],
            ]
        );
        // Grown over five columns to the top: no room over it, so the tiles stack beside the
        // body from the floor, the fourth's top on the body's top, and the fifth spans both.
        let grown = grown_at(work, 5, (1100.0, 5000.0)).console;
        assert_eq!((grown.panel.y, grown.panel.width), (24.0, 1472.0));
        let (tiles, at) = console::place_blocks(&work, &grown, &[1; 5], &bodies);
        assert_eq!(
            at[0].map(|r| xywh(&r)),
            Some([1504.0, 1024.0, 584.0, 344.0])
        );
        assert_eq!(at[1].map(|r| xywh(&r)), Some([1600.0, 200.0, 400.0, 250.0]));
        assert_eq!(
            tiles.iter().map(xywh).collect::<Vec<_>>(),
            [
                [2096.0, 1288.0, 288.0, 80.0],
                [2096.0, 1200.0, 288.0, 80.0],
                [2096.0, 1112.0, 288.0, 80.0],
                [2096.0, 1024.0, 288.0, 80.0],
                [1504.0, 936.0, 880.0, 80.0],
            ]
        );
        // Nothing overlaps the grown console but the body the owner placed over it.
        for r in tiles.iter().chain(at[0].iter()) {
            assert!(!r.intersects(&grown.panel), "{r:?}");
        }
    }
}
