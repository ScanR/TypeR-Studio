//! Pin source channels while the editable layers that refer to them live.
//! A worker never gets a filesystem path. Each id grants read-only access
//! to a single file, and is invalid outside this process.
use super::{Files, Key, metadata};
use crate::{files::pinned_copy, util::token};
use anyhow::{Context, Result, ensure};
use serde_json::Value;
use std::{
    borrow::Cow,
    collections::HashMap,
    fs::{File, Metadata},
    io::{BufReader, Cursor, Read, Seek, SeekFrom, Write},
    sync::{Arc, Mutex},
    time::SystemTime,
};

// The open descriptor already fixes the identity. Replacing the path
// can change the old inode's link count and ctime without changing its
// data. A pinned channel must remain readable after an atomic save.
fn stamp(meta: &Metadata) -> (u64, Option<SystemTime>) {
    (meta.len(), meta.modified().ok())
}

enum Contents {
    File(Mutex<File>, (u64, Option<SystemTime>)),
    Page(Vec<u8>),
}
#[derive(Clone, Copy)]
pub(super) enum View<'a> {
    File(&'a File),
    Page(&'a [u8]),
}
impl<'a> View<'a> {
    pub(super) fn data(self, start: u64, end: u64) -> Result<Cow<'a, [u8]>> {
        match self {
            Self::Page(data) => Ok(Cow::Borrowed(
                data.get(start as usize..end as usize)
                    .context("DataError")?,
            )),
            Self::File(mut file) => {
                file.seek(SeekFrom::Start(start))?;
                Ok(Cow::Owned(crate::util::read_bytes(
                    file,
                    (end - start) as usize,
                )?))
            }
        }
    }
}
struct Source {
    contents: Contents,
    merged: u64,
    _member: Option<Member>,
}
impl Source {
    fn inspect<T>(&self, read: impl FnOnce(View, u64) -> Result<T>) -> Result<T> {
        match &self.contents {
            Contents::Page(bytes) => read(View::Page(bytes), bytes.len() as u64),
            Contents::File(file, expected) => {
                let file = file.lock().unwrap();
                let meta = file.metadata()?;
                ensure!(stamp(&meta) == *expected, "NotReadableError");
                let result = read(View::File(&file), meta.len())?;
                ensure!(stamp(&file.metadata()?) == *expected, "NotReadableError");
                Ok(result)
            }
        }
    }
}
const MAX_MEMBERS: u64 = 512 * 1024 * 1024;
const MAX_RESIDENT: usize = 64 * 1024 * 1024;
#[derive(Default)]
struct Usage {
    total: u64,
    resident: usize,
}

