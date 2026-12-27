//! Emit a static TrueType face. Glyph indices remain stable, including
//! unmapped glyphs referenced by a shaping rule. Edited aliases are the
//! only glyphs appended. No hint program survives a change of outlines.
use super::{super::LIMIT, Face, Glyph, Tag, cmap, glyf, names};
use anyhow::{Context, Result, ensure};
use std::collections::BTreeMap;
use std::time::{SystemTime, UNIX_EPOCH};

pub(super) fn bounds(g: &Glyph) -> Option<[i16; 4]> {
    let mut it = g.contours.iter().flatten();
    let first = it.next()?;
    let mut out = [first.x, first.y, first.x, first.y];
    for p in it {
        out[0] = out[0].min(p.x);
        out[1] = out[1].min(p.y);
        out[2] = out[2].max(p.x);
        out[3] = out[3].max(p.y);
    }
    Some(out)
}
fn u16_to(data: &mut [u8], i: usize, v: u16) {
    data[i..i + 2].copy_from_slice(&v.to_be_bytes());
}
fn i16_to(data: &mut [u8], i: usize, v: i16) {
    u16_to(data, i, v as u16);
}
fn checksum(data: &[u8]) -> u32 {
    data.as_chunks::<4>()
        .0
        .iter()
        .fold(0u32, |a, x| a.wrapping_add(u32::from_be_bytes(*x)))
}
pub(super) fn pack(tables: BTreeMap<Tag, Vec<u8>>) -> Result<Vec<u8>> {
    let n = tables.len() as u16;
    let pow = n.ilog2() as u16;
    let mut file = vec![0; 12 + n as usize * 16];
    u16_to(&mut file, 0, 1);
    u16_to(&mut file, 4, n);
    u16_to(&mut file, 6, 16 << pow);
    u16_to(&mut file, 8, pow);
    u16_to(&mut file, 10, n * 16 - (16 << pow));
    let mut head = None;
    for (i, (tag, body)) in tables.into_iter().enumerate() {
        let offset = file.len();
        let limit = offset + body.len();
        ensure!(limit <= LIMIT, "Font too large");
        file.extend_from_slice(&body);
        file.resize(limit.next_multiple_of(4), 0);
        if &tag == b"head" {
            head = Some(offset);
            file[offset + 8..offset + 12].fill(0);
        }
        let at = 12 + i * 16;
        let sum = checksum(&file[offset..]);
        file[at..at + 4].copy_from_slice(&tag);
        file[at + 4..at + 8].copy_from_slice(&sum.to_be_bytes());
        file[at + 8..at + 12].copy_from_slice(&(offset as u32).to_be_bytes());
        file[at + 12..at + 16].copy_from_slice(&(body.len() as u32).to_be_bytes());
    }
    let at = head.context("Header")? + 8;
    let correction = 0xb1b0afbau32.wrapping_sub(checksum(&file));
    file[at..at + 4].copy_from_slice(&correction.to_be_bytes());
    Ok(file)
}

