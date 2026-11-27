// The one spring every move on the desktop rides (ADR-0069, decision 5). The shell steps its own
// windows along it on a timer (scene.rs) while the scene page (apps/ui) draws the panel, the rail
// and the tiles with the same function and the same pinned samples in its tests. Plain functions
// of time and distance, so they are tested here; and Windows' own animation setting, which turns
// every move into a jump.
use windows_sys::Win32::UI::WindowsAndMessaging::{
    SPI_GETCLIENTAREAANIMATION, SystemParametersInfoW,
};

use crate::layout::scene::LRect;

/// Whether Windows asks for reduced motion: its "Animation effects" setting off (the client area
/// animation). When Windows cannot say, motion stays on.
pub fn reduced_by_windows() -> bool {
    let mut on: i32 = 1;
    // SAFETY: SPI_GETCLIENTAREAANIMATION writes one BOOL through the pointer, a local here.
    let ok =
        unsafe { SystemParametersInfoW(SPI_GETCLIENTAREAANIMATION, 0, (&raw mut on).cast(), 0) };
    ok != 0 && on == 0
}

/// How long every move takes.
pub const MOVE_MS: u64 = 520;
/// How much later a window whose top rises starts (ADR-0070): the page begins its own move a
/// frame after the shell says it, and a window ahead of it covers the console's strip.
pub const RISE_LAG_MS: u64 = 16;
/// How long the shell's part of a move takes: MOVE_MS and a rising window's late start. Every
/// block starts together (ADR-0070): started apart, the console's edge ran over the tiles that
/// had not left yet.
pub const TOTAL_MS: u64 = MOVE_MS + RISE_LAG_MS;
/// The most a block goes past its place, in logical px: under the grid's 8 px gutter, so it
/// never crosses into its neighbour.
pub const OVERSHOOT_PX: f64 = 6.0;
/// How far the spring goes past its end at most, as a share of the travel (at about 0.55 of the
/// time; the true peak is 0.05428).
pub const PEAK: f64 = 0.0543;

/// The spring's damping ratio and natural frequency (per share of the move's time).
const ZETA: f64 = 0.68;
const OMEGA: f64 = 7.8;

/// Where a move is at `x`, the share of its time gone: 0 at or before the start, exactly 1 at or
/// after the end, past 1 between 0.4 and the end (furthest at 0.55). An underdamped spring's step
/// response, `1 − e^(−ζΩx)·(cos(Ω_d·x) + (ζΩ/Ω_d)·sin(Ω_d·x))`, Ω_d = Ω·√(1−ζ²).
pub fn spring(x: f64) -> f64 {
    if x.is_nan() || x <= 0.0 {
        return 0.0;
    }
    if x >= 1.0 {
        return 1.0;
    }
    let damped = OMEGA * (1.0 - ZETA * ZETA).sqrt();
    let decay = ZETA * OMEGA;
    1.0 - (-decay * x).exp() * ((damped * x).cos() + decay / damped * (damped * x).sin())
}

/// The spring for a move `travel` logical px long, its overshoot held to OVERSHOOT_PX: the
/// spring as it is up to its end, and the part past the end scaled down on a long move.
pub fn eased(x: f64, travel: f64) -> f64 {
    let p = spring(x);
    if p <= 1.0 {
        return p;
    }
    let reach = PEAK * travel.abs();
    let k = if reach > OVERSHOOT_PX {
        OVERSHOOT_PX / reach
    } else {
        1.0
    };
    1.0 + (p - 1.0) * k
}

/// The spring with no overshoot: as it is up to its place, then there. A size that shrinks rides
/// it, so it never goes under the smaller of its start and its end.
pub fn landed(x: f64) -> f64 {
    spring(x).min(1.0)
}

/// Where a rect moving from `from` to `to` is at `x`: its x, y, width and height each eased by
/// its own travel, as the page animates those four numbers. A width or height that shrinks lands
/// on its place without going past it (`landed`), and so does the x or y beside it, so a surface
/// never shrinks below its own least size (ADR-0069, decision 5) and the edge that stays (the
/// console's foot as it sinks) stays. `from` at or before the start, `to` at or after the end;
/// a size is never under the smaller of its start and its end, nor negative.
pub fn between(from: &LRect, to: &LRect, x: f64) -> LRect {
    let at = |a: f64, b: f64, past: bool| {
        if x.is_nan() || x <= 0.0 {
            a
        } else if x >= 1.0 {
            b
        } else if past {
            a + (b - a) * eased(x, b - a)
        } else {
            a + (b - a) * landed(x)
        }
    };
    let (wider, taller) = (to.width >= from.width, to.height >= from.height);
    LRect {
        x: at(from.x, to.x, wider),
        y: at(from.y, to.y, taller),
        width: at(from.width, to.width, wider)
            .max(from.width.min(to.width))
            .max(0.0),
        height: at(from.height, to.height, taller)
            .max(from.height.min(to.height))
            .max(0.0),
    }
}

