//! Match the luminance of an inpainted region to its surroundings. One
//! reusable integral image supplies all four sets of edge samples. The
//! original is read-only and we only touch RGB inside the selection.
use crate::{blur, byte};
use std::ops::Range;

type Color = [f64; 3];

struct Sums {
    table: Vec<[u32; 4]>,
    width: usize,
    height: usize,
}

impl Sums {
    fn new(w: usize, h: usize) -> Self {
        Self {
            table: vec![[0; 4]; (w + 1) * (h + 1)],
            width: w,
            height: h,
        }
    }
    fn fill(&mut self, src: &[u8], include: impl Fn(usize) -> bool) {
        let w = self.width;
        for y in 0..self.height {
            let mut row = [0_u32; 4];
            for x in 0..w {
                let p = y * w + x;
                if include(p) {
                    for c in 0..3 {
                        row[c] += src[p * 4 + c] as u32;
                    }
                    row[3] += 1;
                }
                let i = p + y + 1;
                let top = self.table[i];
                self.table[i + w + 1] = std::array::from_fn(|k| top[k] + row[k]);
            }
        }
    }
    fn mean(&self, p: usize, r: usize, minimum: f64) -> Option<Color> {
        let (w, h) = (self.width, self.height);
        let (x, y) = (p % w, p / w);
        let l = x.saturating_sub(r);
        let t = y.saturating_sub(r) * (w + 1);
        let b = (y + r + 1).min(h) * (w + 1);
        let r = (x + r + 1).min(w);
        let sum = |k: usize| {
            let strip = |to: usize| self.table[b + to][k] - self.table[t + to][k];
            f64::from(strip(r) - strip(l))
        };
        let n = sum(3);
        (n >= minimum).then(|| std::array::from_fn(|k| sum(k) / n))
    }
}

struct Piece {
    pixels: Range<usize>,
    edges: Range<usize>,
    border: bool,
}
struct Selection {
    pixels: Vec<u32>,
    edges: Vec<u32>,
    pieces: Vec<Piece>,
    distance: Vec<u16>,
}

impl Selection {
    fn new(mask: &[u8], w: usize, h: usize) -> Option<Self> {
        let mut inside = mask
            .as_chunks::<4>()
            .0
            .iter()
            .map(|p| u8::from(p[3] != 0))
            .collect::<Vec<_>>();
        let mut pixels = Vec::new();
        let mut edges = Vec::new();
        let mut pieces = Vec::new();
        let mut stack = Vec::new();
        let mut distance = vec![u16::MAX; inside.len()];
        for start in 0..w * h {
            if inside[start] != 1 {
                continue;
            }
            let first = pixels.len();
            let seed = edges.len();
            let mut border = false;
            inside[start] = 2;
            stack.push(start);
            while let Some(p) = stack.pop() {
                pixels.push(p as u32);
                let x = p % w;
                let y = p / w;
                border |= x == 0 || x + 1 == w || y == 0 || y + 1 == h;
                let mut edge = false;
                let mut visit = |q: usize| match inside[q] {
                    0 => edge = true,
                    1 => {
                        inside[q] = 2;
                        stack.push(q);
                    }
                    _ => {}
                };
                if x + 1 < w {
                    visit(p + 1);
                }
                if x > 0 {
                    visit(p - 1);
                }
                if y + 1 < h {
                    visit(p + w);
                }
                if y > 0 {
                    visit(p - w);
                }
                if edge {
                    distance[p] = 0;
                    edges.push(p as u32);
                }
            }
            if edges.len() - seed >= 8 {
                pieces.push(Piece {
                    pixels: first..pixels.len(),
                    edges: seed..edges.len(),
                    border,
                });
            }
            // Fragmentation can make edge storage dominate whole-image work.
            if edges.len() > 750_000 {
                return None;
            }
        }
        for y in 0..h {
            for x in 0..w {
                let p = y * w + x;
                if x > 0 {
                    distance[p] = distance[p].min(distance[p - 1].saturating_add(1));
                }
                if y > 0 {
                    distance[p] = distance[p].min(distance[p - w].saturating_add(1));
                }
            }
        }
        for y in (0..h).rev() {
            for x in (0..w).rev() {
                let p = y * w + x;
                if x + 1 < w {
                    distance[p] = distance[p].min(distance[p + 1].saturating_add(1));
                }
                if y + 1 < h {
                    distance[p] = distance[p].min(distance[p + w].saturating_add(1));
                }
            }
        }
        Some(Self {
            pixels,
            edges,
            pieces,
            distance,
        })
    }
}

