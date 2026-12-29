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
pub(super) fn index(files: &Files, args: &Value) -> Result<Value> {
    let (key, stamp) = grant(args)?;
    files.inspect(&key, Some(stamp), |input, len| {
        let (archive, _) = open(input, len)?;
        Ok(Value::Array(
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
        ))
    })
}
pub(super) fn measure(mut file: &File, len: u64, rows: &mut Vec<Value>) -> Result<()> {
    let (archive, blocks) = open(file, len)?;
    for (entry, range) in archive.entries().iter().zip(&blocks.entries) {
        // Compressed and solid RARs require the complete decoder, sometimes
        // including earlier members. Leave their sizes to the real preview.
        if !entry.is_file()
            || !matches!(entry.method, rar_reader::Method::Store)
            || entry.packed_size != entry.size
            || !matches!(entry.checksum, Some(Checksum::Crc32(_)))
        {
            continue;
        }
        let Some(n) = super::measure::length(&entry.name, entry.size) else {
            continue;
        };
        let at = range.end.checked_sub(entry.size).context("DataError")?;
        ensure!(at >= range.start, "DataError");
        file.seek(SeekFrom::Start(at))?;
        if let Some(size) = super::measure::estimate(&mut file, n) {
            rows.push(json!([entry.name, size]));
        }
    }
    Ok(())
}
pub(super) fn read(files: &Files, args: &Value) -> Result<Vec<u8>> {
    let (key, stamp) = grant(args)?;
    let name = args["member"].as_str().context("DataError")?;
    files.inspect(&key, Some(stamp), |input, len| {
        let (mut archive, blocks) = open(input, len)?;
        let idx = archive
            .entries()
            .iter()
            .position(|e| e.name == name)
            .context("NotFoundError")?;
        let entry = &archive.entries()[idx];
        if entry.is_dir() {
            return Ok(Vec::new());
        }
        // A page stored as it is ends its own block. Read it at once.
        if matches!(entry.method, rar_reader::Method::Store)
            && entry.packed_size == entry.size
            && let Some(Checksum::Crc32(expected)) = entry.checksum
        {
            let end = blocks.entries[idx].end;
            let start = end.checked_sub(entry.size).context("DataError")?;
            ensure!(start >= blocks.entries[idx].start, "DataError");
            let mut file = input;
            file.seek(SeekFrom::Start(start))?;
            let bytes = crate::util::read_bytes(file, entry.size as usize)?;
            ensure!(crc32(&bytes) == expected, "DataError");
            return Ok(bytes);
        }
        let mut bytes = Vec::with_capacity(archive.entries()[idx].size as usize);
        archive
            .extract(idx, &mut bytes)
            .map_err(|_| anyhow::anyhow!("DataError"))?;
        Ok(bytes)
    })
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
