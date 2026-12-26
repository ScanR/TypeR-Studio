//! Single allocation for non-interlaced RGBA8 scanned from the editor.
//! The samples start after the PNG filter bytes and move towards the
//! beginning of the same allocation as the filters are undone.
use libdeflater::{Decompressor, crc32};

fn be32(bytes: &[u8], at: usize) -> Option<usize> {
    Some(u32::from_be_bytes(bytes.get(at..at + 4)?.try_into().ok()?) as usize)
}
pub(super) fn rgba(bytes: &[u8], dpi: f64) -> Option<Vec<u8>> {
    use super::{HEAD, MAX_PIXELS};
    if bytes.get(..16)? != b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR" || bytes.get(24..29)? != [8, 6, 0, 0, 0]
    {
        return None;
    }
    let w = be32(bytes, 16)?;
    let h = be32(bytes, 20)?;
    if !(1..=60000).contains(&w) || !(1..=60000).contains(&h) || w * h > MAX_PIXELS {
        return None;
    }
    let step = 4 * w;
    let size = (step + 1) * h;
    let mut at = 8;
    let mut first = None;
    let mut more: Vec<u8> = Vec::new();
    let mut done = false;
    let mut after_data = false;
    while at + 12 <= bytes.len() {
        let len = be32(bytes, at)?;
        let end = at + 8 + len;
        let part = bytes.get(at + 4..end)?;
        if crc32(part) as usize != be32(bytes, end)? {
            return None;
        }
        match &part[..4] {
            b"IHDR" if at == 8 => {}
            b"IDAT" if !after_data => {
                if let Some(start) = first {
                    if more.is_empty() {
                        more.reserve(bytes.len().min(size));
                        more.extend_from_slice(start);
                    }
                    more.extend_from_slice(&part[4..]);
                } else {
                    first = Some(&part[4..]);
                }
            }
            b"IEND" if len == 0 && end + 4 == bytes.len() => {
                done = true;
                break;
            }
            b"sRGB" | b"cHRM" | b"pHYs" | b"gAMA" | b"sBIT" | b"eXIf" | b"tEXt" | b"iTXt"
            | b"zTXt" | b"tIME" => {
                after_data = first.is_some();
            }
            _ => return None,
        }
        at = end + 4;
    }
    if !done {
        return None;
    }
    let body = if more.is_empty() { first? } else { &more };
    let mut out = vec![0u8; HEAD + size];
    out[..4].copy_from_slice(&(w as u32).to_le_bytes());
    out[4..8].copy_from_slice(&(h as u32).to_le_bytes());
    out[8..HEAD].copy_from_slice(&dpi.to_le_bytes());
    let data = &mut out[HEAD..];
    if Decompressor::new().zlib_decompress(body, data).ok()? != size {
        return None;
    }
    drop(more);
    for y in 0..h {
        let at = y * step;
        let mode = data[at + y];
        data.copy_within(at + y + 1..at + y + 1 + step, at);
        let (top, rest) = data.split_at_mut(at);
        let row = &mut rest[..step];
        let previous = if y > 0 { &top[at - step..] } else { &[] };
        match mode {
            0 => {}
            1 => {
                let mut left = [0u8; 4];
                for pixel in row.as_chunks_mut::<4>().0 {
                    for (c, prev) in pixel.iter_mut().zip(&mut left) {
                        *c = c.wrapping_add(*prev);
                        *prev = *c;
                    }
                }
            }
            2 => {
                for (v, &up) in row.iter_mut().zip(previous) {
                    *v = v.wrapping_add(up);
                }
            }
            3 | 4 => {
                let mut left = [0; 4];
                let mut above_left = [0; 4];
                for (i, pixel) in row.as_chunks_mut::<4>().0.iter_mut().enumerate() {
                    let above = previous.get(i * 4..i * 4 + 4).unwrap_or(&[0; 4]);
                    for c in 0..4 {
                        let p = crate::export::predictor(mode, left[c], above[c], above_left[c]);
                        pixel[c] = pixel[c].wrapping_add(p);
                        left[c] = pixel[c];
                        above_left[c] = above[c];
                    }
                }
            }
            _ => return None,
        }
    }
    out.truncate(HEAD + step * h);
    Some(out)
}
