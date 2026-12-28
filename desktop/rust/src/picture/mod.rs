//! Bounded decoding for RGB and monochrome still images. A failed
//! fast path leaves the original File and its normal decoder intact.
mod bands;
mod jpeg;
mod resolution;
pub use bands::Bands;
mod scanlines;

use crate::files::{Files, Key};
use anyhow::{Context, Result, ensure};
use serde_json::Value;
use std::io::{Cursor, Read};

const HEAD: usize = 16;
const MAX_INPUT: usize = 64 * 1024 * 1024;
const MAX_PIXELS: usize = 32 * 1024 * 1024;

fn packet(w: usize, h: usize, dpi: f64, channels: usize) -> Option<Vec<u8>> {
    if !(1..=4).contains(&channels) {
        return None;
    }
    if !(1..=60000).contains(&w) || !(1..=60000).contains(&h) || w * h > MAX_PIXELS {
        return None;
    }
    let mut out = vec![0; HEAD + channels * w * h];
    out[..4].copy_from_slice(&(w as u32).to_le_bytes());
    out[4..8].copy_from_slice(&(h as u32).to_le_bytes());
    out[8..HEAD].copy_from_slice(&dpi.to_le_bytes());
    Some(out)
}

// Chromium writes this exact sRGB profile in canvas JPEGs and WebPs.
// Unknown or split profiles must still go through colour management.
fn canvas_srgb(bytes: &[u8]) -> bool {
    use sha2::{Digest, Sha256};
    bytes.len() == 456
        && format!("{:x}", Sha256::digest(bytes))
            == "12afb4d9953adee0607d347daee5b78b18d6b3cab2d572b88970703f5edb37bc"
}

fn webp(bytes: &[u8], compact: bool) -> Option<Vec<u8>> {
    use webp_turbo::{AlphaOutput, DecodeLimits, read};
    let picture = read(
        bytes,
        DecodeLimits::new(MAX_PIXELS as u64).with_max_memory(256 * 1024 * 1024),
    )
    .ok()?;
    if picture.is_animated()
        || picture.icc_profile().is_some_and(|icc| !canvas_srgb(icc))
        || picture.xmp().is_some()
    {
        return None;
    }
    let dpi = if let Some(exif) = picture.exif() {
        resolution::exif(exif)?
    } else {
        0.
    };
    let mut out = packet(picture.width() as usize, picture.height() as usize, dpi, 4)?;
    picture
        .write_rgba8(&mut out[HEAD..], AlphaOutput::Straight)
        .ok()?;
    Some(if compact { compact_rgba(out) } else { out })
}

/// Most pages saved with an alpha channel do not use it, nor any colour.
/// Send only the distinct channels and always keep a nontrivial alpha.
fn compact_rgba(mut packet: Vec<u8>) -> Vec<u8> {
    use rayon::prelude::*;
    const BLOCK: usize = 16 * 1024;
    let pixels = packet[HEAD..].as_chunks::<4>().0;
    let count = pixels.len();
    if count < 262144 || count * 4 != packet.len() - HEAD {
        return packet;
    }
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
        (false, false) => return packet,
    };
    // Whole rows are not needed here. Pack independent blocks, then close
    // the gaps in the same allocation.
    let body = &mut packet[HEAD..];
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
    packet.truncate(HEAD + count * channels);
    packet.shrink_to_fit();
    packet
}