// Pending PSD writes hold their own Arc<Source> even after the browser
// drops a snapshot id. Count those bytes until the last writer is done.
struct Member {
    usage: Arc<Mutex<Usage>>,
    size: u64,
    resident: usize,
}
impl Drop for Member {
    fn drop(&mut self) {
        let mut usage = self.usage.lock().unwrap();
        usage.total -= self.size;
        usage.resident -= self.resident;
    }
}
#[derive(Default)]
pub struct Book {
    active: Mutex<HashMap<String, Arc<Source>>>,
    usage: Arc<Mutex<Usage>>,
}
impl Book {
    pub fn clear(&self) {
        self.active.lock().unwrap().clear();
    }
    pub fn begin(&self, files: &Files, args: &Value) -> Result<Vec<u8>> {
        let key: Key = serde_json::from_value(args["key"].clone())?;
        let expected = args["stamp"].as_str().context("NotReadableError")?;
        let (source, mut index) = files.inspect(&key, Some(expected), |input, len| {
            let file = pinned_copy(input)?;
            let stamp = stamp(&file.metadata()?);
            let mut reader = BufReader::new(&file);
            reader.rewind()?;
            let (index, merged) = metadata::compact(reader, len, true)?;
            Ok((
                Source {
                    contents: Contents::File(Mutex::new(file), stamp),
                    merged,
                    _member: None,
                },
                index,
            ))
        })?;
        let id = self.insert(|| source)?;
        index.extend_from_slice(id.as_bytes());
        Ok(index)
    }
    /// A chapter can be replaced while one of its original layers is
    /// still editable. Keep only the verified member. Spill larger or
    /// numerous members to anonymous files until the last reader drops.
    pub fn member(&self, bytes: &mut Vec<u8>) -> Result<Vec<u8>> {
        let size = bytes.len() as u64;
        let (mut index, merged) = metadata::compact(Cursor::new(&*bytes), size, true)?;
        let member = self.reserve(size, bytes.capacity())?;
        let spill = if member.resident == 0 {
            let mut file = tempfile::tempfile()?;
            file.write_all(bytes)?;
            let stamp = stamp(&file.metadata()?);
            Some(Contents::File(Mutex::new(file), stamp))
        } else {
            None
        };
        // Do not move the input until we have a slot. Unsupported files
        // and full quotas must return the original, complete byte stream.
        let id = self.insert(|| Source {
            contents: spill.unwrap_or_else(|| Contents::Page(std::mem::take(bytes))),
            merged,
            _member: Some(member),
        })?;
        index.extend_from_slice(id.as_bytes());
        Ok(index)
    }
    fn reserve(&self, size: u64, capacity: usize) -> Result<Member> {
        let mut usage = self.usage.lock().unwrap();
        ensure!(size <= MAX_MEMBERS - usage.total, "NotSupportedError");
        let resident = if capacity <= MAX_RESIDENT - usage.resident {
            capacity
        } else {
            0
        };
        usage.total += size;
        usage.resident += resident;
        Ok(Member {
            usage: self.usage.clone(),
            size,
            resident,
        })
    }
    pub(super) fn inspect<T>(
        &self,
        id: &str,
        read: impl FnOnce(View, u64) -> Result<T>,
    ) -> Result<T> {
        let source = self
            .active
            .lock()
            .unwrap()
            .get(id)
            .cloned()
            .context("NotAllowedError")?;
        source.inspect(read)
    }
    pub fn merged(&self, args: &Value) -> Result<Vec<u8>> {
        let id = args["snapshot"].as_str().context("NotAllowedError")?;
        let alpha = args["alpha"].as_bool().context("DataError")?;
        let offset = self
            .active
            .lock()
            .unwrap()
            .get(id)
            .context("NotAllowedError")?
            .merged;
        self.inspect(id, |view, len| {
            let header = view.data(0, 26)?;
            let shape = typer_engine::psd::Image {
                width: u32::from_be_bytes(header[18..22].try_into()?) as usize,
                height: u32::from_be_bytes(header[14..18].try_into()?) as usize,
                bytes: header[23] as usize / 8,
                gray: header[25] == 1,
                large: header[5] == 2,
            };
            let count = u16::from_be_bytes(header[12..14].try_into()?) as usize;
            ensure!(
                shape.byte_len().is_some() && offset <= len && len - offset <= 128 * 1024 * 1024,
                "NotSupportedError"
            );
            let source = view.data(offset, len)?;
            let side = if cfg!(target_os = "macos") {
                args["side"]
                    .as_u64()
                    .filter(|n| *n <= 160)
                    .unwrap_or_default() as u32
            } else {
                0
            };
            shape
                .merged(&source, count, alpha, side)
                .context("NotSupportedError")
        })
    }
    pub fn range(&self, args: &Value) -> Result<Vec<u8>> {
        let id = args["snapshot"].as_str().context("NotAllowedError")?;
        let start = args["start"].as_u64().context("DataError")?;
        let end = args["end"].as_u64().context("DataError")?;
        self.inspect(id, |view, len| {
            ensure!(
                start <= end && end <= len && end - start <= 64 * 1024 * 1024,
                "DataError"
            );
            Ok(view.data(start, end)?.into_owned())
        })
    }
    pub fn release(&self, args: &Value) {
        if let Some(id) = args["snapshot"].as_str() {
            self.active.lock().unwrap().remove(id);
        }
    }
}
// A write may outlive the editor's last reference to the source file.
// Hold the verified snapshot itself until that write ends.
pub struct Span {
    source: Arc<Source>,
    start: u64,
    length: usize,
}
impl Span {
    pub(super) fn len(&self) -> usize {
        self.length
    }
    pub(super) fn copy_to(&self, out: &mut impl std::io::Write) -> Result<()> {
        self.source.inspect(|view, len| {
            let end = self.start + self.length as u64;
            ensure!(end <= len, "NotReadableError");
            match view {
                View::File(mut file) => {
                    file.seek(SeekFrom::Start(self.start))?;
                    let n = std::io::copy(&mut file.take(self.length as u64), out)?;
                    ensure!(n == self.length as u64, "NotReadableError");
                }
                View::Page(_) => out.write_all(&view.data(self.start, end)?)?,
            }
            Ok(())
        })
    }
}
impl Book {
    fn insert(&self, source: impl FnOnce() -> Source) -> Result<String> {
        let mut active = self.active.lock().unwrap();
        ensure!(active.len() < 128, "NotSupportedError");
        let id = token();
        active.insert(id.clone(), Arc::new(source()));
        Ok(id)
    }
    pub fn pin(&self, files: &Files, args: &Value) -> Result<String> {
        let key: Key = serde_json::from_value(args["key"].clone())?;
        let expected = args["stamp"].as_str().context("NotReadableError")?;
        let source = files.inspect(&key, Some(expected), |input, _| {
            let file = pinned_copy(input)?;
            let stamp = stamp(&file.metadata()?);
            Ok(Source {
                contents: Contents::File(Mutex::new(file), stamp),
                merged: u64::MAX,
                _member: None,
            })
        })?;
        self.insert(|| source)
    }
    pub fn spans(&self, args: &Value) -> Result<Vec<Span>> {
        let id = args["snapshot"].as_str().context("NotAllowedError")?;
        let source = self
            .active
            .lock()
            .unwrap()
            .get(id)
            .cloned()
            .context("NotAllowedError")?;
        let ranges = args["ranges"].as_array().context("DataError")?;
        ensure!(!ranges.is_empty() && ranges.len() <= 64, "DataError");
        let len = source.inspect(|_, len| Ok(len))?;
        ranges
            .iter()
            .map(|range| {
                let start = range[0].as_u64().context("DataError")?;
                let end = range[1].as_u64().context("DataError")?;
                ensure!(
                    start < end && end <= len && end - start <= i32::MAX as u64,
                    "DataError"
                );
                Ok(Span {
                    source: source.clone(),
                    start,
                    length: (end - start) as usize,
                })
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn page() -> Vec<u8> {
        let mut bytes = vec![0; 43];
        bytes[..6].copy_from_slice(b"8BPS\0\x01");
        bytes[13] = 1;
        bytes[17] = 1;
        bytes[21] = 1;
        bytes[23] = 8;
        bytes[25] = 1;
        bytes[40..].copy_from_slice(&[42, 13, 71]);
        bytes
    }
    fn pin(book: &Book, bytes: &mut Vec<u8>) -> Value {
        let index = book.member(bytes).unwrap();
        let id = std::str::from_utf8(&index[index.len() - 32..]).unwrap();
        json!({"snapshot":id,"ranges":[[40,43]],"start":40,"end":43})
    }
    #[test]
    fn member_spill_and_release_follow_the_last_reader() {
        let book = Book::default();
        let mut first = page();
        let cap = first.capacity();
        let key = pin(&book, &mut first);
        assert!(first.is_empty());
        let refs = book.spans(&key).unwrap();
        book.release(&key);
        assert!(book.range(&key).is_err());
        assert_eq!(book.usage.lock().unwrap().resident, cap);
        let rest = book
            .reserve((MAX_RESIDENT - cap) as u64, MAX_RESIDENT - cap)
            .unwrap();
        let mut second = page();
        let key = pin(&book, &mut second);
        assert_eq!(second, page()); // a disk-backed member
        assert_eq!(book.range(&key).unwrap(), [42, 13, 71]);
        let pinned = book.spans(&key).unwrap();
        book.clear();
        drop(rest);
        for span in [&refs[0], &pinned[0]] {
            let mut out = Vec::new();
            span.copy_to(&mut out).unwrap();
            assert_eq!(out, [42, 13, 71]);
        }
        assert_eq!(book.usage.lock().unwrap().total, 86);
        drop(refs);
        assert_eq!(book.usage.lock().unwrap().resident, 0);
        assert_eq!(book.usage.lock().unwrap().total, 43);
        drop(pinned);
        assert_eq!(book.usage.lock().unwrap().total, 0);
    }
    #[test]
    fn full_book_or_budget_keeps_the_input_for_the_fallback() {
        let book = Book::default();
        let mut bytes = page();
        let full = book.reserve(MAX_MEMBERS, MAX_RESIDENT).unwrap();
        assert!(book.member(&mut bytes).is_err());
        assert_eq!(bytes, page());
        drop(full);
        for _ in 0..128 {
            pin(&book, &mut page());
        }
        let before = book.usage.lock().unwrap().resident;
        assert!(book.member(&mut bytes).is_err());
        assert_eq!(book.usage.lock().unwrap().resident, before);
        assert_eq!(bytes, page());
        book.clear();
        assert_eq!(book.usage.lock().unwrap().total, 0);
    }
}
