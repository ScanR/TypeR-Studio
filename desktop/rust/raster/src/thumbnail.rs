//! Area coverage in page coordinates. Resampling the bounding box of an
//! edit instead can move a thin stroke between thumbnail pixels on redo.
use crate::pixels::{self, Pixel};
use std::cell::RefCell;

#[derive(Clone, Copy)]
struct Span {
    start: usize,
    stop: usize,
    left: u32,
    right: u32,
}
impl Span {
    fn weight(self, t: usize, full: u32) -> u32 {
        if t == self.start {
            self.left
        } else if t + 1 == self.stop {
            self.right
        } else {
            full
        }
    }
}
struct Axis {
    first: usize,
    start: usize,
    length: usize,
    taps: Vec<Span>,
}
impl Axis {
    fn new(
        long: i64,
        side: i64,
        input: usize,
        origin: i32,
        output: usize,
        from: usize,
        to: usize,
    ) -> Option<Self> {
        if !(1..=60000).contains(&input) || !(1..=160).contains(&output) || from >= to || to > input
        {
            return None;
        }
        let offset = i64::from(origin) * side;
        let edge = |v: usize| (offset + v as i64 * side).clamp(0, output as i64 * long);
        let first = edge(from) / long;
        let last = (edge(to) + long - 1) / long;
        if first >= last {
            return None;
        }
        let mut taps = Vec::with_capacity((last - first) as usize);
        let bound = |i: i64| (i * long - offset).clamp(0, input as i64 * side);
        for i in first..last {
            let lo = bound(i);
            let hi = bound(i + 1);
            let start = lo / side;
            let stop = (hi + side - 1) / side;
            if start >= stop {
                return None;
            }
            taps.push(Span {
                start: start as usize,
                stop: stop as usize,
                left: ((start + 1) * side).min(hi).saturating_sub(lo) as u32,
                right: (hi - (stop - 1) * side) as u32,
            });
        }
        let start = taps.first()?.start;
        let length = taps.last()?.stop - start;
        Some(Self {
            first: first as usize,
            start,
            length,
            taps,
        })
    }
}
#[derive(Clone, Copy, Default)]
struct Cell([u64; 4]);
impl Cell {
    #[inline]
    fn sample([r, g, b, a]: Pixel) -> [u32; 4] {
        let a = u32::from(a);
        [u32::from(r) * a, u32::from(g) * a, u32::from(b) * a, a]
    }
    #[inline]
    fn add(&mut self, values: [u32; 4], weight: u32) {
        for (sum, value) in self.0.iter_mut().zip(values) {
            *sum += u64::from(value) * u64::from(weight);
        }
    }
    fn finish(self, area: u64) -> Pixel {
        let [r, g, b, a] = self.0;
        if a == 0 {
            return [0; 4];
        }
        let colour = |q| ((q + a / 2) / a) as u8;
        [
            colour(r),
            colour(g),
            colour(b),
            ((a + area / 2) / area) as u8,
        ]
    }
}

struct Plan {
    x: Axis,
    y: Axis,
    side: u32,
    area: u64,
    cursor: usize,
    cells: Vec<Cell>,
    rect: [usize; 8],
}
impl Plan {
    fn new(x: Axis, y: Axis, long: u32, side: u32) -> Self {
        let rect = [
            x.start,
            y.start,
            x.length,
            y.length,
            x.first,
            y.first,
            x.taps.len(),
            y.taps.len(),
        ];
        let cells = vec![Cell::default(); rect[6] * rect[7]];
        Self {
            x,
            y,
            side,
            area: u64::from(long).pow(2),
            cursor: rect[1],
            cells,
            rect,
        }
    }
    fn feed(&mut self, data: &[Pixel]) -> bool {
        let w = self.x.length;
        if data.is_empty() || !data.len().is_multiple_of(w) {
            return false;
        }
        let end = self.cursor + data.len() / w;
        if end > self.y.start + self.y.length {
            return false;
        }
        let side = self.side;
        for (line, band) in self
            .cells
            .chunks_exact_mut(self.x.taps.len())
            .zip(&self.y.taps)
        {
            let start = self.cursor.max(band.start);
            let stop = end.min(band.stop);
            for y in start..stop {
                let wy = band.weight(y, side);
                let offset = (y - self.cursor) * w;
                let input = &data[offset..offset + w];
                for (cell, tap) in line.iter_mut().zip(&self.x.taps) {
                    let row = &input[tap.start - self.x.start..tap.stop - self.x.start];
                    cell.add(Cell::sample(row[0]), tap.left * wy);
                    if row.len() == 1 {
                        continue;
                    }
                    cell.add(Cell::sample(row[row.len() - 1]), tap.right * wy);
                    // The longest row is 60k samples, so its sum still
                    // fits u32 even for a fully opaque white background.
                    let mut sum = [0_u32; 4];
                    for &px in &row[1..row.len() - 1] {
                        for (v, c) in sum.iter_mut().zip(Cell::sample(px)) {
                            *v += c;
                        }
                    }
                    cell.add(sum, side * wy);
                }
            }
        }
        self.cursor = end;
        true
    }
    fn ready(&self) -> bool {
        self.cursor == self.y.start + self.y.length
    }
}

