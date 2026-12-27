//! 8-bit layer compositing in premultiplied device colour. In particular,
//! never divide by a transparent backdrop or a vanished foreground. Do
//! not round opacity before a nonseparable or nonlinear blend.
use super::{
    Pixel,
    blend::{premultiply, straight},
};

#[inline]
fn over(p: u32, q: u32, b: u32, k: u32) -> u8 {
    ((p * (65025 - b * k) + q * k * 255 + 32512) / 65025) as u8
}
#[inline]
fn round(v: u32) -> u32 {
    (v + 127) / 255
}
#[inline]
fn colour(p: u32, q: u32, a: u32, b: u32, mode: u32) -> u32 {
    match mode {
        1 => p * q,
        2 => p * b + q * a - p * q,
        3 => (p * b).min(q * a),
        4 => (p * b).max(q * a),
        5 => p * b + q * a - 2 * p * q,
        6 => (p * b).abs_diff(q * a),
        7 | 8 => {
            let light = if mode == 7 { 2 * p > a } else { 2 * q > b };
            if light {
                a * b - 2 * (a - p) * (b - q)
            } else {
                2 * p * q
            }
        }
        _ => 0,
    }
}
#[inline]
fn nonlinear(p: f64, q: f64, a: f64, b: f64, mode: u32) -> f64 {
    match mode {
        10 => {
            let d = p / a;
            let ramp = if q * 2. <= b {
                d * (1. - d)
            } else if d <= 0.25 {
                ((16. * d - 12.) * d + 3.) * d
            } else {
                d.sqrt() - d
            };
            p * b + (2. * q - b) * a * ramp
        }
        11 if p == a => a * b,
        11 if q == 0. => 0.,
        11 => b * (a - (a - p) * b / q).max(0.),
        12 if p == 0. => 0.,
        12 if q == b => a * b,
        12 => b * a.min(p * b / (b - q)),
        _ => 0.,
    }
}
// Nonseparable modes use the chosen luminance plus a common scale
// times three centred channels. Clip the common scale once so that
// all channels fit. Working in hundredths of premultiplied units avoids
// unstable half-tone choices propagating into subsequent burn layers.
type Rgb = [i32; 3];
fn lo(c: Rgb) -> i32 {
    c[0].min(c[1]).min(c[2])
}
fn hi(c: Rgb) -> i32 {
    c[0].max(c[1]).max(c[2])
}
fn luma(c: Rgb) -> i32 {
    30 * c[0] + 59 * c[1] + 11 * c[2]
}
struct Components {
    y: i32,
    delta: Rgb,
    num: i32,
    den: i32,
}
impl Components {
    fn new(dst: Pixel, src: Pixel, mode: u32) -> Self {
        let d = std::array::from_fn(|i| i32::from(dst[i]));
        let s = std::array::from_fn(|i| i32::from(src[i]));
        let a = i32::from(dst[3]);
        let b = i32::from(src[3]);
        let c = if mode == 13 || mode == 15 { s } else { d };
        let center = luma(c);
        let y = if mode == 16 { luma(s) * a } else { luma(d) * b };
        let delta = c.map(|p| 100 * p - center);
        let ds = hi(s) - lo(s);
        let dd = hi(d) - lo(d);
        let (mut num, mut den) = match mode {
            13 => (b * dd, ds),
            14 => (a * ds, dd),
            15 => (a, 1),
            _ => (b, 1),
        };
        let room = 100 * a * b - y;
        if den == 0 {
            num = 0;
            den = 1;
        } else if -lo(delta) * num > y * den {
            num = y;
            den = -lo(delta);
        } else if hi(delta) * num > room * den {
            num = room;
            den = hi(delta);
        }
        Self { y, delta, num, den }
    }
    fn channel(&self, i: usize, base: u32, k: u32) -> u8 {
        let den = i64::from(self.den);
        let value = (100 * i64::from(base) + i64::from(k) * i64::from(self.y) + 3_251_250) * den
            + i64::from(self.delta[i]) * i64::from(k) * i64::from(self.num);
        (value / (6_502_500 * den)) as u8
    }
}
// The original CPU-only path for nonopaque normal layers interpolates
// the two premultiplied pixels at 8.8 fixed point. Preserve that special
// rounding when both sides are software canvases.
fn cpu_normal(dst: Pixel, src: Pixel, k: u32) -> Pixel {
    let scale = k + 1;
    let behind = 256 - u32::from(src[3]) * scale / 255;
    std::array::from_fn(|i| ((u32::from(src[i]) * scale + u32::from(dst[i]) * behind) >> 8) as u8)
}
#[inline]
fn merge(dst: Pixel, mut src: Pixel, mode: u32, mut k: u32, software: bool) -> Pixel {
    if k == 0 || src[3] == 0 {
        return dst;
    }
    if software && k < 255 && mode == 0 {
        return cpu_normal(dst, src, k);
    }
    if software && k < 255 && !(10..=16).contains(&mode) {
        src = src.map(|v| round(u32::from(v) * k) as u8);
        k = 255;
    }
    let a = u32::from(dst[3]);
    let b = u32::from(src[3]);
    if mode == 9 {
        return std::array::from_fn(|i| dst[i].saturating_add(round(u32::from(src[i]) * k) as u8));
    }
    if a == 0 {
        return if mode == 17 {
            dst
        } else {
            src.map(|v| round(u32::from(v) * k) as u8)
        };
    }
    let mut out = [0; 4];
    out[3] = if mode == 17 { dst[3] } else { over(a, b, b, k) };
    if (13..=16).contains(&mode) {
        let color = Components::new(dst, src, mode);
        for i in 0..3 {
            let base = u32::from(dst[i]) * (65025 - k * b) + u32::from(src[i]) * k * (255 - a);
            out[i] = color.channel(i, base, k).min(out[3]);
        }
        return out;
    }
    for i in 0..3 {
        let p = u32::from(dst[i]);
        let q = u32::from(src[i]);
        let base = p * (65025 - k * b) + q * k * (255 - a);
        out[i] = match mode {
            0 => over(p, q, b, k),
            17 => ((p * (65025 - b * k) + q * k * a + 32512) / 65025) as u8,
            5 if software => (p + q - 2 * round(p * q)) as u8,
            6 if software => (p + q - 2 * round((p * b).min(q * a))) as u8,
            10..=12 => {
                let part = nonlinear(p as f64, q as f64, a as f64, b as f64, mode);
                ((f64::from(base) + part * f64::from(k)) / 65025. + 0.5) as u8
            }
            _ => ((base + colour(p, q, a, b, mode) * k + 32512) / 65025) as u8,
        }
        .min(out[3]);
    }
    out
}
pub(super) fn mix(dst: &mut [Pixel], src: &[Pixel], mode: u32, opacity: u32, sw: bool) {
    if mode > 17 || opacity == 0 || opacity > 255 {
        return;
    }
    for (p, &q) in dst.iter_mut().zip(src) {
        if q[3] != 0 {
            *p = straight(merge(premultiply(*p), premultiply(q), mode, opacity, sw));
        }
    }
}
// Blend only the painted portion of a layer. Several source rectangles
// share one destination readback. Their order and per-layer rounding must
// stay identical to compositing the whole page one layer at a time.
#[unsafe(no_mangle)]
pub extern "C" fn composite_patch(
    stride: usize,
    start: usize,
    width: usize,
    mode: u32,
    opacity: u32,
    sw: u32,
) -> bool {
    crate::pixels::with(|p| {
        if width == 0
            || stride < width
            || start % stride > stride - width
            || mode > 17
            || opacity > 255
            || p.src.is_empty()
            || !p.src.len().is_multiple_of(width)
        {
            return false;
        }
        let Some(dst) = p.dst.get_mut(start..) else {
            return false;
        };
        let height = p.src.len() / width;
        if dst.len() < width || height - 1 > (dst.len() - width) / stride {
            return false;
        }
        for (row, top) in dst.chunks_mut(stride).zip(p.src.chunks_exact(width)) {
            mix(&mut row[..width], top, mode, opacity, sw != 0);
        }
        true
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn patches_obey_the_last_scanline_and_reject_wrapping() {
        let start = 2 * 9 + 5;
        let source = [51, 100, 129, 255];
        crate::pixels::with(|p| {
            p.src = vec![source; 4 * 3];
            p.dst = vec![[0; 4]; 9 * 5];
        });
        for (stride, offset, width) in [
            (0, 0, 0),
            (1, 0, 2),
            (9, start + 1, 4),
            (9, usize::MAX, 4),
            (usize::MAX, 9, 4),
            (9, 27, 4),
            (9, 20, 5),
        ] {
            assert!(!composite_patch(stride, offset, width, 0, 255, 0));
        }
        assert!(composite_patch(9, start, 4, 0, 255, 0));
        crate::pixels::with(|p| {
            for (i, pixel) in p.dst.iter().enumerate() {
                assert_eq!(
                    *pixel,
                    if i / 9 >= 2 && i % 9 >= 5 {
                        source
                    } else {
                        [0; 4]
                    }
                );
            }
        });
    }
    #[test]
    fn bounded_and_transparent() {
        let mut seed = 0x932454u32;
        let mut sample = || {
            seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
            premultiply(seed.to_le_bytes())
        };
        for _ in 0..20000 {
            let d = sample();
            let s = sample();
            for mode in 0..18 {
                let k = u32::from(d[0]);
                assert_eq!(merge(d, s, mode, 0, true), d);
                assert_eq!(merge(d, [0; 4], mode, k, false), d);
                for sw in [true, false] {
                    let out = merge(d, s, mode, k, sw);
                    assert!(out[..3].iter().all(|&v| v <= out[3]), "{d:?} {s:?} {out:?}");
                    if mode == 17 {
                        assert_eq!(out[3], d[3]);
                    }
                    if mode < 9 && !sw {
                        assert_eq!(
                            merge(d, s, mode, 255, false),
                            super::super::blend::lay(d, s, mode)
                        );
                    }
                }
            }
        }
    }
    #[test]
    fn burn_and_dodge_do_not_erase_a_partial_backdrop() {
        let s = [0, 5, 170, 170];
        let d = [99, 0, 45, 99];
        assert_eq!(merge(d, s, 11, 255, false)[0], 99);
        assert!(merge(d, s, 12, 255, false)[1] < 5);
        // Saturated foreground plus the 85/255 uncovered backdrop.
        assert_eq!(merge(d, s, 12, 255, false)[2], 170 + 45 / 3);
    }
}
