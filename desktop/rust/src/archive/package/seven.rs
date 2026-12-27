//! Clip Studio packs. Decode the Copy, LZMA and LZMA2 blocks the editor
//! understands. Check every allocation against the input or output budget,
//! including compressed file lists and dictionary sizes. Skip entire
//! unrelated blocks. Never extract user-provided paths onto the filesystem.
use super::{MAX_COUNT, MAX_PLAIN, material, safe_name};
use anyhow::{Context, Result, bail, ensure};
use libdeflater::crc32;
use lzma_rust2::{Lzma2Reader, LzmaReader};
use std::io::{Read, Seek, SeekFrom};

pub(super) const MAGIC: [u8; 6] = *b"7z\xbc\xaf\x27\x1c";
const HEADER: usize = 8 * 1024 * 1024;
const DICTIONARY: usize = 64 * 1024 * 1024;

struct List<'a>(&'a [u8]);
impl<'a> List<'a> {
    fn take(&mut self, n: usize) -> Result<&'a [u8]> {
        let (v, rest) = self.0.split_at_checked(n).context("DataError")?;
        self.0 = rest;
        Ok(v)
    }
    fn byte(&mut self) -> Result<u8> {
        Ok(self.take(1)?[0])
    }
    fn num(&mut self, max: usize) -> Result<usize> {
        let tag = self.byte()?;
        let n = tag.leading_ones() as usize;
        let mut bytes = [0u8; 8];
        bytes[..n].copy_from_slice(self.take(n)?);
        if n < 8 {
            bytes[n] = tag & (0x7f >> n);
        }
        let value = u64::from_le_bytes(bytes);
        ensure!(value <= max as u64, "QuotaExceededError");
        Ok(value as usize)
    }
    fn blob(&mut self) -> Result<&'a [u8]> {
        let size = self.num(HEADER)?;
        self.take(size)
    }
    fn flags(&mut self, n: usize) -> Result<Vec<bool>> {
        let src = self.take(n.div_ceil(8))?;
        Ok((0..n).map(|i| src[i / 8] & (128 >> (i % 8)) != 0).collect())
    }
    fn digests(&mut self, n: usize) -> Result<Vec<Option<u32>>> {
        let present = if self.byte()? != 0 {
            vec![true; n]
        } else {
            self.flags(n)?
        };
        let mut out = Vec::with_capacity(n);
        for yes in present {
            out.push(if yes { Some(le32(self.take(4)?)) } else { None });
        }
        Ok(out)
    }
}
fn le32(b: &[u8]) -> u32 {
    u32::from_le_bytes(b[..4].try_into().unwrap())
}
fn le64(b: &[u8]) -> u64 {
    u64::from_le_bytes(b[..8].try_into().unwrap())
}

enum Codec {
    Copy,
    Lzma(u8, u32),
    Lzma2(u32),
}
impl Codec {
    fn read(r: &mut List<'_>) -> Result<Self> {
        // One block, one input and one output. Other coder graphs can
        // still be handled by the alternate reader when supported.
        ensure!(r.num(1)? == 1, "NotSupportedError");
        let flag = r.byte()?;
        ensure!(flag & 0xc0 == 0, "NotSupportedError");
        let id = r.take(usize::from(flag & 15))?;
        if flag & 0x10 != 0 {
            ensure!(r.num(1)? == 1 && r.num(1)? == 1, "NotSupportedError");
        }
        let props = if flag & 0x20 != 0 { r.blob()? } else { &[] };
        match (id, props) {
            ([0], []) => Ok(Self::Copy),
            ([3, 1, 1], [prop, rest @ ..]) if rest.len() == 4 => Ok(Self::Lzma(*prop, le32(rest))),
            ([0x21], [p]) if *p <= 40 => {
                let dict = if *p == 40 {
                    u32::MAX
                } else {
                    (2 + u32::from(p & 1)) << (p / 2 + 11)
                };
                Ok(Self::Lzma2(dict))
            }
            _ => bail!("NotSupportedError"),
        }
    }
}

