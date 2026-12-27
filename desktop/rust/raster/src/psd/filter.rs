//! Unfiltered Smart Object pixels in a Photoshop FEid block. Unlike
//! 8BPS channel data the row lengths are always 32-bit and a literal
//! ends before any pair, even a repeat of just two pixels.
use crate::pixels::with;
const LIMIT: usize = 128 * 1024 * 1024;
struct Picture<'a> {
    width: usize,
    height: usize,
    left: i64,
    top: i64,
    stride: usize,
    source: &'a [[u8; 4]],
}

fn pack(mut line: &[u8], output: &mut Vec<u8>) {
    while !line.is_empty() {
        let end = 128.min(line.len());
        let value = line[0];
        let mut i = 1;
        if end > 1 && line[1] == value {
            if end == 128 && line[..128] == [value; 128] {
                i = 128;
            }
            while i < end && line[i] == value {
                i += 1;
            }
            output.extend_from_slice(&[(257 - i) as u8, value]);
        } else {
            while i + 16 <= end && i + 16 < line.len() {
                let a = &line[i..i + 17];
                let mut repeat = false;
                for j in 0..16 {
                    repeat |= a[j] == a[j + 1];
                }
                if repeat {
                    break;
                }
                i += 16;
            }
            while i < end && (i + 1 == line.len() || line[i] != line[i + 1]) {
                i += 1;
            }
            output.push((i - 1) as u8);
            output.extend_from_slice(&line[..i]);
        }
        line = &line[i..];
    }
}
fn repeat_bytes(out: &mut Vec<u8>, pattern: &[u8], count: usize) -> Option<()> {
    let start = out.len();
    let size = pattern.len().checked_mul(count)?;
    if size == 0 {
        return Some(());
    }
    if size > LIMIT - start {
        return None;
    }
    out.reserve(size);
    out.extend_from_slice(pattern);
    while out.len() - start < size {
        let n = out.len() - start;
        out.extend_from_within(start..start + n.min(size - n));
    }
    Some(())
}
impl Picture<'_> {
    fn plane(
        &self,
        out: &mut Vec<u8>,
        channel: u8,
        row: &mut [u8],
        blank: &mut Vec<u8>,
    ) -> Option<()> {
        let a = out.len();
        row.fill(if channel == 3 { 0 } else { 255 });
        blank.clear();
        pack(row, blank);
        // Pre-fill every row length for the empty part of the page.
        repeat_bytes(out, &(blank.len() as u32).to_be_bytes(), self.height)?;
        let x0 = self.left.clamp(0, self.width as i64) as usize;
        let x1 = (self.left + self.stride as i64).clamp(0, self.width as i64) as usize;
        let y0 = self.top.clamp(0, self.height as i64) as usize;
        let y1 = (self.top + (self.source.len() / self.stride) as i64).clamp(0, self.height as i64)
            as usize;
        if channel == 5 || x1 <= x0 || y1 <= y0 {
            return repeat_bytes(out, blank, self.height);
        }
        repeat_bytes(out, blank, y0)?;
        let dx = (x0 as i64 - self.left) as usize;
        for y in y0..y1 {
            let offset = (y as i64 - self.top) as usize * self.stride + dx;
            let source = self.source.get(offset..offset + x1 - x0)?;
            let target = &mut row[x0..x1];
            match channel {
                0..=2 => {
                    for (v, p) in target.iter_mut().zip(source) {
                        *v = if p[3] == 0 { 255 } else { p[channel as usize] };
                    }
                }
                3 => {
                    for (v, p) in target.iter_mut().zip(source) {
                        *v = p[3];
                    }
                }
                _ => {
                    for (v, &[r, g, b, a]) in target.iter_mut().zip(source) {
                        *v = if a == 0 {
                            255
                        } else {
                            (0.299 * f64::from(r)
                                + 0.587 * f64::from(g)
                                + 0.114 * f64::from(b)
                                + 0.5) as u8
                        };
                    }
                }
            }
            let start = out.len();
            if start > LIMIT - self.width * 2 {
                return None;
            }
            pack(row, out);
            let at = a + y * 4;
            let len = (out.len() - start) as u32;
            out[at..at + 4].copy_from_slice(&len.to_be_bytes());
        }
        repeat_bytes(out, blank, self.height - y1)
    }
    fn encode(&self, gray: bool, out: &mut Vec<u8>) -> Option<()> {
        let order: &[u8] = if gray { &[4, 3, 5] } else { &[0, 1, 2, 3, 5] };
        out.clear();
        out.resize(order.len() * 4, 0);
        let mut row = vec![0; self.width];
        let mut blank = Vec::new();
        for (i, &channel) in order.iter().enumerate() {
            let start = out.len();
            self.plane(out, channel, &mut row, &mut blank)?;
            let n = (out.len() - start) as u32;
            out[4 * i..4 * i + 4].copy_from_slice(&n.to_le_bytes());
        }
        Some(())
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn psd_filter(
    w: usize,
    h: usize,
    left: i32,
    top: i32,
    stride: usize,
    gray: u32,
) -> usize {
    if !(1..=300000).contains(&w)
        || !(1..=300000).contains(&h)
        || stride == 0
        || stride > 300000
        || w.checked_mul(h).is_none_or(|n| n > LIMIT)
    {
        return 0;
    }
    with(|p| {
        if !p.src.len().is_multiple_of(stride) {
            return 0;
        }
        let area = Picture {
            width: w,
            height: h,
            left: left.into(),
            top: top.into(),
            stride,
            source: &p.src,
        };
        if area.encode(gray != 0, &mut p.mask).is_none() {
            return 0;
        }
        p.mask.len()
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn short_literals_and_pairs_are_lossless() {
        let mut bytes = Vec::new();
        for n in 1..=513 {
            for salt in 1..8 {
                let raw: Vec<u8> = (0..n)
                    .map(|p| (((p * 17) ^ (p >> 3)) % salt) as u8)
                    .collect();
                bytes.clear();
                pack(&raw, &mut bytes);
                let mut decoded = vec![0; n];
                typer_channels::unpack(&bytes, &mut decoded).unwrap();
                assert_eq!(raw, decoded);
            }
        }
        bytes.clear();
        pack(&[0, 255, 255, 0, 255, 255], &mut bytes);
        assert_eq!(bytes, [0, 0, 255, 255, 0, 0, 255, 255]);
    }
}
