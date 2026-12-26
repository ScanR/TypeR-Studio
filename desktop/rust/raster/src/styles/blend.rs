//! Device-independent 8-bit premultiplied compositing. Some system canvases
//! truncate the product and uncovered areas separately. That error grows
//! through a stack of multiply effects, particularly on translucent pages.
use super::{Pixel, byte, with};

#[inline]
fn div255(v: u32) -> u32 {
    (v + 127) / 255
}
pub(crate) fn premultiply(mut px: Pixel) -> Pixel {
    let alpha = u32::from(px[3]);
    if alpha == 255 {
        return px;
    }
    for x in &mut px[..3] {
        *x = div255(u32::from(*x) * alpha) as u8;
    }
    px
}
pub(crate) fn straight(mut px: Pixel) -> Pixel {
    match px[3] {
        0 => return [0; 4],
        255 => return px,
        _ => {}
    }
    // Normalise before dividing, as with the original 8-bit canvas
    // readback. The order matters at exact half-tone thresholds.
    let inv = 1.0 / (f32::from(px[3]) / 255.);
    for x in &mut px[..3] {
        *x = ((f64::from(f32::from(*x) / 255. * inv) * 255.) + 0.5) as u8;
    }
    px
}
fn lay(lower: Pixel, upper: Pixel, mode: u32) -> Pixel {
    let b = u32::from(upper[3]);
    if b == 0 {
        return lower;
    }
    let a = u32::from(lower[3]);
    if a == 0 || mode == 0 && b == 255 {
        return upper;
    }
    let mut out = [0; 4];
    out[3] = (a + b - div255(a * b)) as u8;
    for i in 0..3 {
        let (p, q) = (u32::from(lower[i]), u32::from(upper[i]));
        let uncovered = p * (255 - b) + q * (255 - a);
        let num = match mode {
            0 => p * (255 - b) + q * 255,
            1 => uncovered + p * q,
            2 => 255 * (p + q) - p * q,
            3 => uncovered + (p * b).min(q * a),
            4 => uncovered + (p * b).max(q * a),
            5 => 255 * (p + q) - 2 * p * q,
            6 => uncovered + (p * b).abs_diff(q * a),
            7 | 8 => {
                let light = if mode == 7 { 2 * p > a } else { 2 * q > b };
                uncovered
                    + if light {
                        a * b - 2 * (a - p) * (b - q)
                    } else {
                        2 * p * q
                    }
            }
            _ => return lower,
        };
        out[i] = div255(num) as u8;
    }
    out
}

#[unsafe(no_mangle)]
pub extern "C" fn fx_start_stack(fill: f64) {
    with(|s| {
        // Once the last mask has been rendered its two planes are free
        // to make room for the stack. Only the source and output remain.
        s.shape = Vec::new();
        s.map = Vec::new();
        let opacity = byte(fill * 255.);
        s.stack = s
            .source
            .iter()
            .map(|&px| {
                if px[3] == 0 {
                    [0; 4]
                } else {
                    premultiply([px[0], px[1], px[2], opacity])
                }
            })
            .collect();
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn fx_add(mode: u32) {
    with(|s| {
        for (dst, &src) in s.stack.iter_mut().zip(&s.output) {
            if src[3] != 0 {
                *dst = lay(*dst, premultiply(src), mode);
            }
        }
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn fx_stack() -> *mut u8 {
    with(|s| {
        for p in &mut s.stack {
            *p = straight(*p);
        }
        s.stack.as_mut_ptr().cast()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn composite_rgba(mode: u32) {
    crate::pixels::with(|s| {
        for (dst, &src) in s.dst.iter_mut().zip(&s.src) {
            if src[3] != 0 {
                *dst = straight(lay(premultiply(*dst), premultiply(src), mode));
            }
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exact_readback_of_all_possible_premultiplied_bytes() {
        for alpha in 0..=255 {
            for c in 0..=alpha {
                let p = [c, alpha - c, c, alpha];
                assert_eq!(premultiply(straight(p)), p);
            }
        }
    }
    #[test]
    fn transparency_and_bounds() {
        let mut seed = 0x40b427u32;
        let mut pixel = || {
            seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
            premultiply(seed.to_le_bytes())
        };
        for _ in 0..100_000 {
            let a = pixel();
            let b = pixel();
            for mode in 0..9 {
                assert_eq!(lay(a, [0; 4], mode), a);
                assert_eq!(lay([0; 4], a, mode), a);
                let out = lay(a, b, mode);
                assert!(out[..3].iter().all(|v| *v <= out[3]));
            }
        }
    }
}