struct Block {
    coder: Codec,
    at: u64,
    packed: usize,
    plain: usize,
    crc: Option<u32>,
    packed_crc: Option<u32>,
    members: Vec<Part>,
}
#[derive(Default, Clone)]
struct Part {
    size: usize,
    crc: Option<u32>,
}
impl Block {
    fn decode(&self, mut file: impl Read + Seek, boundary: u64, limit: usize) -> Result<Vec<u8>> {
        ensure!(self.at + self.packed as u64 <= boundary, "DataError");
        ensure!(
            self.packed <= limit + 1024 * 1024 && self.plain <= limit,
            "QuotaExceededError"
        );
        file.seek(SeekFrom::Start(self.at))?;
        let mut input = vec![0; self.packed];
        file.read_exact(&mut input)?;
        ensure!(
            self.packed_crc.is_none_or(|v| crc32(&input) == v),
            "DataError"
        );
        let dict = |n: u32| -> Result<u32> {
            // The match history can never exceed the number of decoded bytes.
            let n = (n as usize).min(self.plain).max(4096);
            ensure!(n <= DICTIONARY, "NotSupportedError");
            Ok(n as u32)
        };
        let out = match self.coder {
            Codec::Copy => input,
            Codec::Lzma(prop, n) => {
                let mut out = vec![0; self.plain];
                LzmaReader::new_with_props(&input[..], self.plain as u64, prop, dict(n)?, None)?
                    .read_exact(&mut out)?;
                out
            }
            Codec::Lzma2(n) => {
                let mut out = vec![0; self.plain];
                let mut decoder = Lzma2Reader::new(&input[..], dict(n)?, None);
                decoder.read_exact(&mut out)?;
                ensure!(decoder.read(&mut [0])? == 0, "DataError");
                out
            }
        };
        ensure!(
            out.len() == self.plain && self.crc.is_none_or(|v| crc32(&out) == v),
            "DataError"
        );
        Ok(out)
    }
}
fn streams(r: &mut List<'_>) -> Result<Vec<Block>> {
    if r.0.first() == Some(&0) {
        r.byte()?;
        return Ok(Vec::new());
    }
    ensure!(r.byte()? == 6, "DataError");
    let mut at = 32 + r.num(u32::MAX as usize)? as u64;
    let n = r.num(MAX_COUNT)?;
    ensure!(r.byte()? == 9, "DataError");
    let mut sizes = Vec::with_capacity(n);
    for _ in 0..n {
        sizes.push(r.num(u32::MAX as usize)?);
    }
    let mut packed_crc = vec![None; n];
    let mut id = r.byte()?;
    if id == 10 {
        packed_crc = r.digests(n)?;
        id = r.byte()?;
    }
    ensure!(
        id == 0 && r.byte()? == 7 && r.byte()? == 11 && r.num(n)? == n && r.byte()? == 0,
        "NotSupportedError"
    );
    let mut blocks = Vec::with_capacity(n);
    for (packed, packed_crc) in sizes.into_iter().zip(packed_crc) {
        let coder = Codec::read(r)?;
        blocks.push(Block {
            coder,
            at,
            packed,
            packed_crc,
            plain: 0,
            crc: None,
            members: Vec::new(),
        });
        at += packed as u64;
    }
    ensure!(r.byte()? == 12, "DataError");
    for b in &mut blocks {
        b.plain = r.num(u32::MAX as usize)?;
        b.members.push(Part {
            size: b.plain,
            crc: None,
        });
    }
    let mut id = r.byte()?;
    if id == 10 {
        for (b, crc) in blocks.iter_mut().zip(r.digests(n)?) {
            b.crc = crc;
        }
        id = r.byte()?;
    }
    ensure!(id == 0, "DataError");
    let mut id = r.byte()?;
    if id == 8 {
        let mut prop = r.byte()?;
        if prop == 13 {
            let mut left = MAX_COUNT;
            for b in &mut blocks {
                let count = r.num(left)?;
                left -= count;
                b.members.resize(count, Part::default());
            }
            prop = r.byte()?;
        }
        if prop == 9 {
            for b in &mut blocks {
                let Some((last, others)) = b.members.split_last_mut() else {
                    continue;
                };
                let mut remain = b.plain;
                for m in others {
                    m.size = r.num(remain)?;
                    remain -= m.size;
                }
                last.size = remain;
            }
            prop = r.byte()?;
        } else {
            ensure!(blocks.iter().all(|b| b.members.len() <= 1), "DataError");
        }
        if prop == 10 {
            let members = blocks
                .iter_mut()
                .filter(|b| b.crc.is_none() || b.members.len() != 1)
                .flat_map(|b| b.members.iter_mut())
                .collect::<Vec<_>>();
            let sums = r.digests(members.len())?;
            for (m, v) in members.into_iter().zip(sums) {
                m.crc = v;
            }
            prop = r.byte()?;
        }
        ensure!(prop == 0, "DataError");
        id = r.byte()?;
    }
    ensure!(id == 0, "DataError");
    Ok(blocks)
}
fn names(r: &mut List<'_>) -> Result<Vec<String>> {
    let n = r.num(MAX_COUNT)?;
    let mut empty = vec![false; n];
    let mut names = Vec::with_capacity(n);
    loop {
        let property = r.byte()?;
        if property == 0 {
            break;
        }
        let mut body = List(r.blob()?);
        match property {
            14 => empty = body.flags(n)?,
            17 => {
                ensure!(body.byte()? == 0 && names.is_empty(), "DataError");
                let mut units = Vec::new();
                for _ in 0..n {
                    units.clear();
                    loop {
                        let [a, b] = *body.take(2)? else {
                            unreachable!()
                        };
                        let c = u16::from_le_bytes([a, b]);
                        if c == 0 {
                            break;
                        }
                        ensure!(units.len() < 4096, "QuotaExceededError");
                        units.push(c);
                    }
                    // Store every name. A later EmptyStream property is valid.
                    names.push(String::from_utf16(&units)?.replace('\\', "/"));
                }
                ensure!(body.0.is_empty(), "DataError");
            }
            _ => {}
        }
    }
    ensure!(names.len() == n, "DataError");
    Ok(names
        .into_iter()
        .zip(empty)
        .filter_map(|(name, empty)| (!empty).then_some(name))
        .collect())
}