fn magnitude(rgb: Color) -> f64 {
    (rgb[0] * rgb[0] + rgb[1] * rgb[1] + rgb[2] * rgb[2]).sqrt()
}
fn luma(rgb: Color) -> f64 {
    rgb[0] * 0.299 + rgb[1] * 0.587 + rgb[2] * 0.114
}
fn dot(a: Color, b: Color) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
fn determinant(a: &[f64; 9]) -> f64 {
    a[0] * (a[4] * a[8] - a[5] * a[7]) - a[1] * (a[3] * a[8] - a[5] * a[6])
        + a[2] * (a[3] * a[7] - a[4] * a[6])
}
fn median(values: &mut [f64]) -> f64 {
    *values
        .select_nth_unstable_by(values.len() / 2, f64::total_cmp)
        .1
}

// A robust plane for luminance, constants for chrominance. Downweight
// samples which cross a hard outline, with the same Tukey cutoff as Studio.
fn fit(points: &[Color], values: &[f64], sloped: bool) -> Color {
    let mut residuals = values.to_vec();
    let mut fit = [median(&mut residuals), 0., 0.];
    let mut cut = 24.;
    for _ in 0..12 {
        let mut m = [0.; 9];
        let mut v = [0.; 3];
        for (i, (&f, &value)) in points.iter().zip(values).enumerate() {
            let e = value - dot(fit, f);
            residuals[i] = e.abs();
            let t = e / cut;
            if t.abs() >= 1. {
                continue;
            }
            let wt = (1. - t * t) * (1. - t * t);
            if sloped {
                for j in 0..3 {
                    v[j] += wt * f[j] * value;
                    for k in 0..3 {
                        m[j * 3 + k] += wt * f[j] * f[k];
                    }
                }
            } else {
                v[0] += wt * value;
                m[0] += wt;
            }
        }
        if m[0] < 4. {
            break;
        }
        if sloped {
            m[4] += m[0] * 0.08;
            m[8] += m[0] * 0.08;
            let det = determinant(&m);
            if det.abs() < 1e-9 {
                break;
            }
            fit = std::array::from_fn(|col| {
                let mut a = m;
                for i in 0..3 {
                    a[i * 3 + col] = v[i];
                }
                determinant(&a) / det
            });
        } else {
            fit[0] = v[0] / m[0];
        }
        cut = (median(&mut residuals) * 4.7).clamp(6., 48.);
    }
    fit
}

fn adjust_component(
    rgb: &mut [u8],
    w: usize,
    r: usize,
    pixels: &[u32],
    border: bool,
    samples: &[(usize, Color)],
) {
    if samples.len() < 8 {
        return;
    }
    let x = |p: usize| (p % w) as f64;
    let y = |p: usize| (p / w) as f64;
    let cx = samples.iter().map(|s| x(s.0)).sum::<f64>() / samples.len() as f64;
    let cy = samples.iter().map(|s| y(s.0)).sum::<f64>() / samples.len() as f64;
    let scale = samples
        .iter()
        .map(|s| (x(s.0) - cx).abs().max((y(s.0) - cy).abs()))
        .fold(0., f64::max)
        .max(1.);
    let sloped = !border && scale > 3. * r as f64 && samples.len() >= 40;
    let points = samples
        .iter()
        .map(|s| [1., (x(s.0) - cx) / scale, (y(s.0) - cy) / scale])
        .collect::<Vec<_>>();
    let mut values = samples.iter().map(|s| luma(s.1)).collect::<Vec<_>>();
    let plane = fit(&points, &values, sloped);
    let offsets: Color = std::array::from_fn(|k| {
        for (i, s) in samples.iter().enumerate() {
            values[i] = s.1[k] - dot(plane, points[i]);
        }
        fit(&points, &values, false)[0]
    });
    for &p in pixels {
        let p = p as usize;
        let u = ((x(p) - cx) / scale).clamp(-1., 1.);
        let v = ((y(p) - cy) / scale).clamp(-1., 1.);
        let shift = dot(plane, [1., u, v]);
        for k in 0..3 {
            let c = &mut rgb[4 * p + k];
            *c = byte(f64::from(*c) + (shift + offsets[k]).clamp(-96., 96.));
        }
    }
}

