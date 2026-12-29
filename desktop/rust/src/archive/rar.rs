//! Read RAR members from one authorised, stamped file. Never pass a
//! pathname to the decoder or follow links and multi-volume references.
mod wire;
use super::{Files, MAX_BOOK, MAX_COUNT, MAX_PAGE, Page, edit_name, grant, safe_name};
use anyhow::{Context, Result, ensure};
use libdeflater::{Crc, crc32};
use rar_reader::{Archive, Checksum, Limits, NameEncoding};
use serde_json::{Value, json};
use std::fs::File;
use std::io::{self, BufReader, Read, Seek, SeekFrom, Write};
use std::ops::Range;
use wire::{Blocks, SIGNATURE};

type Reader<'a> = Archive<BufReader<&'a File>>;
// Both passes seek over the packed images. Read a typical header in one
// call without pulling in the first 64 KiB of every unrelated page.
const HEADER_BUFFER: usize = 256;
fn open(mut input: &File, len: u64) -> Result<(Reader<'_>, Blocks)> {
    let blocks = wire::scan(BufReader::with_capacity(HEADER_BUFFER, input), len)?;
    input.rewind()?;
    let mut limits = Limits::default();
    limits.max_memory = MAX_PAGE;
    limits.max_entry_size = MAX_PAGE;
    limits.max_total_size = MAX_BOOK;
    // wire::scan enforces MAX_COUNT on actual members. The reader also
    // counts RAR5 comments and quick-open records towards its limit.
    limits.max_entries = blocks.records;
    limits.max_volumes = 1;
    limits.sfx_search = 0;
    let archive = Archive::with_limits(BufReader::with_capacity(HEADER_BUFFER, input), limits)
        .map_err(|e| match e {
            rar_reader::Error::Unsupported(_) => anyhow::anyhow!("NotSupportedError"),
            _ => anyhow::anyhow!("DataError"),
        })?;
    ensure!(
        !archive.is_multi_volume() && archive.entries().len() == blocks.entries.len(),
        "DataError"
    );
    let mut expanded = 0;
    for entry in archive.entries() {
        ensure!(
            safe_name(&entry.name) && !entry.is_link() && !entry.encrypted,
            "DataError"
        );
        ensure!(
            entry.is_file() || entry.is_dir() && entry.size == 0,
            "NotSupportedError"
        );
        ensure!(
            !matches!(entry.name_encoding, NameEncoding::Lossy),
            "NotSupportedError"
        );
        ensure!(entry.size <= MAX_PAGE, "QuotaExceededError");
        if !matches!(entry.method, rar_reader::Method::Store) {
            ensure!(
                entry.dictionary_size <= 128 << 20
                    && !matches!(entry.method, rar_reader::Method::Unknown(_)),
                "NotSupportedError"
            );
            ensure!(
                if blocks.modern {
                    entry.unpack_version == 50
                } else {
                    entry.unpack_version >= 29 && !entry.solid
                },
                "NotSupportedError"
            );
        }
        expanded += entry.size;
    }
    ensure!(expanded <= MAX_BOOK, "QuotaExceededError");
    Ok((archive, blocks))
}
fn catalog(archive: &Reader<'_>, blocks: &Blocks) -> Option<super::Catalog> {
    // Keep directory order and the first instance of a duplicate
    // name, including when that entry needs the full decoder.
    if archive
        .entries()
        .iter()
        .map(|e| e.name.len())
        .sum::<usize>()
        > super::catalog::MAX_NAMES
    {
        return None;
    }
    let rows = archive
        .entries()
        .iter()
        .zip(&blocks.entries)
        .map(|(entry, range)| Location {
            name: entry.name.clone(),
            body: Stored::new(entry, range),
        })
        .collect();

    Some(super::Catalog::Rar(rows))
}

