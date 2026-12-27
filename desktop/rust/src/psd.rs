//! Decode the layer and its masks directly from an already granted, stamped
//! file. The worker keeps its original snapshot for unsupported or stale data.
mod check;
pub mod metadata;
pub mod snapshot;
pub mod text;
pub mod write;
use crate::files::{Files, Key};
use anyhow::{Context, Result, ensure};
use serde::Deserialize;
use std::io::{Read, Seek, SeekFrom};
use typer_engine::psd::{Channel, Image};

#[derive(Deserialize)]
struct Request {
    key: Option<Key>,
    stamp: Option<String>,
    snapshot: Option<String>,
    large: bool,
    depth: usize,
    regions: Vec<Region>,
}
#[derive(Deserialize)]
struct Region {
    width: usize,
    height: usize,
    gray: bool,
    channels: Vec<(usize, u8, u64, u64)>,
}
pub fn decode(
    files: &Files,
    snapshots: &snapshot::Book,
    args: &serde_json::Value,
) -> Result<Vec<u8>> {
    const LIMIT: usize = 128 * 1024 * 1024;
    let req: Request = serde_json::from_value(args.clone())?;
    ensure!(
        matches!(req.depth, 8 | 16 | 32) && (1..=3).contains(&req.regions.len()),
        "DataError"
    );
    let read = |mut file: &std::fs::File, len: u64| {
        let mut size = 0;
        let mut total = 0;
        let mut regions = Vec::new();
        for r in &req.regions {
            let shape = Image {
                width: r.width,
                height: r.height,
                bytes: req.depth / 8,
                gray: r.gray,
                large: req.large,
            };
            let count = shape.byte_len().context("DataError")?;
            size += count;
            ensure!(
                size <= LIMIT && (1..=4).contains(&r.channels.len()),
                "DataError"
            );
            for &(id, compression, from, to) in &r.channels {
                ensure!(
                    id < 4
                        && compression < 4
                        && from < to
                        && to <= len
                        && to - from <= LIMIT as u64,
                    "DataError"
                );
                total += (to - from) as usize;
                ensure!(total <= LIMIT, "DataError");
            }
            regions.push((shape, count, &r.channels));
        }
        let mut pixels = vec![0; size];
        let mut offset = 0;
        for (shape, count, parts) in regions {
            let mut buffers = Vec::new();
            for &(_, _, from, to) in parts {
                let mut data = vec![0; (to - from) as usize];
                file.seek(SeekFrom::Start(from))?;
                file.read_exact(&mut data)?;
                buffers.push(data);
            }
            let channels: Vec<_> = parts
                .iter()
                .zip(&buffers)
                .map(|(&(plane, compression, _, _), data)| Channel {
                    plane,
                    compression,
                    data,
                })
                .collect();
            shape
                .decode(&channels, &mut pixels[offset..offset + count])
                .context("DataError")?;
            offset += count;
        }
        Ok(pixels)
    };
    if let Some(id) = req.snapshot.as_deref() {
        snapshots.inspect(id, read)
    } else {
        files.inspect(
            req.key.as_ref().context("NotAllowedError")?,
            Some(req.stamp.as_deref().context("NotReadableError")?),
            read,
        )
    }
}
