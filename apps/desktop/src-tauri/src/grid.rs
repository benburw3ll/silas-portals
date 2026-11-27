// The desktop's one grid (ADR-0069, decision 4): a band at the bottom of the work area cut into
// columns a third of the console's width, and the one pure rule that packs kept bodies and tiles
// into it. Logical px in the scene's space (y grows downward, as LRect). layout.rs's
// `place_blocks` hands it the console and the bodies; scene.rs places the windows it answers.

use crate::layout::scene::{LRect, SCENE_PAD};

/// Between columns, between rows, and between a block and what it rests on.
pub const GUTTER: f64 = 8.0;
/// The console's own width in columns.
pub const CONSOLE_COLS: usize = 3;
/// Slack for edges that are sums of floats.
const EPS: f64 = 1e-6;

/// The band: columns `col_w` wide and `gutter` apart from `x` (the console's left edge), `cols`
/// of them. `floor` is its bottom line (the prompt row's bottom edge) and `top` the highest y a
/// block may reach.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Band {
    pub x: f64,
    pub floor: f64,
    pub top: f64,
    pub col_w: f64,
    pub gutter: f64,
    pub cols: usize,
}

/// The band on `work` for a console `console_w` wide: three columns hold the console, and as
/// many more as fit whole up to the work area's right less SCENE_PAD.
pub fn band(work: &LRect, console_w: f64) -> Band {
    let gutter = GUTTER;
    let col_w = ((console_w - 2.0 * gutter) / CONSOLE_COLS as f64).max(0.0);
    let x = work.x + SCENE_PAD;
    let room = work.right() - SCENE_PAD - x;
    let fit = ((room + gutter) / (col_w + gutter) + EPS).floor();
    Band {
        x,
        floor: work.bottom() - SCENE_PAD,
        top: work.y + SCENE_PAD,
        col_w,
        gutter,
        cols: if fit > CONSOLE_COLS as f64 {
            fit as usize
        } else {
            CONSOLE_COLS
        },
    }
}

/// A block's kind: a tile (a glance slot) or a kept body.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Tile,
    Body,
}

/// What the rule packs: `span` columns wide (a tile 1 or 2, a body `body_span`) and `height`
/// tall (a tile TILE_H, a body its own).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Block {
    pub kind: Kind,
    pub span: usize,
    pub height: f64,
}

/// How wide `span` whole columns are, with the gutters between them.
pub fn span_width(band: &Band, span: usize) -> f64 {
    if span == 0 {
        return 0.0;
    }
    span as f64 * band.col_w + (span - 1) as f64 * band.gutter
}

/// The fewest whole columns that hold `width`, one at least and the band's at most.
pub fn span_for(band: &Band, width: f64) -> usize {
    if width.is_nan() || width <= 0.0 {
        return 1;
    }
    (1..=band.cols)
        .find(|&n| span_width(band, n) >= width - EPS)
        .unwrap_or(band.cols)
}

/// The whole columns a kept body `width` wide takes: two at least, the band's at most.
pub fn body_span(band: &Band, width: f64) -> usize {
    span_for(band, width).clamp(2, band.cols.max(2))
}

