//! Clip Studio's public SQLite containers (.clip, .sut). Read selected cells
//! without starting a SQL engine, executing statements, or opening side files.
//! https://www.sqlite.org/fileformat2.html, sections 1.6 and 2.1.
use std::cell::RefCell;

const MAX_FILE: usize = 96 * 1024 * 1024;
const MAX_ROWS: usize = 200_000;
const MAX_FIELDS: usize = 8192;
const MAX_REPLY: usize = 128 * 1024 * 1024;

fn short(input: &[u8], at: usize) -> Option<usize> {
    Some(u16::from_be_bytes(input.get(at..at + 2)?.try_into().ok()?) as usize)
}
fn word(input: &[u8], at: usize) -> Option<usize> {
    Some(u32::from_be_bytes(input.get(at..at + 4)?.try_into().ok()?) as usize)
}
fn integer(input: &[u8], at: &mut usize) -> Option<u64> {
    let mut value = 0;
    for _ in 0..8 {
        let b = *input.get(*at)?;
        *at += 1;
        value = (value << 7) | u64::from(b & 127);
        if b & 128 == 0 {
            return Some(value);
        }
    }
    let b = *input.get(*at)?;
    *at += 1;
    Some((value << 8) | u64::from(b))
}

struct Catalog<'a> {
    data: &'a [u8],
    page_size: usize,
    usable: usize,
    visited: Vec<bool>,
    scratch: Vec<u8>,
    wanted: &'a [u8],
    rows: usize,
    budget: usize,
}
impl<'a> Catalog<'a> {
    fn open(data: &'a [u8], wanted: &'a [u8]) -> Option<Self> {
        if data.get(..16)? != b"SQLite format 3\0" || data.len() > MAX_FILE {
            return None;
        }
        let size = short(data, 16)?;
        let page_size = if size == 1 { 65536 } else { size };
        if !(512..=65536).contains(&page_size)
            || !page_size.is_power_of_two()
            || !data.len().is_multiple_of(page_size)
        {
            return None;
        }
        let usable = page_size.checked_sub(usize::from(*data.get(20)?))?;
        if usable < 480 {
            return None;
        }
        Some(Self {
            data,
            page_size,
            usable,
            wanted,
            visited: vec![false; data.len() / page_size],
            scratch: Vec::new(),
            rows: 0,
            budget: data.len(),
        })
    }
    fn page(&mut self, n: usize) -> Option<&'a [u8]> {
        let index = n.checked_sub(1)?;
        if std::mem::replace(self.visited.get_mut(index)?, true) {
            return None;
        }
        let at = index * self.page_size;
        self.data.get(at..at + self.usable)
    }
    fn table(&mut self, n: usize, level: u8, out: &mut Vec<u8>) -> Option<()> {
        if level > 24 {
            return None;
        }
        let page = self.page(n)?;
        let h = if n == 1 { 100 } else { 0 };
        let count = short(page, h + 3)?;
        let leaves = match page[h] {
            13 => true,
            5 => false,
            _ => return None,
        };
        let start = if leaves { h + 8 } else { h + 12 };
        let first = start + count * 2;
        if first > self.usable {
            return None;
        }
        for i in 0..count {
            let at = short(page, start + 2 * i)?;
            if at < first || at >= self.usable {
                return None;
            }
            if leaves {
                self.leaf(&page[at..], out)?;
            } else {
                self.table(word(page, at)?, level + 1, out)?;
            }
        }
        if !leaves {
            self.table(word(page, h + 8)?, level + 1, out)?;
        }
        Some(())
    }
    fn leaf(&mut self, cell: &[u8], out: &mut Vec<u8>) -> Option<()> {
        if self.rows >= MAX_ROWS {
            return None;
        }
        self.rows += 1;
        let mut at = 0;
        let size = usize::try_from(integer(cell, &mut at)?).ok()?;
        let rowid = integer(cell, &mut at)?;
        self.budget = self.budget.checked_sub(size)?;
        let u = self.usable;
        let limit = u - 35;
        let payload = if size <= limit {
            cell.get(at..at + size)?
        } else {
            // The local prefix leaves complete (page size - 4) chunks
            // on overflow pages whenever the available space permits it.
            let min = (u - 12) * 32 / 255 - 23;
            let fit = min + (size - min) % (u - 4);
            let take = if fit > limit { min } else { fit };
            let prefix = cell.get(at..at + take)?;
            let mut next = word(cell, at + take)?;
            self.scratch.clear();
            self.scratch.reserve(size);
            self.scratch.extend_from_slice(prefix);
            while self.scratch.len() < size {
                let page = self.page(next)?;
                let len = (size - self.scratch.len()).min(u - 4);
                self.scratch.extend_from_slice(&page[4..4 + len]);
                next = word(page, 0)?;
            }
            if next != 0 {
                return None;
            }
            &self.scratch
        };
        record(payload, rowid, self.wanted, out)
    }
}

