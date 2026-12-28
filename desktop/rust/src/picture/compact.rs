//! Compact opaque scans to Y or RGB and monochrome cutouts to YA.
//! Test the original colours even where the alpha is zero. Hidden colour
//! must survive a PSD round-trip, and the renderer can use the byte values.
use super::HEAD;

pub(super) fn compact_rgba(mut packet: Vec<u8>) -> Vec<u8> {
    let body = &mut packet[HEAD..];
    if body.len() < 262144 * 4 || !body.len().is_multiple_of(4) {
        return packet;
    }
    let count = body.len() / 4;
    let channels = reduce(body);
    if channels < 4 {
        packet.truncate(HEAD + count * channels);
        packet.shrink_to_fit();
    }
    packet
}

// Deinterleaved loads and interleaved stores can compact straight into
// the input. Avoid a thread-pool round trip and the second pass to close
// the gaps between blocks. Each store ends before the next unread pixel.
#[cfg(all(target_arch = "aarch64", target_feature = "neon"))]
fn reduce(body: &mut [u8]) -> usize {
    use std::arch::aarch64::*;
    let (packs, tail) = body.as_chunks::<1024>();
    let (mut solid, mut gray) = (true, true);
    for chunk in packs {
        // SAFETY: Each input group has 16 complete, byte-aligned RGBA pixels.
        unsafe {
            let mut opaque = vdupq_n_u8(255);
            let mut diff = vdupq_n_u8(0);
            for group in chunk.as_chunks::<64>().0 {
                let uint8x16x4_t(r, g, b, a) = vld4q_u8(group.as_ptr());
                opaque = vandq_u8(opaque, a);
                diff = vorrq_u8(diff, vorrq_u8(veorq_u8(r, g), veorq_u8(b, g)));
            }
            solid &= vminvq_u8(opaque) == 255;
            gray &= vmaxvq_u8(diff) == 0;
        }
        if !gray && !solid {
            return 4;
        }
    }
    for &[r, g, b, a] in tail.as_chunks::<4>().0 {
        solid &= a == 255;
        gray &= r == g && g == b;
    }
    match (solid, gray) {
        (true, true) => shrink::<1>(body),
        (false, true) => shrink::<2>(body),
        (true, false) => shrink::<3>(body),
        (false, false) => 4,
    }
}

#[cfg(all(target_arch = "aarch64", target_feature = "neon"))]
fn shrink<const N: usize>(body: &mut [u8]) -> usize {
    use std::arch::aarch64::*;
    let count = body.len() / 4;
    let bulk = count & !15;
    for start in (0..bulk).step_by(16) {
        // SAFETY: start+16 <= count. Read all 64 bytes before writing
        // N*16 (16, 32 or 48) bytes in the original allocation. A byte
        // pointer requires no additional alignment.
        unsafe {
            let uint8x16x4_t(r, g, b, a) = vld4q_u8(body.as_ptr().add(4 * start));
            let out = body.as_mut_ptr().add(N * start);
            match N {
                1 => vst1q_u8(out, r),
                2 => vst2q_u8(out, uint8x16x2_t(r, a)),
                3 => vst3q_u8(out, uint8x16x3_t(r, g, b)),
                _ => unreachable!(),
            }
        }
    }
    for i in bulk..count {
        let [r, g, b, a] = body[4 * i..4 * i + 4].try_into().unwrap();
        let start = N * i;
        body[start] = r;
        if N == 2 {
            body[start + 1] = a;
        }
        if N == 3 {
            body[start + 1] = g;
            body[start + 2] = b;
        }
    }
    N
}

#[cfg(not(all(target_arch = "aarch64", target_feature = "neon")))]
fn reduce(body: &mut [u8]) -> usize {
    use rayon::prelude::*;
    const BLOCK: usize = 16 * 1024;
    let pixels = body.as_chunks::<4>().0;
    let count = pixels.len();
    // The first blocks settle most cutouts and colour covers.
    let gray = |part: &[[u8; 4]]| part.iter().all(|p| p[0] == p[1] && p[1] == p[2]);
    let solid = |part: &[[u8; 4]]| part.iter().fold(255, |a, p| a & p[3]) == 255;
    let channels = match (
        pixels.par_chunks(BLOCK).all(solid),
        pixels.par_chunks(BLOCK).all(gray),
    ) {
        (true, true) => 1,
        (false, true) => 2,
        (true, false) => 3,
        (false, false) => return 4,
    };
    // Whole rows are not needed here. Pack independent blocks, then close
    // the gaps in the same allocation.
    body.par_chunks_mut(4 * BLOCK).for_each(|block| {
        for i in 0..block.len() / 4 {
            let [r, g, b, a] = block[4 * i..4 * i + 4].try_into().unwrap();
            let start = i * channels;
            block[start] = r;
            if channels == 2 {
                block[start + 1] = a;
            }
            if channels == 3 {
                block[start + 1] = g;
                block[start + 2] = b;
            }
        }
    });
    for (i, start) in (0..count).step_by(BLOCK).enumerate().skip(1) {
        let size = BLOCK.min(count - start);
        body.copy_within(
            i * 4 * BLOCK..i * 4 * BLOCK + size * channels,
            start * channels,
        );
    }
    channels
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_remove_redundant_channels() {
        // Include the first SIMD group, every tail, a partial proof block,
        // and a distinguishing pixel at the very end.
        for len in [
            262143usize,
            262144,
            262145,
            262158,
            262159,
            262160,
            262401,
            278537,
        ] {
            for n in 1usize..=4 {
                let mut src = vec![0x6a; HEAD];
                let mut expected = src.clone();
                for i in 0..len {
                    let x = (i * 67) as u8;
                    let a = if i + 1 == len && (n == 2 || n == 4) {
                        0
                    } else {
                        255
                    };
                    let g = if i + 1 == len && n >= 3 { !x } else { x };
                    let pixel = [x, g, x, a];
                    src.extend_from_slice(&pixel);
                    if len < 262144 || n == 4 {
                        expected.extend_from_slice(&pixel);
                    } else if n == 2 {
                        expected.extend_from_slice(&[x, a]);
                    } else {
                        expected.extend_from_slice(&pixel[..n]);
                    }
                }
                let actual = compact_rgba(src);
                assert_eq!(actual.len(), expected.len());
                assert!(actual == expected, "{n} channels, {len} pixels");
            }
        }
    }
    #[test]
    fn pack_all_tail_lengths_and_mixed_channels() {
        for n in 1usize..=4 {
            for extra in 0..=15 {
                let count = 512 + extra;
                let mut pixels = vec![0u8; count * 4];
                let mut expected = Vec::new();
                for (i, p) in pixels.as_chunks_mut::<4>().0.iter_mut().enumerate() {
                    let x = (i * 93) as u8;
                    let g = if n >= 3 && i % 13 == 2 { !x } else { x };
                    let b = if n >= 3 && i % 7 == 6 { x ^ 8 } else { x };
                    let a = if n.is_multiple_of(2) {
                        (i * 9) as u8
                    } else {
                        255
                    };
                    *p = [x, g, b, a];
                    if n == 2 {
                        expected.extend_from_slice(&[x, a]);
                    } else {
                        expected.extend_from_slice(&p[..n]);
                    }
                }
                assert_eq!(reduce(&mut pixels), n);
                assert_eq!(&pixels[..count * n], expected);
            }
        }
    }
}
