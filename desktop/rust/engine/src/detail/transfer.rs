//! Spread only the measured screen's strength and tone into the hole.
//! The phase remains locked to page coordinates throughout the fill.
use super::{Band, Grid, byte, gray, phase::Screen, tile::Tile};
use rayon::prelude::*;

struct Support {
    tone: Vec<f32>,
    all: Vec<f32>,
    amp: Vec<f32>,
    luma: Vec<f32>,
    share: f64,
    lo: f64,
    hi: f64,
    median: f64,
}
fn chroma(p: &[u8]) -> u8 {
    p[0].max(p[1]).max(p[2]) - p[0].min(p[1]).min(p[2])
}
fn tint(band: &Band, s: &Screen, page: &[u8], gray: &[f32]) -> f64 {
    let mut dot = [0.; 4];
    let mut avg = [0.; 4];
    let mut count = 0;
    for &p in &band.active {
        if !s.member[p] || s.base[p] <= 24. || s.base[p] >= 235. {
            continue;
        }
        let rgb = &page[p * 4..p * 4 + 3];
        if chroma(rgb) <= 8 {
            continue;
        }
        let term = s.tile.sample(band.grid.point(p));
        for (k, v) in [rgb[0] as f64, rgb[1] as f64, rgb[2] as f64, gray[p] as f64]
            .into_iter()
            .enumerate()
        {
            dot[k] += v * term;
            avg[k] += v;
        }
        count += 1;
    }
    if count >= 60 && dot[3] > 1. && avg[3] > 1. {
        let (mut num, mut den) = (0., 0.);
        for k in 0..3 {
            let d = avg[k] / avg[3] - 1.;
            num += (dot[k] / dot[3] - 1.) * d;
            den += d * d;
        }
        if den > 1e-3 {
            return (num / den).clamp(0.25, 1.);
        }
    }
    0.5
}
impl Support {
    fn new(band: &Band, s: &mut Screen, scratch: &mut [f32]) -> Option<Self> {
        let grid = band.grid;
        let n = s.base.len();
        let levels = &s.lumas;
        let lo = (levels[(levels.len() as f64 * 0.03) as usize] as f64 - 35.).max(8.);
        let hi = (levels[(levels.len() as f64 * 0.97) as usize] as f64 + 35.).min(247.);
        let median = levels[levels.len() / 2] as f64;
        let near = (s.pitch * 1.2).round().max(3.) as u16;
        // Reuse the two full-size filter inputs after accounting for the
        // neighbour mask. This keeps empty or irregular selections cheap.
        let mut weight = vec![0.; n];
        for (i, v) in weight.iter_mut().enumerate() {
            if s.member[i] {
                s.hp[i] *= s.hp[i];
                s.score[i] = s.score[i].max(0.);
                *v = 1.;
            } else {
                s.hp[i] = 0.;
                s.score[i] = 0.;
            }
        }
        for plane in [&mut s.hp, &mut s.score, &mut weight] {
            grid.in_place(plane, scratch, s.measure, 2);
        }
        let mut all = vec![0.; n];
        let mut tone = vec![0.; n];
        let mut amp = std::mem::take(&mut s.hp);
        let mut luma = std::mem::take(&mut s.base);
        let mut total = 0;
        let mut positive = 0;
        for i in 0..n {
            if (1..=near).contains(&band.dist[i]) {
                let y = luma[i] as f64;
                if s.member[i] {
                    all[i] = 1.;
                    tone[i] = 1.;
                    let weight = weight[i] as f64;
                    let (en, sc) = if weight > 0.08 {
                        (amp[i] as f64 / weight, s.score[i] as f64 / weight)
                    } else {
                        (s.reference * s.reference, 0.)
                    };
                    let value = sc
                        .max(0.)
                        .sqrt()
                        .max(en.max(0.).sqrt() * (s.tile.std / s.reference));
                    amp[i] = value.clamp(s.tile.std * 0.35, s.tile.std * 1.8) as f32;
                    total += 1;
                    positive += 1;
                    continue;
                }
                if band.valid[i] && y >= lo && y <= hi && y > 16. && y < 242. {
                    all[i] = 1.;
                    total += 1;
                }
            }
            luma[i] = 0.;
            amp[i] = 0.;
        }
        if total < 20 || positive < 32 {
            return None;
        }
        drop(weight);
        s.score = Vec::new();
        s.member = Vec::new();
        let share = positive as f64 / total as f64;
        let share = if share >= 0.45 { share } else { 0. };
        let radius = ((n as f64).sqrt() * 0.14).round().clamp(24., 96.) as usize;
        for plane in [&mut tone, &mut all, &mut amp, &mut luma] {
            grid.in_place(plane, scratch, radius, 3);
        }
        Some(Self {
            tone,
            all,
            amp,
            luma,
            share,
            lo,
            hi,
            median,
        })
    }
}
struct Interior<'a> {
    mask: &'a [f32],
    base: Vec<f32>,
    gray: Vec<f32>,
    coverage: Vec<f32>,
    power: Vec<f32>,
    alignment: Vec<f32>,
}
impl<'a> Interior<'a> {
    fn new(grid: Grid, pixels: &[u8], mask: &'a [f32], s: &Screen, scratch: &mut [f32]) -> Self {
        let gray = gray(pixels);
        let mut coverage = mask.to_vec();
        let mut base: Vec<f32> = gray.iter().zip(mask).map(|(x, m)| x * m).collect();
        for plane in [&mut coverage, &mut base] {
            grid.in_place(plane, scratch, s.radius, 2);
        }
        let mut power = vec![0.; mask.len()];
        let mut alignment = vec![0.; mask.len()];
        for p in 0..mask.len() {
            let w = coverage[p] as f64;
            base[p] = if w > 1e-4 {
                (base[p] as f64 / w) as f32
            } else {
                gray[p]
            };
            if mask[p] == 0. {
                continue;
            }
            let d = gray[p] as f64 - base[p] as f64;
            power[p] = (d * d) as f32;
            alignment[p] = (d * s.tile.sample(grid.point(p))) as f32;
        }
        coverage.copy_from_slice(mask);
        for plane in [&mut coverage, &mut power, &mut alignment] {
            grid.in_place(plane, scratch, s.measure, 2);
        }
        Self {
            mask,
            base,
            gray,
            coverage,
            power,
            alignment,
        }
    }
    fn gradient(&self, p: usize, d: usize) -> f64 {
        if self.mask[p - d] == 0. || self.mask[p + d] == 0. {
            0.
        } else {
            (self.base[p + d] as f64 - self.base[p - d] as f64) * 0.5
        }
    }
    fn adjust(&self, p: usize, grid: Grid, s: &Support, tile: &Tile) -> Option<f64> {
        if self.mask[p] == 0. {
            return None;
        }
        let t = s.tone[p] as f64;
        let all = s.all[p] as f64;
        let support = if all > 1e-6 { t / all } else { s.share };
        let confidence = ((support - 0.18) / 0.32).clamp(0., 1.);
        if confidence <= 0. {
            return None;
        }
        let base = self.base[p] as f64;
        let fade = 1f64
            .min((base - s.lo) / 15.)
            .min((s.hi - base) / 15.)
            .min(base / 16.)
            .min((255. - base) / 16.);
        if fade <= 0. {
            return None;
        }
        let w = self.coverage[p] as f64;
        let amp = if w > 1e-4 {
            (self.power[p] as f64 / w).max(0.).sqrt()
        } else {
            0.
        };
        let (strength, local) = if t > 1e-6 {
            (s.amp[p] as f64 / t, s.luma[p] as f64 / t)
        } else {
            (tile.std, s.median)
        };
        let shape = |v: f64| (v * (255. - v)).max(100.).sqrt();
        let expected = strength * (shape(base) / shape(local)).clamp(0.45, 1.25);
        let ratio = amp / expected;
        if ratio >= 0.88 {
            return None;
        }
        let corr = if amp > 2. && w > 1e-4 {
            (self.alignment[p] as f64 / w) / (amp * tile.std)
        } else {
            0.
        };
        let need = ((0.88 - ratio) / 0.28)
            .clamp(0., 1.)
            .max(((0.5 - corr) / 0.32).clamp(0., 1.) * ((0.88 - ratio) / 0.12).clamp(0., 1.));
        let grad = self.gradient(p, 1).hypot(self.gradient(p, grid.w));
        let keep = (1. - (grad - 12.) / 14.).clamp(0., 1.);
        let current = self.gray[p] as f64 - base;
        if keep <= 0. || self.gray[p] < 75. && base > 130. && current < -expected * 1.1 {
            return None;
        }
        let weight = confidence * fade * need * keep;
        let target = tile.sample(grid.point(p)) * (expected / tile.std);
        Some((target - current) * weight)
    }
}
pub(super) fn apply(
    band: &Band,
    mut screen: Screen,
    pixels: &mut [u8],
    page: &[u8],
    inside: &[f32],
    page_gray: &[f32],
) {
    let grid = band.grid;
    if grid.w <= 2 || grid.h <= 2 {
        return;
    }
    let coloring = tint(band, &screen, page, page_gray);
    let mut scratch = vec![0.; inside.len()];
    let Some(support) = Support::new(band, &mut screen, &mut scratch) else {
        return;
    };
    let core = Interior::new(grid, pixels, inside, &screen, &mut scratch);
    drop(scratch);
    pixels
        .par_chunks_exact_mut(grid.w * 4)
        .enumerate()
        .for_each(|(y, row)| {
            if y == 0 || y + 1 == grid.h {
                return;
            }
            for (x, rgb) in row
                .as_chunks_mut::<4>()
                .0
                .iter_mut()
                .enumerate()
                .take(grid.w - 1)
                .skip(1)
            {
                let p = y * grid.w + x;
                let Some(delta) = core.adjust(p, grid, &support, &screen.tile) else {
                    continue;
                };
                let base = core.base[p] as f64;
                let (scale, add) = if chroma(rgb) > 6 && base > 24. && base < 235. {
                    (1. + delta / base * coloring, delta * (1. - coloring))
                } else {
                    (1., delta)
                };
                for value in &mut rgb[..3] {
                    *value = byte(*value as f64 * scale + add);
                }
            }
        })
}
