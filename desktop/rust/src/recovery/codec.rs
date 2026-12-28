//! Independently verifiable lossless blocks for document history. Paper
//! scans are usually opaque grey: keep one byte per pixel in that case.
//! Random or already compressed data falls back to the original bytes.
use anyhow::{Result, ensure};
use libdeflater::{CompressionLvl, Compressor, Decompressor};
use sha2::{Digest, Sha256};
pub(super) const CHUNK: usize = 8 * 1024 * 1024;
pub(super) const MAX_RECORD: usize = 64 * 1024 * 1024;
pub(super) fn digest(data: &[u8]) -> String {
    format!("{:x}", Sha256::digest(data))
}

const GREY: u8 = 1;
const DEFLATE: u8 = 2;
const HEADER: usize = 5;

// Accumulate differences within each block so the compiler can check
// multiple pixels at once. Stop on the first colored or translucent block.
fn opaque_gray(src: &[u8]) -> bool {
    let (bulk, tail) = src.as_chunks::<1024>();
    let (rest, bytes) = tail.as_chunks::<4>();
    bytes.is_empty()
        && bulk.iter().all(|block| {
            block
                .as_chunks::<4>()
                .0
                .iter()
                .fold(0, |bad, &[r, g, b, a]| bad | (r ^ g) | (b ^ g) | !a)
                == 0
        })
        && rest
            .iter()
            .all(|&[r, g, b, a]| a == 255 && r == g && g == b)
}

pub(super) fn pack(src: &[u8], rgba: bool) -> Vec<u8> {
    let mut gray = Vec::<u8>::new();
    let mut mode = 0;
    let input = if rgba && opaque_gray(src) {
        mode = GREY;
        gray.extend(src.as_chunks::<4>().0.iter().map(|p| p[0]));
        &gray
    } else {
        src
    };
    let mut out = vec![0; HEADER + input.len()];
    let len = if input.len() >= 256
        && let Ok(n) = Compressor::new(CompressionLvl::new(1).unwrap())
            .deflate_compress(input, &mut out[HEADER..])
    {
        mode |= DEFLATE;
        n
    } else {
        out[HEADER..].copy_from_slice(input);
        input.len()
    };
    out[0] = mode;
    out[1..HEADER].copy_from_slice(&(src.len() as u32).to_le_bytes());
    out.truncate(HEADER + len);
    out
}

pub(super) fn unpack(stored: &[u8], limit: usize) -> Result<Vec<u8>> {
    ensure!(
        stored.len() >= HEADER && stored[0] <= 3,
        "Invalid recovery block"
    );
    let gray = stored[0] & GREY != 0;
    let length = u32::from_le_bytes(stored[1..HEADER].try_into().unwrap()) as usize;
    ensure!(
        length <= limit && (!gray || length.is_multiple_of(4)),
        "Invalid recovery length"
    );
    let size = if gray { length / 4 } else { length };
    let mut raw = vec![0; length];
    if stored[0] & DEFLATE != 0 {
        let n = Decompressor::new()
            .deflate_decompress(&stored[HEADER..], &mut raw[..size])
            .map_err(|_| anyhow::anyhow!("Damaged recovery block"))?;
        ensure!(n == size, "Short recovery block");
    } else {
        ensure!(stored.len() == HEADER + size, "Damaged raw block");
        raw[..size].copy_from_slice(&stored[HEADER..]);
    }
    if gray {
        let mut end = size;
        // Expand in place from the end. The last three quarters can be
        // read and written in disjoint slices. Store a full RGBA word for
        // each gray value, then repeat with the remaining prefix.
        while end >= 32 {
            let first = end.div_ceil(4);
            let (src, dst) = raw.split_at_mut(4 * first);
            for (p, &x) in dst[..4 * (end - first)]
                .as_chunks_mut::<4>()
                .0
                .iter_mut()
                .zip(&src[first..end])
            {
                *p = (0xff00_0000 | (u32::from(x) * 0x0001_0101)).to_le_bytes();
            }
            end = first;
        }
        for i in (0..end).rev() {
            let x = raw[i];
            raw[4 * i..][..4].copy_from_slice(&[x, x, x, 255]);
        }
    }
    Ok(raw)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn gray_runs_keep_every_channel_and_tail() {
        let mut pixels = [91u8, 91, 91, 255].repeat(259);
        assert!(opaque_gray(&pixels));
        for i in 0..pixels.len() {
            pixels[i] ^= 1 << (i % 8);
            assert!(!opaque_gray(&pixels));
            pixels[i] ^= 1 << (i % 8);
        }
        for n in 0u32..=1025 {
            let original = (0..n)
                .map(|i| (i.wrapping_mul(151) ^ (i >> 3)) as u8)
                .collect::<Vec<_>>();
            let mut stored = vec![GREY];
            stored.extend_from_slice(&(n * 4).to_le_bytes());
            stored.extend_from_slice(&original);
            let restored = unpack(&stored, CHUNK).unwrap();
            assert_eq!(restored.len(), n as usize * 4);
            for (p, &x) in restored.as_chunks::<4>().0.iter().zip(&original) {
                assert_eq!(*p, [x, x, x, 255]);
            }
        }
    }

    #[test]
    fn exact_even_for_hidden_rgb_and_half_pixels() {
        for n in [0, 1, 7, 64, 1000, 65537, 1234567] {
            let grey = (0..n)
                .flat_map(|i| {
                    let v = (i as u8).wrapping_mul(13);
                    [v, v, v, 255]
                })
                .collect::<Vec<_>>();
            let encoded = pack(&grey, true);
            assert_ne!(encoded[0] & GREY, 0);
            assert_eq!(unpack(&encoded, CHUNK).unwrap(), grey);
            if n > 0 {
                let mut color = grey;
                color[n * 4 - 1] = 0;
                let encoded = pack(&color, true);
                assert_eq!(encoded[0] & GREY, 0);
                assert_eq!(unpack(&encoded, CHUNK).unwrap(), color);
                assert!(unpack(&encoded, n * 4 - 1).is_err());
                color.pop();
                assert_eq!(unpack(&pack(&color, true), CHUNK).unwrap(), color);
            }
        }
        let raw = pack(&[0x1b; 7750], false);
        for n in 0..raw.len() {
            assert!(unpack(&raw[..n], CHUNK).is_err());
        }
    }
}
