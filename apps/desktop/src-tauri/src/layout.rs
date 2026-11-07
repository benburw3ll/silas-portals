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
    dock.monitor
        .as_ref()
        .and_then(|k| monitors.iter().position(|m| &m.key == k))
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

#[cfg(test)]
mod tests {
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
}
