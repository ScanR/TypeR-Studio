//! Normal and Multiply on four independent pixels. Keep exact 8-bit
//! coverage after each layer, including the separate software rounding.
use super::Pixel;
use crate::styles::packed::{associated, bytes, packed, restore, unpack};
use core::arch::wasm32::*;

#[inline]
fn normalize(v: v128) -> v128 {
    let plus = i32x4_add(v, i32x4_splat(128));
    u32x4_shr(i32x4_add(plus, u32x4_shr(plus, 8)), 8)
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
            i32x4_sub(i32x4_add(byte, p), a)
        };
        if full {
            let v = i32x4_mul(p, i32x4_sub(byte, b));
            return normalize(i32x4_add(v, i32x4_mul(q, weight)));
        }
        if sw {
            if mode == 0 {
                let scale = i32x4_add(k, i32x4_splat(1));
                let x = i32x4_mul(b, scale);
                let behind = i32x4_sub(
                    u32x4_splat(256),
                    u32x4_shr(i32x4_add(i32x4_add(x, u32x4_splat(1)), u32x4_shr(x, 8)), 8),
                );
                return u32x4_shr(i32x4_add(i32x4_mul(q, scale), i32x4_mul(p, behind)), 8);
            }
            let scaled = normalize(i32x4_mul(q, k));
            let opacity = normalize(i32x4_mul(b, k));
            return normalize(i32x4_add(
                i32x4_mul(p, i32x4_sub(byte, opacity)),
                i32x4_mul(scaled, weight),
            ));
        }
        let base = i32x4_sub(u32x4_splat(65025), i32x4_mul(b, k));
        let over = i32x4_mul(i32x4_mul(q, k), weight);
        // The biased numerator stays below 2^24. Float conversion is exact
        // and a noninteger quotient is at least 1/65025 from an integer,
        // larger than the maximum rounding error below 256.
        let value = i32x4_add(i32x4_add(i32x4_mul(p, base), over), u32x4_splat(32512));
        i32x4_trunc_sat_f32x4(f32x4_div(f32x4_convert_i32x4(value), f32x4_splat(65025.)))
    }
}
pub(super) fn mix(dst: &mut [Pixel], src: &[Pixel], mode: u32, opacity: u32, sw: bool) {
    let main = dst.len().min(src.len()) / 4 * 4;
    let k = u32x4_splat(opacity);
    let table = bytes();
    for (d, f) in dst
        .as_chunks_mut::<4>()
        .0
        .iter_mut()
        .zip(src.as_chunks::<4>().0)
    {
        let back = packed(d);
        let opaque = i32x4_all_true(u32x4_ge(back, u32x4_splat(0xff000000)));
        let back = if opaque { back } else { associated(back) };
        let a = u32x4_shr(back, 24);
        let front = associated(packed(f));
        let b = u32x4_shr(front, 24);
        let pair = Pair { back, front, a, b };
        let full = opacity == 255;
        let r = pair.channel::<0>(k, mode, sw, full);
        let g = pair.channel::<8>(k, mode, sw, full);
        let blue = pair.channel::<16>(k, mode, sw, full);
        let alpha = if opaque {
            u32x4_splat(0xff000000)
        } else {
            u32x4_shl(pair.channel::<24>(k, mode, sw, full), 24)
        };
        let pix = unpack(v128_or(
            v128_or(r, u32x4_shl(g, 8)),
            v128_or(u32x4_shl(blue, 16), alpha),
        ));
        if opaque {
            *d = pix;
        } else {
            for i in 0..4 {
                if f[i][3] != 0 {
                    d[i] = restore(pix[i], table);
                }
            }
        }
    }
    super::scalar(&mut dst[main..], &src[main..], mode, opacity, sw);
}