/// Where each block goes (ADR-0069, decision 4), in the input's order; None is left out.
/// `console` is the console as it is now, from its panel's top to the floor (closed, open or
/// grown), and `placed` every body the owner placed: nothing packs over or under either.
/// - Bodies first, in order: each at the lowest place whose columns are free and where it rests
///   on the floor or 8 px above a rect's top, the leftmost on a tie, never above `top`; one with
///   no room is None and the next still goes.
/// - Then tiles, in order, a shelf at a time. A shelf is a run of adjacent columns free for a
///   tile at one level, each resting on the floor, the console or a block. The shelves over the
///   console, in the columns it spans, come first, lowest first; only when none has room do the
///   tiles take the shelves beside it, lowest first, leftmost on a tie. A shelf is filled from
///   the left in the owner's order, a later tile taken first when the next does not fit what is
///   left. A row that ends short of the shelf is widened: its tiles share the whole width in
///   proportion to their spans, gutters kept. When the tiles left would fill the shelf and
///   leave under half a shelf for the next row, they are split evenly between the two rows
///   instead (four on three columns: two and two).
/// - A tile keeps its row (ADR-0071): a row over the console is chosen for the console's own
///   CONSOLE_COLS columns however wide the console is now, and a wider shelf (the grown
///   console's) only stretches it. So growing or shrinking the console never moves a tile to
///   another row or another place in its row: tiles only rise and widen. When those rows cannot
///   all be placed (the stack is taller, so it may not fit under `top`), or some would go beside
///   the console where rows chosen for the whole shelf all fit over it, the tiles are packed
///   with rows chosen for the whole shelf instead.
/// - The tiles shown are a prefix of their order: when they don't all fit either way, the last
///   is left out and the rest packed again.
pub fn pack(
    band: &Band,
    console: &LRect,
    placed: &[LRect],
    blocks: &[Block],
) -> Vec<Option<LRect>> {
    let mut grid = Grid {
        band: *band,
        rects: std::iter::once(console).chain(placed).copied().collect(),
    };
    let mut out = vec![None; blocks.len()];
    for (i, b) in blocks.iter().enumerate() {
        if b.kind == Kind::Body {
            out[i] = grid.place_body(b.span, b.height);
            grid.rects.extend(out[i]);
        }
    }
    let over_console: Vec<bool> = (0..band.cols)
        .map(|c| {
            let x = grid.col_x(c);
            x < console.right() - EPS && console.x < x + band.col_w - EPS
        })
        .collect();
    let tiles: Vec<usize> = (0..blocks.len())
        .filter(|&i| blocks[i].kind == Kind::Tile)
        .collect();
    for n in (0..=tiles.len()).rev() {
        let shown: Vec<Block> = tiles[..n].iter().map(|&i| blocks[i]).collect();
        let packed = |kept_rows| grid.clone().pack_tiles(&shown, &over_console, kept_rows);
        // Kept rows wholly over the console, else whole-shelf rows wholly over it, else kept
        // rows that spill beside it, else whole-shelf rows that do.
        let rects = match packed(true) {
            Some((rects, false)) => Some(rects),
            kept => match packed(false) {
                Some((rects, false)) => Some(rects),
                whole => kept.or(whole).map(|(rects, _)| rects),
            },
        };
        if let Some(rects) = rects {
            for (&i, r) in tiles.iter().zip(rects) {
                out[i] = Some(r);
            }
            break;
        }
    }
    out
}

/// Whether two rects share any area (edges that touch don't).
fn overlaps(a: &LRect, b: &LRect) -> bool {
    a.x < b.right() - EPS
        && b.x < a.right() - EPS
        && a.y < b.bottom() - EPS
        && b.y < a.bottom() - EPS
}

/// The band and every rect in it so far: the console, the placed bodies and what was packed.
#[derive(Clone)]
struct Grid {
    band: Band,
    rects: Vec<LRect>,
}

impl Grid {
    fn col_x(&self, c: usize) -> f64 {
        self.band.x + c as f64 * (self.band.col_w + self.band.gutter)
    }

    /// `span` columns from column `c`, `h` tall, with its foot at `level`.
    fn cell(&self, c: usize, span: usize, level: f64, h: f64) -> LRect {
        LRect {
            x: self.col_x(c),
            y: level - h,
            width: span_width(&self.band, span),
            height: h,
        }
    }

    /// Inside the band, and a gutter clear of every rect.
    fn free(&self, r: &LRect) -> bool {
        let g = self.band.gutter;
        let clear = LRect {
            x: r.x - g,
            y: r.y - g,
            width: r.width + 2.0 * g,
            height: r.height + 2.0 * g,
        };
        r.y >= self.band.top - EPS
            && r.bottom() <= self.band.floor + EPS
            && !self.rects.iter().any(|o| overlaps(&clear, o))
    }

    /// Whether something under `x0..x1` holds a foot at `level`: the floor, or a rect's top a
    /// gutter below it.
    fn rests(&self, x0: f64, x1: f64, level: f64) -> bool {
        (level - self.band.floor).abs() < EPS
            || self.rects.iter().any(|o| {
                (o.y - self.band.gutter - level).abs() < EPS
                    && o.x < x1 - EPS
                    && x0 < o.right() - EPS
            })
    }

    /// Every level a foot can stand at, lowest on the screen first.
    fn levels(&self) -> Vec<f64> {
        let mut levels: Vec<f64> = std::iter::once(self.band.floor)
            .chain(self.rects.iter().map(|o| o.y - self.band.gutter))
            .filter(|&l| l <= self.band.floor + EPS && l - self.band.top > -EPS)
            .collect();
        levels.sort_by(|a, b| b.total_cmp(a));
        levels.dedup_by(|a, b| (*a - *b).abs() < EPS);
        levels
    }

    /// A body `span` columns wide and `h` tall: the lowest place it rests and is free, the
    /// leftmost on a tie.
    fn place_body(&self, span: usize, h: f64) -> Option<LRect> {
        if span == 0 || span > self.band.cols || h.is_nan() || h <= 0.0 {
            return None;
        }
        self.levels().into_iter().find_map(|level| {
            (0..=self.band.cols - span)
                .map(|c| self.cell(c, span, level, h))
                .find(|r| self.free(r) && self.rests(r.x, r.right(), level))
        })
    }

