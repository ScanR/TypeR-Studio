//! The paired Gaussian passes operate on either an RGBA surface or
//! a reduced, single-channel mask. Keep only a band of rows plus the
//! filter radius, with the input alpha padded by transparent samples.
use super::{Kernel, Pair, Pixel, TextureAxis};
use core::arch::wasm32::*;

pub(super) trait Alpha: Copy + Default {
    fn unpack(chunk: &[Self; 8]) -> v128;
    fn pack(vals: v128) -> [Self; 8];
    fn alpha(self) -> u8;
}
impl Alpha for Pixel {
    #[inline]
    fn unpack(chunk: &[Self; 8]) -> v128 {
        // Eight RGBA pixels occupy exactly two consecutive vectors.
        let first = unsafe { v128_load(chunk.as_ptr().cast()) };
        let last = unsafe { v128_load(chunk.as_ptr().add(4).cast()) };
        i8x16_shuffle::<3, 7, 11, 15, 19, 23, 27, 31, 3, 7, 11, 15, 19, 23, 27, 31>(first, last)
    }
    #[inline]
    fn pack(vals: v128) -> [Self; 8] {
        let zero = i32x4_splat(0);
        let lo =
            i8x16_shuffle::<16, 16, 16, 0, 16, 16, 16, 1, 16, 16, 16, 2, 16, 16, 16, 3>(vals, zero);
        let hi =
            i8x16_shuffle::<16, 16, 16, 4, 16, 16, 16, 5, 16, 16, 16, 6, 16, 16, 16, 7>(vals, zero);
        // Two vectors hold exactly eight RGBA pixels. Every bit pattern
        // is valid for [u8; 4] and no memory is shared with the caller.
        unsafe { std::mem::transmute::<[v128; 2], [Pixel; 8]>([lo, hi]) }
    }
    #[inline]
    fn alpha(self) -> u8 {
        self[3]
    }
}
impl Alpha for u8 {
    #[inline]
    fn unpack(chunk: &[Self; 8]) -> v128 {
        u64x2(u64::from_le_bytes(*chunk), 0)
    }
    #[inline]
    fn pack(vals: v128) -> [Self; 8] {
        u64x2_extract_lane::<0>(vals).to_le_bytes()
    }
    #[inline]
    fn alpha(self) -> u8 {
        self
    }
}
// Horizontal lanes can have different fractions within a single vector.
// For vertical filtering all lanes are at the same row. The complement
// of a nonzero byte p is 256 - p, or -p modulo 256.
#[derive(Clone, Copy)]
struct Tap {
    offset: usize,
    lp: v128,
    lq: v128,
    rp: v128,
    rq: v128,
    weight: v128,
}
impl Tap {
    fn new(pair: Pair, step: usize, l: v128, r: v128) -> Self {
        Self {
            offset: pair.near * step,
            lp: l,
            lq: i8x16_neg(l),
            rp: r,
            rq: i8x16_neg(r),
            weight: f32x4_splat(pair.weight),
        }
    }
    fn across(axis: TextureAxis, x: usize, pair: Pair) -> Self {
        let (mut l, mut r) = ([0u8; 16], [0u8; 16]);
        for i in 0..16 {
            [l[i], r[i]] = axis.sample(x + i, pair);
        }
        // SAFETY: the two arrays each hold one full unaligned vector.
        unsafe {
            Self::new(
                pair,
                1,
                v128_load(l.as_ptr().cast()),
                v128_load(r.as_ptr().cast()),
            )
        }
    }
    fn vertical(axis: TextureAxis, y: usize, pair: Pair, stride: usize) -> Self {
        let [l, r] = axis.sample(y, pair);
        Self::new(pair, stride, u8x16_splat(l), u8x16_splat(r))
    }
}

