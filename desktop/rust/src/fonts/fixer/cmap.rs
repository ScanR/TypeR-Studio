use super::{CodeMap, Reader, u16_at, u32_at};
use anyhow::{Context, Result, bail, ensure};
use std::collections::BTreeMap;
// Byte 0x8e, for example, identifies e-acute in a Macintosh cmap.
pub(super) fn mac_code(byte: u8) -> u32 {
    const HIGH: [u16; 128] = [
        196, 197, 199, 201, 209, 214, 220, 225, 224, 226, 228, 227, 229, 231, 233, 232, 234, 235,
        237, 236, 238, 239, 241, 243, 242, 244, 246, 245, 250, 249, 251, 252, 8224, 176, 162, 163,
        167, 8226, 182, 223, 174, 169, 8482, 180, 168, 8800, 198, 216, 8734, 177, 8804, 8805, 165,
        181, 8706, 8721, 8719, 960, 8747, 170, 186, 937, 230, 248, 191, 161, 172, 8730, 402, 8776,
        8710, 171, 187, 8230, 160, 192, 195, 213, 338, 339, 8211, 8212, 8220, 8221, 8216, 8217,
        247, 9674, 255, 376, 8260, 8364, 8249, 8250, 64257, 64258, 8225, 183, 8218, 8222, 8240,
        194, 202, 193, 203, 200, 205, 206, 207, 204, 211, 212, 63743, 210, 218, 219, 217, 305, 710,
        732, 175, 728, 729, 730, 184, 733, 731, 711,
    ];
    if byte < 128 {
        u32::from(byte)
    } else {
        u32::from(HIGH[byte as usize - 128])
    }
}
fn utf_table(map: &mut CodeMap, bytes: &[u8]) -> Result<()> {
    let mut r = Reader(bytes);
    match r.u16()? {
        4 => {
            let length = r.u16()? as usize;
            ensure!(length <= bytes.len(), "Truncated cmap");
            let bytes = &bytes[..length];
            r.take(2)?;
            let n = r.u16()? as usize / 2;
            ensure!(16 + n * 8 <= length, "Truncated segments");
            let mut last = None;
            for j in 0..n {
                let end = u16_at(bytes, 14 + j * 2)?;
                let start = u16_at(bytes, 16 + n * 2 + j * 2)?;
                let delta = u16_at(bytes, 16 + n * 4 + j * 2)?;
                let pos = 16 + n * 6 + j * 2;
                let range = u16_at(bytes, pos)?;
                ensure!(
                    end >= start && last.is_none_or(|k| k < start),
                    "Overlapping cmap segments"
                );
                last = Some(end);
                for code in start..=end.min(65534) {
                    let glyph = if range == 0 {
                        code.wrapping_add(delta)
                    } else {
                        let offset = pos + range as usize + (code - start) as usize * 2;
                        let base = u16_at(bytes, offset)?;
                        if base == 0 {
                            continue;
                        }
                        base.wrapping_add(delta)
                    };
                    if glyph != 0 {
                        map.insert(u32::from(code), glyph);
                    }
                }
            }
        }
        12 => {
            r.take(10)?;
            let n = r.u32()? as usize;
            ensure!(n <= 65536 && n <= r.0.len() / 12, "Invalid cmap count");
            let mut last = None;
            for _ in 0..n {
                let (start, end, g) = (r.u32()?, r.u32()?, r.u32()?);
                ensure!(
                    start <= end
                        && end <= 0x10ffff
                        && last.is_none_or(|k| k < start)
                        && end - start < 65536,
                    "Invalid group"
                );
                last = Some(end);
                for code in start..=end {
                    let id = u16::try_from(g.checked_add(code - start).context("ID overflow")?)?;
                    if id != 0 && code != 65535 {
                        map.insert(code, id);
                    }
                }
                ensure!(map.len() <= 150_000, "Cmap too large");
            }
        }
        6 => {
            r.take(4)?;
            let start = u32::from(r.u16()?);
            let n = u32::from(r.u16()?);
            for code in start..start + n {
                let glyph = r.u16()?;
                if glyph != 0 {
                    map.insert(code, glyph);
                }
            }
        }
        _ => bail!("Unsupported cmap"),
    }
    Ok(())
}
pub(super) fn decode(bytes: &[u8], generated: bool) -> Result<CodeMap> {
    let n = u16_at(bytes, 2)? as usize;
    ensure!(n <= 256, "Too many code tables");
    let mut choices = Vec::new();
    let mut mac = None;
    for i in 0..n {
        let at = 4 + 8 * i;
        let platform = u16_at(bytes, at)?;
        let encoding = u16_at(bytes, at + 2)?;
        let offset = u32_at(bytes, at + 4)? as usize;
        let format = u16_at(bytes, offset)?;
        if platform == 1 && encoding == 0 && format == 0 {
            mac = Some(offset);
            continue;
        }
        if (platform == 0 || platform == 3 && matches!(encoding, 1 | 10))
            && matches!(format, 4 | 6 | 12)
        {
            choices.push((format, offset));
        }
    }
    let mut codes = CodeMap::new();
    if let Some((_, offset)) = choices
        .iter()
        .find(|e| e.0 == 12)
        .or_else(|| choices.iter().find(|e| e.0 == 4))
        .or_else(|| choices.first())
    {
        utf_table(&mut codes, &bytes[*offset..])?;
        // Legacy exports included Mac Roman bytes as Unicode aliases.
        // Repair only the recognised pattern of shared glyphs.
        if generated {
            let aliases: Vec<_> = (128..160u8)
                .filter_map(|b| {
                    let c = mac_code(b);
                    Some((u32::from(b), c, *codes.get(&u32::from(b))?, *codes.get(&c)?))
                })
                .collect();
            if aliases.iter().filter(|(_, _, a, b)| a == b).count() >= 3 {
                for (raw, c, a, b) in aliases {
                    codes.remove(&raw);
                    codes.insert(c, a.max(b));
                }
            }
        }
    } else if let Some(offset) = mac.filter(|_| n == 1) {
        let map = bytes
            .get(offset + 6..offset + 262)
            .context("Mac Roman cmap")?;
        for (i, &id) in map.iter().enumerate() {
            if id != 0 {
                codes.insert(mac_code(i as u8), u16::from(id));
            }
        }
    } else {
        bail!("Unsupported cmap")
    }
    ensure!(!codes.is_empty(), "No characters");
    Ok(codes)
}

