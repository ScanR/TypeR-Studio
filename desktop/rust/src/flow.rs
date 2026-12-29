//! Direct, bounded reads of closed chapter pages. The layered section of a
//! PSD or PSB can be gigabytes long. Only seek over it. Row buffers and a
//! reduced composite suffice even for PackBits with 32-bit PSB row counts.
use crate::{
    files::{Files, Key},
    protocol::Output,
};
use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value, json};
use std::io::{BufReader, Read, Seek, SeekFrom};

const MAX_SIDE: usize = 300_000;
const MAX_OUTPUT: usize = 24 * 1024 * 1024;
const MAX_XMP: usize = 8 * 1024 * 1024;
const HEADER: usize = 6 * 4;

fn bytes<const N: usize>(r: &mut impl Read) -> Result<[u8; N]> {
    let mut buf = [0; N];
    r.read_exact(&mut buf)?;
    Ok(buf)
}
fn short(r: &mut impl Read) -> Result<usize> {
    Ok(u16::from_be_bytes(bytes(r)?) as usize)
}
fn word(r: &mut impl Read) -> Result<usize> {
    Ok(u32::from_be_bytes(bytes(r)?) as usize)
}
fn seek(r: &mut impl Seek, position: u64) -> Result<()> {
    r.seek(SeekFrom::Start(position))?;
    Ok(())
}

pub(crate) fn dimensions(r: &mut (impl Read + Seek)) -> Result<[usize; 2]> {
    let head = bytes::<30>(r)?;
    let be = |i: usize| u32::from_be_bytes(head[i..i + 4].try_into().unwrap()) as usize;
    let le = |i: usize| u32::from_le_bytes(head[i..i + 4].try_into().unwrap()) as usize;
    let two = |i: usize| u16::from_le_bytes([head[i], head[i + 1]]) as usize;
    let size = match &head[..4] {
        b"8BPS" => [be(18), be(14)],
        b"\x89PNG" if &head[12..16] == b"IHDR" => [be(16), be(20)],
        b"RIFF" if &head[8..12] == b"WEBP" => match &head[12..16] {
            b"VP8X" => [
                1 + (le(24) & 0xffffff),
                1 + two(27) + (usize::from(head[29]) << 16),
            ],
            b"VP8L" => [1 + (le(21) & 0x3fff), 1 + ((le(21) >> 14) & 0x3fff)],
            b"VP8 " => [two(26) & 0x3fff, two(28) & 0x3fff],
            _ => bail!("Unknown WebP"),
        },
        b"II*\0" | b"MM\0*" => crate::tiff::dimensions(r)?,
        _ if head[..2] == [255, 216] => {
            let mut offset = 2u64;
            loop {
                ensure!(offset < 1 << 20, "Missing JPEG header");
                seek(r, offset)?;
                let [prefix, marker] = bytes(r)?;
                ensure!(prefix == 255, "Invalid JPEG");
                if marker == 255 {
                    offset += 1;
                    continue;
                }
                let length = short(r)?;
                ensure!(length >= 2, "Invalid JPEG segment");
                if (192..=207).contains(&marker) && !matches!(marker, 196 | 200 | 204) {
                    let _depth = bytes::<1>(r)?;
                    let height = short(r)?;
                    break [short(r)?, height];
                }
                offset += 2 + length as u64;
            }
        }
        _ => bail!("Unknown image"),
    };
    ensure!(
        size.iter().all(|v| (1..=MAX_SIDE).contains(v)),
        "Invalid image dimensions"
    );
    Ok(size)
}

