//! Decode the first full composite in a TIFF document. Each strip or tile
//! has its own bounded buffer. Photoshop private data and extra spot channels
//! are never copied. JPEG tiles keep the platform image decoder.
mod directory;
mod unpack;
use crate::files::Files;
use anyhow::{Context, Result, ensure};
use directory::Directory;
use serde_json::Value;
use std::io::{BufReader, Cursor, Read, Seek, SeekFrom};

const MAX_BLOCK: usize = 256 * 1024 * 1024;
const MAX_PIXELS: usize = 32 * 1024 * 1024;
const HEADER: usize = 24;

pub fn dimensions(input: &mut (impl Read + Seek)) -> Result<[usize; 2]> {
    let len = input.seek(SeekFrom::End(0))?;
    let page = directory::read(input, len, true)?;
    Ok([page.width, page.height])
}
struct Spec<'a> {
    dir: &'a Directory,
    tw: usize,
    th: usize,
    tiled: bool,
    blocks: usize,
    per: usize,
    depth: usize,
    photo: usize,
    colors: usize,
    alpha: usize,
    compression: usize,
    predict: bool,
    fill: usize,
    planar: bool,
    offsets: &'a [f64],
    lengths: &'a [f64],
    palette: &'a [f64],
}
impl<'a> Spec<'a> {
    fn parse(dir: &'a Directory, len: u64) -> Result<Self> {
        let (w, h) = (dir.w, dir.h);
        let tag = |t, d| dir.number(t, d);
        let photo = tag(262, 999);
        let colors = *[1, 1, 3, 1, 0, 4].get(photo).context("NotSupportedError")?;
        let alpha = match tag(338, 0) {
            a @ (1 | 2) => a,
            _ => 0,
        };
        let depth = tag(258, 1);
        let samples = tag(277, 1);
        let fill = tag(266, 1);
        let layout = tag(284, 1);
        let compression = tag(259, 1);
        let predictor = tag(317, 1);
        ensure!(
            w <= 65535
                && h <= 65535
                && w * h <= MAX_PIXELS
                && colors > 0
                && matches!(layout, 1 | 2),
            "NotSupportedError"
        );
        ensure!(
            matches!(depth, 1 | 8 | 16)
                && dir.values(258).iter().all(|&x| x == depth as f64)
                && dir.values(339).iter().all(|&x| x == 1.),
            "NotSupportedError"
        );
        ensure!(
            samples >= colors + usize::from(alpha > 0)
                && samples <= 256
                && (depth != 1 || samples == 1),
            "DataError"
        );
        ensure!(
            matches!(compression, 1 | 4 | 5 | 8 | 32946 | 32773)
                && (compression != 4 || depth == 1),
            "NotSupportedError"
        );
        ensure!(
            (fill == 1 || fill == 2 && compression == 4)
                && (predictor == 1 || predictor == 2 && depth != 1),
            "NotSupportedError"
        );
        ensure!(
            photo != 5 || tag(332, 1) == 1 && alpha == 0,
            "NotSupportedError"
        );
        let palette = dir.values(320);
        ensure!(
            photo != 3 || depth == 8 && palette.len() == 768 && alpha == 0,
            "DataError"
        );
        let tiled = !dir.values(322).is_empty();
        let tw = if tiled { tag(322, 0) } else { w };
        let th = if tiled {
            tag(323, 0)
        } else {
            tag(278, h).min(h)
        };
        ensure!(
            (1..=65535).contains(&tw) && (1..=65535).contains(&th) && tw * th <= MAX_PIXELS,
            "NotSupportedError"
        );
        let planar = samples > 1 && layout == 2;
        let blocks = w.div_ceil(tw) * h.div_ceil(th);
        let offsets = dir.values(if tiled { 324 } else { 273 });
        let lengths = dir.values(if tiled { 325 } else { 279 });
        ensure!(
            offsets.len() == blocks * if planar { samples } else { 1 }
                && offsets.len() == lengths.len(),
            "DataError"
        );
        for (&at, &bytes) in offsets.iter().zip(lengths) {
            ensure!(
                at > 0. && bytes > 0. && at + bytes <= len as f64,
                "DataError"
            );
        }
        let per = if planar { 1 } else { samples };
        ensure!(
            (tw * per * depth).div_ceil(8) * th <= MAX_BLOCK,
            "NotSupportedError"
        );
        Ok(Self {
            dir,
            tw,
            th,
            tiled,
            blocks,
            per,
            depth,
            photo,
            colors,
            alpha,
            compression,
            predict: predictor == 2,
            fill,
            planar,
            offsets,
            lengths,
            palette,
        })
    }
    fn block(
        &self,
        r: &mut (impl Read + Seek),
        len: u64,
        index: usize,
        rows: usize,
    ) -> Result<Vec<u8>> {
        let at = self.offsets[index] as u64;
        let size = self.lengths[index] as usize;
        let stride = (self.tw * self.per * self.depth).div_ceil(8);
        ensure!(size <= MAX_BLOCK, "NotSupportedError");
        let bytes = directory::load(r, len, at, size)?;
        let mut raw = unpack::decode(bytes, rows * stride, self.compression, self.tw, self.fill)?;
        if self.predict {
            unpack::reverse_prediction(&mut raw, stride, self.per, self.depth, self.dir.endian);
        }
        Ok(raw)
    }
    fn pixel(&self, planes: &[Vec<u8>], x: usize, y: usize) -> [u8; 4] {
        let index = (y * self.tw + x) * self.per;
        let at = |c: usize| -> f64 {
            let (raw, i) = if self.planar {
                (&planes[c], index)
            } else {
                (&planes[0], index + c)
            };
            match self.depth {
                1 => {
                    if raw[y * self.tw.div_ceil(8) + x / 8] & (128 >> (x % 8)) != 0 {
                        255.
                    } else {
                        0.
                    }
                }
                16 => f64::from(self.dir.endian.short(&raw[2 * i..])),
                _ => f64::from(raw[i]),
            }
        };
        let maximum = if self.depth == 16 { 65535. } else { 255. };
        let a = if self.alpha == 0 {
            maximum
        } else {
            at(self.colors)
        };
        let scale = if self.alpha == 1 && a > 0. {
            255. / a
        } else {
            255. / maximum
        };
        let byte = |x: f64| x.round_ties_even() as u8;
        let alpha = byte(a * (255. / maximum));
        if self.photo == 3 {
            let key = at(0) as usize;
            let [r, g, b] = [0, 256, 512].map(|i| (self.palette[key + i] as u32 >> 8) as u8);
            [r, g, b, alpha]
        } else if self.colors == 1 {
            let v = at(0) * scale;
            let gray = byte(if self.photo == 0 { 255. - v } else { v });
            [gray, gray, gray, alpha]
        } else if self.colors == 4 {
            let black = at(3) / maximum;
            let [r, g, b] = [0, 1, 2].map(|i| byte((maximum - at(i)) * (1. - black) * scale));
            [r, g, b, alpha]
        } else {
            [
                byte(at(0) * scale),
                byte(at(1) * scale),
                byte(at(2) * scale),
                alpha,
            ]
        }
    }
    fn decode(&self, r: &mut (impl Read + Seek), len: u64) -> Result<Vec<u8>> {
        let d = self.dir;
        let width = d.width as isize;
        let last = (d.width * d.height - 1) as isize;
        let (origin, dx, dy) = [
            (0, 1, width),
            (width - 1, -1, width),
            (last, -1, -width),
            (last - width + 1, 1, -width),
            (0, width, 1),
            (width - 1, width, -1),
            (last, -width, -1),
            (last - width + 1, -width, 1),
        ][d.orientation - 1];
        let mut out = vec![0; HEADER + d.w * d.h * 4];
        out[..4].copy_from_slice(&(d.width as u32).to_le_bytes());
        out[4..8].copy_from_slice(&(d.height as u32).to_le_bytes());
        out[8..16].copy_from_slice(&d.resolution.to_le_bytes());
        out[16] = u8::from(self.alpha != 0);
        let pixels = out[HEADER..].as_chunks_mut::<4>().0;
        let mut index = 0;
        let count = if self.planar {
            self.colors + usize::from(self.alpha != 0)
        } else {
            1
        };
        for top in (0..d.h).step_by(self.th) {
            for left in (0..d.w).step_by(self.tw) {
                let rows = if self.tiled {
                    self.th
                } else {
                    self.th.min(d.h - top)
                };
                let mut planes = Vec::with_capacity(count);
                for c in 0..count {
                    planes.push(self.block(r, len, index + c * self.blocks, rows)?);
                }
                index += 1;
                let cols = self.tw.min(d.w - left);
                for y in 0..rows.min(d.h - top) {
                    let mut dst = origin + (top + y) as isize * dy + left as isize * dx;
                    if dx == 1
                        && self.depth == 8
                        && self.photo == 2
                        && !self.planar
                        && self.alpha != 1
                        && self.per <= 4
                    {
                        let start = y * self.tw * self.per;
                        let raw = &planes[0][start..start + cols * self.per];
                        let slice = &mut pixels[dst as usize..dst as usize + cols];
                        if self.alpha == 2 {
                            slice.copy_from_slice(raw.as_chunks::<4>().0);
                        } else {
                            for (v, s) in slice.iter_mut().zip(raw.chunks_exact(self.per)) {
                                *v = [s[0], s[1], s[2], 255];
                            }
                        }
                    } else {
                        for x in 0..cols {
                            pixels[dst as usize] = self.pixel(&planes, x, y);
                            dst += dx;
                        }
                    }
                }
            }
        }
        Ok(out)
    }
}

fn read(r: &mut (impl Read + Seek), len: u64) -> Result<Vec<u8>> {
    let dir = directory::read(r, len, false)?;
    Spec::parse(&dir, len)?.decode(r, len)
}
pub fn decode(files: &Files, args: &Value, body: &[u8]) -> Result<Vec<u8>> {
    if args["key"].is_null() {
        return read(&mut Cursor::new(body), body.len() as u64);
    }
    let key = serde_json::from_value(args["key"].clone())?;
    let stamp = args["stamp"].as_str().context("DataError")?;
    files.inspect(&key, Some(stamp), |file, len| {
        read(&mut BufReader::with_capacity(64 * 1024, file), len)
    })
}