fn monochrome(rgb: &mut [u8], page: &[u8], mask: &[u8]) {
    let chroma = |p: &[u8]| u64::from(p[0].max(p[1]).max(p[2]) - p[0].min(p[1]).min(p[2]));
    let (mut outside, mut inside, mut colored, mut n, mut m) = (0, 0, 0, 0, 0);
    for ((p, q), a) in rgb
        .as_chunks::<4>()
        .0
        .iter()
        .zip(page.as_chunks::<4>().0)
        .zip(mask.as_chunks::<4>().0)
    {
        if a[3] == 0 {
            let c = chroma(q);
            outside += c;
            colored += u64::from(c > 6);
            n += 1;
        } else {
            inside += chroma(p);
            m += 1;
        }
    }
    if n < 64 || m == 0 || outside * 2 >= 3 * n || colored * 100 >= n || inside >= 28 * m {
        return;
    }
    for (p, a) in rgb
        .as_chunks_mut::<4>()
        .0
        .iter_mut()
        .zip(mask.as_chunks::<4>().0)
    {
        if a[3] != 0 {
            let y = luma([p[0] as f64, p[1] as f64, p[2] as f64]).round() as u8;
            p[..3].fill(y);
        }
    }
}
fn harmonize(rgb: &mut [u8], page: &[u8], mask: &[u8], w: usize, h: usize) -> Option<()> {
    let Selection {
        pixels,
        edges,
        pieces,
        distance,
    } = Selection::new(mask, w, h)?;
    if edges.len() < 8 {
        return Some(());
    }
    let n = w * h;
    let radius = ((n as f64).sqrt() * 0.03).round().clamp(12., 24.) as usize;
    let rim = (radius * 3 / 5).clamp(4, 8);
    let rb = (radius as f64 * 0.65).round().clamp(4., 10.) as usize;
    let enough = ((2 * radius + 1).pow(2) as f64) * 0.12;
    let b_enough = ((2 * rb + 1).pow(2) as f64) * 0.15;
    let inside = |i: usize| mask[4 * i + 3] != 0;
    let mut table = Sums::new(w, h);
    table.fill(page, |p| !inside(p));
    let samples = |table: &Sums, r, threshold| {
        edges
            .iter()
            .map(|&p| table.mean(p as usize, r, threshold))
            .collect::<Vec<_>>()
    };
    let exterior = samples(&table, radius, enough);
    let border = samples(&table, rb, b_enough);
    table.fill(rgb, |p| inside(p) && usize::from(distance[p]) >= rim);
    let core = samples(&table, radius + rim, enough);
    table.fill(rgb, inside);
    let mut calm = Vec::new();
    for piece in pieces {
        calm.clear();
        for i in piece.edges {
            let Some(a) = exterior[i] else { continue };
            let p = edges[i] as usize;
            let Some(b) = core[i].or_else(|| table.mean(p, radius, enough)) else {
                continue;
            };
            let gap = std::array::from_fn(|k| a[k] - b[k]);
            if magnitude(gap) < 60. {
                calm.push((p, gap));
            }
        }
        adjust_component(rgb, w, radius, &pixels[piece.pixels], piece.border, &calm);
    }
    drop((exterior, core, calm));
    table.fill(rgb, inside);
    let mut seeds = Vec::new();
    for (&p, outer) in edges.iter().zip(border) {
        let Some(a) = outer else { continue };
        let Some(b) = table.mean(p as usize, rb, b_enough) else {
            continue;
        };
        let (outer, inner) = (luma(a), luma(b));
        if (outer >= 246. && inner >= 246.) || (outer <= 10. && inner <= 10.) {
            continue;
        }
        let gap = std::array::from_fn(|k| a[k] - b[k]);
        let mag = magnitude(gap);
        if mag >= 52. {
            continue;
        }
        let t = mag / 52.;
        let weight = (1. - t * t) * (1. - t * t);
        let seed: [f32; 4] = std::array::from_fn(|k| {
            if k == 3 {
                weight as f32
            } else {
                (weight * gap[k].clamp(-42., 42.)) as f32
            }
        });
        seeds.push((p, seed));
    }
    drop((table, edges));
    if seeds.len() < 8 {
        return Some(());
    }
    let reach = (w.min(h) as f64 * 0.25).round().clamp(24., 64.);
    let r = (reach * 0.45).round().max(6.) as usize;
    let mut tmp = vec![0_f32; n];
    let mut plane = vec![0_f32; n];
    let mut weights = Vec::new();
    // Compute feather and white/black protection only for pixels near a
    // boundary. This also freezes luminance before the first channel changes.
    let mut near = Vec::new();
    for c in [3, 0, 1, 2] {
        plane.fill(0.);
        for &(p, seed) in &seeds {
            plane[p as usize] = seed[c];
        }
        for _ in 0..2 {
            blur::horizontal(&plane, &mut tmp, w, r);
            blur::vertical(&tmp, &mut plane, w, h, r);
        }
        if c == 3 {
            weights = plane.clone();
            for &p in &pixels {
                let p = p as usize;
                if f64::from(distance[p]) >= reach || weights[p] < 1e-4 {
                    continue;
                }
                let fade =
                    0.5 * (1. + (std::f64::consts::PI * f64::from(distance[p]) / reach).cos());
                let lum = luma(std::array::from_fn(|k| f64::from(rgb[p * 4 + k])));
                near.push((p, fade, lum));
            }
        } else {
            for &(p, fade, lum) in &near {
                let value = &mut rgb[p * 4 + c];
                let delta = (f64::from(plane[p]) / f64::from(weights[p])).clamp(-42., 42.) * fade;
                let protect = if delta < 0. {
                    (248. - lum) / 16.
                } else {
                    (lum - 10.) / 16.
                };
                *value = byte(f64::from(*value) + delta * protect.clamp(0., 1.));
            }
        }
    }
    Some(())
}