pub(super) fn read(mut file: impl Read + Seek, len: u64) -> Result<Vec<u8>> {
    ensure!((32..=super::super::MAX_BOOK).contains(&len), "DataError");
    file.seek(SeekFrom::Start(0))?;
    let mut signature = [0u8; 32];
    file.read_exact(&mut signature)?;
    ensure!(
        signature[..6] == MAGIC
            && signature[6] == 0
            && crc32(&signature[12..]) == le32(&signature[8..]),
        "DataError"
    );
    let start = le64(&signature[12..])
        .checked_add(32)
        .context("DataError")?;
    let n = le64(&signature[20..]);
    ensure!(
        n <= HEADER as u64 && start <= len && n <= len - start,
        "DataError"
    );
    file.seek(SeekFrom::Start(start))?;
    let mut head = vec![0; n as usize];
    file.read_exact(&mut head)?;
    ensure!(crc32(&head) == le32(&signature[28..]), "DataError");
    if head.first() == Some(&0x17) {
        let packed = streams(&mut List(&head[1..]))?;
        ensure!(packed.len() == 1, "NotSupportedError");
        head = packed[0].decode(&mut file, start, HEADER)?;
    }
    let mut output = vec![0; 8];
    if head.is_empty() {
        return Ok(output);
    }
    let mut r = List(&head);
    ensure!(r.byte()? == 1, "DataError");
    let mut id = r.byte()?;
    if id == 2 {
        while r.byte()? != 0 {
            r.blob()?;
        }
        id = r.byte()?;
    }
    let mut blocks = Vec::new();
    if id == 4 {
        blocks = streams(&mut r)?;
        id = r.byte()?;
    }
    ensure!(id == 5, "DataError");
    let all = names(&mut r)?;
    ensure!(r.byte()? == 0 && r.0.is_empty(), "DataError");
    ensure!(
        blocks.iter().map(|b| b.members.len()).sum::<usize>() == all.len(),
        "DataError"
    );
    let mut at = 0;
    let mut count = 0u16;
    let mut expanded = 0;
    for block in blocks {
        let rows = &all[at..at + block.members.len()];
        at += rows.len();
        if !rows.iter().any(|name| material(name)) {
            continue;
        }
        expanded += block.plain;
        ensure!(expanded <= MAX_PLAIN, "QuotaExceededError");
        let bytes = block.decode(&mut file, start, MAX_PLAIN)?;
        let mut cursor = 0;
        for (name, part) in rows.iter().zip(block.members) {
            let data = &bytes[cursor..cursor + part.size];
            cursor += part.size;
            if !material(name) {
                continue;
            }
            ensure!(
                safe_name(name) && part.crc.is_none_or(|v| crc32(data) == v),
                "DataError"
            );
            ensure!(
                output.len() + data.len() + 8 + name.len() <= MAX_PLAIN,
                "QuotaExceededError"
            );
            output.extend_from_slice(&(name.len() as u16).to_le_bytes());
            output.extend_from_slice(&0u16.to_le_bytes());
            output.extend_from_slice(&(data.len() as u32).to_le_bytes());
            output.extend_from_slice(name.as_bytes());
            output.extend_from_slice(data);
            count += 1;
        }
    }
    output[..2].copy_from_slice(&count.to_le_bytes());
    Ok(output)
}
