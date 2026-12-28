//! Alpha-only Gaussian used for layer masks, selection contours and the
//! edge of a patch. Work with transparent pixels outside the canvas. A
//! large radius is filtered on a progressively downsampled surface.
use crate::pixels::{self, Pixel};
#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
mod vector;

struct Kernel {
    weights: Vec<f32>,
}
impl Kernel {
    fn gaussian(sigma: f64) -> Self {
        let r = (3. * sigma).ceil() as usize;
        let mut weights = Vec::with_capacity(r + 1);
        let mut total = 1.;
        weights.push(1.);
        for d in 1..=r {
            let value = (-0.5 * (d * d) as f64 / (sigma * sigma)).exp();
            total += 2. * value;
            weights.push(value as f32);
        }
        for v in &mut weights {
            *v /= total as f32;
        }
        Self { weights }
    }
    fn along(&self, data: &[u8], out: &mut [u8], w: usize, h: usize) {
        let radius = self.weights.len() - 1;
        let mut tmp = vec![0f32; w + 2 * radius + 8];
        for (src, dst) in data.chunks_exact(w).zip(out.chunks_exact_mut(w)) {
            if src.iter().all(|v| *v == 0) {
                dst.fill(0);
                continue;
            }
            for (p, &v) in tmp[radius..radius + w].iter_mut().zip(src) {
                *p = f32::from(v);
            }
            #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
            let completed = vector::convolve(&tmp, dst, &self.weights);
            #[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
            let completed = 0;
            for (x, p) in dst.iter_mut().enumerate().skip(completed) {
                let j = x + radius;
                let mut sum = self.weights[0] * tmp[j];
                for (k, &weight) in self.weights.iter().enumerate().skip(1) {
                    sum += (tmp[j - k] + tmp[j + k]) * weight;
                }
                *p = (sum + 0.5) as u8;
            }
        }
        debug_assert_eq!(data.len(), w * h);
    }
}
fn transpose(data: &[u8], out: &mut [u8], w: usize, h: usize) {
    // Visit small runs of destination rows while they fit in L1.
    for block in (0..w).step_by(32) {
        let stop = w.min(block + 32);
        for y in 0..h {
            for x in block..stop {
                out[x * h + y] = data[y * w + x];
            }
        }
    }
}