fn png(data: &[u8], compact: bool) -> Option<Vec<u8>> {
    let (dpi, gamma) = resolution::png(data)?;
    let compact = compact && gamma.is_none();
    let mut pixels = match data.get(24..29)? {
        [8, 6, 0, 0, 0] => scanlines::decode::<4>(data, dpi, compact)?,
        [8, kind @ (0 | 2 | 4), 0, 0, 0] if compact => {
            // A colour key or an optional palette requires the regular
            // PNG reader. Never drop transparency while reducing traffic.
            match kind {
                0 => scanlines::decode::<1>(data, dpi, true),
                4 => scanlines::decode::<2>(data, dpi, true),
                _ => scanlines::decode::<3>(data, dpi, true),
            }
            .or_else(|| read_png(data, dpi, true))?
        }
        _ => read_png(data, dpi, compact)?,
    };
    if let Some(gamma) = gamma {
        let table: [u8; 256] = std::array::from_fn(|value| {
            let linear = (value as f64 / 255.).powf(100000. / f64::from(gamma));
            let out = if linear <= 0.0031308 {
                12.92 * linear
            } else {
                1.055 * linear.powf(1. / 2.4) - 0.055
            };
            (255. * out).round() as u8
        });
        for color in pixels[HEAD..].as_chunks_mut::<4>().0 {
            for c in &mut color[..3] {
                *c = table[*c as usize];
            }
        }
    }
    Some(pixels)
}
fn read_png(data: &[u8], dpi: f64, compact: bool) -> Option<Vec<u8>> {
    use png::{ColorType, Transformations};
    let mut decoder = png::Decoder::new(Cursor::new(data));
    decoder.set_limits(png::Limits {
        bytes: 64 * 1024 * 1024,
    });
    decoder.set_transformations(Transformations::EXPAND);
    let mut reader = decoder.read_info().ok()?;
    let info = reader.info();
    if info.bit_depth == png::BitDepth::Sixteen || info.animation_control.is_some() {
        return None;
    }
    let count = u64::from(info.width) * u64::from(info.height);
    let channels = if compact && count >= 262144 {
        reader.output_color_type().0.samples()
    } else {
        4
    };
    let mut out = packet(info.width as usize, info.height as usize, dpi, channels)?;
    let n = reader.output_buffer_size()?;
    if n > out.len() - HEAD {
        return None;
    }
    let image = reader.next_frame(&mut out[HEAD..]).ok()?;
    reader.finish().ok()?;
    if image.buffer_size() != n || image.bit_depth != png::BitDepth::Eight {
        return None;
    }
    if channels != 4 {
        return (image.color_type.samples() == channels && n == out.len() - HEAD).then_some(out);
    }
    let pixels = &mut out[HEAD..];
    if image.color_type != ColorType::Rgba {
        let step = image.color_type.samples();
        if n != pixels.len() / 4 * step {
            return None;
        }
        for i in (0..pixels.len() / 4).rev() {
            let src = i * step;
            let v = pixels[src];
            let pixel = match image.color_type {
                ColorType::Grayscale => [v, v, v, 255],
                ColorType::GrayscaleAlpha => [v, v, v, pixels[src + 1]],
                ColorType::Rgb => [v, pixels[src + 1], pixels[src + 2], 255],
                _ => return None,
            };
            pixels[i * 4..i * 4 + 4].copy_from_slice(&pixel);
        }
    }
    Some(out)
}
#[cfg(test)]
fn decode(bytes: &[u8]) -> Option<Vec<u8>> {
    decode_for_view(bytes, false)
}