/// The share of its time at which a move first reaches its place: where the spring first passes
/// 1 (about 0.4055), the first root of `cos(Ω_d·x) + (ζΩ/Ω_d)·sin(Ω_d·x)` past 0.
pub fn arrival() -> f64 {
    let damped = OMEGA * (1.0 - ZETA * ZETA).sqrt();
    (std::f64::consts::PI - (damped / (ZETA * OMEGA)).atan()) / damped
}

/// Where a window the shell moves is at `x` of its move (ADR-0070, ADR-0071): its top-left where
/// the spring has it (`between`), and each way one of its two sizes. A width or height that
/// shrinks is its end size from the start; one that grows keeps its start size until the move
/// first reaches its place (`arrival`, about 0.4 of the time), then is its end size for the rest
/// of the move. So a window is resized once and never on its way: a web view resized every frame
/// lays its page out again each time and its picture trails its frame, which made every move
/// choppy. A growing window takes its end size as the pane the page draws arrives, so a body
/// never shows its small layout in the corner of a pane that has landed. What it does not cover
/// of a moving pane is the console's surface, the body's own colour, so the pane reads as one.
pub fn riding(from: &LRect, to: &LRect, x: f64) -> LRect {
    if x >= 1.0 {
        return *to;
    }
    let arrived = x >= arrival();
    let size = |a: f64, b: f64| if b <= a || arrived { b } else { a };
    LRect {
        width: size(from.width, to.width),
        height: size(from.height, to.height),
        ..between(from, to, x)
    }
}

/// Whether a docked window, the prompt's row (#1295), whose left edge and foot stay while the
/// console grows and shrinks round them, has its end place `x` of the way through its move. It
/// follows `riding`'s sizes: one that grows a width or a height takes its end place as the move
/// first reaches its own (`arrival`), one that only shrinks from the start. It has no place
/// between its two, so it is placed once: its foot stays, and its top is where its size puts it.
pub fn docked(grows: bool, x: f64) -> bool {
    x >= 1.0 || !grows || x >= arrival()
}

/// How much later than the move's start the window going from `from` to `to` starts.
pub fn start_lag(from: &LRect, to: &LRect) -> u64 {
    if to.y < from.y { RISE_LAG_MS } else { 0 }
}

