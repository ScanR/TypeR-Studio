//! Composite four independent pixels. Keep the same 8-bit
//! coverage as the portable compositor, including software rounding.
use super::Pixel;
use crate::styles::packed::{associated, packed, unpack};
use core::arch::wasm32::{
    i32x4_add as add, i32x4_max as max, i32x4_min as min, i32x4_mul as mul, i32x4_splat as splat,
    i32x4_sub as sub, v128_bitselect as select, *,
};

#[inline]
fn normalize(v: v128) -> v128 {
    let plus = add(v, splat(128));
    u32x4_shr(add(plus, u32x4_shr(plus, 8)), 8)
}

struct Pair {
    back: v128,
    front: v128,
    a: v128,
    b: v128,
}

impl Pair {
    #[inline]
    fn channel<const C: u32>(&self, k: v128, mode: u32, sw: bool, full: bool) -> v128 {
        let Self { back, front, a, b } = *self;
        let byte = u32x4_splat(255);
        let p = v128_and(u32x4_shr(back, C), byte);
        let q = v128_and(u32x4_shr(front, C), byte);
        // Multiply contributes p*q instead of a*q. The alpha lane has p=a,
        // so both formulas reduce to the same source-over alpha.
        let weight = if mode == 0 {
            byte
        } else {
            sub(add(byte, p), a)
        };
        if full {
            let v = mul(p, sub(byte, b));
            return normalize(add(v, mul(q, weight)));
        }
        if sw {
            if mode == 0 {
                let scale = add(k, splat(1));
                let x = mul(b, scale);
                let behind = sub(
                    u32x4_splat(256),
                    u32x4_shr(add(add(x, u32x4_splat(1)), u32x4_shr(x, 8)), 8),
                );
                return u32x4_shr(add(mul(q, scale), mul(p, behind)), 8);
            }
            let scaled = normalize(mul(q, k));
            let opacity = normalize(mul(b, k));
            return normalize(add(mul(p, sub(byte, opacity)), mul(scaled, weight)));
        }
        let base = sub(u32x4_splat(65025), mul(b, k));
        let over = mul(mul(q, k), weight);
        // The biased numerator stays below 2^24. Float conversion is exact
        // and a noninteger quotient is at least 1/65025 from an integer,
        // larger than the maximum rounding error below 256.
        biased(add(mul(p, base), over))
    }
}

pub(super) fn mix(dst: &mut [Pixel], src: &[Pixel], mode: u32, opacity: u32, sw: bool) {
    if (10..=16).contains(&mode) && isolated(src, mode) {
        return super::scalar(dst, src, mode, opacity, sw);
    }
    row(dst, src, mode, opacity, sw);
}

pub(super) fn row(dst: &mut [Pixel], src: &[Pixel], mode: u32, opacity: u32, sw: bool) {
    let main = dst.len().min(src.len()) / 4 * 4;
    let k = u32x4_splat(opacity);
    for (d, f) in dst
        .as_chunks_mut::<4>()
        .0
        .iter_mut()
        .zip(src.as_chunks::<4>().0)
    {
        let image = packed(f);
        if !v128_any_true(u32x4_shr(image, 24)) {
            continue;
        }
        let original = packed(d);
        let opaque = i32x4_all_true(u32x4_ge(original, u32x4_splat(0xff000000)));
        let back = if opaque {
            original
        } else {
            associated(original)
        };
        let a = u32x4_shr(back, 24);
        let front = associated(image);
        let b = u32x4_shr(front, 24);
        let pair = Pair { back, front, a, b };
        let full = opacity == 255;
        let channels = match mode {
            10 => pair.soft(k),
            11 | 12 => pair.burn_dodge(k, mode),
            13..=16 => pair.components(k, mode),
            0 | 1 => {
                let r = pair.channel::<0>(k, mode, sw, full);
                let g = pair.channel::<8>(k, mode, sw, full);
                let blue = pair.channel::<16>(k, mode, sw, full);
                [r, g, blue]
            }
            _ => pair.arithmetic(k, mode, sw, full),
        };
        let alpha = if opaque {
            splat(255)
        } else {
            match mode {
                9 => min(splat(255), add(a, normalize(mul(b, k)))),
                17 => a,
                _ => pair.channel::<24>(k, mode, sw && !(10..=16).contains(&mode), full),
            }
        };
        let [r, g, blue] = if opaque {
            channels
        } else {
            let rgb = if mode >= 2 {
                channels.map(|x| u32x4_min(x, alpha))
            } else {
                channels
            };
            unassociate(rgb, alpha)
        };
        let pix = v128_or(
            v128_or(r, u32x4_shl(g, 8)),
            v128_or(u32x4_shl(blue, 16), u32x4_shl(alpha, 24)),
        );
        *d = unpack(if opaque {
            pix
        } else {
            select(original, pix, i32x4_eq(b, splat(0)))
        });
    }
    super::scalar(&mut dst[main..], &src[main..], mode, opacity, sw);
}

