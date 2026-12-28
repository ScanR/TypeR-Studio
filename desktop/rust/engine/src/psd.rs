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
    pub fn merged(self, source: &[u8], count: usize, alpha: bool, preview: u32) -> Option<Vec<u8>> {
        let size = self.byte_len()?;
        let colors = if self.gray { 1 } else { 3 };
        let needed = colors + usize::from(alpha);
        if count < needed || count > 56 {
            return None;
        }
        let (mode, data) = source.split_at_checked(2)?;
        let mode = u16::from_be_bytes(mode.try_into().ok()?);
        let unit = size / 4;
        // The private thumbnail is optional. Its small tail must not
        // force reallocating and copying an entire page after decoding.
        let side = if preview <= 160 && self.bytes == 1 && self.width.max(self.height) <= 60000 {
            preview
        } else {
            0
        };
        let mut output = Vec::with_capacity(unit + (side * side) as usize);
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
                self.append(&channels, &mut output)?;
            }
            1 => {
                let word = if self.large { 4 } else { 2 };
                let (table, stream) = data.split_at_checked(self.height * word * count)?;
                let height = self.height;
                let width = self.width * self.bytes;
                // The merged image stores all lengths before the first
                // row. With three equal RGB planes only the first plane
                // and optional alpha need to be unpacked.
                if colors == 3
                    && self.bytes == 1
                    && size >= 128 * 1024
                    && let Some((lengths, data, rest)) = repeated_plane(table, stream, word, height)
                {
                    let red = unpack_rows(lengths, data, word, height, width)?;
                    let opacity = if alpha {
                        unpack_rows(&table[3 * word * height..], rest, word, height, width)?
                    } else {
                        Vec::new()
                    };
                    append_gray(&red, &opacity, &mut output);
                } else {
                    let pixels = unpack_rows(table, stream, word, height * needed, width)?;
                    let channels: Vec<_> = pixels
                        .chunks_exact(unit)
                        .enumerate()
                        .map(|(i, data)| Channel {
                            plane: number(i),
                            compression: 0,
                            data,
                        })
                        .collect();
                    self.append(&channels, &mut output)?;
                }
            }
            _ => return None,
        }
        if side > 0 {
            typer_channels::thumbnail::append_webkit(&mut output, self.width, self.height, side);
        }
        Some(output.into_flattened())
    }

    /// Append RGBA data to a layer and mask packet using four-byte words
    /// (one word per pixel for 8-bit data, two or four for deeper samples).
    pub fn append(self, channels: &[Channel<'_>], dest: &mut Vec<[u8; 4]>) -> Option<()> {
        let size = self.byte_len()?;
        if channels.is_empty() || channels.len() > 4 {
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
        // RGB scans often contain three identical encoded planes. Keep
        // their original descriptors but unpack just one copy. Alpha can
        // precede the colour channels in both PSD and PSB files.
        if !self.gray && self.bytes == 1 && size >= 128 * 1024 {
            let red = channels.iter().find(|c| c.plane == 0)?;
            if red.compression != 0
                && channels.iter().all(|c| {
                    c.plane == 3
                        || c.plane == 0
                        || (c.compression == red.compression && c.data == red.data)
                })
            {
                let single = Image { gray: true, ..self };
                return if let Some(alpha) = channels.iter().find(|c| c.plane == 3) {
                    single.append(&[*red, *alpha], dest)
                } else {
                    single.append(&[*red], dest)
                };
            }
        }
        let decoded: Option<Vec<_>> =
            if channels.len() == 1 || channels.iter().all(|c| c.compression == 0) {
                channels.iter().map(|&ch| self.unpack(ch)).collect()
            } else {
                channels.par_iter().map(|&ch| self.unpack(ch)).collect()
            };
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
            // Appending directly to the shared allocation avoids clearing
            // every pixel first. These channel reads are contiguous and
            // interleaving them is cheaper than waking the worker pool.
            if self.gray {
                append_gray(red, alpha, dest);
                return Some(());
            }
            let rgb = red.iter().zip(green).zip(blue);
            if alpha.is_empty() {
                dest.extend(rgb.map(|((&r, &g), &b)| [r, g, b, 255]));
            } else {
                dest.extend(rgb.zip(alpha).map(|(((&r, &g), &b), &a)| [r, g, b, a]));
            }
        } else {
            let start = dest.len();
            dest.resize(start + size / 4, [0; 4]);
            let dest = dest[start..].as_flattened_mut();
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

fn append_gray(gray: &[u8], alpha: &[u8], dest: &mut Vec<[u8; 4]>) {
    if alpha.is_empty() {
        dest.extend(gray.iter().map(|&v| [v, v, v, 255]));
    } else {
        dest.extend(gray.iter().zip(alpha).map(|(&v, &a)| [v, v, v, a]));
    }
}

fn row_size(length: &[u8]) -> Option<usize> {
    Some(if length.len() == 4 {
        u32::from_be_bytes(length.try_into().ok()?) as usize
    } else {
        u16::from_be_bytes(length.try_into().ok()?) as usize
    })
}

// Equal row counts alone say nothing about the colours. Compare the
// complete compressed data too, including PackBits commands and padding.
fn repeated_plane<'a>(
    table: &'a [u8],
    stream: &'a [u8],
    word: usize,
    height: usize,
) -> Option<(&'a [u8], &'a [u8], &'a [u8])> {
    let stride = word * height;
    let first = &table[..stride];
    if first != &table[stride..2 * stride] || first != &table[2 * stride..3 * stride] {
        return None;
    }
    let size = first
        .chunks_exact(word)
        .try_fold(0usize, |n, row| n.checked_add(row_size(row)?))?;
    let (rgb, rest) = stream.split_at_checked(size.checked_mul(3)?)?;
    let red = &rgb[..size];
    (red == &rgb[size..2 * size] && red == &rgb[2 * size..]).then_some((first, red, rest))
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
            let len = row_size(p)?;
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

#[cfg(test)]
mod tests {
    use super::*;
    fn raw(plane: usize, data: &[u8]) -> Channel<'_> {
        Channel {
            plane,
            compression: 0,
            data,
        }
    }
    #[test]
    fn identical_rgb_runs_keep_alpha_and_single_coloured_pixels() {
        const W: usize = 129;
        const H: usize = 257;
        let values = |k: usize| (k * 19 + k / W) as u8;
        let row = |alpha: bool| -> Vec<u8> {
            let mut rows = Vec::new();
            for y in 0..H {
                rows.push(127);
                for x in 0..W {
                    if x == 128 {
                        rows.push(0);
                    }
                    let c = values(y * W + x);
                    rows.push(if alpha { 255 - c } else { c });
                }
            }
            rows
        };
        let red = row(false);
        let opacity = row(true);
        for large in [false, true] {
            let table = if large {
                ((W + 2) as u32).to_be_bytes().repeat(H)
            } else {
                ((W + 2) as u16).to_be_bytes().repeat(H)
            };
            let im = Image {
                width: W,
                height: H,
                bytes: 1,
                gray: false,
                large,
            };
            for alpha in [false, true] {
                for tint in [false, true] {
                    let mut blue = red.clone();
                    if tint {
                        *blue.last_mut().unwrap() ^= 1;
                    }
                    let mut rows = vec![&red, &red, &blue];
                    if alpha {
                        rows.push(&opacity);
                    }
                    let mut merged = vec![0, 1];
                    merged.extend(table.repeat(rows.len()));
                    let mut expected = Vec::new();
                    for k in 0..W * H {
                        let c = values(k);
                        let b = if tint && k + 1 == W * H { c ^ 1 } else { c };
                        expected.push([c, c, b, if alpha { 255 - c } else { 255 }]);
                    }
                    let layers: Vec<_> = rows
                        .iter()
                        .map(|pixels| {
                            merged.extend_from_slice(pixels);
                            [table.as_slice(), pixels.as_slice()].concat()
                        })
                        .collect();
                    let actual = im.merged(&merged, rows.len(), alpha, 0).unwrap();
                    assert_eq!(actual, expected.as_flattened());
                    merged.pop();
                    assert!(im.merged(&merged, rows.len(), alpha, 0).is_none());
                    let parts: Vec<_> = layers
                        .iter()
                        .enumerate()
                        .rev()
                        .map(|(plane, data)| Channel {
                            plane,
                            compression: 1,
                            data,
                        })
                        .collect();
                    let mut output = vec![[1, 2, 3, 4]];
                    im.append(&parts, &mut output).unwrap();
                    assert_eq!(output[0], [1, 2, 3, 4]);
                    assert_eq!(&output[1..], expected);
                }
            }
        }
    }

    #[test]
    fn interleaved_packets_preserve_every_region_and_alpha() {
        let mut dest = vec![[11, 22, 33, 44]];
        let mut expected = dest.clone();
        let length = 257;
        let samples: Vec<_> = (0..4 * length).map(|k| (k * 53 + 7) as u8).collect();
        let mut parts = samples.chunks_exact(length);
        let [red, green, blue, alpha] = std::array::from_fn(|_| parts.next().unwrap());
        for width in [
            1, 3, 7, 8, 15, 16, 17, 31, 32, 63, 64, 127, 128, 255, 256, 257,
        ] {
            let shape = Image {
                width,
                height: 1,
                bytes: 1,
                gray: false,
                large: false,
            };
            let mut channels = vec![
                raw(2, &blue[..width]),
                raw(0, &red[..width]),
                raw(1, &green[..width]),
            ];
            for transparent in [false, true] {
                if transparent {
                    channels.insert(1, raw(3, &alpha[..width]));
                }
                shape.append(&channels, &mut dest).unwrap();
                for i in 0..width {
                    expected.push([
                        red[i],
                        green[i],
                        blue[i],
                        if transparent { alpha[i] } else { 255 },
                    ]);
                }
                let gray = Image {
                    gray: true,
                    ..shape
                };
                let mut mask = vec![raw(0, &green[..width])];
                if transparent {
                    mask.push(raw(3, &alpha[..width]));
                }
                gray.append(&mask, &mut dest).unwrap();
                for i in 0..width {
                    expected.push([
                        green[i],
                        green[i],
                        green[i],
                        if transparent { alpha[i] } else { 255 },
                    ]);
                }
            }
        }
        assert_eq!(dest, expected);
    }

    #[test]
    fn deep_channels_append_in_native_byte_order_without_replacing_prior_pixels() {
        let shape = Image {
            width: 3,
            height: 1,
            bytes: 2,
            gray: true,
            large: true,
        };
        let mut packet = vec![[11, 22, 33, 44]];
        let values = [0x1234u16, 0, 0xfffe];
        let bytes = values.map(u16::to_be_bytes);
        let channel = raw(0, bytes.as_flattened());
        assert_eq!(shape.append(&[channel, channel], &mut packet), None);
        assert_eq!(shape.append(&[raw(0, &[12, 34])], &mut packet), None);
        assert_eq!(packet, [[11, 22, 33, 44]]);
        shape.append(&[channel], &mut packet).unwrap();
        let deep = Image { bytes: 4, ..shape };
        let floats = [0x3f123456u32, 0, 1.0f32.to_bits()];
        let input = floats.map(u32::to_be_bytes);
        deep.append(&[raw(0, input.as_flattened())], &mut packet)
            .unwrap();
        let mut expected = vec![11, 22, 33, 44];
        for v in values {
            for c in [v, v, v, u16::MAX] {
                expected.extend(c.to_ne_bytes());
            }
        }
        for v in floats {
            for c in [v, v, v, 1.0f32.to_bits()] {
                expected.extend(c.to_ne_bytes());
            }
        }
        assert_eq!(packet.into_flattened(), expected);
    }
}
