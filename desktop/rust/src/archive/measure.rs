//! Flow lays out every closed page at once. Read the directory once per
//! request and only enough of each image to estimate its bounding box.
//! No member bytes leave the host. A size hint is not a verified image:
//! painting, editing and joining still need a full checksum-checked read.
use super::{Directory, Files, Record, grant, rar};
use anyhow::Result;
use serde_json::{Value, json};
use std::io::{BufReader, Cursor, Read, Seek, SeekFrom};

const SHORT: usize = 30;
const LONG: usize = 4096;

pub(super) fn length(name: &str, size: u64) -> Option<usize> {
    if size < SHORT as u64 {
        return None;
    }
    let ext = name.rsplit_once('.')?.1;
    let count = match ext.to_ascii_lowercase().as_str() {
        "psd" | "psb" | "png" | "webp" => SHORT,
        "jpg" | "jpeg" | "tif" | "tiff" => LONG,
        _ => return None,
    };
    Some(size.min(count as u64) as usize)
}

pub(super) fn estimate(mut reader: impl Read, n: usize) -> Option<[usize; 2]> {
    let mut bytes = [0; LONG];
    reader.read_exact(&mut bytes[..n]).ok()?;
    crate::flow::dimensions(&mut Cursor::new(&bytes[..n])).ok()
}

fn entry(file: &std::fs::File, record: &Record) -> Option<[usize; 2]> {
    let n = length(&record.name, record.size)?;
    // payload validates both names, compression, local fields and bounds,
    // then we seek over any extra fields in the local record.
    let at = record.payload(file).ok()?;
    let mut input = file;
    input.seek(SeekFrom::Start(at)).ok()?;
    match record.method {
        0 if record.size == record.packed => estimate(input, n),
        8 => {
            // Bound compressed input too, even a stream full of empty
            // deflate blocks must never turn a hint into a full read.
            let limited = input.take(record.packed.min(2 * LONG as u64));
            let buffer = BufReader::with_capacity(512, limited);
            estimate(flate2::bufread::DeflateDecoder::new(buffer), n)
        }
        _ => None,
    }
}

pub fn layout(files: &Files, args: &Value) -> Result<Value> {
    let (key, stamp) = grant(args)?;
    files.inspect(&key, Some(stamp), |file, len| {
        let mut rows = Vec::new();
        let cached = files.chapter.get(&key, stamp);
        if args["format"] == "rar" {
            rar::measure(file, len, &mut rows, cached.as_deref())?;
        } else {
            let directory;
            let entries = if let Some(super::Catalog::Zip(pages)) = cached.as_deref() {
                pages
            } else {
                directory = Directory::parse(file, len, false)?;
                &directory.entries
            };
            for record in entries {
                if let Some(size) = entry(file, record) {
                    rows.push(json!([record.name, size]));
                }
            }
        }
        Ok(Value::Array(rows))
    })
}
