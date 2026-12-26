//! Pin source channels while the editable layers that refer to them live.
//! A worker never gets a filesystem path. Each id grants read-only access
//! to a single file, and is invalid outside this process.
use super::{Files, Key, metadata};
use crate::{
    files::{pinned_copy, stamp},
    util::token,
};
use anyhow::{Context, Result, ensure};
use serde_json::Value;
use std::{
    collections::HashMap,
    fs::File,
    io::{BufReader, Read, Seek, SeekFrom},
    sync::{Arc, Mutex},
};

struct Source {
    file: Mutex<File>,
    stamp: String,
    merged: u64,
}
#[derive(Default)]
pub struct Book(Mutex<HashMap<String, Arc<Source>>>);
impl Book {
    pub fn clear(&self) {
        self.0.lock().unwrap().clear();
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
                    file: Mutex::new(file),
                    stamp,
                    merged,
                },
                index,
            ))
        })?;
        let mut active = self.0.lock().unwrap();
        ensure!(active.len() < 128, "NotSupportedError");
        let id = token();
        index.extend_from_slice(id.as_bytes());
        active.insert(id, Arc::new(source));
        Ok(index)
    }
    pub(super) fn inspect<T>(
        &self,
        id: &str,
        read: impl FnOnce(&File, u64) -> Result<T>,
    ) -> Result<T> {
        let source = self
            .0
            .lock()
            .unwrap()
            .get(id)
            .cloned()
            .context("NotAllowedError")?;
        let file = source.file.lock().unwrap();
        let meta = file.metadata()?;
        ensure!(stamp(&meta) == source.stamp, "NotReadableError");
        let result = read(&file, meta.len())?;
        ensure!(stamp(&file.metadata()?) == source.stamp, "NotReadableError");
        Ok(result)
    }
    pub fn merged(&self, args: &Value) -> Result<Vec<u8>> {
        let id = args["snapshot"].as_str().context("NotAllowedError")?;
        let alpha = args["alpha"].as_bool().context("DataError")?;
        let offset = self
            .0
            .lock()
            .unwrap()
            .get(id)
            .context("NotAllowedError")?
            .merged;
        self.inspect(id, |mut file, len| {
            let mut header = [0; 26];
            file.rewind()?;
            file.read_exact(&mut header)?;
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
            file.seek(SeekFrom::Start(offset))?;
            let mut source = vec![0; (len - offset) as usize];
            file.read_exact(&mut source)?;
            shape
                .merged(&source, count, alpha)
                .context("NotSupportedError")
        })
    }
    pub fn range(&self, args: &Value) -> Result<Vec<u8>> {
        let id = args["snapshot"].as_str().context("NotAllowedError")?;
        let start = args["start"].as_u64().context("DataError")?;
        let end = args["end"].as_u64().context("DataError")?;
        self.inspect(id, |mut file, len| {
            ensure!(
                start <= end && end <= len && end - start <= 64 * 1024 * 1024,
                "DataError"
            );
            let mut bytes = vec![0; (end - start) as usize];
            file.seek(SeekFrom::Start(start))?;
            file.read_exact(&mut bytes)?;
            Ok(bytes)
        })
    }
    pub fn release(&self, args: &Value) {
        if let Some(id) = args["snapshot"].as_str() {
            self.0.lock().unwrap().remove(id);
        }
    }
}