struct Header {
    w: usize,
    h: usize,
    planes: usize,
    used: usize,
    sample: usize,
    large: bool,
    xmp: Vec<u8>,
}
fn header(r: &mut (impl Read + Seek), len: u64, reading: bool) -> Result<Header> {
    ensure!(&bytes::<4>(r)? == b"8BPS", "Unknown format");
    let large = match short(r)? {
        1 => false,
        2 => true,
        _ => bail!("Bad PSD version"),
    };
    let _reserved = bytes::<6>(r)?;
    let planes = short(r)?;
    let h = word(r)?;
    let w = word(r)?;
    let sample = match short(r)? {
        8 => 1,
        16 => 2,
        _ => bail!("Unknown depth"),
    };
    let used = match short(r)? {
        1 => 1,
        3 => 3,
        4 => 4,
        _ => bail!("Unknown color mode"),
    };
    ensure!(
        w > 0
            && h > 0
            && w <= MAX_SIDE
            && h <= MAX_SIDE
            && w * h <= 1024 * 1024 * 1024
            && (used..=56).contains(&planes),
        "Invalid PSD dimensions"
    );
    let resources = 30 + word(r)? as u64;
    seek(r, resources)?;
    let size = word(r)? as u64;
    let layers = resources + 4 + size;
    ensure!(
        layers < len && size <= 128 * 1024 * 1024,
        "Invalid resource section"
    );
    let mut xmp = Vec::new();
    let mut at = resources + 4;
    let mut count = 0;
    while at + 12 <= layers {
        count += 1;
        ensure!(count <= 65536, "Too many PSD resources");
        seek(r, at + 4)?;
        let id = short(r)?;
        let name = 1 + u64::from(bytes::<1>(r)?[0]);
        at += 6 + name.next_multiple_of(2);
        seek(r, at)?;
        let bytes = word(r)?;
        at += 4;
        ensure!(at + bytes as u64 <= layers, "Truncated resource");
        if id == 1057 && bytes >= 5 {
            let flag = crate::flow::bytes::<5>(r)?;
            ensure!(flag[4] != 0, "Open layers to render this page");
            if !reading {
                break;
            }
        } else if id == 1060 && reading {
            ensure!(bytes <= MAX_XMP, "Large XMP block");
            xmp.resize(bytes, 0);
            r.read_exact(&mut xmp)?;
        }
        at += (bytes as u64).next_multiple_of(2);
    }
    seek(r, layers)?;
    let length = if large {
        u64::from_be_bytes(bytes(r)?)
    } else {
        word(r)? as u64
    };
    let image = (layers + if large { 8 } else { 4 })
        .checked_add(length)
        .context("Invalid PSB length")?;
    ensure!(image < len, "Missing PSD composite");
    seek(r, image)?;
    Ok(Header {
        w,
        h,
        planes,
        used,
        sample,
        large,
        xmp,
    })
}

struct Preview {
    data: Vec<u8>,
    width: usize,
    height: usize,
    by: usize,
}
impl Preview {
    fn margins(&self) -> Value {
        let step = self.by;
        let (w, h) = (self.width / step, self.height / step);
        let y0 = (h as f64 * 0.04).floor() as usize;
        let y1 = (h as f64 * 0.96).ceil() as usize;
        let mut ink = vec![0usize; w];
        let count = (step * step) as f64;
        for y in y0..y1 {
            for (x, n) in ink.iter_mut().enumerate() {
                let mut sums = [0u32; 3];
                for dy in 0..step {
                    let start = HEADER + ((y * step + dy) * self.width + x * step) * 4;
                    for p in self.data[start..start + step * 4].as_chunks::<4>().0 {
                        for c in 0..3 {
                            sums[c] += u32::from(p[c]);
                        }
                    }
                }
                let [r, g, b] = sums.map(|v| (f64::from(v) / count).round_ties_even());
                *n += usize::from(0.299 * r + 0.587 * g + 0.114 * b < 160.);
            }
        }
        let drawn = |&v: &usize| v as f64 > (y1 - y0) as f64 * 0.02;
        match (ink.iter().position(drawn), ink.iter().rposition(drawn)) {
            (Some(l), Some(r)) => json!({"margins":[l as f64/w as f64,(w-1-r) as f64/w as f64]}),
            _ => json!({"margins":null}),
        }
    }
}

// Channels are read in reverse. For full resolution CMYK, keep K in the
// otherwise unused alpha byte until the last color arrives. The product
// divided by 255 cannot be exactly halfway between two integers.
fn store_row<const STRIDE: usize>(out: &mut [[u8; 4]], row: &[u8], used: usize, c: usize) {
    let pixels = out.iter_mut().zip(row.as_chunks::<STRIDE>().0);
    match (used, c) {
        (1, _) => {
            for (pixel, v) in pixels {
                *pixel = [v[0], v[0], v[0], 255];
            }
        }
        (3, 0) => {
            for (pixel, v) in pixels {
                pixel[0] = v[0];
            }
        }
        (3, 1) => {
            for (pixel, v) in pixels {
                pixel[1] = v[0];
            }
        }
        (3, 2) => {
            for (pixel, v) in pixels {
                pixel[2] = v[0];
            }
        }
        (4, 3) => {
            for (pixel, v) in pixels {
                pixel[3] = v[0];
            }
        }
        (4, _) => {
            for (pixel, v) in pixels {
                let value = (u16::from(pixel[3]) * u16::from(v[0]) + 127) / 255;
                pixel[c] = value as u8;
                if c == 0 {
                    pixel[3] = 255;
                }
            }
        }
        _ => unreachable!(),
    }
}

