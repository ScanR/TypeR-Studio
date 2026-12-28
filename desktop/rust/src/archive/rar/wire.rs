//! Validate that the whole archive is accounted for before accepting a
//! rewrite. A quick-open index can refer to old offsets. Keep comments,
//! discard the index and refuse recovery records, streams, ACLs and volumes.
//! RAR5 block layout: https://www.rarlab.com/technote.htm
use super::{MAX_BOOK, MAX_COUNT};
use anyhow::{Context, Result, bail, ensure};
use libdeflater::crc32;
use std::io::{Read, Seek, SeekFrom};
use std::ops::Range;

pub(super) const SIGNATURE: &[u8; 8] = b"Rar!\x1a\x07\x01\x00";
pub(super) struct Blocks {
    pub modern: bool,
    /// File and service records between the main and end headers.
    pub records: u32,
    pub comments: Vec<Range<u64>>,
    pub entries: Vec<Range<u64>>,
}
struct Fields<'a>(&'a [u8]);
impl<'a> Fields<'a> {
    fn take(&mut self, n: usize) -> Result<&'a [u8]> {
        let (part, rest) = self.0.split_at_checked(n).context("DataError")?;
        self.0 = rest;
        Ok(part)
    }
    fn number(&mut self) -> Result<u64> {
        let mut n = 0;
        for shift in (0..56).step_by(7) {
            let next = self.take(1)?[0];
            n |= u64::from(next & 127) << shift;
            if next < 128 {
                return Ok(n);
            }
        }
        bail!("DataError")
    }
}
enum Kind {
    Start,
    File,
    Comment,
    End,
    Ignore,
}
fn block5(mut file: impl Read, bytes: &mut Vec<u8>) -> Result<(Kind, u64)> {
    let mut checksum = [0; 4];
    file.read_exact(&mut checksum)?;
    bytes.resize(3, 0);
    file.read_exact(bytes)?;
    let mut cursor = Fields(bytes);
    let len = cursor.number()? as usize;
    let size = len + 3 - cursor.0.len();
    ensure!((3..=2 * 1024 * 1024 + 3).contains(&size), "DataError");
    bytes.resize(size, 0);
    file.read_exact(&mut bytes[3..])?;
    ensure!(crc32(bytes) == u32::from_le_bytes(checksum), "DataError");
    let mut fields = Fields(&bytes[size - len..]);
    let kind = fields.number()?;
    let flags = fields.number()?;
    ensure!(flags & 0x18 == 0, "NotSupportedError");
    let extra = if flags & 1 != 0 {
        fields.number()? as usize
    } else {
        0
    };
    let packed = if flags & 2 != 0 { fields.number()? } else { 0 };
    ensure!(packed <= MAX_BOOK && extra <= fields.0.len(), "DataError");
    fields.0 = &fields.0[..fields.0.len() - extra];
    let state = match kind {
        1 => {
            let flags = fields.number()?;
            ensure!(flags & 0x1b == 0 && packed == 0, "NotSupportedError");
            Kind::Start
        }
        2 => Kind::File,
        3 => {
            let options = fields.number()?;
            fields.number()?;
            fields.number()?;
            if options & 2 != 0 {
                fields.take(4)?;
            }
            if options & 4 != 0 {
                fields.take(4)?;
            }
            fields.number()?;
            fields.number()?;
            let n = fields.number()? as usize;
            match fields.take(n)? {
                b"CMT" => Kind::Comment,
                b"QO" => Kind::Ignore,
                _ => bail!("NotSupportedError"),
            }
        }
        5 => {
            ensure!(fields.number()? == 0 && packed == 0, "NotSupportedError");
            Kind::End
        }
        _ => bail!("NotSupportedError"),
    };
    Ok((state, 4 + size as u64 + packed))
}
fn block4(mut file: impl Read, bytes: &mut Vec<u8>) -> Result<(Kind, u64)> {
    bytes.resize(7, 0);
    file.read_exact(bytes)?;
    let word = |i: usize| u16::from_le_bytes([bytes[i], bytes[i + 1]]);
    let crc = word(0);
    let flags = word(3);
    let n = usize::from(word(5));
    ensure!(n >= 7, "DataError");
    bytes.resize(n, 0);
    file.read_exact(&mut bytes[7..])?;
    ensure!(crc32(&bytes[2..]) as u16 == crc, "DataError");
    let extra = if flags & 0x8000 != 0 {
        u32::from_le_bytes(bytes.get(7..11).context("DataError")?.try_into().unwrap()) as u64
    } else {
        0
    };
    let kind = match bytes[2] {
        0x73 => {
            ensure!(flags & 0x85 == 0, "NotSupportedError");
            Kind::Start
        }
        0x74 => {
            ensure!(flags & 0x107 == 0, "NotSupportedError");
            Kind::File
        }
        0x7b => {
            ensure!(flags & 1 == 0, "NotSupportedError");
            Kind::End
        }
        _ => bail!("NotSupportedError"),
    };
    Ok((kind, n as u64 + extra))
}
pub(super) fn scan(mut file: impl Read + Seek, len: u64) -> Result<Blocks> {
    ensure!((8..=MAX_BOOK).contains(&len), "DataError");
    let mut magic = [0; 8];
    file.seek(SeekFrom::Start(0))?;
    file.read_exact(&mut magic)?;
    let modern = &magic == SIGNATURE;
    ensure!(modern || &magic[..7] == b"Rar!\x1a\x07\x00", "DataError");
    let initial = if modern { 8 } else { 7 };
    let mut pos = initial;
    let mut entries = Vec::new();
    let mut comments = Vec::new();
    let mut bytes = Vec::new();
    let mut header_bytes = 0;
    for index in 0..MAX_COUNT * 2 + 2 {
        file.seek(SeekFrom::Start(pos))?;
        let (block, n) = if modern {
            block5(&mut file, &mut bytes)?
        } else {
            block4(&mut file, &mut bytes)?
        };
        header_bytes += bytes.len();
        ensure!(header_bytes <= 64 * 1024 * 1024, "QuotaExceededError");
        ensure!(n > 0 && pos + n <= len, "DataError");
        ensure!(
            matches!(block, Kind::Start) == (pos == initial),
            "DataError"
        );
        match block {
            Kind::Start | Kind::Ignore => {}
            Kind::File => {
                ensure!(entries.len() < MAX_COUNT, "QuotaExceededError");
                entries.push(pos..pos + n);
            }
            Kind::Comment => comments.push(pos..pos + n),
            Kind::End => {
                ensure!(pos + n == len, "DataError");
                return Ok(Blocks {
                    modern,
                    records: (index - 1) as u32,
                    comments,
                    entries,
                });
            }
        }
        pos += n;
    }
    bail!("DataError")
}

fn number(mut n: u64, out: &mut Vec<u8>) {
    while n > 127 {
        out.push(n as u8 | 128);
        n >>= 7;
    }
    out.push(n as u8);
}
pub(super) fn header(fields: &[u8]) -> Vec<u8> {
    let mut data = vec![0; 4];
    number(fields.len() as u64, &mut data);
    data.extend_from_slice(fields);
    let crc = crc32(&data[4..]);
    data[..4].copy_from_slice(&crc.to_le_bytes());
    data
}
pub(super) fn member(name: &str, size: u64, time: u32, crc: u32, dir: bool) -> Vec<u8> {
    let mut data = vec![2, 2];
    number(size, &mut data);
    data.push(if dir { 7 } else { 6 });
    number(size, &mut data);
    data.push(if dir { 16 } else { 32 });
    data.extend_from_slice(&time.to_le_bytes());
    data.extend_from_slice(&crc.to_le_bytes());
    data.extend_from_slice(&[0, 0]);
    let path = name.trim_end_matches('/').replace('\\', "/");
    number(path.len() as u64, &mut data);
    data.extend_from_slice(path.as_bytes());
    header(&data)
}
