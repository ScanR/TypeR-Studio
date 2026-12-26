//! Lossless repacking of 8-bit RGB(A) canvas PNGs. Work on unassociated
//! source samples, never a second canvas: even RGB under alpha zero survives.
//! Unknown metadata, corruption and unsupported formats keep the original file.
use libdeflater::{CompressionLvl, Compressor, Decompressor, crc32};
use std::collections::BTreeMap;

const LIMIT: usize = 128 * 1024 * 1024;
const SIGNATURE: &[u8; 8] = b"\x89PNG\r\n\x1a\n";

fn paeth(a: u8, b: u8, c: u8) -> u8 {
    let p = (a as i16) - (c as i16);
    let q = (b as i16) - (c as i16);
    let d = (p + q).abs();
    if q.abs() <= p.abs() && q.abs() <= d {
        a
    } else if p.abs() <= d {
        b
    } else {
        c
    }
}

pub(crate) fn predictor(filter: u8, a: u8, b: u8, c: u8) -> u8 {
    match filter {
        1 => a,
        2 => b,
        3 => ((u16::from(a) + u16::from(b)) >> 1) as u8,
        4 => paeth(a, b, c),
        _ => 0,
    }
}

fn reconstruct(data: &mut [u8], step: usize, channels: usize) -> Option<()> {
    let mut previous: &[u8] = &[];
    for row in data.chunks_exact_mut(step) {
        let f = row[0];
        if f > 4 {
            return None;
        }
        if f != 0 {
            for i in 1..step {
                let a = if i > channels { row[i - channels] } else { 0 };
                let b = previous.get(i).copied().unwrap_or_default();
                let c = if i > channels {
                    previous.get(i - channels).copied().unwrap_or_default()
                } else {
                    0
                };
                row[i] = row[i].wrapping_add(predictor(f, a, b, c));
            }
        }
        row[0] = 0;
        previous = row;
    }
    Some(())
}

fn filter_rows(raw: &mut [u8], step: usize, channels: usize, filter: u8) {
    if filter == 0 {
        return;
    }
    // Reverse traversal keeps the original left and up samples available.
    for row in (0..raw.len()).step_by(step).rev() {
        for i in (row + 1..row + step).rev() {
            let left = i > row + channels;
            let a = if left { raw[i - channels] } else { 0 };
            let b = if row > 0 { raw[i - step] } else { 0 };
            let c = if row > 0 && left {
                raw[i - step - channels]
            } else {
                0
            };
            raw[i] = raw[i].wrapping_sub(predictor(filter, a, b, c));
        }
        raw[row] = filter;
    }
}

fn deflate(bytes: &[u8], level: i32) -> Option<Vec<u8>> {
    let mut compressor = Compressor::new(CompressionLvl::new(level).ok()?);
    let mut out = vec![0; compressor.zlib_compress_bound(bytes.len())];
    let len = compressor.zlib_compress(bytes, &mut out).ok()?;
    out.truncate(len);
    Some(out)
}

fn choose_filter(raw: &[u8], step: usize, channels: usize) -> u8 {
    // Test small strips spanning the whole chapter page, not just its margin.
    let height = raw.len() / step;
    let count = height.min((65536 / step).max(8));
    let mut sample = Vec::with_capacity(step * count);
    for y in (0..count).step_by(8) {
        let first = (y * height / count) * step;
        sample.extend_from_slice(&raw[first..first + (count - y).min(8) * step]);
    }
    let size = |bytes: &[u8]| deflate(bytes, 2).map(|v| v.len()).unwrap_or(bytes.len());
    let mut best = size(&sample) * 97 / 100;
    let mut selected = 0;
    for f in [1, 2, 4] {
        let mut candidate = sample.clone();
        filter_rows(&mut candidate, step, channels, f);
        let len = size(&candidate);
        if len < best {
            best = len;
            selected = f;
        }
    }
    selected
}

fn chunk(out: &mut Vec<u8>, name: &[u8; 4], data: &[u8]) {
    out.extend_from_slice(&(data.len() as u32).to_be_bytes());
    let start = out.len();
    out.extend_from_slice(name);
    out.extend_from_slice(data);
    out.extend_from_slice(&crc32(&out[start..]).to_be_bytes());
}

