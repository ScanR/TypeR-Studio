//! Avoid sending three copies of the same grey value over the WebView
//! bridge. A block never changes the caller's image, so seeing a single
//! colour or transparency late in a page can fall back to RGBA safely.
use super::pixels::{self, Pixel};

fn channel_count(input: &[Pixel]) -> usize {
    let mut same = 0;
    let mut alpha = u8::MAX;
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    let input = {
        use core::arch::wasm32::*;
        let (body, tail) = input.as_chunks::<4>();
        let mut delta = i32x4_splat(0);
        let mut opacity = i32x4_splat(-1);
        for values in body {
            let v = vector(values);
            let gb = u32x4_shr(v, 8);
            delta = v128_or(delta, v128_xor(v, gb));
            opacity = v128_and(opacity, v);
        }
        same |= v128_any_true(v128_and(delta, u32x4_splat(0xffff))) as u8;
        if !i32x4_all_true(i32x4_eq(u32x4_shr(opacity, 24), i32x4_splat(255))) {
            alpha = 0;
        }
        tail
    };
    for &[r, g, b, a] in input {
        same |= (r ^ g) | (g ^ b);
        alpha &= a;
    }
    1 + 2 * usize::from(same != 0) + usize::from(alpha != 255)
}

#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
fn vector(p: &[Pixel; 4]) -> core::arch::wasm32::v128 {
    let [a, b, c, d] = p.map(u32::from_le_bytes);
    core::arch::wasm32::u32x4(a, b, c, d)
}
#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
fn store(dst: &mut [u8], v: core::arch::wasm32::v128) {
    use core::arch::wasm32::*;
    dst[..8].copy_from_slice(&u64x2_extract_lane::<0>(v).to_le_bytes());
    dst[8..16].copy_from_slice(&u64x2_extract_lane::<1>(v).to_le_bytes());
}