fn ranges(codes: &CodeMap) -> Vec<(u32, u32, u16)> {
    let mut ranges: Vec<(u32, u32, u16)> = Vec::new();
    for (&code, &id) in codes {
        if let Some((a, b, first)) = ranges.last_mut()
            && *b + 1 == code
            && u32::from(*first) + code - *a == u32::from(id)
        {
            *b = code;
        } else {
            ranges.push((code, code, id));
        }
    }
    ranges
}
fn bmp(groups: &[(u32, u32, u16)], codes: &CodeMap) -> Result<Vec<u8>> {
    // On dense, non-sequential character maps a glyph array costs less
    // than a separate segment per code. Compact adjacent short runs.
    let mut segments = Vec::<(u16, u16, u16, bool)>::new();
    for &(a, b, id) in groups.iter().take_while(|r| r.0 < 65535) {
        let (a, b) = (a as u16, b as u16);
        if b - a < 4
            && let Some((start, end, _, array)) = segments.last_mut()
            && *end + 1 == a
            && (*array || *end - *start < 4)
        {
            *array = true;
            *end = b;
        } else {
            segments.push((a, b, id, false));
        }
    }
    segments.push((65535, 65535, 0, false));
    let n = segments.len();
    let base = 16 + n * 8;
    ensure!(base <= 65535, "Too many segments");
    let mut body = vec![0; base];
    let set = |buf: &mut [u8], i: usize, v: u16| buf[i..i + 2].copy_from_slice(&v.to_be_bytes());
    let pow = n.ilog2();
    set(&mut body, 0, 4);
    set(&mut body, 6, n as u16 * 2);
    set(&mut body, 8, 2 << pow);
    set(&mut body, 10, pow as u16);
    set(&mut body, 12, n as u16 * 2 - (2 << pow));
    for (i, (a, b, id, array)) in segments.into_iter().enumerate() {
        set(&mut body, 14 + 2 * i, b);
        set(&mut body, 16 + 2 * n + 2 * i, a);
        if array {
            let at = 16 + 6 * n + 2 * i;
            let position = u16::try_from(body.len() - at)?;
            set(&mut body, at, position);
            for ch in a..=b {
                body.extend_from_slice(&codes[&u32::from(ch)].to_be_bytes());
            }
        } else {
            set(&mut body, 16 + 4 * n + 2 * i, id.wrapping_sub(a));
        }
    }
    let len = u16::try_from(body.len())?;
    set(&mut body, 2, len);
    Ok(body)
}
pub(super) fn encode(codes: &CodeMap) -> Result<Vec<u8>> {
    let groups = ranges(codes);
    let mut subtables = BTreeMap::new();
    let mut mac = vec![0, 0, 1, 6, 0, 0];
    for i in 0..=255 {
        mac.push(
            codes
                .get(&mac_code(i))
                .and_then(|&v| u8::try_from(v).ok())
                .unwrap_or_default(),
        );
    }
    subtables.insert((1u16, 0u16), mac);
    if let Ok(bmp) = bmp(&groups, codes) {
        subtables.insert((3, 1), bmp);
    }
    if !subtables.contains_key(&(3, 1)) || groups.iter().any(|g| g.1 > 65535) {
        let mut wide = vec![0, 12, 0, 0];
        let length = u32::try_from(groups.len())?;
        for v in [16 + length * 12, 0, length] {
            wide.extend_from_slice(&v.to_be_bytes());
        }
        for (start, end, gid) in groups {
            for v in [start, end, u32::from(gid)] {
                wide.extend_from_slice(&v.to_be_bytes());
            }
        }
        subtables.insert((3, 10), wide);
    }
    let mut data = vec![0, 0, 0, subtables.len() as u8];
    let mut at = 4 + 8 * subtables.len();
    for (&(platform, encoding), bytes) in &subtables {
        data.extend_from_slice(&platform.to_be_bytes());
        data.extend_from_slice(&encoding.to_be_bytes());
        data.extend_from_slice(&(at as u32).to_be_bytes());
        at += bytes.len();
    }
    for bytes in subtables.into_values() {
        data.extend(bytes);
    }
    Ok(data)
}