struct Format {
    kind: u8,
    depth: u8,
    channels: usize,
    palette: BTreeMap<[u8; 4], u8>,
}

fn rgba(pixel: &[u8]) -> [u8; 4] {
    [
        pixel[0],
        pixel[1],
        pixel[2],
        pixel.get(3).copied().unwrap_or(255),
    ]
}

impl Format {
    fn select(raw: &[u8], stride: usize, channels: usize, gray_allowed: bool) -> Self {
        let mut gray = gray_allowed;
        let mut opaque = true;
        let mut depth = 1;
        let pixels = || {
            raw.chunks_exact(stride)
                .flat_map(|row| row[1..].chunks_exact(channels))
        };
        for p in pixels() {
            let [r, g, b, a] = rgba(p);
            opaque &= a == 255;
            gray &= r == g && g == b;
            if !gray && !opaque {
                break;
            }
            if gray && depth < 8 && r != 0 && r != 255 {
                depth = if r % 17 != 0 {
                    8
                } else if r % 85 != 0 {
                    4
                } else {
                    depth.max(2)
                };
            }
        }
        let mut palette = BTreeMap::new();
        if gray && opaque {
            return Self {
                kind: 0,
                depth,
                channels: 1,
                palette,
            };
        }
        for p in pixels() {
            let n = palette.len();
            if let std::collections::btree_map::Entry::Vacant(slot) = palette.entry(rgba(p)) {
                if n == 256 {
                    let (kind, channels) = if gray {
                        (4, 2)
                    } else if opaque {
                        (2, 3)
                    } else {
                        (6, 4)
                    };
                    return Self {
                        kind,
                        depth: 8,
                        channels,
                        palette: BTreeMap::new(),
                    };
                }
                slot.insert(n as u8);
            }
        }
        let depth = match palette.len() {
            0..=2 => 1,
            3..=4 => 2,
            5..=16 => 4,
            _ => 8,
        };
        Self {
            kind: 3,
            depth,
            channels: 1,
            palette,
        }
    }

    fn header(&self, out: &mut Vec<u8>) {
        if self.kind != 3 {
            return;
        }
        let mut rgb = vec![0; self.palette.len() * 3];
        let mut alpha = vec![255; self.palette.len()];
        for (color, &index) in &self.palette {
            let i = index as usize;
            rgb[3 * i..3 * i + 3].copy_from_slice(&color[..3]);
            alpha[i] = color[3];
        }
        chunk(out, b"PLTE", &rgb);
        if let Some(last) = alpha.iter().rposition(|&a| a != 255) {
            chunk(out, b"tRNS", &alpha[..=last]);
        }
    }

    fn pack(&self, data: &mut Vec<u8>, stride: usize, channels: usize) {
        if self.depth == 8 && self.channels == channels {
            return;
        }
        let mut pos = 0;
        for row in (0..data.len()).step_by(stride) {
            data[pos] = 0;
            pos += 1;
            let (mut bits, mut packed) = (0, 0u16);
            for i in (row + 1..row + stride).step_by(channels) {
                let color = rgba(&data[i..i + channels]);
                if self.kind == 3 || self.depth < 8 {
                    let value = if self.kind == 3 {
                        self.palette[&color]
                    } else {
                        color[0] >> (8 - self.depth)
                    };
                    packed = (packed << self.depth) | u16::from(value);
                    bits += self.depth;
                    if bits == 8 {
                        data[pos] = packed as u8;
                        pos += 1;
                        packed = 0;
                        bits = 0;
                    }
                } else if self.kind == 4 {
                    data[pos] = color[0];
                    data[pos + 1] = color[3];
                    pos += 2;
                } else {
                    data[pos..pos + self.channels].copy_from_slice(&color[..self.channels]);
                    pos += self.channels;
                }
            }
            if bits != 0 {
                data[pos] = (packed << (8 - bits)) as u8;
                pos += 1;
            }
        }
        data.truncate(pos);
    }
}

fn u32_at(src: &[u8], offset: usize) -> Option<u32> {
    Some(u32::from_be_bytes(
        src.get(offset..offset + 4)?.try_into().ok()?,
    ))
}

