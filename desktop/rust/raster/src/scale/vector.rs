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
// for transparent pixels after applying their own alpha in each lane.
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
// Dividing a premultiplied component by its alpha uses the same
// floating-point conversions for every pixel of a given colour. Build
// the 64 KiB table once per resampling workspace. Do not approximate
// half-tone thresholds with integer division.
static UNPREMULTIPLY: std::sync::LazyLock<Vec<u8>> = std::sync::LazyLock::new(|| {
    let mut table = vec![0; 65536];
    for alpha in 1..=255_u8 {
        let at = usize::from(alpha) << 8;
        for value in 0..=alpha {
            table[at + usize::from(value)] = super::straight([value, 0, 0, alpha])[0];
        }
    }
    table
});
#[inline]
pub(super) fn restore([r, g, b, a]: Pixel, table: &[u8]) -> Pixel {
    if a == 255 {
        return [r, g, b, a];
    }
    let offset = usize::from(a) << 8;
    let read = |x: u8| table[offset | usize::from(x)];
    [read(r), read(g), read(b), a]
}
#[inline]
fn normalize(products: v128) -> v128 {
    let plus = i16x8_add(products, i16x8_splat(128));
    u16x8_shr(i16x8_add(plus, u16x8_shr(plus, 8)), 8)
}
#[inline]
fn associated(bytes: v128) -> v128 {
    let alpha =
        i8x16_shuffle::<3, 3, 3, 3, 7, 7, 7, 7, 11, 11, 11, 11, 15, 15, 15, 15>(bytes, bytes);
    let colours = v128_or(bytes, u32x4_splat(0xff00_0000));
    u8x16_narrow_i16x8(
        normalize(u16x8_extmul_low_u8x16(colours, alpha)),
        normalize(u16x8_extmul_high_u8x16(colours, alpha)),
    )
}
pub(super) fn premultiply(src: &mut [Pixel]) -> bool {
    let mut solid = true;
    let (main, tail) = src.as_chunks_mut::<4>();
    for pixels in main {
        let px = packed(pixels);
        if !i32x4_all_true(u32x4_ge(px, u32x4_splat(0xff00_0000))) {
            *pixels = unpack(associated(px));
            solid = false;
        }
    }
    for p in tail {
        if p[3] < 255 {
            solid = false;
            *p = super::premultiply(*p);
        }
    }
    solid
}
pub(super) fn bytes() -> &'static [u8] {
    &UNPREMULTIPLY
}
pub(super) fn quarter(a: &[Pixel], b: &[Pixel], dest: &mut [Pixel]) -> usize {
    let batches = a.len() / 8;
    let table = bytes();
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
            let a = half(associated(p), associated(r));
            let b = half(associated(q), associated(s));
            *px = unpack(u8x16_narrow_i16x8(a, b)).map(|p| restore(p, table));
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
// Four output columns share their row weights. Batch their horizontal
// filters too, including the repeated edge samples.
fn gray_weights(items: &[Cubic; 4]) -> [v128; 4] {
    std::array::from_fn(|i| {
        f32x4(
            items[0].weights[i],
            items[1].weights[i],
            items[2].weights[i],
            items[3].weights[i],
        )
    })
}
fn gray_cubic_row(row: &[Pixel], axis: &[Cubic], dest: &mut [f32], weights: &[[v128; 4]]) {
    let (main, last) = dest.as_chunks_mut::<4>();
    let (items, odd) = axis.as_chunks::<4>();
    for ((k, u), pixels) in weights.iter().zip(items).zip(main) {
        let gather = |i: usize| {
            let value = |j: usize| u32::from(row[u[j].at[i]][0]);
            f32x4_convert_u32x4(u32x4(value(0), value(1), value(2), value(3)))
        };
        let sum = multiply([gather(0), gather(1), gather(2), gather(3)], *k);
        *pixels = [
            f32x4_extract_lane::<0>(sum),
            f32x4_extract_lane::<1>(sum),
            f32x4_extract_lane::<2>(sum),
            f32x4_extract_lane::<3>(sum),
        ];
    }
    for (u, p) in odd.iter().zip(last) {
        let [a, b, c, d] = u.at;
        let [r, s, t, f] = u.weights;
        *p = f32::from(row[a][0]) * r
            + f32::from(row[b][0]) * s
            + f32::from(row[c][0]) * t
            + f32::from(row[d][0]) * f;
    }
}
pub(super) fn gray_cubic(
    src: &[Pixel],
    out: &mut [Pixel],
    x: &super::Axis,
    y: &super::Axis,
    w: usize,
) {
    let axis: Vec<_> = (0..w).map(|i| x.cubic(i)).collect();
    let weights: Vec<_> = axis.as_chunks::<4>().0.iter().map(gray_weights).collect();
    let mut ring: [Vec<f32>; 4] = std::array::from_fn(|_| vec![0.; w]);
    let mut current = [usize::MAX; 4];
    for (j, line) in out.chunks_exact_mut(w).enumerate() {
        let v = y.cubic(j);
        for at in v.at {
            if current[at % 4] != at {
                let row = &src[at * x.input..(at + 1) * x.input];
                gray_cubic_row(row, &axis, &mut ring[at % 4], &weights);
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
// Pixels covered in full use 8 fractional bits on both axes. Sample
// the two adjoining rows together, widening only for the vertical step.
#[inline]
fn two_rows(a: Pixel, b: Pixel, c: Pixel, d: Pixel, t: u32) -> v128 {
    let samples = u32x4(
        u32::from_le_bytes(a),
        u32::from_le_bytes(c),
        u32::from_le_bytes(b),
        u32::from_le_bytes(d),
    );
    let left = u16x8_extend_low_u8x16(samples);
    let right = u16x8_extend_high_u8x16(samples);
    i16x8_add(
        i16x8_shl(left, 8),
        i16x8_mul(i16x8_sub(right, left), u16x8_splat(t as u16)),
    )
}
#[inline]
fn round_channels(v: v128) -> v128 {
    // (value + 2048) >> 12, followed by (v + 8 - (v>2040)) >> 4.
    let threshold = i32x4_splat((2041 << 12) - 2048);
    let correction = i32x4_shl(i32x4_ge(v, threshold), 12);
    u32x4_shr(i32x4_add(i32x4_add(v, i32x4_splat(34816)), correction), 16)
}
#[inline]
fn finish(pair: v128, t: v128) -> Pixel {
    let upper = u32x4_extend_low_u16x8(pair);
    let lower = u32x4_extend_high_u16x8(pair);
    let v = i32x4_add(i32x4_shl(upper, 8), i32x4_mul(i32x4_sub(lower, upper), t));
    let rounded = round_channels(v);
    let small = i16x8_narrow_i32x4(rounded, rounded);
    u32x4_extract_lane::<0>(u8x16_narrow_i16x8(small, small)).to_le_bytes()
}
pub(super) fn linear(src: &[Pixel], out: &mut [Pixel], x: &super::Axis, y: &super::Axis, w: usize) {
    let axis: Vec<_> = (0..w).map(|i| x.linear(i)).collect();
    let table = bytes();
    for (j, line) in out.chunks_exact_mut(w).enumerate() {
        let v = y.linear(j);
        let ab = &src[v.a * x.input..(v.a + 1) * x.input];
        let cd = &src[v.b * x.input..(v.b + 1) * x.input];
        let t = u32x4_splat(v.t);
        for (u, pixel) in axis.iter().zip(line) {
            let pair = two_rows(ab[u.a], ab[u.b], cd[u.a], cd[u.b], u.t);
            *pixel = restore(finish(pair, t), table);
        }
    }
}
pub(super) fn cubic(
    src: &[Pixel],
    out: &mut [Pixel],
    x: &super::Axis,
    y: &super::Axis,
    w: usize,
    opaque: bool,
) {
    let axis: Vec<_> = (0..w).map(|i| x.cubic(i)).collect();
    let mut ring: [Vec<v128>; 4] = std::array::from_fn(|_| vec![zero(); w]);
    // Expand each source sample once, even at high magnification.
    let mut row = vec![zero(); x.input];
    let mut current = [usize::MAX; 4];
    let table = bytes();
    for (j, line) in out.chunks_exact_mut(w).enumerate() {
        let v = y.cubic(j);
        for at in v.at {
            if current[at % 4] != at {
                let input = &src[at * x.input..(at + 1) * x.input];
                for (p, &px) in row.iter_mut().zip(input) {
                    *p = vector(px);
                }
                for (item, out) in axis.iter().zip(&mut ring[at % 4]) {
                    *out = multiply(
                        item.at.map(|x| row[x]),
                        item.weights.map(|n| f32x4_splat(n)),
                    );
                }
                current[at % 4] = at;
            }
        }
        let [a, b, c, d] = v.at.map(|at| &ring[at % 4]);
        let weights = v.weights.map(|n| f32x4_splat(n));
        let inputs = a
            .iter()
            .zip(b)
            .zip(c)
            .zip(d)
            .map(|(((&a, &b), &c), &d)| [a, b, c, d]);
        if opaque {
            // Four opaque 8-bit pixels can be narrowed in one operation.
            let (batch, tail) = line.as_chunks_mut::<4>();
            let mut rows =
                inputs.map(|row| i32x4_trunc_sat_f32x4(f32x4_nearest(multiply(row, weights))));
            for dst in batch {
                let [a, b, c, d] = std::array::from_fn(|_| rows.next().unwrap());
                *dst = unpack(u8x16_narrow_i16x8(
                    i16x8_narrow_i32x4(a, b),
                    i16x8_narrow_i32x4(c, d),
                ));
            }
            for (dst, sample) in tail.iter_mut().zip(rows) {
                let pair = i16x8_narrow_i32x4(sample, sample);
                *dst = u32x4_extract_lane::<0>(u8x16_narrow_i16x8(pair, pair)).to_le_bytes();
            }
        } else {
            for (pixel, values) in line.iter_mut().zip(inputs) {
                *pixel = restore(scaled(values, v.weights, 1.), table);
            }
        }
    }
}
pub(super) fn gray_linear(
    src: &[Pixel],
    out: &mut [Pixel],
    x: &super::Axis,
    y: &super::Axis,
    w: usize,
) {
    let axis: Vec<_> = (0..w).map(|i| x.linear(i)).collect();
    let (batches, end) = axis.as_chunks::<4>();
    let factors: Vec<_> = batches
        .iter()
        .map(|u| {
            let [a, b, c, d] = u.each_ref().map(|n| n.t as i16);
            i16x8(256 - a, a, 256 - b, b, 256 - c, c, 256 - d, d)
        })
        .collect();
    for (j, line) in out.chunks_exact_mut(w).enumerate() {
        let v = y.linear(j);
        let ab = &src[v.a * x.input..(v.a + 1) * x.input];
        let cd = &src[v.b * x.input..(v.b + 1) * x.input];
        let t = u32x4_splat(v.t);
        let (groups, tail) = line.as_chunks_mut::<4>();
        for ((u, &f), px) in batches.iter().zip(&factors).zip(groups) {
            let read = |row: &[Pixel]| {
                let value = |i: usize| i16::from(row[i][0]);
                let s = i16x8(
                    value(u[0].a),
                    value(u[0].b),
                    value(u[1].a),
                    value(u[1].b),
                    value(u[2].a),
                    value(u[2].b),
                    value(u[3].a),
                    value(u[3].b),
                );
                i32x4_dot_i16x8(s, f)
            };
            let upper = read(ab);
            let lower = read(cd);
            let v = i32x4_add(i32x4_shl(upper, 8), i32x4_mul(i32x4_sub(lower, upper), t));
            let rounded = round_channels(v);
            *px = unpack(v128_or(
                u32x4_splat(0xff00_0000),
                u32x4_mul(rounded, u32x4_splat(0x10101)),
            ));
        }
        for (u, pixel) in end.iter().zip(tail) {
            let p = super::mix(ab[u.a][0], ab[u.b][0], u.t);
            let q = super::mix(cd[u.a][0], cd[u.b][0], u.t);
            let value = super::linear_byte((256 - v.t) * p + v.t * q);
            *pixel = [value, value, value, 255];
        }
    }
}
// For Free Transform the four neighbours are different at each
// destination centre. This is the same filter as an Image Size row.
pub(super) struct Projection {
    slope: v128,
    bias: v128,
    offset: v128,
    /// Samples before the band of the source that is held in memory.
    skip: usize,
}
impl Projection {
    pub(super) fn new(
        [a, b]: [f64; 2],
        [x, y]: [f64; 2],
        [left, top]: [usize; 2],
        skip: usize,
    ) -> Self {
        Self {
            skip,
            slope: f64x2(a, b),
            bias: f64x2(x, y),
            offset: f64x2(left as f64, top as f64),
        }
    }
    #[inline]
    fn tap(&self, i: usize) -> (usize, usize) {
        let diff = f64x2_mul(self.slope, f64x2_splat(i as f64 + 0.5));
        let base = f64x2_add(f64x2_add(diff, self.bias), self.offset);
        let point = f64x2_sub(base, f64x2_splat(0.5));
        let units = f64x2_nearest(f64x2_mul(point, f64x2_splat(256.)));
        let v = i32x4_trunc_sat_f64x2_zero(units);
        (
            u32x4_extract_lane::<0>(v) as usize,
            u32x4_extract_lane::<1>(v) as usize,
        )
    }
    #[inline]
    pub(super) fn color(&self, src: &[Pixel], stride: usize, x: usize) -> Pixel {
        let (u, v) = self.tap(x);
        let i = (u >> 8) + (v >> 8) * stride - self.skip;
        let j = i + stride;
        let pair = two_rows(src[i], src[i + 1], src[j], src[j + 1], (u & 255) as u32);
        finish(pair, u32x4_splat((v & 255) as u32))
    }
    #[inline]
    pub(super) fn ink(&self, src: &[Pixel], stride: usize, x: usize) -> Pixel {
        let (u, v) = self.tap(x);
        let i = (u >> 8) + (v >> 8) * stride - self.skip;
        let j = i + stride;
        let k = (u & 255) as u32;
        let t = (v & 255) as u32;
        let a = super::mix(src[i][0], src[i + 1][0], k);
        let b = super::mix(src[j][0], src[j + 1][0], k);
        let value = super::linear_byte((256 - t) * a + t * b);
        [value, value, value, 255]
    }
}

#[inline]
pub(super) fn mitchell(src: &[Pixel], stride: usize, first: usize, x: f64, y: f64) -> Pixel {
    let i = x as usize;
    let j = y as usize;
    let start = (j - 1 - first) * stride + i - 1;
    let wx = super::weights((x - i as f64) as f32).map(|k| f32x4_splat(k));
    let wy = super::weights((y - j as f64) as f32);
    let sample = |j: usize| {
        let p = start + j * stride;
        let row = src[p..p + 4].first_chunk::<4>().unwrap();
        multiply(row.map(vector), wx)
    };
    scaled([sample(0), sample(1), sample(2), sample(3)], wy, 1.)
}
