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

fn dimensions(r: &mut (impl Read + Seek)) -> Result<[usize; 2]> {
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

fn composite(r: &mut (impl Read + Seek), info: &Header, longest: usize) -> Result<Preview> {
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
    let mut data = Vec::with_capacity(HEADER + width * height * 4 + xmp.len());
    for v in [w, h, width, height, by, xmp.len()] {
        data.extend_from_slice(&(v as u32).to_le_bytes());
    }
    data.resize(HEADER + width * height * 4, 255);
    let mut black = if used == 4 {
        vec![0u32; width * height]
    } else {
        vec![]
    };
    let mut sums = vec![0u32; width];
    let mut encoded = Vec::new();
    let mut row = vec![0u8; row_bytes];
    let area = (step * step) as f64;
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
        for y in 0..height {
            sums.fill(0);
            for j in 0..step {
                if packed {
                    let n = length(c * h + y * step + j);
                    ensure!(
                        (1..=row_bytes * 2 + 128).contains(&n),
                        "Invalid packed row length"
                    );
                    encoded.resize(n, 0);
                    r.read_exact(&mut encoded)?;
                    typer_engine::packbits::unpack(&encoded, &mut row)
                        .context("Invalid packed row")?;
                } else {
                    r.read_exact(&mut row)?;
                }
                match (step, sample) {
                    (1, 1) => {
                        for (sum, &v) in sums.iter_mut().zip(&row) {
                            *sum = u32::from(v);
                        }
                    }
                    _ => {
                        for (sum, group) in sums.iter_mut().zip(row.chunks_exact(step * sample)) {
                            *sum += group
                                .iter()
                                .step_by(sample)
                                .map(|&v| u32::from(v))
                                .sum::<u32>();
                        }
                    }
                }
            }
            for (x, &sum) in sums.iter().enumerate() {
                let i = y * width + x;
                if c == 3 {
                    black[i] = sum;
                    continue;
                }
                let k = if used == 4 {
                    f64::from(black[i]) / area / 255.
                } else {
                    1.
                };
                let value = (f64::from(sum) / area * k).round_ties_even() as u8;
                let at = HEADER + i * 4;
                if used == 1 {
                    data[at..at + 3].fill(value);
                } else {
                    data[at + c] = value;
                }
            }
        }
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
    let result = composite(&mut r, &info, longest)?;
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
