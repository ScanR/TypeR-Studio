//! Lay out the channel payloads after serializing only the layer records.
//! The private template is never a user file. Each marked channel holds
//! its compression word and no data. Its bytes remain in their original
//! buffer until the final copy or write to disk.
use std::ops::Range;

struct Section {
    field: Range<usize>,
    body: Range<usize>,
}
struct Cursor<'a> {
    buf: &'a mut [u8],
    at: usize,
}

fn adjusted(buf: &mut [u8], field: Range<usize>, amount: usize) -> Option<()> {
    let mut tmp = [0; 8];
    let begin = 8 - field.len();
    let part = buf.get_mut(field)?;
    tmp[begin..].copy_from_slice(part);
    let next = u64::from_be_bytes(tmp)
        .checked_add(amount as u64)?
        .to_be_bytes();
    if next[..begin].iter().any(|&v| v != 0) {
        return None;
    }
    part.copy_from_slice(&next[begin..]);
    Some(())
}
impl Cursor<'_> {
    fn take(&mut self, len: usize) -> Option<Range<usize>> {
        let start = self.at;
        let end = start.checked_add(len)?;
        self.buf.get(start..end)?;
        self.at = end;
        Some(start..end)
    }
    fn word(&mut self) -> Option<u16> {
        let range = self.take(2)?;
        Some(u16::from_be_bytes(self.buf[range].try_into().ok()?))
    }
    fn amount(&mut self, wide: bool) -> Option<(Range<usize>, usize)> {
        let range = self.take(if wide { 8 } else { 4 })?;
        let mut bytes = [0; 8];
        bytes[8 - range.len()..].copy_from_slice(&self.buf[range.clone()]);
        Some((range, usize::try_from(u64::from_be_bytes(bytes)).ok()?))
    }
    fn skip(&mut self) -> Option<()> {
        let (_, len) = self.amount(false)?;
        self.take(len)?;
        Some(())
    }
    fn enter(&mut self, wide: bool) -> Option<Section> {
        let (field, size) = self.amount(wide)?;
        let body = self.at..self.at.checked_add(size)?;
        self.buf.get(body.clone())?;
        Some(Section { field, body })
    }
}
/// Positions in the template. Copy through each insertion point, append
/// the corresponding data, then replace the old padding at the end of the
/// layer section. The remaining bytes include the merged compression word.
#[derive(Debug, PartialEq, Eq)]
pub struct Layout {
    pub stop: usize,
    pub resume: usize,
    pub padding: usize,
    pub size: usize,
}
/// On success the table of channel lengths becomes a table of insertion
/// points. A rejected template is disposable, so no rollback is necessary.
pub fn arrange(template: &mut [u8], insert: &mut [u32]) -> Option<Layout> {
    if template.len() > 32 * 1024 * 1024 || insert.len() > 131072 || template.get(..4)? != b"8BPS" {
        return None;
    }
    let mut f = Cursor {
        buf: template,
        at: 4,
    };
    let wide = match f.word()? {
        1 => false,
        2 => true,
        _ => return None,
    };
    f.take(16)?;
    if f.word()? != 8 || !matches!(f.word()?, 1 | 3) {
        return None;
    }
    f.skip()?; // colour data
    f.skip()?; // image resources
    let mask = f.enter(wide)?;
    let records = f.enter(wide)?;
    if records.body.end > mask.body.end || records.body.len() % 4 != 0 {
        return None;
    }
    let layers = (f.word()? as i16).unsigned_abs();
    let mut fields = Vec::new();
    for _ in 0..layers {
        f.take(16)?;
        let n = usize::from(f.word()?);
        if n > 64 || n + fields.len() > 131072 {
            return None;
        }
        for _ in 0..n {
            f.take(2)?;
            let info = f.amount(wide)?;
            if info.1 < 2 {
                return None;
            }
            fields.push(info);
        }
        let blend = f.take(12)?;
        if &f.buf[blend][..4] != b"8BIM" {
            return None;
        }
        f.skip()?;
    }
    let mut added = 0usize;
    let mut offsets = insert.iter_mut();
    for (field, size) in fields {
        let start = f.at;
        let compression = f.word()?;
        if compression & 0x8000 != 0 {
            if compression & 0x7fff > 3 || size != 2 {
                return None;
            }
            let out = offsets.next()?;
            let n = *out as usize;
            if n == 0 {
                return None;
            }
            adjusted(f.buf, field, n)?;
            f.buf[start] &= 0x7f;
            added = added.checked_add(n)?;
            *out = f.at as u32;
        } else {
            f.take(size - 2)?;
        }
    }
    let stop = f.at;
    let resume = records.body.end;
    let old = resume.checked_sub(stop)?;
    if offsets.next().is_some() || old > 3 || f.buf[stop..resume].iter().any(|&x| x != 0) {
        return None;
    }
    let padding = old.wrapping_sub(added) & 3;
    let difference = added.checked_add(padding)?.checked_sub(old)?;
    adjusted(f.buf, records.field, difference)?;
    adjusted(f.buf, mask.field, difference)?;
    let size = f.buf.len().checked_add(difference)?;
    if size > i32::MAX as usize {
        return None;
    }
    Some(Layout {
        stop,
        resume,
        padding,
        size,
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    fn make(wide: bool, count: usize) -> (Vec<u8>, usize) {
        let size = if wide { 8 } else { 4 };
        let mut bytes = Vec::from(*b"8BPS");
        bytes.extend_from_slice(&[0, if wide { 2 } else { 1 }]);
        bytes.resize(22, 0);
        bytes.extend_from_slice(&[0, 8, 0, 3]);
        bytes.resize(34 + 2 * size, 0);
        let start = bytes.len();
        bytes.extend_from_slice(&1u16.to_be_bytes());
        bytes.resize(bytes.len() + 16, 0);
        bytes.extend_from_slice(&(count as u16).to_be_bytes());
        for i in 0..count {
            bytes.extend_from_slice(&(i as u16).to_be_bytes());
            bytes.extend_from_slice(&2u64.to_be_bytes()[8 - size..]);
        }
        bytes.extend_from_slice(b"8BIMnorm");
        bytes.resize(bytes.len() + 8, 0);
        let tag = bytes.len();
        for _ in 0..count {
            bytes.extend_from_slice(&[128, 1]);
        }
        while (bytes.len() - start) % 4 != 0 {
            bytes.push(0);
        }
        let total = bytes.len() - start;
        adjusted(&mut bytes, 34..34 + size, total + size).unwrap();
        adjusted(&mut bytes, 34 + size..start, total).unwrap();
        (bytes, tag)
    }
    #[test]
    fn updates_all_section_sizes_without_padding_the_image_data() {
        for wide in [false, true] {
            let width = if wide { 8 } else { 4 };
            for n in 1..=5 {
                for len in 1..=10 {
                    let (mut bytes, tag) = make(wide, n);
                    let mut lengths = vec![len; n];
                    let result = arrange(&mut bytes, &mut lengths).unwrap();
                    let delta = len as usize * n;
                    let head = 34 + 2 * width;
                    let end = tag + 2 * n;
                    let grown = head + (end + delta - head).next_multiple_of(4);
                    assert_eq!(
                        result,
                        Layout {
                            stop: end,
                            resume: bytes.len(),
                            padding: grown - end - delta,
                            size: grown
                        }
                    );
                    assert_eq!(bytes[head - 1], (grown - head) as u8);
                    assert_eq!(bytes[head - width - 1], (grown - head + width) as u8);
                    for (i, &offset) in lengths.iter().enumerate() {
                        assert_eq!(offset as usize, tag + 2 * (i + 1));
                        assert_eq!(&bytes[offset as usize - 2..offset as usize], &[0, 1]);
                        assert_eq!(bytes[head + 20 + (i + 1) * (width + 2) - 1], len as u8 + 2);
                    }
                }
            }
        }
    }
    #[test]
    fn truncated_headers_wrong_lengths_and_invalid_compression_are_rejected() {
        for wide in [false, true] {
            let (bytes, tag) = make(wide, 3);
            for end in 0..bytes.len() {
                assert!(arrange(&mut bytes[..end].to_vec(), &mut [9; 3]).is_none());
            }
            for mut sizes in [
                vec![1, 2],
                vec![8, 32, 55, 40],
                vec![1, 0, 2],
                vec![u32::MAX; 3],
            ] {
                assert!(arrange(&mut bytes.clone(), &mut sizes).is_none());
            }
            let mut broken = bytes;
            broken[tag + 1] = 5;
            assert!(arrange(&mut broken, &mut [1, 2, 3]).is_none());
        }
    }
}
