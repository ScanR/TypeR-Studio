use core::arch::wasm32::*;

// A narrow Gaussian has no intermediate quantization. Keep a band of
// horizontal results and the two edges needed by the next output band.
pub(super) fn narrow(pixels: &mut [super::Pixel], w: usize, h: usize, weights: &[f32]) {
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
                        narrow_line::<false>(&row[lo..hi + 2 * r], weights, 1, |i, v| {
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
                narrow_line::<true>(input, weights, stride, |q, v| {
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
// Only the vertical pass rounds. Each chunk has eight live lanes.
#[inline(always)]
fn narrow_line<const ROUND: bool>(
    src: &[f32],
    weights: &[f32],
    step: usize,
    mut set: impl FnMut(usize, v128),
) {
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
            let round = |v| {
                if ROUND {
                    f32x4_add(v, f32x4_splat(0.5))
                } else {
                    v
                }
            };
            set(start, round(a));
            set(start + 4, round(b));
        }
    }
}

// A 16-byte source window covers eight neighbouring bilinear samples
// at once for scales of at least one half. Out-of-range indices shuffle
// to zero. The last reduction may reach 0.45, where seven samples
// still fit a window but eight can run beyond it. Always reserve room
// to store eight bytes. The next block or tail replaces the eighth.
pub(super) struct Footprints {
    base: usize,
    indices: v128,
    weights: v128,
}
impl Footprints {
    pub(super) fn plan(x: &[super::Weights], n: usize, step: usize) -> Vec<Self> {
        if n < 16 || x.len() < 8 {
            return Vec::new();
        }
        let mut blocks = Vec::with_capacity((x.len() - 8) / step + 1);
        for start in (0..=x.len() - 8).step_by(step) {
            let span = &x[start..start + step];
            let base = span
                .iter()
                .map(|u| u.before.min(u.after))
                .min()
                .unwrap()
                .min(n - 16);
            let mut select = [255u8; 16];
            let mut weights = [0u16; 8];
            for (i, u) in span.iter().enumerate() {
                for (offset, sample) in [(i, u.before), (i + 8, u.after)] {
                    if sample < n {
                        if sample >= base + 16 {
                            return blocks;
                        }
                        select[offset] = (sample - base) as u8;
                    }
                }
                weights[i] = u.f as u16;
            }
            // Both local arrays contain sixteen bytes.
            let indices = unsafe { v128_load(select.as_ptr().cast()) };
            let weights = unsafe { v128_load(weights.as_ptr().cast()) };
            blocks.push(Self {
                base,
                indices,
                weights,
            });
        }
        blocks
    }
    #[inline]
    fn sample(&self, row: &[u8]) -> v128 {
        let src = &row[self.base..self.base + 16];
        // The checked window above has room for the entire vector.
        let q = i8x16_swizzle(unsafe { v128_load(src.as_ptr().cast()) }, self.indices);
        let a = u16x8_extend_low_u8x16(q);
        let b = u16x8_extend_high_u8x16(q);
        i16x8_add(i16x8_shl(a, 8), i16x8_mul(self.weights, i16x8_sub(b, a)))
    }
    pub(super) fn shrink(
        blocks: &[Self],
        a: &[u8],
        b: &[u8],
        row: &mut [u8],
        f: u32,
        step: usize,
    ) -> usize {
        let top = u16x8_splat((256 - f) as u16);
        let low = u16x8_splat(f as u16);
        let fixed = |x, y| u32x4_shr(i32x4_add(i32x4_add(x, y), u32x4_splat(2048)), 12);
        for (i, block) in blocks.iter().enumerate() {
            let start = step * i;
            let t = block.sample(a);
            let u = block.sample(b);
            let l = fixed(
                u32x4_extmul_low_u16x8(t, top),
                u32x4_extmul_low_u16x8(u, low),
            );
            let h = fixed(
                u32x4_extmul_high_u16x8(t, top),
                u32x4_extmul_high_u16x8(u, low),
            );
            let v = i16x8_narrow_i32x4(l, h);
            let bias = i16x8_add(u16x8_splat(8), u16x8_gt(v, u16x8_splat(2040)));
            let val = u16x8_shr(i16x8_add(v, bias), 4);
            row[start..start + 8].copy_from_slice(
                &u64x2_extract_lane::<0>(u8x16_narrow_i16x8(val, val)).to_le_bytes(),
            );
        }
        blocks.len() * step
    }
    pub(super) fn widen(blocks: &[Self], row: &[u8], dst: &mut [u16]) -> usize {
        for (out, block) in dst.as_chunks_mut::<8>().0.iter_mut().zip(blocks) {
            let val = block.sample(row);
            // The chunk holds exactly eight u16 values.
            unsafe { v128_store(out.as_mut_ptr().cast(), val) }
        }
        blocks.len() * 8
    }
}
pub(super) fn combine(a: &[u16], b: &[u16], dst: &mut [super::Pixel], f: u32) -> usize {
    let end = dst.len() / 8 * 8;
    assert!(end <= a.len() && end <= b.len());
    let weight = u16x8_splat(f as u16);
    let left = u16x8_splat((256 - f) as u16);
    let render = |mix| {
        // Fold the rounding to 4 fractional bits and the final rounding
        // into one addition. Above 2040 the final bias is 7 instead of 8.
        const HALF: u32 = 1 << 11;
        let high = u32x4_gt(mix, u32x4_splat((2041 << 12) - HALF - 1));
        let bias = v128_bitselect(
            u32x4_splat(HALF + (7 << 12)),
            u32x4_splat(HALF + (8 << 12)),
            high,
        );
        // Keep only bits 16..23, at the alpha position of each pixel.
        v128_and(u32x4_shl(u32x4_add(mix, bias), 8), u32x4_splat(0xff000000))
    };
    // Two eight-sample rows and eight output pixels fit by construction.
    unsafe {
        for i in (0..end).step_by(8) {
            let previous = v128_load(a.as_ptr().add(i).cast());
            let next = v128_load(b.as_ptr().add(i).cast());
            let lo = u32x4_add(
                u32x4_extmul_low_u16x8(previous, left),
                u32x4_extmul_low_u16x8(next, weight),
            );
            let hi = u32x4_add(
                u32x4_extmul_high_u16x8(previous, left),
                u32x4_extmul_high_u16x8(next, weight),
            );

            v128_store(dst.as_mut_ptr().add(i).cast(), render(lo));
            v128_store(dst.as_mut_ptr().add(i + 4).cast(), render(hi));
        }
    }
    end
}
