//! Sample the paper and the stroke normal to the inside contour. Keep
//! the outer edge of a double line separate from a white halo.
use super::{Image, Point, cos, sin};
pub type Rgb = [f64; 3];
#[inline]
pub fn luma([r, g, b]: Rgb) -> f64 {
    r * 0.299 + g * 0.587 + b * 0.114
}
pub fn percentile(samples: &mut [f64], p: f64) -> f64 {
    if samples.is_empty() {
        return 0.;
    }
    let at = (samples.len() as f64 * p).floor() as usize;
    *samples.select_nth_unstable_by(at, f64::total_cmp).1
}
pub fn median(samples: &mut [f64]) -> f64 {
    percentile(samples, 0.5)
}
impl Image {
    pub fn lum(&self, i: usize) -> f64 {
        let [r, g, b, _] = self.rgba[i];
        luma([r.into(), g.into(), b.into()])
    }
    fn sample(&self, p: Point) -> Rgb {
        let x = (p[0] - self.x - 0.5).clamp(0., self.w as f64 - 1.001);
        let y = (p[1] - self.y - 0.5).clamp(0., self.h as f64 - 1.001);
        let start = (y as usize) * self.w + x as usize;
        let (ax, ay) = (x.fract(), y.fract());
        let rows = &self.rgba[start..start + self.w + 2];
        std::array::from_fn(|c| {
            let row = |i: usize| f64::from(rows[i][c]) * (1. - ax) + f64::from(rows[i + 1][c]) * ax;
            row(0) * (1. - ay) + row(self.w) * ay
        })
    }
    // Channel medians need neither an array per pixel nor three sorts.
    pub fn paper(
        &self,
        indices: impl Iterator<Item = usize> + Clone,
        outside: bool,
    ) -> Option<(Rgb, bool)> {
        let mut hist = [[0_u32; 256]; 3];
        let mut count = 0usize;
        for i in indices.clone() {
            for (p, &v) in hist.iter_mut().zip(&self.rgba[i]) {
                p[v as usize] += 1;
            }
            count += 1;
        }
        if count == 0 && !outside {
            return None;
        }
        let fill = hist.map(|channel| {
            let mut k = 0;
            channel
                .iter()
                .position(|a| {
                    k += *a;
                    k as usize > count / 2
                })
                .unwrap_or_default() as u8
        });
        let mut outliers = 0;
        let mut distant = 0;
        let limit = if outside { 18 } else { 14 };
        for i in indices {
            let mut delta = 0;
            for (c, &a) in fill.iter().enumerate() {
                delta = delta.max(self.rgba[i][c].abs_diff(a));
            }
            outliers += usize::from(delta > limit);
            distant += usize::from(delta > 40);
        }
        let flat = count - outliers > (count as f64 * 0.9).floor() as usize;
        let plain = flat && (!outside || (count > 20 && distant as f64 <= count as f64 * 0.012));
        Some((fill.map(f64::from), plain))
    }
}
const REACH: usize = 64;
pub struct Line {
    pub stroke: f64,
    pub edge: f64,
    pub ink: Rgb,
    pub ends: Vec<f32>,
    pub outer: f64,
    pub double: bool,
    pub halo: f64,
    pub peak: f64,
}
impl Line {
    pub fn find(image: &Image, pts: &[Point], angles: &[f64], fill: Rgb) -> Self {
        let n = pts.len();
        let base = luma(fill);
        let mut profiles = Vec::with_capacity(n);
        let mut peaks = Vec::with_capacity(n);
        for (&p, &a) in pts.iter().zip(angles) {
            let (dx, dy) = (sin(a), -cos(a));
            let mut local = 0f64;
            let mut row = [0f32; REACH + 1];
            for (k, v) in row.iter_mut().enumerate() {
                let d = k as f64;
                let contrast = (luma(image.sample([p[0] + dx * d, p[1] + dy * d])) - base).abs();
                if k <= 14 {
                    local = local.max(contrast);
                }
                *v = contrast as f32;
            }
            peaks.push(local);
            profiles.push(row);
        }
        let peak = median(&mut peaks);
        let mut result = Self {
            stroke: 0.,
            outer: 0.,
            double: false,
            halo: 0.,
            peak,
            edge: 0.,
            ink: fill,
            ends: vec![-1.; n],
        };
        if peak < 40. {
            return result;
        }
        let background = median(
            &mut profiles
                .iter()
                .map(|row| row[16] as f64)
                .collect::<Vec<_>>(),
        );
        let threshold = if background < peak * 0.9 {
            (peak + background) / 2.
        } else {
            peak / 2.
        };
        let paper = (peak * 0.12).max(12.);
        let (mut widths, mut lights, mut gaps, mut outers, mut afters) =
            (vec![], vec![], vec![], vec![], vec![]);
        for (i, row) in profiles.iter().enumerate() {
            let crossing = |k: usize| {
                let a = f64::from(row[k - 1]);
                let b = f64::from(row[k]);
                (k - 1) as f64 + (a - threshold) / (a - b).max(1e-6)
            };
            let run = |from: usize| {
                // Skip the antialiased transition pixel at the edge.
                row[from + 1..]
                    .iter()
                    .position(|&y| f64::from(y) >= paper)
                    .map_or(99, |k| k + 1) as f64
            };
            let Some(mut k) = row[..5].iter().position(|&y| f64::from(y) >= threshold) else {
                continue;
            };
            while k <= REACH && f64::from(row[k]) >= threshold {
                k += 1;
            }
            if k > 30 {
                continue;
            }
            let end = crossing(k);
            widths.push(end);
            result.ends[i] = end as f32;
            let start = k;
            lights.push(run(start));
            while k <= REACH && f64::from(row[k]) < threshold {
                k += 1;
            }
            if k > REACH {
                continue;
            }
            let middle = k;
            while k <= REACH && f64::from(row[k]) >= threshold {
                k += 1;
            }
            if k <= REACH && middle - start <= 28 && (1..=20).contains(&(k - middle)) {
                gaps.push((middle - start) as f64);
                outers.push(crossing(k));
                afters.push(run(k));
            }
        }
        if widths.len() <= n / 4 {
            return result;
        }
        result.stroke = median(&mut widths);
        result.double = gaps.len() as f64 > widths.len() as f64 * 0.6
            && percentile(&mut gaps, 0.75) - percentile(&mut gaps, 0.25) <= 4.
            && percentile(&mut outers, 0.75) - percentile(&mut outers, 0.25) <= 4.;
        result.outer = if result.double {
            median(&mut outers)
        } else {
            result.stroke
        };
        let runs = if result.double {
            &mut afters
        } else {
            &mut lights
        };
        let halo = percentile(runs, 0.3);
        if (2.0..=14.0).contains(&halo) && percentile(runs, 0.6) <= halo + 3. {
            result.halo = halo;
        }
        result.edge = result.outer + result.halo;
        if result.stroke > 0.8 {
            let mut channels = [vec![], vec![], vec![]];
            for i in (0..n).step_by(2) {
                let a = angles[i];
                let r = result.stroke / 2.;
                let ink = image.sample([pts[i][0] + sin(a) * r, pts[i][1] - cos(a) * r]);
                for (col, value) in channels.iter_mut().zip(ink) {
                    col.push(value);
                }
            }
            result.ink = channels.map(|mut c| median(&mut c));
        }
        result
    }
}
