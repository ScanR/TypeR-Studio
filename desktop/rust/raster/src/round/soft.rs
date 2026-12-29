//! Soft round brush. Filter a cached, padded opacity stamp at fractional
//! positions. Stamp spacing and the distance remaining at the end of one
//! segment are independent of frame rate, tile origin and preview timing.
use crate::pixels::{self, Pixel};
use std::cell::RefCell;

#[cfg(target_arch = "wasm32")]
#[link(wasm_import_module = "math")]
unsafe extern "C" {
    safe fn hypot(x: f64, y: f64) -> f64;
}
#[cfg(not(target_arch = "wasm32"))]
fn hypot(x: f64, y: f64) -> f64 {
    x.hypot(y)
}

const STOPS: [u8; 9] = [255, 245, 218, 176, 128, 79, 37, 10, 0];
const ONE: u32 = 1024;

#[derive(Default)]
struct Tip {
    size: f64,
    hardness: f64,
    side: usize,
    alpha: Vec<u8>,
    edge: Vec<usize>,
    rest: f64,
}
thread_local! {
    static TIP:RefCell<Tip>=RefCell::default();
}

// Four centres, each with its own destination opacity and the same
// four fixed-point bilinear weights. Integer rounding stays identical
// to the scalar tail even when successive dabs overlap.
#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
#[inline(always)]
fn paint_four(inputs: (&[u8], &[u8]), out: &mut [Pixel], coefs: [u32; 4], rgb: Pixel) -> usize {
    use core::arch::wasm32::*;
    let (a, b) = inputs;
    let weights = coefs.map(|n| u32x4_splat(n));
    let load = |s: &[u8]| {
        let v = u32::from_le_bytes(s[..4].try_into().unwrap());
        u32x4_extend_low_u16x8(u16x8_extend_low_u8x16(u32x4(v, 0, 0, 0)))
    };
    let (a, b) = (&a[..out.len() + 1], &b[..out.len() + 1]);
    let colour = u32x4_splat(u32::from_le_bytes([rgb[0], rgb[1], rgb[2], 0]));
    let full = u32x4_splat(255);
    let mut i = 0;
    for pixels in out.as_chunks_mut::<4>().0 {
        let old = {
            let [a, b, c, d] = (*pixels).map(u32::from_le_bytes);
            u32x4(a, b, c, d)
        };
        let old_alpha = u32x4_shr(old, 24);
        if i32x4_all_true(i32x4_eq(old_alpha, full)) {
            i += 4;
            continue;
        }
        let extra = i32x4_add(
            i32x4_mul(load(&a[i + 1..]), weights[0]),
            i32x4_mul(load(&a[i..]), weights[1]),
        );
        let lower = i32x4_add(
            i32x4_mul(load(&b[i + 1..]), weights[2]),
            i32x4_mul(load(&b[i..]), weights[3]),
        );
        let alpha = u32x4_shr(
            i32x4_add(i32x4_add(extra, lower), u32x4_splat(ONE * ONE / 2)),
            (ONE * ONE).trailing_zeros(),
        );
        // For values in 0..=65025, (v+127)/255 can be evaluated
        // exactly with two shifts after adding 128.
        let delta = i32x4_add(
            i32x4_mul(old_alpha, i32x4_sub(full, alpha)),
            u32x4_splat(128),
        );
        let next = i32x4_add(alpha, u32x4_shr(i32x4_add(delta, u32x4_shr(delta, 8)), 8));
        let packed = v128_or(colour, i32x4_shl(next, 24));
        // Leave the previous RGB untouched at both saturation limits.
        let output = v128_bitselect(
            old,
            packed,
            v128_or(i32x4_eq(alpha, u32x4_splat(0)), i32x4_eq(old_alpha, full)),
        );
        *pixels = [
            u32x4_extract_lane::<0>(output),
            u32x4_extract_lane::<1>(output),
            u32x4_extract_lane::<2>(output),
            u32x4_extract_lane::<3>(output),
        ]
        .map(u32::to_le_bytes);
        i += 4;
    }
    i
}