pub fn png(src: &[u8]) -> Option<Vec<u8>> {
    if src.len() > LIMIT || src.get(..8)? != SIGNATURE || src.get(8..16)? != b"\0\0\0\rIHDR" {
        return None;
    }
    if src.get(24) != Some(&8)
        || src.get(26..29)? != [0, 0, 0]
        || crc32(&src[12..29]) != u32_at(src, 29)?
    {
        return None;
    }
    let channels = match src[25] {
        2 => 3,
        6 => 4,
        _ => return None,
    };
    let width = u32_at(src, 16)? as usize;
    let height = u32_at(src, 20)? as usize;
    let stride = width.checked_mul(channels)?.checked_add(1)?;
    let len = stride.checked_mul(height)?;
    if width == 0 || height == 0 || len > LIMIT || width > 250_000 || height > 250_000 {
        return None;
    }
    let mut offset = 33;
    let mut extra = Vec::new();
    let mut gray_allowed = true;
    let mut compressed = Vec::new();
    loop {
        let n = u32_at(src, offset)? as usize;
        let end = offset.checked_add(n + 12)?;
        let part = src.get(offset..end)?;
        if crc32(&part[4..8 + n]) != u32_at(part, 8 + n)? {
            return None;
        }
        match &part[4..8] {
            b"IDAT" => compressed.extend_from_slice(&part[8..8 + n]),
            // Cairo/WebKitGTK emits redundant significant-bit counts for
            // every channel. Full 8-bit precision is the default. A real
            // reduced-precision tag still disqualifies a colour type change.
            b"sBIT" if n == channels && part[8..8 + n].iter().all(|&b| b == 8) => {}
            b"IEND" if n == 0 && end == src.len() => break,
            b"pHYs" | b"sRGB" | b"cHRM" | b"gAMA" | b"eXIf" | b"iCCP" => {
                gray_allowed &= &part[4..8] != b"iCCP";
                extra.extend_from_slice(part);
            }
            _ => return None,
        }
        offset = end;
    }
    let mut data = vec![0; len];
    if Decompressor::new()
        .zlib_decompress(&compressed, &mut data)
        .ok()?
        != len
    {
        return None;
    }
    drop(compressed);
    reconstruct(&mut data, stride, channels)?;
    write_png(data, [width, height], channels, gray_allowed, extra)
}

/// Direct export avoids encoding a full RGBA PNG, inflating it again and
/// reading its scanlines back just to select a smaller colour representation.
pub fn from_canvas(
    mut pixels: Vec<u8>,
    width: usize,
    height: usize,
    jpeg: bool,
    quality: u8,
) -> Option<Vec<u8>> {
    if !(1..=60_000).contains(&width)
        || !(1..=60_000).contains(&height)
        || width.checked_mul(height)?.checked_mul(4)? != pixels.len()
        || pixels.len() > LIMIT
    {
        return None;
    }
    if jpeg {
        // The editor has already flattened JPEG over paper. Use standard
        // quantization tables and skip a lossy decode/re-encode pass.
        let gray = pixels
            .as_chunks::<4>()
            .0
            .iter()
            .all(|p| p[0] == p[1] && p[0] == p[2]);
        let space = if gray {
            for i in 0..width * height {
                pixels[i] = pixels[i * 4];
            }
            pixels.truncate(width * height);
            mozjpeg::ColorSpace::JCS_GRAYSCALE
        } else {
            mozjpeg::ColorSpace::JCS_EXT_RGBA
        };
        let mut encoder = mozjpeg::Compress::new(space);
        encoder.set_fastest_defaults();
        encoder.set_size(width, height);
        let q = quality.clamp(1, 100);
        if q < 24 {
            // The browser forces baseline-compatible quantization even
            // at quality 1. Libjpeg otherwise emits 16-bit tables here.
            let scale = 5000 / u32::from(q);
            let corrected = 5000. / scale as f32;
            encoder.set_luma_qtable(&mozjpeg::qtable::AnnexK_Luma.scaled(corrected, corrected));
            if !gray {
                encoder.set_chroma_qtable(
                    &mozjpeg::qtable::AnnexK_Chroma.scaled(corrected, corrected),
                );
            }
        } else {
            encoder.set_quality(f32::from(q));
        }
        if quality >= 100 && !gray {
            encoder.set_chroma_sampling_pixel_sizes((1, 1), (1, 1));
        }
        if width * height >= 512 * 512 {
            encoder.set_progressive_mode();
        }
        encoder.set_optimize_coding(true);
        let mut stream = encoder.start_compress(Vec::new()).ok()?;
        stream.write_scanlines(&pixels).ok()?;
        return stream.finish().ok();
    }
    let stride = width * 4;
    pixels.reserve_exact(height);
    pixels.resize(pixels.len() + height, 0);
    for y in (0..height).rev() {
        let src = y * stride;
        let dest = src + y;
        pixels.copy_within(src..src + stride, dest + 1);
        pixels[dest] = 0;
    }
    let mut extra = Vec::new();
    chunk(&mut extra, b"sRGB", &[0]);
    write_png(pixels, [width, height], 4, true, extra)
}

