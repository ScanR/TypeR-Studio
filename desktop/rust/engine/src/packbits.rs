//! PackBits pixel rows for PSD/PSB. Each row is independent, and channel
//! tables in the flattened image precede all of the encoded planes.
use rayon::prelude::*;

pub const LIMIT: usize = 32 * 1024 * 1024;

/// Encode one channel of an interleaved RGBA row. Adobe's three-or-more
/// rule matters for the literal immediately preceding a run of three bytes.
fn pack(row: &[u8], channel: usize, dest: &mut Vec<u8>) {
    let rest = &row[channel..];
    let mut i = 0;
    while i < rest.len() {
        let value = rest[i];
        let stop = (i + 128 * 4).min(rest.len());
        if i + 8 < rest.len() && value == rest[i + 4] && value == rest[i + 8] {
            let begin = i;
            i += 12;
            while i < stop && rest[i] == value {
                i += 4;
            }
            dest.push((257 - (i - begin) / 4) as u8);
            dest.push(value);
        } else {
            let control = dest.len();
            dest.extend_from_slice(&[0, value]);
            i += 4;
            while i < stop {
                let b = rest[i];
                if i + 8 < rest.len() && b == rest[i + 4] && b == rest[i + 8] {
                    break;
                }
                dest.push(b);
                i += 4;
            }
            dest[control] = (dest.len() - control - 2) as u8;
        }
    }
}

/// Expand exactly one row. 128 means no-op. A truncated chunk must not
/// consume data from the next row or leave pixels from the previous row.
pub fn unpack(mut source: &[u8], mut row: &mut [u8]) -> Option<()> {
    while !row.is_empty() {
        let (&control, tail) = source.split_first()?;
        match control {
            0..=127 => {
                let n = control as usize + 1;
                let (literal, tail) = tail.split_at_checked(n)?;
                let (write, rest) = row.split_at_mut_checked(n)?;
                write.copy_from_slice(literal);
                row = rest;
                source = tail;
            }
            128 => source = tail,
            _ => {
                let (write, rest) = row.split_at_mut_checked(257 - control as usize)?;
                let (&b, tail) = tail.split_first()?;
                write.fill(b);
                source = tail;
                row = rest;
            }
        }
    }
    Some(())
}

