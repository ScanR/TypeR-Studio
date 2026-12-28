//! Non-interlaced 8-bit grayscale, RGB and alpha images.
//! The samples start after the PNG filter bytes and move towards the
//! beginning of the same allocation as the filters are undone.
use libdeflater::{Decompressor, crc32};

fn be32(bytes: &[u8], at: usize) -> Option<usize> {
    Some(u32::from_be_bytes(bytes.get(at..at + 4)?.try_into().ok()?) as usize)
}
// Inclusive sums for sixteen grayscale samples. LLVM can vectorize the
// four shifts and additions then broadcast the carry from the previous block.
pub(super) fn sub<const N: usize>(row: &mut [u8]) {
    let mut left = [0; N];
    let mut tail = &mut row[..];
    if N == 1 {
        let (blocks, rest) = tail.as_chunks_mut::<16>();
        for block in blocks {
            let mut v = *block;
            let mut distance = 1;
            while distance < 16 {
                let prior = v;
                for i in distance..16 {
                    v[i] = v[i].wrapping_add(prior[i - distance]);
                }
                distance *= 2;
            }
            for i in 0..16 {
                block[i] = v[i].wrapping_add(left[0]);
            }
            left[0] = block[15];
        }
        tail = rest;
    }
    for pixel in tail.as_chunks_mut::<N>().0 {
        for (c, prev) in pixel.iter_mut().zip(&mut left) {
            *c = c.wrapping_add(*prev);
            *prev = *c;
        }
    }
}
// Up subtracts each channel of the previous row independently. An opaque
// grayscale scan has equal RGB residuals and no alpha residual below the
// first row. Prove this while unpacking, leaving the full input available
// for the ordinary decoder if even the last pixel is different.
fn gray_rows(raw: &[u8], w: usize, h: usize, dpi: f64) -> Option<Vec<u8>> {
    use super::HEAD;
    // On a colour cover or a cutout, usually even the first sample
    // suffices to rule this out before allocating an extra plane.
    let &[mode, r, g, b, a] = raw.first_chunk()?;
    if r != g || g != b || mode == 3 || a != 255 {
        return None;
    }
    let mut out = super::packet(w, h, dpi, 1)?;
    let pixels = &mut out[HEAD..];
    for (y, encoded) in raw.chunks_exact(4 * w + 1).enumerate() {
        let residuals = encoded[1..].as_chunks::<4>().0;
        let (before, tail) = pixels.split_at_mut(y * w);
        let row = &mut tail[..w];
        let mut bad = 0;
        match encoded[0] {
            2 if y > 0 => {
                let up = &before[before.len() - w..];
                for ((v, &[r, g, b, a]), &above) in row.iter_mut().zip(residuals).zip(up) {
                    bad |= (r ^ g) | (g ^ b) | a;
                    *v = above.wrapping_add(r);
                }
            }
            0 | 2 => {
                for (v, &[r, g, b, a]) in row.iter_mut().zip(residuals) {
                    bad |= (r ^ g) | (g ^ b) | !a;
                    *v = r;
                }
            }
            // Paeth on the first row is equivalent to Sub.
            1 | 4 if y == 0 || encoded[0] == 1 => {
                for (i, (v, &[r, g, b, a])) in row.iter_mut().zip(residuals).enumerate() {
                    let alpha = if i == 0 { 255 } else { 0 };
                    bad |= (r ^ g) | (g ^ b) | (alpha ^ a);
                    *v = r;
                }
                sub::<1>(row);
            }
            _ => return None,
        }
        if bad != 0 {
            return None;
        }
    }
    Some(out)
}

#[cfg(test)]
#[test]
fn mixed_gray_rows_reject_incomplete_proofs() {
    let rows = [
        4, 255, 255, 255, 255, 5, 5, 5, 0, 2, 1, 1, 1, 0, 254, 254, 254, 0, 0, 2, 2, 2, 255, 88,
        88, 88, 255, 1, 4, 4, 4, 255, 12, 12, 12, 0,
    ];
    let packet = gray_rows(&rows, 2, 4, 96.).unwrap();
    assert_eq!(&packet[super::HEAD..], &[255, 4, 0, 2, 2, 88, 4, 16]);
    for i in 0..rows.len() {
        let mut changed = rows;
        if i % 9 == 0 {
            changed[i] = 3;
        } else {
            changed[i] ^= 1;
        }
        assert!(gray_rows(&changed, 2, 4, 96.).is_none());
    }
}

pub(super) fn decode<const N: usize>(bytes: &[u8], dpi: f64, compact: bool) -> Option<Vec<u8>> {
    use super::{HEAD, MAX_PIXELS};
    let format = match N {
        1 => 0,
        2 => 4,
        3 => 2,
        4 => 6,
        _ => return None,
    };
    if bytes.get(..16)? != b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR"
        || bytes.get(24..29)? != [8, format, 0, 0, 0]
    {
        return None;
    }
    let w = be32(bytes, 16)?;
    let h = be32(bytes, 20)?;
    if !(1..=60000).contains(&w) || !(1..=60000).contains(&h) || w * h > MAX_PIXELS {
        return None;
    }
    if N != 4 && (!compact || w * h < 262144) {
        return None;
    }
    let step = N * w;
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
    if N == 4
        && compact
        && w * h >= 262144
        && let Some(page) = gray_rows(data, w, h, dpi)
    {
        return Some(page);
    }
    for y in 0..h {
        let at = y * step;
        let mode = data[at + y];
        data.copy_within(at + y + 1..at + y + 1 + step, at);
        let (top, rest) = data.split_at_mut(at);
        let row = &mut rest[..step];
        let previous = if y > 0 { &top[at - step..] } else { &[] };
        match mode {
            0 => {}
            1 => sub::<N>(row),
            2 => {
                for (v, &up) in row.iter_mut().zip(previous) {
                    *v = v.wrapping_add(up);
                }
            }
            3 | 4 => {
                let mut left = [0; N];
                let mut above_left = [0; N];
                for (i, pixel) in row.as_chunks_mut::<N>().0.iter_mut().enumerate() {
                    let above = previous.get(i * N..i * N + N).unwrap_or(&[0; N]);
                    for c in 0..N {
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
    Some(if N == 4 && compact {
        super::compact_rgba(out)
    } else {
        out
    })
}