thread_local! {static ACTIVE:RefCell<Option<Plan>>=const{RefCell::new(None)};}
#[unsafe(no_mangle)]
pub extern "C" fn thumb_start(
    long: u32,
    side: u32,
    w: usize,
    h: usize,
    dx: i32,
    dy: i32,
    tw: usize,
    th: usize,
    left: usize,
    top: usize,
    right: usize,
    bottom: usize,
) -> *const usize {
    ACTIVE.with_borrow_mut(|current| {
        *current = None;
        if !(1..=60000).contains(&long) || !(1..=160).contains(&side) {
            return std::ptr::null();
        }
        let axis = |input, origin, output, a, b| {
            Axis::new(
                i64::from(long),
                i64::from(side),
                input,
                origin,
                output,
                a,
                b,
            )
        };
        let Some(x) = axis(w, dx, tw, left, right) else {
            return std::ptr::null();
        };
        let Some(y) = axis(h, dy, th, top, bottom) else {
            return std::ptr::null();
        };
        current.insert(Plan::new(x, y, long, side)).rect.as_ptr()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn thumb_rows() -> u32 {
    ACTIVE.with_borrow_mut(|current| {
        let Some(plan) = current else {
            return 0;
        };
        if pixels::with(|p| plan.feed(&p.src)) {
            1
        } else {
            *current = None;
            0
        }
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn thumb_pixels() -> *const u8 {
    ACTIVE.with_borrow_mut(|current| {
        let Some(plan) = current.take() else {
            return std::ptr::null();
        };
        if !plan.ready() {
            return std::ptr::null();
        }
        pixels::with(|p| {
            p.dst.resize(plan.cells.len(), [0; 4]);
            for (dest, cell) in p.dst.iter_mut().zip(plan.cells) {
                *dest = cell.finish(plan.area);
            }
            p.dst.as_ptr().cast()
        })
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    fn reference(
        paper: &[Pixel],
        w: usize,
        (dx, dy): (i32, i32),
        (x, y): (usize, usize),
        long: u32,
        side: u32,
    ) -> Pixel {
        let d = i64::from(long);
        let s = i64::from(side);
        let overlap = |j: usize, at: i32, output: usize| {
            let v = d * output as i64;
            let u = (j as i64 + i64::from(at)) * s;
            ((v + d).min(u + s) - v.max(u)).max(0) as u64
        };
        let mut area = 0;
        let mut rgb = [0_u64; 3];
        for (i, p) in paper.iter().enumerate() {
            let factor = overlap(i % w, dx, x) * overlap(i / w, dy, y) * u64::from(p[3]);
            area += factor;
            for k in 0..3 {
                rgb[k] += factor * u64::from(p[k]);
            }
        }
        let mut out = [0; 4];
        for k in 0..3 {
            out[k] = (rgb[k] + area / 2).checked_div(area).unwrap_or_default() as u8;
        }
        let cell = u64::from(long).pow(2);
        out[3] = ((area + cell / 2) / cell) as u8;
        out
    }
    #[test]
    fn page_coordinates_define_the_same_sample_for_every_crop_and_stripe() {
        for (w, h, long, side, dx, dy) in [
            (31, 21, 31, 9, 0, 0),
            (37, 38, 51, 13, 7, 5),
            (21, 19, 21, 32, 1, 1),
            (33, 28, 19, 7, -8, -7),
            (12, 33, 73, 3, 43, 29),
            (61, 11, 45, 19, -9, 4),
            (5, 3, 2, 7, -1, 0),
            (47, 50, 45, 13, -8, -7),
            (1, 117, 131, 5, 0, 0),
        ] {
            let paper: Vec<_> = (0..w * h)
                .map(|i| {
                    [
                        (i / 11) as u8,
                        (i * 37) as u8,
                        (i * 113) as u8,
                        if i % 3 == 1 { 0 } else { (i * 5) as u8 },
                    ]
                })
                .collect();
            for clip in [false, true] {
                let target = side as usize;
                let axis = |input, origin| {
                    Axis::new(
                        i64::from(long),
                        i64::from(side),
                        input,
                        origin,
                        target,
                        if clip { input / 3 } else { 0 },
                        if clip { 2 * input / 3 + 1 } else { input },
                    )
                };
                let mut plan = Plan::new(axis(w, dx).unwrap(), axis(h, dy).unwrap(), long, side);
                let [left, top, sw, sh, x, y, tw, th] = plan.rect;
                let data: Vec<_> = paper
                    .chunks_exact(w)
                    .skip(top)
                    .take(sh)
                    .flat_map(|r| r[left..left + sw].iter().copied())
                    .collect();
                for chunk in data.chunks(if clip { sw } else { 3 * sw }) {
                    assert!(plan.feed(chunk));
                }
                assert!(plan.ready());
                assert!(!plan.feed(&data));
                for j in 0..th {
                    for i in 0..tw {
                        let expected = reference(&paper, w, (dx, dy), (x + i, y + j), long, side);
                        let actual = plan.cells[i + j * tw].finish(plan.area);
                        assert_eq!(actual, expected, "{w} {h} {clip} {i} {j}");
                    }
                }
            }
        }
    }

    #[test]
    fn refuse_incomplete_frames_and_invalid_rectangles() {
        assert!(thumb_start(20, 0, 48, 41, 0, 0, 3, 4, 0, 0, 12, 24).is_null());
        assert!(thumb_start(20, 3, 48, 41, i32::MAX, i32::MIN, 3, 4, 0, 0, 12, 24).is_null());
        assert!(thumb_start(20, 3, 48, 41, 0, 0, 3, 4, 0, 0, 49, 24).is_null());
        assert!(thumb_pixels().is_null());
        assert!(!thumb_start(60000, 1, 60000, 2, 0, 0, 1, 1, 1, 1, 2, 2).is_null());
        pixels::with(|p| p.src = vec![[255; 4]; 60000]);
        assert_eq!(thumb_rows(), 1);
        assert!(thumb_pixels().is_null());
        assert_eq!(thumb_rows(), 0);
        assert!(!thumb_start(60000, 1, 60000, 2, 0, 0, 1, 1, 1, 1, 2, 2).is_null());
        pixels::with(|p| p.src.clear());
        assert_eq!(thumb_rows(), 0);
        assert!(thumb_pixels().is_null());
    }
}