    /// The shelves at `level` for a tile `h` tall among the columns `allowed` says: runs of
    /// adjacent columns, each free and resting there, as (first column, columns), left to right.
    fn shelves(&self, level: f64, h: f64, allowed: &[bool]) -> Vec<(usize, usize)> {
        let mut out = Vec::new();
        let mut run: Option<(usize, usize)> = None;
        for (c, &mine) in allowed.iter().enumerate().take(self.band.cols) {
            let cell = self.cell(c, 1, level, h);
            let ok = mine && self.free(&cell) && self.rests(cell.x, cell.right(), level);
            run = match (ok, run) {
                // The gutter between two free columns is free too unless something sits in it.
                (true, Some((s, n))) if self.free(&self.cell(s, n + 1, level, h)) => {
                    Some((s, n + 1))
                }
                (true, prev) => {
                    out.extend(prev);
                    Some((c, 1))
                }
                (false, prev) => {
                    out.extend(prev);
                    None
                }
            };
        }
        out.extend(run);
        out
    }

    /// The lowest shelf among `allowed` with room for `span` columns, leftmost on a tie.
    fn shelf_in(&self, span: usize, h: f64, allowed: &[bool]) -> Option<(f64, usize, usize)> {
        self.levels().into_iter().find_map(|level| {
            self.shelves(level, h, allowed)
                .into_iter()
                .find(|&(_, n)| n >= span)
                .map(|(s, n)| (level, s, n))
        })
    }

    /// Every tile placed, and whether any went on a shelf beside the console; None when one has
    /// no shelf under `top`. With `kept_rows`, a shelf over the console longer than the console's
    /// own CONSOLE_COLS columns (a grown console's) takes the row those columns would, stretched
    /// across it (ADR-0071), so a tile keeps its row whatever the console's width; without it,
    /// the row is chosen for the whole shelf. Shelves beside the console are filled whole.
    fn pack_tiles(
        &mut self,
        tiles: &[Block],
        over_console: &[bool],
        kept_rows: bool,
    ) -> Option<(Vec<LRect>, bool)> {
        let beside: Vec<bool> = over_console.iter().map(|c| !c).collect();
        let span = |i: usize| tiles[i].span.max(1);
        let mut out = vec![None; tiles.len()];
        let mut left: Vec<usize> = (0..tiles.len()).collect();
        let mut went_beside = false;
        while !left.is_empty() {
            let least = left.iter().map(|&i| span(i)).min()?;
            let h = left.iter().map(|&i| tiles[i].height).fold(0.0, f64::max);
            let (level, start, len, over) = match self.shelf_in(least, h, over_console) {
                Some((level, start, len)) => (level, start, len, true),
                None => {
                    let (level, start, len) = self.shelf_in(least, h, &beside)?;
                    (level, start, len, false)
                }
            };
            went_beside |= !over;
            let chosen = if kept_rows && over {
                len.min(CONSOLE_COLS)
            } else {
                len
            };
            let row = row_for(chosen, &left, span);
            if row.is_empty() {
                return None;
            }
            for (&i, r) in row.iter().zip(self.lay_row(level, start, len, &row, tiles)) {
                out[i] = Some(r);
                self.rects.push(r);
            }
            left.retain(|i| !row.contains(i));
        }
        out.into_iter()
            .collect::<Option<Vec<_>>>()
            .map(|rects| (rects, went_beside))
    }

    /// The row's tiles side by side on the shelf, from its left, its whole width shared in
    /// proportion to their spans (each its columns' width when they fill it), gutters kept.
    fn lay_row(
        &self,
        level: f64,
        start: usize,
        len: usize,
        row: &[usize],
        tiles: &[Block],
    ) -> Vec<LRect> {
        let g = self.band.gutter;
        let (left, width) = (self.col_x(start), span_width(&self.band, len));
        let spans: Vec<usize> = row.iter().map(|&i| tiles[i].span.max(1)).collect();
        let natural: f64 = spans
            .iter()
            .map(|&s| span_width(&self.band, s))
            .sum::<f64>()
            + (spans.len() - 1) as f64 * g;
        let extra = (width - natural).max(0.0) / spans.iter().sum::<usize>() as f64;
        let mut x = left;
        row.iter()
            .zip(&spans)
            .enumerate()
            .map(|(k, (&i, &s))| {
                let w = if k + 1 == row.len() {
                    left + width - x
                } else {
                    span_width(&self.band, s) + extra * s as f64
                };
                let h = tiles[i].height;
                let r = LRect {
                    x,
                    y: level - h,
                    width: w,
                    height: h,
                };
                x += w + g;
                r
            })
            .collect()
    }
}