// A slow gradient on flat paper can gain a spurious 3-level step if its
// last bit of dithering crosses the rounding boundary of the fitted plane.
// Limit those new steps only on a uniformly coloured background. Preserve
// real edges, texture, mask boundaries and the source alpha.
fn smooth_rounding(src: &[u8], out: &mut [u8], page: &[u8], mask: &[u8], w: usize) {
    let mut outside = page
        .as_chunks::<4>()
        .0
        .iter()
        .zip(mask.as_chunks::<4>().0)
        .filter(|(_, m)| m[3] == 0);
    let Some((base, _)) = outside.next() else {
        return;
    };
    if outside.any(|(p, _)| p != base) {
        return;
    }
    for i in (0..src.len()).step_by(4) {
        if mask[i + 3] == 0 {
            continue;
        }
        for step in [4, w * 4] {
            if i < step || (step == 4 && (i / 4).is_multiple_of(w)) {
                continue;
            }
            let j = i - step;
            if mask[j + 3] == 0 || src[j + 3] != src[i + 3] {
                continue;
            }
            if !(0..3).any(|k| out[i + k].abs_diff(out[j + k]) == 3) {
                continue;
            }
            if (0..3).any(|k| src[i + k].abs_diff(src[j + k]) > 2) {
                continue;
            }
            for k in 0..3 {
                let prev = out[j + k];
                if prev.abs_diff(out[i + k]) == 3 {
                    out[i + k] = out[i + k].clamp(prev.saturating_sub(2), prev.saturating_add(2));
                }
            }
        }
    }
}

/// Reconcile one tile before detail recovery. Returns None for out-of-budget
/// jobs, allowing the renderer to keep its original tile path.
pub fn apply(
    pixels: &[u8],
    page: &[u8],
    mask: &[u8],
    w: usize,
    h: usize,
    match_tones: bool,
    gray: bool,
) -> Option<Vec<u8>> {
    let count = w.checked_mul(h)?;
    if count == 0
        || count > 4_194_304
        || pixels.len() != count * 4
        || page.len() != pixels.len()
        || mask.len() != pixels.len()
    {
        return None;
    }
    let mut result = pixels.to_vec();
    if match_tones {
        harmonize(&mut result, page, mask, w, h)?;
        smooth_rounding(pixels, &mut result, page, mask, w);
    }
    if gray {
        monochrome(&mut result, page, mask);
    }
    Some(result)
}