type Rgb = [v128; 3];

#[inline]
fn unassociate(rgb: Rgb, alpha: v128) -> Rgb {
    let fraction = |x| f32x4_div(f32x4_convert_i32x4(x), f32x4_splat(255.));
    let inv = f32x4_div(f32x4_splat(1.), fraction(max(alpha, splat(1))));
    rgb.map(|channel| {
        let v = f32x4_mul(fraction(channel), inv);
        // Match floor(255*v + 1/2) without rounding the product to f32.
        // With m = nearest(256*v), this is m + floor((256*v - m + 1/2) - v).
        // A nonzero byte gives 256*v >= 1, so that remainder is an
        // exact multiple of 2^-23. It lies in [0,1] after adding 1/2.
        // A comparison thus gives the entire correction, zero or -1.
        let scaled = f32x4_mul(v, f32x4_splat(256.));
        let m = f32x4_nearest(scaled);
        let rest = f32x4_add(f32x4_sub(scaled, m), f32x4_splat(0.5));
        add(i32x4_trunc_sat_f32x4(m), f32x4_lt(rest, v))
    })
}

#[inline]
fn rgb(p: v128) -> Rgb {
    [
        v128_and(p, splat(255)),
        v128_and(u32x4_shr(p, 8), splat(255)),
        v128_and(u32x4_shr(p, 16), splat(255)),
    ]
}

#[inline]
fn hi([r, g, b]: Rgb) -> v128 {
    max(r, max(g, b))
}

#[inline]
fn lo([r, g, b]: Rgb) -> v128 {
    min(r, min(g, b))
}

#[inline]
fn luma([r, g, b]: Rgb) -> v128 {
    add(add(mul(r, splat(30)), mul(g, splat(59))), mul(b, splat(11)))
}

#[inline]
fn half<const HIGH: bool>(v: v128) -> v128 {
    f64x2_convert_low_i32x4(if HIGH { i64x2_shuffle::<1, 1>(v, v) } else { v })
}

impl Pair {
    #[inline]
    fn components(&self, k: v128, mode: u32) -> Rgb {
        let Self { back, front, a, b } = *self;
        let d = rgb(back);
        let o = rgb(front);
        let c = if mode == 13 || mode == 15 { o } else { d };
        let center = luma(c);
        let y = if mode == 16 {
            mul(luma(o), a)
        } else {
            mul(luma(d), b)
        };
        let top = sub(mul(hi(c), splat(100)), center);
        let low = sub(center, mul(lo(c), splat(100)));
        let ds = sub(hi(o), lo(o));
        let dd = sub(hi(d), lo(d));
        let (num, den) = match mode {
            13 => (mul(b, dd), ds),
            14 => (mul(a, ds), dd),
            15 => (a, splat(1)),
            _ => (b, splat(1)),
        };
        // Centre each channel only once. Clip to the nearer limit
        // using the same ordered comparisons as Components::new.
        let room = sub(mul(mul(a, b), splat(100)), y);
        let empty = i32x4_eq(den, splat(0));
        let below = i32x4_gt(mul(low, num), mul(y, den));
        let above = i32x4_gt(mul(top, num), mul(room, den));
        let num = select(splat(0), select(y, select(room, num, above), below), empty);
        let den = select(splat(1), select(low, select(top, den, above), below), empty);
        let bk = sub(splat(65025), mul(k, b));
        let fk = mul(k, sub(splat(255), a));
        let bias = add(mul(y, k), splat(3251250));
        let by = mul(k, num);
        core::array::from_fn(|i| {
            let base = add(mul(d[i], bk), mul(o[i], fk));
            let x = add(bias, mul(splat(100), base));
            let offset = sub(mul(c[i], splat(100)), center);
            // The common luminance and scaled deltas fit i32. Their
            // products with the denominator fit in 53 bits. The smallest
            // nonzero gap to a whole result is 1/(6502500*25500), more
            // than two orders of magnitude above a rounding step here.
            fn pair<const HIGH: bool>(x: v128, den: v128, offset: v128, by: v128) -> v128 {
                let d = half::<HIGH>(den);
                let n = f64x2_add(
                    f64x2_mul(half::<HIGH>(x), d),
                    f64x2_mul(half::<HIGH>(offset), half::<HIGH>(by)),
                );
                i32x4_trunc_sat_f64x2_zero(f64x2_div(n, f64x2_mul(f64x2_splat(6502500.), d)))
            }
            i64x2_shuffle::<0, 2>(
                pair::<false>(x, den, offset, by),
                pair::<true>(x, den, offset, by),
            )
        })
    }
}

