//! Evaluate one Mitchell row filter for all four components in parallel.
//! Saturating narrowing implements the same clamp as the scalar kernel.
use super::{Cubic, Pixel};
use core::arch::wasm32::*;

#[inline]
fn vector(px: Pixel) -> v128 {
    let b = u32x4_splat(u32::from_le_bytes(px));
    f32x4_convert_u32x4(u32x4_extend_low_u16x8(u16x8_extend_low_u8x16(b)))
}
#[inline]
fn multiply([a, b, c, d]: [v128; 4], k: [v128; 4]) -> v128 {
    let v = f32x4_add(f32x4_mul(a, k[0]), f32x4_mul(b, k[1]));
    f32x4_add(f32x4_add(v, f32x4_mul(c, k[2])), f32x4_mul(d, k[3]))
}
pub(super) type FloatPixel = v128;
pub(super) fn zero() -> FloatPixel {
    f32x4_splat(0.)
}
pub(super) fn horizontal(line: &[Pixel], axis: &[Cubic], dest: &mut [FloatPixel]) {
    for (item, out) in axis.iter().zip(dest) {
        let inputs = item.at.map(|at| vector(line[at]));
        *out = multiply(inputs, item.weights.map(|x| f32x4_splat(x)));
    }
}
#[inline]
pub(super) fn scaled(pixels: [FloatPixel; 4], weights: [f32; 4], coverage: f32) -> Pixel {
    let value = multiply(pixels, weights.map(|x| f32x4_splat(x)));
    let alpha = f32x4_pmin(f32x4_splat(255.), i32x4_shuffle::<3, 3, 3, 3>(value, value));
    let sample = f32x4_mul(f32x4_pmin(value, alpha), f32x4_splat(coverage));
    let v = i32x4_trunc_sat_f32x4(f32x4_nearest(sample));
    let pair = i16x8_narrow_i32x4(v, v);
    u32x4_extract_lane::<0>(u8x16_narrow_i16x8(pair, pair)).to_le_bytes()
}