// A 16-bit channel uses the high byte, also when a row is reduced.
#[inline(always)]
fn add_row<const STRIDE: usize>(sums: &mut [u32], row: &[u8], step: usize) {
    for (sum, group) in sums.iter_mut().zip(row.chunks_exact(step * STRIDE)) {
        *sum += group
            .iter()
            .step_by(STRIDE)
            .map(|&v| u32::from(v))
            .sum::<u32>();
    }
}
fn sum_row<const STRIDE: usize>(sums: &mut [u32], row: &[u8], step: usize) {
    // A fixed group size lets the compiler vectorize the common reductions.
    match step {
        2 => add_row::<STRIDE>(sums, row, 2),
        3 => add_row::<STRIDE>(sums, row, 3),
        4 => add_row::<STRIDE>(sums, row, 4),
        5 => add_row::<STRIDE>(sums, row, 5),
        6 => add_row::<STRIDE>(sums, row, 6),
        7 => add_row::<STRIDE>(sums, row, 7),
        8 => add_row::<STRIDE>(sums, row, 8),
        _ => add_row::<STRIDE>(sums, row, step),
    }
}
// As with a Uint8ClampedArray, ties go to the even integer. Keep the
// original floating-point order for CMYK, where K must stay unrounded.
fn average(row: &mut [u8], sums: &[u32], black: &[u32], area: usize) {
    let target = row.iter_mut().zip(sums);
    if !black.is_empty() {
        let area = area as f64;
        for ((value, &sum), &k) in target.zip(black) {
            let black = f64::from(k) / area / 255.;
            *value = (f64::from(sum) / area * black).round_ties_even() as u8;
        }
    } else if area == 9 {
        for (value, &sum) in target {
            *value = ((sum + 4) / 9) as u8;
        }
    } else if area == 16 {
        for (value, &sum) in target {
            *value = ((sum + 7 + ((sum >> 4) & 1)) >> 4) as u8;
        }
    } else if area == 4 {
        for (value, &sum) in target {
            *value = ((sum + 1 + ((sum >> 2) & 1)) >> 2) as u8;
        }
    } else {
        for (value, &sum) in target {
            *value = (f64::from(sum) / area as f64).round_ties_even() as u8;
        }
    }
}

// Match the worker's second pass over already rounded RGB samples.
// CMYK must apply black before this average, and large pages can
// require both an initial reduction and this final pair of rows.
fn halve_display(pixels: &mut [u8], width: usize, height: usize) {
    let stride = width * 4;
    let mut row = vec![255; width / 2 * 4];
    for y in 0..height / 2 {
        let start = 2 * y * stride;
        let (top, bottom) = pixels[start..start + 2 * stride].split_at(stride);
        let input = top.as_chunks::<8>().0.iter().zip(bottom.as_chunks::<8>().0);
        for (out, (a, b)) in row.as_chunks_mut::<4>().0.iter_mut().zip(input) {
            for c in 0..3 {
                let sum =
                    u16::from(a[c]) + u16::from(a[c + 4]) + u16::from(b[c]) + u16::from(b[c + 4]);
                out[c] = ((sum + 1 + ((sum >> 2) & 1)) >> 2) as u8;
            }
        }
        pixels[y * row.len()..(y + 1) * row.len()].copy_from_slice(&row);
    }
}