// Rows contain a row id, a count and only the requested fields. Text remains
// in the file encoding, decoded once by TextDecoder alongside the JS schema.
fn record(payload: &[u8], rowid: u64, wanted: &[u8], out: &mut Vec<u8>) -> Option<()> {
    let mut pos = 0;
    let mut at = usize::try_from(integer(payload, &mut pos)?).ok()?;
    if at < pos || at > payload.len() {
        return None;
    }
    let header = &payload[..at];
    let start = out.len();
    out.extend_from_slice(&(rowid as f64).to_le_bytes());
    out.extend_from_slice(&[0; 4]);
    let mut count = 0u32;
    let mut column = 0;
    while pos < header.len() {
        if column >= MAX_FIELDS {
            return None;
        }
        let tag = usize::try_from(integer(header, &mut pos)?).ok()?;
        let len = match tag {
            0 | 8 | 9 => 0,
            1..=4 => tag,
            5 => 6,
            6 | 7 => 8,
            10 | 11 => return None,
            _ => (tag - 12) >> 1,
        };
        let end = at.checked_add(len)?;
        let data = payload.get(at..end)?;
        if wanted.is_empty() || wanted.get(column).is_some_and(|v| *v != 0) {
            if out.len() + len + 11 > MAX_REPLY {
                return None;
            }
            count += 1;
            out.extend_from_slice(&(column as u16).to_le_bytes());
            match tag {
                0 => out.push(0),
                1..=9 => {
                    let value = match tag {
                        7 => f64::from_be_bytes(data.try_into().ok()?),
                        8 => 0.,
                        9 => 1.,
                        _ => {
                            let mut word = if data[0] & 128 == 0 { [0; 8] } else { [255; 8] };
                            word[8 - len..].copy_from_slice(data);
                            i64::from_be_bytes(word) as f64
                        }
                    };
                    out.push(1);
                    out.extend_from_slice(&value.to_le_bytes());
                }
                _ => {
                    out.push(if tag & 1 == 1 { 2 } else { 3 });
                    out.extend_from_slice(&(len as u32).to_le_bytes());
                    out.extend_from_slice(data);
                }
            }
        }
        column += 1;
        at = end;
    }
    if at != payload.len() {
        return None;
    }
    out[start + 8..start + 12].copy_from_slice(&count.to_le_bytes());
    Some(())
}

#[derive(Default)]
struct Query {
    data: Vec<u8>,
    wanted: Vec<u8>,
    out: Vec<u8>,
}
thread_local! {static QUERY:RefCell<Query>=RefCell::default();}
#[unsafe(no_mangle)]
pub extern "C" fn catalog_file(n: usize) -> *mut u8 {
    if !(512..=MAX_FILE).contains(&n) {
        return std::ptr::null_mut();
    }
    QUERY.with_borrow_mut(|q| {
        q.data.resize(n, 0);
        q.data.as_mut_ptr()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn catalog_fields(n: usize) -> *mut u8 {
    if n > MAX_FIELDS {
        return std::ptr::null_mut();
    }
    QUERY.with_borrow_mut(|q| {
        q.wanted.resize(n, 0);
        q.wanted.fill(0);
        q.wanted.as_mut_ptr()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn catalog_read(page: usize) -> *const u8 {
    QUERY.with_borrow_mut(|q| {
        let Some(mut reader) = Catalog::open(&q.data, &q.wanted) else {
            return std::ptr::null();
        };
        q.out.clear();
        q.out.extend_from_slice(&[0; 4]);
        if reader.table(page, 0, &mut q.out).is_none() {
            return std::ptr::null();
        }
        q.out[..4].copy_from_slice(&(reader.rows as u32).to_le_bytes());
        q.out.as_ptr()
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    fn database() -> Vec<u8> {
        let mut b = vec![0; 1536];
        b[..16].copy_from_slice(b"SQLite format 3\0");
        b[16..18].copy_from_slice(&512u16.to_be_bytes());
        b[100] = 5;
        b[108..112].copy_from_slice(&2u32.to_be_bytes());
        b[512] = 13;
        b[515..517].copy_from_slice(&1u16.to_be_bytes());
        b[520..522].copy_from_slice(&128u16.to_be_bytes());
        // Row 42, payload of 603 bytes (3-byte header, 600-byte blob).
        // The first 95 bytes fit, the other 508 occupy the third page.
        b[640..646].copy_from_slice(&[0x84, 0x5b, 42, 3, 0x89, 0x3c]);
        b[646..738].fill(5);
        b[738..742].copy_from_slice(&3u32.to_be_bytes());
        b[1028..].fill(8);
        b
    }
    fn read(b: &[u8]) -> Option<Vec<u8>> {
        let mut out = vec![];
        Catalog::open(b, &[])?.table(1, 0, &mut out)?;
        Some(out)
    }
    #[test]
    fn interior_and_overflow_pages() {
        let mut b = database();
        let data = read(&b).unwrap();
        assert_eq!(&data[0..8], &42f64.to_le_bytes());
        assert_eq!(&data[15..19], &600u32.to_le_bytes());
        assert_eq!(data.len(), 619);
        assert!(data[19..111].iter().all(|&v| v == 5));
        assert!(data[111..].iter().all(|&v| v == 8));
        for n in 0..b.len() {
            assert!(read(&b[..n]).is_none());
        }
        for at in [108, 738, 1024] {
            for id in [0u32, 1, 2, 3, u32::MAX] {
                b = database();
                if b[at..at + 4] == id.to_be_bytes() {
                    continue;
                }
                b[at..at + 4].copy_from_slice(&id.to_be_bytes());
                assert!(read(&b).is_none());
            }
        }
    }
    #[test]
    fn long_varints_and_invalid_headers() {
        assert_eq!(integer(&[255; 9], &mut 0), Some(u64::MAX));
        for i in 0..9 {
            assert!(integer(&[255; 9][..i], &mut 0).is_none());
        }
        for p in [
            &[0u8, 7][..],
            &[5, 1],
            &[2, 10],
            &[2, 7, 0, 0],
            &[2, 4, 0, 0, 0, 0, 0],
            &[2, 0xff],
        ] {
            assert!(record(p, 1, &[], &mut vec![]).is_none());
        }
    }
}
