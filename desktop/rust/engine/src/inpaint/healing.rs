//! Select the source of the Spot Healing Brush before patch search.
//! Thin strokes can cross both lettering and a halftone. Follow the
//! paper on either side first. Add islands of ink only if they belong
//! to the same repeated pattern, without sampling a nearby bubble edge.
use rayon::prelude::*;

use super::LIMIT;

const STEP: u8 = 24;
const PERIOD: i32 = 14;
const RING: u8 = 10;

struct Area<'a> {
    w: usize,
    h: usize,
    pixels: &'a [[u8; 4]],
    mask: &'a [u8],
}

pub fn healing_source(w: usize, h: usize, rgba: &[u8], mask: &[u8]) -> Option<Vec<u8>> {
    let area = w.checked_mul(h)?;
    if !(1..=LIMIT).contains(&area) || rgba.len() != 4 * area || mask.len() != area {
        return None;
    }
    Some(
        Area {
            w,
            h,
            pixels: rgba.as_chunks().0,
            mask,
        }
        .source(),
    )
}

impl Area<'_> {
    #[inline]
    fn open(&self, i: usize) -> bool {
        self.mask[i] == 0 && self.pixels[i][3] >= 128
    }

    #[inline]
    fn gray(&self, i: usize) -> f64 {
        let [r, g, b, _] = self.pixels[i];
        f64::from(r) * 0.299 + f64::from(g) * 0.587 + f64::from(b) * 0.114
    }

    #[inline]
    fn visit(&self, i: usize, mut f: impl FnMut(usize)) {
        let x = i % self.w;
        if x > 0 {
            f(i - 1);
        }
        if x + 1 < self.w {
            f(i + 1);
        }
        if i >= self.w {
            f(i - self.w);
        }
        if i + self.w < self.mask.len() {
            f(i + self.w);
        }
    }

    fn source(&self) -> Vec<u8> {
        let mut reach = vec![0; self.mask.len()];
        let mut queue = Vec::<u32>::new();
        let mut holes = 0;
        let mut available = 0;
        for (i, p) in reach.iter_mut().enumerate() {
            if self.mask[i] != 0 {
                holes += 1;
                continue;
            }
            if !self.open(i) {
                continue;
            }
            available += 1;
            let mut edge = false;
            self.visit(i, |j| edge |= self.mask[j] != 0);
            if edge {
                *p = 1;
                queue.push(i as u32);
            }
        }

        // Preserve the order of the four neighbours. The mean paper tone
        // is accumulated in this order at a threshold for inclusion.
        let mut at = 0;
        while at < queue.len() {
            let i = queue[at] as usize;
            at += 1;
            let [r, g, b, _] = self.pixels[i];
            self.visit(i, |j| {
                if reach[j] != 0 || !self.open(j) {
                    return;
                }
                let [r1, g1, b1, _] = self.pixels[j];
                if r.abs_diff(r1) <= STEP && g.abs_diff(g1) <= STEP && b.abs_diff(b1) <= STEP {
                    reach[j] = 1;
                    queue.push(j as u32);
                }
            });
        }
        if queue.len() < 600.max(holes) {
            reach.fill(1);
            return reach;
        }
        if queue.len() == available {
            return reach;
        }
        let paper = queue.iter().map(|&i| self.gray(i as usize)).sum::<f64>() / queue.len() as f64;
        queue.clear();
        // Queue storage is shared by the paper fill and the ring search.
        let Some(band) = self.repeated(&mut queue) else {
            return reach;
        };
        drop(queue);
        self.extend(&band, &mut reach, paper);
        reach
    }

    // Breadth-first distance from the covered pixels. The sampling stride
    // on very long strokes depends on the encounter order in this band.
    fn repeated(&self, queue: &mut Vec<u32>) -> Option<Vec<u8>> {
        let mut dist = vec![0; self.mask.len()];
        for (i, &v) in self.mask.iter().enumerate() {
            if v != 0 {
                dist[i] = 1;
                queue.push(i as u32);
            }
        }
        let mut at = 0;
        while at < queue.len() {
            let i = queue[at] as usize;
            at += 1;
            if dist[i] > RING {
                break;
            }
            self.visit(i, |j| {
                if dist[j] == 0 {
                    dist[j] = dist[i] + 1;
                    queue.push(j as u32);
                }
            });
        }
        queue.retain(|&i| self.open(i as usize));
        if queue.len() < 200 {
            return None;
        }
        let every = ((queue.len() + 10000) / 20000).max(1);
        let mut values: Vec<_> = queue
            .iter()
            .step_by(every)
            .map(|&i| {
                let i = i as usize;
                (i, i % self.w, self.gray(i))
            })
            .collect();
        let mean = values.iter().map(|item| item.2).sum::<f64>() / values.len() as f64;
        let mut spread = 0.;
        for (_, _, v) in &mut values {
            *v -= mean;
            spread += *v * *v;
        }
        spread /= values.len() as f64;
        if spread < 100. {
            return None;
        }
        let similar = |(dx, dy): (i32, i32)| {
            let mut product = 0.;
            let mut count = 0usize;
            let shift = dy as isize * self.w as isize + dx as isize;
            for &(i, x, v) in &values {
                if x.wrapping_add_signed(dx as isize) >= self.w {
                    continue;
                }
                let j = i.wrapping_add_signed(shift);
                if j >= self.mask.len() || !self.open(j) {
                    continue;
                }
                product += v * (self.gray(j) - mean);
                count += 1;
            }
            if count * 2 >= values.len() {
                product / count as f64 / spread
            } else {
                f64::NAN
            }
        };
        let shifts: Vec<_> = (0..=PERIOD)
            .flat_map(|dy| {
                (-PERIOD..=PERIOD).filter_map(move |dx| {
                    ((dy != 0 || dx > 0) && dx * dx + dy * dy <= PERIOD * PERIOD)
                        .then_some((dx, dy))
                })
            })
            .collect();
        let scores: Vec<_> = if values.len() >= 1024 {
            shifts.par_iter().copied().map(similar).collect()
        } else {
            shifts.iter().copied().map(similar).collect()
        };
        if !has_periods(&shifts, &scores) {
            return None;
        }
        for (i, d) in dist.iter_mut().enumerate() {
            *d = u8::from(*d > 1 && self.open(i));
        }
        Some(dist)
    }
}

