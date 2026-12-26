//! Independent, bounded per-channel PSD/PSB layer decoder. Returns
//! interleaved pixels in native-endian form for ImageData, Uint16Array and
//! Float32Array. Keep compressed slices untouched for the next save.
use crate::packbits;
use libdeflater::Decompressor;
use rayon::prelude::*;
use std::borrow::Cow;

#[derive(Clone, Copy)]
pub struct Channel<'a> {
    pub plane: usize,
    pub compression: u8,
    pub data: &'a [u8],
}

#[derive(Clone, Copy)]
pub struct Image {
    pub width: usize,
    pub height: usize,
    pub bytes: usize,
    pub gray: bool,
    pub large: bool,
}
impl Image {
    pub fn byte_len(self) -> Option<usize> {
        if self.width == 0
            || self.height == 0
            || self.width > 300000
            || self.height > 300000
            || !matches!(self.bytes, 1 | 2 | 4)
        {
            return None;
        }
        self.width
            .checked_mul(self.height)?
            .checked_mul(4 * self.bytes)
            .filter(|n| *n <= 128 * 1024 * 1024)
    }
    fn unpack<'a>(self, channel: Channel<'a>) -> Option<Cow<'a, [u8]>> {
        let n = self.byte_len()? / 4;
        let row = self.width * self.bytes;
        let data = channel.data;
        match channel.compression {
            0 => (data.len() == n).then_some(Cow::Borrowed(data)),
            1 => {
                let word = if self.large { 4 } else { 2 };
                let (lengths, compressed) = data.split_at_checked(self.height * word)?;
                let pixels = unpack_rows(lengths, compressed, word, self.height, row)?;
                Some(Cow::Owned(pixels))
            }
            2 | 3 => {
                let mut pixels = vec![0; n];
                if Decompressor::new()
                    .zlib_decompress(data, &mut pixels)
                    .ok()?
                    != n
                {
                    return None;
                }
                if channel.compression == 3 {
                    pixels
                        .par_chunks_mut(row)
                        .with_min_len((65536 / row).max(1))
                        .for_each(|line| {
                            if self.bytes == 2 {
                                let mut value = 0u16;
                                for p in line.as_chunks_mut::<2>().0 {
                                    value = value.wrapping_add(u16::from_be_bytes([p[0], p[1]]));
                                    p.copy_from_slice(&value.to_be_bytes());
                                }
                            } else {
                                let mut value = 0u8;
                                for x in line {
                                    value = value.wrapping_add(*x);
                                    *x = value;
                                }
                            }
                        });
                }
                Some(Cow::Owned(pixels))
            }
            _ => None,
        }
    }

    // Flattened PSDs keep all row lengths together, followed by all
    // planes. Decode directly from the shared table, without moving
    // each compressed row into a separate channel allocation.
    pub fn merged(self, source: &[u8], count: usize, alpha: bool) -> Option<Vec<u8>> {
        let size = self.byte_len()?;
        let colors = if self.gray { 1 } else { 3 };
        let needed = colors + usize::from(alpha);
        if count < needed || count > 56 {
            return None;
        }
        let (mode, data) = source.split_at_checked(2)?;
        let mode = u16::from_be_bytes(mode.try_into().ok()?);
        let unit = size / 4;
        let mut output = vec![0; size];
        let number = |i: usize| if i == colors { 3 } else { i };
        match mode {
            0 | 2 => {
                let mut raw;
                let planes = if mode == 0 {
                    data.get(..unit.checked_mul(needed)?)?
                } else {
                    let n = unit.checked_mul(count)?;
                    if n > 128 * 1024 * 1024 {
                        return None;
                    }
                    raw = vec![0; n];
                    if Decompressor::new().zlib_decompress(data, &mut raw).ok()? != n {
                        return None;
                    }
                    &raw[..unit * needed]
                };
                let channels: Vec<_> = planes
                    .chunks_exact(unit)
                    .enumerate()
                    .map(|(i, data)| Channel {
                        plane: number(i),
                        compression: 0,
                        data,
                    })
                    .collect();
                self.decode(&channels, &mut output)?;
            }
            1 => {
                let word = if self.large { 4 } else { 2 };
                let (table, stream) = data.split_at_checked(self.height * word * count)?;
                let pixels = unpack_rows(
                    table,
                    stream,
                    word,
                    self.height * needed,
                    self.width * self.bytes,
                )?;
                let channels: Vec<_> = pixels
                    .chunks_exact(unit)
                    .enumerate()
                    .map(|(i, data)| Channel {
                        plane: number(i),
                        compression: 0,
                        data,
                    })
                    .collect();
                self.decode(&channels, &mut output)?;
            }
            _ => return None,
        }
        Some(output)
    }
    pub fn decode(self, channels: &[Channel<'_>], dest: &mut [u8]) -> Option<()> {
        if dest.len() != self.byte_len()? || channels.is_empty() || channels.len() > 4 {
            return None;
        }
        let mut present = [false; 4];
        for channel in channels {
            if channel.plane >= 4 || present[channel.plane] {
                return None;
            }
            present[channel.plane] = true;
        }
        if !(present[0] && (self.gray || (present[1] && present[2]))) {
            return None;
        }
        let decoded: Option<Vec<_>> = channels.par_iter().map(|&ch| self.unpack(ch)).collect();
        let data = decoded?;
        let mut planes = [&[][..]; 4];
        let mut planar = [false; 4];
        for (ch, samples) in channels.iter().zip(&data) {
            planes[ch.plane] = samples;
            planar[ch.plane] = ch.compression == 3 && self.bytes == 4;
        }
        if self.gray {
            planes[1] = planes[0];
            planes[2] = planes[0];
            planar[1] = planar[0];
            planar[2] = planar[0];
        }
        let [red, green, blue, alpha] = planes;
        if self.bytes == 1 {
            dest.par_chunks_mut(64 * 1024)
                .enumerate()
                .for_each(|(piece, chunk)| {
                    let base = piece * (64 * 1024 / 4);
                    let n = chunk.len() / 4;
                    let r = &red[base..base + n];
                    let g = &green[base..base + n];
                    let b = &blue[base..base + n];
                    if alpha.is_empty() {
                        for (i, p) in chunk.as_chunks_mut::<4>().0.iter_mut().enumerate() {
                            p.copy_from_slice(&[r[i], g[i], b[i], 255]);
                        }
                    } else {
                        let a = &alpha[base..base + n];
                        for (i, p) in chunk.as_chunks_mut::<4>().0.iter_mut().enumerate() {
                            p.copy_from_slice(&[r[i], g[i], b[i], a[i]]);
                        }
                    }
                });
        } else {
            let width = self.width;
            let unit = self.bytes;
            let row = unit * width;
            dest.par_chunks_mut(4 * row)
                .enumerate()
                .with_min_len((16384 / row).max(1))
                .for_each(|(y, dst)| {
                    for (plane, bytes) in planes.iter().enumerate() {
                        if bytes.is_empty() {
                            let white = if unit == 2 {
                                u32::MAX
                            } else {
                                f32::to_bits(1.)
                            };
                            for p in dst.chunks_exact_mut(4 * unit) {
                                p[3 * unit..].copy_from_slice(&white.to_ne_bytes()[..unit]);
                            }
                            continue;
                        }
                        let src = &bytes[y * row..(y + 1) * row];
                        for (x, p) in dst.chunks_exact_mut(4 * unit).enumerate() {
                            let target = &mut p[plane * unit..(plane + 1) * unit];
                            if unit == 2 {
                                target.copy_from_slice(
                                    &u16::from_be_bytes([src[x * 2], src[x * 2 + 1]]).to_ne_bytes(),
                                );
                            } else {
                                // Predicted 32-bit rows are four byte planes,
                                // delta coded across byte-plane boundaries.
                                let v = if planar[plane] {
                                    [
                                        src[x],
                                        src[x + width],
                                        src[x + 2 * width],
                                        src[x + 3 * width],
                                    ]
                                } else {
                                    [src[x * 4], src[x * 4 + 1], src[x * 4 + 2], src[x * 4 + 3]]
                                };
                                target.copy_from_slice(&u32::from_be_bytes(v).to_ne_bytes());
                            }
                        }
                    }
                });
        }
        Some(())
    }
}

fn unpack_rows(
    lengths: &[u8],
    compressed: &[u8],
    word: usize,
    height: usize,
    row: usize,
) -> Option<Vec<u8>> {
    let mut pos = 0usize;
    let rows: Option<Vec<_>> = lengths
        .chunks_exact(word)
        .take(height)
        .map(|p| {
            let len = if word == 4 {
                u32::from_be_bytes(p.try_into().ok()?) as usize
            } else {
                u16::from_be_bytes(p.try_into().ok()?) as usize
            };
            let start = pos;
            pos = pos.checked_add(len)?;
            compressed.get(start..pos)
        })
        .collect();
    let rows = rows?;
    if rows.len() != height {
        return None;
    }
    let mut pixels = vec![0; height * row];
    pixels
        .par_chunks_mut(row)
        .zip(rows.par_iter())
        .with_min_len((65536 / row).max(1))
        .try_for_each(|(dest, src)| packbits::unpack(src, dest))?;
    Some(pixels)
}