/// The share of its move a window has made `elapsed_ms` after it started.
pub fn progress(elapsed_ms: u64) -> f64 {
    (elapsed_ms as f64 / MOVE_MS as f64).min(1.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Every ten-thousandth of the move.
    fn samples() -> impl Iterator<Item = f64> {
        (0..=10_000).map(|i| f64::from(i) / 10_000.0)
    }

    #[test]
    fn the_spring_has_the_pinned_samples_the_page_has() {
        let pins = [
            (0.10, 0.2099),
            (0.25, 0.7189),
            (0.40, 0.9949),
            (0.50, 1.0495),
            (0.55, 1.0543),
            (0.75, 1.0235),
            (0.90, 1.0035),
        ];
        for (x, want) in pins {
            assert!((spring(x) - want).abs() < 5e-5, "{x}: {}", spring(x));
        }
        // Still at the start before it, exactly at the end after it.
        for x in [-1.0, 0.0, f64::NAN] {
            assert_eq!(spring(x), 0.0);
        }
        assert_eq!((spring(1.0), spring(3.0)), (1.0, 1.0));
        // It passes its place at 0.4 of the time, and is furthest past it at 0.55, by PEAK.
        let first_past = samples().find(|&x| spring(x) > 1.0).unwrap();
        assert!((0.40..0.41).contains(&first_past), "{first_past}");
        let (most, at) = samples()
            .map(|x| (spring(x), x))
            .fold((0.0, 0.0), |a, b| if b.0 > a.0 { b } else { a });
        assert!(most <= 1.0 + PEAK && most > 1.0 + PEAK - 1e-4, "{most}");
        assert!((0.54..0.56).contains(&at), "{at}");
    }

    #[test]
    fn a_long_move_overshoots_six_px_at_most_and_a_short_one_by_the_springs_share() {
        // A 632 px move (the pane's height) lands at most 6 px past its end.
        let past = |travel: f64| {
            samples()
                .map(|x| (eased(x, travel) - 1.0) * travel.abs())
                .fold(0.0, f64::max)
        };
        assert!(past(632.0) <= OVERSHOOT_PX + 1e-9, "{}", past(632.0));
        assert!(past(632.0) > OVERSHOOT_PX - 0.05);
        assert!(past(-632.0) <= OVERSHOOT_PX + 1e-9);
        // A 40 px move keeps the spring's own 5.43%.
        assert!(past(40.0) / 40.0 <= PEAK + 1e-9);
        assert!(past(40.0) / 40.0 > PEAK - 1e-4);
        // Before its end the spring is untouched, and a move of nothing stays put.
        assert_eq!(eased(0.25, 632.0), spring(0.25));
        assert_eq!(eased(0.55, 0.0), spring(0.55));
    }

    #[test]
    fn a_rect_eases_each_number_by_its_own_travel_and_never_turns_inside_out() {
        let from = LRect {
            x: 24.0,
            y: 1184.0,
            width: 288.0,
            height: 80.0,
        };
        let to = LRect {
            x: 656.0,
            y: 1144.0,
            width: 0.0,
            height: 80.0,
        };
        assert_eq!(between(&from, &to, 0.0), from);
        assert_eq!(between(&from, &to, 1.0), to);
        assert_eq!(between(&from, &to, 1.5), to);
        let peak = between(&from, &to, 0.55);
        // y travels 40 up at the same height: 5.43% of it past.
        let up = to.y - peak.y;
        assert!(up > 0.0 && up <= 40.0 * PEAK + 1e-9, "{peak:?}");
        // The width shrinks to nothing: it lands at 0 and never past, and the x beside it too.
        assert_eq!(peak.width, 0.0);
        assert_eq!(peak.x, to.x);
        assert_eq!(peak.height, 80.0);
        // At the same width, x travels 632 px: 6 px past at most.
        let same = LRect { width: 288.0, ..to };
        let peak = between(&from, &same, 0.55);
        assert!(peak.x > to.x && peak.x <= to.x + 6.0 + 1e-9, "{peak:?}");
        // A quarter of the way through the time it is already most of the way.
        let early = between(&from, &to, 0.25);
        assert!(early.x > from.x + 0.7 * 632.0 && early.x < to.x);
    }

    #[test]
    fn a_shrink_never_goes_under_its_end_and_its_foot_stays_while_a_grow_overshoots() {
        // The grown pane sinking back to the pane, as on Shrink (the page pins the same sample).
        let grown = LRect {
            x: 248.0,
            y: 516.0,
            width: 951.0,
            height: 799.0,
        };
        let pane = LRect {
            x: 248.0,
            y: 684.0,
            width: 655.0,
            height: 631.0,
        };
        for x in samples() {
            let r = between(&grown, &pane, x);
            assert!(r.width >= 655.0 && r.height >= 631.0, "{x}: {r:?}");
            assert!((r.y + r.height - 1315.0).abs() < 1e-9, "{x}: {r:?}");
        }
        // Growing, it still goes past its place, by 6 px at most, its foot where it was.
        let most = samples()
            .map(|x| between(&pane, &grown, x))
            .fold(0.0, |m: f64, r| {
                assert!((r.y + r.height - 1315.0).abs() < 1e-9, "{r:?}");
                m.max(r.height)
            });
        assert!(
            most > 799.0 + 5.0 && most <= 799.0 + OVERSHOOT_PX + 1e-9,
            "{most}"
        );
        assert_eq!(landed(0.55), 1.0);
        assert_eq!(landed(0.25), spring(0.25));
    }

    #[test]
    fn a_move_ends_after_its_520_ms_and_only_a_rising_window_starts_late() {
        assert_eq!(progress(0), 0.0);
        assert_eq!(progress(260), 0.5);
        assert_eq!(progress(519), 519.0 / 520.0);
        assert_eq!(progress(520), 1.0);
        assert_eq!(progress(10_000), 1.0);
        assert_eq!(TOTAL_MS, 536);
        // Only a window whose top rises starts late: the console growing, not sinking.
        let low = LRect {
            x: 248.0,
            y: 684.0,
            width: 655.0,
            height: 631.0,
        };
        let high = LRect { y: 516.0, ..low };
        assert_eq!(start_lag(&low, &high), RISE_LAG_MS);
        assert_eq!(start_lag(&high, &low), 0);
        assert_eq!(start_lag(&low, &low), 0);
    }

    #[test]
    fn the_spring_first_reaches_its_place_at_its_arrival() {
        let at = arrival();
        assert!((0.405..0.406).contains(&at), "{at}");
        // Short of its place before it; at or past it from there until its tail, where it comes
        // back under its place by under 0.18% of the travel and lands on it exactly at the end.
        for x in samples() {
            if x < at {
                assert!(spring(x) < 1.0, "{x}");
            } else if x < 0.95 {
                assert!(spring(x) >= 1.0, "{x}");
            } else {
                assert!(spring(x) > 1.0 - 0.0018, "{x}");
            }
        }
    }

    #[test]
    fn a_growing_window_takes_its_end_size_as_it_arrives_and_a_sinking_one_at_once() {
        let pane = LRect {
            x: 248.0,
            y: 684.0,
            width: 655.0,
            height: 631.0,
        };
        let grown = LRect {
            x: 248.0,
            y: 516.0,
            width: 951.0,
            height: 799.0,
        };
        // The panel's border round the pane on its right and bottom (layout.rs BORDER).
        let border = 1.0;
        for (from, to) in [(pane, grown), (grown, pane)] {
            let mut sizes = Vec::new();
            for x in samples().filter(|&x| x < 1.0) {
                let (window, around) = (riding(&from, &to, x), between(&from, &to, x));
                let size = (window.width, window.height);
                if !sizes.contains(&size) {
                    sizes.push(size);
                }
                // Growing: the pane's size until the console first reaches its place, then the
                // grown pane's; sinking: the pane's all the way. Always at the pane's own top-left.
                let want = if from == pane && x < arrival() {
                    (655.0, 631.0)
                } else {
                    (to.width, to.height)
                };
                assert_eq!(size, want, "{x}");
                assert_eq!((window.x, window.y), (around.x, around.y), "{x}");
                // Inside the pane the page draws round it: wholly while the spring is at or past
                // its place, and in its tail by under the panel's 1 px border.
                let slack = if spring(x) < 1.0 && x >= arrival() {
                    border
                } else {
                    1e-9
                };
                assert!(
                    window.right() <= around.right() + slack,
                    "{x}: {window:?} {around:?}"
                );
                assert!(
                    window.bottom() <= around.bottom() + slack,
                    "{x}: {window:?} {around:?}"
                );
            }
            // Resized once: growing, its two sizes on the way; sinking, its end size from the
            // first frame.
            assert_eq!(sizes.len(), if from == pane { 2 } else { 1 }, "{sizes:?}");
            assert_eq!(riding(&from, &to, 1.0), to);
        }
    }

    #[test]
    fn the_prompts_row_takes_the_grown_width_as_the_console_arrives_and_the_open_one_at_once() {
        // #1295 on a portrait screen 1440 wide: the row three columns wide (880) under the open
        // console, four (1176) under the grown one, at the same left edge and foot.
        let open = LRect {
            x: 24.0,
            y: 2444.0,
            width: 880.0,
            height: 44.0,
        };
        let grown = LRect {
            width: 1176.0,
            ..open
        };
        for (from, to) in [(open, grown), (grown, open)] {
            let grows = to.width > from.width;
            let mut widths = Vec::new();
            for x in samples() {
                // The rule every window of the shell rides, for a window whose top-left stays.
                let want = if docked(grows, x) { to } else { from };
                assert_eq!(riding(&from, &to, x), want, "{x}");
                if !widths.contains(&want.width) {
                    widths.push(want.width);
                }
            }
            // Growing: the open width until the console first reaches its place, then the grown
            // one. Shrinking: the open width from the start.
            assert_eq!(widths.len(), if grows { 2 } else { 1 }, "{widths:?}");
            assert_eq!(docked(grows, arrival() - 1e-6), !grows);
            assert!(docked(grows, arrival()) && docked(grows, 1.0));
        }
    }
}