pub(super) fn save(face: &Face) -> Result<Vec<u8>> {
    let mut tables = BTreeMap::new();
    let mut head = face.tables.table(b"head")?.to_owned();
    let mut hhea = face.tables.table(b"hhea")?.to_owned();
    let mut os = face.tables.table(b"OS/2")?.to_owned();
    ensure!(
        head.len() >= 54 && hhea.len() >= 36 && os.len() >= 78,
        "Missing metrics"
    );
    let mut maxp = vec![0; 32];
    let mut body = Vec::new();
    let mut offsets = Vec::with_capacity(face.glyphs.len() + 1);
    let mut metrics = Vec::with_capacity(face.glyphs.len() * 4);
    let mut extent = [i16::MAX, i16::MAX, i16::MIN, i16::MIN];
    let mut lsb_min = i16::MAX;
    let mut rsb_min = i32::MAX;
    let mut max_extent = i32::MIN;
    let mut advance = 0u16;
    let mut widths = 0u64;
    let mut width_count = 0u64;
    let mut max_points = 0usize;
    let mut max_contours = 0usize;
    let mut equal = true;
    for g in &face.glyphs {
        offsets.push(body.len());
        let rect = bounds(g);
        let b = rect.unwrap_or_default();
        let lsb = g.lsb.unwrap_or(b[0]);
        metrics.extend_from_slice(&g.width.to_be_bytes());
        metrics.extend_from_slice(&lsb.to_be_bytes());
        equal &= lsb == b[0];
        advance = advance.max(g.width);
        if g.width != 0 {
            widths += u64::from(g.width);
            width_count += 1;
        }
        if rect.is_some() {
            extent[0] = extent[0].min(b[0]);
            extent[1] = extent[1].min(b[1]);
            extent[2] = extent[2].max(b[2]);
            extent[3] = extent[3].max(b[3]);
            let ink = i32::from(lsb) + i32::from(b[2]) - i32::from(b[0]);
            lsb_min = lsb_min.min(lsb);
            rsb_min = rsb_min.min(i32::from(g.width) - ink);
            max_extent = max_extent.max(ink);
        }
        max_points = max_points.max(g.contours.iter().map(|r| r.len()).sum());
        max_contours = max_contours.max(g.contours.len());
        glyf::encode(&mut body, g, b)?;
        body.resize(body.len().next_multiple_of(2), 0);
        ensure!(body.len() <= LIMIT, "Too many outlines");
    }
    offsets.push(body.len());
    ensure!(extent[0] <= extent[2], "No outlines");
    let short = body.len() / 2 <= 65535;
    let mut loca = Vec::with_capacity(offsets.len() * if short { 2 } else { 4 });
    for start in offsets {
        if short {
            loca.extend_from_slice(&((start / 2) as u16).to_be_bytes());
        } else {
            loca.extend_from_slice(&(start as u32).to_be_bytes());
        }
    }
    let n = u16::try_from(face.glyphs.len())?;
    u16_to(&mut maxp, 0, 1);
    u16_to(&mut maxp, 4, n);
    u16_to(&mut maxp, 6, max_points.try_into()?);
    u16_to(&mut maxp, 8, max_contours.try_into()?);
    u16_to(&mut maxp, 14, 1);
    u16_to(&mut hhea, 10, advance);
    i16_to(&mut hhea, 12, lsb_min);
    i16_to(&mut hhea, 14, rsb_min.try_into()?);
    i16_to(&mut hhea, 16, max_extent.try_into()?);
    u16_to(&mut hhea, 34, n);
    let seconds = SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs() + 2_082_844_800;
    head[28..36].copy_from_slice(&seconds.to_be_bytes());
    for (i, &v) in extent.iter().enumerate() {
        i16_to(&mut head, 36 + 2 * i, v);
    }
    head[17] = (head[17] & !0x1e) | (if equal { 2 } else { 0 });
    u16_to(&mut head, 50, u16::from(!short));
    let mut post = vec![0; 32];
    if let Some(data) = face.tables.0.get(b"post").filter(|p| p.len() >= 32) {
        post[4..16].copy_from_slice(&data[4..16]);
    }
    u16_to(&mut post, 0, 3);
    if let Some(average) = (widths + width_count / 2).checked_div(width_count) {
        i16_to(&mut os, 2, i16::try_from(average)?);
    }
    let first = face.codes.keys().next().copied().unwrap_or_default();
    let last = face.codes.keys().next_back().copied().unwrap_or_default();
    u16_to(&mut os, 64, first.min(65535) as u16);
    u16_to(&mut os, 66, last.min(65535) as u16);
    if last > 65535 {
        os[48] |= 2;
    }
    let ascent = super::u16_at(&os, 74)?.max(extent[3].max(0) as u16);
    let descent = super::u16_at(&os, 76)?.max(extent[1].min(0).unsigned_abs());
    u16_to(&mut os, 74, ascent);
    u16_to(&mut os, 76, descent);
    tables.insert(*b"head", head);
    tables.insert(*b"hhea", hhea);
    tables.insert(*b"maxp", maxp);
    tables.insert(*b"glyf", body);
    tables.insert(*b"loca", loca);
    tables.insert(*b"hmtx", metrics);
    tables.insert(*b"cmap", cmap::encode(&face.codes)?);
    tables.insert(*b"name", names::encode(&face.names)?);
    tables.insert(*b"post", post);
    tables.insert(*b"OS/2", os);
    for tag in [
        b"GSUB", b"GPOS", b"GDEF", b"kern", b"BASE", b"vhea", b"vmtx",
    ] {
        if let Some(data) = face.tables.0.get(tag) {
            tables.insert(*tag, data.to_vec());
        }
    }
    // A new glyph must have a vertical metric as well if this is a CJK face.
    if let (Some(vhea), Some(vmtx)) = (tables.get(b"vhea"), tables.get(b"vmtx")) {
        let entries = super::u16_at(vhea, 34)? as usize;
        ensure!(
            entries > 0 && entries <= face.glyphs.len(),
            "Vertical metrics count"
        );
        let target = 2 * (entries + face.glyphs.len());
        if vmtx.len() < target {
            tables.get_mut(b"vmtx").unwrap().resize(target, 0);
        }
    }
    pack(tables)
}