fn decode_for_view(bytes: &[u8], compact: bool) -> Option<Vec<u8>> {
    if bytes.len() > MAX_INPUT {
        return None;
    }
    match bytes.get(..4)? {
        b"\x89PNG" => png(bytes, compact),
        b"RIFF" if bytes.get(8..12)? == b"WEBP" => webp(bytes, compact),
        [0xff, 0xd8, 0xff, _] => jpeg::decode(bytes, compact),
        _ => None,
    }
}
/// The file itself, unless it changed since the editor listed it.
fn load(files: &Files, args: &Value) -> Result<Vec<u8>> {
    let key: Key = serde_json::from_value(args["key"].clone())?;
    let expected = args["stamp"].as_str().context("NotReadableError")?;
    files.inspect(&key, Some(expected), |mut file, len| {
        ensure!(len <= MAX_INPUT as u64, "NotSupportedError");
        let mut bytes = vec![0; len as usize];
        file.read_exact(&mut bytes)?;
        Ok(bytes)
    })
}
pub fn read(files: &Files, args: &Value, body: &[u8]) -> Result<Vec<u8>> {
    let compact = args["compact"] == true;
    if !body.is_empty() {
        return decode_for_view(body, compact).context("NotSupportedError");
    }
    decode_for_view(&load(files, args)?, compact).context("NotSupportedError")
}
#[cfg(test)]
mod tests {
    use super::*;
    use png::{BitDepth, ColorType, Filter};
    fn file(
        w: u32,
        h: u32,
        kind: ColorType,
        bits: BitDepth,
        filter: Filter,
        raw: &[u8],
    ) -> Vec<u8> {
        let mut bytes = Vec::new();
        let mut encoder = png::Encoder::new(&mut bytes, w, h);
        encoder.set_color(kind);
        encoder.set_depth(bits);
        encoder.set_filter(filter);
        if kind == ColorType::Indexed {
            encoder.set_palette(vec![255u8, 14, 55, 0, 254, 19, 128, 19, 9, 83, 1, 199]);
            encoder.set_trns(vec![0u8, 155, 255, 255]);
        }
        let mut writer = encoder.write_header().unwrap();
        writer.write_image_data(raw).unwrap();
        writer.finish().unwrap();
        bytes
    }
    #[test]
    fn png_full_rgba_fast_path_matches_independent_scanline_decoder() {
        for (w, h) in [(1, 137), (2, 9), (311, 1), (107, 98), (1800, 311)] {
            let mut state = 343u32;
            let source: Vec<u8> = (0..4 * w * h)
                .map(|_| {
                    state = state.wrapping_mul(1664525).wrapping_add(1013904223);
                    (state >> 24) as u8
                })
                .collect();
            for filter in [
                Filter::NoFilter,
                Filter::Sub,
                Filter::Up,
                Filter::Avg,
                Filter::Paeth,
                Filter::Adaptive,
            ] {
                let b = file(w, h, ColorType::Rgba, BitDepth::Eight, filter, &source);
                let actual = decode(&b).unwrap();
                assert_eq!(&actual[HEAD..], &source[..]);
                assert_eq!(actual, read_png(&b, 0., false).unwrap());
                let mut invalid = b;
                let at = invalid.len() / 2;
                invalid[at] ^= 1;
                assert!(decode(&invalid).is_none());
            }
        }
    }
    #[test]
    fn unused_alpha_and_colour_are_dropped_before_the_transfer() {
        let (w, h) = (701u32, 433u32);
        let make = |filter: Filter, edit: &dyn Fn(usize, &mut [u8; 4])| {
            let pixels: Vec<u8> = (0..w * h)
                .flat_map(|i| {
                    let v = i.wrapping_mul(2654435761).to_le_bytes()[2];
                    let mut p = [v, v, v, 255];
                    edit(i as usize, &mut p);
                    p
                })
                .collect();
            let data = file(w, h, ColorType::Rgba, BitDepth::Eight, filter, &pixels);
            let full = decode(&data).unwrap();
            assert_eq!(full[HEAD..], pixels);
            let small = decode_for_view(&data, true).unwrap();
            assert_eq!(small[..HEAD], full[..HEAD]);
            (pixels, small[HEAD..].to_vec())
        };
        let last = (w * h - 1) as usize;
        for filter in [Filter::NoFilter, Filter::Sub, Filter::Up, Filter::Paeth] {
            let (page, gray) = make(filter, &|_, _| {});
            assert!(gray.iter().eq(page.iter().step_by(4)));
            for at in [0, 16384, 98304, last] {
                let (page, colour) = make(filter, &|i, p| p[1] ^= u8::from(i == at));
                assert_eq!(colour.len(), 3 * page.len() / 4);
                assert!(
                    page.chunks(4)
                        .zip(colour.chunks(3))
                        .all(|(a, b)| a[..3] == *b)
                );
                let (page, alpha) = make(filter, &|i, p| p[3] -= u8::from(i == at));
                assert_eq!(page.len(), alpha.len() * 2);
                assert!(
                    page.as_chunks::<4>()
                        .0
                        .iter()
                        .zip(alpha.as_chunks::<2>().0)
                        .all(|(p, a)| [p[0], p[3]] == *a)
                );
                let (page, rgba) = make(filter, &|i, p| {
                    if i == at {
                        p[3] = 0;
                        p[2] ^= 127
                    }
                });
                assert_eq!(rgba, page);
            }
        }
    }
    #[test]
    fn png_scanlines_and_alpha_match_the_standard_decoder() {
        let (w, h) = (623, 423);
        for kind in [
            ColorType::Grayscale,
            ColorType::GrayscaleAlpha,
            ColorType::Rgb,
        ] {
            let n = kind.samples();
            let samples: Vec<_> = (0..w as usize * h as usize * n)
                .map(|p| {
                    let mut v = (p as u32).wrapping_mul(8918399);
                    v ^= v >> 17;
                    v.wrapping_mul(747796405).rotate_left(17) as u8
                })
                .collect();
            for filter in [
                Filter::NoFilter,
                Filter::Sub,
                Filter::Up,
                Filter::Avg,
                Filter::Paeth,
                Filter::Adaptive,
            ] {
                let b = file(w, h, kind, BitDepth::Eight, filter, &samples);
                let read = |b: &[u8]| match n {
                    1 => scanlines::decode::<1>(b, 112., true),
                    2 => scanlines::decode::<2>(b, 112., true),
                    _ => scanlines::decode::<3>(b, 112., true),
                };
                let bytes = read(&b).unwrap();
                assert_eq!(&bytes[HEAD..], &samples);
                assert_eq!(bytes, read_png(&b, 112., true).unwrap());
                assert_eq!(decode_for_view(&b, true).unwrap()[HEAD..], samples);
                let mut b = b;
                let mid = b.len() / 2;
                b[mid] ^= 1;
                assert!(read(&b).is_none());
            }
        }
        let mut b = Vec::new();
        let mut writer = png::Encoder::new(&mut b, w, h);
        writer.set_color(ColorType::Grayscale);
        writer.set_trns(vec![0, 47]);
        let mut writer = writer.write_header().unwrap();
        writer
            .write_image_data(&vec![47; (w * h) as usize])
            .unwrap();
        writer.finish().unwrap();
        assert!(scanlines::decode::<1>(&b, 0., true).is_none());
        let img = decode_for_view(&b, true).unwrap();
        assert_eq!(img.len(), HEAD + 2 * (w * h) as usize);
        assert!(img[HEAD..].as_chunks::<2>().0.iter().all(|p| *p == [47, 0]));
    }

