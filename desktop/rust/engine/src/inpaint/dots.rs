//! Fit a dot for every intensity range with sufficient support. Missing
//! samples wrap at cell boundaries. Sparse ranges interpolate between cells.
use super::{
    Rgb, field,
    grid::Point,
    screen::{Region, luma},
};
use rayon::prelude::*;
use std::{array, f64::consts::TAU};

const BINS: usize = 33;
const STEP: f64 = 8.;

fn split(tone: f32) -> (usize, f64) {
    let t = (f64::from(tone) / STEP).clamp(0., BINS as f64 - 1.001);
    (t as usize, t.fract())
}

pub(super) struct Phases {
    axis: [[f64; 3]; 2],
    coords: Vec<[f32; 2]>,
    a: f64,
    b: f64,
    area: f64,
}

impl Phases {
    pub fn new(w: usize, h: usize, a: Point, b: Point) -> Self {
        let d = a.cross(b);
        let mut phases = Self {
            axis: [[b.1 / d, -b.0 / d, 0.], [-a.1 / d, a.0 / d, 0.]],
            coords: vec![[0.; 2]; w * h],
            a: a.len(),
            b: b.len(),
            area: d.abs(),
        };
        phases.place(w);
        phases
    }
    fn place(&mut self, w: usize) {
        for (i, p) in self.coords.iter_mut().enumerate() {
            *p = self.axis.map(|[a, b, c]| {
                let v = a * (i % w) as f64 + b * (i / w) as f64 + c;
                (v - v.floor()) as f32
            });
        }
    }

    pub fn lock(&mut self, region: &Region<'_>, member: &[u8], level: &[f32]) {
        let Region { w, h, pitch, r, .. } = *region;
        let every = ((pitch / 3.).round() as usize).max(1);
        let whole = field::mask_blur(member, w, h, r, 3);
        let phase = |which: usize| -> Option<[f64; 3]> {
            let mut real = vec![0f32; w * h];
            let mut imaginary = vec![0f32; w * h];
            for &i in &region.around {
                if member[i] == 0 {
                    continue;
                }
                let d = f64::from(region.gray[i]) - f64::from(level[i]);
                let (s, c) = (TAU * f64::from(self.coords[i][which])).sin_cos();
                real[i] = (d * c) as f32;
                imaginary[i] = (-d * s) as f32;
            }
            let (re, im) = rayon::join(
                || field::blur(real, w, h, r, 3),
                || field::blur(imaginary, w, h, r, 3),
            );
            let (mut sr, mut si) = (0f64, 0f64);
            for &i in &region.around {
                if f64::from(whole[i]) < 0.98 {
                    continue;
                }
                sr += f64::from(re[i]);
                si += f64::from(im[i]);
            }
            let mean = si.atan2(sr);
            let mut m = [0.; 9];
            let mut t = [0.; 3];
            let mut read = 0;
            let mut bounds = [w, 0, h, 0];
            for y in (0..h).step_by(every) {
                for x in (0..w).step_by(every) {
                    let i = y * w + x;
                    if member[i] == 0 || f64::from(whole[i]) < 0.98 {
                        continue;
                    }
                    let (u, v) = (f64::from(re[i]), f64::from(im[i]));
                    let weight = u * u + v * v;
                    if weight == 0. {
                        continue;
                    }
                    read += 1;
                    bounds = [
                        bounds[0].min(x),
                        bounds[1].max(x),
                        bounds[2].min(y),
                        bounds[3].max(y),
                    ];
                    let off = (v.atan2(u) - mean) / TAU;
                    let off = off - (off + 0.5).floor();
                    let row = [1., x as f64 - w as f64 / 2., y as f64 - h as f64 / 2.];
                    for j in 0..3 {
                        t[j] += weight * row[j] * off;
                        for k in 0..3 {
                            m[j * 3 + k] += weight * row[j] * row[k];
                        }
                    }
                }
            }
            if read < 60 {
                return None;
            }
            let dx = (bounds[1] - bounds[0]) as f64;
            let dy = (bounds[3] - bounds[2]) as f64;
            if dx < 8. * pitch || dy < 8. * pitch {
                return None;
            }
            let determinant = |a: [f64; 9]| {
                a[0] * (a[4] * a[8] - a[5] * a[7]) - a[1] * (a[3] * a[8] - a[5] * a[6])
                    + a[2] * (a[3] * a[7] - a[4] * a[6])
            };
            let d = determinant(m);
            if d.abs() <= 1e-9 {
                return None;
            }
            let [c0, c1, c2] = array::from_fn(|k| {
                let mut a = m;
                for (j, &v) in t.iter().enumerate() {
                    a[j * 3 + k] = v;
                }
                determinant(a) / d
            });
            if c1.abs() * dx > 0.4 || c2.abs() * dy > 0.4 {
                return None;
            }
            Some([c1, c2, c0 - c1 * (w as f64 / 2.) - c2 * (h as f64 / 2.)])
        };
        let (u, v) = rayon::join(|| phase(0), || phase(1));
        for (axis, move_by) in self.axis.iter_mut().zip([u, v]) {
            if let Some(delta) = move_by {
                for (a, d) in axis.iter_mut().zip(delta) {
                    *a += d;
                }
            }
        }
        self.place(w);
    }

