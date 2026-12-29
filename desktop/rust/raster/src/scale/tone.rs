//! Auto-detect moiré after scaling a page. An edge in the artwork is
//! excluded by the 5-by-5 flatness test, even near adjacent text.
//! Only the twelve lines needed by a row of tiles are retained.
use crate::pixels::{self, Pixel};

const TILE: usize = 8;
const LINES: usize = TILE + 4;

// Hundredths of a grey level (0..=25500) fit in u16. Vector loads use
// exactly four adjacent (half, plain) pairs in canvas order.
#[derive(Clone, Copy, Default)]
#[repr(C)]
struct Sample {
    small: u16,
    plain: u16,
}

fn grey(p: Pixel) -> u16 {
    30 * u16::from(p[0]) + 59 * u16::from(p[1]) + 11 * u16::from(p[2])
}

// The web detector stores each grey in a Float32Array, then computes
// differences and sums in double precision. That quantization cannot span
// a hundredth, even for nine pixels. Keep it at the strict boundaries.
fn sample(x: u16) -> f64 {
    f64::from(f32::from(x) / 100.)
}
fn exceeds(lo: u16, hi: u16, limit: u16) -> bool {
    let d = hi - lo;
    d > limit || d == limit && sample(hi) - sample(lo) > f64::from(limit / 100)
}

fn convert(output: &mut [Sample], small: &[Pixel], plain: &[Pixel]) {
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    let start = convert_groups(
        output.as_chunks_mut::<4>().0,
        small.as_chunks::<4>().0,
        plain.as_chunks::<4>().0,
    );
    #[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
    let start = 0;
    for i in start..output.len() {
        output[i] = Sample {
            small: grey(small[i]),
            plain: grey(plain[i]),
        };
    }
}

#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
fn convert_groups(output: &mut [[Sample; 4]], small: &[[Pixel; 4]], plain: &[[Pixel; 4]]) -> usize {
    use core::arch::wasm32::*;
    // Adjacent lanes contain one pair of samples.
    #[inline(always)]
    fn pack(p: v128, q: v128) -> v128 {
        let r = i8x16_shuffle::<0, 16, 4, 20, 8, 24, 12, 28, 0, 16, 4, 20, 8, 24, 12, 28>(p, q);
        let g = i8x16_shuffle::<1, 17, 5, 21, 9, 25, 13, 29, 1, 17, 5, 21, 9, 25, 13, 29>(p, q);
        let b = i8x16_shuffle::<2, 18, 6, 22, 10, 26, 14, 30, 2, 18, 6, 22, 10, 26, 14, 30>(p, q);
        let scale = |v, c| u16x8_extmul_low_u8x16(v, u8x16_splat(c));
        u16x8_add(u16x8_add(scale(r, 30), scale(g, 59)), scale(b, 11))
    }
    for ((a, b), dst) in small.iter().zip(plain).zip(output.iter_mut()) {
        // SAFETY: all three chunks contain exactly four 4-byte values.
        // WebAssembly accepts unaligned loads and stores.
        unsafe {
            let values = pack(v128_load(a.as_ptr().cast()), v128_load(b.as_ptr().cast()));
            v128_store(dst.as_mut_ptr().cast(), values);
        }
    }
    output.len() * 4
}

// If every pair differs by less than ten levels, the local mean
// cannot shift by twelve and the range cannot grow from twelve to more
// than thirty-two. Include the border visited by the 3x3 neighbourhood.
// At exactly ten, let affected() make the final decision.
fn differs(lines: &[Sample], w: usize, left: usize) -> bool {
    for j in 1..LINES - 1 {
        let at = j * w + left + 1;
        let row = &lines[at..at + TILE + 2];
        #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
        {
            use core::arch::wasm32::*;
            const {
                assert!(TILE == 8);
            }
            // SAFETY: each row contains TILE + 2 pairs. The two
            // unaligned reads span exactly the first eight of them.
            let (a, b) = unsafe {
                (
                    v128_load(row.as_ptr().cast()),
                    v128_load(row.as_ptr().add(4).cast()),
                )
            };
            let x = i16x8_shuffle::<0, 2, 4, 6, 8, 10, 12, 14>(a, b);
            let y = i16x8_shuffle::<1, 3, 5, 7, 9, 11, 13, 15>(a, b);
            if v128_any_true(i16x8_ge(i16x8_abs(i16x8_sub(x, y)), i16x8_splat(1000)))
                || row[8..].iter().any(|s| s.small.abs_diff(s.plain) >= 1000)
            {
                return true;
            }
        }
        #[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
        if row.iter().any(|s| s.small.abs_diff(s.plain) >= 1000) {
            return true;
        }
    }
    false
}