/// Which of `left` (in the owner's order) go on a row chosen for `len` columns: from the left in
/// order, a later tile taken first when the next does not fit what is left. When they fill it and
/// leave under half a row for the next one, the lower share of the most even split in order
/// instead, when that is more even. `len` is the shelf's length, or the console's own
/// CONSOLE_COLS for a longer shelf over a grown console (pack_tiles), which the row then
/// stretches across.
fn row_for(len: usize, left: &[usize], span: impl Fn(usize) -> usize) -> Vec<usize> {
    let mut room = len;
    let mut row = Vec::new();
    for &i in left {
        if span(i) <= room {
            row.push(i);
            room -= span(i);
            if room == 0 {
                break;
            }
        }
    }
    let total: usize = left.iter().map(|&i| span(i)).sum();
    let rest = total - (len - room);
    if room > 0 || rest == 0 || 2 * rest >= len {
        return row;
    }
    // The most even split of every tile left into two rows, in order, the lower no smaller.
    let mut best: Option<(usize, usize)> = None;
    let mut lower = 0;
    for (k, &i) in left.iter().enumerate().take(left.len() - 1) {
        lower += span(i);
        let upper = total - lower;
        if lower > len || upper > len || lower < upper {
            continue;
        }
        if best.is_none_or(|(_, d)| lower - upper < d) {
            best = Some((k + 1, lower - upper));
        }
    }
    match best {
        Some((k, d)) if d < len - rest => left[..k].to_vec(),
        _ => row,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const TILE: f64 = 80.0;

    fn tile(span: usize) -> Block {
        Block {
            kind: Kind::Tile,
            span,
            height: TILE,
        }
    }

    fn body(span: usize, height: f64) -> Block {
        Block {
            kind: Kind::Body,
            span,
            height,
        }
    }

    fn area(x: f64, y: f64, width: f64, height: f64) -> LRect {
        LRect {
            x,
            y,
            width,
            height,
        }
    }

    fn xywh(r: &LRect) -> [f64; 4] {
        [r.x, r.y, r.width, r.height]
    }

    fn rects(out: &[Option<LRect>]) -> Vec<Option<[f64; 4]>> {
        out.iter().map(|r| r.as_ref().map(xywh)).collect()
    }

    /// The console from `top` to the band's floor, `cols` columns wide.
    fn console(b: &Band, cols: usize, top: f64) -> LRect {
        area(b.x, top, span_width(b, cols), b.floor - top)
    }

    /// A 2560 by 1440 monitor at 100% with a 48 px taskbar: 8 columns of 288 from x 24, the floor
    /// at 1368, the top at 24.
    fn wide() -> Band {
        band(&area(0.0, 0.0, 2560.0, 1392.0), 880.0)
    }

    /// A work area that holds the console's three columns and no more.
    fn three() -> Band {
        band(&area(0.0, 0.0, 1200.0, 1392.0), 880.0)
    }

    /// The console closed (the strip over the prompt's row: 96 to the floor) and open (676 more).
    const CLOSED_H: f64 = 96.0;
    const OPEN_H: f64 = 728.0;

    #[test]
    fn the_band_is_columns_a_third_of_the_console_from_its_left_edge() {
        let b = wide();
        assert_eq!(
            (b.x, b.floor, b.top, b.col_w, b.gutter, b.cols),
            (24.0, 1368.0, 24.0, 288.0, 8.0, 8)
        );
        assert_eq!(span_width(&b, 3), 880.0);
        assert_eq!(three().cols, 3);
        // A narrow work area's console is its width less 48: three columns, no more.
        let narrow = band(&area(0.0, 0.0, 800.0, 1200.0), 752.0);
        assert_eq!(narrow.cols, 3);
        assert!((span_width(&narrow, 3) - 752.0).abs() < 1e-9);
        // A body takes the whole columns that hold it: two at least, the band's at most.
        assert_eq!(
            [1.0, 584.0, 585.0, 656.0, 880.0, 1280.0, 9999.0].map(|w| body_span(&b, w)),
            [2, 2, 3, 3, 3, 5, 8]
        );
    }

    #[test]
    fn four_tiles_on_three_columns_are_two_rows_of_two_not_three_and_one() {
        // Today the fourth tile stands alone on the top row.
        let b = three();
        for (h, top) in [(CLOSED_H, 1272.0), (OPEN_H, 640.0)] {
            let out = pack(&b, &console(&b, 3, top), &[], &[tile(1); 4]);
            let (lower, upper) = (top - 8.0 - TILE, top - 2.0 * (8.0 + TILE));
            assert_eq!(
                rects(&out),
                [
                    Some([24.0, lower, 436.0, TILE]),
                    Some([468.0, lower, 436.0, TILE]),
                    Some([24.0, upper, 436.0, TILE]),
                    Some([468.0, upper, 436.0, TILE]),
                ],
                "console {h} tall"
            );
        }
        // Seven are three, two and two; three stay a row of three.
        let b = wide();
        let c = console(&b, 3, 1272.0);
        let rows = |n: usize| {
            let out = pack(&b, &c, &[], &vec![tile(1); n]);
            let mut ys: Vec<f64> = out.iter().map(|r| r.unwrap().y).collect();
            ys.dedup();
            ys.iter()
                .map(|y| out.iter().filter(|r| r.unwrap().y == *y).count())
                .collect::<Vec<_>>()
        };
        assert_eq!(rows(7), [3, 2, 2]);
        assert_eq!(rows(3), [3]);
        assert_eq!(rows(5), [3, 2]);
    }

    #[test]
    fn mixed_tiles_and_two_kept_bodies_make_full_rows_in_the_owners_order() {
        let b = wide();
        let c = console(&b, 3, 1272.0);
        // Two bodies beside the console on the floor, then 1, 2, 2, 1, 1, 2 over the console.
        let blocks = [
            body(3, 432.0),
            tile(1),
            tile(2),
            body(2, 256.0),
            tile(2),
            tile(1),
            tile(1),
            tile(2),
        ];
        let out = pack(&b, &c, &[], &blocks);
        assert_eq!(
            rects(&out),
            [
                Some([912.0, 936.0, 880.0, 432.0]),
                Some([24.0, 1184.0, 288.0, TILE]),
                Some([320.0, 1184.0, 584.0, TILE]),
                Some([1800.0, 1112.0, 584.0, 256.0]),
                Some([24.0, 1096.0, 584.0, TILE]),
                Some([616.0, 1096.0, 288.0, TILE]),
                Some([24.0, 1008.0, 288.0, TILE]),
                Some([320.0, 1008.0, 584.0, TILE]),
            ]
        );
    }

    #[test]
    fn a_tile_that_does_not_fit_the_shelf_waits_for_a_later_one_that_does() {
        let b = three();
        let c = console(&b, 3, 1272.0);
        let at = |spans: &[usize]| {
            let blocks: Vec<Block> = spans.iter().map(|&s| tile(s)).collect();
            pack(&b, &c, &[], &blocks)
                .iter()
                .map(|r| {
                    let r = r.unwrap();
                    (r.y, r.x)
                })
                .collect::<Vec<_>>()
        };
        // 1, 2, 2, 1 fill two rows in order.
        assert_eq!(
            at(&[1, 2, 2, 1]),
            [
                (1184.0, 24.0),
                (1184.0, 320.0),
                (1096.0, 24.0),
                (1096.0, 616.0)
            ]
        );
        // 2, 2, 1, 1: the third comes forward beside the first, then the second and the fourth.
        assert_eq!(
            at(&[2, 2, 1, 1]),
            [
                (1184.0, 24.0),
                (1096.0, 24.0),
                (1184.0, 616.0),
                (1096.0, 616.0)
            ]
        );
    }

    #[test]
    fn tiles_go_over_the_console_before_the_column_beside_it() {
        // A portrait work area of four columns: one free column beside the console.
        let b = band(&area(0.0, 0.0, 1440.0, 2512.0), 880.0);
        assert_eq!(b.cols, 4);
        let closed = console(&b, 3, b.floor - CLOSED_H);
        let out = pack(&b, &closed, &[], &[tile(1); 5]);
        let row = b.floor - CLOSED_H - 8.0 - TILE;
        let widened = (880.0 - 8.0) / 2.0;
        assert_eq!(
            rects(&out),
            [
                Some([24.0, row, 288.0, TILE]),
                Some([320.0, row, 288.0, TILE]),
                Some([616.0, row, 288.0, TILE]),
                Some([24.0, row - 88.0, widened, TILE]),
                Some([24.0 + widened + 8.0, row - 88.0, widened, TILE]),
            ]
        );
        // Grown to the top over three columns: the tiles stack in the fourth from the floor.
        let grown = console(&b, 3, b.top);
        let out = pack(&b, &grown, &[], &[tile(1); 3]);
        let x4 = 24.0 + 3.0 * 296.0;
        assert_eq!(
            rects(&out),
            [
                Some([x4, b.floor - 80.0, 288.0, TILE]),
                Some([x4, b.floor - 168.0, 288.0, TILE]),
                Some([x4, b.floor - 256.0, 288.0, TILE]),
            ]
        );
    }

    /// Each tile's row (0 the lowest) and its place in that row from the left.
    fn row_places(out: &[Option<LRect>]) -> Vec<(usize, usize)> {
        let shown: Vec<LRect> = out.iter().map(|r| r.unwrap()).collect();
        let mut ys: Vec<f64> = shown.iter().map(|r| r.y).collect();
        ys.sort_by(|a, z| z.total_cmp(a));
        ys.dedup();
        shown
            .iter()
            .map(|r| {
                let row = ys.iter().position(|&y| y == r.y).unwrap();
                let place = shown.iter().filter(|o| o.y == r.y && o.x < r.x).count();
                (row, place)
            })
            .collect()
    }

    /// How many tiles each row holds, the lowest row first.
    fn row_counts(out: &[Option<LRect>]) -> Vec<usize> {
        let places = row_places(out);
        let rows = places.iter().map(|&(row, _)| row + 1).max().unwrap_or(0);
        (0..rows)
            .map(|k| places.iter().filter(|&&(row, _)| row == k).count())
            .collect()
    }

    #[test]
    fn a_tile_keeps_its_row_and_its_place_in_it_when_the_console_grows() {
        // A portrait screen 1440 wide: four columns, the console on three, one free beside it.
        let b = band(&area(0.0, 0.0, 1440.0, 2512.0), 880.0);
        assert_eq!(b.cols, 4);
        let open = console(&b, 3, b.floor - OPEN_H);
        // Grown four columns wide and 168 taller.
        let grown = console(&b, 4, b.floor - OPEN_H - 168.0);
        let tiles = [tile(1); 7];
        let (was, now) = (pack(&b, &open, &[], &tiles), pack(&b, &grown, &[], &tiles));
        assert_eq!(row_counts(&was), [3, 2, 2]);
        assert_eq!(row_counts(&now), [3, 2, 2]);
        // The same row and the same place in it: the tiles only rise and widen.
        assert_eq!(row_places(&was), row_places(&now));
        let places = row_places(&was);
        for (i, (a, z)) in was.iter().zip(&now).enumerate() {
            let (a, z) = (a.unwrap(), z.unwrap());
            assert!(z.y < a.y && z.width > a.width, "{i}: {a:?} then {z:?}");
            // No two tiles of a row swap their centres' order on the way.
            let centre = |r: &Option<LRect>| r.unwrap().x + r.unwrap().width / 2.0;
            for j in (i + 1..tiles.len()).filter(|&j| places[j].0 == places[i].0) {
                assert_eq!(
                    centre(&was[i]) < centre(&was[j]),
                    centre(&now[i]) < centre(&now[j]),
                    "{i} and {j}"
                );
            }
        }
        // Each row spans its shelf's whole width: the console's.
        for (out, c) in [(&was, open), (&now, grown)] {
            for k in 0..3 {
                let row: Vec<LRect> = out
                    .iter()
                    .zip(&places)
                    .filter(|(_, p)| p.0 == k)
                    .map(|(r, _)| r.unwrap())
                    .collect();
                let left = row.iter().map(|r| r.x).fold(f64::MAX, f64::min);
                let right = row.iter().map(LRect::right).fold(0.0, f64::max);
                assert!((left - c.x).abs() < 1e-9 && (right - c.right()).abs() < 1e-9);
            }
        }
    }

    #[test]
    fn rows_that_no_longer_fit_kept_fall_back_to_rows_for_the_whole_shelf() {
        // The portrait band, its console grown four columns wide nearly to the top: two rows
        // fit over it and three do not, so the kept [3, 2, 2] gives way to [4, 3].
        let b = band(&area(0.0, 0.0, 1440.0, 2512.0), 880.0);
        let tall = console(&b, 4, 240.0);
        let tiles = [tile(1); 7];
        let out = pack(&b, &tall, &[], &tiles);
        assert_eq!(row_counts(&out), [4, 3]);
        let mut old = Grid {
            band: b,
            rects: vec![tall],
        };
        let (rects, beside) = old.pack_tiles(&tiles, &[true; 4], false).unwrap();
        assert!(!beside);
        assert_eq!(out, rects.into_iter().map(Some).collect::<Vec<_>>());
        // On a wide band the kept rows would put the last two beside the console, where the
        // whole shelf's rows all fit over it: those are taken.
        let b = wide();
        let tall = console(&b, 4, 240.0);
        let out = pack(&b, &tall, &[], &tiles);
        assert_eq!(row_counts(&out), [4, 3]);
        assert!(out.iter().all(|r| r.unwrap().bottom() <= tall.y - 8.0));
    }

    #[test]
    fn closed_open_and_grown_consoles_give_the_same_blocks_different_places() {
        let b = wide();
        let blocks = [body(2, 344.0), tile(1), tile(1), tile(1)];
        let at = |c: LRect| rects(&pack(&b, &c, &[], &blocks));
        let closed = at(console(&b, 3, 1272.0));
        let open = at(console(&b, 3, 640.0));
        // Grown to five columns and up to the top: nothing fits over it, so the tiles fall
        // beside it, on the floor.
        let grown = at(console(&b, 5, b.top));
        assert_eq!(closed[0], Some([912.0, 1024.0, 584.0, 344.0]));
        assert_eq!(closed[1], Some([24.0, 1184.0, 288.0, TILE]));
        assert_eq!(open[0], closed[0]);
        assert_eq!(open[1], Some([24.0, 552.0, 288.0, TILE]));
        assert_eq!(grown[0], Some([1504.0, 1024.0, 584.0, 344.0]));
        assert_eq!(
            grown[1..],
            [
                Some([2096.0, 1288.0, 288.0, TILE]),
                Some([2096.0, 1200.0, 288.0, TILE]),
                Some([2096.0, 1112.0, 288.0, TILE]),
            ]
        );
        // With the console grown over every column but its own, the tiles sit on the body.
        let full = at(console(&b, 6, b.top));
        assert_eq!(full[0], Some([1800.0, 1024.0, 584.0, 344.0]));
        assert_eq!(
            full[1..],
            [
                Some([1800.0, 936.0, 288.0, TILE]),
                Some([2096.0, 936.0, 288.0, TILE]),
                Some([1800.0, 848.0, 584.0, TILE]),
            ]
        );
    }

    #[test]
    fn a_placed_body_mid_band_is_never_under_or_over_anything() {
        let b = wide();
        let c = console(&b, 3, 1272.0);
        // Placed by the owner off the columns, over the console's columns and the next.
        let placed = area(500.0, 900.0, 700.0, 200.0);
        let blocks: Vec<Block> = [body(2, 600.0), body(3, 200.0)]
            .into_iter()
            .chain(std::iter::repeat_n(tile(1), 12))
            .collect();
        let out = pack(&b, &c, &[placed], &blocks);
        let shown: Vec<LRect> = out.iter().flatten().copied().collect();
        for r in &shown {
            assert!(!overlaps(r, &placed) && !overlaps(r, &c), "{r:?}");
        }
        for (i, a) in shown.iter().enumerate() {
            for z in &shown[i + 1..] {
                assert!(!overlaps(a, z), "{a:?} {z:?}");
            }
        }
        // The tiles go under it while they fit there, then around it.
        assert!(
            shown
                .iter()
                .any(|r| r.height == TILE && r.y > placed.bottom())
        );
        assert!(
            shown
                .iter()
                .any(|r| r.height == TILE && r.bottom() < placed.y)
        );
    }

    #[test]
    fn with_no_room_the_last_blocks_are_left_out_first() {
        // A short band: 200 px from the top to the floor.
        let b = band(&area(0.0, 0.0, 1200.0, 248.0), 880.0);
        let c = console(&b, 3, b.floor - CLOSED_H);
        // One row of tiles fits over the closed console; a 2-wide that doesn't fit is left out
        // with every tile after it, though a 1-wide after it would.
        let out = pack(&b, &c, &[], &[tile(1), tile(1), tile(2), tile(1)]);
        assert_eq!(
            out.iter().map(Option::is_some).collect::<Vec<_>>(),
            [true, true, false, false]
        );
        assert_eq!(out[0].unwrap().width, 436.0);
        // A body too tall for the band is left out, and a shorter one after it still goes.
        let out = pack(&b, &c, &[], &[body(2, 400.0), body(2, 90.0)]);
        assert_eq!(out[0], None);
        assert!(out[1].is_some());
        // A band with no room at all.
        let full = console(&b, 3, b.top);
        assert_eq!(pack(&b, &full, &[], &[tile(1); 3]), [None, None, None]);
    }

    /// A monitor's work area in logical px at a scale, with a 48 px taskbar along its bottom.
    fn work_at(px: (f64, f64), scale: f64) -> LRect {
        area(
            0.0,
            0.0,
            (px.0 / scale).round(),
            (px.1 / scale).round() - 48.0,
        )
    }

    #[test]
    fn on_every_screen_nothing_overlaps_everything_is_in_the_band_and_rows_are_full() {
        let works = [
            work_at((2560.0, 1440.0), 1.0),
            work_at((2560.0, 1440.0), 1.25),
            work_at((2560.0, 1440.0), 1.5),
            work_at((2160.0, 3840.0), 1.5),
        ];
        let spans = [1, 2, 1, 1, 2, 1, 1, 1, 2, 1, 1, 1];
        for work in works {
            let b = band(&work, 880.0_f64.min(work.width - 48.0));
            let open_top = b.floor - OPEN_H;
            for (console_top, console_cols) in [
                (b.floor - CLOSED_H, 3),
                (open_top, 3),
                (b.top.max(open_top - 300.0), 4.min(b.cols)),
            ] {
                for bodies in 0..=3 {
                    for tiles in [0, 4, 7, 12] {
                        let c = console(&b, console_cols, console_top);
                        let placed = [area(b.x + 400.0, b.top + 40.0, 500.0, 300.0)];
                        let mut blocks: Vec<Block> = (0..bodies)
                            .map(|i| body(2 + i % 2, 168.0 + 88.0 * i as f64))
                            .collect();
                        blocks.extend(spans[..tiles].iter().map(|&s| tile(s)));
                        let out = pack(&b, &c, &placed, &blocks);
                        let case = format!("{work:?} console {console_top} bodies {bodies}");
                        check(&b, &c, &placed, &blocks, &out, &case);
                    }
                }
            }
        }
    }

    fn check(
        b: &Band,
        c: &LRect,
        placed: &[LRect],
        blocks: &[Block],
        out: &[Option<LRect>],
        case: &str,
    ) {
        let band_area = area(b.x, b.top, span_width(b, b.cols), b.floor - b.top);
        let shown: Vec<(usize, LRect)> = out
            .iter()
            .enumerate()
            .filter_map(|(i, r)| r.map(|r| (i, r)))
            .collect();
        let taken: Vec<LRect> = std::iter::once(*c).chain(placed.iter().copied()).collect();
        for (k, (i, r)) in shown.iter().enumerate() {
            assert!(r.inside(&band_area), "{case}: {r:?} outside the band");
            for t in &taken {
                assert!(!overlaps(r, t), "{case}: {r:?} over {t:?}");
            }
            for (_, z) in &shown[k + 1..] {
                assert!(!overlaps(r, z), "{case}: {r:?} and {z:?}");
            }
            if blocks[*i].kind == Kind::Tile {
                assert_eq!(r.height, TILE, "{case}");
            }
        }
        // The tiles shown are the first ones.
        let tiles: Vec<bool> = blocks
            .iter()
            .zip(out)
            .filter(|(b, _)| b.kind == Kind::Tile)
            .map(|(_, r)| r.is_some())
            .collect();
        assert!(tiles.windows(2).all(|w| w[0] || !w[1]), "{case}: {tiles:?}");
        // Each row of tiles spans whole columns, and the column on either side of it could not
        // have held a tile at that level: outside the band, taken, or with nothing under it.
        let mut row_tiles: Vec<LRect> = shown
            .iter()
            .filter(|(i, _)| blocks[*i].kind == Kind::Tile)
            .map(|(_, r)| *r)
            .collect();
        row_tiles.sort_by(|a, z| a.y.total_cmp(&z.y).then(a.x.total_cmp(&z.x)));
        let all: Vec<LRect> = taken
            .iter()
            .copied()
            .chain(shown.iter().map(|(_, r)| *r))
            .collect();
        let grid = Grid {
            band: *b,
            rects: all,
        };
        let col_at = |x: f64| (0..b.cols).find(|&k| (grid.col_x(k) - x).abs() < 1e-6);
        let col_end = |x: f64| (0..b.cols).find(|&k| (grid.col_x(k) + b.col_w - x).abs() < 1e-6);
        let mut k = 0;
        while k < row_tiles.len() {
            let mut end = k + 1;
            while end < row_tiles.len()
                && row_tiles[end].y == row_tiles[k].y
                && (row_tiles[end].x - row_tiles[end - 1].right() - 8.0).abs() < 1e-6
            {
                end += 1;
            }
            let (first, last) = (row_tiles[k], row_tiles[end - 1]);
            let from = col_at(first.x).unwrap_or_else(|| panic!("{case}: {first:?} off a column"));
            let to =
                col_end(last.right()).unwrap_or_else(|| panic!("{case}: {last:?} off a column"));
            let level = first.bottom();
            let beside_console = |k: usize| {
                let x = grid.col_x(k);
                !(x < c.right() && c.x < x + b.col_w)
            };
            let mut neighbours = Vec::new();
            if from > 0 {
                neighbours.push((from - 1, from));
            }
            if to + 1 < b.cols {
                neighbours.push((to + 1, to));
            }
            for (n, inner) in neighbours {
                let cell = grid.cell(n, 1, level, TILE);
                let held = beside_console(n) == beside_console(inner)
                    && grid.free(&cell)
                    && grid.rests(cell.x, cell.right(), level);
                assert!(
                    !held,
                    "{case}: the row {first:?}..{last:?} stops short of column {n}"
                );
            }
            k = end;
        }
    }
}
