//! ZIP packages made from uncompressed entries (IDML, style kits)
//! and selected reads. No archive member name is used as a host path.
mod seven;
mod word;
use super::{Directory, Files, MAX_COUNT, Page, Payload, grant, safe_name, short, word};
use crate::protocol::Output;
use anyhow::{Context, Result, bail, ensure};
use libdeflater::{CompressionLvl, Compressor, crc32};
use rayon::prelude::*;
use serde_json::{Value, json};
use std::io::{Cursor, Read, Seek};

const MAX_PACKET: usize = 64 * 1024 * 1024;
const MAX_PLAIN: usize = 192 * 1024 * 1024;

pub fn request(files: &Files, args: &Value, body: &[u8]) -> Result<Output> {
    let format = args["format"].as_str().context("DataError")?;
    let marks = args["marks"] == true;
    if matches!(format, "write" | "write-idml" | "edit-idml") {
        return Ok(Output::Bytes(pack(body, format)?));
    }
    if args.get("key").is_some() {
        let (key, stamp) = grant(args)?;
        files.inspect(&key, Some(stamp), |file, len| {
            unpack(file, len, format, marks)
        })
    } else {
        ensure!(body.len() <= MAX_PACKET, "QuotaExceededError");
        unpack(Cursor::new(body), body.len() as u64, format, marks)
    }
}

fn material(name: &str) -> bool {
    name.rsplit_once('.').is_some_and(|(_, ext)| {
        [
            "sut", "clip", "zip", "7z", "png", "jpg", "jpeg", "webp", "tif", "tiff", "psd", "psb",
        ]
        .iter()
        .any(|x| x.eq_ignore_ascii_case(ext))
    }) && !name
        .split('/')
        .any(|prefix| prefix.starts_with('.') || prefix.starts_with("__MACOSX"))
}
fn kit(name: &str) -> bool {
    let base = name.rsplit(['/', '\\']).next().unwrap_or("");
    !name.starts_with("__MACOSX/")
        && !base.starts_with("._")
        && base.rsplit_once('.').is_some_and(|(_, ext)| {
            ["json", "ttf", "otf", "ttc", "otc", "woff", "woff2"]
                .iter()
                .any(|suffix| suffix.eq_ignore_ascii_case(ext))
        })
}
fn unpack(mut file: impl Read + Seek, len: u64, format: &str, marks: bool) -> Result<Output> {
    if format == "materials" {
        let mut magic = [0; 6];
        file.read_exact(&mut magic)?;
        if magic == seven::MAGIC {
            return Ok(Output::Bytes(seven::read(file, len)?));
        }
        ensure!(magic.starts_with(b"PK"), "NotSupportedError");
    }
    let book = Directory::parse(&mut file, len, false)?;
    match format {
        "word" => {
            let entry = book
                .entries
                .iter()
                .find(|r| r.name == "word/document.xml")
                .context("DataError")?;
            ensure!(entry.size <= 16 * 1024 * 1024, "QuotaExceededError");
            let xml = entry.read(&mut file)?;
            let script = word::read(&xml, marks)?;
            return Ok(Output::Json(json!({"text":script})));
        }
        "idml" => ensure!(
            book.entries.iter().any(|r| r.name == "designmap.xml"),
            "DataError"
        ),
        "kit" | "materials" => {}
        _ => bail!("DataError"),
    }
    let entries: Vec<_> = book
        .entries
        .iter()
        .filter(|r| match format {
            "kit" => kit(&r.name),
            "materials" => material(&r.name),
            _ => true,
        })
        .collect();
    let size = 8 + entries
        .iter()
        .map(|r| r.size as usize + 8 + r.name.len())
        .sum::<usize>();
    ensure!(size <= MAX_PLAIN, "QuotaExceededError");
    let mut packet = Vec::with_capacity(size);
    packet.extend_from_slice(&(entries.len() as u16).to_le_bytes());
    packet.extend_from_slice(&[0; 6]);
    for entry in entries {
        packet.extend_from_slice(&(entry.name.len() as u16).to_le_bytes());
        packet.extend_from_slice(&0u16.to_le_bytes());
        packet.extend_from_slice(&(entry.size as u32).to_le_bytes());
        packet.extend_from_slice(entry.name.as_bytes());
        entry.append(&mut file, &mut packet)?;
    }
    if format == "idml" && marks {
        // Optional page model. The members are authoritative on export
        // and also support the legacy reader for unusual XML dialects.
        let _ = crate::indesign::append(&mut packet);
    }
    Ok(Output::Bytes(packet))
}