    pub fn learn(&self, region: &Region<'_>, member: &[u8], level: &[f32]) -> Option<Dot> {
        let mut count = [0usize; BINS];
        let mut pixels = 0usize;
        for &i in &region.around {
            if member[i] == 0 {
                continue;
            }
            let bin = (f64::from(level[i]) / STEP).round() as usize;
            if bin < BINS {
                count[bin] += 1;
            }
            pixels += 1;
        }
        let nodes = count.iter().filter(|&&c| c * 200 > pixels).count().max(1);
        let fine = (pixels as f64 / (3. * nodes as f64 * self.area))
            .sqrt()
            .clamp(2., 6.);
        let ku = ((self.a * fine).round() as usize).clamp(4, 96);
        let kv = ((self.b * fine).round() as usize).clamp(4, 96);
        let cell = ku * kv;
        let mut rgb = vec![[0f32; 3]; BINS * cell];
        let mut held = vec![0f32; BINS * cell];
        for &i in &region.around {
            if member[i] == 0 {
                continue;
            }
            let src = &region.data[4 * region.at(i)..];
            let (node, t) = split(level[i]);
            let [u, v] = self.coords[i].map(f64::from);
            let q = ((u * ku as f64) as usize).min(ku - 1) * kv
                + ((v * kv as f64) as usize).min(kv - 1);
            for (s, weight) in [1. - t, t].into_iter().enumerate() {
                if weight <= 0. {
                    continue;
                }
                let j = (node + s) * cell + q;
                held[j] = (f64::from(held[j]) + weight) as f32;
                for (d, &v) in rgb[j].iter_mut().zip(src) {
                    *d = (f64::from(*d) + weight * f64::from(v)) as f32;
                }
            }
        }
        let full: Vec<_> = rgb
            .par_chunks_exact_mut(cell)
            .zip(held.par_chunks_exact_mut(cell))
            .map(|(color, weights)| {
                let total = weights.iter().map(|&v| f64::from(v)).sum::<f64>();
                if total < 24f64.max(cell as f64 * 0.5) {
                    return false;
                }
                let mut pending = Vec::new();
                for _ in 0..96 {
                    for q in 0..cell {
                        if weights[q] >= 0.5 {
                            continue;
                        }
                        let (u, v) = (q / kv, q % kv);
                        let mut sum = [0f32; 3];
                        let mut weight = 0f32;
                        for du in ku - 1..=ku + 1 {
                            for dv in kv - 1..=kv + 1 {
                                let j = ((u + du) % ku) * kv + (v + dv) % kv;
                                if weights[j] < 0.5 {
                                    continue;
                                }
                                for (s, c) in sum.iter_mut().zip(color[j]) {
                                    *s += c;
                                }
                                weight += weights[j];
                            }
                        }
                        if weight > 0. {
                            pending.push((q, sum.map(|v| v / weight)));
                        }
                    }
                    if pending.is_empty() {
                        break;
                    }
                    for (q, v) in pending.drain(..) {
                        weights[q] = 1.;
                        color[q] = v;
                    }
                }
                for (p, &weight) in color.iter_mut().zip(weights.iter()) {
                    if weight > 0. {
                        for c in p {
                            *c /= weight;
                        }
                    }
                }
                true
            })
            .collect();
        if !full.iter().any(|&v| v) {
            return None;
        }
        for node in 0..BINS {
            if full[node] {
                continue;
            }
            let lo = (0..node).rfind(|&j| full[j]);
            let hi = (node + 1..BINS).find(|&j| full[j]);
            let t = match (lo, hi) {
                (None, _) => 1.,
                (_, None) => 0.,
                (Some(a), Some(b)) => (node - a) as f64 / (b - a) as f64,
            };
            for i in 0..cell {
                let a = rgb[lo.unwrap_or_default() * cell + i].map(f64::from);
                let b = rgb[hi.unwrap_or(BINS - 1) * cell + i].map(f64::from);
                rgb[node * cell + i] = array::from_fn(|j| (a[j] * (1. - t) + b[j] * t) as f32);
            }
        }
        let contrast = array::from_fn(|node| {
            let (mut sum, mut squares) = (0., 0.);
            for &c in &rgb[node * cell..(node + 1) * cell] {
                let value = luma(c);
                sum += value;
                squares += value * value;
            }
            (squares / cell as f64 - (sum / cell as f64).powi(2)).max(0.) as f32
        });
        Some(Dot {
            ku,
            kv,
            rgb,
            contrast,
        })
    }
    pub fn draw(&self, dot: &Dot, i: usize, level: f32) -> Rgb {
        let Dot {
            ku, kv, ref rgb, ..
        } = *dot;
        let (node, t) = split(level);
        let coord = |p: f32, m: usize| {
            let v = f64::from(p) * m as f64 - 0.5;
            let a = (v.floor() as i32).rem_euclid(m as i32) as usize;
            (a, (a + 1) % m, v - v.floor())
        };
        let (u0, u1, tx) = coord(self.coords[i][0], ku);
        let (v0, v1, ty) = coord(self.coords[i][1], kv);
        array::from_fn(|c| {
            let sample = |j: usize| {
                let value = |u: usize, v: usize| f64::from(rgb[(j * ku + u) * kv + v][c]);
                let at = |u| value(u, v0) * (1. - ty) + value(u, v1) * ty;
                at(u0) * (1. - tx) + at(u1) * tx
            };
            (sample(node) * (1. - t) + sample(node + 1) * t) as f32
        })
    }
}

pub(super) struct Dot {
    ku: usize,
    kv: usize,
    rgb: Vec<Rgb>,
    contrast: [f32; BINS],
}
impl Dot {
    pub fn contrast_at(&self, v: f32) -> f64 {
        let (k, t) = split(v);
        f64::from(self.contrast[k]) * (1. - t) + f64::from(self.contrast[k + 1]) * t
    }
}