fn has_periods(shifts: &[(i32, i32)], scores: &[f64]) -> bool {
    const STRIDE: usize = PERIOD as usize * 2 + 1;
    let mut grid = [[f64::NAN; STRIDE]; STRIDE];
    let position = |v: i32| (v + PERIOD) as usize;
    for (&(dx, dy), &score) in shifts.iter().zip(scores) {
        grid[position(dy)][position(dx)] = score;
        grid[position(-dy)][position(-dx)] = score;
    }
    let mut peaks = Vec::new();
    let mut first = (0, 0);
    let mut highest = 0.;
    for (&(dx, dy), &score) in shifts.iter().zip(scores) {
        if !score.is_finite() || score < 0.5 || dx * dx + dy * dy < 4 {
            continue;
        }
        // There must be a dip before the repeat. A continuous black
        // line correlates with all smaller shifts along the line.
        let dip = [0.35, 0.5, 0.65].into_iter().any(|t| {
            let nearer = |v: i32| position((f64::from(v) * t + 0.5).floor() as i32);
            grid[nearer(dy)][nearer(dx)] <= score - 0.4
        });
        if !dip {
            continue;
        }
        peaks.push((dx, dy));
        if score > highest {
            highest = score;
            first = (dx, dy);
        }
    }
    let (a, b) = first;
    let half = 0.5 * f64::from(a).hypot(f64::from(b));
    peaks
        .iter()
        .any(|&(x, y)| f64::from((a * y - b * x).abs()) >= half * f64::from(x).hypot(f64::from(y)))
}
#[derive(Default, Clone, Copy)]
struct Sample {
    sum: f64,
    square: f64,
    count: i32,
}
impl Sample {
    #[inline]
    fn window(a: Self, b: Self, c: Self, d: Self) -> Option<(f64, f64)> {
        let n = a.count - b.count - c.count + d.count;
        if n < 4 {
            return None;
        }
        let mean = (a.sum - b.sum - c.sum + d.sum) / f64::from(n);
        let spread = (a.square - b.square - c.square + d.square) / f64::from(n) - mean * mean;
        Some((mean, spread))
    }
}
impl Area<'_> {
    // Preserve the exact order of accumulation of an integral image, but
    // retain only the last 16 rows. The second pass uses the same workspace
    // for the original page instead of holding a full-page variance field.
    fn windows(
        &self,
        cells: &mut [Sample],
        active: impl Fn(usize) -> bool,
        mut output: impl FnMut(usize, f64, f64),
    ) {
        const R: usize = PERIOD as usize / 2;
        const LINES: usize = 2 * R + 2;
        let stride = self.w + 1;
        cells[..stride].fill(Sample::default());
        let mut row = 0;
        for y in 0..self.h {
            let bottom = (y + R + 1).min(self.h);
            while row < bottom {
                let base = row % LINES * stride;
                let next = (row + 1) % LINES * stride;
                let mut left = Sample::default();
                let mut prev = cells[base];
                for x in 0..self.w {
                    let i = row * self.w + x;
                    let top = cells[base + x + 1];
                    let valid = self.open(i);
                    let value = if valid { self.gray(i) } else { 0. };
                    left = Sample {
                        sum: left.sum + top.sum - prev.sum + value,
                        square: left.square + top.square - prev.square + value * value,
                        count: left.count + top.count - prev.count + i32::from(valid),
                    };
                    cells[next + x + 1] = left;
                    prev = top;
                }
                row += 1;
            }
            let top = y.saturating_sub(R) % LINES * stride;
            let bottom = bottom % LINES * stride;
            for x in 0..self.w {
                let i = y * self.w + x;
                if !active(i) {
                    continue;
                }
                let a = x.saturating_sub(R);
                let b = (x + R + 1).min(self.w);
                if let Some((mean, spread)) = Sample::window(
                    cells[bottom + b],
                    cells[bottom + a],
                    cells[top + b],
                    cells[top + a],
                ) {
                    output(i, mean, spread);
                }
            }
        }
    }
    fn extend(&self, band: &[u8], reach: &mut [u8], paper: f64) {
        let mut means = Vec::new();
        let mut spreads = Vec::new();
        let mut cells =
            vec![Sample::default(); (self.w + 1) * (PERIOD as usize + 2).min(self.h + 1)];
        self.windows(
            &mut cells,
            |i| band[i] != 0,
            |_, mean, spread| {
                if spread >= 400. {
                    means.push(mean);
                    spreads.push(spread);
                }
            },
        );
        if means.len() < 50 {
            return;
        }
        let median = |mut values: Vec<f64>| {
            let mid = values.len() / 2;
            *values.select_nth_unstable_by(mid, f64::total_cmp).1
        };
        let tone = median(means);
        let grain = median(spreads);
        let low = tone.min(paper) - f64::from(STEP);
        let high = tone.max(paper) + f64::from(STEP);
        self.windows(
            &mut cells,
            |i| self.open(i),
            |i, mean, spread| {
                if (low..=high).contains(&mean) && (grain / 4. ..=grain * 2.).contains(&spread) {
                    reach[i] = 1;
                }
            },
        );
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn clipped_windows_match_full_summed_area_tables() {
        for (w, h) in [(1, 201), (11, 3), (16, 16), (87, 255)] {
            let n = w * h;
            let rgba: Vec<_> = (0..n)
                .map(|k| {
                    [
                        (k * 13) as u8,
                        (k * 977) as u8,
                        (k / 2) as u8,
                        if k % 23 == 1 { 127 } else { 255 },
                    ]
                })
                .collect();
            let mask: Vec<_> = (0..n).map(|k| u8::from(k % 17 == 0)).collect();
            let page = Area {
                w,
                h,
                pixels: &rgba,
                mask: &mask,
            };
            let mut rows = vec![Sample::default(); 16 * (w + 1)];
            let mut table = vec![Sample::default(); (h + 1) * (w + 1)];
            let mut full = vec![None; n];
            for i in 0..n {
                let pos = (i / w + 1) * (w + 1) + i % w + 1;
                let (a, b, c) = (table[pos - 1], table[pos - w - 1], table[pos - w - 2]);
                let value = if page.open(i) { page.gray(i) } else { 0. };
                table[pos] = Sample {
                    sum: a.sum + b.sum - c.sum + value,
                    square: a.square + b.square - c.square + value * value,
                    count: a.count + b.count - c.count + i32::from(page.open(i)),
                };
            }
            for (i, p) in full.iter_mut().enumerate() {
                let (x, y) = (i % w, i / w);
                let (l, r) = (x.saturating_sub(7), (x + 8).min(w));
                let (t, b) = (y.saturating_sub(7) * (w + 1), (y + 8).min(h) * (w + 1));
                *p = Sample::window(table[b + r], table[b + l], table[t + r], table[t + l]);
            }
            for _ in 0..2 {
                let mut rolling = vec![None; n];
                page.windows(&mut rows, |_| true, |i, a, b| rolling[i] = Some((a, b)));
                assert_eq!(rolling, full);
            }
        }
    }
    #[test]
    fn keep_the_bubble_and_its_dots_but_exclude_the_distant_background() {
        let w = 223;
        let h = 219;
        let mut mask = vec![0; w * h];
        let mut data = vec![255; 4 * w * h];
        for i in 0..w * h {
            let (x, y) = (i % w, i / w);
            let d = x.abs_diff(110).pow(2) + y.abs_diff(107).pow(2);
            let gray = if d > 70 * 70 {
                12
            } else if x % 6 < 3 && y % 6 < 3 {
                45
            } else {
                237
            };
            mask[i] = u8::from(d < 18 * 18);
            data[4 * i..4 * i + 3].fill(gray);
        }
        let src = healing_source(w, h, &data, &mask).unwrap();
        assert_eq!(src[0], 0);
        // The dot touching the dark frame is not a suitable source.
        assert_eq!(src[60 * w + 60], 0);
        assert_eq!(src[78 * w + 78], 1);
        assert_eq!(src[90 * w + 91], 1);
        assert_eq!(src[107 * w + 110], 0);
        assert!(healing_source(1, h, &data, &mask).is_none());
    }
}