struct Part<'a> {
    name: &'a str,
    raw: &'a [u8],
    store: bool,
}
impl<'a> Part<'a> {
    fn parse(data: &mut &'a [u8]) -> Result<Self> {
        ensure!(data.len() >= 8, "DataError");
        let name_size = usize::from(short(data, 0));
        let store = short(data, 2) != 0;
        let size = word(data, 4) as usize;
        let (name, rest) = data[8..].split_at_checked(name_size).context("DataError")?;
        let name = std::str::from_utf8(name)?;
        ensure!(safe_name(name), "DataError");
        let (raw, tail) = rest.split_at_checked(size).context("DataError")?;
        *data = tail;
        Ok(Self { name, raw, store })
    }
}
fn pack(packet: &[u8], format: &str) -> Result<Vec<u8>> {
    ensure!((8..=MAX_PACKET).contains(&packet.len()), "DataError");
    let count = usize::from(short(packet, 0));
    let comment_len = usize::from(short(packet, 2));
    let time = word(packet, 4);
    ensure!(count <= MAX_COUNT, "QuotaExceededError");
    let (comment, mut remaining) = packet[8..]
        .split_at_checked(comment_len)
        .context("DataError")?;
    let parts: Vec<_> = (0..count)
        .map(|_| Part::parse(&mut remaining))
        .collect::<Result<_>>()?;
    ensure!(remaining.is_empty(), "DataError");
    let generated;
    let mut revision = None;
    let parts = if format == "edit-idml" {
        let update = crate::indesign::update(parts.iter().map(|p| (p.name, p.raw)))?;
        let source = revision.insert(update);
        source
            .entries(parts.iter().map(|p| (p.name, p.raw)))?
            .into_iter()
            .map(|(name, raw)| Part {
                name,
                raw,
                store: name == "mimetype",
            })
            .collect()
    } else if format == "write-idml" {
        generated = crate::indesign::write(parts.iter().map(|p| (p.name, p.raw)))?;
        generated
            .iter()
            .map(|(name, data)| Part {
                name,
                raw: data,
                store: name == "mimetype",
            })
            .collect()
    } else {
        parts
    };
    let count = parts.len();
    ensure!(
        count <= MAX_COUNT && parts.iter().map(|p| p.raw.len()).sum::<usize>() <= MAX_PLAIN,
        "QuotaExceededError"
    );
    let pieces: Vec<_> = parts
        .par_iter()
        .with_min_len(8)
        .map_init(
            || Compressor::new(CompressionLvl::new(6).expect("valid ZIP level")),
            |encoder, part| {
                let raw = part.raw;
                let packed = if part.store || raw.len() < 6 {
                    None
                } else {
                    let mut dst = vec![0; raw.len() - 1];
                    encoder.deflate_compress(raw, &mut dst).ok().map(|len| {
                        dst.truncate(len);
                        dst
                    })
                };
                (crc32(raw), packed)
            },
        )
        .collect();
    let size: usize = pieces
        .iter()
        .zip(&parts)
        .map(|((_, v), p)| v.as_ref().map_or(p.raw.len(), Vec::len) + 76 + 2 * p.name.len())
        .sum();
    let mut bytes = Vec::with_capacity(size + 22 + comment.len());
    let mut directory = Vec::new();
    for (part, (crc, packed)) in parts.iter().zip(&pieces) {
        let data = packed.as_deref().unwrap_or(part.raw);
        let entry = Page {
            name: part.name,
            replaces: None,
            body: Payload::Bytes(data),
            length: data.len() as u64,
            size: part.raw.len() as u64,
            deflated: packed.is_some(),
            crc: *crc,
            time,
        };
        let header = entry.header(bytes.len() as u32, &mut directory);
        bytes.extend_from_slice(&header);
        bytes.extend_from_slice(data);
    }
    let offset = bytes.len() as u32;
    bytes.extend_from_slice(&directory);
    bytes.extend_from_slice(&super::END.to_le_bytes());
    bytes.extend_from_slice(&0u32.to_le_bytes());
    bytes.extend_from_slice(&(count as u16).to_le_bytes());
    bytes.extend_from_slice(&(count as u16).to_le_bytes());
    bytes.extend_from_slice(&(directory.len() as u32).to_le_bytes());
    bytes.extend_from_slice(&offset.to_le_bytes());
    bytes.extend_from_slice(&(comment_len as u16).to_le_bytes());
    bytes.extend_from_slice(comment);
    if let Some(update) = revision {
        update.response(&bytes)
    } else {
        Ok(bytes)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn subsets_have_their_original_order() {
        let mut data = vec![3, 0, 2, 0, 2, 1, 1, 1, 4, 5];
        for (key, value) in [
            ("mimetype", "type"),
            ("designmap.xml", "<doc/>"),
            ("fonts/école.ttf", "abcdefghi"),
        ] {
            data.extend_from_slice(&(key.len() as u32).to_le_bytes());
            data.extend_from_slice(&(value.len() as u32).to_le_bytes());
            data.extend_from_slice(key.as_bytes());
            data.extend_from_slice(value.as_bytes());
        }
        let bytes = pack(&data, "write").unwrap();
        assert_eq!(&bytes[bytes.len() - 2..], &[4, 5]);
        for (format, n) in [("kit", 1), ("idml", 3)] {
            let Output::Bytes(bundle) =
                unpack(Cursor::new(&bytes), bytes.len() as u64, format, true).unwrap()
            else {
                panic!()
            };
            assert_eq!(short(&bundle, 0), n);
            if n == 3 {
                assert_eq!(&bundle[8..], &data[10..]);
            }
        }
        for i in 0..data.len() {
            assert!(pack(&data[..i], "write").is_err());
        }
        data.push(0);
        assert!(pack(&data, "write").is_err());
    }
}