// Reuse an invariant set across a run of whole vectors. A power-of-two
// texture usually needs only a few such runs. A fractional address may
// vary in every group, in which case a single table is cheaper to scan.
struct Span {
    start: usize,
    end: usize,
    at: usize,
}
fn horizontal(axis: TextureAxis, stride: usize, pairs: &[Pair]) -> (Vec<Tap>, Vec<Span>) {
    let count = pairs.len();
    let mut weights = Vec::with_capacity(count * stride / 16);
    let mut spans: Vec<Span> = Vec::new();
    for x in (0..stride).step_by(16) {
        let start = weights.len();
        weights.extend(pairs.iter().map(|&pair| Tap::across(axis, x, pair)));
        if spans.len() > 3 {
            continue;
        }
        if let Some(last) = spans.last_mut() {
            let prev = &weights[last.at..last.at + count];
            if weights[start..]
                .iter()
                .zip(prev)
                .all(|(a, b)| !v128_any_true(v128_or(v128_xor(a.lp, b.lp), v128_xor(a.rp, b.rp))))
            {
                last.end = x + 16;
                continue;
            }
        }
        spans.push(Span {
            start: x,
            end: x + 16,
            at: start,
        });
    }
    if spans.len() > 3 {
        spans.clear();
    }
    (weights, spans)
}
pub(super) fn surface<A: Alpha>(
    pixels: &mut [A],
    w: usize,
    h: usize,
    kernel: &Kernel,
    vertical: &Kernel,
    x_edge: usize,
    y_edge: usize,
) {
    const LINES: usize = 48;
    let r = kernel.weights.len() - 1;
    let stride = w.next_multiple_of(16);
    let span = stride + 2 * r;
    let ax = TextureAxis::new(w, x_edge);
    let ay = TextureAxis::new(h, y_edge);
    let count = kernel.pairs.len();
    let (across, spans) = horizontal(ax, stride, &kernel.pairs);
    let mut column = Vec::with_capacity(count);
    let mut row = vec![0u8; span];
    let mut band = vec![0u8; (LINES + 2 * r) * stride];
    let mut read = 0;
    let empty = (stride, 0usize);
    let mut limits = vec![empty; LINES + 2 * r];
    let mut same = vec![false; LINES + 2 * r];
    for first in (0..h).step_by(LINES) {
        let last = (first + LINES).min(h);
        while read < last + r {
            let pos = read + r - first;
            let begin = pos * stride;
            limits[pos] = empty;
            same[pos] = false;
            let (prev, current) = band.split_at_mut(begin);
            let dst = &mut current[..stride];
            if read >= h {
                dst.fill(0);
            } else {
                let src = &pixels[read * w..(read + 1) * w];
                let mut same_row = true;
                let (mut start, mut end) = empty;
                for (i, p) in src.as_chunks::<8>().0.iter().enumerate() {
                    let v = A::unpack(p);
                    if v128_any_true(v) {
                        start = start.min(i * 8);
                        end = (i + 1) * 8;
                    }
                    let value = u64x2_extract_lane::<0>(v).to_le_bytes();
                    if row[r + i * 8..r + i * 8 + 8] != value {
                        same_row = false
                    }
                    row[r + i * 8..r + i * 8 + 8].copy_from_slice(&value);
                }
                for i in w / 8 * 8..w {
                    let a = src[i].alpha();
                    if row[r + i] != a {
                        same_row = false
                    }
                    row[r + i] = a;
                    if a != 0 {
                        start = start.min(i);
                        end = i + 1;
                    }
                }
                // The horizontal result is reusable even if the source RGB
                // changed, since a selection depends only on coverage.
                if same_row && read != 0 {
                    same[pos] = true;
                    limits[pos] = limits[pos - 1];
                    dst.copy_from_slice(&prev[begin - stride..]);
                } else if end > 0 {
                    let lo = start.saturating_sub(r) / 16 * 16;
                    let hi = (end + r).next_multiple_of(16).min(stride);
                    limits[pos] = (lo, hi);
                    dst[..lo].fill(0);
                    dst[hi..].fill(0);
                    let mut run = |a: usize, b: usize, taps: &[Tap]| {
                        line(&row[a..b + 2 * r], kernel.centre, taps, count, 1, |i, v| {
                            dst[a + i..a + i + 8]
                                .copy_from_slice(&u64x2_extract_lane::<0>(v).to_le_bytes());
                        });
                    };
                    if spans.is_empty() {
                        run(lo, hi, &across[lo / 16 * count..hi / 16 * count]);
                    } else {
                        for span in &spans {
                            let (a, b) = (span.start.max(lo), span.end.min(hi));
                            if a < b {
                                run(a, b, &across[span.at..span.at + count]);
                            }
                        }
                    }
                } else {
                    dst.fill(0);
                }
            }
            read += 1;
        }
        for y in first..last {
            let k = y - first;
            let (lo, hi) = limits[k..=k + 2 * r]
                .iter()
                .fold(empty, |(l, h), &(a, b)| (l.min(a), h.max(b)));
            let row = &mut pixels[y * w..(y + 1) * w];
            if hi <= lo {
                row.fill(A::default());
                continue;
            }
            row[..lo].fill(A::default());
            row[hi.min(w)..].fill(A::default());
            let input = &band[k * stride + lo..(k + 2 * r) * stride + hi];
            let mut store = |q: usize, v: v128| {
                let i = lo + q;
                if i >= w {
                    return;
                }
                let right = &mut row[i..];
                if right.len() >= 8 {
                    right[..8].copy_from_slice(&A::pack(v));
                } else {
                    right.copy_from_slice(&A::pack(v)[..w - i]);
                }
            };
            // A normalized vertical kernel leaves identical rows untouched.
            if same[k + 1..=k + 2 * r].iter().all(|v| *v) {
                for (i, p) in input[..hi - lo].as_chunks::<8>().0.iter().enumerate() {
                    store(i * 8, u64x2(u64::from_le_bytes(*p), 0));
                }
            } else {
                column.clear();
                column.extend(
                    vertical
                        .pairs
                        .iter()
                        .map(|&pair| Tap::vertical(ay, y, pair, stride)),
                );
                line(input, vertical.centre, &column, count, stride, store);
            }
        }
        if last < h {
            same.copy_within(LINES.., 0);
            band.copy_within(LINES * stride.., 0);
            limits.copy_within(LINES.., 0);
        }
    }
}

