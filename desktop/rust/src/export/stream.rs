//! Parallel IDAT. Each encoder starts with the preceding 32 KiB of
//! scanlines as its LZ77 history. A sync flush closes the current block
//! on a byte boundary without terminating the stream. Only the last
//! encoder writes BFINAL, and the whole image has one Adler checksum.
use flate2::{Compress, Compression, FlushCompress, Status};
use rayon::prelude::*;

const HISTORY: usize = 32768;
const MIN: usize = 512 * 1024;
const MAX_THREADS: usize = 8;
const SYNC: &[u8] = &[0, 0, 255, 255];

fn part(input: &[u8], start: usize, len: usize, level: u32, output: &mut [u8]) -> Option<usize> {
    let data = &input[start..start + len];
    let last = start + len == input.len();
    let mut encoder = Compress::new(Compression::new(level), false);
    if start != 0 {
        encoder
            .set_dictionary(&input[start.saturating_sub(HISTORY)..start])
            .ok()?;
    }
    let before = encoder.total_in();
    let flush = if last {
        FlushCompress::Finish
    } else {
        FlushCompress::Sync
    };
    let status = encoder.compress(data, output, flush).ok()?;
    let n = encoder.total_out() as usize;
    if encoder.total_in() - before != data.len() as u64
        || n >= output.len()
        || if last {
            status != Status::StreamEnd
        } else {
            status != Status::Ok || !output[..n].ends_with(SYNC)
        }
    {
        return None;
    }
    // Lettering and solid backgrounds can be over 98% repeated data.
    // On these strips deeper matching is cheap. Keep it only if smaller.
    if level == 6 && n * 50 < len {
        let first = output[..n].to_vec();
        if let Some(smaller) = part(input, start, len, 9, &mut output[..n]) {
            return Some(smaller);
        }
        output[..n].copy_from_slice(&first);
    }
    Some(n)
}

fn stream(input: &[u8], output: &mut Vec<u8>, n: usize, level: u32) -> Option<()> {
    let span = input.len().div_ceil(n);
    let count = input.len().div_ceil(span);
    // Reserve room for incompressible data too. Store parts in disjoint
    // ranges of the final allocation and close gaps in increasing order.
    let bound = span + span / 32 + HISTORY;
    let base = output.len();
    output.extend_from_slice(&[0x78, 0x9c]);
    let first = base + 2;
    // Reserve zero-filled virtual pages without touching the unused
    // tail of every strip when an image compresses especially well.
    let mut group = vec![0; first + count * bound + 4];
    group[..first].copy_from_slice(output);
    *output = group;
    let sizes: Vec<_> = output[first..first + count * bound]
        .par_chunks_mut(bound)
        .enumerate()
        .map(|(i, out)| {
            let at = i * span;
            part(input, at, (input.len() - at).min(span), level, out)
        })
        .collect();
    let mut end = first;
    for (i, len) in sizes.into_iter().enumerate() {
        let len = len?;
        let source = first + i * bound;
        if source != end {
            output.copy_within(source..source + len, end);
        }
        end += len;
    }
    let mut check = simd_adler32::Adler32::new();
    check.write(input);
    output[end..end + 4].copy_from_slice(&check.finish().to_be_bytes());
    output.truncate(end + 4);
    if end < output.capacity() / 3 {
        // Include space for IDAT's CRC and IEND before giving the
        // small final file back to the IPC response queue.
        output.shrink_to(end + 20);
    }
    Some(())
}
pub(super) fn write(input: &[u8], output: &mut Vec<u8>) -> Option<()> {
    let start = output.len();
    if input.len() >= MIN {
        let threads = rayon::current_num_threads()
            .min(MAX_THREADS)
            .min(input.len().div_ceil(256 * 1024));
        if threads >= 2 && stream(input, output, threads, 6).is_some() {
            return Some(());
        }
        output.truncate(start);
    }
    // Small icons and machines with a single logical CPU save the cost
    // of initializing a thread group and starting new dictionaries.
    output.extend(super::deflate(
        input,
        if input.len() > MIN { 6 } else { 9 },
    )?);
    Some(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn one_stream_including_odd_splits_and_incompressible_parts() {
        for n in [2, 3, 7, 8] {
            let length = 393517;
            let mut input = vec![0u8; length];
            let mut seed = 147u32;
            for x in &mut input {
                seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
                *x = (seed >> 24) as u8;
            }
            for kind in 0..3 {
                if kind == 1 {
                    for i in HISTORY..input.len() {
                        input[i] = input[i - HISTORY + 39];
                    }
                } else if kind == 2 {
                    input.fill(0);
                }
                let mut out = b"IDAT".to_vec();
                stream(&input, &mut out, n, 6).unwrap();
                assert_eq!(&out[..4], b"IDAT");
                let mut read = vec![0; length];
                assert_eq!(
                    libdeflater::Decompressor::new()
                        .zlib_decompress(&out[4..], &mut read)
                        .unwrap(),
                    length
                );
                assert_eq!(read, input);
                let mut check = flate2::Decompress::new(true);
                assert_eq!(
                    check
                        .decompress(&out[4..], &mut read, flate2::FlushDecompress::Finish)
                        .unwrap(),
                    Status::StreamEnd
                );
                assert_eq!(check.total_in() as usize, out.len() - 4);
            }
        }
        assert!(part(&[8; 128], 0, 99, 6, &mut [0; 2]).is_none());
    }
}