// Once the first strip has chosen the output format, validate and pack
// subsequent strips in one pass. A failure only invalidates the staging
// buffer. The caller can still send the original RGBA image unchanged.
#[inline]
fn pack<const N: usize>(input: &[Pixel], out: &mut [u8]) -> bool {
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    let (input, out) = {
        use core::arch::wasm32::*;
        let (body, tail) = input.as_chunks::<16>();
        let mut delta = i32x4_splat(0);
        let white = i32x4_splat(-1);
        let mut opaque = white;
        for (src, dst) in body.iter().zip(out.chunks_exact_mut(16 * N)) {
            let [a, b, c, d] = src.as_chunks::<4>().0 else {
                unreachable!()
            };
            let [a, b, c, d] = [a, b, c, d].map(vector);
            if N <= 2 {
                // The replicated red channel and an opaque alpha must be
                // identical to the whole pixel for a single-channel scan.
                let colour = |v| {
                    if N == 1 {
                        v128_xor(
                            v,
                            i8x16_shuffle::<0, 0, 0, 16, 4, 4, 4, 16, 8, 8, 8, 16, 12, 12, 12, 16>(
                                v, white,
                            ),
                        )
                    } else {
                        v128_xor(v, u32x4_shr(v, 8))
                    }
                };
                delta = v128_or(
                    delta,
                    v128_or(v128_or(colour(a), colour(b)), v128_or(colour(c), colour(d))),
                );
            }
            if N == 3 {
                opaque = v128_and(opaque, v128_and(v128_and(a, b), v128_and(c, d)));
            }
            if N == 1 {
                let lo =
                    i8x16_shuffle::<0, 4, 8, 12, 16, 20, 24, 28, 0, 4, 8, 12, 16, 20, 24, 28>(a, b);
                let hi =
                    i8x16_shuffle::<0, 4, 8, 12, 16, 20, 24, 28, 0, 4, 8, 12, 16, 20, 24, 28>(c, d);
                store(dst, i64x2_shuffle::<0, 2>(lo, hi));
            } else if N == 2 {
                store(
                    dst,
                    i8x16_shuffle::<0, 3, 4, 7, 8, 11, 12, 15, 16, 19, 20, 23, 24, 27, 28, 31>(
                        a, b,
                    ),
                );
                store(
                    &mut dst[16..],
                    i8x16_shuffle::<0, 3, 4, 7, 8, 11, 12, 15, 16, 19, 20, 23, 24, 27, 28, 31>(
                        c, d,
                    ),
                );
            } else {
                store(
                    dst,
                    i8x16_shuffle::<0, 1, 2, 4, 5, 6, 8, 9, 10, 12, 13, 14, 16, 17, 18, 20>(a, b),
                );
                store(
                    &mut dst[16..],
                    i8x16_shuffle::<5, 6, 8, 9, 10, 12, 13, 14, 16, 17, 18, 20, 21, 22, 24, 25>(
                        b, c,
                    ),
                );
                store(
                    &mut dst[32..],
                    i8x16_shuffle::<10, 12, 13, 14, 16, 17, 18, 20, 21, 22, 24, 25, 26, 28, 29, 30>(
                        c, d,
                    ),
                );
            }
        }
        if (N == 1 && v128_any_true(delta))
            || (N == 2 && v128_any_true(v128_and(delta, u32x4_splat(0xffff))))
            || (N == 3 && !i32x4_all_true(i32x4_eq(u32x4_shr(opaque, 24), i32x4_splat(255))))
        {
            return false;
        }
        (tail, &mut out[body.len() * 16 * N..])
    };
    for (p, dst) in input.iter().zip(out.as_chunks_mut::<N>().0) {
        if (N <= 2 && (p[0] != p[1] || p[1] != p[2])) || (N != 2 && p[3] != 255) {
            return false;
        }
        if N == 2 {
            dst[0] = p[0];
            dst[1] = p[3];
        } else {
            dst.copy_from_slice(&p[..N]);
        }
    }
    true
}
fn encode(input: &[Pixel], out: &mut [u8], requested: usize) -> usize {
    let channels = if requested == 0 {
        channel_count(input)
    } else {
        requested
    };
    if channels == 0 || channels > 3 || out.len() / channels < input.len() {
        return 0;
    }
    let valid = match channels {
        1 => pack::<1>(input, out),
        2 => pack::<2>(input, out),
        _ => pack::<3>(input, out),
    };
    if valid { channels } else { 0 }
}
// A document can stay in Grayscale when the visible colour spread is
// smaller than the editor's tolerance. A transparent coloured pixel is
// harmless even when its straight RGB channels differ considerably.
fn has_colour(input: &[Pixel], levels: u8) -> bool {
    let threshold = u16::from(levels) * 255;
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    let input = {
        use core::arch::wasm32::*;
        let (body, tail) = input.as_chunks::<4>();
        let mask = u32x4_splat(255);
        let limit = u32x4_splat(u32::from(threshold));
        for values in body {
            let rgba = vector(values);
            let gb = u32x4_shr(rgba, 8);
            let ba = u32x4_shr(gb, 8);
            let high = u8x16_max(rgba, u8x16_max(gb, ba));
            let low = u8x16_min(rgba, u8x16_min(gb, ba));
            let delta = v128_and(u8x16_sub(high, low), mask);
            let score = i32x4_mul(delta, u32x4_shr(rgba, 24));
            if v128_any_true(u32x4_ge(score, limit)) {
                return true;
            }
        }
        tail
    };
    input.iter().any(|&[r, g, b, a]| {
        u16::from(r.max(g).max(b) - r.min(g).min(b)) * u16::from(a) >= threshold
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn transfer_colour(count: usize, levels: u8) -> bool {
    pixels::with(|p| {
        p.src
            .get(..count)
            .is_none_or(|input| has_colour(input, levels))
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn transfer_pack(count: usize, requested: usize) -> usize {
    pixels::with(|p| {
        if count == 0 || count > p.src.len() {
            return 0;
        }
        encode(&p.src[..count], p.dst.as_flattened_mut(), requested)
    })
}
#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
fn load(input: &[u8]) -> core::arch::wasm32::v128 {
    core::arch::wasm32::u64x2(
        u64::from_le_bytes(input[..8].try_into().unwrap()),
        u64::from_le_bytes(input[8..16].try_into().unwrap()),
    )
}
fn unpack<const N: usize>(input: &[u8], out: &mut [Pixel]) {
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    let (input, out) = {
        use core::arch::wasm32::*;
        let (body, tail) = out.as_chunks_mut::<16>();
        for (src, dst) in input.chunks_exact(16 * N).zip(&mut *body) {
            let rgba = dst.as_flattened_mut();
            let a = load(src);
            let white = i32x4_splat(-1);
            if N == 1 {
                store(
                    rgba,
                    i8x16_shuffle::<0, 0, 0, 16, 1, 1, 1, 16, 2, 2, 2, 16, 3, 3, 3, 16>(a, white),
                );
                store(
                    &mut rgba[16..],
                    i8x16_shuffle::<4, 4, 4, 16, 5, 5, 5, 16, 6, 6, 6, 16, 7, 7, 7, 16>(a, white),
                );
                store(
                    &mut rgba[32..],
                    i8x16_shuffle::<8, 8, 8, 16, 9, 9, 9, 16, 10, 10, 10, 16, 11, 11, 11, 16>(
                        a, white,
                    ),
                );
                store(
                    &mut rgba[48..],
                    i8x16_shuffle::<12, 12, 12, 16, 13, 13, 13, 16, 14, 14, 14, 16, 15, 15, 15, 16>(
                        a, white,
                    ),
                );
            } else if N == 2 {
                for (i, p) in [a, load(&src[16..])].into_iter().enumerate() {
                    store(
                        &mut rgba[i * 32..],
                        i8x16_shuffle::<0, 0, 0, 1, 2, 2, 2, 3, 4, 4, 4, 5, 6, 6, 6, 7>(p, p),
                    );
                    store(
                        &mut rgba[i * 32 + 16..],
                        i8x16_shuffle::<8, 8, 8, 9, 10, 10, 10, 11, 12, 12, 12, 13, 14, 14, 14, 15>(
                            p, p,
                        ),
                    );
                }
            } else {
                for i in 0..3 {
                    store(
                        &mut rgba[i * 16..],
                        i8x16_shuffle::<0, 1, 2, 16, 3, 4, 5, 16, 6, 7, 8, 16, 9, 10, 11, 16>(
                            load(&src[i * 12..]),
                            white,
                        ),
                    );
                }
                store(
                    &mut rgba[48..],
                    i8x16_shuffle::<4, 5, 6, 16, 7, 8, 9, 16, 10, 11, 12, 16, 13, 14, 15, 16>(
                        load(&src[32..]),
                        white,
                    ),
                );
            }
        }
        (&input[body.len() * 16 * N..], tail)
    };
    for (p, dst) in input.as_chunks::<N>().0.iter().zip(out) {
        *dst = if N == 1 {
            [p[0], p[0], p[0], 255]
        } else if N == 2 {
            [p[0], p[0], p[0], p[1]]
        } else {
            [p[0], p[1], p[2], 255]
        };
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn transfer_unpack(count: usize, channels: usize) -> bool {
    pixels::with(|p| {
        if count == 0 || count > p.src.len() || count > p.dst.len() {
            return false;
        }
        let data = p.src[..count].as_flattened();
        let out = &mut p.dst[..count];
        match channels {
            1 => unpack::<1>(data, out),
            2 => unpack::<2>(data, out),
            3 => unpack::<3>(data, out),
            _ => return false,
        }
        true
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn visible_colour_threshold_matches_every_spread_and_opacity() {
        for spread in 0..=255u8 {
            for alpha in 0..=255u8 {
                let middle = spread / 2;
                let minimum = alpha.min(255 - spread);
                for levels in [1u8, 3, 7, 128, 255] {
                    let expected = u16::from(spread) * u16::from(alpha) >= u16::from(levels) * 255;
                    let pixel = [minimum, middle + minimum, spread + minimum, alpha];
                    assert_eq!(has_colour(&[pixel], levels), expected);
                }
            }
        }
    }
    #[test]
    fn later_strips_accept_fewer_channels_and_reject_late_colour_or_alpha() {
        let gray = [62, 62, 62, 255];
        let mut strip = vec![gray; 65_536];
        let mut out = vec![0; strip.len() * 3];
        assert_eq!(encode(&strip, &mut out, 2), 2);
        assert!(
            out[..2 * strip.len()]
                .as_chunks::<2>()
                .0
                .iter()
                .all(|p| *p == [62, 255])
        );
        assert_eq!(encode(&strip, &mut out, 3), 3);
        assert!(out.as_chunks::<3>().0.iter().all(|p| *p == [62, 62, 62]));
        let p = strip.len() - 1;
        for c in 0..4 {
            strip[p][c] ^= 1;
            assert_eq!(encode(&strip, &mut out, 1), 0);
            assert_eq!(encode(&strip, &mut out, 2), if c == 3 { 2 } else { 0 });
            assert_eq!(encode(&strip, &mut out, 3), if c == 3 { 0 } else { 3 });
            strip[p] = gray;
        }
    }

    #[test]
    fn channels_are_valid_for_every_pixel_in_a_block() {
        let mut pixels = vec![[157, 157, 157, 255]; 129];
        let mut out = vec![0; 4 * pixels.len()];
        for i in 0..pixels.len() {
            let v = i as u8;
            pixels[i] = [v, v, v, 255];
            assert_eq!(encode(&pixels, &mut out, 0), 1);
            assert_eq!(out[i], v);
            pixels[i][3] = i as u8;
            assert_eq!(encode(&pixels, &mut out, 1), 0);
            assert_eq!(encode(&pixels, &mut out, 0), 2);
            assert_eq!(&out[2 * i..2 * i + 2], &[v, v]);
            pixels[i][2] = v.wrapping_add(1);
            for channels in 0..=4 {
                assert_eq!(encode(&pixels, &mut out, channels), 0);
            }
            pixels[i][3] = 255;
            assert_eq!(encode(&pixels, &mut out, 0), 3);
            assert_eq!(&out[3 * i..3 * i + 3], &[v, v, v + 1]);
            assert_eq!(encode(&pixels, &mut out, 2), 0);
            pixels[i][2] = v;
        }
    }
}
