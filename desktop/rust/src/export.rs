//! Lossless repacking of 8-bit RGB(A) canvas PNGs. Work on unassociated
//! source samples, never a second canvas: even RGB under alpha zero survives.
//! Unknown metadata, corruption and unsupported formats keep the original file.
use libdeflater::{CompressionLvl, Compressor, Decompressor, crc32};
mod stream;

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

// Read a whole group before storing it. For Sub the two byte ranges
// overlap by up to 31 bytes; reverse traversal keeps every sample intact.
// LLVM can lower the fixed-width byte math to SSE2 or NEON.
fn delta(row: &mut [u8], distance: usize, start: usize) {
    let mut i = row.len();
    while i >= start + 32 {
        i -= 32;
        let (a, b) = (&row[i..i + 32], &row[i - distance..i - distance + 32]);
        let mut block = [0u8; 32];
        for k in 0..32 {
            block[k] = a[k].wrapping_sub(b[k]);
        }
        row[i..i + 32].copy_from_slice(&block);
    }
    for k in (start..i).rev() {
        row[k] = row[k].wrapping_sub(row[k - distance]);
    }
}
// Process the interior of a Paeth scanline in independent groups.
// The loop bound permits vectorization, with no CPU feature requirement.
fn paeth_row(row: &mut [u8], upper: &[u8], channels: usize) {
    let mut i = row.len();
    while i >= channels + 16 {
        i -= 16;
        let left = &row[i - channels..i - channels + 16];
        let up = &upper[i..i + 16];
        let corner = &upper[i - channels..i - channels + 16];
        let current = &row[i..i + 16];
        let mut block = [0u8; 16];
        for k in 0..16 {
            let a = left[k];
            let b = up[k];
            let c = corner[k];
            let da = a.abs_diff(c);
            let db = b.abs_diff(c);
            let dc = (i16::from(a) + i16::from(b) - 2 * i16::from(c)).unsigned_abs();
            let nearest = if db <= da { a } else { b };
            let pick = if dc < u16::from(da.min(db)) {
                c
            } else {
                nearest
            };
            block[k] = current[k].wrapping_sub(pick);
        }
        row[i..i + 16].copy_from_slice(&block);
    }
    for k in (channels..i).rev() {
        row[k] = row[k].wrapping_sub(paeth(row[k - channels], upper[k], upper[k - channels]));
    }
    for k in 0..channels {
        row[k] = row[k].wrapping_sub(upper[k]);
    }
}
fn filter_rows(raw: &mut [u8], step: usize, channels: usize, filter: u8) {
    if filter == 0 {
        return;
    }
    if filter == 1 {
        for row in raw.chunks_exact_mut(step) {
            delta(row, channels, channels + 1);
            row[0] = 1;
        }
        return;
    }
    if filter == 2 {
        // The extra byte at the start of every row is still zero here.
        // Set the filter flags after subtracting the previous scanline.
        delta(raw, step, step);
        for slot in raw.iter_mut().step_by(step) {
            *slot = 2;
        }
        return;
    }
    if filter == 4 {
        for y in (1..raw.len() / step).rev() {
            let (before, tail) = raw.split_at_mut(y * step);
            let up = &before[(y - 1) * step + 1..];
            paeth_row(&mut tail[1..step], up, channels);
            tail[0] = 4;
        }
        delta(&mut raw[..step], channels, channels + 1);
        raw[0] = 4;
        return;
    }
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

// PNG palette indices are assigned in scanline order. A direct table
// handles repeated colours; a second odd step resolves hash collisions.
// The table stays at most 1/8 full even for all 256 palette entries.
#[derive(Default)]
struct Palette {
    entries: Vec<[u8; 4]>,
    slots: Vec<u64>,
}
impl Palette {
    const MASK: usize = 2047;
    #[inline]
    fn index(&self, rgba: [u8; 4]) -> Result<u8, usize> {
        let color = u32::from_le_bytes(rgba);
        let hash = color.wrapping_mul(0x9e3779b9);
        let mut slot = (hash >> 21) as usize;
        let delta = 1 | ((hash >> 10) as usize);
        loop {
            let entry = self.slots[slot];
            if (entry >> 8) == u64::from(color) {
                return Ok(entry as u8);
            }
            if entry == u64::MAX {
                return Err(slot);
            }
            slot = (slot + delta) & Self::MASK;
        }
    }
    fn insert(&mut self, color: [u8; 4]) -> bool {
        if let Err(slot) = self.index(color) {
            let next = self.entries.len();
            if next == 256 {
                return false;
            }
            self.entries.push(color);
            self.slots[slot] = (u64::from(u32::from_le_bytes(color)) << 8) | next as u64;
        }
        true
    }
}

struct Format {
    kind: u8,
    depth: u8,
    channels: usize,
    palette: Palette,
}

fn rgba(pixel: &[u8]) -> [u8; 4] {
    match *pixel {
        [g] => [g, g, g, 255],
        [g, a] => [g, g, g, a],
        [r, g, b] => [r, g, b, 255],
        [r, g, b, a] => [r, g, b, a],
        _ => unreachable!("one to four image components"),
    }
}

// A 1, 2 or 4 bit grayscale sample occupies a repeated bit pattern when
// expanded to a byte. A rotation tests every repetition without division.
fn facts<const N: usize>(data: &[u8], stride: usize) -> (bool, bool, u8) {
    let (mut color, mut opacity, mut one, mut two, mut four) = (0u8, 255u8, 0u8, 0u8, 0u8);
    for row in data.chunks_exact(stride) {
        for p in row[1..].as_chunks::<N>().0 {
            let r = p[0];
            if N >= 3 {
                color |= (r ^ p[1]) | (r ^ p[2]);
            }
            if N == 4 || N == 2 {
                opacity &= p[N - 1];
            }
            one |= r ^ r.rotate_left(1);
            two |= r ^ r.rotate_left(2);
            four |= r ^ r.rotate_left(4);
        }
    }
    let depth = if one == 0 {
        1
    } else if two == 0 {
        2
    } else if four == 0 {
        4
    } else {
        8
    };
    (color == 0, opacity == 255, depth)
}

fn compact<const FROM: usize, const TO: usize>(data: &mut Vec<u8>, stride: usize) {
    let mut pos = 0;
    for start in (0..data.len()).step_by(stride) {
        data[pos] = 0;
        pos += 1;
        let mut at = start + 1;
        let stop = start + stride;
        while at + 16 * FROM <= stop {
            let mut selected = [[0u8; TO]; 16];
            let source = &data[at..at + 16 * FROM];
            for (dst, current) in selected.iter_mut().zip(source.as_chunks::<FROM>().0) {
                if TO == 2 {
                    dst[0] = current[0];
                    dst[1] = current[3];
                } else {
                    dst.copy_from_slice(&current[..TO]);
                }
            }
            data[pos..pos + 16 * TO].copy_from_slice(selected.as_flattened());
            at += 16 * FROM;
            pos += 16 * TO;
        }
        while at < stop {
            if TO == 2 {
                data[pos] = data[at];
                data[pos + 1] = data[at + 3];
            } else {
                data.copy_within(at..at + TO, pos);
            }
            at += FROM;
            pos += TO;
        }
    }
    data.truncate(pos);
}

impl Format {
    fn select(raw: &[u8], stride: usize, channels: usize, gray_allowed: bool) -> Self {
        let (is_gray, opaque, depth) = match channels {
            1 => facts::<1>(raw, stride),
            2 => facts::<2>(raw, stride),
            3 => facts::<3>(raw, stride),
            _ => facts::<4>(raw, stride),
        };
        let gray = gray_allowed && is_gray;
        let pixels = || {
            raw.chunks_exact(stride)
                .flat_map(|row| row[1..].chunks_exact(channels))
        };
        let mut palette = Palette::default();
        if gray && opaque {
            return Self {
                kind: 0,
                depth,
                channels: 1,
                palette,
            };
        }
        palette.slots.resize(Palette::MASK + 1, u64::MAX);
        for p in pixels() {
            if !palette.insert(rgba(p)) {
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
                    palette: Palette::default(),
                };
            }
        }
        let depth = match palette.entries.len() {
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
        let mut rgb = vec![0; self.palette.entries.len() * 3];
        let mut alpha = vec![255; self.palette.entries.len()];
        for (i, color) in self.palette.entries.iter().enumerate() {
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
        match (channels, self.depth, self.kind) {
            (4, 8, 2) => return compact::<4, 3>(data, stride),
            (4, 8, 0) => return compact::<4, 1>(data, stride),
            (4, 8, 4) => return compact::<4, 2>(data, stride),
            (3, 8, 0) => return compact::<3, 1>(data, stride),
            (2, 8, 0) => return compact::<2, 1>(data, stride),
            _ => {}
        }
        let mut pos = 0;
        for row in (0..data.len()).step_by(stride) {
            data[pos] = 0;
            pos += 1;
            let (mut bits, mut packed) = (0, 0u16);
            for i in (row + 1..row + stride).step_by(channels) {
                let color = rgba(&data[i..i + channels]);
                let value = if self.kind == 3 {
                    self.palette.index(color).expect("known palette colour")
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
    from_planes(pixels, width, height, 4)
}

pub fn from_planes(
    mut pixels: Vec<u8>,
    width: usize,
    height: usize,
    channels: usize,
) -> Option<Vec<u8>> {
    if !(1..=4).contains(&channels)
        || !(1..=60_000).contains(&width)
        || !(1..=60_000).contains(&height)
        || width.checked_mul(height)?.checked_mul(4)? > LIMIT
        || width * height * channels != pixels.len()
    {
        return None;
    }
    let stride = width * channels;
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
    write_png(pixels, [width, height], channels, true, extra)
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
    let mut out = Vec::with_capacity(extra.len() + 128);
    out.extend_from_slice(SIGNATURE);
    let mut header = [0u8; 13];
    header[..4].copy_from_slice(&(width as u32).to_be_bytes());
    header[4..8].copy_from_slice(&(height as u32).to_be_bytes());
    header[8] = format.depth;
    header[9] = format.kind;
    chunk(&mut out, b"IHDR", &header);
    out.extend(extra);
    format.header(&mut out);
    let count = out.len();
    out.extend_from_slice(b"\0\0\0\0IDAT");
    stream::write(&data, &mut out)?;
    let size = (out.len() - count - 8) as u32;
    out[count..count + 4].copy_from_slice(&size.to_be_bytes());
    out.extend_from_slice(&crc32(&out[count + 4..]).to_be_bytes());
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
    fn indices_survive_collisions_white_and_all_alpha_values() {
        let mut colors = vec![[255u8; 4], [0u8; 4]];
        let mut next = 0u32;
        // Put the rest of the colours in the same initial slot.
        while colors.len() < 256 {
            next = next.wrapping_add(1);
            if next.wrapping_mul(0x9e3779b9) >> 21 == 0 {
                colors.push(next.to_le_bytes());
            }
        }
        let mut image = colors.clone();
        image.extend(colors.iter().copied().rev());
        let png = from_canvas(image.as_flattened().to_vec(), 256, 2, false, 100).unwrap();
        assert_eq!(&png[24..26], &[8, 3]);
        assert_eq!(read(&png), image.as_flattened());
        image.push([77, 253, 130, 221]);
        let png = from_canvas(image.as_flattened().to_vec(), image.len(), 1, false, 100).unwrap();
        assert_eq!(&png[24..26], &[8, 6]);
        assert_eq!(read(&png), image.as_flattened());
    }

    #[test]
    fn png_decompresses_after_parallel_strips() {
        let (w, h) = (811, 1397);
        let mut random = 33u32;
        for kind in [0, 2, 3, 4, 6] {
            let pixels = (0..w * h)
                .map(|i| {
                    random = random.wrapping_mul(1664525).wrapping_add(1013904223);
                    let [r, g, b, a] = random.to_le_bytes();
                    match kind {
                        0 => [r, r, r, 255],
                        2 => [r, g, b, 255],
                        3 => {
                            let i = i as u8;
                            [i, i ^ 71, 255 - i, i ^ 255]
                        }
                        4 => [b, b, b, a],
                        _ => [r, g, b, a],
                    }
                })
                .collect::<Vec<_>>();
            let bytes = from_canvas(pixels.as_flattened().to_vec(), w, h, false, 100).unwrap();
            assert_eq!(bytes[25], kind);
            assert_eq!(read(&bytes), pixels.as_flattened());
        }
    }

    #[test]
    fn exact_sub_up_and_paeth_at_group_boundaries() {
        let mut seed = 327u32;
        for channels in 1..=4 {
            for w in 1..=145 {
                let step = 1 + channels * w;
                let mut original = vec![0u8; step * 7];
                for row in original.chunks_exact_mut(step) {
                    for sample in &mut row[1..] {
                        seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
                        *sample = (seed >> 24) as u8;
                    }
                }
                for filter in 1..=4 {
                    let mut stream = original.clone();
                    filter_rows(&mut stream, step, channels, filter);
                    assert!(stream.chunks_exact(step).all(|row| row[0] == filter));
                    reconstruct(&mut stream, step, channels).unwrap();
                    assert_eq!(
                        stream, original,
                        "filter {filter}, {channels} channels, w={w}"
                    );
                }
            }
        }
    }

    #[test]
    fn all_exact_depths_and_odd_width_strides() {
        for value in 0..=u8::MAX {
            let depth = if value == 0 || value == 255 {
                1
            } else if value % 85 == 0 {
                2
            } else if value % 17 == 0 {
                4
            } else {
                8
            };
            let row = [0, value, value, value, 255];
            let f = Format::select(&row, 5, 4, true);
            assert_eq!((f.kind, f.depth), (0, depth));
            assert_ne!(Format::select(&row, 5, 4, false).kind, 0);
        }
        let mut seed = 37u32;
        for alpha in [true, false] {
            for w in [1, 2, 15, 16, 17, 31, 32, 33, 81, 170, 171] {
                for kind in [0, 2, 4, 6] {
                    let pixels = (0..w * 547)
                        .map(|i| {
                            seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
                            let mut p = seed.to_le_bytes();
                            if kind == 0 || kind == 4 {
                                p[1] = p[0];
                                p[2] = p[0];
                            }
                            if kind == 2 || kind == 0 || !alpha {
                                p[3] = 255;
                            }
                            if i == 0 {
                                p[0] = 1;
                                p[1] = 1;
                                p[2] = 1;
                            }
                            p
                        })
                        .collect::<Vec<_>>();
                    let got =
                        from_canvas(pixels.as_flattened().to_vec(), w, 547, false, 92).unwrap();
                    assert_eq!(read(&got), pixels.as_flattened());
                }
            }
        }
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
    fn narrower_canvas_transfers_match_full_png_files() {
        for n in [1, 255, 262141, 513951] {
            let w = if n > 1000 { 307 } else { n };
            let h = (n / w).max(1);
            for mode in 0..=6 {
                let mut pixels = Vec::new();
                let mut encoded = Vec::new();
                let channels = match mode {
                    0..=2 => 1,
                    3..=4 => 2,
                    _ => 3,
                };
                for i in 0..w * h {
                    let v = if mode == 0 {
                        ((i % 2) * 255) as u8
                    } else if mode == 1 {
                        ((i % 16) * 17) as u8
                    } else {
                        (i % 241) as u8
                    };
                    let p = match mode {
                        3 => [v, v, v, v.wrapping_mul(3)],
                        4 => [v, v, v, (i / 17) as u8],
                        5 => [v, v | 2, 15, 255],
                        6 => [v, 251, (i / 11) as u8, 255],
                        _ => [v, v, v, 255],
                    };
                    pixels.extend_from_slice(&p);
                    if channels == 2 {
                        encoded.extend_from_slice(&[v, p[3]]);
                    } else {
                        encoded.extend_from_slice(&p[..channels]);
                    }
                }
                let base = from_canvas(pixels, w, h, false, 100).unwrap();
                let fast = from_planes(encoded, w, h, channels).unwrap();
                assert!(
                    base == fast,
                    "{n} mode {mode}: {} vs {}",
                    base.len(),
                    fast.len()
                );
            }
        }
        for channels in 0..=8 {
            assert!(from_planes(vec![0; 5], 3, 1, channels).is_none());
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