#[inline(always)]
fn line(
    src: &[u8],
    centre: f32,
    weights: &[Tap],
    count: usize,
    step: usize,
    mut set: impl FnMut(usize, v128),
) {
    let r = weights.last().unwrap().offset + step;
    let width = src.len() - 2 * r;
    // Each run and the padded stride are multiples of 16. The last pair
    // reaches furthest, by exactly r on each side, so every load below
    // reads 16 bytes inside the slice, including for a one-pixel image.
    assert!(width.is_multiple_of(16));
    unsafe {
        let lo = |x| f32x4_convert_i32x4(u32x4_extend_low_u16x8(x));
        let hi = |x| f32x4_convert_i32x4(u32x4_extend_high_u16x8(x));
        let splat = f32x4_splat(centre);
        for start in (0..width).step_by(16) {
            let load = |i: usize| v128_load(src.as_ptr().add(i).cast());
            let j = start + r;
            let zero = f32x4_splat(0.);
            let (mut a, mut b, mut c, mut d) = if centre == 0. {
                (zero, zero, zero, zero)
            } else {
                let z = load(j);
                let u = u16x8_extend_low_u8x16(z);
                let v = u16x8_extend_high_u8x16(z);
                (
                    f32x4_mul(lo(u), splat),
                    f32x4_mul(hi(u), splat),
                    f32x4_mul(lo(v), splat),
                    f32x4_mul(hi(v), splat),
                )
            };
            let base = if weights.len() > count {
                start / 16 * count
            } else {
                0
            };
            for &Tap {
                offset: t,
                lp,
                lq,
                rp,
                rq,
                weight,
            } in &weights[base..base + count]
            {
                let tap = |x, y, p, q| {
                    let combine = |a, b| u16x8_shr(i16x8_add(i16x8_add(a, b), u16x8_splat(8)), 4);
                    (
                        combine(u16x8_extmul_low_u8x16(q, x), u16x8_extmul_low_u8x16(p, y)),
                        combine(u16x8_extmul_high_u8x16(q, x), u16x8_extmul_high_u8x16(p, y)),
                    )
                };
                let (l0, l1) = tap(load(j - t), load(j - t - step), lp, lq);
                let (r0, r1) = tap(load(j + t), load(j + t + step), rp, rq);
                let u = i16x8_add(l0, r0);
                let v = i16x8_add(l1, r1);
                a = f32x4_add(a, f32x4_mul(lo(u), weight));
                b = f32x4_add(b, f32x4_mul(hi(u), weight));
                c = f32x4_add(c, f32x4_mul(lo(v), weight));
                d = f32x4_add(d, f32x4_mul(hi(v), weight));
            }
            // Adding 512 puts every possible alpha in the same exponent
            // range, with 14 fractional bits. Align the integer byte for
            // the shuffle and move a narrow band around each half-step
            // to [0,32] in the low half-word. That band covers rounding
            // error from either accumulation order (at most 13 taps).
            let fixed = |v| i32x4_shl(f32x4_add(v, f32x4_splat(512.5 + 1. / 4096.)), 2);
            let (a, b, c, d) = (fixed(a), fixed(b), fixed(c), fixed(d));
            let select = |x, y| {
                i8x16_shuffle::<2, 6, 10, 14, 18, 22, 26, 30, 2, 6, 10, 14, 18, 22, 26, 30>(x, y)
            };
            let u = select(a, b);
            let v = select(c, d);

            // The high half-words also participate in the fast rejection.
            // Their shifted exponent makes them strictly larger than 32.
            let is_close = |p| u16x8_lt(p, u16x8_splat(33));
            let nearest = u16x8_min(u16x8_min(a, b), u16x8_min(c, d));
            if v128_any_true(is_close(nearest)) {
                let near = |x, y| is_close(i16x8_shuffle::<0, 2, 4, 6, 8, 10, 12, 14>(x, y));
                let mask = u8x16_bitmask(i8x16_narrow_i16x8(near(a, b), near(c, d)));
                let packed = i64x2_shuffle::<0, 2>(u, v);
                let value = resolve(
                    src,
                    j,
                    step,
                    centre,
                    &weights[base..base + count],
                    mask,
                    packed,
                );
                set(start, value);
                set(start + 8, i64x2_shuffle::<1, 1>(value, value));
            } else {
                set(start, u);
                set(start + 8, v);
            }
        }
    }
}

#[cold]
fn resolve(
    src: &[u8],
    j: usize,
    step: usize,
    centre: f32,
    taps: &[Tap],
    mut mask: u16,
    v: v128,
) -> v128 {
    // Each v128 and byte array is 16 bytes, with no invalid bit patterns.
    let bytes = |v| unsafe { std::mem::transmute::<v128, [u8; 16]>(v) };
    let mut lanes = bytes(v);
    while mask != 0 {
        let i = mask.trailing_zeros() as usize;
        mask &= mask - 1;
        let samples = taps.iter().map(|t| {
            (
                t.offset,
                bytes(t.lp)[i],
                bytes(t.rp)[i],
                f32x4_extract_lane::<0>(t.weight),
            )
        });
        lanes[i] = super::resolve_half(src, j + i, step, centre, samples);
    }
    unsafe { std::mem::transmute::<[u8; 16], v128>(lanes) }
}