    #[test]
    fn png_gray_sub_unfilters_all_tail_lengths_and_wrapping_sums() {
        for width in 1..=97 {
            let mut deltas: Vec<_> = (0..width)
                .map(|i| (i * 74137 + width * 98307) as u8)
                .collect();
            let mut expected = deltas.clone();
            for i in 1..width {
                expected[i] = expected[i].wrapping_add(expected[i - 1]);
            }
            scanlines::sub::<1>(&mut deltas);
            assert_eq!(deltas, expected);
        }
    }
    #[test]
    fn png_expands_gray_rgb_palette_and_key_alpha_without_premultiplication() {
        let samples: &[(_, _, &[u8], &[u8])] = &[
            (
                ColorType::Grayscale,
                BitDepth::One,
                &[0b01010000],
                &[
                    0, 0, 0, 255, 255, 255, 255, 255, 0, 0, 0, 255, 255, 255, 255, 255,
                ],
            ),
            (
                ColorType::GrayscaleAlpha,
                BitDepth::Eight,
                &[1, 0, 2, 127, 3, 200, 4, 255],
                &[1, 1, 1, 0, 2, 2, 2, 127, 3, 3, 3, 200, 4, 4, 4, 255],
            ),
            (
                ColorType::Indexed,
                BitDepth::Two,
                &[0b00011011],
                &[
                    255, 14, 55, 0, 0, 254, 19, 155, 128, 19, 9, 255, 83, 1, 199, 255,
                ],
            ),
            (
                ColorType::Rgb,
                BitDepth::Eight,
                &[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
                &[0, 1, 2, 255, 3, 4, 5, 255, 6, 7, 8, 255, 9, 10, 11, 255],
            ),
        ];
        for &(kind, bits, raw, expected) in samples {
            let png = file(4, 1, kind, bits, Filter::Adaptive, raw);
            assert_eq!(&decode(&png).unwrap()[HEAD..], expected);
        }
        let high = file(
            4,
            1,
            ColorType::Grayscale,
            BitDepth::Sixteen,
            Filter::Up,
            &[0; 8],
        );
        assert!(decode(&high).is_none());
    }
    #[test]
    fn large_gray_and_srgb_images_can_travel_without_redundant_components() {
        let (w, h) = (621, 449);
        for channels in 1..=4 {
            let original: Vec<_> = (0..w * h)
                .map(|i| {
                    let r = (i * 111 / 39) as u8;
                    let g = if channels < 3 { r } else { (i % 135) as u8 };
                    let a = if channels == 1 || channels == 3 {
                        255
                    } else {
                        (i * 5 / 3) as u8
                    };
                    [r, g, r, a]
                })
                .collect();
            for jpeg in [false, true] {
                let image =
                    crate::export::from_canvas(original.as_flattened().to_vec(), w, h, jpeg, 92)
                        .unwrap();
                let full = decode(&image).unwrap();
                let short = decode_for_view(&image, true).unwrap();
                let expected = if jpeg {
                    if channels < 3 { 1 } else { 3 }
                } else {
                    channels
                };
                assert_eq!(&short[..HEAD], &full[..HEAD]);
                assert_eq!(short.len(), HEAD + w * h * expected);
                for (p, s) in full[HEAD..]
                    .as_chunks::<4>()
                    .0
                    .iter()
                    .zip(short[HEAD..].chunks_exact(expected))
                {
                    if expected == 2 {
                        assert_eq!(s, &[p[0], p[3]]);
                    } else {
                        assert_eq!(s, &p[..expected]);
                    }
                    if expected < 3 {
                        assert_eq!([p[1], p[2]], [p[0]; 2]);
                    }
                    if expected % 2 == 1 {
                        assert_eq!(p[3], 255);
                    }
                }
            }
        }
    }
    #[test]
    fn rejects_missing_truncated_or_oversized_input() {
        let raw = vec![183; 6 * 23 * 4];
        let png = file(6, 23, ColorType::Rgba, BitDepth::Eight, Filter::Sub, &raw);
        let jpg = crate::export::from_canvas(raw, 6, 23, true, 95).unwrap();
        assert_eq!(decode(&jpg).unwrap().len(), HEAD + 6 * 23 * 4);
        for b in [&jpg, &png] {
            for cut in 0..b.len() {
                assert!(
                    decode(&b[..cut]).is_none(),
                    "Truncated length {cut} of {}",
                    b.len()
                );
            }
        }
        for size in [[usize::MAX, 0], [1, 60001], [32 * 1024, 32768], [0, 9]] {
            assert!(packet(size[0], size[1], 0., 4).is_none());
        }
    }
}