// Texture centres are symmetric about the *unrounded* centre of the
// canvas. Rounding just the destination width moves a fine selection by
// half a pixel on every reduction when a page has odd dimensions.
#[derive(Clone, Copy, Debug)]
struct Weights {
    before: usize,
    after: usize,
    f: u32,
}
fn axis(src: usize, dst: usize, scale: f64, pad: usize) -> Vec<Weights> {
    let out = src + pad * 2;
    (0..dst)
        .map(|pos| {
            let p = (pos as f64 + 0.5 - dst as f64 * 0.5) / scale + out as f64 * 0.5 - 0.5;
            let lo = p.floor();
            let f = ((p - lo) * 256.).round_ties_even() as u32;
            // The extra row and column of zeros represent every sample that
            // falls outside the texture, on either side.
            let at = |v: f64| {
                if v >= 0. && v < out as f64 {
                    v as usize
                } else {
                    out
                }
            };
            Weights {
                before: at(lo),
                after: at(lo + 1.),
                f,
            }
        })
        .collect()
}
fn scale(data: &[u8], w: usize, h: usize, nw: usize, nh: usize, ratio: f64, pad: usize) -> Vec<u8> {
    let mut out = vec![0; nw * nh];
    let xx = axis(w, nw, ratio, pad);
    let stride = w + pad * 2;
    // The longest run of consecutive pairs, without the first and last.
    let inner = 1..nw.saturating_sub(1);
    let half = (inner.len() > 16
        && xx[inner.clone()].iter().enumerate().all(|(i, x)| {
            x.f == 128 && x.before == xx[1].before + 2 * i && x.after == x.before + 1
        }))
    .then_some(inner);
    let mut above = vec![0; stride + 1];
    let mut below = vec![0; stride + 1];
    for (row, y) in out.chunks_exact_mut(nw).zip(axis(h, nh, ratio, pad)) {
        let copy = |buf: &mut [u8], i: usize| {
            if i >= h + 2 * pad {
                buf.fill(0);
            } else {
                buf[..stride].copy_from_slice(&data[i * stride..(i + 1) * stride]);
            }
        };
        copy(&mut above, y.before);
        copy(&mut below, y.after);
        let mut from = 0;
        if y.f == 128
            && let Some(run) = &half
        {
            // Every sample of an exact half is the mean of four pixels.
            let taps = xx[run.start].before..xx[run.start].before + 2 * run.len();
            let (a, b) = (&above[taps.clone()], &below[taps]);
            for ((p, a), b) in row[run.clone()]
                .iter_mut()
                .zip(a.as_chunks::<2>().0)
                .zip(b.as_chunks::<2>().0)
            {
                let sum = u16::from(a[0]) + u16::from(a[1]) + u16::from(b[0]) + u16::from(b[1]);
                *p = ((4 * sum + 8 - u16::from(sum > 510)) >> 4) as u8;
            }
            // Only the two ends can reach outside of the picture.
            for i in (0..run.start).chain(run.end..nw) {
                row[i] = bilinear(&above, &below, &xx[i], y.f);
            }
            from = nw;
        }
        for (p, x) in row.iter_mut().zip(&xx).skip(from) {
            *p = bilinear(&above, &below, x, y.f);
        }
    }
    out
}
#[inline]
fn bilinear(above: &[u8], below: &[u8], x: &Weights, f: u32) -> u8 {
    let h = |v: &[u8]| u32::from(v[x.before]) * (256 - x.f) + u32::from(v[x.after]) * x.f;
    let v = h(above) * (256 - f) + h(below) * f;
    // Keep the four fractional interpolation bits through the last
    // operation, as for the layer resampler.
    let fixed = (v + 2048) >> 12;
    ((fixed + 8 - u32::from(fixed > 2040)) >> 4) as u8
}

// On enlargement many adjacent display rows depend on the very same
// two reduced rows. Do the horizontal interpolation only once per row.
fn expand(data: &[u8], w: usize, h: usize, dst: &mut [Pixel], nw: usize, nh: usize, ratio: f64) {
    let xx = axis(w, nw, ratio, 1);
    let mut rows = [vec![0u32; nw], vec![0u32; nw]];
    let mut current = [usize::MAX; 2];
    let stride = w + 2;
    for (out, y) in dst.chunks_exact_mut(nw).zip(axis(h, nh, ratio, 1)) {
        for k in [y.before, y.after] {
            let slot = k & 1;
            if current[slot] == k {
                continue;
            }
            let src = &data[k * stride..(k + 1) * stride];
            for (value, x) in rows[slot].iter_mut().zip(&xx) {
                *value = u32::from(src[x.before]) * (256 - x.f) + u32::from(src[x.after]) * x.f;
            }
            current[slot] = k;
        }
        let a = &rows[y.before & 1];
        let b = &rows[y.after & 1];
        #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
        let processed = vector::combine(a, b, out, y.f);
        #[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
        let processed = 0;
        for i in processed..nw {
            let v = a[i] * (256 - y.f) + b[i] * y.f;
            let fixed = (v + 2048) >> 12;
            out[i] = [0, 0, 0, ((fixed + 8 - u32::from(fixed > 2040)) >> 4) as u8];
        }
    }
}

