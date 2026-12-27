//! Actions and Styles shared by the recorder, kit importer and layer effects.
mod read;
pub(crate) use read::embedded;
mod swatches;
#[cfg(test)]
mod tests;
mod write;
use crate::{files::Files, protocol::Output};
use anyhow::{Context, Result, bail, ensure};
use serde_json::Value;
use std::io::{Read, Seek, SeekFrom};

const SIGNATURE: &[u8; 8] = b"\0\x028BSL\0\x03";
const DEPTH: usize = 64;
const BUDGET: usize = 64 * 1024 * 1024;
#[derive(Clone, Copy, PartialEq)]
enum Format {
    Actions,
    Palette,
    Descriptor,
    Styles,
    Swatches,
    Exchange,
}
fn dump(bytes: &[u8]) -> String {
    const DIGITS: &[u8] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for &b in bytes {
        out.push(char::from(DIGITS[(b >> 4) as usize]));
        out.push(char::from(DIGITS[(b & 15) as usize]));
    }
    out
}
fn from_file(mut f: impl Read + Seek, size: u64, format: Format) -> Result<Value> {
    let mut bytes = Vec::new();
    if format == Format::Styles {
        // A style library may have a multi-gigabyte pattern block.
        // None of those pixels are requested when importing effect settings.
        let mut header = [0; 12];
        f.read_exact(&mut header)?;
        ensure!(&header[..8] == SIGNATURE, "Styles signature");
        let skip = u32::from_be_bytes(header[8..].try_into().unwrap()) as u64;
        ensure!(
            skip + 16 <= size && size - skip <= BUDGET as u64,
            "Styles length"
        );
        f.seek(SeekFrom::Start(skip + 12))?;
        bytes.resize((size - skip) as usize, 0);
        bytes[..8].copy_from_slice(SIGNATURE);
        f.read_exact(&mut bytes[12..])?;
    } else {
        ensure!(size <= BUDGET as u64, "Actions length");
        bytes.resize(size as usize, 0);
        f.read_exact(&mut bytes)?;
    }
    read::decode(&bytes, format)
}

pub fn request(files: &Files, action: &str, args: &Value, body: &[u8]) -> Result<Output> {
    let format = match args["format"].as_str() {
        Some("aco") => Format::Swatches,
        Some("ase") => Format::Exchange,
        Some("atn") => Format::Actions,
        Some("psp") => Format::Palette,
        Some("descriptor") => Format::Descriptor,
        Some("asl") => Format::Styles,
        _ => bail!("Unknown preset type"),
    };
    ensure!(body.len() <= BUDGET, "Preset size");
    match action {
        "read" => {
            let value = if args.get("key").is_some() {
                let key = serde_json::from_value(args["key"].clone())?;
                let expected = args["stamp"].as_str().context("NotReadableError")?;
                files.inspect(&key, Some(expected), |f, size| from_file(f, size, format))?
            } else {
                read::decode(body, format)?
            };
            Ok(Output::Json(value))
        }
        "write" => {
            let data = serde_json::from_slice(body)?;
            Ok(Output::Bytes(write::encode(&data, format)?))
        }
        _ => bail!("Unknown preset operation"),
    }
}
