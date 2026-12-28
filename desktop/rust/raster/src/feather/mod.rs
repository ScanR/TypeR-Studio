//! Alpha-only Gaussian used for layer masks, selection contours and the
//! edge of a patch. Work with transparent pixels outside the canvas. A
//! large radius is filtered on a progressively downsampled surface.
use crate::pixels::{self, Pixel};
#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
mod pairs;
#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
mod vector;

// The texture sampler interpolates two neighbouring taps before applying
// their combined weight. It resolves the position on a 1/256 grid and
// keeps four fractional bits in the interpolated alpha.
#[derive(Clone, Copy)]
struct Pair {
    near: usize,
    distance: f32,
    weight: f32,
}

// Interpolation works in a texture padded by the blur radius and a
// one-pixel transparent border. The normalized address is a single
// precision value. When a texture falls between two powers of two,
// the intermediate rounding can change the 1/256 weight even between
// adjacent pixels. Compute the two directions separately.
#[derive(Clone, Copy)]
struct TextureAxis {
    origin: f32,
    size: f32,
    recip: f32,
}
impl TextureAxis {
    fn new(n: usize, edge: usize) -> Self {
        let need = n + 2 * edge;
        let size = need.next_power_of_two();
        // Above 1024 the accelerated renderer also uses the intermediate
        // bucket, for example 1536 for a padded width of 1032.
        let size = if size > 1024 && size * 3 / 4 >= need {
            size * 3 / 4
        } else {
            size
        };
        let size = size as f32;
        Self {
            origin: edge as f32 + 0.5,
            size,
            recip: 1. / size,
        }
    }
    #[inline]
    fn sample(self, i: usize, p: Pair) -> [u8; 2] {
        let x = i as f32 + self.origin;
        let pos = |v: f32| ((v * self.recip * self.size - x) * 256. + 0.5).floor() as i32;
        let d = p.near as i32 * 256;
        let l = -pos(x - p.distance) - d;
        let r = pos(x + p.distance) - d;
        [(l.clamp(1, 255)) as u8, (r.clamp(1, 255)) as u8]
    }
}

// Adding a symmetric pair before multiplying can move an alpha value
// across a half-integer. Only near a tie, replay the samples from left
// to right in normalized units. Accumulate each product in f64 before
// rounding the sum to f32, including on machines without a fused multiply.
fn resolve_half(
    src: &[u8],
    j: usize,
    stride: usize,
    centre: f32,
    pairs: impl DoubleEndedIterator<Item = (usize, u8, u8, f32)> + Clone,
) -> u8 {
    let sample = |i: usize, k: usize, f: u8| {
        let p = u32::from(f);
        let unit = (u32::from(src[i]) * (256 - p) + u32::from(src[k]) * p + 8) >> 4;
        unit as f32 / (255. * 16.)
    };
    let add = |value: f32, weight: f32, sum: f32| {
        (f64::from(value) * f64::from(weight) + f64::from(sum)) as f32
    };
    let mut sum = 0.;
    for (offset, frac, _, weight) in pairs.clone().rev() {
        sum = add(
            sample(j - offset, j - offset - stride, frac),
            weight * 16.,
            sum,
        );
    }
    sum = add(f32::from(src[j]) / 255., centre, sum);
    for (offset, _, frac, weight) in pairs {
        sum = add(
            sample(j + offset, j + offset + stride, frac),
            weight * 16.,
            sum,
        );
    }
    (f64::from(sum) * 255.).round_ties_even() as u8
}

