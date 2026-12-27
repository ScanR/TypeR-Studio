//! Photoshop kerns the final character against the space implied by
//! a paragraph return. Retain the first Unicode spelling of each glyph,
//! as in the document reader. Keep pair order for duplicate overrides.
use super::{long, short};
fn glyphs(cmap: &[u8]) -> Option<Vec<u16>> {
    let mut format = None;
    for i in 0..usize::from(short(cmap, 2)?) {
        let at = 4 + 8 * i;
        let platform = short(cmap, at)?;
        let offset = long(cmap, at + 4)? as usize;
        if matches!(platform, 0 | 3) && short(cmap, offset) == Some(4) {
            format = Some(offset);
        }
    }
    let at = format?;
    let data = cmap.get(at..at.checked_add(usize::from(short(cmap, at + 2)?))?)?;
    let n = usize::from(short(data, 6)?) / 2;
    let ends = 14;
    let starts = ends + 2 * n + 2;
    let shifts = starts + 2 * n;
    let ranges = shifts + 2 * n;
    if ranges + n * 2 > data.len() {
        return None;
    }
    let mut letters = vec![u16::MAX; 65536];
    let mut walked = 0;
    for i in 0..n {
        let first = short(data, starts + i * 2)?;
        let last = short(data, ends + i * 2)?.min(65534);
        let delta = short(data, shifts + i * 2)?;
        let r = ranges + 2 * i;
        let range = usize::from(short(data, r)?);
        if last < first {
            continue;
        }
        walked += usize::from(last - first) + 1;
        if walked > 131072 {
            return None;
        }
        for ch in first..=last {
            let code = if range == 0 {
                ch
            } else {
                let code = short(data, r + range + usize::from(ch - first) * 2)?;
                if code == 0 {
                    continue;
                }
                code
            };
            let id = code.wrapping_add(delta);
            if id != 0 && letters[id as usize] == u16::MAX {
                letters[id as usize] = ch;
            }
        }
    }
    Some(letters)
}
pub(super) fn spaces(cmap: &[u8], kern: &[u8]) -> Option<Vec<(u16, i16)>> {
    let tables = usize::from(short(kern, 2)?);
    let chars = glyphs(cmap)?;
    let mut out = Vec::new();
    let Some(space) = chars.iter().position(|v| *v == 32) else {
        return Some(out);
    };
    let mut at = 4;
    for _ in 0..tables {
        let length = usize::from(short(kern, at + 2)?);
        let coverage = short(kern, at + 4)?;
        if coverage & 0xff05 == 1 {
            let n = usize::from(short(kern, at + 6)?);
            let start = at + 14;
            let block = kern.get(start..start + 6 * n)?;
            for pair in block.as_chunks::<6>().0 {
                if usize::from(short(pair, 2)?) != space {
                    continue;
                }
                let code = chars[usize::from(short(pair, 0)?)];
                if code != u16::MAX {
                    out.push((code, short(pair, 4)? as i16));
                    if out.len() > 65536 {
                        return None;
                    }
                }
            }
        }
        if length < 6 {
            break;
        }
        at += length;
        if at > kern.len() {
            return None;
        }
    }
    Some(out)
}
#[cfg(test)]
mod tests {
    #[test]
    fn format_four_and_signed_space_pairs() {
        let mut cmap = vec![0, 0, 0, 1, 0, 3, 0, 1, 0, 0, 0, 12];
        let parts = [
            4u16, 40, 0, 6, 0, 0, 0, 32, 90, 65535, 0, 32, 65, 65535, 65505, 65473, 1, 0, 0, 0,
        ];
        cmap.extend(parts.iter().flat_map(|x| x.to_be_bytes()));
        let kern = [
            0, 0, 0, 1, 0, 0, 0, 26, 0, 1, 0, 2, 0, 0, 0, 0, 0, 0, 0, 2, 0, 1, 255, 170, 0, 2, 0,
            5, 0, 6,
        ];
        assert_eq!(super::spaces(&cmap, &kern), Some(vec![(65, -86)]));
        for n in 0..kern.len() {
            assert!(super::spaces(&cmap, &kern[..n]).is_none());
        }
    }
}