fn process(src: &mut [Pixel], w: usize, h: usize, sigma: f64) {
    if sigma <= 0.2 {
        for p in src {
            *p = [0, 0, 0, p[3]];
        }
        return;
    }
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    if sigma <= 4. {
        let kernel = Kernel::gaussian(sigma);
        vector::surface(src, w, h, &kernel.weights);
        return;
    }
    let mut mask: Vec<_> = src.iter().map(|p| p[3]).collect();
    let ratio = (4. / sigma).min(1.);
    let (mut width, mut height) = (w, h);
    let mut done = 1.;
    while done > ratio {
        let next = if ratio < done * 0.45 {
            done * 0.5
        } else {
            ratio
        };
        let extent = |n: usize| 2 * (n as f64 * next * 0.5 - 1e-6).ceil().max(1.) as usize;
        // A bilinear footprint just beyond the final low-resolution
        // bounds can still cover a partially transparent edge sample.
        // Generate this one-pixel ring before the Gaussian pass.
        let border = 2 * usize::from(next == ratio);
        let nw = extent(w) + border;
        let nh = extent(h) + border;
        mask = scale(&mask, width, height, nw, nh, next / done, 0);
        width = nw;
        height = nh;
        done = next;
    }
    let pad = usize::from(ratio < 1.);
    let (mw, mh) = (width - 2 * pad, height - 2 * pad);
    let mut tmp = vec![0; mask.len()];
    let kernel = Kernel::gaussian(sigma.min(4.));
    kernel.along(&mask, &mut tmp, width, height);
    transpose(&tmp, &mut mask, width, height);
    kernel.along(&mask, &mut tmp, height, width);
    transpose(&tmp, &mut mask, height, width);
    if pad != 0 {
        expand(&mask, mw, mh, src, w, h, 1. / ratio);
        return;
    }
    for (p, v) in src.iter_mut().zip(mask) {
        *p = [0, 0, 0, v];
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn feather_alpha(w: usize, h: usize, sigma: f64) -> u32 {
    if !(0.0..=1200.).contains(&sigma) || w > 60000 || h > 60000 {
        return 0;
    }
    let Some(n) = crate::area(w, h) else {
        return 0;
    };
    pixels::with(|s| {
        if s.src.len() != n {
            return 0;
        }
        process(&mut s.src, w, h, sigma);
        1
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exact_halves_match_the_general_sampler() {
        let mut seed = 71u32;
        for (w, h) in [(64usize, 40usize), (65, 41), (127, 9), (258, 131)] {
            let data: Vec<u8> = (0..w * h)
                .map(|_| {
                    seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
                    (seed >> 24) as u8
                })
                .collect();
            for extra in [0, 1, 2, 4] {
                let (nw, nh) = (w.div_ceil(2) + extra, h.div_ceil(2) + extra);
                let out = scale(&data, w, h, nw, nh, 0.5, 0);
                let (xx, yy) = (axis(w, nw, 0.5, 0), axis(h, nh, 0.5, 0));
                let row = |i: usize| {
                    let mut line = vec![0; w + 1];
                    if i < h {
                        line[..w].copy_from_slice(&data[i * w..(i + 1) * w]);
                    }
                    line
                };
                for (y, line) in yy.iter().zip(out.chunks_exact(nw)) {
                    let (above, below) = (row(y.before), row(y.after));
                    for (x, &value) in xx.iter().zip(line) {
                        assert_eq!(value, bilinear(&above, &below, x, y.f));
                    }
                }
            }
        }
    }
    #[test]
    fn tiny_blur_and_outside_alpha() {
        let mut black = vec![[0, 0, 0, 255]; 961];
        process(&mut black, 31, 31, 0.2);
        assert!(black.iter().all(|p| p[3] == 255));
        process(&mut black, 31, 31, 1.);
        assert_eq!(black[0][3], 125);
        assert_eq!(black[15][3], 178);
        assert_eq!(black[31 * 15 + 15][3], 255);
    }
    #[test]
    fn dimensions_and_extreme_radii() {
        for (w, h) in [(1, 1), (3, 47), (111, 3), (96, 137), (384, 1), (1, 913)] {
            for r in [0.4, 1.9, 4.1, 10.3, 78., 400.] {
                let mut p: Vec<_> = (0..w * h).map(|i| [0, 0, 0, (i * 175) as u8]).collect();
                process(&mut p, w, h, r);
                if w * h > 1 && r < 1. {
                    assert!(p.iter().any(|q| q[3] != 0));
                }
            }
        }
    }
}