#[inline]
fn fraction(n: v128, d: v128) -> v128 {
    // Round half up in integer units. For burn and dodge the divisor is
    // 65025..=255*65025 and n <= 255*d. Both the bias and the trial
    // quotient times d fit in u32, even when it guesses 256.
    let x = add(n, u32x4_shr(d, 1));
    // d is exactly representable. Raising x by half of the largest f32
    // spacing in u32 keeps the rounded numerator in [x, x+256]. Division
    // can never round below the correct integer, or skip a whole step.
    let trial = i32x4_trunc_sat_f32x4(f32x4_div(
        f32x4_convert_u32x4(add(x, splat(128))),
        f32x4_convert_i32x4(d),
    ));
    // A true lane is -1. Correct a trial that crossed the next boundary.
    add(trial, u32x4_gt(mul(trial, d), x))
}

impl Pair {
    #[inline]
    fn burn_dodge(&self, k: v128, mode: u32) -> Rgb {
        let Self { back, front, a, b } = *self;
        let dst = rgb(back);
        let src = rgb(front);
        let bk = sub(splat(65025), mul(k, b));
        let fk = mul(k, sub(splat(255), a));
        let covered = mul(b, k);
        core::array::from_fn(|i| {
            let p = dst[i];
            let q = src[i];
            let base = add(mul(p, bk), mul(q, fk));
            let (n, d) = if mode == 11 {
                let solid = i32x4_eq(p, a);
                let n = max(sub(mul(a, q), mul(sub(a, p), b)), splat(0));
                (
                    select(a, n, solid),
                    select(splat(1), max(splat(1), q), solid),
                )
            } else {
                let d = sub(b, q);
                let n = min(mul(p, b), mul(a, d));
                let solid = i32x4_eq(q, b);
                (
                    select(v128_and(a, i32x4_ne(p, splat(0))), n, solid),
                    max(splat(1), d),
                )
            };
            fraction(add(mul(base, d), mul(n, covered)), mul(d, splat(65025)))
        })
    }
}

#[inline]
fn soft_pair<const HIGH: bool>(
    term: v128,
    factor: v128,
    coeff: v128,
    den: v128,
    root: v128,
) -> v128 {
    let v = half::<HIGH>(term);
    let f = half::<HIGH>(factor);
    let x = half::<HIGH>(coeff);
    let d = half::<HIGH>(den);
    // For the dark and low polynomial branches all products are
    // exact integers below 2^53. For the upper curve the denominator
    // is one and term already includes the subtraction before sqrt.
    let flag = if HIGH {
        i64x2_extend_high_i32x4(root)
    } else {
        i64x2_extend_low_i32x4(root)
    };
    let amp = select(f64x2_sqrt(x), x, flag);
    let n = f64x2_add(f64x2_mul(v, d), f64x2_mul(f, amp));
    let out = f64x2_div(n, f64x2_mul(f64x2_splat(65025.), d));
    i32x4_trunc_sat_f64x2_zero(f64x2_add(out, f64x2_splat(0.5)))
}

