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
/// Blocks start this far apart in the grid's order, and none starts later than STAGGER_MOST_MS.
pub const STAGGER_MS: u64 = 24;
pub const STAGGER_MOST_MS: u64 = 144;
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

/// Where a rect moving from `from` to `to` is at `x`: its x, y, width and height each eased by
/// its own travel, as the page animates those four numbers. `from` at or before the start, `to`
/// at or after the end; the width and height are never negative.
pub fn between(from: &LRect, to: &LRect, x: f64) -> LRect {
    let at = |a: f64, b: f64| {
        if x.is_nan() || x <= 0.0 {
            a
        } else if x >= 1.0 {
            b
        } else {
            a + (b - a) * eased(x, b - a)
        }
    };
    LRect {
        x: at(from.x, to.x),
        y: at(from.y, to.y),
        width: at(from.width, to.width).max(0.0),
        height: at(from.height, to.height).max(0.0),
    }
}

/// How late the block `order`th in the grid's order starts.
pub fn delay_ms(order: usize) -> u64 {
    u64::try_from(order)
        .unwrap_or(u64::MAX)
        .saturating_mul(STAGGER_MS)
        .min(STAGGER_MOST_MS)
}

/// The share of its move the block `order`th in the grid's order has made `elapsed_ms` after the
/// move began: 0 until its delay has passed, then the share of MOVE_MS, 1 once it is done.
pub fn progress(elapsed_ms: u64, order: usize) -> f64 {
    let delay = delay_ms(order);
    if elapsed_ms <= delay {
        return 0.0;
    }
    ((elapsed_ms - delay) as f64 / MOVE_MS as f64).min(1.0)
}

/// How long a move of `blocks` blocks takes: the last one's delay and MOVE_MS (MOVE_MS for the
/// console alone).
pub fn total_ms(blocks: usize) -> u64 {
    delay_ms(blocks.saturating_sub(1)) + MOVE_MS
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
        // x travels 632 px: 6 px past at most; y travels 40 up: 5.43% of it past.
        assert!(peak.x > to.x && peak.x <= to.x + 6.0 + 1e-9, "{peak:?}");
        let up = to.y - peak.y;
        assert!(up > 0.0 && up <= 40.0 * PEAK + 1e-9, "{peak:?}");
        // The width shrinks to nothing and would go past it: it stops at 0.
        assert_eq!(peak.width, 0.0);
        assert_eq!(peak.height, 80.0);
        // A quarter of the way through the time it is already most of the way.
        let early = between(&from, &to, 0.25);
        assert!(early.x > from.x + 0.7 * 632.0 && early.x < to.x);
    }

    #[test]
    fn blocks_start_24_ms_apart_at_most_144_ms_late_and_the_move_ends_with_the_last() {
        assert_eq!(
            [0, 1, 2, 6, 7, 1000, usize::MAX].map(delay_ms),
            [0, 24, 48, 144, 144, 144, 144]
        );
        assert_eq!(progress(0, 0), 0.0);
        assert_eq!(progress(260, 0), 0.5);
        assert_eq!(progress(520, 0), 1.0);
        assert_eq!(progress(10_000, 0), 1.0);
        // The second block waits its 24 ms, then takes the same 520.
        assert_eq!(progress(24, 1), 0.0);
        assert_eq!(progress(24 + 260, 1), 0.5);
        assert_eq!(progress(144 + 519, 20), 519.0 / 520.0);
        assert_eq!(progress(144 + 520, 20), 1.0);
        assert_eq!([0, 1, 3, 7, 12].map(total_ms), [520, 520, 568, 664, 664]);
    }
}