#[inline]
fn over(p: &mut Pixel, rgb: Pixel, sample: u32) {
    let alpha = (sample + ONE * ONE / 2) / (ONE * ONE);
    if alpha != 0 && p[3] != 255 {
        *p = [
            rgb[0],
            rgb[1],
            rgb[2],
            (alpha + (u32::from(p[3]) * (255 - alpha) + 127) / 255) as u8,
        ];
    }
}

/// Both source rows include the pixel just to the left for interpolation.
#[inline]
fn paint_row(output: &mut [Pixel], row: &[u8], above: &[u8], weights: [u32; 4], rgb: Pixel) {
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    let start = paint_four((row, above), output, weights, rgb);
    #[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
    let start = 0;
    let [a, b, c, d] = weights;
    for (i, p) in output.iter_mut().enumerate().skip(start) {
        if p[3] == 255 {
            continue;
        }
        let sample = a * u32::from(row[i + 1])
            + b * u32::from(row[i])
            + c * u32::from(above[i + 1])
            + d * u32::from(above[i]);
        over(p, rgb, sample);
    }
}

impl Tip {
    fn new(size: f64, hardness: f64) -> Self {
        let side = size.ceil() as usize + 2;
        let edge = side as f64 / 2.;
        let radius = size / 2.;
        let full = radius * (hardness / 100.);
        let scale = 8. / (radius - full);
        // One transparent pixel outside each edge suffices for bilinear
        // samples and avoids clamping to a non-transparent border.
        let mut alpha = vec![0; side * side];
        for y in 1..side.div_ceil(2) {
            let b = y as f64 + 0.5 - edge;
            for x in 1..side.div_ceil(2) {
                let a = x as f64 + 0.5 - edge;
                let d = (a * a + b * b).sqrt();
                if d >= radius {
                    continue;
                }
                let f = ((d - full) * scale).max(0.);
                let i = (f as usize).min(7);
                let value = f64::from(STOPS[i])
                    + (f - i as f64) * (f64::from(STOPS[i + 1]) - f64::from(STOPS[i]));
                for j in [y, side - 1 - y] {
                    for k in [x, side - 1 - x] {
                        alpha[j * side + k] = (value + 0.5) as u8;
                    }
                }
            }
        }
        let edge = alpha
            .chunks_exact(side)
            .map(|row| row.iter().position(|v| *v != 0).unwrap_or(side))
            .collect();
        Self {
            edge,
            size,
            hardness,
            side,
            alpha,
            rest: 0.,
        }
    }
    fn paint(&self, out: &mut [Pixel], w: usize, x: f64, y: f64, rgb: Pixel) {
        let half = self.side as f64 / 2.;
        let (u, v) = (x - half, y - half);
        let (ix, iy) = (u.floor(), v.floor());
        let h = out.len() / w;
        let end = self.side as f64;
        if ix >= w as f64 || iy >= h as f64 || ix + end <= 0. || iy + end <= 0. {
            return;
        }
        let (ox, oy) = (ix as isize, iy as isize);
        let x0 = ox.max(0) as usize;
        let x1 = ((ox + self.side as isize) as usize).min(w);
        let y0 = oy.max(0) as usize;
        let y1 = ((oy + self.side as isize) as usize).min(h);
        let ax = ((u - ix) * f64::from(ONE) + 0.5) as u32;
        let ay = ((v - iy) * f64::from(ONE) + 0.5) as u32;
        let a = (ONE - ax) * (ONE - ay);
        let b = ax * (ONE - ay);
        let c = (ONE - ax) * ay;
        let d = ax * ay;
        // A one-pixel tip is a single opaque sample spread over at most
        // four neighbouring pixels. No row or stamp lookups are needed.
        if self.side == 3 {
            for (j, weights) in [[a, b], [c, d]].into_iter().enumerate() {
                let yy = (oy + 1 + j as isize) as usize;
                if yy >= h {
                    continue;
                }
                for (i, coefficient) in weights.into_iter().enumerate() {
                    let xx = (ox + 1 + i as isize) as usize;
                    if xx < w {
                        over(&mut out[yy * w + xx], rgb, coefficient * 255);
                    }
                }
            }
            return;
        }
        let advance = (x0 as isize - ox) as usize;
        let upper = x1 - x0 + advance;
        for row in y0..y1 {
            let sy = (row as isize - oy) as usize;
            if sy == 0 {
                continue;
            }
            // The input is symmetric and padded on all four sides. Touch
            // only the union of the two rows that contribute to this one.
            let a0 = self.edge[sy];
            let a1 = self.edge[sy - 1];
            let first = a0.min(a1);
            let start = advance.max(first);
            let end = upper.min(self.side + 1 - first);
            if start >= end {
                continue;
            }
            let offset = sy * self.side;
            let source = &self.alpha[offset..offset + end];
            let above = &self.alpha[offset - self.side..offset - self.side + end];
            let pixels = &mut out[row * w + x0 + start - advance..row * w + x0 + end - advance];
            let weights = [a, b, c, d];
            paint_row(
                pixels,
                &source[start - 1..],
                &above[start - 1..],
                weights,
                rgb,
            );
        }
    }
}

