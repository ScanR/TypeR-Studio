//! Classic TIFF directories. Ignore thumbnails, masks, embedded PSDs and
//! private fields without touching their data, even in a multi-GB file.
use anyhow::{Context, Result, bail, ensure};
use std::collections::{BTreeMap, HashSet};
use std::io::{Read, Seek, SeekFrom};

#[derive(Clone, Copy)]
pub(super) struct Order(pub bool);
impl Order {
    pub fn short(self, b: &[u8]) -> u16 {
        if self.0 {
            u16::from_le_bytes([b[0], b[1]])
        } else {
            u16::from_be_bytes([b[0], b[1]])
        }
    }
    fn long(self, b: &[u8]) -> u32 {
        let data = [b[0], b[1], b[2], b[3]];
        if self.0 {
            u32::from_le_bytes(data)
        } else {
            u32::from_be_bytes(data)
        }
    }
}

pub(super) struct Directory {
    pub endian: Order,
    entries: BTreeMap<u16, Vec<f64>>,
    pub w: usize,
    pub h: usize,
    pub width: usize,
    pub height: usize,
    pub orientation: usize,
    pub resolution: f64,
}
impl Directory {
    pub fn values(&self, tag: u16) -> &[f64] {
        self.entries.get(&tag).map_or(&[], Vec::as_slice)
    }
    pub fn number(&self, tag: u16, default: usize) -> usize {
        self.values(tag).first().map_or(default, |&v| v as usize)
    }
}
pub(super) fn load(
    r: &mut (impl Read + Seek),
    len: u64,
    offset: u64,
    size: usize,
) -> Result<Vec<u8>> {
    ensure!(offset + size as u64 <= len, "DataError");
    r.seek(SeekFrom::Start(offset))?;
    let mut buffer = vec![0; size];
    r.read_exact(&mut buffer)?;
    Ok(buffer)
}

fn field(
    r: &mut (impl Read + Seek),
    len: u64,
    order: Order,
    row: &[u8],
    tag: u16,
) -> Result<Vec<f64>> {
    let ty = order.short(&row[2..]);
    let count = order.long(&row[4..]) as usize;
    let limit = if matches!(tag, 273 | 279 | 320 | 324 | 325) {
        1 << 20
    } else {
        16
    };
    ensure!((1..=limit).contains(&count), "DataError");
    let step = match ty {
        1 | 7 => 1,
        3 => 2,
        4 => 4,
        5 if matches!(tag, 282 | 283) => 8,
        _ => bail!("NotSupportedError"),
    };
    let size = count * step;
    let external;
    let data = if size <= 4 {
        &row[8..8 + size]
    } else {
        external = load(r, len, u64::from(order.long(&row[8..])), size)?;
        &external
    };
    Ok(data
        .chunks_exact(step)
        .map(|p| match step {
            1 => f64::from(p[0]),
            2 => f64::from(order.short(p)),
            4 => f64::from(order.long(p)),
            _ => f64::from(order.long(p)) / f64::from(order.long(&p[4..])),
        })
        .collect())
}
pub(super) fn read(
    r: &mut (impl Read + Seek),
    len: u64,
    dimensions_only: bool,
) -> Result<Directory> {
    let head = load(r, len, 0, 8)?;
    let order = match &head[..4] {
        b"II*\x00" => Order(true),
        b"MM\x00*" => Order(false),
        _ => bail!("DataError"),
    };
    let mut cursor = u64::from(order.long(&head[4..]));
    let mut seen = HashSet::new();
    for _ in 0..256 {
        ensure!(cursor != 0 && seen.insert(cursor), "DataError");
        let count = usize::from(order.short(&load(r, len, cursor, 2)?));
        let table = load(r, len, cursor + 2, count * 12 + 4)?;
        cursor = u64::from(order.long(&table[count * 12..]));
        let mut offsets = BTreeMap::new();
        for row in table[..count * 12].as_chunks::<12>().0 {
            let tag = order.short(row);
            if matches!(
                tag,
                254 | 255
                    | 256
                    | 257
                    | 258
                    | 259
                    | 262
                    | 266
                    | 273
                    | 274
                    | 277
                    | 278
                    | 279
                    | 282
                    | 283
                    | 284
                    | 296
                    | 317
                    | 320
                    | 322
                    | 323
                    | 324
                    | 325
                    | 332
                    | 338
                    | 339
            ) {
                offsets.insert(tag, row);
            }
        }
        let mut entry = Directory {
            endian: order,
            entries: BTreeMap::new(),
            w: 0,
            h: 0,
            width: 0,
            height: 0,
            orientation: 1,
            resolution: 0.,
        };
        for tag in [254, 255, 262] {
            if let Some(row) = offsets.remove(&tag) {
                entry.entries.insert(tag, field(r, len, order, row, tag)?);
            }
        }
        if entry.number(254, 0) & 5 != 0 || entry.number(255, 0) == 2 || entry.number(262, 0) == 4 {
            continue;
        }
        for (tag, row) in offsets {
            if !dimensions_only || matches!(tag, 256 | 257 | 274) {
                entry.entries.insert(tag, field(r, len, order, row, tag)?);
            }
        }
        let (w, h, orientation) = (
            entry.number(256, 0),
            entry.number(257, 0),
            entry.number(274, 1),
        );
        ensure!(
            w != 0 && h != 0 && (1..=8).contains(&orientation),
            "DataError"
        );
        entry.w = w;
        entry.h = h;
        entry.orientation = orientation;
        (entry.width, entry.height) = if orientation >= 5 { (h, w) } else { (w, h) };
        let unit = entry.number(296, 2);
        if unit != 1 && !dimensions_only {
            let dpi = [if orientation >= 5 { 283 } else { 282 }, 282, 283]
                .into_iter()
                .filter_map(|t| entry.values(t).first())
                .copied()
                .find(|v| v.is_finite() && *v > 0.)
                .unwrap_or(0.);
            entry.resolution = dpi * if unit == 3 { 2.54 } else { 1. };
        }
        return Ok(entry);
    }
    None.context("DataError")
}