impl Pair {
    #[inline]
    fn soft(&self, k: v128) -> Rgb {
        let Self { back, front, a, b } = *self;
        let dst = rgb(back);
        let src = rgb(front);
        let fk = mul(k, sub(splat(255), a));
        core::array::from_fn(|i| {
            let p = dst[i];
            let q = src[i];
            let center = add(mul(p, splat(65025)), mul(q, fk));
            let factor = mul(sub(add(q, q), b), k);
            let light = i32x4_gt(factor, splat(0));
            let x4 = i32x4_shl(p, 2);
            let root = v128_and(light, i32x4_gt(x4, a));
            let ramp = mul(p, add(mul(x4, x4), mul(mul(splat(3), a), sub(a, x4))));
            let term = sub(center, v128_and(root, mul(factor, p)));
            let coeff = select(mul(a, p), select(ramp, mul(p, sub(a, p)), light), root);
            let den = max(splat(1), v128_andnot(select(mul(a, a), a, light), root));
            i64x2_shuffle::<0, 2>(
                soft_pair::<false>(term, factor, coeff, den, root),
                soft_pair::<true>(term, factor, coeff, den, root),
            )
        })
    }
}

impl Pair {
    #[inline]
    fn arithmetic(&self, k: v128, mode: u32, sw: bool, full: bool) -> Rgb {
        let Self { back, front, a, b } = *self;
        let dst = rgb(back);
        let src = rgb(front);
        let b = if sw && !full { normalize(mul(b, k)) } else { b };
        let byte = splat(255);
        // Work in units of 1/255 before interpolating layer opacity.
        // Software applies opacity to the source before the blend.
        let kept = sub(byte, b);
        let exposed = sub(byte, a);
        core::array::from_fn(|i| {
            let p = dst[i];
            let q = if sw && !full {
                normalize(mul(src[i], k))
            } else {
                src[i]
            };
            let pq = mul(p, q);
            let low = min(mul(p, b), mul(q, a));
            let effect = match mode {
                2 => add(mul(p, byte), mul(q, sub(byte, p))),
                3 | 4 => {
                    let t = if mode == 3 {
                        low
                    } else {
                        max(mul(p, b), mul(q, a))
                    };
                    add(add(mul(p, kept), mul(q, exposed)), t)
                }
                5 | 6 => {
                    let x = if mode == 5 { pq } else { low };
                    if sw {
                        return sub(add(p, q), i32x4_shl(normalize(x), 1));
                    }
                    sub(mul(add(p, q), byte), i32x4_shl(x, 1))
                }
                7 | 8 => {
                    let light = if mode == 7 {
                        i32x4_gt(add(p, p), a)
                    } else {
                        i32x4_gt(add(q, q), b)
                    };
                    let lifted = sub(mul(a, b), i32x4_shl(mul(sub(a, p), sub(b, q)), 1));
                    let t = select(lifted, add(pq, pq), light);
                    add(add(mul(p, kept), mul(q, exposed)), t)
                }
                9 => {
                    return min(
                        byte,
                        add(p, if sw || full { q } else { normalize(mul(q, k)) }),
                    );
                }
                _ => add(mul(p, kept), mul(q, a)),
            };
            if sw || full {
                return normalize(effect);
            }
            let value = add(mul(effect, k), mul(mul(p, byte), sub(byte, k)));
            biased(value)
        })
    }
}

#[inline]
fn biased(v: v128) -> v128 {
    i32x4_trunc_sat_f32x4(f32x4_div(
        f32x4_convert_i32x4(add(v, splat(32512))),
        f32x4_splat(65025.),
    ))
}

// Dense colour transforms have a fixed cost per four pixels. If a
// foreground consists of isolated dots, skip transparent pixels in the
// scalar loop instead. The probe only selects between exact kernels.
pub(super) fn isolated(top: &[Pixel], mode: u32) -> bool {
    let groups = top.as_chunks::<4>().0;
    let limit = if matches!(mode, 11 | 12) { 2 } else { 1 };
    let mut sparse = 0;
    for group in groups.iter().step_by((groups.len() / 32) | 1) {
        let alpha = u32x4_shr(packed(group), 24);
        if !v128_any_true(alpha) {
            continue;
        }
        if i32x4_bitmask(u32x4_gt(alpha, splat(0))).count_ones() > limit {
            return false;
        }
        sparse += 1;
        if sparse >= 5 {
            return true;
        }
    }
    false
}