struct Stripe {
    counts: Vec<u8>,
    runs: Vec<u8>,
}
struct Plane {
    stripes: Vec<Stripe>,
    len: usize,
}
impl Plane {
    fn new(raw: &[u8], w: usize, h: usize, c: usize, large: bool) -> Option<Self> {
        let row = w * 4;
        let band = row * (65536 / w).max(1);
        let width = if large { 4 } else { 2 };
        let stripes = raw
            .par_chunks(band)
            .map(|pixels| {
                let mut s = Stripe {
                    counts: Vec::with_capacity(width * pixels.len() / row),
                    runs: Vec::with_capacity(pixels.len() / 12 + 32),
                };
                for line in pixels.chunks_exact(row) {
                    let before = s.runs.len();
                    pack(line, c, &mut s.runs);
                    let length = s.runs.len() - before;
                    if !large && length > u16::MAX as usize {
                        return None;
                    }
                    s.counts
                        .extend_from_slice(&(length as u32).to_be_bytes()[4 - width..]);
                }
                Some(s)
            })
            .collect::<Option<Vec<_>>>()?;
        let len = width * h + stripes.iter().map(|s| s.runs.len()).sum::<usize>();
        Some(Self { stripes, len })
    }
    fn table(&self, out: &mut Vec<u8>) {
        for s in &self.stripes {
            out.extend(&s.counts);
        }
    }
    fn runs(&self, out: &mut Vec<u8>) {
        for s in &self.stripes {
            out.extend(&s.runs);
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Target {
    Composite,
    Layer,
    Background,
}

/// The first 20 bytes are an internal little-endian channel count and four
/// lengths. The file contents that follow are entirely big-endian.
pub fn encode(w: usize, h: usize, raw: &mut [u8], large: bool, target: Target) -> Option<Vec<u8>> {
    if w == 0
        || h == 0
        || w > 300_000
        || h > 300_000
        || w.checked_mul(h)? > LIMIT
        || raw.len() != w * h * 4
    {
        return None;
    }
    let composite = target == Target::Composite;
    let (gray, alpha) = raw
        .par_chunks_mut(256 * 1024)
        .map(|slice| {
            let mut gray = true;
            let mut alpha = target == Target::Layer;
            for pixel in slice.as_chunks_mut::<4>().0 {
                let a = pixel[3];
                gray &= pixel[0] == pixel[1] && pixel[1] == pixel[2];
                alpha |= a != 255;
                if composite && a != 255 && a != 0 {
                    // Photoshop's flattened RGB composite is matted on white.
                    // Match Uint8Array truncation, including round-off at 255.
                    let a = f64::from(a) / 255.;
                    let white = 255. * (1. - a);
                    for v in &mut pixel[..3] {
                        *v = (f64::from(*v) * a + white) as u8;
                    }
                }
                if !composite && !gray && alpha {
                    break;
                }
            }
            (gray, alpha)
        })
        .reduce(|| (true, false), |(g, a), (g1, a1)| (g && g1, a || a1));
    let planes = (0..4)
        .into_par_iter()
        .map(|c| {
            if (c == 3 && !alpha) || (gray && (c == 1 || c == 2)) {
                Some(None)
            } else {
                Plane::new(raw, w, h, c, large).map(Some)
            }
        })
        .collect::<Option<Vec<_>>>()?;
    let count = 3 + usize::from(alpha);
    let order = if composite || !alpha {
        [0, 1, 2, 3]
    } else {
        [3, 0, 1, 2]
    };
    let ordered = order[..count]
        .iter()
        .map(|&i| planes[i].as_ref().or(planes[0].as_ref()).unwrap())
        .collect::<Vec<_>>();
    let mut result = Vec::with_capacity(20 + ordered.iter().map(|p| p.len).sum::<usize>());
    result.extend_from_slice(&(count as u32).to_le_bytes());
    for plane in &ordered {
        result.extend_from_slice(&(plane.len as u32).to_le_bytes());
    }
    result.resize(20, 0);
    if composite {
        for plane in &ordered {
            plane.table(&mut result);
        }
        for plane in &ordered {
            plane.runs(&mut result);
        }
    } else {
        for plane in &ordered {
            plane.table(&mut result);
            plane.runs(&mut result);
        }
    }
    Some(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn boundaries_and_malformed_rows() {
        for n in [
            1, 2, 3, 4, 126, 127, 128, 129, 130, 131, 256, 257, 260, 512, 811, 9000,
        ] {
            for span in [1, 2, 3, 4, 11, 126, 127, 128, 129, 257] {
                let row = (0..n)
                    .flat_map(|i| [0, (i / span) as u8, 255, 36])
                    .collect::<Vec<_>>();
                let mut packed = vec![128];
                pack(&row, 1, &mut packed);
                let mut bytes = vec![0; n];
                assert_eq!(unpack(&packed, &mut bytes), Some(()));
                assert!(
                    bytes
                        .iter()
                        .enumerate()
                        .all(|(i, &b)| b == (i / span) as u8)
                );
                assert_eq!(unpack(&packed[..packed.len() - 1], &mut bytes), None);
            }
        }
        for bad in [&[0u8][..], &[128], &[255, 3], &[127, 2]] {
            assert_eq!(unpack(bad, &mut [0]), None);
        }
        for (w, h) in [(0, 1), (3, 3), (1, usize::MAX), (usize::MAX, 0)] {
            assert!(encode(w, h, &mut [0; 16], false, Target::Composite).is_none());
        }
    }
}