fn write_png(
    mut data: Vec<u8>,
    [width, height]: [usize; 2],
    channels: usize,
    gray_allowed: bool,
    extra: Vec<u8>,
) -> Option<Vec<u8>> {
    let stride = width * channels + 1;
    let format = Format::select(&data, stride, channels, gray_allowed);
    format.pack(&mut data, stride, channels);
    if format.depth == 8 && format.kind != 3 {
        let step = data.len() / height;
        let f = choose_filter(&data, step, format.channels);
        filter_rows(&mut data, step, format.channels, f);
    }
    let encoded = deflate(&data, if data.len() > 32 * 1024 * 1024 { 5 } else { 9 })?;
    let mut out = Vec::with_capacity(encoded.len() + extra.len() + 64);
    out.extend_from_slice(SIGNATURE);
    let mut header = [0u8; 13];
    header[..4].copy_from_slice(&(width as u32).to_be_bytes());
    header[4..8].copy_from_slice(&(height as u32).to_be_bytes());
    header[8] = format.depth;
    header[9] = format.kind;
    chunk(&mut out, b"IHDR", &header);
    out.extend(extra);
    format.header(&mut out);
    chunk(&mut out, b"IDAT", &encoded);
    chunk(&mut out, b"IEND", &[]);
    Some(out)
}
// Match Chromium's WebP canvas path. Method 3 chooses different blocks
// from the libwebp default even for the same quality. Q100 keeps all four
// channels, including colors behind a zero alpha value.
pub fn webp(rgba: &[u8], w: u32, h: u32, quality: f32) -> anyhow::Result<Vec<u8>> {
    use webp_turbo::{EncodeOptions, Lossless, Lossy, encode_rgba8};
    let options = if quality >= 100. {
        // A fast dictionary search without a predictor pass gives a compact
        // file for line art and avoids the larger allocations of levels 1+.
        EncodeOptions::new(
            Lossless::new()
                .with_method(0)
                .with_effort(70.)
                .with_exact(true),
        )
    } else {
        EncodeOptions::new(Lossy::new(quality).with_method(3))
    };
    Ok(encode_rgba8(rgba, w, h, &options.with_threads(2))?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use ::png::{ColorType, Decoder, Transformations};
    use std::io::Cursor;
    fn read(file: &[u8]) -> Vec<u8> {
        let mut decoder = Decoder::new(Cursor::new(file));
        decoder.set_transformations(Transformations::EXPAND);
        let mut reader = decoder.read_info().unwrap();
        let mut data = vec![0; reader.output_buffer_size().unwrap()];
        let frame = reader.next_frame(&mut data).unwrap();
        let mut rgba = Vec::new();
        for p in data[..frame.buffer_size()].chunks_exact(frame.color_type.samples()) {
            rgba.extend_from_slice(&match frame.color_type {
                ColorType::Grayscale => [p[0], p[0], p[0], 255],
                ColorType::GrayscaleAlpha => [p[0], p[0], p[0], p[1]],
                ColorType::Rgb => [p[0], p[1], p[2], 255],
                ColorType::Rgba => [p[0], p[1], p[2], p[3]],
                _ => unreachable!(),
            });
        }
        rgba
    }
    fn canvas(pixels: &[[u8; 4]], width: usize, alpha: bool, f: u8) -> Vec<u8> {
        let height = pixels.len() / width;
        let mut data = SIGNATURE.to_vec();
        let mut header = Vec::new();
        header.extend_from_slice(&(width as u32).to_be_bytes());
        header.extend_from_slice(&(height as u32).to_be_bytes());
        header.extend_from_slice(&[8, if alpha { 6 } else { 2 }, 0, 0, 0]);
        chunk(&mut data, b"IHDR", &header);
        chunk(&mut data, b"pHYs", &[0, 0, 46, 35, 0, 0, 46, 35, 1]);
        chunk(&mut data, b"eXIf", b"II\x2a\0\x08\0\0\0\0\0\0\0\0\0");
        let mut scan = Vec::new();
        let channels = if alpha { 4 } else { 3 };
        for row in pixels.chunks_exact(width) {
            scan.push(0);
            for p in row {
                scan.extend_from_slice(&p[..channels]);
            }
        }
        filter_rows(&mut scan, 1 + width * channels, channels, f);
        let stream = deflate(&scan, 1).unwrap();
        for part in stream.chunks(503) {
            chunk(&mut data, b"IDAT", part);
        }
        chunk(&mut data, b"IEND", &[]);
        data
    }

    #[test]
    fn exact_gray_depths_and_palettes_including_hidden_rgb() {
        for depth in [1, 2, 4, 8] {
            let max = (1u16 << depth) - 1;
            for palette in [false, true] {
                let pixels = (0..513 * 27)
                    .map(|p| {
                        let value = ((p as u16 & max) * 255 / max) as u8;
                        if palette {
                            [239, 2, 3, value]
                        } else {
                            [value, value, value, 255]
                        }
                    })
                    .collect::<Vec<_>>();
                let input = canvas(&pixels, 513, true, 4);
                let out = png(&input).unwrap();
                assert_eq!(&out[24..26], &[depth, if palette { 3 } else { 0 }]);
                assert_eq!(read(&out), pixels.as_flattened());
                assert_eq!(read(&out), read(&input));
                assert_eq!(&out[33..80], &input[33..80]);
            }
        }
    }

    #[test]
    fn all_predictors_rgb_gray_alpha_and_rgba() {
        for kind in [2, 4, 6] {
            let pixels = (0..277 * 35)
                .map(|p| {
                    let r = (p * 47) as u8;
                    let b = (p / 17) as u8;
                    match kind {
                        2 => [r, b, b, 255],
                        4 => [r, r, r, b],
                        _ => [r, b, 0, b],
                    }
                })
                .collect::<Vec<_>>();
            for f in 0..=4 {
                let input = canvas(&pixels, 277, kind != 2, f);
                let out = png(&input).unwrap();
                assert_eq!(out[25], kind);
                assert_eq!(read(&out), pixels.as_flattened());
            }
        }
    }
    #[test]
    fn cairo_canvas_significant_bits() {
        let input = canvas(&[[0, 0, 0, 255], [255; 4]], 2, true, 0);
        for bits in [[8, 8, 8, 8], [5, 6, 5, 8]] {
            let mut tagged = input[..33].to_vec();
            chunk(&mut tagged, b"sBIT", &bits);
            tagged.extend_from_slice(&input[33..]);
            if bits == [8; 4] {
                let packed = png(&tagged).unwrap();
                assert_eq!(packed[24..26], [1, 0]);
                assert_eq!(read(&packed), read(&input));
                assert!(!packed.windows(4).any(|p| p == b"sBIT"));
            } else {
                assert!(png(&tagged).is_none());
            }
        }
    }
    #[test]
    fn corrupt_or_oversized_images_are_not_rewritten() {
        let mut file = canvas(&[[10, 2, 30, 4]], 1, true, 2);
        for n in 0..file.len() {
            assert!(png(&file[..n]).is_none());
        }
        let mut corrupt = file.clone();
        corrupt[70] ^= 1;
        assert!(png(&corrupt).is_none());
        file[16..20].copy_from_slice(&u32::MAX.to_be_bytes());
        let crc = crc32(&file[12..29]);
        file[29..33].copy_from_slice(&crc.to_be_bytes());
        assert!(png(&file).is_none());
    }
}
