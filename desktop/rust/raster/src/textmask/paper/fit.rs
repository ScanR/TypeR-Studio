use super::{NEAR, Sample, TOLERANCE, Window};
use std::array;

pub(super) fn median(near: &[Sample]) -> [u8; 3] {
    let mut hist = [[0u32; 256]; 3];
    for p in near {
        for (c, &v) in p.colour.iter().enumerate() {
            hist[c][v as usize] += 1;
        }
    }
    hist.map(|h| {
        let mut sum = 0;
        h.iter()
            .position(|v| {
                sum += *v;
                sum > near.len() as u32 / 2
            })
            .unwrap_or(255) as u8
    })
}
pub(super) enum Paper {
    Flat([u8; 3]),
    Shading([[f64; 3]; 6]),
}
pub(super) struct Score {
    ok: bool,
    error: f64,
}

impl Paper {
    pub(super) fn shaded(&self) -> bool {
        matches!(self, Self::Shading(_))
    }
    pub(super) fn at(&self, u: f64, v: f64, c: usize) -> f64 {
        match self {
            Self::Flat(colour) => f64::from(colour[c]),
            Self::Shading(a) => {
                a[0][c]
                    + a[1][c] * u
                    + a[2][c] * v
                    + a[3][c] * u * u
                    + a[4][c] * u * v
                    + a[5][c] * v * v
            }
        }
    }
    pub(super) fn judge(&self, samples: &mut [Sample], tolerance: f64) -> Score {
        let (mut near, mut inside, mut total, mut matches, mut sum) = (0, 0, 0, 0, 0.);
        for p in samples {
            if p.line {
                p.keep = false;
                continue;
            }
            let mut distance = 0f64;
            for (c, &v) in p.colour.iter().enumerate() {
                distance = distance.max((f64::from(v) - self.at(p.u as f64, p.v as f64, c)).abs());
            }
            p.keep = distance <= tolerance;
            let fits = distance <= TOLERANCE;
            total += 1;
            matches += usize::from(fits);
            if p.d <= NEAR {
                near += 1;
                if fits {
                    inside += 1;
                    sum += distance;
                }
            }
        }
        let error = if inside == 0 {
            TOLERANCE
        } else {
            sum / inside as f64
        };
        Score {
            ok: near > 0 && inside * 100 >= 85 * near && matches * 10 >= total * 6 && error <= 5.,
            error,
        }
    }

    fn fit(samples: &[Sample]) -> Option<Self> {
        // Solve normal equations for the six quadratic terms and three
        // colour channels. Preserve sample order through all four fits.
        let mut a = [[0.; 9]; 6];
        let mut count = 0;
        for p in samples.iter().filter(|s| s.keep) {
            count += 1;
            let (u, v) = (f64::from(p.u), f64::from(p.v));
            let t = [1., u, v, u * u, u * v, v * v];
            for i in 0..6 {
                for j in i..6 {
                    a[i][j] += t[i] * t[j];
                }
                for (c, &colour) in p.colour.iter().enumerate() {
                    a[i][6 + c] += t[i] * f64::from(colour);
                }
            }
        }
        if count < 12 {
            return None;
        }
        let upper = a;
        for (i, row) in a.iter_mut().enumerate() {
            for (j, prior) in upper[..i].iter().enumerate() {
                row[j] = prior[i];
            }
            row[i] += count as f64 * if i == 0 { 1e-9 } else { 1e-3 };
        }
        for col in 0..6 {
            let mut pivot = col;
            for r in col + 1..6 {
                if a[r][col].abs() > a[pivot][col].abs() {
                    pivot = r;
                }
            }
            if a[pivot][col].abs() < 1e-12 {
                return None;
            }
            a.swap(pivot, col);
            let base = a[col];
            for (r, row) in a.iter_mut().enumerate() {
                if r == col {
                    continue;
                }
                let scale = row[col] / base[col];
                if scale == 0. {
                    continue;
                }
                for j in col..9 {
                    row[j] -= scale * base[j];
                }
            }
        }
        Some(Self::Shading(array::from_fn(|r| {
            array::from_fn(|c| a[r][6 + c] / a[r][r])
        })))
    }
}
impl Window {
    pub(super) fn paper(
        &self,
        area: &[u8],
        samples: &mut [Sample],
        colour: [u8; 3],
    ) -> Option<Paper> {
        let solid = Paper::Flat(colour);
        let flat = solid.judge(samples, TOLERANCE);
        if flat.ok && flat.error <= 0.5 {
            return Some(solid);
        }
        for p in samples.iter_mut() {
            p.keep = p.d <= NEAR && !p.line;
        }
        let mut best = None;
        for tolerance in [80., 40., 20., 20.] {
            let Some(fit) = Paper::fit(samples) else {
                break;
            };
            let score = fit.judge(samples, tolerance);
            best = Some((fit, score));
        }
        let fallback = flat.ok.then_some(solid);
        let Some((paper, score)) = best else {
            return fallback;
        };
        if !score.ok || flat.ok && flat.error <= score.error + 0.5 {
            return fallback;
        }
        let mut low = [255f64; 3];
        let mut high = [0f64; 3];
        for i in self.inside(area) {
            let [u, v] = self.uv(i);
            for c in 0..3 {
                let value = paper.at(u, v, c);
                low[c] = low[c].min(value);
                high[c] = high[c].max(value);
            }
        }
        let mut spread = 0f64;
        for c in 0..3 {
            let mut min = 255u8;
            let mut max = 0u8;
            for p in samples.iter().filter(|p| p.keep) {
                min = min.min(p.colour[c]);
                max = max.max(p.colour[c]);
            }
            if low[c] < min as f64 - TOLERANCE || high[c] > max as f64 + TOLERANCE {
                return fallback;
            }
            spread = spread.max(high[c] - low[c]);
        }
        if flat.ok && spread <= 2. {
            return fallback;
        }
        Some(paper)
    }
    pub(super) fn residuals(&self, samples: &[Sample], bg: &Paper) -> Vec<[f32; 3]> {
        let mut values = vec![[0.; 3]; self.w * self.h];
        let mut known = vec![0u8; values.len()];
        for p in samples.iter().filter(|p| p.keep) {
            known[p.index] = 1;
            values[p.index] = array::from_fn(|c| {
                (f64::from(p.colour[c]) - bg.at(p.u as f64, p.v as f64, c)) as f32
            });
        }
        crate::bubble::pyramid::fill(self.w, self.h, &known, &mut values);
        values
    }
}
