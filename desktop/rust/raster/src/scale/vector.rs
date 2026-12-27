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
// Add adjacent RGBA pixels in 16-bit lanes. The vector path is valid
// for opaque quads. At an alpha boundary use the reference premultiplication.
#[inline]
fn packed(pixels: &[Pixel; 4]) -> v128 {
    let [a, b, c, d] = pixels.map(u32::from_le_bytes);
    u32x4(a, b, c, d)
}
#[inline]
fn unpack(bytes: v128) -> [Pixel; 4] {
    [
        u32x4_extract_lane::<0>(bytes),
        u32x4_extract_lane::<1>(bytes),
        u32x4_extract_lane::<2>(bytes),
        u32x4_extract_lane::<3>(bytes),
    ]
    .map(u32::to_le_bytes)
}
#[inline]
fn sum_pairs(row: v128) -> v128 {
    u16x8_extadd_pairwise_u8x16(i8x16_shuffle::<
        0,
        4,
        1,
        5,
        2,
        6,
        3,
        7,
        8,
        12,
        9,
        13,
        10,
        14,
        11,
        15,
    >(row, row))
}
#[inline]
fn half(top: v128, bottom: v128) -> v128 {
    let sum = i16x8_add(sum_pairs(top), sum_pairs(bottom));
    let bias = u16x8_ge(sum, u16x8_splat(511));
    u16x8_shr(i16x8_add(i16x8_add(sum, bias), i16x8_splat(2)), 2)
}
pub(super) fn quarter(a: &[Pixel], b: &[Pixel], dest: &mut [Pixel]) -> usize {
    let batches = a.len() / 8;
    for ((aa, bb), px) in a
        .as_chunks::<8>()
        .0
        .iter()
        .zip(b.as_chunks::<8>().0)
        .zip(dest.as_chunks_mut::<4>().0)
    {
        let ([a0, a1], [b0, b1]) = (aa.as_chunks::<4>().0, bb.as_chunks::<4>().0) else {
            unreachable!()
        };
        let (p, q, r, s) = (packed(a0), packed(a1), packed(b0), packed(b1));
        let opaque = v128_and(v128_and(p, q), v128_and(r, s));
        if i32x4_all_true(u32x4_ge(opaque, u32x4_splat(0xff00_0000))) {
            let bytes = u8x16_narrow_i16x8(half(p, r), half(q, s));
            *px = unpack(bytes);
        } else {
            for i in 0..4 {
                px[i] = super::average(aa[i * 2], aa[i * 2 + 1], bb[i * 2], bb[i * 2 + 1]);
            }
        }
    }
    batches * 4
}

// A black and white page has one source channel. Determine this from
// all the pixels: missing even a single coloured accent changes the art.
#[inline]
fn gray(p: [u8; 4]) -> bool {
    u32::from_le_bytes(p) == 0xff00_0000 + 0x10101 * u32::from(p[0])
}
pub(super) fn gray_sheet(src: &[Pixel]) -> bool {
    let (main, tail) = src.as_chunks::<4>();
    for pixels in main {
        let px = packed(pixels);
        let ramp = u32x4_mul(v128_and(px, u32x4_splat(255)), u32x4_splat(0x10101));
        let expected = v128_or(ramp, u32x4_splat(0xff00_0000));
        if !i32x4_all_true(i32x4_eq(px, expected)) {
            return false;
        }
    }
    tail.iter().copied().all(gray)
}
// With equal opaque RGB samples use one horizontal row, then accumulate
// four neighbouring columns in parallel. Keep the same f32 products.
pub(super) fn gray_cubic(
    src: &[Pixel],
    out: &mut [Pixel],
    x: &super::Axis,
    y: &super::Axis,
    w: usize,
) {
    let axis: Vec<_> = (0..w).map(|i| x.cubic(i)).collect();
    let mut ring: [Vec<f32>; 4] = std::array::from_fn(|_| vec![0.; w]);
    let mut current = [usize::MAX; 4];
    for (j, line) in out.chunks_exact_mut(w).enumerate() {
        let v = y.cubic(j);
        for at in v.at {
            if current[at % 4] != at {
                let row = &src[at * x.input..(at + 1) * x.input];
                for (u, p) in axis.iter().zip(&mut ring[at % 4]) {
                    let [a, b, c, d] = u.at;
                    let [r, s, t, f] = u.weights;
                    *p = f32::from(row[a][0]) * r
                        + f32::from(row[b][0]) * s
                        + f32::from(row[c][0]) * t
                        + f32::from(row[d][0]) * f;
                }
                current[at % 4] = at;
            }
        }
        let [a, b, c, d] = v.at.map(|at| &ring[at % 4]);
        let weights = v.weights.map(|v| f32x4_splat(v));
        let (groups, tail) = line.as_chunks_mut::<4>();
        for (i, pixels) in groups.iter_mut().enumerate() {
            let read = |row: &[f32]| {
                let r = &row[i * 4..i * 4 + 4];
                f32x4(r[0], r[1], r[2], r[3])
            };
            let sum = multiply([read(a), read(b), read(c), read(d)], weights);
            let ink = u32x4_min(u32x4_splat(255), u32x4_trunc_sat_f32x4(f32x4_nearest(sum)));
            let bytes = v128_or(
                u32x4_splat(0xff00_0000),
                u32x4_mul(ink, u32x4_splat(0x10101)),
            );
            *pixels = unpack(bytes);
        }
        let [r, s, t, f] = v.weights;
        for (i, p) in tail.iter_mut().enumerate() {
            let i = 4 * groups.len() + i;
            let value = (a[i] * r + b[i] * s + c[i] * t + d[i] * f).round_ties_even() as u8;
            *p = [value, value, value, 255];
        }
    }
}
