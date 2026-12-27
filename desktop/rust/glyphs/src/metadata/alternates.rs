//! Restore contextual alternates and ligatures on tracked text. Only
//! change feature tags on the copy used by the type renderer. Compute
//! the resulting table and file checksums without cloning the program.
use super::{Program, Table, long, short, tag};
const CALT: u32 = tag(b"calt");
const LIGA: u32 = tag(b"liga");
const SLOTS: [u32; 4] = [tag(b"rclt"), tag(b"rlig"), tag(b"ccmp"), tag(b"locl")];
struct Features {
    first: usize,
    count: usize,
    present: u32,
    free: Vec<u32>,
}
fn features(t: Table<'_>) -> Option<Features> {
    let list = usize::from(short(t.data, 6)?);
    let count = usize::from(short(t.data, list)?);
    let first = list + 2;
    if first + count * 6 > t.data.len() {
        return None;
    }
    let mut free = SLOTS.to_vec();
    let mut present = 0;
    for i in 0..count {
        match long(t.data, first + 6 * i)? {
            CALT => present |= 1,
            LIGA => present |= 2,
            value => free.retain(|tag| *tag != value),
        }
    }
    Some(Features {
        first,
        count,
        present,
        free,
    })
}
pub(super) fn inspect(program: &Program<'_>) -> Option<u32> {
    let Some(t) = program.table(b"GSUB") else {
        return Some(8);
    };
    let f = features(t)?;
    Some(if f.present == 0 || f.free.is_empty() {
        16 | (f.present & 1)
    } else {
        4 | f.present
    })
}
fn sum(data: &[u8]) -> u32 {
    let (words, rest) = data.as_chunks::<4>();
    let mut last = [0; 4];
    last[..rest.len()].copy_from_slice(rest);
    words.iter().fold(u32::from_be_bytes(last), |sum, word| {
        sum.wrapping_add(u32::from_be_bytes(*word))
    })
}
// Offsets in a FeatureList are half-word aligned. Rotating a changed
// tag into the word lanes gives its contribution to the additive sum
// even when the four bytes straddle two words.
fn delta(at: usize, old: u32, new: u32) -> u32 {
    let shift = (at as u32 & 3) * 8;
    new.rotate_right(shift)
        .wrapping_sub(old.rotate_right(shift))
}
pub(super) fn patches(p: &Program<'_>, which: u32, out: &mut Vec<u32>) -> Option<()> {
    let table = p.table(b"GSUB")?;
    let f = features(table)?;
    if table.offset < 12 + p.count * 16 || table.offset % 4 != 0 {
        return None;
    }
    let chosen = f.present & which;
    let mut tags = f.free.iter();
    let a = (chosen & 1 != 0).then(|| tags.next()).flatten();
    let b = (chosen & 2 != 0).then(|| tags.next()).flatten();
    out.clear();
    out.push(0);
    let mut moved = 0u32;
    for i in 0..f.count {
        let at = f.first + 6 * i;
        let old = long(table.data, at)?;
        let replacement = match old {
            CALT => a,
            LIGA => b,
            _ => None,
        };
        if let Some(new) = replacement {
            moved = moved.wrapping_add(delta(at, old, *new));
            out.extend([(table.offset + at) as u32, *new]);
        }
    }
    let gsum = sum(table.data).wrapping_add(moved);
    out.extend([(table.record + 4) as u32, gsum]);
    if let Some(head) = p.table(b"head") {
        if head.offset < 12 + p.count * 16 || head.offset % 4 != 0 || head.data.len() < 12 {
            return None;
        }
        if head.offset < table.offset + table.data.len()
            && table.offset < head.offset + head.data.len()
        {
            return None;
        }
        let old = long(head.data, 8)?;
        let hsum = sum(head.data).wrapping_sub(old);
        let total = sum(p.font)
            .wrapping_sub(old)
            .wrapping_add(moved)
            .wrapping_sub(long(p.font, table.record + 4)?)
            .wrapping_add(gsum)
            .wrapping_sub(long(p.font, head.record + 4)?)
            .wrapping_add(hsum);
        out.extend([
            (head.record + 4) as u32,
            hsum,
            (head.offset + 8) as u32,
            0xb1b0afbau32.wrapping_sub(total),
        ]);
    }
    out[0] = (out.len() / 2) as u32;
    Some(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn contributions_are_valid_across_word_boundaries() {
        let mut bytes = [224u8; 11];
        for i in 0..8 {
            let before = sum(&bytes);
            let d = delta(i, long(&bytes, i).unwrap(), CALT);
            bytes[i..i + 4].copy_from_slice(b"calt");
            assert_eq!(before.wrapping_add(d), sum(&bytes));
        }
    }
    #[test]
    fn preserve_lookups_and_compute_both_checksums() {
        let mut b = [0u8; 99];
        b[5] = 2;
        b[12..16].copy_from_slice(b"head");
        b[23] = 44;
        b[27] = 16;
        b[28..32].copy_from_slice(b"GSUB");
        b[39] = 60;
        b[43] = 39;
        b[67] = 10;
        b[71] = 4;
        for (i, t) in [b"liga", b"rclt", b"calt", b"liga"].iter().enumerate() {
            b[72 + 6 * i..76 + 6 * i].copy_from_slice(*t);
            b[77 + 6 * i] = 13;
        }
        let p = Program::parse(&b).unwrap();
        assert_eq!(inspect(&p), Some(7));
        let mut patches_out = Vec::new();
        patches(&p, 3, &mut patches_out).unwrap();
        for change in patches_out[1..].as_chunks::<2>().0 {
            let i = change[0] as usize;
            b[i..i + 4].copy_from_slice(&change[1].to_be_bytes());
        }
        assert_eq!(&b[72..78], b"ccmp\0\r");
        assert_eq!(&b[84..90], b"rlig\0\r");
        assert_eq!(sum(&b[60..]), long(&b, 32).unwrap());
        assert_eq!(sum(&b), 0xb1b0afba);
    }
}