fn segment(
    [x, y]: [f64; 2],
    b: [f64; 2],
    step: f64,
    rest: f64,
    mut stamp: impl FnMut(f64, f64),
) -> f64 {
    let dx = b[0] - x;
    let dy = b[1] - y;
    let length = hypot(dx, dy);
    if length == 0. {
        return rest;
    }
    if !length.is_finite() || length > 1e6 * step {
        return 0.;
    }
    let mut at = step - rest;
    if at > length {
        return rest + length;
    }
    while at <= length {
        stamp(x + dx * at / length, y + dy * at / length);
        at += step;
    }
    length - (at - step)
}

#[unsafe(no_mangle)]
pub extern "C" fn round_spacing() -> f64 {
    TIP.with_borrow(|tip| tip.rest)
}

#[unsafe(no_mangle)]
pub extern "C" fn round_soft(
    w: usize,
    h: usize,
    left: f64,
    top: f64,
    size: f64,
    hardness: f64,
    rgb: u32,
    first: bool,
    clipped: bool,
    resume: f64,
) -> *const u8 {
    if w == 0
        || h == 0
        || w > 512
        || h > 512
        || !(1.0..=4096.0).contains(&size)
        || !(0.0..100.0).contains(&hardness)
    {
        return std::ptr::null();
    }
    pixels::with(|p| {
        TIP.with_borrow_mut(|tip| {
            if p.grid.is_empty() || (clipped && p.mask.len() < w * h) {
                return std::ptr::null();
            }
            if tip.size != size || tip.hardness != hardness {
                *tip = Tip::new(size, hardness);
            }
            if p.dst.len() < w * h {
                p.dst.resize(w * h, [0; 4]);
            }
            let out = &mut p.dst[..w * h];
            if first {
                out.fill([0; 4]);
            }
            let mut surface = super::Surface::new(
                w,
                size * 0.5 + 1.5,
                out,
                &mut p.src,
                clipped.then_some(&p.mask),
            );
            let color = [(rgb >> 16) as u8, (rgb >> 8) as u8, rgb as u8, 255];
            let spacing = (size / 10.).max(1.);
            if first {
                tip.rest = 0.;
                let [x, y] = p.grid[0];
                let a = (x - left, y - top);
                tip.paint(surface.ink(), w, a.0, a.1, color);
                surface.clip(a, a);
            } else if resume.abs() <= 2. * spacing {
                // Step arithmetic can leave a tiny negative remainder.
                // Each tile starts at the same distance. A continuation
                // within a single tile passes NaN to keep advancing.
                tip.rest = resume;
            }
            for pair in p.grid.windows(2) {
                let mut hit = false;
                tip.rest = segment(pair[0], pair[1], spacing, tip.rest, |x, y| {
                    tip.paint(surface.ink(), w, x - left, y - top, color);
                    hit = true;
                });
                if hit {
                    surface.clip(
                        (pair[0][0] - left, pair[0][1] - top),
                        (pair[1][0] - left, pair[1][1] - top),
                    );
                }
            }
            p.dst.as_ptr().cast()
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn soft_stamp_rows_match_the_full_square_even_with_clipping() {
        let w = 197;
        let h = 219;
        for size in [
            1., 1.001, 2.1, 3., 7.53, 8., 9.2, 15., 16.12, 35., 63., 99., 180., 252., 721.,
        ] {
            for hardness in [0., 43.125, 77., 99.] {
                let tip = Tip::new(size, hardness);
                let mut expected = vec![[0u8; 4]; w * h];
                let mut rendered = expected.clone();
                let ink = [47, 182, 32, 255];
                for (x, y) in [
                    (0.01, -3.428),
                    (-0.2, 0.2),
                    (68.951, 105.5),
                    (97.25, 141.31),
                    (103., 139.722),
                    (192.01, 214.02),
                    (202.7, 30.),
                ] {
                    let u = x - tip.side as f64 / 2.;
                    let v = y - tip.side as f64 / 2.;
                    let ux = (u - u.floor()) * f64::from(ONE);
                    let vy = (v - v.floor()) * f64::from(ONE);
                    let a = ux.round() as u32;
                    let b = vy.round() as u32;
                    let ox = u.floor() as isize;
                    let oy = v.floor() as isize;
                    for k in 1..tip.side {
                        let j = (oy + k as isize) as usize;
                        if j >= h {
                            continue;
                        }
                        for l in 1..tip.side {
                            let i = (ox + l as isize) as usize;
                            if i >= w {
                                continue;
                            }
                            let row = |y| {
                                let p: usize = y * tip.side + l;
                                u32::from(tip.alpha[p]) * (ONE - a)
                                    + u32::from(tip.alpha[p - 1]) * a
                            };
                            let s = row(k) * (ONE - b) + row(k - 1) * b;
                            let p = &mut expected[j * w + i];
                            let alpha = (s + ONE * ONE / 2) / (ONE * ONE);
                            if alpha != 0 {
                                let total = alpha + ((u32::from(p[3]) * (255 - alpha) + 127) / 255);
                                *p = [ink[0], ink[1], ink[2], total as u8];
                            }
                        }
                    }
                    tip.paint(&mut rendered, w, x, y, ink);
                    if let Some(i) = expected.iter().zip(&rendered).position(|(a, b)| a != b) {
                        panic!(
                            "size {size} at {x},{y}, hardness {hardness}, index {i}: expected {:?}, got {:?}",
                            expected[i], rendered[i]
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn spacing_survives_short_and_degenerate_segments() {
        let mut rest = 0.;
        let mut points = vec![];
        for (a, b) in [
            (0., 1.),
            (1., 1.),
            (1., 3.),
            (3., 6.5),
            (6.5, 9.),
            (9., 10.5),
        ] {
            rest = segment([a, 9.], [b, 9.], 2.5, rest, |x, y| points.push([x, y]));
        }
        assert_eq!(points, [[2.5, 9.], [5., 9.], [7.5, 9.], [10., 9.]]);
        assert_eq!(rest, 0.5);
    }
    #[test]
    fn symmetry_padding_and_overlapping_tiles() {
        for n in [1., 2., 3., 5., 8., 12.5, 18., 31., 140., 240.] {
            for hardness in [0., 33., 66., 99.] {
                let tip = Tip::new(n, hardness);
                for i in 0..tip.alpha.len() {
                    assert_eq!(tip.alpha[i], tip.alpha[tip.alpha.len() - 1 - i]);
                    if i % tip.side == 0 || i < tip.side {
                        assert_eq!(tip.alpha[i], 0);
                    }
                }
                let mut all = vec![[0; 4]; 220 * 80];
                let mut crop = vec![[0; 4]; 19 * 31];
                for [x, y] in [[104.1, 43.875], [88.64, 17.366], [112.225, 29.153]] {
                    tip.paint(&mut all, 220, x, y, [11, 22, 44, 255]);
                    tip.paint(&mut crop, 19, x - 94., y - 17., [11, 22, 44, 255]);
                }
                for i in 0..31 {
                    assert_eq!(
                        &crop[i * 19..(i + 1) * 19],
                        &all[(i + 17) * 220 + 94..(i + 17) * 220 + 113]
                    );
                }
            }
        }
    }
}