fn affected(lines: &[Sample], w: usize, x: usize, y: usize) -> bool {
    let (mut lo, mut hi) = (25500u16, 0u16);
    for j in y..y + 5 {
        for p in &lines[j * w + x..j * w + x + 5] {
            lo = lo.min(p.small);
            hi = hi.max(p.small);
            if hi - lo > 1200 {
                return false;
            }
        }
    }
    if exceeds(lo, hi, 1200) {
        return false;
    }
    let (mut a, mut b) = (0u32, 0u32);
    let (mut lo, mut hi) = (25500u16, 0u16);
    for j in y + 1..y + 4 {
        for p in &lines[j * w + x + 1..j * w + x + 4] {
            a += u32::from(p.small);
            b += u32::from(p.plain);
            lo = lo.min(p.plain);
            hi = hi.max(p.plain);
        }
    }
    let d = a.abs_diff(b);
    if d > 10800 || exceeds(lo, hi, 3200) {
        return true;
    }
    if d != 10800 {
        return false;
    }
    // Only the exact tie needs the original Float32 samples.
    let (mut sa, mut sb) = (0., 0.);
    for j in y + 1..y + 4 {
        for p in &lines[j * w + x + 1..j * w + x + 4] {
            sa += sample(p.small);
            sb += sample(p.plain);
        }
    }
    (sa - sb).abs() > 108.
}
fn tile(lines: &[Sample], w: usize, left: usize) -> bool {
    if !differs(lines, w, left) {
        return false;
    }
    let mut count = 0;
    for y in 0..TILE {
        for x in left..left + TILE {
            count += usize::from(affected(lines, w, x, y));
            if count >= TILE * TILE / 2 {
                return true;
            }
        }
        if count + (TILE - 1 - y) * TILE < TILE * TILE / 2 {
            return false;
        }
    }
    false
}

fn detect(small: &[Pixel], plain: &[Pixel], w: usize, h: usize) -> bool {
    if w < LINES || h < LINES {
        return false;
    }
    let across = (w - 4) / TILE;
    let down = (h - 4) / TILE;
    let need = (across * down).div_ceil(1000).max(3);
    let mut found = 0;
    let mut lines = vec![Sample::default(); w * LINES];
    for ty in 0..down {
        let page = ty * TILE * w;
        let start = if ty == 0 {
            0
        } else {
            lines.copy_within(w * TILE.., 0);
            w * 4
        };
        convert(
            &mut lines[start..],
            &small[page + start..],
            &plain[page + start..],
        );
        for tx in 0..across {
            found += usize::from(tile(&lines, w, tx * TILE));
            if found >= need {
                return true;
            }
        }
    }
    false
}

#[unsafe(no_mangle)]
pub extern "C" fn screen_detect(w: usize, h: usize) -> i32 {
    pixels::with(|p| {
        if crate::area(w, h) != Some(p.src.len()) || p.src.len() != p.dst.len() || w > 60000 {
            return -1;
        }
        i32::from(detect(&p.src, &p.dst, w, h))
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn integer_greys_reproduce_the_web_luma_and_threshold_ties() {
        for r in 0u8..=255 {
            for g in 0u8..=255 {
                for b in 0u8..=255 {
                    let web =
                        (0.30 * f64::from(r) + 0.59 * f64::from(g) + 0.11 * f64::from(b)) as f32;
                    assert_eq!(sample(grey([r, g, b, 0])), f64::from(web));
                }
            }
        }
        // The same threshold can round in either direction.
        for limit in [1200u16, 3200] {
            let mut sides = [0; 2];
            for v in 0..=25500 - limit {
                for d in [limit - 1, limit, limit + 1] {
                    if v + d > 25500 {
                        continue;
                    }
                    let value = sample(v + d) - sample(v) > f64::from(limit / 100);
                    assert_eq!(exceeds(v, v + d, limit), value);
                    if d == limit {
                        sides[value as usize] += 1;
                    }
                }
            }
            assert!(sides.iter().all(|&count| count > 0));
        }
    }

    #[test]
    fn threshold_is_strict_and_one_or_two_small_marks_are_not_a_screen() {
        let (w, h) = (28, 12);
        let a = vec![[100; 4]; w * h];
        let mut b = vec![[112; 4]; w * h];
        assert!(!detect(&a, &b, w, h));
        b[..].fill([113; 4]);
        assert!(detect(&a, &b, w, h));
        for row in b.chunks_exact_mut(w) {
            row[17..].fill([100; 4]);
        }
        assert!(!detect(&a, &b, w, h));
    }
}