fn composite(
    r: &mut (impl Read + Seek),
    info: &Header,
    longest: usize,
    display: bool,
) -> Result<Preview> {
    let Header {
        w,
        h,
        planes,
        used,
        sample,
        large,
        ref xmp,
    } = *info;
    let packed = match short(r)? {
        0 => false,
        1 => true,
        _ => bail!("Unsupported compression"),
    };
    let long = w.max(h);
    let step = (long / longest.max(2048)).max(1);
    let (width, height) = (w / step, h / step);
    let by = (long / longest / step).max(1);
    ensure!(
        width >= by && height >= by && width * height <= MAX_OUTPUT,
        "Unsupported shape"
    );
    let row_bytes = w * sample;
    let count_width = if large { 4 } else { 2 };
    let lengths = if packed {
        let mut lengths = vec![0u8; used * h * count_width];
        r.read_exact(&mut lengths)?;
        r.seek(SeekFrom::Current(
            ((planes - used) * h * count_width) as i64,
        ))?;
        lengths
    } else {
        vec![]
    };
    // For ordinary RGB/gray images, the worker's second average can
    // instead be taken while reading the original rows. Black ink is
    // applied before averaging and cannot be moved across that step.
    let reduced = display && used != 4 && step == 1 && by == 2;
    let (width, height, step, by) = if reduced {
        (width / 2, height / 2, 2, 1)
    } else {
        (width, height, step, by)
    };
    let mut data = Vec::with_capacity(HEADER + width * height * 4 + xmp.len());
    data.resize(HEADER + width * height * 4, 255);
    let mut black = if used == 4 && step > 1 {
        vec![0u32; width * height]
    } else {
        vec![]
    };
    let mut sums = if step > 1 {
        vec![0u32; width]
    } else {
        Vec::new()
    };
    let mut encoded = Vec::new();
    let mut row = vec![0u8; row_bytes];
    let start = r.stream_position()?;
    // CMYK must multiply the *unrounded* samples by K. Decode K first.
    let mut offsets = [start; 4];
    let length = |idx: usize| -> usize {
        if !packed {
            row_bytes
        } else if large {
            u32::from_be_bytes(lengths[4 * idx..4 * idx + 4].try_into().unwrap()) as usize
        } else {
            u16::from_be_bytes(lengths[2 * idx..2 * idx + 2].try_into().unwrap()) as usize
        }
    };
    for c in 1..used {
        let n = ((c - 1) * h..c * h).map(length).sum::<usize>();
        offsets[c] = offsets[c - 1] + n as u64;
    }
    for c in (0..used).rev() {
        seek(r, offsets[c])?;
        let mut read_row = |y: usize, row: &mut [u8]| -> Result<()> {
            if packed {
                let n = length(c * h + y);
                ensure!(
                    (1..=row_bytes * 2 + 128).contains(&n),
                    "Invalid packed row length"
                );
                encoded.resize(n, 0);
                r.read_exact(&mut encoded)?;
                typer_engine::packbits::unpack(&encoded, row).context("Invalid packed row")?;
            } else {
                r.read_exact(row)?;
            }
            Ok(())
        };
        for y in 0..height {
            sums.fill(0);
            for j in 0..step {
                read_row(y * step + j, &mut row)?;
                if step > 1 {
                    if sample == 1 {
                        sum_row::<1>(&mut sums, &row, step);
                    } else {
                        sum_row::<2>(&mut sums, &row, step);
                    }
                }
            }
            let at = y * width;
            let out = data[HEADER + at * 4..HEADER + (at + width) * 4]
                .as_chunks_mut::<4>()
                .0;
            if step == 1 {
                if sample == 1 {
                    store_row::<1>(out, &row, used, c);
                } else {
                    store_row::<2>(out, &row, used, c);
                }
            } else if c == 3 {
                black[at..at + width].copy_from_slice(&sums);
            } else {
                let k: &[u32] = if used == 4 {
                    &black[at..at + width]
                } else {
                    &[]
                };
                // The input row is dead. Reuse it for the averaged channel.
                average(&mut row[..width], &sums, k, step * step);
                store_row::<1>(out, &row[..width], used.min(3), c);
            }
        }
        // A trailing odd row does not contribute to the displayed pixels.
        // Validate it just as the unreduced decoder did.
        if reduced && h % 2 == 1 {
            read_row(h - 1, &mut row)?;
        }
    }
    let (width, height, by) = if display && by == 2 {
        halve_display(&mut data[HEADER..], width, height);
        let (w, h) = (width / 2, height / 2);
        data.truncate(HEADER + 4 * w * h);
        (w, h, 1)
    } else {
        (width, height, by)
    };
    for (field, v) in
        data[..HEADER]
            .as_chunks_mut::<4>()
            .0
            .iter_mut()
            .zip([w, h, width, height, by, xmp.len()])
    {
        *field = (v as u32).to_le_bytes();
    }
    data.extend_from_slice(xmp);
    Ok(Preview {
        data,
        width,
        height,
        by,
    })
}