pub(super) fn index(input: &File, len: u64) -> Result<(Value, Option<super::Catalog>)> {
    let (archive, blocks) = open(input, len)?;
    let listing = Value::Array(
        archive
            .entries()
            .iter()
            .map(|e| {
                json!({
                    "name":e.name,"size":e.size,"dir":e.is_dir(),
                    "time":e.modified.as_ref().map(|d|d.unix_seconds())
                })
            })
            .collect(),
    );
    Ok((listing, catalog(&archive, &blocks)))
}
pub(super) fn measure(
    file: &File,
    len: u64,
    rows: &mut Vec<Value>,
    cached: Option<&super::Catalog>,
) -> Result<()> {
    // Compressed and solid RARs require the complete decoder, sometimes
    // including earlier members. Leave their sizes to the real preview.
    let mut add = |name: &str, body: &Stored| -> Result<()> {
        if let Some(n) = super::measure::length(name, body.size as u64) {
            body.seek_to(file)?;
            if let Some(size) = super::measure::estimate(file, n) {
                rows.push(json!([name, size]));
            }
        }
        Ok(())
    };
    if let Some(super::Catalog::Rar(pages)) = cached {
        for page in pages {
            if let Some(stored) = &page.body {
                add(&page.name, stored)?;
            }
        }
    } else {
        let (archive, blocks) = open(file, len)?;
        for (entry, range) in archive.entries().iter().zip(&blocks.entries) {
            if let Some(body) = Stored::new(entry, range) {
                add(&entry.name, &body)?;
            }
        }
    }
    Ok(())
}
pub(super) struct Location {
    pub name: String,
    body: Option<Stored>,
}
struct Stored {
    range: Range<u64>,
    size: usize,
    crc: u32,
}
impl Stored {
    fn new(entry: &rar_reader::Entry, range: &Range<u64>) -> Option<Self> {
        let Some(Checksum::Crc32(crc)) = entry.checksum else {
            return None;
        };
        if !entry.is_file()
            || !matches!(entry.method, rar_reader::Method::Store)
            || entry.packed_size != entry.size
        {
            return None;
        }
        Some(Self {
            range: range.clone(),
            size: entry.size as usize,
            crc,
        })
    }
    fn seek_to(&self, mut file: &File) -> Result<()> {
        let start = self
            .range
            .end
            .checked_sub(self.size as u64)
            .context("DataError")?;
        ensure!(start >= self.range.start, "DataError");
        file.seek(SeekFrom::Start(start))?;
        Ok(())
    }
    fn read(&self, file: &File) -> Result<Vec<u8>> {
        self.seek_to(file)?;
        let bytes = crate::util::read_bytes(file, self.size)?;
        ensure!(crc32(&bytes) == self.crc, "DataError");
        Ok(bytes)
    }
}
pub(super) fn read(
    input: &File,
    len: u64,
    name: &str,
    cached: Option<&super::Catalog>,
) -> Result<(Vec<u8>, Option<super::Catalog>)> {
    if let Some(super::Catalog::Rar(rows)) = cached
        && let Some(row) = rows.iter().find(|r| r.name == name)
        && let Some(body) = &row.body
    {
        return Ok((body.read(input)?, None));
    }
    let (mut archive, blocks) = open(input, len)?;
    let idx = archive
        .entries()
        .iter()
        .position(|e| e.name == name)
        .context("NotFoundError")?;
    let entry = &archive.entries()[idx];
    if entry.is_dir() {
        return Ok((Vec::new(), None));
    }
    if let Some(body) = Stored::new(entry, &blocks.entries[idx]) {
        let bytes = body.read(input)?;
        return Ok((bytes, catalog(&archive, &blocks)));
    }
    let mut bytes = Vec::with_capacity(entry.size as usize);
    archive
        .extract(idx, &mut bytes)
        .map_err(|_| anyhow::anyhow!("DataError"))?;
    Ok((bytes, None))
}
fn copy_block(mut input: &File, out: &mut File, span: Range<u64>, cloned: bool) -> Result<()> {
    let size = span.end - span.start;
    if cloned && out.stream_position()? == span.start {
        out.seek(SeekFrom::Start(span.end))?;
    } else {
        input.seek(SeekFrom::Start(span.start))?;
        ensure!(
            io::copy(&mut input.take(size), out)? == size,
            "NotReadableError"
        );
    }
    Ok(())
}
struct Storing<'a> {
    out: &'a mut File,
    crc: Crc,
}
impl Write for Storing<'_> {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        let n = self.out.write(buf)?;
        self.crc.update(&buf[..n]);
        Ok(n)
    }
    fn flush(&mut self) -> io::Result<()> {
        self.out.flush()
    }
}
fn store(archive: &mut Reader<'_>, i: usize, out: &mut File) -> Result<()> {
    let entry = &archive.entries()[i];
    let size = entry.size;
    let time = entry
        .modified
        .as_ref()
        .map_or(0, |t| t.unix_seconds() as u32);
    let name = entry.name.clone();
    if entry.is_dir() {
        out.write_all(&wire::member(&name, 0, time, 0, true))?;
        return Ok(());
    }
    let start = out.stream_position()?;
    let len = wire::member(&name, size, time, 0, false).len() as u64;
    ensure!(start + len + size <= MAX_BOOK, "QuotaExceededError");
    out.seek(SeekFrom::Start(start + len))?;
    let mut writer = Storing {
        out,
        crc: Crc::new(),
    };
    ensure!(archive.extract(i, &mut writer)? == size, "DataError");
    let crc = writer.crc.sum();
    out.seek(SeekFrom::Start(start))?;
    out.write_all(&wire::member(&name, size, time, crc, false))?;
    out.seek(SeekFrom::Start(start + len + size))?;
    Ok(())
}
pub(super) fn rewrite(
    input: &File,
    len: u64,
    out: &mut File,
    edit: &Page<'_>,
    cloned: bool,
) -> Result<()> {
    let (mut archive, blocks) = open(input, len)?;
    ensure!(!edit.deflated && edit.size == edit.length, "DataError");
    let replace = archive
        .entries()
        .iter()
        .position(|e| Some(e.name.as_str()) == edit.replaces);
    ensure!(
        replace.is_some() == edit.replaces.is_some(),
        "InvalidModificationError"
    );
    let mut expanded = edit.size;
    for (i, entry) in archive.entries().iter().enumerate() {
        if Some(i) != replace {
            ensure!(entry.name != edit.name, "InvalidModificationError");
            expanded += entry.size;
        } else {
            ensure!(entry.is_file() && entry.name == edit.name, "DataError");
        }
    }
    ensure!(
        archive.entries().len() - usize::from(replace.is_some()) < MAX_COUNT
            && expanded <= MAX_BOOK,
        "QuotaExceededError"
    );
    // A solid chain remains intact when adding a page. Replacing a
    // member with dependants requires new, independent records. Preserve
    // the original compressed blocks whenever the chain is untouched.
    let solid = archive.is_solid();
    let retain = blocks.modern
        && (!solid
            || replace.is_none_or(|i| {
                archive.entries()[i].is_file()
                    && archive.entries()[i + 1..].iter().all(|e| !e.solid)
            }));
    out.rewind()?;
    out.write_all(SIGNATURE)?;
    out.write_all(&wire::header(&[1, 0, if solid && retain { 4 } else { 0 }]))?;
    for comment in blocks.comments {
        copy_block(input, out, comment, cloned)?;
    }
    // Reading comments sought the same underlying descriptor. Reopen
    // the decoder on the new cursor before streaming any dependent files.
    if !retain {
        archive = open(input, len)?.0;
    }
    for (i, span) in blocks.entries.into_iter().enumerate() {
        if Some(i) == replace {
            continue;
        }
        if retain {
            copy_block(input, out, span, cloned)?;
        } else {
            store(&mut archive, i, out)?;
        }
    }
    let footer = wire::header(&[5, 0, 0]);
    let head = wire::member(edit.name, edit.size, edit.time, edit.crc, false);
    ensure!(
        out.stream_position()? + head.len() as u64 + edit.size + footer.len() as u64 <= MAX_BOOK,
        "QuotaExceededError"
    );
    out.write_all(&head)?;
    edit.write_body(out)?;
    out.write_all(&footer)?;
    if cloned {
        let end = out.stream_position()?;
        out.set_len(end)?;
    }
    Ok(())
}
pub(super) fn save(files: &Files, args: &Value, body: &[u8]) -> Result<Value> {
    let (key, stamp) = grant(args)?;
    ensure!(body.len() <= 16 * 1024 * 1024, "QuotaExceededError");
    let edit = Page {
        name: edit_name(args)?,
        replaces: args["replaces"].as_str(),
        body: super::Payload::Bytes(body),
        length: body.len() as u64,
        size: body.len() as u64,
        deflated: false,
        time: args["time"].as_u64().context("DataError")? as u32,
        crc: crc32(body),
    };
    files.rewrite(&key, stamp, |input, len, out, cloned| {
        rewrite(input, len, out, &edit, cloned)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{archive, files::Key};
    use std::{fs, sync::Arc};

    #[test]
    fn one_table_for_verified_consecutive_reads() -> Result<()> {
        let home = tempfile::tempdir()?;
        let path = home.path().join("chapter.rar");
        let files = Files::new(&home.path().join("profile"));
        let mut book = SIGNATURE.to_vec();
        book.extend(wire::header(&[1, 0, 0]));
        for (name, data) in [
            ("1.psd", b"front"),
            ("2.psd", b"later"),
            ("2.psd", b"other"),
            ("3.psd", b"wrong"),
        ] {
            let hash = if name == "3.psd" { 0 } else { crc32(data) };
            book.extend(wire::member(name, 5, 0, hash, false));
            book.extend(data);
        }
        book.extend(wire::header(&[5, 0, 0]));
        fs::write(&path, &book)?;
        let key: Key =
            serde_json::from_value(files.grant(&[path], false, false)?[0]["key"].clone())?;
        let meta = files.stat(&key)?;
        let stamp = meta["stamp"].as_str().unwrap();
        let request = |name: &str, format: &str| {
            archive::read(
                &files,
                &json!({
                    "key":key, "stamp":stamp, "format":format, "member":name
                }),
            )
        };
        let args = json!({"key":key, "stamp":stamp, "format":"rar"});
        archive::index(&files, &args)?;
        let original = files.chapter.get(&key, stamp);
        assert_eq!(request("1.psd", "rar")?, b"front");
        assert_eq!(request("2.psd", "rar")?, b"later");
        assert!(request("1.psd", "zip").is_err());
        assert_eq!(
            request("3.psd", "rar").unwrap_err().to_string(),
            "DataError"
        );
        assert!(files.chapter.get(&key, "different").is_none());
        let other = Key {
            token: key.token.clone(),
            parts: vec!["other".into()],
        };
        assert!(files.chapter.get(&other, stamp).is_none());
        if crate::files::strong_stamp(stamp) {
            assert!(Arc::ptr_eq(
                &original.unwrap(),
                &files.chapter.get(&key, stamp).unwrap()
            ));
        } else {
            assert!(original.is_none());
        }
        Ok(())
    }
}
