//! Random access to ZIP chapters. Read the directory and the selected
//! member only. On save, retain every unmodified record, descriptor, extra
//! field and comment. A member name is never used as a path on the host.
use crate::files::{Files, Key};
use anyhow::{Context, Result, bail, ensure};
use libdeflater::{CompressionLvl, Compressor, Decompressor, crc32};
use serde_json::{Value, json};
use std::io::{Read, Seek, SeekFrom, Write};

mod catalog;
use catalog::Catalog;
pub(crate) use catalog::ChapterCache;
mod measure;
pub use measure::layout;
pub mod package;
mod rar;
mod upload;
pub use upload::Uploads;

const MAX_BOOK: u64 = 2 * 1024 * 1024 * 1024;
const MAX_PAGE: u64 = 256 * 1024 * 1024;
const MAX_COUNT: usize = 5000;
const LOCAL: u32 = 0x04034b50;
const CENTRAL: u32 = 0x02014b50;
const END: u32 = 0x06054b50;

struct Record {
    name: String,
    header: usize,
    end: usize,
    local: u64,
    next: u64,
    packed: u64,
    size: u64,
    method: u16,
    crc: u32,
}
struct Directory {
    entries: Vec<Record>,
    headers: Vec<u8>,
    comment: Vec<u8>,
    expanded: u64,
}
fn short(b: &[u8], i: usize) -> u16 {
    u16::from_le_bytes([b[i], b[i + 1]])
}
fn word(b: &[u8], i: usize) -> u32 {
    u32::from_le_bytes([b[i], b[i + 1], b[i + 2], b[i + 3]])
}
fn safe_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 16384
        && name.encode_utf16().count() <= 4096
        && !name
            .as_bytes()
            .get(0..2)
            .is_some_and(|p| p[0].is_ascii_alphabetic() && p[1] == b':')
        && !name.starts_with(['/', '\\'])
        && !name.contains('\0')
        && !name.split(['/', '\\']).any(|s| s == "..")
}
impl Record {
    fn payload(&self, mut file: impl Read + Seek) -> Result<u64> {
        ensure!(self.local + 30 <= self.next, "DataError");
        file.seek(SeekFrom::Start(self.local))?;
        let mut header = [0; 30];
        file.read_exact(&mut header)?;
        ensure!(
            word(&header, 0) == LOCAL
                && short(&header, 6) & 1 == 0
                && short(&header, 8) == self.method,
            "DataError"
        );
        let len = usize::from(short(&header, 26));
        let offset = self.local + 30 + len as u64 + u64::from(short(&header, 28));
        ensure!(offset + self.packed <= self.next, "DataError");
        let mut name = vec![0; len];
        file.read_exact(&mut name)?;
        ensure!(
            name.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(&name) == self.name.as_bytes(),
            "DataError"
        );
        if short(&header, 6) & 8 == 0 {
            ensure!(
                word(&header, 14) == self.crc
                    && u64::from(word(&header, 18)) == self.packed
                    && u64::from(word(&header, 22)) == self.size,
                "DataError"
            );
        }
        Ok(offset)
    }
    fn read(&self, file: impl Read + Seek) -> Result<Vec<u8>> {
        let mut out = Vec::new();
        self.append(file, &mut out)?;
        Ok(out)
    }
    fn append(&self, mut file: impl Read + Seek, out: &mut Vec<u8>) -> Result<()> {
        let at = self.payload(&mut file)?;
        ensure!(self.packed <= MAX_PAGE + 1024 * 1024, "NotSupportedError");
        ensure!(
            self.method == 8 || self.method == 0 && self.size == self.packed,
            "NotSupportedError"
        );
        file.seek(SeekFrom::Start(at))?;
        let begin = out.len();
        let size = self.size as usize;
        if self.method == 0 {
            crate::util::append_exact(file, out, size)?;
        } else {
            let packed = crate::util::read_bytes(file, self.packed as usize)?;
            out.resize(begin + size.max(1), 0);
            let count = Decompressor::new()
                .deflate_decompress(&packed, &mut out[begin..])
                .map_err(|_| anyhow::anyhow!("DataError"))?;
            ensure!(count == size, "DataError");
        }
        out.truncate(begin + size);
        ensure!(crc32(&out[begin..]) == self.crc, "DataError");
        Ok(())
    }
}
impl Directory {
    fn parse(mut file: impl Read + Seek, len: u64, validate: bool) -> Result<Self> {
        ensure!((22..=MAX_BOOK).contains(&len), "DataError");
        let size = len.min(22 + 65535);
        let base = len - size;
        file.seek(SeekFrom::Start(base))?;
        let mut tail = crate::util::read_bytes(&mut file, size as usize)?;
        let at = (0..=tail.len() - 22)
            .rev()
            .find(|&at| {
                word(&tail, at) == END && at + 22 + usize::from(short(&tail, at + 20)) == tail.len()
            })
            .context("DataError")?;
        let count = usize::from(short(&tail, at + 10));
        let bytes = u64::from(word(&tail, at + 12));
        let offset = u64::from(word(&tail, at + 16));
        ensure!(
            count <= MAX_COUNT
                && word(&tail, at + 4) == 0
                && usize::from(short(&tail, at + 8)) == count
                && offset + bytes == base + at as u64,
            "DataError"
        );
        // Exceptionally large metadata falls back to the original archive
        // reader. An ordinary directory of 5,000 pages is under a megabyte.
        ensure!(bytes <= 32 * 1024 * 1024, "NotSupportedError");
        let comment = tail.split_off(at + 22);
        file.seek(SeekFrom::Start(offset))?;
        let headers = crate::util::read_bytes(&mut file, bytes as usize)?;
        let mut entries = Vec::with_capacity(count);
        let mut cursor = 0;
        let mut expanded = 0;
        for _ in 0..count {
            let b = &headers[cursor..];
            ensure!(
                b.len() >= 46 && word(b, 0) == CENTRAL && short(b, 8) & 1 == 0 && short(b, 34) == 0,
                "DataError"
            );
            let name_len = usize::from(short(b, 28));
            let record_len = 46 + name_len + usize::from(short(b, 30)) + usize::from(short(b, 32));
            ensure!(record_len <= b.len(), "DataError");
            let name = std::str::from_utf8(&b[46..46 + name_len])?;
            let name = name.strip_prefix('\u{feff}').unwrap_or(name);
            let size = u64::from(word(b, 24));
            expanded += size;
            ensure!(
                size <= MAX_PAGE && expanded <= MAX_BOOK && safe_name(name),
                "DataError"
            );
            let local = u64::from(word(b, 42));
            entries.push(Record {
                name: name.into(),
                header: cursor,
                end: cursor + record_len,
                local,
                next: 0,
                packed: u64::from(word(b, 20)),
                size,
                method: short(b, 10),
                crc: word(b, 16),
            });
            cursor += record_len;
        }
        ensure!(cursor == headers.len(), "DataError");
        // The directory order is independent of the order on disk.
        let mut order: Vec<usize> = (0..entries.len()).collect();
        order.sort_unstable_by_key(|&i| entries[i].local);
        let mut next = offset;
        for &idx in order.iter().rev() {
            let row = &mut entries[idx];
            row.next = next;
            ensure!(row.local + 30 + row.packed <= next, "DataError");
            if validate {
                row.payload(&mut file)?;
            }
            next = row.local;
        }
        ensure!(next == 0, "DataError");
        Ok(Self {
            entries,
            headers,
            comment,
            expanded,
        })
    }
    fn rewrite(
        mut self,
        mut input: &std::fs::File,
        output: &mut std::fs::File,
        edit: &Page<'_>,
        cloned: bool,
    ) -> Result<()> {
        let mut count = 0usize;
        let mut replaced = false;
        let mut offset = 0u64;
        let mut dir = Vec::with_capacity(self.headers.len() + 46 + edit.name.len());
        let mut expanded = self.expanded;
        let mut order: Vec<_> = self.entries.iter().collect();
        order.sort_unstable_by_key(|r| r.local);
        let mut buffer = Vec::new();
        // Keep the physical record order. A clone can reuse the entire
        // unchanged prefix, including all records when adding a new PSD.
        for item in order {
            if Some(item.name.as_str()) == edit.replaces {
                ensure!(!replaced, "DataError");
                replaced = true;
                expanded -= item.size;
                continue;
            }
            ensure!(item.name != edit.name, "InvalidModificationError");
            let head = &mut self.headers[item.header..item.end];
            head[42..46].copy_from_slice(&(offset as u32).to_le_bytes());
            let size = item.next - item.local;
            if !cloned || item.local != offset {
                input.seek(SeekFrom::Start(item.local))?;
                output.seek(SeekFrom::Start(offset))?;
                buffer.resize(512 * 1024, 0u8);
                let mut left = size;
                while left > 0 {
                    let n = (left as usize).min(buffer.len());
                    input.read_exact(&mut buffer[..n])?;
                    output.write_all(&buffer[..n])?;
                    left -= n as u64;
                }
            }
            offset += size;
            count += 1;
        }
        ensure!(
            replaced == edit.replaces.is_some()
                && count < MAX_COUNT
                && expanded + edit.size <= MAX_BOOK,
            "DataError"
        );
        for item in &self.entries {
            if Some(item.name.as_str()) != edit.replaces {
                dir.extend_from_slice(&self.headers[item.header..item.end]);
            }
        }
        let begin = offset;
        output.seek(SeekFrom::Start(begin))?;
        let local = edit.header(begin as u32, &mut dir);
        offset += local.len() as u64 + edit.length;
        ensure!(
            offset + dir.len() as u64 + 22 + self.comment.len() as u64 <= MAX_BOOK,
            "QuotaExceededError"
        );
        output.write_all(&local)?;
        edit.write_body(output)?;
        output.write_all(&dir)?;
        let mut end = [0; 22];
        end[..4].copy_from_slice(&END.to_le_bytes());
        for pos in [8, 10] {
            end[pos..pos + 2].copy_from_slice(&((count + 1) as u16).to_le_bytes());
        }
        end[12..16].copy_from_slice(&(dir.len() as u32).to_le_bytes());
        end[16..20].copy_from_slice(&(offset as u32).to_le_bytes());
        end[20..].copy_from_slice(&(self.comment.len() as u16).to_le_bytes());
        output.write_all(&end)?;
        output.write_all(&self.comment)?;
        if cloned {
            let end = output.stream_position()?;
            output.set_len(end)?;
        }
        Ok(())
    }
}
enum Payload<'a> {
    Bytes(&'a [u8]),
    File(&'a std::fs::File),
}
struct Page<'a> {
    replaces: Option<&'a str>,
    name: &'a str,
    body: Payload<'a>,
    length: u64,
    deflated: bool,
    size: u64,
    crc: u32,
    time: u32,
}
impl Page<'_> {
    fn write_body(&self, output: &mut std::fs::File) -> Result<()> {
        match self.body {
            Payload::Bytes(data) => output.write_all(data)?,
            Payload::File(mut source) => {
                source.seek(SeekFrom::Start(0))?;
                ensure!(
                    std::io::copy(&mut source, output)? == self.length,
                    "NotReadableError"
                );
            }
        }
        Ok(())
    }
    fn header(&self, offset: u32, dir: &mut Vec<u8>) -> Vec<u8> {
        let mut fields = [0; 26];
        fields[..2].copy_from_slice(&20u16.to_le_bytes());
        fields[2..4].copy_from_slice(&0x800u16.to_le_bytes());
        if self.deflated {
            fields[4] = 8;
        }
        fields[6..10].copy_from_slice(&self.time.to_le_bytes());
        fields[10..14].copy_from_slice(&self.crc.to_le_bytes());
        fields[14..18].copy_from_slice(&(self.length as u32).to_le_bytes());
        fields[18..22].copy_from_slice(&(self.size as u32).to_le_bytes());
        fields[22..24].copy_from_slice(&(self.name.len() as u16).to_le_bytes());
        let mut local = Vec::with_capacity(30 + self.name.len());
        local.extend_from_slice(&LOCAL.to_le_bytes());
        local.extend_from_slice(&fields);
        local.extend_from_slice(self.name.as_bytes());
        dir.extend_from_slice(&CENTRAL.to_le_bytes());
        dir.extend_from_slice(&20u16.to_le_bytes());
        dir.extend_from_slice(&fields);
        dir.extend_from_slice(&[0; 10]);
        dir.extend_from_slice(&offset.to_le_bytes());
        dir.extend_from_slice(self.name.as_bytes());
        local
    }
}
fn grant(args: &Value) -> Result<(Key, &str)> {
    Ok((
        serde_json::from_value(args["key"].clone())?,
        args["stamp"].as_str().context("NotReadableError")?,
    ))
}
fn indexed<T>(
    files: &Files,
    args: &Value,
    action: impl FnOnce(&std::fs::File, u64, Option<&Catalog>) -> Result<(T, Option<Catalog>)>,
) -> Result<T> {
    let (key, stamp) = grant(args)?;
    let (result, record) = files.inspect(&key, Some(stamp), |file, len| {
        let cached = files.chapter.get(&key, stamp);
        action(file, len, cached.as_deref())
    })?;
    if let Some(record) = record {
        files.chapter.put(key, stamp, record);
    }
    Ok(result)
}
pub fn index(files: &Files, args: &Value) -> Result<Value> {
    indexed(files, args, |file, len, _| {
        if args["format"] == "rar" {
            return rar::index(file, len);
        }
        let directory = Directory::parse(file, len, true)?;
        let listing = Value::Array(
            directory
                .entries
                .iter()
                .map(|r| {
                    json!({
                        "name":r.name,"size":r.size,"dir":r.name.ends_with('/')
                    })
                })
                .collect(),
        );
        Ok((listing, Some(Catalog::Zip(directory.entries))))
    })
}
pub fn read(files: &Files, args: &Value) -> Result<Vec<u8>> {
    let name = args["member"].as_str().context("DataError")?;
    indexed(files, args, |file, len, cached| {
        if args["format"] == "rar" {
            return rar::read(file, len, name, cached);
        }
        let load = |rows: &[Record]| {
            rows.iter()
                .find(|r| r.name == name)
                .context("NotFoundError")?
                .read(file)
        };
        if let Some(Catalog::Zip(records)) = cached {
            return Ok((load(records)?, None));
        }
        let directory = Directory::parse(file, len, false)?;
        let bytes = load(&directory.entries)?;
        Ok((bytes, Some(Catalog::Zip(directory.entries))))
    })
}
fn edit_name(args: &Value) -> Result<&str> {
    let name = args["member"].as_str().context("DataError")?;
    if !safe_name(name)
        || !name.rsplit_once('.').is_some_and(|(_, ext)| {
            ext.eq_ignore_ascii_case("psd") || ext.eq_ignore_ascii_case("psb")
        })
    {
        bail!("DataError");
    }
    Ok(name)
}
pub fn save(files: &Files, args: &Value, body: &[u8]) -> Result<Value> {
    if args["format"] == "rar" {
        return rar::save(files, args, body);
    }
    let (key, stamp) = grant(args)?;
    let name = edit_name(args)?;
    let replaces = args["replaces"].as_str();
    ensure!(body.len() <= 16 * 1024 * 1024, "QuotaExceededError");
    let time = args["time"].as_u64().context("DataError")? as u32;
    files.rewrite(&key, stamp, |input, len, output, cloned| {
        let book = Directory::parse(input, len, true)?;
        let mut packed = vec![0; body.len().saturating_sub(1)];
        let size = body.len() as u64;
        let mut encoder = Compressor::new(CompressionLvl::new(6).expect("valid ZIP level"));
        let encoded = encoder.deflate_compress(body, &mut packed).ok();
        let data = encoded.map_or(body, |len| &packed[..len]);
        let edit = Page {
            name,
            replaces,
            body: Payload::Bytes(data),
            length: data.len() as u64,
            deflated: encoded.is_some(),
            size,
            crc: crc32(body),
            time,
        };
        book.rewrite(input, output, &edit, cloned)
    })
}