struct Kernel {
    weights: Vec<f32>,
    pairs: Vec<Pair>,
    centre: f32,
}
impl Kernel {
    fn gaussian(sigma: f64) -> Self {
        let r = (3. * sigma).ceil() as usize;
        // A 3x3 or 5x5 filter runs in one pass. Larger filters normalize
        // the weights in single precision, from one edge to the other.
        let weights: Vec<f32> = if r < 3 {
            let raw: Vec<_> = (0..=r)
                .map(|d| (-0.5 * (d * d) as f64 / (sigma * sigma)).exp())
                .collect();
            let total = 1. + 2. * raw[1..].iter().sum::<f64>();
            raw.into_iter().map(|x| (x / total) as f32).collect()
        } else {
            let s = sigma as f32;
            let k = 1. / (2. * s * s);
            let mut raw: Vec<_> = (0..=r)
                .map(|d| f64::from(-k * (d * d) as f32).exp() as f32)
                .collect();
            let scale = 1.
                / raw
                    .iter()
                    .rev()
                    .chain(raw.iter().skip(1))
                    .copied()
                    .sum::<f32>();
            for x in &mut raw {
                *x *= scale;
            }
            raw
        };
        let mut pairs = Vec::new();
        if r >= 3 {
            for j in (1 - r % 2..r).step_by(2) {
                let a = weights[j] * if j == 0 { 0.5 } else { 1. };
                let b = weights[j + 1];
                pairs.push(Pair {
                    near: j,
                    distance: j as f32 + b / (a + b),
                    weight: (a + b) / 16.,
                });
            }
        }
        let centre = if r.is_multiple_of(2) { weights[0] } else { 0. };
        Self {
            weights,
            pairs,
            centre,
        }
    }
    #[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
    fn along(&self, data: &[u8], out: &mut [u8], w: usize, h: usize, origin: usize) {
        let radius = self.weights.len() - 1;
        let mut tmp = vec![0u8; w + 2 * radius];
        let axis = TextureAxis::new(w, origin);
        // Sample coordinates are shared by all parallel lines.
        let mut table = Vec::with_capacity(w * self.pairs.len());
        for i in 0..w {
            for &pair in &self.pairs {
                table.push(axis.sample(i, pair));
            }
        }
        for (src, dst) in data.chunks_exact(w).zip(out.chunks_exact_mut(w)) {
            if src.iter().all(|v| *v == 0) {
                dst.fill(0);
                continue;
            }
            tmp[radius..radius + w].copy_from_slice(src);
            for (i, p) in dst.iter_mut().enumerate() {
                let j = i + radius;
                let mut sum = self.centre * f32::from(tmp[j]);
                for (pair, &[l, r]) in self.pairs.iter().zip(&table[i * self.pairs.len()..]) {
                    let n = pair.near;
                    let tap = |a, b, p| {
                        ((u32::from(tmp[a]) * (256 - p) + u32::from(tmp[b]) * p + 8) >> 4) as f32
                    };
                    sum += pair.weight
                        * (tap(j + n, j + n + 1, u32::from(r))
                            + tap(j - n, j - n - 1, u32::from(l)));
                }
                let rounded = (sum + 0.5) as u8;
                *p = if (sum - rounded as f32).abs() > 0.5 - 1. / 2048. {
                    let row = &table[i * self.pairs.len()..];
                    let taps = self
                        .pairs
                        .iter()
                        .zip(row)
                        .map(|(pair, &[l, r])| (pair.near, l, r, pair.weight));
                    resolve_half(&tmp, j, 1, self.centre, taps)
                } else {
                    rounded
                };
            }
        }
        debug_assert_eq!(data.len(), w * h);
    }
    #[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
    fn small(&self, src: &mut [Pixel], w: usize, h: usize) {
        let r = self.weights.len() - 1;
        let mut rows = vec![0f32; w * (h + 2 * r)];
        for (i, row) in src.chunks_exact(w).enumerate() {
            for j in 0..w {
                let mut value = self.weights[0] * f32::from(row[j][3]);
                for k in 1..=r {
                    // Add the symmetric samples before applying the weight,
                    // in the same order as the vector kernel.
                    let left = if k <= j { row[j - k][3] } else { 0 };
                    let right = if k + j < w { row[j + k][3] } else { 0 };
                    value += self.weights[k] * (f32::from(left) + f32::from(right));
                }
                rows[(i + r) * w + j] = value;
            }
        }
        for (i, p) in src.iter_mut().enumerate() {
            let j = i + r * w;
            let mut value = self.weights[0] * rows[j];
            for k in 1..=r {
                value += self.weights[k] * (rows[j - k * w] + rows[j + k * w]);
            }
            *p = [0, 0, 0, (value + 0.5) as u8];
        }
    }
}
#[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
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
fn sample_rows(
    w: usize,
    h: usize,
    nw: usize,
    nh: usize,
    ratio: f64,
    read: impl Fn(usize, &mut [u8]),
) -> Vec<u8> {
    let mut out = vec![0; nw * nh];
    let xx = axis(w, nw, ratio, 0);
    // The longest run of consecutive pairs, without the first and last.
    let inner = 1..nw.saturating_sub(1);
    let half = (inner.len() > 16
        && xx[inner.clone()].iter().enumerate().all(|(i, x)| {
            x.f == 128 && x.before == xx[1].before + 2 * i && x.after == x.before + 1
        }))
    .then_some(inner);
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    let step = if ratio < 0.5 { 7 } else { 8 };
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    let blocks = vector::Footprints::plan(&xx, w, step);
    let mut above = vec![0; w + 1];
    let mut below = vec![0; w + 1];
    let mut previous = usize::MAX;
    for (row, y) in out.chunks_exact_mut(nw).zip(axis(h, nh, ratio, 0)) {
        let copy = |buf: &mut [u8], i: usize| {
            if i >= h {
                buf.fill(0);
            } else {
                read(i, &mut buf[..w]);
            }
        };
        // Consecutive output rows can share a source row. Keep its alpha
        // samples, especially at reductions only just below full size.
        if y.before == previous {
            std::mem::swap(&mut above, &mut below);
        } else {
            copy(&mut above, y.before);
        }
        copy(&mut below, y.after);
        previous = y.after;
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
        #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
        if from == 0 {
            from = vector::Footprints::shrink(&blocks, &above, &below, row, y.f, step);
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
    // Each horizontal value is in [0, 255 * 256]. Widen for the
    // vertical interpolation only, after reading the two rows.
    let mut rows = [vec![0u16; nw], vec![0u16; nw]];
    let mut current = [usize::MAX; 2];
    let stride = w + 2;
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    let blocks = vector::Footprints::plan(&xx, stride, 8);
    for (out, y) in dst.chunks_exact_mut(nw).zip(axis(h, nh, ratio, 1)) {
        for k in [y.before, y.after] {
            let slot = k & 1;
            if current[slot] == k {
                continue;
            }
            let src = &data[k * stride..(k + 1) * stride];
            #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
            let from = vector::Footprints::widen(&blocks, src, &mut rows[slot]);
            #[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
            let from = 0;
            for (value, x) in rows[slot].iter_mut().zip(&xx).skip(from) {
                *value =
                    (u32::from(src[x.before]) * (256 - x.f) + u32::from(src[x.after]) * x.f) as u16;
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
            let v = u32::from(a[i]) * (256 - y.f) + u32::from(b[i]) * y.f;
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
    if sigma * 3. <= 2. {
        #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
        vector::narrow(src, w, h, &Kernel::gaussian(sigma).weights);
        #[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
        Kernel::gaussian(sigma).small(src, w, h);
        return;
    }
    // The final reduction vanishes when it scales the image by less
    // than a thousandth. The first pass still uses the input padding.
    const TOLERANCE: f32 = 0.001;
    let near = sigma > 4. && 4.0f32 / sigma as f32 >= 1. - TOLERANCE;
    let input_edge = |kernel: &Kernel| {
        if near {
            (3. * sigma - f64::from(TOLERANCE)).ceil() as usize + 1
        } else {
            kernel.weights.len()
        }
    };
    let sigma = if near { 4. } else { sigma };
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    if sigma <= 4. {
        let kernel = Kernel::gaussian(sigma);
        let edge = kernel.weights.len(); // radius plus one transparent pixel
        pairs::surface(src, w, h, &kernel, &kernel, input_edge(&kernel), edge);
        return;
    }
    let ratio = (4. / sigma).min(1.);
    let mut mask: Vec<u8> = if ratio == 1. {
        src.iter().map(|p| p[3]).collect()
    } else {
        Vec::new()
    };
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
        // The first pass extracts alpha straight into its two reusable
        // source rows, avoiding a full-resolution copy before shrinking.
        mask = if done == 1. {
            sample_rows(w, h, nw, nh, next, |i, row| {
                for (p, from) in row.iter_mut().zip(&src[i * w..(i + 1) * w]) {
                    *p = from[3];
                }
            })
        } else {
            sample_rows(width, height, nw, nh, next / done, |i, row| {
                row.copy_from_slice(&mask[i * width..(i + 1) * width])
            })
        };
        width = nw;
        height = nh;
        done = next;
    }
    let pad = usize::from(ratio < 1.);
    let (mw, mh) = (width - 2 * pad, height - 2 * pad);
    // Each axis is reduced independently. A rounded scale and its
    // reciprocal may put the filter just below the maximum sigma.
    let effective = |dim: usize| {
        if sigma <= 4. {
            return sigma;
        }
        let s = sigma as f32;
        let extent = dim as f32 + 2. * (s * 3.).ceil();
        let wanted = 4. / s;
        let scaled = extent * wanted;
        let factor = extent / scaled;
        f64::from((s * (1. / factor)).min(4.))
    };
    let (sx, sy) = (effective(w), effective(h));
    let kernel = Kernel::gaussian(sx);
    let vertical = (sy != sx).then(|| Kernel::gaussian(sy));
    let vertical = vertical.as_ref().unwrap_or(&kernel);

    // The horizontal pass reads the original padded bounds, rounded
    // outwards after reduction. The vertical one reads the intermediate
    // surface bounded by the reduced radius. Both already have the ring.
    let x_edge = if pad > 0 {
        let half = (w as f64 * 0.5 + (sigma * 3.).ceil()) * ratio;
        (half - 1e-6).ceil() as usize - mw / 2
    } else {
        input_edge(&kernel)
    };
    let y_edge = kernel.weights.len() - pad;
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    {
        pairs::surface(&mut mask, width, height, &kernel, vertical, x_edge, y_edge);
    }
    #[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
    {
        let mut tmp = vec![0; mask.len()];
        kernel.along(&mask, &mut tmp, width, height, x_edge);
        transpose(&tmp, &mut mask, width, height);
        vertical.along(&mask, &mut tmp, height, width, y_edge);
        transpose(&tmp, &mut mask, height, width);
    }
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
                let out = sample_rows(w, h, nw, nh, 0.5, |i, row| {
                    row.copy_from_slice(&data[i * w..(i + 1) * w])
                });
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
        // A 31x31 black square in Electron with a one-pixel contour.
        assert_eq!(
            black[..4].iter().map(|p| p[3]).collect::<Vec<_>>(),
            [125, 168, 178, 179]
        );
        assert_eq!(black[15][3], 179);
        assert_eq!(black[31 * 15 + 15][3], 255);
    }

    #[test]
    fn texture_weights_are_in_range_and_cover_the_whole_line() {
        for k in 667..=4000 {
            let kernel = Kernel::gaussian(k as f64 / 1000.);
            let radius = kernel.weights.len() - 1;
            let taps = &kernel.pairs;
            for x in [
                0, 16, 513, 1024, 1223, 1800, 2080, 4096, 5000, 8192, 22000, 32768, 41000, 59999,
            ] {
                let axis = TextureAxis::new(x + 1, radius + 1);
                assert_eq!(taps.last().unwrap().near + 1, radius);
                for t in taps {
                    let [l, r] = axis.sample(x, *t);
                    assert!(l != 0 && r != 0);
                }
                let sum = kernel.centre + taps.iter().map(|t| t.weight * 32.).sum::<f32>();
                assert!((sum - 1.).abs() < 1e-6);
            }
        }
    }
    #[test]
    fn narrow_pass_adds_symmetric_samples_before_rounding() {
        // With two separate rounded products the centre becomes 189.
        // The vector kernel and the accelerated editor both return 190.
        let mut pixels = [
            208, 150, 204, 138, 112, 50, 111, 141, 89, 167, 177, 205, 211, 168, 243, 131, 91, 204,
            89, 204, 81, 231, 197, 200, 153,
        ]
        .map(|alpha| [0, 0, 0, alpha]);
        process(&mut pixels, 5, 5, 0.55);
        assert_eq!(
            pixels.map(|p| p[3]),
            [
                131, 134, 153, 118, 91, 83, 128, 148, 123, 137, 135, 176, 190, 165, 184, 112, 137,
                181, 139, 162, 80, 164, 170, 156, 122,
            ]
        );
    }

    #[test]
    fn coverage_either_side_of_half_agrees_with_the_accelerated_editor() {
        for (sigma, row, expected) in [
            (1., &[62, 49, 137, 117, 165, 86, 42][..], 127),
            (
                1.5,
                &[53, 123, 193, 239, 93, 87, 224, 4, 49, 33, 224][..],
                128,
            ),
            (
                4.,
                &[
                    191, 217, 94, 114, 5, 0, 171, 27, 43, 131, 95, 82, 214, 166, 154, 205, 215, 15,
                    117, 100, 180, 38, 24, 241, 249,
                ][..],
                128,
            ),
        ] {
            let w = row.len();
            let mut pixels: Vec<_> = row
                .iter()
                .copied()
                .cycle()
                .take(w * w)
                .map(|a| [0, 0, 0, a])
                .collect();
            process(&mut pixels, w, w, sigma);
            assert_eq!(pixels[w * w / 2][3], expected);
        }
    }
    #[test]
    fn texture_padding_can_move_a_tap_across_a_half_step() {
        let inner = Kernel::gaussian(0.75).pairs[0];
        let base = TextureAxis::new(1016, 4);
        let wider = TextureAxis::new(1017, 4);
        let square = TextureAxis::new(1530, 4);
        assert_eq!((base.size, wider.size, square.size), (1024., 1536., 2048.));
        assert_eq!(base.sample(512, inner), square.sample(512, inner));
        let [l, r] = base.sample(512, inner);
        assert_eq!(wider.sample(512, inner), [l - 1, r]);
        assert_eq!(wider.sample(513, inner), [l, r]);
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