fn preview(mut r: impl Read + Seek, len: u64, args: &Value) -> Result<Output> {
    let task = args["ask"].as_str().context("DataError")?;
    if task == "size" {
        return Ok(Output::Json(json!({"size":dimensions(&mut r)?})));
    }
    let info = header(&mut r, len, task == "reading")?;
    let longest = match task {
        "margins" => 512,
        "reading" => ((info.h as f64 / info.w as f64).max(1.) * 1500.)
            .round()
            .min(12000.) as usize,
        "picture" => (args["longest"].as_u64().unwrap_or(0) as usize).clamp(1, 12000),
        _ => bail!("DataError"),
    };
    let display = task == "reading" && args["display"] == true;
    let result = composite(&mut r, &info, longest, display)?;
    Ok(if task == "margins" {
        Output::Json(result.margins())
    } else {
        Output::Bytes(result.data)
    })
}

pub fn inspect(files: &Files, args: &Value) -> Result<Output> {
    if args.get("member").is_some() {
        // Use the very same revision, name and CRC checks as a full read.
        // Only the reduced composite, margins or dimensions cross the bridge.
        let page = crate::archive::read(files, args)?;
        return preview(std::io::Cursor::new(&page), page.len() as u64, args);
    }
    let key: Key = serde_json::from_value(args["key"].clone())?;
    files.inspect(&key, args["stamp"].as_str(), |file, len| {
        preview(BufReader::with_capacity(64 * 1024, file), len, args)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cmyk_matches_the_clamped_array_for_every_pair_of_inks() {
        let gray: Vec<u8> = (0..=255).collect();
        let mut pixels = vec![[255; 4]; 256];
        for k in 0..=255u8 {
            store_row::<1>(&mut pixels, &[k; 256], 4, 3);
            for c in (0..3).rev() {
                store_row::<1>(&mut pixels, &gray, 4, c);
            }
            for (p, &v) in pixels.iter().zip(&gray) {
                let expected = (f64::from(v) * (f64::from(k) / 255.)).round_ties_even() as u8;
                assert_eq!(*p, [expected, expected, expected, 255]);
            }
        }
    }

    #[test]
    fn reading_average_rounds_ties_even_and_skips_partial_edges() {
        let w = 2 * 1021 + 1;
        let mut pixels = vec![255; 4 * w * 3];
        for sum in 0..=1020usize {
            for (part, offset) in [0, 1, w, w + 1].into_iter().enumerate() {
                let v = sum.saturating_sub(255 * part).min(255) as u8;
                let start = 4 * (2 * sum + offset);
                pixels[start..start + 4].copy_from_slice(&[v, 255 - v, 211, 255]);
            }
        }
        halve_display(&mut pixels, w, 3);
        for (sum, pixel) in pixels[..4 * 1021].as_chunks::<4>().0.iter().enumerate() {
            let rounded = |n: usize| (n as f64 / 4.).round_ties_even() as u8;
            assert_eq!(*pixel, [rounded(sum), rounded(1020 - sum), 211, 255]);
        }
    }
    #[test]
    fn reduced_rows_ignore_low_bytes_and_partial_groups() {
        for step in 2..=MAX_SIDE / 2048 {
            let width = step * 19 + step - 1;
            let source: Vec<u8> = (0..width).map(|i| (i * 31 + i / 5) as u8).collect();
            let wide: Vec<u8> = source.iter().flat_map(|&v| [v, v ^ 0xff]).collect();
            let mut first = [987; 19];
            let mut second = first;
            sum_row::<1>(&mut first, &source, step);
            sum_row::<2>(&mut second, &wide, step);
            for (x, chunk) in source.chunks_exact(step).enumerate() {
                let sum = 987 + chunk.iter().map(|&v| u32::from(v)).sum::<u32>();
                assert_eq!(first[x], sum);
                assert_eq!(second[x], sum);
            }
        }
        for area in [4, 9, 16, 25, 36, 49, 64] {
            let sums: Vec<u32> = (0..=255 * area as u32).collect();
            let mut row = vec![0; sums.len()];
            average(&mut row, &sums, &[], area);
            for (value, sum) in row.into_iter().zip(sums) {
                assert_eq!(
                    value,
                    (f64::from(sum) / area as f64).round_ties_even() as u8
                );
            }
        }
    }
}
