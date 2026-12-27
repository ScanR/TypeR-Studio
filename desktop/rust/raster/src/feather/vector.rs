use core::arch::wasm32::*;

/// Eight adjacent output pixels per step. The row has a transparent
/// border on each side so every 16-byte load stays in the allocation.
pub(super) fn convolve(src: &[f32], dst: &mut [u8], weights: &[f32]) -> usize {
    let radius = weights.len() - 1;
    let end = dst.len() / 8 * 8;
    assert!(end + 2 * radius <= src.len());
    unsafe {
        let load = |i: usize| v128_load(src.as_ptr().add(i).cast());
        for start in (0..end).step_by(8) {
            let j = start + radius;
            let mut a = f32x4_mul(load(j), f32x4_splat(weights[0]));
            let mut b = f32x4_mul(load(j + 4), f32x4_splat(weights[0]));
            for (i, &v) in weights.iter().enumerate().skip(1) {
                let k = f32x4_splat(v);
                a = f32x4_add(a, f32x4_mul(f32x4_add(load(j - i), load(j + i)), k));
                b = f32x4_add(b, f32x4_mul(f32x4_add(load(j + 4 - i), load(j + 4 + i)), k));
            }
            let rounded = |v| i32x4_trunc_sat_f32x4(f32x4_add(v, f32x4_splat(0.5)));
            let s = i16x8_narrow_i32x4(rounded(a), rounded(b));
            let out = u8x16_narrow_i16x8(s, s);
            v128_store64_lane::<0>(out, dst.as_mut_ptr().add(start).cast());
        }
    }
    end
}
// The full-resolution case uses no transposed images. Keep a band of
// horizontal results and the two edges needed by the next output band.
pub(super) fn surface(pixels: &mut [super::Pixel], w: usize, h: usize, weights: &[f32]) {
    const LINES: usize = 48;
    let r = weights.len() - 1;
    let stride = w.next_multiple_of(8);
    let span = stride + 2 * r;
    let mut row = vec![0f32; span];
    let mut band = vec![0f32; (LINES + 2 * r) * stride];
    let mut read = 0;
    let empty = (stride, 0usize);
    let mut limits = vec![empty; LINES + 2 * r];
    for first in (0..h).step_by(LINES) {
        let last = (first + LINES).min(h);
        while read < last + r {
            let pos = read + r - first;
            let begin = pos * stride;
            limits[pos] = empty;
            let dst = &mut band[begin..begin + stride];
            if read >= h {
                dst.fill(0.);
            } else {
                let src = &pixels[read * w..(read + 1) * w];
                unsafe {
                    let (mut first_ink, mut end_ink) = empty;
                    let mut x = 0;
                    while x + 4 <= w {
                        let p = v128_load(src.as_ptr().add(x).cast());
                        let alpha = u32x4_shr(p, 24);
                        if v128_any_true(alpha) {
                            first_ink = first_ink.min(x);
                            end_ink = x + 4;
                        }
                        v128_store(
                            row.as_mut_ptr().add(r + x).cast(),
                            f32x4_convert_i32x4(alpha),
                        );
                        x += 4;
                    }
                    for i in x..w {
                        row[r + i] = f32::from(src[i][3]);
                        if src[i][3] != 0 {
                            first_ink = first_ink.min(i);
                            end_ink = i + 1;
                        }
                    }
                    if end_ink > 0 {
                        let lo = first_ink.saturating_sub(r) / 8 * 8;
                        let hi = (end_ink + r).next_multiple_of(8).min(stride);
                        limits[pos] = (lo, hi);
                        dst[..lo].fill(0.);
                        dst[hi..].fill(0.);
                        line(&row[lo..hi + 2 * r], weights, 1, |i, v| {
                            v128_store(dst.as_mut_ptr().add(lo + i).cast(), v)
                        });
                    } else {
                        dst.fill(0.);
                    }
                }
            }
            read += 1;
        }
        let mut tail = [0f32; 4];
        for y in first..last {
            let k = y - first;
            let (lo, hi) = limits[k..=k + 2 * r]
                .iter()
                .fold(empty, |(l, h), &(a, b)| (l.min(a), h.max(b)));
            let row = &mut pixels[y * w..(y + 1) * w];
            if hi <= lo {
                row.fill([0; 4]);
                continue;
            }
            row[..lo].fill([0; 4]);
            row[hi.min(w)..].fill([0; 4]);
            let input = &band[k * stride + lo..(k + 2 * r) * stride + hi];
            unsafe {
                line(input, weights, stride, |q, v| {
                    let i = lo + q;
                    if i + 4 <= w {
                        v128_store(
                            row.as_mut_ptr().add(i).cast(),
                            u32x4_shl(i32x4_trunc_sat_f32x4(v), 24),
                        );
                    } else if i < w {
                        v128_store(tail.as_mut_ptr().cast(), v);
                        for (p, &a) in row[i..].iter_mut().zip(&tail) {
                            *p = [0, 0, 0, a as u8];
                        }
                    }
                });
            }
        }
        if last < h {
            band.copy_within(LINES * stride.., 0);
            limits.copy_within(LINES.., 0);
        }
    }
}
// Output is rounded between axes. Each chunk has eight live lanes.
#[inline(always)]
fn line(src: &[f32], weights: &[f32], step: usize, mut set: impl FnMut(usize, v128)) {
    let r = (weights.len() - 1) * step;
    let width = src.len() - 2 * r;
    unsafe {
        let load = |i: usize| v128_load(src.as_ptr().add(i).cast());
        for start in (0..width / 8 * 8).step_by(8) {
            let j = start + r;
            let mut a = f32x4_mul(load(j), f32x4_splat(weights[0]));
            let mut b = f32x4_mul(load(j + 4), f32x4_splat(weights[0]));
            for (i, &v) in weights.iter().enumerate().skip(1) {
                let k = f32x4_splat(v);
                let d = i * step;
                a = f32x4_add(a, f32x4_mul(f32x4_add(load(j - d), load(j + d)), k));
                b = f32x4_add(b, f32x4_mul(f32x4_add(load(j + 4 - d), load(j + 4 + d)), k));
            }
            let round = |v| f32x4_floor(f32x4_add(v, f32x4_splat(0.5)));
            set(start, round(a));
            set(start + 4, round(b));
        }
    }
}

pub(super) fn combine(a: &[u32], b: &[u32], dst: &mut [super::Pixel], f: u32) -> usize {
    let end = dst.len() / 4 * 4;
    assert!(end <= a.len() && end <= b.len());
    let weight = u32x4_splat(f);
    let left = u32x4_splat(256 - f);
    unsafe {
        for i in (0..end).step_by(4) {
            let previous = v128_load(a.as_ptr().add(i).cast());
            let next = v128_load(b.as_ptr().add(i).cast());
            let mix = u32x4_add(u32x4_mul(previous, left), u32x4_mul(next, weight));
            let x = u32x4_shr(u32x4_add(mix, u32x4_splat(2048)), 12);
            let bias = u32x4_add(u32x4_splat(8), u32x4_gt(x, u32x4_splat(2040)));
            let alpha = u32x4_shl(u32x4_shr(u32x4_add(x, bias), 4), 24);
            v128_store(dst.as_mut_ptr().add(i).cast(), alpha);
        }
    }
    end
}
