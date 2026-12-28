//! Text and font scans consume only descriptors. Seek over the pixel data of
//! every layer and the merged image rather than passing a complete scan to
//! the webview. For editing, replace channels with their exact ranges in
//! the pinned file and inline small channels. Both streams are private to
//! the reader. Never register or save either one as the user's file.
use super::{Files, Key};
use anyhow::{Context, Result, bail, ensure};
use std::io::{BufReader, Read, Seek, SeekFrom};

const LIMIT: usize = 48 * 1024 * 1024;
struct Reader<R> {
    src: R,
    at: u64,
    out: Vec<u8>,
    wide: bool,
    indexed: bool,
    check_unit: Option<usize>,
    has_layers: bool,
}
impl<R: Read + Seek> Reader<R> {
    fn copy(&mut self, len: u64, end: u64) -> Result<&mut [u8]> {
        let start = self.out.len();
        ensure!(
            len <= (LIMIT - start) as u64 && len <= end.saturating_sub(self.at),
            "NotSupportedError"
        );
        self.out.resize(start + len as usize, 0);
        let slice = &mut self.out[start..];
        self.src.read_exact(slice)?;
        self.at += len;
        Ok(slice)
    }
    fn section(&mut self, wide: bool, end: u64) -> Result<u64> {
        let len = if wide {
            u64::from_be_bytes(self.copy(8, end)?.try_into()?)
        } else {
            u32::from_be_bytes(self.copy(4, end)?.try_into()?) as u64
        };
        ensure!(len <= end.saturating_sub(self.at), "DataError");
        Ok(self.at + len)
    }
    fn pass(&mut self, wide: bool, end: u64) -> Result<()> {
        let stop = self.section(wide, end)?;
        self.copy(stop - self.at, stop)?;
        Ok(())
    }
    fn finish(&mut self, offset: usize, wide: bool) {
        let size = if wide { 8 } else { 4 };
        let len = (self.out.len() - offset - size) as u64;
        self.out[offset..offset + size].copy_from_slice(&len.to_be_bytes()[8 - size..]);
    }
    fn layers(&mut self, end: u64, wide_len: bool) -> Result<()> {
        let offset = self.out.len();
        let stop = self.section(wide_len, end)?;
        if stop == self.at {
            return Ok(());
        }
        let layers = i16::from_be_bytes(self.copy(2, stop)?.try_into()?).unsigned_abs();
        let indexed = self.indexed;
        let unit = self.check_unit;
        self.has_layers |= layers != 0;
        let mut pixels = 0u64;
        let mut ranges = Vec::new();
        let size = if self.wide { 8 } else { 4 };
        for _ in 0..layers {
            let record = self.copy(18, stop)?;
            let channels = u16::from_be_bytes([record[16], record[17]]);
            let shape = unit
                .map(|b| super::check::Size::from_record(record, b))
                .transpose()?;
            ensure!(channels <= 64, "NotSupportedError");
            // Keep the channel ids, but never let a truncated entry spill into
            // the next section. A PSB can have 64-bit lengths within a layer.
            for _ in 0..channels {
                let desc = self.copy(size + 2, stop)?;
                let len = if size == 8 {
                    u64::from_be_bytes(desc[2..].try_into()?)
                } else {
                    u32::from_be_bytes(desc[2..].try_into()?) as u64
                };
                pixels = pixels.checked_add(len).context("DataError")?;
                if let Some(size) = shape
                    && len > 0
                {
                    let channel = i16::from_be_bytes(desc[..2].try_into()?);
                    ensure!(
                        (-1..=2).contains(&channel) && len >= 2 && ranges.len() < 131072,
                        "NotSupportedError"
                    );
                    ranges.push((len, false, Some(size)));
                    desc[2..].fill(0);
                } else if indexed && len > 0 {
                    ensure!(len >= 2 && ranges.len() < 131072, "NotSupportedError");
                    let inline = len <= 32768;
                    let encoded = if inline { len + 16 } else { 18 };
                    desc[2..].copy_from_slice(&encoded.to_be_bytes()[8 - size as usize..]);
                    ranges.push((len, inline, None));
                } else {
                    desc[2..].fill(0);
                }
            }
            let blend = self.copy(12, stop)?;
            ensure!(&blend[..4] == b"8BIM", "DataError");
            self.pass(false, stop)?;
        }
        let remain = stop - self.at;
        ensure!(pixels <= remain && remain - pixels < 4, "DataError");
        let before = self.out.len();
        for (len, inline, check) in ranges {
            let start = self.at + 2;
            let end = self.at + len;
            if let Some(size) = check {
                size.check(&mut self.src, self.wide, len)?;
                self.at = end;
                continue;
            }
            let mode = self.copy(2, stop)?;
            ensure!(mode[0] == 0 && mode[1] <= 3, "NotSupportedError");
            ensure!(self.out.len() + 16 <= LIMIT, "NotSupportedError");
            self.out.extend_from_slice(&start.to_le_bytes());
            self.out.extend_from_slice(&end.to_le_bytes());
            if inline {
                self.copy(len - 2, stop)?;
            } else {
                self.src.seek(SeekFrom::Start(end))?;
                self.at = end;
            }
        }
        self.src.seek(SeekFrom::Start(stop))?;
        self.at = stop;
        // Preserve the original section's alignment, including any external
        // padding after its declared length.
        let pad = (remain + 4 - ((self.out.len() - before) % 4) as u64) % 4;
        ensure!(self.out.len() + pad as usize <= LIMIT, "NotSupportedError");
        self.out.resize(self.out.len() + pad as usize, 0);
        self.finish(offset, wide_len);
        Ok(())
    }
    fn remaining(&mut self, end: u64) -> Result<()> {
        if self.at == end {
            return Ok(());
        }
        if end - self.at < 4 {
            self.copy(end - self.at, end)?;
            return Ok(());
        }
        self.pass(false, end)?; // global layer mask
        while self.at + 12 <= end {
            let tag = self.copy(8, end)?;
            if tag[0] == 0 {
                // Some writers align the first additional info field after
                // the global mask. Reposition without adding duplicate bytes.
                let extra = tag.iter().take_while(|v| **v == 0).count();
                ensure!(extra < 8, "NotSupportedError");
                self.at -= 8 - extra as u64;
                self.src.seek(SeekFrom::Start(self.at))?;
                self.out.truncate(self.out.len() - (8 - extra));
                continue;
            }
            let sig = &tag[..4];
            ensure!(sig == b"8BIM" || sig == b"8B64", "NotSupportedError");
            let always_wide = sig == b"8B64";
            let key: [u8; 4] = tag[4..].try_into()?;
            let a = self.at;
            let large = always_wide || self.wide && wide_key(&key);
            if matches!(&key, b"Lr16" | b"Lr32" | b"Layr") {
                self.layers(end, large)?;
            } else {
                self.pass(large, end)?;
            }
            if self.at < end && (self.at - a) % 2 == 1 {
                self.copy(1, end)?;
            }
        }
        self.copy(end - self.at, end)?;
        Ok(())
    }
}
pub(super) fn compact(src: impl Read + Seek, len: u64, indexed: bool) -> Result<(Vec<u8>, u64)> {
    collect(src, len, indexed, false)
}
fn collect(src: impl Read + Seek, len: u64, indexed: bool, verify: bool) -> Result<(Vec<u8>, u64)> {
    let mut r = Reader {
        src,
        at: 0,
        out: Vec::new(),
        wide: false,
        indexed,
        check_unit: None,
        has_layers: false,
    };
    let header = r.copy(26, len)?;
    ensure!(&header[..4] == b"8BPS", "DataError");
    if indexed || verify {
        ensure!(
            matches!(&header[22..26], [0, 8 | 16 | 32, 0, 1 | 3]),
            "NotSupportedError"
        );
    }
    let merged = if verify {
        Some(super::check::Size::from_header(header)?)
    } else {
        None
    };
    r.wide = match &header[4..6] {
        [0, 1] => false,
        [0, 2] => true,
        _ => bail!("DataError"),
    };
    if verify {
        r.check_unit = Some(usize::from(r.out[23]) / 8);
    }
    r.pass(false, len)?; // colour mode data
    r.pass(false, len)?; // resolutions, profiles, paths and other resources
    let at = r.out.len();
    let end = r.section(r.wide, len)?;
    ensure!(len - end >= 2, "DataError");
    if r.at < end {
        r.layers(end, r.wide)?;
        r.remaining(end)?;
        r.finish(at, r.wide);
    }
    if !r.has_layers
        && let Some(size) = merged
    {
        size.check(&mut r.src, r.wide, len - end)?;
    }
    r.out.extend_from_slice(&[0, 0]); // merged image compression, never decoded
    Ok((r.out, end))
}
pub fn read(files: &Files, args: &serde_json::Value) -> Result<Vec<u8>> {
    if args.get("member").is_some() {
        // Keep the entire decompressed member here. The archive reader
        // validates the revision, limits and checksum before any scan.
        ensure!(args["copy"] != true, "NotSupportedError");
        let page = crate::archive::read(files, args)?;
        return collect(std::io::Cursor::new(&page), page.len() as u64, false, false).map(|p| p.0);
    }
    let key: Key = serde_json::from_value(args["key"].clone())?;
    let verify = args["copy"] == true;
    let stamp = if verify {
        Some(args["stamp"].as_str().context("NotReadableError")?)
    } else {
        None
    };
    files.inspect(&key, stamp, |file, len| {
        collect(BufReader::new(file), len, false, verify).map(|p| p.0)
    })
}

pub(super) fn wide_key(key: &[u8]) -> bool {
    matches!(
        key,
        b"LMsk"
            | b"Lr16"
            | b"Lr32"
            | b"Layr"
            | b"Mt16"
            | b"Mt32"
            | b"Mtrn"
            | b"Alph"
            | b"FMsk"
            | b"lnk2"
            | b"FEid"
            | b"FXid"
            | b"PxSD"
            | b"cinf"
            | b"lnk3"
            | b"lnkE"
            | b"pths"
            | b"extd"
            | b"extn"
            | b"FELS"
            | b"artd"
    )
}
